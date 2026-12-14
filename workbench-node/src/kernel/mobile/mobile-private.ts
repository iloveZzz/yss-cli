import { createHash, randomBytes } from 'node:crypto'
import type {
  StoredMobileHostConfig,
  StoredPairedMobileDevice,
  StoredPushBridgeConfig,
} from '../storage/mobile-device-repository.js'

import type { PushState } from './mobile-private-types.js'
export type { MobilePrivate, PersonalMark, Follow, PushState } from './mobile-private-types.js'

export const nonce = () => randomBytes(16).toString('hex')
export const digest = (s: string) => createHash('sha256').update(s).digest('hex')
export const modeOf = (b: StoredPushBridgeConfig) => b.mode ?? (b.apnsGatewayUrl ? 'self' : 'off')
export const officialEndpoint = () => process.env.YSS_PILOT_PUSH_URL || ''
export function serviceOf(b: StoredPushBridgeConfig) {
  return digest(
    JSON.stringify([
      modeOf(b),
      modeOf(b) === 'official'
        ? [officialEndpoint(), process.env.YSS_PILOT_PUSH_ENV || 'mock']
        : b.apnsGatewayUrl,
    ]),
  )
}
export function diagnosis(cfg: StoredMobileHostConfig, d: StoredPairedMobileDevice, state: PushState = {}) {
  const mode = modeOf(cfg.pushBridge)
  const configured =
    mode === 'official' ? !!officialEndpoint() : mode === 'self' && !!cfg.pushBridge.apnsGatewayUrl
  const bound =
    (d.pushChannel === 'fcm'
      ? !!d.pushToken
      : d.pushChannel === 'apns' && configured && (mode === 'official' ? !!state.binding : !!d.pushToken)) &&
    (!state.service || state.service === serviceOf(cfg.pushBridge))
  return {
    mode,
    configured,
    bound,
    service: serviceOf(cfg.pushBridge),
    permission: state.permission || 'unknown',
    registration: state.registration || 'unknown',
    observedAt: state.observedAt,
    environment: state.environment,
    gateway: !configured ? '未配置，请在 Mac 检查通道' : state.gateway || (bound ? '待测试' : '请在本机订阅'),
    apple: state.apple || '未知',
    at: state.at,
    openedAt: state.openedAt,
    focused: state.focused ?? !bound,
  }
}
