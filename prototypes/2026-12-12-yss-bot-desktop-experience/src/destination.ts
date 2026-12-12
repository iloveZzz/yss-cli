import type { BotOverviewTarget } from '@/services/workbench-bots'
export function taskId(target: BotOverviewTarget) {
  return target.kind === 'engineering' ? target.deliveryId : target.conversationId
}
export const overviewDestination = (target: BotOverviewTarget) => '/inbox/' + taskId(target)
export { overviewOrigin, returnToBotOverview } from '@/domains/bot/overview-navigation'
