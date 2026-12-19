// The shared Bot components only need these pure helpers from the service layer.
export { chooseBotAvatar, isBotAvatar } from '@yss/protocol/bot-avatar'
export function assistantLabel({ settings }: { settings: { name: string } }) {
  return settings.name
}
