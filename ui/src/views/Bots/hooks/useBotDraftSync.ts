import { ref } from 'vue'

export interface BotDraftSaveResult {
  readonly version: number
  readonly receiptId?: string | null
  readonly savedAt?: string
}

export interface BotDraftSyncError {
  readonly status: number
  readonly code?: string
  readonly message: string
  readonly serverVersion?: number
  readonly serverText?: string
}

export interface BotDraftSyncOptions {
  readonly debounceMs?: number
  readonly initialText?: string
  readonly initialVersion?: number
  readonly save: (payload: {
    readonly text: string
    readonly expectedVersion: number
    readonly receiptId: string
  }) => Promise<BotDraftSaveResult>
  readonly generateReceiptId?: () => string
}

/**
 * Pure, SFC-independent Bot draft synchronization composable (FR-08 / AC-09):
 * - Debounced auto-save with optimistic receipt ID
 * - Non-destructive 409 conflict detection & 3-way merge helper (keep local / accept server / combine)
 * - `stalled` (503 SERVICE_STALLED) preservation: retains dirty local draft untouched and exposes stalled alert
 * - Immune to external query-cache invalidation / WS resync whenever `dirty` is true
 */
export function useBotDraftSync(options: BotDraftSyncOptions) {
  const debounceMs = options.debounceMs ?? 450
  const nextReceiptId = options.generateReceiptId ?? (() => `draft-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`)

  const text = ref(options.initialText ?? '')
  const baseVersion = ref(options.initialVersion ?? 0)
  const dirty = ref(false)
  const saving = ref(false)
  const stalled = ref(false)
  const errorMessage = ref<string | null>(null)
  const optimisticReceiptId = ref<string | null>(null)
  const lastSavedAt = ref<string | null>(null)
  const conflict = ref<{
    readonly serverVersion: number
    readonly serverText: string
    readonly localText: string
  } | null>(null)

  let timer: ReturnType<typeof setTimeout> | null = null

  function cancelPendingTimer() {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }

  function setLocalText(next: string) {
    text.value = next
    dirty.value = true
    stalled.value = false
    errorMessage.value = null
    cancelPendingTimer()
    if (debounceMs > 0) {
      timer = setTimeout(() => {
        timer = null
        void flush()
      }, debounceMs)
    }
  }

  /**
   * Called when `@pinia/colada` query cache refreshes or WS `resync` fires:
   * NEVER overwrites unsaved local edits or conflict buffers!
   */
  function syncFromServer(serverText: string, serverVersion: number) {
    if (dirty.value || saving.value || conflict.value) return
    text.value = serverText
    baseVersion.value = serverVersion
    stalled.value = false
    errorMessage.value = null
  }

  async function flush(): Promise<boolean> {
    cancelPendingTimer()
    if (!dirty.value || saving.value) return true
    const snapshotText = text.value
    const receiptId = nextReceiptId()
    saving.value = true
    optimisticReceiptId.value = receiptId
    errorMessage.value = null
    try {
      const res = await options.save({
        text: snapshotText,
        expectedVersion: baseVersion.value,
        receiptId,
      })
      baseVersion.value = res.version
      lastSavedAt.value = res.savedAt ?? new Date().toISOString()
      stalled.value = false
      conflict.value = null
      // Only mark clean if user hasn't typed more characters while save was in-flight
      if (text.value === snapshotText) {
        dirty.value = false
      }
      return true
    } catch (err) {
      const typed = err as Partial<BotDraftSyncError> & { status?: number; message?: string; context?: Record<string, unknown> }
      const status = typeof typed?.status === 'number' ? typed.status : 0
      const code = typeof typed?.code === 'string'
        ? typed.code
        : typeof typed?.context?.code === 'string' ? typed.context.code : undefined

      if (status === 503 || code === 'SERVICE_STALLED') {
        stalled.value = true
        dirty.value = true
        errorMessage.value = typed?.message || '服务当前处于停滞态（503），未保存草稿已保留在本地，请待恢复后重试。'
        return false
      }

      if (status === 409) {
        const srvVer = typeof typed?.serverVersion === 'number'
          ? typed.serverVersion
          : typeof typed?.context?.serverVersion === 'number'
            ? typed.context.serverVersion
            : baseVersion.value + 1
        const srvText = typeof typed?.serverText === 'string'
          ? typed.serverText
          : typeof typed?.context?.serverText === 'string'
            ? typed.context.serverText
            : ''
        conflict.value = {
          serverVersion: srvVer,
          serverText: srvText,
          localText: text.value,
        }
        dirty.value = true
        errorMessage.value = typed?.message || '远端草稿已被其他入口更新（409），请选择合并方式后重新保存。'
        return false
      }

      errorMessage.value = typed?.message || '草稿保存失败，未保存内容已保留。'
      dirty.value = true
      return false
    } finally {
      saving.value = false
      optimisticReceiptId.value = null
    }
  }

  function resolveConflict(strategy: 'keep_local' | 'accept_server' | 'merge'): void {
    const current = conflict.value
    if (!current) return
    baseVersion.value = current.serverVersion
    if (strategy === 'accept_server') {
      text.value = current.serverText
      dirty.value = false
    } else if (strategy === 'merge') {
      const merged = current.serverText && current.localText && current.serverText !== current.localText
        ? `${current.serverText}\n\n---\n${current.localText}`
        : (current.localText || current.serverText)
      text.value = merged
      dirty.value = true
    } else {
      text.value = current.localText
      dirty.value = true
    }
    conflict.value = null
    errorMessage.value = null
  }

  function dispose(): void {
    cancelPendingTimer()
  }

  return {
    text,
    baseVersion,
    dirty,
    saving,
    stalled,
    conflict,
    errorMessage,
    optimisticReceiptId,
    lastSavedAt,
    setLocalText,
    syncFromServer,
    flush,
    resolveConflict,
    dispose,
  }
}
