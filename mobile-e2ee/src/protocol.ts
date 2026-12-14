import { E2EE_PROTOCOL_VERSION, type EncryptedEnvelope, type SealedBoxPayload } from './crypto.js'

const PUBLIC_RELAY_HOST = '124.222.97.51'
export const PUBLIC_MOBILE_RELAY = `wss://${PUBLIC_RELAY_HOST}/relay/mobile`
export const PUBLIC_PAIR_RELAY = `wss://${PUBLIC_RELAY_HOST}/relay/pair`

/** Enforce the public service's TLS origin on both new invitations and restored routes. */
export function parseMobileEndpoint(raw: string): URL {
  const url = new URL(raw)
  if (!['ws:', 'wss:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('请在桌面重新生成不含共享凭据的连接地址。')
  }
  if (url.hostname === PUBLIC_RELAY_HOST && url.href !== PUBLIC_MOBILE_RELAY) {
    throw new Error('公共中继需要使用固定的安全连接地址，请从工作台更新。')
  }
  return url
}

export type MobileHostConnectionState =
  | 'unpaired'
  | 'client_offline'
  | 'connecting'
  | 'online'
  | 'reconnecting'
  | 'host_offline'
  | 'fingerprint_mismatch'
  | 'host_revoked'

export type MobileRouteMode = 'direct' | 'relay'

export interface PairingQrPayload {
  readonly v: typeof E2EE_PROTOCOL_VERSION
  readonly hostId: string
  readonly hostAlias: string
  readonly hostPubKey: string
  readonly hostFingerprint: string
  readonly shortFingerprint: string
  readonly code: string
  readonly expiresAt: string
  readonly relayUrl?: string
  readonly directUrl?: string
  readonly deviceId?: string
  readonly repairDeviceId?: string
  readonly relayGrant?: string
  readonly relayUnavailable?: string
  readonly platform?: string
  readonly arch?: string
  readonly canDeliver?: boolean
}

export interface PairingSealedRequest {
  readonly challenge?: string
  readonly code: string
  readonly deviceId: string
  readonly deviceName: string
  readonly devicePlatform: 'ios' | 'android' | 'web'
  readonly devicePubKey: string
  readonly deviceFingerprint: string
  readonly pushToken?: string
  readonly pushChannel?: 'apns' | 'fcm' | 'none'
}

export interface PairingSealedResponse {
  readonly challenge?: string
  readonly ok: boolean
  readonly hostId: string
  readonly hostAlias: string
  readonly hostPubKey: string
  readonly hostFingerprint: string
  readonly shortFingerprint: string
  readonly deviceId: string
  readonly highPrivilege: boolean
  readonly canDeliver: boolean
  readonly platform: string
  readonly arch: string
  readonly hostMode: 'desktop' | 'daemon'
  readonly errorCode?: string
  readonly errorMessage?: string
}

/** Outer wire frames visible to the zero-knowledge Relay (NEVER contains business plaintext). */
export type RelayWireFrame =
  | {
      readonly type: 'host_register'
      readonly grantKey?: string
      readonly hostId: string
      readonly relayToken?: string
    }
  | {
      readonly type: 'host_registered'
      readonly deviceGrants?: boolean
      readonly hostId: string
      readonly serverTime: string
    }
  | {
      readonly type: 'mobile_bind'
      readonly relayGrant?: string
      readonly hostId: string
      readonly deviceId: string
      readonly sessionId: string
    }
  | {
      readonly type: 'host_status'
      readonly hostId: string
      readonly online: boolean
      readonly lastSeenAt: string | null
    }
  | {
      readonly type: 'mobile_unbound'
      readonly hostId: string
      readonly deviceId: string
      readonly sessionId: string
    }
  | {
      readonly type: 'pair_probed'
      readonly hostId: string
      readonly deviceId: string
      readonly requestId: string
      readonly probe: string
    }
  | {
      readonly type: 'pair_exchange' | 'pair_probe'
      readonly hostId: string
      readonly deviceId: string
      readonly requestId: string
      readonly box: SealedBoxPayload
    }
  | {
      readonly type: 'pair_ack'
      readonly hostId: string
      readonly deviceId: string
      readonly requestId: string
      readonly box?: SealedBoxPayload
      readonly errorCode?: string
      readonly errorMessage?: string
    }
  | {
      readonly type: 'hello'
      readonly hostId: string
      readonly deviceId: string
      readonly sessionId: string
      readonly devicePubKey: string
      readonly ephemeralPubKey: string
      readonly nonce: string
    }
  | {
      readonly type: 'hello_ack'
      readonly revoked?: boolean
      readonly hostId: string
      readonly deviceId: string
      readonly sessionId: string
      readonly hostPubKey: string
      readonly ephemeralPubKey: string
      readonly nonce: string
      readonly proof: string
    }
  | {
      readonly type: 'hello_confirm'
      readonly hostId: string
      readonly deviceId: string
      readonly sessionId: string
      readonly proof: string
    }
  | {
      readonly type: 'handshake_ready'
      readonly hostId: string
      readonly deviceId: string
      readonly sessionId: string
      readonly highPrivilege: boolean
      readonly hostAlias: string
      readonly canDeliver: boolean
      readonly hostMode: 'desktop' | 'daemon'
    }
  | {
      readonly type: 'handshake_error'
      readonly hostId: string
      readonly deviceId: string
      readonly sessionId: string
      readonly code: 'REVOKED' | 'UNKNOWN_DEVICE' | 'HANDSHAKE_FAILED' | 'HOST_OFFLINE' | 'RATE_LIMITED'
      readonly message: string
    }
  | {
      readonly type: 'revoked'
      readonly hostId: string
      readonly deviceId: string
      readonly reason: string
      readonly stoppedInFlightRounds?: boolean
    }
  | EncryptedEnvelope
  | { readonly type: 'ping'; readonly ts: number }
  | { readonly type: 'pong'; readonly ts: number }

export type MobileVerifyLevel = 'L0' | 'L1' | 'L2' | 'L3'

/** Inner decrypted messages carried strictly inside AES-256-GCM EncryptedEnvelope. */
export type TunnelInnerMessage =
  | {
      readonly kind: 'rpc_req'
      readonly id: string
      readonly method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'
      readonly path: string
      readonly body?: unknown
      readonly repairCode?: string
      readonly verifyLevel?: MobileVerifyLevel
      readonly verifyAttestationId?: string
      readonly verifyMethod?: 'biometric_l2_window' | 'biometric_l3_single' | 'none'
      readonly requestId?: string
    }
  | {
      readonly kind: 'rpc_res'
      readonly id: string
      readonly status: number
      readonly body?: unknown
      readonly bodyBase64?: string
      readonly contentType?: string
    }
  | {
      readonly kind: 'sub_changes'
    }
  | {
      readonly kind: 'unsub_changes'
    }
  | {
      readonly kind: 'changes_event'
      readonly state: Record<string, unknown>
    }
  | {
      readonly kind: 'sub_job'
      readonly jobId: string
      readonly after: number
    }
  | {
      readonly kind: 'unsub_job'
      readonly jobId: string
    }
  | {
      readonly kind: 'job_event'
      readonly jobId: string
      readonly event: {
        readonly seq: number
        readonly kind: string
        readonly payload: Record<string, unknown>
        readonly createdAt: string
      }
    }
  | {
      readonly kind: 'job_end'
      readonly jobId: string
      readonly status: string
      readonly unconsumedSteers?: ReadonlyArray<{
        readonly steerId: string
        readonly requestId: string
        readonly deviceId: string
        readonly text: string
        readonly createdAt: string
      }>
    }
  | {
      readonly kind: 'host_notice'
      readonly notice:
        | { readonly type: 'l3_grant_changed'; readonly highPrivilege: boolean; readonly at: string }
        | { readonly type: 'device_revoked'; readonly reason: string; readonly stoppedInFlightRounds: boolean }
        | {
            readonly type: 'human_handoff_mask'
            readonly conversationId: string
            readonly jobId: string
            readonly reason: string
          }
        | {
            readonly type: 'unconsumed_steer'
            readonly conversationId: string
            readonly jobId: string
            readonly items: ReadonlyArray<{ readonly steerId: string; readonly text: string; readonly createdAt: string }>
          }
    }
  | { readonly kind: 'ping'; readonly ts: number }
  | { readonly kind: 'pong'; readonly ts: number }

export const PAIRING_URI_PREFIX = 'yss-mobile-pair://v1?'

export function encodePairingUri(payload: PairingQrPayload): string {
  const params = new URLSearchParams()
  params.set('v', String(payload.v))
  params.set('hostId', payload.hostId)
  params.set('hostAlias', payload.hostAlias)
  params.set('hostPubKey', payload.hostPubKey)
  params.set('fp', payload.hostFingerprint)
  params.set('sfp', payload.shortFingerprint)
  params.set('code', payload.code)
  params.set('exp', payload.expiresAt)
  if (payload.relayUrl) params.set('relay', payload.relayUrl)
  if (payload.directUrl) params.set('direct', payload.directUrl)
  if (payload.deviceId) params.set('device', payload.deviceId)
  if (payload.repairDeviceId) params.set('repair', payload.repairDeviceId)
  if (payload.relayGrant) params.set('grant', payload.relayGrant)
  if (payload.relayUnavailable) params.set('relayUnavailable', payload.relayUnavailable)
  if (payload.platform) params.set('platform', payload.platform)
  if (payload.arch) params.set('arch', payload.arch)
  if (payload.canDeliver !== undefined) params.set('deliver', payload.canDeliver ? '1' : '0')
  return `${PAIRING_URI_PREFIX}${params.toString()}`
}

export function parsePairingUri(raw: string): PairingQrPayload {
  const trimmed = raw.trim()
  if (!trimmed.startsWith(PAIRING_URI_PREFIX)) {
    throw new Error('无效的 YSS 移动端配对二维码或配对口令。')
  }
  const params = new URLSearchParams(trimmed.slice(PAIRING_URI_PREFIX.length))
  const v = Number(params.get('v') ?? '0')
  const hostId = params.get('hostId')?.trim() ?? ''
  const hostAlias = params.get('hostAlias')?.trim() ?? ''
  const hostPubKey = params.get('hostPubKey')?.trim() ?? ''
  const hostFingerprint = params.get('fp')?.trim() ?? ''
  const shortFingerprint = params.get('sfp')?.trim() ?? ''
  const code = params.get('code')?.trim() ?? ''
  const expiresAt = params.get('exp')?.trim() ?? ''
  const relayUrl = params.get('relay')?.trim() || undefined
  const directUrl = params.get('direct')?.trim() || undefined
  if (v !== E2EE_PROTOCOL_VERSION || !hostId || !hostPubKey || !hostFingerprint || !code || !expiresAt) {
    throw new Error('配对载荷缺少必要安全字段或版本不匹配。')
  }
  const deviceId = params.get('device') || undefined
  const repairDeviceId = params.get('repair') || undefined
  const relayGrant = params.get('grant') || undefined
  const relayUnavailable = params.get('relayUnavailable') || undefined
  if (
    !Number.isFinite(Date.parse(expiresAt)) ||
    (deviceId && !/^[a-zA-Z0-9_.:-]{8,64}$/.test(deviceId)) ||
    (repairDeviceId && deviceId !== repairDeviceId) ||
    (relayGrant && (!deviceId || !relayUrl || !/^[\w-]{43}$/.test(relayGrant)))
  ) {
    throw new Error('无效的邀请时效、设备或中继凭据。')
  }
  for (const endpoint of [directUrl, relayUrl]) {
    if (endpoint) parseMobileEndpoint(endpoint)
  }
  if (!relayUrl && !directUrl) {
    throw new Error('配对载荷未包含可用的中继或直连地址。')
  }
  return {
    v: E2EE_PROTOCOL_VERSION,
    hostId,
    hostAlias: hostAlias || hostId,
    hostPubKey,
    hostFingerprint,
    shortFingerprint: shortFingerprint || hostFingerprint.replace(/:/g, '').slice(0, 4),
    code,
    expiresAt,
    ...(relayUrl ? { relayUrl } : {}),
    deviceId,
    repairDeviceId,
    relayGrant,
    relayUnavailable,
    ...(directUrl ? { directUrl } : {}),
    ...(params.get('platform') ? { platform: params.get('platform')! } : {}),
    ...(params.get('arch') ? { arch: params.get('arch')! } : {}),
    ...(params.has('deliver') ? { canDeliver: params.get('deliver') === '1' } : {}),
  }
}

export type PushEventCategory = 'waitingInput' | 'suspended' | 'finished' | 'interrupted'

export interface ZeroPlaintextPushPayload {
  readonly schemaVersion: 1
  readonly hostId: string
  readonly hostDisplayLabel: string
  readonly shortFingerprint: string
  readonly category: PushEventCategory
  readonly pendingCount: number
  readonly deepLink: string
  readonly title: string
  readonly body: string
  readonly createdAt: string
}

const PUSH_CATEGORY_COPY: Readonly<Record<PushEventCategory, { title: string; body: string }>> = {
  waitingInput: {
    title: '有待确认审批或提问',
    body: '请解锁 YSS Bot App 查看端到端加密详情并办理。',
  },
  suspended: {
    title: 'Mandate 已挂起等待处理',
    body: '请解锁 YSS Bot App 查看挂起原因与可选操作。',
  },
  finished: {
    title: 'Bot 任务轮次已完成',
    body: '请打开 YSS Bot App 查看结果摘要。',
  },
  interrupted: {
    title: 'Bot 任务轮次已中断',
    body: '请打开 YSS Bot App 核对现场状态。',
  },
}

/**
 * FR-09 / MOB-03 strict zero-plaintext push builder:
 * NEVER accepts code, file paths, diffs, prompts, or business question bodies.
 */
export function buildZeroPlaintextPushPayload(input: {
  readonly hostId: string
  readonly hostAlias: string
  readonly shortFingerprint: string
  readonly category: PushEventCategory
  readonly pendingCount: number
  readonly conversationId?: string
  readonly jobId?: string
  readonly requestId?: string
  readonly matterId?: string
  readonly cardVersion?: string
  readonly mandateId?: string
  readonly createdAt?: string
}): ZeroPlaintextPushPayload {
  const safeAlias =
    input.hostAlias
      .replace(/[\r\n\t]+/g, ' ')
      .trim()
      .slice(0, 40) || 'YSS 主机'
  const safeSfp =
    input.shortFingerprint
      .replace(/[^0-9A-Fa-f]/g, '')
      .toUpperCase()
      .slice(0, 4) || '0000'
  const hostDisplayLabel = `${safeAlias} · ${safeSfp}`
  const copy = PUSH_CATEGORY_COPY[input.category]
  const pending = Math.max(0, Math.min(999, Math.floor(input.pendingCount)))
  const qs = new URLSearchParams({ hostId: input.hostId, category: input.category })
  if (input.conversationId && /^[0-9a-f]{32}$/.test(input.conversationId)) {
    qs.set('conversationId', input.conversationId)
  }
  if (input.jobId && /^[0-9a-f]{32}$/.test(input.jobId)) {
    qs.set('jobId', input.jobId)
  }
  for (const key of ['matterId', 'requestId', 'cardVersion'] as const) {
    const value = input[key]
    if (value && (/^[a-f0-9]{32}$/.test(value) || (key === 'cardVersion' && /^\d{1,12}$/.test(value)))) qs.set(key, value)
  }
  if (input.mandateId && /^[0-9a-f]{32}$/.test(input.mandateId)) qs.set('mandateId', input.mandateId)
  return {
    schemaVersion: 1,
    hostId: input.hostId,
    hostDisplayLabel,
    shortFingerprint: safeSfp,
    category: input.category,
    pendingCount: pending,
    deepLink: `yssbot://open?${qs.toString()}`,
    title: `[${hostDisplayLabel}] ${copy.title}`,
    body: pending > 0 ? `当前共 ${pending} 项待处理。${copy.body}` : copy.body,
    createdAt: input.createdAt ?? new Date().toISOString(),
  }
}

const ALLOWED_PUSH_KEYS = new Set([
  'schemaVersion',
  'hostId',
  'hostDisplayLabel',
  'shortFingerprint',
  'category',
  'pendingCount',
  'deepLink',
  'title',
  'body',
  'createdAt',
])

export function assertZeroPlaintextPushPayload(payload: Record<string, unknown>): void {
  for (const key of Object.keys(payload)) {
    if (!ALLOWED_PUSH_KEYS.has(key)) {
      throw new Error(`零明文推送违规：禁止携带额外字段 "${key}"。`)
    }
  }
  const title = String(payload.title ?? '')
  const body = String(payload.body ?? '')
  if (title.length > 120 || body.length > 160) {
    throw new Error('零明文推送违规：通知正文长度超出安全脱敏上限。')
  }
  if (/(\/[A-Za-z0-9._-]+){2,}|```|diff --git/i.test(`${title}\n${body}`)) {
    throw new Error('零明文推送违规：检测到疑似路径、代码块或 Diff 明文。')
  }
}
