import {
  contentStatuses,
  stages,
  type SpecView,
  type Stage,
  type StageRecord,
} from '@/services/workbench'

export type PipelineNodeTone =
  | 'done'
  | 'doing'
  | 'blocked'
  | 'attention'
  | 'skipped'
  | 'reference'
  | 'pending'

export interface LifecyclePipelineNode {
  stage: Stage
  label: string
  stateLabel: string
  tone: PipelineNodeTone
  isReference?: boolean
  badge?: string
  hint?: string
  applicable?: boolean
}

export interface StageGuideMeta {
  stage: Stage
  phase: 'define' | 'deliver'
  shortGoal: string
  doneCriteria: string
  defaultHint: string
}

export const LIFECYCLE_PHASES = [
  {
    id: 'define' as const,
    index: '01',
    title: '定义与设计',
    subtitle: '明确业务边界、规格规则与交互原型',
    stages: ['research', 'analysis', 'spec', 'prototype', 'handoff'] as const satisfies readonly Stage[],
  },
  {
    id: 'deliver' as const,
    index: '02',
    title: '研发与交付',
    subtitle: '代码实施、实测验收与最终交付结案',
    stages: ['implementation', 'verification', 'delivery'] as const satisfies readonly Stage[],
  },
] as const

export const STAGE_GUIDE_META: Record<Exclude<Stage, 'unmarked'>, StageGuideMeta> = {
  research: {
    stage: 'research',
    phase: 'define',
    shortGoal: '收集业务现状、历史约束、竞品与技术事实，形成可追溯的调研依据。',
    doneCriteria: '关键约束和外部事实已核实，可支撑后续业务决策。',
    defaultHint: '适合在动笔写规格前沉淀背景材料与调研来源。',
  },
  analysis: {
    stage: 'analysis',
    phase: 'define',
    shortGoal: '梳理业务目标、角色权限、异常边界与方案取舍，收敛待确认问题。',
    doneCriteria: '高影响业务问题已形成明确结论或受控延期边界。',
    defaultHint: '有未拍板的业务分叉时，在「待确认事项」中集中答复。',
  },
  spec: {
    stage: 'spec',
    phase: 'define',
    shortGoal: '编写并确认正式业务规格（FR 规则与 AC 验收条款），锁定本轮采用版本。',
    doneCriteria: '阻塞待确认项已清零，且主规格版本已完成业务确认。',
    defaultHint: '先解决待确认事项并完成内容确认，再将规格交付研发。',
  },
  prototype: {
    stage: 'prototype',
    phase: 'define',
    shortGoal: '产出高保真交互原型与交互说明，验证关键界面流程与边缘状态。',
    doneCriteria: '原型与交互文档已关联至主规格，并完成视觉与交互复核。',
    defaultHint: '非界面或纯后端需求可在本轮目标中标记此阶段不适用。',
  },
  handoff: {
    stage: 'handoff',
    phase: 'define',
    shortGoal: '将确认后的规格、原型、参与工程与交付终点交接给研发或 Bot。',
    doneCriteria: '参与工程、交付终点和本轮必验项已清晰对齐。',
    defaultHint: '设置本轮交付目标或发起团队/工单轮次即可明确交接边界。',
  },
  implementation: {
    stage: 'implementation',
    phase: 'deliver',
    shortGoal: '在各参与工程（前端 / 后端 / 联调）中落实代码改动并上报阶段进展。',
    doneCriteria: '范围内工程代码已完成实现并附带提交或构建凭据。',
    defaultHint: '通过 DSH 会话或 Bot 工程任务推进，团队按步骤上报开发进展。',
  },
  verification: {
    stage: 'verification',
    phase: 'deliver',
    shortGoal: '对照本轮必验条款（AC）逐项执行实测验证、定向审查与业务方签收。',
    doneCriteria: '全部必验项均取得当前候选的实测通过结果且无未处理退回。',
    defaultHint: '可在「规则与验收」查看逐条 AC 覆盖，在团队轮次中按需签收。',
  },
  delivery: {
    stage: 'delivery',
    phase: 'deliver',
    shortGoal: '按约定终点（本地产物 / 分支合并 / 指定环境）核实最终交付并结案。',
    doneCriteria: '满足约定交付终点凭据，完成自动核实或人工最终交付确认。',
    defaultHint: '终点尚未确定时可先推进前置步骤，后续再补充「明确交付终点」。',
  },
}

export interface ReferenceClue {
  label: string
  value: string
  tone?: 'ok' | 'warn' | 'info'
  action?: {
    label: string
    target: 'overview' | 'clauses' | 'content' | 'resources' | 'delivery'
  }
}

export function buildReferencePipelineNodes(
  spec: SpecView | undefined,
  stageRecords?: StageRecord[],
  knownAcCount?: number,
): LifecyclePipelineNode[] {
  const personalMap = new Map(
    (stageRecords ?? []).map((record) => [record.stage, record]),
  )
  const content = spec?.content
  const openQuestions = content?.questions.filter((q) =>
    q.question.kind === 'decision' && ['open', 'overdue', 'needsReview', 'responseUnverified'].includes(q.state),
  ) ?? []
  const blockingQuestions = openQuestions.filter((q) => q.question.blocking)
  const hasPrototype = (spec?.resources ?? []).some((r) =>
    r.record.kind === 'prototype' || r.record.kind === 'interaction',
  )
  const sourceReadable = spec?.sourceHealth === 'available'
  const specConfirmed = !!content?.adoptedScope || !!content?.confirmedVersion || (content?.status === 'confirmed' && !content.needsReconfirmation)
  const specNeedsReconfirm = Boolean(content?.needsReconfirmation)

  const orderedStages: Exclude<Stage, 'unmarked'>[] = [
    'research', 'analysis', 'spec', 'prototype', 'handoff', 'implementation', 'verification', 'delivery',
  ]

  return orderedStages.map((stage) => {
    const personal = personalMap.get(stage)
    if (stage === 'analysis') {
      if (blockingQuestions.length > 0) {
        return {
          stage,
          label: stages[stage],
          stateLabel: `${blockingQuestions.length} 项阻塞待答`,
          tone: 'attention',
          isReference: true,
          badge: '参考',
          hint: '来自「待确认事项」的阻塞问题',
        }
      }
      if (openQuestions.length > 0) {
        return {
          stage,
          label: stages[stage],
          stateLabel: `${openQuestions.length} 项待确认`,
          tone: 'reference',
          isReference: true,
          badge: '参考',
          hint: '来自「待确认事项」',
        }
      }
      if (specConfirmed || (content?.questions.length ?? 0) > 0) {
        return {
          stage,
          label: stages[stage],
          stateLabel: '待确认已清零',
          tone: 'reference',
          isReference: true,
          badge: '参考',
          hint: '规格待确认项已全部处理',
        }
      }
    }

    if (stage === 'spec' && content) {
      if (specConfirmed) {
        return {
          stage,
          label: stages[stage],
          stateLabel: content?.adoptedScope ? '已部分采用' : '规格已确认',
          tone: 'reference',
          isReference: true,
          badge: '参考',
          hint: '团队开轮按当前已采用的范围生成目标和验收建议',
        }
      }
      if (specNeedsReconfirm) {
        return {
          stage,
          label: stages[stage],
          stateLabel: '新版待复核',
          tone: 'attention',
          isReference: true,
          badge: '参考',
          hint: '主规格文件已更新，需重新核对确认',
        }
      }
      if (sourceReadable) {
        return {
          stage,
          label: stages[stage],
          stateLabel: contentStatuses[content.status] ?? '草稿中',
          tone: 'reference',
          isReference: true,
          badge: '参考',
          hint: '主规格正文可读，尚未开启本轮跟踪',
        }
      }
    }

    if (stage === 'prototype' && hasPrototype) {
      return {
        stage,
        label: stages[stage],
        stateLabel: '已关联原型',
        tone: 'reference',
        isReference: true,
        badge: '参考',
        hint: '主规格已关联原型或交互说明',
      }
    }

    if (stage === 'verification' && knownAcCount && knownAcCount > 0) {
      return {
        stage,
        label: stages[stage],
        stateLabel: `${knownAcCount} 条 AC 待验`,
        tone: 'pending',
        isReference: true,
        hint: '开启本轮目标后可逐项跟踪验收实测',
      }
    }

    if (personal && personal.progress !== 'unmarked') {
      const personalLabel: Record<string, string> = {
        doing: '个人记为进行中',
        blocked: '个人记为受阻',
        done: '个人记为已完成',
        skipped: '个人记为已跳过',
      }
      return {
        stage,
        label: stages[stage],
        stateLabel: personalLabel[personal.progress] ?? '个人已记录',
        tone: personal.progress === 'blocked' ? 'attention' : 'reference',
        isReference: true,
        badge: '个人',
        hint: '来自个人阶段备忘，开启本轮后由正式凭据核实',
      }
    }

    return {
      stage,
      label: stages[stage],
      stateLabel: '未开启本轮',
      tone: 'pending',
      isReference: true,
      hint: STAGE_GUIDE_META[stage].defaultHint,
    }
  })
}

export function buildStageReferenceClues(
  stage: Exclude<Stage, 'unmarked'>,
  spec: SpecView | undefined,
  knownFrCount: number,
  knownAcCount: number,
): ReferenceClue[] {
  const clues: ReferenceClue[] = []
  const content = spec?.content
  const openQuestions = content?.questions.filter((q) =>
    q.question.kind === 'decision' && ['open', 'overdue', 'needsReview', 'responseUnverified'].includes(q.state),
  ) ?? []
  const blockingCount = openQuestions.filter((q) => q.question.blocking).length
  const prototypeResources = (spec?.resources ?? []).filter((r) =>
    r.record.kind === 'prototype' || r.record.kind === 'interaction',
  )

  if (stage === 'research' || stage === 'analysis') {
    clues.push({
      label: '待确认事项',
      value: openQuestions.length
        ? `${openQuestions.length} 项待处理${blockingCount ? `（其中 ${blockingCount} 项阻塞确认）` : ''}`
        : '当前无待处理业务问题',
      tone: blockingCount > 0 ? 'warn' : openQuestions.length > 0 ? 'info' : 'ok',
      action: openQuestions.length > 0 ? { label: '去处理待确认事项', target: 'content' } : undefined,
    })
  }

  if (stage === 'spec') {
    clues.push({
      label: '主规格正文',
      value: spec?.sourceHealth === 'available' ? '正文可读，元数据正常' : '来源待检查',
      tone: spec?.sourceHealth === 'available' ? 'ok' : 'warn',
      action: { label: '阅读规格正文', target: 'overview' },
    })
    if (content) {
      const confirmed = !!content.adoptedScope || !!content.confirmedVersion || (content.status === 'confirmed' && !content.needsReconfirmation)
      clues.push({
        label: '规格确认状态',
        value: content.adoptedScope ? '已部分采用' : content.hasUnadoptedChanges ? '存在未采用的材料差异' : content.needsReconfirmation ? '采用材料需核对' : contentStatuses[content.status],
        tone: confirmed ? 'ok' : content.needsReconfirmation || content.canConfirm ? 'warn' : 'info',
        action: !confirmed ? { label: content.canConfirm ? '去确认规格' : '查看确认条件', target: 'content' } : undefined,
      })
    }
    if (knownFrCount > 0 || knownAcCount > 0) {
      clues.push({
        label: '规则与验收条款',
        value: `已识别 ${knownFrCount} 条规则（FR）· ${knownAcCount} 条验收（AC）`,
        tone: 'info',
        action: { label: '查看规则与验收', target: 'clauses' },
      })
    }
  }

  if (stage === 'prototype') {
    clues.push({
      label: '关联原型与交互',
      value: prototypeResources.length
        ? `已关联 ${prototypeResources.length} 份原型 / 交互材料（${prototypeResources.map((r) => r.record.label).slice(0, 2).join('、')}）`
        : '暂未关联原型或交互文档（纯后端/非界面需求可跳过）',
      tone: prototypeResources.length ? 'ok' : 'info',
      action: { label: '查看关联资源', target: 'resources' },
    })
  }

  if (stage === 'handoff') {
    const confirmed = !!content?.adoptedScope || !!content?.confirmedVersion || (content?.status === 'confirmed' && !content.needsReconfirmation)
    clues.push({
      label: '交接前置条件',
      value: confirmed ? '已有采用范围，可核对本轮目标与交付终点' : '建议先在「待确认事项」完成规格确认，再正式交接研发',
      tone: confirmed ? 'ok' : 'warn',
      action: confirmed
        ? { label: '查看已采用范围', target: 'overview' }
        : { label: '先去确认规格', target: 'content' },
    })
  }

  if (stage === 'implementation') {
    clues.push({
      label: '研发推进入口',
      value: '通过 Bot 工程任务或 DSH 会话推进编码，按团队步骤提交开发进展。',
      tone: 'info',
      action: { label: '查看 Bot 工程任务', target: 'delivery' },
    })
  }

  if (stage === 'verification') {
    clues.push({
      label: '验收条款基线',
      value: knownAcCount > 0
        ? `主规格包含 ${knownAcCount} 条验收项（AC），设置本轮目标后可自动引入并逐项跟踪实测结果。`
        : '团队开轮前可先核对委托中的交付条件。',
      tone: 'info',
      action: knownAcCount > 0 ? { label: '查看规则与验收', target: 'clauses' } : { label: '查看已采用范围', target: 'overview' },
    })
  }

  if (stage === 'delivery') {
    clues.push({
      label: '交付终点条件',
      value: '开启本轮时可约定交付终点（本地实现 / 分支合并 / 指定环境验收），达成条件后即可核实结案。',
      tone: 'info',
      action: { label: '查看已采用范围', target: 'overview' },
    })
  }

  return clues
}
