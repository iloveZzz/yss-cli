<script setup lang="ts">
import { computed, nextTick, shallowRef, toRefs, watch } from 'vue'
import { ChevronDown, Folder, Plus, Search, UserPlus, UsersRound, X } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { botPermissions, botPermissionLabels, channelPermission, type BotPermission, assistantLabel, getBotRuntime, type Assistant, type BotProject, type ChannelRuntime, type ChannelSettings } from '@/services/workbench-bots'
import { agentHostLabels } from '@/services/workbench-platform'
import { botProfiles } from '@yss/protocol/contracts/bot-profiles.js'
import type { ChannelCapability } from '@yss/protocol/contracts/bot-channel-capabilities.js'
import { channelErrorField, type ChannelEditor } from '../hooks/useChannelEditor'
import MemberCapabilities from './MemberCapabilities.vue'
import BotAvatar from './BotAvatar.vue'
import BotChannelAvatar from './BotChannelAvatar.vue'

const props = defineProps<{
  editor: ChannelEditor
  saved?: ChannelSettings
  capabilities?: ChannelCapability[]
  assistants: Assistant[]
  channelRuntimes?: ChannelRuntime[]
  projects?: BotProject[]
  project?: string
  projectLock?: string
  needed?: string[]
  working?: Set<string>
  creating?: boolean
  loading?: boolean
  disabled?: boolean
}>()
const emit = defineEmits<{ newAssistant: [] }>()
const fields = defineModel<ChannelSettings>({ required: true })
const { query, details, expanded, extra, error } = toRefs(props.editor)
const id = props.creating ? 'new-channel-' : 'edit-channel-'
const errorField = computed(() => error.value && channelErrorField(error.value))
const term = computed(() => query.value.trim().toLocaleLowerCase())
const main = computed(() => fields.value.mainProjectId === undefined ? props.project : fields.value.mainProjectId)
const projectNames = computed(() => {
  const names = new Map<string, number>()
  for (const p of props.projects ?? []) names.set(p.name, (names.get(p.name) ?? 0) + 1)
  return new Map(props.projects?.map(p => [p.id, (names.get(p.name) ?? 0) > 1 ? p.name + ' · ' + p.rootPath : p.name]))
})
const byMember = computed(() => new Map(props.capabilities?.map(member => [member.assistantId, member])))
const assistantsById = computed(() => new Map(props.assistants.map(bot => [bot.id, bot])))
const selectedIds = computed(() => new Set(fields.value.memberIds))
const selected = computed(() => [...selectedIds.value].flatMap(memberId => assistantsById.value.get(memberId) ?? []))
const missingIds = computed(() => [...selectedIds.value].filter(memberId => !assistantsById.value.has(memberId)))
const initial = computed(() => new Set(props.saved?.memberIds ?? props.editor.confirmedMembers))
const coordinator = computed(() => fields.value.coordinatorId ?? fields.value.defaultAssistantId)
const readiness = shallowRef<Record<string, string>>({})
const runtimeKey = (bot: Assistant) => JSON.stringify(bot.settings.runtime)
const notifications = [
  { id: 'normal', label: '交付或需要决定时' },
  { id: 'quiet', label: '仅需要我决定时' },
] as const

function projectLabel(memberId: string) {
  if (fields.value.unassignedMemberIds?.includes(memberId)) return '未分配 · 只读'
  const project = fields.value.memberProjects?.[memberId]
  if (project) return projectNames.value.get(project) ?? '原工程已失效'
  if (!main.value) return '仅讨论'
  if (fields.value.memberProjectDefault === 'channel') return '跟随主工程'
  const saved = byMember.value.get(memberId)
  return saved?.projectSource === 'assistant' ? saved.projectName ?? '沿用助手工程' : '跟随主工程'
}
function memberName(bot: Assistant) {
  return props.assistants.some(other => other.id !== bot.id && other.settings.name === bot.settings.name)
    ? assistantLabel(bot, props.assistants) : bot.settings.name
}
function duty(bot: Assistant) {
  const profile = botProfiles[bot.settings.profile]
  const title = bot.settings.title !== bot.settings.name ? bot.settings.title : ''
  return fields.value.memberDuties[bot.id]?.trim() || title || profile?.description || '频道成员'
}
function coordinationIssue(bot: Assistant) {
  if (fields.value.unassignedMemberIds?.includes(bot.id)) return '未分配工程'
  const runtime = bot.settings.runtime
  const support = props.channelRuntimes?.find(rt => rt.host === runtime.host)
  if (!support?.coordinate || !support.delegate) return '不支持协调'
  if (support.requiresExplicitModel && !runtime.model) return '请先选择模型'
  return readiness.value[runtimeKey(bot)] ?? ''
}

const explicitMembers = computed(() => selected.value.filter(bot => !bot.archived && props.channelRuntimes?.some(rt =>
  rt.host === bot.settings.runtime.host && rt.requiresExplicitModel)))
watch(() => JSON.stringify([...new Set(explicitMembers.value.map(runtimeKey))].sort()), (_, _previous, cleanup) => {
  const controller = new AbortController()
  cleanup(() => controller.abort())
  const runtimes = new Map(explicitMembers.value.map(member => [runtimeKey(member), member.settings.runtime]))
  readiness.value = {}
  for (const [key, runtime] of runtimes) {
    void getBotRuntime(runtime, controller.signal)
      .then(result => {
        if (!controller.signal.aborted && !result.available)
          readiness.value = { ...readiness.value, [key]: result.message || '宿主未就绪' }
      })
      .catch(() => {
        if (!controller.signal.aborted) readiness.value = { ...readiness.value, [key]: '运行状态待核对' }
      })
  }
}, { immediate: true })

const rows = computed(() => {
  const order = new Map([...initial.value].map((member, index) => [member, index]))
  return props.assistants.flatMap(bot => {
    const checked = selectedIds.value.has(bot.id)
    if (bot.archived && !checked && !initial.value.has(bot.id)) return []
    const needed = !bot.archived && !!props.needed?.includes(bot.settings.profile)
    const locked = checked && !!props.working?.has(bot.id)
    const candidate = !initial.value.has(bot.id) && !checked && !needed
    return [{ bot, checked, needed, locked, candidate, index: order.get(bot.id) ?? 101 }]
  }).sort((a,b) => Number(b.needed) - Number(a.needed) || a.index - b.index)
})
const visible = computed(() => rows.value.filter(({ bot, checked, candidate }) => {
  if (props.disabled && !checked) return false
  if (!term.value) return expanded.value || !candidate
  const profile = botProfiles[bot.settings.profile]
  const skills = byMember.value.get(bot.id)
  return [bot.settings.name, bot.settings.title, duty(bot), profile?.description, profile?.label, projectLabel(bot.id),
    agentHostLabels[bot.settings.runtime.host], ...skills?.skills ?? [], ...skills?.manual ?? []]
    .join(' ').toLocaleLowerCase().includes(term.value)
}))
const canExpand = computed(() => expanded.value || rows.value.some(row => row.candidate))
function clearSearch() {
  query.value = ''
  void nextTick(() => document.getElementById(id + 'search')?.focus())
}
function toggle(memberId: string, include: boolean) {
  if (props.disabled || !include && props.working?.has(memberId)) return
  const next = new Set(selectedIds.value)
  if (include) {
    const member = assistantsById.value.get(memberId)
    if (!member || member.archived || next.size >= 100) return
    next.add(memberId)
  } else next.delete(memberId)
  const members = [...next]
  const active = (key: string) => next.has(key) && assistantsById.value.get(key)?.archived === false
  const answer = fields.value.defaultAssistantId
  const defaultAssistantId = active(answer) ? answer : members.find(active) ?? ''
  const host = fields.value.coordinatorId ?? props.saved?.coordinatorId ?? props.saved?.defaultAssistantId
  fields.value = { ...fields.value, memberIds: members, defaultAssistantId,
    coordinatorId: host && next.has(host) ? host : undefined }
  error.value = ''
  void nextTick(() => {
    if (document.activeElement === document.body) document.getElementById(id + 'search')?.focus()
  })
}
function setProject(value: unknown) {
  if (!value || typeof value !== 'string' || props.projectLock) return
  const project = value === '_discussion' ? null : value
  fields.value.mainProjectId = project === (props.project ?? null) ? undefined : project
  error.value = ''
}
function setMemberProject(member: string, value: unknown) {
  if (typeof value !== 'string' || !value) return
  const memberProjects = { ...fields.value.memberProjects }
  const unassigned = new Set(fields.value.unassignedMemberIds)
  if (value === '_unassigned') unassigned.add(member)
  else unassigned.delete(member)
  if (value !== '_inherit' && value !== '_unassigned') memberProjects[member] = value
  else delete memberProjects[member]
  fields.value = { ...fields.value, memberProjects, unassignedMemberIds: [...unassigned] }
  error.value = ''
}
</script>

<template>
  <fieldset class="bot-channel-fields">
    <div class="bot-channel-preview">
      <BotChannelAvatar v-if="selected.length" :members="selected" :size="43" />
      <span v-else class="bot-channel-preview-empty" aria-hidden="true"><UsersRound :size="24" /></span>
      <div class="bot-channel-name">
        <Label :for="id + 'name'">频道名称</Label>
        <Input :id="id + 'name'" v-model="fields.name" :disabled="disabled" maxlength="128" placeholder="如  登录体验优化" required
          :aria-invalid="errorField === 'name'" :aria-describedby="errorField === 'name' ? id + 'name-error' : undefined"
          @input="error = ''" />
        <p v-if="errorField === 'name'" :id="id + 'name-error'" role="alert" class="field-error">{{ error }}</p>
      </div>
    </div>
    <div>
      <div class="channel-options" :class="{ locked: !!projectLock }">
        <div class="option">
          <Label :for="projectLock ? undefined : id + 'project'">项目</Label>
          <div v-if="projectLock" :id="id + 'project'" tabindex="-1" class="locked-project">
            <Folder :size="15" aria-hidden="true" /><span>{{ project ? projectNames.get(project) ?? '工程待核对' : '仅讨论' }}</span>
          </div>
          <Select v-else :disabled="disabled" :model-value="main || '_discussion'" @update:model-value="setProject">
            <SelectTrigger :id="id + 'project'" aria-label="选择项目" :aria-invalid="errorField === 'project'"
              :aria-describedby="errorField === 'project' ? id + 'project-error' : undefined">
              <SelectValue placeholder="请选择有效工程" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="_discussion">暂不绑定，仅讨论</SelectItem>
              <SelectItem v-for="p in projects" :key="p.id" :value="p.id" :title="p.rootPath">
                {{ projectNames.get(p.id) }}
              </SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div class="option">
          <Label :for="id + 'notifications'">通知我</Label>
          <Select :disabled="disabled" :model-value="fields.notificationMode ?? 'normal'"
            @update:model-value="value => { if (value === 'quiet' || value === 'normal') fields.notificationMode = value }">
            <SelectTrigger :id="id + 'notifications'" aria-label="通知我"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem v-for="item in notifications" :key="item.id" :value="item.id">{{ item.label }}</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>
      <div class="option mt-2">
        <Label :for="id + 'permission'">频道默认访问权限</Label>
        <Select :model-value="channelPermission(fields)" :disabled="disabled"
          @update:model-value="value => { if (value) fields.permission = value as BotPermission }">
          <SelectTrigger :id="id + 'permission'" aria-label="频道默认访问权限"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem v-for="mode in botPermissions" :key="mode" :value="mode">{{ botPermissionLabels[mode] }}</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <p class="muted text-xs mt-1">跟随频道的话题共用此设置。收紧立即生效，放宽仅影响新消息。</p>
      <p v-if="projectLock" class="muted text-xs mt-1">{{ projectLock }}</p>
      <p v-if="errorField === 'project'" :id="id + 'project-error'" role="alert" class="field-error">{{ error }}</p>
    </div>

    <section class="bot-channel-members" :aria-labelledby="id + 'members'">
      <header class="bot-channel-section-heading">
        <h3 :id="id + 'members'">频道成员</h3>
        <span class="muted me-auto" role="status">已选 {{ selectedIds.size }} 位</span>
        <Button v-if="query" type="button" variant="link" size="sm" @click="clearSearch">清除搜索</Button>
        <Button v-else-if="canExpand && !disabled" :id="id + 'candidates'" type="button" variant="link" size="sm"
          :aria-expanded="expanded" :aria-controls="id + 'list'" @click="expanded = !expanded">
          <Plus v-if="!expanded" aria-hidden="true" />{{ expanded ? '收起候选' : '添加成员' }}
        </Button>
      </header>
      <div class="bot-member-search">
        <Search :size="15" aria-hidden="true" />
        <Input :id="id + 'search'" v-model="query" type="search" aria-label="搜索助手" placeholder="搜索助手或能力"
          :aria-controls="id + 'list'" :aria-invalid="errorField === 'search'"
          :aria-describedby="errorField === 'search' ? id + 'member-error' : undefined" @keydown.enter.prevent />
      </div>
      <p v-if="errorField === 'search'" :id="id + 'member-error'" role="alert" class="field-error">{{ error }}</p>
      <ul :id="id + 'list'" class="bot-member-list">
        <li v-for="{ bot, checked, needed, locked } in visible" :key="bot.id">
          <div class="bot-member">
            <BotAvatar :avatar="bot.settings.avatar" :identity="bot.id" :size="31" />
            <span class="bot-member-text">
              <Label :for="id + bot.id">{{ memberName(bot) }}</Label>
              <small class="member-project"><Folder :size="13" aria-hidden="true" />{{ projectLabel(bot.id) }}</small>
              <small v-if="bot.archived" class="text-destructive">已归档</small>
              <small v-else-if="locked" :id="id + 'status-' + bot.id">工作进行中，移除前需先移交</small>
              <small v-else-if="needed" :class="!checked && 'text-destructive'" :id="id + 'status-' + bot.id">{{ checked ? '保存后补齐此成员' : '在办工作缺少这类助手' }}</small>
              <small v-else-if="readiness[runtimeKey(bot)]" class="text-destructive">{{ readiness[runtimeKey(bot)] }}</small>
            </span>
            <Button :id="id + 'details-' + bot.id" type="button" variant="ghost" size="icon-sm"
              :aria-label="memberName(bot) + '的分工'" :aria-expanded="details === bot.id"
              :aria-controls="details === bot.id ? id + 'note-' + bot.id : undefined" @click="details = details === bot.id ? '' : bot.id">
              <ChevronDown aria-hidden="true" />
            </Button>
            <Checkbox :id="id + bot.id" :aria-label="memberName(bot)" :model-value="checked"
              :disabled="locked || disabled || !checked && (bot.archived || selectedIds.size >= 100)"
              :aria-describedby="locked || needed ? id + 'status-' + bot.id : undefined"
              @update:model-value="toggle(bot.id, $event === true)" />
          </div>
          <div v-if="details === bot.id" :id="id + 'note-' + bot.id" class="member-note">
            <p>{{ duty(bot) }}</p>
            <p v-if="byMember.get(bot.id)?.skills.length">技能 · {{ byMember.get(bot.id)?.skills.join('、') }}</p>
            <template v-if="checked && !bot.archived && !disabled">
              <p v-if="bot.id === coordinator">按技能调用成员，汇总结果。</p>
              <p v-if="bot.id === fields.defaultAssistantId">负责一般答复。</p>
              <Button :id="id + 'assignment-' + bot.id" type="button" variant="link" size="sm"
                :aria-expanded="extra === bot.id" @click="extra = extra === bot.id ? '' : bot.id">
                {{ extra === bot.id ? '收起设置' : '调整分工与工程' }}
              </Button>
              <div v-if="extra === bot.id" class="member-editor">
                <div class="flex flex-wrap gap-1">
                  <Button v-if="fields.defaultAssistantId !== bot.id" type="button" variant="outline" size="sm"
                    @click="fields = { ...fields, defaultAssistantId: bot.id, coordinatorId: coordinator }">设为默认答复</Button>
                  <Button v-if="coordinator !== bot.id" type="button" variant="outline" size="sm" :disabled="!!coordinationIssue(bot)"
                    @click="fields.coordinatorId = bot.id">协调新工作</Button>
                </div>
                <small v-if="coordinationIssue(bot)">{{ coordinationIssue(bot) }}</small>
                <Label :for="id + 'duty-' + bot.id">频道职责</Label>
                <Textarea :id="id + 'duty-' + bot.id" v-model="fields.memberDuties[bot.id]" rows="2" maxlength="2048" placeholder="说明这位成员在频道中的分工" />
                <Label :for="id + 'project-' + bot.id">频道工程</Label>
                <Select :model-value="fields.unassignedMemberIds?.includes(bot.id) ? '_unassigned' : fields.memberProjects?.[bot.id] || '_inherit'"
                  @update:model-value="setMemberProject(bot.id, $event)">
                  <SelectTrigger :id="id + 'project-' + bot.id"><SelectValue placeholder="原工程已失效，请重新选择" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem v-if="fields.unassignedMemberIds?.includes(bot.id)" value="_unassigned">未分配 · 只读</SelectItem>
                    <SelectItem value="_inherit">{{ fields.memberProjectDefault === 'channel' ? '跟随主工程' : '沿用助手设置或话题主工程' }}</SelectItem>
                    <SelectItem v-for="p in projects" :key="p.id" :value="p.id" :title="p.rootPath">{{ projectNames.get(p.id) }} · 仅本频道</SelectItem>
                  </SelectContent>
                </Select>
                <MemberCapabilities :member="byMember.get(bot.id)" />
              </div>
            </template>
          </div>
        </li>
        <li v-for="memberId in missingIds" :key="memberId" class="bot-member bot-member-unavailable">
          助手已不可用
          <Button type="button" variant="ghost" size="icon-sm" :disabled="disabled" :aria-label="'移除不可用助手 ' + memberId"
            @click="toggle(memberId, false)"><X aria-hidden="true" /></Button>
        </li>
        <li v-if="loading" role="status" class="member-note">正在读取助手…</li>
        <li v-else-if="!visible.length" role="status" class="member-note">
          {{ term ? '没有匹配的助手，已选成员保持不变。' : canExpand ? '点添加成员或按能力搜索。' : '没有可选助手' }}
        </li>
      </ul>
      <p class="muted text-xs leading-relaxed">成员按技能协作。每位成员只能访问为其分配的工程和目录。</p>
      <p v-if="selectedIds.size >= 100" class="bot-member-hint muted">频道最多可添加 100 位助手。</p>
      <Button v-if="creating && (expanded || !visible.length)" id="bot-create-channel-assistant" type="button" size="sm" variant="outline"
        :disabled="disabled || selectedIds.size >= 100" @click="emit('newAssistant')"><UserPlus />新建助手</Button>
    </section>
  </fieldset>
</template>

<style scoped>
.bot-channel-fields { border: 0; min-inline-size: 0; padding: 0; margin: 0; gap: 13px; grid-template-columns: minmax(0, 1fr); }
.bot-channel-preview { padding-bottom: 13px; border-bottom: 1px solid var(--border); }
.bot-channel-fields [data-slot="label"], .bot-channel-section-heading h3 { font-size: 13px; line-height: 19px; font-weight: 570; color: var(--foreground); }
.bot-channel-fields :is([data-slot="input"], [data-slot="select-trigger"]), .locked-project {
  min-height: 30px; width: 100%; min-width: 0; font-size: 12px; font-weight: 400;
}
.bot-channel-fields :deep([data-slot="select-value"]) { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.channel-options { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 9px; }
.channel-options.locked { grid-template-columns: minmax(0, 1fr) minmax(0, 1.4fr); }
@container (max-width: 339px) { .channel-options:not(.locked) { grid-template-columns: minmax(0, 1fr); } }
@container (max-width: 277px) { .channel-options.locked { grid-template-columns: minmax(0, 1fr); } }
.option { min-width: 0; display: grid; gap: 5px; grid-template-columns: minmax(0, 1fr); }
.locked-project { display: flex; gap: 7px; align-items: center; background: var(--muted); border: 1px solid var(--border); border-radius: 7px; padding: 4px 8px; overflow-wrap: anywhere; }
.bot-channel-members { gap: 7px; }
.bot-channel-section-heading { align-items: center; min-height: 27px; gap: 6px; }
.bot-channel-section-heading [data-slot="button"], .member-note [data-slot="button"][data-variant="link"] { font-size: 12px; padding-inline: 0; }
.bot-member-list { border-radius: 12px; padding: 0 3px; }
.bot-member { cursor: default; padding: 5px 3px; gap: 8px; }
.bot-member-text > * { white-space: normal; overflow-wrap: anywhere; }
.bot-member-text label { cursor: pointer; }
.bot-member-text small, .member-note { color: var(--muted-foreground); font-size: 12px; line-height: 17px; }
.bot-member [data-slot="button"] { color: var(--muted-foreground); flex: none; margin-inline-end: -4px; }
.bot-member [aria-expanded="true"] svg { transform: rotate(180deg); }
.bot-member [data-slot="checkbox"] { width: 16px; height: 16px; padding: 0; }
.member-project { display: flex; align-items: center; gap: 4px; }
.member-project svg, .locked-project svg { flex: none; }
.member-note { padding: 6px 8px 12px; line-height: 1.6; overflow-wrap: anywhere; }
.member-editor { display: grid; grid-template-columns: minmax(0, 1fr); gap: 6px; }
.member-editor textarea { font-size: 13px; line-height: 1.55; min-height: 60px; max-height: 32dvh; resize: vertical; }
.field-error { margin-top: 4px; color: var(--destructive); font-size: 12px; line-height: 1.5; }
@media (max-width: 720px), (pointer: coarse) {
  .bot-channel-fields :is([data-slot="input"], [data-slot="select-trigger"]) { min-height: 44px; font-size: 16px; }
}
</style>
