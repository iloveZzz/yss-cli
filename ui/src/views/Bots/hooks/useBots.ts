import { channelInfoQuery, plainChannelDraft } from '@yss/protocol/contracts/bot-channel-info.js'
import type { ArchiveItem, ArchiveResult } from '@yss/protocol/contracts/bot-archive-cleanup'
import { previewRecipients, type AudienceChoice, type AudiencePreview } from '@/services/workbench-matters'
import { channelDestination, memberRole, refersToMatter, replyTarget } from '@yss/protocol/contracts/bot-professional-routing.js'
import { computed, reactive, shallowRef, watch } from 'vue'
import { useDebounceFn, useEventListener, useStorage } from '@vueuse/core'
import { useRoute, useRouter } from 'vue-router'
import { ApiError, dshReadOnlyView, dshWorkbenchView, errorMessage, expired, pendingRequests } from '@/services/workbench'
import { cancelJob, getJob, terminalJob } from '@/services/workbench-platform'
import {
  askChannelInfo, previewAssistantDeletion, deleteAssistants, getBotHomeWorkspace, type BotSend,
  botPermissionLabels, selectChannelMember, type ChannelSuggestion, previewArchivedCleanup, deleteArchivedObjects, botSendScope, type BotHomeWorkspace, botCatalogCommand, botConversationCommand, checkBotReceipt, getBotCatalog, getBotConversation, sendBotTurn,
  type BotAvatarChoice, type BotCatalog, type BotComposerReference, type BotConversationView, type BotDraft, type BotOverviewSnapshot,
  type BotReference, type BotRound, type BotRuntime, type ConversationSummary, type UserImageAttachment
} from '@/services/workbench-bots'
import { useWorkbenchHomes } from '@/hooks/useWorkbenchHomes'
import { useBotDraftStore } from '@/stores/bot-draft'
import { useBotMatters } from './useBotMatters'
import { activeOverviewSessions } from '../schemas/overview-filter'
import { routeDifferences, type ChannelRoutePreview } from '../schemas/channel-route-review'
import { isClosedMatter, nameOf } from '../schemas/channel-matter'

interface Editor extends BotDraft {
  recipientIds: string[]
  resolved?: boolean
  confirmedTarget?: { id: string; version: number; text: string }
  reviewedRoute?: ChannelRoutePreview
  selectRecipient: boolean
  reviewDraft: boolean
  changes: number; saved: number; saving?: Promise<boolean>
}
type CachedDraft = Pick<Editor, 'recipientIds' | 'newMatter' | 'replyMatterId' | 'version' | 'text' | 'assistantId' | 'reference' | 'expectedDelivery' | 'composerReferences' | 'images'>
  & { selectRecipient?: boolean; reviewDraft?: boolean }
interface Receipt {
  requestId: string; grantId?: string | null; assistantId?: string
  createdAt?: string; projectId?: string; draftMatterId?: string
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

const editorKey = (id: string, matterId = '') => matterId ? id + ':' + matterId : id

function readDraft(view: BotConversationView, matterId: string): BotDraft {
  if (!matterId) return view.conversation.draft
  return view.conversation.matterDrafts?.[matterId] ?? { version: 0, text: '', assistantId: null, needsRecipient: false }
}

function recipients(draft: Pick<BotDraft, 'recipientIds' | 'assistantId'>) {
  return [...new Set(draft.recipientIds ?? (draft.assistantId ? [draft.assistantId] : []))]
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

function rejectedSettingsChange(error: unknown, sending = false) {
  return error instanceof ApiError && definitiveRejection(error) && error.status === 409 &&
    error.context.code === 'CONCURRENT_CHANGE' && (error.context.reason === 'conversationVersion' ||
      (sending && (error.context.reason === 'homeAvailability' || error.context.reason === 'runDefaults')))
}

export function runSettingsKey(c: BotConversationView['conversation']) {
  return JSON.stringify([c.id, c.ownerId, c.archived, c.delegationIsolated, c.contextStart, c.checkout,
    c.unavailableProject, c.runtime, c.permission, c.sandboxMode, c.guiControl, c.inheritance, c.grant])
}

export function deliveryRequirements(lines: readonly string[] = []) {
  return [...new Set(lines.map(line => line.trim()).filter(Boolean))]
}

export function useBots() {
  const route = useRoute()
  const router = useRouter()
  const { selectedHomeId } = useWorkbenchHomes()
  const draftStore = useBotDraftStore()
  const catalog = shallowRef<BotCatalog>()
  const selected = computed(() => typeof route.query.conversation === 'string' ? route.query.conversation : '')
  const view = shallowRef<BotConversationView>()
  const failedRead = shallowRef<{ id: string; message: string }>()
  const conversationReadError = computed(() => failedRead.value?.id === selected.value ? failedRead.value?.message ?? '' : '')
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
  const matters = useBotMatters(selected, computed(() => !!selected.value && (catalog.value?.catalog.channels.some(
    channel => channel.currentId === selected.value) || (view.value?.conversation.id === selected.value && !!channelOwner.value))), computed(() => !!view.value?.conversation.archived))
  const draftKey = computed(() => editorKey(selected.value, matters.currentId))
  const editor = computed(() => editors[draftKey.value])
  const selectedRecipients = computed(() => editor.value?.recipientIds ?? [])
  const invalidRecipients = computed(() => selectedRecipients.value.filter(id => !channelOwner.value?.settings.memberIds.includes(id)
    || !catalog.value?.catalog.assistants.some(bot => bot.id === id && !bot.archived)))
  const replyMatterId = computed(() => {
    const draft = editor.value
    if (!draft || draft.newMatter) return ''
    if (draft.replyMatterId) return draft.replyMatterId
    return view.value?.rounds.find(job => job.id === draft.reference?.roundId)?.bot.matterId ?? ''
  })
  const targetMatterId = computed(() => editor.value?.newMatter ? '' : replyMatterId.value || matters.currentId)
  const targetMatter = computed(() => matters.items.find(row => row.id === targetMatterId.value))
  const continuing = computed(() => !targetMatterId.value && !editor.value?.newMatter && !selectedRecipients.value.length
    && matters.unfinished.length > 0 && refersToMatter(editor.value?.text ?? '', channelOwner.value?.settings.routing?.enabled))
  const implicitMatter = computed(() => continuing.value && matters.unfinished.length === 1 ? matters.unfinished[0] : undefined)
  const hostId = computed(() => targetMatter.value?.hostId ?? implicitMatter.value?.hostId ?? channelOwner.value?.settings.coordinatorId ?? channelOwner.value?.settings.defaultAssistantId)
  const decision = shallowRef<ChannelSuggestion>()
  const selecting = shallowRef<AbortController>()
  const selector = computed(() => matters.capabilities.find(m => m.assistantId === hostId.value))
  const routeKey = computed(() => JSON.stringify([draftKey.value, editor.value?.text, editor.value?.changes, selectedRecipients.value,
    editor.value?.reference, editor.value?.newMatter, targetMatterId.value, channelOwner.value?.version, selector.value?.selectorTag]))
  function cancelDecision() {
    selecting.value?.abort()
    selecting.value = undefined
    decision.value = undefined
  }
  watch(routeKey, cancelDecision, { flush: 'sync' })
  const channelRoles = computed(() => {
    const settings = channelOwner.value?.settings
    return Object.fromEntries((catalog.value?.catalog.assistants ?? [])
      .filter(a => !a.archived && settings?.memberIds.includes(a.id))
      .map(({ id, settings: bot }) => [id, settings?.coordinationOnlyIds?.includes(id) ? 'coordinator'
        : memberRole(settings?.routing?.enabled, bot.profile, settings?.memberDuties?.[id], bot.name, bot.title)]))
  })
  const lookup = (id: string) => matters.capabilities.find(member => member.assistantId === id)
  function memberName(id: string) {
    const members = catalog.value?.catalog.assistants.filter(item => channelOwner.value?.settings.memberIds.includes(item.id)) ?? []
    return nameOf(id, members)
  }
  function routeQueue(text: string, selectedId: string) {
    const settings = channelOwner.value?.settings
    const route = channelDestination(text, [], channelRoles.value, false, lookup,
      { routing: settings?.routing, hostId: hostId.value, defaultId: settings?.defaultAssistantId })
    const id = selectedId || (route.mode === 'answer' ? settings?.defaultAssistantId :
      route.mode === 'direct' && !route.independent ? route.id : undefined)
    const bot = catalog.value?.catalog.assistants.find(a => a.id === id && !a.archived)
    const cap = id && lookup(id)
    if (!id || !bot || !cap || !cap.deliveryTag || cap.blocked) return { label: '请为队列选择一位只读答复人' }
    return { recipient: { assistantId: id, expectedRuntime: bot.settings.runtime, deliveryTag: cap.deliveryTag,
      expectedChannelProject: cap.projectId || 'no_project', expectedDefaultId: !selectedId && route.mode === 'answer' ? id : undefined },
      label: [memberName(id), cap.service, cap.projectName || cap.projectId || '仅材料'].join(' · ') }
  }
  const channelProject = shallowRef('')
  const infoQuery = computed(() => {
    const draft = editor.value
    const current = view.value
    if (!draft || !current || current.conversation.id !== selected.value || current.conversation.archived ||
        !channelOwner.value || current.contextSession?.invalidatedNeedsFresh || dshWorkbenchView.value || !current.channelAnswers || !plainChannelDraft(draft) ||
        targetMatterId.value || channelProject.value || continuing.value || active.value || inputPending.value) return
    const prior = current.channelAnswers.at(-1)
    const latest = current.rounds.at(-1)
    return channelInfoQuery(draft.text, prior && (!latest || prior.createdAt >= latest.createdAt) ? prior : undefined)
  })
  function previewRoute(ids: string[]) {
    const settings = channelOwner.value?.settings
    return channelDestination(editor.value?.text ?? '', ids, channelRoles.value,
      !!targetMatterId.value || !!editor.value?.newMatter || (!ids.length && continuing.value),
      lookup, { routing: settings?.routing, hostId: hostId.value, defaultId: settings?.defaultAssistantId, images: !!editor.value?.images?.length,
        follow: replyTarget(view.value?.rounds ?? [], view.value?.conversation.contextStart, editor.value?.reference ?? undefined, lookup) })
  }
  const intent = computed(() => {
    if (infoQuery.value) return { mode: 'answer', reason: '工作台直接答复', readOnly: true } as ReturnType<typeof channelDestination>
    const route = previewRoute(selectedRecipients.value)
    if (route.pending && decision.value?.kind === 'direct' && decision.value.member) {
      const id = decision.value.member
      const member = lookup(id)
      if (member && !member.blocked && member.deliveryTag === decision.value.scope)
        return { ...route, mode: 'direct' as const, id, pending: false, readOnly: true, reason: '辅助判断 · 只读' }
      return { ...route, pending: false, reason: '建议的接收范围已变化，请手动点名。' }
    }
    if (route.pending && decision.value) {
      route.pending = false
      route.reason = decision.value.kind === 'coordinate' ? '建议由主持协调，请确认是否另建事项。'
        : decision.value.kind === 'resume' ? '请先选择要继续的事项。' : '问题发生在哪个环节？请补充说明或直接点名。'
    }
    if (continuing.value && matters.unfinished.length > 1) route.chooseMatter = true
    return route
  })
  const opinionSource = computed(() => {
    if (!channelOwner.value?.settings.routing?.enabled || !matters.canManage || selectedRecipients.value.length ||
        intent.value.mode !== 'coordinate' || !selector.value?.deliveryTag || selector.value.blocked) return
    const history = view.value?.rounds ?? []
    const quote = editor.value?.reference?.roundId
    const source = quote ? history.find(r => r.id === quote) : history.findLast(r => r.bot.consultation)
    const group = source?.bot.consultation
    if (!group || source.bot.contextStart !== view.value?.conversation.contextStart ||
        (!quote && !/意见|上面|上述|两份|两人|刚才|汇总|合成|综合/.test(editor.value?.text ?? ''))) return
    const entries = group.members.map(id => {
      const answer = history.findLast(r => r.bot.consultation?.root === group.root && r.bot.assistantId === id)
      const cap = matters.capabilities.find(m => m.assistantId === id)
      const available = answer && ['completed', 'succeeded'].includes(String(answer.status)) &&
        !cap?.blocked && cap?.deliveryTag === group.scopes[id]
      return { id, roundId: available ? answer.id : '', name: answer && cap ? memberName(id) : answer?.bot.assistantName ?? '待核对成员' }
    })
    return { root: group.root, entries, hostTag: selector.value.deliveryTag,
      prompt: history.find(r => r.id === group.root)?.bot.prompt.slice(0, 80) }
  })
  const sharedAnswers = shallowRef<string[]>([])
  watch([routeKey, () => JSON.stringify(opinionSource.value)], () => { sharedAnswers.value = [] }, { flush: 'sync' })
  function toggleOpinion(roundId: string) {
    sharedAnswers.value = sharedAnswers.value.includes(roundId)
      ? sharedAnswers.value.filter(id => id !== roundId) : [...sharedAnswers.value, roundId]
  }
  const sharing = computed(() => opinionSource.value && ({ root: opinionSource.value.root, hostTag: opinionSource.value.hostTag,
    roundIds: opinionSource.value.entries.map(row => row.roundId).filter(id => id && sharedAnswers.value.includes(id)) }))
  const canSelect = computed(() => intent.value.pending && !editor.value?.continuation && !editor.value?.reference &&
    !editor.value?.composerReferences?.length && !/[\r\n\u2028\u2029]/u.test(editor.value?.text.trim() ?? '') && !!selector.value?.selectorTag &&
    selector.value.selectorTag === channelOwner.value?.settings.routing?.selectorGrant && matters.canManage && !selecting.value)
  const resolvedRecipient = computed(() => infoQuery.value ? undefined :
    intent.value.mode === 'clarify' ? (selectedRecipients.value.length === 1 ? selectedRecipients.value[0] : undefined) : intent.value.id ??
    (intent.value.mode === 'coordinate' ? hostId.value : channelOwner.value?.settings.defaultAssistantId))
  const recipientUnassigned = computed(() => !!resolvedRecipient.value &&
    !!channelOwner.value?.settings.unassignedMemberIds?.includes(resolvedRecipient.value))
  const effectiveChannelProject = computed(() => {
    const main = view.value?.conversation.checkout?.projectId
    if (recipientUnassigned.value || !main || (targetMatter.value ?? implicitMatter.value)?.projectId === '') return 'no_project'
    if (intent.value.mode === 'coordinate') return main
    const id = resolvedRecipient.value
    const override = id && channelOwner.value?.settings.memberProjects?.[id]
    if (channelOwner.value?.settings.memberProjectDefault === 'channel') return channelProject.value || override || main
    return channelProject.value || override || matters.projectOptions.find(p => p.assistantId === id && p.effective)?.projectId || main
  })
  watch([draftKey, resolvedRecipient, recipientUnassigned, () => intent.value.mode, () => !!intent.value.independent], () => { channelProject.value = '' }, { flush: 'sync' })
  const selectionRequired = shallowRef<string[]>()
  const conflictingMatter = computed(() => !editor.value?.resolved && !!replyMatterId.value && !!matters.currentId
    && replyMatterId.value !== matters.currentId)
  // A model override belongs only to the reviewed retry. Never persist it on a channel member.
  const retryKey = computed(() => {
    const { id, retryRound } = intent.value
    if (!id || !retryRound || !matters.canManage || dshWorkbenchView.value || lookup(id)?.host !== 'pi') return ''
    return JSON.stringify([draftKey.value, id, retryRound, lookup(id)?.deliveryTag, effectiveChannelProject.value])
  })
  const retryModel = shallowRef<BotRuntime['model']>(null)
  watch(retryKey, () => { retryModel.value = null }, { flush: 'sync' })
  function chooseRetryModel(model: BotRuntime['model']) {
    if (!retryKey.value || !model || routeChanged.value) return
    retryModel.value = model
    reviewRoute()
  }
  const dispatchRoute = computed<ChannelRoutePreview | undefined>(() => {
    const channel = channelOwner.value
    const conv = view.value?.conversation
    if (!channel || !conv || conv.id !== selected.value || (targetMatterId.value && !targetMatter.value)) return
    const settings = channel.settings
    const route = intent.value
    if (infoQuery.value) return {
      destination: '工作台 · 频道信息', members: [], coordination: '', policy: '本机查询',
      access: '只读', project: '当前频道', projectKey: conv.id, source: infoQuery.value.followId ?? '',
    }
    const professional = !!settings.routing?.enabled
    const coordinate = !!targetMatterId.value || route.mode === 'coordinate'
    const single = resolvedRecipient.value
    const ids = route.independent ?? (single ? [single] : [])
    const projectName = (id?: string | null) => !id || id === 'no_project' ? '仅本次材料'
      : catalog.value?.projects.find(p => p.id === id)?.name || '工程待核对'
    const assistants = new Map(catalog.value?.catalog.assistants.map(item => [item.id, item]))
    const members = ids.map(id => {
      const bot = assistants.get(id)
      const cap = lookup(id)
      const eligible = !!bot && !bot.archived && settings.memberIds.includes(id)
      const scope = JSON.stringify([eligible, cap?.deliveryTag, bot?.version,
        settings.memberProjects?.[id], !!settings.unassignedMemberIds?.includes(id)])
      const override = retryModel.value
      const service = override ? override.provider + '/' + override.id : cap?.service || '服务待核对'
      return { id, scope, name: eligible ? memberName(id) : '不可用成员', service,
        project: route.independent ? cap?.projectName || projectName(cap?.projectId) : projectName(effectiveChannelProject.value) }
    })
    const capability = single && lookup(single)
    const names = members.map(m => m.name).join('、')
    const destination = route.independent ? '分别答复 · ' + names
      : route.mode === 'coordinate' ? (targetMatter.value || implicitMatter.value ? '原事项' : '新事项') + ' · ' + names + '主持'
      : !single ? '待判断' : route.mode === 'answer' ? '一般答复 · ' + names : names
    // Potential participants are part of the coordination check, never present them as direct recipients.
    const coordination = coordinate ? JSON.stringify([hostId.value, targetMatterId.value || implicitMatter.value?.id,
      [...settings.memberIds].sort().map(id => [id, assistants.get(id)?.version, assistants.get(id)?.archived,
        settings.memberProjects?.[id], !!settings.unassignedMemberIds?.includes(id)])]) : ''
    // The first roster request may still be in flight when the user presses
    // Enter. A missing roster is not a previous recipient or a permission.
    const awaitingRoster = professional && matters.summaryOnly && !matters.capabilities.length &&
      !members.length && !selectedRecipients.value.length ? (channel.version ?? 0) : undefined
    return { destination, members, coordination, awaitingRoster, policy: professional ? '自动选择' : '原有方式',
      access: settings.channelReadOnly ? '频道只读' : route.readOnly ? '只读咨询'
        : !single ? '待判断' : coordinate ? '按事项授权' : effectiveChannelProject.value === 'no_project' ? '仅材料，只读'
        : capability && capability.projectId !== effectiveChannelProject.value ? '临时工程只读'
        : capability ? botPermissionLabels[capability.permission] : '发送时核对',
      project: route.independent ? '各成员工程' : projectName(effectiveChannelProject.value),
      projectKey: JSON.stringify([conv.checkout?.projectId, conv.checkout?.identity ?? conv.checkout?.digest,
        route.independent ? undefined : effectiveChannelProject.value]),
      permission: conv.permission ?? undefined,
      source: route.retryRound ?? route.followRound ?? '' }
  })
  const routeReview = computed(() => {
    const draft = editor.value
    const route = dispatchRoute.value
    const changes = routeDifferences(draft?.reviewedRoute, route)
    return { changes, confirm: () => {
      if (draft && draft === editor.value && route === dispatchRoute.value) draft.reviewedRoute = route
    } }
  })
  const routeChanged = computed(() => routeReview.value.changes.length > 0)
  function reviewRoute() {
    if (editor.value) editor.value.reviewedRoute = dispatchRoute.value
  }
  const multipleWhileTaken = computed(() => !!targetMatter.value?.takenOver && selectedRecipients.value.length > 1)
  const inputPending = computed(() => pendingRequests.value.some(item => view.value?.rounds.some(round =>
    item.path === '/api/jobs/' + encodeURIComponent(round.id) + '/input')))
  const canSyncOnSend = computed(() => !channelOwner.value && !view.value?.conversation.delegationIsolated && !dshWorkbenchView.value)
  const canSend = computed(() => !view.value?.conversation.inheritance?.pending.length &&
    (!view.value?.conversation.inheritance?.needsSync || canSyncOnSend.value) &&
    !inputPending.value && !expired.value && !dshReadOnlyView.value && !matters.stalled && (!channelOwner.value
    || (matters.canCoordinate && !matters.busy && !invalidRecipients.value.length && !routeChanged.value && !multipleWhileTaken.value
      && (!matters.currentId || !!matters.current)
      && (!targetMatterId.value || !!targetMatter.value && !isClosedMatter(targetMatter.value) && targetMatter.value.status !== 'stopping'))))
  const hasTask = computed(() =>
    !!editor.value?.text.trim()
    || !!editor.value?.composerReferences?.some(ref => ref.kind === 'skill')
    || !!editor.value?.images?.length,
  )
  watch([editor, dispatchRoute, hasTask, selectedRecipients], ([draft, route, task, ids]) => {
    if (!draft || !route) return
    const before = draft.reviewedRoute
    // An explicit mention can resolve before its initial capability request returns.
    // Keep a previously acknowledged route intact when a later refresh is in flight.
    if (!before && ids.length === 1 && !lookup(ids[0]!) && channelOwner.value?.settings.routing?.enabled) return
    if (!task && !ids.length) draft.reviewedRoute = undefined
    else if (!before || (before.awaitingRoster !== undefined && before.awaitingRoster === (channelOwner.value?.version ?? 0) &&
        matters.canManage && route.awaitingRoster === undefined && before.policy === route.policy &&
        before.projectKey === route.projectKey && before.permission === route.permission && !ids.length &&
        !draft.reference && !draft.images?.length && !draft.composerReferences?.length && !draft.expectedDelivery?.length &&
        route.members.length === 1 && intent.value.mode === 'direct' && intent.value.readOnly && !intent.value.followRound && !intent.value.retryRound &&
        !intent.value.independent && !decision.value)) draft.reviewedRoute = route
  }, { flush: 'pre' })
  const active = computed(() => view.value?.rounds.find(job => !terminalJob(job.status)))
  // A sibling starts after the previous job settles. The ordinary job stream only follows
  // the current job id. Refresh the roster across this gap without resubmitting a turn.
  const waitingGroup = computed(() => {
    if (active.value || !view.value || view.value.conversation.archived) return ''
    const rows = view.value.rounds
    const last = rows.at(-1)
    const group = last?.bot.consultation
    if (!group || !last || group.attempt || ['stopped', 'canceled', 'cancelled'].includes(last.status)) return ''
    const root = rows.find(row => row.id === group.root)?.bot.consultation
    const seen = new Set(rows.filter(row => row.bot.consultation?.root === group.root).map(row => row.bot.assistantId))
    return root && root.members.some(id => !seen.has(id) && !root.holds?.[id]) ? last.id : ''
  })
  watch(waitingGroup, (last, _, cleanup) => {
    if (!last) return
    const id = selected.value
    let stopped = false
    let timer: ReturnType<typeof setTimeout>
    const refresh = async (count: number) => {
      if (stopped || waitingGroup.value !== last || id !== selected.value) return
      await open(id)
      if (!stopped && count < 6) timer = setTimeout(() => void refresh(count + 1), 500 + 300 * count)
    }
    timer = setTimeout(() => void refresh(0), 200)
    cleanup(() => { stopped = true; clearTimeout(timer) })
  })
  const recipient = computed(() => {
    if (!channelOwner.value) return profileOwner.value?.archived ? undefined : profileOwner.value
    if (channelOwner.value.archived) return undefined
    if (editor.value?.needsRecipient) return undefined
    const named = resolvedRecipient.value
    if (!named || !channelOwner.value.settings.memberIds.includes(named)) return undefined
    return catalog.value?.catalog.assistants.find(bot => bot.id === named && !bot.archived)
  })
  const pendingRequestId = computed(() => receipts[selected.value]?.requestId)
  const hasReceipt = computed(() => !!pendingRequestId.value)
  const runtime = computed(() => {
    const base = recipient.value?.settings.runtime
    if (!channelOwner.value) return view.value?.conversation.runtime ?? base
    return base && retryKey.value && retryModel.value ? { ...base, model: retryModel.value } : base
  })
  const operation = shallowRef(false)
  let catalogRequest = 0
  let conversationRead = 0

  const localDraftKey = (id: string) => (dshWorkbenchView.value ? 'yss.bot.dsh.draft.' : 'yss.bot.draft.') + id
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
      version: draft.version, text: draft.text, assistantId: draft.assistantId, recipientIds: draft.recipientIds,
      replyMatterId: draft.replyMatterId, newMatter: draft.newMatter,
      reference: draft.reference, expectedDelivery: draft.expectedDelivery,
      composerReferences: draft.composerReferences,
      images: draft.images ?? [],
      selectRecipient: draft.selectRecipient, reviewDraft: draft.reviewDraft,
    } satisfies CachedDraft)
  }

  // Both channel input modes use the original draft transport. Keep the other
  // mode parked locally, including its recipient and references, until restored.
  function switchChannelDraft(fresh: boolean) {
    const draft = editor.value
    if (!draft || !channelOwner.value || matters.currentId || draft.reviewDraft || fresh === !!draft.newMatter) return
    const key = selected.value
    const slot = (isNew: boolean) => localDraftKey(key + (isNew ? ':new' : ':channel'))
    cacheDraft(key + (fresh ? ':channel' : ':new'), draft)
    const previous = readLocal<CachedDraft>(slot(fresh))
    Object.assign(draft, {
      recipientIds: previous?.recipientIds ?? [], replyMatterId: previous?.replyMatterId,
      newMatter: fresh || undefined, reference: previous?.reference ?? null,
      expectedDelivery: previous?.expectedDelivery ?? [], images: previous?.images ?? [],
      composerReferences: previous?.composerReferences ?? [], reviewedRoute: undefined,
      confirmedTarget: undefined, intakeId: undefined, continuation: undefined,
      selectRecipient: !!previous?.selectRecipient, resolved: false, needsRecipient: false,
    })
    selectionRequired.value = undefined
    changeDraft(previous?.text ?? '', previous?.assistantId ?? null)
    reviewRoute()
    writeLocal(slot(fresh), undefined)
  }

  function choose(id: string) {
    if (selected.value === id) return
    if (selected.value) void saveDraft(selected.value)
    return router.replace({ name: 'workbench-bots', query: id ? { conversation: id } : {} })
  }

  async function chooseMatter(id: string, matterId = '') {
    const previous = selected.value
    const key = draftKey.value
    if (previous && editor.value && !view.value?.conversation.archived && !dshReadOnlyView.value) {
      await saveDraft(previous)
      if (draftKey.value !== key) return
    }
    await router.replace({ name: 'workbench-bots', query: { conversation: id, matter: matterId || undefined } })
  }

  function openOverview(section?: string) {
    if (selected.value) void saveDraft(selected.value)
    return router.replace({ name: 'workbench-bots', query: section ? { section } : {} })
  }

  async function refreshCatalog() {
    const call = ++catalogRequest
    try {
      const data = await getBotCatalog(undefined, true)
      if (expired.value || call !== catalogRequest || data.catalog.version < (catalog.value?.catalog.version ?? 0)) return
      catalog.value = data
      catalogError.value = ''
      return data
    } catch (cause) {
      if (call === catalogRequest) {
        if (catalog.value) catalog.value = { ...catalog.value, replies: undefined }
        catalogError.value = errorMessage(cause)
      }
    }
  }

  function applyView(id: string, data: BotConversationView, freshRead = false) {
    if (data.conversation.id !== id) return
    const pending = receipts[id] ?? readReceipt(receiptKey(id))
    if (pending && data.rounds.some(round => round.requestId === pending.requestId)) forgetReceipt(id, pending.requestId)
    if (data.rounds.some(round => round.id === stopRequests[id] && terminalJob(round.status))) finishStop(id)
    if (selected.value === id) {
      const prior = view.value
      if (!freshRead && data.channelAnswers === undefined && prior?.channelAnswers && prior.conversation.id === id &&
          prior.conversation.contextStart === data.conversation.contextStart && !data.conversation.archived &&
          !data.contextSession?.invalidatedNeedsFresh && matters.canManage)
        data = { ...data, channelAnswers: prior.channelAnswers }
      // Mutation responses can omit the desktop-only pending list.
      view.value = !data.intakes && prior?.conversation.id === id && matters.canManage &&
        prior.conversation.contextStart === data.conversation.contextStart && !data.conversation.archived
        ? { ...data, intakes: prior.intakes, intakeVersion: prior.intakeVersion, continuationHistory: prior.continuationHistory, continuationHeads: prior.continuationHeads } : data
      if (!data.conversation.archived && lastSeen[data.conversation.ownerId] !== id) {
        lastSeen[data.conversation.ownerId] = id
        writeLocal('yss.bot.lastSeen', lastSeen)
      }
    }
    hydrateDraft(id, data.conversation.draft)
    for (const [matterId, draft] of Object.entries(data.conversation.matterDrafts ?? {})) {
      hydrateDraft(editorKey(id, matterId), draft)
    }
    if (id === selected.value && matters.currentId && !data.conversation.matterDrafts?.[matters.currentId])
      hydrateDraft(draftKey.value, readDraft(data, matters.currentId))
  }

  watch(draftKey, () => {
    selectionRequired.value = undefined
    if (view.value?.conversation.id === selected.value && !editor.value)
      hydrateDraft(draftKey.value, readDraft(view.value, matters.currentId))
  }, { flush: 'sync' })

  function hydrateDraft(id: string, draft: BotDraft) {
    const record = editors[id]
    const cached = !record && !dshReadOnlyView.value
      ? readLocal<CachedDraft>(localDraftKey(id)) : undefined
    if (!record) {
      const restore = cached && (cached.text !== draft.text || cached.assistantId !== draft.assistantId || cached.selectRecipient
        || JSON.stringify(recipients(cached)) !== JSON.stringify(recipients(draft))
        || cached.newMatter !== draft.newMatter || cached.replyMatterId !== draft.replyMatterId
        || JSON.stringify(cached.reference ?? null) !== JSON.stringify(draft.reference ?? null)
        || JSON.stringify(cached.expectedDelivery ?? []) !== JSON.stringify(draft.expectedDelivery ?? [])
        || JSON.stringify(cached.composerReferences ?? []) !== JSON.stringify(draft.composerReferences ?? [])
        || JSON.stringify(cached.images ?? []) !== JSON.stringify(draft.images ?? [])) ? cached : undefined
      const reviewDraft = !!restore && (restore.reviewDraft === true || restore.version !== draft.version)
      editors[id] = { intakeId: draft.intakeId, continuation: draft.continuation, version: draft.version, text: restore?.text ?? draft.text,
        recipientIds: recipients(restore ?? draft), newMatter: (restore ?? draft).newMatter, replyMatterId: (restore ?? draft).replyMatterId,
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
    } else if (!record.saving && record.changes === record.saved && draft.version >= record.version) {
      Object.assign(record, draft, { intakeId: draft.intakeId, continuation: draft.continuation, recipientIds: recipients(draft), newMatter: draft.newMatter, replyMatterId: draft.replyMatterId,
        reference: draft.reference, expectedDelivery: draft.expectedDelivery, composerReferences: draft.composerReferences ?? [], images: draft.images ?? [] })
      draftStore.hydrateFromServerIfClean(id, draft.text, draft.version)
    } else if (draft.needsRecipient && !record.selectRecipient) {
      record.needsRecipient = true
    }
  }

  async function open(id: string, signal?: AbortSignal) {
    if (id !== selected.value || expired.value || signal?.aborted) return
    const request = ++conversationRead
    failedRead.value = undefined
    if (!view.value) errors[id] = ''
    const stillCurrent = () => request === conversationRead && !expired.value && !signal?.aborted && selected.value === id
    try {
      let data = await getBotConversation(id, signal)
      if (!stillCurrent()) return
      if (data.conversation.inheritance?.needsSync && !dshWorkbenchView.value && !dshReadOnlyView.value &&
          data.rounds.every(round => terminalJob(round.status))) {
        try {
          const synced = await botConversationCommand({ action: 'syncRunSettings', id, version: data.conversation.version })
          if (!stillCurrent()) return
          data = data.intakes && !synced.intakes ? await getBotConversation(id, signal) : synced
        } catch (cause) {
          if (!stillCurrent()) return
          data = await getBotConversation(id, signal)
          if (!stillCurrent()) return
          if (data.conversation.inheritance?.needsSync) {
            applyView(id, data)
            throw cause
          }
        }
        if (!stillCurrent()) return
      }
      applyView(id, data, true)
      errors[id] = ''
    } catch (cause) {
      if (!stillCurrent()) return
      if (cause instanceof ApiError && [401, 403, 404, 410].includes(cause.status)) view.value = undefined
      const message = errorMessage(cause)
      failedRead.value = { id, message }
      errors[id] = message
    }
  }

  watch([selected, expired], ([id, sessionExpired], _, onCleanup) => {
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    view.value = undefined
    failedRead.value = undefined
    if (!id || sessionExpired) return
    writeLocal('yss.bot.lastConversation', id)
    const request = readReceipt(receiptKey(id))
    if (request) receipts[id] = request
    void open(id, controller.signal)
  }, { immediate: true })

  const receiving = shallowRef(false)
  async function moveIntake(fields: Record<string, unknown>) {
    const id = selected.value
    const record = editor.value
    const separate = fields.operation === 'continue' || fields.operation === 'queue' || fields.operation === 'cancel'
    if (receiving.value || !record || !channelOwner.value || !matters.canManage || matters.currentId ||
        !separate && (hasReceipt.value || record.reviewDraft) || inFlight.has(id) || view.value?.conversation.archived) return
    receiving.value = true
    const changes = record.changes
    errors[id] = ''
    try {
      if (!separate && (!await saveDraft(id) || id !== draftKey.value || changes !== record.changes || record.saved !== changes)) return
      const version = record.version
      const data = await botConversationCommand({ ...fields, action: 'channelIntake', id, version })
      if (id !== draftKey.value) return
      ++conversationRead
      applyView(id, data)
      if (separate) return data
      if (record.changes !== changes) {
        record.reviewDraft = true
        cacheDraft(id, record)
        errors[id] = '保留了接收期间的编辑，请核对后另发。'
        return
      }
      if (version === data.conversation.draft.version) return data
      record.selectRecipient = false
      record.resolved = false
      record.confirmedTarget = undefined
      record.reviewedRoute = undefined
      writeLocal(localDraftKey(id), undefined)
      reviewRoute()
      return data
    } catch (cause) {
      if (id === selected.value) await open(id)
      errors[id] = errorMessage(cause)
    } finally { receiving.value = false }
  }

  const debounceDraft = useDebounceFn((id: string, matterId: string) => saveDraft(id, false, matterId), 500)

  function chooseRecipients(ids: string[], text = editor.value?.text ?? '') {
    const draft = editor.value
    if (!draft || view.value?.conversation.archived || dshReadOnlyView.value) return
    draft.recipientIds = [...new Set(ids)]
    reviewRoute()
    changeDraft(text, draft.recipientIds.length === 1 ? draft.recipientIds[0] : null, true)
  }

  function resolveMatter(matterId: string, newMatter = false, text = editor.value?.text ?? '', ids = selectedRecipients.value) {
    const draft = editor.value
    if (!draft || !channelOwner.value || view.value?.conversation.archived || dshReadOnlyView.value) return
    const referenceMatter = view.value?.rounds.find(row => row.id === draft.reference?.roundId)?.bot.matterId
    if (newMatter || (referenceMatter && referenceMatter !== matterId)) draft.reference = null
    draft.newMatter = newMatter || undefined
    draft.replyMatterId = matterId || undefined
    draft.resolved = true
    const chosen = matters.unfinished.find(row => row.id === matterId)
    draft.confirmedTarget = chosen ? { id: chosen.id, version: chosen.version, text } : undefined
    selectionRequired.value = undefined
    errors[selected.value] = ''
    chooseRecipients(ids, text)
  }

  function changeDraft(text: string, assistantId = editor.value?.assistantId ?? null, selectRecipient = false) {
    const id = selected.value
    const record = editor.value
    if (!record || view.value?.conversation.archived || dshReadOnlyView.value) return
    // Editing a request can legitimately change the inferred recipient. Keep external changes pending.
    const updateRoute = record.text !== text && (!routeChanged.value ||
      !!decision.value && !record.reviewedRoute?.members.length)
    if (record.text !== text) record.confirmedTarget = undefined
    record.text = text
    if (!text.trim() && !record.images?.length) { record.intakeId = undefined; record.continuation = undefined }
    record.assistantId = assistantId
    if (selectRecipient) {
      if (assistantId) record.recipientIds = [assistantId]
      record.selectRecipient = true
      record.needsRecipient = false
    }
    record.changes++
    if (updateRoute) reviewRoute()
    const current = view.value
    if (current?.conversation.grant && current.conversation.grant.assistantId !== (recipient.value?.id ?? '')) {
      view.value = { ...current, conversation: { ...current.conversation, grant: null } }
    }
    cacheDraft(draftKey.value, record)
    draftStore.updateLocal(draftKey.value, text, record.version)
    void debounceDraft(id, matters.currentId)
  }

  function appendDraftImage(id: string, attachment: UserImageAttachment, maxCount: number, matterId = '') {
    const key = editorKey(id, matterId)
    const record = editors[key]
    if (!record) return
    const current = record.images ?? []
    if (current.some(item => item.mediaId === attachment.mediaId)) return
    record.images = [...current, attachment].slice(0, maxCount)
    record.changes++
    cacheDraft(key, record)
    if (key !== draftKey.value) void saveDraft(id, false, matterId)
    else void debounceDraft(id, matterId)
  }

  function changeTaskDetails(details: { reference?: BotReference | null; expectedDelivery?: string[]; text?: string
    composerReferences?: BotComposerReference[]; images?: UserImageAttachment[] }) {
    const record = editor.value
    if (!record || view.value?.conversation.archived || dshReadOnlyView.value) return
    if ('reference' in details) {
      record.confirmedTarget = undefined
      record.reference = details.reference
      record.replyMatterId = undefined
      record.resolved = false
      record.newMatter = undefined
      reviewRoute()
    }
    if (details.expectedDelivery) record.expectedDelivery = details.expectedDelivery
    if (details.composerReferences) record.composerReferences = details.composerReferences
    if (details.images) record.images = details.images
    changeDraft(details.text ?? record.text)
  }

  // A native maxlength silently drops the end of a pasted instruction. Keep the
  // complete editor value and enforce both existing limits before saving or dispatching.
  function fitsDraft(id: string, text: string) {
    if (text.length <= 32000 && new TextEncoder().encode(text).byteLength <= 32768) return true
    errors[id] = '草稿超出 32,000 字符或 32 KiB 上限，尚未发送或保存到工作台。文字和附件仍在编辑区，请拆分后再发送。'
    return false
  }

  async function saveDraft(id: string, reviewed = false, matterId = selected.value === id ? matters.currentId : ''): Promise<boolean> {
    const key = editorKey(id, matterId)
    const record = editors[key]
    if (!record) return false
    while (record.saving) {
      if (!await record.saving) return false
    }
    if (record.reviewDraft && !reviewed) return false
    if (dshReadOnlyView.value || expired.value || (id === selected.value && view.value?.conversation.archived)) return true
    if (record.changes === record.saved) return true
    if (!fitsDraft(id, record.text)) return false
    const changes = record.changes
    const version = record.version
    const text = record.text
    const assistantId = record.assistantId
    const channelFields = matterId || (selected.value === id && channelOwner.value) || record.recipientIds.length
      ? { matterId: matterId || undefined, recipientIds: record.recipientIds, newMatter: record.newMatter, replyMatterId: record.replyMatterId }
      : {}
    const selectRecipient = record.selectRecipient
    const reference = record.reference ?? null
    const expectedDelivery = deliveryRequirements(record.expectedDelivery)
    const composerReferences = record.composerReferences ?? []
    const images = record.images ?? []
    const save = async () => {
      try {
        const data = await botConversationCommand({ action: 'saveDraft', id, version, text, assistantId, selectRecipient, ...channelFields,
          reference, expectedDelivery, composerReferences, images })
        const savedDraft = readDraft(data, matterId)
        record.version = savedDraft.version
        record.saved = changes
        if (selected.value === id && view.value) {
          const current = view.value.conversation
          const latest = data.conversation.version >= current.version ? data.conversation : current
          view.value = { ...view.value, conversation: latest }
        }
        if (key === draftKey.value) errors[id] = ''
        if (record.changes === record.saved) {
          record.selectRecipient = false
          record.reviewDraft = false
          record.needsRecipient = savedDraft.needsRecipient
          writeLocal(localDraftKey(key), undefined)
          const entry = draftStore.getOrCreate(key, record.text, record.version)
          entry.text = record.text
          entry.baseVersion = record.version
          entry.dirty = false
          entry.stalled = false
          entry.conflict = null
          entry.errorMessage = null
          entry.lastSavedAt = new Date().toISOString()
        } else cacheDraft(key, record)
        return true
      } catch (cause) {
        errors[id] = '草稿待保存。' + errorMessage(cause)
        const entry = draftStore.getOrCreate(key, record.text, record.version)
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
              serverVersion: readDraft(latest, matterId).version,
              serverText: readDraft(latest, matterId).text,
              detectedAt: new Date().toISOString(),
            }
            applyView(id, latest)
            // Keep the original revision in storage so a reload still offers the unsaved draft for review.
            cacheDraft(key, record)
            record.version = readDraft(latest, matterId).version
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
    const interrupted = justSettled && ['interrupted', 'recoveryRequired'].includes(job.status)
    view.value = { ...activeView, rounds: next,
      ...(interrupted ? { unreviewedRoundIds: [...(activeView.unreviewedRoundIds ?? []), job.id] } : {}) }
    if (justSettled) {
      const convId = job.bot.conversationId
      // Refresh occupancy and handoff revision with the canvas. Never replace an editor from this response.
      void getBotConversation(convId).then((res) => {
        const current = view.value
        if (selected.value !== convId || current?.conversation.id !== convId ||
            job.id !== current.rounds.at(-1)?.id || job.id !== res.rounds.at(-1)?.id ||
            res.conversation.id !== convId || res.conversation.version < current.conversation.version) return
        const source = job.bot.verificationSource && res.rounds.find(row => row.id === job.bot.verificationSource)
        const newerDraft = current.handoffDraft && res.handoffDraft &&
          current.handoffDraft.updatedAt > res.handoffDraft.updatedAt
        view.value = {
          ...current,
          // Finishing a turn can update the checkout or consume a grant. Carry
          // the new settings forward without hydrating over the next draft.
          ...(res.conversation.version > current.conversation.version ? { conversation: {
            ...res.conversation, draft: current.conversation.draft, matterDrafts: current.conversation.matterDrafts,
          } } : {}),
          ...(source ? { rounds: current.rounds.map(row => row.id === source.id && row.updatedAt <= source.updatedAt ? source : row) } : {}),
          canvases:res.canvases ?? current.canvases, contextSession:res.contextSession,
          ...(current.structuredInputs === activeView.structuredInputs && res.structuredInputs
            ? { structuredInputs: res.structuredInputs } : {}),
          handoffDraft:newerDraft ? current.handoffDraft : res.handoffDraft,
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
    const sourceKey = editorKey(id, job.bot.draftMatterId)
    const record = editors[sourceKey]
    const restoreChannel = record?.newMatter && !job.bot.draftMatterId && record.version === job.bot.draftVersion && record.changes === record.saved
    if (record && record.version === job.bot.draftVersion && record.changes === record.saved) {
      record.text = ''
      record.intakeId = undefined
      record.continuation = undefined
      record.confirmedTarget = undefined
      record.assistantId = null
      record.recipientIds = []
      if (selected.value === id) channelProject.value = ''
      record.newMatter = record.replyMatterId = undefined
      record.resolved = false
      record.reviewedRoute = undefined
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
    if (restoreChannel && data && selected.value === id && sourceKey === draftKey.value && editor.value &&
        !editor.value.text && readLocal(localDraftKey(id + ':channel'))) {
      editor.value.newMatter = true
      switchChannelDraft(false)
    }
    errors[id] = ''
    if (selected.value === id && job.bot.matterId) {
      await matters.refresh()
      if (sourceKey === draftKey.value && matters.items.some(item => item.id === job.bot.matterId))
        await chooseMatter(id, job.bot.matterId)
    }
  }

  const withdrawableRequest = shallowRef('')
  async function verifyReceipt(withdraw = false) {
    const id = selected.value
    const pending = receipts[id]
    if (!pending || inFlight.has(id) || withdraw && withdrawableRequest.value !== pending.requestId) return
    inFlight.add(id)
    withdrawableRequest.value = ''
    try {
      const receipt = await checkBotReceipt(id, pending.requestId, { withdraw })
      if (receipts[id]?.requestId !== pending.requestId) return
      if (receipt.state === 'accepted') await accept(id, receipt.job)
      else if (receipt.state === 'notAccepted') {
        await releaseRejectedReceipt(id, pending)
        errors[id] = '原请求未受理，草稿已保留。'
      } else if (receipt.canWithdraw) {
        withdrawableRequest.value = pending.requestId
        errors[id] = ''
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
    const sessions = activeOverviewSessions(catalog.value)
    const knownRequests = new Set(snapshot.items.flatMap(({ target }) => target.kind === 'conversation' && target.requestId
      ? [`${target.conversationId}:${target.requestId}`] : []))
    const projects = new Set(snapshot.projects.map(row => row.id))
    await Promise.allSettled(pending.map(async ([id, { requestId, projectId }]) => {
      if (!sessions.has(id) || inFlight.has(id) || (projectId && !projects.has(projectId))) return
      if (!knownRequests.has(`${id}:${requestId}`)) {
        const result = await checkBotReceipt(id, requestId, { signal, priority: 'low' })
        if (result.state !== 'accepted') return
      }
      if (signal.aborted || inFlight.has(id) || receipts[id]?.requestId !== requestId) return
      if (selected.value === id) await open(id, signal)
      else forgetReceipt(id, requestId)
    }))
  }

  const audiencePrompt = shallowRef<{ requestId: string; preview: AudiencePreview }>()
  const audienceKey = computed(() => JSON.stringify([draftKey.value, editor.value?.changes, editor.value?.text,
    selectedRecipients.value, targetMatterId.value, effectiveChannelProject.value, resolvedRecipient.value, sharing.value]))
  watch(audienceKey, () => { audiencePrompt.value = undefined }, { flush: 'sync' })

  async function suggest(id: string, workspace?: BotHomeWorkspace | null) {
    if (!canSelect.value || !canSend.value || !selector.value?.selectorTag || !editor.value) return
    const key = routeKey.value
    const tag = selector.value.selectorTag
    const controller = new AbortController()
    selecting.value = controller
    errors[id] = ''
    try {
      if (!await saveDraft(id) || key !== routeKey.value || controller.signal.aborted) return
      const answer = await selectChannelMember(id, editor.value.version, tag, controller.signal)
      if (controller.signal.aborted || key !== routeKey.value || !canSend.value) return
      decision.value = answer
      if (answer.kind === 'direct' && answer.member && answer.automatic && intent.value.id === answer.member &&
          channelOwner.value?.settings.routing?.textGrants?.[answer.member] === answer.scope) {
        reviewRoute()
        await send(workspace)
      }
    } catch (cause) {
      if (!controller.signal.aborted && key === routeKey.value) errors[id] = errorMessage(cause)
    } finally {
      if (selecting.value === controller) selecting.value = undefined
    }
  }

  async function sendInfo() {
    const id = selected.value
    const query = infoQuery.value
    const record = editor.value
    const version = channelOwner.value?.version ?? 0
    const changes = record?.changes
    if (!query || !record || record.reviewDraft || !canSend.value || sessionBlocked(id) || !matters.canManage) return
    inFlight.add(id)
    errors[id] = ''
    try {
      if (!await saveDraft(id) || editor.value !== record || changes !== record.changes ||
          record.changes !== record.saved || !canSend.value || !matters.canManage) return
      const conv = view.value?.conversation
      if (!conv || conv.id !== id || !infoQuery.value || infoQuery.value.followId !== query.followId ||
          (channelOwner.value?.version ?? 0) !== version) {
        errors[id] = '频道或追问对象已变化，请核对后再发送。'
        return
      }
      await askChannelInfo(id, { requestId: crypto.randomUUID(), prompt: record.text, version: conv.version,
        draftVersion: record.version, channelVersion: version, followId: query.followId })
      await open(id)
    } catch (cause) {
      // A lost response may already have consumed this draft. Re-read, never
      // fall back to sending the same text to a model.
      await open(id)
      if (editor.value === record && record.text) errors[id] = errorMessage(cause)
      if (cause instanceof ApiError && cause.status === 409) void refreshCatalog()
    } finally { inFlight.delete(id) }
  }

  async function send(workspace?: BotHomeWorkspace | null, audience?: AudienceChoice): Promise<void> {
    const hasHomeWorkspace = Boolean(workspace?.homeCount)
    const homeId = selectedHomeId.value
    const id = selected.value
    if (audiencePrompt.value && !audience || audience && !audiencePrompt.value) return
    if (!hasTask.value || active.value || hasReceipt.value || inFlight.has(id)) return
    if (channelOwner.value && (conflictingMatter.value || targetMatter.value && isClosedMatter(targetMatter.value))) {
      selectionRequired.value = conflictingMatter.value ? [replyMatterId.value, matters.currentId] : []
      return
    }
    if (infoQuery.value) return sendInfo()
    if (intent.value.chooseMatter) {
      selectionRequired.value = matters.unfinished.map(item => item.id)
      return
    }
    if (intent.value.pending) return suggest(id, workspace)
    if (!canSend.value || !recipient.value) return
    const key = draftKey.value
    const initialRecord = editor.value
    const draftMatterId = matters.currentId || undefined
    const matterId = targetMatterId.value || undefined
    const expectedHostId = matterId || intent.value.mode === 'coordinate' ? hostId.value : undefined
    const expectedChannelProject = channelOwner.value ? effectiveChannelProject.value : undefined
    const recipientIds = [...selectedRecipients.value]
    const initialConv = view.value?.conversation
    const initialBot = recipient.value
    const personal = canSyncOnSend.value
    const approvedOpinions = sharing.value
    const expectedRuntime = runtime.value
    const retryRoundId = intent.value.retryRound
    const expectedDefaultId = channelOwner.value && intent.value.mode === 'answer' ? channelOwner.value.settings.defaultAssistantId : undefined
    if (!initialRecord || !initialConv || !initialBot || initialConv.id !== id || initialConv.archived) return
    if (!fitsDraft(id, initialRecord.text)) return
    if ((initialConv.unavailableProject && !hasHomeWorkspace)) return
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
      if (!await saveDraft(id) || draftKey.value !== key || !canSend.value) return
      const record = editor.value
      const conv = view.value?.conversation
      const bot = recipient.value
      if (!record || !conv || !bot || conv.id !== id || conv.archived || record.changes !== record.saved) return
      if ((conv.unavailableProject && !hasHomeWorkspace)) return
      if (retryRoundId !== intent.value.retryRound || (!personal && JSON.stringify(expectedRuntime) !== JSON.stringify(runtime.value))) {
        errors[id] = '原任务或模型已变化，请核对后发送。'
        return
      }
      if (JSON.stringify(approvedOpinions) !== JSON.stringify(sharing.value) || bot.id !== initialBot.id || conv.checkout?.projectId !== initialConv.checkout?.projectId
        || (personal && (conv.checkout?.path !== initialConv.checkout?.path || homeId !== selectedHomeId.value))
        || (expectedHostId && hostId.value !== expectedHostId) || (expectedChannelProject && effectiveChannelProject.value !== expectedChannelProject) || (targetMatterId.value || undefined) !== matterId
        || JSON.stringify(recipientIds) !== JSON.stringify(selectedRecipients.value)) {
        errors[id] = '接手助手或工程已变化，请核对后发送。'
        return
      }
      const deliveryTags = channelOwner.value?.settings.routing?.enabled && !matterId && !record.newMatter &&
        intent.value.mode !== 'coordinate' ? Object.fromEntries((intent.value.independent ?? [bot.id]).map(member =>
          [member, matters.capabilities.find(m => m.assistantId === member)?.deliveryTag ?? ''])) : undefined
      if (deliveryTags && Object.values(deliveryTags).some(tag => !tag)) {
        errors[id] = '成员接收范围待核对，请刷新后再发送。'
        return
      }
      const requestId = audiencePrompt.value?.requestId ?? crypto.randomUUID()
      const confirmedMatterVersion = record.confirmedTarget && record.confirmedTarget.id === matterId && record.confirmedTarget.text === record.text
        ? record.confirmedTarget.version : undefined
      if (channelOwner.value && matters.canManage && !audience && (!channelOwner.value.settings.routing?.enabled || !!matterId || !!record.newMatter || intent.value.mode === 'coordinate')) {
        const original = audienceKey.value
        const preview = await previewRecipients(id, { requestId, prompt: record.text.trim(), recipientIds,
          matterId, newMatter: record.newMatter, confirmedMatterVersion })
        if (original !== audienceKey.value) return
        if (preview.needsConfirmation) {
          audiencePrompt.value = { requestId, preview }
          return
        }
      }
      audiencePrompt.value = undefined
      const body: BotSend = {
        retryRoundId, expectedDefaultId, deliveryTags, approvedOpinions, routeDecision: decision.value?.kind === 'direct' ? decision.value.id : undefined,
        ...(channelOwner.value ? { matterId, draftMatterId, newMatter: record.newMatter, recipientIds, expectedHostId,
          expectedChannelProject, channelProject: recipientUnassigned.value ? undefined : channelProject.value || undefined,
          confirmedMatterVersion, audience } : {}),
        requestId, prompt: record.text, assistantId: bot.id, version: conv.version, draftVersion: record.version,
        grantId: null,
        ...(record.composerReferences?.length ? { composerReferences: record.composerReferences } : {}),
        ...(record.images?.length ? { images: record.images } : {}),
      }
      const changes = record.changes
      const unchanged = () => draftKey.value === key && editor.value === record && record.changes === changes &&
        record.version === body.draftVersion && !record.reviewDraft && !hasReceipt.value && !active.value &&
        recipient.value?.id === bot.id && selectedHomeId.value === homeId && !view.value?.contextSession?.invalidatedNeedsFresh
      const checkTarget = (latest: BotConversationView) => {
        const next = latest.conversation
        if (next.id !== id || next.ownerId !== bot.id || next.archived || next.delegationIsolated ||
            latest.contextSession?.invalidatedNeedsFresh || next.draft.version !== body.draftVersion ||
            next.checkout?.projectId !== conv.checkout?.projectId || next.checkout?.path !== conv.checkout?.path ||
            next.contextStart !== conv.contextStart || next.unavailableProject || next.version < (view.value?.conversation.version ?? 0)) {
          throw new Error('接手助手、工程或草稿已变化，已保留本次输入。')
        }
      }
      for (let attempt = 0; attempt < 2; attempt++) {
        let current = conv
        if (personal && (attempt || conv.inheritance?.needsSync)) {
          let latest = await getBotConversation(id)
          if (!unchanged()) return
          checkTarget(latest)
          const plan = latest.conversation.inheritance
          if (plan?.needsSync && !plan.pending.length && latest.rounds.every(round => terminalJob(round.status))) {
            latest = await botConversationCommand({ action: 'syncRunSettings', id, version: latest.conversation.version })
            if (!unchanged()) return
            checkTarget(latest)
          }
          conversationRead++
          applyView(id, latest, true)
          current = latest.conversation
          if (!canSend.value || !unchanged() || current.inheritance?.needsSync) return
        }
        // A draft save can also return a newer version. Keep the scope and model in sync.
        if (personal && (attempt || workspace === undefined || current.version !== initialConv.version)) {
          workspace = await getBotHomeWorkspace(id, homeId)
          if (!unchanged() || !canSend.value) return
        }
        pending = {
          requestId, grantId: null, assistantId: bot.id, draftMatterId,
          createdAt: new Date().toISOString(), projectId: current.checkout?.projectId,
        }
        rememberReceipt(id, pending)
        let job: BotRound
        try {
          job = await sendBotTurn(id, {
            ...body, version: current.version, expectedRuntime: personal ? current.runtime ?? bot.settings.runtime : expectedRuntime,
            ...(!channelOwner.value ? botSendScope(workspace, homeId) : {}),
          })
        } catch (cause) {
          // Retry only an explicit pre-dispatch rejection. Unknown receipts,
          // changed recipients and channel authorizations keep their normal flow.
          if (!personal || attempt || !rejectedSettingsChange(cause, true)) throw cause
          await releaseRejectedReceipt(id, pending)
          pending = undefined
          if (!unchanged()) return
          continue
        }
        await accept(id, job)
        return
      }
    } catch (cause) {
      errors[id] = errorMessage(cause)
      if (!pending && cause instanceof ApiError && cause.context.code === 'MATTER_SELECTION_REQUIRED') {
        selectionRequired.value = String(cause.context.candidateIds || '').split(',').filter(Boolean)
      }
      if (pending && definitiveRejection(cause)) {
        try {
          await releaseRejectedReceipt(id, pending)
        } catch {
          // The original request remains available until its grant can be reconciled.
        }
        if (cause instanceof ApiError && cause.status === 409) {
          await Promise.all([refreshCatalog(), channelOwner.value && matters.refresh()])
          if (key === draftKey.value && cause.context.code === 'MATTER_SELECTION_REQUIRED') {
            selectionRequired.value = String(cause.context.candidateIds || '').split(',').filter(Boolean)
          }
        }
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

  const seenReplies = useStorage<Record<string, number>>('yss.bot.seenReplies', {})
  const favorites = useStorage<string[]>('yss.bot.favorites', [])

  async function removeDeletedConversations(ids: string[], owners: string[]) {
    const deleted = new Set(ids)
    const removed = new Set(owners)
    const keys = new Set([...Object.keys(editors), ...Object.keys(draftStore.drafts), ...ids])
    try {
      const prefix = localDraftKey('')
      for (const key of Object.keys(localStorage)) {
        if (key.startsWith(prefix)) keys.add(key.slice(prefix.length))
      }
    } catch { /* Browser storage may be unavailable. */ }
    for (const key of keys) {
      if (!deleted.has(key.split(':')[0]!)) continue
      delete editors[key]
      draftStore.clear(key)
      writeLocal(localDraftKey(key), undefined)
    }
    for (const id of deleted) {
      delete receipts[id]
      delete stopRequests[id]
      delete optimisticRounds[id]
      delete errors[id]
      delete seenReplies.value[id]
      writeLocal(receiptKey(id), undefined)
    }
    favorites.value = favorites.value.filter(id => !removed.has(id))
    for (const [owner, id] of Object.entries(lastSeen)) {
      if (removed.has(owner) || deleted.has(id)) delete lastSeen[owner]
    }
    writeLocal('yss.bot.lastSeen', lastSeen)
    writeLocal(stopKey, stopRequests)
    if (deleted.has(readLocal<string>('yss.bot.lastConversation') ?? '')) {
      writeLocal('yss.bot.lastConversation', undefined)
    }
    const current = catalog.value
    if (current) {
      catalog.value = {
        ...current,
        catalog: {
          ...current.catalog,
          assistants: current.catalog.assistants.filter(bot => !removed.has(bot.id)),
          channels: current.catalog.channels.filter(channel => !removed.has(channel.id)),
        },
        replies: current.replies?.filter(row => !deleted.has(row.conversationId)),
        conversations: current.conversations.filter(row => !removed.has(row.ownerId) && !deleted.has(row.id)),
      }
    }
    if (deleted.has(selected.value)) {
      const owner = current?.conversations.find(row => row.id === selected.value)?.ownerId
      const next = catalog.value?.conversations.find(row => row.ownerId === owner && !row.archived)
      await choose(next?.id ?? '')
    }
  }

  function localBlock(id: string) {
    return catalog.value?.conversations.some(c => c.ownerId === id && sessionBlocked(c.id)) ||
      Object.values(receipts).some(receipt => receipt.assistantId === id)
  }
  async function previewCleanup(ids?: string[]) {
    const data = ids ? await previewAssistantDeletion(ids) : await previewArchivedCleanup()
    for (const row of data.items) {
      if (!row.reason && localBlock(row.id)) row.reason = '本机仍有待核对的发送请求。'
    }
    return data
  }
  async function executeCleanup(version: number, items: ArchiveItem[], assistantIds?: string[]): Promise<ArchiveResult> {
    const capability = assistantIds ? 'deleteAssistants' : 'deleteArchivedObjects'
    if (assistantIds && items.some(i => i.kind !== 'assistant' || !assistantIds.includes(i.id)))
      throw new Error('选择的助手已变化，请重新核对。')
    if (operation.value || !catalog.value?.capabilities?.[capability]) throw new Error('当前无法清理，请重新检查。')
    const skipped = items.filter(i => localBlock(i.id)).map(i => ({ ...i, reason: '本机仍有待核对的发送请求。' }))
    const blockedIds = new Set(skipped.map(i => i.id))
    const targets = items.filter(i => !blockedIds.has(i.id)).map(({ kind, id }) => ({ kind, id }))
    if (!targets.length) return { deleted: [], skipped, deletedConversationIds: [] }
    operation.value = true
    try {
      const result = assistantIds
        ? await deleteAssistants(version, targets.map(item => item.id))
        : await deleteArchivedObjects(version, targets)
      result.skipped.push(...skipped)
      await removeDeletedConversations(result.deletedConversationIds, result.deleted.map(d => d.id))
      return result
    } finally {
      await refreshCatalog()
      operation.value = false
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
        await removeDeletedConversations(result.deletedConversationIds, deletedOwner ? [deletedOwner] : [])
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

  async function changeConversation(command: { action: string; title?: string } & Record<string, unknown>, session?: ConversationSummary) {
    const id = session?.id ?? selected.value
    const sessionAction = command.action === 'saveConversation'
    const topic = view.value?.conversation
    const target = session ?? topic
    if (!id || operation.value || target?.id !== id) return false
    operation.value = true
    errors[id] = ''
    try {
      if (sessionAction && sessionBlocked(id)) throw new Error('当前会话还有待确认的任务，处理后可重试。')
      // Submit the version the user saw, never silently rebase an old rename or pin on a restored topic.
      if (!target.archived && editors[id] && !await saveDraft(id)) return false
      const payload = { id, version: target.version, ...command,
        ...(sessionAction ? { title: command.title ?? target.title } : {}) }
      const data = await botConversationCommand(payload).catch(async cause => {
        if (command.action !== 'setRunSettings' || !rejectedSettingsChange(cause) || session || !topic ||
            command.version !== target.version || selected.value !== id) throw cause
        const latest = await getBotConversation(id)
        // Reapply a user edit after metadata-only changes, never overwrite a newer
        // runtime, checkout, permission, assistant policy or context switch.
        if (selected.value !== id || sessionBlocked(id) || latest.contextSession?.invalidatedNeedsFresh ||
            latest.conversation.draft.version !== editors[id]?.version ||
            runSettingsKey(latest.conversation) !== runSettingsKey(topic)) throw cause
        return botConversationCommand({ ...payload, version: latest.conversation.version })
      })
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
      if (command.action === 'setRunSettings' && (!definitiveRejection(cause) || rejectedSettingsChange(cause))) {
        try {
          const result = await getBotConversation(id)
          if (selected.value === id) conversationRead++
          applyView(id, result)
          const actual = result.conversation
          const resolved = Object.entries(command.choices ?? {}).every(([key, choice]) =>
            actual.inheritance && !actual.inheritance.pending.some(field => field === key) &&
            actual.inheritance.overrides.some(field => field === key) === (choice === 'keep'))
          if (resolved && actual.version > Number(command.version) && (actual.checkout?.projectId ?? null) === command.projectId &&
              (actual.checkout?.identity ?? null) === command.checkout &&
              (actual.permission ?? null) === command.permission &&
              (!command.confirmChannelLimit || actual.channelPermissionSource === 'topic') &&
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
      if (sessionAction) void refreshCatalog()
      errors[id] = errorMessage(cause)
      return false
    } finally { operation.value = false }
  }

  function saveConversation(session: ConversationSummary, archived: boolean, title?: string, pinned?: boolean) {
    const command = {
      action: 'saveConversation',
      title,
      archived,
      ...(pinned !== undefined ? { pinned } : {}),
    }
    return changeConversation(command, session)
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
  return { infoQuery, moveIntake, receiving, channelRoles, memberName, previewRoute, routeQueue, opinionSource, sharedAnswers, toggleOpinion, previewCleanup, executeCleanup, seenReplies, audiencePrompt, matters, intent, channelProject, effectiveChannelProject, recipientUnassigned, chooseMatter, draftKey, selectedRecipients, invalidRecipients, chooseRecipients, targetMatter, hostId,
    routeChanged, routeReview, dispatchRoute, reviewRoute, retryKey, chooseRetryModel, multipleWhileTaken, canSelect, selecting, selector, cancelDecision, decision, conversationReadError,
    resolveMatter, switchChannelDraft, selectionRequired, conflictingMatter, inputPending, canSend, catalog, selected, view, editor, hasTask, active, recipient, runtime, hasReceipt, inFlight, operation, errors, catalogError, lastSeen,
    optimisticRounds, profileOwner, channelOwner, choose, openOverview, refreshCatalog, open, changeCatalog, changeConversation, changeDraft, saveDraft,
    send, stop, verifyStop, stopRequests, verifyReceipt, withdrawableRequest, updateRound, pendingReceipts, pendingRequestId, reconcileOverviewReceipts,
    rememberReceipt, changeTaskDetails, appendDraftImage, sessionBlocked, saveConversation, branchConversation, saveAssistantAvatar, avatarError }
}
