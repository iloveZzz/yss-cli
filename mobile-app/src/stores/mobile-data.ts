import { PUBLIC_MOBILE_RELAY } from '@yss/mobile-e2ee'
import { portrait, type Portrait } from '@/ui/portraits'
import type { HostRuntimeView, OverviewItemView } from './mobile-hub'

export type Row = Record<string, unknown>
export function row(v: unknown): Row {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Row) : {}
}
export function rows(v: unknown): Row[] {
  return Array.isArray(v) ? v.filter((x) => !!x && typeof x === 'object') : []
}
export function str(v: unknown, fallback = '') {
  return typeof v === 'string' && v.trim() ? v : fallback
}
export function clock(v: unknown) {
  const d = new Date(str(v))
  return Number.isFinite(d.getTime())
    ? d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
    : '—'
}
export function name(entry?: Row) {
  return str(row(entry?.settings).name, str(entry?.name, str(entry?.title, '未命名助手')))
}
export function members(h: HostRuntimeView | undefined, id: unknown): Portrait[] {
  const catalog = h?.botsCatalog
  if (!catalog || !id) return []
  const ch = catalog.channels.find((c) => c.id === id)
  const ids = ch ? row(ch.settings).memberIds : [id]
  if (!Array.isArray(ids)) return []
  return ids.flatMap((key) => {
    const bot = catalog.assistants.find((a) => a.id === key)
    const choice = portrait(row(bot?.settings).avatar ?? bot?.avatar)
    return choice ? [choice] : []
  })
}
export function catalog(data: Row): HostRuntimeView['botsCatalog'] {
  const c = data.catalog ? row(data.catalog) : data
  if (!Array.isArray(c.assistants) || !Array.isArray(c.channels)) return null
  return {
    assistants: rows(c.assistants),
    channels: rows(c.channels),
    conversations: rows(data.conversations),
    version: Number(c.version ?? 0),
  }
}
export function overview(hostId: string, items: Row[]): OverviewItemView[] {
  const unique = new Map<string, OverviewItemView>()
  for (const it of items) {
    const t = row(it.target)
    const conversationId = str(t.conversationId, str(it.conversationId))
    const jobId = str(t.jobId, str(t.roundId, str(it.jobId)))
    const deliveryId = str(t.deliveryId, str(it.deliveryId))
    const id = str(it.id, [conversationId, jobId, deliveryId, str(t.questionId)].join(':'))
    const identity = [conversationId,jobId,deliveryId,str(t.mandateId),str(t.questionId),str(t.requestId)]
    const key=jobId && t.questionId ? JSON.stringify(identity):id
    if (!id.replaceAll(':', '') || (unique.has(key) && unique.get(key)!.updatedAt >= str(it.updatedAt))) continue
    unique.set(key, {
      id: jobId && t.questionId ? id+':'+t.questionId : id,
      hostId,
      hostLabel: '',
      conversationId,
      jobId,
      deliveryId,
      inputId: str(t.questionId),
      roundRequest: str(t.requestId),
      draftId: row(it.inlineProposal).kind === 'l1_draft' ? str(row(it.inlineProposal).targetId) : undefined,
      coordinator: str(it.stateCode).startsWith('coordinator_'),
      mandateId: str(t.mandateId, str(it.mandateId)),
      section: ['attention', 'pending'].includes(String(it.section))
        ? 'pending'
        : ['active', 'running'].includes(String(it.section))
          ? 'running'
          : 'recent',
      title: str(it.title, str(it.summary, '未命名事项')),
      subtitle: str(it.description, str(it.detail, str(it.subtitle))),
      project: str(it.projectName),
      botId: str(it.ownerId, str(it.botId)),
      botName: str(it.botName, str(it.ownerName, str(it.assistantName, '助手'))),
      statusBadge: str(it.stateLabel, str(it.statusLabel, str(it.status))),
      updatedAt: str(it.updatedAt),
    })
  }
  return [...unique.values()]
}
export const busyRound = (r: Row) =>
  [
    'waitingInput',
    'queued',
    'preparing',
    'running',
    'canceling',
    'pending',
    'starting',
    'stopping',
    'inProgress',
  ].includes(str(r.status))
export const stateText = (s: unknown) =>
  (
    ({
      running: '进行中',
      waiting_children: '等待子任务',
      waiting_human: '等你处理',
      unverifiable: '结果待核实',
      terminated: '已终止',
      stopping: '正在停止',
      authorization: '需桌面授权',
      signoff: '待签收',
      summary: '待汇总',
      recheck: '待复核',
      takenOver: '已接手',
      waiting: '待处理',
      timed_out: '已超时',
      succeeded: '已完成',
      approved: '已批准',
      denied: '已拒绝',
      invalidated: '已失效',
      checking: '待核对',
      completed: '已完成',
      failed: '失败',
      canceled: '已取消',
      interrupted: '已中断',
      queued: '排队中',
      preparing: '准备中',
      waitingInput: '等待处理',
      canceling: '停止待核对',
      draft: '草稿已保存',
      review: '待核对',
      returned: '已退回',
      accepted: '已受理',
      admissionPending: '派发待核对',
      frozen: '已冻结',
      blocked: '已阻塞',
      pending: '等待处理',
      stopped: '已停止',
    }) as Record<string, string>
  )[str(s)] ?? str(s, '待同步')
export function relayLabel(url?: string) {
  return !url ? '中继' : url === PUBLIC_MOBILE_RELAY ? 'YSS 公共中继' : '自定义中继'
}
export function connection(h: HostRuntimeView) {
  if (h.history.blockedFingerprint) return '指纹不符'
  if (h.history.pairingPending) return '配对待核实'
  if (h.state === 'online' && !h.stalled) {
    if (h.route === 'relay') return relayLabel(h.profile.relayUrl)
    if (h.profile.relayUnavailable || (h.profile.relayUrl && !h.relayVerified)) return '仅私网可用'
    return '私网直连'
  }
  return h.stalled
    ? '主机停滞'
    : {
        online: '在线',
        host_offline: '离线',
        client_offline: '手机无网络',
        connecting: '连接中',
        reconnecting: '重连中',
        host_revoked: '已吊销',
        fingerprint_mismatch: '指纹不符',
        unpaired: '未配对',
      }[h.state]
}
export function decisionOf(round?: Row, inputId?: string) {
  const b = row(round?.bot),
    gui = row(b.guiApproval),
    write = row(b.writeApproval)
  // A single round can have a past GUI decision and a different pending write.
  // A task deep link must never borrow the other input's controls or receipt.
  const isGui = inputId
    ? gui.id === inputId
    : ['pending', 'checking'].includes(str(gui.status)) ||
      (!['pending', 'checking'].includes(str(write.status)) && !!gui.id)
  const a = isGui ? gui : inputId && inputId !== write.id ? {} : write
  const dirs = Array.isArray(a.directories) ? a.directories.filter((s): s is string => !!str(s)) : []
  const handoff =
    ['human_browser_handoff', 'human_handoff', 'browser_handoff'].includes(str(a.kind)) || a.handoff === true
  return {
    a,
    dirs,
    isGui,
    handoff,
    scopeOK: !!(str(a.head) && str(a.project) && str(a.path) && str(a.diff) && dirs.length),
    active: !!a.id && ['pending', 'checking'].includes(str(a.status)),
  }
}
export function errorText(body: unknown, fallback: string) {
  return str(row(row(body).error).message, str(row(body).message, fallback))
}

export function receiptTime(value: unknown) {
  const date = new Date(str(value))
  if (!Number.isFinite(date.getTime())) return ''
  return date.toLocaleString('zh-CN', {
    month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    ...(date.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }),
  })
}
