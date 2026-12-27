import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { draftBlockReason, isLocalDraftId, specForDraft } from './draft-policy.js'
import { pendingProposal, currentWorkspacePath, draftLinksSnapshot, isCurrentLink, projectWorkspaces, linkedDraft, openDraft, readCheckout, restoreDraftLink,
  subscribeDraftLinks, type Checkout, type DraftContext, type DraftLinkStore, type SpecSelection } from './native-draft.js'
import { sessionDialogStyles } from './session-dialog-styles.js'
import { SessionReview } from './session-review.js'
import { SessionProposal } from './session-proposal.js'
import { JobNotice, type NoticeTarget } from './job-notice.js'
import { mountWorkbenchGuest, workbenchUrl, type WorkbenchGuestControls } from './workbench-guest.js'
import { WorkbenchToolbar, toolbarStyles, type ToolbarButton } from './workbench-toolbar.js'
import type { DshToolbarAction, DshToolbarState } from '@yss/protocol/dsh-toolbar'

export const inject = ['slots', 'sessions', 'workspaces', 'conversation', 'uiWorkspace', 'uiSession', 'layout']
export const name = 'yss-workbench-client'
const id = 'yss-workbench'
const title = 'YSS 工作台'

interface Context extends DraftContext {
  layout: DraftContext['layout'] & {
    panelInfo: { getSnapshot(): { activePanelId: string | null }, subscribe(listener: () => void): () => void }
  }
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
  projectId?: string
  projectName?: string
  sourcePath?: string
}

interface Execution {
  id: string
  status: string
  host: string | null
  sessionId?: string
  updatedAt: string
  mode?: 'readOnly' | 'proposal'
  fileRequestIds?: string[]
  referenceOnly?: boolean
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

type Load<T> = { value?: T, message?: string }

function useWorkbench<T>(params: string | undefined, refresh: number | string) {
  const [result, setResult] = useState<{ params: string, refresh: number | string, data: Load<T> }>()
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
  return <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true" stroke="currentColor" strokeWidth="1.55">
    <rect x="2.25" y="2.25" width="15.5" height="15.5" rx="4" />
    <path strokeLinecap="round" strokeLinejoin="round" d="M6.3 6.1 10 10.5l3.7-4.4M10 10.5v3.8" />
  </svg>
}

function useWorkspacePath(host: DraftContext) {
  useSyncExternalStore(listener => host.workspaces.list.subscribe(listener), () => host.workspaces.list.getSnapshot())
  useSyncExternalStore(listener => host.workspaces.environments.subscribe(listener), () => host.workspaces.environments.getSnapshot())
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
      {specDigest && <p>该会话绑定版本 <code>{specDigest}</code></p>}
      {projectRoot && workspacePath && projectRoot !== workspacePath && <p>当前工作区与关联 Spec 的登记工程不一致。请回到登记工程后再办理。</p>}
      <button type="button" onClick={() => dialog.current?.close()}>关闭</button>
    </dialog>
  </>
}

const runStatus: Record<string, string> = {
  generating: '生成中', proposed: '待确认', applying: '写入中',
  completed: '已完成', stopped: '已停止', recoveryRequired: '结果待核对',
  interrupted: '已中断', running: '进行中', queued: '排队中', failed: '失败', canceled: '已取消',
}

function ExecutionList({ runs }: { runs: Load<RunList> }) {
  if (runs.message) return <p role="alert">{runs.message}</p>
  if (!runs.value) return <p role="status">正在读取回执</p>
  if (runs.value.items.length === 0) return <p>暂无执行记录。</p>
  const byId = new Map(runs.value.items.map(run => [run.id, run]))
  const children = new Set(runs.value.items.flatMap(run => run.fileRequestIds ?? []))
  return <>
    {runs.value.items.filter(run => !children.has(run.id)).map(entry => {
      const files = (entry.fileRequestIds ?? []).map(id => byId.get(id)).filter((item): item is Execution =>
        !!item && item.sessionId === entry.sessionId && item.checkoutDigest === entry.checkoutDigest)
      const run = files.length ? { ...entry, projectRoot: files[0].projectRoot, checkout: files[0].checkout,
        writes: { items: files.flatMap(file => file.writes.items), truncated: files.length < (entry.fileRequestIds?.length ?? 0) } } : entry
      const label = run.mode === 'readOnly' ? '只读核对' : run.mode === 'proposal' ? '修改建议' : '文件写入'
      return <details key={run.id} className="execution">
      <summary>{label} · {runStatus[run.status] ?? run.status} · {new Date(run.updatedAt).toLocaleString()}</summary>
      <p>{run.host ?? 'YSS'} · <code>{run.id}</code></p>
      {(run.authorizedPath || run.mode === 'readOnly') && <dl>
        {run.mode === 'readOnly'
          ? <><dt>原轮授权</dt><dd>只读核对</dd></>
          : <><dt>授权文件</dt><dd><code>{run.authorizedPath}</code></dd></>}
        {run.projectRoot && <><dt>登记工程</dt><dd>{run.projectRoot}</dd></>}
        <dt>{run.referenceOnly ? '稿本快照' : '采用版本'}</dt><dd><code>{run.specDigest}</code></dd>
        {run.checkout && <><dt>当时检出</dt><dd>{run.checkout.branch ?? '分离 HEAD'} · <code>{run.checkout.head}</code></dd></>}
        {run.sessionId && <><dt>DSH 原会话</dt><dd><code>{run.sessionId}</code></dd></>}
      </dl>}
      {run.writes.items.length === 0 ? <p>{run.mode === 'readOnly' ? '本轮零写入。' :
        run.mode === 'proposal' && run.status === 'completed' ? '请按原轮编号核对文件回执。' : '该作业暂无已记录的文件写入。'}</p>
        : <ul>{run.writes.items.map(write => <li key={write.eventId}>
          <code>{write.path}</code><small>回执 {write.eventId} · <code>{write.afterDigest}</code></small>
          {write.before !== undefined && write.after !== undefined && <details>
            <summary>查看文件改动</summary>
            <div className="changes"><div><strong>写入前</strong><pre>{write.before}</pre></div>
              <div><strong>写入后</strong><pre>{write.after}</pre></div></div>
          </details>}
        </li>)}</ul>}
      {run.writes.truncated && <p>这里只显示部分写入，请按原轮编号核对完整回执。</p>}
    </details>})}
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
  const [refresh, setRefresh] = useState(0)
  const { value: preview, message: checkoutError } = useWorkbench<Checkout>(
    new URLSearchParams({ op: 'checkout', spec: spec.id }).toString(), refresh,
  )
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const request = useRef<AbortController | null>(null)
  const workspacePath = useWorkspacePath(host)
  const [chosen, setChosen] = useState('')
  const changed = !!spec.sourceDigest && !!preview && preview.sourceDigest !== spec.sourceDigest
  const available = projectWorkspaces(host, preview?.projectRoot)
  const workspace = available.length === 1 ? available[0] : available.find(item => item.workspaceId === chosen)
  useEffect(() => () => request.current?.abort(), [])

  async function open() {
    if (!preview || !workspace || request.current) return
    const controller = new AbortController()
    request.current = controller
    setBusy(true)
    setMessage('')
    try {
      await openDraft(host, spec, preview, controller.signal, durableLinks, {
        workspaceId: workspace.workspaceId, environmentId: workspace.defaultEnvironmentId,
      })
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
    {preview && <div>
      <dl>
        <dt>登记工程</dt><dd><code>{preview.projectRoot}</code></dd>
        <dt>本机检出</dt><dd>{preview.checkout.branch ?? '分离 HEAD'} · <code>{preview.checkout.head}</code></dd>
        <dt>{preview.referenceOnly ? '稿本快照' : '采用版本'}</dt><dd><code>{preview.specDigest}</code></dd>
        <dt>草稿内容</dt><dd>仅包含规格路径、版本和工程检出。打开草稿不会向模型发送内容。</dd>
      </dl>
      <p>{draftBlockReason}</p>
      {workspacePath && workspacePath !== preview.projectRoot && <p>当前 DSH 工作区为 <code>{workspacePath}</code>。请先确认上方登记工程已添加到 DSH。</p>}
      {!available.length ? <p role="status">请将登记工程添加为 DSH 工作区的主目录。</p> :
        available.length > 1 ? <label>选择 DSH 工作区
          <select value={workspace?.workspaceId ?? ''} disabled={busy} onChange={event => setChosen(event.target.value)}>
            <option value="">请选择工作区</option>
            {available.map(item => <option key={item.workspaceId} value={item.workspaceId}>
              {item.title || item.path} · {item.workspaceId.slice(-8)}
            </option>)}
          </select>
        </label> : <p>DSH 工作区 · {workspace?.title || workspace?.path}</p>}
      {preview.referenceOnly && <p>该稿本可只读核对。生成修改建议需有已采用版本。</p>}
      {changed && <p role="alert">规格正文已变化，请关闭预览并刷新规格。</p>}
      <button type="button" className="yss-confirm" disabled={busy || !workspace || changed} onClick={() => void open()}>打开本地草稿</button>
    </div>}
    {(busy || (!preview && !checkoutError)) && <p role="status">正在核对工程与原生会话</p>}
    {(checkoutError || message) && <>
      <p role="alert">{checkoutError || message}</p>
      <button type="button" disabled={busy} onClick={() => {
        setMessage('')
        setRefresh(value => value + 1)
      }}>重新核对</button>
    </>}
  </div>
}

function DraftReturn({ sessionId, host, onReturn }: {
  sessionId: string, host: DraftContext, onReturn: (specId?: string) => void,
}) {
  useSyncExternalStore(subscribeDraftLinks, draftLinksSnapshot)
  const pending = useSyncExternalStore(subscribeDraftLinks, () => pendingProposal(sessionId))
  const actions = useRef<HTMLDialogElement>(null)
  const actionsId = useId()
  const managed = isLocalDraftId(sessionId)
  const [accessRevision, checkAccess] = useState(0)
  const capabilities = useWorkbench<{ proposal: boolean, modelReview: boolean }>(managed ? 'op=capabilities' : undefined, accessRevision)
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
  const matchingDraft = draft && specId === draft.spec.id && isCurrentLink(host, draft) ? draft : undefined
  const current = matchingDraft?.specDigest !== undefined
  const editable = current && !matchingDraft?.referenceOnly && capabilities.value?.proposal === true
  return <>
    <style>{sessionDialogStyles}</style>
    <button type="button" className="yss-session-trigger" aria-haspopup="dialog" aria-controls={actionsId}
      aria-label={editable ? pending ? 'YSS 会话操作，核对建议' : 'YSS 会话操作' : 'YSS 会话操作，文件仅查阅'}
      onClick={() => { checkAccess(value => value + 1); actions.current?.showModal() }}>
      {editable ? pending ? 'YSS · 核对建议' : 'YSS' : 'YSS · 只读'}
    </button>
    <dialog id={actionsId} ref={actions} className="yss-session-edit yss-session-actions"
      aria-label="YSS 会话操作">
      <h2>YSS 会话操作</h2>
      {!editable && <p role="status">{!matchingDraft ? '请从关联 Spec 重新核对工作区与草稿。' :
        matchingDraft.referenceOnly && capabilities.value?.modelReview ? '稿本可只读核对。生成修改建议需有已采用版本。' :
        capabilities.message || '仅供查阅。如需办理，请在 YSS 工作台设置中授权 DSH。'}</p>}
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

type ViewTarget = { specId?: string } | NoticeTarget
interface PanelState {
  target: ViewTarget
  draft?: { spec: Spec, durableLinks?: DraftLinkStore }
  message?: string
}
type ConnectView = (target: ViewTarget, container: HTMLElement, signal: AbortSignal, events: {
  ready: (controls: WorkbenchGuestControls, readOnly: boolean) => void
  historyChanged: (hasPrevious: boolean) => void
  toolbarChanged: (toolbar: DshToolbarState | undefined) => void
}) => Promise<void>

function Panel({ host, subscribe, snapshot, connect, dismissDraft }: {
  host: DraftContext, subscribe: (listener: () => void) => () => void,
  snapshot: () => PanelState, connect: ConnectView, dismissDraft: () => void,
}) {
  const { target, draft, message } = useSyncExternalStore(subscribe, snapshot)
  const viewport = useRef<HTMLDivElement>(null)
  const draftDialog = useRef<HTMLDialogElement>(null)
  const controls = useRef<WorkbenchGuestControls>(undefined)
  const running = useRef<WorkbenchGuestControls>(undefined)
  const [attempt, setAttempt] = useState(0)
  const [loaded, setLoaded] = useState(false)
  const [readOnly, setReadOnly] = useState(true)
  const [failure, setFailure] = useState('')
  const [canGoBack, setCanGoBack] = useState(false)
  const [toolbar, setToolbar] = useState<DshToolbarState>()
  const [actionMessage, setActionMessage] = useState('')
  const [actionBusy, setActionBusy] = useState(false)
  const [checkoutAttempt, setCheckoutAttempt] = useState(0)
  const candidate = toolbar?.actions.find(action => action.checkout)?.checkout
  const eligibility = useWorkbench<Checkout>(
    loaded && !failure && candidate ? new URLSearchParams({ op: 'checkout', spec: candidate.specId }).toString() : undefined,
    `${candidate?.digest ?? ''}/${checkoutAttempt}`,
  )

  async function invoke(action: DshToolbarAction) {
    const guest = controls.current
    if (!toolbar || !guest || running.current || draft) return
    running.current = guest
    setActionMessage('')
    setActionBusy(true)
    try {
      await guest.invoke(toolbar, action)
    } catch {
      if (controls.current === guest) setActionMessage('无法办理当前操作，请重试。')
    } finally {
      if (running.current === guest) {
        running.current = undefined
        setActionBusy(false)
      }
    }
  }
  const reconnect = () => setAttempt(value => value + 1)
  const buttons: ToolbarButton[] = failure
    ? [{ id: 'reconnect', label: '重新连接', primary: true, select: reconnect }]
    : loaded ? toolbar?.actions.map(action => {
      if (action.checkout && eligibility.value?.specDigest !== action.checkout.digest) {
        const invalid = eligibility.message || eligibility.value
        return invalid
          ? { id: 'check-checkout', label: '重新核对检出', hint: eligibility.message ?? '采用版本已变化，请重新核对。', select: () => setCheckoutAttempt(value => value + 1) }
          : { ...action, label: '正在核对检出…', primary: false, disabled: true, select: () => {} }
      }
      return { ...action, select: () => void invoke(action) }
    }) ?? [] : []
  if (loaded && !failure) buttons.push({
    id: 'dsh-plugins', label: 'DSH 插件', hint: '打开 DeepSeek Harness 的插件管理页',
    select: () => host.layout.selectPanel('plugins'),
  })
  useLayoutEffect(() => {
    const container = viewport.current
    if (!container) return
    const connection = new AbortController()
    setLoaded(false)
    setFailure('')
    setCanGoBack(false)
    setToolbar(undefined)
    setActionMessage('')
    setActionBusy(false)
    setCheckoutAttempt(value => value + 1)
    void connect(target, container, connection.signal, {
      ready(guest, restricted) {
        if (connection.signal.aborted) return
        controls.current = guest
        setReadOnly(restricted)
        setLoaded(true)
      },
      historyChanged(hasPrevious) {
        if (!connection.signal.aborted) setCanGoBack(hasPrevious)
      },
      toolbarChanged(value) {
        if (!connection.signal.aborted) setToolbar(value)
      },
    }).catch((error: unknown) => {
      if (!connection.signal.aborted) {
        setFailure(error instanceof Error ? error.message : '无法连接 YSS 工作台。')
        setCanGoBack(false)
        setToolbar(undefined)
        controls.current = undefined
        running.current = undefined
        setActionBusy(false)
      }
    })
    return () => {
      connection.abort()
      controls.current = undefined
      running.current = undefined
    }
  }, [target, attempt, connect])
  useEffect(() => {
    const dialog = draftDialog.current
    if (draft && dialog && !dialog.open) dialog.showModal()
    else if (!draft && dialog?.open) dialog.close()
  }, [draft])

  return <main className="yss-pane" aria-label="YSS 工作台">
    <style>{styles}</style>
    <style>{toolbarStyles}</style>
    <style>{sessionDialogStyles}</style>
    <WorkbenchToolbar readOnly={loaded && !failure ? readOnly : undefined} page={toolbar?.page} actions={buttons} blocked={!!draft || actionBusy || toolbar?.blocked === true}
      back={canGoBack && !failure ? () => controls.current?.back() : undefined} />
    {message && <p className="yss-pane-notice" role="alert">{message}</p>}
    {actionMessage && <p className="yss-pane-notice" role="alert">{actionMessage}</p>}
    <div className="yss-pane-content">
      <div className="yss-pane-viewport" ref={viewport} />
      {failure ? <section className="yss-pane-feedback" role="alert">
        <h2>无法连接 YSS 工作台</h2>
        <p>{failure}</p>
      </section> : !loaded && <p className="yss-pane-feedback" role="status">正在连接本机工作台…</p>}
    </div>
    <dialog className="yss-session-edit yss-pane-dialog" ref={draftDialog} onClose={dismissDraft} aria-label="核对本地草稿">
      <h2>核对本地草稿</h2>
      {draft && <section>
        <h3>{draft.spec.title}</h3>
        <DraftPreview key={draft.spec.id + '/' + draft.spec.sourceDigest} host={host} spec={draft.spec} durableLinks={draft.durableLinks} />
      </section>}
      <button type="button" onClick={() => draftDialog.current?.close()}>取消</button>
    </dialog>
  </main>
}

const styles = `
.yss-pane {
  display:flex; flex-direction:column; block-size:100%; min-inline-size:0;
  background:var(--dsw-alias-bg-base,#f3f3f4);
  color:var(--dsw-alias-label-primary,#25272b);
  font:14px/1.55 system-ui,sans-serif;
}
.yss-pane button:focus-visible { outline:2px solid #3e6ae1; outline-offset:2px; }
.yss-pane-content { position:relative; flex:1; min-block-size:0; }
.yss-pane-viewport,.yss-workbench-guest { inline-size:100%; block-size:100%; }
.yss-workbench-guest { display:flex; border:0; -webkit-app-region:no-drag; }
.yss-pane-feedback { position:absolute; inset:0; overflow:auto; margin:0; padding:20px 24px; }
.yss-pane-notice { margin:0; padding:8px 24px; }
.yss-pane-dialog dl { display:grid; grid-template-columns:minmax(6em,auto) 1fr; gap:8px 14px; }
.yss-pane-dialog dd { margin:0; overflow-wrap:anywhere; }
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
  if (detail.id !== specId || checkout.specId !== specId || detail.projectId !== checkout.projectId
    || detail.sourcePath !== checkout.sourcePath) return
  const matching = runs.filter(run => run.sessionId === sessionId && run.specDigest === checkout.specDigest
    && run.checkoutDigest === checkout.checkoutDigest)
  if (matching.length === 0) return
  const pending = matching.filter(run => ['generating', 'proposed', 'applying', 'recoveryRequired'].includes(run.status))
  restoreDraftLink(ctx, sessionId, { id: detail.id, title: detail.title, projectId: detail.projectId,
    projectName: detail.projectName ?? checkout.projectRoot }, checkout,
  pending.length === 1 ? pending[0].id : undefined)
}

export function* apply(ctx: Context) {
  const initialPanel: PanelState = { target: {} }
  let panel = initialPanel
  const observers = new Set<() => void>()

  function publish(next: PanelState) {
    panel = next
    for (const listener of observers) listener()
  }

  function openView(target: ViewTarget = {}) {
    publish({ target })
    ctx.layout.selectPanel(id)
  }

  async function watchHandoffs(bridge: string, target: ViewTarget, signal: AbortSignal, durableLinks?: DraftLinkStore) {
    const selected = () => ctx.layout.panelInfo.getSnapshot().activePanelId === id && panel.target === target
    while (!signal.aborted && selected()) {
      const result = await bridgeRequest<{ specId?: string | null, sessionId?: string | null, sourceDigest?: string, inactive?: boolean }>({ action: 'take', bridge }, signal)
      if (result.inactive) throw new Error('本机授权或连接状态已变化。请重新连接以使用当前权限。')
      if (!result.specId) continue
      if (result.sessionId) {
        const { sessionId, specId } = result
        let verified = false
        if (specForDraft(sessionId) === specId && ctx.sessions.list.getSnapshot().ids.includes(sessionId)) {
          const link = linkedDraft(sessionId)
          verified = !!link && link.spec.id === specId && isCurrentLink(ctx, link)
          if (!verified) {
            const params = new URLSearchParams({ op: 'runs', spec: specId, session: sessionId })
            const response = await fetch('api/yss.workbench?' + params, { signal })
            if (response.ok) {
              const history: RunList = await response.json()
              verified = history.items.some(run => run.sessionId === sessionId)
              if (verified) {
                await restoreSessionContext(ctx, specId, sessionId, history.items, signal).catch(() => signal.throwIfAborted())
                const restored = linkedDraft(sessionId)
                verified = !!restored && restored.spec.id === specId && isCurrentLink(ctx, restored)
              }
            }
          }
        }
        signal.throwIfAborted()
        if (!selected()) return
        if (!verified || !ctx.sessions.list.getSnapshot().ids.includes(sessionId)) {
          publish({ target, message: '当前 DSH 配置无法定位原会话。请在原作业中核对回执。' })
        } else {
          ctx.uiWorkspace.openSession(sessionId)
        }
        continue
      }
      const params = new URLSearchParams({ op: 'detail', spec: result.specId })
      const response = await fetch('api/yss.workbench?' + params, { signal })
      const spec: Detail | undefined = response.ok ? await response.json() : undefined
      signal.throwIfAborted()
      if (!selected()) return
      if (!spec || spec.id !== result.specId) {
        publish({ target, message: '无法核对原 Spec，请从工作台重试。' })
        continue
      }
      publish({
        target,
        draft: { spec: { id: spec.id, sourceDigest: result.sourceDigest, title: spec.title, projectId: spec.projectId,
          projectName: spec.projectName ?? spec.projectId ?? spec.id }, durableLinks },
      })
    }
  }

  const connect: ConnectView = async (target, container, lifetime, events) => {
    const connection = new AbortController()
    const signal = AbortSignal.any([lifetime, connection.signal])
    let bridge: string | undefined
    try {
      const grant = await bridgeRequest<{ url: string, bridge: string, readOnly: boolean, draftLinks?: boolean }>(
        { action: 'grant', ...target }, signal,
      )
      if (typeof grant?.readOnly !== 'boolean' || typeof grant.bridge !== 'string' || !/^[a-f0-9]{32}$/.test(grant.bridge)) {
        throw new Error('YSS 工作台连接无法核对。')
      }
      bridge = grant.bridge
      signal.throwIfAborted()
      const guest = await mountWorkbenchGuest(container, workbenchUrl(grant.url), {
        historyChanged: events.historyChanged,
        toolbarChanged: events.toolbarChanged,
        unavailable: message => connection.abort(new Error(message)),
      }, signal)
      events.ready(guest, grant.readOnly)
      const durableLinks: DraftLinkStore | undefined = grant.draftLinks === true
        ? async (checkout, signal, binding, sessionId) => {
          const result = await bridgeRequest<{ sessionIds?: string[] }>({ action: 'draftLinks',
            specId: checkout.specId, specDigest: checkout.specDigest, checkoutDigest: checkout.checkoutDigest, ...binding, sessionId }, signal)
          if (!Array.isArray(result.sessionIds)) throw new Error('无法核对已保存的草稿关联，请重新打开工作台。')
          return result.sessionIds
        }
        : undefined
      await watchHandoffs(bridge, target, signal, durableLinks)
      signal.throwIfAborted()
    } catch (error) {
      signal.throwIfAborted()
      throw error
    } finally {
      connection.abort()
      if (bridge) void bridgeRequest({ action: 'close', bridge }, AbortSignal.timeout(5000)).catch(() => {
        // Older services may lack close. The grant or view still expires.
      })
    }
  }

  ctx.effect(() => ctx.layout.panelInfo.subscribe(() => {
    if (ctx.layout.panelInfo.getSnapshot().activePanelId !== id && panel !== initialPanel) {
      publish(initialPanel)
    }
  }), 'YSS 主面板选择')
  yield ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay', id: 'yss-job-notice',
    inject: () => ({ openJob: openView }),
  }, JobNotice))
  yield ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main', key: id,
    inject: () => ({
      host: ctx, snapshot: () => panel, subscribe: (listener: () => void) => {
        observers.add(listener)
        return () => { observers.delete(listener) }
      },
      connect,
      dismissDraft: () => {
        if (panel.draft) publish({ target: panel.target })
      },
    }),
  }, Panel))
  for (const slot of ['conversation.session.header.utilities', 'conversation.hero.options']) {
    yield ctx.slots.inject(slot, () => ctx.slots.register({
      name: slot, id: 'yss-spec-draft-return', order: 50,
      inject: sessionId => ({ sessionId, host: ctx, onReturn: (specId?: string) => openView({ specId }) }),
    }, DraftReturn))
  }
  yield ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id, label: title, order: 12,
  }, Icon))
}
