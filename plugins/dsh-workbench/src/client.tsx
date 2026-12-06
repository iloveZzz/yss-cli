import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'
import { draftBlockReason, isLocalDraftId, specForDraft } from './draft-policy.js'
import { currentWorkspacePath, draftLinksSnapshot, linkedDraft, openDraft, readCheckout, restoreDraftLink,
  subscribeDraftLinks, type Checkout, type DraftContext, type DraftLinkStore, type SpecSelection } from './native-draft.js'
import { sessionDialogStyles } from './session-dialog-styles.js'
import { SessionReview } from './session-review.js'
import { SessionProposal } from './session-proposal.js'
import { JobNotice, type NoticeTarget } from './job-notice.js'

export const inject = ['slots', 'sessions', 'workspaces', 'conversation', 'uiWorkspace', 'uiSession', 'layout', 'sidebarRight']
export const name = 'yss-workbench-client'
const id = 'yss-workbench'
const title = 'YSS 工作台'

interface Context extends DraftContext {
  sidebarRight: { openTab(kind: 'browser', options: { params: { url: string }, revealIfOpened: boolean }): void }
  effect(setup: () => (() => void), name: string): unknown
  slots: {
    inject(name: string, register: () => unknown): unknown
    register<P>(
      definition: {
        name: string, id?: string, key?: string, label?: string, order?: number,
        inject?: (sessionId: string) => P,
      },
      component: React.ComponentType<P>,
    ): unknown
  }
}

type Spec = SpecSelection

interface Detail {
  id: string
  title: string
  projectRoot: string
  projectId?: string
  sourcePath: string
  sourceHealth: string
  sourceMessage?: string
  status: string
  scope?: string
  adoptedDigest?: string
  currentDigest?: string
  nextAction: string
  blocker: string
}

interface Execution {
  id: string
  status: string
  host: string | null
  sessionId?: string
  updatedAt: string
  mode?: 'readOnly'
  specDigest?: string | null
  checkoutDigest?: string | null
  authorizedPath?: string
  projectRoot?: string
  checkout?: { branch: string | null, head: string }
  writes: {
    items: { eventId: number | string, path: string, afterDigest: string, before?: string, after?: string }[]
    truncated: boolean
  }
}

interface RunList { total: number, items: Execution[] }

interface RecoveryInventory {
  dataDir: string
  workspaceId: string | null
  revision: number
  jobs: { id: string, runId: string | null, requestId: string, specTitle: string | null, kind: string,
    status: string, dispatchUncertain: boolean, updatedAt: string }[]
  queues: { runId: string, specTitle: string | null, version: number, pausedReason: string | null, lastJobId: string,
    items: { id: string, requestId: string, jobId: string | null, dispatching: boolean }[] }[]
  desktopDrafts: { id: string, updatedAt: string, revision: number }[]
}

type Load<T> = { value?: T, message?: string }

function useWorkbench<T>(params: string | undefined, refresh: number) {
  const [result, setResult] = useState<{ params: string, refresh: number, data: Load<T> }>()
  useEffect(() => {
    if (!params) return
    const requestParams = params
    const controller = new AbortController()
    async function load() {
      try {
        const response = await fetch('api/yss.workbench?' + requestParams, { signal: controller.signal })
        const value = await response.json()
        if (!controller.signal.aborted) setResult({ params: requestParams, refresh, data: response.ok ? { value } : { message: value.message } })
      } catch {
        if (!controller.signal.aborted) setResult({ params: requestParams, refresh, data: { message: '无法读取 YSS 工作台，请重试。' } })
      }
    }
    void load()
    return () => controller.abort()
  }, [params, refresh])
  return result?.params === params && result?.refresh === refresh ? result.data : {}
}

function Icon() {
  return <span aria-hidden="true" style={{ fontWeight: 750 }}>Y</span>
}

function useWorkspacePath(host: DraftContext) {
  return useSyncExternalStore(
    listener => host.uiSession.adapter.current.subscribe(listener),
    () => currentWorkspacePath(host),
  )
}

function CheckoutContext({ projectRoot, workspacePath }: { projectRoot?: string, workspacePath?: string }) {
  return <dl>
    <dt>登记工程目录</dt><dd><code>{projectRoot ?? '请核对登记工程'}</code></dd>
    <dt>当前 DSH 工作区</dt><dd><code>{workspacePath ?? '尚未选择工作区'}</code></dd>
  </dl>
}

function CheckoutButton({ projectRoot, workspacePath, specDigest }: {
  projectRoot?: string, workspacePath?: string, specDigest?: string,
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  return <>
    <button type="button" onClick={() => dialog.current?.showModal()}>工程检出</button>
    <dialog ref={dialog} className="yss-session-edit" aria-label="工程检出">
      <style>{sessionDialogStyles}</style>
      <h2>工程检出</h2>
      <CheckoutContext projectRoot={projectRoot} workspacePath={workspacePath} />
      {specDigest && <p>该会话采用版本 <code>{specDigest}</code></p>}
      {projectRoot && workspacePath && projectRoot !== workspacePath && <p>当前工作区与关联 Spec 的登记工程不一致。请回到登记工程后再办理。</p>}
      <button type="button" onClick={() => dialog.current?.close()}>关闭</button>
    </dialog>
  </>
}

const runStatus: Record<string, string> = {
  completed: '已完成', stopped: '已停止', recoveryRequired: '结果待核对',
  interrupted: '已中断', running: '进行中', queued: '排队中', failed: '失败', canceled: '已取消',
}

const queuePause: Record<string, string> = {
  desktopPaused: '已从旧桌面暂停',
  restarted: '服务重启后保持暂停',
  dispatchUnknown: '派发结果待核对，队列保持暂停',
}

function RecoveryPanel({ refresh }: { refresh: number }) {
  const [open, setOpen] = useState(false)
  const [recovery, setRecovery] = useState('')
  const inventory = useWorkbench<RecoveryInventory>(open ? 'op=recovery' : undefined, refresh)
  const data = inventory.value
  return <details onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>恢复旧工作台</summary>
    <p>用原数据目录回到旧工作台。可在此核对记录和队列状态，恢复队列请在原入口明确操作。</p>
    <button type="button" disabled={recovery === '定位中…'} onClick={async () => {
      setRecovery('定位中…')
      try {
        const response = await fetch('api/yss.workbench.recovery', { method: 'POST' })
        const status = await response.json()
        setRecovery(status.message)
      } catch {
        setRecovery('暂时无法定位原工作台，请从系统应用列表打开。')
      }
    }}>定位原 YSS 工作台</button>
    {recovery && <p role="status">{recovery}</p>}
    {inventory.message && <p role="alert">{inventory.message}</p>}
    {open && !data && !inventory.message && <p role="status">正在核对原工作台数据。</p>}
    {data && <>
      <dl>
        <dt>原数据目录</dt><dd><code>{data.dataDir}</code></dd>
        {data.workspaceId && <><dt>数据身份</dt><dd><code>{data.workspaceId}</code></dd></>}
        <dt>当前数据修订</dt><dd>{data.revision}</dd>
      </dl>
      <h3>待处理作业</h3>
      {data.jobs.length === 0 ? <p>暂无在途、中断或待核对作业。</p> : <ul>
        {data.jobs.map(job => <li key={job.id}>
          <strong>{job.specTitle ?? job.kind} · {job.dispatchUncertain ? '结果待核对' : runStatus[job.status] ?? job.status}</strong>
          <div>原作业 <code>{job.id}</code> · 原请求 <code>{job.requestId}</code></div>
          {job.runId && <div>原会话 <code>{job.runId}</code></div>}
          <small>更新时间 <time dateTime={job.updatedAt}>{job.updatedAt}</time></small>
        </li>)}
      </ul>}
      <h3>旧续办队列</h3>
      {data.queues.length === 0 ? <p>暂无保留的队列项目。</p> : <ul>
        {data.queues.map(queue => <li key={queue.runId}>
          <strong>{queue.specTitle ?? queue.runId} · {queue.items.length} 项</strong>
          <div>{queue.pausedReason === null ? '未暂停'
            : queuePause[queue.pausedReason] ?? '已暂停，请回原入口核对'}</div>
          <div>原会话 <code>{queue.runId}</code> · 最近作业 <code>{queue.lastJobId}</code></div>
          <details><summary>核对队列原请求</summary><ul>
            {queue.items.map(item => <li key={item.id}>
              <code>{item.requestId}</code> · {item.dispatching ? '曾开始派发，请核对原轮' : '等待处理'}
              {item.jobId && <> · 记录的作业 <code>{item.jobId}</code></>}
            </li>)}
          </ul></details>
        </li>)}
      </ul>}
      <h3>桌面草稿</h3>
      {data.desktopDrafts.length === 0 ? <p>暂无可从数据目录取回的桌面 Pi 草稿。</p> : <>
        <p>在旧工作台打开原 Pi 会话找回草稿。旧工作台不可用时，按原数据目录和编辑器标识用独立 CLI 执行 <code>workbench recover-desktop-draft</code>。</p>
        <ul>{data.desktopDrafts.map(draft => <li key={draft.id}>
          原编辑器 <code>{draft.id}</code> · 保存版本 {draft.revision}
          <small><time dateTime={draft.updatedAt}>{draft.updatedAt}</time></small>
        </li>)}</ul>
      </>}
      <p>Bot 草稿请从旧工作台的「独立 Bot」进入原助手及原私聊或频道取回。</p>
    </>}
  </details>
}

function ExecutionList({ runs }: { runs: Load<RunList> }) {
  if (runs.message) return <p role="alert">{runs.message}</p>
  if (!runs.value) return <p role="status">正在读取回执</p>
  if (runs.value.items.length === 0) return <p>暂无执行记录。</p>
  return <>
    {runs.value.items.map(run => <details key={run.id} className="execution">
      <summary><code>{run.id}</code> · {run.host ?? 'YSS'} · {runStatus[run.status] ?? run.status}</summary>
      <p>更新时间 <time dateTime={run.updatedAt}>{run.updatedAt}</time></p>
      {(run.authorizedPath || run.mode === 'readOnly') && <dl>
        {run.mode === 'readOnly'
          ? <><dt>原轮授权</dt><dd>只读核对</dd></>
          : <><dt>授权文件</dt><dd><code>{run.authorizedPath}</code></dd></>}
        <dt>登记工程</dt><dd>{run.projectRoot}</dd>
        <dt>采用版本</dt><dd><code>{run.specDigest}</code></dd>
        <dt>当时检出</dt><dd>{run.checkout?.branch ?? '分离 HEAD'} · <code>{run.checkout?.head}</code></dd>
        {run.sessionId && <><dt>DSH 原会话</dt><dd><code>{run.sessionId}</code></dd></>}
      </dl>}
      {run.writes.items.length === 0 ? <p>{run.mode === 'readOnly' ? '本轮零写入。' : '该作业暂无已记录的文件写入。'}</p>
        : <ul>{run.writes.items.map(write => <li key={write.eventId}>
          <code>{write.path}</code><small>回执 {write.eventId} · <code>{write.afterDigest}</code></small>
          {write.before !== undefined && write.after !== undefined && <details>
            <summary>查看文件改动</summary>
            <div className="changes"><div><strong>写入前</strong><pre>{write.before}</pre></div>
              <div><strong>写入后</strong><pre>{write.after}</pre></div></div>
          </details>}
        </li>)}</ul>}
      {run.writes.truncated && <p>显示最近 100 条写入记录。</p>}
    </details>)}
    {runs.value.total > runs.value.items.length && <p>显示最近 {runs.value.items.length} 轮。</p>}
  </>
}

function SessionReceipts({ specId, sessionId }: { specId: string, sessionId: string }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [refresh, setRefresh] = useState(0)
  const params = refresh ? new URLSearchParams({ op: 'runs', spec: specId, session: sessionId }).toString() : undefined
  const runs = useWorkbench<RunList>(params, refresh)
  return <>
    <button type="button" onClick={() => { setRefresh(value => value + 1); dialog.current?.showModal() }}>执行回执</button>
    <dialog ref={dialog} className="yss-session-edit" aria-label="会话执行回执">
      <style>{sessionDialogStyles}</style>
      <h2>会话执行回执</h2>
      <ExecutionList runs={runs} />
      <button type="button" onClick={() => setRefresh(value => value + 1)}>刷新</button>
      <button type="button" onClick={() => dialog.current?.close()}>关闭</button>
    </dialog>
  </>
}

function DraftPreview({ spec, host, durableLinks }: { spec: Spec, host: DraftContext, durableLinks?: DraftLinkStore }) {
  const [preview, setPreview] = useState<Checkout>()
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const request = useRef<AbortController | null>(null)
  const workspacePath = useWorkspacePath(host)
  useEffect(() => () => request.current?.abort(), [])

  async function run(open: boolean) {
    if (request.current) return
    const controller = new AbortController()
    request.current = controller
    setBusy(true)
    setMessage('')
    try {
      if (open && preview) {
        await openDraft(host, spec, preview, controller.signal, durableLinks)
      } else {
        setPreview(await readCheckout(spec.id, controller.signal))
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        setMessage(error instanceof Error ? error.message : '无法打开 DSH 草稿。')
      }
    } finally {
      request.current = null
      if (!controller.signal.aborted) setBusy(false)
    }
  }

  return <div className="draft-preview">
    {!preview && <button type="button" disabled={busy} onClick={() => void run(false)}>在 DSH 中继续</button>}
    {preview && <div>
      <h3>核对本地草稿</h3>
      <dl>
        <dt>登记工程</dt><dd><code>{preview.projectRoot}</code></dd>
        <dt>本机检出</dt><dd>{preview.checkout.branch ?? '分离 HEAD'} · <code>{preview.checkout.head}</code></dd>
        <dt>采用版本</dt><dd><code>{preview.specDigest}</code></dd>
        <dt>草稿内容</dt><dd>仅包含规格路径、采用版本与工程检出。</dd>
      </dl>
      <p>{draftBlockReason}</p>
      {workspacePath && workspacePath !== preview.projectRoot && <p>当前 DSH 工作区为 <code>{workspacePath}</code>。打开草稿将进入上方的登记工程。</p>}
      <button type="button" disabled={busy} onClick={() => void run(true)}>打开本地草稿</button>
      <button className="secondary-action" type="button" disabled={busy} onClick={() => { setPreview(undefined); setMessage('') }}>取消</button>
    </div>}
    {busy && <p role="status">正在核对原生会话</p>}
    {message && <p role="alert">{message}</p>}
  </div>
}

function DraftReturn({ sessionId, host, onReturn }: {
  sessionId: string, host: DraftContext, onReturn: (specId?: string) => void,
}) {
  useSyncExternalStore(subscribeDraftLinks, draftLinksSnapshot)
  const actions = useRef<HTMLDialogElement>(null)
  const actionsId = useId()
  const managed = isLocalDraftId(sessionId)
  const capabilities = useWorkbench<{ proposal: boolean, modelReview: boolean }>(managed ? 'op=capabilities' : undefined, 0)
  const workspacePath = useWorkspacePath(host)
  useEffect(() => {
    if (managed) host.conversation.blocks.set(sessionId, { reason: draftBlockReason })
  }, [host, managed, sessionId])
  if (!managed) return <>
    <style>{sessionDialogStyles}</style>
    <button type="button" className="yss-session-trigger" aria-label="打开 YSS 工作台" title="打开 YSS 工作台"
      onClick={() => onReturn()}>YSS</button>
  </>
  const specId = specForDraft(sessionId)
  const draft = linkedDraft(sessionId)
  const matchingDraft = draft && specId === draft.spec.id ? draft : undefined
  const current = matchingDraft?.specDigest !== undefined
  const editable = current && capabilities.value?.proposal === true
  return <>
    <style>{sessionDialogStyles}</style>
    <button type="button" className="yss-session-trigger" aria-haspopup="dialog" aria-controls={actionsId}
      aria-label={editable ? 'YSS 会话操作' : 'YSS 会话操作，文件仅查阅'}
      onClick={() => actions.current?.showModal()}>
      {editable ? 'YSS' : 'YSS · 仅查阅'}
    </button>
    <dialog id={actionsId} ref={actions} className="yss-session-edit yss-session-actions"
      aria-label="YSS 会话操作">
      <h2>YSS 会话操作</h2>
      {!editable && <p role="status">文件仅查阅</p>}
      {!specId && <p>{draftBlockReason}</p>}
      <div className="yss-session-action-list">
        {specId && <button type="button" onClick={() => {
          actions.current?.close()
          onReturn(specId)
        }}>返回关联 Spec</button>}
        {matchingDraft && <CheckoutButton projectRoot={matchingDraft.projectRoot} workspacePath={workspacePath}
          specDigest={matchingDraft.specDigest} />}
        {specId && (!matchingDraft || current) && <SessionReceipts key={sessionId} specId={specId} sessionId={sessionId} />}
        {matchingDraft && editable && <SessionProposal key={'proposal-' + sessionId} link={matchingDraft} />}
        {matchingDraft && current && capabilities.value?.modelReview &&
          <SessionReview key={'review-' + sessionId} link={matchingDraft} />}
      </div>
      <button type="button" onClick={() => actions.current?.close()}>关闭</button>
    </dialog>
  </>
}

interface PanelState { destination?: Spec, message?: string, durableLinks?: DraftLinkStore }

function Panel({ host, subscribe, snapshot, onOpen }: {
  host: DraftContext, subscribe: (listener: () => void) => () => void,
  snapshot: () => PanelState, onOpen: () => void,
}) {
  const { destination, message, durableLinks } = useSyncExternalStore(subscribe, snapshot)
  return <main className="yss-pane">
    <style>{styles}</style>
    <h1>YSS 工作台</h1>
    {destination ? <section className="surface">
      <h2>{destination.title}</h2>
      <DraftPreview key={destination.id} host={host} spec={destination} durableLinks={durableLinks} />
    </section> : <section className="surface">
      <p>在 DSH 中使用现有工作台。首次打开前请选中一个 DSH 会话。</p>
      <button type="button" onClick={onOpen}>打开现有 YSS 工作台</button>
    </section>}
    {message && <p role="alert">{message}</p>}
    <RecoveryPanel refresh={0} />
  </main>
}

const styles = `
.yss-pane{height:100%;overflow:auto;padding:clamp(16px,3%,36px);background:#f5f5f6;color:#25272b;font:14px/1.55 system-ui,sans-serif}
.yss-pane *{box-sizing:border-box}
.yss-pane header{display:flex;justify-content:space-between;align-items:flex-end;gap:12px}
.yss-pane h1{font-size:27px;color:#171a20;margin:5px 0}
.yss-pane h2{font-size:16px;color:#171a20;margin:0 0 10px}
.yss-pane nav,.yss-pane small,.yss-pane .connection,.yss-pane .scope{color:#515a67}
.yss-pane button,.yss-pane input{border:1px solid #c6c9cf;border-radius:6px;padding:6px 10px;font:inherit;background:white;color:inherit;min-height:34px}
.yss-pane button{cursor:pointer}
.yss-pane button:focus-visible,.yss-pane input:focus-visible{outline:2px solid #3e6ae1;outline-offset:2px}
.yss-pane .text-button{border:0;background:none;text-align:left;color:#234ea7;padding-left:0}
.yss-pane form{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin:22px 0 12px}
.yss-pane input{width:min(300px,100%)}
.yss-pane .surface{margin:18px 0;padding:16px;background:#fff;border:1px solid #e3e4e8;border-radius:10px}
.yss-pane .table-wrap{overflow:auto}
.yss-pane table{border-collapse:collapse;width:100%;text-align:left}
.yss-pane th,.yss-pane td{padding:8px 12px;border-bottom:1px solid #e8e9ed;vertical-align:top}
.yss-pane td small{display:block;min-width:10ch}
.yss-pane dl{display:grid;grid-template-columns:minmax(6em,auto) 1fr;gap:8px 14px}
.yss-pane dd{margin:0;overflow-wrap:anywhere}
.yss-pane .source{overflow-x:auto;overflow-wrap:anywhere}
.yss-pane .source pre{white-space:pre-wrap}
.yss-pane .source p{margin:8px 0}
.yss-pane .execution{border-top:1px solid #e8e9ed;padding:8px 0}
.yss-pane .execution summary{cursor:pointer;overflow-wrap:anywhere}
.yss-pane .execution small{display:block;overflow-wrap:anywhere}
.yss-pane .changes{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(220px,100%),1fr));gap:12px;margin-block:10px}
.yss-pane .changes pre{white-space:pre-wrap;margin:0;padding:8px;background:#f5f5f6;border-radius:6px}
.yss-pane .draft-preview{margin-top:16px}
.yss-pane .draft-preview p{margin:10px 0}
.yss-pane .secondary-action{margin-left:8px}
`

async function bridgeRequest<T>(input: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
  const response = await fetch('api/yss.workbench.view', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input), signal,
  })
  const result = await response.json()
  if (!response.ok) throw new Error(result.message ?? '无法连接 YSS 工作台。')
  return result
}

async function restoreSessionContext(ctx: DraftContext, specId: string, sessionId: string, runs: Execution[], signal: AbortSignal) {
  const [checkout, response] = await Promise.all([
    readCheckout(specId, signal),
    fetch('api/yss.workbench?' + new URLSearchParams({ op: 'detail', spec: specId }), { signal }),
  ])
  if (!response.ok) return
  const detail: Detail = await response.json()
  signal.throwIfAborted()
  if (detail.id !== specId || detail.adoptedDigest !== checkout.specDigest || detail.projectRoot !== checkout.projectRoot) return
  const matching = runs.filter(run => run.sessionId === sessionId && run.specDigest === checkout.specDigest
    && run.checkoutDigest === checkout.checkoutDigest)
  if (matching.length === 0) return
  const pending = matching.filter(run => ['generating', 'proposed', 'recoveryRequired'].includes(run.status))
  restoreDraftLink(ctx, sessionId, { id: detail.id, title: detail.title, projectId: detail.projectId,
    projectName: detail.projectRoot, status: detail.status, nextAction: detail.nextAction }, checkout,
  pending.length === 1 ? pending[0].id : undefined)
}

export function* apply(ctx: Context) {
  let panel: PanelState = {}
  const observers = new Set<() => void>()
  let active: AbortController | undefined

  function showNative(spec?: Spec, error?: string, durableLinks?: DraftLinkStore) {
    panel = { destination: spec, message: error, durableLinks }
    for (const listener of observers) listener()
    ctx.layout.selectPanel(id)
  }

  async function watchHandoffs(bridge: string, signal: AbortSignal, durableLinks?: DraftLinkStore) {
    while (!signal.aborted) {
      const result = await bridgeRequest<{ specId?: string | null, sessionId?: string | null, inactive?: boolean }>({ action: 'take', bridge }, signal)
      if (result.inactive) throw new Error('YSS 本机服务已停止，请从插件重新打开。')
      if (!result.specId) continue
      if (result.sessionId) {
        const { sessionId, specId } = result
        let verified = false
        if (specForDraft(sessionId) === specId && ctx.sessions.list.getSnapshot().ids.includes(sessionId)) {
          verified = linkedDraft(sessionId)?.spec.id === specId
          if (!verified) {
            const params = new URLSearchParams({ op: 'runs', spec: specId, session: sessionId })
            const response = await fetch('api/yss.workbench?' + params, { signal })
            if (response.ok) {
              const history: RunList = await response.json()
              verified = history.items.some(run => run.sessionId === sessionId)
              if (verified) {
                await restoreSessionContext(ctx, specId, sessionId, history.items, signal).catch(() => signal.throwIfAborted())
              }
            }
          }
        }
        signal.throwIfAborted()
        if (!verified || !ctx.sessions.list.getSnapshot().ids.includes(sessionId)) {
          showNative(undefined, '当前 DSH 配置无法定位原会话。原 Spec 中仍可查阅办理回执。')
        } else {
          ctx.uiWorkspace.openSession(sessionId)
        }
        continue
      }
      const params = new URLSearchParams({ op: 'detail', spec: result.specId })
      const response = await fetch('api/yss.workbench?' + params, { signal })
      const spec: Detail = await response.json()
      if (!response.ok || spec.id !== result.specId) throw new Error('无法核对原 Spec，请从工作台重试。')
      signal.throwIfAborted()
      showNative({ id: spec.id, title: spec.title, projectId: spec.projectId,
        projectName: spec.projectRoot, status: spec.status, nextAction: spec.nextAction }, undefined, durableLinks)
    }
  }

  async function openView(target: { specId?: string } | NoticeTarget = {}) {
    active?.abort()
    const connection = new AbortController()
    active = connection
    try {
      const grant = await bridgeRequest<{ url: string, bridge: string, draftLinks?: boolean }>(
        { action: 'grant', ...target }, connection.signal,
      )
      const url = new URL(grant.url)
      if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port || url.pathname !== '/'
        || url.search || url.username || url.password || !/^#dsh=[a-f0-9]{64}$/.test(url.hash)
        || !/^[a-f0-9]{32}$/.test(grant.bridge)) throw new Error('YSS 本机页面地址无法核对。')
      ctx.layout.selectPanel(null)
      for (let attempt = 0; ; attempt++) {
        connection.signal.throwIfAborted()
        try {
          ctx.sidebarRight.openTab('browser', { params: { url: url.href }, revealIfOpened: false })
          break
        } catch (error) {
          if (attempt === 15) throw new Error('DSH 当前没有可承载工作台的会话。请先打开一个会话，再从会话入口继续。')
          if (!(error instanceof Error) || !error.message.includes('no session surface')) throw error
          await new Promise<void>(resolve => setTimeout(resolve, 80))
        }
      }
      const durableLinks: DraftLinkStore | undefined = grant.draftLinks === true
        ? async (checkout, signal, sessionId) => {
          const result = await bridgeRequest<{ sessionIds?: string[] }>({ action: 'draftLinks',
            specId: checkout.specId, specDigest: checkout.specDigest, checkoutDigest: checkout.checkoutDigest, sessionId }, signal)
          if (!Array.isArray(result.sessionIds)) throw new Error('无法核对已保存的草稿关联，请重新打开工作台。')
          return result.sessionIds
        }
        : undefined
      await watchHandoffs(grant.bridge, connection.signal, durableLinks)
    } catch (error) {
      if (!connection.signal.aborted) showNative(undefined, error instanceof Error ? error.message : '无法打开现有 YSS 工作台。')
    }
  }

  ctx.effect(() => () => active?.abort(), 'YSS 原页面会话交接')
  yield ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay', id: 'yss-job-notice',
    inject: () => ({ openJob: (target: NoticeTarget) => { void openView(target) } }),
  }, JobNotice))
  yield ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main', key: id,
    inject: () => ({
      host: ctx, snapshot: () => panel, subscribe: (listener: () => void) => {
        observers.add(listener)
        return () => { observers.delete(listener) }
      },
      onOpen: () => { void openView() },
    }),
  }, Panel))
  for (const slot of ['conversation.session.header.utilities', 'conversation.hero.options']) {
    yield ctx.slots.inject(slot, () => ctx.slots.register({
      name: slot, id: 'yss-spec-draft-return', order: 50,
      inject: sessionId => ({ sessionId, host: ctx, onReturn: (specId?: string) => { void openView({ specId }) } }),
    }, DraftReturn))
  }
  yield ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id, label: title, order: 12,
  }, Icon))
}
