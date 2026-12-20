import { playbookIntent } from '../../../../protocol/contracts/bot-channel-routing.js'

export { playbookIntent }

export function playbookQuery(raw: string) {
  return playbookIntent(raw) === 'verify'
}
