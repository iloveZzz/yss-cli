import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import { digest, opaqueId, WorkbenchError } from './protocol.js'
import { newId } from './store.js'

const ticketDuration = 45_000
const viewDuration = 8 * 60 * 60 * 1000
const limit = 32
const localGrant = z.object({
  route: z.string().max(256).regex(/^\/specs(?:\/[0-9a-f]{32})?(?:\?[a-zA-Z0-9=&]+)?$/).optional(),
}).strict()
const handoff = z.object({ specId: opaqueId, sessionId: z.string().min(1).max(250).nullable().optional() }).strict()
type Handoff = z.infer<typeof handoff>

type Ticket = { until: number } & (
  { kind: 'local', route?: string } | { kind: 'dsh', bridge: string, specId: string | null }
)
type View = { until: number } & (
  { kind: 'local' } | { kind: 'dsh', bridge: string, pending?: Handoff }
)

export class WorkbenchViews {
  private readonly tickets = new Map<string, Ticket>()
  private readonly views = new Map<string, View>()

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

  issueDsh(origin: string, specId: string | null) {
    const bridge = newId()
    const id = this.reserve({ kind: 'dsh', bridge, specId, until: performance.now() + ticketDuration })
    return { url: `${origin}/#dsh=${id}`, bridge }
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
      this.views.set(`Bearer ${token}`, { until, kind: 'local' })
      return { token, route: ticket.route }
    }
    this.views.set(`Bearer ${token}`, { until, kind: 'dsh', bridge: ticket.bridge })
    return { token, specId: ticket.specId, jobId: null }
  }

  kind(authorization: string | undefined) {
    this.expire()
    return authorization === undefined ? undefined : this.views.get(authorization)?.kind
  }

  handoff(authorization: string, input: unknown, checkSpec: (id: string) => void) {
    const view = this.views.get(authorization)
    if (view?.kind !== 'dsh') throw new WorkbenchError('SESSION_EXPIRED', 'DSH 工作台会话已过期。', 401)
    const request = handoff.parse(input)
    checkSpec(request.specId)
    if (view.pending) throw new WorkbenchError('CONFLICT', 'DSH 尚在处理上一次打开请求。', 409)
    view.pending = request
    return { submitted: true }
  }

  take(bridge: string) {
    this.expire()
    const view = Array.from(this.views.values()).find(entry => entry.kind === 'dsh' && entry.bridge === bridge)
    if (view?.kind !== 'dsh') return { specId: null }
    const request = view.pending
    delete view.pending
    return request ?? { specId: null }
  }
}
