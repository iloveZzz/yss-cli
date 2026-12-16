<script setup lang="ts">
import { computed, nextTick, onMounted, onScopeDispose, ref, watch } from 'vue'
import { useMemoryDistill } from '@/hooks/useMemoryDistill'
import { useRoute } from 'vue-router'
import { Activity, BookOpen, CalendarClock, Copy, Database, Download, Eye, FileCode2, GitBranch, Lock, ShieldAlert, Sparkles, Undo2, Unlock } from '@lucide/vue'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import SingleSelect, { type SingleSelectOption } from '@/components/SingleSelect.vue'
import { dateLabel, dshWorkbenchView, errorMessage } from '@/services/workbench'
import {
  archiveProjectFact,
  checkBotWatcherOnce,
  clearProjectFactSuppressions,
  createBotWatcher,
  createCoordinatorMandate,
  dismissL1Draft,
  dispatchCoordinatorMandate,
  editBotQueuedNote,
  enqueueBotQueuedNote,
  exportProjectFactsMarkdown,
  getBotBaselineMetrics,
  getBotCatalog,
  getProjectFacts,
  listBotQueuedNotes,
  listBotWatchers,
  listCognitiveReviews,
  listCoordinatorMandates,
  listL1Drafts,
  lockProjectFact,
  markBotWatcherRead,
  pauseBotWatcher,
  requeueBotQueuedNote,
  resolveCoordinatorUpstream,
  resumeBotWatcher,
  resumeCoordinatorChild,
  revokeCoordinatorMandate,
  runL1PreAnalysis,
  startCognitiveReview,
  stopBotWatcher,
  stopCognitiveReview,
  undoProjectFact,
  upsertProjectFact,
  submitOverviewReviewFact,
  withdrawBotQueuedNote,
  type BaselineMetricsSnapshot,
  type BotQueuedNoteItem,
  type BotSearchHit,
  type BotWatcherItem,
  type CognitiveReviewItem,
  type ConversationSummary,
  type CoordinatorMandateItem,
  type L1DraftItem,
  type ProjectFactItem,
  type WorkExperience,
  type ProjectFactsResponse,
} from '@/services/workbench-bots'
import BotAutomationPanel from './BotAutomationPanel.vue'
import BotMemoryGovernance from './BotMemoryGovernance.vue'
import BotMemorySearch from './BotMemorySearch.vue'
import BotExperienceEditor from './BotExperienceEditor.vue'
import type { Assistant } from '@/services/workbench-bots'
import BotMemorySources from './BotMemorySources.vue'
import BotMemoryTidyDrawer from './BotMemoryTidyDrawer.vue'

const props = defineProps<{
  projects: Array<{ id: string; name: string; rootPath?: string }>
  bots?: Array<{ id: string; name: string }>
  assistants?: ReadonlyMap<string, Assistant>
  readOnly: boolean
  automationHistory?: boolean
  proposalTarget?:{projectId:string;factId:string}
}>()

const emit = defineEmits<{
  leave: []
  refreshOverview: []
  navigateSearchHit: [hit: BotSearchHit]
}>()

type WorkspaceTab = 'automation' | 'wave3' | 'watchers' | 'cognitive' | 'memory_search' | 'governance'
const route = useRoute()
const focusedWatcher = computed(() => typeof route.query.watcher === 'string' ? route.query.watcher : '')
const activeTab = ref<WorkspaceTab>(props.automationHistory && !props.readOnly && !dshWorkbenchView.value ? 'automation' : props.proposalTarget ? 'memory_search' : focusedWatcher.value ? 'watchers' : 'wave3')
const statusBanner = ref('')
const errorBanner = ref('')
const busy = ref(false)

// M5: Wave 3 L1-Draft + Coordinator Mandate + Baseline Metrics
const l1Drafts = ref<L1DraftItem[]>([])
const coordinators = ref<CoordinatorMandateItem[]>([])
const metricsWindow = ref<number | 'all'>(30)
const baseline = ref<BaselineMetricsSnapshot | null>(null)
const coordFormOpen = ref(false)
const projectSelectOptions = computed<SingleSelectOption[]>(() => [
  { value: '', label: '选择工程' },
  ...props.projects.map(p => ({ value: p.id, label: p.name })),
])
const optionalProjectOptions = computed<SingleSelectOption[]>(() => [
  { value: '', label: '未指定工程' },
  ...props.projects.map(p => ({ value: p.id, label: p.name })),
])
const factProjectOptions = computed<SingleSelectOption[]>(() =>
  props.projects.map(p => ({ value: p.id, label: p.name, description: p.rootPath || p.id })),
)
const soloConversationOptions = computed<SingleSelectOption[]>(() => [
  { value: '', label: '选择存量普通单聊' },
  ...soloConversations.value.map(c => ({ value: c.id, label: `${c.title} (${c.id.slice(0, 8)})` })),
])
const noteConversationOptions = computed<SingleSelectOption[]>(() =>
  soloConversations.value.map(c => ({ value: c.id, label: `${c.title} (${c.id.slice(0, 8)})` })),
)
const watcherKindOptions: SingleSelectOption[] = [
  { value: 'mr_watcher', label: 'MR 外部盯盘（Watcher）' },
  { value: 'team_watcher', label: '团队步骤盯盘（Watcher）' },
  { value: 'conversation_heartbeat', label: '单聊会话跟进（Heartbeat）' },
]
const noteTargetKindOptions: SingleSelectOption[] = [
  { value: 'conversation', label: '普通单聊会话' },
  { value: 'mandate', label: '运行/排队中 Mandate' },
]
const reviewModeOptions: SingleSelectOption[] = [
  { value: 'advisor', label: 'Advisor 独立二审' },
  { value: 'committee', label: 'Committee 双模型辩论' },
]
const reviewTargetKindOptions: SingleSelectOption[] = [
  { value: 'spec', label: 'Spec 规格' },
  { value: 'l1_draft', label: '待审 L1-Draft' },
  { value: 'frozen_candidate', label: '已冻结候选' },
]
const coordSpecId = ref('')
const coordChildren = ref<Array<{ projectId: string; deliveryId: string; dependsOn: string; allowedPaths: string; sharedPaths: string; requiredVerifiers: string; maxRounds: number }>>([
  { projectId: '', deliveryId: '', dependsOn: '', sharedPaths: '', allowedPaths: 'src/', requiredVerifiers: '', maxRounds: 4 },
])

// M6: Watchers & Heartbeats
const watchers = ref<BotWatcherItem[]>([])
const soloConversations = ref<ConversationSummary[]>([])
const watcherFormOpen = ref(false)
const newWatcherKind = ref<'mr_watcher' | 'team_watcher' | 'conversation_heartbeat'>('mr_watcher')
const newWatcherProjectId = ref('')
const newWatcherDeliveryId = ref('')
const newWatcherConversationId = ref('')
const newWatcherTargetRef = ref('')
const newWatcherTitle = ref('')
const newWatcherPrompt = ref('')
const newWatcherInterval = ref(15)
const newWatcherMaxChecks = ref(6)
const newWatcherExpiresMinutes = ref(120)

// M7: Queued Notes & Cognitive Reviews
const queuedNotes = ref<BotQueuedNoteItem[]>([])
const reviews = ref<CognitiveReviewItem[]>([])
const newNoteTargetKind = ref<'mandate' | 'conversation'>('conversation')
const newNoteTargetId = ref('')
const newNoteContent = ref('')
const newNoteAutoContinue = ref(false)
const editingNoteId = ref<string | null>(null)
const editingNoteText = ref('')
const reviewFormOpen = ref(false)
const newReviewMode = ref<'advisor' | 'committee'>('advisor')
const newReviewTargetKind = ref<'spec' | 'l1_draft' | 'frozen_candidate'>('spec')
const newReviewTargetId = ref('')
const newReviewProjectId = ref('')
const newReviewPrompt = ref('')

// M8 / M11 / M12: Dual-Source Project Shared Facts & 4D Full-Text Search
const selectedFactProject = ref(props.proposalTarget?.projectId ?? '')
const fromGovernance = ref('')
function inspectProject(id: string) {
  fromGovernance.value = selectedFactProject.value = id
  activeTab.value = 'memory_search'
}
const factsBundle = ref<ProjectFactsResponse | null>(null)
function emptyFact() {
  return { topic: '架构约束', aliases: '', pathPrefixes: '', text: '', pinned: true, supersedes: '', reason: '' }
}
const factDrafts = new Map<string, ReturnType<typeof emptyFact>>()
const newFact = ref(emptyFact())
const editingFactId = ref<string | null>(null)
const editingFactTopic = ref('')
const editingFactAliases = ref('')
const editingFactPathPrefixes = ref('')
const editingFactText = ref('')
const editingFactPinned = ref(true)
const editingFactSensitive = ref(false)
const factFilter = ref('all')
const draftExperience = ref<WorkExperience>()
const experienceTarget = ref<ProjectFactItem>()
const listedFacts = computed(() => (factsBundle.value?.doc.facts ?? []).filter(item =>
  !item.archived && item.state !== 'ignored' && (factFilter.value === 'all' ||
    (factFilter.value === 'experience') === !!item.experience)))
function editExperience(f?:ProjectFactItem) {
  experienceTarget.value = f
  draftExperience.value = f?.experience ? {...f.experience,proof:f.experience.proof ?? 'manual'} :
    {title:f?.topic ?? '',symptom:'',conditions:'',solution:f?.text ?? '',result:'',proof:'manual'}
}
async function saveExperience() {
  const doc = factsBundle.value?.doc, draft = draftExperience.value, f = experienceTarget.value
  if (!doc || !draft || (f && !doc.facts.some(r => r.id === f.id && r.revision === f.revision))) return
  await runAction(async () => {
    await upsertProjectFact(doc.projectId, {expectedRevision:doc.revision,id:f?.id,topic:f?.topic ?? '工作经验',
      text:draft.title,experience:draft,confirmExperience:!!f,state:f ? 'saved' : 'candidate',pinned:false})
    draftExperience.value = undefined
    experienceTarget.value = undefined
    factFilter.value = 'experience'
  }, f ? '已确认适用条件、解法与验证依据。' : '已提交经验候选，核对后才可使用。')
}
const selectedExportFactIds = ref<string[]>([])
const exportedMarkdown = ref<{ markdown: string; count: number; targetFileHint: string } | null>(null)
let factsRequest: AbortController | undefined
onScopeDispose(() => {
  factsRequest?.abort()
})

const activeL1Drafts = computed(() => l1Drafts.value.filter(d => d.status === 'pendingReview'))
const foldedL1Drafts = computed(() => l1Drafts.value.filter(d => d.status !== 'pendingReview'))

function clearNotice() {
  statusBanner.value = ''
  errorBanner.value = ''
}

async function loadTabData(tab: WorkspaceTab) {
  clearNotice()
  try {
    if (tab === 'wave3') {
      const [draftRes, coordRes, baseRes] = await Promise.all([
        listL1Drafts(true),
        listCoordinatorMandates(),
        getBotBaselineMetrics(metricsWindow.value),
      ])
      l1Drafts.value = draftRes.items
      coordinators.value = coordRes.items
      baseline.value = baseRes
    } else if (tab === 'watchers') {
      const [res, cat] = await Promise.all([listBotWatchers(false), getBotCatalog().catch(() => null)])
      watchers.value = res.items
      if (cat) {
        const assistantIds = new Set(cat.catalog.assistants.filter(a => !a.archived).map(a => a.id))
        soloConversations.value = cat.conversations.filter(c => !c.archived && assistantIds.has(c.ownerId))
        if (!newWatcherConversationId.value && soloConversations.value[0]) {
          newWatcherConversationId.value = soloConversations.value[0].id
        }
      }
      if (!newWatcherProjectId.value && props.projects[0]) {
        newWatcherProjectId.value = props.projects[0].id
      }
    } else if (tab === 'cognitive') {
      const [noteRes, revRes, cat] = await Promise.all([
        listBotQueuedNotes(),
        listCognitiveReviews(),
        getBotCatalog().catch(() => null),
      ])
      queuedNotes.value = noteRes.items
      reviews.value = revRes.items
      if (cat) {
        const assistantIds = new Set(cat.catalog.assistants.filter(a => !a.archived).map(a => a.id))
        soloConversations.value = cat.conversations.filter(c => !c.archived && assistantIds.has(c.ownerId))
        if (!newNoteTargetId.value && soloConversations.value[0]) {
          newNoteTargetId.value = soloConversations.value[0].id
        }
      }
      if (!newReviewProjectId.value && props.projects[0]) {
        newReviewProjectId.value = props.projects[0].id
      }
    } else if (tab === 'memory_search') {
      if (!selectedFactProject.value && props.projects.length > 0) {
        selectedFactProject.value = props.projects[0]!.id
        return
      }
      const project = selectedFactProject.value
      if (project) {
        factsRequest?.abort()
        const controller = new AbortController()
        factsRequest = controller
        try {
          const result = await getProjectFacts(project, controller.signal)
          if (!controller.signal.aborted && project === selectedFactProject.value && result.doc.projectId === project) factsBundle.value = result
        } catch (err) {
          if (!controller.signal.aborted) throw err
        }
      }
    }
  } catch (err) {
    errorBanner.value = errorMessage(err)
  }
}

async function runAction(fn: () => Promise<void | string>, successMsg: string) {
  clearNotice()
  busy.value = true
  try {
    const notice = await fn()
    await loadTabData(activeTab.value)
    statusBanner.value = notice || successMsg
    emit('refreshOverview')
  } catch (err) {
    errorBanner.value = errorMessage(err)
  } finally {
    busy.value = false
  }
}

async function handlePreAnalysis(id: string) {
  await runAction(async () => { await runL1PreAnalysis(id) }, '已完成真实只读预分析。')
}

async function handleDismissDraft(id: string) {
  await runAction(async () => { await dismissL1Draft(id) }, '已忽略关闭该 L1-Draft 草稿。')
}

async function handleDispatchCoordinator(id: string) {
  await runAction(async () => {
    const result = await dispatchCoordinatorMandate(id)
    const details = result.skipped.map(item => item.projectId + ' · ' + item.reason)
    return ['本次派发 ' + result.dispatched.length + ' 个子仓。', ...details].join(' ')
  }, '已核对就绪子仓。')
}

async function handleResumeChild(id: string, projectId: string) {
  await runAction(async () => { await resumeCoordinatorChild(id, projectId) }, `已恢复子仓 ${projectId} 至阶段闸门。`)
}

async function handleResolveUpstream(id: string, projectId: string, action: 'rerun' | 'waive') {
  await runAction(async () => {
    await resolveCoordinatorUpstream(id, {
      projectId,
      action,
      ...(action === 'waive' ? { reason: '人工核对上游契约无破坏性影响，留痕豁免重跑' } : {}),
    })
  }, action === 'waive' ? `已留痕豁免子仓 ${projectId}。` : `已重置子仓 ${projectId} 按新上游重跑。`)
}

async function handleRevokeCoordinator(id: string) {
  await runAction(async () => { await revokeCoordinatorMandate(id, { reason: '操作者一键广播撤权' }) }, '已下发跨仓广播紧急撤权。')
}

function addCoordinatorChild() {
  coordChildren.value.push({
    projectId: props.projects[coordChildren.value.length]?.id ?? '',
    deliveryId: '',
    dependsOn: '',
    sharedPaths: '',
    allowedPaths: 'src/',
    requiredVerifiers: '',
    maxRounds: 4,
  })
}

async function handleCreateCoordinator() {
  if (!coordSpecId.value.trim()) {
    errorBanner.value = '请填写目标 Spec ID。'
    return
  }
  const children = coordChildren.value
    .filter(c => c.projectId.trim())
    .map(c => ({
      projectId: c.projectId.trim(),
      ...(c.deliveryId.trim() ? { deliveryId: c.deliveryId.trim() } : {}),
      dependsOn: c.dependsOn.split(',').map(s => s.trim()).filter(Boolean),
      sharedPaths: c.sharedPaths.split(',').map(s => s.trim()).filter(Boolean),
      allowedPaths: c.allowedPaths.split(',').map(s => s.trim()).filter(Boolean),
      requiredVerifiers: c.requiredVerifiers.split(',').map(s => s.trim()).filter(Boolean),
      budget: { maxRounds: Math.max(1, c.maxRounds), maxActiveDurationMs: 20 * 60 * 1000 },
    }))
  if (children.length < 2 || children.some(row => !row.deliveryId || !row.requiredVerifiers.length || !row.allowedPaths.length)) {
    errorBanner.value = '请配置至少两个工程，填写各自的原交付任务 ID、写入范围和必跑验证项。'
    return
  }
  await runAction(async () => {
    await createCoordinatorMandate({
      specId: coordSpecId.value.trim(),
      children,
      globalBudget: {
        maxTotalRounds: children.reduce((sum, c) => sum + c.budget.maxRounds, 0),
        maxTotalActiveDurationMs: 60 * 60 * 1000,
      },
    })
    coordFormOpen.value = false
  }, '已创建跨仓 Coordinator Mandate 编排。')
}

async function handleCreateWatcher() {
  await runAction(async () => {
    const isHb = newWatcherKind.value === 'conversation_heartbeat'
    await createBotWatcher({
      kind: newWatcherKind.value,
      ...(isHb
        ? {
            conversationId: newWatcherConversationId.value,
            targetRef: newWatcherTargetRef.value.trim() || newWatcherConversationId.value,
          }
        : {
            projectId: newWatcherProjectId.value || null,
            ...(newWatcherKind.value === 'mr_watcher' ? { deliveryId: newWatcherDeliveryId.value.trim() || null } : {}),
            targetRef: newWatcherTargetRef.value.trim() || newWatcherDeliveryId.value.trim() || newWatcherProjectId.value,
          }),
      ...(newWatcherTitle.value.trim() ? { title: newWatcherTitle.value.trim() } : {}),
      prompt: newWatcherPrompt.value.trim(),
      intervalMinutes: newWatcherInterval.value,
      maxChecks: newWatcherMaxChecks.value,
      expiresInMinutes: newWatcherExpiresMinutes.value,
    })
    watcherFormOpen.value = false
    newWatcherTitle.value = ''
    newWatcherPrompt.value = ''
  }, '已创建只读盯盘 / 会话跟进。')
}

async function handleCreateQueuedNote() {
  if (!newNoteTargetId.value.trim() || !newNoteContent.value.trim()) return
  await runAction(async () => {
    await enqueueBotQueuedNote({
      targetKind: newNoteTargetKind.value,
      targetId: newNoteTargetId.value.trim(),
      content: newNoteContent.value.trim(),
      autoContinueReadOnly: newNoteTargetKind.value === 'conversation' ? newNoteAutoContinue.value : false,
    })
    newNoteContent.value = ''
  }, '已提交下轮生效补充队列（Queued Note）。')
}

async function handleSaveEditNote(note: BotQueuedNoteItem) {
  if (!editingNoteText.value.trim()) return
  await runAction(async () => {
    await editBotQueuedNote(note.id, {
      content: editingNoteText.value.trim(),
      expectedRevision: note.revision,
    })
    editingNoteId.value = null
  }, '已更新队列条目内容。')
}

async function handleStartCognitiveReview() {
  if (!newReviewTargetId.value.trim()) {
    errorBanner.value = '请填写目标 Spec / L1-Draft / 冻结候选 ID。'
    return
  }
  await runAction(async () => {
    await startCognitiveReview({
      mode: newReviewMode.value,
      targetKind: newReviewTargetKind.value,
      targetId: newReviewTargetId.value.trim(),
      ...(newReviewProjectId.value ? { projectId: newReviewProjectId.value } : {}),
      ...(newReviewPrompt.value.trim() ? { focusPrompt: newReviewPrompt.value.trim() } : {}),
    })
    reviewFormOpen.value = false
    newReviewPrompt.value = ''
  }, `已发起零写盘只读协同复核（${newReviewMode.value === 'committee' ? 'Committee' : 'Advisor'}）。`)
}

const replaceOptions = computed(() => [
  {value:'',label:'新增独立事实'},
  ...(factsBundle.value?.doc.facts ?? []).filter(f => !f.archived && !f.locked && f.state === 'saved' &&
    f.reviewStatus !== 'recheck' && !f.supersededBy).map(f => ({value:f.id,label:'替代 · '+f.text.slice(0,60)})),
])
async function rejectFact(f: ProjectFactItem) {
  const doc = factsBundle.value?.doc
  if (!doc) return
  await runAction(async () => {
    await submitOverviewReviewFact({projectId:doc.projectId,factId:f.id,decision:'reject',expectedRevision:doc.revision})
  }, '已驳回提案，原结论按当前有效性重新核验。')
}
async function handleAddFact() {
  if (!selectedFactProject.value || !newFact.value.text.trim()) return
  const replaces = newFact.value.supersedes
  const aliases = newFact.value.aliases.split(/[,，]/).map(s => s.trim()).filter(Boolean)
  const pathPrefixes = newFact.value.pathPrefixes.split(/[,，]/).map(s => s.trim()).filter(Boolean)
  await runAction(async () => {
    await upsertProjectFact(selectedFactProject.value, {
      expectedRevision: factsBundle.value?.doc.revision,
      topic: newFact.value.topic.trim() || '默认',
      text: newFact.value.text.trim(),
      ...(aliases.length ? { aliases } : {}),
      ...(pathPrefixes.length ? { pathPrefixes } : {}),
      pinned: newFact.value.pinned,
      state: replaces ? 'candidate' : 'saved',
      ...(replaces ? {supersedes:replaces, replacementReason:newFact.value.reason} : {}),
    })
    newFact.value.supersedes = newFact.value.reason = ''
    newFact.value.text = ''
    newFact.value.aliases = ''
    newFact.value.pathPrefixes = ''
  }, replaces ? '替代提案待审核。核对期间新旧结论均暂停使用。' : '已通过凭据扫描与预算检查，人工确认入库项目共享事实。')
}

function startEditFact(f: ProjectFactItem) {
  editingFactId.value = f.id
  editingFactTopic.value = f.topic
  editingFactAliases.value = Array.isArray(f.aliases) ? f.aliases.join(', ') : ''
  editingFactPathPrefixes.value = Array.isArray(f.pathPrefixes) ? f.pathPrefixes.join(', ') : ''
  editingFactText.value = f.text
  editingFactPinned.value = f.pinned
  editingFactSensitive.value = false
}

async function handleSaveEditFact(f: ProjectFactItem) {
  if (!selectedFactProject.value || !editingFactText.value.trim()) return
  const aliases = editingFactAliases.value.split(/[,，]/).map(s => s.trim()).filter(Boolean)
  const pathPrefixes = editingFactPathPrefixes.value.split(/[,，]/).map(s => s.trim()).filter(Boolean)
  await runAction(async () => {
    await upsertProjectFact(selectedFactProject.value, {
      expectedRevision: factsBundle.value?.doc.revision,
      id: f.id,
      topic: editingFactTopic.value.trim() || '默认',
      text: editingFactText.value.trim(),
      aliases,
      pathPrefixes,
      pinned: editingFactPinned.value,
      state: 'saved',
      ...(editingFactSensitive.value ? { sensitiveRetraction: true } : {}),
    })
    editingFactId.value = null
  }, editingFactSensitive.value
    ? '已按敏感撤回更新项目事实（已触发类别 B 全链路封闭：关联会话失效、交付预览需重审、运行中 Mandate 挂起）。'
    : '已更新项目共享事实。')
}

async function handleToggleLockFact(f: ProjectFactItem) {
  if (!selectedFactProject.value) return
  await runAction(async () => {
    await lockProjectFact(selectedFactProject.value, f.id, !f.locked, factsBundle.value?.doc.revision)
  }, !f.locked ? '已锁定强约束项目事实（体检将 100% 豁免）。' : '已解锁该项目事实。')
}

async function handleClearFactSuppressions() {
  if (!selectedFactProject.value) return
  await runAction(async () => {
    await clearProjectFactSuppressions(selectedFactProject.value)
  }, '已清除本工程 30 天退场/拒绝抑重指纹。')
}

function toggleExportFact(factId: string) {
  if (selectedExportFactIds.value.includes(factId)) {
    selectedExportFactIds.value = selectedExportFactIds.value.filter(id => id !== factId)
  } else {
    selectedExportFactIds.value = [...selectedExportFactIds.value, factId]
  }
}

async function handleExportFactsMarkdown() {
  if (!selectedFactProject.value) return
  clearNotice()
  busy.value = true
  try {
    exportedMarkdown.value = await exportProjectFactsMarkdown(
      selectedFactProject.value,
      selectedExportFactIds.value.length ? selectedExportFactIds.value : undefined,
    )
    statusBanner.value = `已导出 ${exportedMarkdown.value.count} 条项目事实为标准 Markdown 片段（可粘贴至 ${exportedMarkdown.value.targetFileHint || 'CONTEXT.md 或 docs/project-facts.md'} 走 Git PR 评审）。`
  } catch (err) {
    errorBanner.value = errorMessage(err)
  } finally {
    busy.value = false
  }
}

async function copyExportedMarkdown() {
  if (!exportedMarkdown.value?.markdown) return
  try {
    await navigator.clipboard.writeText(exportedMarkdown.value.markdown)
    statusBanner.value = '已复制 Markdown 片段至剪贴板。'
  } catch {
    statusBanner.value = '请手动全选下方 Markdown 文本复制。'
  }
}

const distillReviewId = ref('')
const { distillBusy, distillRun, distillNotice, distillError, startDistill, stopDistill } =
  useMemoryDistill('cognitive_review', () => distillReviewId.value, () => emit('refreshOverview'))

function handleDistillReview(reviewId: string) {
  if (props.readOnly || distillBusy.value) return
  distillReviewId.value = reviewId
  void startDistill()
}

async function handleArchiveFact(factId: string) {
  if (!selectedFactProject.value) return
  await runAction(async () => {
    await archiveProjectFact(selectedFactProject.value, factId, factsBundle.value?.doc.revision)
  }, '已归档该项目共享事实（已触发类别 B 上下文清理）。')
}

async function handleUndoFact() {
  if (!selectedFactProject.value) return
  await runAction(async () => {
    const basis = factsBundle.value
    if (!basis?.undoTargetId || basis.doc.projectId !== selectedFactProject.value) throw new Error('缺少可核实的目标流水，请刷新项目事实后核对。')
    const result = await undoProjectFact(selectedFactProject.value, basis.doc.revision, basis.undoTargetId)
    if (result.downgradedToTopicRecall) return '已撤销。恢复的内容超过常驻预算，已改为按专题召回，内容完整保留。'
  }, '已撤销上次操作，并同步更新相关抑重记录。')
}

watch(activeTab, tab => { void loadTabData(tab) })
watch(focusedWatcher, id => { if (id) activeTab.value = 'watchers' })
watch([focusedWatcher, activeTab, watchers], ([id, tab]) => {
  if (!id || tab !== 'watchers') return
  const row = document.getElementById('bot-watcher-' + id)
  row?.scrollIntoView({ block: 'nearest' })
  row?.focus({ preventScroll: true })
}, { flush: 'post' })
watch(metricsWindow, () => { if (activeTab.value === 'wave3') void loadTabData('wave3') })
watch(selectedFactProject, (activeProject, previous) => {
  draftExperience.value = undefined
  experienceTarget.value = undefined
  factFilter.value = 'all'
  if (previous) factDrafts.set(previous, newFact.value)
  newFact.value = factDrafts.get(activeProject) ?? emptyFact()
  factsRequest?.abort()
  factsBundle.value = null
  editingFactId.value = null
  selectedExportFactIds.value = []
  exportedMarkdown.value = null
  if (activeTab.value === 'memory_search') void loadTabData('memory_search')
})
const localFactBudgetPct = computed(() => {
  const b = factsBundle.value?.budget
  if (!b) return 0
  const linePct = b.maxLines > 0 ? Math.round((b.residentLines / b.maxLines) * 100) : 0
  const bytePct = b.maxBytes > 0 ? Math.round((b.residentBytes / b.maxBytes) * 100) : 0
  const pct = Math.max(linePct, bytePct)
  return b.residentLines > 0 ? Math.min(100, Math.max(4, pct)) : 0
})

const repoFactBudgetPct = computed(() => {
  const r = factsBundle.value?.repoFacts
  if (!r) return 0
  const linePct = r.maxLines > 0 ? Math.round((r.residentLines / r.maxLines) * 100) : 0
  const bytePct = r.maxBytes > 0 ? Math.round((r.residentBytes / r.maxBytes) * 100) : 0
  const pct = Math.max(linePct, bytePct)
  return r.residentLines > 0 ? Math.min(100, Math.max(4, pct)) : 0
})

const reviewRoot = ref<HTMLElement>()
onMounted(async () => {
  await loadTabData(activeTab.value)
  const target = props.proposalTarget
  if (!target || props.readOnly || target.projectId !== selectedFactProject.value) return
  const f = listedFacts.value.find(item=>item.id === target.factId && item.state === 'candidate')
  if (!f) { errorBanner.value = '该提案已变化或不可用，请刷新后核对。'; return }
  if (f.experience) editExperience(f)
  else startEditFact(f)
  await nextTick()
  reviewRoot.value?.querySelector<HTMLElement>('[aria-label="工作经验审核"] input,[data-candidate="true"] input[placeholder="专题标签"]')?.focus()
})
</script>

<template>
  <section class="min-w-0" aria-label="Bot 优化迭代工作台">
    <div class="flex flex-wrap items-center justify-between gap-3 pb-3.5 border-b border-border/70">
      <div class="bot-ui-tabs flex-wrap" role="tablist" aria-label="迭代能力分区">
        <button type="button" role="tab" class="bot-ui-tab" :aria-selected="activeTab === 'wave3'" @click="activeTab = 'wave3'">
          <GitBranch :size="14" aria-hidden="true" /><span>Wave 3 闭环与基线</span>
        </button>
        <button v-if="!readOnly && !dshWorkbenchView" type="button" role="tab" class="bot-ui-tab" :aria-selected="activeTab === 'automation'" @click="activeTab = 'automation'">
          <CalendarClock :size="14" aria-hidden="true" /><span>定时计划</span>
        </button>
        <button type="button" role="tab" class="bot-ui-tab" :aria-selected="activeTab === 'watchers'" @click="activeTab = 'watchers'">
          <Eye :size="14" aria-hidden="true" /><span>轻量盯盘</span>
        </button>
        <button type="button" role="tab" class="bot-ui-tab" :aria-selected="activeTab === 'cognitive'" @click="activeTab = 'cognitive'">
          <Activity :size="14" aria-hidden="true" /><span>队列与协同复核</span>
        </button>
        <button type="button" role="tab" class="bot-ui-tab" :aria-selected="activeTab === 'memory_search'" @click="activeTab = 'memory_search'">
          <BookOpen :size="14" aria-hidden="true" /><span>项目事实与全文检索</span>
        </button>
        <button v-if="!readOnly" type="button" role="tab" class="bot-ui-tab" :aria-selected="activeTab === 'governance'" @click="activeTab = 'governance'">
          <Activity :size="14" aria-hidden="true" /><span>记忆治理</span>
        </button>
      </div>
      <span v-if="readOnly" class="bot-ui-pill" data-tone="neutral">DSH 只读视图</span>
    </div>

    <Transition name="bot-panel-reveal">
      <Alert v-if="errorBanner" class="mt-3" role="alert">
        <ShieldAlert :size="14" aria-hidden="true" />
        <AlertTitle>操作未完成</AlertTitle>
        <AlertDescription>{{ errorBanner }}</AlertDescription>
      </Alert>
    </Transition>
    <Transition name="bot-panel-reveal">
      <p v-if="statusBanner" class="mt-3 rounded-lg border border-primary/20 bg-[#edf2ff]/80 px-3 py-2 text-xs text-[#24449c]" role="status">
        {{ statusBanner }}
      </p>
    </Transition>

    <!-- Tab 1 (M5): Wave 3 L1-Draft + Coordinator Mandate + Baseline Metrics -->
    <div v-if="activeTab === 'wave3'" class="mt-4 space-y-5">
      <div class="rounded-md border border-border p-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h4 class="text-sm font-medium">本地生产力基线度量（零外部遥测）</h4>
          <div class="flex gap-1">
            <Button type="button" size="sm" :variant="metricsWindow === 7 ? 'secondary' : 'ghost'" @click="metricsWindow = 7">7 天</Button>
            <Button type="button" size="sm" :variant="metricsWindow === 30 ? 'secondary' : 'ghost'" @click="metricsWindow = 30">30 天</Button>
            <Button type="button" size="sm" :variant="metricsWindow === 'all' ? 'secondary' : 'ghost'" @click="metricsWindow = 'all'">全部</Button>
          </div>
        </div>
        <div v-if="baseline" class="mt-2 grid gap-2 text-xs sm:grid-cols-4">
          <div class="rounded bg-muted/50 p-2">
            <div class="text-muted-foreground">Mandate 样本</div>
            <div class="mt-1 text-base font-semibold tabular-nums">{{ baseline.mandates.total }}</div>
            <div class="text-muted-foreground">{{ baseline.mandates.emptyNotice || `完成 ${baseline.mandates.completed} · 熔断 ${baseline.mandates.circuitBroken}` }}</div>
          </div>
          <div class="rounded bg-muted/50 p-2">
            <div class="text-muted-foreground">平均人工介入</div>
            <div class="mt-1 text-base font-semibold tabular-nums">{{ baseline.mandates.avgHumanInterventions ?? '暂无样本' }}</div>
            <div class="text-muted-foreground">运行期挂起/待答/升版</div>
          </div>
          <div class="rounded bg-muted/50 p-2">
            <div class="text-muted-foreground">L1-Draft 采纳率</div>
            <div class="mt-1 text-base font-semibold tabular-nums">
              {{ baseline.l1Drafts.adoptionRate === null ? '暂无样本' : `${Math.round(baseline.l1Drafts.adoptionRate * 100)}%` }}
            </div>
            <div class="text-muted-foreground">待审 {{ baseline.l1Drafts.pendingReview }} · 已转正 {{ baseline.l1Drafts.converted }}</div>
          </div>
          <div class="rounded bg-muted/50 p-2">
            <div class="text-muted-foreground">只读协同复核</div>
            <div class="mt-1 text-base font-semibold tabular-nums">{{ baseline.cognitiveReviews.total }}</div>
            <div class="text-muted-foreground">收敛 {{ baseline.cognitiveReviews.convergedCount }} · 分歧 {{ baseline.cognitiveReviews.splitVerdictCount }}</div>
          </div>
        </div>
        <p v-if="baseline" class="mt-2 text-xs text-muted-foreground">{{ baseline.l1ShadowGate.reason }}</p>
      </div>

      <div>
        <h4 class="text-sm font-medium">L1-Draft 待审草稿（{{ activeL1Drafts.length }} 活跃 / {{ foldedL1Drafts.length }} 已折叠）</h4>
        <p v-if="!activeL1Drafts.length" class="mt-1 text-xs text-muted-foreground">当前没有待审 L1-Draft 草稿。</p>
        <ul v-else class="mt-2 space-y-2">
          <li v-for="draft in activeL1Drafts" :key="draft.id" class="rounded-md border border-border p-3 text-xs">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <strong>{{ draft.title }}</strong>
              <span class="rounded bg-amber-500/15 px-1.5 py-0.5 text-amber-700 dark:text-amber-300">{{ draft.sourceKind }} · rev {{ draft.revision }}</span>
            </div>
            <p class="mt-1 text-muted-foreground">{{ draft.goalSummary }}</p>
            <div class="mt-2 grid gap-2 sm:grid-cols-2">
              <div class="rounded bg-muted/40 p-2">
                <div class="font-medium">已采用 Spec 条款</div>
                <p class="mt-1 whitespace-pre-wrap text-muted-foreground">{{ draft.adoptedSpecClauses.join('\n') || '（无摘录）' }}</p>
              </div>
              <div class="rounded bg-muted/40 p-2">
                <div class="font-medium">不可信外部摘录（仅作信息）</div>
                <p class="mt-1 whitespace-pre-wrap text-muted-foreground">{{ draft.untrustedExternalExcerpts.join('\n') || '（无）' }}</p>
              </div>
            </div>
            <div v-if="draft.preAnalysis" class="mt-2 rounded bg-muted/60 p-2">
              <strong>只读预分析（{{ draft.preAnalysis.host || draft.preAnalysis.mode }}）</strong>：{{ draft.preAnalysis.rootCauseSummary }}
            </div>
            <div v-if="!readOnly" class="mt-2 flex flex-wrap gap-2">
              <Button type="button" size="sm" variant="outline" :disabled="busy" @click="handlePreAnalysis(draft.id)">只读预分析</Button>
              <Button type="button" size="sm" variant="ghost" :disabled="busy" @click="handleDismissDraft(draft.id)">忽略草稿</Button>
            </div>
          </li>
        </ul>
      </div>

      <div>
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h4 class="text-sm font-medium">跨仓 Coordinator Mandate 拓扑（{{ coordinators.length }}）</h4>
          <Button v-if="!readOnly" type="button" size="sm" variant="outline" @click="coordFormOpen = !coordFormOpen">
            {{ coordFormOpen ? '收起发起表单' : '发起跨仓 Coordinator Mandate' }}
          </Button>
        </div>
        <div v-if="coordFormOpen && !readOnly" class="mt-2 space-y-2 rounded-md border border-border p-3 text-xs">
          <p class="text-muted-foreground">下游只接收明确共享且验证通过的冻结文本文件。每个下游总计最多 64 个文件、64 KiB。留空不共享。</p>
          <Input v-model="coordSpecId" placeholder="目标 Spec ID（例如 2026-12-08-xxx）" />
          <div v-for="(child, idx) in coordChildren" :key="idx" class="grid gap-2 rounded border border-border/60 p-2 sm:grid-cols-3">
            <SingleSelect v-model="child.projectId" :options="projectSelectOptions" size="sm" aria-label="子仓工程" class="w-full" />
            <Input v-model="child.deliveryId" placeholder="绑定交付任务 ID（必填）" />
            <Input v-model="child.dependsOn" placeholder="依赖工程 ID（逗号分隔）" />
            <Input v-model="child.allowedPaths" placeholder="写路径白名单（逗号分隔）" />
            <Input v-model="child.sharedPaths" placeholder="允许下游读取的文件或目录（逗号分隔）" />
            <Input v-model="child.requiredVerifiers" placeholder="必跑验证项 ID（逗号分隔）" />
            <Input v-model.number="child.maxRounds" type="number" min="1" max="12" placeholder="最大轮次" />
          </div>
          <div class="flex flex-wrap gap-2">
            <Button type="button" size="sm" variant="ghost" @click="addCoordinatorChild">+ 添加子仓阶段</Button>
            <Button type="button" size="sm" :disabled="busy" @click="handleCreateCoordinator">创建跨仓编排</Button>
          </div>
        </div>
        <p v-if="!coordinators.length" class="mt-1 text-xs text-muted-foreground">当前没有跨仓协同 Mandate。</p>
        <ul v-else class="mt-2 space-y-2">
          <li v-for="coord in coordinators" :key="coord.id" class="rounded-md border border-border p-3 text-xs">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <strong>v{{ coord.version }} · {{ coord.specId }}（{{ coord.status }}）</strong>
              <span class="tabular-nums text-muted-foreground">全局轮次 {{ coord.usedTotalRounds }}/{{ coord.globalBudget.maxTotalRounds }}</span>
            </div>
            <div class="mt-2 grid gap-2 sm:grid-cols-2">
              <div v-for="child in coord.children" :key="child.projectId" class="rounded border border-border/70 p-2">
                <div class="flex items-center justify-between">
                  <strong>{{ child.projectId }}</strong>
                  <span>{{ child.status }}</span>
                </div>
                <div class="mt-0.5 text-muted-foreground">
                  依赖：{{ child.dependsOn.join(', ') || '无（阶段 1）' }} · 轮次 {{ child.usedRounds }}/{{ child.budget.maxRounds }}
                </div>
                <p v-if="child.suspendedReason" class="mt-1 text-amber-700 dark:text-amber-300">{{ child.suspendedReason }}</p>
                <p v-if="child.mixedModeNotice" class="mt-1 text-muted-foreground">{{ child.mixedModeNotice }}</p>
                <div v-if="!readOnly" class="mt-1.5 flex flex-wrap gap-1.5">
                  <Button v-if="child.status === 'paused' || child.status === 'failedOrSuspended'" type="button" size="sm" variant="outline" :disabled="busy" @click="handleResumeChild(coord.id, child.projectId)">恢复子仓</Button>
                  <Button v-if="child.status === 'upstreamChanged'" type="button" size="sm" variant="outline" :disabled="busy" @click="handleResolveUpstream(coord.id, child.projectId, 'rerun')">按新上游重跑</Button>
                  <Button v-if="child.status === 'upstreamChanged' && child.frozenOid" type="button" size="sm" variant="ghost" :disabled="busy" @click="handleResolveUpstream(coord.id, child.projectId, 'waive')">留痕豁免</Button>
                </div>
              </div>
            </div>
            <div v-if="!readOnly && coord.status !== 'completed' && coord.status !== 'revoked'" class="mt-2 flex gap-2">
              <Button type="button" size="sm" variant="outline" :disabled="busy" @click="handleDispatchCoordinator(coord.id)">派发就绪子仓</Button>
              <Button type="button" size="sm" variant="destructive" :disabled="busy" @click="handleRevokeCoordinator(coord.id)">一键广播撤权</Button>
            </div>
          </li>
        </ul>
      </div>
    </div>

    <!-- Tab 2 (M6): Watchers & Heartbeats -->
    <div v-else-if="activeTab === 'watchers'" class="mt-4 space-y-3">
      <div v-if="!readOnly" class="flex flex-wrap items-center justify-between gap-2">
        <span class="text-xs text-muted-foreground">严格零自动写盘、强制间隔/次数/超时上限</span>
        <Button type="button" size="sm" variant="outline" @click="watcherFormOpen = !watcherFormOpen">
          {{ watcherFormOpen ? '收起新建表单' : '新建盯盘 / 会话跟进' }}
        </Button>
      </div>
      <div v-if="watcherFormOpen && !readOnly" class="space-y-2 rounded-md border border-border p-3 text-xs">
        <div class="grid gap-2 sm:grid-cols-3">
          <SingleSelect
            :model-value="newWatcherKind"
            :options="watcherKindOptions"
            size="sm"
            aria-label="盯盘类型"
            class="w-full"
            @update:model-value="value => { newWatcherKind = value as typeof newWatcherKind }"
          />
          <SingleSelect
            v-if="newWatcherKind !== 'conversation_heartbeat'"
            v-model="newWatcherProjectId"
            :options="projectSelectOptions"
            size="sm"
            aria-label="所属工程"
            class="w-full"
          />
          <SingleSelect
            v-else
            v-model="newWatcherConversationId"
            :options="soloConversationOptions"
            size="sm"
            aria-label="绑定单聊会话"
            class="w-full"
          />
          <Input v-if="newWatcherKind === 'mr_watcher'" v-model="newWatcherDeliveryId" placeholder="已绑定 MR 的交付任务 ID" />
          <Input v-else v-model="newWatcherTargetRef" placeholder="目标引用标识（如步骤 ID / 跟进主题）" />
        </div>
        <div class="grid gap-2 sm:grid-cols-4">
          <Input v-model="newWatcherTitle" placeholder="标题（可选）" />
          <Input v-model.number="newWatcherInterval" type="number" min="5" max="1440" placeholder="间隔（分钟 ≥5）" />
          <Input v-model.number="newWatcherMaxChecks" type="number" min="1" max="24" placeholder="最大次数" />
          <Input v-model.number="newWatcherExpiresMinutes" type="number" min="5" max="4320" placeholder="有效时长（分钟）" />
        </div>
        <Input v-model="newWatcherPrompt" placeholder="只读检查/跟进说明（绝不写盘、绝不自动续跑写锁）" />
        <div class="flex justify-end">
          <Button type="button" size="sm" :disabled="busy" @click="handleCreateWatcher">创建只读盯盘</Button>
        </div>
      </div>
      <p v-if="!watchers.length" class="text-xs text-muted-foreground">当前没有活跃的外部盯盘或会话跟进（均严格零自动写盘、强制次数与超时上限）。</p>
      <ul v-else class="space-y-2">
        <li v-for="w in watchers" :id="'bot-watcher-' + w.id" :key="w.id" tabindex="-1" class="rounded-md border border-border p-3 text-xs">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <strong>{{ w.title }}</strong>
            <span>{{ w.kind }} · {{ w.status }}<template v-if="w.pauseReason === 'restart_paused'">（冷重启暂停）</template></span>
          </div>
          <p class="mt-1 text-muted-foreground">
            已检查 {{ w.checksUsed }}/{{ w.maxChecks }} 次 · 每 {{ w.intervalMinutes }} 分钟 · 截止 {{ dateLabel(w.expiresAt) }}
          </p>
          <p v-if="w.lastChangeSummary" class="mt-1">{{ w.lastChangeSummary }}</p>
          <p v-if="w.lastError" class="mt-1 text-amber-700 dark:text-amber-300">最近网络异常（未关停不扣次）：{{ w.lastError }}</p>
          <div v-if="!readOnly" class="mt-2 flex flex-wrap gap-1.5">
            <Button v-if="w.status === 'active' || w.status === 'alerted'" type="button" size="sm" variant="outline" :disabled="busy" @click="runAction(async () => { await checkBotWatcherOnce(w.id) }, '已完成一次真实只读检查。')">立即只读检查</Button>
            <Button v-if="w.status === 'alerted'" type="button" size="sm" variant="outline" :disabled="busy" @click="runAction(async () => { await markBotWatcherRead(w.id) }, '已标记已阅。')">标记已阅</Button>
            <Button v-if="w.status === 'active' || w.status === 'alerted'" type="button" size="sm" variant="ghost" :disabled="busy" @click="runAction(async () => { await pauseBotWatcher(w.id) }, '已暂停盯盘。')">暂停</Button>
            <Button v-if="w.status === 'paused'" type="button" size="sm" variant="outline" :disabled="busy" @click="runAction(async () => { await resumeBotWatcher(w.id) }, '已恢复盯盘。')">恢复盯盘</Button>
            <Button type="button" size="sm" variant="ghost" :disabled="busy" @click="runAction(async () => { await stopBotWatcher(w.id) }, '已关闭该盯盘。')">关闭</Button>
          </div>
        </li>
      </ul>
    </div>

    <!-- Tab 3 (M7): Persistent Queued Notes & Cognitive Reviews -->
    <div v-else-if="activeTab === 'cognitive'" class="mt-4 space-y-5">
      <div>
        <h4 class="text-sm font-medium">持久化下轮生效队列（{{ queuedNotes.length }}）</h4>
        <div v-if="!readOnly" class="mt-2 space-y-2 rounded-md border border-border p-3 text-xs">
          <div class="grid gap-2 sm:grid-cols-3">
            <SingleSelect
              :model-value="newNoteTargetKind"
              :options="noteTargetKindOptions"
              size="sm"
              aria-label="目标类型"
              class="w-full"
              @update:model-value="value => { newNoteTargetKind = value === 'mandate' ? 'mandate' : 'conversation' }"
            />
            <SingleSelect
              v-if="newNoteTargetKind === 'conversation' && soloConversations.length"
              v-model="newNoteTargetId"
              :options="noteConversationOptions"
              size="sm"
              aria-label="目标单聊"
              class="w-full"
            />
            <Input v-else v-model="newNoteTargetId" placeholder="目标 Mandate / 会话 ID" />
            <label v-if="newNoteTargetKind === 'conversation'" class="inline-flex items-center gap-1.5">
              <input v-model="newNoteAutoContinue" type="checkbox" />
              <span>结束后自动只读继续 1 轮</span>
            </label>
          </div>
          <div class="flex gap-2">
            <Input v-model="newNoteContent" class="flex-1" placeholder="输入下轮生效的补充说明（不中断当前轮、绝不继承编辑权）" />
            <Button type="button" size="sm" :disabled="busy || !newNoteTargetId.trim() || !newNoteContent.trim()" @click="handleCreateQueuedNote">入队</Button>
          </div>
        </div>
        <p v-if="!queuedNotes.length" class="mt-1 text-xs text-muted-foreground">当前没有未消费的补充队列条目。</p>
        <ul v-else class="mt-2 space-y-2">
          <li v-for="n in queuedNotes" :key="n.id" class="rounded-md border border-border p-3 text-xs">
            <div class="flex items-center justify-between">
              <strong>{{ n.targetKind }} · {{ n.targetId.slice(0, 12) }}</strong>
              <span>{{ n.status }}</span>
            </div>
            <div v-if="editingNoteId === n.id" class="mt-1.5 flex gap-2">
              <Input v-model="editingNoteText" class="flex-1" />
              <Button type="button" size="sm" :disabled="busy" @click="handleSaveEditNote(n)">保存</Button>
              <Button type="button" size="sm" variant="ghost" @click="editingNoteId = null">取消</Button>
            </div>
            <p v-else class="mt-1">{{ n.content }}</p>
            <p v-if="n.status === 'unconsumed_retained'" class="mt-1 text-amber-700 dark:text-amber-300">
              存在未消费的补充说明（原因：{{ n.retainedReason || '原任务已先终结或暂停' }}），绝不自动解冻或自动消费。
            </p>
            <div v-if="!readOnly" class="mt-2 flex gap-1.5">
              <Button v-if="n.status === 'queued' && editingNoteId !== n.id" type="button" size="sm" variant="outline" :disabled="busy" @click="editingNoteId = n.id; editingNoteText = n.content">编辑</Button>
              <Button v-if="n.status === 'unconsumed_retained'" type="button" size="sm" variant="outline" :disabled="busy" @click="runAction(async () => { await requeueBotQueuedNote(n.id) }, '已显式重新入队。')">显式重新入队</Button>
              <Button type="button" size="sm" variant="ghost" :disabled="busy" @click="runAction(async () => { await withdrawBotQueuedNote(n.id) }, '已撤回该队列条目。')">撤回</Button>
            </div>
          </li>
        </ul>
      </div>

      <div>
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h4 class="text-sm font-medium">零写盘协同复核（Advisor / Committee，共 {{ reviews.length }} 条）</h4>
          <Button v-if="!readOnly" type="button" size="sm" variant="outline" @click="reviewFormOpen = !reviewFormOpen">
            {{ reviewFormOpen ? '收起发起表单' : '发起 Advisor / Committee 复核' }}
          </Button>
        </div>
        <div v-if="reviewFormOpen && !readOnly" class="mt-2 space-y-2 rounded-md border border-border p-3 text-xs">
          <div class="grid gap-2 sm:grid-cols-4">
            <SingleSelect
              :model-value="newReviewMode"
              :options="reviewModeOptions"
              size="sm"
              aria-label="复核模式"
              class="w-full"
              @update:model-value="value => { newReviewMode = value === 'committee' ? 'committee' : 'advisor' }"
            />
            <SingleSelect
              :model-value="newReviewTargetKind"
              :options="reviewTargetKindOptions"
              size="sm"
              aria-label="目标类型"
              class="w-full"
              @update:model-value="value => { newReviewTargetKind = value as typeof newReviewTargetKind }"
            />
            <SingleSelect
              v-model="newReviewProjectId"
              :options="optionalProjectOptions"
              size="sm"
              aria-label="关联工程"
              class="w-full"
            />
            <Input v-model="newReviewTargetId" placeholder="目标 Spec / Draft / 冻结 ID" />
          </div>
          <Input v-model="newReviewPrompt" placeholder="可选复核关注点（零写盘隔离只读分析）" />
          <div class="flex justify-end">
            <Button type="button" size="sm" :disabled="busy || !newReviewTargetId.trim()" @click="handleStartCognitiveReview">发起只读复核</Button>
          </div>
        </div>
        <p v-if="!reviews.length" class="mt-1 text-xs text-muted-foreground">当前没有只读协同复核记录。</p>
        <ul v-else class="mt-2 space-y-2">
          <li v-for="rev in reviews" :key="rev.id" class="rounded-md border border-border p-3 text-xs">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <strong>{{ rev.mode === 'committee' ? 'Committee 双模型辩论' : 'Advisor 二审' }} · {{ rev.targetKind }}</strong>
              <span>{{ rev.status }}</span>
            </div>
            <p v-if="rev.degradedHomogeneous" class="mt-1 rounded bg-amber-500/15 px-2 py-1 text-amber-800 dark:text-amber-200">
              {{ rev.degradedWarning || '单模型降级：多视角独立盲审（非异构模型）' }}
            </p>
            <div v-if="rev.disagreements.length" class="mt-2 space-y-2">
              <div v-for="(d, idx) in rev.disagreements" :key="idx" class="rounded border border-amber-500/40 p-2">
                <div class="font-medium">{{ d.topic }}</div>
                <div class="mt-1 grid gap-2 sm:grid-cols-2">
                  <div class="rounded bg-muted/40 p-2">
                    <strong>审查员 A（{{ d.sideA.verdict }}）</strong>
                    <p class="mt-0.5">{{ d.sideA.summary }}</p>
                    <p class="mt-0.5 text-muted-foreground">依据：{{ d.sideA.evidence }}</p>
                  </div>
                  <div class="rounded bg-muted/40 p-2">
                    <strong>审查员 B（{{ d.sideB.verdict }}）</strong>
                    <p class="mt-0.5">{{ d.sideB.summary }}</p>
                    <p class="mt-0.5 text-muted-foreground">依据：{{ d.sideB.evidence }}</p>
                  </div>
                </div>
              </div>
            </div>
            <div v-if="rev.consensus.length" class="mt-2">
              <strong>共识发现（{{ rev.consensus.length }}）</strong>：{{ rev.consensus.map(c => `[${c.severity}] ${c.title}`).join('；') }}
            </div>
            <div v-if="!readOnly && (rev.status === 'blindReview' || rev.status === 'debateR1' || rev.status === 'debateR2')" class="mt-2">
              <Button type="button" size="sm" variant="destructive" :disabled="busy" @click="runAction(async () => { await stopCognitiveReview(rev.id) }, '已停止该协同复核。')">紧急停止</Button>
            </div>
            <div v-else-if="!readOnly && rev.status === 'converged' && rev.projectId" class="mt-2">
              <Button type="button" size="sm" variant="outline" :disabled="busy || distillBusy" @click="handleDistillReview(rev.id)">
                <Sparkles :size="12" aria-hidden="true" /><span>{{ distillBusy && rev.id === distillReviewId ? '正在提炼…' : '提炼本次经验为项目事实候选' }}</span>
              </Button>
              <template v-if="rev.id === distillReviewId">
                <Button v-if="distillBusy && distillRun" type="button" variant="destructive" size="sm" @click="stopDistill">停止提炼</Button>
                <p v-if="distillError || distillNotice" role="status" class="text-xs" :class="{ 'text-destructive': distillError }">{{ distillError || distillNotice }}</p>
              </template>
            </div>
          </li>
        </ul>
      </div>
    </div>

    <BotAutomationPanel v-else-if="activeTab === 'automation' && !readOnly && !dshWorkbenchView"
      :show-history="automationHistory" @leave="emit('leave')" @updated="emit('refreshOverview')" />
    <div v-else-if="activeTab === 'governance'" class="mt-4">
      <BotMemoryGovernance v-if="!readOnly" :projects="projects" :bots="bots" :initial-project="selectedFactProject" @manage="inspectProject" />
    </div>
    <!-- Tab 4 (M8/M11/M12): Dual-Source Project Shared Facts & 4D Cross-Session Full-Text Search -->
    <div v-else ref="reviewRoot" class="mt-4 space-y-5">
      <BotMemorySearch :initial-project="fromGovernance"
        :projects="projects" :bots="bots" :assistants="assistants" :read-only="readOnly"
        @navigate="emit('navigateSearchHit', $event)"
      />

      <div class="bot-ui-surface space-y-4 p-3.5 text-xs" data-glass-surface>
        <header class="bot-ui-surface-header">
          <div class="bot-ui-surface-title">
            <span class="bot-ui-icon-badge" data-tone="brand">
              <BookOpen :size="14" aria-hidden="true" />
            </span>
            <div>
              <h4 class="text-[14px] font-semibold tracking-tight text-foreground">项目只读共享事实</h4>
              <p class="text-[11.5px] font-normal text-muted-foreground">双源分层 · 按工程严格隔离</p>
            </div>
          </div>
          <SingleSelect
            v-model="selectedFactProject"
            :options="factProjectOptions"
            content-class="memory-menu"
            size="sm"
            :disabled="busy" aria-label="选择工程查看共享事实"
            class="min-w-[148px]"
          />
        </header>

        <div v-if="factsBundle" class="space-y-4">
          <!-- Source 1: Local Persisted Facts -->
          <section class="bot-ui-surface p-4 space-y-3" data-glass-surface>
            <div class="space-y-2">
              <div class="bot-ui-surface-header">
                <div class="bot-ui-surface-title">
                  <span class="bot-ui-icon-badge" data-tone="brand">
                    <Database :size="14" aria-hidden="true" />
                  </span>
                  <span>来源一：本机私有沉淀</span>
                  <span class="bot-ui-pill" data-tone="brand">可编辑 · SQLite 持久化</span>
                </div>
                <span class="bot-ui-pill" :data-tone="factsBundle.budget.exceeded ? 'danger' : factsBundle.budget.warning ? 'warn' : 'neutral'">
                  常驻预算：{{ factsBundle.budget.residentLines }}/{{ factsBundle.budget.maxLines }} 行 ·
                  {{ (factsBundle.budget.residentBytes / 1024).toFixed(1) }}/{{ (factsBundle.budget.maxBytes / 1024).toFixed(0) }} KiB
                </span>
              </div>
              <div class="bot-ui-meter">
                <div
                  class="bot-ui-meter-fill"
                  :data-tone="factsBundle.budget.exceeded ? 'danger' : factsBundle.budget.warning ? 'warn' : 'brand'"
                  :style="{ width: `${localFactBudgetPct}%` }"
                />
              </div>
            </div>

            <p v-if="factsBundle.budget.warning" class="rounded-lg border border-amber-500/30 bg-amber-50/90 px-3 py-2 text-amber-900">
              已达 80% 预算预警，建议运行按需「记忆体检」或将低频条目降为按专题召回。
            </p>

            <div class="flex flex-wrap items-center gap-2">
              <Button type="button" size="sm" variant="outline" :disabled="busy" @click="handleExportFactsMarkdown">
                <Download :size="13" aria-hidden="true" />
                <span>导出 Markdown 片段{{ selectedExportFactIds.length ? ` (${selectedExportFactIds.length})` : '' }}</span>
              </Button>
              <span v-if="factsBundle.undoBlockedReason" class="text-xs text-muted-foreground">{{ factsBundle.undoBlockedReason }}</span>
              <Button v-if="!readOnly && factsBundle.undoTargetId" type="button" size="sm" variant="outline" :disabled="busy" @click="handleUndoFact">
                <Undo2 :size="13" aria-hidden="true" /><span>撤销上次操作</span>
              </Button>
              <Button
                v-if="!readOnly && (factsBundle.suppressionCount ?? 0) > 0"
                type="button"
                size="sm"
                variant="ghost"
                :disabled="busy"
                @click="handleClearFactSuppressions"
              >
                清除抑重记录 ({{ factsBundle.suppressionCount }})
              </Button>
            </div>

            <BotMemoryTidyDrawer
              :key="selectedFactProject" scope="project_fact"
              :owner-id="selectedFactProject"
              :read-only="readOnly"
              :warning="factsBundle.budget.warning || factsBundle.budget.exceeded"
              @applied="msg => { statusBanner = msg; void loadTabData('memory_search'); emit('refreshOverview') }"
            />

            <Transition name="bot-panel-reveal">
              <div v-if="exportedMarkdown" class="bot-ui-code-sheet" data-a2ui-surface="markdown-export">
                <div class="bot-ui-code-sheet-head">
                  <strong class="inline-flex items-center gap-1.5 text-xs text-foreground">
                    <FileCode2 :size="14" class="text-[#3e6ae1]" aria-hidden="true" />
                    <span>Markdown 导出片段（建议粘贴至 {{ exportedMarkdown.targetFileHint || 'CONTEXT.md 或 docs/project-facts.md' }} 走 Git PR 评审）</span>
                  </strong>
                  <div class="flex items-center gap-1.5">
                    <Button type="button" size="sm" variant="outline" class="h-7 min-h-7 px-2.5 text-xs" @click="copyExportedMarkdown">
                      <Copy :size="12" aria-hidden="true" /><span>复制</span>
                    </Button>
                    <Button type="button" size="sm" variant="ghost" class="h-7 min-h-7 px-2 text-xs" @click="exportedMarkdown = null">关闭</Button>
                  </div>
                </div>
                <pre class="bot-ui-code-sheet-body">{{ exportedMarkdown.markdown }}</pre>
              </div>
            </Transition>

            <div v-if="!readOnly" class="space-y-2 rounded-xl border border-border/75 bg-white/75 p-2.5">
              <div class="flex flex-wrap items-center gap-2">
                <SingleSelect v-model="newFact.supersedes" :options="replaceOptions" class="w-40" aria-label="选择替代目标" />
                <Input v-model="newFact.topic" class="w-32 bg-white" placeholder="专题标签" />
                <Input v-model="newFact.text" class="min-w-[220px] flex-1 bg-white" placeholder="输入经人工核对的项目客观约束或术语事实（严禁凭据/密钥）" />
                <label class="inline-flex items-center gap-1.5 px-1 text-muted-foreground cursor-pointer select-none">
                  <input v-model="newFact.pinned" type="checkbox" />
                  <span>常驻</span>
                </label>
                <Button
                  type="button"
                  size="sm"
                  class="bg-[#3e6ae1] text-white hover:bg-[#345cc9]"
                  :disabled="busy || !newFact.text.trim()"
                  @click="handleAddFact"
                >
                  {{ newFact.supersedes ? '提交替代提案' : '人工确认入库' }}
                </Button>
              </div>
              <div class="grid gap-2 sm:grid-cols-2">
                <Input v-if="newFact.supersedes" v-model="newFact.reason" class="col-span-full bg-white" placeholder="替代理由（必填）。旧称请填入召回别名。" aria-label="替代理由" />
                <Input v-model="newFact.aliases" class="bg-white text-xs" placeholder="召回别名（可选，逗号分隔，例如：sql, flyway）" />
                <Input v-model="newFact.pathPrefixes" class="bg-white text-xs" placeholder="路径前缀（可选，逗号分隔，例如：src/domain/, migrations/）" />
              </div>
            </div>

            <div class="flex flex-wrap items-center gap-2">
              <SingleSelect v-model="factFilter" class="w-40" aria-label="筛选项目事实类型"
                :options="[{value:'all',label:'全部资料'},{value:'fact',label:'项目事实'},{value:'experience',label:'工作经验'}]" />
              <Button v-if="!readOnly" variant="outline" :disabled="busy" @click="editExperience()">提出工作经验</Button>
            </div>
            <BotExperienceEditor v-if="draftExperience && !readOnly" v-model="draftExperience" :busy="busy"
              :review="!!experienceTarget" :acceptance="experienceTarget?.sourceRefs?.some(r => r.kind === 'delivery')"
              @save="saveExperience" @cancel="draftExperience = undefined" />
            <TransitionGroup name="bot-list-flow" tag="ul" class="space-y-2">
              <li
                v-for="f in listedFacts"
                :key="f.id"
                class="bot-ui-row p-3 space-y-2"
                :data-locked="f.locked ? 'true' : undefined"
                :data-candidate="f.state === 'candidate' ? 'true' : undefined"
              >
                <div v-if="editingFactId === f.id" class="space-y-2">
                  <div class="flex flex-wrap gap-2">
                    <Input v-model="editingFactTopic" class="w-32 bg-white" placeholder="专题标签" />
                    <Input v-model="editingFactText" class="flex-1 bg-white" />
                  </div>
                  <div class="grid gap-2 sm:grid-cols-2">
                    <Input v-model="editingFactAliases" class="bg-white text-xs" placeholder="召回别名（逗号分隔）" />
                    <Input v-model="editingFactPathPrefixes" class="bg-white text-xs" placeholder="路径前缀（逗号分隔）" />
                  </div>
                  <div class="flex flex-wrap items-center justify-between gap-2">
                    <div class="flex flex-wrap items-center gap-3">
                      <label class="inline-flex items-center gap-1.5 cursor-pointer"><input v-model="editingFactPinned" type="checkbox" /><span>常驻注入</span></label>
                      <label class="inline-flex items-center gap-1.5 text-amber-800 cursor-pointer">
                        <input v-model="editingFactSensitive" type="checkbox" /><span>敏感撤回（立即失效旧上下文并挂起运行中 Mandate）</span>
                      </label>
                    </div>
                    <div class="flex gap-1.5">
                      <Button type="button" size="sm" variant="ghost" @click="editingFactId = null">取消</Button>
                      <Button type="button" size="sm" class="bg-[#3e6ae1] text-white hover:bg-[#345cc9]" :disabled="busy" @click="handleSaveEditFact(f)">{{ f.state === 'candidate' ? '确认入库' : '保存' }}</Button>
                    </div>
                  </div>
                </div>
                <div v-else class="flex flex-wrap items-center justify-between gap-2">
                  <div class="flex items-start gap-2.5 min-w-0 flex-1">
                    <input
                      v-if="f.state === 'saved'"
                      type="checkbox"
                      :checked="selectedExportFactIds.includes(f.id)"
                      aria-label="勾选导出该事实"
                      class="mt-1"
                      @change="toggleExportFact(f.id)"
                    />
                    <div class="min-w-0 flex-1 space-y-1">
                      <div class="flex flex-wrap items-center gap-1.5">
                        <span class="bot-ui-pill" data-tone="neutral">{{ f.topic }}</span>
                        <span v-if="f.revision">v{{ f.revision }}</span>
                        <span v-if="f.category === 'decision'">决定</span>
                        <span v-if="f.reviewStatus === 'recheck'" class="bot-ui-pill" data-tone="warn">冲突待核对</span>
                        <span class="bot-ui-pill" :data-tone="f.pinned ? 'brand' : 'warn'">
                          {{ f.pinned ? '常驻' : '专题召回' }}
                        </span>
                        <span v-if="f.locked" class="bot-ui-pill" data-tone="brand">
                          <Lock :size="10" aria-hidden="true" />已锁定
                        </span>
                        <span v-if="f.state === 'candidate'" class="bot-ui-pill" data-tone="warn">
                          待审核候选
                        </span>
                      </div>
                      <p class="text-[12.5px] leading-relaxed text-foreground break-words">{{ f.text }}</p>
                      <p v-if="f.experience" class="text-xs text-muted-foreground">工作经验 · {{ f.experience.evidence || '待核验' }}</p>
                      <p v-if="f.replacementReason" class="text-xs text-muted-foreground">替代理由 · {{ f.replacementReason }}</p>
                      <BotMemorySources :sources="f.sourceRefs" />
                      <p v-if="f.aliases?.length || f.pathPrefixes?.length" class="text-[11px] text-muted-foreground">
                        <template v-if="f.aliases?.length">别名：{{ f.aliases.join('、') }}</template>
                        <template v-if="f.aliases?.length && f.pathPrefixes?.length"> · </template>
                        <template v-if="f.pathPrefixes?.length">路径前缀：<code>{{ f.pathPrefixes.join(', ') }}</code></template>
                      </p>
                    </div>
                  </div>
                  <div v-if="!readOnly" class="flex shrink-0 flex-wrap items-center gap-1">
                    <Button v-if="f.state === 'candidate'" variant="ghost" :disabled="busy" @click="rejectFact(f)">驳回</Button>
                    <Button v-if="f.state === 'saved'" type="button" size="sm" variant="ghost" class="h-7 min-h-7 px-2 text-xs" :disabled="busy || !!f.conflictCandidate" @click="handleToggleLockFact(f)">
                      <Unlock v-if="f.locked" :size="12" aria-hidden="true" /><Lock v-else :size="12" aria-hidden="true" />
                      <span>{{ f.locked ? '解锁' : '锁定' }}</span>
                    </Button>
                    <Button v-if="f.experience || f.state === 'candidate'" variant="outline" :disabled="busy || !!f.conflictCandidate" @click="editExperience(f)">{{ f.experience ? '核对经验' : '转为经验' }}</Button>
                    <Button v-if="!f.experience" type="button" size="sm" variant="outline" class="h-7 min-h-7 px-2.5 text-xs" :disabled="busy || !!f.conflictCandidate" @click="startEditFact(f)">{{ f.state === 'candidate' ? '核对提案' : '编辑' }}</Button>
                    <Button type="button" size="sm" variant="ghost" class="h-7 min-h-7 px-2 text-xs text-muted-foreground hover:text-destructive" :disabled="busy" @click="handleArchiveFact(f.id)">归档</Button>
                  </div>
                </div>
              </li>
            </TransitionGroup>
          </section>

          <!-- Source 2: Git-Tracked Repo Facts (Strictly Read-Only) -->
          <section class="bot-ui-surface p-4 space-y-3" data-glass-surface aria-label="随仓 Git 共享项目事实（只读）">
            <div class="space-y-2">
              <div class="bot-ui-surface-header">
                <div class="bot-ui-surface-title">
                  <span class="bot-ui-icon-badge" data-tone="success">
                    <GitBranch :size="14" aria-hidden="true" />
                  </span>
                  <span>来源二：随仓 Git 共享</span>
                  <span class="bot-ui-pill" data-tone="success">只读 · PR 评审维护</span>
                </div>
                <span v-if="factsBundle.repoFacts" class="bot-ui-pill" :data-tone="factsBundle.repoFacts.budgetExceeded ? 'warn' : 'neutral'">
                  独立常驻预算：{{ factsBundle.repoFacts.residentLines }}/{{ factsBundle.repoFacts.maxLines }} 行 ·
                  {{ (factsBundle.repoFacts.residentBytes / 1024).toFixed(1) }}/{{ (factsBundle.repoFacts.maxBytes / 1024).toFixed(0) }} KiB
                </span>
              </div>
              <div v-if="factsBundle.repoFacts" class="bot-ui-meter">
                <div
                  class="bot-ui-meter-fill"
                  :data-tone="factsBundle.repoFacts.budgetExceeded ? 'warn' : 'brand'"
                  :style="{ width: `${repoFactBudgetPct}%` }"
                />
              </div>
              <p class="text-muted-foreground">
                随仓事实由 Git 仓库版本控制与 PR 评审维护（<code>CONTEXT.md</code> / <code>docs/project-facts.md</code>）；此处严禁直接在线编辑，也不会写入 <code>.yss/</code> 受保护目录。
              </p>
            </div>

            <div v-if="factsBundle.repoFacts?.alerts.length" class="space-y-1.5">
              <p
                v-for="(alert, idx) in factsBundle.repoFacts.alerts"
                :key="idx"
                class="rounded-lg border border-amber-500/30 bg-amber-50/90 px-3 py-2 text-amber-900"
                role="status"
              >
                {{ alert }}
              </p>
            </div>

            <div v-if="factsBundle.repoFacts" class="grid gap-2.5 lg:grid-cols-2">
              <article v-for="rf in factsBundle.repoFacts.files" :key="rf.path" class="bot-ui-code-sheet">
                <div class="bot-ui-code-sheet-head">
                  <span class="inline-flex items-center gap-1.5 font-mono text-xs font-semibold text-foreground">
                    <FileCode2 :size="13" class="text-[#197357]" aria-hidden="true" />
                    <span>{{ rf.path }}</span>
                  </span>
                  <span
                    class="bot-ui-pill"
                    :data-tone="rf.status.startsWith('blocked') ? 'danger' : rf.status === 'missing' ? 'neutral' : 'success'"
                  >
                    <span class="bot-ui-dot" aria-hidden="true" />
                    {{
                      rf.status === 'loaded' ? `已加载 ${rf.loadedLines} 行`
                        : rf.status === 'truncated_budget' ? `已加载 ${rf.loadedLines} 行（剩余 ${rf.remainingLines} 行）`
                          : rf.status === 'missing' ? '未建立'
                            : rf.status === 'blocked_secret' ? '敏感密钥已阻断'
                              : rf.status === 'blocked_symlink' ? '软链越界已阻断'
                                : rf.status === 'blocked_size' ? '超体积已阻断'
                                  : rf.status === 'blocked_encoding' ? '编码异常已阻断'
                                    : '读取受阻'
                    }}
                  </span>
                </div>
                <pre v-if="rf.loadedText" class="bot-ui-code-sheet-body">{{ rf.loadedText }}</pre>
                <p v-else-if="rf.status.startsWith('blocked')" class="px-3 py-2.5 text-[11.5px] text-destructive">
                  {{ rf.alert || '出于安全护栏已阻断加载该随仓事实文件。' }}
                </p>
                <p v-else class="px-3 py-2.5 text-[11.5px] text-muted-foreground">仓库中尚未建立该随仓事实文件。</p>
              </article>
            </div>
          </section>
        </div>
      </div>
    </div>
  </section>
</template>
