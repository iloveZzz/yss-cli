import { createHash } from 'node:crypto'
import { sha256, WorkbenchError } from '../../../../protocol.js'
import { matterSpecSource, type ChannelMatter, type MatterCommand } from '../../../../protocol/contracts/bot-matter.js'
import { experienceMode } from '../../../../protocol/contracts/bot-matter-experience.js'
import { currentTask, stepState } from '../../../../protocol/contracts/bot-channel-plan.js'
import { specWorkScope } from '../../../../protocol/contracts/bot-channel-capabilities.js'
import { instructionText } from '../../../../protocol/contracts/bot-matter-control.js'
import { assertNoStructuredSecrets } from '../../domain/bot-memory-security.js'
import type { MatterRecord } from '../../infrastructure/bot-cognition-repositories.js'
import type { MatterContext } from './matter-selection.js'

// A material-only result is tied to the submitted request. Never resolve a user-supplied label as a checkout.
export function materialVersion(m: ChannelMatter) {
  return createHash('sha256').update(JSON.stringify([m.conversationId, m.sourceRequestId, m.goal])).digest('hex')
}

type Preparation = NonNullable<ChannelMatter['preparation']>
type Proposal = NonNullable<Preparation['proposal']>
type Confirm = Extract<MatterCommand, { action: 'confirmRules' }>

function conflict(message: string): never {
  throw new WorkbenchError('CONFLICT', message, 409)
}

function proposalDigest(p: Preparation, document: Proposal['document'], revision: number) {
  return sha256(JSON.stringify([p.conversationId, p.projectId, p.sourceRequestId, p.originalGoal, revision,
    p.replies.map(row => [row.requestId, row.proposal, row.text]), document]))
}

function validateDocument(document: Proposal['document'], goal: string) {
  assertNoStructuredSecrets('matter-proposal', JSON.stringify(document))
  const { acceptance, prototype, interaction, questions } = document
  const checks = new Set(acceptance.map(item => item.id))
  if (checks.size !== acceptance.length || acceptance.some(item => !/^AC-[A-Z0-9-]*\d$/.test(item.id)) ||
      questions.some(q => !checks.has(q.checkId)) || new Set(questions.map(q => q.checkId)).size !== questions.length)
    conflict('请用唯一的验收编号关联问题，每项合并为一个待决定问题。')
  const areas = new Set(acceptance.flatMap(c => c.areas))
  const { excluded } = specWorkScope(goal)
  if ([...areas].some(a => excluded.has(a)) || areas.size === 1 && document.dependsOn !== 'parallel')
    conflict('分工与交办范围或依赖不符。单端工作应为 parallel。')
  if (areas.has('frontend') && (!prototype || !interaction) || !!prototype !== !!interaction)
    conflict('涉及页面时请一并提供可操作的状态、跳转和交互说明。')
  if (!prototype) return
  const screens = new Map(prototype.map(screen => [screen.id, screen]))
  const reachable = new Set([prototype[0]!.id])
  for (const id of reachable) {
    const screen = screens.get(id)
    if (!screen) conflict('原型动作指向不存在的界面，请核对跳转。')
    for (const action of screen.actions) reachable.add(action.to)
  }
  if (reachable.size !== prototype.length || screens.size !== prototype.length || !prototype[0]!.actions.length)
    conflict('请核对原型入口、可达状态和唯一标识。')
}

/** The assistant supplies content only. Version, author and the list of
 * original user replies are derived from the live turn, never from tool text. */
export function proposeSpec(m: MatterRecord, ctx: MatterContext, document: Proposal['document'], at: string) {
  const p = m.preparation
  const step = m.plan?.steps.find(s => s.role === 'spec' && s.assistantId === ctx.actorId)
  const round = m.rounds.find(r => r.jobId === ctx.actorJobId && !r.endedAt)
  if (!p || p.adopted || m.specSource || !step?.readOnly || !round || round.writable ||
      !ctx.actorId || round.assistantId !== ctx.actorId || ctx.roles?.[ctx.actorId] !== 'spec' ||
      !['coordinate', 'continue'].includes(round.intent ?? '') ||
      m.plan?.confirmation !== 'required' || m.takenOver || m.deferred || m.writeHolds?.length ||
      m.hostUnavailable || m.deliveries.length || m.deliveryAmbiguous || m.readOnly ||
      !m.projectId || p.projectId !== ctx.projectId || p.originalGoal !== m.goal ||
      ctx.actorProjectId !== step.projectId || step.projectChanged || m.revokedRecipientIds?.includes(ctx.actorId) ||
      !ctx.memberIds.includes(ctx.actorId) || (ctx.projectsByMember?.[ctx.actorId] ?? ctx.projectId) !== step.projectId ||
      (ctx.actorId !== m.hostId && currentTask(m, step)?.jobId !== ctx.actorJobId))
    conflict('只有本次只读需求分工能提交待采用材料。')
  validateDocument(document, m.goal)
  if (p.proposal) {
    if (p.proposal.jobId !== round.jobId) conflict('已有待采用材料，请先在原回执补充意见。')
    ;(p.previous ??= []).push(p.proposal)
    m.plan.revision++
  }
  const revision = m.plan.revision
  p.proposal = { document, revision, digest: proposalDigest(p, document, revision), author: ctx.actorId,
    jobId: round.jobId, at, replies: p.replies.map(r => r.requestId) }
  m.history.push({ at, action: 'proposeSpec', message: '已整理第 ' + revision + ' 版业务规则与 ' +
    document.acceptance.length + ' 项验收，等待用户核对。未授权写入。' })
}

export function reviseProposal(m: MatterRecord, requestId: string, text: string, at: string) {
  const p = m.preparation
  if (!p || p.adopted || !m.plan || !p.proposal || text.trim() === m.goal.trim()) return false
  const answer = instructionText(text)
  if (!answer || /^(?:请)?(?:同意|确认|采用|接受|继续|收到|好的?|OK)(?:本版|及|全部|推荐|建议|执行|办理|开发|研发|[。! ,])*$/i.test(answer))
    conflict('请在原回执核对并采用本版。需要调整时，请直接补充要改的内容。')
  if (p.replies.at(-1)?.text.trim() === text.trim()) conflict('已记录这条补充，请核对原回执中的修订版。')
  if (m.rounds.some(r => !r.endedAt) || m.receipts.some(r => !['processed', 'aborted'].includes(r.status)))
    conflict('需求助手仍在整理，请稍后在原回执补充。')
  assertNoStructuredSecrets('matter-reply', text)
  p.replies.push({ requestId, text, at, proposal: p.proposal.digest })
  ;(p.previous ??= []).push(p.proposal)
  delete p.proposal
  m.plan.revision++
  for (const step of m.plan.steps.filter(s => s.role === 'spec')) step.priorTasks = m.tasks.map(t => t.id)
  m.history.push({ at, action: 'reviseProposal', message: '已收到本版补充，需求助手将只调整相关内容。' })
  return true
}

export function adoptedProposal(m: ChannelMatter) {
  const p = m.preparation
  const proposal = p?.proposal
  if (!p?.adopted || !proposal || m.projectId !== p.projectId || m.conversationId !== p.conversationId ||
      proposal.digest !== p.adopted.digest ||
      proposal.digest !== proposalDigest(p, proposal.document, proposal.revision) ||
      JSON.stringify(proposal.replies) !== JSON.stringify(p.replies.map(row => row.requestId))) return
  const { title, rules, acceptance, dependsOn, interaction, prototype } = proposal.document
  const experienceChecks = acceptance.flatMap(ac => {
    const who = experienceMode(ac.expected)
    return who ? [{ id: ac.id, who }] : []
  })
  return matterSpecSource.parse({
    specId: 'topic_' + sha256(JSON.stringify([p.conversationId, p.sourceRequestId])).slice(0, 32),
    projectId: p.projectId, title, scope: p.originalGoal, version: proposal.digest, edition: proposal.revision,
    decisionIds: [...proposal.replies, p.adopted.requestId], acceptance: acceptance.map(({ id, expected }) => ({ id, expected })),
    implementationAreas: [...new Set(acceptance.flatMap(c => c.areas))],
    ...(dependsOn !== 'parallel' ? { dependsOn } : {}),
    ...(experienceChecks.length ? { experienceChecks } : {}),
    materials: [{ kind: 'spec', digest: sha256(JSON.stringify([rules, acceptance])) },
      ...(interaction && prototype ? [{ kind: 'interaction', digest: sha256(interaction) },
        { kind: 'prototype', digest: sha256(JSON.stringify(prototype)) }] : [])],
  })
}

export function adoptProposal(m: MatterRecord, ctx: MatterContext, command: Confirm, at: string) {
  const p = m.preparation
  const proposal = p?.proposal
  const step = m.plan?.steps.find(s => s.role === 'spec' && s.assistantId === proposal?.author)
  if (!p || !proposal || p.adopted || ctx.actorId || !ctx.principal || m.specSource || m.readOnly ||
      ctx.channelReadOnly || p.projectId !== ctx.projectId || p.sourceRequestId !== m.sourceRequestId ||
      m.goal !== p.originalGoal || m.plan?.confirmation !== 'required' || m.plan.revision !== command.revision ||
      !step || step.projectChanged || !ctx.memberIds.includes(proposal.author) ||
      m.revokedRecipientIds?.includes(proposal.author) || (ctx.projectsByMember?.[proposal.author] ?? ctx.projectId) !== step.projectId ||
      ctx.roles?.[proposal.author] !== 'spec' || proposal.revision !== command.revision ||
      (step.assistantId !== m.hostId && stepState(m,step) !== '已核实') ||
      m.rounds.some(r => !r.endedAt) || m.tasks.some(t => !t.endedAt) ||
      !m.rounds.some(r => r.jobId === proposal.jobId && r.status === 'completed' && r.assistantId === proposal.author) ||
      m.takenOver || m.deferred || m.writeHolds?.length || m.hostUnavailable || m.deliveries.length || m.deliveryAmbiguous ||
      m.scopes.length || m.changedFiles.length || command.proposalDigest !== proposal.digest)
    conflict('请在原回执核对需求助手完成的同一版材料及答复。')
  if (ctx.specSource?.(m.goal)) conflict('工程已有对应确认版，请先核对与本稿的差异。')
  validateDocument(proposal.document, m.goal)
  p.adopted = { requestId: command.requestId, digest: proposal.digest, operator: ctx.principal, at,
    ...(command.pendingChecks?.length ? { pendingChecks: command.pendingChecks } : {}) }
  const source = adoptedProposal(m)
  if (!source) conflict('材料、答复或适用范围已变化，请核对本版。')
  m.specSource = source
  m.checks = source.acceptance.map(({ id, expected }) => ({ id, expected, status: 'pending', evidenceId: null, reason: null }))
  const chosen = proposal.document.questions.filter(q => !command.pendingChecks?.includes(q.checkId)).map(q => q.checkId)
  m.history.push({ at, action: 'confirmRules', message: ctx.principal + ' 采用第 ' + command.revision +
    ' 版业务规则、验收和所附交互材料。' + (chosen.length ? '已采用 ' + chosen.join('、') + ' 的建议。' : '') +
    (command.pendingChecks?.length ? '暂缓 ' + command.pendingChecks.join('、') + '。' : '') + '未授予工程写入或后台许可。' })
}
