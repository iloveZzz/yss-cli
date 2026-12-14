import { reactive } from 'vue'
import { randomHex, type MobileHostTunnelClient } from '@yss/mobile-e2ee'
import { secureStorageDelete, secureStorageGet, secureStorageSet } from '@/native/capacitor-bridge'
import { row, rows, str, type Row } from './mobile-data'

type Input = Parameters<MobileHostTunnelClient['request']>[0]
type Entry = {
  id: string
  host: string
  conv: string
  key: string
  path: string
  body: Row
  state: string
  revision: number
  retryAfterRevision?: number
  items: Row[]
  outcome?: string
  by?: string
  at?: string
  missing?: boolean
  deviceId?: string
  cardVersion?: string
}
export class OperationNotSent extends Error {}

const prefix = 'mobile_operation_'
export function useOperations(
  clients: Map<string, MobileHostTunnelClient>,
  enabled: (host: string) => boolean,
  reconcile: (op: Entry) => void,
  epoch: () => number,
) {
  const entries = reactive<Record<string, Entry>>({})
  const busy = reactive(new Set<string>())
  let save = Promise.resolve()
  function write(id: string) {
    const raw = JSON.stringify(entries[id])
    const ids = JSON.stringify(Object.keys(entries))
    save = save
      .catch(() => {})
      .then(async () => {
        if (raw) await secureStorageSet(prefix + id, raw)
        else await secureStorageDelete(prefix + id)
        await secureStorageSet(prefix + 'index', ids)
      })
    return save
  }
  async function restore() {
    for (const id of JSON.parse((await secureStorageGet(prefix + 'index')) ?? '[]')) {
      const data = await secureStorageGet(prefix + id)
      if (data) entries[id] = JSON.parse(data)
    }
  }
  function purge(host: string) {
    for (const op of Object.values(entries))
      if (op.host === host) {
        delete entries[op.id]
        void write(op.id)
      }
  }
  function latest(host: string, key: string) {
    return Object.values(entries)
      .reverse()
      .find((op) => op.host === host && op.key === key)
  }
  function requestId(host: string, key: string) {
    const prev = latest(host, key)
    return prev?.state === 'rejected' && !prev.outcome ? prev.id : randomHex(16)
  }
  function cardRequest(op: Entry) {
    return op.path.endsWith('/input') || op.path.includes('/mobile-clarifications/')
  }
  function unfinished(op: Entry) {
    return (
      (!op.outcome &&
        (['pending', 'unknown'].includes(op.state) || (cardRequest(op) && op.state === 'accepted'))) ||
      op.outcome === 'submitting' ||
      op.items.some((i) => ['stopping', 'requested', 'unknown'].includes(str(i.state)))
    )
  }
  async function check(host: string) {
    const client = clients.get(host)
    if (!client || !enabled(host)) return
    const device = client.getProfile().deviceId
    const valid = () =>
      enabled(host) && clients.get(host) === client && client.getProfile().deviceId === device
    const stamp = epoch()
    const conversations = new Set<string>()
    for (const op of Object.values(entries)) {
      if (host !== op.host || !unfinished(op) || busy.has(op.id) || (op.deviceId && device !== op.deviceId))
        continue
      if (!valid()) return
      if (cardRequest(op)) conversations.add(op.conv)
      busy.add(op.id)
      try {
        const r = await client.request<Row>({ method: 'GET', path: '/api/mobile/self/operations/' + op.id })
        if (
          !valid() || stamp !== epoch() ||
          r.status !== 200 ||
          r.body.id !== op.id ||
          entries[op.id] !== op ||
          Number(r.body.revision) < op.revision
        )
          continue
        // A delayed POST can still arrive after a GET. Never turn a missing stop into a retry.
        if (r.body.state === 'missing') {
          op.missing = op.state !== 'accepted'
          continue
        }
        if (!['pending', 'accepted', 'unknown', 'changed', 'rejected'].includes(str(r.body.state))) continue
        const revision = Number(r.body.revision)
        // The last rejection can still be visible while a manual retry is in flight.
        if (
          !Number.isSafeInteger(revision) ||
          revision < op.revision ||
          op.outcome ||
          revision <= (op.retryAfterRevision ?? -1)
        )
          continue
        if (!op.missing && revision === op.revision && r.body.state === op.state) continue
        Object.assign(op, {
          state: r.body.state,
          revision,
          missing: false,
          at: str(r.body.updatedAt),
          items: rows(r.body.items),
        })
        reconcile(op)
        await write(op.id)
      } catch {
        /* only query the original id after reconnect */
      } finally {
        busy.delete(op.id)
      }
    }
    // A different device or the desktop may have completed the same card while
    // this request was in flight. Read the original round even outside the cockpit.
    for (const conv of conversations) {
      if (!valid()) return
      try {
        const result = await client.request<Row>({
          method: 'GET',
          path: '/api/bots/' + encodeURIComponent(conv),
        })
        if (valid() && stamp === epoch() && result.status === 200 && row(result.body.conversation).id === conv)
          observeRounds(host, conv, rows(result.body.rounds))
      } catch {
        /* Keep the last confirmed state. */
      }
    }
  }
  async function submit(
    host: string,
    conv: string,
    key: string,
    input: Input,
    items: Row[] = [],
    cardVersion?: string,
  ) {
    const client = clients.get(host)!
    if (!client || !enabled(host)) throw Error('无法核实本机请求和回执，请升级主机后重试。')
    const stamp = epoch()
    const body = row(input.body)
    const prev = latest(host, key)
    const embeddedId =
      !!input.requestId && input.requestId === body.requestId && input.path.endsWith('/resolve')
    const equal =
      prev &&
      prev.path === input.path &&
      prev.conv === conv &&
      prev.cardVersion === cardVersion &&
      JSON.stringify(prev.body) === JSON.stringify(embeddedId ? { ...body, requestId: prev.id } : body)
    if (prev && busy.has(prev.id)) throw Error('正在核对原请求。')
    if (prev && cardRequest(prev) && !prev.outcome && prev.state === 'rejected' && !equal)
      throw Error('仅能核对原内容后按原编号重试。')
    if (prev && !prev.items.length && ['accepted'].includes(prev.state) && equal && !prev.outcome) {
      throw Error('主机已受理，请核对实际结果。')
    }
    const overlap = prev?.items.some((old) =>
      items.some((now) => now.id === old.id && Number(now.attempt ?? 1) === Number(old.attempt ?? 1)),
    )
    if (prev && unfinished(prev) && (!items.length || overlap)) {
      void check(host)
      throw Error('请查询原请求')
    }
    const id = prev && prev.state === 'rejected' && equal ? prev.id : (input.requestId ?? randomHex(16))
    if (entries[id] && (entries[id] !== prev || !equal || prev.state !== 'rejected' || prev.outcome))
      throw Error('原请求已改变，请核对原卡。')
    if (input.verifyLevel === 'L3' && input.requestId !== id) throw Error('原请求已变化，请重新核验。')
    const snapshot = JSON.parse(JSON.stringify(embeddedId ? { ...body, requestId: id } : body))
    entries[id] = {
      host,
      deviceId: client.getProfile().deviceId,
      cardVersion,
      conv,
      key,
      id,
      path: input.path,
      body: snapshot,
      state: 'pending',
      revision: entries[id]?.revision ?? 0,
      retryAfterRevision: entries[id]?.revision,
      items: items.map((i) => ({ ...i, state: 'requested' })),
    }
    const op = entries[id]
    // A local failure before dispatch has no host receipt. Keep a previous
    // rejection intact if this was a manual retry of the same request.
    async function unsent(message: string): Promise<never> {
      if (entries[id] === op) {
        if (prev?.id === id) entries[id] = prev
        else delete entries[id]
        reconcile({ ...op, state: 'unsent', items: op.items.map((item) => ({ ...item, state: 'failed' })) })
        await write(id).catch(() => {})
      }
      throw new OperationNotSent(message)
    }
    busy.add(id)
    try {
      try {
        await write(id)
      } catch {
        return await unsent('未能安全保存原请求，尚未提交。')
      }
      if (entries[id] !== op) throw new OperationNotSent('本机授权失效，尚未提交。')
      if (client !== clients.get(host) || stamp !== epoch() || !enabled(host))
        return await unsent('核验已失效，尚未提交。')
      const r = await client.request<Row>({ ...input, body: snapshot, requestId: id })
      if (entries[id] === op && !op.outcome && epoch() === stamp && clients.get(host) === client && enabled(host)) {
        if (
          r.status >= 400 &&
          r.status < 500 &&
          r.status !== 408 && r.status !== 409 &&
          row(row(r.body?.error).context).uncertain !== 'true'
        )
          op.state = 'rejected'
        else if (r.body?.changed) op.state = 'changed'
        else if (r.status < 400 && !r.body?.duplicate) op.state = 'accepted'
        if (['rejected', 'changed'].includes(op.state)) op.items = []
        reconcile(op)
        await write(id)
      }
      return r
    } finally {
      busy.delete(id)
      void check(host)
    }
  }
  function observeRounds(host: string, conv: string, rounds: Row[]) {
    const device = clients.get(host)?.getProfile().deviceId
    for (const op of Object.values(entries)) {
      if (
        op.host !== host ||
        op.conv !== conv ||
        !cardRequest(op) ||
        (op.deviceId && device !== op.deviceId) ||
        (op.outcome && op.outcome !== 'submitting')
      )
        continue
      const job = op.body.jobId || op.path.split('/')[3]
      const original = rounds.find((r) => r.id === job)
      if (!original) continue
      const bot = row(original.bot)
      const record = [
        row(original.mobileCard),
        row(original.questionReceipt),
        row(bot.writeApproval),
        row(bot.guiApproval),
        ...rows(original.cardHistory),
      ].find((r) => r.id && host + ':' + r.id === op.key)
      if (!record) continue
      if (record.status === 'pending' && op.cardVersion && row(original.cardIdentity).requestId === record.id && row(original.cardIdentity).cardVersion !== op.cardVersion) {
        op.outcome = 'changed'; reconcile(op); void write(op.id); continue
      }
      let outcome = str(record.state, str(record.status, record.answer ? 'answered' : ''))
      if (outcome === 'pending' && op.body.updatedAt && record.updatedAt !== op.body.updatedAt)
        outcome = 'changed'
      if (!outcome || ['checking', 'pending'].includes(outcome) || outcome === op.outcome) continue
      op.outcome = outcome
      op.by = str(record.resolvedBy, str(record.by))
      op.at = str(record.resolvedAt, str(record.at, str(record.updatedAt)))
      op.missing = false
      reconcile(op)
      void write(op.id).catch(() => {})
    }
  }
  return { restore, submit, entries, purge, check, observeRounds, requestId, latest, busy }
}
