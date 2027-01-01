<script setup lang="ts">
import { computed, nextTick, useId, useTemplateRef, watch } from 'vue'
import { ArrowLeft, BookMarked, ChevronRight, FileText, Folder, Puzzle, Shield, SlidersHorizontal } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { delegationLabel, revisionLabel } from '../schemas/assistant-controls'
import { activeMemory } from '../schemas/memory'
import { dshWorkbenchView } from '@/services/workbench'
import { botPermissionLabels, botProfiles, botRoleSkillText, type Assistant, type BotConfiguration, type BotProject } from '@/services/workbench-bots'
import { guiControlLevelShortLabels } from '@/services/workbench-cua'
import { botRuntimeLabel, compactModelLabel } from './bot-runtime-label'
import AssistantControlLinks from './AssistantControlLinks.vue'
import AssistantDelegationPanel from './AssistantDelegationPanel.vue'
import AssistantGuiControlPanel from './AssistantGuiControlPanel.vue'
import SkillCompositionPanel from './SkillCompositionPanel.vue'
import AssistantPreferences, { type PreferenceDraft, type PreferenceSection } from './AssistantPreferences.vue'
import BotConfigHistoryPanel from './BotConfigHistoryPanel.vue'
import BotEffectiveContextPanel from './BotEffectiveContextPanel.vue'

export type AssistantSettingSection = '' | 'basic' | 'instruction' | 'guiControl' | 'delegation' | 'history' | 'effectiveContext' | PreferenceSection

const props = defineProps<{ bot: Assistant; assistants?: Assistant[]; busy: boolean; notice: string; configuration?: BotConfiguration;
  conversationReady: boolean; configurationPending: boolean; configurationError: string;
  projects: BotProject[]; currentProject?: string; readOnly?: boolean }>()
const emit = defineEmits<{ saveInstruction: [expected: string, instruction: string]; changed: [];
  retryConfiguration: []; source: [conversation: string, round?: string] }>()
const draft = defineModel<{ baseline: string; text: string }>('draft')
const section = defineModel<AssistantSettingSection>('section', { required: true })
const preferences = defineModel<PreferenceDraft>('preferences', { required: true })
const id = useId()
const heading = useTemplateRef<HTMLElement>('heading')
const overview = useTemplateRef<HTMLElement>('overview')
let overviewScroll = 0
const saved = computed(() => props.bot.settings.instruction)
const changed = computed(() => !!draft.value && draft.value.baseline !== saved.value)
const settingsProject = computed(() => {
  const folders = props.configuration?.options.folders
  return props.projects.find(project => project.id === preferences.value.projectId)?.id
    ?? props.projects.find(project => project.id === props.currentProject)?.id
    ?? props.projects.find(project => folders?.[project.id])?.id
    ?? props.projects[0]?.id
})
const titles: Record<Exclude<AssistantSettingSection, ''>, string> = {
  basic: '基础与模型',
  instruction: '指令',
  memory: '记忆',
  skills: '技能组合',
  permission: '访问权限',
  projectBinding: '绑定项目',
  folders: '文件夹',
  guiControl: '桌面与浏览器控制',
  delegation: '委派协作',
  history: '配置历史',
  effectiveContext: '生效上下文与边界',
}
const basicSummary = computed(() => botRuntimeLabel(props.bot.settings.runtime))
const pendingSkills = computed(() => props.configuration?.skills.filter(skill => skill.assigned && !skill.available).length ?? 0)
const settingsAwaitingConfiguration = new Set<AssistantSettingSection>([
  'memory', 'skills', 'projectBinding', 'permission', 'folders', 'guiControl', 'delegation', 'effectiveContext',
])
function canOpen(value: AssistantSettingSection) {
  return props.conversationReady && (!settingsAwaitingConfiguration.has(value) || !!props.configuration)
}
const pendingLabel = computed(() => props.configurationError ? '读取失败' : '核对中')
const desktopSummary = computed(() => props.configuration
  ? guiControlLevelShortLabels[props.configuration.options.guiControl?.maxLevel ?? 'G0']
  : pendingLabel.value)
const delegationSummary = computed(() => {
  if (!props.configuration) return pendingLabel.value
  const policy = props.configuration.options.delegation
  return policy ? delegationLabel(policy) : '允许双向委派'
})
const delegationTargets = computed(() => {
  const policy = props.configuration?.options.delegation
  if (policy?.canDelegate === false || policy?.allowedTargetMode !== 'selected') return []
  const allowed = new Set(policy.allowedTargetIds)
  return props.assistants?.filter(a => a.id !== props.bot.id && !a.archived && allowed.has(a.id))
    .map(a => a.settings.name) ?? []
})
const groups = computed(() => {
  const options = props.configuration?.options
  const unknown = pendingLabel.value
  const savedMem = options ? options.memories.filter(activeMemory).length : 0
  const pendingMem = options ? options.memories.filter(row => row.state === 'candidate' && !row.archived).length : 0
  const memorySummary = options
    ? (options.memoryEnabled ? '' : '已暂停 · ') + `已保存 ${savedMem} 条`
    : unknown
  const role = props.configuration?.roleSkill
  const skillSummary = role ? { ready: '本职已启用', missing: '缺少本职技能', disabled: '本职已关闭', review: '本职需核对' }[role.state]
    : props.configuration ? `已分配 ${props.configuration.skills.length} 项` : unknown
  return [
    { title: '职责与技能', summary: skillSummary, rows: [
      { key: 'instruction', icon: FileText, summary: props.conversationReady ? (saved.value ? '已配置' : '未配置') : unknown },
      { key: 'skills', icon: Puzzle, summary: skillSummary, notice: pendingSkills.value ? pendingSkills.value + ' 待核对' : '' }
    ] },
    { title: '工作范围', summary: options ? botPermissionLabels[options.permission] : unknown, rows: [
      { key: 'projectBinding', icon: Folder, summary: options ? (options.projectBinding?.projectId
        ? (props.projects.find(project => project.id === options.projectBinding?.projectId)?.name ?? '已绑定项目不可用') +
          (options.projectBinding.enabled ? '' : ' · 已关闭继承')
        : '未绑定') : unknown },
      { key: 'permission', icon: Shield, summary: options ? (botPermissionLabels[options.permission] + (options.defaultSandbox ? ' · 默认安全沙箱' : '')) : unknown },
      { key: 'folders', icon: Folder, summary: options ? (Object.keys(options.folders).length ? '已设置目录范围' : '本工程及关联工程') : unknown },
    ] },
    { title: '记忆与偏好', summary: memorySummary, rows: [
      { key: 'memory', icon: BookMarked, summary: memorySummary, notice: pendingMem ? pendingMem + ' 待确认' : '' },
    ] },
  ] as const
})

function edit(text: string) {
  draft.value = { baseline: draft.value?.baseline ?? saved.value, text }
}
function open(value: Exclude<typeof section.value, ''>) {
  if (!canOpen(value)) return
  if (!section.value) overviewScroll = overview.value?.parentElement?.scrollTop ?? 0
  section.value = value
}

// The back button and Escape in the surrounding pane share one focus path.
watch(section, async (current, previous) => {
  await nextTick()
  if (section.value !== current) return
  const body = overview.value?.parentElement
  if (current) {
    body?.scrollTo(0, 0)
    heading.value?.focus({ preventScroll: true })
    return
  }
  const entry = overview.value?.querySelector<HTMLElement>('[data-setting="' + previous + '"]')
  const group = entry?.closest('details')
  if (group) group.open = true
  if (body) body.scrollTop = overviewScroll
  entry?.focus()
})
function save() {
  if (draft.value) emit('saveInstruction', saved.value, draft.value.text)
}
</script>

<template>
  <div v-show="!section" ref="overview" class="bot-assistant-options" :aria-busy="!conversationReady && !configurationError">
    <Button type="button" variant="ghost" class="bot-setting-entry" data-setting="basic" :aria-disabled="!canOpen('basic') || undefined" @click="open('basic')">
      <span class="bot-setting-icon"><SlidersHorizontal /></span>基础与模型
      <span class="muted ms-auto" :title="conversationReady ? basicSummary : undefined">{{ conversationReady ? compactModelLabel(bot.settings.runtime) : '核对中' }}</span>
      <ChevronRight />
    </Button>
    <slot name="activity" />
    <template v-for="group in groups" :key="group.title">
      <Button v-if="group.rows.length === 1" type="button" variant="ghost" class="bot-setting-entry" data-setting="memory"
        :aria-disabled="!canOpen('memory') || undefined" @click="open('memory')">
        <span class="bot-setting-icon"><BookMarked /></span>{{ group.title }}
        <span class="muted ms-auto">{{ group.summary }}</span>
        <span v-if="group.rows[0].notice" class="shrink-0 text-xs text-amber-800 dark:text-amber-300">{{ group.rows[0].notice }}</span>
        <ChevronRight />
      </Button>
      <details v-else class="bot-setting-group">
        <summary class="bot-setting-entry flex cursor-pointer list-none items-center">
          <span class="bot-setting-icon"><component :is="group.rows[0].icon" /></span>{{ group.title }}
          <span class="muted ms-auto">{{ group.summary }}</span>
          <span v-if="group.title === '职责与技能' && pendingSkills" class="shrink-0 text-xs text-amber-800 dark:text-amber-300">{{ pendingSkills }} 待核对</span>
          <ChevronRight class="size-4" />
        </summary>
        <Button v-for="item in group.rows" :key="item.key" type="button" variant="ghost" class="bot-setting-entry"
          :data-setting="item.key" :aria-disabled="!canOpen(item.key) || undefined" @click="open(item.key)">
          <span class="bot-setting-icon"><component :is="item.icon" /></span>{{ titles[item.key] }}
          <span class="muted ms-auto" :title="item.key === 'skills' ? botRoleSkillText(configuration?.roleSkill) || item.summary : item.summary">{{ item.summary }}</span>
          <span v-if="'notice' in item && item.notice" class="shrink-0 rounded bg-amber-500/10 px-1.5 py-0.5 text-xs text-amber-800 dark:text-amber-300">{{ item.notice }}</span>
          <ChevronRight />
        </Button>
      </details>
    </template>
    <AssistantControlLinks :delegation="delegationSummary" :desktop="desktopSummary"
      :delegation-draft="!!preferences.delegation" :desktop-draft="!!preferences.guiControl"
      :revision="configuration ? '设置 ' + configuration.options.revision : pendingLabel" :can-open="canOpen" @open="open" />
  </div>
  <div v-if="section" :key="section" class="bot-setting-page">
    <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
      <Button type="button" size="icon-sm" variant="ghost" aria-label="返回助手设置" @click="section = ''"><ArrowLeft /></Button>
      <h3 ref="heading" tabindex="-1" class="m-0 text-sm font-semibold">{{ titles[section] }}</h3>
      <span v-if="section === 'history' && conversationReady" class="muted ms-auto text-xs">
        <span class="sr-only">当前修订</span>{{ revisionLabel(bot.version, configuration?.options.revision) }}
      </span>
    </div>
    <slot v-if="section === 'basic'" />
    <form v-else-if="section === 'instruction'" class="bot-fields" @submit.prevent="save">
      <div>
        <Label :for="id + '-instruction'">角色指令</Label>
        <Textarea :id="id + '-instruction'" :model-value="draft?.text ?? saved" rows="5" maxlength="16000"
          @update:model-value="edit(String($event))" />
      </div>
      <p class="muted">{{ botProfiles[bot.settings.profile].label }} · {{ botProfiles[bot.settings.profile].description }}</p>
      <p v-if="changed" role="status" class="bot-notice">指令已更新。当前保存值 · {{ saved || '未填写' }}</p>
      <p v-if="notice" role="status" class="muted">{{ notice }}</p>
      <div class="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" :disabled="!draft || busy" @click="draft = undefined">取消修改</Button>
        <Button type="submit" :disabled="!draft || busy">{{ changed ? '按最新版本保存' : '保存指令' }}</Button>
      </div>
    </form>
    <BotConfigHistoryPanel v-else-if="section === 'history'" :key="bot.id" target-kind="assistants" :target-id="bot.id" :read-only="readOnly"
      :assistants="assistants" @restored="emit('changed')" @refresh="emit('retryConfiguration')" />
    <BotEffectiveContextPanel v-else-if="section === 'effectiveContext'" :assistant-id="bot.id"
      @refresh="emit('retryConfiguration')" @open-project-binding="open('projectBinding')">
      <div v-if="configuration" class="rounded-md border border-border px-3 py-2">
        <dl class="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5">
          <dt class="muted">委派策略</dt><dd>{{ delegationSummary }}</dd>
          <template v-if="delegationTargets.length">
            <dt class="muted">可委派给</dt><dd class="wrap-anywhere">{{ delegationTargets.join('、') }}</dd>
          </template>
          <dt class="muted">控制上限</dt><dd>{{ desktopSummary }}</dd>
          <dt class="muted">记忆</dt><dd>{{ configuration.options.memoryEnabled ? '已启用' : '已暂停' }}</dd>
        </dl>
        <p class="muted mb-0 mt-2 border-t border-border/70 pt-2 leading-relaxed">
          {{ configurationError ? '上次读取的配置' : '已保存的配置' }}，不含草稿。实际执行仍受工程和话题授权限制。
        </p>
      </div>
    </BotEffectiveContextPanel>
    <AssistantGuiControlPanel v-else-if="section === 'guiControl'" :key="'guiControl:' + bot.id" v-model:pending="preferences.guiControl"
      :bot="bot" :configuration="configuration" :read-only="readOnly || configurationPending || !!configurationError"
      @changed="emit('changed')" />
    <AssistantDelegationPanel v-else-if="section === 'delegation'" :key="'delegation:' + bot.id" v-model:pending="preferences.delegation"
      :bot="bot" :assistants="assistants ?? []" :configuration="configuration" :read-only="readOnly || configurationPending || !!configurationError"
      @changed="emit('changed')" />
    <SkillCompositionPanel v-else-if="section === 'skills'" :key="bot.id" :assistant-id="bot.id" :projects="projects"
      :current-project="currentProject"
      :read-only="readOnly || dshWorkbenchView" @changed="emit('changed')" />
    <AssistantPreferences v-else :assistant-id="bot.id" :profile="bot.settings.profile" :section="section" :projects="projects"
      :current-project="currentProject" :settings-project="settingsProject" :read-only="readOnly || (dshWorkbenchView && section === 'memory')"
      v-model:draft="preferences" @changed="emit('changed')"
      @open-folders="open('folders')"
      @source="(conversation, round) => emit('source', conversation, round)" />
  </div>
  <div v-if="conversationReady && configurationError" class="bot-settings-read-error">
    <p role="status">{{ configuration ? '保留上次读取的摘要。' : '' }}{{ configurationError }}</p>
    <Button type="button" variant="outline" size="sm" @click="emit('retryConfiguration')">重试读取设置</Button>
  </div>
</template>
