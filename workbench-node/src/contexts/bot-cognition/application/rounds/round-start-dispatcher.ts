import { soloBrief } from './playbook.js'
import { playbookQuery } from './playbook-intent.js'
import { publication } from './channel-memory.js'
import { readChannelContext, permitsRoutedSummary } from './channel-project-summary.js'
import { channelStatusQuestion } from '../../../../protocol/contracts/bot-channel-info.js'
import { scaffoldRequest } from '../../../../protocol/contracts/bot-scaffold.js'
import { routingScope, type Consultation, type ProfessionalIntent } from '../../../../protocol/contracts/bot-professional-routing.js'
import { channelSubmission, checkChannelReceipt } from './channel-receipts.js'
import { nextConsultation, sharedOpinions, preflightConsultation, verifyDelivery } from './channel-consultations.js'
import { reconcileLocalCommit } from './round-git.js'
import { sameCheckout } from './topic-evidence.js'
import { operationIntent } from './operation-intent.js'
import { priorWrites } from './write-receipts.js'
import { prepareRoundDraft, prepareRoundRequest, resolveRoundProject, resolveRoundRecipient, resolveRoundWorkspace, verifySpecDispatch } from './round-request.js'
import { getDefaultAgentRuntimeRegistry, type AgentExtensionPolicy, type AgentSandboxMode } from '../../../agent-runtime/index.js'
import { getRoot } from '../../../spec-governance/index.js'
import { encodeDshRecord, recordedJob } from '../../../../kernel/storage/history.js'
import { opaqueId, sha256, WorkbenchError } from '../../../../protocol.js'
import { limitBotPermission } from '../../../../protocol/contracts/bot-access.js'
import { isReviewBotProfile, maxPermissionForBotProfile } from '../../../../protocol/contracts/bot-profiles.js'
import type { UserImageAttachmentDto } from '../../../../protocol/contracts/bot-media.js'
import type { ModelRow } from '../../../../store.js'
import { BOT_HOME_SELECTION_KIND } from '../../infrastructure/home-workspace-repository.js'
import { computeBotFolderScope, parseBotAssistantOptions, type BotFolderScope, type LocalBotsAdmin } from '../admin/local-bots-admin.js'
import { asArray, asObject, type FileDiffRecord } from '../local-bot-prompt.js'
import { assertMatterRole, planMatter } from '../matters/matter-routing.js'
import { isSystemDispatch } from '../matters/matter-activity.js'
import { getFirstRunShapingState } from './round-job-coordinator.js'
import { fitTurn } from './context-budget.js'
import { prepareReferences } from './turn-references.js'
import { usedBaseline } from '../bot-context-sync.js'
import { executeRound } from './round-runner.js'
import { BOT_CATALOG_KIND, BOT_FIRST_RUN_SHAPING_KIND, BOT_CONVERSATION_KIND, BOT_OPTIONS_KIND, inferModelSupportsVision, resolveSelectedSkill, type RoundInternalOptions, type RoundRuntimeContext, type RoundWaiter } from './round-types.js'
import { assertInheritedRecipient, resolveTurnContext } from './turn-context-assembler.js'
import { assembleTurnPromptAndSession } from './turn-prompt-builder.js'
const REVIEW_EXPLICIT_FIX_INTENT_RE =
  /(?:审查并修|帮我修|顺手修|直接修|应用修复|修复(?:这|上述|问题|缺陷|漏洞|bug)|修改代码|改动代码|打补丁|review\s+and\s+fix|apply\s+(?:the\s+)?fix(?:es)?|fix\s+(?:this|the|these|all)?\s*(?:bug|issue|defect|finding|problem|code))/i
/** Accept and dispatch a normal Bot conversation turn (`POST /api/bots/:id/rounds`). */
export async function startRound(
  ctx: RoundRuntimeContext,
  conversationId: string,
  body: unknown,
  internal?: RoundInternalOptions,
): Promise<ModelRow> {
  if (ctx.isClosing()) throw new WorkbenchError('CONFLICT', '工作台正在关闭，暂不受理新任务。', 409)
  const convId = opaqueId.parse(conversationId)
  const request = prepareRoundRequest(ctx, convId, body, internal)
  const {
    parsed, images, imageDigest, mobileCommandDigest, fromQueuedNote, externalRequest, isMobileClient,
    isDelegationRun, isDelegationWakeup, usesDesktopDraft, trimmedPrompt, replay,
  } = request
  const existing = ctx.store.jobByRequest(parsed.requestId)
  if (existing) return replay(existing)
  const pendingConversation = ctx.pendingAccepts.get(parsed.requestId)
  if (pendingConversation === convId)
    throw new WorkbenchError('CONFLICT', '原请求仍在核对受理结果。', 409, { botRequestPending: 'true' })
  if (pendingConversation) throw new WorkbenchError('CONFLICT', '请求标识已用于其他 Bot 会话。', 409)
  const unbound: string[] = []
  ctx.pendingAccepts.set(parsed.requestId, convId)
  try {
    return await ctx.admin.runWithConversationLock(convId, parsed.assistantId, async () => {
      const raced = ctx.store.jobByRequest(parsed.requestId)
      if (raced) return replay(raced)
      const draft = prepareRoundDraft(ctx, convId, request, internal)
      const { conv, convVersion, channel, inheritance, rounds, jobId, rawDraft, pickedReferences, pickedImages, sharedImages } = draft
      if (internal?.directRetryOf && (channel || rounds.at(-1)?.id !== internal.directRetryOf))
        throw new WorkbenchError('CONCURRENT_CHANGE', '原话题已有新答复，请先核对。', 409)
      const continuation = asObject(rawDraft.continuation)
      const previous = continuation.sourceRoundId && rounds.find(r => r.id === continuation.sourceRoundId)
      const continuedBot = asObject(asObject(previous).bot)
      const submission = channel && usesDesktopDraft ? channelSubmission(ctx, convId, parsed.requestId) : undefined
      const { assistant, assistantSettings, runtime, host, requestedModel: configuredModel } = resolveRoundRecipient(request, draft)
      if (channel && usesDesktopDraft && asObject(asObject(channel.settings).routing).enabled && pickedImages.length && ctx.matters)
        await ctx.matters.capabilities.preview(ctx.matters.context(convId))
      const matter = internal?.consultation ? undefined : await planMatter(ctx, conv, channel, parsed, rawDraft, rounds, internal)
      const queued = !!channel && fromQueuedNote && !isMobileClient && !matter?.id && asObject(asObject(channel.settings).routing).enabled === true
      if (queued && !internal?.queuedDeliveryTag || internal?.queuedDeliveryTag && !queued)
        throw new WorkbenchError('CONCURRENT_CHANGE', '队列接手范围有变，请核对后发送。', 409)
      const professional: ProfessionalIntent | undefined = queued ? { mode: 'direct', reason: '队列只读答复', readOnly: true } : matter?.professional
      const roster = professional?.independent
      const group: Consultation | undefined = internal?.consultation ?? (roster
        ? { root: jobId, members: roster, attempt: 0, scopes: parsed.deliveryTags ?? {} } : undefined)
      const deliveries = roster ?? [parsed.assistantId]
      const tags = internal?.queuedDeliveryTag ? { [parsed.assistantId]: internal.queuedDeliveryTag } : group?.scopes ?? parsed.deliveryTags
      if (parsed.deliveryTags && !professional || parsed.approvedOpinions && !matter?.id)
        throw new WorkbenchError('CONCURRENT_CHANGE', '分配方式或消息归属已变化，请核对后发送。', 409)
      const deliveryScope = professional || group ? routingScope(ctx.matters!.context(convId).capability?.(parsed.assistantId)) : undefined
      const share = parsed.approvedOpinions
      const opinions = share ? sharedOpinions(ctx, convId, parsed.assistantId, share) : ''
      const verify = professional || group ? () => verifyDelivery(ctx, convId, [parsed.assistantId], tags)
        : share ? () => {
          if (opinions !== sharedOpinions(ctx, convId, parsed.assistantId, share))
            throw new WorkbenchError('CONCURRENT_CHANGE', '意见已变化，请重新核对。', 409)
        } : undefined
      if ((professional || group) && (!channel || !ctx.matters || !internal?.consultation && !internal?.manageAudience && (group || parsed.routeDecision)))
        throw new WorkbenchError('FORBIDDEN', '请在本机频道核对本次接收范围。', 403)
      if (professional || group) {
        verifyDelivery(ctx, convId, deliveries, tags)
        if (!internal?.consultation && Object.keys(tags ?? {}).length !== deliveries.length)
          throw new WorkbenchError('CONCURRENT_CHANGE', '本次接收名单有变，请重新核对。', 409)
      }
      if (group) {
        if (parsed.channelProject || pickedReferences.length || parsed.specChange)
          throw new WorkbenchError('CONFLICT', '分别答复沿用各成员工程。请先移除临时工程或仅适用于单人的技能引用。', 409)
        await preflightConsultation(ctx, convId, deliveries, group.scopes, trimmedPrompt, pickedImages)
      }
      const runtimeRegistry = getDefaultAgentRuntimeRegistry()
      const thinkingLevel = typeof runtime.thinkingLevel === 'string' ? runtime.thinkingLevel : null
      const retryOf = professional?.retryRound
      if (parsed.retryRoundId !== retryOf)
        throw new WorkbenchError('CONCURRENT_CHANGE', '原任务或接收范围已变化，请重新选择要续办的任务。', 409)
      const expected = parsed.expectedRuntime
      const switchModel = !!retryOf && !!expected?.model &&
        (expected.model.id !== configuredModel?.id || expected.model.provider !== configuredModel?.provider)
      if (retryOf && (!usesDesktopDraft || !internal?.manageAudience || !internal.homeOwner || !deliveryScope ||
          group || matter?.id || !expected || expected.host !== host || (expected.thinkingLevel ?? null) !== thinkingLevel ||
          (switchModel && (!expected.model?.id.trim() || !expected.model.provider.trim() || !runtimeRegistry.get(host)?.supportsChannelRetryModel))))
        throw new WorkbenchError('FORBIDDEN', '请在本机频道核对原接手人和本次续办模型。', 403)
      const requestedModel = switchModel ? expected.model : configuredModel
      if (!channel) assertInheritedRecipient(ctx, conv, runtime)
      const checkRecipient = () => {
        const snapshot = ctx.directoryRepo.find(BOT_CATALOG_KIND, 'main')
        const current = asArray(snapshot?.assistants).find(a => a.id === parsed.assistantId && a.archived !== true)
        const currentChannel = channel && asArray(snapshot?.channels).find(c => c.id === channel.id && c.archived !== true)
        const settings = asObject(currentChannel?.settings)
        const live = ctx.directoryRepo.find(BOT_CONVERSATION_KIND, convId)
        const target = asObject((!channel && live?.runtime) || asObject(current?.settings).runtime)
        const matches = (expected: typeof parsed.expectedRuntime) => !expected || (
          target.host === expected.host && (target.thinkingLevel ?? null) === (expected.thinkingLevel ?? null) &&
          asObject(target.model).id === expected.model?.id &&
          asObject(target.model).provider === expected.model?.provider)
        if (!current || (!channel && current.version !== assistant?.version) || !live || live.archived === true || (!switchModel && !matches(parsed.expectedRuntime)) ||
            !matches({ host, model: configuredModel, thinkingLevel }) ||
            (channel && (!currentChannel ||
              currentChannel.version !== channel.version && !(professional && parsed.recipientIds?.length === 1 &&
                JSON.stringify({ ...settings, defaultAssistantId: null }) === JSON.stringify({ ...asObject(channel.settings), defaultAssistantId: null })) || !Array.isArray(settings.memberIds) || !settings.memberIds.includes(parsed.assistantId) ||
              (parsed.expectedDefaultId && (settings.defaultAssistantId !== parsed.expectedDefaultId || parsed.assistantId !== parsed.expectedDefaultId))))) {
          throw new WorkbenchError('CONCURRENT_CHANGE', '接手助手或所选模型已变化，请重新核对后发送。', 409)
        }
      }
      checkRecipient()
      const port = runtimeRegistry.get(host)
      assertMatterRole(port, parsed, matter?.id, internal, matter?.coordinating)
      if (runtimeRegistry.requiresExplicitModel(host) && !requestedModel) {
        const hostName = runtimeRegistry.get(host)?.displayName ?? host
        throw new WorkbenchError('INVALID_INPUT', `请先为 ${hostName} 助手手动选择模型后再发送。`, 400)
      }
      const options = parseBotAssistantOptions(ctx.directoryRepo.find(BOT_OPTIONS_KIND, parsed.assistantId))

      if (inheritance && options.revision !== inheritance.optionsRevision) {
        throw new WorkbenchError('CONCURRENT_CHANGE', '助手设置已变化，请重新核对后发送。', 409)
      }
      if (parsed.grantId) {
        throw new WorkbenchError('CONFLICT', '旧编辑授权已失效。请重新核对运行设置后发送。', 409)
      }
      let checkoutSnapshot: Awaited<ReturnType<LocalBotsAdmin['checkout']>> | null = null
      let folderScope: BotFolderScope | null = null
      const channelSettings = asObject(channel?.settings)
      const dedicated = assistantSettings.scenarioId === 'channel-coordinator' ||
        Array.isArray(channelSettings.coordinationOnlyIds) && channelSettings.coordinationOnlyIds.includes(parsed.assistantId)
      const originalCheckout = asObject(conv.checkout)
      const main = String(originalCheckout.projectId ?? '')
      const isDirect = !!channel && !isMobileClient && !externalRequest && (!fromQueuedNote || queued) && !internal?.restrictMatters &&
        (!matter?.id || parsed.recipientIds?.length === 1 || !!internal?.delegationWakeup)
      const { target, unassigned, materialOnly, verifyProject, directAccess } = await resolveRoundProject(
        ctx, convId, parsed, channelSettings, main, isDirect, matter?.materialsOnly,
        usesDesktopDraft && !!matter?.directAction && !group, internal?.workspaceAccess)
      if (retryOf && (asObject(asObject(rounds.find(row => row.id === retryOf)?.bot).checkout).projectId ?? '') !==
          (materialOnly ? '' : target ?? ''))
        throw new WorkbenchError('CONCURRENT_CHANGE', '续办工程与原任务不符，请核对工程后再发送。', 409)
      const channelMaterials = materialOnly && (!!channel || !!matter?.id)
      const assignedCheckout = directAccess && target !== main
      const storedCheckout = materialOnly ? {} : target === main ? originalCheckout : { projectId: target } as ModelRow
      const { workspace, interactive, homeMaps } = await resolveRoundWorkspace(ctx, conv, port, parsed, internal,
        !!channel, matter?.id, options.folders[main])
      const useHome = homeMaps.length > 0
      if (conv.unavailableProject && !useHome) {
        throw new WorkbenchError('CONFLICT', '默认绑定项目已失效，请在运行设置中重新选择项目。', 409)
      }

      if (channelMaterials && (parsed.homeId || pickedReferences.some(ref =>
        !unassigned || ref.kind !== 'skill' || !ref.id.startsWith('bundle:')))) {
        throw new WorkbenchError('FORBIDDEN', unassigned
          ? '成员未分配工程，仅可选择随包技能。' : '仅材料模式不能调用工程或技能，请先绑定工程。', 403)
      }
      if (typeof storedCheckout.projectId === 'string') {
        try {
          checkoutSnapshot = await ctx.admin.checkout(storedCheckout.projectId)
          folderScope = computeBotFolderScope(options, checkoutSnapshot.projectId, checkoutSnapshot.path)
        } catch (error) {
          if (!useHome) throw error
        }
      }

      const assistantProfile = typeof assistantSettings.profile === 'string' ? assistantSettings.profile : 'custom'
      const rawAccessMode = useHome || (!fromQueuedNote && checkoutSnapshot && !folderScope?.reason)
        ? limitBotPermission(conv.permission, options.permission) : 'readOnly'
      let accessMode = limitBotPermission(rawAccessMode, maxPermissionForBotProfile(assistantProfile))
      if (workspace) accessMode = limitBotPermission(accessMode, workspace.preview.permission)
      const intent = operationIntent(trimmedPrompt)
      const requested = accessMode
      const ordinary = !!interactive && !!checkoutSnapshot && !folderScope?.reason && !dedicated && !isReviewBotProfile(assistantProfile)
      if (ordinary && checkoutSnapshot && rounds.some(row => asObject(row.bot).gitPending)) {
        if (interactive) await interactive(main,'read')
        reconcileLocalCommit(ctx,conv,rounds,checkoutSnapshot)
      }
      if ((ordinary || host === 'opencode' || isDirect && !matter?.id) && !(matter?.id && internal?.delegation?.treeRoot) && intent.readOnly) accessMode = 'readOnly'
      if (isReviewBotProfile(assistantProfile)) {
        // FR-12 / AC-16: Review Bot is hard-capped to readOnly in channels, delegations, queued/external runs,
        // and any solo turn without explicit fix intent; manual requestEdit only opens per-file approval for that turn.
        const soloExplicitFix = !channel && !isDelegationRun && !fromQueuedNote && !externalRequest
          && REVIEW_EXPLICIT_FIX_INTENT_RE.test(trimmedPrompt)
          && !intent.readOnly
        if (!soloExplicitFix) {
          accessMode = 'readOnly'
        }
      }
      if (internal?.delegation) accessMode = limitBotPermission(accessMode, internal.delegation.effectivePermission)
      if (internal?.delegation?.treeRoot && checkoutSnapshot && checkoutSnapshot.managedIdentity===storedCheckout.managedIdentity &&
          typeof storedCheckout.identity==='string') checkoutSnapshot={...checkoutSnapshot,identity:storedCheckout.identity}
      if (matter?.id && (matter.readOnly || !!internal?.delegationWakeup && !internal.delegation || !checkoutSnapshot || matter.expert || matter.manualSummary ||
        !ctx.matters?.canWrite(matter.id, parsed.assistantId, checkoutSnapshot.projectId, checkoutSnapshot.identity))) accessMode = 'readOnly'
      if (target !== main && !materialOnly && (folderScope?.reason || folderScope?.mode === 'blocked')) {
        throw new WorkbenchError('FORBIDDEN', '成员对本次所选工程没有可用范围，请重新核对。', 403)
      }
      if (internal?.directRetryOf) accessMode = 'readOnly'
      if (continuedBot.accessMode === 'readOnly' || dedicated || channelSettings.channelReadOnly || channelMaterials || group || professional?.readOnly ||
          (target !== main || channel && usesDesktopDraft && !matter?.id) && !directAccess) accessMode = 'readOnly'
      if (!internal?.delegation && !internal?.matterContinuation && !internal?.delegationWakeup && (channelStatusQuestion(trimmedPrompt) || playbookQuery(trimmedPrompt))) accessMode = 'readOnly'
      if (accessMode !== 'readOnly' && directAccess) await directAccess(target, 'write')
      const edit = accessMode === 'fullAccess'
      const needsUpfrontWriteClaim = !useHome && edit && !isDelegationRun
      if (internal?.delegation && !internal.delegation.homeDelegation && accessMode !== 'readOnly' && !internal.delegation.treeRoot)
        throw new WorkbenchError('CONFLICT','缺少受管工作树，不能启动可写委派。',409)
      const checkoutRoot = internal?.delegation?.treeRoot ?? checkoutSnapshot?.path ?? null
      if (internal?.delegation?.treeRoot && (!checkoutSnapshot || useHome || accessMode !== internal.delegation.effectivePermission))
        throw new WorkbenchError('CONCURRENT_CHANGE', '工作树授权已变化，请重新委派。', 409)
      const refresh = ordinary && checkoutSnapshot && sameCheckout(storedCheckout,checkoutSnapshot)
      if (accessMode !== 'readOnly' && checkoutSnapshot && (ordinary || !useHome) && !refresh && !assignedCheckout && !(
        storedCheckout.identity
          ? storedCheckout.identity === checkoutSnapshot.identity
          : storedCheckout.path === checkoutSnapshot.path && storedCheckout.branch === checkoutSnapshot.branch &&
            storedCheckout.head === checkoutSnapshot.head && storedCheckout.digest === checkoutSnapshot.digest
      )) {
        throw new WorkbenchError('CONFLICT', '仓库、工作树或分支已更换，请核对绑定工程。', 409)
      }
      // Never force OS sandbox unless explicitly designated by user/assistant (including Home workspaces).
      const convSandboxMode: AgentSandboxMode = conv.sandboxMode === 'required' ? 'required' : 'off'
      const sandboxMode: AgentSandboxMode = convSandboxMode === 'required' || (channel && options.defaultSandbox)
        ? 'required' : 'off'
      const sandboxTriggerSource: 'none' | 'session' | 'channel' | 'assistant' = sandboxMode === 'off'
        ? 'none'
        : channel
          ? (convSandboxMode === 'required' ? 'channel' : 'assistant')
          : 'session'
      // FR-01.3, FR-02, Q6 & Q9: Compute extension policy & workingDir from final dynamically resolved effective permission.
      const homeRoot = useHome ? (homeMaps[0]?.root ?? null) : null
      const effectiveRoot = checkoutRoot ?? homeRoot
      const hasValidCheckout = Boolean((checkoutSnapshot && checkoutRoot && !folderScope?.reason && folderScope?.mode !== 'blocked') || homeRoot)
      let extensionPolicy: AgentExtensionPolicy = 'readonly_only'
      let extensionSkipReason: string | null = null
      let workingDir: string | null = null
      if (runtimeRegistry.get(host)?.ordinaryOnly || workspace?.fileOnly && useHome) {
        extensionPolicy = 'none'
        extensionSkipReason = 'controlled_tools_only'
      } else if (sandboxMode === 'required') {
        extensionPolicy = 'none'
        extensionSkipReason = 'sandbox_mode'
        workingDir = null
      } else if (!checkoutSnapshot && !useHome) {
        extensionPolicy = 'readonly_only'
        extensionSkipReason = 'standalone'
        workingDir = null
      } else if (!useHome && (folderScope?.mode === 'blocked' || folderScope?.reason)) {
        extensionPolicy = 'readonly_only'
        extensionSkipReason = 'folder_blocked'
        workingDir = null
      } else if (fromQueuedNote) {
        extensionPolicy = 'readonly_only'
        extensionSkipReason = 'queued_note_readonly'
        workingDir = effectiveRoot
      } else if (accessMode === 'readOnly') {
        extensionPolicy = 'readonly_only'
        extensionSkipReason = conv.permission === 'fullAccess' && options.permission !== 'fullAccess'
          ? 'assistant_ceiling'
          : 'read_only'
        workingDir = effectiveRoot
      } else if (accessMode === 'requestEdit') {
        extensionPolicy = 'readonly_only'
        extensionSkipReason = conv.permission === 'fullAccess' && options.permission !== 'fullAccess'
          ? 'assistant_ceiling'
          : 'request_edit'
        workingDir = effectiveRoot
      } else if (folderScope?.mode === 'selected') {
        // Q9: Explicit restricted directory rules skip potential write extensions even under fullAccess.
        extensionPolicy = 'readonly_only'
        extensionSkipReason = 'restricted_directory'
        workingDir = effectiveRoot
      } else {
        extensionPolicy = 'full'
        extensionSkipReason = null
        workingDir = effectiveRoot
      }
      if (channelMaterials || dedicated || matter?.id || group || internal?.delegation?.treeRoot) {
        extensionPolicy = 'none'
        extensionSkipReason = 'controlled_tools_only'
        if (matter?.expert || group) workingDir = null
      }
      const [probe] = await Promise.all([
        runtimeRegistry.probe(host, { dataDir: ctx.store.directory, selectedModel: requestedModel }),
        matter?.preflight?.(),
      ])
      if (!probe.status.available) {
        throw new WorkbenchError('NOT_READY', probe.status.message || `${runtimeRegistry.displayName(host)} 宿主当前不可用。`, 503)
      }
      if (sandboxMode === 'required' && !runtimeRegistry.isIsolatedReady(host, probe, { sandboxMode: 'required' })) {
        throw new WorkbenchError(
          'NOT_READY',
          probe.status.sandboxMessage || '当前宿主平台不支持特别指定的 OS 安全沙箱隔离。',
          503,
        )
      }
      const actualModel = probe.status.model ? { provider: probe.status.model.provider, id: probe.status.model.id } : null
      if (requestedModel && (actualModel?.provider !== requestedModel.provider || actualModel.id !== requestedModel.id)) {
        throw new WorkbenchError('CONCURRENT_CHANGE', '当前可用模型与所选服务商或模型不一致，请核对后再发送。', 409)
      }
      const matchedModelSpec = actualModel
        ? probe.models.find(m => m.provider === actualModel.provider && m.id === actualModel.id) ?? null
        : null
      if (thinkingLevel && runtimeRegistry.get(host)?.ordinaryOnly && !probe.status.thinkingLevels.includes(thinkingLevel)) {
        throw new WorkbenchError('CONCURRENT_CHANGE', '当前模型不支持原推理档位，请重新核对。', 409)
      }
      const resolvedModelVision: 'supported' | 'text_only' | 'unknown' =
        matchedModelSpec?.vision
        ?? (actualModel && !inferModelSupportsVision(actualModel) ? 'text_only' : 'unknown')
      // FR-01.2: Pre-dispatch hard block when user actively attaches images on unsupported host or non-vision model (preserves draft & images!).
      if (pickedImages.length > 0 || images.length) {
        const hostAdapter = runtimeRegistry.get(host)
        if (!hostAdapter?.supportsUserImages || probe.status.supportsUserImages === false) {
          const hostLabel = hostAdapter?.displayName ?? host
          throw new WorkbenchError(
            'MULTIMODAL_HOST_UNSUPPORTED',
            probe.status.userImagesBlockedReason
              || `当前运行宿主（${hostLabel}）暂不支持用户图片输入，已保留草稿与图片。请切换至支持视觉的 Pi 助手或移除图片后发送。`,
            400,
          )
        }
        if (resolvedModelVision !== 'supported') {
          const modelLabel = matchedModelSpec?.displayName || (actualModel ? `${actualModel.provider}/${actualModel.id}` : '当前模型')
          const guidance = channel
            ? '请改 @ 具备视觉能力的频道成员、核对成员模型配置或移除全部图片后重发。'
            : rounds.length > 0
              ? '请移除图片，或在运行设置里确认切换至支持视觉输入的模型。'
              : '请先切换至支持视觉输入的模型，或移除全部图片后重发。'
          throw new WorkbenchError(
            'MULTIMODAL_MODEL_UNSUPPORTED',
            `当前模型（${modelLabel}）不支持图片输入，已保留草稿与图片。${guidance}`,
            400,
          )
        }
        for (const image of images) {
          if(!ctx.chatMedia || conv.delegationIsolated || parsed.recipientIds?.length)
            throw new WorkbenchError('FORBIDDEN','当前话题无法接收截图。',403)
          const release = ctx.chatMedia.beginUpload()
          try {
            const media = ctx.chatMedia.uploadDraftImage({
              conversationId:convId, ownerId:String(conv.ownerId), assistantId:parsed.assistantId,
              ...(channel?{channelId:String(channel.id)}:{}), name:'截图.jpg',buffer:image,
            })
            unbound.push(media.mediaId)
            pickedImages.push(media)
          } finally { release() }
        }
        const limits = matchedModelSpec?.inputLimits?.images
        for (const image of pickedImages) {
          const edge = Math.min(image.width, image.height)
          if ((limits?.minEdge && edge < limits.minEdge) ||
              (limits?.maxAspectRatio && Math.max(image.width, image.height) / edge > limits.maxAspectRatio)) {
            throw new WorkbenchError('MULTIMODAL_MODEL_UNSUPPORTED', '图片短边过小或宽高比超出模型限制，请更换图片后重试。已保留草稿。', 400)
          }
        }
        const modelMaxImages = limits?.maxPerMessage
        if (typeof modelMaxImages === 'number' && modelMaxImages > 0 && pickedImages.length > modelMaxImages) {
          throw new WorkbenchError(
            'INVALID_INPUT',
            `当前模型单条消息最多支持 ${modelMaxImages} 张图片，请移除多余图片后再发送。`,
            400,
          )
        }
        if (ctx.chatMedia && !sharedImages) {
          ctx.chatMedia.validateDraftAttachments(convId, pickedImages.map(i => i.mediaId))
        }
      }
      const turnContext = await resolveTurnContext(ctx, {
        rootTopic: matter?.id ? internal?.delegation?.rootConversationId : undefined,
        convId, conv, channel,
        assistantId: parsed.assistantId,
        assistantSettings,
        options,
        trimmedPrompt,
        pickedReferences, delegation: isDelegationRun,
        checkoutSnapshot,
        checkoutRoot,
        folderScope,
        accessMode,
        useHome,
        fromQueuedNote,
        resolvedModelVision,
        matterId: matter?.id,
        controlledOnly: !!group || channelMaterials || dedicated || runtimeRegistry.get(host)?.ordinaryOnly || matter?.expert || matter?.manualSummary,
        actualModel,
      })
      await verifySpecDispatch(ctx, parsed, internal, checkoutSnapshot?.projectId, folderScope, requested)
      if (workspace && (useHome || parsed.scopeRef)) turnContext.staticBaselineDigest += ':scope:' + workspace.preview.scopeVersion
      if (channelMaterials) turnContext.staticBaselineDigest += ':materials:' + parsed.requestId
      if (matter?.id) turnContext.staticBaselineDigest += ':' + matter.id + ':' + (matter.expert ? parsed.requestId : parsed.assistantId)
      const expectedDelivery = !fromQueuedNote && Array.isArray(rawDraft.expectedDelivery)
        ? rawDraft.expectedDelivery.filter((d): d is string => typeof d === 'string' && d.trim().length > 0)
        : []
      const referenceObj = retryOf ? { kind: 'user', roundId: retryOf } : !professional?.omitReference && !fromQueuedNote && rawDraft.reference && typeof rawDraft.reference === 'object' && !Array.isArray(rawDraft.reference)
        ? (rawDraft.reference as ModelRow)
        : null

      const now = new Date().toISOString()
      const assistantName = String(assistantSettings.name ?? parsed.assistantId)
      const effectiveSettings: ModelRow = {
        profileInstruction: turnContext.profileInstruction,
        assistantInstruction: turnContext.assistantInstruction,
        channelInstruction: turnContext.channelInstruction,
        memoryCount: turnContext.residentMemories.length + turnContext.dynamicMemories.length,
        projectFactCount: turnContext.residentProjectFacts.length + turnContext.dynamicProjectFacts.length,
        repoFactFiles: turnContext.repoFactsBundle?.files.filter(f => f.status === 'loaded' || f.status === 'truncated_budget').map(f => f.path) ?? [],
        skillEvidence: {
          owner: asObject(channelSettings.skillComposition).mode === 'independent' ? channel?.id : parsed.assistantId,
          projectId: turnContext.boundProjectId, automatic: turnContext.enabledSkills.length,
          references: turnContext.selectedSkills.map(s=>s.id),
          sources: [...new Map([...turnContext.enabledSkills,...turnContext.selectedSkills].map(s=>[s.id,{id:s.id,name:s.name,version:s.fingerprint,manual:!!s.manualOnly}])).values()],
        },
        skills: [...new Set([...turnContext.enabledSkills, ...turnContext.selectedSkills].map(s => s.name))],
        guiControl: {
          level: turnContext.effectiveGuiPolicy.level,
          notice: turnContext.effectiveGuiPolicy.notice,
          effectiveVisionMode: turnContext.effectiveGuiPolicy.effectiveVisionMode,
          recordTrace: turnContext.effectiveGuiPolicy.recordTrace,
          recordVideo: turnContext.effectiveGuiPolicy.recordVideo,
        },
        ...(folderScope ? { scope: folderScope } : {}),
        ...(turnContext.channelPurpose ? { channelPurpose: turnContext.channelPurpose } : {}),
        ...(turnContext.memberDuty ? { memberDuty: turnContext.memberDuty } : {}),
      }

      const systemDispatch = matter?.locationDispatch || isSystemDispatch(matter?.intent, matter?.automation)
      const recordedPrompt = internal?.delegationWakeup?.transfer ? '已授权转交本批回执。' : trimmedPrompt
      const jobRecord: ModelRow = {
        id: jobId, kind: 'botRound',
        title: systemDispatch ? '工作台 · 系统派发' : `Bot · ${assistantName}`,
        status: 'running',
        roots: checkoutSnapshot && folderScope?.mode !== 'blocked' ? [String(checkoutRoot)] : [],
        createdAt: now, updatedAt: now,
        requestId: parsed.requestId,
        agentHost: host,
        projectId: checkoutSnapshot?.projectId ?? null,
        bot: {
          conversationId: convId,
          ...(conv.contextStart ? { contextStart: conv.contextStart } : {}),
          assistantId: parsed.assistantId,
          assistantName,
          assistantProfile: turnContext.profile,
          prompt: recordedPrompt,
          ...matter?.fields,
          ...(systemDispatch ? { systemDispatch: true, assistantName: '工作台 · 系统派发' } : {}),
          ...(group ? { consultation: group } : {}),
          ...(share ? { approvedOpinions: share } : {}),
          ...(retryOf ? { retryOf } : {}),
          ...(internal?.directRetryOf ? { directRetryOf: internal.directRetryOf } : {}),
          ...(previous ? { continuation } : {}),
          // A one-off model choice must not make its reply available to the default model.
          ...(deliveryScope ? { routingScope: switchModel ? sha256(JSON.stringify([deliveryScope, actualModel])) : deliveryScope,
            routeReason: group ? group.attempt ? '仅补此人' : '分别答复' : professional?.reason } : {}),
          draftVersion: usesDesktopDraft ? parsed.draftVersion : -1,
          ...(usesDesktopDraft && rawDraft.intakeId ? { intakeId: rawDraft.intakeId } : {}),
          ...(externalRequest ? { submissionSource: 'cli' } : {}),
          fromQueuedNote,
          grantId: null,
          accessMode,
          ...(ordinary ? { operations: { ...intent,
            facts: accessMode === 'readOnly' ? [] : intent.facts.filter(path => folderScope?.mode !== 'selected' ||
              Object.keys(folderScope.directories).some(dir => path.startsWith(dir + '/'))),
            push: accessMode !== 'readOnly' && intent.push, commit: accessMode !== 'readOnly' && intent.commit } } : {}),
          ...(accessMode !== requested || accessMode !== limitBotPermission(conv.permission, options.permission)
            ? { accessReason: intent.readOnly ? '本轮明确要求只读或预览' : fromQueuedNote ? '排队接续只读'
                : folderScope?.reason || (!checkoutSnapshot && !useHome ? '未绑定有效工程' : '受角色、目录或任务范围限制') } : {}),
          // A host default may resolve to a concrete model. Compare retries
          // against the original selection and retain the resolved one for history.
          requestedRuntime: { host, model: requestedModel, ...(thinkingLevel ? { thinkingLevel } : {}) },
          runtime: {
            host,
            model: actualModel,
            ...(thinkingLevel ? { thinkingLevel } : {}),
          },
          checkout: checkoutSnapshot,
          ...(useHome ? { homeWorkspace: true, workspaceFilesOnly: !!workspace?.fileOnly } : {}),
          browserPolicyDigest: sha256(JSON.stringify([conv.guiControl, options.guiControl])),
          specChange: parsed.specChange, scopeRef: parsed.scopeRef, scopeVersion: parsed.scopeVersion, preferredHomeId: parsed.homeId,
          edit,
          effectiveSettings,
          ...(referenceObj ? { reference: referenceObj } : {}),
          ...(expectedDelivery.length ? { expectedDelivery } : {}),
          ...(internal?.delegation ? { delegation: { ...internal.delegation, treeRoot: undefined } } : {}),
          ...(internal?.delegationWakeup ? { delegationWakeup: internal.delegationWakeup } : {}),
        },
        error: null,
      }

      if (needsUpfrontWriteClaim && !ctx.projectWriteClaimAcquirer) {
        throw new WorkbenchError('NOT_READY', '工程写入占用服务不可用。', 503)
      }
      const writeClaim =
        needsUpfrontWriteClaim && checkoutRoot && ctx.projectWriteClaimAcquirer
          ? await ctx.projectWriteClaimAcquirer(checkoutRoot, `Bot 对话授权编辑 · ${assistantName}`)
          : null

      let bindingReserved = false
      try {
        // A member's own repository has no topic checkout. Pin it at preflight and recheck after acquiring the write claim.
        if (assignedCheckout && (!checkoutSnapshot?.identity || (await ctx.admin.checkout(target)).identity !== checkoutSnapshot.identity))
          throw new WorkbenchError('CONCURRENT_CHANGE', '成员工程、工作树或分支已更换，请重新核对。', 409)
        const latestConv = ctx.directoryRepo.find(BOT_CONVERSATION_KIND, convId)
        if (!latestConv || Number(latestConv.version ?? 0) !== convVersion) {
          throw new WorkbenchError('CONCURRENT_CHANGE', '会话已变化，请刷新后重试。', 409, { reason: 'conversationVersion' })
        }
        if (checkoutSnapshot && !useHome) {
          const project = ctx.workbench.project(checkoutSnapshot.projectId)
          if (project.active !== true || getRoot(project) !== checkoutSnapshot.path) {
            throw new WorkbenchError('CONCURRENT_CHANGE', '所绑定项目已停用或目录已变化，请重新核对后发送。', 409)
          }
        }
        if (ctx.contextSync?.isConversationInvalidated(convId)) {
          throw new WorkbenchError('FORBIDDEN', '原会话因范围或敏感配置变更已失效，请新建干净会话继续。', 403)
        }
        {
          if (turnContext.boundProjectId && ctx.memoryFacts && turnContext.factRevision !==
            ctx.memoryFacts.getInjectableFactsForProject(turnContext.boundProjectId).docRevision)
            throw new WorkbenchError('CONCURRENT_CHANGE', '工程事实已变更，请重新核对后发送。', 409)
          const latestOptions = parseBotAssistantOptions(ctx.directoryRepo.find(BOT_OPTIONS_KIND, parsed.assistantId))
          if (latestOptions.revision !== options.revision) {
            throw new WorkbenchError('CONCURRENT_CHANGE', '助手设置已变化，请重新核对权限和技能后发送。', 409)
          }
          if (writeClaim || turnContext.enabledSkills.length || turnContext.skillReferences.length) {
            const liveSkills = turnContext.loadRoundSkills()
            if (turnContext.enabledSkills.some(old=>!liveSkills.some(s=>s.available && s.enabled && s.id === old.id && s.fingerprint === old.fingerprint)))
              throw new WorkbenchError('CONCURRENT_CHANGE','当前技能已变化，请核对后发送。',409)
            for (const ref of turnContext.skillReferences) resolveSelectedSkill(ref, liveSkills)
          }
        }
        const { recordedReferences, historyBlock: references, bytes } = prepareReferences(ctx, convId, turnContext, pickedReferences,
          usesDesktopDraft && !channel && !matter && !conv.delegationIsolated)
        const historyBlock = [references, opinions].filter(Boolean).join('\n')
        if (recordedReferences.length) asObject(jobRecord.bot).composerReferences = recordedReferences
        if (isMobileClient && internal?.mobileDeviceId) {
          asObject(jobRecord.bot).submittedByDeviceId = internal.mobileDeviceId
          asObject(jobRecord.bot).submittedByDeviceName = internal.mobileDeviceName ?? internal.mobileDeviceId
          asObject(jobRecord.bot).submissionSource = 'mobile'
          if (imageDigest) Object.assign(asObject(jobRecord.bot), {mobileImageDigest:imageDigest,mobileCommandDigest})
        }

        const topicHistory = isDirect && usesDesktopDraft && !!internal?.manageAudience && !switchModel &&
          !share && !group && !fromQueuedNote && !matter?.id && !conv.delegationIsolated && !channelMaterials && !parsed.channelProject && !isDelegationRun && !isDelegationWakeup
        if(topicHistory && deliveryScope) asObject(jobRecord.bot).topicAudience = publication(ctx,conv,parsed.assistantId,!!parsed.recipientIds?.length || !!referenceObj || !!previous || !!retryOf)
        const receipts = useHome || (checkoutSnapshot && !isDelegationRun && !deliveryScope && !matter?.expert && port?.tracksWorkspaceWrites)
          ? priorWrites(ctx, rounds, conv, !channel, matter?.id) : undefined
        const info = isDirect && !group && !isDelegationRun && !isDelegationWakeup && !matter?.id && !fromQueuedNote &&
          internal?.workspaceAccess ? await readChannelContext(ctx, convId, trimmedPrompt, main, channelSettings, options, internal.workspaceAccess, {
            assistantId: parsed.assistantId, includeRoster: usesDesktopDraft && !share && !parsed.channelProject && !internal.matterContinuation && !internal.consultation && !conv.delegationIsolated,
            allowStatus: target === main && !!checkoutSnapshot && !channelMaterials && (!deliveryScope || permitsRoutedSummary(professional, internal.manageAudience, !!share)),
            onlyMain: !!parsed.channelProject || folderScope?.mode !== 'default',
          }) : undefined
        const historySummary = ordinary && !channel && !isDelegationRun && !fromQueuedNote && !externalRequest &&
          !isMobileClient && !share && !switchModel && folderScope?.mode === 'default' && !conv.delegationIsolated
          ? soloBrief(ctx,conv,rounds,trimmedPrompt) : undefined
        if (info?.digest) turnContext.staticBaselineDigest += ':channel:' + info.digest
        const { assembled, plan } = fitTurn(reduceHistory => assembleTurnPromptAndSession(ctx, {
          channelBrief: info?.brief, projectSummary: info?.summary ?? historySummary, historyBlock, historyReferenceBytes: bytes + Buffer.byteLength(opinions), reduceHistory, priorWrites: receipts,
          topicHistory, deliveryScope, independent: !!group, followRound: professional?.followRound,
          receiptTransfer: !!internal?.delegationWakeup?.transfer,
          matterId: matter?.id, expert: !!group || matter?.expert || channelMaterials,
          convId, conv, channel,
          assistantId: parsed.assistantId,
          assistantName, jobId, now, host,
          model: actualModel,
          roundsCount: rounds.length,
          trimmedPrompt, rawDraft: retryOf || professional?.omitReference ? { ...rawDraft, reference: referenceObj } : rawDraft, recordedReferences, expectedDelivery,
          checkoutSnapshot, folderScope, accessMode, edit,
          useHome, homeMaps,
          filesOnly: workspace?.fileOnly,
          options, fromQueuedNote, isDelegationRun, isDelegationWakeup, turnContext,
          getFirstRunShapingState: id => getFirstRunShapingState(ctx, id),
        }), {
          window: matchedModelSpec?.contextWindow ?? probe.status.contextWindow,
          byteLimit: matchedModelSpec?.inputLimits?.maxRequestBytes,
          images: pickedImages.length,
        })
        const recordsToSave: Array<{ kind: string, id: string, payload: ModelRow }> = [
          { kind: 'job', id: jobId, payload: encodeDshRecord('job', jobRecord) },
        ]
        if (!systemDispatch && assembled.shapingState) recordsToSave.push({
          kind: BOT_FIRST_RUN_SHAPING_KIND, id: parsed.assistantId, payload: assembled.shapingState,
        })
        if (homeMaps.length === 1 && !workspace?.maps[0]?.localOnly && !ctx.directoryRepo.has(BOT_HOME_SELECTION_KIND, convId)) {
          const map = homeMaps[0]!
          recordsToSave.push({ kind: BOT_HOME_SELECTION_KIND, id: convId, payload: { homeId: map.id, root: map.root } })
        }
        const clearGrant = !systemDispatch && !internal?.directRetryOf && !internal?.consultation && latestConv.grant && !matter?.automation && !externalRequest && !internal?.delegationWakeup?.transfer
        if (clearGrant || (refresh && storedCheckout.identity !== checkoutSnapshot?.identity)) {
          recordsToSave.push({
            kind: BOT_CONVERSATION_KIND,
            id: convId,
            payload: { ...latestConv, ...(clearGrant ? {grant:null} : {}), ...(refresh ? {checkout:checkoutSnapshot} : {}), version: convVersion + 1 },
          })
        }

        checkRecipient()
        runtimeRegistry.get(host)?.validateTarget?.(ctx.store.directory, requestedModel)
        if (ctx.contextSync?.isConversationInvalidated(convId)) throw new WorkbenchError('FORBIDDEN', '当前会话已失效，请新建会话。', 403)
        ctx.getDelegation()?.assertRoundMayStart(internal?.delegation, internal?.delegationWakeup, parsed)
        if (isMobileClient && accessMode === 'fullAccess' && !internal?.recheckMobile)
          throw new WorkbenchError('FORBIDDEN', '完全访问权限已变化，请核对原会话并重新核验。', 403)
        internal?.recheckMobile?.()
        verifyProject()
        if (professional || group) verifyDelivery(ctx, convId, deliveries, tags)
        if (share) verify?.()
        const guards = matter?.stage(recordsToSave, latestConv, jobId, checkoutSnapshot?.projectId ?? null, checkoutSnapshot?.identity, accessMode !== 'readOnly')
        const receipt = submission?.stage(jobId, pickedImages.map(image => image.mediaId))
        if (receipt) {
          bindingReserved = pickedImages.length > 0
          recordsToSave.push(receipt.record)
        }
        const boundImages: UserImageAttachmentDto[] = !sharedImages && pickedImages.length > 0 && ctx.chatMedia
          ? ctx.chatMedia.bindDraftImagesToRound(convId, jobId, pickedImages.map(i => i.mediaId))
          : pickedImages
        unbound.length=0
        if (boundImages.length > 0 && !sharedImages) {
          asObject(jobRecord.bot).images = boundImages
        }
        const promptReadableSummary = recordedPrompt
          || (boundImages.length === 1 ? '[图片]' : boundImages.length > 1 ? `[${boundImages.length} 张图片]` : '')

        info?.verify?.()
        ctx.store.commitEffects({
          guards: receipt ? [...(guards ?? []), receipt.guard] : guards, records: recordsToSave,
          events: systemDispatch ? [{
            jobId, kind: 'matterDispatchStarted', createdAt: now,
            payload: { matterId: matter!.id, grantId: matter!.automation?.grantId, requestId: parsed.requestId },
          }] : [
            { jobId, kind: 'run', payload: { prompt: promptReadableSummary }, createdAt: now },
            ...(internal?.consultation || internal?.directRetryOf ? [] : [{
              jobId, kind: 'userMessage', createdAt: now,
              payload: { text: recordedPrompt, ...(boundImages.length > 0 ? { images: boundImages } : {}) },
            }]),
            { jobId, kind: 'botContextInjection', payload: { ...assembled.trace, ...plan }, createdAt: now },
            { jobId, kind: 'agentDispatching', payload: { host }, createdAt: now },
          ],
        })
        ctx.onChanged?.()
        if (!internal?.directRetryOf && !fromQueuedNote && !isDelegationRun && !isDelegationWakeup && !internal?.matterContinuation) {
          ctx.autoTitle.schedule({
            conversationId: convId, host, model: actualModel, prompt: promptReadableSummary,
            selectedSkillNames: turnContext.selectedSkills.map(skill => skill.name),
            isChannel: Boolean(channel),
          })
        }

        const controller = new AbortController()
        const diffs = new Map<string, FileDiffRecord>()
        const waiters = new Map<string, RoundWaiter>()
        const nextRoundCount = rounds.length + 1
        const runPromise = executeRound(ctx, {
          systemDispatch,
          historyScope: topicHistory ? deliveryScope : undefined, separateAnswer: !!group, professional: !!professional || !!group, verifyChannelDelivery: verify,
          imageSourceJob: sharedImages ? internal?.consultation?.root : undefined,
          verifySubagentRecipient: !internal?.directRetryOf && !group && !fromQueuedNote && !externalRequest && !isMobileClient && !internal?.mobileDeviceId &&
            !internal?.restrictMatters && !dedicated && !matter?.automation && !matter?.expert && !channelMaterials &&
            !isDelegationWakeup && !matter?.manualSummary && hasValidCheckout ? checkRecipient : undefined,
          allowDesktopMemory: !group && !externalRequest && !isMobileClient && !internal?.mobileDeviceId &&
            !matter && !internal?.matterId &&
            !isDelegationRun && !isDelegationWakeup && !internal?.delegation && !internal?.matterContinuation,
          matterId: matter?.id, matterIntent: matter?.intent, automatedMatter: !!matter?.automation, matterExpert: matter?.expert, assignedIds: matter?.assignedIds,
          matterManualSummary: matter?.manualSummary, invitedId: internal?.matterContinuation?.expertId,
          receivingSummary: !!internal?.delegationWakeup, receiptTransfer: internal?.delegationWakeup?.transfer,
          jobId,
          convId,
          assistantId: parsed.assistantId,
          channelId: channel ? String(channel.id) : null,
          convTitle: String(conv.title ?? assistantName),
          boundProjectId: turnContext.boundProjectId,
          channelMaterials,
          channelTarget: isDirect && main && !materialOnly ? { main, explicit: parsed.channelProject, assigned: !!directAccess } : undefined,
          isChannel: Boolean(channel),
          isFirstRunShaping: !systemDispatch && assembled.isFirstRunShaping,
          ...(ordinary ? { operations: intent, projectAccess: interactive || undefined } : { projectAccess: isDirect ? internal?.workspaceAccess : undefined }),
          rawPrompt: trimmedPrompt,
          nativeResumed: assembled.sessionResumed,
          automaticContext: assembled.trace.automaticContext as ModelRow | undefined,
          historyGap: assembled.historyGap,
          unknownReceipt: assembled.unknownReceipt,
          priorWrites: receipts,
          staticBaselineDigest: turnContext.staticBaselineDigest,
          transientContext: !!historyBlock || !!turnContext.ignoredMemoryIds.length, ignoredMemoryIds: turnContext.ignoredMemoryIds,
          seenMemories: usedBaseline(turnContext.currentSeenMemories, assembled.sessionRec?.seenMemories),
          seenProjectFacts: usedBaseline(turnContext.currentSeenProjectFacts, assembled.sessionRec?.seenProjectFacts),
          seenSkills: turnContext.currentSeenSkills,
          seenRepoFactsDigest: turnContext.repoFactsBundle?.digest ?? null,
          seenRepoFactsSecurityState: turnContext.repoFactsBundle?.securityState ?? 'clean',
          priorReadSkillIds: assembled.sessionResumed && Array.isArray(assembled.sessionRec?.readSkillIds)
            ? assembled.sessionRec.readSkillIds.filter((s): s is string => typeof s === 'string')
            : [],
          enabledSkills: turnContext.enabledSkills,
          selectedSkills: turnContext.selectedSkills,
          usedManualSkill: turnContext.usedManualSkill,
          nextRoundCount,
          host,
          prompt: (previous ? '本轮续办原任务。先核对当前工程、原轮回执及实际改动，仅推进未完成部分。已完成的步骤不得重复执行，结果未知先核实。不得沿用过期授权。\n' : '') +
            (previous && Array.isArray(continuation.supplements) ? '用户对原任务的补充（不代表任何授权）\n' +
              continuation.supplements.join('\n') + '\n' : '') +
            (group ? '本轮仅提供你本人的独立只读意见。仅根据本次获准材料作答，不联系其他成员、不汇总、不执行修改。\n' :
            professional ? '本轮仅由你本人接手。区分材料、工程查证、实际验证和未核实的部分。\n' : '') +
            (professional && !professional.readOnly && scaffoldRequest(trimmedPrompt)
              ? '在已有工程按用户要求初始化并自验，先核对约定和文件冲突。仅在已有授权内操作，遇到冲突保留原文件。回报落点、文件、自验结果和未完成项。不自动创建三仓或要求先写完整规格。\n' : '') +
            (assembled.fullPrompt || (boundImages.length > 0 ? '请结合附带的图片回答。' : '')),
          userImages: boundImages,
          modelImageResize: matchedModelSpec?.inputLimits?.images?.resize,
          checkoutSnapshot,
          checkoutRoot,
          ...(useHome ? { home: { conversation: conv, maps: homeMaps, fileOnly: !!workspace?.fileOnly,
            access: interactive || undefined } } : {}),
          folderScope,
          accessMode,
          sandboxMode,
          sandboxTriggerSource,
          extensionPolicy,
          extensionSkipReason,
          workingDir,
          hasValidCheckout,
          model: actualModel,
          thinkingLevel,
          dshSessionsDir: assembled.dshSessionsDir,
          piSessionsDir: assembled.piSessionsDir,
          priorDshSessionId: assembled.priorDshSessionId,
          priorPiSessionFile: assembled.priorPiSessionFile,
          controller,
          diffs,
          waiters,
          writeClaim,
          guiPolicy: turnContext.effectiveGuiPolicy,
          assistantName,
          fromQueuedNote,
          fromExternalRequest: externalRequest,
          delegation: internal?.delegation,
        }).catch(() => {
          // executeRound handles error settlement internally; defensive catch prevents unhandled rejection.
        })
        ctx.activeJobs.set(jobId, {
          jobId,
          conversationId: convId,
          host,
          assistantId: parsed.assistantId,
          controller,
          promise: runPromise,
          diffs,
          waiters,
        })

        if (group && !group.attempt && !internal?.singleWaitingMember) {
          void runPromise.then(() => {
            // A late answer can settle as completed after Stop. It must not start a new delivery.
            if (!controller.signal.aborted) return nextConsultation(ctx, convId, group, parsed.assistantId)
          })
            .catch(() => ctx.onChanged?.()) // Leave an unknown receipt for inspection, never replay the turn.
        }
        return recordedJob(jobRecord)
      } catch (error) {
        writeClaim?.release()
        if (bindingReserved && !ctx.store.jobByRequest(parsed.requestId)) {
          const result = checkChannelReceipt(ctx, convId, parsed.requestId, true)
          if (result.state !== 'notAccepted')
            throw new WorkbenchError('CONFLICT', '图片归属待核对，请保留原草稿。', 409, { botRequestPending: 'true' })
        }
        throw error
      }
    })
  } finally {
    ctx.pendingAccepts.delete(parsed.requestId)
    for (const unboundMediaId of unbound) {
      try {ctx.chatMedia?.removeDraftImage(convId,unboundMediaId)} catch { /* expired drafts are collected separately */ }
    }
  }
}
