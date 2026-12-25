<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { BookOpen, Copy, Database, Download, FileCode2, GitBranch, Lock, Undo2, Unlock } from '@lucide/vue'
import { errorMessage } from '@/services/workbench'
import { archiveProjectFact, clearProjectFactSuppressions, exportProjectFactsMarkdown, getProjectFacts, lockProjectFact, undoProjectFact, upsertProjectFact, submitOverviewReviewFact, type BotSearchHit, type ProjectFactItem, type WorkExperience, type ProjectFactsResponse, type Assistant } from '@/services/workbench-bots'
import { useBotRecordActions } from '@/hooks/useBotRecordActions'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import SingleSelect, { type SingleSelectOption } from '@/components/SingleSelect.vue'
import BotMemoryGovernance from './BotMemoryGovernance.vue'
import BotMemorySearch from './BotMemorySearch.vue'
import BotExperienceEditor from './BotExperienceEditor.vue'
import BotMemorySources from './BotMemorySources.vue'
import BotMemoryTidyDrawer from './BotMemoryTidyDrawer.vue'

const props = defineProps<{
  projects: Array<{ id: string; name: string; rootPath?: string }>
  bots?: Array<{ id: string; name: string }>
  assistants?: ReadonlyMap<string, Assistant>
  readOnly: boolean
  proposalTarget?:{projectId:string;factId:string}
}>()

const emit = defineEmits<{
  refreshOverview: []
  navigateSearchHit: [hit: BotSearchHit]
}>()
const factProjectOptions = computed<SingleSelectOption[]>(() =>
  props.projects.map(p => ({ value: p.id, label: p.name, description: p.rootPath || p.id })),
)
const selectedFactProject = ref(props.proposalTarget?.projectId ?? props.projects[0]?.id ?? '')
const fromGovernance = ref('')
function inspectProject(id: string) {
  fromGovernance.value = selectedFactProject.value = id
  maintenance.value = false
}
const maintenance = ref(false)
const { busy, errorBanner, statusBanner, runAction, refresh, clearNotice } = useBotRecordActions(async signal => {
  const project = selectedFactProject.value
  if (!project) return
  if (!props.projects.some(item => item.id === project)) {
    factsBundle.value = null
    throw new Error('原工程已不可用。')
  }
  const result = await getProjectFacts(project, signal)
  if (signal.aborted || selectedFactProject.value !== project) return
  if (result.doc.projectId !== project || !props.projects.some(item => item.id === project))
    throw new Error('原工程已不可用。')
  factsBundle.value = result
}, () => emit('refreshOverview'), { clearRecords: () => { factsBundle.value = null } })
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
  const doc = factsBundle.value?.doc
  if (!doc || doc.projectId !== selectedFactProject.value || busy.value) return
  clearNotice()
  exportedMarkdown.value = null
  busy.value = true
  try {
    const output = await exportProjectFactsMarkdown(
      doc.projectId,
      selectedExportFactIds.value.length ? selectedExportFactIds.value : undefined,
    )
    if (factsBundle.value?.doc !== doc || selectedFactProject.value !== doc.projectId) return
    exportedMarkdown.value = output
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

// An export only describes the exact revision that was on screen.
watch(() => factsBundle.value?.doc.revision, () => {
  selectedExportFactIds.value = []
  exportedMarkdown.value = null
})
watch(selectedFactProject, (activeProject, previous) => {
  clearNotice()
  draftExperience.value = undefined
  experienceTarget.value = undefined
  factFilter.value = 'all'
  if (previous) factDrafts.set(previous, newFact.value)
  newFact.value = factDrafts.get(activeProject) ?? emptyFact()
  factsBundle.value = null
  editingFactId.value = null
  void refresh()
})
watch(() => props.projects, projects => {
  if (!selectedFactProject.value && projects[0]) selectedFactProject.value = projects[0].id
  else if (selectedFactProject.value && !projects.some(item => item.id === selectedFactProject.value)) {
    factsBundle.value = null
    errorBanner.value = '原工程已不可用。'
  }
}, { immediate: true })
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
watch(factsBundle, async bundle => {
  const target = props.proposalTarget
  if (!bundle) return
  if (!target || props.readOnly || target.projectId !== selectedFactProject.value) return
  const f = listedFacts.value.find(item=>item.id === target.factId && item.state === 'candidate')
  if (!f) { errorBanner.value = '该提案已变化或不可用，请刷新后核对。'; return }
  if (f.experience) editExperience(f)
  else startEditFact(f)
  await nextTick()
  reviewRoot.value?.querySelector<HTMLElement>('[aria-label="工作经验审核"] input,[data-candidate="true"] input[placeholder="专题标签"]')?.focus()
}, { once: true })

</script>

<template>
  <section class="min-w-0 space-y-3">
    <RouterLink v-if="!readOnly && $route.name !== 'memory-context'" class="text-xs underline" :to="{path:'/memory-context',query:{conversation:$route.query.conversation}}">记忆与上下文</RouterLink>
    <p v-if="errorBanner" role="alert" class="text-sm text-destructive">{{ errorBanner }}</p>
    <p v-if="statusBanner" role="status" class="text-sm text-muted-foreground">{{ statusBanner }}</p>
    <Button v-if="!readOnly" size="sm" variant="outline" @click="maintenance = !maintenance">{{ maintenance ? '返回知识与记忆' : '记忆维护' }}</Button>
    <BotMemoryGovernance v-if="!readOnly && maintenance" :projects="projects" :bots="bots" :initial-project="selectedFactProject" @manage="inspectProject" />
    <div v-show="!maintenance" ref="reviewRoot" class="mt-4 space-y-5">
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
              <h4 class="text-[14px] font-semibold tracking-tight text-foreground">项目共享事实</h4>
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

            <p v-if="factsBundle.budget.warning" class="rounded-lg border border-amber-500/30 bg-amber-50/90 px-3 py-2 text-amber-900 dark:bg-amber-500/15 dark:text-amber-200">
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
              @applied="msg => { statusBanner = msg; void refresh(); emit('refreshOverview') }"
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

            <div v-if="!readOnly" class="space-y-2 rounded-xl border border-border/75 bg-muted/40 p-2.5">
              <div class="flex flex-wrap items-center gap-2">
                <SingleSelect v-model="newFact.supersedes" :options="replaceOptions" class="w-40" aria-label="选择替代目标" />
                <Input v-model="newFact.topic" class="w-32 bg-background" placeholder="专题标签" />
                <Input v-model="newFact.text" class="min-w-[220px] flex-1 bg-background" placeholder="输入经人工核对的项目客观约束或术语事实（严禁凭据/密钥）" />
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
                <Input v-if="newFact.supersedes" v-model="newFact.reason" class="col-span-full bg-background" placeholder="替代理由（必填）。旧称请填入召回别名。" aria-label="替代理由" />
                <Input v-model="newFact.aliases" class="bg-background text-xs" placeholder="召回别名（可选，逗号分隔，例如：sql, flyway）" />
                <Input v-model="newFact.pathPrefixes" class="bg-background text-xs" placeholder="路径前缀（可选，逗号分隔，例如：src/domain/, migrations/）" />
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
                    <Input v-model="editingFactTopic" class="w-32 bg-background" placeholder="专题标签" />
                    <Input v-model="editingFactText" class="flex-1 bg-background" />
                  </div>
                  <div class="grid gap-2 sm:grid-cols-2">
                    <Input v-model="editingFactAliases" class="bg-background text-xs" placeholder="召回别名（逗号分隔）" />
                    <Input v-model="editingFactPathPrefixes" class="bg-background text-xs" placeholder="路径前缀（逗号分隔）" />
                  </div>
                  <div class="flex flex-wrap items-center justify-between gap-2">
                    <div class="flex flex-wrap items-center gap-3">
                      <label class="inline-flex items-center gap-1.5 cursor-pointer"><input v-model="editingFactPinned" type="checkbox" /><span>常驻注入</span></label>
                      <label class="inline-flex items-center gap-1.5 text-amber-800 dark:text-amber-200 cursor-pointer">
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
                随仓事实由 Git 仓库版本控制与 PR 评审维护（<code>CONTEXT.md</code> / <code>docs/project-facts.md</code>）。此处仅供查看，不能直接编辑。
              </p>
            </div>

            <div v-if="factsBundle.repoFacts?.alerts.length" class="space-y-1.5">
              <p
                v-for="(alert, idx) in factsBundle.repoFacts.alerts"
                :key="idx"
                class="rounded-lg border border-amber-500/30 bg-amber-50/90 px-3 py-2 text-amber-900 dark:bg-amber-500/15 dark:text-amber-200"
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
