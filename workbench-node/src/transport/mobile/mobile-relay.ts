import { createHmac, createPrivateKey, createPublicKey, diffieHellman } from 'node:crypto'
import { WebSocket } from 'ws'
import { activeRelayUrl, grantKey, relayEndpoint, relayMode } from '../../kernel/mobile/mobile-connectivity.js'
import type { MobileControlService } from '../../kernel/mobile/mobile-control-service.js'
import type { StoredMobileHostConfig } from '../../kernel/storage/mobile-device-repository.js'
import { canonical32, canonicalPublicKey } from '../../protocol/mobile-pairing-proof.js'

type Packet = Record<string, unknown>
interface RelayHooks {
  reset(): void
  unbound(key: string): void
  message(raw: string, send: (frame: Packet) => boolean, current: () => boolean): void
}

function hostProof(cfg: StoredMobileHostConfig, packet: Packet): string {
  const { hostId, hostPubKey, hostPrivKey } = cfg
  const { ephemeralPubKey, nonce } = packet
  if (packet.hostId !== hostId || !canonicalPublicKey(ephemeralPubKey) || !canonical32(nonce)) throw new Error('challenge')
  const privateKey = createPrivateKey({ key: Buffer.from(hostPrivKey, 'base64url'), type: 'pkcs8', format: 'der' })
  const publicKey = createPublicKey({ key: { kty: 'OKP', crv: 'X25519', x: ephemeralPubKey }, format: 'jwk' })
  const shared = diffieHellman({ privateKey, publicKey })
  try {
    if (shared.length !== 32 || shared.every((byte) => !byte)) throw new Error('invalid key')
    return createHmac('sha256', shared)
      .update(JSON.stringify(['yss-relay-host-v1', hostId, hostPubKey, grantKey(cfg), ephemeralPubKey, nonce]))
      .digest('base64url')
  } finally {
    shared.fill(0)
  }
}

const failureMessages = new Map([
  ['monthly_quota', '公共中继本月流量已用完，请改用当前私网或自定义中继。'],
  ['host_capacity', '公共中继在线主机已满，请稍后重试或改用当前私网。'],
  ['rate_limited', '连接过于频繁，请稍后重试。'],
  ['relay_busy', '中继繁忙，正在等待重连。'],
  ['unauthorized_host', '主机身份验证失败，请检查中继配置。'],
  ['host_identity_conflict', '主机身份与中继登记不符，已阻止接管。'],
])

export class MobileRelay {
  private socket?: WebSocket
  private retry?: NodeJS.Timeout
  private attempts = 0

  constructor(
    private readonly control: MobileControlService,
    private readonly hooks: RelayHooks,
  ) {}

  stop() {
    clearTimeout(this.retry)
    this.attempts = 0
    const previous = this.socket
    this.socket = undefined
    this.control.pairing.connectRelay()
    this.control.setRuntimeBridgeState({ relayConnected: false })
    this.hooks.reset()
    previous?.terminate()
  }

  connect(cfg: StoredMobileHostConfig) {
    const url = relayEndpoint(activeRelayUrl(cfg), 'host')
    if (!url) return
    const mobilePublic = relayMode(cfg) === 'public'
    const { hostId } = cfg
    const ws = new WebSocket(url, {
      maxPayload: 2 * 1024 * 1024,
      handshakeTimeout: 8000,
      perMessageDeflate: false,
      ...(mobilePublic ? { rejectUnauthorized: true } : {}),
    })
    this.socket = ws
    let registered = false
    let proved = false
    let awaitingPong = false
    let error = ''
    const current = () => this.socket === ws && ws.readyState === ws.OPEN
    const send = (frame: Packet) => {
      if (!current()) return false
      try {
        ws.send(JSON.stringify(frame))
        return true
      } catch {
        ws.terminate()
        return false
      }
    }
    const deadline = setTimeout(() => ws.terminate(), 15000).unref()
    const ping = setInterval(() => {
      if (!current()) return
      if (awaitingPong) return ws.terminate()
      awaitingPong = true
      ws.ping()
    }, 25000).unref()
    ws.on('pong', () => {
      awaitingPong = false
    })
    ws.on('open', () => {
      const common = { hostId, grantKey: grantKey(cfg) }
      send(
        mobilePublic
          ? { ...common, type: 'host_enroll', hostPubKey: cfg.hostPubKey }
          : {
              ...common,
              type: 'host_register',
              ...(cfg.relayToken ? { relayToken: cfg.relayToken } : {}),
            },
      )
    })
    ws.on('message', (raw) => {
      if (!current()) return
      let packet: Packet
      try {
        packet = JSON.parse(String(raw))
      } catch {
        return
      }
      if (!registered) {
        if (mobilePublic && !proved && packet?.type === 'host_challenge') {
          try {
            proved = send({ type: 'host_proof', hostId, proof: hostProof(cfg, packet) })
          } catch {
            error = '公共中继身份挑战无效，已阻止连接。'
            ws.terminate()
          }
          return
        }
        if (
          packet?.type !== 'host_registered' ||
          packet.hostId !== hostId ||
          (mobilePublic && (!proved || packet.deviceGrants !== true || packet.deviceCodes !== true))
        ) {
          error = '中继协议不兼容，请检查配置或升级中继。'
          ws.terminate()
          return
        }
        registered = true
        this.attempts = 0
        clearTimeout(deadline)
        if (mobilePublic) this.control.pairing.connectRelay(send)
        this.control.setRuntimeBridgeState({ relayConnected: true, relayGrants: packet.deviceGrants === true })
        return
      }
      if (typeof packet?.type !== 'string') return
      if (packet.type.startsWith('pair_code_')) {
        if (mobilePublic && String(raw).length < 65536) this.control.pairing.relayFrame(send, packet)
      } else if (packet.type === 'mobile_unbound' && packet.hostId === hostId) {
        this.hooks.unbound(packet.deviceId + ':' + packet.sessionId)
      } else {
        this.hooks.message(String(raw), send, current)
      }
    })
    ws.on('error', (failure: NodeJS.ErrnoException) => {
      if (mobilePublic && /CERT|TLS|SELF_SIGNED|VERIFY_LEAF/.test(failure.code ?? '')) {
        error = '公共中继证书验证失败，已阻止连接。仍可使用已授权的私网。'
      }
    })
    ws.on('close', (_code, reason) => {
      clearTimeout(deadline)
      clearInterval(ping)
      if (this.socket !== ws) return
      this.socket = undefined
      this.hooks.reset()
      this.control.pairing.connectRelay()
      const relayError = failureMessages.get(reason.toString()) ?? error
      this.control.setRuntimeBridgeState({ relayConnected: false, relayError })
      const delay = Math.min(60000, 3000 * 2 ** Math.min(this.attempts++, 5))
      this.retry = setTimeout(() => this.connect(cfg), delay).unref()
    })
  }
}
