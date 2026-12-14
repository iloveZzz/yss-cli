<script setup lang="ts">
import { computed, nextTick, shallowRef, useId, watch } from 'vue'
import { ChevronDown, Search, UserPlus, UsersRound, X } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { assistantLabel, getBotRuntime, type Assistant, type ChannelSettings } from '@/services/workbench-bots'
import { agentHostLabels, isControlledBotHost } from '@/services/workbench-platform'
import BotAvatar from './BotAvatar.vue'
import BotChannelAvatar from './BotChannelAvatar.vue'

const props = defineProps<{ assistants: Assistant[]; projects?: { id: string; name: string }[]; creating?: boolean; loading?: boolean }>()
const emit = defineEmits<{ newAssistant: [] }>()
const fields = defineModel<ChannelSettings>({ required: true })
const id = useId()
const coordinator = computed({
  get: () => fields.value.coordinatorId ?? fields.value.defaultAssistantId,
  set: (id: string) => { fields.value = { ...fields.value, coordinatorId: id, addCoordinator: false } },
})
function setMemberProject(id: string, value: unknown) {
  const memberProjects = { ...fields.value.memberProjects }
  if (typeof value === 'string' && value !== '_inherit') memberProjects[id] = value
  else delete memberProjects[id]
  fields.value = { ...fields.value, memberProjects }
}
const query = shallowRef('')
const term = computed(() => query.value.trim().toLocaleLowerCase())
const assistantsById = computed(() => new Map(props.assistants.map(bot => [bot.id, bot])))
const selectedIds = computed(() => new Set(fields.value.memberIds))
const selected = computed(() => [...selectedIds.value].flatMap(memberId => assistantsById.value.get(memberId) ?? []))
const eligible = computed(() => selected.value.filter(bot => !bot.archived))
const missingIds = computed(() => [...selectedIds.value].filter(memberId => !assistantsById.value.has(memberId)))
const candidates = computed(() => props.assistants.filter(bot => !bot.archived && !selectedIds.value.has(bot.id)))
const matches = computed(() => candidates.value.filter(bot => [bot.settings.name, bot.settings.title, agentHostLabels[bot.settings.runtime.host]]
  .some(value => value.toLocaleLowerCase().includes(term.value))))
const readiness = shallowRef<Record<string, string>>({})
const runtimeKey = (bot: Assistant) => JSON.stringify(bot.settings.runtime)

const explicitMembers = computed(() => eligible.value.filter(bot => bot.settings.runtime.host === 'pi' || isControlledBotHost(bot.settings.runtime.host)))

watch(explicitMembers, (members, _, cleanup) => {
  const controller = new AbortController()
  cleanup(() => controller.abort())
  const runtimes = new Map(members.map(member => [runtimeKey(member), member.settings.runtime]))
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
    coordinatorId: coordinator.value || undefined,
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
      <BotChannelAvatar v-if="selected.length" :members="selected" :size="64" />
      <span v-else class="bot-channel-preview-empty" aria-hidden="true"><UsersRound :size="24" /></span>
      <div class="bot-channel-name">
        <Label :for="id + '-name'" class="sr-only">频道名称</Label>
        <Input :id="id + '-name'" v-model="fields.name" maxlength="120" placeholder="输入频道名称" required />
      </div>
    </div>

    <section class="bot-channel-members" :aria-labelledby="id + '-members'">
      <header class="bot-channel-section-heading">
        <h3 :id="id + '-members'">成员</h3>
        <span class="muted" role="status">已选 {{ selectedIds.size }} 位</span>
      </header>
      <div class="bot-member-search">
        <Search :size="15" aria-hidden="true" />
        <Input :id="id + '-search'" v-model="query" type="search" aria-label="搜索助手" placeholder="搜索助手" @keydown.enter.prevent />
      </div>
      <div class="bot-members">
        <ul class="bot-member-list">
          <li v-for="bot in [...selected, ...matches]" :key="bot.id">
            <Label :for="id + '-' + bot.id" class="bot-member" :data-selected="selectedIds.has(bot.id)">
              <BotAvatar :avatar="bot.settings.avatar" :identity="bot.id" :size="31" />
              <span class="bot-member-text">
                <strong :title="assistantLabel(bot, assistants)">{{ assistantLabel(bot, assistants) }}</strong>
                <small class="muted" :title="bot.archived ? '已归档' : readiness[runtimeKey(bot)]">
                  {{ bot.archived ? '已归档' : agentHostLabels[bot.settings.runtime.host] }}
                  <template v-if="selectedIds.has(bot.id) && !bot.archived"> · {{ bot.settings.runtime.host === 'pi' || isControlledBotHost(bot.settings.runtime.host) ? (readiness[runtimeKey(bot)] ?? '核对中') : '接手时核对' }}</template>
                </small>
              </span>
              <span v-if="bot.id === fields.defaultAssistantId || (!fields.addCoordinator && bot.id === coordinator)" class="bot-member-default">
                {{ [bot.id === fields.defaultAssistantId && '答复', !fields.addCoordinator && bot.id === coordinator && '协调'].filter(Boolean).join(' · ') }}
              </span>
              <Checkbox :id="id + '-' + bot.id" :aria-label="assistantLabel(bot, assistants)"
                :model-value="selectedIds.has(bot.id)" :disabled="!selectedIds.has(bot.id) && selectedIds.size >= 100"
                @update:model-value="toggle(bot.id, $event === true)" />
            </Label>
          </li>
          <template v-if="!loading">
            <li v-for="memberId in missingIds" :key="memberId" class="bot-member bot-member-unavailable" data-selected="true">
              <span>助手已不可用</span>
              <Button type="button" variant="ghost" size="icon-sm" :aria-label="'移除不可用助手 ' + memberId"
                @click="toggle(memberId, false)"><X aria-hidden="true" /></Button>
            </li>
          </template>
        </ul>
        <p v-if="loading" class="bot-member-hint muted" role="status">正在读取助手…</p>
        <p v-else-if="term && !matches.length" class="bot-member-hint muted">没有匹配的未选助手</p>
        <p v-else-if="!selectedIds.size && !candidates.length" class="bot-member-hint muted">没有可选助手</p>
      </div>
      <p v-if="selectedIds.size >= 100" class="bot-member-hint muted">频道最多可添加 100 位助手。</p>
      <Button v-if="creating" id="bot-create-channel-assistant" type="button" size="sm" variant="outline"
        class="bot-channel-add" :disabled="selectedIds.size >= 100" @click="emit('newAssistant')"><UserPlus />新建助手</Button>
      <div v-if="selectedIds.size" class="bot-channel-default">
        <Label :for="id + '-default'">默认答复助手</Label>
        <Select :model-value="fields.defaultAssistantId" @update:model-value="value => { if (value) fields = { ...fields, coordinatorId: coordinator || undefined, defaultAssistantId: String(value) } }" :disabled="!eligible.length">
          <SelectTrigger :id="id + '-default'" aria-label="默认答复助手"><SelectValue placeholder="请选择一位当前成员" /></SelectTrigger>
          <SelectContent><SelectItem v-for="bot in eligible" :key="bot.id" :value="bot.id">{{ assistantLabel(bot, selected) }}</SelectItem></SelectContent>
        </Select>
        <p v-if="!eligible.some(bot => bot.id === fields.defaultAssistantId)" class="bot-member-hint muted">保存前请选择一位在用成员作为默认答复助手。</p>
      </div>
      <div v-if="selectedIds.size" class="bot-channel-default">
        <Label :for="id + '-coordinator'">新事项协调员</Label>
        <Select v-model="coordinator" :disabled="!eligible.length || fields.addCoordinator">
          <SelectTrigger :id="id + '-coordinator'" aria-label="新事项协调员"><SelectValue placeholder="请选择协调员" /></SelectTrigger>
          <SelectContent><SelectItem v-for="bot in eligible" :key="bot.id" :value="bot.id">{{ assistantLabel(bot, selected) }}</SelectItem></SelectContent>
        </Select>
        <Button type="button" variant="outline" size="sm" :disabled="!fields.addCoordinator && selectedIds.size >= 100"
          @click="fields.addCoordinator = !fields.addCoordinator">{{ fields.addCoordinator ? '取消增配' : '增配专职协调员' }}</Button>
        <p class="bot-member-hint muted">{{ fields.addCoordinator ? '保存时新建一位只读协调员，沿用默认答复助手的运行时和模型。' : '专业成员可兼任，已有事项保留原主持。' }}</p>
        <p v-if="!creating && !fields.coordinatorId && !fields.addCoordinator" class="bot-member-hint muted">沿用原默认助手</p>
      </div>
    </section>

    <div class="bot-channel-details">
      <Collapsible v-if="eligible.length">
        <CollapsibleTrigger as-child><Button type="button" variant="ghost" class="bot-channel-disclosure">成员职责与频道工程<ChevronDown aria-hidden="true" /></Button></CollapsibleTrigger>
        <CollapsibleContent class="bot-fields bot-channel-detail-fields">
          <div v-for="bot in eligible" :key="bot.id">
            <Label :for="id + '-duty-' + bot.id">{{ assistantLabel(bot, selected) }} · 频道职责</Label>
            <Input :id="id + '-duty-' + bot.id" v-model="fields.memberDuties[bot.id]" maxlength="600" />
            <Select :model-value="fields.memberProjects?.[bot.id] || '_inherit'" @update:model-value="setMemberProject(bot.id, $event)">
              <SelectTrigger :aria-label="bot.settings.name + ' 的频道工程'"><SelectValue placeholder="原工程已失效，请重新选择" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="_inherit">沿用助手设置或话题主工程</SelectItem>
                <SelectItem v-for="pid in projects" :key="pid.id" :value="pid.id">{{ pid.name }} · 仅本频道</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </CollapsibleContent>
      </Collapsible>
      <Collapsible>
        <CollapsibleTrigger as-child><Button type="button" variant="ghost" class="bot-channel-disclosure">频道目标与指令<ChevronDown aria-hidden="true" /></Button></CollapsibleTrigger>
        <CollapsibleContent class="bot-fields bot-channel-detail-fields">
          <div><Label :for="id + '-title'">称号</Label><Input :id="id + '-title'" v-model="fields.title" maxlength="120" /></div>
          <div><Label :for="id + '-purpose'">频道用途</Label><Input :id="id + '-purpose'" v-model="fields.purpose" maxlength="2000" /></div>
          <div><Label :for="id + '-delivery'">常用交付要求</Label><Textarea :id="id + '-delivery'" v-model="fields.expectedDelivery" rows="2" maxlength="16000" /></div>
          <div><Label :for="id + '-instruction'">频道指令</Label><Textarea :id="id + '-instruction'" v-model="fields.instruction" rows="3" maxlength="16000" /></div>
          <div class="bot-inline-choice">
            <Checkbox
              :id="id + '-recent-work'"
              :model-value="fields.recentWorkEnabled !== false"
              @update:model-value="fields.recentWorkEnabled = $event === true"
            />
            <Label :for="id + '-recent-work'">启用本频道 48h 近期工作简报（仅注入本频道及绑定工程近况，严格隔离私聊）</Label>
          </div>
        </CollapsibleContent>
      </Collapsible>
    </div>
  </div>
</template>
