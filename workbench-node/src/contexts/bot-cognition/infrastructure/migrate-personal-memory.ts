import { backupBeforePersonalMemory } from '../../../kernel/storage/local-backup-maintenance.js'
import { WorkbenchError } from '../../../protocol.js'
import type { WorkbenchStore } from '../../../store.js'
import type { BotContextSyncService } from '../application/bot-context-sync.js'
import { reviewLegacy } from '../domain/memory-policy.js'

function pendingChanges(store: WorkbenchStore) {
  const changes = store.extensionRowsRaw('botAssistantOptions').flatMap(({ id }) => {
    const row = store.extensionById('botAssistantOptions', id)
    if (!row || !Array.isArray(row.memories)) return []
    const memories = reviewLegacy(row.memories)
    const count = memories.filter((m, i) => m !== (row.memories as unknown[])[i]).length
    return count
      ? [{ id, count, payload: { ...row, memories, revision: Number(row.revision ?? 0) + 1 } }] : []
  })
  return changes
}

export async function preparePersonalMemoryUpgrade(store: WorkbenchStore, version: string) {
  if (!pendingChanges(store).length) return
  try {
    return await backupBeforePersonalMemory(store, version)
  } catch (error) {
    const cause = (error as NodeJS.ErrnoException).code === 'ENOSPC' ? '磁盘空间不足' :
      error instanceof Error ? error.message : '请检查备份目录及剩余空间'
    throw new WorkbenchError('RECOVERY_REQUIRED', `记忆升级备份失败，尚未迁移。${cause} 请保留原库，处理后重试。`, 409)
  }
}

export async function migratePersonalMemory(store: WorkbenchStore, sync: BotContextSyncService,
  prepared?: Awaited<ReturnType<typeof preparePersonalMemoryUpgrade>>) {
  const revision = store.revision()
  const changes = pendingChanges(store)
  if (!changes.length) return
  const snapshot = prepared ?? await preparePersonalMemoryUpgrade(store, 'local')
  store.mutateExtension(() => {
    if (!snapshot || revision !== snapshot.revision || store.revision() !== revision)
      throw new WorkbenchError('CONCURRENT_CHANGE', '备份期间数据已变化，记忆迁移取消。', 409)
    for (const { id, payload } of changes) {
      store.writeExtension('botAssistantOptions', id, payload)
      sync.invalidatePersonalSoloChats(id, 'legacy_memory_pending_review', true)
    }
    store.writeExtension('botMemoryUpgrade', 'latest', {
      id: 'latest', ...snapshot, migratedAt: new Date().toISOString(),
      migratedCount: changes.reduce((sum, row) => sum + row.count, 0),
    })
    return { changed: true, result: {} }
  })
}
