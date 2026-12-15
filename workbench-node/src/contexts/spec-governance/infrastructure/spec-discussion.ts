import { hostname, userInfo } from 'node:os'
import { z } from 'zod'
import { sha256, WorkbenchError } from '../../../protocol.js'
import type { Workbench } from './workbench.js'

// Private per-device scratch space. This is deliberately outside the public draft
// list, ledger, project snapshots, search index and agent continuation payloads.
const kind = 'privateSpecDiscussion'
const change = z.object({
  owner: z.string().regex(/^[a-f0-9]{64}$/),
  revision: z.int().nonnegative().max(Number.MAX_SAFE_INTEGER - 1),
  text: z.string().max(65536).nullable(),
  base: z.string().max(128).nullable(),
}).strict()

export function discussion(workbench: Workbench, specId: string, identity: string, input?: unknown) {
  const spec = workbench.spec(specId)
  const project = workbench.project(String(spec.projectId))
  if (!spec.active || !project.active) throw new WorkbenchError('FORBIDDEN', '工程或规格已停用。', 403)
  const store = workbench.store
  const user = userInfo()
  const owner = sha256(JSON.stringify([store.databaseId, store.directory, hostname(), user.uid, user.username,
    identity, project.id, project.rootPath, specId]))
  const current = () => {
    const row = store.extensionById(kind, owner)
    return {
      owner, revision: Number(row?.revision ?? 0),
      text: typeof row?.text === 'string' ? row.text : '',
      base: typeof row?.base === 'string' ? row.base : null,
    }
  }
  if (input === undefined) return current()
  const edit = change.parse(input)
  if (edit.owner !== owner) throw new WorkbenchError('FORBIDDEN', '账号或工程已变化，请重新打开草稿。', 403)
  if (edit.text !== null && !edit.text.trim())
    throw new WorkbenchError('INVALID_INPUT', '空白不能覆盖已有内容，请明确放弃草稿。')
  const next = { owner, revision: edit.revision + 1, text: edit.text ?? '', base: edit.text === null ? null : edit.base }
  store.saveExtension(kind, owner, () => {
    const saved = current()
    if (saved.revision === next.revision && saved.text === next.text && saved.base === next.base) return saved
    if (saved.revision !== edit.revision)
      throw new WorkbenchError('CONCURRENT_CHANGE', '另一窗口已更改草稿。本次输入尚未保存，请复制后重读。', 409)
    // Keep the counter even after discard so a stale editor cannot revive a deleted note.
    return next
  })
  return next
}
