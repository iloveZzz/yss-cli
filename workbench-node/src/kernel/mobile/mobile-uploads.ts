import { z } from 'zod'
import { WorkbenchError } from '../../protocol.js'
import { digest } from './mobile-private.js'

const chunk = 32768
const id = z.string().regex(/^[a-f0-9]{32}$/)
const hash = z.string().regex(/^[a-f0-9]{64}$/)
const manifest = z.strictObject({
  id,
  conversationId: id,
  requestId: id,
  recipient: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/),
  digest: hash,
  command: hash,
  lengths: z
    .array(
      z
        .number()
        .int()
        .positive()
        .max(896 * 1024),
    )
    .min(1)
    .max(6),
})
const part = z.strictObject({
  index: z.number().int().nonnegative(),
  text: z
    .string()
    .min(1)
    .max(chunk)
    .regex(/^[A-Za-z0-9+/:;,=]+$/),
  digest: hash,
})
type Transfer = {
  device: string
  info: z.infer<typeof manifest>
  parts: Map<number, string>
  size: number
  expires: number
}
function reject(message = '图片暂存信息不匹配，请核对原稿。'): never {
  throw new WorkbenchError('INVALID_INPUT', message, 422)
}

// Nothing here is an accepted job. Restart deliberately invalidates all partial transfers.
export class MobileUploads {
  private transfers = new Map<string, Transfer>()
  private sweep?: NodeJS.Timeout
  private prune() {
    for (const [key, t] of this.transfers) if (t.expires <= Date.now()) this.transfers.delete(key)
    if (!this.transfers.size && this.sweep) {
      clearInterval(this.sweep)
      this.sweep = undefined
    }
  }
  revoke(device: string) {
    for (const [key, t] of this.transfers) if (t.device === device) this.transfers.delete(key)
    this.prune()
  }
  private get(device: string, key: string) {
    this.prune()
    const t = this.transfers.get(key)
    if (!t || t.device !== device)
      throw new WorkbenchError('NOT_FOUND', '图片暂存已失效，原稿仍在本机。', 404)
    return t
  }
  start(device: string, input: unknown, allowed: (conversation: string, recipient: string) => boolean) {
    this.prune()
    const value = manifest.safeParse(input)
    if (!value.success) reject()
    const info = value.data
    const size = info.lengths.reduce((s, v) => s + v, 0)
    if (size > 896 * 1024 || !allowed(info.conversationId, info.recipient)) reject()
    const transfers = [...this.transfers.values()].filter((t) => t.device === device)
    if (this.transfers.has(info.id)) {
      const t = this.get(device, info.id)
      if (JSON.stringify(t.info) !== JSON.stringify(info)) reject()
    } else {
      if (transfers.length >= 3 || transfers.some((t) => t.info.requestId === info.requestId))
        reject('已有在途上传，请先核对或取消。')
      this.transfers.set(info.id, { info, size, device, parts: new Map(), expires: Date.now() + 15 * 60000 })
      this.sweep ??= setInterval(() => this.prune(), 15000).unref()
    }
    return this.status(device, info.id)
  }
  status(device: string, key: string) {
    const t = this.get(device, key)
    return {
      id: key,
      requestId: t.info.requestId,
      digest: t.info.digest,
      received: [...t.parts.keys()],
      expires: t.expires,
    }
  }
  put(device: string, key: string, input: unknown) {
    const t = this.get(device, key)
    const value = part.safeParse(input)
    if (!value.success) reject()
    const { index, text, digest: expected } = value.data
    if (
      text.length !== Math.min(chunk, t.size - index * chunk) ||
      digest(text) !== expected ||
      (t.parts.has(index) && t.parts.get(index) !== text)
    )
      reject()
    t.parts.set(index, text)
    return { id: key, index, digest: expected }
  }
  cancel(device: string, key: string) {
    this.get(device, key)
    this.transfers.delete(key)
    return { ok: true }
  }
  resolve(
    device: string,
    conversation: string,
    body: Record<string, unknown>,
    accepted?: Record<string, unknown>,
  ) {
    const { mobileUpload, ...command } = body
    const ref = z.strictObject({ id, digest: hash }).safeParse(mobileUpload)
    if (!ref.success || 'mobileImage' in body || !id.safeParse(command.requestId).success) reject()
    if (accepted) {
      const bot = accepted.bot as Record<string, unknown>
      if (
        bot.submittedByDeviceId !== device ||
        bot.mobileImageDigest !== ref.data.digest ||
        bot.assistantId !== command.assistantId ||
        bot.conversationId !== conversation ||
        bot.mobileCommandDigest !== digest(JSON.stringify(command))
      )
        reject()
      return { accepted }
    }
    const t = this.get(device, ref.data.id)
    const info = t.info
    if (
      info.conversationId !== conversation ||
      info.requestId !== command.requestId ||
      info.recipient !== command.assistantId ||
      info.digest !== ref.data.digest ||
      digest(JSON.stringify(command)) !== info.command ||
      t.parts.size !== Math.ceil(t.size / chunk)
    )
      reject()
    const source = Array.from({ length: t.parts.size }, (_, i) => t.parts.get(i)).join('')
    let offset = 0
    const data = info.lengths.map((n) => source.slice(offset, (offset += n)))
    if (digest(JSON.stringify(data)) !== info.digest) reject('图片完整性校验失败，未提交。')
    this.transfers.delete(info.id)
    return { body: { ...command, mobileImage: { recipient: info.recipient, data } } }
  }
}
