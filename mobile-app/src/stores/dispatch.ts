import { reactive } from 'vue'
import { randomHex, type MobileHostTunnelClient } from '@yss/mobile-e2ee'
import { secureStorageGet, secureStorageSet } from '@/native/capacitor-bridge'
import { errorText, str, type Row } from './mobile-data'

type Intent = {
  body: Row
  id: string
  state: 'checking' | 'retry'
  path: string
  receipt: string
  draft: string
  fullAccess: boolean
}
const storage = 'mobile_outbox_v1'
/** A call in flight owns its body, not the user's changing composer. */
export function useDispatch(hooks: {
  clients: Map<string, MobileHostTunnelClient>
  connected: (host: string, conversation: string) => boolean
  verify: (host: string, summary: string, details: string[]) => Promise<string | null>
  error: (s: string) => void
  interrupted: (host: string, conversation: string, item: Intent) => void
  accepted: (host: string, conversation: string, item: Intent, data: Row) => void
}) {
  const records = reactive<Record<string, Intent>>({})
  const busy = reactive(new Set<string>())
  let save = Promise.resolve()
  function persist() {
    const json = JSON.stringify(records)
    save = save.catch(() => {}).then(() => secureStorageSet(storage, json))
    return save
  }
  async function restore() {
    Object.assign(records, JSON.parse((await secureStorageGet(storage)) ?? '{}'))
  }
  function purge(host: string) {
    for (const k of Object.keys(records)) if (k.startsWith(host + ':')) delete records[k]
    return persist()
  }
  async function submit(
    host: string,
    conversation: string,
    mode: 'new' | 'retry' | 'check',
    request?: { body: Row; job?: string; fullAccess: boolean; draft: string },
  ) {
    const key = host + ':' + conversation,
      client = hooks.clients.get(host)
    if (!client || busy.has(key) || !hooks.connected(host, conversation)) return
    let intent = records[key]
    if (mode === 'new') {
      if (intent || !request) return
      const id = randomHex(16)
      const prefix = '/api/bots/' + encodeURIComponent(conversation)
      const path = prefix + '/rounds' + (request.job ? '/' + encodeURIComponent(request.job) + '/guide' : '')
      intent = {
        id,
        path,
        receipt: request.job ? path + '?receipt=1' : prefix + '/receipt/' + id,
        body: { ...request.body, requestId: id },
        state: 'checking',
        draft: request.draft,
        fullAccess: request.fullAccess,
      }
    } else if (!intent || (mode === 'retry' && intent.state !== 'retry')) return
    busy.add(key)
    try {
      const lookup = mode === 'check'
      const att =
        !lookup && intent.fullAccess ? await hooks.verify(host, '接手直接执行会话', [intent.draft]) : undefined
      if (att === null || !hooks.connected(host, conversation) || client !== hooks.clients.get(host)) return
      if (!lookup) {
        records[key] = { ...intent, state: 'checking' }
        await persist()
        if (!hooks.connected(host, conversation) || client !== hooks.clients.get(host)) return
      }
      const guide = intent.path.endsWith('/guide')
      const res = await client.request<Row>({
        method: 'POST',
        path: lookup ? intent.receipt : intent.path,
        requestId: intent.id,
        body: lookup && !guide ? {} : intent.body,
        ...(att ? { verifyLevel: 'L3', verifyMethod: 'biometric_l3_single', verifyAttestationId: att } : {}),
      })
      if (hooks.clients.get(host) !== client || records[key]?.id !== intent.id) return
      if (res.status >= 400) {
        const context = (res.body?.error as { context?: Row } | undefined)?.context
        if (guide && context?.phase1Stopped === 'true') hooks.interrupted(host, conversation, intent)
        if (
          res.status < 500 &&
          res.status !== 408 &&
          context?.uncertain !== 'true' &&
          ((!lookup && res.status !== 409) || (guide && res.status === 409))
        )
          delete records[key]
        hooks.error(errorText(res.body, '提交状态未确定，请核对原请求。'))
      } else if (lookup && res.body?.state === 'notAccepted') {
        records[key].state = 'retry'
      } else if (
        (!lookup && (guide || str(res.body?.id))) ||
        (lookup && res.body?.state === 'accepted') ||
        (lookup && guide && res.body?.message)
      ) {
        delete records[key]
        hooks.accepted(host, conversation, intent, res.body)
      } else hooks.error('结果仍待核对，请稍后查询原请求。')
      await persist()
    } catch {
      hooks.error('未能确认结果，已保留原稿。请检查连接后核对原请求。')
    } finally {
      busy.delete(key)
    }
  }
  return { records, busy, restore, purge, submit }
}
