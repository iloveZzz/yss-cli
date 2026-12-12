import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import {
  getDefaultAgentRuntimeRegistry,
  type AgentHostKind,
} from '../../../agent-runtime/index.js'
import type { BotHomeMap } from '../../../spec-governance/index.js'
import type { BotPermission } from '../../../../protocol/contracts/bot-access.js'
import type { ModelRow } from '../../../../store.js'
import { fenceReferenceBlock } from '../../domain/bot-memory-security.js'
import type {
  BotFolderScope,
  parseBotAssistantOptions,
} from '../admin/local-bots-admin.js'
import {
  buildCategoryADeltaBlock,
  type StoredConversationSession,
} from '../bot-context-sync.js'
import { formatConfirmedHandoffForPrompt } from '../handoff/handoff-runtime.js'
import { composeBotPrompt } from '../local-bot-prompt.js'
import {
  BOT_FIRST_RUN_SHAPING_KIND,
  type RoundRuntimeContext,
} from './round-types.js'
import {
  resolvePriorTurns,
  resolveReferenceExcerpt,
  type ResolvedTurnContext,
} from './turn-context-assembler.js'

export function assembleTurnPromptAndSession(
  ctx: RoundRuntimeContext,
  input: {
    convId: string
    conv: ModelRow
    channel: ModelRow | undefined
    assistantId: string
    assistantName: string
    jobId: string
    now: string
    host: AgentHostKind
    model: { provider: string, id: string } | null
    roundsCount: number
    trimmedPrompt: string
    rawDraft: ModelRow
    recordedReferences: ModelRow[]
    expectedDelivery: string[]
    checkoutSnapshot: ModelRow | null
    folderScope: BotFolderScope | null
    accessMode: BotPermission
    edit: boolean
    useHome: boolean
    homeMaps: BotHomeMap[]
    options: ReturnType<typeof parseBotAssistantOptions>
    fromQueuedNote: boolean
    matterId?: string
    expert?: boolean
    isDelegationRun: boolean
    isDelegationWakeup: boolean
    turnContext: ResolvedTurnContext
    getFirstRunShapingState: (assistantId: string) => 'eligible' | 'shaping' | 'completed'
  },
): {
  dshSessionsDir: string
  piSessionsDir: string
  priorDshSessionId: string | null
  priorPiSessionFile: string | null
  sessionResumed: boolean
  sessionRec: StoredConversationSession | null
  isFirstRunShaping: boolean
  fullPrompt: string
} {
  const {
    convId, conv, channel, assistantId, assistantName, jobId, now, host, roundsCount,
    trimmedPrompt, rawDraft, recordedReferences, expectedDelivery, checkoutSnapshot,
    folderScope, accessMode, edit, useHome, homeMaps, options, fromQueuedNote,
    isDelegationRun, isDelegationWakeup, turnContext, getFirstRunShapingState,
  } = input

  const registry = getDefaultAgentRuntimeRegistry()
  const sessionRec = turnContext.priorSession
  const dshSessionsDir = join(ctx.store.directory, 'bot-dsh-sessions', convId)
  const piSessionsDir = join(ctx.store.directory, 'bot-pi-sessions', convId)
  mkdirSync(dshSessionsDir, { recursive: true })
  mkdirSync(piSessionsDir, { recursive: true })

  const wasHostCompacted = sessionRec?.hostCompacted === true
  const canResumeConsecutiveTurn = Boolean(
    sessionRec
    && sessionRec.invalidatedNeedsFresh !== true
    && !wasHostCompacted
    && sessionRec.usedManualSkill !== true
    && sessionRec.host === host
    && sessionRec.assistantId === assistantId
    && Number(sessionRec.roundCount ?? -1) === roundsCount
    && sessionRec.staticBaselineDigest === turnContext.staticBaselineDigest,
  )
  const preparedPrior = canResumeConsecutiveTurn
    ? registry.prepareSession(host, {
        dataDir: ctx.store.directory,
        model: input.model,
        sessionsDir: join(ctx.store.directory, `bot-${host}-sessions`, convId),
        sessionId: typeof sessionRec?.dshSessionId === 'string' ? sessionRec.dshSessionId : null,
        sessionFile: typeof sessionRec?.piSessionFile === 'string' ? sessionRec.piSessionFile : null,
      })
    : null
  const priorDshSessionId = preparedPrior?.sessionId ?? null
  const priorPiSessionFile = preparedPrior?.sessionFile ?? null

  const sessionResumed = Boolean(preparedPrior?.available)
  const coldRebuildReason = sessionResumed
    ? null
    : sessionRec?.usedManualSkill === true
      ? '上轮使用了仅本轮生效的手动技能，已重新加载正常会话上下文'
      : wasHostCompacted
        ? '宿主发生压缩·已冷重建重注基线'
        : sessionRec && roundsCount > 0
          ? '静态基线变化或原宿主会话不可续接·已冷重建'
          : null

  // FR-02.3: Category A minimal Delta hot-sync on native resumed turns.
  const deltaResult = sessionResumed && sessionRec
    ? buildCategoryADeltaBlock({
        prevMemories: Array.isArray(sessionRec.seenMemories) ? sessionRec.seenMemories : [],
        nextMemories: turnContext.currentSeenMemories,
        prevProjectFacts: Array.isArray(sessionRec.seenProjectFacts) ? sessionRec.seenProjectFacts : [],
        nextProjectFacts: turnContext.currentSeenProjectFacts,
        prevSkills: Array.isArray(sessionRec.seenSkills) ? sessionRec.seenSkills : [],
        nextSkills: turnContext.currentSeenSkills,
        prevRepoFactsDigest: typeof sessionRec.seenRepoFactsDigest === 'string' ? sessionRec.seenRepoFactsDigest : null,
        nextRepoFactsDigest: turnContext.repoFactsBundle?.digest ?? null,
        nextRepoFactsFormatted: turnContext.repoFactsBlock,
      })
    : { text: null, summary: [] as string[] }

  // FR-05.2: 48h Recent Work Brief on cold start ONLY (strict 3-layer isolation, excludes handoff/branch source).
  const handoffSourceObj = conv.handoffSource && typeof conv.handoffSource === 'object' && !Array.isArray(conv.handoffSource)
    ? (conv.handoffSource as ModelRow)
    : null
  const branchSourceObj = conv.branchSource && typeof conv.branchSource === 'object' && !Array.isArray(conv.branchSource)
    ? (conv.branchSource as ModelRow)
    : null
  const excludeSourceConvIds = [
    ...(typeof handoffSourceObj?.conversationId === 'string' ? [handoffSourceObj.conversationId] : []),
    ...(typeof branchSourceObj?.conversationId === 'string' ? [branchSourceObj.conversationId] : []),
  ]
  const recentWorkEnabled = channel
    ? turnContext.channelSettings?.recentWorkEnabled !== false
    : options.recentWorkEnabled !== false
  const recentWorkResult = !input.matterId && !sessionResumed && ctx.episodicLog
    ? ctx.episodicLog.buildRecentWorkBrief({
        layer: channel ? 'channel' : 'solo',
        assistantId,
        channelId: channel ? String(channel.id) : null,
        currentConversationId: convId,
        excludeConversationIds: excludeSourceConvIds,
        projectId: turnContext.boundProjectId,
        enabled: recentWorkEnabled,
      })
    : { text: null, count: 0, ids: [] }

  // FR-03.2/3.3: Confirmed handoff summary OR inherited branch context on clean child topic cold start.
  let handoffSummaryBlock: string | null = null
  if (!sessionResumed && !input.matterId) {
    if (typeof conv.handoffSummary === 'string' && conv.handoffSummary.trim()) {
      handoffSummaryBlock = formatConfirmedHandoffForPrompt(
        conv.handoffSummary,
        String(handoffSourceObj?.title ?? '原话题'),
      )
    } else if (Array.isArray(conv.branchHistory) && conv.branchHistory.length > 0) {
      const rawTurns = (conv.branchHistory as ModelRow[]).filter(item => item && typeof item === 'object')
      const MAX_BRANCH_PROMPT_CHARS = 24_000
      const formattedTurns: string[] = []
      let budget = 0
      for (let i = rawTurns.length - 1; i >= 0; i--) {
        const t = rawTurns[i]!
        const turnNo = i + 1
        const rawUserText = String(t.prompt ?? '').trim()
        const turnImgCount = typeof t.imageCount === 'number'
          ? t.imageCount
          : Array.isArray(t.images)
            ? t.images.length
            : 0
        const userText = turnImgCount > 0
          ? (rawUserText ? `${rawUserText}\n[用户在该轮附带 ${turnImgCount} 张图片]` : `[用户在该轮附带 ${turnImgCount} 张图片]`)
          : rawUserText
        const replyText = String(t.reply ?? '').trim()
        const block = [
          `[承接轮次 ${turnNo}]`,
          userText ? `用户：${userText}` : '',
          replyText ? `${String(t.assistantName ?? '助手')}：${replyText}` : '（该轮无文本答复）',
        ].filter(Boolean).join('\n')
        if (budget + block.length > MAX_BRANCH_PROMPT_CHARS && formattedTurns.length > 0) break
        formattedTurns.unshift(block)
        budget += block.length
      }
      if (formattedTurns.length > 0) {
        const sourceTitle = String(branchSourceObj?.title ?? '原话题')
        const omitted = rawTurns.length - formattedTurns.length
        handoffSummaryBlock = fenceReferenceBlock(
          'BOT_BRANCH_CONTEXT',
          `以下为从原话题「${sourceTitle}」分支时复制过来的历史对话脉络${omitted > 0 ? `（保留最近 ${formattedTurns.length} 轮，略去更早 ${omitted} 轮）` : ''}。本话题此后独立演进，与原话题后续消息隔离；记忆、技能、设置与工作区文件共享。`,
          formattedTurns.join('\n\n'),
        )
      }
    } else if (roundsCount > 0 && ctx.handoff) {
      const latestConfirmed = ctx.handoff.getLatestConfirmedForConversation(convId)
      if (latestConfirmed?.renderedMarkdown) {
        handoffSummaryBlock = formatConfirmedHandoffForPrompt(
          latestConfirmed.renderedMarkdown,
          latestConfirmed.sourceTitle,
        )
      }
    }
  }

  // Emit Trace context injection event for full transparency (FR-01.4, FR-02.1, FR-02.3, FR-05.2).
  ctx.store.commitEffects({
    events: [
      {
        jobId,
        kind: 'botContextInjection',
        payload: {
          sessionResumed,
          coldRebuildReason,
          deltaSummary: deltaResult.summary,
          residentMemoryCount: sessionResumed ? 0 : turnContext.residentMemories.length,
          dynamicMemoryCount: turnContext.dynamicMemories.length,
          residentFactCount: sessionResumed ? 0 : turnContext.residentProjectFacts.length,
          dynamicFactCount: turnContext.dynamicProjectFacts.length,
          repoFactCount: sessionResumed
            ? 0
            : (turnContext.repoFactsBundle?.files.filter(f => f.status === 'loaded' || f.status === 'truncated_budget').length ?? 0),
          recentWorkCount: recentWorkResult.count,
          skillIndexCount: sessionResumed ? 0 : turnContext.enabledSkills.length,
          topicHitReasons: turnContext.topicHitReasons,
          hasHandoffSummary: Boolean(handoffSummaryBlock),
        },
        createdAt: now,
      },
    ],
  })

  // FR-04.2: Explicit first-run shaping ONLY in personal solo chat, when instruction is empty,
  // NOT from queued note, and NOT manually edit-granted (edit grant respects user choice & exits eligible -> completed).
  let isFirstRunShaping = false
  if (!channel && !fromQueuedNote && !isDelegationRun && !isDelegationWakeup) {
    const shapingState = getFirstRunShapingState(assistantId)
    if (shapingState === 'eligible') {
      if (accessMode !== 'readOnly') {
        ctx.directoryRepo.save(BOT_FIRST_RUN_SHAPING_KIND, assistantId, {
          state: 'completed',
          reason: 'explicit_edit_grant_first_round',
          updatedAt: now,
        })
      } else {
        isFirstRunShaping = true
        ctx.directoryRepo.save(BOT_FIRST_RUN_SHAPING_KIND, assistantId, {
          state: 'shaping',
          jobId,
          updatedAt: now,
        })
      }
    }
  }

  const dismissReceipts = ctx.conversationalSetup
    ? ctx.conversationalSetup.listReceiptsForConversation(convId).slice(-5)
    : []
  const shapingGuidance = isFirstRunShaping
    ? [
        '# 一次性首轮任务塑形指导（仅本轮生效）',
        '当前助手尚无角色指令，这是用户在个人单聊显式发送的第 1 条只读真实任务：',
        '1. 若缺少最关键的背景，可先发起至多 1 张紧凑的结构化收集卡（ask_structured_input）补齐；',
        '2. 请优先以严格只读模式完成一小块真实可核查的工作并交付可见结果；',
        `3. 交付结果后，顺带调用 propose_bot_setup 提交 1 张固化提案卡：严格限定为 1 项针对当前助手自身（assistantId: "${assistantId}"）的 update_assistant 操作，且仅允许填写角色指令（instruction）、称号（title）与推荐已发现技能（enableSkills），严禁放宽权限上限或预设工程目录。`,
      ].join('\n')
    : ''

  // On cold rebuild with existing turns, prefer confirmed handoff summary if present; for branched topics retain own rounds alongside branch context.
  const hasBranchHistory = Array.isArray(conv.branchHistory) && conv.branchHistory.length > 0
  const priorTurns = sessionResumed
    ? []
    : (handoffSummaryBlock && !hasBranchHistory)
      ? []
      : input.expert ? [] : resolvePriorTurns(ctx, convId, input.matterId)

  const composedBase = composeBotPrompt({
    prompt: trimmedPrompt || '请使用本轮选中的技能处理当前会话中的任务。',
    assistantName,
    profileInstruction: turnContext.profileInstruction,
    assistantInstruction: turnContext.assistantInstruction,
    channelInstruction: turnContext.channelInstruction,
    channelPurpose: turnContext.channelPurpose,
    memberDuty: turnContext.memberDuty,
    memories: turnContext.residentMemories,
    dynamicMemories: turnContext.dynamicMemories,
    projectFacts: turnContext.residentProjectFacts,
    dynamicProjectFacts: turnContext.dynamicProjectFacts,
    repoFactsBlock: turnContext.repoFactsBlock,
    recentWorkBrief: recentWorkResult.text,
    handoffSummaryBlock,
    deltaBlock: deltaResult.text,
    skillIndex: turnContext.enabledSkills.map(s => ({
      id: s.id,
      name: s.name,
      description: s.description,
      source: s.source,
    })),
    resumedTurn: sessionResumed,
    checkout: checkoutSnapshot,
    edit,
    homeWorkspace: useHome,
    accessMode,
    folderScope,
    referenceText: fromQueuedNote ? null : resolveReferenceExcerpt(ctx, convId, rawDraft),
    expectedDelivery,
    priorTurns,
    guiGuidance: turnContext.builtinGuiGuidance || null,
  })
  const receiptSection = dismissReceipts.length
    ? `# 配置提案历史只读回执\n${dismissReceipts.map(r => `- ${r.text}`).join('\n')}`
    : ''
  const assistantReferences = recordedReferences.filter(ref => ref.kind === 'assistant')
  const referenceSection = assistantReferences.length
    ? fenceReferenceBlock(
        'BOT_ASSISTANT_REFERENCES',
        '用户关联了以下助手作为本轮任务的引用对象。由当前助手处理并回复，关联本身不派发任务，也不授权读取对方的会话或记忆。',
        assistantReferences.map(ref => `- ${ref.name}（${ref.id}）`).join('\n'),
      )
    : ''
  const skillSections = turnContext.selectedSkills.map(skill => fenceReferenceBlock(
    'BOT_SELECTED_SKILL',
    `用户明确选用了技能「${skill.name}」（${skill.source}）。请在本轮按任务和已有权限使用以下正文。`,
    skill.content,
  ))
  const homePrompt = useHome
    ? [
        '本轮使用个人 Home 工作区。通过 home_workspace 按任务选择成员（除 spec_list / spec_request 外，均须传 project 参数为当前 Home 地图中的成员标识，例如 home）。先 select 并阅读目标仓 AGENTS.md 和适用技能，再编辑或运行命令。',
        '用户询问未关闭 Spec 时调用 spec_list，分页覆盖所需清单，按需用 spec_request 读取当前答复。需要时附上工具返回的工作台规格链接。不要用 Markdown 状态代替工作台数据。',
        '遇到多个工作树或已移除成员，home_workspace 会在当前轮次获取用户选择。用户取消时继续独立部分。',
        '运行测试时使用目标仓脚本，返回实际命令和退出码。授权以每个工具返回的有效能力为准。',
        ...homeMaps.map(map => map.name + ' · ' + map.members.map(member => member.key + '（' + member.description + '）').join('、')),
      ].join('\n')
    : ''
  const delegationSummarySection = !isDelegationRun
    ? (ctx.getDelegation()?.getActiveSummaryForPrompt(convId, input.matterId) ?? '')
    : ''
  const toolLimits = registry.get(host)?.ordinaryOnly
    ? '仅可使用当前轮列出的 mcp__yss__ 工具。禁止使用原生工具、通用搜索与转调、命令执行、设备操控及跨 Bot 委派。对用户要求但无法执行的测试、截图等明确说明未执行及原因。'
    : ''
  const fullPrompt = [toolLimits, shapingGuidance, receiptSection, composedBase, homePrompt, delegationSummarySection, referenceSection, ...skillSections]
    .filter(Boolean).join('\n\n')

  return {
    dshSessionsDir,
    piSessionsDir,
    priorDshSessionId,
    priorPiSessionFile,
    sessionResumed,
    sessionRec,
    isFirstRunShaping,
    fullPrompt,
  }
}
