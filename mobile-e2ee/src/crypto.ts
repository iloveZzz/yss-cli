/**
 * Platform-agnostic WebCrypto E2EE primitives for YSS Bot Mobile (MOB-01 / MOB-02).
 * WebCrypto by default. Older WebViews may lack X25519 while supporting HKDF and AES-GCM.
 *
 * Handshake: Static-Static + Ephemeral-Ephemeral X25519 (dual DH) -> HKDF-SHA256 ->
 * directional AES-256-GCM traffic keys (`c2h`, `h2c`) + mutual HMAC-SHA256 proof.
 * Host public key fingerprint is verified Fail-Closed before trusting any peer frame.
 */

export const E2EE_PROTOCOL_VERSION = 1

export type TunnelDirection = 'c2h' | 'h2c'
export type TunnelRole = 'host' | 'mobile'

export interface X25519IdentityKeyPair {
  readonly publicKeyRawB64Url: string
  readonly privateKeyPkcs8B64Url: string
  readonly fingerprint: string
  readonly shortFingerprint: string
}

export interface EncryptedEnvelope {
  readonly type: 'cipher'
  readonly v: typeof E2EE_PROTOCOL_VERSION
  readonly hostId: string
  readonly deviceId: string
  readonly sessionId: string
  readonly dir: TunnelDirection
  readonly seq: number
  readonly iv: string
  readonly ct: string
}

export interface SealedBoxPayload {
  readonly v: typeof E2EE_PROTOCOL_VERSION
  readonly epk: string
  readonly iv: string
  readonly ct: string
}

export class HostFingerprintMismatchError extends Error {
  readonly code = 'HOST_FINGERPRINT_MISMATCH'
  constructor(
    readonly expectedFingerprint: string,
    readonly actualFingerprint: string,
  ) {
    super(
      `目标主机公钥指纹突变（预期 ${expectedFingerprint}，实收 ${actualFingerprint}），已 Fail-Closed 阻断连接，请在目标主机本机重新扫码配对。`,
    )
    this.name = 'HostFingerprintMismatchError'
  }
}

export class E2eeProtocolError extends Error {
  constructor(
    readonly code:
      | 'INVALID_KEY'
      | 'HANDSHAKE_FAILED'
      | 'DECRYPT_FAILED'
      | 'REPLAY_DETECTED'
      | 'DIRECTION_MISMATCH'
      | 'SESSION_MISMATCH',
    message: string,
  ) {
    super(message)
    this.name = 'E2eeProtocolError'
  }
}

const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder('utf-8', { fatal: true })

function getSubtle(): SubtleCrypto {
  const c = globalThis.crypto
  if (!c?.subtle) {
    throw new E2eeProtocolError('INVALID_KEY', '当前运行环境不支持 WebCrypto SubtleCrypto。')
  }
  return c.subtle
}

export function randomBytes(length: number): Uint8Array {
  const out = new Uint8Array(length)
  globalThis.crypto.getRandomValues(out)
  return out
}

export function randomHex(byteLength: number): string {
  return bytesToHex(randomBytes(byteLength))
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i]!.toString(16).padStart(2, '0')
  }
  return out
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = ''
  const chunkSize = 0x8000
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize)
    binary += String.fromCharCode(...slice)
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

export function base64UrlToBytes(input: string): Uint8Array {
  if (!input || !/^[A-Za-z0-9_-]+$/.test(input)) {
    throw new E2eeProtocolError('INVALID_KEY', '无效的 Base64URL 编码数据。')
  }
  const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (input.length % 4)) % 4)
  const binary = atob(padded)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i)
  }
  return out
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

export function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false
  let diff = 0
  for (let i = 0; i < a.byteLength; i += 1) {
    diff |= a[i]! ^ b[i]!
  }
  return diff === 0
}

export async function sha256Bytes(data: Uint8Array): Promise<Uint8Array> {
  const digest = await getSubtle().digest('SHA-256', toArrayBuffer(data))
  return new Uint8Array(digest)
}

export async function computePublicKeyFingerprint(publicKeyRawB64Url: string): Promise<{
  readonly fingerprint: string
  readonly shortFingerprint: string
}> {
  const raw = base64UrlToBytes(publicKeyRawB64Url)
  if (raw.byteLength !== 32) {
    throw new E2eeProtocolError('INVALID_KEY', 'X25519 公钥长度必须为 32 字节。')
  }
  const digestHex = bytesToHex(await sha256Bytes(raw)).toUpperCase()
  const grouped = digestHex.slice(0, 32).match(/.{1,4}/g)?.join(':') ?? digestHex.slice(0, 32)
  return {
    fingerprint: grouped,
    shortFingerprint: digestHex.slice(0, 4),
  }
}

export async function assertHostFingerprintMatch(
  expectedFingerprint: string,
  receivedPublicKeyRawB64Url: string,
): Promise<{ readonly fingerprint: string; readonly shortFingerprint: string }> {
  const computed = await computePublicKeyFingerprint(receivedPublicKeyRawB64Url)
  const normalizedExpected = expectedFingerprint.trim().toUpperCase()
  if (!normalizedExpected || computed.fingerprint !== normalizedExpected) {
    throw new HostFingerprintMismatchError(normalizedExpected || 'UNKNOWN', computed.fingerprint)
  }
  return computed
}

// Fixed PKCS#8 header for an unencrypted 32-byte X25519 private key (RFC 8410).
// Preserve WebCrypto's key representation across OS/WebView upgrades.
const keyHeader = Uint8Array.of(0x30,0x2e,0x02,0x01,0x00,0x30,0x05,0x06,0x03,0x2b,0x65,0x6e,0x04,0x22,0x04,0x20)
const unsupported = (err: unknown) => err instanceof DOMException && err.name === 'NotSupportedError'

async function createIdentityBytes() {
  const subtle = getSubtle()
  try {
    const pair = (await subtle.generateKey({ name: 'X25519' }, true, ['deriveBits'])) as CryptoKeyPair
    return {
      rawPub: new Uint8Array(await subtle.exportKey('raw', pair.publicKey)),
      pkcs8Priv: new Uint8Array(await subtle.exportKey('pkcs8', pair.privateKey)),
    }
  } catch (err) {
    if (!unsupported(err)) throw err
    const { x25519 } = await import('@noble/curves/ed25519.js')
    const keys = x25519.keygen()
    const pkcs8Priv = concatBytes(keyHeader, keys.secretKey)
    keys.secretKey.fill(0)
    return { rawPub: keys.publicKey, pkcs8Priv }
  }
}

export async function generateX25519KeyPair(): Promise<X25519IdentityKeyPair> {
  const { rawPub, pkcs8Priv } = await createIdentityBytes()
  const publicKeyRawB64Url = bytesToBase64Url(rawPub)
  const privateKeyPkcs8B64Url = bytesToBase64Url(pkcs8Priv)
  pkcs8Priv.fill(0)
  const { fingerprint, shortFingerprint } = await computePublicKeyFingerprint(publicKeyRawB64Url)
  return { publicKeyRawB64Url, privateKeyPkcs8B64Url, fingerprint, shortFingerprint }
}

async function importX25519PublicKey(rawB64Url: string): Promise<CryptoKey> {
  const raw = base64UrlToBytes(rawB64Url)
  if (raw.byteLength !== 32) {
    throw new E2eeProtocolError('INVALID_KEY', 'X25519 公钥长度无效。')
  }
  return getSubtle().importKey('raw', toArrayBuffer(raw), { name: 'X25519' }, false, [])
}

async function importX25519PrivateKey(pkcs8B64Url: string): Promise<CryptoKey> {
  const pkcs8 = base64UrlToBytes(pkcs8B64Url)
  return getSubtle().importKey('pkcs8', toArrayBuffer(pkcs8), { name: 'X25519' }, false, ['deriveBits'])
}

export async function pushBindingProof(
  priv: string,
  host: string,
  token: string,
  c: { challenge: string; ephemeral: string; mode: string; generation: string },
) {
  const secret = await deriveX25519Bits(priv, c.ephemeral)
  const key = await getSubtle().importKey(
    'raw',
    toArrayBuffer(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const digest = bytesToHex(await sha256Bytes(textEncoder.encode(token)))
  const payload = JSON.stringify(['yss-push-device-v1', c.challenge, host, c.mode, c.generation, digest])
  return bytesToBase64Url(new Uint8Array(await getSubtle().sign('HMAC', key, textEncoder.encode(payload))))
}

async function deriveX25519Bits(
  privateKeyPkcs8B64Url: string,
  publicKeyRawB64Url: string,
): Promise<Uint8Array> {
  try {
    const [priv, pub] = await Promise.all([
      importX25519PrivateKey(privateKeyPkcs8B64Url),
      importX25519PublicKey(publicKeyRawB64Url),
    ])
    const bits = await getSubtle().deriveBits({ name: 'X25519', public: pub }, priv, 256)
    return new Uint8Array(bits)
  } catch (err) {
    if (!unsupported(err)) throw err
    const der = base64UrlToBytes(privateKeyPkcs8B64Url)
    try {
      const peer = base64UrlToBytes(publicKeyRawB64Url)
      if (
        peer.length !== 32 ||
        der.length !== keyHeader.length + 32 ||
        !constantTimeEqual(der.subarray(0, keyHeader.length), keyHeader)
      ) {
        throw new E2eeProtocolError('INVALID_KEY', 'X25519 密钥格式无效。')
      }
      const { x25519 } = await import('@noble/curves/ed25519.js')
      return x25519.getSharedSecret(der.subarray(keyHeader.length), peer)
    } finally {
      der.fill(0)
    }
  }
}

async function hkdfExpandKey(
  ikm: Uint8Array,
  salt: Uint8Array,
  info: string,
  algorithm: 'AES-GCM' | 'HMAC',
): Promise<CryptoKey> {
  const subtle = getSubtle()
  const baseKey = await subtle.importKey('raw', toArrayBuffer(ikm), 'HKDF', false, ['deriveKey'])
  if (algorithm === 'AES-GCM') {
    return subtle.deriveKey(
      {
        name: 'HKDF',
        hash: 'SHA-256',
        salt: toArrayBuffer(salt),
        info: toArrayBuffer(textEncoder.encode(info)),
      },
      baseKey,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt'],
    )
  }
  return subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: toArrayBuffer(salt),
      info: toArrayBuffer(textEncoder.encode(info)),
    },
    baseKey,
    { name: 'HMAC', hash: 'SHA-256', length: 256 },
    false,
    ['sign', 'verify'],
  )
}

/**
 * One-shot anonymous-sender sealed box encrypted to a known X25519 recipient public key.
 * Used during QR pairing so the one-time pairing code & device metadata stay E2EE even over Relay.
 */
export async function sealToPublicKey(
  recipientPublicKeyRawB64Url: string,
  plaintext: unknown,
  aadContext: string,
): Promise<SealedBoxPayload> {
  const subtle = getSubtle()
  const eph = await generateX25519KeyPair()
  const shared = await deriveX25519Bits(eph.privateKeyPkcs8B64Url, recipientPublicKeyRawB64Url)
  const salt = await sha256Bytes(
    concatBytes(base64UrlToBytes(eph.publicKeyRawB64Url), base64UrlToBytes(recipientPublicKeyRawB64Url)),
  )
  const key = await hkdfExpandKey(shared, salt, `yss-mobile-seal-v1|${aadContext}`, 'AES-GCM')
  const iv = randomBytes(12)
  const ptBytes = textEncoder.encode(JSON.stringify(plaintext))
  const aad = textEncoder.encode(`yss-mobile-seal-v1|${aadContext}|${eph.publicKeyRawB64Url}`)
  const ct = new Uint8Array(
    await subtle.encrypt(
      { name: 'AES-GCM', iv: toArrayBuffer(iv), additionalData: toArrayBuffer(aad) },
      key,
      toArrayBuffer(ptBytes),
    ),
  )
  return {
    v: E2EE_PROTOCOL_VERSION,
    epk: eph.publicKeyRawB64Url,
    iv: bytesToBase64Url(iv),
    ct: bytesToBase64Url(ct),
  }
}

export async function openSealedBox<T = unknown>(
  recipientPrivateKeyPkcs8B64Url: string,
  recipientPublicKeyRawB64Url: string,
  box: SealedBoxPayload,
  aadContext: string,
): Promise<T> {
  if (box.v !== E2EE_PROTOCOL_VERSION) {
    throw new E2eeProtocolError('DECRYPT_FAILED', '不支持的密封信封协议版本。')
  }
  const subtle = getSubtle()
  const shared = await deriveX25519Bits(recipientPrivateKeyPkcs8B64Url, box.epk)
  const salt = await sha256Bytes(
    concatBytes(base64UrlToBytes(box.epk), base64UrlToBytes(recipientPublicKeyRawB64Url)),
  )
  const key = await hkdfExpandKey(shared, salt, `yss-mobile-seal-v1|${aadContext}`, 'AES-GCM')
  const iv = base64UrlToBytes(box.iv)
  const ct = base64UrlToBytes(box.ct)
  const aad = textEncoder.encode(`yss-mobile-seal-v1|${aadContext}|${box.epk}`)
  try {
    const pt = new Uint8Array(
      await subtle.decrypt(
        { name: 'AES-GCM', iv: toArrayBuffer(iv), additionalData: toArrayBuffer(aad) },
        key,
        toArrayBuffer(ct),
      ),
    )
    return JSON.parse(textDecoder.decode(pt)) as T
  } catch {
    throw new E2eeProtocolError('DECRYPT_FAILED', '密封配对信封解密或完整性校验失败。')
  }
}

export interface SessionHandshakeParams {
  readonly role: TunnelRole
  readonly hostId: string
  readonly deviceId: string
  readonly sessionId: string
  readonly localStaticPrivateKeyPkcs8B64Url: string
  readonly remoteStaticPublicKeyRawB64Url: string
  readonly localEphemeralPrivateKeyPkcs8B64Url: string
  readonly remoteEphemeralPublicKeyRawB64Url: string
  readonly hostPublicKeyRawB64Url: string
  readonly devicePublicKeyRawB64Url: string
  readonly clientEphemeralPublicKeyRawB64Url: string
  readonly hostEphemeralPublicKeyRawB64Url: string
  readonly clientNonceB64Url: string
  readonly hostNonceB64Url: string
}

export class E2eeSessionCipher {
  private sendSeq = 0
  private lastRecvSeq = 0

  private constructor(
    readonly role: TunnelRole,
    readonly hostId: string,
    readonly deviceId: string,
    readonly sessionId: string,
    private readonly sendKey: CryptoKey,
    private readonly recvKey: CryptoKey,
    private readonly authKey: CryptoKey,
    private readonly transcriptHashHex: string,
  ) {}

  static async create(params: SessionHandshakeParams): Promise<E2eeSessionCipher> {
    const [staticShared, ephShared] = await Promise.all([
      deriveX25519Bits(params.localStaticPrivateKeyPkcs8B64Url, params.remoteStaticPublicKeyRawB64Url),
      deriveX25519Bits(params.localEphemeralPrivateKeyPkcs8B64Url, params.remoteEphemeralPublicKeyRawB64Url),
    ])
    const ikm = concatBytes(staticShared, ephShared)
    const transcript = [
      'yss-mobile-e2ee-v1',
      params.hostId,
      params.deviceId,
      params.sessionId,
      params.hostPublicKeyRawB64Url,
      params.devicePublicKeyRawB64Url,
      params.clientEphemeralPublicKeyRawB64Url,
      params.hostEphemeralPublicKeyRawB64Url,
      params.clientNonceB64Url,
      params.hostNonceB64Url,
    ].join('|')
    const transcriptHash = await sha256Bytes(textEncoder.encode(transcript))
    const transcriptHashHex = bytesToHex(transcriptHash)

    const [c2hKey, h2cKey, authKey] = await Promise.all([
      hkdfExpandKey(
        ikm,
        transcriptHash,
        `c2h|${params.hostId}|${params.deviceId}|${params.sessionId}`,
        'AES-GCM',
      ),
      hkdfExpandKey(
        ikm,
        transcriptHash,
        `h2c|${params.hostId}|${params.deviceId}|${params.sessionId}`,
        'AES-GCM',
      ),
      hkdfExpandKey(
        ikm,
        transcriptHash,
        `auth|${params.hostId}|${params.deviceId}|${params.sessionId}`,
        'HMAC',
      ),
    ])
    const sendKey = params.role === 'mobile' ? c2hKey : h2cKey
    const recvKey = params.role === 'mobile' ? h2cKey : c2hKey
    return new E2eeSessionCipher(
      params.role,
      params.hostId,
      params.deviceId,
      params.sessionId,
      sendKey,
      recvKey,
      authKey,
      transcriptHashHex,
    )
  }

  async computeHandshakeProof(
    label: 'code-words' | 'host-ack' | 'mobile-confirm' | 'host-revoked',
  ): Promise<string> {
    const sig = await getSubtle().sign(
      'HMAC',
      this.authKey,
      toArrayBuffer(textEncoder.encode(`${label}|${this.transcriptHashHex}`)),
    )
    return bytesToBase64Url(new Uint8Array(sig))
  }

  async verifyHandshakeProof(
    label: 'host-ack' | 'mobile-confirm' | 'host-revoked',
    proofB64Url: string,
  ): Promise<boolean> {
    try {
      const expected = base64UrlToBytes(await this.computeHandshakeProof(label))
      const actual = base64UrlToBytes(proofB64Url)
      return constantTimeEqual(expected, actual)
    } catch {
      return false
    }
  }

  private buildAad(dir: TunnelDirection, seq: number): Uint8Array {
    return textEncoder.encode(
      `yss-mobile-e2ee-v1|${this.hostId}|${this.deviceId}|${this.sessionId}|${dir}|${seq}`,
    )
  }

  // AES-GCM completions may arrive out of order. Keep wire order equal to sequence order.
  private sending = Promise.resolve()

  encrypt(payload: unknown): Promise<EncryptedEnvelope> {
    const pending = this.sending.then(() => this.encryptNext(payload))
    this.sending = pending.then(
      () => undefined,
      () => undefined,
    )
    return pending
  }

  private async encryptNext(payload: unknown): Promise<EncryptedEnvelope> {
    this.sendSeq += 1
    const seq = this.sendSeq
    const dir: TunnelDirection = this.role === 'mobile' ? 'c2h' : 'h2c'
    const iv = randomBytes(12)
    const pt = textEncoder.encode(JSON.stringify(payload))
    const aad = this.buildAad(dir, seq)
    const ct = new Uint8Array(
      await getSubtle().encrypt(
        { name: 'AES-GCM', iv: toArrayBuffer(iv), additionalData: toArrayBuffer(aad) },
        this.sendKey,
        toArrayBuffer(pt),
      ),
    )
    return {
      type: 'cipher',
      v: E2EE_PROTOCOL_VERSION,
      hostId: this.hostId,
      deviceId: this.deviceId,
      sessionId: this.sessionId,
      dir,
      seq,
      iv: bytesToBase64Url(iv),
      ct: bytesToBase64Url(ct),
    }
  }

  async decrypt<T = unknown>(envelope: EncryptedEnvelope): Promise<T> {
    if (
      envelope.type !== 'cipher' ||
      envelope.v !== E2EE_PROTOCOL_VERSION ||
      envelope.hostId !== this.hostId ||
      envelope.deviceId !== this.deviceId ||
      envelope.sessionId !== this.sessionId
    ) {
      throw new E2eeProtocolError('SESSION_MISMATCH', '密文信封与当前加密会话上下文不匹配。')
    }
    const expectedDir: TunnelDirection = this.role === 'mobile' ? 'h2c' : 'c2h'
    if (envelope.dir !== expectedDir) {
      throw new E2eeProtocolError('DIRECTION_MISMATCH', '密文方向非法，疑似反射攻击。')
    }
    if (!Number.isInteger(envelope.seq) || envelope.seq <= this.lastRecvSeq) {
      throw new E2eeProtocolError('REPLAY_DETECTED', '检测到密文序号回退或重放，已拒绝。')
    }
    const iv = base64UrlToBytes(envelope.iv)
    const ct = base64UrlToBytes(envelope.ct)
    const aad = this.buildAad(expectedDir, envelope.seq)
    try {
      const pt = new Uint8Array(
        await getSubtle().decrypt(
          { name: 'AES-GCM', iv: toArrayBuffer(iv), additionalData: toArrayBuffer(aad) },
          this.recvKey,
          toArrayBuffer(ct),
        ),
      )
      this.lastRecvSeq = envelope.seq
      return JSON.parse(textDecoder.decode(pt)) as T
    } catch {
      throw new E2eeProtocolError('DECRYPT_FAILED', '端到端密文解密或认证标签校验失败。')
    }
  }
}
