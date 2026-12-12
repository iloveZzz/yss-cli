import { computed, reactive, shallowRef, watch } from 'vue'
import { useDebounceFn, useEventListener } from '@vueuse/core'
import { useRoute, useRouter } from 'vue-router'
import { ApiError, dshWorkbenchView, errorMessage } from '@/services/workbench'
import { cancelJob, getJob, terminalJob } from '@/services/workbench-platform'
import {
  botCatalogCommand, botConversationCommand, checkBotReceipt, getBotCanvases, getBotCatalog, getBotConversation, sendBotTurn,
  type BotAvatarChoice, type BotCatalog, type BotComposerReference, type BotConversationView, type BotDraft, type BotOverviewSnapshot,
  type BotReference, type BotRound, type UserImageAttachment
} from '@/services/workbench-bots'
import { useWorkbenchHomes } from '@/hooks/useWorkbenchHomes'
import { useBotDraftStore } from '@/stores/bot-draft'

interface Editor extends Pick<BotDraft, 'reference' | 'expectedDelivery' | 'composerReferences' | 'images'> {
  version: number; text: string; assistantId: string | null; needsRecipient: boolean; selectRecipient: boolean
  reviewDraft: boolean
  changes: number; saved: number; saving?: Promise<boolean>
}
type CachedDraft = Pick<Editor, 'version' | 'text' | 'assistantId' | 'reference' | 'expectedDelivery' | 'composerReferences' | 'images'>
  & { selectRecipient?: boolean; reviewDraft?: boolean }
interface Receipt {
  requestId: string; grantId?: string | null; assistantId?: string
  createdAt?: string; projectId?: string
}
export interface OptimisticBotRound {
  prompt: string
  assistantId: string
  assistantName: string
  avatar?: BotAvatarChoice
  createdAt: string
  references: BotComposerReference[]
  reference?: BotReference | null
  images?: UserImageAttachment[]
}

function readLocal<T>(key: string): T | undefined {
  try { return JSON.parse(localStorage.getItem(key) ?? 'null') ?? undefined } catch { return undefined }
}

function writeLocal(key: string, value: unknown) {
  try {
    if (value === undefined) localStorage.removeItem(key)
    else localStorage.setItem(key, JSON.stringify(value))
  } catch { /* Server persistence still applies when local storage is unavailable. */ }
}

function readReceipt(key: string): Receipt | undefined {
  const saved = readLocal<Receipt | string>(key)
  if (typeof saved === 'string') return { requestId: saved }
  return typeof saved?.requestId === 'string' ? saved : undefined
}

function definitiveRejection(error: unknown) {
  return error instanceof ApiError && error.status >= 400 && error.status < 500 && error.status !== 408
    && error.context.uncertain !== true && String(error.context.botRequestPending) !== 'true'
}

export function useBots() {
  const route = useRoute()
  const router = useRouter()
  const { selectedHomeId } = useWorkbenchHomes()
  const draftStore = useBotDraftStore()
  const catalog = shallowRef<BotCatalog>()
  const selected = computed(() => typeof route.query.conversation === 'string' ? route.query.conversation : '')
  const view = shallowRef<BotConversationView>()
  const errors = reactive<Record<string, string>>({})
  const catalogError = shallowRef('')
  const avatarError = shallowRef('')
  const editors = reactive<Record<string, Editor>>({})
  const lastSeen = reactive(readLocal<Record<string, string>>('yss.bot.lastSeen') ?? {})
  const receiptPrefix = dshWorkbenchView.value ? 'yss.bot.dsh.receipt.' : 'yss.bot.receipt.'
  const receipts = reactive(loadReceipts())
  const stopKey = dshWorkbenchView.value ? 'yss.bot.dsh.stops' : 'yss.bot.stops'
  const stopRequests = reactive(readLocal<Record<string, string>>(stopKey) ?? {})
  const optimisticRounds = reactive<Record<string, OptimisticBotRound>>({})
  const inFlight = reactive(new Set<string>())
  const profileOwner = computed(() => catalog.value?.catalog.assistants.find(item => item.id === view.value?.conversation.ownerId))
  const channelOwner = computed(() => catalog.value?.catalog.channels.find(item => item.id === view.value?.conversation.ownerId))
  const editor = computed(() => editors[selected.value])
  const hasTask = computed(() =>
    !!editor.value?.text.trim()
    || !!editor.value?.composerReferences?.some(ref => ref.kind === 'skill')
    || !!editor.value?.images?.length,
  )
  const active = computed(() => view.value?.rounds.find(job => !terminalJob(job.status)))
  const recipient = computed(() => {
    if (!channelOwner.value) return profileOwner.value?.archived ? undefined : profileOwner.value
    if (channelOwner.value.archived) return undefined
    if (editor.value?.needsRecipient) return undefined
    const named = editor.value?.assistantId ?? channelOwner.value.settings.defaultAssistantId
    if (!channelOwner.value.settings.memberIds.includes(named)) return undefined
    return catalog.value?.catalog.assistants.find(bot => bot.id === named && !bot.archived)
  })
  const pendingRequestId = computed(() => receipts[selected.value]?.requestId)
  const hasReceipt = computed(() => !!pendingRequestId.value)
  const runtime = computed(() => channelOwner.value ? recipient.value?.settings.runtime : view.value?.conversation.runtime ?? recipient.value?.settings.runtime)
  const operation = shallowRef(false)
  let catalogRequest = 0
  let conversationRead = 0

  const localDraftKey = (id: string) => 'yss.bot.draft.' + id
  const receiptKey = (id: string) => receiptPrefix + id
  useEventListener(window, 'storage', (event) => {
    if (event.storageArea !== localStorage || !event.key?.startsWith(receiptPrefix)) return
    const id = event.key.slice(receiptPrefix.length)
    const receipt = readReceipt(event.key)
    if (receipt) receipts[id] = receipt
    else delete receipts[id]
  })
  function cacheDraft(id: string, draft: Editor) {
    writeLocal(localDraftKey(id), {
      version: draft.version, text: draft.text, assistantId: draft.assistantId,
      reference: draft.reference, expectedDelivery: draft.expectedDelivery,
      composerReferences: draft.composerReferences,
      images: draft.images ?? [],
      selectRecipient: draft.selectRecipient, reviewDraft: draft.reviewDraft,
    } satisfies CachedDraft)
  }

  function choose(id: string) {
    if (selected.value === id) return
    if (selected.value) void saveDraft(selected.value)
    return router.replace({ name: 'workbench-bots', query: id ? { conversation: id } : {} })
  }

  function openOverview(section?: string) {
    if (selected.value) void saveDraft(selected.value)
    return router.replace({ name: 'workbench-bots', query: section ? { section } : {} })
  }

  async function refreshCatalog() {
    const call = ++catalogRequest
    try {
      const data = await getBotCatalog()
      if (call !== catalogRequest || data.catalog.version < (catalog.value?.catalog.version ?? 0)) return
      catalog.value = data
      catalogError.value = ''
      return data
    } catch (cause) {
      if (call === catalogRequest) catalogError.value = errorMessage(cause)
    }
  }

  function applyView(id: string, data: BotConversationView) {
    if (data.conversation.id !== id) return
    const pending = receipts[id] ?? readReceipt(receiptKey(id))
    if (pending && data.rounds.some(round => round.requestId === pending.requestId)) forgetReceipt(id, pending.requestId)
    if (data.rounds.some(round => round.id === stopRequests[id] && terminalJob(round.status))) finishStop(id)
    if (selected.value === id) {
      view.value = data
      if (!data.conversation.archived && lastSeen[data.conversation.ownerId] !== id) {
        lastSeen[data.conversation.ownerId] = id
        writeLocal('yss.bot.lastSeen', lastSeen)
      }
    }
    const record = editors[id]
    const draft = data.conversation.draft
    const cached = !record && !data.conversation.archived
      ? readLocal<CachedDraft>(localDraftKey(id)) : undefined
    if (!record) {
      const restore = cached && (cached.text !== draft.text || cached.assistantId !== draft.assistantId || cached.selectRecipient
        || JSON.stringify(cached.reference ?? null) !== JSON.stringify(draft.reference ?? null)
        || JSON.stringify(cached.expectedDelivery ?? []) !== JSON.stringify(draft.expectedDelivery ?? [])
        || JSON.stringify(cached.composerReferences ?? []) !== JSON.stringify(draft.composerReferences ?? [])
        || JSON.stringify(cached.images ?? []) !== JSON.stringify(draft.images ?? [])) ? cached : undefined
      const reviewDraft = !!restore && (restore.reviewDraft === true || restore.version !== draft.version)
      editors[id] = { version: draft.version, text: restore?.text ?? draft.text,
        assistantId: restore ? restore.assistantId : draft.assistantId, needsRecipient: draft.needsRecipient,
        reference: restore ? restore.reference ?? null : draft.reference, expectedDelivery: restore ? restore.expectedDelivery ?? [] : draft.expectedDelivery,
        composerReferences: (restore ?? draft).composerReferences ?? [],
        images: (restore ?? draft).images ?? [],
        selectRecipient: !!restore?.selectRecipient, reviewDraft, changes: restore ? 1 : 0, saved: 0 }
      if (!restore && cached) writeLocal(localDraftKey(id), undefined)
      if (restore) {
        const entry = draftStore.updateLocal(id, restore.text, draft.version)
        if (reviewDraft) {
          entry.conflict = { serverVersion: draft.version, serverText: draft.text, detectedAt: new Date().toISOString() }
        }
      } else {
        draftStore.hydrateFromServerIfClean(id, draft.text, draft.version)
      }
    } else if (!record.saving && record.changes === record.saved) {
      Object.assign(record, draft, { composerReferences: draft.composerReferences ?? [], images: draft.images ?? [] })
      draftStore.hydrateFromServerIfClean(id, draft.text, draft.version)
    } else if (draft.needsRecipient && !record.selectRecipient) {
      record.needsRecipient = true
    }
  }

  async function open(id: string, signal?: AbortSignal) {
    if (id !== selected.value || signal?.aborted) return
    const request = ++conversationRead
    if (!view.value) errors[id] = ''
    const stillCurrent = () => request === conversationRead && !signal?.aborted && selected.value === id
    try {
      const data = await getBotConversation(id, signal)
      if (!stillCurrent()) return
      applyView(id, data)
      errors[id] = ''
    } catch (cause) {
      if (stillCurrent()) errors[id] = errorMessage(cause)
    }
  }

  watch(selected, (id, _, onCleanup) => {
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    view.value = undefined
    if (!id) return
    writeLocal('yss.bot.lastConversation', id)
    const request = readReceipt(receiptKey(id))
    if (request) receipts[id] = request
    void open(id, controller.signal)
  }, { immediate: true })

  const debounceDraft = useDebounceFn((id: string) => saveDraft(id), 500)

  function changeDraft(text: string, assistantId = editor.value?.assistantId ?? null, selectRecipient = false) {
    const id = selected.value
    const record = editors[id]
    if (!record || view.value?.conversation.archived) return
    record.text = text
    record.assistantId = assistantId
    if (selectRecipient) {
      record.selectRecipient = true
      record.needsRecipient = false
    }
    record.changes++
    const current = view.value
    if (current?.conversation.grant && current.conversation.grant.assistantId !== (recipient.value?.id ?? '')) {
      view.value = { ...current, conversation: { ...current.conversation, grant: null } }
    }
    cacheDraft(id, record)
    draftStore.updateLocal(id, text, record.version)
    void debounceDraft(id)
  }

  function appendDraftImage(id: string, attachment: UserImageAttachment, maxCount: number) {
    const record = editors[id]
    if (!record) return
    const current = record.images ?? []
    if (current.some(item => item.mediaId === attachment.mediaId)) return
    record.images = [...current, attachment].slice(0, maxCount)
    record.changes++
    cacheDraft(id, record)
    void debounceDraft(id)
  }

  function changeTaskDetails(details: { reference?: BotReference | null; expectedDelivery?: string[]; text?: string
    composerReferences?: BotComposerReference[]; images?: UserImageAttachment[] }) {
    const record = editor.value
    if (!record || view.value?.conversation.archived) return
    if ('reference' in details) record.reference = details.reference
    if (details.expectedDelivery) record.expectedDelivery = details.expectedDelivery
    if (details.composerReferences) record.composerReferences = details.composerReferences
    if (details.images) record.images = details.images
    changeDraft(details.text ?? record.text)
  }

  async function saveDraft(id: string, reviewed = false): Promise<boolean> {
    const record = editors[id]
    if (!record) return false
    while (record.saving) {
      if (!await record.saving) return false
    }
    if (record.reviewDraft && !reviewed) return false
    if (record.changes === record.saved) return true
    const changes = record.changes
    const version = record.version
    const text = record.text
    const assistantId = record.assistantId
    const selectRecipient = record.selectRecipient
    const reference = record.reference ?? null
    const expectedDelivery = record.expectedDelivery ?? []
    const composerReferences = record.composerReferences ?? []
    const images = record.images ?? []
    const save = async () => {
      try {
        const data = await botConversationCommand({ action: 'saveDraft', id, version, text, assistantId, selectRecipient,
          reference, expectedDelivery, composerReferences, images })
        record.version = data.conversation.draft.version
        record.saved = changes
        if (selected.value === id && view.value) {
          const current = view.value.conversation
          const latest = data.conversation.version >= current.version ? data.conversation : current
          view.value = { ...view.value, conversation: latest }
        }
        errors[id] = ''
        if (record.changes === record.saved) {
          record.selectRecipient = false
          record.reviewDraft = false
          record.needsRecipient = data.conversation.draft.needsRecipient
          writeLocal(localDraftKey(id), undefined)
          const entry = draftStore.getOrCreate(id, record.text, record.version)
          entry.text = record.text
          entry.baseVersion = record.version
          entry.dirty = false
          entry.stalled = false
          entry.conflict = null
          entry.errorMessage = null
          entry.lastSavedAt = new Date().toISOString()
        } else cacheDraft(id, record)
        return true
      } catch (cause) {
        errors[id] = '草稿待保存。' + errorMessage(cause)
        const entry = draftStore.getOrCreate(id, record.text, record.version)
        entry.dirty = true
        entry.errorMessage = errors[id]
        if (cause instanceof ApiError && cause.status === 503) {
          entry.stalled = true
        }
        if (cause instanceof ApiError && cause.status === 409) {
          const latest = await getBotConversation(id).catch(() => undefined)
          if (latest) {
            record.reviewDraft = true
            entry.conflict = {
              serverVersion: latest.conversation.draft.version,
              serverText: latest.conversation.draft.text,
              detectedAt: new Date().toISOString(),
            }
            applyView(id, latest)
            // Keep the original revision in storage so a reload still offers the unsaved draft for review.
            cacheDraft(id, record)
            record.version = latest.conversation.draft.version
          }
        }
        return false
      } finally {
        record.saving = undefined
      }
    }
    record.saving = save()
    return record.saving
  }

  function updateRound(job: BotRound) {
    if (stopRequests[job.bot.conversationId] === job.id && terminalJob(job.status)) finishStop(job.bot.conversationId)
    const activeView = view.value
    if (!activeView || job.bot.conversationId !== activeView.conversation.id) return
    const existing = activeView.rounds.find(row => row.id === job.id)
    if (existing && (Date.parse(existing.updatedAt) > Date.parse(job.updatedAt)
      || terminalJob(existing.status) && !terminalJob(job.status)
      || existing.updatedAt === job.updatedAt && existing.status === job.status)) return
    const justSettled = terminalJob(job.status) && !terminalJob(existing?.status ?? '')
    const next = existing ? activeView.rounds.map(row => row.id === job.id ? job : row) : [...activeView.rounds, job]
    view.value = { ...activeView, rounds: next }
    if (justSettled) {
      const convId = job.bot.conversationId
      void getBotCanvases(convId).then((res) => {
        if (selected.value === convId && view.value?.conversation.id === convId) {
          view.value = { ...view.value, canvases: res.items }
        }
      }).catch(() => {
        // Keep last loaded canvas snapshots intact during transient disconnect (AC-11).
      })
    }
  }

  function rememberReceipt(id: string, receipt: Receipt) {
    receipts[id] = receipt
    writeLocal(receiptKey(id), receipt)
  }

  function forgetReceipt(id: string, requestId: string) {
    if (receipts[id]?.requestId === requestId) delete receipts[id]
    if (readReceipt(receiptKey(id))?.requestId === requestId) writeLocal(receiptKey(id), undefined)
  }

  async function releaseRejectedReceipt(id: string, receipt: Receipt) {
    if (receipt.grantId) {
      let data = await getBotConversation(id)
      if (data.conversation.grant?.id === receipt.grantId) {
        try {
          data = await botConversationCommand({ action: 'revokeEdit', id, version: data.conversation.version })
        } catch (cause) {
          data = await getBotConversation(id)
          if (data.conversation.grant?.id === receipt.grantId) throw cause
        }
      }
      applyView(id, data)
    }
    forgetReceipt(id, receipt.requestId)
  }

  async function accept(id: string, job: BotRound) {
    updateRound(job)
    delete optimisticRounds[id]
    const record = editors[id]
    if (record && record.version === job.bot.draftVersion && record.changes === record.saved) {
      record.text = ''
      record.assistantId = null
      record.needsRecipient = false
      record.reference = null
      record.expectedDelivery = []
      record.composerReferences = []
      record.images = []
    }
    const current = view.value
    if (job.bot.grantId && current?.conversation.id === id && current.conversation.grant?.id === job.bot.grantId) {
      view.value = { ...current, conversation: { ...current.conversation, grant: null } }
    }
    forgetReceipt(id, job.requestId)
    const data = await getBotConversation(id).catch(() => undefined)
    if (data) applyView(id, data)
    errors[id] = ''
  }

  async function verifyReceipt() {
    const id = selected.value
    const pending = receipts[id]
    if (!pending || inFlight.has(id)) return
    inFlight.add(id)
    try {
      const receipt = await checkBotReceipt(id, pending.requestId)
      if (receipt.state === 'accepted') await accept(id, receipt.job)
      else if (receipt.state === 'notAccepted') {
        await releaseRejectedReceipt(id, pending)
        errors[id] = '原请求未受理，草稿已保留。'
      } else errors[id] = '原请求仍在核对，请稍后再次读取。'
    } catch (cause) { errors[id] = errorMessage(cause) }
    finally { inFlight.delete(id) }
  }

  function loadReceipts() {
    const pending: Record<string, Receipt> = {}
    try {
      for (let index = 0; index < localStorage.length; index++) {
        const key = localStorage.key(index)
        if (key?.startsWith(receiptPrefix)) {
          const receipt = readReceipt(key)
          if (receipt) pending[key.slice(receiptPrefix.length)] = receipt
        }
      }
    } catch { /* Current session receipts remain available. */ }
    return pending
  }

  function pendingReceipts() { return { ...receipts } }

  async function reconcileOverviewReceipts(snapshot: BotOverviewSnapshot, signal: AbortSignal) {
    const pending = Object.entries(receipts)
    if (!pending.length) return
    const knownRequests = new Set(snapshot.items.flatMap(({ target }) => target.kind === 'conversation' && target.requestId
      ? [`${target.conversationId}:${target.requestId}`] : []))
    const projects = new Set(snapshot.projects.map(row => row.id))
    await Promise.allSettled(pending.map(async ([id, { requestId, projectId }]) => {
      if (inFlight.has(id) || (projectId && !projects.has(projectId))) return
      if (!knownRequests.has(`${id}:${requestId}`)) {
        const result = await checkBotReceipt(id, requestId, { signal, priority: 'low' })
        if (result.state !== 'accepted') return
      }
      if (signal.aborted || inFlight.has(id) || receipts[id]?.requestId !== requestId) return
      if (selected.value === id) await open(id, signal)
      else forgetReceipt(id, requestId)
    }))
  }

  async function send(hasHomeWorkspace = false) {
    const id = selected.value
    if (!hasTask.value || !recipient.value || active.value || hasReceipt.value || inFlight.has(id)) return
    const initialRecord = editors[id]
    const initialConv = view.value?.conversation
    const initialBot = recipient.value
    const expectedRuntime = runtime.value
    const expectedDefaultId = channelOwner.value && !initialRecord?.assistantId ? channelOwner.value.settings.defaultAssistantId : undefined
    if (!initialRecord || !initialConv || !initialBot || initialConv.id !== id || initialConv.archived) return
    if ((initialConv.unavailableProject && !hasHomeWorkspace) || (channelOwner.value && !initialConv.checkout)) return
    inFlight.add(id)
    errors[id] = ''
    optimisticRounds[id] = {
      prompt: initialRecord.text,
      assistantId: initialBot.id,
      assistantName: initialBot.settings.name,
      avatar: initialBot.settings.avatar,
      createdAt: new Date().toISOString(),
      references: [...(initialRecord.composerReferences ?? [])],
      reference: initialRecord.reference ?? null,
      images: [...(initialRecord.images ?? [])],
    }
    let pending: Receipt | undefined
    try {
      if (!await saveDraft(id) || selected.value !== id) return
      const record = editors[id]
      const conv = view.value?.conversation
      const bot = recipient.value
      if (!record || !conv || !bot || conv.id !== id || conv.archived || record.changes !== record.saved) return
      if ((conv.unavailableProject && !hasHomeWorkspace) || (channelOwner.value && !conv.checkout)) return
      if (bot.id !== initialBot.id || conv.checkout?.projectId !== initialConv.checkout?.projectId) {
        errors[id] = '接手助手或工程已变化，请核对后发送。'
        return
      }
      pending = {
        requestId: crypto.randomUUID(), grantId: null, assistantId: bot.id,
        createdAt: new Date().toISOString(), projectId: conv.checkout?.projectId,
      }
      rememberReceipt(id, pending)
      const job = await sendBotTurn(id, {
        expectedRuntime, expectedDefaultId,
        requestId: pending.requestId, prompt: record.text, assistantId: bot.id, version: conv.version, draftVersion: record.version,
        grantId: null,
        ...(selectedHomeId.value && !channelOwner.value && expectedRuntime?.host !== 'mcode' ? { homeId: selectedHomeId.value } : {}),
        ...(record.composerReferences?.length ? { composerReferences: record.composerReferences } : {}),
        ...(record.images?.length ? { images: record.images } : {}),
      })
      await accept(id, job)
    } catch (cause) {
      errors[id] = errorMessage(cause)
      if (pending && definitiveRejection(cause)) {
        try {
          await releaseRejectedReceipt(id, pending)
        } catch {
          // The original request remains available until its grant can be reconciled.
        }
        if (cause instanceof ApiError && cause.status === 409) await refreshCatalog()
      }
    } finally {
      delete optimisticRounds[id]
      inFlight.delete(id)
    }
  }

  async function stop() {
    const job = active.value
    if (!job || job.status === 'stopping' || inFlight.has(job.bot.conversationId)) return
    inFlight.add(job.bot.conversationId)
    stopRequests[job.bot.conversationId] = job.id
    writeLocal(stopKey, stopRequests)
    try {
      const updated = await cancelJob(job.id)
      updateRound({ ...job, ...updated })
    } catch (cause) { errors[job.bot.conversationId] = errorMessage(cause) }
    finally { inFlight.delete(job.bot.conversationId) }
  }
  function finishStop(id: string) {
    delete stopRequests[id]
    writeLocal(stopKey, stopRequests)
  }
  async function verifyStop() {
    const id = selected.value
    const jobId = stopRequests[id]
    const job = view.value?.rounds.find(row => row.id === jobId)
    if (!job || inFlight.has(id)) return
    inFlight.add(id)
    try {
      const updated = await getJob(job.id)
      updateRound({ ...job, ...updated })
      if (updated.status !== 'stopping' && !terminalJob(updated.status)) {
        errors[id] = '原轮仍在运行，可再次对同一轮请求停止。'
        finishStop(id)
      } else errors[id] = ''
    } catch (cause) { errors[id] = errorMessage(cause) }
    finally { inFlight.delete(id) }
  }

  async function removeDeletedConversations(ids: string[], deletedOwner?: string) {
    for (const id of ids) {
      delete editors[id]
      delete receipts[id]
      delete stopRequests[id]
      delete errors[id]
      writeLocal(localDraftKey(id), undefined)
      writeLocal(receiptKey(id), undefined)
    }
    for (const [owner, id] of Object.entries(lastSeen)) {
      if (owner === deletedOwner || ids.includes(id)) delete lastSeen[owner]
    }
    writeLocal('yss.bot.lastSeen', lastSeen)
    writeLocal(stopKey, stopRequests)
    if (ids.includes(readLocal<string>('yss.bot.lastConversation') ?? '')) {
      writeLocal('yss.bot.lastConversation', undefined)
    }
    const current = catalog.value
    if (current) {
      catalog.value = {
        ...current,
        catalog: {
          ...current.catalog,
          assistants: current.catalog.assistants.filter(bot => bot.id !== deletedOwner),
          channels: current.catalog.channels.filter(channel => channel.id !== deletedOwner),
        },
        conversations: current.conversations.filter(row => row.ownerId !== deletedOwner && !ids.includes(row.id)),
      }
    }
    if (ids.includes(selected.value)) {
      const owner = current?.conversations.find(row => row.id === selected.value)?.ownerId
      const next = catalog.value?.conversations.find(row => row.ownerId === owner && !row.archived)
      await choose(next?.id ?? '')
    }
  }

  async function changeCatalog(command: { action: string } & Record<string, unknown>, onError?: (cause: unknown) => void) {
    if (!catalog.value || operation.value) return false
    operation.value = true
    try {
      const result = await botCatalogCommand({ version: catalog.value.catalog.version, ...command })
      if (result.deletedConversationIds) {
        const deletesOwner = command.action === 'deleteArchivedAssistant' || command.action === 'deleteArchivedChannel'
        const deletedOwner = deletesOwner && typeof command.id === 'string' ? command.id : undefined
        await removeDeletedConversations(result.deletedConversationIds, deletedOwner)
      }
      await refreshCatalog()
      if (result.selectedId) choose(result.selectedId)
      else if (selected.value && ['saveChannel', 'saveAssistant', 'saveAssistantInstruction', 'setObjectArchived', 'deleteArchivedAssistant'].includes(command.action)) await open(selected.value)
      return true
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 409) await refreshCatalog()
      if (onError) onError(cause)
      else catalogError.value = errorMessage(cause)
      return false
    } finally { operation.value = false }
  }

  async function saveAssistantAvatar(id: string, avatar: BotAvatarChoice) {
    const snapshot = catalog.value
    if (!snapshot || operation.value) return false
    const matches = (data: BotCatalog | undefined) => {
      const current = data?.catalog.assistants.find(bot => bot.id === id)
      return current?.settings.avatar?.shape === avatar.shape && current.settings.avatar.color === avatar.color
    }
    operation.value = true
    avatarError.value = ''
    try {
      const { avatarChange } = await botCatalogCommand({ action: 'setAssistantAvatar', id, avatar, version: snapshot.catalog.version })
      const current = catalog.value
      if (avatarChange?.id === id && current) {
        if (current.catalog.version === avatarChange.catalogVersion - 1) {
          catalog.value = {
            ...current,
            catalog: {
              ...current.catalog,
              version: avatarChange.catalogVersion,
              assistants: current.catalog.assistants.map(bot => bot.id === id
                ? { ...bot, settings: { ...bot.settings, avatar: avatarChange.avatar } }
                : bot),
            },
          }
          return true
        }
        if (current.catalog.version >= avatarChange.catalogVersion && matches(current)) return true
      }
      if (matches(await refreshCatalog())) return true
      avatarError.value = '头像已提交，当前显示尚未核对。请重新加载后查看。'
      return false
    } catch (cause) {
      const uncertain = !definitiveRejection(cause)
      if (uncertain || (cause instanceof ApiError && cause.status === 409)) {
        const latest = await refreshCatalog()
        if (uncertain && matches(latest)) return true
        if (uncertain && !latest) {
          avatarError.value = '暂时无法核对头像是否已保存。连接恢复后请重试。'
          return false
        }
      }
      avatarError.value = errorMessage(cause)
      return false
    } finally { operation.value = false }
  }

  function sessionBlocked(id: string) {
    return inFlight.has(id) || !!receipts[id] || (selected.value === id && !!active.value)
  }

  async function changeConversation(command: { action: string; title?: string } & Record<string, unknown>, id = selected.value) {
    const sessionAction = command.action === 'saveConversation'
    if (!id || operation.value || (!sessionAction && view.value?.conversation.id !== id)) return false
    operation.value = true
    errors[id] = ''
    try {
      if (sessionAction && sessionBlocked(id)) throw new Error('当前会话还有待确认的任务，处理后可重试。')
      const current = view.value?.conversation.id === id ? view.value.conversation : undefined
      const target = current ?? (await getBotConversation(id)).conversation
      if (!target.archived && editors[id] && !await saveDraft(id)) return false
      const data = await botConversationCommand({ id, version: target.version, ...command,
        ...(sessionAction ? { title: command.title ?? target.title } : {}) })
      if (selected.value === id) conversationRead++
      applyView(id, data)
      if (sessionAction && catalog.value) {
        const { title, archived, pinned, pinnedAt, version } = data.conversation
        const nextConversations = catalog.value.conversations
          .map(row => (row.id === id
            ? {
                ...row,
                title,
                archived,
                pinned: Boolean(pinned && !archived),
                pinnedAt: pinned && !archived ? (pinnedAt ?? null) : null,
                version,
              }
            : row))
          .sort((a, b) => {
            const pinDiff = Number(Boolean(b.pinned && !b.archived)) - Number(Boolean(a.pinned && !a.archived))
            if (pinDiff !== 0) return pinDiff
            if (a.pinned && b.pinned && !a.archived && !b.archived) {
              const pinnedAtDiff = String(b.pinnedAt ?? '').localeCompare(String(a.pinnedAt ?? ''))
              if (pinnedAtDiff !== 0) return pinnedAtDiff
            }
            return String(b.createdAt).localeCompare(String(a.createdAt))
          })
        catalog.value = { ...catalog.value, conversations: nextConversations }
      }
      void refreshCatalog()
      return true
    } catch (cause) {
      if (command.action === 'setRunSettings' && !definitiveRejection(cause)) {
        try {
          const result = await getBotConversation(id)
          if (selected.value === id) conversationRead++
          applyView(id, result)
          const actual = result.conversation
          if ((actual.checkout?.projectId ?? null) === command.projectId &&
              (actual.checkout?.identity ?? null) === command.checkout &&
              (actual.permission ?? null) === command.permission &&
              (!command.sandboxMode || (actual.sandboxMode ?? 'off') === command.sandboxMode) &&
              (!command.guiControl || JSON.stringify(actual.guiControl) === JSON.stringify(command.guiControl)) &&
              (!command.runtime || JSON.stringify(actual.runtime) === JSON.stringify(command.runtime)) &&
              !actual.unavailableProject) {
            return true
          }
        } catch {
          errors[id] = '采用结果待核对。请重新读取运行设置。'
          return false
        }
      }
      errors[id] = errorMessage(cause)
      return false
    } finally { operation.value = false }
  }

  function saveConversation(id: string, archived: boolean, title?: string, pinned?: boolean) {
    const command = {
      action: 'saveConversation',
      title,
      archived,
      ...(pinned !== undefined ? { pinned } : {}),
    }
    return changeConversation(command, id)
  }

  async function branchConversation(sourceId: string, roundId: string): Promise<string | null> {
    if (operation.value) return null
    operation.value = true
    errors[sourceId] = ''
    try {
      const data = await botConversationCommand({ action: 'branchConversation', id: sourceId, roundId })
      const nextId = data.conversation.id
      if (catalog.value && !catalog.value.conversations.some(row => row.id === nextId)) {
        const { id, ownerId, title, archived, pinned, pinnedAt, createdAt, version } = data.conversation
        catalog.value = {
          ...catalog.value,
          conversations: [
            {
              id,
              ownerId,
              title,
              archived,
              pinned: Boolean(pinned),
              pinnedAt: pinnedAt ?? null,
              isBranch: Boolean(data.conversation.branchSource),
              createdAt,
              version,
            },
            ...catalog.value.conversations,
          ],
        }
      }
      await choose(nextId)
      void refreshCatalog()
      return nextId
    } catch (cause) {
      errors[sourceId] = errorMessage(cause)
      return null
    } finally {
      operation.value = false
    }
  }

  void refreshCatalog()
  return { catalog, selected, view, editor, hasTask, active, recipient, runtime, hasReceipt, inFlight, operation, errors, catalogError, lastSeen,
    optimisticRounds, profileOwner, channelOwner, choose, openOverview, refreshCatalog, open, changeCatalog, changeConversation, changeDraft, saveDraft,
    send, stop, verifyStop, stopRequests, verifyReceipt, updateRound, pendingReceipts, pendingRequestId, reconcileOverviewReceipts,
    rememberReceipt, changeTaskDetails, appendDraftImage, sessionBlocked, saveConversation, branchConversation, saveAssistantAvatar, avatarError }
}
