import { capableMembers, channelWork } from '../../../../protocol/contracts/bot-channel-capabilities.js'
import { makePlan, planAfterHome } from './matter-plan.js'
import { askRule, keepRule } from './matter-rules.js'
import { adoptProposal, materialVersion, proposeSpec } from './matter-materials.js'
import { experienceItems } from '../../../../protocol/contracts/bot-matter-experience.js'
import { currentTask, isolatedProof, handoffIssue, requiredProofProjects, returnedInspections, returnedReview, stepState } from '../../../../protocol/contracts/bot-channel-plan.js'
import { isDeepStrictEqual } from 'node:util'
import type { MatterCommand, MatterDelivery, MatterScope } from '../../../../protocol/contracts/bot-matter.js'
import { assertNoStructuredSecrets, normalizeForSuppression } from '../../domain/bot-memory-security.js'
import type { MatterRecord } from '../../infrastructure/bot-cognition-repositories.js'
import { held } from './matter-write-control.js'
import { sourceDecision } from './matter-source-change.js'
import { coverage, retainSources, publishSources } from './matter-requirements.js'
import { addCheck, narrow, repairScope, upgrade } from './matter-objective.js'
import { availableHost, explicitReadOnly, instructionText, phasedRepair, requiresRepair, type MatterContext } from './matter-selection.js'
import {
  assertOpen, budgetStop, checkStart, complete, conflict, denied, log, pendingScope, readyToClose, reject,
  scopeCovers, uniqueId, unprocessed, unresolved, validScope,
} from './matter-state.js'

function addChecks(matter: MatterRecord, checks: string[]) {
  if (matter.specSource && checks.some(value => !matter.checks.some(c => c.expected === value)))
    conflict('验收条件来自已确认的规格，请将新条件记入规格，确认新版后再执行。')
  for (const expected of new Set(checks)) addCheck(matter, expected)
}

export function clearBlock(matter: MatterRecord) {
  matter.budget.blockedCount = 0
  matter.budget.blockReason = null
  matter.blockKey = null
  matter.blockEvent = null
}

export function recordBlock(matter: MatterRecord, reason: string, event: string) {
  const round = matter.rounds.find(item => item.jobId === event)
  const condition = normalizeForSuppression(reason)
    .replace(/(?:第?\d+次|仍然|再次尝试|再次|依然|还是|仍|目前|当前|暂时|重试)/g, '')
    .replace(/(?:尚未获得|未获得|未获|正在等待|等待|缺少|缺乏)(?:用户|本次|本轮)?(审批|授权|权限|许可)/g, '待$1')
  const key = JSON.stringify([round?.projectId, condition])
  if (matter.blockEvent === event) return
  if (matter.budget.blockedCount >= matter.budget.blockLimit) return
  matter.budget.blockedCount = key === matter.blockKey ? matter.budget.blockedCount + 1 : 1
  matter.budget.blockReason = reason
  matter.blockKey = key
  matter.blockEvent = event
}

function dependencies(matter: MatterRecord, names: string[]) {
  const result = new Set(names)
  for (const name of result) {
    if (!Object.hasOwn(matter.versions, name)) reject('请先登记依赖的工程或交接版本。')
    for (const upstream of matter.versionDependencies[name] ?? []) result.add(upstream)
  }
  return [...result]
}

export function changeVersion(matter: MatterRecord, name: string, value: string, dependenciesOfVersion?: string[]) {
  const edges = [...new Set(dependenciesOfVersion ?? matter.versionDependencies[name] ?? [])].sort()
  if (dependencies(matter, edges).includes(name)) reject('交接版本不能循环依赖。')
  if (matter.versions[name] === value && isDeepStrictEqual(matter.versionDependencies[name], edges)) return
  matter.verifiedLabels = matter.verifiedLabels?.filter(label => !dependencies(matter, [label.name]).includes(name))
  for (const evidence of matter.evidence) {
    if (evidence.stale || !evidence.dependsOn.includes(name)) continue
    evidence.stale = true
    const check = matter.checks.find(item => item.evidenceId === evidence.id)
    if (!check || check.status === 'returned') continue
    check.status = 'stale'
    check.reason = name + ' ' + evidence.versions[name]?.slice(0, 12) + ' → ' + value.slice(0, 12) + '，依赖版本已变化，等待自动复验。'
  }
  matter.versions[name] = value
  matter.versionDependencies[name] = edges
}

function addEvidence(
  matter: MatterRecord, context: MatterContext, command: Extract<MatterCommand, { action: 'evidence' }>, at: string,
) {
  const check = matter.checks.find(item => item.id === command.checkId)
  if (!check) reject('验收项不属于此事项。')
  if (check.stepKey) {
    const owner = matter.plan?.steps.find(s => s.key === check.stepKey)
    if (!owner || owner.projectChanged || owner.assistantId !== context.actorId ||
        !context.actorJobId || owner.projectId !== context.actorProjectId || command.independent) {
      denied('只读核对须由对应成员在本轮负责工程中回报，不能代报或替代独立验收。')
    }
    if (!command.files?.some(file => file.projectId === owner.projectId)) reject('请附上本人本次核对的实际工程文件。')
  }
  if (check.purpose === 'repair' && command.passed && matter.repairFiles?.length && !matter.deliveries.some(d => d.accepted) &&
      !command.files?.some(file => matter.repairFiles?.some(f => f.projectId === file.projectId && f.path === file.path))) {
    reject('修复依据需包含本次实际修改的目标文件。')
  }
  if (!matter.projectId) {
    if (command.files?.length) denied('材料核对不能引用工程文件。')
    command = { ...command, versions: { materials: materialVersion(matter) }, dependsOn: ['materials'] }
  }
  const { actual, passed, source, environment, steps, versions, independent, uncovered } = command
  if (independent && context.actorId && (matter.hostId === context.actorId || context.coordinationOnlyIds?.includes(context.actorId))) {
    denied('主持不能替代独立验收人。')
  }
  if (independent && context.actorId && matter.rounds.some(r => r.assistantId === context.actorId && r.changedFiles.length)) {
    denied('修改作者不能替代独立验收人。')
  }
  if (passed && matter.needsRepair && (check.purpose === 'repair' || check.purpose === 'retest') &&
      !matter.repairFiles?.length && !matter.deliveries.some(d => d.accepted)) conflict('请先完成本目标的实际修复，再提交修复与复验结果。')
  const versionNames = Object.keys(versions)
  if (!versionNames.length) reject('请先登记实际取证版本。')
  if (context.actorProjectId && (!Object.hasOwn(versions, context.actorProjectId) || !command.dependsOn.includes(context.actorProjectId))) {
    reject('成员取证须绑定本轮实际工程和检出版本。')
  }
  if (!command.dependsOn.length && versionNames.length > 1) {
    reject('请明确跨工程检查采用的版本依赖，独立检查须单独确认。')
  }
  assertNoStructuredSecrets('matter-evidence', JSON.stringify(command))
  for (const [name, version] of Object.entries(versions)) {
    // The runtime checked the live HEAD and file pins before this version-guarded mutation.
    if (!Object.hasOwn(matter.versions, name) || (name === context.actorProjectId && context.evidencePins &&
        command.files?.some(f => f.projectId === name && context.evidencePins?.[name + ':' + f.path])))
      changeVersion(matter, name, version)
  }
  const dependsOn = dependencies(matter, command.dependsOn.length ? command.dependsOn : versionNames)
  const planned = matter.plan?.steps.find(s => s.assistantId === context.actorId)
  if (passed && independent && planned?.independent) {
    for (const key of planned.needs) {
      const before = matter.plan?.steps.find(s => s.key === key)
      const task = before && currentTask(matter, before)
      if (!before || stepState(matter, before) !== '已核实') reject('上游依据已变化，请先复核后再验收。')
      if (!before.write || !task?.managed) continue
      if (!task.validation?.checkedHead || versions[before.projectId] !== task.validation.checkedHead ||
          task.changedFiles.some(path => !command.files?.some(f => f.projectId === before.projectId && f.path === path))) {
        reject('独立验收必须绑定本次写回的版本和实际变更文件。')
      }
    }
    const missing = requiredProofProjects(matter, planned).filter(id => !dependsOn.includes(id))
    if (missing.length) reject('独立验收仍缺上游工程的当前版本与证据。请核对 ' + missing.join('、'))
  }
  const adopted = Object.fromEntries(Object.entries(versions).filter(([name]) => dependsOn.includes(name)))
  const supplied = { names: dependsOn, files: command.files ?? [] }
  const gap = coverage(check, supplied)
  if (passed && !gap) retainSources(check, supplied)
  if (command.files?.some(file => !dependsOn.includes(file.projectId))) reject('请将每个取证文件的 projectId 列入 dependsOn，并在 versions 提供对应工程的实际版本。')
  if (dependsOn.some(name => matter.versions[name] !== versions[name])) {
    conflict('实际取证版本与当前依赖不符，请先核对采用的全部工程版本。')
  }
  const conflicting = check.status !== 'returned' && matter.evidence.some(item =>
    item.id === check.evidenceId && !item.stale && item.passed !== passed && item.source !== source &&
    item.environment === environment && item.steps === steps && isDeepStrictEqual(item.versions, adopted))
  const fresh = !matter.evidence.some(item => item.checkId === check.id &&
    item.actual === actual && item.passed === passed && item.source === source &&
    item.environment === environment && item.steps === steps && isDeepStrictEqual(item.versions, adopted))
  const evidenceId = uniqueId()
  if (context.evidencePins) (matter.pins ??= {})[evidenceId] = context.evidencePins
  const unavailable = matter.projectId && context.projectIds ? dependsOn.filter(name =>
    !context.projectIds!.includes(name) && !matter.verifiedLabels?.some(v =>
      v.name === name && v.value === versions[name] && v.checkIds.includes(check.id))) : []
  matter.evidence.push({
    files: command.files, unavailable, toolEventIds: context.toolEventIds, measured: context.measured,
    id: evidenceId, checkId: check.id, expected: check.expected, actual, passed, source, environment, steps,
    versions: adopted, dependsOn, independent, uncovered, at, stale: !!gap, assistantId: context.actorId ?? null,
    jobId: context.actorJobId ?? null, projectId: context.actorProjectId ?? null,
  })
  check.evidenceId = evidenceId
  check.status = gap ? 'stale' : passed && !conflicting ? 'passed' : 'failed'
  check.reason = gap ?? (conflicting ? '同一环境、步骤和版本的不同来源结论矛盾，请核对并复验。' : passed ? null : actual)
  if (gap) return
  const blockedProject = matter.rounds.find(item => item.jobId === matter.blockEvent)?.projectId
  if (fresh && (!blockedProject || blockedProject === context.actorProjectId ||
      dependsOn.some(name => name === blockedProject || matter.versionProjects[name] === blockedProject))) clearBlock(matter)
}

function allowScope(matter: MatterRecord, context: MatterContext, scope: MatterScope) {
  const planned = matter.plan?.steps.find(s => s.assistantId === scope.assistantId)
  if (matter.plan?.confirmation === 'required') denied('规则待确认，尚不能申请或批准写入。')
  if (planned && (planned.projectChanged || planned.projectId !== scope.projectId || planned.remaining || planned.readOnly || planned.independent)) {
    denied('请先核对接手人与工程。只读改派和独立验收不能申请写入。')
  }
  if (matter.proposedGoal || (matter.readOnly && matter.objective !== 'phased')) denied('事项明确限定只读，无法申请修改。')
  if (matter.deliveries.length || matter.deliveryAmbiguous) denied('已有同目标正式交付，请在原交付核对并办理写入。')
  if (!validScope(scope.scope)) reject('请指定单个相对文件或以 / 结尾的相对目录。')
  if (!context.memberIds.includes(scope.assistantId) || !context.canWrite?.(scope)) {
    denied('执行者、工程、检出或修改范围不符合当前权限。')
  }
}

export function updateDeliveries(matter: MatterRecord, lookup: (id: string) => MatterDelivery | null): boolean {
  const next = matter.deliveries.map(previous => {
    const live = lookup(previous.id)
    if (live?.id === previous.id) return live
    return { ...previous, accepted: false, status: 'unavailable', gaps: ['无法核对原交付，请检查权限和可用性。'] }
  })
  if (isDeepStrictEqual(matter.deliveries, next)) return false
  matter.deliveries = next
  return true
}

export function applyCommand(matter: MatterRecord, context: MatterContext, command: MatterCommand, at: string) {
  assertOpen(matter)
  const note = (message: string) => log(matter, at, command.action, message)
  switch (command.action) {
    case 'proposeSpec':
      proposeSpec(matter, context, command.document, at)
      break
    case 'transferReceipt': {
      const receipt = matter.receipts.find(r => r.batchId === command.batchId)
      const approval = context.transfer
      if (context.actorId || !receipt || !approval || approval.requestId !== command.requestId ||
          approval.digest !== command.digest || approval.recipientId !== command.recipientId ||
          approval.originalId !== receipt.recipientId || approval.batchId !== receipt.batchId ||
          !context.memberIds.includes(approval.recipientId) || ['processed','aborted'].includes(receipt.status)) {
        conflict('请由本机管理者核对原批次、接收人及共享内容。')
      }
      checkStart(matter, false)
      receipt.transfers = [...receipt.transfers ?? [], approval]
      note(approval.authorizedBy + ' 将批次 ' + receipt.batchId + ' 的回执从 ' + receipt.recipientId +
        ' 转交给 ' + approval.recipientId + '，共享内容摘要 ' + approval.digest + '。')
      break
    }
    case 'selectHome': {
      const selected = context.selectedHome
      if (context.actorId || !selected || selected.id !== command.homeId || selected.mapDigest !== command.mapDigest ||
          selected.members.some(p => p.checkout !== command.checkouts[command.projectIds.indexOf(p.projectId)]) ||
          !selected.members.some(p => p.projectId === matter.projectId) || matter.tasks.length || matter.changedFiles.length ||
          matter.rounds.some(r => !r.endedAt) || matter.invitations.some(i => i.status === 'active') ||
          matter.scopes.some(s => ['approved','pending'].includes(s.status)) || matter.deliveries.length)
        conflict('请在分工派出、授权写入及邀请专家前选择本事项工程。')
      matter.plan ??= planAfterHome(matter, context)
      if (matter.plan?.steps.some(step => step.projectId && !selected.members.some(p => p.projectId === step.projectId)))
        conflict('存在未选中的计划工程，请核对分工。')
      if (JSON.stringify(matter.home) !== JSON.stringify(selected)) {
        matter.home = selected
        matter.audience = { revision: (matter.audience?.revision ?? 0) + 1, members: [] }
      }
      note('从 ' + selected.name + ' 引用 ' + selected.members.map(p => p.name).join('、') + '。仍需核对接收范围和写入许可。')
      break
    }
    case 'reassignStep': {
      checkStart(matter, false)
      const { from, to, key, remaining, digest } = command
      const step = matter.plan?.steps.find(s => s.key === key)
      if (context.actorId || !matter.plan || !step || step.assistantId !== from || !context.capability ||
          !matter.audience?.members.some(row => row.id === to && row.digest === digest))
        conflict('分工或接收范围已变化，请重新核对。')
      const issue = handoffIssue(matter, step)
      if (issue) conflict(issue)
      if (to === matter.hostId || !context.memberIds.includes(to) || matter.unavailableMemberIds.includes(to) ||
          context.roles?.[to] !== step.role || context.coordinationOnlyIds?.includes(to) ||
          matter.plan.steps.some(s => s.assistantId === to || s.replaced.includes(to)) ||
          (matter.projectId && context.projectsByMember?.[to] !== step.projectId) ||
          matter.scopes.some(s => s.assistantId === to && ['pending','approved'].includes(s.status)) ||
          !context.capability(to) || !capableMembers([to], step.role, matter.goal, context.capability, true).ready.length)
        conflict('请选择同工程、同职责且可独立接手的已授权成员。')
      assertNoStructuredSecrets('matter-handoff', remaining)
      const task = currentTask(matter, step)
      if (task) matter.acknowledgedFailures.push('task:' + task.id + '/' + task.attempt)
      step.priorTasks = matter.tasks.map(t => t.id)
      step.excludedEvidence = matter.evidence.map(e => e.id)
      step.replaced.push(from)
      matter.recipientIds = [...new Set(matter.recipientIds.map(id => id === from ? to : id))]
      matter.unavailableMemberIds = matter.unavailableMemberIds.filter(id => id !== from)
      step.assistantId = to
      step.pinned = true
      step.handoff = remaining
      // An automatically reassigned reader remains limited to reading.
      if (step.remaining) step.readOnly = true
      delete step.remaining
      matter.plan.revision++
      matter.takenOver = true
      note('用户将剩余工作从 ' + from + ' 交给 ' + to + '。保留原回执，等待恢复主持，写入另行申请。')
      break
    }
    case 'confirmRecipients':
      if (context.actorId || !context.chooseAudience) conflict('仅本机管理者可核对接收范围。')
      matter.audience = context.chooseAudience(matter, command.audience)
      matter.revokedRecipientIds = matter.revokedRecipientIds?.filter(id => !matter.audience?.members.some(r => r.id === id))
      note('确认第 ' + matter.audience.revision + ' 版接收范围，包含 ' + matter.audience.members.map(p => p.name).join('、'))
      break
    case 'confirmRules':
      if (matter.preparation || command.proposalDigest || command.pendingChecks) {
        adoptProposal(matter, context, command, at)
        const plan = makePlan(matter, context, matter.goal, matter.recipientIds)
        if (!plan || !plan.steps.some(s => s.write)) conflict('没有符合本次范围的研发分工，请核对工程及成员。')
        plan.confirmation = 'confirmed'
        matter.plan = plan
        publishSources(matter, context)
        const proposal = matter.preparation!.proposal!
        for (const id of command.pendingChecks ?? []) {
          const q = proposal.document.questions.find(q => q.checkId === id)
          if (!q || !askRule(matter, at, q.question + ' 建议采用：' + q.recommendation, id))
            conflict('问题与当前采用版不符，请核对受影响的范围。')
        }
        if (command.defer) matter.deferred = true
        break
      }
      if (context.actorId || !matter.plan || matter.plan.confirmation !== 'required' || matter.plan.revision !== command.revision ||
          matter.plan.steps.some(s => s.role === 'spec' && stepState(matter,s) !== '已核实')) conflict('请先核实当前版本的规则成果。')
      matter.plan.confirmation = 'confirmed'
      // The same Spec member may deliver rules and a prototype. Its accepted, read-only
      // rules receipt cannot be reused as proof that a new prototype was delivered.
      if (channelWork(matter.goal).prototypeBySpec && !explicitReadOnly(matter.goal)) {
        for (const step of matter.plan.steps.filter(s => s.role === 'spec')) {
          step.priorTasks = matter.tasks.map(t => t.id)
          step.excludedEvidence = matter.evidence.filter(e => e.assistantId === step.assistantId).map(e => e.id)
          step.write = true
          step.readOnly = false
          step.gated = true
        }
        matter.plan.revision++
      }
      if (command.defer) {
        matter.deferred = true
        note('等待限时计划或用户恢复，暂不接续分工。')
      }
      note('用户确认第 ' + command.revision + ' 版规则，未授予任何写入权限。')
      break
    case 'adoptProject':
      if (context.actorId || matter.projectId || command.projectId !== context.projectId ||
          matter.rounds.some(r => ['running','waiting'].includes(r.status)) ||
          matter.tasks.some(t => ['queued','running','waiting_children','waiting_human','unverifiable','canceling'].includes(t.status))) {
        conflict('仅可在本事项无在途分工时首次采用当前主工程。请重新核对。')
      }
      matter.projectId = context.projectId
      if (matter.preparation && !matter.preparation.adopted) {
        matter.preparation.projectId = matter.projectId
        matter.plan = makePlan(matter, context, matter.goal, matter.recipientIds)
      }
      publishSources(matter, context)
      for (const step of matter.plan?.steps ?? []) step.projectId = context.projectsByMember?.[step.assistantId] ?? context.projectId
      note('用户为本事项选择主工程 ' + context.projectId + '。保留原材料，写入仍需另行核对。')
      break
    case 'create':
      if (!availableHost(context, matter.hostId)) conflict('协调员无法主持协作，请先更换。')
      addChecks(matter, command.checks ?? [])
      publishSources(matter, context)
      matter.signoff = command.signoff ?? matter.signoff
      matter.readOnly ||= command.readOnly ?? false
      if (command.readOnly && matter.needsRepair) {
        matter.objective = 'conflict'
        matter.proposedGoal = command.goal
      }
      break
    case 'unlockRepair':
      if (context.channelReadOnly) denied('本频道只读，不能解除写入限制。')
      if (matter.objective !== 'conflict' || !matter.proposedGoal) conflict('当前没有待解除的只读限制。')
      upgrade(matter, matter.proposedGoal, at)
      note('用户解除全程只读并确认升级，仍需逐项批准写入。')
      break
    case 'narrowGoal':
      if (matter.specSource) conflict('请另开只读事项定位原因，本次仍保留确认版的验收条款。')
      if (!matter.needsRepair && matter.objective !== 'conflict') conflict('没有可调整的修复目标。')
      narrow(matter, at)
      note('已确认仅保留定位，未验收修复。')
      break
    case 'addRepair':
      if (matter.objective !== 'clarifying') conflict('当前没有待澄清的修复目标。')
      if (matter.readOnly) {
        matter.objective = 'conflict'
        matter.proposedGoal = '修复该缺陷并按原步骤复验'
        note('请先明确解除全程只读限制。')
      } else upgrade(matter, '修复该缺陷并按原步骤复验', at)
      break
    case 'keepGoal':
      if (matter.objective === 'clarifying') {
        matter.proposedGoal = undefined
        matter.objective = 'diagnosis'
        note('只问可行性，保留原定位目标。未启动修复。')
        break
      }
      if (matter.objective !== 'narrowing') conflict('没有待取消的目标变更。')
      matter.proposedGoal = undefined
      matter.objective = matter.readOnly ? 'phased' : 'repair'
      note('保留原修复目标。')
      break
    case 'withdrawScope': {
      const selected = matter.scopes.filter(s => command.scopeIds.includes(s.id))
      if (selected.length !== new Set(command.scopeIds).size || selected.some(s => s.withdrawnAt ||
          !['pending', 'rejected'].includes(s.status) || repairScope(s) || matter.needsRepair)) {
        conflict('只能撤回非必要的待确认或已拒绝动作，必要修复仍需补齐授权。')
      }
      for (const s of selected) {
        if (s.status === 'pending') note('拒绝修改 ' + s.projectId + '/' + s.scope)
        s.status = 'rejected'
        s.decidedAt ??= at
        s.withdrawnAt = at
        s.withdrawal = command.reason
        note('撤回 ' + s.projectId + '/' + s.scope + '：' + command.reason)
      }
      if (!pendingScope(matter) && /授权|写入|许可|审批/.test(matter.budget.blockReason ?? '')) clearBlock(matter)
      break
    }
    case 'finish':
      if (!matter.takenOver || !readyToClose(matter)) conflict('接管中仍有缺口，暂不能手动收尾。')
      matter.takenOver = false
      note('用户仅要求重判已有结果，不启动执行。')
      break
    case 'verifySources':
      denied('原件核验由工作台自动执行。')
    case 'confirmSource': {
      const { name, value, source, checkIds } = command
      if (context.projectIds?.includes(name) || matter.rounds.some(r => r.projectId === name) || matter.projectId === name ||
          matter.versions[name] !== value || checkIds.some(id => !matter.checks.some(c => c.id === id))) {
        conflict('仅能对照非工程原件确认当前版本与适用条件，不能替代工程核对。')
      }
      assertNoStructuredSecrets('matter-source', source)
      if (!context.evidencePins?.[source]) denied('无法读取原件，不能确认版本。')
      const pins = matter.pins ??= {}
      pins['label:' + at + ':' + name] = context.evidencePins
      const confirmedBy = context.actorId ?? context.principal ?? '本机授权用户'
      const labels = matter.verifiedLabels ??= []
      labels.push({ name, value, source, checkIds, at, confirmedBy })
      for (const e of matter.evidence) {
        if (!e.stale && e.versions[name] === value && checkIds.includes(e.checkId)) e.unavailable = e.unavailable?.filter(v => v !== name)
      }
      note(confirmedBy + '对照原件确认 ' + name + ' ' + value + '，适用 ' + checkIds.length + ' 项。')
      break
    }
    case 'independentGoal': {
      if (matter.specSource) conflict('请另开独立事项，不能直接改写确认版的验收条件。')
      if (matter.proposedGoal) conflict('请先确认本事项当前目标。')
      if (!matter.deliveryAmbiguous || !context.matchingDeliveries || command.goal.length < 4 ||
          !instructionText(command.goal).replace(/独立|另建|事项|目标|修复|跟进|改名|重新|新建|[\s，。]/g, '').trim() ||
          context.matchingDeliveries(command.goal).length || command.goal === matter.goal) conflict('请说明不同的业务对象和独立交付目标。')
      matter.originalGoal ??= matter.goal
      matter.goal = command.goal
      matter.candidates = []
      matter.deliveryAmbiguous = false
      for (const s of matter.scopes) {
        s.status = 'revoked'
        s.withdrawnAt = at
        s.withdrawal = '独立目标重新申请'
      }
      note('原检查留作历史，重新明确独立目标的验收条件：' + matter.checks.map(c => c.expected).join('、'))
      matter.checks = []
      matter.verifiedLabels = []
      matter.repairFiles = []
      matter.needsRepair = false
      matter.objective = undefined
      if (requiresRepair(command.goal)) {
        if (matter.readOnly) {
          matter.objective = 'conflict'
          matter.proposedGoal = command.goal
        } else upgrade(matter, command.goal, at, phasedRepair(command.goal))
      } else matter.readOnly ||= explicitReadOnly(command.goal)
      note('用户确认独立目标：' + command.goal)
      break
    }
    case 'takeover':
      if (matter.takenOver) conflict('此事项已由用户接管。')
      matter.takenOver = true
      note('用户接管，已启动的轮次保留，暂停新自动工作。')
      break
    case 'resume': {
      if (!matter.deferred && !matter.takenOver && !matter.hostUnavailable) {
        const step = matter.plan?.steps.find(s => s.independent)
        const review = step && returnedReview(matter,step,Date.parse(at))
        if (!review || matter.rounds.some(r => !r.endedAt))
          conflict('此事项没有可补办的独立核对，也未处于接管或主持暂停状态。')
        if (matter.budget.maxRounds - matter.budget.usedRounds <= 2)
          conflict('剩余自动轮次不足以补办核对、汇总并启动验证。')
        checkStart(matter,true)
        note('仅接续原独立核对 ' + review.task.id + '，保留原退回、研发成果和其他阻塞。')
        break
      }
      matter.deferred = false
      if (!availableHost(context, matter.hostId)) conflict('原主持仍不可用，请先移交。')
      matter.hostUnavailable = false
      const other = pendingScope({ ...matter, scopes: matter.scopes.filter(s => !held(matter, s.assistantId)) })
      if (matter.proposedGoal || other || matter.deliveryAmbiguous || matter.unavailableMemberIds.length) {
        conflict('执行范围、交付归属或指定成员仍待确认，保持暂停。')
      }
      if (!readyToClose(matter)) checkStart({ ...matter, takenOver: false }, true)
      matter.takenOver = false
      note('用户恢复主持，保留原预算与已完成工作。')
      break
    }
    case 'terminate':
      if (command.withdraw) {
        if (!matter.isolation) conflict('本事项没有可撤回的隔离授权。')
        matter.isolation.revokedAt = at
        for (const scope of matter.scopes.filter(s => s.status === 'approved' || s.status === 'pending')) {
          scope.status = 'revoked'
          scope.decidedAt = at
        }
        note('已撤回本次许可，正在核对在途执行。')
      }
      matter.status = 'stopping'
      note('已请求终止此事项，待核实关联执行是否全部退出。独立交付不受影响。')
      break
    case 'handover':
      if (matter.hostId === command.hostId || !availableHost(context, command.hostId)) conflict('请指定其他仍能主持的频道成员。')
      note('主持由 ' + matter.hostId + ' 移交给 ' + command.hostId + '。保留原回执接收者。')
      matter.roleRevision = (matter.roleRevision ?? 0) + 1
      matter.hostId = command.hostId
      matter.hostUnavailable = false
      break
    case 'summarize':
      checkStart(matter, !command.manual)
      if (!command.manual && !unprocessed(matter).length) conflict('暂无待处理回执。')
      if (matter.rounds.some(item => item.batchId && !item.endedAt)) conflict('已有回执正在处理。')
      note(command.manual ? '用户请求手动汇总一步。' : '用户请求仅恢复汇总。')
      break
    case 'budget': {
      if (!command.addRounds && !command.addMinutes) reject('请输入要追加的轮次或活跃分钟数。')
      const b = matter.budget
      const rounds = b.maxRounds + (command.addRounds ?? 0)
      const ms = b.maxActiveMs + (command.addMinutes ?? 0) * 60_000
      if (!Number.isSafeInteger(rounds) || !Number.isSafeInteger(ms)) reject('追加预算超出允许的数值范围。')
      note('自动轮次 ' + b.maxRounds + ' → ' + rounds + '，活跃分钟 ' + b.maxActiveMs / 60_000 + ' → ' + ms / 60_000 + '。')
      b.maxRounds = rounds
      b.maxActiveMs = ms
      break
    }
    case 'decision':
      if (command.keepRuleId || matter.ruleQuestion) {
        if (context.actorId || !command.keepRuleId || command.continueLocated) conflict('请针对原问题明确决定。')
        keepRule(matter,at,command.keepRuleId,command.reason,command.requestId,context.principal)
        break
      }
      if (command.continueLocated) {
        checkStart(matter, true)
        const selected = new Set(command.continueLocated)
        const rows = returnedInspections(matter).filter(row => selected.has(row.task.id))
        if (context.actorId || !context.capability || rows.length !== selected.size)
          conflict('原定位结果或许可范围已变化，请重新核对。')
        for (const { step, task } of rows) {
          if (context.projectsByMember?.[step.assistantId] !== step.projectId ||
              !capableMembers([step.assistantId], step.role, matter.goal, context.capability, true).ready.length)
            conflict('原成员或工程已变化，未继续实施。')
          // A new execute request has its own idempotency key. Leave other
          // steps, their receipts and the original write grants untouched.
          step.priorTasks = matter.tasks.map(t => t.id)
          matter.acknowledgedFailures.push('task:' + task.id + '/' + task.attempt)
        }
        note('用户确认原定位并继续实施 ' + rows.map(row => row.task.id).join('、') + '。' + command.reason)
        break
      }
      matter.acknowledgedFailures.push(...unresolved(matter))
      clearBlock(matter)
      note('用户补充决定：' + command.reason)
      break
    case 'block':
      if (command.checkId && matter.specSource && askRule(matter,at,command.reason,command.checkId)) break
      if (matter.budget.blockedCount >= matter.budget.blockLimit || matter.blockEvent === (context.actorJobId ?? command.requestId)) break
      recordBlock(matter, command.reason, context.actorJobId ?? command.requestId)
      note('受阻：' + command.reason + (budgetStop(matter) ?? ''))
      break
    case 'observe': {
      if (context.actorId || !context.principal) denied('仅本人可在原回执提交体验记录。')
      if (!matter.specSource || !matter.isolation || !isolatedProof(matter) || matter.isolation.suspended ||
          matter.isolation.verifying || matter.ruleQuestion || matter.proposedGoal || matter.writeHolds?.length ||
          matter.sourceChange || matter.checkingSources || matter.rounds.some(r => !r.endedAt) ||
          Date.parse(matter.isolation.expiresAt) <= Date.parse(at))
        conflict('受测版本或本次许可已变化，请重新核对。')
      const row = experienceItems(matter).find(row => row.check.id === command.checkId)
      if (!row || row.who !== 'self') denied('此条款不接受代签或补录。')
      if (row.observation || !row.proof?.combination || row.proof.id !== command.evidenceId)
        conflict('该条款已有反馈或受测版本已变化，请刷新原回执。')
      assertNoStructuredSecrets('matter-experience', command.note)
      const observations = matter.observations ??= []
      observations.push({ checkId: row.check.id, expected: row.check.expected, evidenceId: row.proof.id,
        combination: row.proof.combination.digest, specDigest: matter.specSource.version, operator: context.principal,
        at, outcome: command.outcome, note: command.note })
      note(context.principal + ' · ' + row.check.id + ' · 受测版本 ' + row.proof.combination.digest.slice(0,10) +
        (command.outcome === 'passed' ? ' 已体验通过。' : ' 体验有问题，已退回。'))
      break
    }
    case 'signoff':
      matter.signoff = command.signoff
      note('已调整轻量事项报结方式：' + command.signoff)
      break
    case 'sign':
      if (!readyToClose(matter)) conflict('必要工作、证据、审批、回执或正式验收仍未收齐，无法签收。')
      complete(matter, at, true)
      break
    case 'return': {
      const selected = matter.checks.filter(check => command.checkIds.includes(check.id))
      if (selected.length !== new Set(command.checkIds).size || selected.some(check => !check.evidenceId)) {
        reject('请选择本事项已有取证记录的验收项。')
      }
      for (const check of selected) {
        check.status = 'returned'
        check.reason = command.reason
      }
      note('退回复验「' + selected.map(item => item.expected).join('、') + '」：' + command.reason)
      break
    }
    case 'invite': {
      const { assistantId, purpose, brief, evidenceIds, expiresAt } = command
      if (context.memberIds.includes(assistantId) || !context.canInvite?.(assistantId)) denied('仅可邀请当前可用的频道外专家。')
      if (Date.parse(expiresAt) <= Date.parse(at)) reject('邀请有效期必须晚于当前时间。')
      if (matter.invitations.some(item => item.assistantId === assistantId && item.status === 'active')) conflict('已有有效邀请，请先撤销再调整共享范围。')
      assertNoStructuredSecrets('matter-invitation', purpose + '\n' + brief)
      for (const evidenceId of evidenceIds) {
        const e = matter.evidence.find(item => item.id === evidenceId)
        if (!e || e.stale || !context.canShare?.(assistantId, e)) denied('所选证据已过期或无权共享。')
        assertNoStructuredSecrets('matter-shared-evidence', JSON.stringify(e))
      }
      matter.invitations.push({
        id: uniqueId(), assistantId, purpose, brief, evidenceIds: [...new Set(evidenceIds)],
        expiresAt, createdAt: at, revokedAt: null, status: 'active',
      })
      note('用户同意邀请 ' + assistantId + '，仅共享指定简报和 ' + evidenceIds.length + ' 份证据。')
      break
    }
    case 'revokeInvite': {
      const invite = matter.invitations.find(item => item.id === command.invitationId)
      if (!invite || invite.status !== 'active') conflict('指定邀请已失效。')
      invite.status = 'revoked'
      invite.revokedAt = at
      note('已撤销对 ' + invite.assistantId + ' 的邀请，既有回报保留。')
      break
    }
    case 'requestScope': {
      const { assistantId, projectId, scope, impact, checkout } = command
      const item: MatterScope = {
        id: uniqueId(), assistantId, projectId, scope, impact, checkout,
        purpose: (matter.needsRepair || /修复|修好|修正/.test(impact)) && !/仅记录|只记录|仅写|只写|顺手|诊断日志|排查日志/.test(impact) ? 'repair' : 'other',
        status: 'pending', requestedAt: at, decidedAt: null,
      }
      allowScope(matter, context, item)
      if (matter.scopes.some(s => s.withdrawnAt && s.assistantId === assistantId && s.projectId === projectId &&
          s.scope === scope && s.impact === impact && context.actorId)) denied('该动作已撤回，不能重复申请。')
      if (matter.scopes.some(other => (other.status === 'pending' || other.status === 'approved') &&
          other.assistantId === assistantId && other.projectId === projectId &&
          other.checkout === checkout && scopeCovers(other.scope, scope))) {
        conflict('此范围已获许可或正在等待确认。')
      }
      matter.scopes.push(item)
      note('申请修改 ' + projectId + ' 中的 ' + scope + '。')
      break
    }
    case 'approveScope':
    case 'rejectScope':
    case 'revokeScope': {
      if (command.action === 'approveScope' && (matter.plan?.missingReviewer || matter.preparation && !matter.preparation.adopted))
        conflict('需先确认本版材料及独立验收人，原分工可以继续只读核对。')
      if (command.action === 'approveScope' && command.isolation) {
        if (!context.isolation || context.isolation.digest !== command.isolation.digest || context.actorId ||
            context.isolation.id !== command.requestId || command.defer || command.sharedFiles || command.signoff ||
            matter.isolation?.verifying || matter.isolation?.revokedAt || matter.takenOver || matter.deferred ||
            matter.rounds.some(r => !r.endedAt) || matter.writeHolds?.length || matter.sourceChange || matter.proposedGoal)
          conflict('本次分工、验证范围或在途状态已变化，请重新核对。')
        matter.isolation = context.isolation
        if (context.isolation.reuseProjectIds?.length)
          note('下列工程仅验证与复用分支，不授权修改：' + context.isolation.reuseProjectIds.join('、'))
        note((context.isolation.independent ? '获准独立实测。' : '独立实测尚未获准。') +
          (context.isolation.background ? '本次可在本机后台继续。' : '本次仅在前台继续。') + '有效期至 ' + context.isolation.expiresAt)
      } else if (!command.scopeIds.length) reject('请选择本次需要确认的范围。')
      if (command.action === 'revokeScope' && matter.isolation)
        matter.isolation.suspended = '已撤销所选修改许可。原组合不再用于新工作，请重新核对范围和受测版本。'
      const selected = matter.scopes.filter(scope => command.scopeIds.includes(scope.id))
      const before = command.action === 'revokeScope' ? 'approved' : 'pending'
      if (selected.length !== new Set(command.scopeIds).size || selected.some(scope => scope.status !== before)) {
        conflict('原申请状态已变化，请重新核对。')
      }
      const files = command.sharedFiles
      if (files && (command.action !== 'approveScope' ||
          selected.some(s => s.assistantId !== selected[0].assistantId || s.projectId !== selected[0].projectId ||
            s.checkout !== selected[0].checkout) ||
          files.some(path => path.endsWith('/') || !selected.some(s => scopeCovers(s.scope,path))))) {
        denied('请只列出本次同一成员、同一工程和检出范围内可共享的具体文件。')
      }
      for (const scope of selected) {
        if (command.action === 'approveScope') {
          if (files) scope.sharedFiles = [...new Set(files.filter(path => scopeCovers(scope.scope,path)))]
          if (held(matter, scope.assistantId)) conflict('已临时停写，不能批准此范围。请先核对恢复决定。')
          allowScope(matter, context, scope)
          for (const grant of matter.scopes) {
            if (grant.status !== 'approved' || grant.assistantId !== scope.assistantId ||
                grant.projectId !== scope.projectId || grant.checkout === scope.checkout) continue
            grant.status = 'revoked'
            grant.decidedAt = at
            note('工程已有新检出，原检出许可已失效。')
          }
        }
        scope.status = command.action === 'approveScope' ? 'approved' : command.action === 'rejectScope' ? 'rejected' : 'revoked'
        scope.decidedAt = at
      }
      if (command.action === 'approveScope' && matter.objective === 'phased') {
        if (!matter.checks.some(c => c.purpose === 'diagnosis' && c.status === 'passed' &&
            matter.evidence.some(e => e.id === c.evidenceId && !e.stale && !e.unavailable?.length))) conflict('请先核实定位结论与方案。')
        matter.objective = 'repair'
        matter.readOnly = false
        note('用户确认修复方案并批准所列修改。')
      }
      if (command.action === 'approveScope' && !pendingScope(matter) &&
          /授权|写入|许可|审批/.test(matter.budget.blockReason ?? '')) clearBlock(matter)
      if (command.action === 'approveScope' && command.defer) {
        if (!matter.plan) conflict('请先建立分工计划。')
        matter.deferred = true
        note('保留本次许可，等待限时自动化计划或用户明确恢复。')
      }
      if (command.action === 'approveScope' && command.signoff) matter.signoff = command.signoff
      const action = command.action === 'approveScope' ? '批准' : command.action === 'rejectScope' ? '拒绝' : '撤销'
      const writes = selected.filter(s => command.action !== 'approveScope' || !matter.isolation?.reuseProjectIds?.includes(s.projectId))
      if (writes.length) note('用户' + action + '修改许可：' + writes.map(item => item.projectId + '/' + item.scope).join('、'))
      break
    }
    case 'requireSources':
    case 'proposeSource':
    case 'keepSource':
    case 'replaceSource':
      sourceDecision(matter, context, command, at)
      break
    case 'checks':
      addChecks(matter, command.checks)
      publishSources(matter, context)
      note('已补充验收条件。')
      break
    case 'version':
      changeVersion(matter, command.name, command.value, command.dependsOn)
      if (context.actorProjectId) matter.versionProjects[command.name] = context.actorProjectId
      note('登记版本 ' + command.name + ' ' + command.value)
      break
    case 'evidence':
      addEvidence(matter, context, command, at)
      note('已登记验收证据：' + command.source)
      break
    case 'linkDelivery': {
      const delivery = context.delivery?.(command.deliveryId)
      if (!delivery || delivery.id !== command.deliveryId) denied('未找到有权引用的正式交付。')
      if (matter.deliveryAmbiguous && !context.matchingDeliveries?.(matter.goal).some(item => item.id === delivery.id)) {
        conflict('请从同目标交付中确认归属。')
      }
      if (!matter.deliveries.some(item => item.id === delivery.id)) matter.deliveries.push(delivery)
      matter.deliveryAmbiguous = false
      matter.candidates = []
      note('关联原交付「' + delivery.title + '」，签收以原交付的验收结果为准。')
      break
    }
  }
}
