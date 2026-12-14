import { randomBytes, randomInt } from 'node:crypto'
import { WorkbenchError } from '../../protocol.js'
import type { MobilePairingDecision } from '../../protocol/contracts/mobile.js'
import { encodeMobilePairingUri, type PairingQrPayload, type PairingSealedRequest } from '../../protocol/mobile-e2ee.js'
import { codeChallenge, equalSecret } from '../../protocol/mobile-pairing-proof.js'
import { currentPrivateNetworks, type PrivateNetwork } from './mobile-connectivity.js'
import { publishPairService } from './mobile-bonjour.js'

type Packet = Record<string, unknown>
type Channel = (frame: Packet) => boolean
type Challenge = Awaited<ReturnType<typeof codeChallenge>>
type Review = Awaited<ReturnType<Challenge['verify']>>
interface Request {
  sessionId: string
  channel: Channel
  remote: boolean
  challenge?: Challenge
  review?: Review
  requestId?: string
  deadline?: NodeJS.Timeout
  deciding?: boolean
}
interface Invitation {
  inviteId: string
  qr: PairingQrPayload
  expiresAt: number
  hostPrivate: string
  deadline: NodeJS.Timeout
  reservation?: (code?: string) => void
  remote: boolean
  bonjourName?: string
  unpublish?: () => void
  localError?: string
  deviceCode?: string
  failures: number
  request?: Request
  approvedKey?: string
}
const conflict = () => new WorkbenchError('CONFLICT', '邀请或设备申请已失效，请重新核对。', 409)
const id = () => randomBytes(16).toString('hex')

/** The QR, six digits, pending request and approved key share one in-memory, single-use invitation. */
export class MobilePairing {
  private current?: Invitation
  private relay?: Channel

  constructor(private readonly activeDeviceKey: (deviceId: string) => string | undefined) {}

  private active() {
    if (this.current && this.current.expiresAt <= Date.now()) this.cancel()
    return this.current
  }

  status() {
    const current = this.active()
    if (!current) return null
    const { inviteId, qr, expiresAt, request, deviceCode, bonjourName, localError, remote, approvedKey } = current
    return {
      inviteId,
      expiresAt: qr.expiresAt,
      repairDeviceId: qr.repairDeviceId,
      remainingSeconds: Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000)),
      deviceCode,
      bonjourName,
      localError,
      remote,
      approved: Boolean(approvedKey),
      pending:
        request?.review && request.requestId
          ? {
              requestId: request.requestId,
              deviceName: request.review.deviceName,
              words: request.review.words,
            }
          : undefined,
    }
  }

  async create(qr: PairingQrPayload, hostPrivate: string, network?: PrivateNetwork) {
    this.cancel()
    const inviteId = id()
    const expiresAt = Date.parse(qr.expiresAt)
    const deadline = setTimeout(() => this.cancel(), expiresAt - Date.now()).unref()
    const batch: Invitation = { qr, hostPrivate, inviteId, expiresAt, deadline, failures: 0, remote: false }
    this.current = batch
    const relay = this.relay
    if (relay && qr.relayUrl) {
      const code = await new Promise<string | undefined>((resolve) => {
        const timer = setTimeout(() => batch.reservation?.(), 4500).unref()
        batch.reservation = (value) => {
          clearTimeout(timer)
          batch.reservation = undefined
          resolve(value)
        }
        const ttlSeconds = Math.min(120, Math.ceil((expiresAt - Date.now()) / 1000))
        if (!relay({ type: 'pair_code_create', inviteId, ttlSeconds })) batch.reservation()
      })
      if (this.active() !== batch) throw conflict()
      if (code && this.relay === relay) {
        batch.remote = true
        batch.deviceCode = code
      } else {
        relay({ type: 'pair_code_cancel', inviteId })
      }
    }
    if (network && qr.directUrl) {
      // Relay reservation is asynchronous. Re-attest the exact interface before publishing anything.
      const allowed = (await currentPrivateNetworks()).some(
        (item) => item.id === network.id && item.name === network.name && item.address === network.address,
      )
      if (this.active() !== batch) throw conflict()
      if (!allowed) {
        this.cancel()
        throw conflict()
      }
      const name = 'YSS-' + randomBytes(4).toString('hex').toUpperCase()
      const unavailable = () => {
        batch.bonjourName = undefined
        batch.localError = '同网发现不可用，请检查本地网络权限，或使用二维码、完整链接。'
        if (!batch.remote) batch.deviceCode = undefined
        if (batch.request && !batch.request.remote) this.failed(batch, batch.request)
      }
      try {
        batch.unpublish = publishPairService(network.name, name, Number(new URL(qr.directUrl).port || 80), unavailable)
        batch.bonjourName = name
        batch.deviceCode ??= randomInt(1_000_000).toString().padStart(6, '0')
      } catch {
        unavailable()
      }
    }
    const status = this.status()
    if (status?.inviteId !== inviteId) throw conflict()
    return status
  }

  cancel() {
    const batch = this.current
    if (!batch) return
    this.current = undefined
    clearTimeout(batch.deadline)
    if (batch.reservation) {
      this.relay?.({ type: 'pair_code_cancel', inviteId: batch.inviteId })
      batch.reservation()
    }
    this.stopCode(batch)
  }

  private stopCode(batch: Invitation) {
    if (batch.request) this.release(batch, batch.request)
    batch.unpublish?.()
    batch.unpublish = undefined
    batch.bonjourName = batch.deviceCode = undefined
    if (batch.remote) this.relay?.({ type: 'pair_code_cancel', inviteId: batch.inviteId })
    batch.remote = false
  }

  // Called in the synchronous check-and-save section. Legacy QR clients may generate their own id.
  matches(req: PairingSealedRequest) {
    const batch = this.active()
    if (!batch || batch.qr.repairDeviceId || !equalSecret(batch.qr.code, req.code)) return false
    if (batch.approvedKey && req.devicePubKey !== batch.approvedKey) return false
    return (!batch.approvedKey && !req.challenge) || batch.qr.deviceId === req.deviceId
  }

  revoke(deviceId: string) {
    if (this.current?.qr.repairDeviceId === deviceId) this.cancel()
  }

  repair(deviceId: string, code: string) {
    const batch = this.active()
    if (
      !batch ||
      batch.qr.repairDeviceId !== deviceId ||
      !equalSecret(batch.qr.code, code) ||
      !this.activeDeviceKey(deviceId)
    ) {
      throw conflict()
    }
    this.cancel()
  }

  connectRelay(channel?: Channel) {
    if (this.relay === channel) return
    const batch = this.current
    if (batch?.remote || batch?.reservation) this.cancel()
    this.relay = channel
  }

  relayFrame(channel: Channel, packet: Packet) {
    const batch = this.active()
    if (channel !== this.relay || !batch || packet.inviteId !== batch.inviteId) return
    if (packet.type === 'pair_code_created') {
      const code = packet.code
      batch.reservation?.(typeof code === 'string' && /^\d{6}$/.test(code) ? code : undefined)
    } else if (packet.type === 'pair_code_expired') {
      if (batch.remote) this.cancel()
      else batch.reservation?.()
    } else if (packet.type === 'pair_code_closed') {
      if (batch.request?.sessionId === packet.sessionId) this.disconnect(channel)
    } else if (batch.remote) {
      this.receive(channel, packet, true)
    }
  }

  disconnect(channel: Channel) {
    const batch = this.current
    if (batch?.request?.channel === channel) this.failed(batch, batch.request)
  }

  receive(channel: Channel, packet: Packet, remote = false) {
    const batch = this.active()
    const sessionId = packet.sessionId
    if (typeof sessionId !== 'string' || !/^[a-f0-9]{32}$/.test(sessionId)) return
    const start = packet.type === (remote ? 'pair_code_request' : 'pair_code_lookup')
    if (!batch?.deviceCode || !(remote ? batch.remote : batch.bonjourName) || (start && batch.request)) {
      if (remote) channel({ type: 'pair_code_closed', inviteId: batch?.inviteId, sessionId })
      else channel({ type: 'pair_code_expired', sessionId })
      return
    }
    if (start) {
      const request: Request = { sessionId, channel, remote }
      request.deadline = setTimeout(() => this.failed(batch, request), 12_000).unref()
      batch.request = request
      void this.begin(batch, request, packet.payload as Packet).catch(() => this.failed(batch, request))
    } else if (packet.type === 'pair_code_frame') {
      const request = batch.request
      if (request?.channel !== channel || request.sessionId !== sessionId || !request.challenge) return
      const challenge = request.challenge
      request.challenge = undefined
      void this.verify(batch, request, challenge, packet.payload as Packet).catch(() => this.failed(batch, request))
    }
  }

  private async begin(batch: Invitation, request: Request, payload: Packet) {
    const exchange = await codeChallenge(request.sessionId, batch.inviteId, batch.qr, batch.hostPrivate, payload)
    if (this.active() !== batch || batch.request !== request) return
    request.challenge = exchange
    if (!this.send(batch, request, exchange.challenge)) this.failed(batch, request)
  }

  private async verify(batch: Invitation, request: Request, challenge: Challenge, payload: Packet) {
    const review = await challenge.verify(payload, batch.deviceCode!)
    if (this.active() !== batch || batch.request !== request || !batch.deviceCode) return
    const repair = batch.qr.repairDeviceId
    if (repair && this.activeDeviceKey(repair) !== review.devicePubKey) return this.failed(batch, request)
    clearTimeout(request.deadline)
    request.review = review
    request.requestId = id()
    if (!this.send(batch, request, { stage: 'review', box: review.review })) this.failed(batch, request)
  }

  async decide(input: MobilePairingDecision) {
    const batch = this.active()
    if (!batch || batch.inviteId !== input.inviteId) throw conflict()
    if (input.action === 'cancel') return this.cancel()
    const request = batch.request
    if (!request?.review || request.deciding || request.requestId !== input.requestId) throw conflict()
    if (input.action === 'reject') return this.failed(batch, request)
    if (input.wordsConfirmed !== true) throw new WorkbenchError('INVALID_INPUT', '请先确认两端的四个核对词一致。', 400)
    request.deciding = true
    const qr = { ...batch.qr, code: randomBytes(32).toString('base64url') }
    try {
      const box = await request.review.cipher.encrypt({ kind: 'code_approved', pairingUri: encodeMobilePairingUri(qr) })
      if (this.active() !== batch || batch.request !== request || !batch.deviceCode) throw conflict()
      if (qr.repairDeviceId && this.activeDeviceKey(qr.repairDeviceId) !== request.review.devicePubKey) throw conflict()
      // Rotate the QR secret and bind the replacement before releasing it. No await until the old paths are gone.
      batch.approvedKey = request.review.devicePubKey
      batch.qr = qr
      if (!this.send(batch, request, { stage: 'approved', box })) throw conflict()
      batch.request = undefined
      this.stopCode(batch)
    } catch {
      if (this.current === batch) this.cancel()
      throw conflict()
    }
  }

  private send(batch: Invitation, request: Request, payload: Packet) {
    return request.channel({
      type: 'pair_code_frame',
      sessionId: request.sessionId,
      ...(request.remote ? { inviteId: batch.inviteId } : {}),
      payload,
    })
  }

  private release(batch: Invitation, request: Request) {
    clearTimeout(request.deadline)
    this.send(batch, request, { stage: 'rejected' })
    if (request.remote)
      request.channel({
        type: 'pair_code_closed',
        inviteId: batch.inviteId,
        sessionId: request.sessionId,
      })
  }

  private failed(batch: Invitation, request: Request) {
    if (this.current !== batch || batch.request !== request) return
    batch.request = undefined
    this.release(batch, request)
    if (++batch.failures >= 5) this.cancel()
  }
}
