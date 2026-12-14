import {
  PairingRejectedError,
  type PairedHostProfile,
  type WebSocketFactory,
  relayCloseMessage,
} from './client.js'
import {
  assertHostFingerprintMatch,
  base64UrlToBytes,
  bytesToBase64Url,
  computePublicKeyFingerprint,
  E2eeSessionCipher,
  generateX25519KeyPair,
  randomBytes,
  randomHex,
  sha256Bytes,
  type EncryptedEnvelope,
  type X25519IdentityKeyPair,
} from './crypto.js'
import { codeWords } from './code-words.js'
import { parsePairingUri, PUBLIC_PAIR_RELAY } from './protocol.js'

const INVALID = '设备码无效或已过期。请在工作台重新生成。'
const idPattern = /^[a-zA-Z0-9_.:-]{8,64}$/

function canonical32(value: unknown): value is string {
  return (
    typeof value === 'string' && /^[\w-]{43}$/.test(value) && bytesToBase64Url(base64UrlToBytes(value)) === value
  )
}

function canonicalPublicKey(value: unknown) {
  if (!canonical32(value)) return false
  const coordinate = base64UrlToBytes(value).reduceRight((n, byte) => (n << 8n) + BigInt(byte), 0n)
  return coordinate > 1n && coordinate < (1n << 255n) - 19n
}

export interface DeviceCodeReview {
  readonly hostId: string
  readonly hostAlias: string
  readonly shortFingerprint: string
  readonly words: readonly string[]
  readonly expiresAt: string
}

export interface DeviceCodeRequest {
  readonly code: string
  readonly deviceName: string
  readonly profile?: PairedHostProfile
  readonly route: 'direct' | 'relay'
  readonly url?: string
  readonly signal?: AbortSignal
  readonly webSocketFactory?: WebSocketFactory
  readonly onReview: (review: DeviceCodeReview) => void
}

interface Challenge {
  stage: 'challenge'
  hostId: string
  hostPubKey: string
  inviteId: string
  deviceId: string
  purpose: 'add' | 'repair'
  ephemeralPubKey: string
  nonce: string
  expiresAt: string
}

function directEndpoint(raw: string | undefined) {
  const fail = () => new PairingRejectedError('无效的私网服务地址。请重新查找。')
  if (!raw || !/^ws:\/\/(?:\d{1,3}\.){3}\d{1,3}:\d{1,5}\/direct$/.test(raw)) throw fail()
  let u: URL
  try {
    u = new URL(raw)
  } catch {
    throw fail()
  }
  const [a, b] = u.hostname.split('.').map(Number)
  if (!(a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31))) throw fail()
  return u.toString()
}

/** Obtain a key-bound invitation. No registration or persistent changes happen until the caller
 * checks the words with the user and redeems it using this exact device identity. */
export async function requestPairingByCode(input: DeviceCodeRequest): Promise<{
  pairingUri: string
  deviceKeyPair: X25519IdentityKeyPair
}> {
  const { profile, code, signal, route } = input
  if (typeof code !== 'string' || !/^\d{6}$/.test(code)) throw new PairingRejectedError('请输入六位数字设备码。')
  const url = route === 'relay' ? PUBLIC_PAIR_RELAY : directEndpoint(input.url)
  const purpose = profile ? 'repair' : 'add'
  const sessionId = randomHex(16)
  const nonce = bytesToBase64Url(randomBytes(32))
  const ephemeral = await generateX25519KeyPair()
  const deviceKeyPair = profile
    ? {
        privateKeyPkcs8B64Url: profile.devicePrivKey,
        publicKeyRawB64Url: profile.devicePubKey,
        ...(await computePublicKeyFingerprint(profile.devicePubKey)),
      }
    : await generateX25519KeyPair()
  const devicePubKey = deviceKeyPair.publicKeyRawB64Url
  const ephemeralPubKey = ephemeral.publicKeyRawB64Url
  const transcript = JSON.stringify(['yss-code-v1', sessionId, purpose, devicePubKey, ephemeralPubKey, nonce])
  const commitment = bytesToBase64Url(await sha256Bytes(new TextEncoder().encode(transcript)))
  const cancelled = new PairingRejectedError('已取消本次配对。')
  if (signal?.aborted) throw cancelled
  const socket = input.webSocketFactory ? input.webSocketFactory(url) : new WebSocket(url)
  const unreachable =
    route === 'relay'
      ? '无法安全连接公共中继，请检查网络或改用同一 Wi-Fi。'
      : '未能连接私网主机。请检查网络，或选择远程查找。'

  return new Promise((resolve, reject) => {
    let done = false
    let challenge: Challenge | undefined
    let cipher: E2eeSessionCipher | undefined
    let reviewed = false
    let deadline = Date.now() + 120000
    let timer = setTimeout(() => fail(unreachable), 10000)
    const abort = () => fail(cancelled)
    function close() {
      done = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      socket.close()
    }
    function fail(reason: string | Error = INVALID) {
      if (done) return
      close()
      reject(typeof reason === 'string' ? new PairingRejectedError(reason) : reason)
    }
    function send(data: unknown) {
      if (done) return
      if (Date.now() >= deadline) return fail()
      socket.send(JSON.stringify(data))
    }
    async function reveal(packet: Challenge) {
      const { hostId, deviceId, hostPubKey, inviteId } = packet
      const expiration = Date.parse(packet.expiresAt)
      if (
        !Number.isFinite(expiration) ||
        expiration <= Date.now() ||
        packet.purpose !== purpose ||
        ![hostId, deviceId].every((id) => typeof id === 'string' && idPattern.test(id)) ||
        typeof inviteId !== 'string' ||
        !/^[a-f0-9]{32}$/.test(inviteId) ||
        !canonicalPublicKey(hostPubKey) ||
        !canonicalPublicKey(packet.ephemeralPubKey) ||
        !canonical32(packet.nonce)
      )
        return fail()
      if (profile) {
        if (profile.hostId !== hostId || profile.deviceId !== deviceId)
          return fail('请从原工作台为这台 iPhone 生成修复码。')
        if (profile.hostPubKey !== hostPubKey) return fail('主机指纹异常。已阻断修复，请回原工作台核对。')
        await assertHostFingerprintMatch(profile.hostFingerprint, hostPubKey)
      }
      deadline = Math.min(deadline, expiration)
      challenge = packet
      cipher = await E2eeSessionCipher.create({
        role: 'mobile',
        hostId,
        deviceId,
        sessionId: `code_v1_${sessionId}_${inviteId}_${purpose}`,
        localStaticPrivateKeyPkcs8B64Url: deviceKeyPair.privateKeyPkcs8B64Url,
        remoteStaticPublicKeyRawB64Url: hostPubKey,
        localEphemeralPrivateKeyPkcs8B64Url: ephemeral.privateKeyPkcs8B64Url,
        remoteEphemeralPublicKeyRawB64Url: packet.ephemeralPubKey,
        hostPublicKeyRawB64Url: hostPubKey,
        devicePublicKeyRawB64Url: devicePubKey,
        clientEphemeralPublicKeyRawB64Url: ephemeralPubKey,
        hostEphemeralPublicKeyRawB64Url: packet.ephemeralPubKey,
        clientNonceB64Url: nonce,
        hostNonceB64Url: packet.nonce,
      })
      const deviceName = input.deviceName.trim().slice(0, 64) || '我的手机'
      const box = await cipher.encrypt({ kind: 'code_request', code, deviceName })
      send({
        type: 'pair_code_frame',
        sessionId,
        payload: { stage: 'reveal', devicePubKey, ephemeralPubKey, nonce, box },
      })
    }
    async function receive(data: string) {
      if (done) return
      if (data.length > 65536 || Date.now() >= deadline) return fail()
      const frame = JSON.parse(data)
      if (frame.sessionId !== sessionId || frame.type !== 'pair_code_frame') return fail()
      const packet = frame.payload as
        Challenge | { stage: 'review' | 'approved' | 'rejected'; box: EncryptedEnvelope }
      if (packet.stage === 'rejected') return fail(reviewed ? '工作台已拒绝或取消申请。' : INVALID)
      if (!cipher || !challenge) return packet.stage === 'challenge' ? reveal(packet) : fail()
      if (packet.stage === 'challenge') return fail()
      const { hostPubKey, hostId, deviceId } = challenge
      if (!reviewed && packet.stage === 'review') {
        const review = await cipher.decrypt<{ kind: string; hostAlias: string }>(packet.box)
        if (review.kind !== 'code_review' || typeof review.hostAlias !== 'string' || review.hostAlias.length > 256)
          return fail()
        const words = codeWords(base64UrlToBytes(await cipher.computeHandshakeProof('code-words')))
        const { shortFingerprint } = await computePublicKeyFingerprint(hostPubKey)
        if (done || Date.now() >= deadline) return fail()
        clearTimeout(timer)
        timer = setTimeout(() => fail(), deadline - Date.now())
        reviewed = true
        const hostAlias =
          review.hostAlias
            .replace(/[\p{Cc}\p{Cf}]/gu, '')
            .trim()
            .slice(0, 80) || hostId
        input.onReview({ hostId, hostAlias, shortFingerprint, words, expiresAt: new Date(deadline).toISOString() })
        return
      }
      if (!reviewed || packet.stage !== 'approved') return fail()
      const approval = await cipher.decrypt<{ kind: string; pairingUri: string }>(packet.box)
      if (approval.kind !== 'code_approved' || typeof approval.pairingUri !== 'string') return fail()
      const qr = parsePairingUri(approval.pairingUri)
      if (
        qr.hostId !== hostId ||
        qr.hostPubKey !== hostPubKey ||
        qr.deviceId !== deviceId ||
        qr.repairDeviceId !== profile?.deviceId ||
        Date.parse(qr.expiresAt) <= Date.now()
      )
        return fail()
      await assertHostFingerprintMatch(qr.hostFingerprint, hostPubKey)
      if (done || Date.now() >= deadline) return fail()
      close()
      resolve({ pairingUri: approval.pairingUri, deviceKeyPair })
    }
    signal?.addEventListener('abort', abort, { once: true })
    socket.addEventListener('open', () => {
      try {
        send({
          type: 'pair_code_lookup',
          sessionId,
          ...(route === 'relay' ? { code } : {}),
          payload: { stage: 'commit', commitment },
        })
      } catch {
        fail(unreachable)
      }
    })
    // A relay can close immediately after approval. Authenticate the last frame before processing close.
    let inbound = Promise.resolve()
    let received = 0
    socket.addEventListener('message', (event) => {
      if (++received > 4) return fail()
      inbound = inbound.then(() => receive(String(event.data))).catch(() => fail())
    })
    socket.addEventListener('close', (event) => {
      void inbound.then(() => fail(relayCloseMessage(event.reason) ?? (reviewed ? INVALID : unreachable)))
    })
    socket.addEventListener('error', () => {
      void inbound.then(() => fail(unreachable))
    })
  })
}
