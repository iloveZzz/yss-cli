import { z } from 'zod'
import { opaqueId, sha256, WorkbenchError } from '../../protocol.js'
import type { PersonalMark } from '../../kernel/mobile/mobile-private.js'
import type { BotsRoutesContext } from './context.js'
import { redactPaths } from './routes/bot-projection.js'

const selection = z.strictObject({
  conversationId: opaqueId,
  jobId: opaqueId,
  matterId: opaqueId.or(z.literal('')),
  projectId: z.string().max(128),
  version: z.string().min(1).max(100),
  position: z.string().regex(/^\d{1,7}:[a-z]+:\d{1,5}:[a-f0-9]{64}$/),
})
const mark = selection.extend({ id: opaqueId, note: z.string().max(1200) })
const stale = () => new WorkbenchError('CONFLICT', '原版证据不可用或已更新，请回到原轮重新选择。', 409)
const rows = (items: unknown) => (Array.isArray(items) ? (items as Record<string, unknown>[]) : [])
export function visibleResult(ctx: BotsRoutesContext, id: string, job: string, offset: number) {
  const reply = ctx.bots.mobileResult(id, job, offset)
  if (offset) return redactPaths(reply)
  const evidence = ctx.botRounds.evidence(id, job)
  let size = 0
  const files = rows(evidence.files).map((f) => {
    const path = String(f.path ?? '')
    if (
      !path ||
      /^(?:\/|[a-z]:)|(?:^|[\\/])(?:\.\.|\.git|\.env[^\\/]*|\.ssh|\.npmrc|\.gnupg)(?:[\\/]|$)|\.(?:key|pem|p12|pfx)$/i.test(
        path,
      )
    )
      return { path: '受保护文件', restricted: true }
    size += String(f.before ?? '').length + String(f.after ?? '').length
    return size > 100000 ? { path, truncated: true } : f
  })
  return redactPaths({
    ...reply,
    evidence: {
      captured: evidence.captured,
      changeCount: evidence.changeCount,
      writeFailures: evidence.writeFailures,
      files,
      delivery: evidence.delivery,
    },
  })
}

export function mobileSelections(ctx: BotsRoutesContext, id: string, job: string, offset: number) {
  const result = visibleResult(ctx, id, job, offset)
  const options: { label: string; text: string; position: string }[] = []
  function add(kind: string, index: number, label: string, value: unknown, source: unknown = value) {
    if (
      typeof value !== 'string' ||
      !value.trim() ||
      value.includes('[本机路径]') ||
      value.includes('〔交互内容请在桌面原话题打开〕')
    )
      return
    options.push({
      label,
      text: value.trim().slice(0, 480),
      position: [offset, kind, index, sha256(JSON.stringify(source))].join(':'),
    })
  }
  if (!offset) {
    const evidence = ('evidence' in result ? result.evidence : {}) as Record<string, unknown>
    rows(evidence.files).forEach((f, i) => {
      if (!f.restricted && !f.truncated) add('file', i, '文件变更', f.path, f)
    })
    rows(evidence.delivery).forEach((e, i) => add('delivery', i, String(e.label || '验证'), e.detail, e))
    result.previews.forEach((p, i) => {
      if (p.status === 'ready') add('preview', i, '静态摘要', p.summary || p.text, p)
    })
    const matter = ctx.botMatters.service.list(id).find((m) => m.rounds.some((r) => r.jobId === job))
    matter?.evidence.forEach((e, i) => {
      if (e.jobId !== job || e.stale || e.unavailable?.length) return
      const text = redactPaths([e.expected, e.actual, e.uncovered].filter(Boolean).join(' · '))
      add('test', i, e.passed ? '验证通过' : '测试失败', text, [matter.id, e.id, e.at, text])
    })
  }
  const paragraphs = result.text.split(/\n\s*\n/).filter(Boolean)
  paragraphs.slice(0, 100).forEach((p, i) => add('paragraph', i, '段落 ' + (i + 1), p))
  return { ...result, options: options.slice(0, 200) }
}
function locate(ctx: BotsRoutesContext, s: z.infer<typeof selection>) {
  const view = ctx.bots.conversation(s.conversationId)
  const job = view.rounds.find((r) => r.id === s.jobId)
  if (
    !job ||
    view.conversation.delegationIsolated ||
    String(job.updatedAt) !== s.version ||
    ((job.bot as Record<string, unknown>).matterId ?? '') !== s.matterId ||
    ((view.conversation.checkout as Record<string, unknown>)?.projectId ?? '') !== s.projectId
  )
    throw stale()
  const offset = Number(s.position.split(':')[0])
  if (offset % 32768 !== 0 || offset >= 2 * 1024 * 1024) throw stale()
  const r = mobileSelections(ctx, s.conversationId, s.jobId, offset)
  const option = r.options.find((o) => o.position === s.position)
  if (!option || String(r.version) !== s.version) throw stale()
  return {
    ...option,
    archived: view.conversation.archived,
    title: String(view.conversation.title || '原话题'),
  }
}
export function quote(ctx: BotsRoutesContext, input: unknown) {
  const option = locate(ctx, selection.parse(input))
  if (option.archived) throw new WorkbenchError('CONFLICT', '原话题已归档，不能追加草稿。', 409)
  return option
}
export function saveMark(ctx: BotsRoutesContext, device: string, input: unknown) {
  const data = mark.parse(input)
  const list = ctx.mobileControl.privateFor(device).marks ?? []
  const existing = list.find((m) => m.id === data.id)
  if (existing) {
    if ((Object.keys(data) as (keyof typeof data)[]).some((k) => existing[k] !== data[k])) throw stale()
    return existing
  }
  locate(ctx, data)
  if (list.length >= 250) throw new WorkbenchError('INVALID_INPUT', '请先在原 Mac 整理个人续办。', 400)
  const entry = { ...data, createdAt: new Date().toISOString() }
  ctx.mobileControl.updatePrivate(device, { marks: [entry, ...list] })
  return entry
}
export function desktopMarks(ctx: BotsRoutesContext) {
  return ctx.mobileControl
    .listActiveDevices()
    .flatMap((d) =>
      (ctx.mobileControl.privateFor(d.deviceId).marks ?? []).map((m) => ({
        ...m,
        deviceId: d.deviceId,
        deviceName: d.deviceName,
      })),
    )
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}
export function desktopMark(ctx: BotsRoutesContext, input: unknown) {
  const { deviceId, id, action } = z
    .strictObject({ deviceId: opaqueId, id: opaqueId, action: z.enum(['locate', 'opened', 'checked']) })
    .parse(input)
  const marks = ctx.mobileControl.privateFor(deviceId).marks ?? []
  const m = marks.find((item) => item.id === id)
  if (!m) throw stale()
  const option = locate(ctx, m)
  if (action !== 'locate') {
    if (action === 'checked' && !m.openedAt) throw stale()
    if (action === 'opened') m.openedAt ??= new Date().toISOString()
    else m.checkedAt ??= new Date().toISOString()
    ctx.mobileControl.updatePrivate(deviceId, { marks })
  }
  return { ...m, ...option }
}
