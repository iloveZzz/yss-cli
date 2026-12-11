<script setup lang="ts">
import { computed, ref, shallowRef, useId, watch } from 'vue'
import { Archive, Brain, ChevronDown, Clock4, History, Lock, Plus, RotateCcw, Unlock } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { ApiError, errorMessage } from '@/services/workbench'
import {
  botPermissions, botPermissionLabels, botPermissionDescriptions, getBotConfiguration, updateBotOptions, type BotConfiguration, type BotFolderMode, type BotMemory, type BotOptionsChange,
  botRoleSkillText, type BotPermission, type BotProject, type BotProjectBinding, type BotSkill, type BotSkillChoice
} from '@/services/workbench-bots'
import BotMemoryTidyDrawer from './BotMemoryTidyDrawer.vue'

export type PreferenceSection = 'memory' | 'skills' | 'permission' | 'folders' | 'projectBinding'
export interface PreferenceDraft {
  projectId?: string
  projectBinding?: BotProjectBinding
  memory?: {
    id: string
    text: string
    topic: string
    aliases: string
    pathPrefixes: string
    pinned: boolean
    candidate: boolean
    isEdit: boolean
    sensitiveRetraction: boolean
  }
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
const visibleSkillChanges = computed(() => Object.fromEntries(
  Object.entries(draft.value.skills ?? {}).filter(([id]) => data.value?.skills.some(skill => skill.id === id)),
))
const skillsChanged = computed(() => Object.keys(visibleSkillChanges.value).length > 0)
const memoryGroups = computed(() => [
  { label: '待确认', entries: data.value?.options.memories.filter(row => row.state === 'candidate') ?? [] },
  { label: '已保存', entries: data.value?.options.memories.filter(row => row.state === 'saved' && !row.archived) ?? [] },
])
const archivedMemories = computed(() =>
  data.value?.options.memories.filter(row => row.state === 'saved' && row.archived) ?? [],
)
const memoryBudget = computed(() => data.value?.memoryBudget ?? {
  residentLines: 0, residentBytes: 0, maxLines: 200, maxBytes: 24 * 1024, warning: false, exceeded: false,
})
const memoryJournal = computed(() => data.value?.memoryJournal ?? [])
const activeMemoryCount = computed(() =>
  data.value?.activeMemoryCount ?? (data.value?.options.memories.filter(r => r.state === 'saved' && !r.archived).length ?? 0),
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
function editMemory(row?: BotMemory) {
  draft.value.memory = {
    id: row?.id ?? crypto.randomUUID(),
    text: row?.text ?? '',
    topic: row?.topic?.trim() || '默认',
    aliases: Array.isArray(row?.aliases) ? row!.aliases.join(', ') : '',
    pathPrefixes: Array.isArray(row?.pathPrefixes) ? row!.pathPrefixes.join(', ') : '',
    pinned: row ? row.pinned !== false : !memoryBudget.value.exceeded,
    candidate: row?.state === 'candidate',
    isEdit: Boolean(row && row.state === 'saved'),
    sensitiveRetraction: false,
  }
}
async function saveMemory() {
  const memory = draft.value.memory
  if (!memory) return
  if (memory.pinned && memoryBudget.value.exceeded) {
    notice.value = '常驻个人记忆已达体积上限，请先归档精简或取消勾选「常驻注入」改为按专题召回。'
    return
  }
  const aliases = memory.aliases.split(/[,，]/).map(s => s.trim()).filter(Boolean)
  const pathPrefixes = memory.pathPrefixes.split(/[,，]/).map(s => s.trim()).filter(Boolean)
  const ok = await save({
    action: memory.candidate ? 'confirmMemory' : 'saveMemory',
    id: memory.id,
    text: memory.text,
    topic: memory.topic.trim() || '默认',
    aliases,
    pathPrefixes,
    pinned: memory.pinned,
    ...(memory.isEdit && memory.sensitiveRetraction ? { sensitiveRetraction: true } : {}),
  })
  if (ok) {
    const retracted = memory.isEdit && memory.sensitiveRetraction
    delete draft.value.memory
    memoryContinuationHint.value = retracted
      ? '已按敏感撤回更新该记忆：所有活跃单聊上下文已标记失效，请新建干净单聊继续。'
      : '个人记忆已更新。已有原生续接单聊下轮自动 Delta 同步生效。'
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
  draft.value.skills = { ...draft.value.skills, [skill.id]: { enabled, fingerprint: skill.fingerprint, name: skill.name } }
}
async function forgetMemoryItem(row: BotMemory) {
  if (row.state === 'saved' && confirmDeleteMemoryId.value !== row.id) {
    confirmDeleteMemoryId.value = row.id
    return
  }
  confirmDeleteMemoryId.value = ''
  if (await save({ action: 'forgetMemory', id: row.id })) {
    memoryContinuationHint.value = '已移除该条个人记忆。建议新建单聊使原生续接会话干净生效。'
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
      <template v-if="section === 'memory'">
        <div class="bot-ui-surface p-3 space-y-2.5" data-glass-surface>
          <div class="bot-inline-choice">
            <Checkbox :id="uid + '-enabled'" :model-value="data.options.memoryEnabled" :disabled="busy || loading"
              @update:model-value="save({ action: 'memoryEnabled', enabled: $event === true })" />
            <Brain :size="14" class="shrink-0 text-[#3e6ae1]" aria-hidden="true" />
            <Label :for="uid + '-enabled'" class="cursor-pointer font-medium">在后续单聊使用记忆</Label>
          </div>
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
            常驻体积已超限：已阻断新增常驻条目，请先归档旧条目、运行「记忆体检」或改为「按专题召回」。
          </p>
          <p v-else-if="memoryBudget.warning" class="text-xs text-amber-800" role="status">
            已达 80% 温和预警线，建议运行按需「记忆体检」或将低频条目降为按专题召回。
          </p>
          <div class="flex flex-wrap items-center gap-1.5 pt-0.5">
            <Button type="button" variant="outline" size="sm" @click="editMemory()">
              <Plus :size="13" aria-hidden="true" />
              <span>新增记忆</span>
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
            scope="personal"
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

        <Transition name="bot-panel-reveal">
          <form v-if="draft.memory" class="bot-ui-surface bot-fields p-3.5" data-tone="brand" @submit.prevent="saveMemory">
            <div class="grid gap-2 sm:grid-cols-2">
              <div>
                <Label :for="uid + '-memory-topic'">专题标签</Label>
                <Input :id="uid + '-memory-topic'" v-model="draft.memory.topic" maxlength="64" placeholder="例如：输出格式 / 代码规范 / 默认" />
              </div>
              <div>
                <Label :for="uid + '-memory-aliases'">召回别名（逗号分隔，按需精确匹配）</Label>
                <Input :id="uid + '-memory-aliases'" v-model="draft.memory.aliases" maxlength="200" placeholder="例如：sql, mybatis, 分页" />
              </div>
            </div>
            <div>
              <Label :for="uid + '-memory-paths'">路径前缀（逗号分隔，命中工作区文件前缀时按需召回）</Label>
              <Input :id="uid + '-memory-paths'" v-model="draft.memory.pathPrefixes" maxlength="240" placeholder="例如：workbench-node/src/, ui/src/views/Bots/" />
            </div>
            <div class="flex flex-wrap items-center gap-4">
              <div class="bot-inline-choice">
                <Checkbox
                  :id="uid + '-memory-pinned'"
                  :model-value="draft.memory.pinned"
                  :disabled="busy || loading || (memoryBudget.exceeded && !draft.memory.pinned)"
                  @update:model-value="draft.memory && (draft.memory.pinned = $event === true)"
                />
                <Label :for="uid + '-memory-pinned'">常驻注入（取消则按专题精确召回）</Label>
              </div>
              <div v-if="draft.memory.isEdit" class="bot-inline-choice">
                <Checkbox
                  :id="uid + '-memory-retract'"
                  :model-value="draft.memory.sensitiveRetraction"
                  :disabled="busy || loading"
                  @update:model-value="draft.memory && (draft.memory.sensitiveRetraction = $event === true)"
                />
                <Label :for="uid + '-memory-retract'">敏感撤回（立即失效旧单聊上下文）</Label>
              </div>
            </div>
            <Label :for="uid + '-memory'">记忆内容</Label>
            <Textarea :id="uid + '-memory'" v-model="draft.memory.text" maxlength="600" rows="3" />
            <div class="flex flex-wrap justify-end gap-2">
              <Button type="button" variant="outline" size="sm" @click="delete draft.memory">取消</Button>
              <Button type="submit" size="sm" class="bg-[#3e6ae1] text-white hover:bg-[#345cc9]" :disabled="busy || loading || (draft.memory.pinned && memoryBudget.exceeded)">
                {{ draft.memory.candidate ? '确认并保存' : '保存记忆' }}
              </Button>
            </div>
          </form>
        </Transition>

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
                <span class="bot-ui-pill" data-tone="neutral">{{ row.topic || '默认' }}</span>
                <span class="bot-ui-pill" :data-tone="row.pinned === false ? 'warn' : 'brand'">
                  {{ row.pinned === false ? '按专题召回' : '常驻注入' }}
                </span>
                <span v-if="row.locked" class="bot-ui-pill" data-tone="brand">
                  <Lock :size="10" aria-hidden="true" />已锁定
                </span>
              </div>
              <p class="text-[12.5px] leading-relaxed text-foreground break-words whitespace-pre-wrap">{{ row.text }}</p>
              <div class="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                <small class="text-[11px] tabular-nums text-muted-foreground">{{ new Date(row.updatedAt).toLocaleString('zh-CN') }}</small>
                <div class="flex flex-wrap items-center gap-1">
                  <Button v-if="row.conversationId && row.roundId" type="button" variant="link" size="sm" class="h-7 min-h-7 px-1.5 text-xs"
                    @click="emit('source', row.conversationId, row.roundId)">查看来源</Button>
                  <Button v-if="row.state === 'saved'" type="button" variant="ghost" size="sm" class="h-7 min-h-7 px-2 text-xs" :disabled="busy || loading"
                    @click="toggleLockMemory(row)">
                    <Unlock v-if="row.locked" :size="12" aria-hidden="true" /><Lock v-else :size="12" aria-hidden="true" />
                    {{ row.locked ? '解锁' : '锁定' }}
                  </Button>
                  <Button type="button" variant="outline" size="sm" class="h-7 min-h-7 px-2.5 text-xs" @click="editMemory(row)">
                    {{ row.state === 'candidate' ? '审核' : '编辑' }}
                  </Button>
                  <Button v-if="row.state === 'saved'" type="button" variant="ghost" size="sm" class="h-7 min-h-7 px-2 text-xs" :disabled="busy || loading"
                    @click="archiveMemoryItem(row)">归档</Button>
                  <template v-if="row.state === 'saved' && confirmDeleteMemoryId === row.id">
                    <Button type="button" variant="destructive" size="sm" class="h-7 min-h-7 px-2 text-xs" :disabled="busy || loading"
                      @click="forgetMemoryItem(row)">确认删除</Button>
                    <Button type="button" variant="ghost" size="sm" class="h-7 min-h-7 px-2 text-xs" @click="confirmDeleteMemoryId = ''">取消</Button>
                  </template>
                  <Button v-else type="button" variant="ghost" size="sm" class="h-7 min-h-7 px-2 text-xs text-muted-foreground hover:text-destructive" :disabled="busy || loading"
                    @click="forgetMemoryItem(row)">{{ row.state === 'candidate' ? '忽略' : '删除' }}</Button>
                </div>
              </div>
            </div>
          </TransitionGroup>
        </section>

        <section v-if="archivedMemories.length" class="bot-preference-group space-y-2 border-t border-border/60 pt-2">
          <Button type="button" variant="ghost" size="sm" class="w-full justify-between px-2 text-xs text-muted-foreground" @click="showArchivedMemories = !showArchivedMemories">
            <span class="inline-flex items-center gap-1.5">
              <Archive :size="13" aria-hidden="true" />
              <span>{{ showArchivedMemories ? '收起已归档记忆' : `已归档记忆 · ${archivedMemories.length} 条` }}</span>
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
                  <span>已归档（不计入 64 条上限）</span>
                </div>
                <p class="text-xs break-words whitespace-pre-wrap text-foreground/80">{{ row.text }}</p>
              </div>
            </div>
          </Transition>
        </section>
      </template>
      <template v-else-if="section === 'projectBinding'">
        <div class="bot-preference-card space-y-3">
          <Label :for="uid + '-binding'">默认项目</Label>
          <Select :model-value="projectBinding.projectId ?? 'standalone'" :disabled="readOnly || busy || loading"
            @update:model-value="draft.projectBinding = { ...projectBinding, projectId: $event === 'standalone' ? null : String($event) }">
            <SelectTrigger :id="uid + '-binding'" class="w-full"><SelectValue /></SelectTrigger>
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
        <p v-if="data.roleSkill" class="muted" role="status">{{ botRoleSkillText(data.roleSkill) }}</p>
        <template v-if="folderProject">
          <div v-if="data.scope.reason" class="bot-notice">
            <p>{{ data.scope.reason }}</p>
            <Button type="button" variant="ghost" size="sm" @click="emit('openFolders')">查看目录范围</Button>
          </div>
          <p v-else-if="!projectSkills.length" class="muted">该工程的 <code>.agents/skills</code> 中未发现可分配的技能。</p>
          <p v-else class="muted">发现 {{ projectSkills.length }} 个工程技能，{{ availableProjectSkills }} 个可用。</p>
          <p v-if="projectId !== currentProject" class="muted">要在会话中使用这些技能，请在新会话的「运行设置」中关联 {{ folderProject.name }}。</p>
        </template>
        <p v-else class="muted">登记工程后可查看其 <code>.agents/skills</code> 中的技能。</p>
        <div class="bot-preference-card">
          <div class="bot-inline-choice">
            <Checkbox :id="uid + '-global-skills'" :model-value="Boolean(data.options.includeGlobalSkills)" :disabled="busy || loading"
              @update:model-value="save({ action: 'includeGlobalSkills', enabled: $event === true })" />
            <Label :for="uid + '-global-skills'">允许选用全局技能</Label>
          </div>
          <p class="muted">开启后可选用 <code>~/.agents/skills</code> 中的全局技能。</p>
        </div>
        <div v-for="skill in data.skills" :key="skill.id" class="bot-preference-card">
          <Label class="bot-inline-choice">
            <Checkbox :model-value="skill.suppressedByWorkbench ? false : (draft.skills?.[skill.id]?.enabled ?? skill.enabled)"
              :disabled="busy || loading || skill.suppressedByWorkbench === true || (!skill.available && !skill.reason?.startsWith('技能内容已更新'))"
              @update:model-value="changeSkill(skill, $event === true)" />
            <span>{{ skill.name }}</span>
            <span v-if="skill.suppressedByWorkbench" class="ms-2 rounded border border-border px-1.5 py-0.5 text-[11px] text-muted-foreground">
              已由工作台内置纪律接管
            </span>
          </Label>
          <p class="muted">{{ skill.description }}</p>
          <small class="muted">{{ skill.source === 'user' ? '全局' : skill.source }} · {{ skill.fingerprint.slice(0, 8) }}{{ skill.reason ? ' · ' + skill.reason : '' }}</small>
          <Button v-if="skill.reason?.startsWith('技能内容已更新')" type="button" variant="outline" size="sm"
            :disabled="busy || loading" @click="changeSkill(skill, skill.enabled)">采用当前版本</Button>
        </div>
        <div v-if="data.skills.length" class="flex flex-wrap gap-2">
          <Button v-if="skillsChanged" type="button" variant="outline" :disabled="busy || loading" @click="clearSkillChanges()">取消修改</Button>
          <Button type="button" :disabled="!skillsChanged || busy || loading" @click="saveSkills">保存技能</Button>
        </div>
      </template>
    </template>
    <p v-if="notice" role="status">{{ notice }}</p>
    <Button v-for="(id, index) in affected" :key="id" type="button" variant="outline" size="sm"
      @click="emit('source', id)">查看受影响会话{{ affected.length > 1 ? ' ' + (index + 1) : '' }}</Button>
  </div>
</template>
