import { memberUnassigned } from '../../domain/channel-member-skills.js'
import { createHash } from 'node:crypto'
import { recordedJob } from '../../../../kernel/storage/history.js'
import { WorkbenchError } from '../../../../protocol.js'
import { BOT_MAX_USER_IMAGES_PER_TURN } from '../../../../protocol/contracts/bot-media.js'
import type { ModelRow } from '../../../../store.js'
import { asArray, asObject, sendSchema } from '../local-bot-prompt.js'
import { matterRequest } from '../matters/matter-routing.js'
import { selectionKey, type RoundInternalOptions, type RoundRuntimeContext } from './round-types.js'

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
  if (fromQueuedNote && parsed.grantId !== null) {
    throw new WorkbenchError('FORBIDDEN', '队列补充轮次必须严格只读，严禁继承或携带编辑授权。', 403)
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

export function resolveRoundProject(ctx: RoundRuntimeContext, convId: string, parsed: ReturnType<typeof sendSchema.parse>,
  channelSettings: ModelRow, main: string, isDirect: boolean, materialsOnly?: boolean) {
  const unassigned = memberUnassigned(channelSettings, parsed.assistantId)
  if (unassigned && (parsed.channelProject && parsed.channelProject !== 'no_project' || parsed.homeId))
    throw new WorkbenchError('FORBIDDEN', '成员未分配工程，请先在频道中为该岗位指定工程。', 403)
  if (parsed.channelProject && (!isDirect || !main || materialsOnly)) {
    throw new WorkbenchError('CONFLICT','请先在本频道采用主工程，单次切换仅对直接接手有效。',409)
  }
  const projectForTurn = () => unassigned || materialsOnly ? '' : isDirect && main
    ? parsed.channelProject ?? ctx.matters?.projectFor(parsed.assistantId, main, convId) ?? main : main
  const target = projectForTurn()
  const materialOnly = !target || target === 'no_project'
  if (parsed.expectedChannelProject && parsed.expectedChannelProject !== (target || 'no_project')) {
    throw new WorkbenchError('CONCURRENT_CHANGE','实际成员工程已改变，请核对后重发。',409)
  }
  return { target, unassigned, materialOnly, projectForTurn }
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
  const interactive = !channel && !matterId && !fromQueuedNote && !externalRequest && !isMobileClient &&
    !isDelegationRun && !isDelegationWakeup && !conv.delegationIsolated && !internal?.restrictMatters &&
    !internal?.matterContinuation && !!port?.supportsWorkspaceFiles && internal?.workspaceAccess
  const fullHome = !!port?.supportsHomeWorkspace && !!internal?.homeOwner
  const workspace = interactive && ctx.home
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
