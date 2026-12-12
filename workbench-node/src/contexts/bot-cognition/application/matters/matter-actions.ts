import { isDeepStrictEqual } from 'node:util'
import type { MatterCommand, MatterDelivery, MatterScope } from '../../../../protocol/contracts/bot-matter.js'
import { assertNoStructuredSecrets, normalizeForSuppression } from '../../domain/bot-memory-security.js'
import type { MatterRecord } from '../../infrastructure/bot-cognition-repositories.js'
import { availableHost, type MatterContext } from './matter-selection.js'
import {
  assertOpen, budgetStop, checkStart, complete, conflict, denied, log, pendingScope, readyToClose, reject,
  scopeCovers, uniqueId, unprocessed, unresolved, validScope,
} from './matter-state.js'

function addChecks(matter: MatterRecord, checks: string[]) {
  for (const expected of new Set(checks)) {
    if (matter.checks.some(item => item.expected === expected)) continue
    matter.checks.push({ id: uniqueId(), expected, status: 'pending', evidenceId: null, reason: null })
  }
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
  for (const evidence of matter.evidence) {
    if (evidence.stale || !evidence.dependsOn.includes(name)) continue
    evidence.stale = true
    const check = matter.checks.find(item => item.evidenceId === evidence.id)
    if (!check || check.status === 'returned') continue
    check.status = 'stale'
    check.reason = name + ' 已换版，请核对依赖并复验。'
  }
  matter.versions[name] = value
  matter.versionDependencies[name] = edges
}

function addEvidence(
  matter: MatterRecord, context: MatterContext, command: Extract<MatterCommand, { action: 'evidence' }>, at: string,
) {
  const check = matter.checks.find(item => item.id === command.checkId)
  if (!check) reject('验收项不属于此事项。')
  const { actual, passed, source, environment, steps, versions, independent, uncovered } = command
  const versionNames = Object.keys(versions)
  if (!versionNames.length) reject('请先登记实际取证版本。')
  if (context.actorProjectId && (!Object.hasOwn(versions, context.actorProjectId) || !command.dependsOn.includes(context.actorProjectId))) {
    reject('成员取证须绑定本轮实际工程和检出版本。')
  }
  if (!command.dependsOn.length && !independent && versionNames.length > 1) {
    reject('请明确跨工程检查采用的版本依赖，独立检查须单独确认。')
  }
  if (/跨(?:仓|工程|项目)|联调|前后端/.test(check.expected) && new Set(command.dependsOn).size < 2) {
    reject('跨工程验收项需要分别登记实际参与的工程版本。')
  }
  assertNoStructuredSecrets('matter-evidence', JSON.stringify(command))
  for (const [name, version] of Object.entries(versions)) {
    if (!Object.hasOwn(matter.versions, name)) changeVersion(matter, name, version)
  }
  const dependsOn = dependencies(matter, command.dependsOn.length || independent ? command.dependsOn : versionNames)
  if (dependsOn.some(name => matter.versions[name] !== versions[name])) {
    conflict('实际取证版本与当前依赖不符，请先核对采用的全部工程版本。')
  }
  const conflicting = check.status !== 'returned' && matter.evidence.some(item =>
    item.id === check.evidenceId && !item.stale && item.passed !== passed && item.source !== source &&
    item.environment === environment && item.steps === steps && isDeepStrictEqual(item.versions, versions))
  const fresh = !matter.evidence.some(item => item.checkId === check.id &&
    item.actual === actual && item.passed === passed && item.source === source &&
    item.environment === environment && item.steps === steps && isDeepStrictEqual(item.versions, versions))
  const evidenceId = uniqueId()
  matter.evidence.push({
    id: evidenceId, checkId: check.id, expected: check.expected, actual, passed, source, environment, steps,
    versions, dependsOn, independent, uncovered, at, stale: false, assistantId: context.actorId ?? null,
    jobId: context.actorJobId ?? null, projectId: context.actorProjectId ?? null,
  })
  check.evidenceId = evidenceId
  check.status = passed && !conflicting ? 'passed' : 'failed'
  check.reason = conflicting ? '同一环境、步骤和版本的不同来源结论矛盾，请核对并复验。' : passed ? null : actual
  const blockedProject = matter.rounds.find(item => item.jobId === matter.blockEvent)?.projectId
  if (fresh && (!blockedProject || blockedProject === context.actorProjectId ||
      dependsOn.some(name => name === blockedProject || matter.versionProjects[name] === blockedProject))) clearBlock(matter)
}

function allowScope(matter: MatterRecord, context: MatterContext, scope: MatterScope) {
  if (matter.readOnly) denied('事项明确限定只读，无法申请修改。')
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
    case 'create':
      if (!availableHost(context, matter.hostId)) conflict('默认助手无法主持协作，请先更换。')
      addChecks(matter, command.checks ?? [])
      matter.signoff = command.signoff ?? matter.signoff
      matter.readOnly ||= command.readOnly ?? false
      break
    case 'takeover':
      if (matter.takenOver) conflict('此事项已由用户接管。')
      matter.takenOver = true
      note('用户接管，已启动的轮次保留，暂停新自动工作。')
      break
    case 'resume': {
      if (!matter.takenOver && !matter.hostUnavailable) conflict('此事项未处于接管或主持暂停状态。')
      if (!availableHost(context, matter.hostId)) conflict('原主持仍不可用，请先移交。')
      matter.hostUnavailable = false
      if (pendingScope(matter) || matter.deliveryAmbiguous || matter.unavailableMemberIds.length) {
        conflict('执行范围、交付归属或指定成员仍待确认，保持暂停。')
      }
      if (!readyToClose(matter)) checkStart({ ...matter, takenOver: false }, true)
      matter.takenOver = false
      note('用户恢复主持，保留原预算与已完成工作。')
      break
    }
    case 'terminate':
      matter.status = 'stopping'
      note('已请求终止此事项，待核实关联执行是否全部退出。独立交付不受影响。')
      break
    case 'handover':
      if (matter.hostId === command.hostId || !availableHost(context, command.hostId)) conflict('请指定其他仍能主持的频道成员。')
      note('主持由 ' + matter.hostId + ' 移交给 ' + command.hostId + '。保留原回执接收者。')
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
      matter.acknowledgedFailures.push(...unresolved(matter))
      clearBlock(matter)
      note('用户补充决定：' + command.reason)
      break
    case 'block':
      recordBlock(matter, command.reason, context.actorJobId ?? command.requestId)
      note('受阻：' + command.reason + (budgetStop(matter) ?? ''))
      break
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
        status: 'pending', requestedAt: at, decidedAt: null,
      }
      allowScope(matter, context, item)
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
      const selected = matter.scopes.filter(scope => command.scopeIds.includes(scope.id))
      const before = command.action === 'revokeScope' ? 'approved' : 'pending'
      if (selected.length !== new Set(command.scopeIds).size || selected.some(scope => scope.status !== before)) {
        conflict('原申请状态已变化，请重新核对。')
      }
      for (const scope of selected) {
        if (command.action === 'approveScope') {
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
      if (command.action === 'approveScope' && command.signoff) matter.signoff = command.signoff
      const action = command.action === 'approveScope' ? '批准' : command.action === 'rejectScope' ? '拒绝' : '撤销'
      note('用户' + action + '修改许可：' + selected.map(item => item.projectId + '/' + item.scope).join('、'))
      break
    }
    case 'checks':
      addChecks(matter, command.checks)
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
      note('关联原交付「' + delivery.title + '」，签收以原交付的验收结果为准。')
      break
    }
  }
}
