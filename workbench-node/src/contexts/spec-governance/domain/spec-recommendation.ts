export interface RecommendationItem {
  priority: number
  action: string
  reason: string
  stage?: string | null
  projectId?: string | null
  questionIds?: string[]
}

export interface SpecRecommendationInput {
  spec: {
    id: string
    projectId: string
    title: string
    sourcePath: string
    active: boolean
    stage: string
    status: string
    nextAction: string
    blocker: string
  }
  project: {
    id: string
    name: string
    rootPath: string
    active: boolean
  }
  sourceHealth: string
  sourceMessage: string | null
  content: {
    status: string
    scope: string
    canConfirm: boolean
    blockers: string[]
    metadataError: string | null
    artifactDigest: string | null
    canDecide?: boolean
    needsReconfirmation: boolean
    hasUnadoptedChanges?: boolean
    adopted?: { scope: string; artifactDigest: string }
    materialChanges: Array<{ kind: string; reason?: string }>
    questions: Array<{
      state: string
      conflict?: boolean
      tampered?: boolean
      question: { id: string; title: string; blocking: boolean; kind: string }
    }>
    ledger: {
      pendingFlushCount: number
      anomalies: Array<{ path?: string; reason?: string; kind?: string }>
      renameAmbiguous: boolean
      renameAmbiguityReason?: string | null
      frozenLegacyConfirmed?: boolean
    }
  }
  effective: {
    status: string
    primaryStage: string
    activeStages: string[]
    source: 'team' | 'archive' | null
    validity: string | null
    attention: string[]
    goalState: 'present' | 'missing' | 'unverified'
    verificationReason?: string
    roundId?: string
    toSign?: string[]
    tasks?: Array<{ kind: 'decision' | 'adopt' | 'review' | 'blocked' | 'close', id: string, title: string, source?: string, item?: string }>
    pending?: number
    goalVersion?: string | null
    goalSpecDigest?: string | null
    nextAction?: string
    blocker?: string
  }
  personalStages: Array<{
    stage: string
    progress: string
    note: string
    updatedAt?: string | null
  }>
}

export interface SpecRecommendationResult {
  specId: string
  projectId: string
  title: string
  sourcePath: string
  active: boolean
  sourceHealth: string
  sourceMessage: string | null
  contentStatus: string
  metadataError: string | null
  blockers: string[]
  artifactDigest: string | null
  hasUnadoptedChanges: boolean
  adopted: { scope: string; artifactDigest: string } | null
  goalSpecDigest: string | null
  goalVersion: string | null
  goalState: 'present' | 'missing' | 'unverified'
  observedStatus: string
  recommendedAction: string
  recommendedStatus: string | null
  recommendedStage: string | null
  priorityRule: number
  validity: string
  attention: string[]
  effective: SpecRecommendationInput['effective']
  personal: {
    stage: string
    status: string
    nextAction: string
    blocker: string
    stages: SpecRecommendationInput['personalStages']
  }
  recommendationItems: RecommendationItem[]
}

/**
 * Pure deterministic priority 1-7 recommendation engine (FR-01).
 * Never conflates automatic recommendation with automatic user confirmation.
 */
export function recommendSpecStatus(input: SpecRecommendationInput): SpecRecommendationResult {
  const { spec, project, sourceHealth, sourceMessage, content, effective, personalStages } = input
  const items: RecommendationItem[] = []
  const attention = new Set<string>(effective.attention)

  if (content.needsReconfirmation || content.materialChanges.some(c => c.kind === 'historyUnavailable' || c.kind === 'dependencyReview')) {
    attention.add('needsReview')
  }
  if (content.ledger.anomalies.length > 0 || content.ledger.renameAmbiguous ||
      content.questions.some(q => q.conflict || q.tampered)) {
    attention.add('needsReview')
  }
  if (effective.goalState === 'unverified') {
    attention.add('unverified')
  }

  // Priority 1: Inactive registration / unreadable source / metadata error
  if (!project.active || !spec.active) {
    items.push({
      priority: 1,
      action: 'restoreRegistration',
      reason: !project.active ? '所属工程已停用，请先恢复工程登记后再推进。' : '当前规格已停用，请先恢复规格登记后再推进。',
      projectId: project.id,
    })
  }
  if (sourceHealth !== 'available') {
    items.push({
      priority: 1,
      action: 'checkSource',
      reason: sourceMessage || '规格来源文件缺失或不可读，请先核实文件路径与权限。',
      stage: 'spec',
      projectId: project.id,
    })
  }
  if (content.metadataError) {
    items.push({
      priority: 1,
      action: 'reviewContent',
      reason: content.metadataError,
      stage: 'spec',
      projectId: project.id,
    })
  }

  // Priority 2: Ledger tampering / rename ambiguity / concurrent question conflict
  const tamperedQuestions = content.questions.filter(q => q.tampered).map(q => q.question.id)
  if (content.ledger.anomalies.length > 0 || tamperedQuestions.length > 0) {
    items.push({
      priority: 2,
      action: 'reviewEvidence',
      reason: '仓库账本存在损坏或同标识篡改隔离记录，请先人工核查后再继续。',
      stage: 'spec',
      projectId: project.id,
      ...(tamperedQuestions.length ? { questionIds: tamperedQuestions } : {}),
    })
  }
  if (content.ledger.renameAmbiguous) {
    items.push({
      priority: 2,
      action: 'reviewEvidence',
      reason: content.ledger.renameAmbiguityReason || '主规格存在改名归属歧义，请先人工核对历史来源。',
      stage: 'spec',
      projectId: project.id,
    })
  }
  const conflictQuestions = content.questions.filter(q => content.canDecide !== false && q.conflict).map(q => q.question.id)
  if (conflictQuestions.length > 0) {
    items.push({
      priority: 2,
      action: 'reviewEvidence',
      reason: `问题存在离线并发冲突（${conflictQuestions.join('、')}），请先由有权用户人工裁决。`,
      stage: 'spec',
      projectId: project.id,
      questionIds: conflictQuestions,
    })
  }

  // Priority 3: Blocking open/overdue/unverified questions or pending writeback
  const writebackQuestions = content.questions.filter(q => q.state === 'pendingWriteback').map(q => q.question.id)
  if (writebackQuestions.length > 0) {
    items.push({
      priority: 5,
      action: 'reviewContent',
      reason: `已有答复（${writebackQuestions.join('、')}）。由 Agent 在授权范围内回写正文并核对 appliedDecisionId，无需再次答复。`,
      stage: 'spec',
      projectId: project.id,
      questionIds: writebackQuestions,
    })
  }
  const blockingQuestions = content.questions
    .filter(q => content.canDecide !== false && !q.conflict && !q.tampered &&
      ((q.question.kind === 'decision' && (q.state === 'open' || q.state === 'needsReview')) ||
        q.state === 'overdue' || q.state === 'responseUnverified') &&
      !effective.tasks?.some(task => task.id === q.question.id || task.source?.split(/[^A-Za-z0-9_.-]+/).includes(q.question.id)))
    .map(q => q.question.id)
  if (blockingQuestions.length > 0) {
    items.push({
      priority: 3,
      action: 'reviewContent',
      reason: `存在待决定或待复核问题（${blockingQuestions.join('、')}），请先由业务方答复或明确排除受影响范围。`,
      stage: 'spec',
      projectId: project.id,
      questionIds: blockingQuestions,
    })
  }

  // Only the initial, explicit review request is actionable. File drift does not request a new adoption.
  if (content.canDecide !== false && content.canConfirm && !content.hasUnadoptedChanges &&
      !effective.source && effective.goalState === 'missing' && !blockingQuestions.length && !writebackQuestions.length) {
    items.push({
      priority: 4, action: 'awaitingUserConfirm', reason: '规格待首次采用，请核对已明确的范围、验收与适用材料。',
      stage: 'spec', projectId: project.id,
    })
  }

  // Priority 5: Ledger pending flush
  if (content.ledger.pendingFlushCount > 0) {
    items.push({
      priority: 5,
      action: 'retryLedgerFlush',
      reason: `存在 ${content.ledger.pendingFlushCount} 条尚未写入仓库 .yss/spec-ledger/ 的账本事件，提交 Git 前请先重试落盘。`,
      stage: 'spec',
      projectId: project.id,
    })
  }

  // Priority 6: Active Team Round
  if (effective.source === 'team') {
    if (effective.status === 'canceled') {
      items.push({ priority: 6, action: 'canceled', reason: '团队原轮已取消，仅保留历史记录。', projectId: project.id })
    } else if (effective.validity === 'unverified' || effective.attention.includes('unverified')) {
      items.push({ priority: 6, action: 'reviewEvidence', reason: '当前为离线记录，请先核实团队授权和有效进度。', projectId: project.id })
    } else if (effective.tasks?.length || effective.toSign?.length) {
      for (const task of effective.tasks ?? []) {
        const actions = { decision: 'reviewContent', adopt: 'reviewContent', close: 'reviewEvidence',
          review: 'reviewEvidence', blocked: 'resolveBlocker' } as const
        items.push({
          priority: 3, action: actions[task.kind], reason: [task.title, task.source].filter(Boolean).join(' · '),
          stage: task.kind === 'close' ? 'delivery' : task.kind === 'review' ? 'verification' : effective.primaryStage,
          projectId: project.id,
        })
      }
      if (effective.toSign?.length) items.push({
        priority: 3, action: 'awaitingSignoff', reason: '在工作台逐项签收 ' + effective.toSign.join('、'),
        stage: 'verification', projectId: project.id,
      })
    } else if (effective.status === 'blocked' || effective.attention.includes('needsReview')) {
      items.push({
        priority: 6,
        action: 'resolveBlocker',
        reason: effective.blocker || '团队进度待核对，由有权办理者处理。',
        stage: effective.primaryStage !== 'unmarked' ? effective.primaryStage : null,
        projectId: project.id,
      })
    } else if (effective.status === 'done') {
      items.push({
        priority: 6,
        action: 'complete',
        reason: '当前团队执行轮次已结案完成。',
        stage: effective.primaryStage !== 'unmarked' ? effective.primaryStage : 'delivery',
        projectId: project.id,
      })
    } else {
      items.push({
        priority: 6,
        action: 'continue',
        reason: effective.nextAction || '团队轮次进行中，请按当前权限和归属核对下一步。',
        stage: effective.primaryStage !== 'unmarked' ? effective.primaryStage : 'implementation',
        projectId: project.id,
      })
    }
  } else if (effective.source === 'archive') {
    // Priority 7a: Local historical read-only archive
    if (effective.status === 'done') {
      items.push({
        priority: 7,
        action: 'complete',
        reason: '本地历史归档已验收完成（沿用历史完成态）；如需新迭代可开启团队轮次或记录个人新阶段。',
        stage: effective.primaryStage !== 'unmarked' ? effective.primaryStage : 'delivery',
        projectId: project.id,
      })
    } else if (effective.status === 'blocked') {
      items.push({
        priority: 7,
        action: 'resolveBlocker',
        reason: effective.blocker || '本地历史归档处于阻塞态，请核对阻塞原因。',
        stage: effective.primaryStage !== 'unmarked' ? effective.primaryStage : null,
        projectId: project.id,
      })
    } else if (effective.status === 'canceled') {
      items.push({
        priority: 7,
        action: 'startPersonalProgress',
        reason: '本地历史归档已取消，如需继续推进请记录新的个人阶段或开启团队轮次。',
        stage: content.status === 'confirmed' ? 'implementation' : 'spec',
        projectId: project.id,
      })
    } else {
      items.push({
        priority: 7,
        action: 'continue',
        reason: effective.nextAction || '存在本地历史归档进展，可继续核对并推进当前阶段。',
        stage: effective.primaryStage !== 'unmarked' ? effective.primaryStage : 'implementation',
        projectId: project.id,
      })
    }
  } else if (effective.goalState === 'unverified') {
    items.push({
      priority: 7,
      action: 'reviewEvidence',
      reason: effective.verificationReason || '有效进度待核实，请先检查来源或团队服务连通性。',
      projectId: project.id,
    })
  } else {
    // Priority 7b: Single-machine personal stage progress
    const blockedStage = personalStages.find(row => row.progress === 'blocked')
    const doingStage = personalStages.find(row => row.progress === 'doing')
    if (spec.status === 'done') {
      items.push({
        priority: 7,
        action: 'complete',
        reason: '本机个人状态已标记为完成。',
        stage: spec.stage !== 'unmarked' ? spec.stage : 'delivery',
        projectId: project.id,
      })
    } else if (spec.status === 'canceled') {
      items.push({ priority: 7, action: 'canceled', reason: '个人记录已取消，不自动恢复执行。', projectId: project.id })
    } else if (spec.status === 'blocked' || blockedStage) {
      items.push({
        priority: 7,
        action: 'resolveBlocker',
        reason: spec.blocker || blockedStage?.note || '本机个人阶段处于阻塞态，请先解除阻塞。',
        stage: blockedStage?.stage ?? (spec.stage !== 'unmarked' ? spec.stage : null),
        projectId: project.id,
      })
    } else if (spec.status === 'doing' || spec.status === 'todo' || doingStage) {
      items.push({
        priority: 7,
        action: 'continue',
        reason: spec.nextAction || '本机个人阶段进行中，可按实际成果继续推进并同步阶段状态。',
        stage: doingStage?.stage ?? (spec.stage !== 'unmarked' ? spec.stage : (content.status === 'confirmed' ? 'implementation' : 'spec')),
        projectId: project.id,
      })
    } else {
      items.push({
        priority: 7,
        action: 'startPersonalProgress',
        reason: content.hasUnadoptedChanges
          ? '保留原采用范围。新稿尚未纳入，只有明确要求改变本轮时才核对差异。'
          : content.status === 'confirmed'
          ? '规格已确认且尚未开启团队轮次，可在完成阶段工作后记录个人阶段进展或接入团队轮次。'
          : content.adopted ? '已有采用范围，请核对适用条款及实际进度。'
          : content.status === 'ready' ? '内容就绪，请核对实际决定范围。'
          : '尚未核实完整内容和个人进度，请核对具体缺项。',
        stage: content.status === 'confirmed' ? 'implementation' : 'spec',
        projectId: project.id,
      })
    }
  }

  items.sort((a, b) => a.priority - b.priority)
  const primary = items[0]!
  const observedStatus = effective.status === 'unmarked' && effective.goalState === 'missing' ? spec.status : effective.status
  let recommendedStatus: string | null = null
  if (primary.action === 'complete') recommendedStatus = 'done'
  else if (primary.action === 'resolveBlocker') recommendedStatus = 'blocked'
  else if (primary.action === 'continue' || primary.action === 'startPersonalProgress') recommendedStatus =
    effective.source === 'team' || observedStatus === 'doing' ? 'doing' : observedStatus === 'todo' ? 'todo' : null
  else if (primary.action === 'awaitingUserConfirm') recommendedStatus = null

  const validity = effective.validity ?? (effective.goalState === 'unverified' ? 'unverified' : (attention.has('needsReview') ? 'needsReview' : 'current'))

  return {
    specId: spec.id,
    projectId: project.id,
    title: spec.title,
    sourcePath: spec.sourcePath,
    active: Boolean(project.active && spec.active),
    sourceHealth,
    sourceMessage,
    contentStatus: content.status,
    metadataError: content.metadataError,
    blockers: content.blockers,
    artifactDigest: content.artifactDigest,
    hasUnadoptedChanges: content.canDecide !== false && !!content.hasUnadoptedChanges,
    adopted: content.adopted ?? null,
    goalSpecDigest: effective.goalSpecDigest ?? null,
    goalVersion: effective.goalVersion ?? null,
    goalState: effective.goalState,
    observedStatus,
    recommendedAction: primary.action,
    recommendedStatus,
    recommendedStage: primary.stage ?? null,
    priorityRule: primary.priority,
    validity,
    attention: [...attention],
    effective,
    personal: {
      stage: spec.stage,
      status: spec.status,
      nextAction: spec.nextAction,
      blocker: spec.blocker,
      stages: personalStages,
    },
    recommendationItems: items,
  }
}
