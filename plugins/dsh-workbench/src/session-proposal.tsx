import { useId, useRef, useState, useSyncExternalStore } from 'react'
import { pendingProposal, setPendingProposal, subscribeDraftLinks, type Link } from './native-draft.js'
import { sessionDialogStyles } from './session-dialog-styles.js'

interface Target { path: string, before: string, baseline: string }
interface Preview {
  patches?: {path:string,before:string,after:string}[]
  authorization: string, authorizedPath: string, before: string, after: string,
  specDigest: string, checkout: { branch: string | null, head: string },
}
interface Round {
  id: string, sessionId: string, status: string,
  files?: Array<{ path: string, status: string }>,
  recovery?: { checkoutDigest: string, specDigest: string },
}

export function SessionProposal({ link }: { link: Link }) {
  const title = useId()
  const dialog = useRef<HTMLDialogElement>(null)
  const working = useRef(false)
  const active = useSyncExternalStore(subscribeDraftLinks, () => pendingProposal(link.sessionId))
  const [path, setPath] = useState('')
  const [instruction, setInstruction] = useState('')
  const [target, setTarget] = useState<(Target & { id: string })>()
  const [round, setRound] = useState<Round>()
  const [diff, setDiff] = useState<Preview>()
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')

  async function request<T>(requestId: string, action: string, body?: object): Promise<T> {
    const response = await fetch('api/yss.workbench.proposal', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        specId: link.spec.id, workspaceId: link.workspaceId, environmentId: link.environmentId, sessionId: link.sessionId, requestId,
        specDigest: link.specDigest, checkoutDigest: link.checkoutDigest, action, ...body,
      }),
    })
    const value = await response.json()
    if (!response.ok) throw new Error(value.message ?? '无法核对本轮建议。')
    return value
  }

  function readResult(value: Round, id: string) {
    if (value.id !== id || value.sessionId !== link.sessionId) throw new Error('结果与原生会话或轮次不匹配。')
    setRound(value)
    if (value.status !== 'proposed') setDiff(undefined)
    if (['completed', 'stopped', 'failed', 'canceled'].includes(value.status)) {
      if (pendingProposal(link.sessionId) === id) setPendingProposal(link.sessionId, null)
      setTarget(undefined)
    }
  }

  async function act(action: 'target' | 'start' | 'status' | 'preview' | 'cancel' | 'apply' | 'resume') {
    if (working.current) return
    working.current = true
    setBusy(true)
    setNotice('')
    try {
      if (action === 'target') {
        setRound(undefined)
        setDiff(undefined)
        const id = 'dsh-edit-' + globalThis.crypto.randomUUID()
        const selected = await request<Target>(id, action, { path })
        setTarget({ ...selected, id })
      } else if (action === 'start' && target) {
        const id = pendingProposal(link.sessionId) || target.id
        setPendingProposal(link.sessionId, id)
        setRound(undefined)
        if (id !== target.id) {
          readResult(await request<Round>(id, 'status'), id)
          return
        }
        readResult(await request<Round>(id, action, { path: target.path, baseline: target.baseline, instruction }), id)
      } else if (active && action === 'resume' && round?.status === 'applying' && round.recovery) {
        const authorized = await request<Preview>(active, 'preview')
        readResult(await request<Round>(active, 'apply', { authorization: authorized.authorization }), active)
      } else if (active && action === 'preview') {
        setDiff(await request<Preview>(active, action))
      } else if (active && action === 'apply' && diff) {
        // On a lost response, recover the original authorized group by checking its status.
        setDiff(undefined)
        setRound(undefined)
        readResult(await request<Round>(active, action, { authorization: diff.authorization }), active)
      } else if (active && (action === 'status' || action === 'cancel')) {
        readResult(await request<Round>(active, action), active)
      }
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '请重新核对原轮状态。')
    } finally {
      working.current = false
      setBusy(false)
    }
  }

  const labels: Record<string, string> = {
    generating: '模型请求已受理，等待建议',
    applying: '部分写入已受理，核对原操作后继续',
    proposed: '修改建议已生成，等待确认写入',
    canceled: '本轮已取消，文件保持原样',
    completed: '已完成。回执',
    failed: '本轮没有可核对的修改建议',
    stopped: '本轮已停止',
    recoveryRequired: '写入结果待核对',
  }

  return <>
    <button type="button" onClick={() => {
      dialog.current?.showModal()
      if (active) void act('status')
    }}>{active ? '核对原轮建议' : '准备修改建议'}</button>
    <dialog ref={dialog} className="yss-session-edit" aria-labelledby={title}>
      <style>{sessionDialogStyles}</style>
      <h2 id={title}>DSH 修改建议</h2>
      <p className="yss-session-caption">模型仅生成建议。核对差异并确认后，由 YSS 写入。</p>
      <p>{link.spec.title}</p>
      {!active && <>
        <label>本轮文件，每行一份，可加 #L10-L50 限定行号<textarea value={path} disabled={busy} onChange={event => {
          setPath(event.target.value)
          setTarget(undefined)
        }} placeholder="docs/example.md" /></label>
        <label>本轮指令<textarea value={instruction} disabled={busy} onChange={event => {
          setInstruction(event.target.value)
          setTarget(undefined)
        }} /></label>
        {target ? <section>
          <p>发送给当前模型的材料</p>
          <p>工程 <code>{link.projectRoot}</code> · 采用版本 <code>{link.specDigest}</code></p>
          <p>本轮指令</p><pre>{instruction}</pre>
          <p>文件 <code>{target.path}</code></p><pre>{target.before}</pre>
          <p>请求不附带 DSH 会话日志。DeepSeek 接口可能同时收到 DSH 已启用插件的名称和版本。</p>
          <button type="button" className="yss-confirm" disabled={busy} onClick={() => void act('start')}>发送生成建议</button>
          <button type="button" disabled={busy} onClick={() => setTarget(undefined)}>取消发送</button>
        </section> : <button type="button" disabled={busy || !path.trim() || !instruction.trim()}
          onClick={() => void act('target')}>核对发送范围</button>}
      </>}
      {active && <>
        <button type="button" disabled={busy} onClick={() => void act('status')}>核对原轮状态</button>
        {round?.status === 'applying' && <>
          {round.files?.map(file => <p key={file.path}>{file.path} · {file.status === 'completed' ? '已写入' :
            file.status === 'pending' ? '待写入' : '待核对'}</p>)}
          {round.recovery ? <button type="button" disabled={busy} onClick={() => void act('resume')}>继续已确认的写入</button>
            : <p>工程或采用范围已变化，请核对原回执。</p>}
        </>}
        {round?.status === 'proposed' && !diff && <button type="button" disabled={busy} onClick={() => void act('preview')}>核对建议差异</button>}
        {(round?.status === 'generating' || round?.status === 'proposed') &&
          <button type="button" disabled={busy} onClick={() => void act('cancel')}>取消本轮</button>}
      </>}
      {active && diff && <section>
        <p>授权文件 <code>{diff.authorizedPath}</code></p>
        <p>检出 {diff.checkout.branch ?? '分离 HEAD'} · <code>{diff.checkout.head}</code></p>
        <p>采用版本 <code>{diff.specDigest}</code></p>
        {(diff.patches ?? [{path:diff.authorizedPath,before:diff.before,after:diff.after}]).map((item,i)=><div key={i}>
        <code>{item.path}</code>
        <div className="yss-edit-diff">
          <div><strong>写入前</strong><pre>{item.before}</pre></div>
          <div><strong>写入后</strong><pre>{item.after}</pre></div>
        </div></div>)}
        <button type="button" className="yss-confirm" disabled={busy} onClick={() => void act('apply')}>确认并写入整组差异</button>
      </section>}
      {round && <p role="status">{labels[round.status] ?? round.status} · <code>{round.id}</code></p>}
      {notice && <p role="alert">{notice}</p>}
      <button type="button" onClick={() => dialog.current?.close()}>关闭</button>
    </dialog>
  </>
}
