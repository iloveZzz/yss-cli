<script setup lang="ts">
import { computed, nextTick, shallowRef, useId, useTemplateRef, watch } from 'vue'
import { ArrowLeft, BookMarked, ChevronRight, FileText, FolderOpen, Puzzle, Settings2, ShieldCheck } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import {
  defaultFolders, directoriesFor, displayedSkills, effectiveFolders, folderModes, folderSummary, permissionLimits,
  type AssistantChange, type AssistantDraft, type AssistantSection, type AssistantSettings, type FolderMode, type FolderSetting, type MemoryEntry, type PermissionLimit,
} from './assistantSettings'
import { models, profiles, type Bot, type Engine, type Project } from './model'

const props = defineProps<{
  bot: Bot
  settings: AssistantSettings
  projects: Project[]
  currentProject?: Project
  currentEngine?: Engine
  save: (change: AssistantChange) => string
}>()
const emit = defineEmits<{ source: [entry: MemoryEntry] }>()
const section = defineModel<AssistantSection | ''>('section', { required: true })
const draft = defineModel<AssistantDraft>('draft', { required: true })
const uid = useId()
const panel = useTemplateRef<HTMLElement>('panel')
const sectionHeading = useTemplateRef<HTMLElement>('sectionHeading')
const memoryField = useTemplateRef<InstanceType<typeof Textarea>>('memoryField')
const error = shallowRef('')
const notice = shallowRef('')
const deleting = shallowRef('')
const savedMemory = computed(() => props.settings.memories.filter(entry => !entry.candidate))
const candidates = computed(() => props.settings.memories.filter(entry => entry.candidate))
const assignments = computed(() => draft.value.skills ?? props.settings.skills)
const project = computed(() => props.projects.find(entry => entry.id === draft.value.folderProjectId) ?? props.currentProject ?? props.projects[0])
const savedFolders = computed(() => project.value ? props.settings.folders[project.value.id] ?? defaultFolders : defaultFolders)
const selectedFolders = computed(() => (project.value && draft.value.folders?.[project.value.id]) || savedFolders.value)
const directories = computed(() => project.value ? directoriesFor(project.value.id, selectedFolders.value.paths) : [])
const selectedRange = computed(() => project.value ? effectiveFolders(selectedFolders.value, project.value.id) : defaultFolders)
const savedSkillList = computed(() => displayedSkills(props.bot.profile, props.settings.skills, props.bot.engine))
const skillList = computed(() => {
  const id = props.currentProject?.id
  const range = id ? effectiveFolders(props.settings.folders[id] ?? defaultFolders, id) : undefined
  return displayedSkills(props.bot.profile, assignments.value, props.currentEngine ?? props.bot.engine, id, range)
})
const permission = computed(() => draft.value.permission ?? props.settings.permission)
const foldersSummary = computed(() => {
  if (!props.projects.length) return '暂无已登记工程'
  const count = Object.values(props.settings.folders).filter(setting => setting.mode !== 'project').length
  return count ? count + ' 个工程已限制' : '工程默认范围'
})

const titles = { basic: '基础与模型', instructions: '指令', memory: '记忆', skills: '技能', permission: '权限', folders: '文件夹' }
const rows = computed(() => [
  { label: '核心', items: [{ key: 'basic', icon: Settings2, summary: props.bot.engine + ' · ' + models[props.bot.model] }] },
  { label: '知识', items: [
    { key: 'instructions', icon: FileText, summary: props.bot.instruction ? '已配置' : '未配置' },
    { key: 'memory', icon: BookMarked, summary: `已保存 ${savedMemory.value.length} 条${candidates.value.length ? ' · ' + candidates.value.length + ' 条待确认' : ''}` },
    { key: 'skills', icon: Puzzle, summary: '已启用 ' + savedSkillList.value.filter(item => item.enabled).length + ' 项' },
  ] },
  { label: '规则', items: [
    { key: 'permission', icon: ShieldCheck, summary: permissionLimits[props.settings.permission] },
    { key: 'folders', icon: FolderOpen, summary: foldersSummary.value },
  ] },
] as const)

const instruction = computed({
  get: () => draft.value.instructions ?? props.bot.instruction,
  set: (value: string) => { draft.value = { ...draft.value, instructions: value } },
})

watch(section, async (next, previous) => {
  error.value = ''
  notice.value = ''
  deleting.value = ''
  await nextTick()
  if (next) sectionHeading.value?.focus()
  else if (previous) panel.value?.querySelector<HTMLElement>(`[data-section="${previous}"]`)?.focus()
}, { immediate: true })

function submit(change: AssistantChange, message: string) {
  error.value = props.save(change)
  notice.value = error.value ? '' : message
  return !error.value
}

function editMemory(entry?: MemoryEntry) {
  error.value = ''
  notice.value = ''
  draft.value = { ...draft.value, memory: { id: entry?.id, text: entry?.text ?? '' } }
  nextTick(() => memoryField.value?.focus())
}

function saveMemory() {
  const editing = draft.value.memory
  if (!editing) return
  const text = editing.text.trim()
  if (!text) {
    error.value = '填写记忆内容后再保存。'
    notice.value = ''
    return
  }
  const existing = props.settings.memories.find(entry => entry.id === editing.id)
  if (editing.id && !existing) {
    error.value = '这条记忆已更新。请返回列表核对后重试。'
    return
  }
  const entry: MemoryEntry = { ...existing, id: existing?.id ?? crypto.randomUUID(), text, candidate: false, updated: new Date().toISOString() }
  const next = existing ? props.settings.memories.map(item => item.id === entry.id ? entry : item) : [...props.settings.memories, entry]
  if (submit({ section: 'memory', value: next }, '记忆已保存。')) closeMemoryEditor()
}

function closeMemoryEditor() {
  draft.value = { ...draft.value, memory: undefined }
  nextTick(() => panel.value?.querySelector<HTMLElement>('[data-add-memory]')?.focus())
}

function removeMemory(entry: MemoryEntry) {
  if (!submit({ section: 'memory', value: props.settings.memories.filter(item => item.id !== entry.id) },
    entry.candidate ? '已忽略候选。' : '记忆已删除。')) return
  if (draft.value.memory?.id === entry.id) closeMemoryEditor()
  deleting.value = ''
  nextTick(() => panel.value?.querySelector<HTMLElement>('[data-add-memory]')?.focus())
}

function formatDate(date: string) {
  return new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Shanghai' }).format(new Date(date))
}

function changeFolders(value: FolderSetting) {
  if (!project.value) return
  draft.value = { ...draft.value, folders: { ...draft.value.folders, [project.value.id]: value } }
}

function toggleFolder(path: string, checked: boolean) {
  const paths = selectedFolders.value.paths
  changeFolders({ mode: selectedFolders.value.mode, paths: checked ? [...new Set([...paths, path])] : paths.filter(item => item !== path) })
}

function cancel() {
  error.value = ''
  notice.value = ''
  switch (section.value) {
    case 'instructions': draft.value = { ...draft.value, instructions: undefined }; break
    case 'skills': draft.value = { ...draft.value, skills: undefined }; break
    case 'permission': draft.value = { ...draft.value, permission: undefined }; break
    case 'folders': {
      if (!project.value) break
      const folders = { ...draft.value.folders }
      delete folders[project.value.id]
      draft.value = { ...draft.value, folders }
    }
  }
}

function saveSection() {
  switch (section.value) {
    case 'instructions':
      if (!submit({ section: 'instructions', value: instruction.value }, '指令已保存。')) return
      break
    case 'skills':
      if (!submit({ section: 'skills', value: assignments.value }, '技能设置已保存。')) return
      break
    case 'permission':
      if (!submit({ section: 'permission', value: permission.value }, '权限已保存。')) return
      break
    case 'folders':
      if (!project.value || !submit({ section: 'folders', projectId: project.value.id, value: selectedFolders.value }, '文件夹范围已保存。')) return
      break
    default: return
  }
  const saved = notice.value
  cancel()
  notice.value = saved
}
</script>

<template>
  <div ref="panel" class="assistant-settings">
    <template v-if="!section">
      <section v-for="group in rows" :key="group.label" class="assistant-setting-group">
        <h3>{{ group.label }}</h3>
        <div class="assistant-setting-list">
          <Button v-for="row in group.items" :key="row.key" type="button" variant="ghost" class="assistant-setting-row"
            :data-section="row.key" @click="section = row.key">
            <component :is="row.icon" aria-hidden="true" />
            <span>{{ titles[row.key] }}</span>
            <small>{{ row.summary }}</small>
            <ChevronRight class="assistant-setting-chevron" aria-hidden="true" />
          </Button>
        </div>
      </section>
    </template>
    <template v-else>
      <div class="assistant-detail-header">
        <Button type="button" variant="ghost" size="icon" aria-label="返回助手设置" @click="section = ''"><ArrowLeft /></Button>
        <h3 ref="sectionHeading" tabindex="-1">{{ titles[section] }}</h3>
      </div>
      <slot v-if="section === 'basic'" />
      <div v-else-if="section === 'memory'" class="assistant-detail-content">
        <div class="assistant-memory-actions">
          <div class="assistant-choice">
            <Checkbox :id="uid + '-memory-enabled'" :model-value="settings.memoryEnabled"
              @update:model-value="submit({ section: 'memory-enabled', value: $event === true }, '记忆开关已保存。')" />
            <Label :for="uid + '-memory-enabled'">在后续单聊使用记忆</Label>
          </div>
          <Button data-add-memory type="button" size="sm" variant="outline" @click="editMemory()">新增记忆</Button>
        </div>
        <form v-if="draft.memory" class="assistant-editor" @submit.prevent="saveMemory">
          <Label :for="uid + '-memory'">记忆内容</Label>
          <Textarea :id="uid + '-memory'" ref="memoryField" :model-value="draft.memory.text" rows="3"
            :aria-invalid="!!error" :aria-describedby="error ? uid + '-memory-error' : undefined"
            @update:model-value="draft = { ...draft, memory: { ...draft.memory, text: String($event) } }" />
          <p v-if="error" :id="uid + '-memory-error'" class="field-error" role="alert">{{ error }}</p>
          <div class="assistant-actions">
            <Button type="button" size="sm" variant="outline" @click="error = ''; closeMemoryEditor()">取消</Button>
            <Button type="submit" size="sm">{{ candidates.some(entry => entry.id === draft.memory?.id) ? '确认并保存' : '保存记忆' }}</Button>
          </div>
        </form>
        <section v-for="group in [{ title: '待确认', entries: candidates, empty: '暂无待确认候选' },
          { title: '已保存', entries: savedMemory, empty: '暂无已保存记忆' }]" :key="group.title" class="assistant-entry-group">
          <h4>{{ group.title }} <span>{{ group.entries.length }}</span></h4>
          <p v-if="!group.entries.length" class="field-note">{{ group.empty }}</p>
          <div v-for="entry in group.entries" :key="entry.id" class="assistant-entry">
            <p>{{ entry.text }}</p>
            <small>{{ entry.source ? '单聊候选' : '手动保存' }} · {{ formatDate(entry.updated) }}</small>
            <Button v-if="entry.source" type="button" size="sm" variant="link" class="assistant-source"
              @click="emit('source', entry)">来源 · {{ entry.source.title }}</Button>
            <div v-if="deleting === entry.id" class="assistant-actions">
              <Button type="button" size="sm" variant="ghost" @click="deleting = ''">保留</Button>
              <Button type="button" size="sm" variant="destructive" @click="removeMemory(entry)">确认删除</Button>
            </div>
            <div v-else class="assistant-actions">
              <Button type="button" size="sm" variant="ghost" @click="entry.candidate ? removeMemory(entry) : deleting = entry.id">
                {{ entry.candidate ? '忽略' : '删除' }}
              </Button>
              <Button type="button" size="sm" variant="outline" @click="editMemory(entry)">{{ entry.candidate ? '审核' : '编辑' }}</Button>
            </div>
          </div>
        </section>
      </div>
      <form v-else class="assistant-detail-content" @submit.prevent="saveSection">
        <template v-if="section === 'instructions'">
          <Label :for="uid + '-instructions'">角色指令</Label>
          <Textarea :id="uid + '-instructions'" v-model="instruction" rows="6" placeholder="例如，先给结论，再列依据和待确认事项" />
          <div v-if="bot.profile !== 'none'" class="assistant-entry">
            <h4>{{ profiles[bot.profile].label }} Profile 默认规则</h4>
            <p>{{ profiles[bot.profile].instruction }}</p>
          </div>
        </template>
        <template v-else-if="section === 'skills'">
          <p class="field-note">仅展示本机发现的技能。可用状态按当前会话和宿主核对。</p>
          <div class="assistant-entry-group">
            <div v-for="skill in skillList" :key="skill.id" class="assistant-choice">
              <Checkbox :id="uid + '-skill-' + skill.id" :model-value="skill.enabled" :disabled="skill.missing && !skill.enabled"
                @update:model-value="draft = { ...draft, skills: { ...assignments, [skill.id]: $event === true } }" />
              <Label :for="uid + '-skill-' + skill.id"><span><strong>{{ skill.name }}</strong><small>{{ skill.source }} · {{ skill.version }}</small>
                <small v-if="skill.reason" class="assistant-unavailable">{{ skill.reason }}</small></span></Label>
            </div>
          </div>
        </template>
        <fieldset v-else-if="section === 'permission'" class="assistant-entry-group">
          <legend :id="uid + '-permission-label'">工程操作上限</legend>
          <RadioGroup orientation="vertical" :aria-labelledby="uid + '-permission-label'" :model-value="permission"
            @update:model-value="draft = { ...draft, permission: $event as PermissionLimit }">
            <div v-for="(label, key) in permissionLimits" :key="key" class="assistant-choice">
              <RadioGroupItem :id="uid + '-permission-' + key" :value="key" />
              <Label :for="uid + '-permission-' + key"><span><strong>{{ label }}</strong><small>{{ key === 'read' ? '允许读取范围内文件。' : '每轮从只读开始，核对目录和检出后可明确授权。' }}</small></span></Label>
            </div>
          </RadioGroup>
        </fieldset>
        <template v-else>
          <Label :for="uid + '-project'">已登记工程</Label>
          <Select v-if="project" :model-value="project.id" @update:model-value="draft = { ...draft, folderProjectId: String($event) }; error = ''; notice = ''">
            <SelectTrigger :id="uid + '-project'" class="field-select"><SelectValue>{{ project.name }}</SelectValue></SelectTrigger>
            <SelectContent><SelectItem v-for="item in projects" :key="item.id" :value="item.id">{{ item.name }}</SelectItem></SelectContent>
          </Select>
          <p v-else class="field-note">暂无已登记工程。登记工程后可设定该助手的文件夹范围。</p>
          <template v-if="project">
            <p class="field-note mono assistant-path">{{ project.root }}</p>
            <p v-if="settings.foldersPendingReview?.includes(project.id)" class="assistant-unavailable">
              复用的目录限制待核对。保存此工程范围后才可访问允许的目录。
            </p>
            <fieldset class="assistant-entry-group">
              <legend :id="uid + '-folders-label'">文件夹访问范围</legend>
              <RadioGroup orientation="vertical" :aria-labelledby="uid + '-folders-label'" :model-value="selectedFolders.mode"
                @update:model-value="changeFolders({ mode: $event as FolderMode, paths: selectedFolders.paths })">
                <div v-for="(label, key) in folderModes" :key="key" class="assistant-choice">
                  <RadioGroupItem :id="uid + '-folder-mode-' + key" :value="key" />
                  <Label :for="uid + '-folder-mode-' + key">{{ label }}</Label>
                </div>
              </RadioGroup>
            </fieldset>
            <fieldset v-if="selectedFolders.mode === 'selected'" class="assistant-entry-group">
              <legend>允许访问的目录</legend>
              <div v-for="(dir, index) in directories" :key="dir.path" class="assistant-choice">
                <Checkbox :id="uid + '-directory-' + index" :model-value="selectedFolders.paths.includes(dir.path)"
                  @update:model-value="toggleFolder(dir.path, $event === true)" />
                <Label :for="uid + '-directory-' + index"><span><code>{{ dir.path }}</code>
                  <small v-if="!dir.available" class="assistant-unavailable">目录未找到 · 当前不可访问，可取消选择</small></span></Label>
              </div>
              <p v-if="selectedRange.mode === 'none'" class="assistant-unavailable">没有有效目录，保存后将禁止访问工程文件。</p>
              <p v-else class="field-note assistant-path">可访问 {{ folderSummary(selectedRange) }} 及其子目录。</p>
            </fieldset>
          </template>
        </template>
        <div class="assistant-actions">
          <Button type="button" size="sm" variant="outline" @click="cancel">取消改动</Button>
          <Button type="submit" size="sm" :disabled="section === 'folders' && !project">保存{{ titles[section] }}</Button>
        </div>
      </form>
      <p v-if="error && !(section === 'memory' && draft.memory)" class="field-error" role="alert">{{ error }}</p>
      <p v-else-if="notice" class="field-note" role="status">{{ notice }}</p>
    </template>
  </div>
</template>
