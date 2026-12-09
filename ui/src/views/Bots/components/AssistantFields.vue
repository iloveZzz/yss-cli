<script setup lang="ts">
import { useId } from 'vue'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { botProfiles, type AssistantSettings, type BotAvatarChoice, type BotProfile } from '@/services/workbench-bots'
import BotAvatarPicker from './BotAvatarPicker.vue'
import BotRuntimeFields from './BotRuntimeFields.vue'

const fields = defineModel<AssistantSettings>({ required: true })
defineProps<{
  basicsOnly?: boolean
  avatar?: BotAvatarChoice
  occupied: BotAvatarChoice[]
  saveAvatar?: (avatar: BotAvatarChoice) => Promise<boolean>
  avatarError?: string
  pending?: boolean
}>()
const id = useId()
</script>

<template>
  <div class="bot-fields">
    <div class="bot-assistant-name">
      <BotAvatarPicker v-if="avatar ?? fields.avatar" :model-value="(avatar ?? fields.avatar)!" :occupied="occupied"
        :save="saveAvatar" :save-error="avatarError" :disabled="pending" @update:model-value="fields.avatar = $event" />
      <div class="min-w-0 flex-1">
        <Label :for="id + '-name'">名称</Label>
        <Input :id="id + '-name'" v-model="fields.name" maxlength="120" required placeholder="例如 YSS Frontend" />
      </div>
    </div>
    <div><Label :for="id + '-title'">称号</Label><Input :id="id + '-title'" v-model="fields.title" maxlength="120" /></div>
    <div>
      <Label :for="id + '-role'">YSS Profile</Label>
      <Select :model-value="fields.profile" @update:model-value="fields.profile = $event as BotProfile">
        <SelectTrigger :id="id + '-role'" class="w-full"><SelectValue /></SelectTrigger>
        <SelectContent><SelectItem v-for="(profile, key) in botProfiles" :key="key" :value="key">{{ profile.label }}</SelectItem></SelectContent>
      </Select>
      <p class="muted">{{ botProfiles[fields.profile].description }}。默认仅读取助手文件夹内的技能（不自动加载全局技能），可在助手设置中调整。</p>
    </div>
    <div v-if="!basicsOnly"><Label :for="id + '-instruction'">角色指令（选填）</Label>
      <Textarea :id="id + '-instruction'" v-model="fields.instruction" :rows="4" maxlength="16000" placeholder="例如，先给结论，再列依据和待确认事项" />
      <p class="muted">补充助手长期遵守的职责、处理方式或交付格式。首条任务在会话里发送。</p></div>
    <BotRuntimeFields v-model="fields.runtime" host-label="默认宿主" model-label="默认模型" />
    <p class="muted">默认宿主用于该助手的新会话和频道派发。</p>
  </div>
</template>

<style scoped>
.bot-fields > .bot-assistant-name:has(.bot-avatar-edit) {
  grid-template-columns: auto minmax(0, 1fr);
  align-items: end;
  gap: 8px;
}
</style>
