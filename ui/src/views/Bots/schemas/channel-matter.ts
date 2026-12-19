import { isolatedProof } from '@yss/protocol/contracts/bot-channel-plan.js'
import { experienceItems } from '@yss/protocol/contracts/bot-matter-experience.js'
import type { ChannelMatter, MatterStatus, MatterCheck, MatterScope, MatterEvidence } from '@/services/workbench-matters'
import { assistantLabel, type Assistant } from '@/services/workbench-bots'

export const matterStatusLabels: Record<MatterStatus, string> = {
  pending: '待处理', running: '执行中', authorization: '待确认', blocked: '受阻', takenOver: '已接管',
  summary: '待汇总', recheck: '待复验', signoff: '历史意见', stopping: '停止待核对', terminated: '已终止', completed: '已办结',
}
export const checkLabels: Record<MatterCheck['status'], string> = {
  pending: '待验证', passed: '已通过', failed: '未通过', stale: '旧版', returned: '待复验',
}
export function uncoveredNote(entry:MatterEvidence) {
  const note = entry.uncovered?.trim()
  if (note && !/^(?:未说明|无|暂无|无未覆盖项|无遗漏|全部覆盖|none|n\/a)[。.]?$/i.test(note)) return note
}
export const scopeLabels: Record<MatterScope['status'], string> = {
  pending: '待确认', approved: '已批准', rejected: '已拒绝', revoked: '已撤销',
}
export { needsDecision } from '@yss/protocol/contracts/bot-channel-activity.js'

export function registeredVersion(source: { edition?: number; businessEdition?: number; version: string }) {
  const business = source.businessEdition ? '第 ' + source.businessEdition + ' 版' : ''
  const recorded = source.edition ? '登记 ' + source.edition : '确认版 ' + source.version.slice(0, 10)
  return business ? business + ' · ' + recorded : recorded
}

export function matterVersion(item: ChannelMatter) {
  const source = item.specSource
  if (!source) return ''
  return item.preparation && source.edition ? '第 ' + source.edition + ' 版' : registeredVersion(source)
}

export function matterName(item: ChannelMatter, items: ChannelMatter[] = []) {
  if (item.specSource) {
    const source = item.specSource
    const title = item.displayTitle || source.title
    const label = title + ' · ' + matterVersion(item)
    const peers = items.filter(row => row.id !== item.id && row.specSource?.specId === source.specId &&
      row.specSource.version === source.version && (row.displayTitle || row.specSource.title) === title)
    if (!peers.length) return label
    const scope = (row: ChannelMatter) => {
      const roles = row.plan?.steps.filter(s => s.write).map(s => s.role)
      return roles?.includes('frontend') ? roles.includes('backend') ? '前后端' : '前端' :
        roles?.includes('backend') ? '后端' : row.readOnly ? '只读' : '协作'
    }
    const side = scope(item)
    return label + ' · ' + side + (peers.some(row => scope(row) === side) ? ' · #' + item.id.slice(0,8) : '')
  }
  const title = item.displayTitle
  const text = item.goal.replace(/\s+/g, ' ').trim()
  const fallback = Array.from(text).slice(0, 16).join('')
  if (title && !items.some(row => row.id !== item.id && row.displayTitle === title)) return title
  return (title || fallback + (fallback === text ? '' : '…')) + ' · #' + item.id.slice(0, 8)
}

export function suggestTitle(goal: string) {
  const text = goal.replace(/\s+/g, ' ').trim()
  const detail = text.split(/[。！？；：]/).find(line => line.trim() && !/^请先/.test(line.trim()))
  return Array.from((detail || text).trim().replace(/^请(?:先)?/, '')).slice(0, 16).join('')
}

export function isClosedMatter(item: ChannelMatter) {
  return item.status === 'completed' || item.status === 'terminated'
}

/** A historical result can still carry blockers recorded before it closed. */
export function matterSummary(item: ChannelMatter) {
  if (isClosedMatter(item)) {
    const result = item.final || item.nextStep
    return result && result !== matterStatusLabel(item) ? result : '查看办理记录'
  }
  if (item.isolation?.suspended || item.budget.blockReason) {
    const reason = item.budget.blockReason || item.isolation?.suspended || ''
    if (item.budget.usedRounds >= item.budget.maxRounds || item.budget.usedActiveMs >= item.budget.maxActiveMs)
      return '本次预算已用完，请在过程记录中核对后续范围。'
    if (/readCandidate|上游候选|候选快照/.test(reason) && /不含|无法|无权|缺少|未能|不可用|不支持/.test(reason))
      return '独立测试未能读取候选，请核对分工和文件权限。'
    return compactProgress(item.isolation?.suspended || reason)
  }
  if (item.status === 'authorization' && !item.ruleQuestion) {
    const pending = item.scopes.filter(s => !s.withdrawnAt && s.status === 'pending')
    if (pending.length) {
      const running = item.rounds.some(r => !r.endedAt) && item.isolation?.stepKeys?.length
      return (running ? '已授权部分正在推进，' : '') + '还有 ' + pending.length + ' 项修改待确认'
    }
  }
  return compactProgress(item.nextStep || item.blockers[0] || '查看办理记录')
}

export function compactProgress(message:string) {
  if (message.length <= 72 && !/[a-f\d]{24,}|[\r\n]/i.test(message)) return message
  return '请在过程记录中核对当前进度和待处理事项。'
}

export function checkLabel(item: ChannelMatter, check: MatterCheck) {
  if (check.status !== 'passed') return checkLabels[check.status]
  const evidence = item.evidence.find(e => e.id === check.evidenceId)
  if (!evidence || evidence.checkId !== check.id || !evidence.passed || evidence.unavailable?.length) return '暂无法核对'
  if (check.needsSources || !evidence.dependsOn.length || evidence.dependsOn.some(id => !evidence.versions[id] || !item.versions[id])) return '暂无法核对'
  return evidence.stale || evidence.dependsOn.some(id => evidence.versions[id] !== item.versions[id]) ? '旧版' : checkLabels.passed
}

export function describeGap(item: ChannelMatter, message: string, project: (id: string) => string) {
  const changed = item.evidence.find(e => e.stale && item.checks.some(c => c.evidenceId === e.id))
  if (!changed || !message.includes('→')) return message
  for (const [id, before] of Object.entries(changed.versions)) {
    const after = item.versions[id]
    if (!after || after === before) continue
    const raw = id + ' ' + before.slice(0,12) + ' → ' + after.slice(0,12)
    const compact = (v: string) => /^[a-f0-9]{40,64}$/i.test(v) ? v.slice(0,8) : v
    message = message.replace(raw, () => project(id) + ' ' + compact(before) + ' → ' + compact(after))
  }
  return message
}

export function withdrawable(item: ChannelMatter, scope: MatterScope) {
  return (!item.objective || item.objective === 'diagnosis') && !scope.withdrawnAt && scope.purpose !== 'repair' && ['rejected', 'pending'].includes(scope.status)
}

export function matterStatusLabel(item: ChannelMatter) {
  if (item.status === 'terminated') return item.isolation?.revokedAt ? '授权已撤回' : '已停止'
  if (item.status === 'completed' && item.isolation) return '已交付'
  if (item.status === 'authorization') return '待授权'
  if (item.deferred && !isClosedMatter(item)) return '已暂停'
  if (!isClosedMatter(item) && item.status !== 'stopping') {
    if (item.writeHolds?.some(h => item.rounds.some(r => h.jobIds.includes(r.jobId) && !r.endedAt))) return '停写待核对'
    if (item.writeHolds?.some(h => h.group.length > 1)) return '范围待核对'
    if (item.writeHolds?.length) return '已临时停写'
    if (item.objective === 'clarifying') return '待确认目标'
    if (item.sourceChange) return '待确认来源'
    if (item.preparation && !item.preparation.adopted && item.status === 'blocked' && item.preparation.proposal &&
        !item.hostUnavailable && !item.unavailableMemberIds.length && !item.budget.blockReason) return '待采用'
  }
  if (item.status === 'blocked' && (item.budget.usedRounds >= item.budget.maxRounds || item.budget.usedActiveMs >= item.budget.maxActiveMs)) return '预算已用完'
  if (item.status === 'blocked' && item.specSource && !item.isolation?.suspended && !item.ruleQuestion && isolatedProof(item)) {
    const rows = experienceItems(item)
    if (rows.some(r => r.observation?.outcome === 'issue')) return '体验待修复'
    if (rows.some(r => !r.observation)) return '待体验'
  }
  return matterStatusLabels[item.status]
}

export function formatVersions(versions: Record<string, string>, project?: (id: string) => string, compact = true) {
  return Object.entries(versions).map(([name, value]) => {
    const label = project?.(name) || name
    const revision = compact && label !== name && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(value)
      ? value.slice(0, 8) : value
    return label + ' ' + revision
  }).join(' × ') || '未记录版本'
}

export function minutes(ms: number) {
  return Number((ms / 60000).toFixed(2))
}

export function nameOf(id: string, assistants: Assistant[]) {
  const info = assistants.find(row => row.id === id)
  return info ? assistantLabel(info, assistants) : id
}

export type MatterSection = 'progress' | 'trace' | 'proof' | 'versions'
export type MatterDialog = Exclude<import('@/services/workbench-matters').MatterAction, 'create' | 'observe' | 'signoff' | 'sign' | 'selectHome' | 'createRelatedMatter' | 'block' | 'adoptProject' | 'confirmRules' | 'confirmRecipients' | 'transferReceipt' | 'reassignStep' | 'version' | 'evidence' | 'confirmSource' | 'verifySources' | 'requireSources' | 'proposeSpec'>
export const matterDialogTitles: Record<MatterDialog, string> = {
  pauseWrites: '暂停修改', reviewWrites: '核对停写与恢复范围', addRepair: '追加修复与复验',
  proposeSource: '提出来源迁移', keepSource: '保留原来源', replaceSource: '核对来源迁移',
  unlockRepair: '解除全程只读并确认升级', narrowGoal: '调整目标', keepGoal: '保留修复目标',
  finish: '手动收尾', withdrawScope: '撤回非必要动作',
  independentGoal: '确认独立目标',
  renameMatter: '编辑显示标题', takeover: '接管事项', resume: '恢复主持', terminate: '终止事项', handover: '移交主持',
  reconcileStop: '核销已退出轮次', summarize: '只恢复汇总', budget: '追加预算', decision: '补充处理决定',
  return: '退回复验', invite: '临时邀请专家', revokeInvite: '撤销邀请', requestScope: '申请修改范围',
  approveScope: '确认工程和动作', rejectScope: '拒绝所选申请', revokeScope: '撤销修改许可', checks: '补充验收条件',
  linkDelivery: '关联正式交付',
}
