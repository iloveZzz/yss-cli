import {
  dateLabel,
  stages,
  statuses,
  contentStatuses,
  stageProgressLabels,
  type ChangeEvent,
  type Stage
} from './workbench'
import type { HistoryCategory, HistoryCategoryFilter } from './workbench-platform'

export type { HistoryCategory, HistoryCategoryFilter }

export const historyFieldLabels: Record<string, string> = {
  name: '工程名称',
  rootPath: '工程路径',
  active: '启用状态',
  disposition: '工程状态',
  title: '标题',
  sourcePath: '主规格路径',
  stage: '关注阶段',
  status: '状态',
  nextAction: '下一步',
  blocker: '阻塞说明',
  notes: '备注',
  resources: '关联资源',
  inferredResources: '识别到的关联资源',
  sourceResourceTargets: '主规格资源归属',
  progress: '阶段进度',
  note: '阶段说明',
  id: '记录标识',
  projectId: '所属工程',
  specId: '主规格标识',
  taskId: '任务标识',
  createdAt: '创建时间',
  updatedAt: '更新时间',
  lastVisitedAt: '访问时间',
  questionId: '问题标识',
  questionDigest: '问题摘要',
  appliedDecisionId: '采用的答复',
  resolution: '回写结论',
  kind: '记录类型',
  responseKind: '处理方式',
  answer: '答复',
  reason: '延期原因',
  impact: '影响范围',
  excludedScope: '排除范围',
  reviewAt: '复查日期',
  reviewWhen: '复查条件',
  reviewUtcOffsetMinutes: '复查时区',
  scope: '确认范围',
  artifactDigest: '内容版本',
  normalizedDigest: '标准化内容版本',
  contentStatus: '内容状态',
  label: '名称',
  target: '目标路径',
  targetType: '资源位置',
  usage: '使用方式',
  sourceDirectories: '来源目录',
  schemaVersion: '数据结构版本',
  actor: '操作者',
  parentIds: '前置答复记录'
}

const dispositionLabels: Record<string, string> = {
  registered: '已登记',
  archived: '已归档',
  removed: '已移除'
}

const responseKindLabels: Record<string, string> = {
  answer: '已答复',
  defer: '已延期'
}

const TECHNICAL_FIELDS = new Set([
  'id',
  'projectId',
  'specId',
  'taskId',
  'createdAt',
  'updatedAt',
  'lastVisitedAt',
  'normalizedDigest',
  'questionDigest',
  'parentIds',
  'actor',
  'reviewUtcOffsetMinutes',
  'schemaVersion'
])

const MONO_FIELDS = new Set([
  'id',
  'projectId',
  'specId',
  'taskId',
  'artifactDigest',
  'normalizedDigest',
  'questionDigest',
  'questionId',
  'sourcePath',
  'rootPath',
  'target',
  'parentIds',
  'appliedDecisionId'
])

const STATUS_FIELDS = new Set(['progress', 'status', 'stage', 'contentStatus', 'active', 'disposition'])
const LIST_FIELDS = new Set(['resources', 'inferredResources', 'sourceResourceTargets', 'sourceDirectories'])
const LIFECYCLE_CHANGE_FIELDS = new Set(['stage', 'status', 'progress', 'blocker', 'nextAction'])

export interface HistoryCategoryMeta {
  id: HistoryCategory
  label: string
  tone: 'emerald' | 'blue' | 'violet' | 'slate' | 'muted'
}

export const HISTORY_CATEGORY_META: Record<HistoryCategory, HistoryCategoryMeta> = {
  confirmation: { id: 'confirmation', label: '版本确认', tone: 'emerald' },
  question: { id: 'question', label: '问题答复', tone: 'blue' },
  lifecycle: { id: 'lifecycle', label: '阶段进度', tone: 'violet' },
  spec: { id: 'spec', label: '规格与设置', tone: 'slate' },
  visit: { id: 'visit', label: '访问记录', tone: 'muted' }
}

export const HISTORY_FILTER_TABS: { id: HistoryCategoryFilter; label: string }[] = [
  { id: 'all', label: '全部' },
  { id: 'confirmation', label: '版本确认' },
  { id: 'question', label: '问题答复' },
  { id: 'lifecycle', label: '阶段进度' },
  { id: 'spec', label: '规格与设置' }
]

export interface HistoryBadge {
  label?: string
  value: string
  tone?: 'neutral' | 'emerald' | 'blue' | 'amber' | 'violet' | 'rose'
  mono?: boolean
  copyValue?: string
  title?: string
}

export interface HistoryMetaItem {
  label: string
  value: string
  mono?: boolean
}

export interface HistoryDiffItem {
  field: string
  label: string
  kind: 'status' | 'text' | 'list'
  before: string
  after: string
  beforeTone?: 'neutral' | 'emerald' | 'blue' | 'amber' | 'violet' | 'rose'
  afterTone?: 'neutral' | 'emerald' | 'blue' | 'amber' | 'violet' | 'rose'
  isAdded: boolean
  isRemoved: boolean
}

export interface HistoryRawField {
  field: string
  label: string
  before: string
  after: string
  mono: boolean
}

export type HistoryLinkAction =
  | { kind: 'question'; questionId: string; label: string }
  | { kind: 'confirmation'; label: string }
  | { kind: 'lifecycle'; stage?: Stage | null; label: string }

export interface HistoryEventPresentation {
  id: string
  at: string
  timeText: string
  fullTimeText: string
  category: HistoryCategory
  categoryLabel: string
  categoryTone: HistoryCategoryMeta['tone']
  title: string
  actor: string | null
  badges: HistoryBadge[]
  primaryText?: { label: string; text: string; tone?: 'default' | 'amber' }
  metaItems: HistoryMetaItem[]
  diffs: HistoryDiffItem[]
  linkAction?: HistoryLinkAction
  rawFields: HistoryRawField[]
}

export interface HistoryDateGroup {
  key: string
  label: string
  events: HistoryEventPresentation[]
}

export function historyFieldLabel(field: string): string {
  return historyFieldLabels[field] ?? field
}

export function classifyHistoryEvent(event: ChangeEvent): HistoryCategory {
  const fields = Object.keys(event.changes)
  if (
    fields.includes('lastVisitedAt') &&
    fields.every((field) => field === 'lastVisitedAt' || field === 'updatedAt')
  ) {
    return 'visit'
  }
  if (fields.includes('artifactDigest') && fields.includes('scope')) {
    return 'confirmation'
  }
  if (fields.includes('questionId')) {
    return 'question'
  }
  if (event.lifecycleStage) {
    return 'lifecycle'
  }
  const isInitialSpec =
    Boolean(event.specId) &&
    fields.includes('sourcePath') &&
    event.changes.sourcePath?.before == null
  const isInitialProject =
    !event.specId && fields.includes('rootPath') && event.changes.rootPath?.before == null
  if (isInitialSpec || isInitialProject) {
    return 'spec'
  }
  if (fields.some((field) => LIFECYCLE_CHANGE_FIELDS.has(field))) {
    return 'lifecycle'
  }
  return 'spec'
}

export function eventDescription(event: ChangeEvent): string {
  const fields = Object.keys(event.changes)
  if (event.lifecycleStage) return `更新「${stages[event.lifecycleStage]}」阶段记录`
  if (fields.includes('artifactDigest') && fields.includes('scope')) return '确认内容版本与范围'
  if (fields.includes('questionId'))
    return event.changes.kind?.after === 'defer' ? '保存问题延期安排' : '保存问题答复'
  if (
    fields.includes('lastVisitedAt') &&
    fields.every((field) => ['lastVisitedAt', 'updatedAt'].includes(field))
  )
    return '访问规格'
  if (event.specId && fields.includes('sourcePath') && event.changes.sourcePath?.before == null)
    return '关联主规格'
  if (!event.specId && fields.includes('rootPath') && event.changes.rootPath?.before == null)
    return '登记工程'
  if (fields.includes('sourceResourceTargets') || fields.includes('inferredResources'))
    return '刷新主规格关联内容'
  if (fields.includes('active') && fields.every((field) => ['active', 'updatedAt'].includes(field)))
    return event.changes.active?.after ? '恢复启用记录' : '停用记录'
  const meaningful = fields.filter((field) => !TECHNICAL_FIELDS.has(field))
  const labels = [...new Set(meaningful.map(historyFieldLabel))]
  return labels.length ? `更新${labels.join('、')}` : '更新记录'
}

export function historyValue(field: string, value: unknown): string {
  if (value == null) return '未设置'
  if (field === 'progress' && typeof value === 'string')
    return stageProgressLabels[value as keyof typeof stageProgressLabels] ?? value
  if (field === 'stage' && typeof value === 'string')
    return stages[value as keyof typeof stages] ?? value
  if (field === 'status' && typeof value === 'string')
    return (
      statuses[value as keyof typeof statuses] ??
      contentStatuses[value as keyof typeof contentStatuses] ??
      value
    )
  if (field === 'contentStatus' && typeof value === 'string')
    return contentStatuses[value as keyof typeof contentStatuses] ?? value
  if ((field === 'kind' || field === 'responseKind') && typeof value === 'string')
    return responseKindLabels[value] ?? value
  if (field === 'disposition' && typeof value === 'string')
    return dispositionLabels[value] ?? value
  if (typeof value === 'boolean') return value ? '是' : '否'
  if (typeof value === 'string') return value || '空'
  if (Array.isArray(value))
    return value.length
      ? value
          .map((item) => {
            if (typeof item === 'string') return item
            if (item && typeof item === 'object') {
              const resource = item as Record<string, unknown>
              return [resource.label, resource.target].filter(Boolean).join(' · ') || '关联记录'
            }
            return String(item)
          })
          .join('\n')
      : '无'
  return JSON.stringify(value)
}

function isEmptySemanticValue(field: string, value: unknown): boolean {
  if (value == null) return true
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed) return true
    if ((field === 'stage' || field === 'status' || field === 'progress') && trimmed === 'unmarked')
      return true
    return false
  }
  if (Array.isArray(value)) return value.length === 0
  return false
}

function statusTone(
  field: string,
  value: unknown
): 'neutral' | 'emerald' | 'blue' | 'amber' | 'violet' | 'rose' {
  if (field === 'active') return value === true ? 'emerald' : 'neutral'
  if (typeof value !== 'string') return 'neutral'
  if (value === 'done' || value === 'confirmed' || value === 'registered') return 'emerald'
  if (value === 'doing' || value === 'ready') return 'blue'
  if (value === 'blocked') return 'amber'
  if (value === 'canceled' || value === 'removed') return 'rose'
  if (field === 'stage' && value !== 'unmarked') return 'violet'
  return 'neutral'
}

function stringValue(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function formatClockTime(iso: string): string {
  const parsed = new Date(iso)
  if (Number.isNaN(parsed.getTime())) return iso
  return parsed.toLocaleTimeString('zh-CN', { hour12: false })
}

function localDateKey(date: Date): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function formatDateGroupLabel(date: Date, now: Date): string {
  const key = localDateKey(date)
  const todayKey = localDateKey(now)
  const yesterday = new Date(now)
  yesterday.setDate(now.getDate() - 1)
  const yesterdayKey = localDateKey(yesterday)
  const formatted = `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`
  if (key === todayKey) return `今天 · ${formatted}`
  if (key === yesterdayKey) return `昨天 · ${formatted}`
  return formatted
}

function buildDiffs(event: ChangeEvent, skipFields: Set<string>): HistoryDiffItem[] {
  const diffs: HistoryDiffItem[] = []
  for (const [field, change] of Object.entries(event.changes)) {
    if (TECHNICAL_FIELDS.has(field) || skipFields.has(field)) continue
    const beforeEmpty = isEmptySemanticValue(field, change.before)
    const afterEmpty = isEmptySemanticValue(field, change.after)
    if (beforeEmpty && afterEmpty) continue

    const isStatus = STATUS_FIELDS.has(field)
    const isList = LIST_FIELDS.has(field)
    diffs.push({
      field,
      label: historyFieldLabel(field),
      kind: isStatus ? 'status' : isList ? 'list' : 'text',
      before: beforeEmpty ? '' : historyValue(field, change.before),
      after: afterEmpty ? '' : historyValue(field, change.after),
      beforeTone: isStatus ? statusTone(field, change.before) : undefined,
      afterTone: isStatus ? statusTone(field, change.after) : undefined,
      isAdded: beforeEmpty && !afterEmpty,
      isRemoved: !beforeEmpty && afterEmpty
    })
  }
  return diffs
}

export function presentHistoryEvent(event: ChangeEvent): HistoryEventPresentation {
  const category = classifyHistoryEvent(event)
  const meta = HISTORY_CATEGORY_META[category]
  const changes = event.changes
  const actor = stringValue(changes.actor?.after) || null
  const badges: HistoryBadge[] = []
  const metaItems: HistoryMetaItem[] = []
  let primaryText: HistoryEventPresentation['primaryText']
  let diffs: HistoryDiffItem[] = []
  let linkAction: HistoryLinkAction | undefined

  if (category === 'confirmation') {
    const digest = stringValue(changes.artifactDigest?.after)
    const scope = stringValue(changes.scope?.after)
    if (digest) {
      badges.push({
        label: '版本',
        value: digest.slice(0, 8),
        tone: 'emerald',
        mono: true,
        copyValue: digest,
        title: `完整内容版本：${digest}（点击复制）`
      })
    }
    if (scope) {
      primaryText = { label: '确认范围', text: scope }
    }
    linkAction = { kind: 'confirmation', label: '前往版本确认' }
  } else if (category === 'question') {
    const questionId = stringValue(changes.questionId?.after)
    const isDefer = changes.kind?.after === 'defer'
    if (questionId) {
      badges.push({ value: questionId, tone: 'blue', mono: true })
    }
    badges.push({
      value: isDefer ? '已延期' : '已答复',
      tone: isDefer ? 'amber' : 'blue'
    })
    const mainBody = isDefer
      ? stringValue(changes.reason?.after)
      : stringValue(changes.answer?.after)
    if (mainBody) {
      primaryText = {
        label: isDefer ? '延期原因' : '答复结论',
        text: mainBody,
        tone: isDefer ? 'amber' : 'default'
      }
    }
    const reviewAt = stringValue(changes.reviewAt?.after)
    const reviewWhen = stringValue(changes.reviewWhen?.after)
    const impact = stringValue(changes.impact?.after)
    const excludedScope = stringValue(changes.excludedScope?.after)
    if (reviewAt) metaItems.push({ label: '复查日期', value: reviewAt, mono: true })
    if (reviewWhen) metaItems.push({ label: '复查条件', value: reviewWhen })
    if (impact) metaItems.push({ label: '影响范围', value: impact })
    if (excludedScope) metaItems.push({ label: '排除范围', value: excludedScope })
    if (questionId) {
      linkAction = { kind: 'question', questionId, label: '查看问题' }
    }
  } else if (category === 'lifecycle') {
    if (event.lifecycleStage) {
      badges.push({ value: stages[event.lifecycleStage], tone: 'violet' })
    }
    diffs = buildDiffs(event, new Set(event.lifecycleStage ? ['stage'] : []))
    linkAction = {
      kind: 'lifecycle',
      stage: event.lifecycleStage,
      label: '查看生命周期'
    }
  } else if (category === 'visit') {
    const visitedAt = stringValue(changes.lastVisitedAt?.after)
    if (visitedAt) {
      metaItems.push({ label: '记录时间', value: dateLabel(visitedAt) })
    }
  } else {
    const isInitialSpec =
      Boolean(event.specId) &&
      'sourcePath' in changes &&
      changes.sourcePath?.before == null
    const isInitialProject =
      !event.specId && 'rootPath' in changes && changes.rootPath?.before == null

    if (isInitialSpec) {
      badges.push({ value: '首次登记', tone: 'neutral' })
      const title = stringValue(changes.title?.after)
      const sourcePath = stringValue(changes.sourcePath?.after)
      if (title) metaItems.push({ label: '标题', value: title })
      if (sourcePath) metaItems.push({ label: '主规格路径', value: sourcePath, mono: true })
      const initialStage = stringValue(changes.stage?.after)
      if (initialStage && initialStage !== 'unmarked') {
        metaItems.push({ label: '关注阶段', value: historyValue('stage', initialStage) })
      }
      const initialStatus = stringValue(changes.status?.after)
      if (initialStatus && initialStatus !== 'unmarked') {
        metaItems.push({ label: '状态', value: historyValue('status', initialStatus) })
      }
      if (Array.isArray(changes.resources?.after) && changes.resources.after.length > 0) {
        metaItems.push({
          label: '关联资源',
          value: `${changes.resources.after.length} 项`
        })
      }
    } else if (isInitialProject) {
      badges.push({ value: '首次登记', tone: 'neutral' })
      const name = stringValue(changes.name?.after)
      const rootPath = stringValue(changes.rootPath?.after)
      if (name) metaItems.push({ label: '工程名称', value: name })
      if (rootPath) metaItems.push({ label: '工程路径', value: rootPath, mono: true })
    } else {
      diffs = buildDiffs(event, new Set())
    }
  }

  const rawFields: HistoryRawField[] = Object.entries(changes).map(([field, change]) => ({
    field,
    label: historyFieldLabel(field),
    before: historyValue(field, change.before),
    after: historyValue(field, change.after),
    mono: MONO_FIELDS.has(field)
  }))

  return {
    id: event.id,
    at: event.at,
    timeText: formatClockTime(event.at),
    fullTimeText: dateLabel(event.at),
    category,
    categoryLabel: meta.label,
    categoryTone: meta.tone,
    title: eventDescription(event),
    actor,
    badges,
    primaryText,
    metaItems,
    diffs,
    linkAction,
    rawFields
  }
}

export function groupHistoryByDate(events: readonly ChangeEvent[]): HistoryDateGroup[] {
  const now = new Date()
  const groups: HistoryDateGroup[] = []
  const byKey = new Map<string, HistoryDateGroup>()

  for (const event of events) {
    const presented = presentHistoryEvent(event)
    const parsed = new Date(event.at)
    const valid = !Number.isNaN(parsed.getTime())
    const key = valid ? localDateKey(parsed) : 'unknown'
    let group = byKey.get(key)
    if (!group) {
      group = {
        key,
        label: valid ? formatDateGroupLabel(parsed, now) : '未知日期',
        events: []
      }
      byKey.set(key, group)
      groups.push(group)
    }
    group.events.push(presented)
  }

  return groups
}
