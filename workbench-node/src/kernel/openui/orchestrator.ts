import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { WorkbenchError } from '../../protocol.js'
import type { OpenUiModelMetrics } from '../../protocol/openui/core.js'
import type { OpenUiModelExecutionPort } from '../ports/openui-ports.js'
import { newId } from '../../store.js'
import type { OpenUiSceneDefinition } from './scene-contract.js'
import { createSceneValidator } from './validator.js'

export class OpenUiGenerationError extends WorkbenchError {
  constructor(message: string, readonly metrics?: OpenUiModelMetrics, status = 422, code = 'UNVERIFIED_LAYOUT') {
    super(code, message, status)
  }
}

function selectFastThinkingLevel(levels: readonly string[], attempt: number): string | undefined {
  if (!levels.length) return undefined
  const preferences = attempt === 1 ? ['off', 'minimal', 'low'] : ['low', 'minimal', 'medium']
  return preferences.find(level => levels.includes(level))
}

function correctionPromptFor(basePrompt: string, errors: string[]): string {
  return [
    basePrompt,
    '上一次输出未通过工作台结构、引用或锚点校验，错误如下：',
    ...errors.slice(0, 6).map(err => '- ' + err),
    '请仅输出修正后的完整 OpenUI Lang 赋值语句，不要输出解释文字。',
  ].join('\n')
}

export interface RunOpenUiSceneInput<TFacts, TPlan extends { openui?: string }> {
  readonly dataDir: string
  readonly question: string
  readonly facts: TFacts
  readonly previous?: TPlan
  readonly signal: AbortSignal
  readonly preview: (plan: TPlan | undefined) => void
  readonly onCorrecting?: (attempt: number) => void
  readonly canContinueCorrection?: () => Promise<boolean>
  readonly modelOverride?: { readonly host?: string; readonly provider: string; readonly id: string }
}

/**
 * Universal OpenUI scene runner (Phase 2 kernel):
 * - Uses injected `OpenUiModelExecutionPort` with OQ-OPENUI-09 max permissions (`readOnly: false`).
 * - Performs streaming per-module validation without emitting unverified fragments.
 * - Executes bounded silent self-correction (at most 1 retry, max 2 model calls) sharing one timeout budget.
 */
export function createOpenUiOrchestrator<TFacts, TPlan extends { openui?: string }>(
  scene: OpenUiSceneDefinition<TFacts, TPlan>,
  modelPort: OpenUiModelExecutionPort,
) {
  const validate = createSceneValidator(scene)
  const sizeLimit = scene.sizeLimit ?? 12_288
  const timeoutMs = scene.timeoutMs ?? 45_000

  return async function runScene(
    input: RunOpenUiSceneInput<TFacts, TPlan>,
  ): Promise<{ plan: TPlan; model: OpenUiModelMetrics }> {
    const start = performance.now()
    const runId = newId()
    const privateCwd = join(input.dataDir, 'tmp', 'openui-' + scene.sceneId, runId)
    mkdirSync(privateCwd, { recursive: true, mode: 0o700 })
    const runSignal = AbortSignal.any([input.signal, AbortSignal.timeout(timeoutMs)])

    try {
      const resolved = await modelPort.resolveForRun({
        modelOverride: input.modelOverride,
        signal: runSignal,
      })
      if (!resolved) {
        throw new WorkbenchError('UNAVAILABLE', '当前没有可用的 OpenUI 编排模型，请在工作台设置检查宿主与模型配置。', 503)
      }

      const basePrompt = scene.buildPrompt(input.question, input.facts, input.previous)
      const maxAttempts = 2

      let totalTokens = 0
      let hasTokens = false
      let totalOutputTokens = 0
      let hasOutputTokens = false
      let outputTokensReason: string | undefined
      let totalCharacters = 0
      let provider = resolved.provider
      let modelId = resolved.id
      let attempts = 0
      let firstReadableMs: number | null = null
      let lastErrors: string[] = []

      const buildMetrics = (fallback: boolean): OpenUiModelMetrics => ({
        host: resolved.host,
        provider,
        id: modelId,
        tokens: hasTokens ? totalTokens : null,
        outputTokens: hasOutputTokens ? totalOutputTokens : null,
        ...(!hasOutputTokens && outputTokensReason ? { outputTokensReason } : {}),
        characters: totalCharacters,
        durationMs: Math.round(performance.now() - start),
        firstReadableMs: fallback ? null : (firstReadableMs ?? Math.round(performance.now() - start)),
        attempts,
        selfCorrected: attempts > 1,
        fallback,
      })

      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        if (attempt > 1) {
          firstReadableMs = null
          input.preview(undefined)
          input.onCorrecting?.(attempt)
          if (runSignal.aborted) {
            throw new OpenUiGenerationError('生成内容无法核对，请重试或切换固定视图。', buildMetrics(true))
          }
          if (input.canContinueCorrection && !(await input.canContinueCorrection())) {
            throw new WorkbenchError('CONFLICT', '依据或访问范围已变化，已中止自纠错。', 409)
          }
        }

        attempts = attempt
        let text = ''
        let overLimit = false
        const attemptController = new AbortController()
        const attemptSignal = AbortSignal.any([runSignal, attemptController.signal])
        const promptText = attempt === 1 ? basePrompt : correctionPromptFor(basePrompt, lastErrors)
        const thinkingLevel = selectFastThinkingLevel(resolved.thinkingLevels, attempt)

        const result = await modelPort.runTurn({
          host: resolved.host,
          dataDir: input.dataDir,
          runId: attempt === 1 ? runId : newId(),
          privateCwd,
          // OQ-OPENUI-09: default maximum permissions, no forced read-only model restriction.
          readOnly: false,
          model: { provider: resolved.provider, id: resolved.id },
          ...(thinkingLevel ? { thinkingLevel } : {}),
          signal: attemptSignal,
          prompt: promptText,
          onText(chunk) {
            if (overLimit) return
            if (text.length + chunk.length > sizeLimit) {
              overLimit = true
              attemptController.abort()
              return
            }
            text += chunk
            if (input.previous || !chunk.includes('\n')) return
            try {
              const partial = validate(text, input.facts, input.question, undefined, true)
              if (partial.ok) {
                if (firstReadableMs === null) firstReadableMs = Math.round(performance.now() - start)
                input.preview(partial.plan)
              }
            } catch { /* Never emit unverified partial fragments. */ }
          },
        })

        provider = result.model.provider
        modelId = result.model.id
        if (typeof result.tokensUsed === 'number' && Number.isFinite(result.tokensUsed)) {
          hasTokens = true
          totalTokens += result.tokensUsed
        }
        if (typeof result.outputTokens === 'number' && Number.isFinite(result.outputTokens)) {
          hasOutputTokens = true
          totalOutputTokens += result.outputTokens
        } else if (typeof result.outputTokensReason === 'string' && !outputTokensReason) {
          outputTokensReason = result.outputTokensReason
        } else if (!hasOutputTokens && !outputTokensReason) {
          outputTokensReason = '当前模型通道未返回独立输出 token 计数'
        }

        const content = result.text.trim()
        totalCharacters += content.length

        if (overLimit || content.length > sizeLimit || !content || result.stopReason !== 'end_turn') {
          lastErrors = [overLimit || content.length > sizeLimit ? '输出超过长度上限，请精简组件参数。' : '输出为空或未正常结束。']
          continue
        }

        const validated = validate(content, input.facts, input.question, input.previous, false)
        if (validated.ok) {
          return { plan: validated.plan, model: buildMetrics(false) }
        }
        lastErrors = validated.errors
      }

      input.preview(undefined)
      throw new OpenUiGenerationError('生成内容无法核对，请重试或切换固定视图。', buildMetrics(true))
    } finally {
      rmSync(privateCwd, { recursive: true, force: true })
    }
  }
}
