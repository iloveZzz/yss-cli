<script setup lang="ts">
import { computed, nextTick, shallowRef, useId, watch } from 'vue'
import { ChevronDown, ClipboardCheck, Folder, ScrollText, Search, UserPlus, UsersRound, X } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { assistantLabel, getBotRuntime, type Assistant, type ChannelRuntime, type ChannelSettings } from '@/services/workbench-bots'
import { agentHostLabels } from '@/services/workbench-platform'
import type { ChannelCapability } from '@yss/protocol/contracts/bot-channel-capabilities.js'
import ChannelRoutingSettings from './ChannelRoutingSettings.vue'
import MemberCapabilities from './MemberCapabilities.vue'
import BotAvatar from './BotAvatar.vue'
import BotChannelAvatar from './BotChannelAvatar.vue'

const props = defineProps<{ saved?: ChannelSettings; capabilities?: ChannelCapability[]; assistants: Assistant[]; channelRuntimes?: ChannelRuntime[]; projects?: { id: string; name: string }[]; creating?: boolean; loading?: boolean }>()
const byMember = computed(() => new Map(props.capabilities?.map(member => [member.assistantId, member])))
const emit = defineEmits<{ newAssistant: [] }>()
const fields = defineModel<ChannelSettings>({ required: true })
const id = useId()
const coordinator = computed({
  get: () => fields.value.coordinatorId ?? fields.value.defaultAssistantId,
  set: (id: string) => { fields.value = { ...fields.value, coordinatorId: id, addCoordinator: false } },
})
function setMemberProject(id: string, value: unknown) {
  const memberProjects = { ...fields.value.memberProjects }
  if (typeof value !== 'string') return
  const unassigned = new Set(fields.value.unassignedMemberIds)
  if (value === '_unassigned') unassigned.add(id)
  else unassigned.delete(id)
  if (value !== '_inherit' && value !== '_unassigned') memberProjects[id] = value
  else delete memberProjects[id]
  fields.value = { ...fields.value, memberProjects, unassignedMemberIds: [...unassigned] }
}
const documents = [
  { key: 'expectedDelivery', label: '交付要求模板', icon: ClipboardCheck },
  { key: 'instruction', label: '频道指令', icon: ScrollText },
] as const
const projectNames = computed(() => new Map(props.projects?.map(project => [project.id, project.name])))
function projectLabel(memberId: string) {
  if (fields.value.unassignedMemberIds?.includes(memberId)) return '未分配 · 只读'
  const project = fields.value.memberProjects?.[memberId]
  if (!project) return fields.value.memberProjectDefault === 'channel' ? '跟随主工程' : '沿用默认工程'
  return projectNames.value.get(project) ?? '原工程已失效'
}
const query = shallowRef('')
const term = computed(() => query.value.trim().toLocaleLowerCase())
const assistantsById = computed(() => new Map(props.assistants.map(bot => [bot.id, bot])))
const selectedIds = computed(() => new Set(fields.value.memberIds))
const selected = computed(() => [...selectedIds.value].flatMap(memberId => assistantsById.value.get(memberId) ?? []))
const eligible = computed(() => selected.value.filter(bot => !bot.archived))
const missingIds = computed(() => [...selectedIds.value].filter(memberId => !assistantsById.value.has(memberId)))
const candidates = computed(() => props.assistants.filter(bot => !bot.archived && !selectedIds.value.has(bot.id)))
const matches = computed(() => [...selected.value, ...candidates.value].filter(bot => [
  bot.settings.name, bot.settings.title, agentHostLabels[bot.settings.runtime.host],
].some(value => value.toLocaleLowerCase().includes(term.value))))
function memberName(bot: Assistant) {
  return props.assistants.some(other => other.id !== bot.id && other.settings.name === bot.settings.name)
    ? assistantLabel(bot, props.assistants) : bot.settings.name
}
const readiness = shallowRef<Record<string, string>>({})
const runtimeKey = (bot: Assistant) => JSON.stringify(bot.settings.runtime)

function coordinationIssue(bot: Assistant) {
  if (fields.value.unassignedMemberIds?.includes(bot.id)) return '未分配工程'
  const runtime = bot.settings.runtime
  const support = props.channelRuntimes?.find(rt => rt.host === runtime.host)
  if (!support?.coordinate || !support.delegate) return '不支持协调'
  if (support.requiresExplicitModel && !runtime.model) return '请先选择模型'
  const status = readiness.value[runtimeKey(bot)]
  return status && status !== '可运行' ? status : ''
}
const explicitMembers = computed(() => eligible.value.filter(bot => props.channelRuntimes?.some(rt =>
  rt.host === bot.settings.runtime.host && rt.requiresExplicitModel)))

// Editing examples in the routing form must not restart an in-flight runtime check.
watch(() => JSON.stringify([...new Set(explicitMembers.value.map(runtimeKey))].sort()), (_, _previous, cleanup) => {
  const controller = new AbortController()
  cleanup(() => controller.abort())
  const runtimes = new Map(explicitMembers.value.map(member => [runtimeKey(member), member.settings.runtime]))
  readiness.value = {}
  for (const [key, runtime] of runtimes) {
    void getBotRuntime(runtime, controller.signal)
      .then(result => {
        if (!controller.signal.aborted) readiness.value = { ...readiness.value, [key]: result.available ? '可运行' : result.message || '宿主未就绪' }
      })
      .catch(() => {
        if (!controller.signal.aborted) readiness.value = { ...readiness.value, [key]: '运行状态待核对' }
      })
  }
}, { immediate: true })

function toggle(memberId: string, include: boolean) {
  const next = new Set(selectedIds.value)
  if (include) {
    const member = assistantsById.value.get(memberId)
    if (!member || member.archived || next.size >= 100) return
    next.add(memberId)
  } else next.delete(memberId)
  const focused = document.activeElement
  const checkbox = focused instanceof HTMLElement && focused.id === id + '-' + memberId ? focused : undefined
  const defaultId = fields.value.defaultAssistantId
  const defaultAvailable = next.has(defaultId) && assistantsById.value.get(defaultId)?.archived === false
  fields.value = {
    ...fields.value,
    memberIds: [...next],
    coordinatorId: props.creating ? coordinator.value || undefined : coordinator.value,
    defaultAssistantId: defaultAvailable ? defaultId
      : props.creating ? [...next].find(key => assistantsById.value.get(key)?.archived === false) ?? '' : '',
  }
  if (checkbox) void nextTick(() => {
    if (checkbox.isConnected) checkbox.focus()
    else document.getElementById(id + '-search')?.focus()
  })
}
</script>

<template>
  <div class="bot-channel-fields">
    <div class="bot-channel-preview">
      <BotChannelAvatar v-if="selected.length" :members="selected" :size="42" />
      <span v-else class="bot-channel-preview-empty" aria-hidden="true"><UsersRound :size="24" /></span>
      <div class="bot-channel-name">
        <Label :for="id + '-name'">频道名称</Label>
        <Input :id="id + '-name'" v-model="fields.name" maxlength="120" placeholder="输入频道名称" required />
      </div>
    </div>

    <section v-if="selectedIds.size" class="bot-channel-roles" aria-label="角色分工">
      <div class="bot-channel-default">
        <Label :for="id + '-default'">默认答复助手</Label>
        <Select :model-value="fields.defaultAssistantId" @update:model-value="value => { if (value) fields = { ...fields, coordinatorId: creating ? coordinator || undefined : coordinator, defaultAssistantId: String(value) } }" :disabled="!eligible.length">
          <SelectTrigger :id="id + '-default'" aria-label="默认答复助手"><SelectValue placeholder="请选择一位当前成员" /></SelectTrigger>
          <SelectContent><SelectItem v-for="bot in eligible" :key="bot.id" :value="bot.id" :title="assistantLabel(bot, assistants)">{{ memberName(bot) }}</SelectItem></SelectContent>
        </Select>
        <p v-if="!eligible.some(bot => bot.id === fields.defaultAssistantId)" class="bot-member-hint muted">请选择在用成员。</p>
      </div>
      <div class="bot-channel-default">
        <Label :for="id + '-coordinator'">新事项协调员</Label>
        <Select v-model="coordinator" :disabled="!eligible.length || fields.addCoordinator">
          <SelectTrigger :id="id + '-coordinator'" aria-label="新事项协调员"><SelectValue placeholder="请选择协调员" /></SelectTrigger>
          <SelectContent>
            <SelectItem v-for="bot in eligible" :key="bot.id" :value="bot.id" :disabled="!!coordinationIssue(bot)"
              :title="assistantLabel(bot, assistants)">{{ memberName(bot) }} {{ coordinationIssue(bot) }}</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <div class="bot-role-note">
        <p class="bot-member-hint muted">{{ fields.addCoordinator ? '保存时新建只读协调员，沿用默认答复助手的运行时和模型。' : '成员可兼任，已有事项保留原主持。' }}</p>
        <Button type="button" variant="ghost" size="sm" class="bot-add-coordinator" :disabled="!fields.addCoordinator && selectedIds.size >= 100"
          @click="fields.addCoordinator = !fields.addCoordinator">{{ fields.addCoordinator ? '取消增配' : '增配专职协调员' }}</Button>
        <p v-if="!creating && fields.coordinatorId === '' && !fields.addCoordinator" class="bot-member-hint muted">原协调员已移除，请重新选择。</p>
        <p v-else-if="!creating && !fields.coordinatorId && !fields.addCoordinator" class="bot-member-hint muted">沿用原默认助手</p>
      </div>
    </section>

    <ChannelRoutingSettings v-if="selectedIds.size" v-model="fields" :saved="saved" :assistants="assistants" :capabilities="capabilities" />

    <section class="bot-channel-members" :aria-labelledby="id + '-members'">
      <header class="bot-channel-section-heading">
        <h3 :id="id + '-members'">频道成员</h3>
        <span class="muted" role="status">已选 {{ selectedIds.size }} 位</span>
      </header>
      <div class="bot-member-search">
        <Search :size="15" aria-hidden="true" />
        <Input :id="id + '-search'" v-model="query" type="search" aria-label="搜索助手" placeholder="搜索助手" @keydown.enter.prevent />
      </div>
      <div class="bot-members">
        <ul class="bot-member-list">
          <Collapsible v-for="bot in matches" :key="bot.id" as="li">
            <div class="bot-member" :data-selected="selectedIds.has(bot.id)">
              <CollapsibleTrigger v-if="selectedIds.has(bot.id) && !bot.archived" as-child>
                <button type="button" class="member-summary" :aria-label="memberName(bot) + ' 的职责与工程'">
                  <BotAvatar :avatar="bot.settings.avatar" :identity="bot.id" :size="30" />
                  <span class="bot-member-text">
                    <span class="member-heading">
                      <strong :title="[assistantLabel(bot, assistants), agentHostLabels[bot.settings.runtime.host], readiness[runtimeKey(bot)]].filter(Boolean).join(' · ')">{{ memberName(bot) }}</strong>
                      <span v-if="bot.id === fields.defaultAssistantId" class="bot-member-default">答复</span>
                      <span v-if="!fields.addCoordinator && bot.id === coordinator" class="bot-member-default">协调</span>
                    </span>
                    <small v-if="readiness[runtimeKey(bot)] && readiness[runtimeKey(bot)] !== '可运行'"
                      class="text-destructive" :title="readiness[runtimeKey(bot)]">{{ readiness[runtimeKey(bot)] }}</small>
                    <small class="muted duty-preview" :title="fields.memberDuties[bot.id]">{{ fields.memberDuties[bot.id]?.trim() || '添加频道职责' }}</small>
                    <small class="member-project" :class="{ override: fields.memberProjects?.[bot.id], invalid: fields.memberProjects?.[bot.id] && !projectNames.has(fields.memberProjects[bot.id]) }">
                      <Folder :size="12" aria-hidden="true" /><span :title="projectLabel(bot.id)">{{ projectLabel(bot.id) }}</span>
                    </small>
                  </span>
                  <ChevronDown class="angle" :size="15" aria-hidden="true" />
                </button>
              </CollapsibleTrigger>
              <Label v-else :for="id + '-' + bot.id" class="member-summary">
                <BotAvatar :avatar="bot.settings.avatar" :identity="bot.id" :size="28" />
                <span class="bot-member-text">
                  <strong :title="assistantLabel(bot, assistants)">{{ memberName(bot) }}</strong>
                  <small v-if="bot.archived" class="text-destructive">已归档</small>
                  <small v-else class="muted">{{ bot.settings.title }}</small>
                </span>
              </Label>
              <Checkbox :id="id + '-' + bot.id" :aria-label="assistantLabel(bot, assistants)"
                :model-value="selectedIds.has(bot.id)" :disabled="!selectedIds.has(bot.id) && selectedIds.size >= 100"
                @update:model-value="toggle(bot.id, $event === true)" />
            </div>
            <CollapsibleContent v-if="selectedIds.has(bot.id) && !bot.archived" class="channel-reveal">
              <div class="member-editor bot-channel-default">
                <Label :for="id + '-duty-' + bot.id" class="duty-label">{{ memberName(bot) }} · 频道职责</Label>
                <Textarea :id="id + '-duty-' + bot.id" v-model="fields.memberDuties[bot.id]" rows="2" maxlength="600" placeholder="说明这位成员在频道中的分工" />
                <Label :for="id + '-project-' + bot.id">频道工程</Label>
                <Select :model-value="fields.unassignedMemberIds?.includes(bot.id) ? '_unassigned' : fields.memberProjects?.[bot.id] || '_inherit'" @update:model-value="setMemberProject(bot.id, $event)">
                  <SelectTrigger :id="id + '-project-' + bot.id" :aria-label="bot.settings.name + ' 的频道工程'"><SelectValue placeholder="原工程已失效，请重新选择" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem v-if="fields.unassignedMemberIds?.includes(bot.id)" value="_unassigned">未分配 · 只读</SelectItem>
                    <SelectItem value="_inherit">{{ fields.memberProjectDefault === 'channel' ? '跟随主工程' : '沿用助手设置或话题主工程' }}</SelectItem>
                    <SelectItem v-for="pid in projects" :key="pid.id" :value="pid.id">{{ pid.name }} · 仅本频道</SelectItem>
                  </SelectContent>
                </Select>
                <MemberCapabilities :member="byMember.get(bot.id)" />
              </div>
            </CollapsibleContent>
          </Collapsible>
          <template v-if="!loading">
            <li v-for="memberId in missingIds" :key="memberId" class="bot-member bot-member-unavailable" data-selected="true">
              <span>助手已不可用</span>
              <Button type="button" variant="ghost" size="icon-sm" :aria-label="'移除不可用助手 ' + memberId"
                @click="toggle(memberId, false)"><X aria-hidden="true" /></Button>
            </li>
          </template>
        </ul>
        <p v-if="loading" class="bot-member-hint muted" role="status">正在读取助手…</p>
        <p v-else-if="term && !matches.length" class="bot-member-hint muted">没有匹配的助手</p>
        <p v-else-if="!selectedIds.size && !candidates.length" class="bot-member-hint muted">没有可选助手</p>
      </div>
      <p v-if="selectedIds.size >= 100" class="bot-member-hint muted">频道最多可添加 100 位助手。</p>
      <Button v-if="creating" id="bot-create-channel-assistant" type="button" size="sm" variant="outline"
        class="bot-channel-add" :disabled="selectedIds.size >= 100" @click="emit('newAssistant')"><UserPlus />新建助手</Button>
    </section>

    <div class="bot-channel-details">
      <Collapsible>
        <CollapsibleTrigger as-child><Button type="button" variant="ghost" class="bot-channel-disclosure">频道目标与指令<ChevronDown aria-hidden="true" /></Button></CollapsibleTrigger>
        <CollapsibleContent class="channel-reveal">
          <div class="bot-fields bot-channel-detail-fields">
            <div><Label :for="id + '-title'">称号</Label><Input :id="id + '-title'" v-model="fields.title" maxlength="120" /></div>
            <div><Label :for="id + '-purpose'">频道用途</Label><Textarea :id="id + '-purpose'" v-model="fields.purpose" rows="2" maxlength="2000" /></div>
            <div class="channel-documents">
              <Collapsible v-for="doc in documents" :key="doc.key">
                <CollapsibleTrigger as-child>
                  <button class="document-summary" type="button" :aria-label="doc.label">
                    <component :is="doc.icon" :size="16" aria-hidden="true" />
                    <span>{{ doc.label }}</span>
                    <ChevronDown class="angle" :size="15" aria-hidden="true" />
                    <small class="muted">{{ fields[doc.key]?.trim() || '尚未填写' }}</small>
                  </button>
                </CollapsibleTrigger>
                <CollapsibleContent class="channel-reveal">
                  <div class="document-editor">
                    <Textarea v-model="fields[doc.key]" :aria-label="doc.label" rows="5" maxlength="16000" />
                    <small class="muted">{{ fields[doc.key]?.length || 0 }} / 16000</small>
                  </div>
                </CollapsibleContent>
              </Collapsible>
            </div>
            <div class="bot-inline-choice">
              <Checkbox
                :id="id + '-recent-work'"
                :model-value="fields.recentWorkEnabled !== false"
                @update:model-value="fields.recentWorkEnabled = $event === true"
              />
              <Label :for="id + '-recent-work'">近期工作简报（48 小时）</Label>
            </div>
            <small class="muted">仅包含本频道和绑定工程的近况，不含私聊。</small>
          </div>
        </CollapsibleContent>
      </Collapsible>
    </div>
  </div>
</template>

<style scoped>
.bot-members { max-block-size: none; overflow: visible; padding: 0; }
.bot-member:not(.bot-member-unavailable) { padding: 0 10px 0 0; cursor: default; gap: 6px; }
.member-summary, .document-summary {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 1;
  padding: 9px 6px 9px 10px;
  cursor: pointer;
  text-align: start;
  line-height: 1.4;
}
.member-summary:focus-visible, .document-summary:focus-visible { outline: 2px solid var(--ring); outline-offset: -2px; }
.member-summary:hover, .document-summary:hover { background: var(--accent); }
.member-heading, .member-project { display: flex; align-items: center; gap: 4px; }
.member-heading strong, .member-project span { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.member-project, .angle { color: var(--muted-foreground); }
.member-project.override, .document-summary > svg:first-child, [data-state=open] > .angle { color: var(--yss-color-primary-control); }
.member-project.invalid { color: var(--destructive); }
.bot-member-default, .member-summary svg, .angle { flex-shrink: 0; }
.member-summary .duty-preview { font-size: 12px; }
.member-editor { grid-template-columns: minmax(0, 1fr); padding: 10px 12px 13px; gap: 6px; }
.duty-label { overflow-wrap: anywhere; }
.member-editor textarea { margin-bottom: 4px; }
.bot-channel-fields textarea { font-size: 13px; line-height: 1.55; min-height: 60px; max-height: 32dvh; resize: vertical; }
.bot-fields .channel-documents { gap: 0; border: 1px solid var(--border); border-radius: 10px; overflow: hidden; grid-template-columns: minmax(0, 1fr); }
.channel-documents > div + div { border-top: 1px solid var(--border); }
.document-summary {
  width: 100%;
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  padding: 11px;
  gap: 4px 8px;
  font-size: 13px;
  font-weight: 600;
}
.document-summary small {
  grid-column: 2 / -1;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  max-height: 3.1em;
  -webkit-box-orient: vertical;
  overflow: hidden;
  overflow-wrap: anywhere;
  font-size: 12px;
  font-weight: 400;
  line-height: 1.55;
}
.document-summary[data-state=open] small { max-height: 0; opacity: 0; }
.document-editor { padding: 2px 10px 8px; text-align: end; }
.document-editor textarea { min-height: 124px; }
.channel-reveal { overflow: hidden; }
[data-state=open] > .angle { transform: rotate(180deg); }
@media (prefers-reduced-motion: no-preference) {
  .document-summary small { transition: max-height 150ms ease, opacity 120ms ease; }
  .angle { transition: transform 160ms ease; }
  .channel-reveal[data-state=open] { animation: channel-expand 180ms ease-out; }
  .channel-reveal[data-state=closed] { animation: channel-expand 140ms ease-in reverse; }
}
@keyframes channel-expand {
  from { height: 0; opacity: 0; }
  to { height: var(--reka-collapsible-content-height); opacity: 1; }
}
</style>
