import MarkdownIt from 'markdown-it'
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { draftBlockReason, isLocalDraftId, specForDraft } from './draft-policy.js'
import { currentWorkspacePath, linkedDraft, openDraft, readCheckout, type Checkout, type DraftContext, type SpecSelection } from './native-draft.js'
import { SessionEdit, sessionDialogStyles } from './session-edit.js'
import { SessionReview } from './session-review.js'

export const inject = ['slots', 'sessions', 'workspaces', 'conversation', 'uiWorkspace', 'uiSession', 'layout']
export const name = 'yss-workbench-client'
const id = 'yss-workbench'
const title = 'YSS 工作台'

interface Context extends DraftContext {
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

interface Project { id: string, name: string, rootPath: string }
interface SpecBinding { spec: Spec, projectRoot: string }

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

const labels: Record<string, string> = { draft: '草稿', ready: '待确认', confirmed: '已采用', unmarked: '未标记' }
const markdown = new MarkdownIt({ html: false, linkify: false })
markdown.disable(['link', 'image', 'autolink', 'reference'])

function Source({ text }: { text: string }) {
  const preview = useMemo(() => markdown.render(text.replace(/<!--\s*yss-spec\b[\s\S]*?-->/g, '')), [text])
  return <div className="source" dangerouslySetInnerHTML={{ __html: preview }} />
}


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

function DraftPreview({ spec, host }: { spec: Spec, host: DraftContext }) {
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
        await openDraft(host, spec, preview, controller.signal)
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

function DraftReturn({ sessionId, host, onReturn, readBinding }: {
  sessionId: string, host: DraftContext, onReturn: (spec: Spec) => void, readBinding: () => SpecBinding | undefined,
}) {
  const managed = isLocalDraftId(sessionId)
  const capabilities = useWorkbench<{ localEdit: boolean, modelReview: boolean }>(managed ? 'op=capabilities' : undefined, 0)
  const workspacePath = useWorkspacePath(host)
  useEffect(() => {
    if (managed) host.conversation.blocks.set(sessionId, { reason: draftBlockReason })
  }, [host, managed, sessionId])
  if (!managed) {
    const binding = readBinding()
    if (!binding || !workspacePath || workspacePath === binding.projectRoot) return null
    return <>
      <button type="button" onClick={() => onReturn(binding.spec)}>返回关联 Spec</button>
      <CheckoutButton projectRoot={binding.projectRoot} workspacePath={workspacePath} />
    </>
  }
  const draft = linkedDraft(sessionId)
  if (!draft) return <span>{draftBlockReason}</span>
  const current = specForDraft(sessionId) === draft.spec.id && draft.specDigest !== undefined
  return <>
    <button type="button" title={draftBlockReason} onClick={() => onReturn(draft.spec)}>返回关联 Spec</button>
    <CheckoutButton projectRoot={draft.projectRoot} workspacePath={workspacePath} specDigest={draft.specDigest} />
    {current && <SessionReceipts key={sessionId} specId={draft.spec.id} sessionId={sessionId} />}
    {current && capabilities.value?.localEdit && <SessionEdit key={'edit-' + sessionId} link={draft} />}
    {current && capabilities.value?.modelReview && <SessionReview key={'review-' + sessionId} link={draft} />}
  </>
}

function Panel({ host, initialSelection, rememberBinding }: {
  host: DraftContext, initialSelection: () => Spec | undefined, rememberBinding: (binding?: SpecBinding) => void,
}) {
  const [spec, select] = useState<Spec | undefined>(initialSelection)
  const [projectsOpen, setProjectsOpen] = useState(false)
  const [projectId, setProjectId] = useState<string>()
  const [query, setQuery] = useState('')
  const [term, setTerm] = useState('')
  const [refresh, update] = useState(0)
  const workspacePath = useWorkspacePath(host)
  const projects = useWorkbench<{ total: number, items: Project[] }>(projectsOpen ? 'op=projects' : undefined, refresh)
  const project = projects.value?.items.find(item => item.id === projectId)
  const projectsIndex = !spec && projectsOpen && !projectId
  const listQuery = new URLSearchParams({ op: 'list', q: term })
  if (projectId) listQuery.set('project', projectId)
  const list = useWorkbench<{ total: number, items: Spec[] }>(
    spec || projectsIndex ? undefined : listQuery.toString(), refresh,
  )
  const detail = useWorkbench<Detail>(
    spec ? new URLSearchParams({ op: 'detail', spec: spec.id }).toString() : undefined, refresh,
  )
  useEffect(() => {
    if (spec && detail.value?.id === spec.id) rememberBinding({ spec, projectRoot: detail.value.projectRoot })
  }, [detail.value, rememberBinding, spec])
  const source = useWorkbench<{ text: string }>(
    detail.value?.sourceHealth === 'available' && spec?.id === detail.value.id
      ? new URLSearchParams({ op: 'source', spec: detail.value.id }).toString()
      : undefined, refresh,
  )
  const runs = useWorkbench<RunList>(
    spec ? new URLSearchParams({ op: 'runs', spec: spec.id }).toString() : undefined, refresh,
  )
  const result = spec ? detail : projectsIndex ? projects : list
  function openProjects(id?: string) {
    select(undefined)
    rememberBinding()
    setProjectsOpen(true)
    setProjectId(id)
    setTerm('')
    setQuery('')
  }
  return <div className="yss-pane">
    <style>{styles}</style>
    <header>
      <div>
        <nav aria-label="规格位置">{spec
          ? <button className="text-button" type="button" onClick={() => { select(undefined); rememberBinding() }}>工作台 / 规格管理</button>
          : '本机 Spec 工作台'}</nav>
        <h1>{spec?.title ?? (projectsIndex ? '工程' : project?.name ?? title)}</h1>
      </div>
      <div>
        {projectsOpen && <button type="button" onClick={() => { setProjectsOpen(false); setProjectId(undefined); select(undefined); rememberBinding() }}>全部规格</button>}
        <button type="button" onClick={() => openProjects()}>工程</button>
        <button type="button" onClick={() => update(refresh + 1)}>刷新</button>
      </div>
    </header>
    <p className="connection" role="status">
      插件已启用 · {result.message ? '未连接本机工作台' : result.value ? '本机已连接' : '正在连接本机工作台'} · 仅查阅
    </p>
    {result.message && <p className="surface" role="alert">{result.message}</p>}
    <RecoveryPanel refresh={refresh} />
    {projectsIndex && projects.value && <section className="surface">
      <p>当前 DSH 工作区 <code>{workspacePath ?? '尚未选择工作区'}</code></p>
      {projects.value.items.length === 0 ? <p>还没有已启用的登记工程。</p> : <ul>
        {projects.value.items.map(item => <li key={item.id}>
          <button className="text-button" type="button" onClick={() => openProjects(item.id)}>{item.name}</button>
          <small><code>{item.rootPath}</code></small>
        </li>)}
      </ul>}
    </section>}
    {!spec && !projectsIndex && <>
      {project && <section className="surface"><CheckoutContext projectRoot={project.rootPath} workspacePath={workspacePath} /></section>}
      <form onSubmit={event => { event.preventDefault(); setTerm(query.trim()) }}>
        <label htmlFor="yss-query">查找规格</label>
        <input id="yss-query" maxLength={120} value={query} onChange={event => setQuery(event.target.value)} />
        <button type="submit">搜索</button>
      </form>
      {list.value && <section className="surface">
        <h2>Spec 推进</h2>
        {list.value.items.length === 0 ? <p>当前没有符合条件的规格。</p> : <div className="table-wrap">
          <table><thead><tr><th scope="col">Spec / 工程</th><th scope="col">状态</th><th scope="col">下一步</th></tr></thead>
            <tbody>{list.value.items.map(item => <tr key={item.id}>
              <td><button className="text-button" type="button" onClick={() => select(item)}>{item.title}</button><small>{item.projectName}</small></td>
              <td>{labels[item.status ?? ''] ?? '待核对'}</td><td>{item.nextAction || '—'}</td>
            </tr>)}</tbody>
          </table>
        </div>}
        {list.value.total > list.value.items.length && <p>共 {list.value.total} 项，显示最近 {list.value.items.length} 项。搜索可缩小范围。</p>}
      </section>}
    </>}
    {spec && detail.value && <section className="surface">
      <h2>规格</h2>
      <dl>
        <dt>状态</dt><dd>{labels[detail.value.status] ?? '待核对'}</dd>
        <dt>所属工程</dt><dd>{spec.projectName}</dd>
        <dt>规格路径</dt><dd><code>{detail.value.sourcePath}</code></dd>
        <dt>采用版本</dt><dd><code>{detail.value.adoptedDigest ?? '尚未采用'}</code></dd>
        {detail.value.currentDigest && detail.value.currentDigest !== detail.value.adoptedDigest &&
          <><dt>当前材料</dt><dd><code>{detail.value.currentDigest}</code></dd></>}
        <dt>下一步</dt><dd>{detail.value.nextAction || '—'}</dd>
        {detail.value.blocker && <><dt>阻塞</dt><dd>{detail.value.blocker}</dd></>}
      </dl>
      <CheckoutContext projectRoot={detail.value.projectRoot} workspacePath={workspacePath} />
      {detail.value.projectId && <button type="button" onClick={() => openProjects(detail.value?.projectId)}>打开登记工程</button>}
      {detail.value.sourceMessage && <p>{detail.value.sourceMessage}</p>}
      {detail.value.scope && <p>{detail.value.scope}</p>}
      {detail.value.sourceHealth === 'available' && detail.value.adoptedDigest === detail.value.currentDigest
        && detail.value.adoptedDigest && <DraftPreview key={spec.id} spec={spec} host={host} />}
    </section>}
    {spec && detail.value?.sourceHealth === 'available' && <section className="surface">
      <h2>规格正文</h2>
      {source.message ? <p role="alert">正文无法读取。请核对试点包的 YSS 本机组件。</p>
        : source.value ? <Source text={source.value.text} /> : <p role="status">正在读取正文</p>}
    </section>}
    {spec && detail.value && <section className="surface">
      <h2>执行记录</h2>
      <ExecutionList runs={runs} />
    </section>}
    <p className="scope">在 DSH 查阅规格和回执。指定文本文件可从独立 CLI 办理。</p>
  </div>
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

export function* apply(ctx: Context) {
  let destination: Spec | undefined
  let binding: SpecBinding | undefined
  const rememberBinding = (value?: SpecBinding) => { binding = value }
  const readBinding = () => binding
  const onReturn = (spec: Spec) => {
    destination = spec
    ctx.layout.selectPanel(id)
  }
  yield ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main', key: id,
    inject: () => ({
      host: ctx,
      rememberBinding,
      initialSelection: () => {
        const selected = destination
        destination = undefined
        return selected
      },
    }),
  }, Panel))
  for (const slot of ['conversation.session.header.actions', 'conversation.hero.options']) {
    yield ctx.slots.inject(slot, () => ctx.slots.register({
      name: slot, id: 'yss-spec-draft-return', order: 50,
      inject: sessionId => ({ sessionId, host: ctx, onReturn, readBinding }),
    }, DraftReturn))
  }
  yield ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id, label: title, order: 12,
  }, Icon))
}
