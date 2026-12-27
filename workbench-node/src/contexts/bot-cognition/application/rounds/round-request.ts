import { contextMode } from './memory-selection.js'
import { captureAccess, savedAccess } from '../task-access.js'
import { continuationIndex } from './channel-continuation.js'
import { memberUnassigned } from '../../domain/channel-member-skills.js'
import { createHash } from 'node:crypto'
import { recordedJob, terminalJobStatus } from '../../../../kernel/storage/history.js'
import { WorkbenchError } from '../../../../protocol.js'
import { composerReferences } from '../../../../protocol/contracts/bot-composer.js'
import { BOT_MAX_USER_IMAGES_PER_TURN, userImageAttachmentsSchema, type UserImageAttachmentDto } from '../../../../protocol/contracts/bot-media.js'
import { newId, type ModelRow } from '../../../../store.js'
import { assertRuntimeNotRetired, normalizeActiveAgentHost } from '../../../agent-runtime/index.js'
import { applyDefaults, type RunInheritance } from '../admin/run-inheritance.js'
import { asArray, asObject, sendSchema } from '../local-bot-prompt.js'
import { draftFor, matterRequest } from './channel-message.js'
import { originalMaterials } from './channel-consultations.js'
import { BOT_CATALOG_KIND, BOT_CONVERSATION_KIND, selectionKey, type ExecuteRoundParams, type RoundInternalOptions, type RoundRuntimeContext } from './round-types.js'

// A legacy board preview carries its original local project set from the
// authenticated route. Restrict *every* consumer of the live access callback,
// including context assembly, before resolving the channel checkout.
export function restrictTaskPreview(ctx: RoundRuntimeContext, conversationId: string,
  parsed: ReturnType<typeof sendSchema.parse>, internal?: RoundInternalOptions): RoundInternalOptions | undefined {
  if (!internal?.readonlyTaskProjects) return internal
  const access = internal.workspaceAccess
  const allowed = new Set(internal.readonlyTaskProjects)
  const conv = ctx.directoryRepo.find(BOT_CONVERSATION_KIND, conversationId)
  const main = String(asObject(conv?.checkout).projectId ?? '')
  const assigned = ctx.matters?.projectFor(parsed.assistantId, main, conversationId)
  if (!access || !main || !assigned || !allowed.has(assigned) || parsed.turnPolicy?.action !== 'preview' ||
      parsed.recipientIds?.length !== 1 || parsed.recipientIds[0] !== parsed.assistantId ||
      parsed.channelProject && parsed.channelProject !== assigned || internal.boardCommands || internal.boardProjects)
    throw new WorkbenchError('FORBIDDEN', '只读交办的工程、接收人或权限范围已变化。', 403)
  return { ...internal, workspaceAccess: async (project, mode) => {
    if (mode !== 'read' || project !== undefined && !allowed.has(project) ||
        ctx.matters?.projectFor(parsed.assistantId, main, conversationId) !== assigned)
      throw new WorkbenchError('FORBIDDEN', '该操作超出只读交办的工程范围。', 403)
    await access(project, mode)
  } }
}

// Both the initial lookup and the check inside the conversation lock must
// compare the same original request, including its device and attachment digest.
export function prepareRoundRequest(
  ctx: RoundRuntimeContext,
  convId: string,
  body: unknown,
  internal?: RoundInternalOptions,
) {
  // Keep image bytes out of the ordinary command, prompt, logs, and desktop draft.
  const { mobileImage, ...command } = asObject(body)
  const parsed = sendSchema.parse(command)
  const images: Buffer[] = []
  if (mobileImage !== undefined) {
    const inline = asObject(mobileImage)
    const reject = () => new WorkbenchError('INVALID_INPUT', '请核对收件助手和图片大小，重新选图。', 400)
    if (
      internal?.clientScope !== 'mobile' ||
      !internal.mobileDeviceId ||
      inline.recipient !== parsed.assistantId ||
      !Array.isArray(inline.data) ||
      !inline.data.length ||
      inline.data.length > BOT_MAX_USER_IMAGES_PER_TURN
    )
      throw reject()
    let size = 0
    for (const data of inline.data) {
      if (
        typeof data !== 'string' ||
        (size += data.length) > 896 * 1024 ||
        !/^data:image\/jpeg;base64,[a-zA-Z0-9+/]+={0,2}$/.test(data)
      )
        throw reject()
      const image = Buffer.from(data.slice('data:image/jpeg;base64,'.length), 'base64')
      if (image[0] !== 255 || image[1] !== 216 || image[2] !== 255 || image.at(-2)!==255 || image.at(-1)!==217 ||
        image.toString('base64')!==data.slice('data:image/jpeg;base64,'.length)) throw reject()
      images.push(image)
    }
  }
  const imageDigest = images.length
    ? createHash('sha256')
        .update(JSON.stringify(asObject(mobileImage).data))
        .digest('hex')
    : undefined
  const fromQueuedNote = internal?.fromQueuedNote === true
  const externalRequest = internal?.externalRequest === true
  const isMobileClient = internal?.clientScope === 'mobile'
  const isDelegationRun = Boolean(internal?.delegation)
  const isDelegationWakeup = Boolean(internal?.delegationWakeup)
  const usesDesktopDraft =
    !internal?.fromGuidance &&
    !isMobileClient &&
    !externalRequest &&
    !fromQueuedNote &&
    !isDelegationRun &&
    !isDelegationWakeup &&
    !internal?.matterContinuation
  if (!externalRequest && ctx.directoryRepo.has('botExternalRequest', parsed.requestId)) {
    throw new WorkbenchError('CONFLICT', '请求标识已用于外部 Bot 交办。', 409, { reason: 'requestMismatch' })
  }
  if ((fromQueuedNote || internal?.queuedDraft) && parsed.grantId !== null) {
    throw new WorkbenchError('FORBIDDEN', '队列消息不能继承原轮的写入批准。', 403)
  }
  const trimmedPrompt = parsed.prompt.trim()
  const requestedReferences = parsed.composerReferences ?? []
  const requestedSelection = selectionKey(requestedReferences)
  const requestedImages = usesDesktopDraft ? (parsed.images ?? []) : []
  const requestedImageKey = requestedImages.map((i) => i.mediaId).join(',')
  const replay = (stored: ModelRow) => {
    const rec = recordedJob(stored)
    const bot = asObject(rec.bot)
    const requested = asObject(bot.requestedRuntime ?? bot.runtime)
    const storedImgKey = Array.isArray(bot.images)
      ? bot.images
          .map((i) => (i && typeof i === 'object' ? String((i as Record<string, unknown>).mediaId ?? '') : ''))
          .filter(Boolean)
          .join(',')
      : ''
    if (
      rec.kind === 'botRound' &&
      (bot.submissionSource === 'cli') === externalRequest &&
      bot.conversationId === convId &&
      bot.assistantId === parsed.assistantId &&
      bot.retryOf === parsed.retryRoundId &&
      JSON.stringify(bot.boardProjects) === JSON.stringify(internal?.boardProjects) &&
      JSON.stringify(bot.turnPolicy) === JSON.stringify(parsed.turnPolicy) &&
      (!parsed.expectedRuntime ||
        (requested.host === parsed.expectedRuntime.host &&
          (requested.thinkingLevel ?? null) === (parsed.expectedRuntime.thinkingLevel ?? null) &&
          asObject(requested.model).provider === parsed.expectedRuntime.model?.provider &&
          asObject(requested.model).id === parsed.expectedRuntime.model?.id)) &&
      (internal?.delegationWakeup?.transfer
        ? asObject(asObject(bot.delegationWakeup).transfer).requestId === internal.delegationWakeup.transfer.requestId &&
          asObject(asObject(bot.delegationWakeup).transfer).digest === internal.delegationWakeup.transfer.digest
        : !asObject(bot.delegationWakeup).transfer && bot.prompt === trimmedPrompt) &&
      (bot.matterRequest ?? '') === matterRequest(parsed) &&
      (internal?.matterId == null || bot.matterId === internal.matterId) &&
      (!isMobileClient ||
        (bot.submittedByDeviceId === internal?.mobileDeviceId && bot.mobileImageDigest === imageDigest)) &&
      (imageDigest ? !!storedImgKey : storedImgKey === requestedImageKey) &&
      (bot.grantId ?? null) === parsed.grantId &&
      !bot.verificationSource && JSON.stringify(bot.specChange) === JSON.stringify(parsed.specChange) &&
      bot.preferredHomeId === parsed.homeId && bot.scopeVersion === parsed.scopeVersion && bot.scopeRef === parsed.scopeRef &&
      selectionKey(asArray(bot.composerReferences)) === requestedSelection &&
      ((!requestedReferences.length && !requestedImages.length) || bot.draftVersion === parsed.draftVersion)
    ) {
      return rec
    }
    throw new WorkbenchError('CONFLICT', '请求标识已用于不同的 Bot 任务。', 409)
  }
  return {
    parsed,
    images,
    imageDigest,
    mobileCommandDigest: imageDigest ? createHash('sha256').update(JSON.stringify(command)).digest('hex') : undefined,
    fromQueuedNote,
    externalRequest,
    isMobileClient,
    isDelegationRun,
    isDelegationWakeup,
    usesDesktopDraft,
    trimmedPrompt,
    requestedSelection,
    requestedImageKey,
    replay,
  }
}

// Read only after acquiring the conversation lock and checking for a replay again.
export function prepareRoundDraft(
  ctx: RoundRuntimeContext,
  convId: string,
  request: ReturnType<typeof prepareRoundRequest>,
  internal?: RoundInternalOptions,
) {
  const {
    parsed, images, fromQueuedNote, externalRequest, isMobileClient, usesDesktopDraft,
    trimmedPrompt, requestedSelection, requestedImageKey,
  } = request
  const conv = ctx.directoryRepo.find(BOT_CONVERSATION_KIND, convId)
  if (!conv) throw new WorkbenchError('NOT_FOUND', 'Bot 会话不存在。', 404)
  const catalogRaw = ctx.directoryRepo.find(BOT_CATALOG_KIND, 'main')
  const assistants = asArray(catalogRaw?.assistants)
  const channels = asArray(catalogRaw?.channels)
  const owner = [...assistants, ...channels].find(row => row.id === conv.ownerId)
  if (owner?.archived === true) {
    throw new WorkbenchError('CONFLICT', '对象已归档，只能回看历史。', 409)
  }
  if (conv.archived === true) {
    throw new WorkbenchError('CONFLICT', '历史对话只读。', 409)
  }
  if (ctx.contextSync?.isConversationInvalidated(convId)) {
    throw new WorkbenchError('FORBIDDEN', '原会话因安全撤回或敏感配置变更已失效，请新建干净会话继续。', 403)
  }
  const parallelSend = internal?.localHandoffSend && !fromQueuedNote && !isMobileClient && !externalRequest &&
    ctx.handoff?.allowsParallelSend(convId)
  if (!parallelSend && ctx.handoff?.isDraftingForConversation(convId)) {
    throw new WorkbenchError('CONFLICT', '当前正在生成结构化交接摘要，请等待完成或停止后再继续。', 409)
  }
  const convVersion = typeof conv.version === 'number' ? conv.version : 0
  if (convVersion !== parsed.version) {
    throw new WorkbenchError('CONCURRENT_CHANGE', '会话已变化，请刷新后重试。', 409, { reason: 'conversationVersion' })
  }
  const view = ctx.bots.conversation(convId)
  const inheritance = view.conversation.inheritance as RunInheritance | undefined
  if (inheritance?.pending.length || inheritance?.automatic.some(key =>
    key === 'project' || key === 'runtime' || key === 'thinkingLevel' || fromQueuedNote || isMobileClient || externalRequest)) {
    throw new WorkbenchError('CONCURRENT_CHANGE', '助手设置已变化，请先在本话题的运行设置中核对后发送。', 409,
      { reason: inheritance.pending.length ? 'runReview' : 'runDefaults' })
  }
  // Capture unambiguous defaults for this turn even if the desktop has not been reopened.
  if (inheritance?.needsSync) Object.assign(conv, applyDefaults(conv, inheritance))
  const rounds = view.rounds
  if (rounds.some(r => !terminalJobStatus(String(r.status ?? '')))) {
    throw new WorkbenchError('CONFLICT', '当前仍有未结束的执行轮次。', 409, { reason: 'conversationBusy' })
  }
  const jobId = newId()
  const rawDraft = internal?.queuedDraft ?? (usesDesktopDraft ? draftFor(conv, parsed.draftMatterId) : {})
  const continuation = asObject(rawDraft.continuation)
  const retryId = internal?.directRetryOf ?? parsed.retryRoundId
  if (retryId) {
    const prior = rounds.find(row => row.id === retryId)
    assertRuntimeNotRetired(asObject(asObject(prior?.bot).runtime).host ?? prior?.agentHost)
  }
  if (parsed.retryRoundId && view.unreviewedRoundIds.includes(parsed.retryRoundId))
    throw new WorkbenchError('CONCURRENT_CHANGE', '原任务执行结果待核对，请先查看回执。', 409)
  if (continuation.sourceRoundId) {
    const index = continuationIndex(view)
    const prior = index.latest.get(String(continuation.rootRoundId))
    const source = asObject(prior?.bot)
    if (!channels.some(c => c.id === conv.ownerId) || !internal?.manageAudience || !rawDraft.intakeId ||
        !prior || prior.id !== continuation.sourceRoundId || source.gitPending || source.gitPushPending ||
        !['interrupted','failed','canceled','cancelled','stopped'].includes(String(prior.status)) ||
        view.unreviewedRoundIds.includes(String(prior.id)) ||
        index.receipts.has(String(rawDraft.intakeId)))
      throw new WorkbenchError('CONCURRENT_CHANGE', '原任务已有回执或归属变化，请刷新查看原消息。', 409)
  }
  const pickedReferences = fromQueuedNote ? [] : composerReferences.parse(rawDraft.composerReferences ?? [])
  const draftImagesParsed = usesDesktopDraft
    ? userImageAttachmentsSchema.safeParse(rawDraft.images ?? [])
    : { success: true as const, data: [] as UserImageAttachmentDto[] }
  const pickedImages: UserImageAttachmentDto[] = draftImagesParsed.success ? draftImagesParsed.data : []
  const sharedImages = internal?.consultation && !internal.consultation.attempt
  if (internal?.consultation) pickedImages.push(...originalMaterials(ctx, convId, internal.consultation))
  if (internal?.retryImages?.length) {
    if (!ctx.chatMedia) throw new WorkbenchError('CONFLICT', '图片服务不可用。', 409)
    pickedImages.push(...ctx.chatMedia.validateDraftAttachments(convId, internal.retryImages))
  }
  if (!trimmedPrompt && !pickedReferences.some(item => item.kind === 'skill') && pickedImages.length === 0 && !images.length) {
    throw new WorkbenchError('INVALID_INPUT', '请输入任务描述、附带图片或选择本轮技能。')
  }
  if (usesDesktopDraft) {
    if (Number(rawDraft.version ?? 0) !== parsed.draftVersion) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '任务草稿已变化，请重新保存草稿。', 409)
    }
    if (!internal?.queuedDraft && rounds.some(round => asObject(round.bot).draftVersion === parsed.draftVersion &&
        asObject(round.bot).draftMatterId === parsed.draftMatterId)) {
      throw new WorkbenchError('CONFLICT', '这份草稿已发送，请查看原轮或保存新草稿。', 409)
    }
    if (String(rawDraft.text ?? '').trim() !== trimmedPrompt) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '任务草稿已变化，请重新保存草稿。', 409)
    }
    const policy = parsed.turnPolicy
    const linked = asObject(rawDraft.prepared)
    if ((rawDraft.previewOnly && policy?.action !== 'preview') ||
        (rawDraft.prepared && policy?.action !== 'preview' && policy?.action !== 'question' &&
         (policy?.action !== 'edit' || !policy.source || linked.id !== policy.source.id ||
          linked.at !== policy.source.at || linked.path !== policy.source.path))) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '草稿的写入范围或预览方式已变化，请重新核对。', 409)
    }
    if (selectionKey(pickedReferences) !== requestedSelection) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '任务草稿中的技能或助手引用已变化，请重新核对后发送。', 409)
    }
    if (pickedImages.map(i => i.mediaId).join(',') !== requestedImageKey) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '任务草稿中的图片附件已变化，请重新核对后发送。', 409)
    }
    if (rawDraft.needsRecipient === true) {
      throw new WorkbenchError('CONFLICT', '点名助手已移出过，请重新选择接手助手。', 409)
    }
  }
  const channel = channels.find(c => c.id === conv.ownerId)
  const mode = contextMode(conv)
  if (mode === 'temporary' && (conv.temporaryClosed || channel || internal?.matterId || request.isDelegationRun ||
      pickedReferences.some(ref => ref.kind === 'history' || ref.kind === 'ignore_memory' || ref.kind === 'assistant')))
    throw new WorkbenchError('FORBIDDEN', '临时话题只允许在本话题内继续，不可带入其他话题或记忆。', 403)
  if (internal?.directRetryOf && (channel || rounds.at(-1)?.id !== internal.directRetryOf))
    throw new WorkbenchError('CONCURRENT_CHANGE', '原话题已有新答复，请先核对。', 409)
  const previous = continuation.sourceRoundId && rounds.find(r => r.id === continuation.sourceRoundId)
  const origin = internal?.taskAccess ?? (conv.delegationIsolated ? savedAccess(conv.sourceAccess) :
    usesDesktopDraft && rawDraft.intakeId ? savedAccess(rawDraft.taskAccess) : undefined)
    ?? captureAccess(ctx.directoryRepo, conv)
  // A replay, delegation or queued draft can outlive the original HTTP request.
  const ancestorId = retryId ?? internal?.consultation?.root ?? continuation.sourceRoundId
  const ancestor = ancestorId ? savedAccess(asObject(rounds.find(row => row.id === ancestorId)?.bot).taskAccess) : undefined
  return { conv, convVersion, channel, assistants, inheritance, rounds, jobId, rawDraft, pickedReferences, pickedImages,
    sharedImages, mode, continuation, previous, origin, ancestor }
}

export function resolveRoundRecipient(
  { parsed }: ReturnType<typeof prepareRoundRequest>,
  { channel, conv, assistants, pickedReferences }: ReturnType<typeof prepareRoundDraft>,
) {
  if (channel && pickedReferences.some(item => item.kind === 'assistant')) {
    throw new WorkbenchError('CONFLICT', '频道请通过成员选择器指定接手助手。', 409)
  }
  let assistant: ModelRow | undefined
  if (channel) {
    const chSettings = asObject(channel.settings)
    const members = Array.isArray(chSettings.memberIds) ? chSettings.memberIds.map(String) : []
    if (!members.includes(parsed.assistantId)) {
      throw new WorkbenchError('CONFLICT', '所选助手不在当前频道成员中。', 409)
    }
    assistant = assistants.find(a => a.id === parsed.assistantId && a.archived !== true)
  } else {
    if (parsed.assistantId !== conv.ownerId) {
      throw new WorkbenchError('INVALID_INPUT', '助手与当前会话所属对象不一致。')
    }
    assistant = assistants.find(a => a.id === conv.ownerId && a.archived !== true)
  }
  if (!assistant) {
    throw new WorkbenchError('CONFLICT', '接手助手不存在或已归档。', 409)
  }
  const assistantSettings = asObject(assistant.settings)
  const runtime = asObject(channel ? assistantSettings.runtime : conv.runtime ?? assistantSettings.runtime)
  assertRuntimeNotRetired(runtime.host)
  const host = normalizeActiveAgentHost(runtime.host)
  if (!host) {
    throw new WorkbenchError('NOT_IMPLEMENTED', `暂不支持宿主：${String(runtime.host ?? 'unknown')}`, 501)
  }
  const rawModel = runtime.model && typeof runtime.model === 'object' && !Array.isArray(runtime.model)
    ? (runtime.model as { provider?: unknown, id?: unknown })
    : null
  const requestedModel = rawModel && typeof rawModel.provider === 'string' && typeof rawModel.id === 'string'
    ? { provider: rawModel.provider, id: rawModel.id }
    : null
  return { assistant, assistantSettings, runtime, host, requestedModel }
}

export async function resolveRoundProject(ctx: RoundRuntimeContext, convId: string, parsed: ReturnType<typeof sendSchema.parse>,
  channelSettings: ModelRow, main: string, isDirect: boolean, materialsOnly: boolean | undefined,
  directAction: boolean, access: RoundInternalOptions['workspaceAccess']) {
  const unassigned = memberUnassigned(channelSettings, parsed.assistantId)
  if (unassigned && (parsed.channelProject && parsed.channelProject !== 'no_project' || parsed.homeId))
    throw new WorkbenchError('FORBIDDEN', '成员未分配工程，请先在频道中为该岗位指定工程。', 403)
  if (parsed.channelProject && (!isDirect || !main || materialsOnly)) {
    throw new WorkbenchError('CONFLICT','请先在本频道采用主工程，单次切换仅对直接接手有效。',409)
  }
  const assigned = () => ctx.matters?.projectFor(parsed.assistantId, main, convId) ?? main
  const projectForTurn = () => unassigned || materialsOnly ? '' : isDirect && main
    ? parsed.channelProject ?? assigned() : main
  const target = projectForTurn()
  const materialOnly = !target || target === 'no_project'
  if (parsed.expectedChannelProject && parsed.expectedChannelProject !== (target || 'no_project')) {
    throw new WorkbenchError('CONCURRENT_CHANGE','实际成员工程已改变，请核对后重发。',409)
  }
  const directAccess = isDirect && main && directAction && !materialOnly && target === assigned() ? access : undefined
  if (directAction && parsed.channelProject && !directAccess)
    throw new WorkbenchError('CONFLICT', '临时选择的工程仅可读取，请切回助手负责的工程。', 409)
  if (isDirect && !materialOnly) await access?.(target, 'read')
  const verifyProject = () => {
    if (target !== projectForTurn() || directAccess && target !== assigned())
      throw new WorkbenchError('CONCURRENT_CHANGE', '成员工程已变化，请重新核对。', 409)
  }
  return { target, unassigned, materialOnly, verifyProject, directAccess }
}

// A board command is scoped to a single local, assigned recipient. Only the
// server-side dispatch may supply a project cap or a validation capability.
export function resolveBoardProjects(convId: string, parsed: ReturnType<typeof sendSchema.parse>,
  internal: RoundInternalOptions | undefined, main: string, target: string, direct: boolean) {
  const projects = internal?.boardProjects?.slice()
  if (!projects && !internal?.boardCommands) return
  if (!projects?.length || !projects.includes(target) || !projects.includes(main) ||
      !direct || !internal?.homeOwner || !internal.queuedDraft || internal.taskAccess?.conversationId !== convId ||
      internal.matterId || internal.mobileDeviceId || parsed.channelProject ||
      parsed.recipientIds?.length !== 1 || parsed.recipientIds[0] !== parsed.assistantId)
    throw new WorkbenchError('FORBIDDEN', '需求任务的频道接手人、工程或授权范围已变化。', 403)
  return projects
}

// A one-turn project selection never substitutes for a member's live assignment.
export function verifyDirectAssignment(ctx: RoundRuntimeContext, params: ExecuteRoundParams,
  writing: boolean) {
  if (!params.channelTarget?.assigned) return
  const { assistantId, convId, channelTarget, checkoutSnapshot } = params
  if (ctx.matters?.projectFor(assistantId, channelTarget.main, convId) !== checkoutSnapshot?.projectId)
    throw new WorkbenchError('CONCURRENT_CHANGE', '成员工程已变化，请重新核对。', 409)
  if (!writing) return
  params.verifyChannelDelivery?.()
}

export async function resolveRoundWorkspace(ctx: RoundRuntimeContext, conv: ModelRow,
  port: import('../../../agent-runtime/index.js').AgentExecutionPort | undefined,
  parsed: ReturnType<typeof sendSchema.parse>, internal: RoundInternalOptions | undefined,
  channel: boolean, matterId: string | undefined,
  legacy: import('../admin/admin-types-and-options.js').StoredOptions['folders'][string] | undefined) {
  const fromQueuedNote = internal?.fromQueuedNote
  const externalRequest = internal?.externalRequest
  const isMobileClient = internal?.clientScope === 'mobile'
  const isDelegationRun = internal?.delegation
  const isDelegationWakeup = internal?.delegationWakeup
  const interactive = !channel && !matterId && (!fromQueuedNote || !!internal?.taskAccess) && !externalRequest && !isMobileClient &&
    !isDelegationRun && !isDelegationWakeup && !conv.delegationIsolated && !internal?.restrictMatters &&
    !internal?.matterContinuation && !!port?.supportsWorkspaceFiles && internal?.workspaceAccess
  const fullHome = !!port?.supportsHomeWorkspace && !!internal?.homeOwner
  const workspace = interactive && !fromQueuedNote && ctx.home
    ? await ctx.home.workspace(conv, parsed.homeId, interactive, fullHome) : null
  if (parsed.scopeRef) {
    if (!parsed.scopeVersion || !workspace || !ctx.home)
      throw new WorkbenchError('CONCURRENT_CHANGE','未取得原工作区，请重新核对。',409,{reason:'scopeMissing'})
    ctx.home.intersectScope(conv, fullHome, parsed.scopeRef, parsed.scopeVersion, workspace)
  }
  // Existing external Pi submissions retain their own map, never the interactive sibling list.
  const homeMaps = workspace?.maps ?? (externalRequest && fullHome && !channel && !fromQueuedNote && ctx.home &&
    (!legacy || (!legacy.review && ['default', 'related'].includes(legacy.mode))) ? await ctx.home.discover(conv, parsed.homeId) : [])
  if ((!parsed.scopeRef && parsed.scopeVersion && workspace?.preview.scopeVersion !== parsed.scopeVersion) ||
      (workspace?.maps.length && !parsed.scopeVersion && legacy?.mode !== 'default')) {
    throw new WorkbenchError('CONCURRENT_CHANGE', parsed.scopeVersion ? '目录范围已变化，请重新核对。' : '缺少目录范围版本，请重新加载会话。', 409,
      {reason: parsed.scopeVersion ? 'scopeChanged' : 'scopeMissing'})
  }
  return { workspace, interactive, homeMaps }
}

export async function verifySpecDispatch(ctx: RoundRuntimeContext, input: ReturnType<typeof sendSchema.parse>,
  internal: RoundInternalOptions | undefined, projectId: string | undefined,
  folder: import('../admin/admin-types-and-options.js').BotFolderScope | null, permission: string) {
  const target = input.specChange
  if (!target) return
  if (!internal?.workspaceAccess || !projectId || permission === 'readOnly' || !folder || folder.reason ||
      folder.mode === 'blocked' || input.matterId || internal.delegation || internal.externalRequest || internal.fromQueuedNote)
    throw new WorkbenchError('FORBIDDEN', '原会话没有规格调整权限，已保留草稿。', 403)
  await internal.workspaceAccess(projectId, 'write')
  const spec = ctx.workbench.spec(target.specId)
  if (spec.projectId !== projectId || !spec.active ||
      (folder.mode === 'selected' && !Object.keys(folder.directories).some(dir => String(spec.sourcePath).startsWith(dir + '/'))))
    throw new WorkbenchError('FORBIDDEN', '原规格已不在可编辑目录，已保留草稿。', 403)
  if (ctx.workbench.source(target.specId).digest !== target.sourceDigest)
    throw new WorkbenchError('CONCURRENT_CHANGE', '规格正文已变化，请核对原会话草稿。', 409)
}

// A read-only assigned checkout cannot be the target of a write claim. A
// developer may still repair a separate Home member with independent access.
export async function checkAssignedAccess(ctx: RoundRuntimeContext, access: RoundInternalOptions['workspaceAccess'],
  target: string, mode: ExecuteRoundParams['accessMode'], board?: string[]) {
  if (!access || mode === 'readOnly') return false
  if (board) {
    await access(target, 'read')
    const home = await ctx.specGovernance?.channelHomeBindings(target)
    if (home?.projects.find(p => p.projectId === target)?.readOnly) {
      for (const member of home.projects) {
        if (member.readOnly || !board.includes(member.projectId)) continue
        try { await access(member.projectId, 'write'); return true } catch { /* Skip inaccessible members. */ }
      }
      throw new WorkbenchError('FORBIDDEN', '当前 Home 没有获准修复的实现工程。', 403)
    }
  }
  await access(target, 'write')
  return false
}
