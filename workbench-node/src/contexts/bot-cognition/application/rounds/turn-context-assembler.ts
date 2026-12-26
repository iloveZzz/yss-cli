import { visibleTurn } from './channel-memory.js'
import { stoppedTurn } from '../../../../protocol/contracts/bot-professional-routing.js'
import {
  getDefaultAgentRuntimeRegistry,
  isLegacyReadOnlyHost,
  normalizeActiveAgentHost,
} from '../../../agent-runtime/index.js'
import {
  buildBuiltinGuiGuidance,
  deriveDefaultConversationGuiControlConfig,
  resolveEffectiveGuiControlPolicy,
} from '../../../execution-sandbox/index.js'
import { identifier, sha256, WorkbenchError } from '../../../../protocol.js'
import type { BotPermission } from '../../../../protocol/contracts/bot-access.js'
import {
  conversationGuiControlConfigSchema,
  type EffectiveGuiControlPolicy,
} from '../../../../protocol/contracts/gui-control.js'
import type { ModelRow } from '../../../../store.js'
import { contextMode, selectMemory } from './memory-selection.js'
import { memberSkillGroup, memberUnassigned, withMemberPreview } from '../../domain/channel-member-skills.js'
import { compositionFor } from '../admin/skill-discovery-service.js'
import { readComposition } from '../../domain/skill-composition.js'
import { matchesBundleVersion } from '../../infrastructure/bot-skill-source.js'
import { parseBundleSkillId } from '../../domain/bundle-profiles-port.js'
import { BOT_HOME_SELECTION_KIND } from '../../infrastructure/home-workspace-repository.js'
import {
  computeBotFolderScope,
  discoverAssistantSkillsWithContent,
  MAX_SKILL_FILE_BYTES,
  parseBotAssistantOptions,
  type BotFolderScope,
  type DiscoveredBotSkill,
} from '../admin/local-bots-admin.js'
import {
  computeStaticBaselineDigest,
  type SeenBaselineItem,
  type SeenSkillItem,
  type StoredConversationSession,
} from '../bot-context-sync.js'
import {
  formatRepoFactsForPrompt,
  loadRepoProjectFacts,
  type RepoFactsBundle,
} from '../bot-repo-facts.js'
import { asArray, asObject, PROFILE_INSTRUCTIONS } from '../local-bot-prompt.js'
import {
  BOT_CATALOG_KIND,
  BOT_CONVERSATION_KIND,
  BOT_EVIDENCE_KIND,
  BOT_OPTIONS_KIND,
  BOT_SESSION_KIND,
  inferModelSupportsVision,
  resolveSelectedSkill,
  type RoundRuntimeContext,
} from './round-types.js'

import { decisionsByJob, withinConversationScope, safeHistoryText, historicalTurns, matterOf, describeTurn, excerpt, readHistoryFacts, readLatestAgentText } from '../handoff/conversation-history.js'

export { readLatestAgentText }

export { readFullRoundAgentText } from './round-result-text.js'

/** Older clients could change the target before the first round of a branch or handoff. */
export function assertInheritedRecipient(ctx: RoundRuntimeContext, conv: ModelRow, runtime: ModelRow) {
  if (conv.contextStart) return
  const sourceId = asObject(conv.branchSource ?? conv.handoffSource).conversationId
  if (typeof sourceId !== 'string') return
  const source = ctx.directoryRepo.find(BOT_CONVERSATION_KIND, sourceId)
  const origin = asObject(source?.runtime)
  if (!source || (!isLegacyReadOnlyHost(String(origin.host)) && !isLegacyReadOnlyHost(String(runtime.host)))) return
  const from = asObject(origin.model)
  const to = asObject(runtime.model)
  if (source.ownerId !== conv.ownerId || origin.host !== runtime.host ||
      asObject(source.checkout).projectId !== asObject(conv.checkout).projectId ||
      from.provider !== to.provider || from.id !== to.id ||
      (origin.thinkingLevel ?? null) !== (runtime.thinkingLevel ?? null)) {
    throw new WorkbenchError('CONCURRENT_CHANGE', '继承记录的工程或接收方与当前选择不一致，请新建干净会话。', 409)
  }
}

function isSoloHistory(ctx: RoundRuntimeContext, conversation: ModelRow) {
  const channels = ctx.directoryRepo.find(BOT_CATALOG_KIND, 'main')?.channels
  return !asArray(channels).some(c => c.id === conversation.ownerId)
}

export function resolveReferenceExcerpt(
  ctx: RoundRuntimeContext,
  conversationId: string,
  draft: ModelRow,
  delivery?: { assistantId: string; scope: string; projectId?: string },
): string | null {
  const ref = draft.reference && typeof draft.reference === 'object' && !Array.isArray(draft.reference)
    ? (draft.reference as ModelRow)
    : null
  if (!ref || typeof ref.roundId !== 'string') return null
  const { rounds, conversation } = ctx.bots.conversation(conversationId)
  const solo = isSoloHistory(ctx, conversation)
  const targetRound = rounds.find(r => {
    if (r.id !== ref.roundId || r.deleted || r.revoked || r.withdrawn || r.archived || r.invalidated) return false
    if (!delivery) return withinConversationScope(conversation, r, solo)
    const bot = asObject(r.bot)
    const unfinishedRequest = ref.kind === 'user' && (r.status === 'failed' || stoppedTurn(r.status)) && !bot.consultation && !bot.verificationSource &&
      bot.routingScope === delivery.scope
    return bot.assistantId === delivery.assistantId && bot.contextStart === conversation.contextStart &&
      !bot.matterId && !bot.delegation && (unfinishedRequest || ['succeeded', 'completed'].includes(String(r.status))) &&
      (asObject(bot.checkout).projectId ?? '') === (delivery.projectId ?? '') &&
      (bot.routingScope ? bot.routingScope === delivery.scope : withinConversationScope(conversation, r, solo))
  })
  if (!targetRound) return null
  if (delivery && ref.kind === 'user') {
    const source = asObject(targetRound.bot)
    const count = asArray(source.images).length
    const prior = stoppedTurn(targetRound.status)
      ? '原轮已中断。先核对回执与工程现状，只推进未完成部分，不重复已完成操作，不沿用过期授权。原用户请求：\n'
      : targetRound.status === 'failed'
      ? '原轮失败，没有完整结论。先核对当前进度和已有改动，避免重复执行。原用户请求：\n' : ''
    return prior + safeHistoryText(String(source.prompt ?? '')).slice(0, prior ? 32768 : 1800) + (count ? '（原消息另有 ' + count + ' 张图片，未转交）' : '')
  }
  const lastAgentText = safeHistoryText(readLatestAgentText(ctx.store, String(targetRound.id)))
  if (!delivery && ref.kind !== 'conclusion') return lastAgentText || null

  const bot = asObject(targetRound.bot)
  const evidence = ctx.directoryRepo.find(BOT_EVIDENCE_KIND, String(targetRound.id))
  const changeCount = evidence?.changeCount
  const writes = bot.edit === false
    ? '原轮为只读。'
    : evidence?.captured === true && typeof changeCount === 'number'
      ? `记录到 ${changeCount} 项受控文件变更。核对当前检出后再决定后续动作。`
      : '原轮写入证据不完整，需在现有权限内核对。'
  const status = String(targetRound.status ?? '')
  const errorCode = asObject(targetRound.error).code
  const reason = typeof errorCode === 'string' && /^[A-Z_]{1,48}$/.test(errorCode) ? ` · 原因 ${errorCode}` : ''
  const botImages = Array.isArray(bot.images) ? bot.images : []
  const origPromptText = safeHistoryText(String(bot.prompt ?? '').trim())
  const promptSummary = origPromptText
    ? (botImages.length > 0 ? `${origPromptText.slice(0, 1750)}\n[原轮附带 ${botImages.length} 张图片]` : origPromptText.slice(0, 1800))
    : (botImages.length > 0 ? `[原轮附带 ${botImages.length} 张图片]` : '')
  return [
    `原轮 ${ref.roundId} · 状态 ${status}${reason}`,
    `文件依据：${writes}`,
    `原任务：${promptSummary}`,
    lastAgentText ? `已保留的回复（节选）：\n${lastAgentText.slice(0, 2200)}` : '原轮没有已保存的助手回复。',
  ].join('\n')
}

/** Only the current topic has a local cutoff. A parent topic's count never indexes its child. */
export function recoverHistory(ctx: RoundRuntimeContext, cid: string, jobId: string, matterId?: string, cutoff = 0, hasSummary = false, compact = false,
  topic?: { assistantId: string; scope: string; checkout: ModelRow },
  covered?: ReadonlyArray<{ id: string; kind: string; hasFiles: boolean; conflict?: boolean; supersededBy?: number }>) {
  const view = ctx.bots.conversation(cid)
  const all = historicalTurns(view.rounds, jobId)
  const solo = isSoloHistory(ctx, view.conversation)
  const visible = all.map((r, i) => ({ r, number: i + 1 }))
    .filter(({r,number}) => {
      if (number <= cutoff || matterOf(r) !== (matterId ?? null)) return false
      if (!topic) return withinConversationScope(view.conversation, r, solo)
      return visibleTurn(view.conversation,r,topic)
    })
  // Keep the two most recent originals, user decisions, file receipts and
  // anything incomplete. A channel ordinal is never an access boundary.
  const summarized = new Set(covered?.filter(s => s.kind === 'full' && !s.hasFiles && !s.conflict && !s.supersededBy).map(s => s.id))
  const readableIds = new Set(visible.map(({ r }) => r.id))
  const records = compact || topic || covered ? decisionsByJob(ctx.directoryRepo.list('botStructuredInput')
    .filter(c => readableIds.has(c.jobId) && !c.deleted && !c.revoked && !c.withdrawn && !c.archived), cid, matterId ?? null) : null
  // Most earlier originals will not fit the budget. Read only user input
  // until the selected subset and its remaining reply budget are known.
  const events = readHistoryFacts(ctx.store, visible.map(({r}) => String(r.id)), 'answers')
  const eligible = !covered ? visible : visible.filter(({r}, i) => {
    const id = String(r.id)
    return i >= visible.length - 2 || !summarized.has(id) || records?.decisions.has(id) || records?.conflicts.has(id) ||
      events.get(id)?.hasAnswerEvents
  })
  const eligibleIds = new Set(eligible.map(({r}) => String(r.id)))
  let remaining = compact ? 12_000 : 30_000
  let partial = false
  let unknownReceipt = false
  const turns: Array<{assistantName:string, prompt:string, reply:string, number:number, evidence:string}> = []
  const earlier: string[] = []
  const recent = compact ? 2 : hasSummary ? eligible.length : 6
  let omitted = 0
  let earlierBudget = 12_000
  const missing:number[] = []
  let left = eligible.length
  for (const { r, number } of eligible.reverse()) {
    const id = String(r.id)
    left--
    const full = turns.length < recent && remaining > 0
    const other = topic && asObject(r.bot).assistantId !== topic.assistantId
    const evidence = ctx.directoryRepo.find(BOT_EVIDENCE_KIND, id)
    const facts = events.get(id)!
    const item = describeTurn(r, number, other && evidence ? {...evidence, files:[]} : evidence, () => full ? readLatestAgentText(ctx.store, id) : '')
    unknownReceipt ||= item.missingReceipt
    const answers = [...facts.answers]
    if (records) {
      const superseded = records.changes.get(id)
      if (superseded && eligibleIds.has(superseded)) answers.push('原表单决定已修订，仅按后续有效答复处理。')
      for (const answer of records.decisions.get(id) ?? []) answers.push(safeHistoryText(answer))
      if (records.conflicts.has(id)) {
        partial = true
        missing.unshift(number)
        answers.push('存在未解决的冲突，暂停受影响的工作。')
      }
    }
    const reply = [...answers.map(a=>'用户答复 · ' + a), item.reply, '原轮回执 · ' + item.receipt].filter(Boolean).join('\n')
    const chars = item.user.length + reply.length
    if (full && chars <= remaining) {
      turns.unshift({ number, assistantName:item.assistant, prompt:item.user, reply, evidence:
        [...answers.map(a => '用户答复 · ' + a), '原轮回执 · ' + item.receipt].join('\n') })
      remaining -= chars
      if (item.user.includes('〔') || reply.includes('〔')) {
        missing.unshift(number)
        partial = true
      }
      continue
    }
    if (topic && turns.length===0 && remaining>1500) {
      const prompt=excerpt(item.user, Math.min(3000,Math.floor(remaining/3)))
      turns.unshift({number,assistantName:item.assistant,prompt,reply:excerpt(reply,remaining-prompt.length),evidence:item.receipt})
      partial=true
      missing.push(number)
      remaining=0
      continue
    }
    remaining = 0
    const header = `第 ${number} 轮 · ${item.receipt} · `
    const detail = [...answers.map(a=>'用户答复 · '+a), item.user].join('\n')
    const available = Math.max(150, Math.floor(earlierBudget / (left + 1)) - header.length)
    // A partial decision cannot replace the original. Keep whole facts or explicitly mark a gap.
    const line = header + (compact && detail.length > available ? '〔本轮限制未完整载入，需核对〕' : excerpt(detail, available))
    if (line.length > earlierBudget || line.includes('〔')) {
      omitted++
      partial = true
      missing.unshift(number)
    }
    if (line.length <= earlierBudget) {
      earlier.unshift(line)
      earlierBudget -= line.length
    }
  }
  const gap = missing.length
    ? '第 ' + missing.slice(0,16).join('、') + (missing.length>16?' 等':'') + ' 轮未完整提供，不能将片段当作完整决定。涉及这些条件时先检索可见原文，仍不明确时只补问缺失项。' : ''
  return {turns, earlier, omitted, partial, unknownReceipt, gap}
}

export function resolvePriorTurns(
  ctx: RoundRuntimeContext,
  conversationId: string,
  matterId?: string,
): Array<{ assistantName: string, prompt: string, reply: string }> {
  const { rounds, conversation } = ctx.bots.conversation(conversationId)
  const solo = isSoloHistory(ctx, conversation)
  return rounds.filter(row => withinConversationScope(conversation, row, solo) && (asObject(row.bot).matterId ?? undefined) === matterId).slice(-6).map((round) => {
    const bot = asObject(round.bot)
    const rawPrompt = safeHistoryText(String(bot.prompt ?? '').trim())
    const imgCount = Array.isArray(bot.images) ? bot.images.length : 0
    const promptWithMediaNote = imgCount > 0
      ? (rawPrompt ? `${rawPrompt}\n[用户在该轮附带 ${imgCount} 张图片]` : `[用户在该轮附带 ${imgCount} 张图片]`)
      : rawPrompt
    return {
      assistantName: String(bot.assistantName ?? bot.assistantId ?? '助手'),
      prompt: promptWithMediaNote,
      reply: safeHistoryText(readLatestAgentText(ctx.store, String(round.id))).slice(0, 2000),
    }
  })
}

export async function getHomeWorkspace(
  ctx: RoundRuntimeContext,
  conversationId: string,
  preferredHome: string | undefined,
  access: import('../related-folders.js').ScopeAccess,
  owner: boolean,
) {
  const id = identifier.parse(conversationId)
  const conv = ctx.directoryRepo.find(BOT_CONVERSATION_KIND, id)
  const catalog = ctx.directoryRepo.find(BOT_CATALOG_KIND, 'main')
  if (!conv || !ctx.home || !asArray(catalog?.assistants).some(a => a.id === conv.ownerId && !a.archived)) return null
  const assistant = asArray(catalog?.assistants).find(a => a.id === conv.ownerId)
  const host = normalizeActiveAgentHost(asObject(conv.runtime ?? asObject(assistant?.settings).runtime).host)
  const adapter = host && getDefaultAgentRuntimeRegistry().get(host)
  if (!adapter?.supportsWorkspaceFiles || conv.delegationIsolated) return null
  const full = owner && !!adapter.supportsHomeWorkspace
  const bound = Boolean(conv.checkout || conv.unavailableProject)
  if (!bound && !full) return null
  const workspace = await ctx.home.workspace(conv, preferredHome, access, full)
  return bound || workspace.preview.homeCount
    ? { ...workspace.preview, scopeRef: ctx.home.rememberScope(conv, full, workspace) } : null
}

/** Resolves deterministic Home root & mounted member worktrees for controlled workspace image reading (FR-03.1.1). */
export async function getHomeWorkspaceImageRoots(
  ctx: RoundRuntimeContext,
  conversationId: string,
): Promise<{
  root: string | null
  members: Array<{ key: string, path: string | null, allowedDirs: string[], status: 'available' | 'readonly' | 'blocked' | 'ambiguous' }>
} | null> {
  const id = identifier.parse(conversationId)
  const conv = ctx.directoryRepo.find(BOT_CONVERSATION_KIND, id)
  const catalog = ctx.directoryRepo.find(BOT_CATALOG_KIND, 'main')
  if (!conv || !ctx.home || !asArray(catalog?.assistants).some(a => a.id === conv.ownerId && !a.archived)) return null
  const assistant = asArray(catalog?.assistants).find(a => a.id === conv.ownerId)
  const host = normalizeActiveAgentHost(asObject(conv.runtime ?? asObject(assistant?.settings).runtime).host)
  if (!host || !getDefaultAgentRuntimeRegistry().get(host)?.supportsHomeWorkspace) return null
  const saved = parseBotAssistantOptions(ctx.directoryRepo.find(BOT_OPTIONS_KIND, String(conv.ownerId))).folders[String(asObject(conv.checkout).projectId)]
  if (saved && (saved.review || !['related', 'default'].includes(saved.mode))) return null
  const maps = await ctx.home.discover(conv)
  if (!maps.length) return null
  const map = maps[0]!
  const options = parseBotAssistantOptions(ctx.directoryRepo.find(BOT_OPTIONS_KIND, String(conv.ownerId)))
  const snapshot = asObject(ctx.directoryRepo.find(BOT_HOME_SELECTION_KIND, id))
  const selectedWorktrees = asObject(snapshot.worktrees)
  const members = map.members.map(member => {
    if (member.reason) {
      return { key: member.key, path: null, allowedDirs: [], status: 'blocked' as const }
    }
    const selectedRoot = typeof selectedWorktrees[member.key] === 'string' ? String(selectedWorktrees[member.key]) : null
    const chosen = selectedRoot
      ? member.choices.find(c => c.root === selectedRoot)
      : member.choices.length === 1
        ? member.choices[0]
        : undefined
    if (!chosen) {
      return { key: member.key, path: null, allowedDirs: [], status: member.choices.length > 1 ? 'ambiguous' as const : 'blocked' as const }
    }
    if (chosen.active === false) {
      return { key: member.key, path: null, allowedDirs: [], status: 'blocked' as const }
    }
    const folder = computeBotFolderScope(options, chosen.projectId ?? '', chosen.root)
    if (folder.mode === 'blocked' || folder.reason) {
      return { key: member.key, path: null, allowedDirs: [], status: 'blocked' as const }
    }
    const allowedDirs = folder.mode === 'selected' ? Object.keys(folder.directories) : []
    return {
      key: member.key,
      path: chosen.root,
      allowedDirs,
      status: member.readOnly ? 'readonly' as const : 'available' as const,
    }
  })
  return { root: map.root, members }
}

export interface ResolvedTurnContext {
  profile: string
  profileInstruction: string
  assistantInstruction: string
  channelSettings: ModelRow | null
  channelInstruction: string | null
  channelPurpose: string | undefined
  memberDuty: string | undefined
  boundProjectId: string | null
  factRevision?: number
  ignoredMemoryIds: string[]
  memoryUsage: import('../../domain/bot-memory-security.js').MemoryUsage
  topicHitReasons: string[]
  residentMemories: string[]
  dynamicMemories: Array<{ topic: string, text: string }>
  excludedByMode: { personal: SeenBaselineItem[], project: SeenBaselineItem[] }
  currentSeenMemories: SeenBaselineItem[]
  residentProjectFacts: Array<{ topic: string, text: string }>
  dynamicProjectFacts: Array<{ topic: string, text: string }>
  currentSeenProjectFacts: SeenBaselineItem[]
  repoFactsBundle: RepoFactsBundle | null
  repoFactsBlock: string | null
  skillReferences: Array<{ kind: 'skill', id: string, name: string, fingerprint: string }>
  loadRoundSkills: () => DiscoveredBotSkill[]
  enabledSkills: DiscoveredBotSkill[]
  selectedSkills: DiscoveredBotSkill[]
  recordedSkills: Map<string, DiscoveredBotSkill>
  usedManualSkill: boolean
  currentSeenSkills: SeenSkillItem[]
  effectiveGuiPolicy: EffectiveGuiControlPolicy
  builtinGuiGuidance: string
  staticBaselineDigest: string
  priorSession: StoredConversationSession | null
}

// A temporary browser outage must not rewrite the session setting or block ordinary chat.
export function withoutUnavailableBrowser(policy: EffectiveGuiControlPolicy): EffectiveGuiControlPolicy | undefined {
  if (policy.level !== 'G2' || policy.allowedNativeApps.length || policy.recordVideo ||
      policy.browserProfileMode === 'attach_chrome') return undefined
  const disabled = resolveEffectiveGuiControlPolicy({
    forceG0: true, hasBoundValidProject: false, modelSupportsVision: false,
  })
  if (!disabled.ok) throw new WorkbenchError(disabled.code, disabled.message, 409)
  return {
    ...disabled.policy,
    browserUnavailable: true,
    notice: [policy.notice, '本轮浏览器不可用，聊天可继续。下一轮将自动重试。'].filter(Boolean).join(' '),
  }
}

export async function resolveAvailableGuiPolicy(
  guiControl: RoundRuntimeContext['guiControl'],
  policy: EffectiveGuiControlPolicy,
): Promise<EffectiveGuiControlPolicy> {
  // Pure browser rounds resolve the live host only when a tool actually needs it.
  if (guiControl && withoutUnavailableBrowser(policy)) return policy
  if (policy.level === 'G0' || guiControl?.canBypassCuaDriverForPolicy(policy)) return policy
  const status = await guiControl?.getStatus({ refresh: true }).catch(err => {
    if (!withoutUnavailableBrowser(policy)) throw err
    return undefined
  })
  if (status?.ready && status.activeMode !== 'unavailable') return policy
  const chatOnly = withoutUnavailableBrowser(policy)
  if (chatOnly) return chatOnly
  const firstIssue = status?.issues.find(i => i.severity === 'error')?.message ?? 'cua-driver 尚未就绪'
  const driverMissing = status?.issues.some(i =>
    i.code === 'DRIVER_NOT_INSTALLED' || (i.code === 'DRIVER_VERSION_INCOMPATIBLE' && !!status.version))
  const missingPerms: string[] = []
  if (status?.platform === 'darwin' && !driverMissing && status.permissionOwnerBundleId) {
    if (status.permissions.screenRecording !== 'granted') missingPerms.push('screen_recording')
    if (status.permissions.accessibility !== 'granted') missingPerms.push('accessibility')
  }
  throw new WorkbenchError('GUI_RUNTIME_NOT_READY',
    '当前会话生效 GUI 档位为 ' + policy.level + '，但桌面控制尚未就绪：' + firstIssue, 409, {
      driverMissing: driverMissing ? 'true' : 'false',
      tccMissing: missingPerms.length > 0 ? 'true' : 'false',
      missingPermissions: missingPerms.join(','),
      activeMode: status?.activeMode ?? 'unavailable',
      permissionOwnerLabel: status?.permissionOwnerLabel ?? '',
    })
}

export async function resolveTurnContext(
  ctx: RoundRuntimeContext,
  input: {
    convId: string
    conv: ModelRow
    channel: ModelRow | undefined
    assistantId: string
    assistantSettings: ModelRow
    options: ReturnType<typeof parseBotAssistantOptions>
    trimmedPrompt: string
    pickedReferences: Array<
      | { kind: 'skill', id: string, name: string, fingerprint: string }
      | { kind: 'assistant', id: string, name: string }
      | { kind: 'history' | 'ignore_memory', id: string, name: string }
    >
    checkoutSnapshot: { projectId: string, path: string } | null
    checkoutRoot: string | null
    folderScope: BotFolderScope | null
    accessMode: BotPermission
    useHome: boolean
    fromQueuedNote: boolean
    matterId?: string
    rootTopic?: string
    delegation?: boolean
    controlledOnly?: boolean
    resolvedModelVision: 'supported' | 'text_only' | 'unknown'
    actualModel: { provider: string, id: string } | null
  },
): Promise<ResolvedTurnContext> {
  const {
    convId, conv, channel, assistantId, assistantSettings, options, trimmedPrompt,
    pickedReferences, checkoutSnapshot, checkoutRoot, folderScope, accessMode,
    useHome, fromQueuedNote, resolvedModelVision, actualModel,
  } = input

  const profile = typeof assistantSettings.profile === 'string' ? assistantSettings.profile : 'custom'
  const profileInstruction = PROFILE_INSTRUCTIONS[profile] ?? ''
  const assistantInstruction = String(assistantSettings.instruction ?? '')
  const channelSettings = channel ? asObject(channel.settings) : null
  const channelInstruction = channelSettings ? String(channelSettings.instruction ?? '') : null
  const channelPurpose = channelSettings ? String(channelSettings.purpose ?? '') : undefined
  const memberDuties = channelSettings ? asObject(channelSettings.memberDuties) : {}
  const memberDuty = channelSettings ? String(memberDuties[assistantId] ?? '') : undefined

  // FR-19 & GAP-05: assistant private memories are strictly isolated to solo chats (never injected into channels),
  // excluding archived entries and recalling topic-tagged entries with exact token/alias/pathPrefix matching.
  const boundProjectId = checkoutSnapshot?.projectId ? String(checkoutSnapshot.projectId) : null
  const mode = contextMode(conv)
  const bundle = mode !== 'temporary' && boundProjectId && ctx.memoryFacts
    ? ctx.memoryFacts.getInjectableFactsForProject(boundProjectId) : null
  const priorSession =
    ctx.contextSync?.getSession(convId)
    ?? (ctx.directoryRepo.find(BOT_SESSION_KIND, convId) as unknown as StoredConversationSession | null)
  const { eligible, selected, usage, ignoredMemoryIds } = selectMemory({
    mode, options, assistantId, projectId: boundProjectId, matterId: input.matterId, priorSession,
    solo: !channel && !input.matterId && !input.delegation, facts: bundle?.eligible ?? [],
    references: pickedReferences, prompt: trimmedPrompt,
  })
  const topicHitReasons = selected.map(({ item, hitReason }) =>
    (item.source === 'personal' ? '个人记忆' : '项目事实') + '[' + item.topic + ']: ' + hitReason)
  const memoryUsage = { ...usage, items: selected.map(({ item, hitReason, bytes }) => ({
    source: item.source, id: item.id, revision: item.revision, topic: item.topic, reason: hitReason, bytes,
  })) }
  const tracked = (source: string, excluded = false): SeenBaselineItem[] => eligible.filter(m =>
    m.source === source && (mode === 'lean' && !m.pinned) === excluded).map(m => ({
    id: m.id, topic: m.topic, text: m.text, pinned: m.pinned, revision: m.revision,
    digest: sha256(JSON.stringify([m.text, m.topic, m.revision])), recalled: selected.some(hit => hit.item === m),
  }))
  const currentSeenMemories = tracked('personal')
  const currentSeenProjectFacts = tracked('project_fact')
  const residentMemories = currentSeenMemories.filter(m => m.pinned).map(m => m.text)
  const dynamicMemories = selected.filter(hit => hit.item.source === 'personal').map(hit => hit.item)
  const residentProjectFacts = currentSeenProjectFacts.filter(m => m.pinned)
  const dynamicProjectFacts = selected.filter(hit => hit.item.source === 'project_fact').map(hit => hit.item)

  // FR-08: Load dual-source Git repo project facts (`CONTEXT.md` + `docs/project-facts.md`, read-only).
  const repoFactsBundle: RepoFactsBundle | null =
    mode === 'auto' && boundProjectId && checkoutRoot && folderScope?.mode !== 'blocked'
      ? loadRepoProjectFacts(checkoutRoot)
      : null
  const allowReadRepoOriginal = (relPath: string): boolean => {
    if (!folderScope || folderScope.mode === 'default') return true
    if (folderScope.mode === 'blocked') return false
    const dirs = Object.keys(folderScope.directories)
    return dirs.some(dir => relPath === dir || relPath.startsWith(`${dir}/`))
  }
  const repoFactsBlock = formatRepoFactsForPrompt(repoFactsBundle, allowReadRepoOriginal)

  const skillReferences = pickedReferences.filter(
    (item): item is { kind: 'skill', id: string, name: string, fingerprint: string } => item.kind === 'skill',
  )
  const parent = input.rootTopic ? ctx.directoryRepo.find('botConversation', input.rootTopic) : undefined
  const origin = parent && !parent.archived ? ctx.directoryRepo.find('botCatalog','main')?.channels : undefined
  const parentChannel = Array.isArray(origin) ? (origin as ModelRow[]).find(c=>c.id === parent?.ownerId && !c.archived) : undefined
  const parentSettings = asObject(parentChannel?.settings)
  const memberSettings = channelSettings ?? (Array.isArray(parentSettings.memberIds) && parentSettings.memberIds.includes(assistantId) ? parentSettings : undefined)
  const channelGroup = readComposition(memberSettings?.skillComposition)
  const independent = channelGroup?.mode === 'independent'
  const selectedOptions = memberSettings
    ? { ...options, skillComposition: memberSkillGroup(memberSettings, assistantId, boundProjectId ?? null, compositionFor(options,profile)) }
    : options
  if (ctx.bundleProfiles) {
    await ctx.bundleProfiles.ensureCatalog().catch(() => null)
  }
  const bundleOnly = !!channel && !input.matterId && memberUnassigned(memberSettings, assistantId)
  const loadRoundSkills = () => !boundProjectId && !bundleOnly && (channel || input.matterId) ? [] : discoverAssistantSkillsWithContent(
    ctx.workbench,
    selectedOptions,
    boundProjectId,
    folderScope?.mode === 'blocked' ? null : checkoutRoot,
    independent ? 'custom' : profile,
    folderScope,
    skillReferences.length > 0,
    undefined,
    ctx.bundleProfiles?.cachedCatalogSync() ?? null,
  )
  const discoveredSkills = loadRoundSkills()
  const enabledSkills = discoveredSkills.filter(skill => skill.available && skill.enabled)
  const selectedSkills = [...new Map(skillReferences.map(ref => [ref.id, resolveSelectedSkill(ref, discoveredSkills)])).values()]
  if (ctx.bundleProfiles) {
    for (const skill of selectedSkills) {
      if (!skill.content && skill.id.startsWith('bundle:')) {
        const parsed = parseBundleSkillId(skill.id)
        if (!parsed) continue
        const payload = await ctx.bundleProfiles.readBundleSkill(parsed.profile, parsed.skill).catch(() => null)
        if (!payload || !matchesBundleVersion(skill, payload)) {
          throw new WorkbenchError('CONFLICT', `CLI 随包技能「${skill.name}」摘要已变化或不可用，请重新核对后发送。`, 409)
        }
        skill.content = payload.content
      }
    }
  }
  const recordedSkills = new Map(selectedSkills.map(skill => [skill.id, skill]))
  if (selectedSkills.reduce((bytes, skill) => bytes + Buffer.byteLength(skill.content, 'utf8'), 0) > MAX_SKILL_FILE_BYTES) {
    throw new WorkbenchError('INVALID_INPUT', '本轮所选技能正文合计超过 64 KiB，请减少选择后重试。')
  }
  const usedManualSkill = selectedSkills.some(skill => skill.manualOnly)
  const currentSeenSkills: SeenSkillItem[] = enabledSkills.map(s => ({
    id: s.id,
    name: s.name,
    description: s.description,
    fingerprint: s.fingerprint,
  }))

  // FR-03 & FR-02.3: Dynamic GUI control policy resolution & pre-dispatch empty-intersection / readiness check (preserves draft on block!).
  const memberGui = withMemberPreview(options.guiControl, memberSettings, assistantId, boundProjectId ?? null)
  const convGuiParsed = conversationGuiControlConfigSchema.safeParse(conv.guiControl)
  const parentGui = conversationGuiControlConfigSchema.safeParse(parent?.guiControl)
  const convGuiConfig = convGuiParsed.success
    ? (memberSettings && parent && conv.delegationIsolated && memberGui !== options.guiControl
        ? { ...convGuiParsed.data, allowProjectPrototypePreview: !parentGui.success || parentGui.data.allowProjectPrototypePreview }
        : convGuiParsed.data)
    : deriveDefaultConversationGuiControlConfig(memberGui)
  const modelSupportsVision =
    resolvedModelVision === 'supported'
    || (resolvedModelVision === 'unknown' && inferModelSupportsVision(actualModel))
  const resolvedGui = resolveEffectiveGuiControlPolicy({
    assistantConfig: memberGui,
    conversationConfig: convGuiConfig,
    hasBoundValidProject: Boolean(checkoutSnapshot && folderScope?.mode !== 'blocked'),
    modelSupportsVision,
    forceG0: fromQueuedNote || input.controlledOnly === true,
  })
  if (!resolvedGui.ok) {
    throw new WorkbenchError(resolvedGui.code, resolvedGui.message, 409)
  }
  const effectiveGuiPolicy = await resolveAvailableGuiPolicy(ctx.guiControl, resolvedGui.policy)
  const builtinGuiGuidance = [buildBuiltinGuiGuidance(effectiveGuiPolicy),
    withoutUnavailableBrowser(effectiveGuiPolicy) && '无需浏览器时不要提前准备。受阻时先完成其余事项，勿绕过或重复派发。准备成功后须读取实际页面再判断结果。'
  ].filter(Boolean).join('\n')

  // FR-02.1 & FR-02.3: Static/resident baseline digest EXCLUDES dynamic topic-recalled items, visual metadata (avatar), and GUI recording toggles.
  const staticBaselineDigest = computeStaticBaselineDigest({
    profileInstruction,
    assistantInstruction,
    channelInstruction,
    channelPurpose,
    memberDuty,
    folderScope,
    boundProjectId,
    accessMode,
    homeWorkspace: useHome,
    guiControlDigest: effectiveGuiPolicy.allowlistDigest,
  })

  // FR-02.3: If repo facts transitioned from clean -> blocked_or_removed since last turn, trigger Category B!
  if (
    priorSession
    && priorSession.seenRepoFactsSecurityState === 'clean'
    && repoFactsBundle
    && repoFactsBundle.securityState === 'blocked_or_removed'
  ) {
    ctx.contextSync?.invalidateConversation(
      convId,
      '随仓工程事实触发密钥拒载或安全拦截，原会话上下文已失效，请新建干净会话继续。',
    )
    throw new WorkbenchError('FORBIDDEN', '随仓工程事实触发密钥拒载或安全拦截，原会话已失效，请新建干净会话继续。', 403)
  }

  return {
    profile,
    profileInstruction,
    assistantInstruction,
    channelSettings,
    channelInstruction,
    channelPurpose,
    memberDuty,
    boundProjectId,
    topicHitReasons, ignoredMemoryIds, memoryUsage, factRevision: bundle?.docRevision,
    residentMemories,
    dynamicMemories,
    excludedByMode: { personal: tracked('personal', true), project: tracked('project_fact', true) },
    currentSeenMemories,
    residentProjectFacts,
    dynamicProjectFacts,
    currentSeenProjectFacts,
    repoFactsBundle,
    repoFactsBlock,
    skillReferences,
    loadRoundSkills,
    enabledSkills,
    selectedSkills,
    recordedSkills,
    usedManualSkill,
    currentSeenSkills,
    effectiveGuiPolicy,
    builtinGuiGuidance,
    staticBaselineDigest: mode === 'auto' ? staticBaselineDigest : sha256(mode + ':' + staticBaselineDigest),
    priorSession,
  }
}

/** Revalidate the exact selection after acquiring the write claim, before recording any references. */
export function verifyTurnSources(ctx: RoundRuntimeContext, turnContext: ResolvedTurnContext,
  mode: ReturnType<typeof contextMode>, assistantId: string, revision: number, writeClaim: boolean) {
  if (mode !== 'temporary' && turnContext.boundProjectId && ctx.memoryFacts && turnContext.factRevision !==
    ctx.memoryFacts.getInjectableFactsForProject(turnContext.boundProjectId).docRevision)
    throw new WorkbenchError('CONCURRENT_CHANGE', '工程事实已变更，请重新核对后发送。', 409)
  const latestOptions = parseBotAssistantOptions(ctx.directoryRepo.find(BOT_OPTIONS_KIND, assistantId))
  if (latestOptions.revision !== revision) {
    throw new WorkbenchError('CONCURRENT_CHANGE', '助手设置已变化，请重新核对权限和技能后发送。', 409)
  }
  if (writeClaim || turnContext.enabledSkills.length || turnContext.skillReferences.length) {
    const liveSkills = turnContext.loadRoundSkills()
    if (turnContext.enabledSkills.some(old=>!liveSkills.some(s=>s.available && s.enabled && s.id === old.id && s.fingerprint === old.fingerprint)))
      throw new WorkbenchError('CONCURRENT_CHANGE','当前技能已变化，请核对后发送。',409)
    for (const ref of turnContext.skillReferences) resolveSelectedSkill(ref, liveSkills)
  }
}
