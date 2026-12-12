import {
  getDefaultAgentRuntimeRegistry,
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
import type { ModelRow, WorkbenchStore } from '../../../../store.js'
import { matchTopicRecall } from '../../domain/bot-memory-security.js'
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

import { historicalTurns, matterOf, describeTurn, excerpt, roundAnswers, readLatestAgentText } from '../handoff/conversation-history.js'

export { readLatestAgentText }

/** Read full agent reply text for a round (up to 2 MB, never truncated at 4000 chars) for canvas snapshot extraction. */
export function readFullRoundAgentText(store: WorkbenchStore, jobId: string): string {
  const MAX_ROUND_TEXT_CHARS = 2 * 1024 * 1024
  let cursor = 0
  const completedParts: string[] = []
  let streamingId: unknown
  let streaming = ''
  let totalChars = 0

  for (;;) {
    const page = store.jobEvents(jobId, cursor)
    for (const evt of page.items) {
      if (evt.kind === 'item/agentMessage/delta') {
        const payload = asObject(evt.payload)
        if (typeof payload.delta !== 'string') continue
        if (streamingId !== payload.itemId) streaming = ''
        streamingId = payload.itemId
        if (totalChars + streaming.length < MAX_ROUND_TEXT_CHARS) {
          streaming += payload.delta.slice(0, Math.max(0, MAX_ROUND_TEXT_CHARS - totalChars - streaming.length))
        }
      } else if (evt.kind === 'item/completed') {
        const payload = asObject(evt.payload)
        const item = asObject(payload.item)
        if (item.type === 'agentMessage' && typeof item.text === 'string' && item.text.trim()) {
          const remaining = Math.max(0, MAX_ROUND_TEXT_CHARS - totalChars)
          if (remaining > 0) {
            const chunk = item.text.slice(0, remaining)
            completedParts.push(chunk)
            totalChars += chunk.length
          }
          streaming = ''
          streamingId = undefined
        }
      }
    }
    if (!page.hasMore || page.items.length === 0) break
    cursor = page.nextAfter
  }

  if (streaming.trim()) completedParts.push(streaming)
  return completedParts.join('\n\n')
}

export function resolveReferenceExcerpt(
  ctx: RoundRuntimeContext,
  conversationId: string,
  draft: ModelRow,
): string | null {
  const ref = draft.reference && typeof draft.reference === 'object' && !Array.isArray(draft.reference)
    ? (draft.reference as ModelRow)
    : null
  if (!ref || typeof ref.roundId !== 'string') return null
  const { rounds } = ctx.bots.conversation(conversationId)
  const targetRound = rounds.find(r => r.id === ref.roundId)
  if (!targetRound) return null
  const lastAgentText = readLatestAgentText(ctx.store, String(targetRound.id))
  if (ref.kind !== 'conclusion') return lastAgentText || null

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
  const origPromptText = String(bot.prompt ?? '').trim()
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
export function recoverHistory(ctx: RoundRuntimeContext, cid: string, jobId: string, matterId?: string, cutoff = 0, hasSummary = false) {
  const all = historicalTurns(ctx.bots.conversation(cid).rounds, jobId)
  const eligible = all.map((r, i) => ({ r, number: i + 1 }))
    .filter(({r,number}) => number > cutoff && matterOf(r) === (matterId ?? null))
  let remaining = 30_000
  let partial = false
  let unknownReceipt = false
  const turns: Array<{assistantName:string, prompt:string, reply:string, number:number}> = []
  const earlier: string[] = []
  const recent = hasSummary ? eligible.length : 6
  let omitted = 0
  let earlierBudget = 12_000
  const missing:number[] = []
  let left = eligible.length
  for (const { r, number } of eligible.reverse()) {
    const id = String(r.id)
    left--
    const full = turns.length < recent && remaining > 0
    const item = describeTurn(r, number, ctx.directoryRepo.find(BOT_EVIDENCE_KIND, id), () => full ? readLatestAgentText(ctx.store, id) : '')
    unknownReceipt ||= item.missingReceipt
    const answers = roundAnswers(ctx.store,id)
    const reply = [...answers.map(a=>'用户答复 · ' + a), item.reply, '原轮回执 · ' + item.receipt].filter(Boolean).join('\n')
    const chars = item.user.length + reply.length
    if (full && chars <= remaining) {
      turns.unshift({number,assistantName:item.assistant,prompt:item.user,reply})
      remaining -= chars
      if (item.user.includes('〔') || reply.includes('〔')) {
        missing.unshift(number)
        partial = true
      }
      continue
    }
    remaining = 0
    const header = `第 ${number} 轮 · ${item.receipt} · `
    const detail = [...answers.map(a=>'用户答复 · '+a), item.user].join('\n')
    const available = Math.max(150, Math.floor(earlierBudget / (left + 1)) - header.length)
    const line = header + excerpt(detail, available)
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
    ? '第 ' + missing.slice(0,16).join('、') + (missing.length>16?' 等':'') + ' 轮未完整提供，不能将片段当作完整决定。涉及这些条件时请先补问。' : ''
  return {turns, earlier, omitted, partial, unknownReceipt, gap}
}

export function resolvePriorTurns(
  ctx: RoundRuntimeContext,
  conversationId: string,
  matterId?: string,
): Array<{ assistantName: string, prompt: string, reply: string }> {
  const { rounds } = ctx.bots.conversation(conversationId)
  return rounds.filter(row => (asObject(row.bot).matterId ?? undefined) === matterId).slice(-6).map((round) => {
    const bot = asObject(round.bot)
    const rawPrompt = String(bot.prompt ?? '').trim()
    const imgCount = Array.isArray(bot.images) ? bot.images.length : 0
    const promptWithMediaNote = imgCount > 0
      ? (rawPrompt ? `${rawPrompt}\n[用户在该轮附带 ${imgCount} 张图片]` : `[用户在该轮附带 ${imgCount} 张图片]`)
      : rawPrompt
    return {
      assistantName: String(bot.assistantName ?? bot.assistantId ?? '助手'),
      prompt: promptWithMediaNote,
      reply: readLatestAgentText(ctx.store, String(round.id)).slice(0, 2000),
    }
  })
}

export async function getHomeWorkspace(
  ctx: RoundRuntimeContext,
  conversationId: string,
  preferredHome?: string,
) {
  const id = identifier.parse(conversationId)
  const conv = ctx.directoryRepo.find(BOT_CONVERSATION_KIND, id)
  const catalog = ctx.directoryRepo.find(BOT_CATALOG_KIND, 'main')
  if (!conv || !ctx.home || !asArray(catalog?.assistants).some(a => a.id === conv.ownerId && !a.archived)) return null
  const assistant = asArray(catalog?.assistants).find(a => a.id === conv.ownerId)
  const host = normalizeActiveAgentHost(asObject(conv.runtime ?? asObject(assistant?.settings).runtime).host)
  if (!host || !getDefaultAgentRuntimeRegistry().get(host)?.supportsHomeWorkspace) return null
  const maps = await ctx.home.discover(conv, preferredHome)
  return maps.length ? ctx.home.preview(conv, maps) : null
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
  topicHitReasons: string[]
  residentMemories: string[]
  dynamicMemories: Array<{ topic: string, text: string }>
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
    >
    checkoutSnapshot: { projectId: string, path: string } | null
    checkoutRoot: string | null
    folderScope: BotFolderScope | null
    accessMode: BotPermission
    useHome: boolean
    fromQueuedNote: boolean
    matterId?: string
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
  const topicHitReasons: string[] = []
  const activeSavedMemoryRows = !channel && !input.matterId && options.memoryEnabled
    ? options.memories.filter(m => m.state === 'saved' && m.archived !== true && typeof m.text === 'string')
    : []
  const residentMemories: string[] = []
  const dynamicMemories: Array<{ topic: string, text: string }> = []
  const currentSeenMemories: SeenBaselineItem[] = []
  for (const m of activeSavedMemoryRows) {
    const text = String(m.text)
    const topic = typeof m.topic === 'string' && m.topic.trim() ? m.topic.trim() : '默认'
    const pinned = m.pinned !== false
    currentSeenMemories.push({ id: String(m.id ?? sha256(text).slice(0, 12)), topic, text, pinned })
    if (pinned) {
      residentMemories.push(text)
    } else {
      const aliases = Array.isArray(m.aliases) ? m.aliases.filter((a): a is string => typeof a === 'string') : []
      const pathPrefixes = Array.isArray(m.pathPrefixes) ? m.pathPrefixes.filter((p): p is string => typeof p === 'string') : []
      const matches = matchTopicRecall(
        [{ id: String(m.id ?? ''), topic, aliases, pathPrefixes, text, pinned: false }],
        trimmedPrompt,
        1,
      )
      if (matches.length > 0) {
        dynamicMemories.push({ topic, text })
        if (matches[0]?.hitReason) topicHitReasons.push(`个人记忆[${topic}]: ${matches[0].hitReason}`)
      }
    }
  }

  // FR-06.2 & GAP-05: Project Shared Facts strictly isolated by bound projectId.
  const projectFactBundle = boundProjectId && ctx.memoryFacts
    ? ctx.memoryFacts.getInjectableFactsForProject(boundProjectId, trimmedPrompt)
    : { resident: [], topicRecalled: [], topicHitReasons: [] }
  for (const reason of projectFactBundle.topicHitReasons) {
    topicHitReasons.push(`项目事实[${reason.topic}]: ${reason.hitReason}`)
  }
  const residentProjectFacts = projectFactBundle.resident.map(f => ({ topic: f.topic, text: f.text }))
  const dynamicProjectFacts = projectFactBundle.topicRecalled.map(f => ({ topic: f.topic, text: f.text }))
  const currentSeenProjectFacts: SeenBaselineItem[] = boundProjectId && ctx.memoryFacts
    ? ctx.memoryFacts.getProjectFacts(boundProjectId).doc.facts
        .filter(f => f.state === 'saved' && !f.archived)
        .map(f => ({ id: f.id, topic: f.topic, text: f.text, pinned: f.pinned }))
    : []

  // FR-08: Load dual-source Git repo project facts (`CONTEXT.md` + `docs/project-facts.md`, read-only).
  const repoFactsBundle: RepoFactsBundle | null =
    boundProjectId && checkoutRoot && folderScope?.mode !== 'blocked'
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
  if ((options.includeBundleSkills || Object.keys(options.skills).some(id => id.startsWith('bundle:'))) && ctx.bundleProfiles) {
    await ctx.bundleProfiles.ensureCatalog().catch(() => null)
  }
  const bundleCatalog = ctx.bundleProfiles?.cachedCatalogSync() ?? null
  const loadRoundSkills = () => discoverAssistantSkillsWithContent(
    ctx.workbench,
    options,
    boundProjectId,
    folderScope?.mode === 'blocked' ? null : checkoutRoot,
    profile,
    folderScope,
    skillReferences.length > 0,
    undefined,
    bundleCatalog,
  )
  const discoveredSkills = loadRoundSkills()
  const enabledSkills = discoveredSkills.filter(skill => skill.available && skill.enabled)
  const selectedSkills = skillReferences.map(ref => resolveSelectedSkill(ref, discoveredSkills))
  if (ctx.bundleProfiles) {
    for (const skill of selectedSkills) {
      if (!skill.content && skill.id.startsWith('bundle:')) {
        const parsed = parseBundleSkillId(skill.id)
        if (!parsed) continue
        const payload = await ctx.bundleProfiles.readBundleSkill(parsed.profile, parsed.skill).catch(() => null)
        if (!payload || payload.fingerprint !== skill.fingerprint) {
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
  const convGuiParsed = conversationGuiControlConfigSchema.safeParse(conv.guiControl)
  const convGuiConfig = convGuiParsed.success
    ? convGuiParsed.data
    : channel
      ? undefined
      : deriveDefaultConversationGuiControlConfig(options.guiControl)
  const modelSupportsVision =
    resolvedModelVision === 'supported'
    || (resolvedModelVision === 'unknown' && inferModelSupportsVision(actualModel))
  const resolvedGui = resolveEffectiveGuiControlPolicy({
    assistantConfig: options.guiControl,
    conversationConfig: convGuiConfig,
    hasBoundValidProject: Boolean(checkoutSnapshot && folderScope?.mode !== 'blocked'),
    modelSupportsVision,
    forceG0: fromQueuedNote || input.controlledOnly === true,
  })
  if (!resolvedGui.ok) {
    throw new WorkbenchError(resolvedGui.code, resolvedGui.message, 409)
  }
  const effectiveGuiPolicy = resolvedGui.policy
  if (
    effectiveGuiPolicy.level !== 'G0' &&
    ctx.guiControl &&
    !ctx.guiControl.canBypassCuaDriverForPolicy(effectiveGuiPolicy)
  ) {
    const cuaStatus = await ctx.guiControl.getStatus({ refresh: true })
    if (!cuaStatus.ready) {
      const firstIssue = cuaStatus.issues.find(i => i.severity === 'error')?.message ?? 'cua-driver 尚未就绪'
      const missingPerms: string[] = []
      if (cuaStatus.platform === 'darwin') {
        if (cuaStatus.permissions.screenRecording !== 'granted') missingPerms.push('screen_recording')
        if (cuaStatus.permissions.accessibility !== 'granted') missingPerms.push('accessibility')
      }
      throw new WorkbenchError(
        'GUI_RUNTIME_NOT_READY',
        `当前会话生效 GUI 档位为 ${effectiveGuiPolicy.level}，但桌面控制尚未就绪：${firstIssue}（可暂降为 G0 继续纯文本/代码对话，或在「设置 → 桌面控制」完成修复后重发）。`,
        409,
        {
          tccMissing: missingPerms.length > 0 ? 'true' : 'false',
          missingPermissions: missingPerms.join(','),
          activeMode: cuaStatus.activeMode,
          permissionOwnerLabel: cuaStatus.permissionOwnerLabel,
        },
      )
    }
  }
  const builtinGuiGuidance = buildBuiltinGuiGuidance(effectiveGuiPolicy)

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
  const priorSession =
    ctx.contextSync?.getSession(convId)
    ?? (ctx.directoryRepo.find(BOT_SESSION_KIND, convId) as unknown as StoredConversationSession | null)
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
    topicHitReasons,
    residentMemories,
    dynamicMemories,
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
    staticBaselineDigest,
    priorSession,
  }
}
