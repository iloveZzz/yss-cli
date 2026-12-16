import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { getDefaultAgentRuntimeRegistry, startEditServer } from '../../agent-runtime/index.js'
import { createReadOnlyOcrTools } from '../../capability-tools/index.js'
import { candidateProjectDirectory } from '../../execution-sandbox/index.js'
import { WorkbenchError } from '../../../protocol.js'
import { newId } from '../../../store.js'
import {
  pathCoveredBy,
  type AutoReviewExecutionContext,
  type SubTurnExecutionContext,
  type SubTurnExecutionResult,
} from './bot-mandate-types.js'

  export async function executeDefaultMandateSubTurn(dataDir: string, ctx: SubTurnExecutionContext): Promise<SubTurnExecutionResult> {
    const privateCwd = join(dataDir, 'tmp', 'mandate-cwd', `${ctx.mandate.id}-r${ctx.roundNo}`)
    rmSync(privateCwd, { recursive: true, force: true })
    mkdirSync(privateCwd, { recursive: true, mode: 0o700 })
    try {
      const registry = getDefaultAgentRuntimeRegistry()
      const host = ctx.mandate.implement.runtimeHost ?? 'dsh'
      const controlled = !!registry.get(host)?.ordinaryOnly
      const prepared = !controlled && ctx.sessionId !== null
        ? registry.prepareSession(host, { sessionsDir: ctx.sessionsDir, sessionId: ctx.sessionId })
        : null
      const candidateRootDir = candidateProjectDirectory(ctx.candidate)
      ctx.verifyRecipient?.()
      const res = await registry.runTurn(host, {
        dataDir,
        runId: newId(),
        privateCwd,
        purpose: 'mandate',
        verifyRecipient: ctx.verifyRecipient,
        onConfiguration: config => {
          ctx.verifyRecipient?.()
          const { runtimeIdentity, model } = ctx.mandate.implement
          if (config.host !== host || config.readOnly || runtimeIdentity && config.runtimeIdentity !== runtimeIdentity ||
              (registry.get(host)?.automatedSandboxMode === 'required' && ctx.mandate.sandboxMode === 'required' && config.sandboxMode !== 'required') ||
              (controlled && (config.sandboxMode !== 'off' || config.extensionPolicy !== 'none')) ||
              model && (model.provider !== config.provider || model.id !== config.model)) {
            throw new WorkbenchError('CONFLICT', '实际执行宿主或模型与原委托不一致。', 409)
          }
        },
        workingDir: controlled ? null : candidateRootDir,
        sessionsDir: controlled ? undefined : ctx.sessionsDir,
        sessionId: prepared?.sessionId ?? null,
        sessionFile: prepared?.sessionFile ?? null,
        sessionRef: prepared?.sessionRef ?? null,
        prompt: ctx.prompt,
        model: ctx.mandate.implement.model,
        thinkingLevel: ctx.mandate.implement.thinkingLevel,
        readOnly: false,
        delivery: true,
        sandboxMode: ctx.mandate.sandboxMode ?? 'off',
        extensionPolicy: controlled ? 'none' : 'readonly_only',
        extensionSkipReason: 'delivery_or_mandate',
        hasProjectCheckout: true,
        editServer: ctx.editServer,
        signal: ctx.signal,
        onEvent: (kind) => {
          if (kind === 'hostCompacted' || kind === 'botHostCompacted') {
            ctx.onHostCompacted?.()
          }
        },
        onProcessSpawned: ctx.onProcessSpawned,
        onProcessExited: ctx.onProcessExited,
      })
      return {
        sessionId: res.sessionId,
        text: res.text,
        stopReason: res.stopReason,
        tokensUsed: res.tokensUsed ?? null,
        hostCompacted: Boolean(res.hostCompacted),
      }
    } finally {
      rmSync(privateCwd, { recursive: true, force: true })
    }
  }

  export async function executeDefaultMandateAutoReview(dataDir: string, ctx: AutoReviewExecutionContext): Promise<{ report: string }> {
    const cfg = ctx.mandate.autoReview
    const registry = getDefaultAgentRuntimeRegistry()
    const reviewHost = cfg.runtimeHost ?? registry.resolveDefaultHost()
    const controlled = !!registry.get(reviewHost)?.ordinaryOnly
    const editServer = await startEditServer({
      root: ctx.reviewRoot, host: reviewHost, controlledHost: 'mandate', textToolErrorCodes: controlled,
      readOnly: true,
      allowRepoFactWrite: () => false,
      canReadPath: rel => pathCoveredBy(rel, cfg.paths ?? []),
      ocrTools: controlled ? undefined : createReadOnlyOcrTools({
        repoRoot: ctx.reviewRoot,
        hasScopeRestriction: Boolean(cfg.paths && cfg.paths.length > 0),
        allowedPath: rel => pathCoveredBy(rel, cfg.paths ?? []),
      }),
      onFileWritten: () => {
        throw new WorkbenchError('FORBIDDEN', '只读核对模式禁止写入文件。', 403)
      },
      ...(ctx.readonlyTools
        ? {
            onSearchMemoryAndHistory: ctx.readonlyTools.onSearchMemoryAndHistory,
            onReadProjectWiki: ctx.readonlyTools.onReadProjectWiki,
            onReadSkill: ctx.readonlyTools.onReadSkill,
          }
        : {}),
    })
    const privateCwd = join(dataDir, 'tmp', 'mandate-review-cwd', ctx.mandate.id)
    rmSync(privateCwd, { recursive: true, force: true })
    mkdirSync(privateCwd, { recursive: true, mode: 0o700 })
    try {
      if (!controlled) editServer.arm()
      const toolHint = `- 你处于严格只读模式，${registry.formatToolHint(reviewHost, 'mandate_review')}`
      const prompt = [
        `# 预批准只读跨仓核对（Mandate v${ctx.mandate.revisionNo}）`,
        `- 冻结版本：${ctx.frozen.version.id}（digest=${ctx.frozen.version.digest.slice(0, 12)}）`,
        cfg.question ? `- 核对问题：${cfg.question}` : '',
        toolHint,
        '',
        '## 已冻结实现差异',
        '```diff',
        (ctx.frozen.diffText ?? '').slice(0, 48 * 1024),
        '```',
      ].filter(Boolean).join('\n')
      const res = await registry.runTurn(reviewHost, {
        dataDir,
        runId: newId(),
        privateCwd,
        purpose: 'mandate',
        workingDir: controlled ? null : ctx.reviewRoot,
        prompt,
        model: cfg.model ?? null,
        thinkingLevel: cfg.thinkingLevel ?? null,
        readOnly: true,
        delivery: true,
        sandboxMode: ctx.mandate.sandboxMode ?? 'off',
        extensionPolicy: controlled ? 'none' : 'readonly_only',
        extensionSkipReason: 'delivery_or_mandate',
        hasProjectCheckout: Boolean(ctx.reviewRoot),
        editServer,
        signal: ctx.signal,
      })
      return { report: res.text }
    } finally {
      editServer.disarm()
      await editServer.close()
      rmSync(privateCwd, { recursive: true, force: true })
    }
  }

