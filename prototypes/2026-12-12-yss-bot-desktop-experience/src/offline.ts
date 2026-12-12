import { mobile } from './devices'
import { ref } from 'vue'
import { seed, clock, beginRound } from './model'
export const params = new URLSearchParams(location.search)
export const scene = params.get('scene') || 'normal'
export const online = ref(scene !== 'offline')
export const tasks = ref(seed(scene))
export const archived = ref<string[]>([])
export const dismissed = ref<string[]>([])
export const dshWorkbenchView = ref(false)
export const dshReadOnlyView = ref(false)
export const expired = ref(false)
export const sessionHeaders = () => ({})
export class ApiError extends Error {}
export const errorMessage = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause))
export function dateLabel(stamp: string) {
  const date = new Date(stamp)
  const time = date.toTimeString().slice(0, 5)
  return date.toDateString() === new Date().toDateString() ? time : '昨天 ' + time
}
let noteId = 0
function queueChange(path: string, body: Record<string, unknown>) {
  const url = new URL(path, 'https://example.invalid')
  const [, , , , id, action] = url.pathname.split('/')
  const target = String(body.targetId || url.searchParams.get('targetId') || '')
  const task = tasks.value.find((t) => t.id === target || t.queue.some((n) => n.id === id))
  if (!task) return { items: [] }
  if (!id && !body.content) return { items: task.queue }
  const note = task.queue.find((n) => n.id === id)
  if (!note && body.content) {
    task.queue.push({
      id: 'note-' + ++noteId,
      content: String(body.content),
      revision: 1,
      status: 'queued',
      autoContinueReadOnly: !!body.autoContinueReadOnly,
    })
    return task.queue.at(-1)
  }
  if (!note) throw new Error('队列已更新。')
  if (action === 'withdraw') task.queue = task.queue.filter((n) => n.id !== id)
  else if (action === 'requeue') note.status = task.stopped ? 'readyToSend' : 'queued'
  else if (body.content) {
    note.content = String(body.content)
    note.revision++
  }
  return note
}
export async function apiRequest(path: string, options: { body?: Record<string, unknown> } = {}) {
  if (!online.value) throw new Error('连接中断，请恢复连接后继续。')
  const body = options.body || {}
  if (path.startsWith('/api/bots/baseline-metrics?')) {
    return {
      mandates: { total: 0, emptyNotice: '暂无样本', avgHumanInterventions: null },
      l1Drafts: { pendingReview: 0, converted: 0, adoptionRate: null },
      l1ShadowGate: { readyForReview: false, reason: '离线示例没有度量样本。' },
      cognitiveReviews: { total: 0, convergedCount: 0, splitVerdictCount: 0 },
    }
  }
  if (
    !options.body &&
    [
      '/api/l1-drafts',
      '/api/coordinator-mandates',
      '/api/bots/watchers',
      '/api/bots/cognitive-reviews',
    ].includes(path.split('?')[0])
  )
    return { items: [] }
  if (path.startsWith('/api/bots/queued-notes')) return queueChange(path, body)
  if (path.endsWith('/queued-notes/send')) {
    const item = tasks.value.find((t) => path.includes('/' + t.id + '/'))
    if (!item || !item.stopped) throw new Error('当前话题仍在运行。')
    const notes = item.queue.filter((n) => n.status === 'readyToSend')
    if (!notes.length) throw new Error('下轮队列已更新。')
    const agent = item.agent === 3 ? (item.recipient ?? 0) : item.agent
    if (!beginRound(item, notes.map((n) => n.content).join('\n'), agent, true))
      throw new Error('请先核对原轮回执。')
    item.queue = item.queue.filter((n) => n.status !== 'readyToSend')
    return { notes }
  }
  if (path.startsWith('/api/mobile/admin/')) return mobile(path, body, tasks.value)
  if (path.startsWith('/api/agent/models'))
    return {
      models: [
        { provider: 'openai', id: 'gpt-5.4' },
        { provider: 'deepseek', id: 'deepseek-chat' },
      ],
    }
  if (path.startsWith('/api/bots/delegations')) return { items: [], counts: {}, total: 0, hasMore: false }
  if (path === '/api/bots/overview/cards') {
    const id = String(body.itemId)
    archived.value = archived.value.filter((x) => x !== id)
    if (body.action === 'archive') archived.value.push(id)
    if (body.action === 'dismiss') dismissed.value.push(id)
    return {
      itemId: id,
      state: body.action === 'restore' ? 'active' : body.action === 'archive' ? 'archived' : 'dismissed',
    }
  }
  if (path === '/api/jobs/bill/input' && body.requestId === 'discount') {
    const item = tasks.value.find((t) => t.id === 'bill')
    const answer = String(body.value || '').trim()
    if (!item || item.phase !== 'review' || !answer) throw new Error('问题状态已更新，请先核对答复。')
    item.answer = answer
    item.time = clock()
    item.phase = 'running'
    item.receipt = { decision: '已答复', actor: '桌面端', time: item.time, detail: answer, tone: 'success' }
    item.summary = '已收到答复，正在核对导出文件。'
    return { id: item.id }
  }
  throw new Error('离线示例未连接工作台服务。')
}
export async function executeCommand() {
  throw new Error('离线示例不执行命令。')
}
export const loadSnapshot = executeCommand

export const stages = []
export const currentSessionToken = () => ''
