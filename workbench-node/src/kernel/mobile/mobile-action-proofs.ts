import { createHash, createPublicKey, randomBytes, verify } from 'node:crypto'
import { verifyAttestation } from 'node-app-attest'
import { WorkbenchError } from '../../protocol.js'
import type { MobileDeviceRepository, StoredPairedMobileDevice } from '../storage/mobile-device-repository.js'

const ttl = 90_000
const teamId = () => process.env.YSS_MOBILE_APPLE_TEAM_ID?.trim() ?? ''
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const fail = (message: string): never => {
  throw new WorkbenchError('FORBIDDEN', message, 403, { requiredLevel: 'L3', reason: 'L3_PROOF_REQUIRED' })
}
export interface ActionEvidence {
  action: 'takeover_full_access_session' | 'approve_gui_single_foreground'
  requestId: string
  operationId: string
  path: string
  bodyDigest: string
  scope: string
  target: string
  summary: string
}

interface PendingProof {
  nonce: string
  issued: number
  binding: string
  challenge: string
  enrollment?: { team: string; publicKey: string }
}

function verifySignature(publicKey: string, signature: string, challenge: string): boolean {
  const bytes = Buffer.from(publicKey, 'base64')
  if (bytes.length !== 65 || bytes[0] !== 4 || bytes.toString('base64') !== publicKey) return false
  const key = createPublicKey({ format: 'jwk', key: {
    kty: 'EC', crv: 'P-256',
    x: bytes.subarray(1, 33).toString('base64url'), y: bytes.subarray(33).toString('base64url'),
  } })
  const sig = Buffer.from(signature, 'base64')
  return sig.toString('base64') === signature && verify('sha256', Buffer.from(challenge), key, sig)
}

/**
 * Only the production iOS plugin can attest a newly created, biometryCurrentSet-protected
 * Secure Enclave key. Never accept a caller-supplied replacement for a pinned key.
 * A new challenge supersedes the previous one for this device. Restart loses all challenges.
 */
export class MobileActionProofs {
  private readonly pending = new Map<string, PendingProof>()

  constructor(private readonly repo: MobileDeviceRepository) {}

  reason(device: StoredPairedMobileDevice): string {
    if (device.devicePlatform !== 'ios') return '此设备不支持 iPhone 逐笔核验。'
    if (!/^[A-Z0-9]{10}$/.test(teamId())) return '主机尚未配置受信任的 iPhone 应用签名团队。'
    if (device.iosActionKey && device.iosActionKey.team !== teamId()) return '应用签名团队已变更，请回桌面重新核对设备授信。'
    return ''
  }

  private subject(deviceId: string) {
    const host = this.repo.findHostConfig()
    const dev = this.repo.findDevice(deviceId)
    if (!host || dev?.status !== 'active' || !dev.highPrivilege) return fail('本机授信已失效，请回目标主机核查。')
    const reason = this.reason(dev)
    if (reason) return fail(reason)
    const slot = digest([host.hostId, host.hostFingerprint, deviceId, dev.deviceFingerprint, dev.pairedAt, dev.trustVersion])
    const identity = digest([slot, dev.trustVersion, teamId(), dev.iosActionKey])
    return { dev, host, slot, identity }
  }

  issue(deviceId: string, evidence: ActionEvidence) {
    const { dev, host, slot, identity } = this.subject(deviceId)
    const nonce = randomBytes(32).toString('hex')
    const issued = Date.now()
    const challenge = JSON.stringify({
      purpose: 'yss-mobile-action-v1', nonce, slot, identity, issued, expiresAt: issued + ttl,
      deviceId, hostId: host.hostId, hostFingerprint: host.hostFingerprint,
      host: host.hostAlias + ' · ' + host.shortFingerprint,
      publicKey: dev.iosActionKey?.publicKey ?? '', ...evidence,
    })
    for (const [id, old] of this.pending) if (issued - old.issued >= ttl) this.pending.delete(id)
    this.pending.set(deviceId, { nonce, issued, challenge, binding: digest([identity, evidence]) })
    return { challenge }
  }

  // Registration only stages a candidate for this nonce. Pin it *after* proof of possession.
  enroll(deviceId: string, input: { nonce: string; publicKey: string; attestation: string; keyId: string }) {
    const { dev, identity } = this.subject(deviceId)
    const current = this.pending.get(deviceId)
    if (!current || current.nonce !== input.nonce || current.enrollment || dev.iosActionKey ||
        !this.fresh(current.issued) || JSON.parse(current.challenge).identity !== identity)
      return fail('密钥登记已失效，请重新核验。')
    try {
      verifyAttestation({
        attestation: Buffer.from(input.attestation, 'base64'),
        challenge: current.challenge + '\n' + input.publicKey,
        keyId: input.keyId,
        teamIdentifier: teamId(),
        bundleIdentifier: 'com.yss.bot.mobile',
        allowDevelopmentEnvironment: false,
      })
    } catch {
      this.pending.delete(deviceId)
      return fail('主机无法验证 iPhone 应用与生物识别密钥，请在桌面原卡办理。')
    }
    current.enrollment = { team: teamId(), publicKey: input.publicKey }
    return { ok: true }
  }

  private fresh(issued: number) {
    const elapsed = Date.now() - issued
    return elapsed >= 0 && elapsed < ttl
  }

  consume(deviceId: string, token: string, evidence: ActionEvidence) {
    const current = this.pending.get(deviceId)
    const parts = /^([a-f0-9]{64})\.([A-Za-z0-9+/]{90,96}={0,2})$/.exec(token)
    if (!current || !parts || current.nonce !== parts[1]) return fail('缺少主机签发的本次核验，或该核验已使用。')
    this.pending.delete(deviceId)
    const { dev, identity } = this.subject(deviceId)
    const key = dev.iosActionKey ?? current.enrollment
    if (!key || !this.fresh(current.issued) || current.binding !== digest([identity, evidence]))
      return fail('目标、授权、操作或证据已变化，或本笔核验超时。请核对原卡。')
    let verified = false
    try { verified = verifySignature(key.publicKey, parts[2]!, current.challenge) } catch { /* invalid point */ }
    if (!verified) return fail('主机未能验证本笔生物识别签名，请重新核验。')
    if (!dev.iosActionKey) this.repo.saveDevice({ ...dev, iosActionKey: key })
    const pinned = this.subject(deviceId).identity
    return () => {
      if (!this.fresh(current.issued) || this.subject(deviceId).identity !== pinned)
        return fail('执行前设备授信变化或核验已过期。')
    }
  }
}
