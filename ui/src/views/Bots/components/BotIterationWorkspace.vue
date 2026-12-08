<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { Activity, BookOpen, Eye, GitBranch, Search, ShieldAlert, Undo2 } from '@lucide/vue'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { dateLabel, errorMessage } from '@/services/workbench'
import {
  archiveProjectFact,
  dismissL1Draft,
  dispatchCoordinatorMandate,
  getBotBaselineMetrics,
  getProjectFacts,
  listBotQueuedNotes,
  listBotWatchers,
  listCognitiveReviews,
  listCoordinatorMandates,
  listL1Drafts,
  markBotWatcherRead,
  pauseBotWatcher,
  requeueBotQueuedNote,
  resolveCoordinatorUpstream,
  resumeBotWatcher,
  resumeCoordinatorChild,
  revokeCoordinatorMandate,
  runL1PreAnalysis,
  searchBotRecords,
  stopBotWatcher,
  stopCognitiveReview,
  undoProjectFact,
  upsertProjectFact,
  withdrawBotQueuedNote,
  type BaselineMetricsSnapshot,
  type BotQueuedNoteItem,
  type BotSearchHit,
  type BotWatcherItem,
  type CognitiveReviewItem,
  type CoordinatorMandateItem,
  type L1DraftItem,
  type ProjectFactsResponse,
} from '@/services/workbench-bots'

const props = defineProps<{
  projects: Array<{ id: string; name: string }>
  readOnly: boolean
}>()

const emit = defineEmits<{
  refreshOverview: []
}>()

type WorkspaceTab = 'wave3' | 'watchers' | 'cognitive' | 'memory_search'
const activeTab = ref<WorkspaceTab>('wave3')
const statusBanner = ref('')
const errorBanner = ref('')
const busy = ref(false)

// M5: Wave 3 L1-Draft + Coordinator Mandate + Baseline Metrics
const l1Drafts = ref<L1DraftItem[]>([])
const coordinators = ref<CoordinatorMandateItem[]>([])
const metricsWindow = ref<number | 'all'>(30)
const baseline = ref<BaselineMetricsSnapshot | null>(null)

// M6: Watchers & Heartbeats
const watchers = ref<BotWatcherItem[]>([])

// M7: Queued Notes & Cognitive Reviews
const queuedNotes = ref<BotQueuedNoteItem[]>([])
const reviews = ref<CognitiveReviewItem[]>([])

// M8: Project Shared Facts & Full-Text Search
const selectedFactProject = ref('')
const factsBundle = ref<ProjectFactsResponse | null>(null)
const newFactTopic = ref('架构约束')
const newFactText = ref('')
const searchQuery = ref('')
const searchType = ref('all')
const searchHits = ref<BotSearchHit[]>([])
const searchTotal = ref(0)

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
      const res = await listBotWatchers(false)
      watchers.value = res.items
    } else if (tab === 'cognitive') {
      const [noteRes, revRes] = await Promise.all([
        listBotQueuedNotes(),
        listCognitiveReviews(),
      ])
      queuedNotes.value = noteRes.items
      reviews.value = revRes.items
    } else if (tab === 'memory_search') {
      if (!selectedFactProject.value && props.projects.length > 0) {
        selectedFactProject.value = props.projects[0]!.id
      }
      if (selectedFactProject.value) {
        factsBundle.value = await getProjectFacts(selectedFactProject.value)
      }
    }
  } catch (err) {
    errorBanner.value = errorMessage(err)
  }
}

async function runAction(fn: () => Promise<void>, successMsg: string) {
  clearNotice()
  busy.value = true
  try {
    await fn()
    statusBanner.value = successMsg
    await loadTabData(activeTab.value)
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
  await runAction(async () => { await dispatchCoordinatorMandate(id) }, '已按拓扑派发就绪子仓 Mandate。')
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

async function handleAddFact() {
  if (!selectedFactProject.value || !newFactText.value.trim()) return
  await runAction(async () => {
    await upsertProjectFact(selectedFactProject.value, {
      expectedRevision: factsBundle.value?.doc.revision,
      topic: newFactTopic.value.trim() || '默认',
      text: newFactText.value.trim(),
      pinned: true,
      state: 'saved',
    })
    newFactText.value = ''
  }, '已通过凭据扫描与预算检查，人工确认入库项目共享事实。')
}

async function handleArchiveFact(factId: string) {
  if (!selectedFactProject.value) return
  await runAction(async () => {
    await archiveProjectFact(selectedFactProject.value, factId, factsBundle.value?.doc.revision)
  }, '已归档该项目共享事实。')
}

async function handleUndoFact() {
  if (!selectedFactProject.value) return
  await runAction(async () => {
    await undoProjectFact(selectedFactProject.value, factsBundle.value?.doc.revision)
  }, '已执行 LIFO 追加式回滚。')
}

async function handleSearch() {
  clearNotice()
  if (!searchQuery.value.trim()) {
    searchHits.value = []
    searchTotal.value = 0
    return
  }
  try {
    const res = await searchBotRecords(searchQuery.value.trim(), { type: searchType.value })
    searchHits.value = res.hits
    searchTotal.value = res.total
  } catch (err) {
    errorBanner.value = errorMessage(err)
  }
}

watch(activeTab, tab => { void loadTabData(tab) })
watch(metricsWindow, () => { if (activeTab.value === 'wave3') void loadTabData('wave3') })
watch(selectedFactProject, () => { if (activeTab.value === 'memory_search') void loadTabData('memory_search') })
onMounted(() => { void loadTabData(activeTab.value) })
</script>

<template>
  <section class="mt-6 rounded-lg border border-border bg-card/60 p-4" aria-label="Bot 优化迭代工作台">
    <div class="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
      <div class="flex flex-wrap gap-1.5" role="tablist" aria-label="迭代能力分区">
        <Button type="button" size="sm" :variant="activeTab === 'wave3' ? 'default' : 'ghost'" @click="activeTab = 'wave3'">
          <GitBranch :size="14" aria-hidden="true" /><span>Wave 3 闭环与基线</span>
        </Button>
        <Button type="button" size="sm" :variant="activeTab === 'watchers' ? 'default' : 'ghost'" @click="activeTab = 'watchers'">
          <Eye :size="14" aria-hidden="true" /><span>轻量盯盘</span>
        </Button>
        <Button type="button" size="sm" :variant="activeTab === 'cognitive' ? 'default' : 'ghost'" @click="activeTab = 'cognitive'">
          <Activity :size="14" aria-hidden="true" /><span>队列与协同复核</span>
        </Button>
        <Button type="button" size="sm" :variant="activeTab === 'memory_search' ? 'default' : 'ghost'" @click="activeTab = 'memory_search'">
          <BookOpen :size="14" aria-hidden="true" /><span>项目事实与全文检索</span>
        </Button>
      </div>
      <span v-if="readOnly" class="rounded bg-muted px-2 py-0.5 text-xs text-muted-foreground">DSH 只读视图</span>
    </div>

    <Alert v-if="errorBanner" class="mt-3" role="alert">
      <ShieldAlert :size="14" aria-hidden="true" />
      <AlertTitle>操作未完成</AlertTitle>
      <AlertDescription>{{ errorBanner }}</AlertDescription>
    </Alert>
    <p v-if="statusBanner" class="mt-3 rounded bg-muted/70 px-3 py-1.5 text-xs text-foreground" role="status">{{ statusBanner }}</p>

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
        <h4 class="text-sm font-medium">跨仓 Coordinator Mandate 拓扑（{{ coordinators.length }}）</h4>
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
    <div v-else-if="activeTab === 'watchers'" class="mt-4 space-y-2">
      <p v-if="!watchers.length" class="text-xs text-muted-foreground">当前没有活跃的外部盯盘或会话跟进（均严格零自动写盘、强制次数与超时上限）。</p>
      <ul v-else class="space-y-2">
        <li v-for="w in watchers" :key="w.id" class="rounded-md border border-border p-3 text-xs">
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
        <p v-if="!queuedNotes.length" class="mt-1 text-xs text-muted-foreground">当前没有未消费的补充队列条目。</p>
        <ul v-else class="mt-2 space-y-2">
          <li v-for="n in queuedNotes" :key="n.id" class="rounded-md border border-border p-3 text-xs">
            <div class="flex items-center justify-between">
              <strong>{{ n.targetKind }} · {{ n.targetId.slice(0, 12) }}</strong>
              <span>{{ n.status }}</span>
            </div>
            <p class="mt-1">{{ n.content }}</p>
            <p v-if="n.status === 'unconsumed_retained'" class="mt-1 text-amber-700 dark:text-amber-300">
              存在未消费的补充说明（原因：{{ n.retainedReason || '原任务已先终结或暂停' }}），绝不自动解冻或自动消费。
            </p>
            <div v-if="!readOnly" class="mt-2 flex gap-1.5">
              <Button v-if="n.status === 'unconsumed_retained'" type="button" size="sm" variant="outline" :disabled="busy" @click="runAction(async () => { await requeueBotQueuedNote(n.id) }, '已显式重新入队。')">显式重新入队</Button>
              <Button type="button" size="sm" variant="ghost" :disabled="busy" @click="runAction(async () => { await withdrawBotQueuedNote(n.id) }, '已撤回该队列条目。')">撤回</Button>
            </div>
          </li>
        </ul>
      </div>

      <div>
        <h4 class="text-sm font-medium">零写盘协同复核（Advisor / Committee，共 {{ reviews.length }} 条）</h4>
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
          </li>
        </ul>
      </div>
    </div>

    <!-- Tab 4 (M8): Project Shared Facts & Local Cross-Session Full-Text Search -->
    <div v-else class="mt-4 space-y-5">
      <div class="rounded-md border border-border p-3 text-xs">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h4 class="text-sm font-medium">项目只读共享事实（按工程严格隔离）</h4>
          <select v-model="selectedFactProject" class="rounded border border-border bg-background px-2 py-1 text-xs" aria-label="选择工程查看共享事实">
            <option v-for="p in projects" :key="p.id" :value="p.id">{{ p.name }}</option>
          </select>
        </div>
        <div v-if="factsBundle" class="mt-2 space-y-2">
          <div class="flex flex-wrap items-center justify-between gap-2 text-muted-foreground">
            <span>常驻预算：{{ factsBundle.budget.residentLines }}/{{ factsBundle.budget.maxLines }} 行 · {{ factsBundle.budget.residentBytes }}/{{ factsBundle.budget.maxBytes }} 字节</span>
            <span v-if="factsBundle.budget.warning" class="text-amber-700 dark:text-amber-300">已达 80% 预算预警，建议归档精简</span>
            <Button v-if="!readOnly && factsBundle.journal.length" type="button" size="sm" variant="outline" :disabled="busy" @click="handleUndoFact">
              <Undo2 :size="12" aria-hidden="true" /><span>LIFO Undo 回滚</span>
            </Button>
          </div>
          <div v-if="!readOnly" class="flex flex-wrap gap-2">
            <Input v-model="newFactTopic" class="w-32" placeholder="专题标签" />
            <Input v-model="newFactText" class="flex-1" placeholder="输入经人工核对的项目客观约束或术语事实（严禁凭据/密钥）" />
            <Button type="button" size="sm" :disabled="busy || !newFactText.trim()" @click="handleAddFact">人工确认入库</Button>
          </div>
          <ul class="space-y-1.5">
            <li v-for="f in factsBundle.doc.facts.filter(item => !item.archived && item.state !== 'ignored')" :key="f.id" class="flex items-start justify-between gap-2 rounded bg-muted/40 p-2">
              <div>
                <span class="font-medium">[{{ f.topic }}]</span> {{ f.text }}
                <span class="ml-1 text-muted-foreground">({{ f.pinned ? '常驻' : '专题召回' }})</span>
              </div>
              <Button v-if="!readOnly" type="button" size="sm" variant="ghost" :disabled="busy" @click="handleArchiveFact(f.id)">归档</Button>
            </li>
          </ul>
        </div>
      </div>

      <div class="rounded-md border border-border p-3 text-xs">
        <h4 class="text-sm font-medium">本机跨会话全文检索（按当前权限过滤，排除未脱敏日志与凭据）</h4>
        <div class="mt-2 flex flex-wrap gap-2">
          <Input v-model="searchQuery" class="flex-1" placeholder="输入关键词搜索问答、交付摘要、已确认记忆与项目事实" @keyup.enter="handleSearch" />
          <select v-model="searchType" class="rounded border border-border bg-background px-2 py-1 text-xs" aria-label="按检索记录类型筛选">
            <option value="all">全部类型</option>
            <option value="conversation_round">普通问答</option>
            <option value="delivery_summary">交付摘要</option>
            <option value="personal_memory">个人记忆</option>
            <option value="project_fact">项目事实</option>
          </select>
          <Button type="button" size="sm" variant="outline" @click="handleSearch">
            <Search :size="12" aria-hidden="true" /><span>检索</span>
          </Button>
        </div>
        <p v-if="searchQuery && !searchHits.length" class="mt-2 text-muted-foreground">未命中符合当前权限范围的记录。</p>
        <ul v-else-if="searchHits.length" class="mt-2 space-y-1.5">
          <li v-for="hit in searchHits" :key="hit.id" class="rounded bg-muted/40 p-2">
            <div class="flex items-center justify-between">
              <strong>{{ hit.title }}</strong>
              <span class="text-muted-foreground">{{ hit.type }} · {{ dateLabel(hit.updatedAt) }}</span>
            </div>
            <p class="mt-0.5 text-muted-foreground">{{ hit.snippet }}</p>
          </li>
        </ul>
      </div>
    </div>
  </section>
</template>
