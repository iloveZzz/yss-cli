import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { codeWords } from './code-words.js'
import {
  generateMobileX25519KeyPair,
  HostE2eeSessionCipher,
  type EncryptedEnvelope,
  type PairingQrPayload,
} from './mobile-e2ee.js'

type Packet = Record<string, unknown>

export function canonical32(value: unknown): value is string {
  if (typeof value !== 'string' || value.length !== 43) return false
  const bytes = Buffer.from(value, 'base64url')
  return bytes.length === 32 && bytes.toString('base64url') === value
}

// X25519 masks the high bit and reduces coordinates mod p. Reject aliases before binding an identity.
export function canonicalPublicKey(value: unknown): value is string {
  if (!canonical32(value)) return false
  const x = BigInt('0x' + Buffer.from(value, 'base64url').reverse().toString('hex'))
  return x > 1n && x < (1n << 255n) - 19n
}

export function equalSecret(secret: string, value: unknown): boolean {
  if (typeof value !== 'string') return false
  const left = Buffer.from(secret)
  const right = Buffer.from(value)
  return left.length === right.length && timingSafeEqual(left, right)
}

/** Commit before issuing our nonce. Both static identities and both ephemeral keys enter the transcript. */
export async function codeChallenge(
  sessionId: string,
  inviteId: string,
  qr: PairingQrPayload,
  hostPrivate: string,
  payload: Packet,
) {
  if (payload.stage !== 'commit' || !canonical32(payload.commitment) || !qr.deviceId) throw new Error('commit')
  const { hostId, hostPubKey, deviceId, expiresAt } = qr
  const purpose = qr.repairDeviceId ? 'repair' : 'add'
  const nonce = randomBytes(32).toString('base64url')
  const ephemeral = await generateMobileX25519KeyPair()
  const ephemeralPubKey = ephemeral.publicKeyRawB64Url

  return {
    challenge: { stage: 'challenge', hostId, hostPubKey, inviteId, deviceId, purpose, ephemeralPubKey, nonce, expiresAt },
    async verify(reveal: Packet, code: string) {
      const { devicePubKey, ephemeralPubKey: clientEphemeral, nonce: clientNonce } = reveal
      if (
        reveal.stage !== 'reveal' ||
        !canonicalPublicKey(devicePubKey) ||
        !canonicalPublicKey(clientEphemeral) ||
        !canonical32(clientNonce)
      )
        throw new Error('reveal')
      const commitment = createHash('sha256')
        .update(JSON.stringify(['yss-code-v1', sessionId, purpose, devicePubKey, clientEphemeral, clientNonce]))
        .digest('base64url')
      if (!equalSecret(commitment, payload.commitment)) throw new Error('commitment')
      const cipher = await HostE2eeSessionCipher.createHost({
        hostId,
        deviceId,
        sessionId: `code_v1_${sessionId}_${inviteId}_${purpose}`,
        hostStaticPrivKey: hostPrivate,
        hostStaticPubKey: hostPubKey,
        deviceStaticPubKey: devicePubKey,
        hostEphPrivKey: ephemeral.privateKeyPkcs8B64Url,
        hostEphPubKey: ephemeralPubKey,
        clientEphPubKey: clientEphemeral,
        clientNonce,
        hostNonce: nonce,
      })
      const req = await cipher.decrypt(reveal.box as EncryptedEnvelope)
      if (req.kind !== 'code_request' || !equalSecret(code, req.code) || typeof req.deviceName !== 'string') {
        throw new Error('request')
      }
      const deviceName =
        req.deviceName
          .replace(/[\p{Cc}\p{Cf}]/gu, '')
          .trim()
          .slice(0, 60) || 'iPhone'
      const words = codeWords(Buffer.from(await cipher.computeProof('code-words'), 'base64url'))
      const review = await cipher.encrypt({ kind: 'code_review', hostAlias: qr.hostAlias })
      return { deviceName, devicePubKey, words, review, cipher }
    },
  }
}
