<script setup lang="ts">
import { computed, ref, shallowRef, useId, watch } from 'vue'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { ApiError, errorMessage } from '@/services/workbench'
import {
  getBotConfiguration, updateBotOptions, type BotConfiguration, type BotFolderMode, type BotMemory, type BotOptionsChange,
  type BotPermission, type BotProject, type BotSkill, type BotSkillChoice
} from '@/services/workbench-bots'

export type PreferenceSection = 'memory' | 'skills' | 'permission' | 'folders'
export interface PreferenceDraft {
  memory?: { id: string; text: string; candidate: boolean }
  permission?: BotPermission
  folders?: Record<string, { mode: BotFolderMode; directories: string[] }>
  skills?: Record<string, BotSkillChoice>
}

const props = defineProps<{
  assistantId: string; section: PreferenceSection; projects: BotProject[]; currentProject?: string
}>()
const emit = defineEmits<{ changed: []; openFolders: []; source: [conversation: string, round?: string] }>()
const draft = defineModel<PreferenceDraft>('draft', { required: true })
const uid = useId()
const data = shallowRef<BotConfiguration>()
const projectId = ref('')
const directory = ref('')
const busy = shallowRef(false)
const loading = shallowRef(false)
const notice = shallowRef('')
const affected = shallowRef<string[]>([])
const loadError = shallowRef('')
const reload = ref(0)
const confirmDeleteMemoryId = shallowRef('')
const folderProject = computed(() => props.projects.find(item => item.id === projectId.value))
const configurationProject = computed(() => props.section === 'folders' ? projectId.value : props.currentProject)
const storedFolder = computed(() => data.value?.options.folders[projectId.value])
const folderDraft = computed(() => draft.value.folders?.[projectId.value]
  ?? { mode: storedFolder.value?.mode ?? 'default', directories: Object.keys(storedFolder.value?.directories ?? {}) })
const memoryGroups = computed(() => [
  { label: '待确认', entries: data.value?.options.memories.filter(row => row.state === 'candidate') ?? [] },
  { label: '已保存', entries: data.value?.options.memories.filter(row => row.state === 'saved') ?? [] }
])
const permission = computed(() => draft.value.permission ?? data.value?.options.permission ?? 'requestEdit')

watch(() => props.assistantId, () => {
  projectId.value = props.currentProject ?? props.projects[0]?.id ?? ''
  directory.value = ''
}, { immediate: true })
watch([() => props.assistantId, configurationProject, directory, reload, () => props.section], ([id, project, path, , section], _, cleanup) => {
  const controller = new AbortController()
  cleanup(() => controller.abort())
  loadError.value = ''
  loading.value = true
  void getBotConfiguration(id, project, section === 'folders' && project ? path : undefined, controller.signal)
    .then(value => { if (!controller.signal.aborted) data.value = value })
    .catch(cause => { if (!controller.signal.aborted) loadError.value = errorMessage(cause) })
    .finally(() => { if (!controller.signal.aborted) loading.value = false })
}, { immediate: true })

async function save(change: BotOptionsChange) {
  if (!data.value || busy.value || loading.value) return false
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
  draft.value.memory = { id: row?.id ?? crypto.randomUUID(), text: row?.text ?? '', candidate: row?.state === 'candidate' }
}
async function saveMemory() {
  const memory = draft.value.memory
  if (memory && await save({ action: memory.candidate ? 'confirmMemory' : 'saveMemory', id: memory.id, text: memory.text })) {
    delete draft.value.memory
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
  draft.value.skills = { ...draft.value.skills, [skill.id]: { enabled, fingerprint: skill.fingerprint } }
}
async function forgetMemoryItem(row: BotMemory) {
  if (row.state === 'saved' && confirmDeleteMemoryId.value !== row.id) {
    confirmDeleteMemoryId.value = row.id
    return
  }
  confirmDeleteMemoryId.value = ''
  await save({ action: 'forgetMemory', id: row.id })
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
function cancelSkills() {
  delete draft.value.skills
}
async function saveSkills() {
  if (await save({ action: 'skills', choices: { ...data.value?.options.skills, ...draft.value.skills } })) delete draft.value.skills
}
</script>

<template>
  <div class="bot-fields bot-preferences">
    <p v-if="loading" role="status" class="muted">正在核对设置…</p>
    <p v-if="loadError" role="status" class="bot-notice">{{ loadError }}
      <Button type="button" variant="ghost" size="sm" @click="reload++">重新读取</Button>
    </p>
    <template v-if="data">
      <template v-if="section === 'memory'">
        <div class="bot-inline-choice">
          <Checkbox :id="uid + '-enabled'" :model-value="data.options.memoryEnabled" :disabled="busy || loading"
            @update:model-value="save({ action: 'memoryEnabled', enabled: $event === true })" />
          <Label :for="uid + '-enabled'">在后续单聊使用记忆</Label>
        </div>
        <Button type="button" variant="outline" size="sm" @click="editMemory()">新增记忆</Button>
        <form v-if="draft.memory" class="bot-fields" @submit.prevent="saveMemory">
          <Label :for="uid + '-memory'">记忆内容</Label>
          <Textarea :id="uid + '-memory'" v-model="draft.memory.text" maxlength="600" rows="3" />
          <div class="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="outline" size="sm" @click="delete draft.memory">取消</Button>
            <Button type="submit" size="sm" :disabled="busy || loading">{{ draft.memory.candidate ? '确认并保存' : '保存记忆' }}</Button>
          </div>
        </form>
        <section v-for="group in memoryGroups" :key="group.label" class="bot-preference-group">
          <h4>{{ group.label }} · {{ group.entries.length }} 条</h4>
          <p v-if="!group.entries.length" class="muted">暂无记录</p>
          <div v-for="row in group.entries" :key="row.id" class="bot-preference-card">
            <p class="break-words whitespace-pre-wrap">{{ row.text }}</p>
            <small class="muted">{{ new Date(row.updatedAt).toLocaleString('zh-CN') }}</small>
            <div class="flex flex-wrap gap-2">
              <Button v-if="row.conversationId && row.roundId" type="button" variant="link" size="sm"
                @click="emit('source', row.conversationId, row.roundId)">查看来源</Button>
              <Button type="button" variant="outline" size="sm" @click="editMemory(row)">{{ row.state === 'candidate' ? '审核' : '编辑' }}</Button>
              <template v-if="row.state === 'saved' && confirmDeleteMemoryId === row.id">
                <Button type="button" variant="destructive" size="sm" :disabled="busy || loading"
                  @click="forgetMemoryItem(row)">确认删除</Button>
                <Button type="button" variant="ghost" size="sm" @click="confirmDeleteMemoryId = ''">取消</Button>
              </template>
              <Button v-else type="button" variant="ghost" size="sm" :disabled="busy || loading"
                @click="forgetMemoryItem(row)">{{ row.state === 'candidate' ? '忽略' : '删除' }}</Button>
            </div>
          </div>
        </section>
      </template>
      <template v-else-if="section === 'permission'">
        <RadioGroup :model-value="permission" aria-label="工程权限上限" orientation="vertical"
          @update:model-value="draft.permission = $event as BotPermission">
          <Label class="bot-inline-choice"><RadioGroupItem value="readOnly" />仅只读</Label>
          <Label class="bot-inline-choice"><RadioGroupItem value="requestEdit" />可申请本轮编辑</Label>
        </RadioGroup>
        <p class="muted">每轮从只读开始。允许申请时，需再次核对接手助手、检出和允许目录。</p>
        <div class="flex flex-wrap gap-2">
          <Button v-if="draft.permission" type="button" variant="outline" :disabled="busy || loading" @click="cancelPermission">取消修改</Button>
          <Button type="button" :disabled="!draft.permission || busy || loading" @click="savePermission">保存权限</Button>
        </div>
      </template>
      <template v-else-if="section === 'folders'">
        <Select :model-value="projectId" @update:model-value="projectId = String($event); directory = ''">
          <SelectTrigger aria-label="登记工程" class="w-full"><SelectValue placeholder="选择登记工程" /></SelectTrigger>
          <SelectContent><SelectItem v-for="project in projects" :key="project.id" :value="project.id">{{ project.name }}</SelectItem></SelectContent>
        </Select>
        <p v-if="!folderProject" class="muted">请选择登记工程。</p>
        <template v-else>
          <p class="muted break-all">{{ folderProject.rootPath }}</p>
          <p v-if="storedFolder?.review" class="bot-notice">复制的目录范围需重新核对并保存。</p>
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
        <div class="bot-preference-card">
          <div class="bot-inline-choice">
            <Checkbox :id="uid + '-global-skills'" :model-value="Boolean(data.options.includeGlobalSkills)" :disabled="busy || loading"
              @update:model-value="save({ action: 'includeGlobalSkills', enabled: $event === true })" />
            <Label :for="uid + '-global-skills'">允许选用全局技能</Label>
          </div>
          <p class="muted">默认仅读取助手文件夹（.agents/skills）内的技能，不自动加载全局 ~/.agents/skills。开启后可按需手动勾选全局技能。</p>
        </div>
        <div v-if="!data.skills.length" class="bot-preference-card">
          <p class="muted">当前助手文件夹内未发现可分配技能。</p>
          <p class="muted">请先在「文件夹」中关联包含 .agents/skills 的工程目录，或开启上方全局技能开关。</p>
          <div>
            <Button type="button" variant="outline" size="sm" @click="emit('openFolders')">前往配置文件夹</Button>
          </div>
        </div>
        <div v-for="skill in data.skills" :key="skill.id" class="bot-preference-card">
          <Label class="bot-inline-choice">
            <Checkbox :model-value="draft.skills?.[skill.id]?.enabled ?? skill.enabled"
              :disabled="!skill.available && !skill.reason?.startsWith('技能内容已更新')"
              @update:model-value="changeSkill(skill, $event === true)" />
            <span>{{ skill.name }}</span>
          </Label>
          <p class="muted">{{ skill.description }}</p>
          <small class="muted">{{ skill.source === 'user' ? '全局' : skill.source }} · {{ skill.fingerprint.slice(0, 8) }}{{ skill.reason ? ' · ' + skill.reason : '' }}</small>
          <Button v-if="skill.reason?.startsWith('技能内容已更新')" type="button" variant="outline" size="sm"
            @click="changeSkill(skill, skill.enabled)">采用当前版本</Button>
        </div>
        <div v-if="data.skills.length" class="flex flex-wrap gap-2">
          <Button v-if="draft.skills" type="button" variant="outline" :disabled="busy || loading" @click="cancelSkills">取消修改</Button>
          <Button type="button" :disabled="!draft.skills || busy || loading" @click="saveSkills">保存技能</Button>
        </div>
      </template>
    </template>
    <p v-if="notice" role="status">{{ notice }}</p>
    <Button v-for="(id, index) in affected" :key="id" type="button" variant="outline" size="sm"
      @click="emit('source', id)">查看受影响会话{{ affected.length > 1 ? ' ' + (index + 1) : '' }}</Button>
  </div>
</template>
