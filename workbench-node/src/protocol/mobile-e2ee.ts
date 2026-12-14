/**
 * Leaf-boundary-safe (R1) WebCrypto E2EE primitives and wire protocol for `workbench-node`.
 * Wire-compatible with `@yss/mobile-e2ee` (X25519 static+ephemeral DH -> HKDF-SHA256 -> AES-256-GCM + HMAC-SHA256).
 */

export const MOBILE_E2EE_VERSION = 1

export type TunnelDirection = 'c2h' | 'h2c'
export type TunnelRole = 'host' | 'mobile'
export type MobileVerifyLevel = 'L0' | 'L1' | 'L2' | 'L3'
export type PushEventCategory = 'waitingInput' | 'suspended' | 'finished' | 'interrupted'

export interface X25519KeyPairData {
  readonly publicKeyRawB64Url: string
  readonly privateKeyPkcs8B64Url: string
  readonly fingerprint: string
  readonly shortFingerprint: string
}

export interface EncryptedEnvelope {
  readonly type: 'cipher'
  readonly v: typeof MOBILE_E2EE_VERSION
  readonly hostId: string
  readonly deviceId: string
  readonly sessionId: string
  readonly dir: TunnelDirection
  readonly seq: number
  readonly iv: string
  readonly ct: string
}

export interface SealedBoxPayload {
  readonly v: typeof MOBILE_E2EE_VERSION
  readonly epk: string
  readonly iv: string
  readonly ct: string
}

export interface PairingQrPayload {
  readonly v: typeof MOBILE_E2EE_VERSION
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

export type TunnelInnerMessage =
  | { readonly kind: 'code_request'; readonly code: string; readonly deviceName: string }
  | { readonly kind: 'code_review'; readonly hostAlias: string }
  | { readonly kind: 'code_approved'; readonly pairingUri: string }
  | {
      readonly kind: 'rpc_req'
      readonly id: string
      readonly method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'
      readonly path: string
      readonly body?: unknown
      readonly verifyLevel?: MobileVerifyLevel
      readonly verifyAttestationId?: string
      readonly verifyMethod?: 'biometric_l2_window' | 'biometric_l3_single' | 'none'
      readonly requestId?: string
      readonly repairCode?: string
    }
  | {
      readonly kind: 'rpc_res'
      readonly id: string
      readonly status: number
      readonly body?: unknown
      readonly bodyBase64?: string
      readonly contentType?: string
    }
  | { readonly kind: 'sub_changes' }
  | { readonly kind: 'unsub_changes' }
  | { readonly kind: 'changes_event'; readonly state: Record<string, unknown> }
  | { readonly kind: 'sub_job'; readonly jobId: string; readonly after: number }
  | { readonly kind: 'unsub_job'; readonly jobId: string }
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
        | { readonly type: 'human_handoff_mask'; readonly conversationId: string; readonly jobId: string; readonly reason: string }
        | {
            readonly type: 'unconsumed_steer'
            readonly conversationId: string
            readonly jobId: string
            readonly items: ReadonlyArray<{ readonly steerId: string; readonly text: string; readonly createdAt: string }>
          }
    }
  | { readonly kind: 'ping'; readonly ts: number }
  | { readonly kind: 'pong'; readonly ts: number }

const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder('utf-8', { fatal: true })

function subtle(): SubtleCrypto {
  return globalThis.crypto.subtle
}

export function mobileRandomBytes(length: number): Uint8Array {
  const out = new Uint8Array(length)
  globalThis.crypto.getRandomValues(out)
  return out
}

export function mobileBytesToHex(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i]!.toString(16).padStart(2, '0')
  }
  return out
}

export function mobileBytesToB64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64url')
}

export function mobileB64UrlToBytes(input: string): Uint8Array {
  if (!input || !/^[A-Za-z0-9_-]+$/.test(input)) {
    throw new Error('无效的 Base64URL 数据。')
  }
  return new Uint8Array(Buffer.from(input, 'base64url'))
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return copy.buffer
}

function concatBytes(...arrays: readonly Uint8Array[]): Uint8Array {
  const total = arrays.reduce((acc, a) => acc + a.byteLength, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const arr of arrays) {
    out.set(arr, offset)
    offset += arr.byteLength
  }
  return out
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false
  let diff = 0
  for (let i = 0; i < a.byteLength; i += 1) diff |= a[i]! ^ b[i]!
  return diff === 0
}

async function sha256Bytes(data: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await subtle().digest('SHA-256', toArrayBuffer(data)))
}

export async function computeX25519Fingerprint(publicKeyRawB64Url: string): Promise<{
  readonly fingerprint: string
  readonly shortFingerprint: string
}> {
  const raw = mobileB64UrlToBytes(publicKeyRawB64Url)
  if (raw.byteLength !== 32) throw new Error('X25519 公钥长度必须为 32 字节。')
  const hex = mobileBytesToHex(await sha256Bytes(raw)).toUpperCase()
  const fingerprint = hex.slice(0, 32).match(/.{1,4}/g)?.join(':') ?? hex.slice(0, 32)
  return { fingerprint, shortFingerprint: hex.slice(0, 4) }
}

export async function generateMobileX25519KeyPair(): Promise<X25519KeyPairData> {
  const pair = (await subtle().generateKey({ name: 'X25519' }, true, ['deriveBits'])) as CryptoKeyPair
  const rawPub = new Uint8Array(await subtle().exportKey('raw', pair.publicKey))
  const pkcs8Priv = new Uint8Array(await subtle().exportKey('pkcs8', pair.privateKey))
  const publicKeyRawB64Url = mobileBytesToB64Url(rawPub)
  const privateKeyPkcs8B64Url = mobileBytesToB64Url(pkcs8Priv)
  const { fingerprint, shortFingerprint } = await computeX25519Fingerprint(publicKeyRawB64Url)
  return { publicKeyRawB64Url, privateKeyPkcs8B64Url, fingerprint, shortFingerprint }
}

async function deriveX25519Bits(privPkcs8B64Url: string, pubRawB64Url: string): Promise<Uint8Array> {
  const [priv, pub] = await Promise.all([
    subtle().importKey('pkcs8', toArrayBuffer(mobileB64UrlToBytes(privPkcs8B64Url)), { name: 'X25519' }, false, ['deriveBits']),
    subtle().importKey('raw', toArrayBuffer(mobileB64UrlToBytes(pubRawB64Url)), { name: 'X25519' }, false, []),
  ])
  return new Uint8Array(await subtle().deriveBits({ name: 'X25519', public: pub }, priv, 256))
}

async function hkdfKey(ikm: Uint8Array, salt: Uint8Array, info: string, alg: 'AES-GCM' | 'HMAC'): Promise<CryptoKey> {
  const baseKey = await subtle().importKey('raw', toArrayBuffer(ikm), 'HKDF', false, ['deriveKey'])
  return subtle().deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: toArrayBuffer(salt), info: toArrayBuffer(textEncoder.encode(info)) },
    baseKey,
    alg === 'AES-GCM' ? { name: 'AES-GCM', length: 256 } : { name: 'HMAC', hash: 'SHA-256', length: 256 },
    false,
    alg === 'AES-GCM' ? ['encrypt', 'decrypt'] : ['sign', 'verify'],
  )
}

export async function sealMobileBox(
  recipientPublicKeyRawB64Url: string,
  plaintext: unknown,
  aadContext: string,
): Promise<SealedBoxPayload> {
  const eph = await generateMobileX25519KeyPair()
  const shared = await deriveX25519Bits(eph.privateKeyPkcs8B64Url, recipientPublicKeyRawB64Url)
  const salt = await sha256Bytes(concatBytes(mobileB64UrlToBytes(eph.publicKeyRawB64Url), mobileB64UrlToBytes(recipientPublicKeyRawB64Url)))
  const key = await hkdfKey(shared, salt, `yss-mobile-seal-v1|${aadContext}`, 'AES-GCM')
  const iv = mobileRandomBytes(12)
  const pt = textEncoder.encode(JSON.stringify(plaintext))
  const aad = textEncoder.encode(`yss-mobile-seal-v1|${aadContext}|${eph.publicKeyRawB64Url}`)
  const ct = new Uint8Array(
    await subtle().encrypt({ name: 'AES-GCM', iv: toArrayBuffer(iv), additionalData: toArrayBuffer(aad) }, key, toArrayBuffer(pt)),
  )
  return { v: MOBILE_E2EE_VERSION, epk: eph.publicKeyRawB64Url, iv: mobileBytesToB64Url(iv), ct: mobileBytesToB64Url(ct) }
}

export async function openMobileSealedBox<T = unknown>(
  recipientPrivateKeyPkcs8B64Url: string,
  recipientPublicKeyRawB64Url: string,
  box: SealedBoxPayload,
  aadContext: string,
): Promise<T> {
  if (box.v !== MOBILE_E2EE_VERSION) throw new Error('不支持的配对信封版本。')
  const shared = await deriveX25519Bits(recipientPrivateKeyPkcs8B64Url, box.epk)
  const salt = await sha256Bytes(concatBytes(mobileB64UrlToBytes(box.epk), mobileB64UrlToBytes(recipientPublicKeyRawB64Url)))
  const key = await hkdfKey(shared, salt, `yss-mobile-seal-v1|${aadContext}`, 'AES-GCM')
  const iv = mobileB64UrlToBytes(box.iv)
  const ct = mobileB64UrlToBytes(box.ct)
  const aad = textEncoder.encode(`yss-mobile-seal-v1|${aadContext}|${box.epk}`)
  const pt = new Uint8Array(
    await subtle().decrypt({ name: 'AES-GCM', iv: toArrayBuffer(iv), additionalData: toArrayBuffer(aad) }, key, toArrayBuffer(ct)),
  )
  return JSON.parse(textDecoder.decode(pt)) as T
}

export class HostE2eeSessionCipher {
  private sendSeq = 0
  private lastRecvSeq = 0

  private constructor(
    readonly hostId: string,
    readonly deviceId: string,
    readonly sessionId: string,
    private readonly sendKey: CryptoKey,
    private readonly recvKey: CryptoKey,
    private readonly authKey: CryptoKey,
    private readonly transcriptHashHex: string,
  ) {}

  static async createHost(params: {
    readonly hostId: string
    readonly deviceId: string
    readonly sessionId: string
    readonly hostStaticPrivKey: string
    readonly hostStaticPubKey: string
    readonly deviceStaticPubKey: string
    readonly hostEphPrivKey: string
    readonly hostEphPubKey: string
    readonly clientEphPubKey: string
    readonly clientNonce: string
    readonly hostNonce: string
  }): Promise<HostE2eeSessionCipher> {
    const [staticShared, ephShared] = await Promise.all([
      deriveX25519Bits(params.hostStaticPrivKey, params.deviceStaticPubKey),
      deriveX25519Bits(params.hostEphPrivKey, params.clientEphPubKey),
    ])
    const ikm = concatBytes(staticShared, ephShared)
    const transcript = [
      'yss-mobile-e2ee-v1',
      params.hostId,
      params.deviceId,
      params.sessionId,
      params.hostStaticPubKey,
      params.deviceStaticPubKey,
      params.clientEphPubKey,
      params.hostEphPubKey,
      params.clientNonce,
      params.hostNonce,
    ].join('|')
    const transcriptHash = await sha256Bytes(textEncoder.encode(transcript))
    const transcriptHashHex = mobileBytesToHex(transcriptHash)
    const [c2hKey, h2cKey, authKey] = await Promise.all([
      hkdfKey(ikm, transcriptHash, `c2h|${params.hostId}|${params.deviceId}|${params.sessionId}`, 'AES-GCM'),
      hkdfKey(ikm, transcriptHash, `h2c|${params.hostId}|${params.deviceId}|${params.sessionId}`, 'AES-GCM'),
      hkdfKey(ikm, transcriptHash, `auth|${params.hostId}|${params.deviceId}|${params.sessionId}`, 'HMAC'),
    ])
    return new HostE2eeSessionCipher(params.hostId, params.deviceId, params.sessionId, h2cKey, c2hKey, authKey, transcriptHashHex)
  }

  async computeProof(label: 'code-words' | 'host-ack' | 'mobile-confirm' | 'host-revoked'): Promise<string> {
    const sig = await subtle().sign('HMAC', this.authKey, toArrayBuffer(textEncoder.encode(`${label}|${this.transcriptHashHex}`)))
    return mobileBytesToB64Url(new Uint8Array(sig))
  }

  async verifyProof(label: 'host-ack' | 'mobile-confirm' | 'host-revoked', proofB64Url: string): Promise<boolean> {
    try {
      const expected = mobileB64UrlToBytes(await this.computeProof(label))
      const actual = mobileB64UrlToBytes(proofB64Url)
      return constantTimeEqual(expected, actual)
    } catch {
      return false
    }
  }

  private aad(dir: TunnelDirection, seq: number): Uint8Array {
    return textEncoder.encode(`yss-mobile-e2ee-v1|${this.hostId}|${this.deviceId}|${this.sessionId}|${dir}|${seq}`)
  }

  // AES-GCM completions may arrive out of order. Keep wire order equal to sequence order.
  private sending = Promise.resolve()

  encrypt(payload: TunnelInnerMessage): Promise<EncryptedEnvelope> {
    const pending = this.sending.then(() => this.encryptNext(payload))
    this.sending = pending.then(() => undefined, () => undefined)
    return pending
  }

  private async encryptNext(payload: TunnelInnerMessage): Promise<EncryptedEnvelope> {
    this.sendSeq += 1
    const seq = this.sendSeq
    const iv = mobileRandomBytes(12)
    const pt = textEncoder.encode(JSON.stringify(payload))
    const ct = new Uint8Array(
      await subtle().encrypt({ name: 'AES-GCM', iv: toArrayBuffer(iv), additionalData: toArrayBuffer(this.aad('h2c', seq)) }, this.sendKey, toArrayBuffer(pt)),
    )
    return {
      type: 'cipher',
      v: MOBILE_E2EE_VERSION,
      hostId: this.hostId,
      deviceId: this.deviceId,
      sessionId: this.sessionId,
      dir: 'h2c',
      seq,
      iv: mobileBytesToB64Url(iv),
      ct: mobileBytesToB64Url(ct),
    }
  }

  private receiving = Promise.resolve()

  decrypt(envelope: EncryptedEnvelope): Promise<TunnelInnerMessage> {
    const pending = this.receiving.then(() => this.decryptNext(envelope))
    this.receiving = pending.then(() => undefined, () => undefined)
    return pending
  }

  private async decryptNext(envelope: EncryptedEnvelope): Promise<TunnelInnerMessage> {
    if (
      envelope.type !== 'cipher' ||
      envelope.v !== MOBILE_E2EE_VERSION ||
      envelope.hostId !== this.hostId ||
      envelope.deviceId !== this.deviceId ||
      envelope.sessionId !== this.sessionId ||
      envelope.dir !== 'c2h'
    ) {
      throw new Error('密文上下文或方向不匹配。')
    }
    if (!Number.isInteger(envelope.seq) || envelope.seq <= this.lastRecvSeq) {
      throw new Error('检测到重放或序号回退。')
    }
    const iv = mobileB64UrlToBytes(envelope.iv)
    const ct = mobileB64UrlToBytes(envelope.ct)
    const pt = new Uint8Array(
      await subtle().decrypt({ name: 'AES-GCM', iv: toArrayBuffer(iv), additionalData: toArrayBuffer(this.aad('c2h', envelope.seq)) }, this.recvKey, toArrayBuffer(ct)),
    )
    this.lastRecvSeq = envelope.seq
    return JSON.parse(textDecoder.decode(pt)) as TunnelInnerMessage
  }
}

export function encodeMobilePairingUri(payload: PairingQrPayload): string {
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
  return `yss-mobile-pair://v1?${params.toString()}`
}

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
  readonly resultVersion?: string
}): ZeroPlaintextPushPayload {
  const safeAlias = input.hostAlias.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 40) || 'YSS 主机'
  const safeSfp = input.shortFingerprint.replace(/[^0-9A-Fa-f]/g, '').toUpperCase().slice(0, 4) || '0000'
  const hostDisplayLabel = `${safeAlias} · ${safeSfp}`

  const pending = Math.max(0, Math.min(999, Math.floor(input.pendingCount)))
  const qs = new URLSearchParams({ hostId: input.hostId, category: input.category })
  if (input.conversationId && /^[0-9a-f]{32}$/.test(input.conversationId)) qs.set('conversationId', input.conversationId)
  if (input.jobId && /^[0-9a-f]{32}$/.test(input.jobId)) qs.set('jobId', input.jobId)
  for (const key of ['matterId','requestId','cardVersion'] as const) {
    const value = input[key]
    if (value && (/^[a-f0-9]{32}$/.test(value) || (key==='cardVersion' && /^\d{1,12}$/.test(value)))) qs.set(key,value)
  }
  if (input.resultVersion) qs.set('resultVersion',input.resultVersion)
  if (input.mandateId && /^[0-9a-f]{32}$/.test(input.mandateId)) qs.set('mandateId', input.mandateId)
  return {
    schemaVersion: 1,
    hostId: input.hostId,
    hostDisplayLabel,
    shortFingerprint: safeSfp,
    category: input.category,
    pendingCount: pending,
    deepLink: `yssbot://open?${qs.toString()}`,
    title: 'YSS Bot',
    body: '有一项工作需要你查看。',
    createdAt: new Date().toISOString(),
  }
}
