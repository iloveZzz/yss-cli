import { computed } from 'vue'
import { dshWorkbenchView, expired } from '@/services/workbench'
import type { BotOverviewItem } from '@/services/workbench-bots'
import { useBoardRound } from '@/features/acceptance-board'

export function useBotRunSource(props: { item?: BotOverviewItem; stale: boolean; readOnly?: boolean }) {
  const source = computed(() => {
    const r = props.item
    if (!r || r.kind !== 'channel' || !r.botId || !r.ownerId || r.target.kind !== 'conversation' ||
        !r.target.jobId || (r.target.roundId && r.target.roundId !== r.target.jobId) ||
        props.stale || props.readOnly || r.teamSync?.status === 'cached' || dshWorkbenchView.value || expired.value) return
    return { channel: r.ownerId, bot: r.botId, conversation: r.target.conversationId, job: r.target.jobId }
  })
  return useBoardRound(source, () => props.item?.updatedAt)
}
