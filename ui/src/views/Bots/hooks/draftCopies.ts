import type { BotDraft } from '@/services/workbench-bots'

// Cache only composer input. Grants, routing confirmations and server-owned
// intake state must never be restored from browser storage.
export type DraftInput = Omit<BotDraft, 'needsRecipient' | 'intakeId' | 'continuation'> & {
  selectRecipient?: boolean
  reviewDraft?: boolean
}
export interface DraftCopy {
  key: string
  draft: DraftInput
  modified: number
  origin: string
}

// An intake attaches permissions and continuation data on the server. Compare
// identifiers only. Never reapply that authority from a browser copy.
export function draftOrigin(draft: Pick<BotDraft, 'intakeId' | 'continuation'>) {
  const source = draft.continuation
  return JSON.stringify([draft.intakeId, source?.rootRoundId, source?.sourceRoundId, source?.cardId, source?.action])
}

export function draftInput(draft: DraftInput): DraftInput {
  return {
    version: draft.version, text: draft.text, assistantId: draft.assistantId,
    recipientIds: draft.recipientIds ?? (draft.assistantId ? [draft.assistantId] : []),
    selectRecipient: !!draft.selectRecipient, reviewDraft: !!draft.reviewDraft,
    newMatter: draft.newMatter, replyMatterId: draft.replyMatterId,
    previewOnly: !!draft.previewOnly, prepared: draft.prepared,
    reference: draft.reference ?? null, expectedDelivery: draft.expectedDelivery ?? [],
    composerReferences: draft.composerReferences ?? [], images: draft.images ?? [],
  }
}

export function sameDraft(left: DraftInput, right: DraftInput) {
  const content = (draft: DraftInput) => JSON.stringify({ ...draftInput(draft), version: undefined, reviewDraft: undefined })
  return content(left) === content(right)
}

function validInput(draft: DraftInput | undefined): draft is DraftInput {
  return !!draft && typeof draft.text === 'string' && Number.isSafeInteger(draft.version) && draft.version >= 0 &&
    (draft.assistantId === null || typeof draft.assistantId === 'string') &&
    [draft.recipientIds, draft.expectedDelivery].every(list => list == null ||
      Array.isArray(list) && list.every(v => typeof v === 'string')) &&
    (draft.images == null || Array.isArray(draft.images) && draft.images.every(item =>
      typeof item?.mediaId === 'string' && typeof item.name === 'string')) &&
    (draft.composerReferences == null || Array.isArray(draft.composerReferences) &&
      draft.composerReferences.every(ref => typeof ref?.id === 'string' && typeof ref.name === 'string'))
}

const prefix = (scope: string, key: string) => 'yss.bot.copies.v1.' + scope + '.' + encodeURIComponent(key) + '.'
// Legacy entries have no workbench or account identity. Leave them untouched
// in their original namespace rather than exposing them to another account.

// A duplicated tab can inherit sessionStorage. Allocate a new writer for
// every editor instance instead of persisting this ID in either storage.
export function createDraftSlot(scope: string, key: string) {
  const storageKey = prefix(scope, key) + crypto.randomUUID()
  return {
    scope,
    storageKey,
    write(draft: DraftInput & Pick<BotDraft, 'intakeId' | 'continuation'>, revision: number) {
      try {
        localStorage.setItem(storageKey, JSON.stringify({ revision, modified: Date.now(), origin: draftOrigin(draft), draft: draftInput(draft) }))
        return true
      } catch { return false }
    },
    acknowledge(revision: number) {
      try {
        const raw = localStorage.getItem(storageKey)
        if (raw && JSON.parse(raw).revision === revision) localStorage.removeItem(storageKey)
      } catch { /* Leave an unconfirmed copy intact. */ }
    },
  }
}

export function readDraftCopies(scope: string, key: string, server: BotDraft): DraftCopy[] {
  const start = prefix(scope, key)
  const copies: DraftCopy[] = []
  let keys: string[]
  try { keys = Object.keys(localStorage) } catch { return copies }
  for (const name of keys) {
    if (!name.startsWith(start)) continue
    try {
      const item = JSON.parse(localStorage.getItem(name) ?? 'null')
      if (!Number.isSafeInteger(item?.revision) || !Number.isFinite(item.modified)) continue
      const input = item.draft
      if (!validInput(input) || (item.origin === draftOrigin(server) && sameDraft(input, server))) continue
      copies.push({ key: name, draft: draftInput(input), modified: item.modified, origin: item.origin })
    } catch { /* A malformed entry must not hide the remaining copies. */ }
  }
  return copies
}

// Only an explicitly deleted conversation invalidates all of its writers.
export function removeConversationCopies(scope: string, conversation: string) {
  const main = prefix(scope, conversation)
  const matters = prefix(scope, conversation + ':').slice(0, -1)
  try {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(main) || key.startsWith(matters))
        localStorage.removeItem(key)
    }
  } catch { /* The conversation will no longer authorize local restoration. */ }
}
