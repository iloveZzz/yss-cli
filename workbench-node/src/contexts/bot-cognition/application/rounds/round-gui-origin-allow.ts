import { z } from 'zod'
import {
  conversationGuiControlConfigSchema,
  defaultAssistantGuiControlConfig,
  guiControlLevelRank,
  type AssistantGuiControlConfig,
  type ConversationGuiControlConfig,
} from '../../../../protocol/contracts/gui-control.js'
import {
  deriveDefaultConversationGuiControlConfig,
  extractExactHttpOrigin,
  isOriginCoveredByCeiling,
  sanitizeAssistantGuiControlConfig,
  sanitizeConversationGuiControlConfig,
} from '../../../execution-sandbox/index.js'
import { encodeDshRecord, recordedJob, terminalJobStatus } from '../../../../kernel/storage/history.js'
import { readJob } from '../../../../kernel/storage/local-activities.js'
import { opaqueId, WorkbenchError } from '../../../../protocol.js'
import { newId, type ModelRow } from '../../../../store.js'
import { parseOptions } from '../admin/admin-types-and-options.js'
import { asArray, asObject } from '../local-bot-prompt.js'
import { hasAssistantInFlight } from './round-job-coordinator.js'
import { startRound } from './round-start-dispatcher.js'
import {
  BOT_CATALOG_KIND,
  BOT_CONVERSATION_KIND,
  BOT_OPTIONS_KIND,
  type RoundRuntimeContext,
} from './round-types.js'

const BOT_QUEUED_NOTE_KIND = 'botQueuedNote'
const inFlightOriginAllow = new Map<string, Promise<AllowBlockedOriginResult>>()

const allowOriginBodySchema = z.object({
  origin: z.string().trim().min(1).max(320),
  confirmAssistantUpdate: z.boolean().optional(),
})

export interface AllowBlockedOriginResult {
  ok: true
  origin: string
  scope: 'session' | 'assistant_and_session'
  assistantId: string
  assistantName: string
  alreadyApplied?: boolean
  nextJob?: ModelRow
  dispatchError?: string
}

/**
 * FR-03.2 / AC-05: Post-round explicit Origin whitelist addition & new-round retry.
 * Never widens mid-turn; strictly requires latest finished round, zero active/queued lock,
 * exact http(s) origin, explicit confirmation for Case B (assistant upper bound),
 * in-flight + persistent idempotency, assistant config history recording, and never overwrites user's unsent draft.
 */
export async function allowBlockedOriginAndRetryRound(
  ctx: RoundRuntimeContext,
  conversationId: string,
  jobId: string,
  body: unknown,
): Promise<AllowBlockedOriginResult> {
  const convId = opaqueId.parse(conversationId)
  const id = opaqueId.parse(jobId)
  const parsed = allowOriginBodySchema.safeParse(body)
  if (!parsed.success) {
    throw new WorkbenchError('INVALID_INPUT', '请提供合法的 Origin 参数。', 400)
  }

  const selfPort = ctx.guiControl?.getSelfIdentityContext().selfWorkbenchPort ?? null
  const exactOrigin = extractExactHttpOrigin(parsed.data.origin, selfPort)
  if (!exactOrigin) {
    throw new WorkbenchError(
      'INVALID_INPUT',
      '目标 Origin 无效或属于禁止放行地址（仅允许合法 http:// 或 https:// 精确 Origin，且严禁工作台主端口与带口令地址）。',
      400,
    )
  }

  const dedupeKey = `${convId}:${id}:${exactOrigin}`
  const existingInFlight = inFlightOriginAllow.get(dedupeKey)
  if (existingInFlight) {
    return await existingInFlight
  }

  const run = executeAllowBlockedOrigin(ctx, convId, id, exactOrigin, Boolean(parsed.data.confirmAssistantUpdate))
  inFlightOriginAllow.set(dedupeKey, run)
  try {
    return await run
  } finally {
    if (inFlightOriginAllow.get(dedupeKey) === run) {
      inFlightOriginAllow.delete(dedupeKey)
    }
  }
}

async function executeAllowBlockedOrigin(
  ctx: RoundRuntimeContext,
  convId: string,
  id: string,
  exactOrigin: string,
  confirmAssistantUpdate: boolean,
): Promise<AllowBlockedOriginResult> {
  const conv = ctx.directoryRepo.find(BOT_CONVERSATION_KIND, convId)
  if (!conv) throw new WorkbenchError('NOT_FOUND', 'Bot 会话不存在。', 404)
  if (conv.archived === true) {
    throw new WorkbenchError('CONFLICT', '已归档会话不可修改白名单或重跑。', 409)
  }
  const convSession = ctx.contextSync?.getSession(convId)
  if (convSession?.invalidatedNeedsFresh || convSession?.waitingRoundInvalidated) {
    throw new WorkbenchError('CONFLICT', '原会话已触发 Category B 敏感撤回失效，不可修改白名单或重跑。', 409)
  }

  const job = readJob(ctx.store, id, true)
  const bot = asObject(job.bot)
  if ((job.kind !== 'botRound' && job.kind !== 'bot') || bot.conversationId !== convId) {
    throw new WorkbenchError('NOT_FOUND', '该执行记录不属于当前 Bot 会话。', 404)
  }
  if (!terminalJobStatus(String(job.status ?? '')) || job.status === 'recoveryRequired') {
    throw new WorkbenchError('CONFLICT', '原轮次尚未收尾或结果待核对，禁止扩充 Origin 白名单。', 409)
  }

  const blockedOrigins = Array.isArray(bot.guiBlockedOrigins)
    ? bot.guiBlockedOrigins.filter((item): item is string => typeof item === 'string')
    : []
  if (!blockedOrigins.includes(exactOrigin)) {
    throw new WorkbenchError('CONFLICT', '该轮次未记录此合法 Origin 的白名单拦截。', 409)
  }

  // Strict persistent idempotency check (FR-03.2 / AC-05)
  const appliedMap = asObject(bot.guiAllowedOriginApplied)
  const existingApplied = asObject(appliedMap[exactOrigin])
  if (typeof existingApplied.scope === 'string') {
    const existingNextJob =
      typeof existingApplied.nextJobId === 'string'
        ? (() => {
            try {
              return readJob(ctx.store, existingApplied.nextJobId as string, true)
            } catch {
              return undefined
            }
          })()
        : undefined
    return {
      ok: true,
      origin: exactOrigin,
      scope: existingApplied.scope === 'assistant_and_session' ? 'assistant_and_session' : 'session',
      assistantId: String(existingApplied.assistantId ?? bot.assistantId ?? ''),
      assistantName: String(existingApplied.assistantName ?? bot.assistantName ?? ''),
      alreadyApplied: true,
      ...(existingNextJob ? { nextJob: existingNextJob } : {}),
      ...(typeof existingApplied.dispatchError === 'string' ? { dispatchError: existingApplied.dispatchError } : {}),
    }
  }

  // Must be latest finished round of conversation & zero in-flight/waiting/queued/recoveryRequired rounds
  const convJobs = ctx.jobLedger
    .listJobs()
    .map(row => recordedJob(row))
    .filter(j => (j.kind === 'botRound' || j.kind === 'bot') && asObject(j.bot).conversationId === convId)
  const nonTerminal = convJobs.find(j => !terminalJobStatus(String(j.status ?? '')) || j.status === 'recoveryRequired')
  if (nonTerminal) {
    throw new WorkbenchError('CONFLICT', '当前会话存在在途、待答复或结果待核对轮次，已锁定白名单修改。', 409)
  }
  const latestRound = convJobs
    .slice()
    .sort((a, b) => String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? '')))
    .at(-1)
  if (!latestRound || String(latestRound.id) !== id) {
    throw new WorkbenchError('CONFLICT', '仅支持在所属会话的最新已收尾轮次执行 Origin 快捷补配（旧轮已失效）。', 409)
  }

  const hasQueuedOrPaused = ctx.directoryRepo.list(BOT_QUEUED_NOTE_KIND).some(
    note =>
      note.targetKind === 'conversation' &&
      note.targetId === convId &&
      (note.status === 'queued' || note.status === 'readyToSend' || note.status === 'unconsumed_retained'),
  )
  if (hasQueuedOrPaused) {
    throw new WorkbenchError('CONFLICT', '存在排队中或暂停待核对的队列项，已锁定会话白名单修改。', 409)
  }

  const assistantId = String(bot.assistantId ?? '')
  const catalog = ctx.directoryRepo.find(BOT_CATALOG_KIND, 'main')
  const assistant = asArray(catalog?.assistants).find(a => a.id === assistantId && a.archived !== true)
  if (!assistant) {
    throw new WorkbenchError('CONFLICT', '该轮次对应的接手助手已归档或不存在，无法执行快捷补配。', 409)
  }
  const assistantName = String(assistant.name ?? bot.assistantName ?? assistantId)

  const channel = asArray(catalog?.channels).find(c => c.id === conv.ownerId && c.archived !== true)
  if (channel) {
    const members = asObject(channel.settings).memberIds
    if (!Array.isArray(members) || !members.includes(assistantId)) {
      throw new WorkbenchError('CONFLICT', `接手助手「${assistantName}」已移出当前频道，无法执行快捷补配。`, 409)
    }
  }

  const rawOptions = ctx.directoryRepo.find(BOT_OPTIONS_KIND, assistantId)
  const parsedOpts = parseOptions(rawOptions)
  const assistantGui: AssistantGuiControlConfig = parsedOpts.guiControl ?? defaultAssistantGuiControlConfig()
  if (guiControlLevelRank(assistantGui.maxLevel) < guiControlLevelRank('G2')) {
    throw new WorkbenchError(
      'CONFLICT',
      `接手助手「${assistantName}」当前 GUI 上限为 ${assistantGui.maxLevel}（低于 G2），无法补配浏览器 Origin 白名单。`,
      409,
    )
  }

  const convGuiParsed = conversationGuiControlConfigSchema.safeParse(conv.guiControl)
  const currentConvGui: ConversationGuiControlConfig = convGuiParsed.success
    ? convGuiParsed.data
    : deriveDefaultConversationGuiControlConfig(assistantGui)
  if (guiControlLevelRank(currentConvGui.level) < guiControlLevelRank('G2')) {
    throw new WorkbenchError(
      'CONFLICT',
      `当前会话 GUI 档位已调整为 ${currentConvGui.level}（低于 G2），无法补配浏览器 Origin 白名单。`,
      409,
    )
  }

  const assistantCoversOrigin = isOriginCoveredByCeiling(exactOrigin, assistantGui.allowedOrigins)
  const convCoversOrigin = isOriginCoveredByCeiling(exactOrigin, currentConvGui.allowedOrigins)
  if (assistantCoversOrigin && convCoversOrigin) {
    throw new WorkbenchError('CONFLICT', `Origin ${exactOrigin} 已存在于当前生效白名单中。`, 409)
  }

  const scope: 'session' | 'assistant_and_session' = assistantCoversOrigin ? 'session' : 'assistant_and_session'
  let nextAssistantGui = assistantGui

  // Validate BOTH assistant & conversation configs BEFORE writing either (zero partial dirty write!)
  if (scope === 'assistant_and_session') {
    if (!confirmAssistantUpdate) {
      throw new WorkbenchError(
        'CONFIRMATION_REQUIRED',
        `Origin ${exactOrigin} 尚未列入助手「${assistantName}」的上限白名单，须显式确认同步扩大该助手白名单上限。`,
        409,
      )
    }
    if (hasAssistantInFlight(ctx, assistantId)) {
      throw new WorkbenchError(
        'CONFLICT',
        `助手「${assistantName}」正存在在途或待答复轮次，已锁定助手白名单修改，请待结束后再试。`,
        409,
      )
    }
    if (assistantGui.allowedOrigins.length >= 64) {
      throw new WorkbenchError('INVALID_INPUT', '助手 Origin 白名单已达 64 条上限，无法继续添加。', 400)
    }
    const validatedAssistant = sanitizeAssistantGuiControlConfig({
      ...assistantGui,
      allowedOrigins: [...assistantGui.allowedOrigins, exactOrigin],
    })
    if (!validatedAssistant.ok) {
      throw new WorkbenchError('INVALID_INPUT', validatedAssistant.error, 400)
    }
    nextAssistantGui = validatedAssistant.value
  }

  if (!convCoversOrigin && currentConvGui.allowedOrigins.length >= 64) {
    throw new WorkbenchError('INVALID_INPUT', '会话 Origin 白名单已达 64 条上限，无法继续添加。', 400)
  }
  const nextConvOrigins = convCoversOrigin
    ? currentConvGui.allowedOrigins
    : [...currentConvGui.allowedOrigins, exactOrigin]
  const validatedConv = sanitizeConversationGuiControlConfig(
    {
      ...currentConvGui,
      allowedOrigins: nextConvOrigins,
    },
    nextAssistantGui,
    {
      hasBoundValidProject: Boolean(conv.checkout),
      enforceCeiling: !channel,
    },
  )
  if (!validatedConv.ok) {
    throw new WorkbenchError('INVALID_INPUT', validatedConv.error, 400)
  }

  // Commit assistant whitelist via admin.changeConfiguration so config history snapshot is recorded (FR-03.2 / P1-1)
  if (scope === 'assistant_and_session') {
    ctx.admin.changeConfiguration(assistantId, {
      action: 'guiControl',
      revision: parsedOpts.revision,
      guiControl: nextAssistantGui,
    })
  }

  const latestConv = ctx.directoryRepo.findForWrite(BOT_CONVERSATION_KIND, convId) ?? conv
  const convVersion = typeof latestConv.version === 'number' ? latestConv.version : 0
  const nextConvVersion = convVersion + 1
  ctx.directoryRepo.save(BOT_CONVERSATION_KIND, convId, {
    ...latestConv,
    guiControl: validatedConv.value,
    version: nextConvVersion,
  })

  // Trigger a brand-new round with valid sendSchema payload without touching or validating user's unsent draft!
  const originalPrompt =
    typeof bot.prompt === 'string' && bot.prompt.trim()
      ? bot.prompt.trim()
      : `已将 ${exactOrigin} 加入白名单，请继续完成上一轮任务。`
  let nextJob: ModelRow | undefined
  let dispatchError: string | undefined
  try {
    nextJob = await startRound(
      ctx,
      convId,
      {
        requestId: newId(),
        prompt: originalPrompt,
        ...(typeof bot.matterId === 'string' ? { matterId: bot.matterId, recipientIds: [assistantId] } : {}),
        assistantId,
        version: nextConvVersion,
        draftVersion: 0,
        grantId: null,
      },
      { homeOwner: true, fromOriginAllowRetry: true },
    )
  } catch (err) {
    dispatchError = err instanceof Error ? err.message : String(err)
  }

  const settledNow = new Date().toISOString()
  const freshJob = readJob(ctx.store, id, true)
  const freshBot = asObject(freshJob.bot)
  ctx.store.commitEffects({
    records: [
      {
        kind: 'job',
        id,
        payload: encodeDshRecord('job', {
          ...freshJob,
          updatedAt: settledNow,
          bot: {
            ...freshBot,
            guiAllowedOriginApplied: {
              ...asObject(freshBot.guiAllowedOriginApplied),
              [exactOrigin]: {
                scope,
                assistantId,
                assistantName,
                appliedAt: settledNow,
                ...(nextJob?.id ? { nextJobId: String(nextJob.id) } : {}),
                ...(dispatchError ? { dispatchError } : {}),
              },
            },
          },
        }),
      },
    ],
  })
  ctx.onChanged?.()

  return {
    ok: true,
    origin: exactOrigin,
    scope,
    assistantId,
    assistantName,
    ...(nextJob ? { nextJob } : {}),
    ...(dispatchError ? { dispatchError } : {}),
  }
}
