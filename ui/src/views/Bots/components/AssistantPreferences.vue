<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, useId, useTemplateRef, watch } from 'vue'
import { Archive, Brain, ChevronDown, Clock4, History, Lock, Plus, RotateCcw, Search, Unlock, X } from '@lucide/vue'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import SingleSelect from '@/components/SingleSelect.vue'
import BotMemoryEditor from './BotMemoryEditor.vue'
import BotMemoryDetails from './BotMemoryDetails.vue'
import { activeMemory, scopeLabel, memoryDraft, resolveScope, scopeOptions, type MemoryChange, type MemoryDraft } from '../schemas/memory'
import HelpTip from '@/components/HelpTip.vue'
import { ApiError, errorMessage } from '@/services/workbench'
import {
  botPermissions, botPermissionLabels, botPermissionDescriptions, batchReviewBotMemories, getBotConfiguration, updateBotOptions, type BotConfiguration, type BotFolderMode, type BotMemory, type BotOptionsChange,
  botRoleSkillText, type BotPermission, type BotProject, type BotProjectBinding, type BotSkill, type BotSkillChoice
} from '@/services/workbench-bots'
import BotMemoryTidyDrawer from './BotMemoryTidyDrawer.vue'

export type PreferenceSection = 'memory' | 'skills' | 'permission' | 'folders' | 'projectBinding'
export interface PreferenceDraft {
  projectId?: string
  projectBinding?: BotProjectBinding
  memory?: MemoryDraft
  permission?: BotPermission
  folders?: Record<string, { mode: BotFolderMode; directories: string[] }>
  skills?: Record<string, BotSkillChoice>
}

const props = defineProps<{
  assistantId: string; profile?: string; section: PreferenceSection; projects: BotProject[]; currentProject?: string; settingsProject?: string; readOnly?: boolean
}>()
const emit = defineEmits<{ changed: []; openFolders: []; source: [conversation: string, round?: string] }>()
const draft = defineModel<PreferenceDraft>('draft', { required: true })
const uid = useId()
const data = shallowRef<BotConfiguration>()
const projectId = computed(() => props.settingsProject ?? '')
const directory = ref('')
const busy = defineModel<boolean>('saving', { default: false })
const loading = shallowRef(false)
const notice = shallowRef('')
const affected = shallowRef<string[]>([])
const loadError = shallowRef('')
const reload = ref(0)
const confirmDeleteMemoryId = shallowRef('')
const batchSaved = shallowRef(false)
const showArchivedMemories = shallowRef(false)
const showMemoryJournal = shallowRef(false)
const memoryContinuationHint = shallowRef('')
const folderProject = computed(() => props.projects.find(item => item.id === projectId.value))
const configurationProject = computed(() => props.section === 'folders' || props.section === 'skills'
  ? props.settingsProject : undefined)
const configurationDirectory = computed(() => props.section === 'folders' && projectId.value ? directory.value : undefined)
const storedFolder = computed(() => data.value?.options.folders[projectId.value])
const folderDraft = computed(() => draft.value.folders?.[projectId.value]
  ?? { mode: storedFolder.value?.mode ?? 'default', directories: Object.keys(storedFolder.value?.directories ?? {}) })
const projectSkills = computed(() => data.value?.skills.filter(skill => skill.projectId === projectId.value) ?? [])
const availableProjectSkills = computed(() => projectSkills.value.filter(skill => skill.available).length)
const skillSearch = shallowRef('')
const selectedSkillsOpen = shallowRef(true)
const unselectedSkillsOpen = shallowRef(true)

function isSkillDrifted(skill: BotSkill): boolean {
  return Boolean(skill.reason?.startsWith('技能内容已更新'))
}

function isSkillRestricted(skill: BotSkill): boolean {
  return skill.suppressedByWorkbench === true || (!skill.available && !isSkillDrifted(skill))
}

function sortSkillsDefault(list: BotSkill[]): BotSkill[] {
  const rank = (skill: BotSkill): number => {
    if (isSkillDrifted(skill)) return 0
    if (!isSkillRestricted(skill)) return 1
    return 2
  }
  return [...list].sort((a, b) => {
    const diff = rank(a) - rank(b)
    if (diff !== 0) return diff
    return a.name.localeCompare(b.name, 'zh-CN', { sensitivity: 'base' })
  })
}

const filteredSkills = computed(() => {
  const list = data.value?.skills ?? []
  const q = skillSearch.value.trim().toLowerCase()
  if (!q) return list
  return list.filter(skill =>
    skill.name.toLowerCase().includes(q) ||
    skill.description.toLowerCase().includes(q) ||
    skill.source.toLowerCase().includes(q),
  )
})

const skillGroups = computed(() => {
  const selected: BotSkill[] = []
  const unselected: BotSkill[] = []
  for (const skill of filteredSkills.value) {
    // Group by persisted selection state so toggling checkboxes before saving never causes items to jump mid-click
    if (skill.enabled && !skill.suppressedByWorkbench) {
      selected.push(skill)
    } else {
      unselected.push(skill)
    }
  }
  return [
    { key: 'selected' as const, label: '已选技能', items: sortSkillsDefault(selected) },
    { key: 'unselected' as const, label: '未选技能', items: sortSkillsDefault(unselected) },
  ]
})

function isSkillChecked(skill: BotSkill): boolean {
  if (skill.suppressedByWorkbench) return false
  return draft.value.skills?.[skill.id]?.enabled ?? skill.enabled
}

function skillPendingBadge(skill: BotSkill): string {
  const pending = draft.value.skills?.[skill.id]
  if (!pending) return ''
  if (pending.enabled !== skill.enabled) return pending.enabled ? '待启用' : '待取消'
  if (isSkillDrifted(skill)) return '待采用新版'
  return '待保存'
}

function skillMetaText(skill: BotSkill): string {
  const parts = [
    skill.source === 'user' ? '全局 (~/.agents/skills)' : skill.source,
    skill.fingerprint.slice(0, 8),
  ]
  if (skill.suppressedByWorkbench) parts.push('已由工作台内置纪律接管')
  else if (skill.reason) parts.push(skill.reason)
  return parts.join(' · ')
}

const visibleSkillChanges = computed(() => Object.fromEntries(
  Object.entries(draft.value.skills ?? {}).filter(([id]) => data.value?.skills.some(skill => skill.id === id)),
))
const skillsChanged = computed(() => Object.keys(visibleSkillChanges.value).length > 0)
const skillsChangedCount = computed(() => Object.keys(visibleSkillChanges.value).length)
const memorySearch = shallowRef('')
const memoryFilter = shallowRef('all')
const memoryFilters = [
  { value: 'all', label: '全部记忆' },
  { value: 'pending', label: '待确认' },
  { value: 'assistant', label: '通用偏好' },
  { value: 'project', label: '工程私用' },
  { value: 'correction', label: '纠错经验' },
  { value: 'conflict', label: '冲突与待核对' },
  { value: 'archived', label: '已停用' },
]
const matchingMemories = computed(() => {
  const q = memorySearch.value.trim().toLowerCase()
  return (data.value?.options.memories ?? []).filter(row => !q || [
    row.topic, row.text, ...row.aliases ?? [], ...row.pathPrefixes ?? [], scopeLabel(row, props.projects),
  ].join(' ').toLowerCase().includes(q))
})
function groupFor(row: BotMemory) {
  if (row.archived || row.state === 'ignored' || row.supersededBy) return 'archived'
  if (row.reviewStatus === 'recheck' || row.intent || (row.state === 'candidate' && row.category === 'correction' && !row.lastVerifiedAt)) return 'conflict'
  if (row.state === 'candidate') return 'pending'
  return row.category === 'correction' ? 'correction' : row.scope
}
const memoryGroups = computed(() => memoryFilters.slice(1, -1)
  .filter(group => memoryFilter.value === 'all' || memoryFilter.value === group.value)
  .map(group => ({ label: group.label, entries: matchingMemories.value.filter(row => groupFor(row) === group.value) }))
  .filter(group => group.entries.length))
const archivedMemories = computed(() =>
  ['all', 'archived'].includes(memoryFilter.value) ? matchingMemories.value.filter(row => groupFor(row) === 'archived') : [],
)
watch([memoryFilter, memorySearch], () => {
  showArchivedMemories.value = memoryFilter.value === 'archived'
  checked.value = []
})
const memoryBudget = computed(() => data.value?.memoryBudget ?? {
  residentLines: 0, residentBytes: 0, maxLines: 200, maxBytes: 24 * 1024, warning: false, exceeded: false,
})
const memoryJournal = computed(() => data.value?.memoryJournal ?? [])
const activeMemoryCount = computed(() =>
  data.value?.activeMemoryCount ?? (data.value?.options.memories.filter(activeMemory).length ?? 0),
)
const maxMemoryEntries = computed(() => data.value?.maxMemoryEntries ?? 64)
const suppressionCount = computed(() => data.value?.suppressionCount ?? 0)
const memoryLinePercent = computed(() =>
  Math.min(100, Math.round((memoryBudget.value.residentLines / Math.max(1, memoryBudget.value.maxLines)) * 100)),
)
const memoryBytePercent = computed(() =>
  Math.min(100, Math.round((memoryBudget.value.residentBytes / Math.max(1, memoryBudget.value.maxBytes)) * 100)),
)
const permission = computed(() => draft.value.permission ?? data.value?.options.permission ?? 'requestEdit')
const projectBinding = computed(() => draft.value.projectBinding ?? data.value?.options.projectBinding ?? { enabled: true, projectId: null })
const currentProjectName = computed(() => props.projects.find(project => project.id === props.currentProject)?.name)
const boundProjectMissing = computed(() => Boolean(projectBinding.value.projectId &&
  !props.projects.some(project => project.id === projectBinding.value.projectId)))
async function saveBinding() {
  if (await save({ action: 'projectBinding', ...projectBinding.value })) delete draft.value.projectBinding
}

watch([() => props.assistantId, projectId], () => {
  directory.value = ''
  skillSearch.value = ''
  memoryContinuationHint.value = ''
  confirmDeleteMemoryId.value = ''
  batchSaved.value = false
  memorySearch.value = ''
  memoryFilter.value = 'all'
})
watch([() => props.assistantId, configurationProject, configurationDirectory, reload], ([id, project, path], previous, cleanup) => {
  const controller = new AbortController()
  cleanup(() => controller.abort())
  if (id !== previous[0] || project !== previous[1]) data.value = undefined
  loadError.value = ''
  loading.value = true
  void getBotConfiguration(id, project, path, controller.signal)
    .then(value => { if (!controller.signal.aborted) data.value = value })
    .catch(cause => { if (!controller.signal.aborted) loadError.value = errorMessage(cause) })
    .finally(() => { if (!controller.signal.aborted) loading.value = false })
}, { immediate: true })

async function save(change: BotOptionsChange) {
  if (props.readOnly || !data.value || busy.value || loading.value) return false
  const id = props.assistantId
  notice.value = ''
  affected.value = []
  busy.value = true
  try {
    const options = await updateBotOptions(id, data.value.options.revision, change)
    if (props.assistantId === id && data.value) {
      data.value = { ...data.value, options }
      notice.value = '设置已保存'
      reload.value++
    }
    emit('changed')
    return true
  } catch (cause) {
    if (props.assistantId === id) {
      notice.value = errorMessage(cause)
      if (cause instanceof ApiError && typeof cause.context.conversations === 'string') {
        affected.value = cause.context.conversations.split(',').filter(Boolean)
      }
      reload.value++
    }
    return false
  } finally { busy.value = false }
}
const editor = useTemplateRef<InstanceType<typeof BotMemoryEditor>>('editor')
const legacy = computed(() => matchingMemories.value.filter(row => row.legacy && groupFor(row) === 'pending'
  && ['all', 'pending'].includes(memoryFilter.value)))
const checked = shallowRef<string[]>([])
const batchChoice = shallowRef('')
const batchOptions = computed(() => [...scopeOptions(props.projects), { value: 'archive', label: '归档 · 不用于单聊' }])
watch([batchSaved, () => props.assistantId, () => data.value?.options.revision], () => {
  checked.value = []
  batchChoice.value = ''
})

async function batchReview() {
  const options = data.value?.options
  const scope = batchChoice.value === 'archive' ? { scope: 'archive' as const } : resolveScope(batchChoice.value, props.projects)
  if (busy.value || loading.value || props.readOnly || !options || !scope || !checked.value.length) return
  const assistantId = props.assistantId
  const ids = checked.value
  busy.value = true
  notice.value = ''
  memoryContinuationHint.value = ''
  try {
    await batchReviewBotMemories(assistantId, { revision: options.revision, ids, ...scope })
    if (assistantId === props.assistantId) {
      memoryContinuationHint.value = `已${scope.scope === 'archive' ? '归档' : '确认'} ${ids.length} 条记忆。`
      checked.value = []
      batchSaved.value = false
    }
    emit('changed')
  } catch (err) {
    if (assistantId === props.assistantId) notice.value = errorMessage(err)
  } finally {
    reload.value++
    busy.value = false
  }
}

function editMemory(row?: BotMemory) {
  if (!data.value || props.readOnly || draft.value.memory) return
  draft.value.memory = memoryDraft(data.value.options, row, props.currentProject, memoryBudget.value.exceeded)
  void nextTick(() => editor.value?.$el.scrollIntoView({ block: 'nearest' }))
}

async function saveMemory(change: MemoryChange) {
  if (draft.value.memory?.baseRevision !== data.value?.options.revision) return
  const assistantId = props.assistantId
  const forget = data.value?.options.memories.find(row => row.id === change.id)?.intent === 'forget'
  if (await save(change) && assistantId === props.assistantId && draft.value.memory?.id === change.id) {
    delete draft.value.memory
    memoryContinuationHint.value = forget ? '已遗忘目标记忆。' : change.sensitiveRetraction
      ? '已撤回敏感内容，请新建干净单聊继续。'
      : '已更新个人记忆。后续单聊将按确认的范围和当前开关使用。'
  }
}
async function toggleLockMemory(row: BotMemory) {
  if (await save({ action: 'lockMemory', id: row.id, locked: !row.locked })) {
    memoryContinuationHint.value = !row.locked
      ? '已锁定该条强约束记忆（记忆体检与精简将 100% 豁免）。'
      : '已解锁该条个人记忆。'
  }
}
async function handleClearSuppressions() {
  if (await save({ action: 'clearMemorySuppressions' })) {
    memoryContinuationHint.value = '已清除 30 天退场/拒绝抑重记录，后续 /learn 可重新提取相关候选。'
  }
}
async function archiveMemoryItem(row: BotMemory) {
  if (await save({ action: 'archiveMemory', id: row.id })) {
    memoryContinuationHint.value = '已归档该条个人记忆。建议新建单聊使原生续接会话干净生效。'
  }
}
async function restoreMemoryItem(row: BotMemory) {
  if (await save({ action: 'restoreMemory', id: row.id })) {
    memorySearch.value = ''
    memoryFilter.value = row.category === 'correction' && !row.lastVerifiedAt ? 'conflict' : 'pending'
    memoryContinuationHint.value = '已恢复到待审核列表。请核对内容和适用范围，确认后才会生效。'
  }
}
async function handleUndoMemory() {
  if (await save({ action: 'undoMemory' })) {
    memoryContinuationHint.value = '已执行 LIFO 回滚（若常驻超预算已自动降为按专题召回）。建议新建单聊使原生续接会话干净生效。'
  }
}
async function savePermission() {
  if (await save({ action: 'permission', permission: permission.value })) delete draft.value.permission
}
function setFolder(value: Partial<typeof folderDraft.value>) {
  draft.value.folders = { ...draft.value.folders, [projectId.value]: { ...folderDraft.value, ...value } }
}
function selectDirectory(path: string, include: boolean) {
  const paths = folderDraft.value.directories
  setFolder({ directories: include ? [...new Set([...paths, path])] : paths.filter(entry => entry !== path) })
}
async function saveFolders() {
  const project = projectId.value
  if (await save({ action: 'folders', projectId: project, ...folderDraft.value })) delete draft.value.folders?.[project]
}
function changeSkill(skill: BotSkill, enabled: boolean) {
  if (!isSkillDrifted(skill) && enabled === skill.enabled) {
    if (draft.value.skills && skill.id in draft.value.skills) {
      const next = { ...draft.value.skills }
      delete next[skill.id]
      draft.value.skills = Object.keys(next).length ? next : undefined
    }
    return
  }
  draft.value.skills = { ...draft.value.skills, [skill.id]: { enabled, fingerprint: skill.fingerprint, name: skill.name } }
}
async function forgetMemoryItem(row: BotMemory) {
  if (row.state === 'saved' && confirmDeleteMemoryId.value !== row.id) {
    confirmDeleteMemoryId.value = row.id
    return
  }
  confirmDeleteMemoryId.value = ''
  if (await save({ action: 'forgetMemory', id: row.id })) {
    memoryContinuationHint.value = '已移除该条个人记忆。'
  }
}
function cancelPermission() {
  delete draft.value.permission
}
function cancelFolders() {
  if (draft.value.folders) {
    const next = { ...draft.value.folders }
    delete next[projectId.value]
    draft.value.folders = Object.keys(next).length ? next : undefined
  }
}
function clearSkillChanges(changes: Record<string, BotSkillChoice> = visibleSkillChanges.value) {
  const remaining = { ...draft.value.skills }
  for (const id of Object.keys(changes)) delete remaining[id]
  draft.value.skills = Object.keys(remaining).length ? remaining : undefined
}
async function saveSkills() {
  const choices = visibleSkillChanges.value
  if (await save({ action: 'skills', choices })) clearSkillChanges(choices)
}
</script>

<template>
  <div class="bot-fields bot-preferences">
    <div v-if="(section === 'folders' || section === 'skills') && projects.length" class="space-y-1.5">
      <Label :for="uid + '-project'">登记工程</Label>
      <Select :model-value="projectId" :disabled="busy" @update:model-value="draft.projectId = String($event)">
        <SelectTrigger :id="uid + '-project'" class="w-full"><SelectValue placeholder="选择登记工程" /></SelectTrigger>
        <SelectContent><SelectItem v-for="project in projects" :key="project.id" :value="project.id">{{ project.name }}</SelectItem></SelectContent>
      </Select>
    </div>
    <p v-if="loading" role="status" class="muted">正在核对设置…</p>
    <p v-if="loadError" role="status" class="bot-notice">{{ loadError }}
      <Button type="button" variant="ghost" size="sm" @click="reload++">重新读取</Button>
    </p>
    <template v-if="data">
      <fieldset v-if="section === 'memory'" class="bot-fields min-w-0" :disabled="readOnly">
        <div class="bot-ui-surface p-3 space-y-2.5" data-glass-surface>
          <div class="bot-inline-choice">
            <Checkbox :id="uid + '-enabled'" :model-value="data.options.memoryEnabled" :disabled="busy || loading"
              @update:model-value="save({ action: 'memoryEnabled', enabled: $event === true })" />
            <Brain :size="14" class="shrink-0 text-[#3e6ae1]" aria-hidden="true" />
            <Label :for="uid + '-enabled'" class="cursor-pointer font-medium">在后续单聊使用记忆</Label>
          </div>
          <p v-if="!data.options.memoryEnabled" class="text-xs text-muted-foreground">已暂停读取个人记忆和新增候选，仍可在此维护。历史引用和近况设置不受影响。</p>
          <div class="bot-inline-choice border-t border-border/50 pt-2">
            <Checkbox :id="uid + '-recent-work'" :model-value="data.options.recentWorkEnabled !== false" :disabled="busy || loading"
              @update:model-value="save({ action: 'recentWorkEnabled', enabled: $event === true })" />
            <Clock4 :size="14" class="shrink-0 text-[#3e6ae1]" aria-hidden="true" />
            <Label :for="uid + '-recent-work'" class="cursor-pointer font-medium">新会话首轮注入 48 小时近况工作简报</Label>
          </div>
        </div>

        <div
          class="bot-ui-surface p-3.5 space-y-2.5"
          :data-tone="memoryBudget.exceeded ? 'danger' : memoryBudget.warning ? 'warn' : 'brand'"
          data-glass-surface
          aria-label="个人记忆常驻预算"
        >
          <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
            <strong class="font-semibold text-foreground">常驻注入预算</strong>
            <span class="bot-ui-pill" :data-tone="memoryBudget.exceeded ? 'danger' : memoryBudget.warning ? 'warn' : 'neutral'">
              活跃 {{ activeMemoryCount }}/{{ maxMemoryEntries }} 条 ·
              {{ memoryBudget.residentLines }}/{{ memoryBudget.maxLines }} 行 ·
              {{ (memoryBudget.residentBytes / 1024).toFixed(1) }}/{{ (memoryBudget.maxBytes / 1024).toFixed(0) }} KiB
            </span>
          </div>
          <div class="bot-ui-meter">
            <div
              class="bot-ui-meter-fill"
              :data-tone="memoryBudget.exceeded ? 'danger' : memoryBudget.warning ? 'warn' : 'brand'"
              :style="{ width: `${Math.min(100, Math.max(activeMemoryCount > 0 ? 4 : 0, Math.max(memoryLinePercent, memoryBytePercent)))}%` }"
            />
          </div>
          <p v-if="memoryBudget.exceeded" class="text-xs text-destructive" role="status">
            常驻体积已超限，请核对适用范围，归档旧条目或改为按专题召回。
          </p>
          <p v-else-if="memoryBudget.warning" class="text-xs text-amber-800" role="status">
            已达 80% 温和预警线，建议运行按需「记忆体检」或将低频条目降为按专题召回。
          </p>
          <div class="flex flex-wrap items-center gap-1.5 pt-0.5">
            <Button type="button" variant="outline" size="sm" :disabled="!!draft.memory || busy || loading" @click="editMemory()">
              <Plus :size="13" aria-hidden="true" />
              <span>新增记忆</span>
            </Button>
            <Button v-if="activeMemoryCount" type="button" variant="outline" size="sm" :disabled="!!draft.memory || busy || loading" @click="batchSaved = !batchSaved">
              {{ batchSaved ? '退出批量管理' : '批量管理已保存记忆' }}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              :disabled="busy || loading || !memoryJournal.length"
              @click="handleUndoMemory"
            >
              <RotateCcw :size="12" aria-hidden="true" />
              <span>LIFO 回滚（Undo）</span>
            </Button>
            <Button
              v-if="memoryJournal.length"
              type="button"
              variant="ghost"
              size="sm"
              @click="showMemoryJournal = !showMemoryJournal"
            >
              <History :size="12" aria-hidden="true" />
              <span>{{ showMemoryJournal ? '收起流水' : `流水 (${memoryJournal.length})` }}</span>
            </Button>
            <Button
              v-if="suppressionCount > 0"
              type="button"
              variant="ghost"
              size="sm"
              :disabled="busy || loading"
              @click="handleClearSuppressions"
            >
              清除抑重 ({{ suppressionCount }})
            </Button>
          </div>
          <BotMemoryTidyDrawer
            scope="personal" :read-only="readOnly" :projects="projects" :key="assistantId"
            :owner-id="assistantId"
            :warning="memoryBudget.warning || memoryBudget.exceeded"
            @applied="msg => { memoryContinuationHint = msg; reload++; emit('changed') }"
          />
        </div>

        <Transition name="bot-panel-reveal">
          <p v-if="memoryContinuationHint" role="status" class="bot-notice">{{ memoryContinuationHint }}</p>
        </Transition>

        <Transition name="bot-panel-reveal">
          <div v-if="showMemoryJournal && memoryJournal.length" class="bot-ui-surface p-3 space-y-1.5 text-xs">
            <strong class="font-semibold">不可变变更流水（最近 {{ Math.min(memoryJournal.length, 10) }} 条）</strong>
            <ul class="space-y-1">
              <li v-for="entry in memoryJournal.slice(0, 10)" :key="entry.id" class="flex items-center justify-between gap-2 text-muted-foreground">
                <span class="truncate">rev {{ entry.revision }} · {{ entry.summary }}</span>
                <time class="shrink-0 tabular-nums">{{ new Date(entry.createdAt).toLocaleString('zh-CN') }}</time>
              </li>
            </ul>
          </div>
        </Transition>

        <div class="flex flex-wrap items-center gap-2">
          <Input v-model="memorySearch" class="h-8 min-w-32 flex-1" type="search" placeholder="搜索记忆、专题、别名或工程" aria-label="搜索个人记忆" />
          <SingleSelect v-model="memoryFilter" class="w-36" :options="memoryFilters" aria-label="按记忆分组筛选" />
        </div>
        <p v-if="!memoryGroups.length && !archivedMemories.length" class="text-xs text-muted-foreground">没有符合条件的记忆</p>
        <BotMemoryEditor v-if="draft.memory && !readOnly" ref="editor" v-model="draft.memory"
          :options="data.options" :projects="projects" :busy="busy || loading"
          @cancel="delete draft.memory" @save="saveMemory" />
        <div v-if="(batchSaved || legacy.length) && !readOnly" class="bot-ui-surface p-3 space-y-2 text-xs">
          <p v-if="batchSaved">勾选已保存的记忆后统一调整范围或归档。更改范围可能使旧会话失效。</p>
          <p v-else>旧记忆尚未生效。勾选后统一确认适用范围或归档。</p>
          <div v-if="!batchSaved" class="bot-inline-choice">
            <Checkbox :id="uid + '-legacy'" :model-value="checked.length === legacy.length" :disabled="busy || loading"
              @update:model-value="checked = $event === true ? legacy.map(m => m.id) : []" />
            <Label :for="uid + '-legacy'">全选旧记忆（{{ checked.length }}/{{ legacy.length }}）</Label>
          </div>
          <div class="flex items-center gap-2">
            <SingleSelect v-model="batchChoice" class="min-w-0 flex-1" :options="batchOptions" placeholder="选择范围或归档" :aria-label="batchSaved ? '批量处理已保存记忆' : '批量处理旧记忆'" :disabled="busy || loading" />
            <Button type="button" size="sm" :disabled="!batchChoice || !checked.length || !!draft.memory || busy || loading" @click="batchReview">
              {{ batchChoice === 'archive' ? '确认归档' : '确认范围' }}{{ batchSaved ? ' (' + checked.length + ')' : '' }}
            </Button>
          </div>
        </div>

        <section v-for="group in memoryGroups" :key="group.label" class="bot-preference-group space-y-2">
          <div class="flex items-center justify-between gap-2">
            <h4 class="text-xs font-semibold text-foreground/90">{{ group.label }} · {{ group.entries.length }} 条</h4>
          </div>
          <p v-if="!group.entries.length" class="rounded-lg border border-dashed border-border/80 px-3 py-2 text-xs text-muted-foreground">暂无记录</p>
          <TransitionGroup v-else name="bot-list-flow" tag="div" class="space-y-2">
            <div
              v-for="row in group.entries"
              :key="row.id"
              class="bot-ui-row p-3 space-y-2"
              :data-locked="row.locked ? 'true' : undefined"
              :data-candidate="row.state === 'candidate' ? 'true' : undefined"
            >
              <div class="flex flex-wrap items-center gap-1.5 text-xs">
                <Checkbox v-if="!readOnly && (batchSaved ? activeMemory(row) : row.legacy && row.state === 'candidate')"
                  :aria-label="'选择记忆 ' + row.text.slice(0, 32)"
                  :model-value="checked.includes(row.id)" :disabled="busy || loading"
                  @update:model-value="checked = $event === true ? [...checked, row.id] : checked.filter(id => id !== row.id)" />
                <span class="bot-ui-pill" data-tone="neutral">{{ row.topic || '默认' }}</span>
                <span class="bot-ui-pill" :data-tone="row.pinned === false ? 'warn' : 'brand'">
                  {{ row.pinned === false ? '按专题召回' : '常驻注入' }}
                </span>
                <span v-if="row.locked" class="bot-ui-pill" data-tone="brand">
                  <Lock :size="10" aria-hidden="true" />已锁定
                </span>
              </div>
              <BotMemoryDetails :row="row" :projects="projects" link-sources @source="(id, round) => emit('source', id, round)" />
              <p class="text-[12.5px] leading-relaxed text-foreground break-words whitespace-pre-wrap">{{ row.text }}</p>
              <div class="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                <small class="text-[11px] tabular-nums text-muted-foreground">{{ new Date(row.updatedAt).toLocaleString('zh-CN') }}</small>
                <div class="flex flex-wrap items-center gap-1">
                  <Button v-if="!row.sourceRefs?.length && row.conversationId && row.roundId" type="button" variant="link" size="sm" class="h-7 min-h-7 px-1.5 text-xs"
                    @click="emit('source', row.conversationId, row.roundId)">查看来源</Button>
                  <Button v-if="row.state === 'saved'" type="button" variant="ghost" size="sm" class="h-7 min-h-7 px-2 text-xs" :disabled="busy || loading"
                    @click="toggleLockMemory(row)">
                    <Unlock v-if="row.locked" :size="12" aria-hidden="true" /><Lock v-else :size="12" aria-hidden="true" />
                    {{ row.locked ? '解锁' : '锁定' }}
                  </Button>
                  <Button type="button" variant="outline" size="sm" class="h-7 min-h-7 px-2.5 text-xs" :disabled="busy || loading || !!draft.memory" @click="editMemory(row)">
                    {{ row.state === 'candidate' ? '审核' : '编辑' }}
                  </Button>
                  <Button v-if="row.state === 'saved'" type="button" variant="ghost" size="sm" class="h-7 min-h-7 px-2 text-xs" :disabled="busy || loading"
                    @click="archiveMemoryItem(row)">归档</Button>
                  <template v-if="row.state === 'saved' && confirmDeleteMemoryId === row.id">
                    <Button type="button" variant="destructive" size="sm" class="h-7 min-h-7 px-2 text-xs" :disabled="busy || loading"
                      @click="forgetMemoryItem(row)">确认遗忘</Button>
                    <Button type="button" variant="ghost" size="sm" class="h-7 min-h-7 px-2 text-xs" @click="confirmDeleteMemoryId = ''">取消</Button>
                  </template>
                  <Button v-else type="button" variant="ghost" size="sm" class="h-7 min-h-7 px-2 text-xs text-muted-foreground hover:text-destructive" :disabled="busy || loading"
                    @click="forgetMemoryItem(row)">{{ row.state === 'candidate' ? '忽略' : '遗忘' }}</Button>
                </div>
              </div>
            </div>
          </TransitionGroup>
        </section>

        <section v-if="archivedMemories.length" class="bot-preference-group space-y-2 border-t border-border/60 pt-2">
          <Button type="button" variant="ghost" size="sm" class="w-full justify-between px-2 text-xs text-muted-foreground" @click="showArchivedMemories = !showArchivedMemories">
            <span class="inline-flex items-center gap-1.5">
              <Archive :size="13" aria-hidden="true" />
              <span>{{ showArchivedMemories ? '收起已停用记忆' : `已停用记忆 · ${archivedMemories.length} 条` }}</span>
            </span>
            <ChevronDown
              :size="14"
              aria-hidden="true"
              class="transition-transform duration-200"
              :class="showArchivedMemories ? 'rotate-180' : ''"
            />
          </Button>
          <Transition name="bot-panel-reveal">
            <div v-if="showArchivedMemories" class="space-y-1.5">
              <div v-for="row in archivedMemories" :key="row.id" class="bot-ui-row p-2.5 opacity-80">
                <div class="mb-1 flex items-center gap-1.5 text-[11px] text-muted-foreground">
                  <span class="bot-ui-pill" data-tone="neutral">{{ row.topic || '默认' }}</span>
                  <span v-if="!row.lifecycleStatus || row.lifecycleStatus === 'archived'">已归档</span>
                  <Button v-if="row.archived && !row.supersededBy && row.lifecycleStatus !== 'superseded'
                    && (row.state !== 'ignored' || row.reviewStatus === 'confirmed' || row.reviewStatus === 'recheck')"
                    type="button" size="sm" variant="outline" class="ml-auto" :disabled="busy || loading || readOnly"
                    @click="restoreMemoryItem(row)">恢复到待审核</Button>
                </div>
                <BotMemoryDetails :row="row" :projects="projects" link-sources @source="(id, round) => emit('source', id, round)" />
                <p class="text-xs break-words whitespace-pre-wrap text-foreground/80">{{ row.text }}</p>
              </div>
            </div>
          </Transition>
        </section>
      </fieldset>
      <template v-else-if="section === 'projectBinding'">
        <div class="bot-preference-card space-y-3">
          <Label :for="uid + '-binding'">默认项目</Label>
          <Select :model-value="projectBinding.projectId ?? 'standalone'" :disabled="readOnly || busy || loading"
            @update:model-value="draft.projectBinding = { ...projectBinding, projectId: $event === 'standalone' ? null : String($event) }">
            <SelectTrigger :id="uid + '-binding'" size="mini" class="w-full"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="standalone">未设置默认项目</SelectItem>
              <SelectItem v-if="boundProjectMissing && projectBinding.projectId" :value="projectBinding.projectId" disabled>
                {{ projectBinding.projectId }} · 不可用
              </SelectItem>
              <SelectItem v-for="project in projects" :key="project.id" :value="project.id">{{ project.name }}</SelectItem>
            </SelectContent>
          </Select>
          <div class="bot-inline-choice">
            <Checkbox :id="uid + '-inherit'" :model-value="projectBinding.enabled" :disabled="readOnly || busy || loading"
              @update:model-value="draft.projectBinding = { ...projectBinding, enabled: $event === true }" />
            <Label :for="uid + '-inherit'">新会话使用绑定项目</Label>
          </div>
          <p v-if="currentProjectName" class="muted">当前会话 · {{ currentProjectName }}</p>
          <p class="muted">{{ boundProjectMissing ? '绑定项目当前不可用，请重新选择。' : '默认项目用于新建单聊。' }}</p>
        </div>
        <div v-if="!readOnly" class="flex flex-wrap justify-end gap-2">
          <Button v-if="draft.projectBinding" type="button" variant="outline" :disabled="busy" @click="delete draft.projectBinding">取消修改</Button>
          <Button type="button" :disabled="!draft.projectBinding || busy || loading" @click="saveBinding">保存绑定</Button>
        </div>
      </template>
      <template v-else-if="section === 'permission'">
        <RadioGroup :model-value="permission" aria-label="助手访问权限" orientation="vertical" :disabled="readOnly || busy || loading"
          @update:model-value="draft.permission = $event as BotPermission">
          <Label v-for="mode in botPermissions" :key="mode" class="bot-inline-choice items-start"
            :class="{ 'opacity-50': props.profile === 'review' && mode === 'fullAccess' }">
            <RadioGroupItem :value="mode" :disabled="props.profile === 'review' && mode === 'fullAccess'" />
            <span>{{ botPermissionLabels[mode] }}<span class="muted block text-xs">{{ botPermissionDescriptions[mode] }}<template v-if="props.profile === 'review' && mode === 'fullAccess'">（代码审查助手权限上限为按次审批修改，禁止设为完全访问）</template></span></span>
          </Label>
        </RadioGroup>
        <p class="muted">新会话默认采用此档，可在运行设置降低权限。</p>
        <div v-if="!readOnly" class="flex flex-wrap gap-2">
          <Button v-if="draft.permission" type="button" variant="outline" :disabled="busy || loading" @click="cancelPermission">取消修改</Button>
          <Button type="button" :disabled="!draft.permission || busy || loading" @click="savePermission">保存权限</Button>
        </div>
        <div class="bot-preference-card mt-3 space-y-1.5 border-t border-border pt-3">
          <div class="bot-inline-choice">
            <Checkbox
              :id="uid + '-default-sandbox'"
              :model-value="Boolean(data.options.defaultSandbox)"
              :disabled="readOnly || busy || loading"
              @update:model-value="save({ action: 'sandbox', enabled: $event === true })"
            />
            <Label :for="uid + '-default-sandbox'" class="cursor-pointer font-medium">默认启用安全沙箱隔离</Label>
          </div>
          <p class="muted text-xs leading-relaxed">
            开启后，该助手新建的单聊、交付任务默认在 OS 安全沙箱中运行，且在频道中由该助手接手时自动按安全沙箱执行，全部扩展与外部 MCP 将停用。不改写已存在的存量单聊。
          </p>
        </div>
      </template>
      <template v-else-if="section === 'folders'">
        <p v-if="!folderProject" class="muted">请选择登记工程。</p>
        <template v-else>
          <p class="muted break-all">{{ folderProject.rootPath }}</p>
          <p class="muted">这里保存助手在该工程的访问范围。会话使用哪个工程，在「运行设置」中选择。</p>
          <p v-if="storedFolder?.review" class="bot-notice">待核对关闭：复制或对话提案预设的目录范围须重新核对并保存后方可生效。</p>
          <RadioGroup :model-value="folderDraft.mode" aria-label="目录访问范围" orientation="vertical"
            @update:model-value="setFolder({ mode: $event as BotFolderMode })">
            <Label class="bot-inline-choice"><RadioGroupItem value="default" />工程默认范围</Label>
            <Label class="bot-inline-choice"><RadioGroupItem value="selected" />仅选定文件夹</Label>
            <Label class="bot-inline-choice"><RadioGroupItem value="blocked" />禁止访问工程文件</Label>
          </RadioGroup>
          <template v-if="folderDraft.mode === 'selected'">
            <p v-if="!folderDraft.directories.length" class="muted">没有有效目录时，关闭工程文件访问。</p>
            <ul class="bot-directory-list" aria-label="已选目录">
              <li v-for="path in folderDraft.directories" :key="path">
                <span class="break-all">{{ path }}{{ data.scope.unavailable.includes(path) ? ' · 已失效' : '' }}</span>
                <Button type="button" variant="ghost" size="sm" @click="selectDirectory(path, false)">移出</Button>
              </li>
            </ul>
            <p class="muted break-all">{{ directory || '工程根目录' }}</p>
            <Button v-if="directory" type="button" variant="ghost" size="sm" @click="directory = directory.split('/').slice(0, -1).join('/')">返回上级</Button>
            <ul class="bot-directory-list" aria-label="可选目录">
              <li v-for="path in data.directories" :key="path">
                <Label class="bot-inline-choice">
                  <Checkbox :model-value="folderDraft.directories.includes(path)" @update:model-value="selectDirectory(path, $event === true)" />
                  <span class="break-all">{{ path.split('/').at(-1) }}</span>
                </Label>
                <Button type="button" variant="ghost" size="sm" @click="directory = path">打开</Button>
              </li>
            </ul>
          </template>
          <div class="flex flex-wrap gap-2">
            <Button v-if="draft.folders?.[projectId]" type="button" variant="outline" :disabled="busy || loading" @click="cancelFolders">取消修改</Button>
            <Button type="button" :disabled="busy || loading" @click="saveFolders">保存文件夹</Button>
          </div>
        </template>
      </template>
      <template v-else>
        <div class="space-y-2.5 text-xs">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex flex-wrap items-center gap-1.5 text-muted-foreground">
              <template v-if="folderProject">
                <span v-if="!data.scope.reason && projectSkills.length">
                  工程技能 {{ projectSkills.length }}（可用 {{ availableProjectSkills }}）
                </span>
                <span v-else-if="!data.scope.reason">该工程未发现可分配技能</span>
              </template>
              <span v-else>登记工程后可查看工程技能</span>
              <HelpTip
                v-if="data.roleSkill"
                title="角色默认技能说明"
                :text="botRoleSkillText(data.roleSkill)"
                label="查看角色技能说明"
              />
              <HelpTip
                v-if="folderProject && projectId !== currentProject"
                :text="`要在会话中使用这些技能，请在新会话的「运行设置」中关联 ${folderProject.name}。`"
                label="查看工程关联提示"
              />
            </div>
            <div class="flex items-center gap-1.5">
              <Checkbox
                :id="uid + '-global-skills'"
                :model-value="Boolean(data.options.includeGlobalSkills)"
                :disabled="busy || loading"
                @update:model-value="save({ action: 'includeGlobalSkills', enabled: $event === true })"
              />
              <Label :for="uid + '-global-skills'" class="text-xs font-normal cursor-pointer">全局技能</Label>
              <HelpTip text="开启后可选用 ~/.agents/skills 中的全局技能。" label="查看全局技能说明" />
            </div>
            <div class="flex items-center gap-1.5">
              <Checkbox
                :id="uid + '-bundle-skills'"
                :model-value="Boolean(data.options.includeBundleSkills)"
                :disabled="busy || loading"
                @update:model-value="save({ action: 'includeBundleSkills', enabled: $event === true })"
              />
              <Label :for="uid + '-bundle-skills'" class="text-xs font-normal cursor-pointer">CLI 内置技能</Label>
              <HelpTip text="开启后可从 yss-cli 随包内置的 7 类 Profile 目录只读选用技能；绑定工程存在同名本地技能时自动优先采用工程版本。" label="查看 CLI 内置技能说明" />
            </div>
          </div>

          <div v-if="folderProject && data.scope.reason" class="bot-notice">
            <p>{{ data.scope.reason }}</p>
            <Button type="button" variant="ghost" size="sm" @click="emit('openFolders')">查看目录范围</Button>
          </div>

          <div v-if="(data.skills.length > 8)" class="relative">
            <Search
              :size="12"
              class="pointer-events-none absolute top-1/2 left-2 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              v-model="skillSearch"
              size="mini"
              type="text"
              role="searchbox"
              aria-label="搜索技能"
              placeholder="搜索技能名称或简介…"
              style="padding-left: 1.75rem; padding-right: 1.5rem;"
              spellcheck="false"
            />
            <button
              v-if="skillSearch"
              type="button"
              class="absolute top-1/2 right-1.5 -translate-y-1/2 rounded-full p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
              aria-label="清除搜索"
              @click="skillSearch = ''"
            >
              <X :size="11" aria-hidden="true" />
            </button>
          </div>

          <div v-if="data.skills.length" class="space-y-2.5">
            <Collapsible
              v-for="group in skillGroups"
              :key="group.key"
              :open="group.key === 'selected' ? selectedSkillsOpen : unselectedSkillsOpen"
              class="rounded-md border border-border/80 bg-background/60"
              @update:open="val => { if (group.key === 'selected') selectedSkillsOpen = val; else unselectedSkillsOpen = val }"
            >
              <CollapsibleTrigger as-child>
                <button
                  type="button"
                  class="flex w-full items-center justify-between gap-2 px-2.5 py-2 text-left text-xs font-medium hover:bg-accent/40 transition-colors"
                >
                  <span class="flex items-center gap-1.5">
                    <ChevronDown
                      :size="14"
                      class="text-muted-foreground transition-transform"
                      :class="(group.key === 'selected' ? selectedSkillsOpen : unselectedSkillsOpen) ? '' : '-rotate-90'"
                      aria-hidden="true"
                    />
                    <span>{{ group.label }}</span>
                    <Badge variant="secondary" class="h-4 px-1.5 text-[10px] font-normal tabular-nums">
                      {{ group.items.length }}
                    </Badge>
                  </span>
                  <span v-if="group.key === 'selected' && group.items.some(isSkillDrifted)" class="text-[11px] font-normal text-amber-700 dark:text-amber-300">
                    含待核对更新
                  </span>
                </button>
              </CollapsibleTrigger>
              <CollapsibleContent class="border-t border-border/70 divide-y divide-border/50">
                <p v-if="!group.items.length" class="px-3 py-2 text-[11px] text-muted-foreground m-0">
                  {{ skillSearch.trim() ? '无匹配技能' : (group.key === 'selected' ? '暂未启用任何技能' : '所有技能均已启用') }}
                </p>
                <div
                  v-for="skill in group.items"
                  :key="skill.id"
                  class="flex items-center justify-between gap-2 px-2.5 py-1.5 hover:bg-accent/30 transition-colors"
                  :class="isSkillRestricted(skill) ? 'opacity-60' : ''"
                >
                  <Label class="flex min-w-0 flex-1 items-center gap-2 font-normal cursor-pointer">
                    <Checkbox
                      :model-value="isSkillChecked(skill)"
                      :disabled="busy || loading || isSkillRestricted(skill)"
                      class="shrink-0"
                      @update:model-value="changeSkill(skill, $event === true)"
                    />
                    <span class="truncate text-xs font-medium text-foreground">{{ skill.name }}</span>
                  </Label>
                  <div class="flex shrink-0 items-center gap-1.5">
                    <Badge v-if="skillPendingBadge(skill)" variant="default" class="h-4 px-1.5 text-[10px] font-normal">
                      {{ skillPendingBadge(skill) }}
                    </Badge>
                    <Badge v-if="skill.source === 'user'" variant="outline" class="h-4 px-1.5 text-[10px] font-normal text-muted-foreground">
                      全局
                    </Badge>
                    <Badge v-else-if="skill.source.startsWith('CLI Bundle')" variant="outline" class="h-4 px-1.5 text-[10px] font-normal text-primary border-primary/40">
                      CLI Bundle
                    </Badge>
                    <Badge v-if="skill.suppressedByWorkbench" variant="outline" class="h-4 px-1.5 text-[10px] font-normal text-muted-foreground">
                      内置接管
                    </Badge>
                    <Button
                      v-else-if="isSkillDrifted(skill)"
                      type="button"
                      variant="outline"
                      size="sm"
                      class="h-6 px-2 text-[11px] border-amber-500/40 text-amber-700 hover:bg-amber-500/10 dark:text-amber-300"
                      :disabled="busy || loading"
                      @click="changeSkill(skill, isSkillChecked(skill))"
                    >
                      采用新版
                    </Button>
                    <HelpTip
                      mode="popover"
                      :title="skill.name"
                      :text="skill.description || '暂无技能简介。'"
                      :meta="skillMetaText(skill)"
                      :label="`查看 ${skill.name} 详情`"
                    />
                  </div>
                </div>
              </CollapsibleContent>
            </Collapsible>
          </div>

          <div v-if="data.skills.length" class="flex flex-wrap items-center justify-end gap-2 pt-1">
            <Button v-if="skillsChanged" type="button" variant="outline" size="sm" :disabled="busy || loading" @click="clearSkillChanges()">取消修改</Button>
            <Button type="button" size="sm" :disabled="!skillsChanged || busy || loading" @click="saveSkills">
              {{ skillsChangedCount > 0 ? `保存技能 (${skillsChangedCount})` : '保存技能' }}
            </Button>
          </div>
        </div>
      </template>
    </template>
    <p v-if="notice" role="status">{{ notice }}</p>
    <Button v-for="(id, index) in affected" :key="id" type="button" variant="outline" size="sm"
      @click="emit('source', id)">查看受影响会话{{ affected.length > 1 ? ' ' + (index + 1) : '' }}</Button>
  </div>
</template>
