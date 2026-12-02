<script setup lang="ts">
import { computed, shallowRef, useId } from 'vue'
import { Search } from '@lucide/vue'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { assistantLabel, type Assistant, type ChannelSettings } from '@/services/workbench-bots'
import BotAvatar from './BotAvatar.vue'

const props = defineProps<{ assistants: Assistant[]; creating?: boolean }>()
const fields = defineModel<ChannelSettings>({ required: true })
const id = useId()
const query = shallowRef('')
const filtered = computed(() => props.assistants.filter(item =>
  (item.settings.name + ' ' + item.settings.title).toLocaleLowerCase().includes(query.value.trim().toLocaleLowerCase())))
const selected = computed(() => fields.value.memberIds.flatMap(id => props.assistants.find(item => item.id === id) ?? []))
function toggle(id: string, include: boolean) {
  const next = include ? [...new Set([...fields.value.memberIds, id])] : fields.value.memberIds.filter(member => member !== id)
  fields.value.memberIds = next
  if (!next.includes(fields.value.defaultAssistantId)) fields.value.defaultAssistantId = props.creating ? next[0] ?? '' : ''
}
</script>

<template>
  <div class="bot-fields">
    <div><Label :for="id + '-name'">频道名称</Label><Input :id="id + '-name'" v-model="fields.name" maxlength="120" placeholder="例如 SCRM 开发团队" required /></div>
    <div><Label :for="id + '-title'">称号</Label><Input :id="id + '-title'" v-model="fields.title" maxlength="120" /></div>
    <div><Label :for="id + '-instruction'">频道指令</Label><Textarea :id="id + '-instruction'" v-model="fields.instruction" :rows="3" maxlength="16000" /></div>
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
            <strong class="min-w-0 flex-1 break-words">{{ assistantLabel(bot, assistants) }}</strong>
            <small v-if="bot.id === fields.defaultAssistantId" class="muted">默认</small>
          </Label>
        </li>
        <li v-if="!filtered.length" class="muted px-2 py-2">{{ assistants.length ? '没有匹配助手' : '请先新建助手' }}</li>
      </ul>
    </div>
    <div v-if="selected.length">
      <p class="text-sm font-medium">默认接手助手</p>
      <Select v-model="fields.defaultAssistantId">
        <SelectTrigger aria-label="默认接手助手" class="w-full"><SelectValue placeholder="请选择一位当前成员" /></SelectTrigger>
        <SelectContent><SelectItem v-for="bot in selected" :key="bot.id" :value="bot.id">{{ assistantLabel(bot, selected) }}</SelectItem></SelectContent>
      </Select>
    </div>
  </div>
</template>
