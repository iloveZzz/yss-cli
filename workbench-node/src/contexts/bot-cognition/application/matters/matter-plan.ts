import { sha256, WorkbenchError } from '../../../../protocol.js'
import { capableMembers, channelWork } from '../../../../protocol/contracts/bot-channel-capabilities.js'
import { implementationIntent, waitsForConfirmation } from '../../../../protocol/contracts/bot-channel-routing.js'
import { instructionText } from '../../../../protocol/contracts/bot-matter-control.js'
import { currentTask, locating, stepState, type ChannelPlan } from '../../../../protocol/contracts/bot-channel-plan.js'
import type { ChannelMatter } from '../../../../protocol/contracts/bot-matter.js'
import type { MatterRecord } from '../../infrastructure/bot-cognition-repositories.js'
import type { MatterContext } from './matter-selection.js'

// A completed turn may only have reported a refusal. Only the original, explicitly
// returned attempt with no side effects can be retried using the same instructions.
export function returnedWithoutChanges(m: ChannelMatter, id: string, attempt: number) {
  const task = m.tasks.find(t => t.id === id && t.attempt === attempt)
  if (!task || !task.managed || task.readOnly || task.candidate || task.changedFiles.length ||
      !['completed', 'failed', 'canceled'].includes(task.status)) return false
  if (task.status === 'canceled') {
    // Only retry a stopped writer after exit and review of the remaining scope.
    const round = m.rounds.find(r => r.jobId === task.jobId && r.delegationId === id)
    if (!round?.endedAt || round.status !== 'canceled' || round.changedFiles.length || round.pendingPaths?.length ||
        m.writeHolds?.some(h => h.role === 'all' || h.actors.includes(task.calleeAssistantId)) ||
        !m.history.some(h => h.action === 'reviewWrites' && h.at >= round.endedAt!) ||
        !m.scopes.some(s => s.assistantId === task.calleeAssistantId && s.projectId === task.projectId &&
          s.status === 'approved' && !s.withdrawnAt && s.completedPaths && !s.completedPaths.includes(s.scope))) return false
  }
  const step = m.plan?.steps.find(s => s.assistantId === task.calleeAssistantId)
  if (!step?.write || currentTask(m, step) !== task) return false
  const receipt = m.receipts.find(r => r.batchId === task.batchId)
  const decision = receipt?.decisions[id]
  return receipt?.status === 'processed' && decision?.attempt === attempt &&
    (decision.decision === 'returned' || decision.decision === 'follow_up')
}

export function makePlan(m: ChannelMatter, ctx: MatterContext, prompt: string, pinned: string[]): ChannelPlan | undefined {
  const text = instructionText(prompt)
  const roles = ctx.roles ?? {}
  const confirm = waitsForConfirmation(text)
  const work = channelWork(text)
  // Environment setup is a local owner operation. Do not dispatch against the old bindings.
  if (work.home) return
  const paired = work.frontend && work.backend
  const specProvidesPrototype = work.prototypeBySpec
  const intent = implementationIntent(text, ctx.routing?.enabled ? pinned.map(id => roles[id] ?? '') : undefined)
  const verify = work.verificationHandoff || work.verify && (work.browser || work.existing && /原型/.test(text) ||
    (work.frontend || work.backend) && /独立验收|测试助手/.test(text))
  const rulesFirst = confirm || specProvidesPrototype || /先梳理.{0,20}(规则|边界).{0,10}明确后/.test(text)
  const ids = new Set(pinned)
  const add = (role: string, label: string) => {
    if ([...ids].some(id => roles[id] === role && !ctx.coordinationOnlyIds?.includes(id))) return
    if (ctx.routing?.enabled && pinned.length)
      throw new WorkbenchError('CONFLICT', '当前名单缺少' + label + '。请补选成员或修改目标，未自动补回已删除的成员。', 409)
    const participants = ctx.memberIds.filter(id => roles[id] === role && !ctx.coordinationOnlyIds?.includes(id))
    const { ready: candidates, reason: issue } = capableMembers(participants, role, prompt, ctx.capability, true)
    const preferred = ctx.routing?.enabled && ctx.routing.preferred?.[role]
    if (preferred && candidates.includes(preferred)) { ids.add(preferred); return }
    // Preserve explicit rosters and preferred members. Use the first available
    // eligible member in channel order; audience and write checks still apply.
    if (candidates.length > 1) {
      ids.add(candidates.find(id => !ctx.capability?.(id)?.busy) ?? candidates[0]!)
      return
    }
    if (candidates.length !== 1) {
      const reason = candidates.length ? '有多位' + label + '成员，请点名选择。'
        : issue ? label + '：' + issue + '。请检查成员能力。' : '缺少' + label + '成员，请调整成员或分工。'
      throw new WorkbenchError('CONFLICT', reason + '尚未派发任何工作。', 409)
    }
    ids.add(candidates[0]!)
  }
  if (!pinned.length && !work.verificationOnly && (paired || confirm || verify || work.specBrief || work.testPlanning || specProvidesPrototype || intent.writes('frontend') || intent.writes('backend'))) {
    if (paired || work.frontend) add('frontend', '前端')
    if (paired || work.backend) add('backend', '后端')
    if (!ids.size && /部署|发布/.test(text)) add('deploy', '部署')
    if (!ids.size && /代码审查/.test(text)) add('review', '代码审查')
  }
  if (specProvidesPrototype) add('spec', '原型交付')
  else if ((!pinned.length && work.specBrief) || (confirm && (!ids.size || paired || /规则|需求|规格|方案|前端|后端|spec/i.test(text)))) add('spec', '规则梳理')
  if (verify) add('test', '独立验收')
  else if (!pinned.length && work.testPlanning) add('test', '测试预案')
  if (!ids.size && !confirm) return
  const steps: ChannelPlan['steps'] = [...ids].filter(id => !ctx.coordinationOnlyIds?.includes(id)).map(id => {
    const role = roles[id] || 'custom'
    const implementation = role === 'frontend' || role === 'backend'
    const prototypeWrite = role === 'spec' && specProvidesPrototype && !intent.allReadOnly && !confirm
    return { key: id, role, assistantId: id, pinned: pinned.includes(id), projectId: m.projectId ? ctx.projectsByMember?.[id] ?? m.projectId : '',
      needs: [], gated: confirm && role !== 'spec', independent: verify && role === 'test', write: prototypeWrite || implementation && intent.writes(role),
      readOnly: role === 'spec' && (confirm || work.specBrief && !prototypeWrite) ||
        role === 'test' && work.testPlanning && !verify || implementation && !intent.writes(role),
      priorTasks: m.tasks.map(t => t.id), replaced: [] }
  })
  for (const step of steps) {
    if (step.independent) {
      const upstream = steps.filter(s => !s.independent)
      const implementation = upstream.filter(s => ['frontend', 'backend'].includes(s.role))
      step.needs = (implementation.length ? implementation : upstream).map(s => s.key)
      if (!step.needs.length && !confirm && !(work.existing && /原型/.test(text))) {
        throw new WorkbenchError('CONFLICT', '请先明确测试前由谁提供成果，尚未派发任何工作。', 409)
      }
    } else if (rulesFirst && ['frontend','backend'].includes(step.role)) step.needs = steps.filter(s => s.role === 'spec').map(s => s.key)
  }
  if (/先.{0,8}后端.{0,28}(?:再|然后|随后).{0,8}前端|前端.{0,12}(?:依赖|使用|消费).{0,8}后端/.test(text)) {
    const backend = steps.filter(s => s.role === 'backend')
    for (const step of steps.filter(s => s.role === 'frontend')) step.needs.push(...backend.map(s => s.key))
  }
  return { revision: (m.plan?.revision ?? 0) + 1, confirmation: confirm ? 'required' : 'none', steps }
}

/** Automatic dispatch can precede the host's first turn. Give each reader a place
 * to attach evidence, without treating either a reply or a receipt as proof. */
export function seedReadChecks(m: MatterRecord) {
  const plan = m.plan
  if (!plan || plan.confirmation !== 'none' || plan.steps.length < 2 || !m.projectId || !m.readOnly ||
      m.checks.length || m.needsRepair || m.deliveryAmbiguous || m.deliveries.length ||
      !/核对|核查|比对|查验|对照/.test(instructionText(m.goal))) return
  const labels = new Map([['frontend', '前端'], ['backend', '后端'], ['spec', '规格']])
  if (plan.steps.some(s => s.write || s.independent || !s.projectId || !labels.has(s.role))) return
  for (const step of plan.steps) {
    m.checks.push({
      id: sha256(JSON.stringify([m.id, 'read', step.key])).slice(0, 32), stepKey: step.key,
      expected: labels.get(step.role) + '核对指定内容，提供实际结果、文件和版本',
      requiredSources: { names: [step.projectId], files: [] },
      status: 'pending', evidenceId: null, reason: null,
    })
  }
}

/** The requested development belongs to the *new* checked-out projects, never the old channel. */
export function planAfterHome(m: ChannelMatter, ctx: MatterContext) {
  if (!channelWork(m.goal).home || m.plan || m.tasks.length) return
  const text = instructionText(m.goal)
  if (/(?:不要|不必|禁止|暂不|不用|无需|别|不需要)(?:再)?[^,。;\n]{0,12}(?:开发|实现|修复|联调|验收|验证|实测)/.test(text)) return
  const next = /(?:完成后|建好后|接入后|绑定后|创建后|之后|然后|随后|再|并且?)(.*(?:开发|实现|修复|联调|验收|验证|实测).*)/s.exec(text)?.[1]
  if (!next) return
  return makePlan(m, ctx, next, m.recipientIds)
}

export function readyMembers(m: ChannelMatter, ctx: MatterContext) {
  if (!m.plan || m.takenOver || m.hostUnavailable || m.proposedGoal || m.deliveries.length || m.deliveryAmbiguous ||
      m.receipts.some(r => !['processed','aborted'].includes(r.status))) return []
  const writing = new Set(m.tasks.filter(t => t.projectId && !t.readOnly &&
    ['queued','running','waiting_children','waiting_human','canceling','unverifiable'].includes(t.status)).map(t => t.projectId))
  return m.plan.steps.filter(step => {
    if (stepState(m, step) !== '可派发' || !ctx.memberIds.includes(step.assistantId) ||
      (m.projectId && step.projectId !== ctx.projectsByMember?.[step.assistantId])) return false
    if (step.write && !locating(m, step)) {
      if (writing.has(step.projectId)) return false
      writing.add(step.projectId)
    }
    return true
  }).map(s => s.assistantId)
}

/** Only a definitively failed read, with an explicit account of what remains, can move. */
export function reassignRead(m: ChannelMatter, ctx: MatterContext, canReplace: (from: string, to: string, project: string) => boolean) {
  if (!m.plan || m.takenOver || m.proposedGoal || m.hostUnavailable || m.writeHolds?.length || m.changedFiles.length ||
    m.scopes.length || m.deliveries.length || m.deliveryAmbiguous || m.receipts.some(r => !['processed','aborted'].includes(r.status))) return
  for (const step of m.plan.steps) {
    const task = currentTask(m, step)
    if (step.pinned || step.write || !task?.readOnly || task.changedFiles.length || !['failed','completed'].includes(task.status)) continue
    const receipt = m.receipts.find(r => r.batchId === task.batchId)
    const decision = receipt?.decisions[task.id]
    if (receipt?.status !== 'processed' || decision?.attempt !== task.attempt || decision.decision !== 'returned' ||
        (task.status === 'completed' && !/拒绝|无法承接|明确失败/.test(decision.reason)) ||
        !decision.reason.trim() || task.projectId !== (step.projectId || null)) continue
    const to = ctx.memberIds.find(id => id !== m.hostId && ctx.roles?.[id] === step.role &&
      !m.plan!.steps.some(s => s.assistantId === id || s.replaced.includes(id)) && !ctx.coordinationOnlyIds?.includes(id) &&
      (!m.projectId || step.projectId === ctx.projectsByMember?.[id]) &&
      capableMembers([id], step.role, m.goal, ctx.capability, true).ready.length && canReplace(step.assistantId, id, step.projectId))
    if (to) return { key: step.key, from: step.assistantId, to, reason: decision.reason, taskId: task.id, attempt: task.attempt }
  }
}
