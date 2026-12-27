import { useId, useRef, useState } from 'react'
import { readCheckout, type Checkout, type Link } from './native-draft.js'
import { sessionDialogStyles } from './session-dialog-styles.js'

interface Material { name: string, text: string, size: number }

export function SessionReview({ link }: { link: Link }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const operation = useRef(false)
  const [instruction, setInstruction] = useState('')
  const [files, setFiles] = useState<Material[]>([])
  const [checkout, setCheckout] = useState<Checkout>()
  const [busy, setBusy] = useState(false)
  const [submitted, setSubmitted] = useState(false)
  const [accepted, setAccepted] = useState(false)
  const [notice, setNotice] = useState('')

  function resetReview() {
    setInstruction('')
    setFiles([])
    setCheckout(undefined)
    setSubmitted(false)
    setAccepted(false)
    setNotice('')
  }

  async function select(file: File) {
    if (operation.current || submitted) return
    if (!/\.(md|txt)$/i.test(file.name) || files.length >= 4
      || file.size + files.reduce((total, item) => total + item.size, 0) > 16 * 1024) {
      setNotice('本轮最多选入四份文本附件，共 16 KiB。')
      return
    }
    operation.current = true
    setBusy(true)
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
      if (text.includes('\0')) throw new Error('内容无法读取')
      setFiles(current => [...current, { name: file.name, text, size: file.size }])
      setCheckout(undefined)
      setNotice('')
    } catch {
      setNotice('该文件无法作为 UTF-8 文本读取。')
    } finally {
      operation.current = false
      setBusy(false)
    }
  }

  async function verify(send: boolean) {
    if (operation.current || submitted) return
    operation.current = true
    setBusy(true)
    setNotice('')
    try {
      if (!send) {
        const current = await readCheckout(link.spec.id, AbortSignal.timeout(20_000))
        if (current.checkoutDigest !== link.checkoutDigest || current.specDigest !== link.specDigest) {
          throw new Error('本机检出或规格版本已变化，请返回 Spec 重新核对。')
        }
        setCheckout(current)
      } else if (checkout) {
        setSubmitted(true)
        const response = await fetch('api/yss.workbench.review', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            workspaceId: link.workspaceId, environmentId: link.environmentId, sessionId: link.sessionId, specId: link.spec.id, specDigest: checkout.specDigest, checkoutDigest: checkout.checkoutDigest,
            instruction, materials: files.map(({ name, text }) => ({ name, text })),
          }),
        })
        const result = await response.json()
        if (!response.ok) {
          if (response.status < 500) setSubmitted(false)
          throw new Error(result.message)
        }
        if (result.accepted !== true) throw new Error('请核对原生会话的受理结果。')
        setAccepted(true)
        setNotice('原生会话已受理。请在此会话查阅模型答复，正常结束后可查看零写入回执。')
      }
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '请核对原生会话的办理结果。')
    } finally {
      operation.current = false
      setBusy(false)
    }
  }

  return <>
    <button type="button" onClick={() => dialog.current?.showModal()}>准备只读核对</button>
    <dialog ref={dialog} className="yss-session-edit" aria-labelledby={titleId}>
      <style>{sessionDialogStyles}</style>
      <h2 id={titleId}>只读核对</h2>
      <p>{link.spec.title} · DSH 原生会话</p>
      <label>本轮指令<textarea disabled={busy || submitted} value={instruction} onChange={event => {
        setInstruction(event.target.value)
        setCheckout(undefined)
      }} /></label>
      <label>选入文本附件<input type="file" accept=".md,.txt" disabled={busy || submitted} onChange={event => {
        const file = event.target.files?.[0]
        event.target.value = ''
        if (file) void select(file)
      }} /></label>
      {files.length > 0 && <ul>{files.map((file, index) => <li key={index}>
        <details><summary>{file.name}</summary><pre>{file.text}</pre></details>
        <button type="button" disabled={busy || submitted} aria-label={'移除附件 ' + file.name} onClick={() => {
          setFiles(current => current.filter((_, item) => item !== index))
          setCheckout(undefined)
        }}>移除</button>
      </li>)}</ul>}
      {checkout && <section>
        <p>工程 <code>{checkout.projectRoot}</code></p>
        <p>检出 {checkout.checkout.branch ?? '分离 HEAD'} · <code>{checkout.checkout.head}</code></p>
        <p>{checkout.referenceOnly ? '稿本快照' : '采用版本'} <code>{checkout.specDigest}</code></p>
        <p>向当前模型发送本轮指令及选入文本。模型本轮无法调用工具，且请求不附带 DSH 会话日志。</p>
        <p>DeepSeek 接口可能同时收到 DSH 已启用插件的名称和版本。</p>
      </section>}
      {!submitted && <button type="button" className="yss-confirm" disabled={busy || !instruction.trim()} onClick={() => void verify(Boolean(checkout))}>
        {checkout ? '发送只读核对' : '核对发送范围'}
      </button>}
      {notice && <p role="status">{notice}</p>}
      {accepted && <button type="button" onClick={resetReview}>准备下一轮</button>}
      {!submitted && <button type="button" disabled={busy} onClick={() => {
        resetReview()
        dialog.current?.close()
      }}>取消本轮</button>}
      <button type="button" onClick={() => dialog.current?.close()}>关闭</button>
    </dialog>
  </>
}
