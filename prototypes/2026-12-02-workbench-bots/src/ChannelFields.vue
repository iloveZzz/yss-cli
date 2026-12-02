<script setup lang="ts">
import { computed, ref, useId } from 'vue'
import { Crown, Search, UserMinus, UserPlus } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import BotFeltAvatar from './BotFeltAvatar.vue'
import { objectLabel, profiles, type Bot, type ChannelConfig } from './model'

const props = defineProps<{ bots: Bot[]; creating?: boolean; error?: string }>()
const emit = defineEmits<{ change: [] }>()
const config = defineModel<ChannelConfig>({ required: true })
const uid = useId()
const search = ref('')
const pickerOpen = ref(!!props.creating)
const members = computed(() => config.value.memberIds.flatMap(id => {
  const bot = props.bots.find(item => item.id === id)
  return bot ? [bot] : []
}))
const candidates = computed(() => {
  const query = search.value.trim().toLowerCase()
  return props.bots.filter(bot => (bot.name + ' ' + bot.title).toLowerCase().includes(query))
})

function update(values: Partial<ChannelConfig>) {
  config.value = { ...config.value, ...values }
  emit('change')
}

function chooseMember(id: string, included: boolean) {
  const existing = config.value.memberIds.filter(item => item !== id)
  const memberIds = included ? [...existing, id] : existing
  let defaultBotId = config.value.defaultBotId
  if (!memberIds.includes(defaultBotId)) defaultBotId = props.creating ? (memberIds[0] || '') : ''
  update({ memberIds, defaultBotId })
}

function keepSearchLocal(event: KeyboardEvent) {
  if (!event.isComposing && event.keyCode !== 229) event.preventDefault()
}
</script>

<template>
  <div class="object-fields">
    <div class="field">
      <Label :for="uid + '-name'">频道名称</Label>
      <Input :id="uid + '-name'" :model-value="config.name" maxlength="72" placeholder="例如 SCRM 开发团队"
        :aria-invalid="!!error && !config.name.trim()" :aria-describedby="error ? uid + '-error' : undefined"
        @update:model-value="update({ name: String($event) })" />
    </div>
    <template v-if="!creating">
      <div class="field">
        <Label :for="uid + '-title'">称号</Label>
        <Input :id="uid + '-title'" :model-value="config.title" maxlength="72" placeholder="简要说明频道用途"
          @update:model-value="update({ title: String($event) })" />
      </div>
      <div class="field">
        <Label :for="uid + '-instructions'">频道指令</Label>
        <Textarea :id="uid + '-instructions'" :model-value="config.instruction" rows="3"
          placeholder="说明频道目标、成员分工或答复要求" @update:model-value="update({ instruction: String($event) })" />
      </div>
    </template>
    <fieldset class="member-fieldset" :aria-describedby="error ? uid + '-error' : undefined">
      <legend class="field-legend">{{ creating ? '添加助手' : '频道成员' }}</legend>
      <ul v-if="!creating && members.length" class="configured-members" aria-label="已选频道成员">
        <li v-for="member in members" :key="member.id">
          <BotFeltAvatar :profile="member.profile" :size="25" />
          <span class="configured-member-name" :title="objectLabel(member, bots)">{{ objectLabel(member, bots) }}</span>
          <Crown v-if="member.id === config.defaultBotId" class="member-crown" :size="14" aria-label="默认助手" />
          <Button type="button" size="icon" variant="ghost" :aria-label="'移出 ' + objectLabel(member, bots)"
            :title="'移出 ' + objectLabel(member, bots)" @click="chooseMember(member.id, false)"><UserMinus /></Button>
        </li>
      </ul>
      <p v-if="!creating && !members.length" class="field-note">请选择至少一位成员。</p>
      <Collapsible :open="pickerOpen" @update:open="pickerOpen = $event">
        <CollapsibleTrigger v-if="!creating" as-child>
          <Button type="button" variant="outline" size="sm"><UserPlus />{{ pickerOpen ? '收起助手选择' : '添加助手' }}</Button>
        </CollapsibleTrigger>
        <CollapsibleContent class="picker-content">
          <div class="member-search pi-history-search">
            <Search :size="15" aria-hidden="true" />
            <Input v-model="search" aria-label="搜索助手" placeholder="搜索助手" @keydown.enter="keepSearchLocal" />
          </div>
          <ul v-if="candidates.length" class="member-picker-list">
            <li v-for="candidate in candidates" :key="candidate.id">
              <Checkbox :id="uid + '-' + candidate.id" :model-value="config.memberIds.includes(candidate.id)"
                @update:model-value="chooseMember(candidate.id, $event === true)" />
              <Label :for="uid + '-' + candidate.id">
                <BotFeltAvatar :profile="candidate.profile" :size="29" />
                <span class="pi-session-copy"><strong>{{ objectLabel(candidate, bots) }}</strong>
                  <small>{{ candidate.title || profiles[candidate.profile].label }}</small>
                </span>
              </Label>
            </li>
          </ul>
          <p v-else class="pi-history-note">{{ bots.length ? '未找到匹配的助手。' : '先新建一位助手，再将它加入频道。' }}</p>
        </CollapsibleContent>
      </Collapsible>
    </fieldset>
    <div v-if="members.length" class="field">
      <Label :for="uid + '-default'">默认助手</Label>
      <Select :model-value="config.defaultBotId || undefined" @update:model-value="update({ defaultBotId: String($event) })">
        <SelectTrigger :id="uid + '-default'" class="field-select"><SelectValue placeholder="选择默认助手" /></SelectTrigger>
        <SelectContent><SelectItem v-for="member in members" :key="member.id" :value="member.id">{{ objectLabel(member, bots) }}<template v-if="member.title"> · {{ member.title }}</template></SelectItem></SelectContent>
      </Select>
    </div>
    <p v-if="error" :id="uid + '-error'" class="field-error" role="alert">{{ error }}</p>
  </div>
</template>
