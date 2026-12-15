<script setup lang="ts">
import MarkdownReading from '@/components/MarkdownReading.vue'
import { computed, shallowRef, useId, useTemplateRef, watch } from 'vue'
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronRight,
  Circle,
  Clock,
  Flag,
  ShieldAlert,
  Sparkles,
  Target,
  XCircle,
} from '@lucide/vue'
import { useWorkbenchFeedback, vWorkbenchArrival } from '@/hooks/useWorkbenchMotion'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import { useWorkbench } from '@/hooks/useWorkbench'
import {
  platformNames,
  roundLabels,
  roundStageLabel,
  roundStepLabel,
  type RemoteRound,
  type RoundOutcome,
  type RoundScope,
} from '@/services/workbench-issue-lifecycle'
import {
  dateLabel,
  lifecycleStages,
  progressLabels,
  sourceLabels,
  stageState,
  stages,
  statuses,
  targetLabel,
  validityLabels,
  type ProgressSummary,
  type SpecView,
  type Stage,
  type StageSummary,
} from '@/services/workbench'
import {
  STAGE_GUIDE_META,
  buildReferencePipelineNodes,
  buildStageReferenceClues,
  type LifecyclePipelineNode,
  type PipelineNodeTone,
  type ReferenceClue,
} from './lifecycle-stage-meta'
import LifecycleHeroCard, { type HeroMetaItem, type HeroTone } from './LifecycleHeroCard.vue'
import LifecyclePipeline from './LifecyclePipeline.vue'
import LifecycleHelpDialog from './LifecycleHelpDialog.vue'
import ProgressEvidence from './ProgressEvidence.vue'
import ParticipantProgressList from './ParticipantProgressList.vue'
import ProgressConfirmation from './ProgressConfirmation.vue'
import LifecycleProgressHistory from './LifecycleProgressHistory.vue'
import LifecycleRunActivities from './LifecycleRunActivities.vue'

const { reveal } = useWorkbenchFeedback()
const props = defineProps<{
  specId: string
  active: boolean
  projectId: string
  specDigest: string | null
  registrationActive: boolean
  sourceUsable: boolean
  remoteCanWrite?: boolean
  remoteOutcome?: RoundOutcome | null
  sharedRound?: { summary: RemoteRound; scope: RoundScope | null; outcome: RoundOutcome | null } | null
  progress?: ProgressSummary
  spec?: SpecView
  knownFrIds?: string[]
  knownAcIds?: string[]
  waitingForSharedGoal?: boolean
  initialStage?: Stage
  stageFocus?: { stage: Stage }
  confirmLeave: (dirty: boolean) => boolean | Promise<boolean>
}>()
const emit = defineEmits<{
  dirty: [value: boolean]
  saved: []
  select: [stage: Stage]
  clear: []
  focused: []
  confirmContent: []
  navigateTab: [target: 'overview' | 'clauses' | 'content' | 'resources' | 'delivery']
}>()

const { snapshot } = useWorkbench()
const id = useId()
const chosenStage = shallowRef<Stage>()
const stageHeading = useTemplateRef<HTMLElement>('stage-heading')
const goalStatus = useTemplateRef<HTMLElement>('goal-status')
const hasGoal = computed(() => Boolean(props.progress?.goal && props.progress?.goalVersion))

const specStageRecords = computed(() =>
  (snapshot.value?.stageRecords ?? []).filter((record) => record.specId === props.specId),
)

const openQuestions = computed(() =>
  (props.spec?.content.questions ?? []).filter((q) =>
    q.question.kind === 'decision' && ['open', 'overdue', 'needsReview', 'responseUnverified'].includes(q.state),
  ),
)
const blockingQuestions = computed(() => openQuestions.value.filter((q) => q.question.blocking))
const specConfirmed = computed(() =>
  !!props.spec?.content.adoptedScope || (props.spec?.content.status === 'confirmed' && !props.spec?.content.needsReconfirmation),
)

const defaultReferenceStage = computed<Exclude<Stage, 'unmarked'>>(() => {
  if (blockingQuestions.value.length > 0) return 'analysis'
  if (!specConfirmed.value) return 'spec'
  return 'handoff'
})

const selectedStage = computed<Exclude<Stage, 'unmarked'>>(() => {
  const candidate =
    chosenStage.value ??
    (props.initialStage === 'unmarked' ? undefined : props.initialStage) ??
    (hasGoal.value ? props.progress?.primaryStage : defaultReferenceStage.value) ??
    'spec'
  return candidate === 'unmarked' ? 'spec' : candidate
})

const selected = computed(() =>
  props.progress?.stages?.find((stage) => stage.stage === selectedStage.value),
)

const sharedStages = computed(() =>
  new Map(props.remoteOutcome?.stages.map((stage) => [stage.stage, stage])),
)

function displayedStage(stage: StageSummary) {
  const shared = sharedStages.value.get(stage.stage)
  return shared && props.remoteOutcome
    ? roundStageLabel(shared, props.remoteOutcome.rejected)
    : stageState(stage, props.progress?.autoConfirmableStages)
}

function stageTone(stage: StageSummary): PipelineNodeTone {
  const shared = sharedStages.value.get(stage.stage)
  const progressValue = shared?.progress ?? stage.progress
  const validity = shared?.validity ?? stage.validity
  const verified = shared?.verified ?? (!stage.confirmationRequired || stage.confirmation?.decision === 'confirm')
  const rejected = Boolean(
    props.remoteOutcome?.rejected.includes(stage.stage) ||
    stage.confirmation?.decision === 'reject',
  )

  if (stage.applicable === false && !(stage.stage === 'delivery' && stage.confirmationRequired)) {
    return 'skipped'
  }
  if (rejected || progressValue === 'blocked' || (stage.conflicts?.length ?? 0) > 0) {
    return 'blocked'
  }
  if (validity === 'needsReview') {
    return 'attention'
  }
  if (progressValue === 'done' || progressValue === 'skipped') {
    if (validity === 'current' && verified) return 'done'
    return 'attention'
  }
  if (progressValue === 'doing') {
    return validity === 'current' ? 'doing' : 'attention'
  }
  if (validity === 'unverified' || validity === 'needsSync') {
    return 'pending'
  }
  return 'pending'
}

const pipelineNodes = computed<LifecyclePipelineNode[]>(() => {
  if (!hasGoal.value || !props.progress?.stages?.length) {
    return buildReferencePipelineNodes(props.spec, specStageRecords.value, props.knownAcIds?.length)
  }
  const byStage = new Map(props.progress.stages.map((entry) => [entry.stage, entry]))
  return lifecycleStages.map((stageKey) => {
    const entry = byStage.get(stageKey)
    if (!entry) {
      return {
        stage: stageKey,
        label: stages[stageKey],
        stateLabel: '待核实',
        tone: 'pending' as const,
      }
    }
    const label =
      entry.stage === 'delivery' && !entry.applicable && entry.confirmationRequired
        ? '目标结果核实'
        : stages[entry.stage]
    const participantCount = entry.participants?.length ?? 0
    const doneParticipants = entry.participants?.filter((p) => p.progress === 'done' && p.validity === 'current').length ?? 0
    const badge = participantCount > 1 ? `${doneParticipants}/${participantCount} 仓` : undefined
    return {
      stage: entry.stage,
      label,
      stateLabel: displayedStage(entry),
      tone: stageTone(entry),
      applicable: entry.applicable,
      badge,
      hint: entry.blocker || entry.summary || STAGE_GUIDE_META[entry.stage as Exclude<Stage, 'unmarked'>]?.shortGoal,
    }
  })
})

const completion = computed(() => {
  const count = props.remoteOutcome?.completion ?? props.progress?.completion
  return count && count.total > 0 ? count : null
})

const completionPercent = computed(() =>
  completion.value ? Math.round((completion.value.completed / completion.value.total) * 100) : null,
)

const acceptance = computed(() => props.progress?.acceptance ?? null)
const acceptancePercent = computed(() => {
  if (!acceptance.value || acceptance.value.total == null || acceptance.value.total <= 0) return null
  return Math.round((acceptance.value.passed / acceptance.value.total) * 100)
})
const acceptanceIssues = computed(() =>
  acceptance.value?.items?.filter((item) => item.status !== 'passed') ?? [],
)
const acceptancePassed = computed(() =>
  acceptance.value?.items?.filter((item) => item.status === 'passed') ?? [],
)
const acceptanceResultText: Record<string, string> = {
  passed: '通过',
  failed: '失败',
  missing: '缺依据',
  pendingSignoff: '待业务方签收',
  rejected: '已人工退回',
  pendingReview: '条件变化待复核',
}
const pendingSignoffCount = computed(() =>
  acceptanceIssues.value.filter((item) => item.status === 'pendingSignoff').length,
)

const reviewText: Record<string, string> = {
  pending: '等待定向审查',
  clear: '审查已核实',
  needsAttribution: '归因待核对',
  regression: '本次回归待修复',
  unrelated: '与本轮无关',
}

const blockedStage = computed(() =>
  props.progress?.stages?.find((stage) =>
    stage.applicable && (stage.progress === 'blocked' || Boolean(stage.blocker) || stage.confirmation?.decision === 'reject'),
  ),
)

const reviewStage = computed(() =>
  props.progress?.stages?.find((stage) =>
    stage.applicable && (stage.validity === 'needsReview' || (stage.confirmationRequired && !stage.confirmation && stage.progress === 'done')),
  ),
)

interface HeroAction {
  label: string
  run: () => void
}

const heroState = computed<{
  tone: HeroTone
  badge: string
  title: string
  description: string
  meta: HeroMetaItem[]
  primary?: HeroAction
}>(() => {
  const progress = props.progress
  const remote = props.sharedRound?.summary ?? progress?.remoteIssue
  const meta: HeroMetaItem[] = []
  if (progress?.goalVersion) {
    meta.push({ label: '目标版本', value: progress.goalVersion.slice(0, 10), mono: true })
  }
  if (remote) {
    meta.push({
      label: '远程工单',
      value: `${platformNames[remote.issue.platform]} #${remote.issue.number}${remote.state ? ' · ' + roundLabels[remote.state] : ''}`,
    })
  }
  const verifiedAt = props.remoteOutcome?.verifiedAt || progress?.lastVerifiedAt
  meta.push({
    label: '最近核实',
    value: verifiedAt ? dateLabel(verifiedAt) : '尚未核实',
  })

  if (props.spec?.content.adoptedScope?.unavailable.length) {
    return {
      tone: 'warning', badge: '材料待核实',
      title: '部分已采用的条款缺少原材料',
      description: props.spec.content.adoptedScope.unavailable.join('、'), meta,
      primary: { label: '查看已采用范围', run: () => emit('navigateTab', 'clauses') },
    }
  }
  if (!props.sourceUsable && !props.spec?.content.adoptedScope) {
    return {
      tone: 'warning',
      badge: '来源异常',
      title: '主规格来源暂不可用，请先修复来源后再推进生命周期',
      description: '请检查主规格正文和元数据。历史凭据保留原有记录。',
      meta,
      primary: { label: '查看规格来源', run: () => emit('navigateTab', 'overview') },
    }
  }

  if (props.waitingForSharedGoal && !progress?.goalVersion) {
    return {
      tone: 'info',
      badge: '同步等待中',
      title: '正在等待拉取共享交付目标',
      description: '尚未读取到远端记录。可查看历史凭据并核对当前团队权限。',
      meta,
    }
  }

  if (progress?.status === 'canceled') {
    return {
      tone: 'neutral',
      badge: '已取消',
      title: '本轮交付目标已取消',
      description: progress.cancellation?.reason
        ? `取消原因：${progress.cancellation.reason}。原有记录保留在下方时间轴。`
        : '本轮已终止并归档，可查阅历史凭据。',
      meta,
    }
  }

  if (progress?.status === 'done') {
    return {
      tone: 'success',
      badge: '已完成',
      title: '本轮交付目标已核实完成',
      description: progress.lastDelivery
        ? `已于 ${dateLabel(progress.lastDelivery.recordedAt)} 完成${progress.lastDelivery.origin === 'automatic' ? '自动核实' : '验收结案'}。后续如有新变更或二期迭代，可开启独立新一轮。`
        : '本轮范围内适用阶段与验收条件均已满足。如需继续演进，可开启独立新一轮。',
      meta,
    }
  }

  if (!hasGoal.value) {
    if (blockingQuestions.value.length) {
      return {
        tone: 'warning', badge: '待决定',
        title: `还有 ${blockingQuestions.value.length} 项影响交接的问题`,
        description: '核对问题和已有答复，其他范围可继续推进。', meta,
        primary: { label: '查看业务问题', run: () => emit('confirmContent') },
      }
    }
    const adopted = specConfirmed.value || !!props.spec?.content.confirmedVersion
    return {
      tone: 'info', badge: props.spec?.content.adoptedScope ? '已部分采用' : adopted ? '已有采用版' : '探索中',
      title: adopted ? '按已采用范围查看规则与验收条件' : '可以继续完善规格和验收条件',
      description: '下方按阶段展示已有材料和个人备忘。团队启动新轮后，进度以团队受理的报告和验收结果为准。',
      meta,
      primary: { label: '查看规则与验收', run: () => emit('navigateTab', 'clauses') },
    }
  }

  // Has active goal
  if (progress?.blocker || blockedStage.value || (progress?.conflicts?.length ?? 0) > 0) {
    const targetStage = blockedStage.value?.stage ?? progress?.primaryStage ?? 'implementation'
    return {
      tone: 'danger',
      badge: '存在受阻',
      title: `${stages[targetStage]}阶段受阻，需要处理卡点后继续推进`,
      description: progress?.blocker || blockedStage.value?.blocker || progress?.conflicts?.[0] || '检测到阶段阻塞或证据冲突，请定位对应阶段核查详情。',
      meta,
      primary: { label: `查看${stages[targetStage]}阻塞`, run: () => select(targetStage) },
    }
  }

  if (progress?.materialReview) {
    return {
      tone: 'warning',
      badge: '材料待复核',
      title: '主规格或关联材料已变化，请先核对后再采信本轮确认',
      description: '工作台检测到磁盘材料与本轮采用版本存在差异。核对新版本后可选择采用新版或维持原采用版本。',
      meta,
      primary: { label: '去核对材料变更', run: () => emit('confirmContent') },
    }
  }

  if (pendingSignoffCount.value > 0) {
    return {
      tone: 'warning',
      badge: '待业务签收',
      title: `验证阶段有 ${pendingSignoffCount.value} 项必验条款已取得实测，等待业务方签收`,
      description: '可在「验证」阶段查看历史实测和签收记录。',
      meta,
      primary: { label: '查看验证记录', run: () => select('verification') },
    }
  }

  if (reviewStage.value) {
    const st = reviewStage.value.stage
    return {
      tone: 'warning',
      badge: '待核实 / 待确认',
      title: `${stages[st]}阶段等待核实或确认`,
      description: reviewStage.value.nextAction || reviewStage.value.summary || '该阶段已完成前置工作或需要复核最新凭据，点击定位处理。',
      meta,
      primary: { label: `前往${stages[st]}核对`, run: () => select(st) },
    }
  }

  const primaryStage = progress?.primaryStage && progress.primaryStage !== 'unmarked' ? progress.primaryStage : 'implementation'
  return {
    tone: 'active',
    badge: progress ? statuses[progress.status] : '进行中',
    title: `当前处于「${stages[primaryStage]}」阶段${completion.value ? ` · 已完成 ${completion.value.completed}/${completion.value.total} 个适用阶段` : ''}`,
    description: progress?.nextAction
      ? `建议下一步：${progress.nextAction}`
      : progress?.summary || STAGE_GUIDE_META[primaryStage as Exclude<Stage, 'unmarked'>]?.shortGoal || '按阶段上报实际开发、测试或验收凭据，工作台将自动核实整体进度。',
    meta,
    primary: { label: `查看${stages[primaryStage]}详情`, run: () => select(primaryStage) },
  }
})

const selectedGuideMeta = computed(() => STAGE_GUIDE_META[selectedStage.value])

const selectedReferenceClues = computed<ReferenceClue[]>(() =>
  buildStageReferenceClues(
    selectedStage.value,
    props.spec,
    props.knownFrIds?.length ?? 0,
    props.knownAcIds?.length ?? 0,
  ),
)

const stagePlannedSteps = computed(() => {
  const remoteSteps = props.sharedRound?.scope?.plan?.steps ?? []
  const goalSteps = props.progress?.goal?.steps ?? []
  const steps = remoteSteps.length ? remoteSteps : goalSteps
  return steps.filter((step) => step.stage === selectedStage.value)
})

const remoteStepFacts = computed(() =>
  new Map(props.sharedRound?.outcome?.steps?.map((step) => [step.id, step])),
)

const onboardingSteps = computed(() => {
  const step1Done = specConfirmed.value || !!props.spec?.content.confirmedVersion
  const step2Done = hasGoal.value
  return [
    {
      index: 1,
      title: '完成规格编写与待确认事项',
      done: step1Done,
      current: !step1Done,
      detail: step1Done
        ? props.spec?.content.adoptedScope ? '已部分采用，未纳入的条件可继续讨论。' : '已确认主规格。'
        : blockingQuestions.value.length
          ? `尚有 ${blockingQuestions.value.length} 项阻塞问题待答复。`
          : '在「待确认事项」核对范围并确认主规格。',
      actionLabel: step1Done ? '' : '前往待确认事项',
      run: () => emit('confirmContent'),
    },
    {
      index: 2,
      title: '核对团队目标与验收条件',
      done: step2Done,
      current: step1Done && !step2Done,
      detail: '明确交付范围、参与工程与必验 AC（交付终点可稍后补充）。',
      actionLabel: '查看规则与验收',
      run: () => emit('navigateTab', 'clauses'),
    },
    {
      index: 3,
      title: '追踪研发凭据、实测验收与结案',
      done: false,
      current: false,
      detail: '团队按步骤提交报告和实测凭据，体验部分由有权人逐项签收。',
      actionLabel: '',
      run: () => {},
    },
  ]
})

const focusGoalStatus = () => (props.active ? goalStatus.value : null)
watch(
  () => props.initialStage,
  () => { chosenStage.value = undefined },
)
watch(
  [() => props.stageFocus, () => props.active, selectedStage, stageHeading],
  ([target, active, stage, heading], _previous, onCleanup) => {
    if (!active || target?.stage !== stage || !heading) return
    const frame = requestAnimationFrame(() => {
      heading.focus({ preventScroll: true })
      if (heading.ownerDocument.activeElement !== heading) return
      heading.scrollIntoView({ block: 'start', behavior: 'instant' })
      reveal(heading)
      emit('focused')
    })
    onCleanup(() => cancelAnimationFrame(frame))
  },
  { flush: 'post' },
)

function select(stage: Stage) {
  chosenStage.value = stage
  emit('select', stage)
}

function handleClueAction(target: NonNullable<ReferenceClue['action']>['target']) {
  if (target === 'content') {
    emit('confirmContent')
    return
  }
  emit('navigateTab', target)
}

</script>

<template>
  <section class="lifecycle-board" aria-label="生命周期总览">
    <div ref="goal-status" tabindex="-1" class="sr-only">
      {{ heroState.title }}
    </div>

    <LifecycleHeroCard
      :tone="heroState.tone"
      :badge="heroState.badge"
      :title="heroState.title"
      :description="heroState.description"
      :meta="heroState.meta"
    >
      <template #utility>
        <LifecycleHelpDialog />
      </template>

      <template #actions>
        <Button
          v-if="heroState.primary"
          type="button"
          size="sm"
          @click="heroState.primary.run()"
        >
          {{ heroState.primary.label }}
          <ArrowRight :size="14" aria-hidden="true" />
        </Button>
      </template>
    </LifecycleHeroCard>

    <ul v-if="progress?.conflicts?.length" class="notice warning lifecycle-alert-list">
      <li v-for="conflict in progress.conflicts" :key="conflict">
        {{ conflict }}
      </li>
    </ul>

    <LifecyclePipeline
      :nodes="pipelineNodes"
      :selected-stage="initialStage"
      :completion="completion"
      @select="select"
      @clear="emit('clear')"
    />

    <div class="lifecycle-workspace">
      <!-- Left Main Column: Selected Stage Detail / Reference Guide -->
      <div class="workspace-main">
        <section
          v-if="hasGoal && selected && progress"
          :id="id + '-detail'"
          class="stage-card"
          data-glass-surface=""
          :aria-labelledby="id + '-selected'"
        >
          <header class="stage-card-header">
            <div class="stage-card-title-group">
              <div class="stage-title-line">
                <h3 :id="id + '-selected'" ref="stage-heading" tabindex="-1">
                  {{
                    selected.stage === 'delivery' &&
                    !selected.applicable &&
                    selected.confirmationRequired
                      ? '本次目标结果核实'
                      : stages[selected.stage]
                  }}
                </h3>
                <Badge
                  v-workbench-arrival="displayedStage(selected)"
                  variant="outline"
                  class="stage-state-pill"
                  :class="`tone-${stageTone(selected)}`"
                >
                  {{ displayedStage(selected) }}
                </Badge>
                <Badge v-if="selected.hasOverride" variant="outline" class="stage-override-pill">
                  人工更正
                </Badge>
              </div>
              <p class="stage-purpose">{{ selectedGuideMeta.shortGoal }}</p>
            </div>
          </header>

          <p v-if="sharedStages.has(selected.stage)" class="stage-source-banner">
            当前阶段状态以远程工单核对结果为准，下方同时展示本机实测证据。
          </p>

          <div v-if="selected.blocker" class="stage-callout is-danger">
            <AlertTriangle :size="15" class="callout-icon" aria-hidden="true" />
            <div>
              <strong>当前阻塞</strong>
              <MarkdownReading mode="disclosure" :source="selected.blocker" />
            </div>
          </div>

          <div v-if="selected.nextAction" class="stage-callout is-info">
            <ArrowRight :size="15" class="callout-icon" aria-hidden="true" />
            <div>
              <strong>建议下一步</strong>
              <MarkdownReading mode="disclosure" :source="selected.nextAction" />
            </div>
          </div>

          <div v-if="selected.overrideRecord" class="stage-callout is-warn">
            <ShieldAlert :size="15" class="callout-icon" aria-hidden="true" />
            <div>
              <strong>人工更正原因</strong>
              <MarkdownReading mode="disclosure" :source="selected.overrideRecord.reason" />
            </div>
          </div>

          <ul v-if="selected.conflicts?.length" class="notice warning lifecycle-alert-list">
            <li v-for="conflict in selected.conflicts" :key="conflict">
              {{ conflict }}
            </li>
          </ul>

          <div class="stage-summary-box">
            <p class="stage-summary-text">
              {{
                selected.applicable
                  ? selected.summary || '当前阶段没有已记录的摘要。'
                  : selected.stage === 'delivery' && selected.confirmationRequired
                    ? '执行范围 · ' + (selected.scopeReason || '交付阶段未纳入执行范围')
                    : selected.scopeReason || '本轮目标中未纳入此阶段'
              }}
            </p>
            <dl class="stage-meta-pills">
              <div v-if="selected.applicable !== false && selected.progress">
                <dt>阶段进度</dt>
                <dd>{{ progressLabels[selected.progress] }}</dd>
              </div>
              <div v-if="selected.applicable !== false && selected.validity">
                <dt>有效性</dt>
                <dd>{{ validityLabels[selected.validity] }}</dd>
              </div>
              <div v-if="selected.source">
                <dt>依据来源</dt>
                <dd>{{ sourceLabels[selected.source] }}</dd>
              </div>
              <div v-if="selected.lastVerifiedAt">
                <dt>最近核实</dt>
                <dd>{{ dateLabel(selected.lastVerifiedAt) }}</dd>
              </div>
            </dl>
          </div>

          <section v-if="stagePlannedSteps.length" class="stage-sub-section" aria-label="本阶段执行步骤">
            <h4 class="sub-heading">本阶段执行步骤（{{ stagePlannedSteps.length }}）</h4>
            <ol class="step-list">
              <li v-for="step in stagePlannedSteps" :key="step.id" class="step-item">
                <div class="step-item-head">
                  <strong>{{ step.title }}</strong>
                  <Badge variant="outline" class="text-[11px]">
                    {{ roundStepLabel(remoteStepFacts.get(step.id)) }}
                  </Badge>
                </div>
                <p v-if="step.projectId || step.acceptanceRefs?.length" class="step-item-meta">
                  <span v-if="step.projectId">工程 {{ step.projectId }}</span>
                  <span v-if="step.acceptanceRefs?.length">验收项 {{ step.acceptanceRefs.join('、') }}</span>
                </p>
                <p v-if="remoteStepFacts.get(step.id)?.blocker" class="text-xs text-destructive">
                  阻塞：{{ remoteStepFacts.get(step.id)?.blocker }}
                </p>
                <p v-if="remoteStepFacts.get(step.id)?.nextAction" class="text-xs text-muted-foreground">
                  下一步：{{ remoteStepFacts.get(step.id)?.nextAction }}
                </p>
              </li>
            </ol>
          </section>

          <LifecycleRunActivities
            v-if="active && selected.applicable && progress.goalVersion && progress.goal"
            :key="specId + ':' + progress.goalVersion + ':' + progress.goal.specDigest"
            :spec-id="specId"
            :stage="selected.stage"
            :goal-version="progress.goalVersion"
            :spec-digest="progress.goal.specDigest"
          />

          <ProgressEvidence
            :evidence="selected.evidence ?? []"
            :versions="selected.versions ?? []"
            :current-versions="progress.currentVersions"
            :participants="progress.participants ?? []"
          />

          <div
            v-if="progress.status !== 'canceled' && selected.confirmationRequired != null"
            class="stage-confirmation-box"
          >
            <ProgressConfirmation
              :key="selected.stage"
              :spec-id="specId"
              :progress="progress"
              :stage="selected"
              :can-act="false"
              @content="emit('confirmContent')"
              @saved="emit('saved')"
            />
          </div>

          <ParticipantProgressList
            :participants="selected.participants ?? []"
            :busy="false"
            :can-correct="false"
          />
        </section>

        <!-- Reference Mode Stage Card (when no goal has been created yet) -->
        <section
          v-else
          :id="id + '-detail'"
          class="stage-card is-reference-card"
          data-glass-surface=""
          :aria-labelledby="id + '-selected'"
        >
          <header class="stage-card-header">
            <div class="stage-card-title-group">
              <div class="stage-title-line">
                <h3 :id="id + '-selected'" ref="stage-heading" tabindex="-1">{{ stages[selectedStage] }}</h3>
                <Badge variant="outline" class="stage-reference-badge">
                  <Sparkles :size="11" aria-hidden="true" />
                  阶段指引 · 未开启本轮跟踪
                </Badge>
              </div>
              <p class="stage-purpose">{{ selectedGuideMeta.shortGoal }}</p>
            </div>
          </header>

          <div class="guide-criteria">
            <span class="guide-criteria-label">完成标准</span>
            <span>{{ selectedGuideMeta.doneCriteria }}</span>
          </div>

          <div v-if="selectedReferenceClues.length" class="clue-list">
            <h4 class="sub-heading">系统已识别的本规格线索</h4>
            <div
              v-for="clue in selectedReferenceClues"
              :key="clue.label"
              class="clue-row"
              :class="`clue-${clue.tone ?? 'info'}`"
            >
              <div class="clue-body">
                <span class="clue-label">{{ clue.label }}</span>
                <p class="clue-value">{{ clue.value }}</p>
              </div>
              <Button
                v-if="clue.action"
                type="button"
                size="sm"
                variant="outline"
                class="shrink-0"
                @click="handleClueAction(clue.action.target)"
              >
                {{ clue.action.label }}
                <ChevronRight :size="14" aria-hidden="true" />
              </Button>
            </div>
          </div>

          <div class="reference-footer-cta">
            <p>
              团队轮次会根据实测与签收凭据显示各阶段进度。
            </p>
            <div class="flex flex-wrap gap-2">
              <Button type="button" size="sm" variant="outline" @click="emit('navigateTab', 'clauses')">
                查看规则与验收
              </Button>
            </div>
          </div>
        </section>
      </div>

      <!-- Right Sidebar Column: Goal / Acceptance / Remote Issue / Extras -->
      <aside class="workspace-rail" aria-label="本轮目标与协作概览">
        <!-- Card 1: Goal & Acceptance Summary OR 3-Step Onboarding -->
        <section v-if="hasGoal && progress?.goal" class="rail-card" data-glass-surface="">
          <div class="rail-card-header">
            <div class="flex items-center gap-2">
              <Target :size="15" class="text-primary" aria-hidden="true" />
              <h3>本轮目标与必验</h3>
            </div>
            <Badge variant="outline" class="text-[11px]">{{ validityLabels[progress.validity] }}</Badge>
          </div>

          <p class="rail-scope">{{ progress.goal.scope }}</p>

          <div class="rail-target-pill">
            <Flag :size="13" aria-hidden="true" />
            <span>{{ targetLabel(progress.goal.target) }}</span>
          </div>

          <div v-if="completion" class="rail-metric">
            <div class="rail-metric-head">
              <span>适用阶段完成</span>
              <strong class="tabular-nums">{{ completion.completed }} / {{ completion.total }}</strong>
            </div>
            <Progress
              :model-value="completionPercent"
              :get-value-label="() => '适用阶段完成'"
              :get-value-text="() => completion ? `${completion.completed} / ${completion.total}` : ''"
              class="h-1.5"
            />
          </div>

          <div v-if="acceptance" class="rail-metric">
            <div class="rail-metric-head">
              <span>必验项覆盖</span>
              <strong class="tabular-nums">
                {{ acceptance.total == null ? '待核对' : `${acceptance.passed} / ${acceptance.total}` }}
              </strong>
            </div>
            <Progress
              v-if="acceptancePercent !== null"
              :model-value="acceptancePercent"
              :get-value-label="() => '必验项覆盖'"
              :get-value-text="() => acceptance ? `${acceptance.passed} / ${acceptance.total}` : ''"
              class="h-1.5"
            />
            <p v-if="acceptance.adoptedSourceCurrent === false" class="text-xs text-amber-700">
              当前显示采用版本的原结果，磁盘材料已更新待核对。
            </p>
            <p v-if="acceptance.pendingAdoption?.length" class="text-xs text-muted-foreground">
              待采用条款：{{ acceptance.pendingAdoption.join('、') }}
            </p>

            <ul v-if="acceptanceIssues.length" class="ac-mini-list">
              <li v-for="item in acceptanceIssues.slice(0, 6)" :key="item.reference" class="ac-mini-item is-issue">
                <span class="ac-mini-left">
                  <XCircle v-if="item.status === 'failed' || item.status === 'rejected'" :size="13" class="text-destructive shrink-0" aria-hidden="true" />
                  <Clock v-else :size="13" class="text-amber-600 shrink-0" aria-hidden="true" />
                  <code>{{ item.reference }}</code>
                </span>
                <span class="ac-mini-status">{{ acceptanceResultText[item.status] ?? item.status }}</span>
              </li>
              <li v-if="acceptanceIssues.length > 6" class="text-[11px] text-muted-foreground">
                另有 {{ acceptanceIssues.length - 6 }} 项待处理…
              </li>
            </ul>

            <Collapsible v-if="acceptancePassed.length" class="rail-sub-collapsible">
              <CollapsibleTrigger>已通过必验项（{{ acceptancePassed.length }}）</CollapsibleTrigger>
              <CollapsibleContent>
                <ul class="ac-mini-list mt-1.5">
                  <li v-for="item in acceptancePassed" :key="item.reference" class="ac-mini-item is-passed">
                    <span class="ac-mini-left">
                      <CheckCircle2 :size="13" class="text-emerald-600 shrink-0" aria-hidden="true" />
                      <code>{{ item.reference }}</code>
                    </span>
                    <span class="ac-mini-status">通过</span>
                  </li>
                </ul>
              </CollapsibleContent>
            </Collapsible>

            <div class="flex flex-wrap gap-1.5 pt-1">
              <Button
                v-if="acceptanceIssues.length"
                type="button"
                size="sm"
                variant="outline"
                class="h-7 text-xs"
                @click="select('verification')"
              >
                去验证阶段处理
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                class="h-7 text-xs"
                @click="emit('navigateTab', 'clauses')"
              >
                查看规则与验收
              </Button>
            </div>
          </div>

          <ul v-if="progress.targetedReviews?.length" class="rail-review-list">
            <li v-for="review in progress.targetedReviews" :key="review.id">
              <strong>{{ reviewText[review.state] ?? review.state }}</strong> · {{ review.entries.join('、') }}
              <p v-if="review.observation" class="text-[11px] text-muted-foreground"><MarkdownReading mode="summary" :source="review.observation" /></p>
            </li>
          </ul>

          <Collapsible class="rail-sub-collapsible">
            <CollapsibleTrigger>版本指纹与验收引用</CollapsibleTrigger>
            <CollapsibleContent>
              <div class="rail-version-meta">
                <code>目标 {{ progress.goalVersion }}</code>
                <code>规格摘要 {{ progress.goal.specDigest }}</code>
                <ul v-if="progress.goal.acceptanceRefs.length">
                  <li v-for="reference in progress.goal.acceptanceRefs" :key="reference">{{ reference }}</li>
                </ul>
              </div>
            </CollapsibleContent>
          </Collapsible>

        </section>

        <!-- Onboarding Card when no goal exists yet -->
        <section v-else class="rail-card" data-glass-surface="">
          <div class="rail-card-header">
            <div class="flex items-center gap-2">
              <Target :size="15" class="text-primary" aria-hidden="true" />
              <h3>如何开始本轮跟踪</h3>
            </div>
          </div>
          <ol class="onboarding-list">
            <li
              v-for="step in onboardingSteps"
              :key="step.index"
              class="onboarding-step"
              :class="{ done: step.done, current: step.current }"
            >
              <span class="onboarding-marker" aria-hidden="true">
                <CheckCircle2 v-if="step.done" :size="15" />
                <Circle v-else :size="15" />
              </span>
              <div class="onboarding-content">
                <strong>{{ step.index }}. {{ step.title }}</strong>
                <p>{{ step.detail }}</p>
                <Button
                  v-if="step.actionLabel"
                  type="button"
                  size="sm"
                  variant="link"
                  class="h-auto px-0 pt-0.5 text-xs"
                  @click="step.run()"
                >
                  {{ step.actionLabel }} →
                </Button>
              </div>
            </li>
          </ol>
        </section>

        <!-- Cancellation or Last Delivery Summary if present -->
        <div v-if="progress?.cancellation" class="notice warning rounded-xl p-3 text-xs">
          <strong>已取消 · {{ dateLabel(progress.cancellation.recordedAt) }}</strong>
          <p class="preserve-lines mt-1"><MarkdownReading mode="summary" :source="progress.cancellation.reason" /></p>
          <p v-if="progress.cancellation.source" class="muted mt-1">记录来源 · {{ progress.cancellation.source }}</p>
        </div>

        <Collapsible v-if="progress?.lastDelivery" class="rail-card compact-card">
          <CollapsibleTrigger class="text-xs font-medium">
            {{ progress.lastDelivery.origin === 'automatic' ? '最近自动核实完成' : '最近已验收目标' }}
            · {{ dateLabel(progress.lastDelivery.recordedAt) }}
          </CollapsibleTrigger>
          <CollapsibleContent>
            <p class="mt-2 text-xs">{{ progress.lastDelivery.scope }}</p>
            <code class="mt-1 block break-all text-[11px] text-muted-foreground">{{ progress.lastDelivery.goalVersion }}</code>
            <p class="mt-1 text-[11px] text-muted-foreground">{{ progress.lastDelivery.source }}</p>
          </CollapsibleContent>
        </Collapsible>

        <!-- Slot for Remote Issue Card -->
        <slot name="issue" />
      </aside>
    </div>

    <LifecycleProgressHistory
      v-if="active"
      :spec-id="specId"
      :goal-version="progress?.goalVersion ?? null"
      :round-id="progress?.roundId"
      @current-round="focusGoalStatus()?.focus()"
    />
  </section>
</template>

<style scoped>
.lifecycle-board {
  display: grid;
  gap: 14px;
  margin: 4px 0 24px;
  min-width: 0;
}

.lifecycle-alert-list {
  margin: 0;
  padding-left: 20px;
}

.lifecycle-workspace {
  display: grid;
  grid-template-columns: minmax(0, 1.65fr) minmax(290px, 1fr);
  gap: 14px;
  align-items: start;
  min-width: 0;
}

.workspace-main,
.workspace-rail {
  display: grid;
  gap: 12px;
  min-width: 0;
}

.stage-card,
.rail-card {
  border: 1px solid var(--yss-colors-border);
  border-radius: 12px;
  background: var(--workbench-glass-card, #fff);
  padding: 16px 18px;
  min-width: 0;
}

.stage-card.is-reference-card {
  border-style: dashed;
}

.rail-card {
  display: grid;
  gap: 12px;
  padding: 15px 16px;
}

.rail-card.compact-card {
  gap: 0;
  padding: 12px 14px;
}

.stage-card-header {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px 14px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--yss-colors-border);
}

.stage-card-title-group {
  min-width: 0;
  display: grid;
  gap: 4px;
}

.stage-title-line {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.stage-title-line h3 {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  color: var(--yss-colors-text-title);
}

.stage-purpose {
  margin: 0;
  font-size: 12px;
  line-height: 1.55;
  color: var(--brand-color-text-secondary);
}

.stage-card-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.stage-state-pill {
  font-size: 11px;
  font-weight: 500;
}

.stage-state-pill.tone-done {
  border-color: #b7e1d1;
  background: #edf9f4;
  color: #1f6b53;
}

.stage-state-pill.tone-doing {
  border-color: #c3d4fb;
  background: #eff4ff;
  color: #2d54c0;
}

.stage-state-pill.tone-blocked {
  border-color: #f0c2c5;
  background: #fef1f2;
  color: #b42c33;
}

.stage-state-pill.tone-attention {
  border-color: #f0d7b5;
  background: #fff8ed;
  color: #9b5a0e;
}

.stage-override-pill {
  font-size: 11px;
  color: #9b5a0e;
  border-color: #f0d7b5;
}

.stage-reference-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  border-style: dashed;
  color: #3e6ae1;
  background: #f4f7ff;
}

.stage-source-banner {
  margin: 12px 0 0;
  padding: 8px 10px;
  border-radius: 8px;
  background: #f5f7fc;
  font-size: 12px;
  color: var(--brand-color-text-secondary);
}

.stage-callout {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  margin-top: 12px;
  padding: 10px 12px;
  border-radius: 8px;
  border: 1px solid var(--yss-colors-border);
  font-size: 12.5px;
  line-height: 1.6;
}

.stage-callout strong {
  display: block;
  font-size: 12px;
  font-weight: 600;
  margin-bottom: 2px;
}

.stage-callout p {
  margin: 0;
  overflow-wrap: anywhere;
}

.callout-icon {
  margin-top: 2px;
  flex-shrink: 0;
}

.stage-callout.is-danger {
  border-color: #f2c8cb;
  background: #fff5f5;
  color: #9b2229;
}

.stage-callout.is-info {
  border-color: #cddbfa;
  background: #f3f7ff;
  color: #25469e;
}

.stage-callout.is-warn {
  border-color: #f0d7b5;
  background: #fff9ef;
  color: #8c510a;
}

.stage-summary-box {
  margin-top: 12px;
  padding: 12px 14px;
  border-radius: 9px;
  background: #f8f9fb;
  border: 1px solid #eceef3;
  display: grid;
  gap: 10px;
}

.stage-summary-text {
  margin: 0;
  font-size: 13px;
  line-height: 1.7;
  color: var(--brand-color-text);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.stage-meta-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 18px;
  margin: 0;
  padding-top: 8px;
  border-top: 1px solid #e7eaf0;
}

.stage-meta-pills > div {
  display: inline-flex;
  align-items: baseline;
  gap: 6px;
}

.stage-meta-pills dt {
  font-size: 11px;
  color: var(--brand-color-text-secondary);
}

.stage-meta-pills dd {
  margin: 0;
  font-size: 12px;
  font-weight: 500;
  color: var(--yss-colors-text-title);
}

.stage-sub-section {
  margin-top: 16px;
  padding-top: 14px;
  border-top: 1px solid var(--yss-colors-border);
  display: grid;
  gap: 8px;
}

.sub-heading {
  margin: 0;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--yss-colors-text-title);
}

.step-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 8px;
}

.step-item {
  border: 1px solid var(--yss-colors-border);
  border-radius: 8px;
  padding: 10px 12px;
  display: grid;
  gap: 4px;
  background: #fff;
}

.step-item-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 12.5px;
}

.step-item-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 12px;
  margin: 0;
  font-size: 11.5px;
  color: var(--brand-color-text-secondary);
}

.stage-confirmation-box {
  margin-top: 14px;
  padding-top: 12px;
  border-top: 1px solid var(--yss-colors-border);
}

.guide-criteria {
  margin-top: 12px;
  padding: 9px 12px;
  border-radius: 8px;
  background: #f6f8fc;
  font-size: 12px;
  line-height: 1.6;
  color: var(--brand-color-text);
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: baseline;
}

.guide-criteria-label {
  font-size: 11px;
  font-weight: 600;
  color: #3e6ae1;
  background: #e9f0ff;
  padding: 1px 6px;
  border-radius: 4px;
}

.clue-list {
  margin-top: 14px;
  display: grid;
  gap: 8px;
}

.clue-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 12px;
  border-radius: 8px;
  border: 1px solid #e8ebf1;
  background: #fff;
}

.clue-row.clue-ok {
  border-color: #d4ece2;
  background: #f7fcf9;
}

.clue-row.clue-warn {
  border-color: #f2dcb9;
  background: #fffaf1;
}

.clue-body {
  min-width: 0;
  flex: 1 1 220px;
  display: grid;
  gap: 2px;
}

.clue-label {
  font-size: 11px;
  font-weight: 600;
  color: var(--brand-color-text-secondary);
}

.clue-value {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.55;
  color: var(--yss-colors-text-title);
}

.reference-footer-cta {
  margin-top: 14px;
  padding-top: 12px;
  border-top: 1px dashed var(--yss-colors-border);
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.reference-footer-cta p {
  margin: 0;
  font-size: 12px;
  line-height: 1.55;
  color: var(--brand-color-text-secondary);
  flex: 1 1 260px;
}

.rail-card-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.rail-card-header h3 {
  margin: 0;
  font-size: 13.5px;
  font-weight: 600;
  color: var(--yss-colors-text-title);
}

.rail-scope {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.65;
  color: var(--brand-color-text);
  overflow-wrap: anywhere;
}

.rail-target-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
  border-radius: 8px;
  background: #f4f6fa;
  border: 1px solid #e6e9f0;
  font-size: 12px;
  color: var(--yss-colors-text-title);
  overflow-wrap: anywhere;
}

.rail-metric {
  display: grid;
  gap: 6px;
  padding-top: 8px;
  border-top: 1px solid #eef0f4;
}

.rail-metric-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12px;
  color: var(--brand-color-text-secondary);
}

.rail-metric-head strong {
  color: var(--yss-colors-text-title);
}

.ac-mini-list {
  list-style: none;
  margin: 2px 0 0;
  padding: 0;
  display: grid;
  gap: 5px;
}

.ac-mini-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 8px;
  border-radius: 6px;
  font-size: 11.5px;
}

.ac-mini-item.is-issue {
  background: #fff9f0;
  border: 1px solid #f4dfc0;
}

.ac-mini-item.is-passed {
  background: #f4fbf8;
  border: 1px solid #d7eee4;
}

.ac-mini-left {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.ac-mini-left code {
  font-size: 11px;
  font-weight: 600;
  color: var(--yss-colors-text-title);
  overflow-wrap: anywhere;
}

.ac-mini-status {
  font-size: 11px;
  color: var(--brand-color-text-secondary);
  white-space: nowrap;
}

.rail-review-list {
  list-style: none;
  margin: 0;
  padding: 8px 0 0;
  border-top: 1px solid #eef0f4;
  display: grid;
  gap: 6px;
  font-size: 12px;
}

.rail-sub-collapsible {
  padding-top: 6px;
  border-top: 1px solid #eef0f4;
  font-size: 12px;
}

.rail-sub-collapsible > [data-slot='collapsible-trigger'] {
  cursor: pointer;
  color: var(--brand-color-text-secondary);
  font-size: 12px;
}

.rail-version-meta {
  margin-top: 8px;
  display: grid;
  gap: 4px;
}

.rail-version-meta code {
  font-size: 11px;
  color: var(--brand-color-text-secondary);
  overflow-wrap: anywhere;
}

.rail-version-meta ul {
  margin: 4px 0 0 16px;
  padding: 0;
  font-size: 11.5px;
  color: var(--brand-color-text);
}

.rail-card-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding-top: 8px;
  border-top: 1px solid #eef0f4;
}

.onboarding-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 10px;
}

.onboarding-step {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid transparent;
  background: #f8f9fb;
}

.onboarding-step.current {
  border-color: #cddbfa;
  background: #f3f7ff;
}

.onboarding-step.done {
  background: #f4fbf8;
}

.onboarding-marker {
  margin-top: 2px;
  flex-shrink: 0;
  color: #9ba2ae;
}

.onboarding-step.done .onboarding-marker {
  color: #278064;
}

.onboarding-step.current .onboarding-marker {
  color: #3e6ae1;
}

.onboarding-content {
  min-width: 0;
  display: grid;
  gap: 2px;
}

.onboarding-content strong {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--yss-colors-text-title);
}

.onboarding-content p {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.55;
  color: var(--brand-color-text-secondary);
}

@media (width < 1024px) {
  .lifecycle-workspace {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
