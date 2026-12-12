import { reactive } from 'vue'
import { randomHex, type MobileHostTunnelClient } from '@yss/mobile-e2ee'
import { secureStorageGet, secureStorageSet } from '@/native/capacitor-bridge'
import { row, rows, str, errorText, stateText, type Row } from './mobile-data'
import type { HostRuntimeView } from './mobile-hub'

const root = '/api/bots/deliveries'
const storage = 'delivery_intents_v1'
const empty = () => ({
  host: '',
  id: '',
  request: '',
  spec: '',
  source: {} as Row,
  items: [] as Row[],
  chosen: [] as string[],
  project: '',
  assistant: '',
  goal: '',
  deliverable: '',
  paths: '',
  reviewer: '',
  question: '',
  edit: false,
  view: {} as Row,
  preview: {} as Row,
  busy: '',
  error: '',
  progress: '',
  stale: false,
})
type Trace = { id: string; request: string; step: 'create' | 'workspace' | 'prepare' | 'send'; edit: boolean }
export function deliveryReason(h: HostRuntimeView) {
  if (h.state !== 'online') return '主机离线，请先恢复连接'
  if (h.stalled) return '主机无响应，请检查工作台'
  if (!h.profile.canDeliver) return '需要支持工程交付的 macOS ARM64 主机'
  if (!h.profile.highPrivilege) return '请在主机为本设备开启 L3'
  if (!h.supportsDispatch) return '主机未提供单独核验的派发预览，请更新工作台'
  if (!h.botsCatalog) return '请刷新助手目录'
  return ''
}
export function useDeliveries(hooks: {
  hosts: Record<string, HostRuntimeView>
  clients: Map<string, MobileHostTunnelClient>
  available: (id: string) => boolean
  verify: (id: string, title: string, details: string[]) => Promise<string | null>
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
    state.preview = {}
    if (state.host) state.error = '请重新核对主机权限和交付范围。'
  }
  function choose(host: string) {
    if (!hooks.hosts[host] || deliveryReason(hooks.hosts[host])) return
    close()
    state.host = host
    if (traces[host]) void open(host, traces[host].id)
  }
  const cancelled = Symbol()
  async function run(
    label: string,
    action: (api: (path: string, body?: Row, verify?: string, trace?: Trace) => Promise<Row>) => Promise<void>,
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
      await action(async (path, body, verify, trace) => {
        guard()
        if (body && deliveryReason(h)) throw new Error(deliveryReason(h))
        const att = verify
          ? await hooks.verify(host, verify, [str(state.source.title), state.edit ? '本轮编辑' : '只读'])
          : undefined
        if (att === null) throw cancelled
        guard()
        if (trace) {
          if (traces[host]) throw new Error('请先核对原请求。')
          traces[host] = trace
          await persist()
          guard()
        }
        const result = await client.request<Row>({
          method: body ? 'POST' : 'GET',
          path: root + path,
          body,
          ...(att ? { verifyMethod: 'biometric_l3_single', verifyLevel: 'L3', verifyAttestationId: att } : {}),
        })
        guard()
        if (result.status >= 400) {
          // Only a definite rejection can release a request. A transport timeout
          // (including a lost send acknowledgement) always requires reconciliation.
          const rejected = result.status < 500 && ![408, 429].includes(result.status)
          const unavailablePreview =
            trace?.step === 'prepare' &&
            result.status === 503 &&
            row(row(result.body).error).code === 'NOT_READY'
          if (trace && (rejected || unavailablePreview)) {
            delete traces[host]
            await persist()
            guard()
          }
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
  async function source(spec: string) {
    state.spec = spec
    state.chosen = []
    state.source = {}
    state.items = []
    if (!spec) return
    await run('读取采用版本', async (api) => {
      const result = await api('/source/' + encodeURIComponent(spec))
      const src = row(result.source)
      if (!src.version || src.specId !== spec) throw new Error('此主机未提供采用版本。')
      state.source = src
      state.items = rows(result.items)
      if (!state.items.length) throw new Error('请在工作台补齐验收项。')
      state.chosen = state.items.filter((i) => i.mandatory).map((i) => str(i.id))
    })
  }
  function setView(view: Row) {
    if (view.id !== state.id || typeof view.version !== 'number') throw new Error('主机未提供有效的交付记录。')
    state.view = view
    state.source = row(view.source)
    state.spec = str(state.source.specId)
    const attempts = rows(view.rounds)
    const last = state.request ? attempts.find((r) => r.requestId === state.request) : attempts[attempts.length - 1]
    const job = row(last?.job)
    state.progress = last?.withdrawn
      ? '主机确认未受理，请重新预览'
      : job.dispatchUncertain
        ? '派发待核对'
        : job.id
          ? stateText(job.status)
          : stateText(view.status)
  }
  function setPreview(p: Row) {
    const plan = row(p.plan),
      round = row(plan.round),
      candidate = row(state.view.candidate)
    if (
      p.id !== state.id ||
      p.requestId !== state.request ||
      !str(p.previewDigest) ||
      !str(plan.baseline) ||
      !str(round.assistantName) ||
      !str(row(plan.project).projectId) ||
      !str(plan.prompt) ||
      round.edit !== state.edit ||
      !Array.isArray(plan.paths) ||
      (state.edit &&
        (!candidate.created ||
          candidate.missing ||
          !candidate.branch ||
          !candidate.path ||
          candidate.path !== plan.candidatePath ||
          !plan.paths.length))
    )
      throw new Error('主机返回的预览不完整或工作区变化，请重新核对。')
    state.preview = p
    state.progress = '等待确认'
  }
  async function finishTrace() {
    const id = state.host
    delete traces[id]
    void hooks.refresh(id)
    await persist()
  }
  async function save() {
    const { spec, source, chosen, project, assistant, reviewer, question, goal, deliverable, items, host } =
      state
    const paths = state.paths
      .split(/[\n,，]/)
      .map((x) => x.trim())
      .filter(Boolean)
    const review = items.some((i) => i.independentReview && chosen.includes(str(i.id)))
    if (
      !spec ||
      !source.version ||
      !chosen.length ||
      items.some((i) => i.mandatory && !chosen.includes(str(i.id))) ||
      !project ||
      !assistant ||
      !goal.trim() ||
      !deliverable.trim() ||
      !paths.length ||
      (review && (!reviewer || reviewer === assistant || !question.trim()))
    ) {
      state.error = '请完整选择验收项、工程、助手，并填写目标、交付物和范围。'
      return
    }
    if (traces[host]) return
    const target = { projectId: project, assistantId: assistant, base: null, paths }
    const draft = {
      goal: goal.trim(),
      deliverable: deliverable.trim(),
      items: [...chosen],
      implement: target,
      review: review ? { ...target, assistantId: reviewer } : null,
      reviewQuestion: review ? question.trim() : null,
    }
    await run('保存交付草稿', async (api) => {
      const id = randomHex(16)
      const response = await api(
        '/create/' + id,
        { specId: spec, specVersion: source.version, draft },
        '核验并保存交付草稿',
        { id, step: 'create', request: '', edit: false },
      )
      if (response.id !== id) throw new Error()
      state.id = id
      setView(await api('/' + id))
      await finishTrace()
    })
  }
  async function open(host: string, id: string, request = '') {
    close()
    state.host = host
    state.id = id
    state.request = request
    await check()
  }
  async function check() {
    const { host, id } = state
    if (!id && traces[host]) {
      await open(host, traces[host].id)
      return
    }
    if (!id) return
    state.preview = {}
    await run('核对主机进度', async (api) => {
      const trace = traces[host]?.id === id ? traces[host] : undefined
      if (trace) {
        state.request = trace.request
        state.edit = trace.edit
      }
      const path = '/' + encodeURIComponent(id)
      setView(await api(path))
      const attempt = rows(state.view.rounds).find((r) => r.requestId === state.request)
      if (trace?.step === 'send' && (!row(attempt?.job).id || row(attempt?.job).dispatchUncertain)) {
        const result = await api(path + '/requests/' + trace.request + '/reconcile', {})
        if (!['accepted', 'notAccepted'].includes(str(result.state))) throw new Error()
        setView(await api(path))
        if (result.state === 'notAccepted') state.progress = '主机确认未受理，请重新预览'
      } else if (trace?.step === 'prepare') {
        setPreview(await api(path + '/requests/' + trace.request))
      } else if (trace?.step === 'workspace' && !row(state.view.candidate).created) throw new Error()
      if (trace) await finishTrace()
    })
  }
  async function prepare() {
    const { host, id, edit } = state
    if (!id || traces[host] || state.stale) return
    state.preview = {}
    await run('核对采用版本', async (api) => {
      const source = await api('/source/' + encodeURIComponent(state.spec))
      if (row(source.source).version !== state.source.version) {
        state.stale = true
        throw new Error('Spec 已更新，请从新版重新创建。')
      }
      const path = '/' + id
      const previous = state.view.version
      setView(await api(path))
      if (previous !== state.view.version) throw new Error('交付记录已变化，请核对后再预览。')
      const c = row(state.view.candidate)
      if (edit && (!c.created || c.missing)) {
        state.busy = '准备隔离工作区'
        await api(path, { action: 'workspace', version: state.view.version }, '准备隔离工作区', {
          id,
          step: 'workspace',
          request: '',
          edit,
        })
        setView(await api(path))
        if (!row(state.view.candidate).created || row(state.view.candidate).missing) throw new Error()
        delete traces[host]
        await persist()
      }
      state.busy = '生成派发预览'
      const request = randomHex(16)
      state.request = request
      const preview = await api(
        path,
        {
          action: 'prepare',
          version: state.view.version,
          requestId: request,
          input: { role: 'implement', edit, includeSpec: true, note: '', materials: [] },
        },
        undefined,
        { id, step: 'prepare', request, edit },
      )
      setPreview(preview)
      await finishTrace()
    })
  }
  async function send() {
    const { id, request, preview, edit, host } = state
    if (!preview.previewDigest || traces[host] || state.stale) return
    await run('等待派发核验', async (api) => {
      setPreview(preview)
      const resp = await api(
        '/' + id + '/requests/' + request + '/send',
        { edit, previewDigest: preview.previewDigest },
        edit ? '单独授权本轮编辑并派发' : '核验并只读派发',
        { id, step: 'send', request, edit },
      )
      if (!resp.jobId) throw new Error()
      state.preview = {}
      state.progress = '已受理'
      setView(await api('/' + id))
      await finishTrace()
    })
  }
  return { state, traces, choose, close, restore, purge, invalidate, source, save, open, prepare, send, check }
}
