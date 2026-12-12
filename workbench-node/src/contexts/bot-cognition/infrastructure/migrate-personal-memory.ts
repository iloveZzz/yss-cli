import { mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { WorkbenchError } from '../../../protocol.js'
import type { WorkbenchStore } from '../../../store.js'
import type { BotContextSyncService } from '../application/bot-context-sync.js'
import { reviewLegacy } from '../domain/memory-policy.js'

/** Before accepting requests. The workbench holds its exclusive store lock throughout. */
export async function migratePersonalMemory(store: WorkbenchStore, sync: BotContextSyncService) {
  const revision = store.revision()
  const changes = store.extensionRowsRaw('botAssistantOptions').flatMap(({ id }) => {
    const row = store.extensionById('botAssistantOptions', id)
    if (!row || !Array.isArray(row.memories)) return []
    const memories = reviewLegacy(row.memories)
    return memories.some((m, i) => m !== (row.memories as unknown[])[i])
      ? [{ id, payload: { ...row, memories, revision: Number(row.revision ?? 0) + 1 } }] : []
  })
  if (!changes.length) return
  const dir = mkdtempSync(join(store.directory, 'before-personal-memory-'))
  const snapshot = await store.exportSnapshot(join(dir, 'workbench.sqlite'))
  writeFileSync(join(dir, 'snapshot.json'), JSON.stringify(snapshot), { flag: 'wx', mode: 0o600 })
  store.mutateExtension(() => {
    if (revision !== snapshot.revision || store.revision() !== revision)
      throw new WorkbenchError('CONCURRENT_CHANGE', '备份期间数据已变化，记忆迁移取消。', 409)
    for (const { id, payload } of changes) {
      store.writeExtension('botAssistantOptions', id, payload)
      sync.invalidatePersonalSoloChats(id, 'legacy_memory_pending_review', true)
    }
    return { changed: true, result: {} }
  })
}
