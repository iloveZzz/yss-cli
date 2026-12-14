import { row, rows, str, stateText } from './mobile-data'
import type { MobileHostTunnelClient } from '@yss/mobile-e2ee'

export interface NotificationReceipt {
  hostId: string
  status: string
  title: string
  topic?: string
  progress?: string
  summary?: string
  actor?: string
  at?: string
  excerpt?: string
  structured?: boolean
  result?: { job: string; matter: string; version: string }
}

export function unavailableNotice(hostId: string, summary: string): NotificationReceipt {
  return { hostId, status: 'unavailable', title: '无法核对原通知', summary }
}

export async function resolveNotification(
  client: MobileHostTunnelClient,
  params: URLSearchParams,
): Promise<NotificationReceipt | null> {
  const hostId = params.get('hostId') ?? '',
    conv = params.get('conversationId'),
    job = params.get('jobId'),
    input = params.get('requestId'),
    matter = params.get('matterId') ?? ''
  if (!conv || !job) return unavailableNotice(hostId, '缺少原话题或轮次，请回到收件箱核对。')
  const reply = await client.request({ method: 'GET', path: '/api/bots/' + encodeURIComponent(conv) })
  const data = row(reply.body)
  const conversation = row(data.conversation)
  if (conversation.id !== conv) return unavailableNotice(hostId, '原话题不存在或无权查看。')
  const matches = rows(data.rounds).filter((r) => r.id === job)
  const round = matches.length === 1 ? matches[0] : undefined
  const category = params.get('category') || 'waitingInput'
  const terminal = category === 'finished' || category === 'interrupted'
  const bot = row(round?.bot)
  if (!round || ((params.has('matterId') || !terminal) && str(bot.matterId) !== matter))
    return unavailableNotice(hostId, '原轮次或事项已变化，请在桌面核对。')
  const identity = row(round.cardIdentity)
  const topic = str(conversation.title)
  const context = {
    hostId,
    topic: topic && topic !== '新话题' ? topic : str(bot.prompt, topic),
    progress: stateText(round.status),
    excerpt: str(round.replyExcerpt),
  }
  if (terminal) {
    const status = str(round.status)
    if (
      !['completed', 'succeeded', 'failed', 'interrupted', 'canceled', 'cancelled'].includes(status) ||
      input ||
      params.has('cardVersion')
    )
      return unavailableNotice(hostId, '原轮终态无法核实，请在桌面核对。')
    return {
      ...context,
      status,
      title: context.topic || '原轮成果',
      result: {
        job,
        matter: str(bot.matterId),
        version: params.get('resultVersion') || str(round.updatedAt),
      },
    }
  }
  if (category !== 'waitingInput') return unavailableNotice(hostId, '无法识别提醒类别。')
  const version = params.get('cardVersion')
  if (!input || !version)
    return {
      ...context,
      status: 'unavailable',
      title: '缺少原卡信息',
      summary: '通知中的卡片编号或版本不完整，请从收件箱查看最新状态。',
    }
  if (identity.requestId === input && identity.cardVersion === version && round.status === 'waitingInput')
    return null

  const receipt = [
    ...rows(round.cardHistory),
    row(round.questionReceipt),
    row(bot.guiApproval),
    row(bot.writeApproval),
  ].find((i) => i.id === input)
  if (!receipt || receipt.status === 'pending')
    return {
      ...context,
      status: 'invalidated',
      title: '原卡已更新或失效',
      summary: '请回到收件箱查看当前问题。',
    }

  // An older card must never inherit the next card's title, answer or timestamps.
  const latest = row(round.mobileCard)
  const original = latest.id === input ? latest : {}
  const status = str(receipt.status, receipt.answer ? 'answered' : 'unknown')
  return {
    ...context,
    excerpt: undefined,
    status,
    progress:
      round.status === 'waitingInput' && identity.requestId && identity.requestId !== input
        ? '另有请求待处理'
        : context.progress,
    title: str(
      original.title,
      str(
        receipt.title,
        receipt === bot.writeApproval
          ? '写入审批'
          : receipt === bot.guiApproval
            ? '桌面操作审批'
            : status === 'answered'
              ? '问题答复'
              : '请求回执',
      ),
    ),
    actor: str(receipt.resolvedBy, str(receipt.by, str(original.resolvedBy))),
    at: str(receipt.resolvedAt, str(receipt.at, str(receipt.updatedAt, str(original.updatedAt)))),
    structured: Boolean(receipt.summary),
    summary: str(receipt.summary, str(receipt.answer, str(receipt.reason))),
  }
}
