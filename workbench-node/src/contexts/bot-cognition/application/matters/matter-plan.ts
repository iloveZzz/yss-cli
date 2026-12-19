import { sha256, WorkbenchError } from '../../../../protocol.js'
import { implementationAreas } from './matter-spec.js'
import { capableMembers, channelWork, specWorkScope, wholeSpecDelivery } from '../../../../protocol/contracts/bot-channel-capabilities.js'
import { businessDelivery, implementationIntent, waitsForConfirmation } from '../../../../protocol/contracts/bot-channel-routing.js'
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
  const request = instructionText(prompt)
  const roles = ctx.roles ?? {}
  // Keep the user's goal unchanged. A generic delivery is resolved only after
  // pinning the version, and never widens a named assignee or follows a veto.
  let text = request
  const preparing = !!m.preparation && !m.preparation.adopted
  const business = businessDelivery(request) || !!m.preparation?.adopted
  const explicit = implementationIntent(request)
  if (m.specSource && !m.readOnly && (wholeSpecDelivery(request) ||
      business && !explicit.writes('frontend') && !explicit.writes('backend'))) {
    const hints = m.specSource.implementationAreas ?? implementationAreas(m.specSource.acceptance.map(ac => ac.expected))
    const { excluded } = specWorkScope(request)
    const inferred = /(?:只|仅)(?:涉及|调整|修改|改|限)?(?:页面|样式|配色|布局|字号|CSS|UI\b)/i.test(request)
      ? ['frontend' as const] : hints
    const areas = inferred.filter(area => !excluded.has(area))
    if (!areas.length) throw new WorkbenchError('CONFLICT', '已核对确认版，仍不能确定修改范围。请说明本次改前端、后端还是两端。', 409)
    if (pinned.length && areas.some(area => !pinned.some(id => roles[id] === area)))
      throw new WorkbenchError('CONFLICT', '已选成员未覆盖确认版涉及的工程，请核对本次分工。', 409)
    const side = areas.length === 2 ? '前后端' : areas[0] === 'frontend' ? '前端' : '后端'
    text = request + ',完成' + side + '开发'
  }
  const confirm = preparing || waitsForConfirmation(text)
  const work = channelWork(text)
  // Environment setup is a local owner operation. Do not dispatch against the old bindings.
  if (work.home) return
  const paired = work.frontend && work.backend
  const specProvidesPrototype = !preparing && work.prototypeBySpec
  const intent = implementationIntent(text, ctx.routing?.enabled ? pinned.map(id => roles[id] ?? '') : undefined)
  const verify = !!m.specSource && !work.omitTest && (intent.writes('frontend') || intent.writes('backend')) || work.verificationHandoff || work.verify && (work.browser || work.existing && /原型/.test(text) ||
    (work.frontend || work.backend) && /独立验收|测试助手/.test(text))
  const rulesFirst = confirm || specProvidesPrototype || /先梳理.{0,20}(规则|边界).{0,10}明确后/.test(text)
  const ids = new Set(pinned)
  let missingReviewer: string | undefined
  const add = (role: string, label: string) => {
    if ([...ids].some(id => roles[id] === role && !ctx.coordinationOnlyIds?.includes(id))) return
    if (ctx.routing?.enabled && pinned.length && role === 'test' && verify && m.specSource) {
      missingReviewer = '点名范围内没有独立验收成员，请补充本次接收范围。'
      return
    }
    if (ctx.routing?.enabled && pinned.length)
      throw new WorkbenchError('CONFLICT', '当前名单缺少' + label + '。请补选成员或修改目标，未自动补回已删除的成员。', 409)
    const participants = ctx.memberIds.filter(id => roles[id] === role && !ctx.coordinationOnlyIds?.includes(id) &&
      !ctx.unassignedMemberIds?.includes(id))
    // An eligible delegate takes precedence over the host for an independent or writable step.
    const separate = role === 'test' && verify || (role === 'frontend' || role === 'backend') && intent.writes(role)
    const delegates = separate ? participants.filter(id => id !== m.hostId) : participants
    const pool = delegates.length || separate && (role === 'test' || !!m.specSource) ? delegates : participants
    const authorized = pool.filter(id => !ctx.capability || !!ctx.capability(id))
    const { ready: candidates, reason: issue } = capableMembers(authorized, role, text, ctx.capability, true)
    const preferred = ctx.routing?.enabled && ctx.routing.preferred?.[role]
    if (preferred && candidates.includes(preferred)) { ids.add(preferred); return }
    if (candidates.length !== 1) {
      const reason = candidates.length ? '有多位' + label + '成员，请点名选择。'
        : issue ? label + '：' + issue + '。请检查成员能力。' : '缺少' + label + '成员，请调整成员或分工。'
      if (role === 'test' && verify && m.specSource) {
        missingReviewer = reason + '可先核对已有成果，不能由作者代验。'
        return
      }
      throw new WorkbenchError('CONFLICT', reason + '尚未派发任何工作。', 409)
    }
    ids.add(candidates[0]!)
  }
  if (preparing) {
    const author = ctx.roles?.[m.hostId] === 'spec' && !ctx.unassignedMemberIds?.includes(m.hostId) &&
      !ctx.coordinationOnlyIds?.includes(m.hostId) && (!pinned.length || pinned.includes(m.hostId))
      ? m.hostId : undefined
    if (author) ids.add(author)
    else add('spec', '需求梳理')
    // Include only the unique, eligible downstream people in the initial
    // sharing preview. A later change still needs a fresh recipient review.
    if (!pinned.length && m.projectId) {
      const hints = implementationAreas([request])
      for (const role of ['frontend', 'backend', 'test']) {
        if (role !== 'test' && hints.length === 1 && role !== hints[0]) continue
        const members = ctx.memberIds.filter(id => id !== m.hostId && roles[id] === role &&
          !ctx.coordinationOnlyIds?.includes(id) && !ctx.unassignedMemberIds?.includes(id) && (!ctx.capability || !!ctx.capability(id)))
        const { ready } = capableMembers(members, role, text, ctx.capability, true)
        if (ready.length === 1) ids.add(ready[0]!)
      }
    }
    return { revision: (m.plan?.revision ?? 0) + 1, confirmation: 'required',
      steps: [...ids].map(id => ({ key: id, role: roles[id] ?? 'custom', assistantId: id, pinned: pinned.includes(id),
        projectId: m.projectId ? ctx.projectsByMember?.[id] ?? m.projectId : '', needs: [], gated: roles[id] !== 'spec',
        independent: false, write: false, readOnly: true, priorTasks: m.tasks.map(t => t.id), replaced: [] })) }
  }
  if (!pinned.length && !work.verificationOnly && (paired || confirm || verify || work.specBrief || work.testPlanning || specProvidesPrototype || intent.writes('frontend') || intent.writes('backend'))) {
    if (paired || work.frontend) add('frontend', '前端')
    if (paired || work.backend) add('backend', '后端')
    if (!ids.size && /部署|发布/.test(text) && !/(?:先不|不要|别|禁止|暂不|不得|不许)(?:发布|部署)/.test(text)) add('deploy', '部署')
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
  const dependency = m.specSource?.dependsOn
  const instructions = text.split(/[,。;\n]/).filter(s => !/建议|最好|可以|可先|不必|无需|无需等待|不依赖|并行/.test(s)).join(',')
  const backendFirst = /先.{0,8}后端.{0,28}(?:再|然后|随后).{0,8}前端|前端.{0,12}(?:依赖|必须等待|使用|消费).{0,8}后端/.test(instructions)
  const frontendFirst = /先.{0,8}前端.{0,28}(?:再|然后|随后).{0,8}后端|后端.{0,12}(?:依赖|必须等待|使用|消费).{0,8}前端/.test(instructions)
  if ((backendFirst || dependency === 'backend') && (frontendFirst || dependency === 'frontend'))
    throw new WorkbenchError('CONFLICT', '前后端前置关系冲突，请先核对哪一端需要上游成果。', 409)
  const first = dependency ?? (backendFirst ? 'backend' : frontendFirst ? 'frontend' : undefined)
  if (first) {
    const upstream = steps.filter(s => s.role === first)
    for (const step of steps.filter(s => s.role === (first === 'backend' ? 'frontend' : 'backend')))
      step.needs.push(...upstream.map(s => s.key))
  }
  return { revision: (m.plan?.revision ?? 0) + 1, confirmation: confirm ? 'required' : 'none', steps,
    ...(missingReviewer ? { missingReviewer } : {}) }
}

/** Filling a vacant verification seat must never reassign a writer or carry
 * an existing recipient grant over to a newly added member. */
export function fillVacantReviewer(m: MatterRecord, ctx: MatterContext) {
  if (!m.plan?.missingReviewer || !m.specSource || m.projectId !== ctx.projectId || m.recipientIds.length ||
      m.plan.steps.some(s => s.independent) || m.isolation || m.takenOver || m.deferred || m.hostUnavailable ||
      m.scopes.some(s => s.status === 'approved') || m.rounds.some(r => !r.endedAt)) return
  const available = ctx.memberIds.filter(id => ctx.roles?.[id] === 'test' && id !== m.hostId &&
    !ctx.unassignedMemberIds?.includes(id) && !ctx.coordinationOnlyIds?.includes(id) &&
    (!ctx.capability || !!ctx.capability(id)) && !m.plan?.steps.some(step => step.assistantId === id))
  const { ready } = capableMembers(available, 'test', m.goal + '，独立验收', ctx.capability, true)
  if (ready.length !== 1) return
  const id = ready[0]!
  const projectId = ctx.projectsByMember?.[id] ?? ctx.projectId
  if (!projectId || (projectId !== m.projectId && !m.home?.members.some(p => p.projectId === projectId))) return
  m.plan.steps.push({ key: id, assistantId: id, role: 'test', projectId, pinned: false, independent: true,
    gated: false, readOnly: false, write: false, priorTasks: m.tasks.map(t => t.id), replaced: [],
    needs: m.plan.steps.filter(s => s.write).map(s => s.key) })
  delete m.plan.missingReviewer
  m.plan.revision++
  return true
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
