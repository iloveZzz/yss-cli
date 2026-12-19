import { computed, nextTick, onScopeDispose, shallowRef, watch } from 'vue'
import { channelDestination, replyTarget, requestsAction, routingScope } from '@yss/protocol/contracts/bot-professional-routing.js'
import { explicitSpecDirectory, standardInitialization, initializationReply } from '@yss/protocol/contracts/bot-initialization.js'
import { scaffoldAnswer, scaffoldRequest, supplementText } from '@yss/protocol/contracts/bot-scaffold.js'
import { capableMembers, type ChannelCapability } from '@yss/protocol/contracts/bot-channel-capabilities.js'
import { errorMessage } from '@/services/workbench'
import { selectChannelMember, type ChannelIntake, type ChannelSettings, type ChannelSuggestion } from '@/services/workbench-bots'
import type { AudiencePreview, AudienceChoice } from '@/services/workbench-matters'
import type { useBots } from './useBots'

type State = ReturnType<typeof useBots>
type SaveChannel = (settings: ChannelSettings, version: number, id: string) => Promise<string>
export type PlanReview = { requestId: string; preview: AudiencePreview; choice: AudienceChoice }
export type IntakeAction = {
  review?: PlanReview
  item: ChannelIntake
  action: 'continue' | 'cancel' | 'resume' | 'send' | 'answer' | 'judge' | 'coordinate' | 'choose' | 'decline' | 'project' | 'expand'
  answer?: string
  member?: string
  remember?: boolean
  receivers?: Record<string, string>
  service?: string
  fromComposer?: boolean
  engineers?: string[]
}

export interface ChannelSkillNeed { id: string; projectId: string; names: string[] }

export function engineerOptions(members: ChannelCapability[], role: string, text: string,
  pinned: string[] = [], preferred?: Record<string, string>) {
  const candidates = members.filter(m => m.role === role && !m.dedicated)
  const fixed = candidates.filter(m => pinned.includes(m.assistantId))
  const pool = fixed.length ? fixed : candidates
  const { ready } = capableMembers(pool.map(m => m.assistantId), role, text, id => pool.find(m => m.assistantId === id), true)
  const options = pool.filter(m => ready.includes(m.assistantId))
  const selected = options.length === 1 ? options[0] : options.find(m => m.assistantId === preferred?.[role])
  return { options, selected, unavailable: pool.length === 1 ? pool[0] : undefined }
}

export function useChannelIntake(state: State, dispatch: (review?: PlanReview, stillValid?: () => boolean) => Promise<void>, saveChannel: SaveChannel, reveal: () => void, unavailable: () => string) {
  const { selected, view, editor, channelOwner, active, intent, matters, decision, selectedRecipients } = state
  const items = computed(() => view.value?.conversation.id === selected.value ? view.value?.intakes ?? [] : [])
  const enabled = computed(() => !!channelOwner.value && !matters.currentId &&
    !editor.value?.newMatter && !editor.value?.replyMatterId && !state.targetMatter.value && !state.conflictingMatter.value &&
    !intent.value.chooseMatter && !state.audiencePrompt.value)
  const independent = shallowRef('')
  let token = ''
  watch([selected, () => view.value?.conversation.contextStart], () => { independent.value = '' }, { flush: 'sync' })
  watch(independent, () => { token = '' }, { flush: 'sync' })
  async function queue() {
    const text = independent.value.trim()
    if (!text || !matters.canManage || state.receiving.value) return
    const id = token ||= crypto.randomUUID().replaceAll('-', '')
    const data = await state.moveIntake({ operation: 'queue', independent: { token: id, text,
      contextStart: view.value?.conversation.contextStart } })
    if (token === id && (data?.intakes ?? items.value).some(i => i.id === id)) {
      independent.value = ''
      reveal()
    }
  }
  const detached = shallowRef(false)
  const chosen = shallowRef('')
  const selecting = shallowRef<{ id: string; controller: AbortController }>()
  const handoff = shallowRef<{ item: ChannelIntake; member: string }>()
  const suggestions = shallowRef<Record<string, ChannelSuggestion>>({})
  const message = shallowRef('')
  watch([selected, () => editor.value?.text], () => { detached.value = false; chosen.value = ''; message.value = '' }, { flush: 'sync' })
  function clearSelection() {
    selecting.value?.controller.abort()
    selecting.value = undefined
    handoff.value = undefined
    suggestions.value = {}
  }
  watch([selected, () => view.value?.conversation.contextStart], clearSelection, { flush: 'sync' })
  onScopeDispose(clearSelection)
  // Pin the question seen while composing. A refresh must not turn an answer
  // to a cancelled question into a new request, or transfer it to another card.
  const affirmative = (value: string) => /^(?:是|好的?|确认)[。！!]?$/u.test(value.trim())
  const originalChoices = shallowRef<ChannelIntake[]>([])
  watch([state.draftKey, () => editor.value?.text, () => view.value?.conversation.contextStart], () => {
    const answer = editor.value?.text ?? ''
    originalChoices.value = items.value.filter(item => {
      if (item.kind !== 'scaffold' || item.initializationStatus === 'running' || item.initializationStatus === 'completed') return false
      const request = standardInitialization(item.draft.text)
      if (request && affirmative(answer)) return item.initializationStatus === 'preview'
      return request ? !!initializationReply(answer, request.candidates) : !!scaffoldAnswer(answer)
    })
  }, { immediate: true, flush: 'sync' })
  const matches = computed(() => {
    const draft = editor.value
    return enabled.value && !detached.value && draft && !draft.reference && !selectedRecipients.value.length &&
      !draft.images?.length && !draft.composerReferences?.length && !draft.expectedDelivery?.length ? originalChoices.value : []
  })
  const linked = computed(() => matches.value.length === 1 ? matches.value[0] : matches.value.find(item => item.id === chosen.value))
  const announced = computed(() => {
    const draft = editor.value
    const job = draft && scaffoldRequest(draft.text)
    const settings = channelOwner.value?.settings.routing
    if (!draft || !job?.frontend || !job.backend || !settings?.enabled || !enabled.value ||
        intent.value.homeSetup || intent.value.mode !== 'coordinate' || draft.intakeId ||
        !/(?:vue|vite|react|angular|按(?:已有|现有|既有|项目|工程)约定)/i.test(draft.text) ||
        !/(?:java|spring|按(?:已有|现有|既有|项目|工程)约定)/i.test(draft.text)) return ''
    const options = (role: string) => engineerOptions(matters.capabilities, role, draft.text, selectedRecipients.value, settings.preferred).selected
    const front = options('frontend')
    const back = options('backend')
    if (!front?.projectId || !back?.projectId || front.projectId === back.projectId &&
        !/(?:目录|子目录|各自路径|分别放在)/.test(draft.text)) return ''
    return [front, back].map(m => state.memberName(m.assistantId) + ' · ' + m.projectName).join('，')
  })
  const kind = computed<ChannelIntake['kind'] | undefined>(() => {
    const draft = editor.value
    if (!enabled.value || !draft || !state.hasTask.value || !matters.canManage) return undefined
    if (state.infoQuery.value) return undefined
    if (matches.value.length) return 'scaffold'
    if (active.value || state.inputPending.value) return 'busy'
    if (state.invalidRecipients.value.length || draft.needsRecipient) return 'clarify'
    // Moving a request to an editable workbench preview never dispatches it
    // to a new recipient, even when the routing hint changed during typing.
    if (intent.value.ask === 'scaffold' && standardInitialization(draft.text))
      return draft.composerReferences?.length || draft.expectedDelivery?.length || draft.reference ? 'clarify' : 'scaffold'
    if (state.routeChanged.value) return 'clarify'
    if (intent.value.ask) return intent.value.ask
    if (intent.value.pending) {
      const routing = channelOwner.value?.settings.routing
      if (!routing?.selectorGrant && routing?.textGrants !== undefined) return 'clarify'
      return draft.continuation || draft.reference || draft.composerReferences?.length ||
        /[\r\n\u2028\u2029]/u.test(draft.text.trim()) ? 'clarify' : 'selector'
    }
    if (intent.value.mode === 'clarify') return 'clarify'
    const job = scaffoldRequest(draft.text)
    if (channelOwner.value?.settings.routing?.enabled && job?.frontend && job.backend && !announced.value &&
        !intent.value.homeSetup && intent.value.mode === 'coordinate') return 'plan'
    if (unavailable()) return 'clarify'
    return undefined
  })
  const lookup = (id: string) => matters.capabilities.find(m => m.assistantId === id)
  function plainQuestion(draft: ChannelIntake['draft']) {
    return !draft.continuation && !draft.reference && !draft.images?.length && !draft.composerReferences?.length &&
      !draft.expectedDelivery?.length && !draft.newMatter && !draft.replyMatterId && !draft.needsRecipient &&
      !draft.assistantId && !draft.recipientIds?.length && !requestsAction(draft.text)
  }
  // Snapshot the scope displayed at Send. Only one read-only answer may be
  // delivered for this question. Never save these tags to the channel.
  const autoMatch = computed(() => {
    const draft = editor.value
    const routing = channelOwner.value?.settings.routing
    const service = state.selector.value?.selectorTag
    if (kind.value !== 'selector' || !draft || draft.intakeId || !plainQuestion(draft) || !service || !routing?.enabled) return
    if (routing.selectorGrant && routing.selectorGrant !== service) return
    const receivers: Record<string, string> = {}
    for (const m of matters.capabilities) {
      if (!m.dedicated && !m.blocked && !m.busy && m.deliveryTag && state.channelRoles.value[m.assistantId] &&
          (!routing.textGrants || routing.textGrants[m.assistantId] === m.deliveryTag))
        receivers[m.assistantId] = m.deliveryTag
    }
    return { service, receivers, text: draft.text, version: channelOwner.value?.version }
  })
  function preview(item: ChannelIntake, answer = '') {
    const settings = channelOwner.value?.settings
    const text = supplementText(item.draft.text, answer, item.kind === 'scaffold' && !standardInitialization(item.draft.text))
    return channelDestination(text, item.draft.recipientIds ?? [], state.channelRoles.value, false, lookup,
      { routing: settings?.routing, defaultId: settings?.defaultAssistantId, hostId: state.hostId.value, images: !!item.draft.images?.length,
        follow: replyTarget(view.value?.rounds ?? [], view.value?.conversation.contextStart, item.draft.reference ?? undefined, lookup) })
  }
  function label(item: ChannelIntake, answer = '') {
    const route = preview(item, answer)
    if (route.mode === 'coordinate') return '确认分工后由协调员组织'
    if (route.mode === 'direct' && route.id) {
      const cap = lookup(route.id)
      return [state.memberName(route.id), cap?.projectName, route.readOnly ? '只读答复' : '生成并自验'].filter(Boolean).join(' · ')
    }
    return route.mode === 'answer' ? '一般答复' : route.reason
  }
  const hasOtherDraft = computed(() => !!(state.hasTask.value || editor.value?.reference || selectedRecipients.value.length ||
    editor.value?.composerReferences?.length || editor.value?.expectedDelivery?.length || editor.value?.newMatter || editor.value?.replyMatterId))
  const immediate = computed(() => {
    const conv = view.value?.conversation
    const draft = editor.value
    const directory = draft && explicitSpecDirectory(draft.text)
    if (!directory || kind.value !== 'scaffold' || !conv?.checkout?.identity || conv.permission !== 'fullAccess' ||
        !draft || draft.intakeId || matches.value.length || selectedRecipients.value.length ||
        channelOwner.value?.settings.channelReadOnly || state.routeChanged.value) return
    return { directory, identity: conv.checkout.identity, path: conv.checkout.path }
  })
  const submitted = shallowRef<{ id: string; revision: number; directory: string; identity: string }>()
  watch(selected, () => { submitted.value = undefined })
  function takeSubmission(item: ChannelIntake) {
    const request = submitted.value
    if (!request || request.id !== item.id || request.revision !== item.revision) return
    submitted.value = undefined
    return request
  }
  async function receive() {
    const type = kind.value
    if (!type || state.receiving.value || handoff.value || type === 'selector' && selecting.value) return
    if (matches.value.length) {
      if (!linked.value) { message.value = '请选择要补充的原问题。'; return }
      if (!items.value.some(i => i.id === linked.value!.id && i.revision === linked.value!.revision)) {
        message.value = '原问题已更新或取消。你的补充已保留，未另发。'
        return
      }
      if (affirmative(editor.value?.text ?? '')) {
        message.value = '请在原消息核对实际目录并点击“确认并初始化”。本条回复不会授权写入。'
        document.getElementById('intake-' + linked.value.id)?.focus()
        return
      }
      return handle({ item: linked.value, action: 'answer', answer: editor.value?.text.trim(), fromComposer: true })
    }
    const reason = type === 'clarify' && intent.value.pending ? '请明确要解决的问题或选择接手成员。原文及材料已保留。'
      : state.routeChanged.value ? '发送范围已变化，请核对当前接收人。'
      : intent.value.mode === 'clarify' ? intent.value.reason : unavailable() || intent.value.reason
    const direct = immediate.value
    const match = autoMatch.value
    const data = await state.moveIntake({ operation: 'receive', kind: type, reason })
    const item = data?.intakes?.at(-1)
    if (!item) return
    if (direct && data?.conversation.checkout?.identity === direct.identity &&
        explicitSpecDirectory(item.draft.text) === direct.directory)
      submitted.value = { ...direct, id: item.id, revision: item.revision }
    reveal()
    const tag = state.selector.value?.selectorTag
    if (type !== 'selector' || item.kind !== 'selector' || item.suggestion || !tag) return
    if (match && match.text === item.draft.text && match.version === channelOwner.value?.version &&
        tag === match.service && plainQuestion(item.draft))
      await judge(item, { item, action: 'judge', service: tag, receivers: match.receivers }, tag !== channelOwner.value?.settings.routing?.selectorGrant)
    else if (!match && tag === channelOwner.value?.settings.routing?.selectorGrant)
      await judge(item, { item, action: 'judge', service: tag }, false)
  }
  async function judge(item: ChannelIntake, input: IntakeAction, once: boolean) {
    const channel = channelOwner.value
    const service = state.selector.value?.selectorTag
    if (!channel || !service || service !== input.service || !matters.canManage || selecting.value) return
    const id = selected.value
    const revision = item.revision
    const controller = new AbortController()
    selecting.value = { id: item.id, controller }
    try {
      const receivers = input.receivers ?? {}
      if (input.remember) {
        const routing = channel.settings.routing
        if (!routing) return
        const settings = { ...channel.settings, routing: { ...routing, selectorGrant: service,
          textGrants: { ...routing.textGrants, ...receivers } } }
        const issue = await saveChannel(settings, channel.version ?? 0, channel.id)
        if (issue) { message.value = issue; return }
        once = false
      }
      if (controller.signal.aborted || id !== selected.value || service !== state.selector.value?.selectorTag) return
      const version = channelOwner.value?.version
      const result = await selectChannelMember(id, item.draft.version, service, controller.signal, { intakeId: item.id, once, receivers })
      if (controller.signal.aborted || id !== selected.value || !items.value.some(i => i.id === item.id && i.revision === revision)) return
      if (version !== channelOwner.value?.version || service !== state.selector.value?.selectorTag) {
        message.value = '频道配置已变化，请重新选择接手助手。'
        suggestions.value = { ...suggestions.value, [item.id]: { id: item.id, kind: 'clarify' } }
        return
      }
      suggestions.value = { ...suggestions.value, [item.id]: result }
      const member = result.member && lookup(result.member)
      if (result.kind === 'direct' && result.automatic && member && !member.blocked && !member.busy && !member.dedicated &&
          result.scope && result.scope === member.deliveryTag &&
          !active.value && !hasOtherDraft.value && !state.receiving.value && !state.hasReceipt.value && !state.inputPending.value) {
        await handle({ item, action: 'send' })
      }
    } catch (cause) {
      if (!controller.signal.aborted) {
        message.value = errorMessage(cause)
        suggestions.value = { ...suggestions.value, [item.id]: { id: item.id, kind: 'clarify' } }
      }
    } finally { if (selecting.value?.controller === controller) selecting.value = undefined }
  }
  function canResumeReadOnly(item: ChannelIntake) {
    const origin = item.draft.continuation
    const prior = view.value?.rounds.find(row => row.id === origin?.sourceRoundId)?.bot
    if (!origin || !prior || origin.hasMaterials || origin.supplements?.length || origin.activity?.written || origin.activity?.failed ||
        item.draft.reference || item.draft.images?.length || item.draft.composerReferences?.length || prior.accessMode !== 'readOnly' || prior.edit ||
        prior.expectedDelivery?.length || prior.prompt.trim() !== item.draft.text || !prior.routingScope) return false
    const member = lookup(prior.assistantId)
    const route = preview(item)
    return !!member?.deliveryTag && !member.blocked && !member.busy && prior.routingScope === routingScope(member) &&
      (prior.checkout?.projectId ?? '') === (member.projectId ?? '') &&
      (!prior.checkout || prior.checkout.projectId === view.value?.conversation.checkout?.projectId &&
        prior.checkout.path === view.value?.conversation.checkout?.path && prior.checkout.branch === view.value?.conversation.checkout?.branch &&
        (!prior.checkout.identity || prior.checkout.identity === view.value?.conversation.checkout?.identity)) &&
      route.mode === 'direct' && route.id === prior.assistantId && !route.pending && !route.independent
  }
  async function continueRound(roundId: string, cardId?: string, item?: ChannelIntake, supplement?: string) {
    const current = view.value
    if (!current || state.receiving.value || !matters.canManage || current.conversation.archived || matters.currentId) return
    if (current.intakeVersion === undefined) {
      message.value = '当前服务不支持原消息续办，请更新工作台服务。'
      return
    }
    if (state.hasReceipt.value) { await state.verifyReceipt(); return }
    const data = await state.moveIntake({ operation: 'continue', roundId, cardId, intakeVersion: current.intakeVersion,
      target: item?.id, revision: item?.revision })
    if (!data || data.conversation.id !== selected.value) return
    const result = data.continued
    if (result?.draftId) {
      message.value = '原任务已在输入区，请核对现有草稿。'
      document.getElementById('bot-draft')?.focus()
      return
    }
    const next = data.intakes?.find(i => i.id === result?.intakeId)
    if (!next) return result?.roundId
    await nextTick()
    if (selected.value !== data.conversation.id) return
    document.getElementById('intake-' + next.id)?.focus()
    if (supplement && next.kind === 'ready') {
      await state.moveIntake({ operation: 'supplement', target: next.id, revision: next.revision, answer: supplement })
      return
    }
    if (next.kind === 'ready' && result?.created && (!item || item.legacy) && canResumeReadOnly(next) &&
        !hasOtherDraft.value && !active.value && !state.inputPending.value && !state.hasReceipt.value)
      await handle({ item: next, action: 'send' })
  }
  async function handle(input: IntakeAction) {
    const { item, action, answer, fromComposer } = input
    if (state.receiving.value || !matters.canManage || handoff.value) return
    if (action === 'continue') {
      const roundId = input.member ?? item.origin?.sourceRoundId
      if (roundId) await continueRound(roundId, item.origin?.cardId, item)
      return
    }
    if (action === 'judge') return judge(item, input, true)
    if (action === 'cancel' && selecting.value?.id === item.id) selecting.value.controller.abort()
    const target = { target: item.id, revision: item.revision }
    if (input.review && (item.kind !== 'plan' || input.review.preview.hostId !== state.hostId.value ||
        preview(item).mode !== 'coordinate')) {
      message.value = '主持或分工已变化，请重新核对。'
      return
    }
    if (action === 'cancel' || action === 'decline') { await state.moveIntake({ ...target, operation: action }); return }
    if (action === 'answer' && answer) {
      const proposed = preview(item, answer)
      const scope = proposed.id && lookup(proposed.id)?.deliveryTag
      const data = await state.moveIntake({ ...target, operation: 'supplement', answer, fromComposer })
      const next = data?.intakes?.find(i => i.id === item.id)
      if (!next) {
        if (fromComposer && editor.value?.text.trim() === answer && !items.value.some(i => i.id === item.id && i.revision === item.revision)) {
          originalChoices.value = [item]
          message.value = '原问题已更新或取消。你的补充已保留，未另发。'
        } else if (!fromComposer && !items.value.some(i => i.id === item.id && i.revision === item.revision)) {
          message.value = '原消息状态已变化，请核对结果。你刚才填写了“' + answer + '”。'
        }
        return
      }
      const updated = { ...suggestions.value }
      delete updated[item.id]
      suggestions.value = updated
      reveal()
      const route = preview(next)
      if (!active.value && !hasOtherDraft.value && next.kind === 'ready' && route.mode === 'direct' && route.id &&
          proposed.mode === 'direct' && proposed.id === route.id && scope === lookup(route.id)?.deliveryTag &&
          (item.kind === 'scaffold' && scaffoldAnswer(answer) || route.readOnly && !item.draft.images?.length))
        await handle({ item: next, action: 'send' })
      return
    }
    if (hasOtherDraft.value || active.value || state.inputPending.value) {
      message.value = '原消息已保留，请在当前轮次和底部草稿处理后继续。'
      return
    }
    const suggestion = suggestions.value[item.id] ?? item.suggestion
    const receiver = action === 'choose' ? input.member : action === 'send' ? suggestion?.member : undefined
    const member = receiver && lookup(receiver)
    const immediateAnswer = (item.kind === 'selector' || item.kind === 'clarify') && !item.origin &&
      plainQuestion(item.draft) && member && !member.dedicated && !member.blocked && !member.busy && member.deliveryTag &&
      (action === 'choose' ? !answer || !requestsAction(answer) : suggestion?.scope === member.deliveryTag) ? member : undefined
    if (immediateAnswer) handoff.value = { item, member: immediateAnswer.assistantId }
    try {
      await resume(input, suggestion, immediateAnswer)
    } finally {
      if (handoff.value?.item === item) handoff.value = undefined
    }
  }
  async function resume(input: IntakeAction, suggestion?: ChannelSuggestion, immediateAnswer?: ChannelCapability) {
    const { item, action, answer } = input
    const receiver = action === 'choose' ? input.member : suggestion?.member
    const scope = () => {
      const route = preview(item)
      const targetMember = receiver ? lookup(receiver) : undefined
      return JSON.stringify([state.hostId.value, input.engineers?.map(id => lookup(id)?.deliveryTag),
        route.mode, route.id, route.id && lookup(route.id)?.deliveryTag,
        targetMember?.deliveryTag, targetMember?.blocked, targetMember?.busy, channelOwner.value?.version])
    }
    const reviewed = scope()
    const directContinuation = !!item.draft.continuation && action === 'send'
    if (directContinuation && !canResumeReadOnly(item)) {
      message.value = '接手人、工程或授权需要核对，请在原消息确认。'
      return
    }
    const data = await state.moveIntake({ target: item.id, revision: item.revision, operation: 'resume' })
    if (!data || editor.value?.intakeId !== item.id) return
    if (answer) state.changeDraft(item.draft.text + '\n' + answer)
    if (input.engineers?.length) state.chooseRecipients(input.engineers)
    if (action === 'coordinate') state.resolveMatter('', true, editor.value.text, [])
    if (action === 'project' && input.member && state.hostId.value) {
      const role = lookup(input.member)?.role
      const label = role === 'backend' ? '后端' : role === 'frontend' ? '前端' : ''
      const prompt = editor.value.text + '\n由' + label + '原成员在已绑定工程内实施修改并自验。'
      state.resolveMatter('', true, prompt, [state.hostId.value, input.member])
    }
    if (action === 'expand' && input.member) state.chooseRecipients([...selectedRecipients.value, input.member])
    if (action === 'choose' && input.member) state.chooseRecipients([input.member])
    if (action === 'send' && suggestion?.kind === 'direct' && suggestion.member && lookup(suggestion.member)?.deliveryTag === suggestion.scope) decision.value = suggestion
    state.reviewRoute()
    await nextTick()
    if (reviewed !== scope()) { message.value = '接收范围已变化，请核对后再发送。'; return }
    if (directContinuation && !canResumeReadOnly(item)) {
      message.value = '接收范围已变化，续办草稿已保留。'
      return
    }
    if (immediateAnswer) {
      const stillValid = () => handoff.value?.item === item && editor.value?.intakeId === item.id && matters.canManage &&
        reviewed === scope() && !state.routeChanged.value && !intent.value.pending && !intent.value.retryRound &&
        !intent.value.independent && !intent.value.ask && intent.value.mode === 'direct' && !!intent.value.readOnly &&
        intent.value.id === immediateAnswer.assistantId && !active.value && !state.inputPending.value && !state.hasReceipt.value
      if (stillValid()) return dispatch(undefined, stillValid)
      message.value = '接收范围需要核对，原问题已保留在输入区。'
    } else if (action === 'send' && !state.routeChanged.value && !intent.value.pending && intent.value.mode !== 'clarify' &&
        (item.kind !== 'plan' || intent.value.mode === 'coordinate' && !intent.value.homeSetup) &&
        (!suggestion || suggestion.member === intent.value.id)) await dispatch(input.review)
    else document.getElementById('bot-draft')?.focus()
  }
  function recordStatus(item: ChannelIntake, status: ChannelIntake['initializationStatus']) {
    const current = view.value
    if (!current || !items.value.includes(item) || item.initializationStatus === status) return
    view.value = { ...current, intakes: items.value.map(i => i === item ? { ...i, initializationStatus: status } : i) }
  }
  return { items, continueRound, canResumeReadOnly, recordStatus, immediate, takeSubmission, kind, independent, queue, announced, matches, linked, detached, chosen, selecting, handoff, autoMatch, suggestions, message, receive, handle, label, preview }
}
