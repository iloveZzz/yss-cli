import { useId, useRef, useState } from 'react'
import type { Link } from './native-draft.js'

interface Preview {
  authorization: string
  before: string
  after: string
  projectRoot: string
  specDigest: string
  checkout: { branch: string | null, head: string }
}

interface Run {
  id: string
  status: string
  sessionId?: string
}

class RequestFailure extends Error {
  constructor(message: string, readonly status: number) { super(message) }
}

async function send<T>(input: object, route = 'api/yss.workbench.edit'): Promise<T> {
  const response = await fetch(route, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
  })
  const data = await response.json()
  if (!response.ok) throw new RequestFailure(data.message, response.status)
  return data
}

export function SessionEdit({ link }: { link: Link }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const sending = useRef(false)
  const [path, setPath] = useState('')
  const [replacement, setReplacement] = useState('')
  const [preview, setPreview] = useState<Preview>()
  const [busy, setBusy] = useState(false)
  const [stopping, setStopping] = useState(false)
  const [message, setMessage] = useState('')
  const key = 'yss.workbench.pending-edit.' + link.sessionId
  const [runId, setRunId] = useState(() => localStorage.getItem(key))
  const edit = { sessionId: link.sessionId, specId: link.spec.id, specDigest: link.specDigest, checkoutDigest: link.checkoutDigest, path, replacement }

  function clearPending() {
    localStorage.removeItem(key)
    setRunId(null)
  }

  function showRun(run: Run, id: string) {
    if (run.id !== id || run.sessionId !== link.sessionId) throw new Error('回执的 DSH 会话或标识与本轮不匹配。')
    if (run.status === 'completed' || run.status === 'stopped' || run.status === 'notAccepted') {
      clearPending()
      setPreview(undefined)
      const statuses: Record<string, string> = {
        completed: '已完成。回执 ', stopped: '本轮已停止。轮次 ', notAccepted: '已核实未受理。可重新授权。轮次 ',
      }
      setMessage(statuses[run.status] + run.id)
    } else {
      setMessage('结果待核对。轮次 ' + run.id)
    }
  }

  async function stop() {
    if (!runId || stopping) return
    setStopping(true)
    try {
      await send({ sessionId: edit.sessionId, specId: edit.specId, specDigest: edit.specDigest,
        checkoutDigest: edit.checkoutDigest, requestId: runId, op: 'stop' }, 'api/yss.workbench.edit-control')
      if (localStorage.getItem(key) === runId) setMessage('已请求停止。请核对原轮的实际结果。')
    } catch (error) {
      if (localStorage.getItem(key) === runId) {
        setMessage(error instanceof Error ? error.message : '停止结果待核对。')
      }
    } finally {
      setStopping(false)
    }
  }

  async function perform(action: 'preview' | 'submit' | 'read') {
    if (sending.current) return
    sending.current = true
    setBusy(true)
    setMessage('')
    try {
      if (action === 'preview') {
        setPreview(await send<Preview>({ ...edit, op: 'editPreview' }))
      } else if (action === 'submit' && preview && !runId) {
        const pending = localStorage.getItem(key)
        if (pending) {
          setRunId(pending)
          return
        }
        const requestId = 'dsh-edit-' + globalThis.crypto.randomUUID()
        localStorage.setItem(key, requestId)
        setRunId(requestId)
        const result = await send<Run>({ ...edit, op: 'editApply', authorization: preview.authorization, requestId })
        showRun(result, requestId)
      } else if (action === 'read' && runId) {
        const params = new URLSearchParams({ op: 'runs', spec: link.spec.id, run: runId })
        const response = await fetch('api/yss.workbench?' + params)
        if (!response.ok) throw new Error('暂时无法查询回执。')
        const runs: { items: Run[] } = await response.json()
        const run = runs.items.find(item => item.id === runId)
        if (run) showRun(run, runId)
        else {
          const result = await send<Run>({ sessionId: edit.sessionId, specId: edit.specId, specDigest: edit.specDigest,
            checkoutDigest: edit.checkoutDigest, requestId: runId, op: 'resolve' }, 'api/yss.workbench.edit-control')
          showRun(result, runId)
        }
      }
    } catch (error) {
      if (error instanceof RequestFailure && error.status >= 400 && error.status < 500) {
        if (action === 'submit') clearPending()
        setPreview(undefined)
      }
      setMessage(error instanceof Error ? error.message : '暂时无法核实办理结果。')
    } finally {
      sending.current = false
      setBusy(false)
    }
  }

  return <>
    <button type="button" onClick={() => dialog.current?.showModal()}>核对本地编辑</button>
    <dialog ref={dialog} className="yss-session-edit" aria-labelledby={titleId}>
      <style>{sessionDialogStyles}</style>
      <h2 id={titleId}>核对本地编辑</h2>
      <p>{link.spec.title} · 本机验证</p>
      {!runId && <>
        <label>授权文件<input value={path} disabled={busy} onChange={event => { setPath(event.target.value); setPreview(undefined) }} placeholder="docs/example.md" /></label>
        <label>完整的新内容<textarea value={replacement} disabled={busy} onChange={event => { setReplacement(event.target.value); setPreview(undefined) }} /></label>
        <button type="button" disabled={busy || !path.trim()} onClick={() => void perform('preview')}>预览写入</button>
      </>}
      {preview && !runId && <section>
        <p>工程 <code>{preview.projectRoot}</code></p>
        <p>检出 {preview.checkout.branch ?? '分离 HEAD'} · <code>{preview.checkout.head}</code></p>
        <p>采用版本 <code>{preview.specDigest}</code></p>
        <div className="yss-edit-diff">
          <div><strong>写入前</strong><pre>{preview.before}</pre></div>
          <div><strong>写入后</strong><pre>{preview.after}</pre></div>
        </div>
        <button type="button" disabled={busy} onClick={() => void perform('submit')}>授权并写入此文件</button>
      </section>}
      {runId && <>
        <button type="button" disabled={busy || stopping} onClick={() => void perform('read')}>核对原轮回执</button>
        <button type="button" disabled={stopping} onClick={() => void stop()}>停止本轮</button>
      </>}
      {message && <p role="status">{message}</p>}
      <button type="button" onClick={() => dialog.current?.close()}>关闭</button>
    </dialog>
  </>
}

export const sessionDialogStyles = `
.yss-session-edit{width:min(680px,92vw);max-height:85vh;padding:20px;border:1px solid #c6c9cf;border-radius:10px;color:#25272b;background:#fff;font:14px/1.55 system-ui,sans-serif}
.yss-session-edit::backdrop{background:#16182175}
.yss-session-edit h2{margin:0;font-size:18px}
.yss-session-edit label{display:grid;gap:4px;margin:12px 0}
.yss-session-edit input,.yss-session-edit textarea,.yss-session-edit button{font:inherit;border:1px solid #c6c9cf;border-radius:6px;background:#fff;color:inherit;padding:6px 10px;min-height:34px}
.yss-session-edit textarea{min-height:100px;resize:vertical}
.yss-session-edit button{margin:4px 8px 4px 0}
.yss-session-edit section{margin:12px 0;overflow-wrap:anywhere}
.yss-session-edit .yss-edit-diff,.yss-session-edit .changes{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(210px,100%),1fr));gap:10px}
.yss-session-edit .execution{margin:10px 0;overflow-wrap:anywhere}
.yss-session-edit .execution small{display:block}
.yss-session-edit pre{white-space:pre-wrap;max-height:220px;overflow:auto;background:#f5f5f6;border-radius:6px;padding:8px}
`
