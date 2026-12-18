import type { ChannelMatter, MatterStatus, MatterCheck, MatterScope } from '@/services/workbench-matters'
import { assistantLabel, type Assistant } from '@/services/workbench-bots'

export const matterStatusLabels: Record<MatterStatus, string> = {
  pending: '待处理', running: '执行中', authorization: '待确认', blocked: '受阻', takenOver: '已接管',
  summary: '待汇总', recheck: '待复验', signoff: '待签收', stopping: '停止待核对', terminated: '已终止', completed: '已办结',
}
export const checkLabels: Record<MatterCheck['status'], string> = {
  pending: '待验证', passed: '已通过', failed: '未通过', stale: '旧版', returned: '待复验',
}
export const scopeLabels: Record<MatterScope['status'], string> = {
  pending: '待确认', approved: '已批准', rejected: '已拒绝', revoked: '已撤销',
}
export const signoffLabels: Record<ChannelMatter['signoff'], string> = {
  default: '只读自动，写后人工签收', manual: '人工签收', automatic: '按证据自动报结（含写入）',
}
export function matterName(item: ChannelMatter, items: ChannelMatter[] = []) {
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
  if (!isClosedMatter(item) && item.status !== 'stopping') {
    if (item.writeHolds?.some(h => item.rounds.some(r => h.jobIds.includes(r.jobId) && !r.endedAt))) return '停写待核对'
    if (item.writeHolds?.some(h => h.group.length > 1)) return '范围待核对'
    if (item.writeHolds?.length) return '已临时停写'
    if (item.objective === 'clarifying') return '待确认目标'
    if (item.sourceChange) return '待确认来源'
  }
  if (item.status === 'blocked' && (item.budget.usedRounds >= item.budget.maxRounds || item.budget.usedActiveMs >= item.budget.maxActiveMs)) return '预算已用完'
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

export type MatterDialog = Exclude<import('@/services/workbench-matters').MatterAction, 'selectHome' | 'createRelatedMatter' | 'block' | 'adoptProject' | 'confirmRules' | 'confirmRecipients' | 'transferReceipt' | 'reassignStep'> | 'proof' | 'trace'
export const matterDialogTitles: Record<MatterDialog, string> = {
  pauseWrites: '暂停修改', reviewWrites: '核对停写与恢复范围', addRepair: '追加修复与复验',
  requireSources: '明确验收来源', proposeSource: '提出来源迁移', keepSource: '保留原来源', replaceSource: '核对来源迁移',
  unlockRepair: '解除全程只读并确认升级', narrowGoal: '调整目标', keepGoal: '保留修复目标',
  verifySources: '重新核对来源', finish: '手动收尾', withdrawScope: '撤回非必要动作',
  confirmSource: '核实版本原件', independentGoal: '确认独立目标',
  renameMatter: '编辑显示标题', create: '另建事项', takeover: '接管事项', resume: '恢复主持', terminate: '终止事项', handover: '移交主持',
  reconcileStop: '核销已退出轮次', summarize: '只恢复汇总', budget: '追加预算', decision: '补充处理决定', signoff: '签收方式', sign: '核对并签收',
  return: '退回复验', invite: '临时邀请专家', revokeInvite: '撤销邀请', requestScope: '申请修改范围',
  approveScope: '确认工程和动作', rejectScope: '拒绝所选申请', revokeScope: '撤销修改许可', checks: '补充验收条件',
  version: '登记采用版本', evidence: '登记实测证据', linkDelivery: '关联正式交付', proof: '查看证据', trace: '事项追踪',
}
