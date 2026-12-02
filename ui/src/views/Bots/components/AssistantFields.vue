<script setup lang="ts">
import { useId } from 'vue'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { botProfiles, type AssistantSettings, type BotProfile } from '@/services/workbench-bots'
import type { AgentModelOption } from '@/services/workbench-agent'
import BotModelSelect from './BotModelSelect.vue'

const fields = defineModel<AssistantSettings>({ required: true })
defineProps<{ models: AgentModelOption[] }>()
const id = useId()
</script>

<template>
  <div class="bot-fields">
    <div><Label :for="id + '-name'">名称</Label><Input :id="id + '-name'" v-model="fields.name" maxlength="120" required placeholder="例如 YSS Frontend" /></div>
    <div><Label :for="id + '-title'">称号</Label><Input :id="id + '-title'" v-model="fields.title" maxlength="120" /></div>
    <div>
      <Label :for="id + '-role'">YSS Profile</Label>
      <Select :model-value="fields.profile" @update:model-value="fields.profile = $event as BotProfile">
        <SelectTrigger :id="id + '-role'" class="w-full"><SelectValue /></SelectTrigger>
        <SelectContent><SelectItem v-for="(profile, key) in botProfiles" :key="key" :value="key">{{ profile.label }}</SelectItem></SelectContent>
      </Select>
      <p class="muted">{{ botProfiles[fields.profile].description }}。关联工程后，Pi 可使用该工程 <code>.agents/skills</code> 中符合范围的技能。</p>
    </div>
    <div><Label :for="id + '-instruction'">角色指令</Label>
      <Textarea :id="id + '-instruction'" v-model="fields.instruction" :rows="4" maxlength="16000" placeholder="描述助手的职责和交付内容" /></div>
    <div><p class="text-sm font-medium">默认宿主</p><p class="muted">Pi</p></div>
    <div><p class="text-sm font-medium">默认模型</p><BotModelSelect v-model="fields.runtime.model" :models="models" label="默认模型" /></div>
  </div>
</template>
