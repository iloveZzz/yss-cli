<script setup lang="ts">
import { computed, shallowRef, useId, watch } from 'vue'
import { Search, UserPlus } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { assistantLabel, getBotRuntime, type Assistant, type ChannelSettings } from '@/services/workbench-bots'
import { agentHostLabels } from '@/services/workbench-platform'
import BotAvatar from './BotAvatar.vue'

const props = defineProps<{ assistants: Assistant[]; creating?: boolean }>()
const emit = defineEmits<{ newAssistant: [] }>()
const fields = defineModel<ChannelSettings>({ required: true })
const id = useId()
const query = shallowRef('')
const filtered = computed(() => props.assistants.filter(item =>
  (!item.archived || fields.value.memberIds.includes(item.id))
  && (item.settings.name + ' ' + item.settings.title).toLocaleLowerCase().includes(query.value.trim().toLocaleLowerCase())))
const selected = computed(() => fields.value.memberIds.flatMap(id => props.assistants.find(item => item.id === id) ?? []))
const readiness = shallowRef<Record<string, string>>({})
watch(selected, (members, _, cleanup) => {
  const controller = new AbortController()
  cleanup(() => controller.abort())
  const runtimes = new Map<string, ReturnType<typeof getBotRuntime>>()
  for (const member of members.filter(item => !item.archived)) {
    const runtime = member.settings.runtime
    const key = JSON.stringify(runtime)
    let check = runtimes.get(key)
    if (!check) { check = getBotRuntime(runtime, controller.signal); runtimes.set(key, check) }
    void check.then(result => {
      if (!controller.signal.aborted) readiness.value = { ...readiness.value, [member.id]: result.available ? '可运行' : result.message || '宿主未就绪' }
    }).catch(() => {
      if (!controller.signal.aborted) readiness.value = { ...readiness.value, [member.id]: '运行状态待核对' }
    })
  }
}, { immediate: true })
function toggle(id: string, include: boolean) {
  const next = include ? [...new Set([...fields.value.memberIds, id])] : fields.value.memberIds.filter(member => member !== id)
  fields.value.memberIds = next
  if (!next.includes(fields.value.defaultAssistantId)) fields.value.defaultAssistantId = props.creating ? next[0] ?? '' : ''
}
</script>

<template>
  <div class="bot-fields">
    <div><Label :for="id + '-name'">频道名称</Label><Input :id="id + '-name'" v-model="fields.name" maxlength="120" placeholder="例如 SCRM 开发团队" required /></div>
    <Collapsible :default-open="!creating">
      <CollapsibleTrigger as-child><Button type="button" variant="outline" size="sm">频道目标与指令</Button></CollapsibleTrigger>
      <CollapsibleContent class="bot-fields mt-2">
        <div><Label :for="id + '-title'">称号</Label><Input :id="id + '-title'" v-model="fields.title" maxlength="120" /></div>
        <div><Label :for="id + '-purpose'">频道用途</Label><Input :id="id + '-purpose'" v-model="fields.purpose" maxlength="2000" /></div>
        <div><Label :for="id + '-delivery'">常用交付要求</Label><Textarea :id="id + '-delivery'" v-model="fields.expectedDelivery" rows="2" maxlength="16000" /></div>
        <div><Label :for="id + '-instruction'">频道指令</Label><Textarea :id="id + '-instruction'" v-model="fields.instruction" rows="3" maxlength="16000" /></div>
      </CollapsibleContent>
    </Collapsible>
    <div>
      <Label :for="id + '-search'">添加助手</Label>
      <div class="relative bot-member-search"><Search class="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2" aria-hidden="true" />
        <Input :id="id + '-search'" v-model="query" type="search" class="pl-9" placeholder="搜索助手" @keydown.enter.prevent />
      </div>
      <ul class="bot-members">
        <li v-for="bot in filtered" :key="bot.id">
          <Label :for="id + '-' + bot.id" class="bot-member">
            <Checkbox :id="id + '-' + bot.id" :model-value="fields.memberIds.includes(bot.id)"
              @update:model-value="toggle(bot.id, $event === true)" />
            <BotAvatar :profile="bot.settings.profile" :size="26" />
            <span class="min-w-0 flex-1 break-words"><strong>{{ assistantLabel(bot, assistants) }}</strong>
              <small class="muted block">{{ bot.archived ? '已归档' : agentHostLabels[bot.settings.runtime.host] + ' · ' + (readiness[bot.id] ?? '待核对') }}</small>
            </span>
            <small v-if="bot.id === fields.defaultAssistantId" class="muted">默认</small>
          </Label>
        </li>
        <li v-if="!filtered.length" class="muted px-2 py-2">{{ assistants.length ? '没有匹配助手' : '请先新建助手' }}</li>
      </ul>
      <Button v-if="creating" id="bot-create-channel-assistant" type="button" size="sm" variant="outline" @click="emit('newAssistant')"><UserPlus />在此新建助手</Button>
    </div>
    <div v-if="selected.length">
      <p class="text-sm font-medium">默认接手助手</p>
      <Select v-model="fields.defaultAssistantId">
        <SelectTrigger aria-label="默认接手助手" class="w-full"><SelectValue placeholder="请选择一位当前成员" /></SelectTrigger>
        <SelectContent><SelectItem v-for="bot in selected.filter(item => !item.archived)" :key="bot.id" :value="bot.id">{{ assistantLabel(bot, selected) }}</SelectItem></SelectContent>
      </Select>
    </div>
    <Collapsible v-if="selected.length">
      <CollapsibleTrigger as-child><Button type="button" variant="outline" size="sm">成员职责</Button></CollapsibleTrigger>
      <CollapsibleContent class="bot-fields mt-2">
        <div v-for="bot in selected" :key="bot.id">
          <Label :for="id + '-duty-' + bot.id">{{ assistantLabel(bot, selected) }} · 频道职责</Label>
          <Input :id="id + '-duty-' + bot.id" v-model="fields.memberDuties[bot.id]" maxlength="600" />
        </div>
      </CollapsibleContent>
    </Collapsible>
  </div>
</template>
