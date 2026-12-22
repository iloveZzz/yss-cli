import { reactive } from 'vue'
import { type MobileHostTunnelClient } from '@yss/mobile-e2ee'
import { secureStorageGet, secureStorageSet } from '@/native/capacitor-bridge'
import { row, rows, str, errorText, stateText, type Row } from './mobile-data'
import type { HostRuntimeView } from './mobile-hub'

const root = '/api/bots/deliveries'
const storage = 'delivery_intents_v1'
const empty = () => ({
  host: '',
  id: '',
  request: '',
  source: {} as Row,
  view: {} as Row,
  busy: '',
  error: '',
  progress: '',
})
type Trace = { id: string; request: string; step: 'create' | 'workspace' | 'prepare' | 'send'; edit: boolean }
export function useDeliveries(hooks: {
  hosts: Record<string, HostRuntimeView>
  clients: Map<string, MobileHostTunnelClient>
  available: (id: string) => boolean
  refresh: (id: string) => Promise<void>
  error: (message: string) => void
}) {
  const state = reactive(empty())
  const traces = reactive<Record<string, Trace>>({})
  let generation = 0,
    write = Promise.resolve()
  const persist = () => {
    const body = JSON.stringify(traces)
    write = write.catch(() => {}).then(() => secureStorageSet(storage, body))
    return write
  }
  async function restore() {
    Object.assign(traces, JSON.parse((await secureStorageGet(storage)) ?? '{}'))
  }
  function close() {
    generation++
    Object.assign(state, empty())
  }
  function purge(id: string) {
    if (state.host === id) close()
    if (traces[id]) {
      delete traces[id]
      void persist()
    }
  }
  function invalidate() {
    generation++
    state.busy = ''
    if (state.host) state.error = '请重新核对主机权限和交付范围。'
  }
  const cancelled = Symbol()
  async function run(
    label: string,
    action: (
      api: (path: string, reconcile?: boolean) => Promise<Row>,
    ) => Promise<void>,
  ) {
    const host = state.host,
      client = hooks.clients.get(host),
      h = hooks.hosts[host]
    if (state.busy || !h || !client || !hooks.available(host)) {
      state.error = '请先恢复目标主机连接。'
      return
    }
    const stamp = ++generation,
      authority = h.authority
    const guard = () => {
      if (stamp !== generation || client !== hooks.clients.get(host)) throw cancelled
      if (h.authority !== authority || !hooks.available(host))
        throw new Error('连接或权限变化，请刷新并重新核对。')
    }
    state.error = ''
    state.busy = label
    try {
      await action(async (path, reconcile) => {
        guard()
        const result = await client.request<Row>({
          method: reconcile ? 'POST' : 'GET',
          path: root + path,
          body: reconcile ? {} : undefined,
        })
        guard()
        if (result.status >= 400) {
          throw new Error(errorText(result.body, '主机无法返回交付详情，请刷新核对。'))
        }
        return row(result.body)
      })
    } catch (e) {
      if (e !== cancelled && stamp === generation)
        state.error = traces[host]
          ? '结果待核对，请查询原请求，勿重复提交。'
          : e instanceof Error
            ? e.message
            : '连接中断，请重试。'
    } finally {
      if (stamp === generation) state.busy = ''
    }
  }
  function setView(view: Row) {
    if (view.id !== state.id || typeof view.version !== 'number')
      throw new Error('主机未提供有效的交付记录。')
    state.view = view
    state.source = row(view.source)
    const attempts = rows(view.rounds)
    const last = state.request
      ? attempts.find((r) => r.requestId === state.request)
      : attempts[attempts.length - 1]
    const job = row(last?.job)
    state.progress = last?.withdrawn
      ? '主机确认原请求未受理'
      : job.dispatchUncertain
        ? '派发待核对'
        : job.id
          ? stateText(job.status)
          : stateText(view.status)
  }
  async function finishTrace() {
    const id = state.host
    delete traces[id]
    void hooks.refresh(id)
    await persist()
  }
  async function checkTrace(host: string) {
    if (!traces[host]?.id || state.busy) return
    close()
    const id = traces[host].id
    state.host = host
    state.id = id
    state.request = traces[host].request
    await run('核对主机进度', async (api) => {
      const trace = traces[host]?.id === id ? traces[host] : undefined
      if (trace) {
        state.request = trace.request
      }
      const path = '/' + encodeURIComponent(id)
      setView(await api(path))
      const attempt = rows(state.view.rounds).find((r) => r.requestId === state.request)
      if (trace?.step === 'send' && (!row(attempt?.job).id || row(attempt?.job).dispatchUncertain)) {
        const result = await api(path + '/requests/' + encodeURIComponent(trace.request) + '/reconcile', true)
        if (!['accepted', 'notAccepted'].includes(str(result.state))) throw new Error()
        setView(await api(path))
        if (result.state === 'notAccepted') state.progress = '主机确认原请求未受理'
      } else if (trace?.step === 'prepare') {
        const preview = await api(path + '/requests/' + encodeURIComponent(trace.request))
        if (preview.id !== id || preview.requestId !== trace.request || !str(preview.previewDigest)) throw new Error()
        state.progress = '原预览已保存，已停止派发'
      } else if (trace?.step === 'workspace' && !row(state.view.candidate).created) throw new Error()
      if (trace?.step === 'send' && (rows(state.view.rounds).some(r => r.requestId === state.request && (row(r.job).status === 'recoveryRequired' || row(r.job).dispatchUncertain)))) return
      if (trace) await finishTrace()
    })
  }
  return {
    state,
    traces,
    close,
    restore,
    purge,
    invalidate,
    checkTrace,
  }
}
