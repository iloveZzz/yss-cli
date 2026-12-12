import type { ChannelMatter, MatterCommand } from '../../../../protocol/contracts/bot-matter.js'
import { writeRestriction } from '../../../../protocol/contracts/bot-matter-control.js'
import type { MatterRecord } from '../../infrastructure/bot-cognition-repositories.js'
import type { MatterContext } from './matter-selection.js'
import { assertNoStructuredSecrets } from '../../domain/bot-memory-security.js'
import { memberRole } from './matter-requirements.js'
import { assertOpen, checkStart, heldInFlight, conflict, denied, log, running, scopeCovers, unfinished } from './matter-state.js'

type Review = Extract<MatterCommand, { action: 'reviewWrites' }>

export function held(m: ChannelMatter, actor: string) {
  return m.writeHolds?.some(h => h.role === 'all' || h.actors.includes(actor)) ?? false
}

export function targets(m: ChannelMatter, ctx: MatterContext, prompt: string) {
  const role = writeRestriction(prompt)
  if (!role) return
  const candidates = new Set([
    ...m.scopes.filter(s => !s.withdrawnAt && ['pending', 'approved'].includes(s.status)).map(s => s.assistantId),
    ...m.tasks.filter(unfinished).map(t => t.calleeAssistantId),
    ...m.rounds.filter(running).map(r => r.assistantId),
  ])
  const actors = ctx.memberIds.filter(actor => {
    if (role === 'all' || memberRole(ctx, actor) === role) return true
    const label = role === 'frontend' ? '前端' : '后端'
    return m.scopes.some(s => s.assistantId === actor && s.impact.includes(label)) ||
      m.tasks.some(t => t.calleeAssistantId === actor && t.title.includes(label))
  })
  if (!actors.some(id => candidates.has(id)) && !actors.some(id => m.recipientIds.includes(id)) &&
      !(role === 'all' && (candidates.size || m.checks.some(c => c.purpose === 'repair'))) &&
      !(actors.length && /前后端/.test(m.goal) && m.checks.some(c => c.purpose === 'repair'))) return
  return { role, actors }
}

export function pause(m: MatterRecord, ctx: MatterContext, prompt: string, id: string, group: string[], at: string) {
  if (ctx.actorId) denied('成员回报不能代办停写。')
  assertOpen(m)
  assertNoStructuredSecrets('matter-control', prompt)
  const match = targets(m, ctx, prompt)
  if (!match) conflict('未找到对应的修改范围。')
  const { actors, role } = match
  const scopeIds = m.scopes.filter(s => actors.includes(s.assistantId) &&
    !s.withdrawnAt && ['pending', 'approved'].includes(s.status)).map(s => s.id)
  const jobIds = m.rounds.filter(r => running(r) && actors.includes(r.assistantId) && r.writable !== false).map(r => r.jobId)
  const holds = m.writeHolds ??= []
  const existing = holds.find(h => h.id === id)
  if (existing) {
    existing.actors = [...new Set([...existing.actors, ...actors])]
    existing.scopeIds = [...new Set([...existing.scopeIds, ...scopeIds])]
    existing.jobIds = [...new Set([...existing.jobIds, ...jobIds])]
  } else holds.push({ id, role, actors, scopeIds, jobIds, group, prompt, at })
  log(m, at, 'pauseWrites', prompt + '。已拦住所列后续写入，保留原目标和许可。' +
    (jobIds.length ? '在途结果待核对。' : '') + (group.length > 1 ? '同一对话共涉及 ' + group.length + ' 件。' : ''))
}

export function review(m: MatterRecord, ctx: MatterContext, cmd: Review, at: string) {
  const hold = m.writeHolds?.find(h => h.id === cmd.holdId)
  const choice = cmd.choices.find(c => c.matterId === m.id)
  if (!hold || !choice || choice.version !== m.version || m.channelId !== ctx.channelId ||
      m.conversationId !== ctx.conversationId || m.projectId !== ctx.projectId || ctx.actorId ||
      cmd.choices.length !== hold.group.length || !hold.group.every(id => cmd.choices.some(c => c.matterId === id))) {
    conflict('停写范围或事项已有变化，请重新核对。')
  }
  assertOpen(m)
  if (!choice.resume) {
    hold.group = [m.id]
    log(m, at, 'reviewWrites', '用户确认该项保持停写。')
    return
  }
  if (heldInFlight(m, hold)) conflict('执行尚未证实退出，请核对在途结果。')
  if (m.rounds.some(r => hold.jobIds.includes(r.jobId) && r.pendingPaths?.length) && !choice.verifiedExit) {
    conflict('仍有写入没有文件回执，请核对退出结果及实际差异。')
  }
  checkStart(m, true)
  if (choice.partial?.some(file => !m.scopes.some(s => s.id === file.scopeId && !s.withdrawnAt &&
      hold.actors.includes(s.assistantId) && s.status === 'approved' && scopeCovers(s.scope, file.path)))) conflict('文件不在可恢复的许可范围。')
  if (m.deliveryAmbiguous || m.deliveries.length || m.unavailableMemberIds.length || m.readOnly) {
    conflict('目标、执行成员或正式交付仍需核对。')
  }
  const relevant = m.scopes.filter(s => hold.actors.includes(s.assistantId) && !s.withdrawnAt)
  for (const s of relevant) {
    if (hold.scopeIds.includes(s.id) && ['revoked','rejected'].includes(s.status) &&
        !relevant.some(n => n.assistantId === s.assistantId && n.projectId === s.projectId &&
          n.status === 'pending' && scopeCovers(n.scope, s.scope))) conflict('原许可已失效，请重新申请对应范围后再办理。')
    if (s.status !== 'approved' && s.status !== 'pending') continue
    if (!ctx.memberIds.includes(s.assistantId) || !ctx.canWrite?.(s)) denied('执行人或工程权限已变化。')
    const changed = m.rounds.filter(r => r.assistantId === s.assistantId && r.projectId === s.projectId)
      .flatMap(r => r.changedFiles).filter(path => scopeCovers(s.scope, path))
    const missing = m.rounds.filter(r => hold.jobIds.includes(r.jobId) && r.assistantId === s.assistantId &&
      r.projectId === s.projectId).flatMap(r => r.pendingPaths ?? []).filter(path => scopeCovers(s.scope, path))
    const partial = choice.partial?.filter(f => f.scopeId === s.id).map(f => f.path) ?? []
    if (partial.some(path => !changed.includes(path) && !missing.includes(path))) conflict('请只选择已核实的部分修改文件。')
    s.completedPaths = [...new Set([...changed, ...missing].filter(path => !partial.includes(path)))]
    log(m, at, 'reviewWrites', s.scope + ' 已完成并跳过：' + (s.completedPaths.join('、') || '无') +
      (partial.length ? '。已核实部分修改，只续未完成部分：' + partial.join('、') : ''))
  }
  for (const r of m.rounds.filter(r => hold.jobIds.includes(r.jobId) && r.status === 'canceled' && !r.delegationId)) {
    m.acknowledgedFailures.push('round:' + r.jobId)
  }
  m.writeHolds = m.writeHolds!.filter(h => h !== hold)
  log(m, at, 'reviewWrites', '已核对退出和修改事实。仅恢复本次所列范围，其他限制和必要审批仍有效。')
}
