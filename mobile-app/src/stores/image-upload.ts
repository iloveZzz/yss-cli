import type { MobileHostTunnelClient } from '@yss/mobile-e2ee'
import { row, str, errorText, type Row } from './mobile-data'

const chunk = 32768
const path = '/api/mobile/self/uploads'
async function sha(value: string) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('')
}
export type Upload = { id: string; total: number; received: number; started?: boolean; problem?: string }
export async function discardUpload(client: MobileHostTunnelClient | undefined, upload: Upload) {
  await client?.request({ path: path + '/' + upload.id, method: 'DELETE' }).catch(() => {})
}
export async function uploadImages(
  client: MobileHostTunnelClient,
  conversationId: string,
  body: Row,
  upload: Upload,
  valid: () => boolean,
  persist: () => Promise<void>,
) {
  const { mobileImage, ...command } = body
  const { data, recipient } = row(mobileImage)
  if (
    !Array.isArray(data) ||
    !data.length ||
    data.length > 6 ||
    recipient !== command.assistantId ||
    !data.every((v) => typeof v === 'string' && v.startsWith('data:image/jpeg;base64,'))
  )
    throw Error('请核对图片和原助手。')
  const bytes = data.join('')
  if (bytes.length > 896 * 1024) throw Error('图片总量超过 896 KiB。')
  const digest = await sha(JSON.stringify(data))
  const manifest = {
    id: upload.id,
    conversationId,
    requestId: command.requestId,
    recipient,
    digest,
    command: await sha(JSON.stringify(command)),
    lengths: data.map((v) => v.length),
  }
  const endpoint = path + '/' + upload.id
  const guard = () => {
    if (!valid()) throw Error('上传中断，请连接原主机后继续。')
  }
  upload.total = Math.ceil(bytes.length / chunk)
  guard()
  const r = await client.request<Row>(
    upload.started ? { path: endpoint, method: 'GET' } : { path, method: 'POST', body: manifest },
  )
  guard()
  if (
    r.status !== 200 ||
    r.body.id !== upload.id ||
    r.body.requestId !== command.requestId ||
    r.body.digest !== digest ||
    !Array.isArray(r.body.received)
  ) {
    if (r.status === 404) upload.started = false
    throw Error(errorText(r.body, '暂存未确认，请核对原主机。'))
  }
  upload.started = true
  const received = new Set(r.body.received)
  upload.received = received.size
  await persist()
  for (let index = 0; index < upload.total; index++) {
    if (received.has(index)) continue
    const text = bytes.slice(index * chunk, (index + 1) * chunk),
      expected = await sha(text)
    guard()
    const ack = await client.request<Row>({
      method: 'POST',
      path: endpoint,
      body: { index, text, digest: expected },
      priority: 'background',
    })
    guard()
    if (
      ack.status !== 200 ||
      ack.body.id !== upload.id ||
      ack.body.index !== index ||
      str(ack.body.digest) !== expected
    )
      throw Error(errorText(ack.body, '分段未确认，请重新核对已收进度。'))
    upload.received++
  }
  return { ...command, mobileUpload: { id: upload.id, digest } }
}
