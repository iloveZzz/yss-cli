import { defineStore } from 'pinia'
import { ref } from 'vue'

export interface BotDraftEntry {
  readonly key: string
  text: string
  baseVersion: number
  dirty: boolean
  saving: boolean
  stalled: boolean
  conflict: {
    serverVersion: number
    serverText: string
    detectedAt: string
  } | null
  optimisticReceiptId: string | null
  lastSavedAt: string | null
  errorMessage: string | null
}

/**
 * Independent Pinia Draft Store (FR-08 / AC-08 / AC-09):
 * Strictly isolated from `@pinia/colada` query cache invalidation and WS `resync` events
 * so unsaved user edits are NEVER overwritten on reconnect or `stalled` 503 responses.
 */
export const useBotDraftStore = defineStore('bot-draft', () => {
  const drafts = ref<Record<string, BotDraftEntry>>({})

  function getOrCreate(key: string, initialText = '', baseVersion = 0): BotDraftEntry {
    if (!drafts.value[key]) {
      drafts.value[key] = {
        key,
        text: initialText,
        baseVersion,
        dirty: false,
        saving: false,
        stalled: false,
        conflict: null,
        optimisticReceiptId: null,
        lastSavedAt: null,
        errorMessage: null,
      }
    }
    return drafts.value[key]!
  }

  function updateLocal(key: string, text: string, baseVersion?: number): BotDraftEntry {
    const entry = getOrCreate(key, text, baseVersion ?? 0)
    entry.text = text
    if (baseVersion !== undefined && !entry.dirty) {
      entry.baseVersion = baseVersion
    }
    entry.dirty = true
    entry.errorMessage = null
    return entry
  }

  function hydrateFromServerIfClean(key: string, serverText: string, serverVersion: number): BotDraftEntry {
    const entry = getOrCreate(key, serverText, serverVersion)
    if (!entry.dirty && !entry.saving) {
      entry.text = serverText
      entry.baseVersion = serverVersion
      entry.conflict = null
      entry.stalled = false
    }
    return entry
  }

  function clear(key: string): void {
    delete drafts.value[key]
  }

  return {
    drafts,
    getOrCreate,
    updateLocal,
    hydrateFromServerIfClean,
    clear,
  }
})
