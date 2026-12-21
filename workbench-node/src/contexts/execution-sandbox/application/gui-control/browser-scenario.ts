import { isSensitiveBrowserRefMeta } from '../../domain/gui-handoff-policy.js'
import { observationVersion } from './browser-observation.js'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import type { GuiEvidenceItemDto } from '../../../../protocol/contracts/gui-control.js'
import { redactGuiSecretString } from '../../../capability-tools/index.js'
import type { CuaToolCallResult } from '../../infrastructure/cua-client.js'
import type { GuiRoundContext, GuiRoundBroker, GuiToolDefinition } from './gui-types.js'

const label = z.string().trim().min(1).max(120)
const schema = z.strictObject({
  scenario: label,
  covers: z
    .array(
      z
        .string()
        .max(180)
        .regex(/^(?!.*\.\.)(?:[\w.-]+\/)*[\w.-]+$/),
    )
    .max(24)
    .optional(),
  steps: z
    .array(
      z.strictObject({
        action: z.enum(['click', 'fill', 'select', 'expect', 'wait']),
        role: label.optional(),
        name: label.optional(),
        row: label.optional(),
        dialog: z.boolean().optional(),
        value: z.string().max(500).optional(),
        count: z.number().int().min(0).max(2000).optional(),
        changed: z.boolean().optional(),
        checkpoint: z.boolean().optional(),
      }),
    )
    .min(1)
    .max(16),
  timeoutMs: z.number().int().min(300).max(8000).optional(),
})
export const browserScenarioTool: GuiToolDefinition = {
  name: 'cua_browser_run_steps',
  description:
    '仅限已用 prototype_file 绑定的内置 G2 原型。一次提交一个场景，covers 可列入口目录下影响此场景的相对文件，供修改后定向复验，按可访问 role、name 精确匹配，row 指定同一行中唯一单元格文字，dialog 限定弹窗。fill/select 使用 value。wait/expect 等待目标存在或 count 等于预期数，异步查询后加 changed:true 要求结果内容变化。checkpoint 留图。末步使用 expect，失败即停，不要重放已执行步骤。禁止凭据及敏感内容。',
  inputSchema: z.toJSONSchema(schema, { target: 'draft-7' }),
}
type Step = z.infer<typeof schema>['steps'][number]
type Node = {
  ref?: string
  role?: string
  name?: string
  rowId?: string
  dialogId?: string
  secure?: boolean
  states?: { disabled?: boolean }
}
type Page = {
  refs: Node[]
  content_refs: Node[]
  url: string
  truncated?: boolean
  dialog?: unknown
  degraded?: boolean
  busy?: boolean
}
const observing = (s: Step) => s.action === 'wait' || s.action === 'expect'
function matches(page: Page, s: Step) {
  const rows = new Set(
    page.content_refs.filter((n) => n.role === 'cell' && n.name === s.row && n.rowId).map((n) => n.rowId),
  )
  if (s.row && rows.size > 1) return null
  if (
    s.count === 0 &&
    ((s.row && rows.size === 0) || (s.dialog && !page.content_refs.some((n) => n.dialogId || n.role === 'dialog')))
  )
    return null
  const pool = observing(s) ? [...page.refs, ...page.content_refs] : page.refs
  return pool.filter(
    (n) =>
      (!s.row || (!!n.rowId && rows.has(n.rowId))) &&
      (!s.dialog || n.dialogId) &&
      (!s.role || s.role === n.role) &&
      (!s.name || s.name === n.name),
  )
}
function resultKey(p: Page) {
  const cells = p.content_refs.filter((n) => n.role === 'cell')
  const results = cells.length
    ? cells
    : p.content_refs.filter((n) => ['alert', 'dialog', 'heading', 'status', 'statictext'].includes(n.role ?? ''))
  return JSON.stringify(results.map((n) => [n.role, n.name]))
}
function stop(code: string, rawText: string): CuaToolCallResult {
  return { ok: false, isError: true, errorCode: code, rawText, content: [{ type: 'text', text: rawText }] }
}
export async function runBrowserScenario(
  ctx: GuiRoundContext,
  args: unknown,
  call: string | undefined,
  invoke: GuiRoundBroker['invokeTool'],
): Promise<CuaToolCallResult> {
  const parsed = schema.safeParse(args)
  if (!parsed.success) return stop('INVALID_ARGS', '场景格式错误。仅支持 1 至 16 个受控步骤。')
  const { steps, scenario, covers = [], timeoutMs = 3000 } = parsed.data
  if (
    steps.at(-1)?.action !== 'expect' ||
    steps.some(
      (s) =>
        (!s.name && !s.role) ||
        (s.changed && !observing(s)) ||
        (!observing(s) && (s.count !== undefined || !s.name)) ||
        (s.action === 'fill' || s.action === 'select') !== (s.value !== undefined),
    )
  ) {
    return stop('INVALID_ARGS', '请提供明确的目标，输入和选择须给出 value，末步须为 expect。')
  }
  const binding = ctx.prototype
  const bridge = ctx.embeddedBridge
  if (
    ctx.batchActive ||
    ctx.effectivePolicy.level !== 'G2' ||
    !ctx.useEmbeddedBrowser ||
    !bridge ||
    !ctx.activeBrowserTabId ||
    !binding ||
    !ctx.effectivePolicy.allowProjectPrototypePreview ||
    ctx.params.verificationOnly
  )
    return stop('PROTOTYPE_REQUIRED', '请先在内置 G2 用 prototype_file 准备授权原型。普通网页请使用单步工具。')
  const started = Date.now(),
    epoch = ctx.handoffEpoch,
    callId = call || randomUUID()
  const title = redactGuiSecretString(scenario)
  const mode = ctx.effectivePolicy.captureMode ?? ctx.captureChoice ?? 'smart'
  const reviews = ctx.review?.scenarios
  if (reviews && (reviews.has(title) || reviews.size < 64)) reviews.set(title, { covers, pending: true })
  const valid = () =>
    !ctx.revoked &&
    !ctx.userPauseRequested &&
    epoch === ctx.handoffEpoch &&
    ctx.params.isWorkspaceStillValid() &&
    ctx.params.reverifyBeforeExecute().ok &&
    ctx.prototype === binding &&
    (!binding.tabId || binding.tabId === ctx.activeBrowserTabId) &&
    binding.valid() &&
    Date.now() - started < 45000
  const checks: Array<{ step: number; matched: number }> = []
  const missingFrames: number[] = []
  let done = 0,
    assertions = 0,
    previous: string | undefined,
    lastPage: Page | undefined
  const record = (status: NonNullable<GuiEvidenceItemDto['assertion']>, detail: string) => {
    const item: GuiEvidenceItemDto = {
      id: randomUUID(),
      jobId: ctx.params.jobId,
      toolCallId: callId,
      stepId: ctx.step?.id,
      stepCount: steps.length,
      scenario: title,
      toolName: browserScenarioTool.name,
      actionSummary: title,
      detail,
      assertion: status,
      route: 'browser_dom',
      outcome: status === 'passed' ? 'confirmed' : status === 'failed' ? 'partial' : 'unverifiable',
      observation: status === 'unverified' ? 'missing' : 'verified',
      revision: ctx.step?.revision,
      recordedPartial: ctx.step?.missingFrame,
      timingsMs: { total: Date.now() - (ctx.step?.started ?? started) },
      createdAt: new Date().toISOString(),
    }
    ctx.mediaStore.appendEvidenceItem(ctx.params.jobId, item)
    ctx.params.traceHooks?.onEvidence?.(item)
  }
  const fail = async (code: string, reason: string, assertion = false) => {
    const step = steps[done] ?? steps.at(-1)!
    const detail =
      '第 ' +
      (done + 1) +
      ' 步 ' +
      step.action +
      ' · ' +
      reason +
      (steps.length > done + 1 ? '，未执行 ' + (steps.length - done - 1) + ' 步' : '')
    if (
      valid() &&
      (assertion || code === 'AMBIGUOUS_TARGET' || code === 'CONDITION_TIMEOUT') &&
      (ctx.effectivePolicy.autoEchoScreenshots || ctx.effectivePolicy.recordTrace)
    )
      await invoke('cua_capture_screenshot', { target: 'browser', attach_to_model: false }, callId).catch(
        () => undefined,
      )
    record(assertion ? 'failed' : 'unverified', detail)
    return stop(
      code,
      title +
        ' · 已完成 ' +
        done +
        ' 步。' +
        detail +
        (ctx.step?.revision ? ' · 页面 ' + ctx.step.revision : '') +
        '。余下步骤已停止，先读页确认，禁止自动重放。',
    )
  }
  ctx.batchActive = true
  try {
    for (const step of steps) {
      const begin = Date.now()
      ctx.step = {
        id: callId + '.' + (done + 1),
        scenario: title,
        count: steps.length,
        silent: true,
        checkpoint: step.checkpoint,
        started: begin,
      }
      if (!valid()) return await fail('SCENARIO_INTERRUPTED', '页面版本、授权或控制权已变化，或场景超时')
      if (binding.verify && !(await binding.verify()))
        return await fail('PREVIEW_REPLACED', '实例已退出或端口归属改变，请重新准备原型')
      const check = observing(step)
      let found: Node[] = []
      let stableSince = 0,
        fingerprint = ''
      for (;;) {
        if (!valid()) return await fail('SCENARIO_INTERRUPTED', '页面版本、授权或控制权已变化，或场景超时')
        const snap = await bridge.callRpc(
          'get_browser_state',
          {
            conversationId: ctx.params.conversationId ?? ctx.params.jobId,
            partitionKey: ctx.activeBrowserPartitionKey,
            tabId: ctx.activeBrowserTabId,
            expectedPage: binding.url,
            include_screenshot: false,
            include_snapshot: true,
          },
          { timeoutMs: Math.min(timeoutMs, 45000 - (Date.now() - started)) },
        )
        const page = snap.result?.structured as Page | undefined
        if (
          !valid() ||
          !snap.ok ||
          !page ||
          page.url !== binding.url ||
          page.degraded ||
          page.dialog ||
          page.truncated ||
          !Array.isArray(page.refs) ||
          !Array.isArray(page.content_refs) ||
          (!page.refs.length && !page.content_refs.length)
        )
          return await fail('SCENARIO_UNOBSERVABLE', '页面切换、观测不完整或存在系统弹窗')
        ctx.step.revision = observationVersion(page)
        const targets = matches(page, step)
        if (!targets || (!check && targets.length > 1))
          return await fail('AMBIGUOUS_TARGET', '目标不唯一，需指定行或弹窗')
        const key = resultKey(page)
        const current = JSON.stringify([key, targets.map((t) => [t.role, t.name, t.states?.disabled])])
        const ready =
          !page.busy &&
          (step.count === undefined ? targets.length > 0 : targets.length === step.count) &&
          (check || !targets[0]?.states?.disabled) &&
          (!step.changed || (previous !== undefined && previous !== key))
        if (
          ready &&
          ((!check && !step.row && !step.dialog) || (current === fingerprint && Date.now() - stableSince >= 70))
        ) {
          found = targets
          lastPage = page
          if (!check) previous = key
          break
        }
        if (!ready || current !== fingerprint) {
          stableSince = Date.now()
          fingerprint = ready ? current : ''
        }
        if (Date.now() - begin >= timeoutMs) {
          const reason = page.busy
            ? '仍在加载'
            : step.changed && previous === key
              ? '结果未更新'
              : '期望匹配 ' + (step.count ?? '至少 1') + ' 项，实际 ' + targets.length + ' 项'
          return await fail(
            'CONDITION_TIMEOUT',
            reason,
            step.action === 'expect' && !page.busy && !(step.changed && previous === key),
          )
        }
        await delay(85)
      }
      if (!valid() || (binding.verify && Date.now() - begin > 500 && !(await binding.verify())))
        return await fail('SCENARIO_INTERRUPTED', '授权或版本已变化')
      if (check) {
        // The matching observation itself is evidence. Never substitute a later page read for it.
        if (
          (step.checkpoint && mode !== 'light') ||
          ctx.effectivePolicy.recordTrace ||
          mode === 'visual' ||
          (done === steps.length - 1 && mode !== 'light')
        ) {
          if (ctx.effectivePolicy.autoEchoScreenshots || ctx.effectivePolicy.recordTrace) {
            const shot = await invoke(
              'cua_capture_screenshot',
              { target: 'browser', attach_to_model: false },
              callId,
            ).catch(() => undefined)
            if (!shot?.ok) ctx.step.missingFrame = true
          }
        }
        if (!valid()) return await fail('SCENARIO_INTERRUPTED', '观测已过期')
        if (step.action === 'expect') {
          checks.push({ step: done + 1, matched: found.length })
          assertions++
        }
        record(
          'passed',
          (step.action === 'wait' ? '等待' : '核对') +
            ' · ' +
            (step.dialog ? '弹窗内' : step.row ? '指定行内' : '') +
            (step.role ?? '目标') +
            '，预期 ' +
            (step.count ?? '至少 1') +
            ' 项，实际 ' +
            found.length +
            ' 项',
        )
      } else {
        const node = found[0]!
        if (
          !node.ref ||
          node.secure ||
          (step.action === 'fill' &&
            (isSensitiveBrowserRefMeta(node) || !['textbox', 'searchbox'].includes(node.role ?? '')))
        )
          return await fail('INVALID_TARGET', '目标不可用或属于受保护字段')
        const op = step.action === 'fill' ? 'type' : step.action
        const result = await invoke(
          'cua_browser_' + op,
          {
            ref: node.ref,
            ...(op === 'type' ? { text: step.value, replace: true } : op === 'select' ? { value: step.value } : {}),
          },
          callId,
        )
        if (!result.ok || !valid())
          return await fail(result.errorCode ?? 'SCENARIO_INTERRUPTED', '操作中断或结果不明，需重新核实')
      }
      if (ctx.step.missingFrame) missingFrames.push(done + 1)
      done++
    }
    const reviewed = reviews?.get(title)
    if (reviewed) reviewed.pending = false
    const rawText = JSON.stringify({
      scenario: title,
      revision: ctx.step?.revision,
      completed: done,
      assertions,
      checks,
      ...(missingFrames.length ? { visualUnverifiedSteps: missingFrames } : {}),
      status: 'passed',
      durationMs: Date.now() - started,
    })
    return { ok: true, content: [{ type: 'text', text: rawText }], rawText, structured: { structured: lastPage } }
  } catch {
    return await fail('SCENARIO_INTERRUPTED', '执行中断，请核查现场')
  } finally {
    ctx.step = undefined
    ctx.batchActive = false
  }
}
