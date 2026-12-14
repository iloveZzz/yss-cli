import { randomInt } from 'node:crypto'
import type { WebSocket } from 'ws'
import { type RelayFlow, refuse } from './relay-flow.js'
import type { RequestLimits } from './public-policy.js'

type Owner = { hostId: string; ws: WebSocket }
type Session = { sessionId: string; ws: WebSocket; invite: Invite }
interface Invite {
  host: Owner
  inviteId: string
  code: string
  expires: number
  timer: NodeJS.Timeout
  active?: Session
  used: Set<string>
}

const valid = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{32}$/.test(v)
const record = (v: unknown) => v && typeof v === 'object' && !Array.isArray(v)

/** A rendezvous is owned by a live, proven socket. Neither peer receives the other
 * peer's routing metadata. Only the host can approve or consume an invitation.
 */
export class PairRendezvous {
  private readonly codes = new Map<string, Invite>()
  private readonly hosts = new Map<WebSocket, Invite>()
  private readonly phones = new Map<WebSocket, Session>()
  constructor(
    private readonly flow: RelayFlow,
    private readonly limits: RequestLimits,
  ) {}

  private send(owner: Owner, frame: Record<string, unknown>) {
    this.flow.send(owner.hostId, owner.ws, JSON.stringify(frame))
  }

  private closeSession({ ws, sessionId, invite }: Session, phoneGone = false) {
    if (invite.active?.ws !== ws) return
    invite.active = undefined
    this.phones.delete(ws)
    if (phoneGone) {
      this.send(invite.host, { type: 'pair_code_closed', inviteId: invite.inviteId, sessionId })
    } else {
      this.flow.send(invite.host.hostId, ws, JSON.stringify({ type: 'pair_code_expired', sessionId }), () =>
        ws.close(1000),
      )
    }
    if (invite.used.size >= 5 && this.hosts.get(invite.host.ws) === invite) this.dispose(invite, true)
  }

  private dispose(invite: Invite, expired = false) {
    clearTimeout(invite.timer)
    this.codes.delete(invite.code)
    this.hosts.delete(invite.host.ws)
    if (invite.active) this.closeSession(invite.active)
    if (expired) this.send(invite.host, { type: 'pair_code_expired', inviteId: invite.inviteId })
  }

  private live(invite?: Invite): invite is Invite {
    if (!invite) return false
    if (invite.expires <= Date.now() || invite.host.ws.readyState !== invite.host.ws.OPEN) {
      this.dispose(invite, true)
      return false
    }
    return true
  }

  hostFrame(host: Owner, { type, inviteId, ttlSeconds, payload, sessionId }: Record<string, unknown>) {
    const previous = this.hosts.get(host.ws)
    if (!valid(inviteId)) return refuse(host.ws, 'invalid_invitation')
    if (type === 'pair_code_create') {
      if (typeof ttlSeconds !== 'number' || !Number.isInteger(ttlSeconds) || ttlSeconds < 1 || ttlSeconds > 120)
        return refuse(host.ws, 'invalid_invitation')
      if (!this.limits.allow('issue:' + host.hostId, 30)) return refuse(host.ws, 'rate_limited')
      let code: string
      do {
        code = String(randomInt(1_000_000)).padStart(6, '0')
      } while (this.codes.has(code))
      if (previous) this.dispose(previous)
      const timer = setTimeout(() => this.dispose(invite, true), ttlSeconds * 1000)
      timer.unref()
      const invite: Invite = { host, inviteId, code, timer, expires: Date.now() + ttlSeconds * 1000, used: new Set() }
      this.codes.set(code, invite)
      this.hosts.set(host.ws, invite)
      this.send(host, { type: 'pair_code_created', inviteId, code })
      return
    }
    if (!this.live(previous) || inviteId !== previous.inviteId) return
    if (type === 'pair_code_cancel') return this.dispose(previous)
    const active = previous.active
    if (!active || sessionId !== active.sessionId) return
    if (type === 'pair_code_closed') return this.closeSession(active)
    if (type === 'pair_code_frame' && record(payload))
      this.flow.send(host.hostId, active.ws, JSON.stringify({ type, sessionId, payload }))
  }

  lookup(ws: WebSocket, ip: string, { type, code, sessionId, payload }: Record<string, unknown>) {
    if (!this.limits.allow('lookup:' + ip, 10)) return refuse(ws, 'rate_limited')
    const invite = typeof code === 'string' && /^[0-9]{6}$/.test(code) ? this.codes.get(code) : undefined
    if (
      type !== 'pair_code_lookup' ||
      !valid(sessionId) ||
      !record(payload) ||
      !this.live(invite) ||
      invite.active ||
      invite.used.has(sessionId) ||
      invite.used.size >= 5
    ) {
      ws.send(JSON.stringify({ type: 'pair_code_expired', sessionId: valid(sessionId) ? sessionId : '' }))
      ws.close(1000)
      return
    }
    invite.used.add(sessionId)
    const session = { sessionId, ws, invite }
    invite.active = session
    this.phones.set(ws, session)
    this.send(invite.host, { type: 'pair_code_request', inviteId: invite.inviteId, sessionId, payload })
  }

  phoneFrame(ws: WebSocket, { type, sessionId, payload }: Record<string, unknown>) {
    const active = this.phones.get(ws)
    if (!active) return
    if (type !== 'pair_code_frame' || sessionId !== active.sessionId || !record(payload))
      return refuse(ws, 'invalid_pair_frame')
    const { invite } = active
    if (this.live(invite)) this.send(invite.host, { type, sessionId, payload, inviteId: invite.inviteId })
  }

  drop(ws: WebSocket) {
    const invite = this.hosts.get(ws)
    if (invite) this.dispose(invite)
    const active = this.phones.get(ws)
    if (active) this.closeSession(active, true)
  }

  close() {
    for (const invite of this.hosts.values()) this.dispose(invite)
  }
}
