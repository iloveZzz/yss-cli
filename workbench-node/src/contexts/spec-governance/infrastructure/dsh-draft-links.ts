import { z } from 'zod'
import { digest, opaqueId, WorkbenchError } from '../../../protocol.js'
import { dshSessionCheckout, validDshSessionId } from './spec-edit.js'
import type { Workbench } from './workbench.js'

const draftLinkKind = 'dshDraftLink'
const conflict = (message: string) => new WorkbenchError('CONFLICT', message, 409)

const draftLinkInput = z.object({
  workspaceId: z.string().min(1).max(250).optional(),
  environmentId: z.string().min(1).max(250).optional(),
  specId: opaqueId,
  specDigest: digest,
  checkoutDigest: digest,
  sessionId: z.string().min(1).max(250).nullable().optional(),
}).strict()

export function dshDraftLinks(workbench: Workbench, input: unknown) {
  const parsed = draftLinkInput.parse(input)
  if (!!parsed.workspaceId !== !!parsed.environmentId)
    throw new WorkbenchError('INVALID_INPUT', '请同时核对 DSH 工作区和环境。')
  const binding = parsed.workspaceId ? { workspaceId: parsed.workspaceId, environmentId: parsed.environmentId } : {}
  const matches = (saved: Record<string, unknown>) => !saved.workspaceId ||
    saved.workspaceId === parsed.workspaceId && saved.environmentId === parsed.environmentId
  const current = dshSessionCheckout(workbench, parsed.specId)
  if (current.specDigest !== parsed.specDigest || current.checkoutDigest !== parsed.checkoutDigest) {
    throw conflict('Spec 版本或检出已变化，请重新核对原生草稿。')
  }
  const store = workbench.store
  if (parsed.sessionId) {
    if (!validDshSessionId(parsed.sessionId, parsed.specId)) {
      throw new WorkbenchError('INVALID_INPUT', 'DSH 原生草稿会话与 Spec 不匹配。')
    }
    const existing = store.extensionById(draftLinkKind, parsed.sessionId)
    if (existing) {
      if (existing.specId !== parsed.specId || existing.specDigest !== parsed.specDigest
        || existing.checkoutDigest !== parsed.checkoutDigest || existing.sessionId !== parsed.sessionId || !matches(existing)) {
        throw conflict('该原生草稿已关联其他检出。')
      }
      if (!existing.workspaceId && parsed.workspaceId)
        store.saveExtension(draftLinkKind, parsed.sessionId, { ...existing, ...binding })
    } else {
      store.saveExtension(draftLinkKind, parsed.sessionId, {
        ...binding,
        specId: parsed.specId,
        specDigest: parsed.specDigest,
        checkoutDigest: parsed.checkoutDigest,
        sessionId: parsed.sessionId,
      })
    }
    return { sessionIds: [parsed.sessionId] }
  }
  const sessions: string[] = []
  for (const saved of store.extensionRows(draftLinkKind)) {
    if (matches(saved) && saved.specId === parsed.specId
      && saved.specDigest === parsed.specDigest
      && saved.checkoutDigest === parsed.checkoutDigest
      && typeof saved.sessionId === 'string'
      && validDshSessionId(saved.sessionId, parsed.specId)) {
      sessions.push(saved.sessionId)
    }
  }
  return { sessionIds: sessions }
}
