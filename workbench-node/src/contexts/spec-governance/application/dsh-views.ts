import { randomBytes } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { z } from 'zod'
import { digest, opaqueId, WorkbenchError } from '../../../protocol.js'
import { newId } from '../../../store.js'

const ticketDuration = 45_000
const viewDuration = 8 * 60 * 60 * 1000
const limit = 32
const localGrant = z.object({
  route: z.string().max(256).regex(/^(?:\/specs(?:\/[0-9a-f]{32})?(?:\?[a-zA-Z0-9=&]+)?|\/bots|\/workbench)$/).optional(),
}).strict()
const handoff = z.object({ specId: opaqueId, sourceDigest: digest.optional(), sessionId: z.string().min(1).max(250).nullable().optional() }).strict()
type Handoff = z.infer<typeof handoff>

type Ticket = { until: number } & (
  { kind: 'local', route?: string }
  | { kind: 'dsh', bridge: string, specId: string | null, jobId: string | null, readOnly: boolean }
)
type View = { until: number } & (
  { kind: 'local', readOnly: false }
  | { kind: 'dsh', bridge: string, specId: string | null, jobId: string | null, readOnly: boolean, pending?: Handoff }
)

export class WorkbenchViews {
  private readonly tickets = new Map<string, Ticket>()
  private readonly views = new Map<string, View>()
  private readonly changed = new EventEmitter().setMaxListeners(0)

  // A running desktop grants access for this service instance only. Existing
  // views never silently acquire the new permission, even with an unused ticket.
  private dshEnabled = false

  get dshAccessEnabled() { return this.dshEnabled }

  setDshAccess(enabled: boolean) {
    if (this.dshEnabled === enabled) return
    this.dshEnabled = enabled
    for (const [id, entry] of this.tickets) if (entry.kind === 'dsh') this.tickets.delete(id)
    for (const [id, entry] of this.views) if (entry.kind === 'dsh') this.views.delete(id)
    this.changed.emit('change')
  }

  private expire() {
    const now = performance.now()
    for (const [ticket, grant] of this.tickets) if (grant.until <= now) this.tickets.delete(ticket)
    for (const [token, view] of this.views) if (view.until <= now) this.views.delete(token)
  }

  private reserve(ticket: Ticket): string {
    this.expire()
    if (this.tickets.size + this.views.size >= limit) {
      if (ticket.kind === 'dsh') throw new WorkbenchError('LOCKED', '工作台连接数已满。', 409)
      const reusable = [...this.tickets, ...this.views].find(([, session]) => session.kind === 'local')
      if (!reusable) throw new WorkbenchError('LOCKED', '工作台连接数已满。', 409)
      this.tickets.delete(reusable[0])
      this.views.delete(reusable[0])
    }
    const id = randomBytes(32).toString('hex')
    this.tickets.set(id, ticket)
    return id
  }

  issueLocal(input: unknown) {
    const { route } = localGrant.parse(input)
    return { grant: this.reserve({ kind: 'local', route, until: performance.now() + ticketDuration }) }
  }

  issueDsh(origin: string, specId: string | null, jobId: string | null = null, readOnly = false) {
    readOnly = readOnly || !this.dshEnabled
    const bridge = newId()
    const id = this.reserve({ kind: 'dsh', bridge, specId, jobId, readOnly, until: performance.now() + ticketDuration })
    return { url: `${origin}/#dsh=${id}`, bridge, draftLinks: true, readOnly }
  }

  open(input: unknown, kind: Ticket['kind']) {
    this.expire()
    const { grant } = z.object({ grant: digest }).strict().parse(input)
    const ticket = this.tickets.get(grant)
    if (!ticket || ticket.kind !== kind) throw new WorkbenchError('SESSION_EXPIRED', '工作台链接已用过或已过期。', 401)
    this.tickets.delete(grant)
    const token = randomBytes(32).toString('hex')
    const until = performance.now() + viewDuration
    if (ticket.kind === 'local') {
      this.views.set(`Bearer ${token}`, { until, kind: 'local', readOnly: false })
      return { token, route: ticket.route }
    }
    this.views.set(`Bearer ${token}`, { until, kind: 'dsh', bridge: ticket.bridge, specId: ticket.specId, jobId: ticket.jobId, readOnly: ticket.readOnly })
    return { token, specId: ticket.specId, jobId: ticket.jobId, readOnly: ticket.readOnly }
  }

  describe(authorization: string | undefined): { kind: 'local' | 'dsh', readOnly: boolean, specId?: string | null, jobId?: string | null } | undefined {
    this.expire()
    if (authorization === undefined) return undefined
    const view = this.views.get(authorization)
    if (!view) return undefined
    return view.kind === 'dsh'
      ? { kind: view.kind, readOnly: view.readOnly, specId: view.specId, jobId: view.jobId }
      : { kind: view.kind, readOnly: view.readOnly }
  }

  kind(authorization: string | undefined) {
    return this.describe(authorization)?.kind
  }

  handoff(authorization: string, input: unknown, checkSpec: (id: string, sessionId?: string | null, sourceDigest?: string) => void) {
    const view = this.views.get(authorization)
    if (view?.kind !== 'dsh') throw new WorkbenchError('SESSION_EXPIRED', 'DSH 工作台会话已过期。', 401)
    const request = handoff.parse(input)
    checkSpec(request.specId, request.sessionId, request.sourceDigest)
    if (view.pending) throw new WorkbenchError('CONFLICT', 'DSH 尚在处理上一次打开请求。', 409)
    view.pending = request
    this.changed.emit('change')
    return { submitted: true }
  }

  take(bridge: string): { specId: string | null, sessionId?: string | null, sourceDigest?: string, inactive?: boolean } {
    this.expire()
    const view = Array.from(this.views.values()).find(entry => entry.kind === 'dsh' && entry.bridge === bridge)
    if (view?.kind === 'dsh') {
      const request = view.pending
      delete view.pending
      return request ?? { specId: null }
    }
    if (bridge === '' || Array.from(this.tickets.values()).some(entry => entry.kind === 'dsh' && entry.bridge === bridge)) {
      return { specId: null }
    }
    return { specId: null, inactive: true }
  }

  async takeWait(bridge: string, signal?: AbortSignal, timeoutMs = 12_000) {
    const deadline = performance.now() + timeoutMs
    while (true) {
      const status = this.take(bridge)
      if (bridge === '' || status.specId !== null || status.inactive === true || signal?.aborted) {
        return status
      }
      const remaining = Math.floor(deadline - performance.now())
      if (remaining <= 0) return status
      await new Promise<void>((resolve) => {
        const timer = setTimeout(done, remaining)
        function done() {
          clearTimeout(timer)
          changed.off('change', done)
          signal?.removeEventListener('abort', done)
          resolve()
        }
        const changed = this.changed
        changed.once('change', done)
        signal?.addEventListener('abort', done, { once: true })
      })
    }
  }

  close(bridge: string) {
    for (const [ticket, entry] of this.tickets) {
      if (entry.kind === 'dsh' && entry.bridge === bridge) this.tickets.delete(ticket)
    }
    for (const [token, entry] of this.views) {
      if (entry.kind === 'dsh' && entry.bridge === bridge) this.views.delete(token)
    }
    this.changed.emit('change')
    return { closed: true }
  }
}
