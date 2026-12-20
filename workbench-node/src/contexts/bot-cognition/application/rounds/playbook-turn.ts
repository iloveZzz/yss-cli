import type { AgentTurnRequest, AgentTurnResult } from '../../../agent-runtime/index.js'
import { observations } from './playbook-observations.js'
import type { ExecuteRoundParams, RoundRuntimeContext } from './round-types.js'
import { playbookGoal } from './playbook.js'

type Run = (request: AgentTurnRequest) => Promise<AgentTurnResult>

// Keep the failure until the same scenario has been measured again in the same
// environment. A new build can repair it. A different environment cannot.
function outstanding(p: ExecuteRoundParams) {
  const latest = new Map<string, NonNullable<typeof p.playbook>[number]>()
  for (const item of p.playbook ?? []) {
    if (item.kind === 'inspection') continue
    const key = JSON.stringify([item.specId,item.version,item.scenario,item.kind,item.environment])
    if (item.outcome !== 'unverified' || !latest.has(key)) latest.set(key,item)
  }
  return [...latest.values()]
}

export function observationSummary(p: ExecuteRoundParams) {
  if (!p.playbookAutomatic) return
  const rows = outstanding(p)
  const failures = rows.filter(r => r.outcome === 'failed').length
  const pending = rows.filter(r => r.outcome === 'unverified').length
  const status = !rows.length ? '未取得实测凭证' :
    '已记录 ' + rows.length + ' 个场景，失败 ' + failures + '，未验证 ' + pending
  return [status,p.playbookBlocked].filter(Boolean).join(' · ')
}

export async function runPlaybookTurn(ctx: RoundRuntimeContext, p: ExecuteRoundParams, request: AgentTurnRequest, run: Run) {
  let result = await run(request)
  if (!p.playbookAutomatic || p.matterId || p.delegation || p.automatedMatter || p.professional) return result
  const goal = playbookGoal(p)
  if (!goal) return result
  const attempted = new Set<string>()
  let tokens = 'turnTokens' in result ? result.turnTokens : result.tokensUsed
  for (;;) {
    if (ctx.isClosing() || p.controller.signal.aborted || p.playbookBlocked || p.uncertainWrites?.size ||
        !result.sessionId && !result.sessionFile || /abort|cancel|stop_sequence|length|limit|error|timeout/i.test(result.stopReason) ||
        ctx.contextSync?.isConversationInvalidated(p.convId)) break
    const rows = outstanding(p)
    const seen = observations(ctx.store,p.jobId)
    const failed = rows.filter(r => r.outcome === 'failed')
    const missing = !rows.length || !rows.some(row => row.lastTest > seen.lastWrite)
    if (!missing && !failed.length) break
    const repair = !missing && goal === 'deliver' && p.accessMode === 'fullAccess' && !request.readOnly
    if (!missing && !repair) {
      if (goal === 'deliver') p.playbookBlocked = '当前权限不允许自动修复'
      break
    }
    const ids = failed.map(r => r.id)
    const fingerprint = missing ? 'proof:' + seen.lastWrite : JSON.stringify(failed.map(r =>
      [r.scenario,r.kind,r.environment,r.actual]).sort())
    if (attempted.has(fingerprint) || attempted.size >= 4) {
      p.playbookBlocked = attempted.has(fingerprint) ? '复验无进展，已停止重试' : '本轮自动重试预算已用完'
      break
    }
    attempted.add(fingerprint)
    p.playbookProofOnly = !repair
    request.verifyRecipient?.()
    p.verifyChannelDelivery?.()
    p.controller.signal.throwIfAborted()
    const prompt = (repair
      ? '仅处理刚才实测失败的观察 ID ' + ids.join('、') + '。核对原始失败和当前版本后，在原授权内修复，按原场景、环境和步骤复验。'
      : '上一轮缺少当前版本的工具实测。仅在原任务内只读补测，禁止写入、委派、提交或重复执行已完成的动作。') +
      '调用 report_playbook_observation 保存每次观察。沿用原场景名和环境名。受阻时如实说明并停止，不请求人工操作。'
    const before = p.playbook?.length ?? 0
    result = await run({ ...request, prompt, readOnly: !repair, images: undefined, sessionId:result.sessionId,
      sessionFile:result.sessionFile, sessionRef:result.sessionRef })
    const used = 'turnTokens' in result ? result.turnTokens : result.tokensUsed
    tokens = tokens == null || used == null ? null : tokens + used
    if ((p.playbook?.length ?? 0) === before && observations(ctx.store,p.jobId).lastWrite === seen.lastWrite) {
      p.playbookBlocked ??= '未取得新的复验依据'
      break
    }
  }
  return { ...result, turnTokens:tokens }
}
