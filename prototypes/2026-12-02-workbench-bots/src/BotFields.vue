<script setup lang="ts">
import { useId } from 'vue'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { engines, models, profiles, type BotConfig, type Engine, type ModelChoice, type Profile } from './model'

defineProps<{ error?: string; omitInstruction?: boolean }>()
const emit = defineEmits<{ change: [] }>()
const config = defineModel<BotConfig>({ required: true })
const uid = useId()

function setField<Key extends keyof BotConfig>(key: Key, value: BotConfig[Key]) {
  config.value = { ...config.value, [key]: value }
  emit('change')
}

function chooseProfile(value: unknown) {
  if (typeof value !== 'string' || !Object.hasOwn(profiles, value)) return
  setField('profile', value as Profile)
}
</script>

<template>
  <div class="object-fields">
    <div class="field">
      <Label :for="uid + '-name'">助手名称</Label>
      <Input :id="uid + '-name'" :model-value="config.name" placeholder="例如 YSS Frontend" maxlength="72"
        :aria-invalid="!!error && !config.name.trim()" :aria-describedby="error ? uid + '-error' : undefined"
        @update:model-value="setField('name', String($event))" />
      <p v-if="error" :id="uid + '-error'" class="field-error" role="alert">{{ error }}</p>
    </div>
    <div class="field">
      <Label :for="uid + '-title'">称号</Label>
      <Input :id="uid + '-title'" :model-value="config.title" placeholder="例如 前端研发工程师" maxlength="72"
        @update:model-value="setField('title', String($event))" />
    </div>
    <div class="field">
      <Label :for="uid + '-profile'">YSS Profile</Label>
      <Select :model-value="config.profile" @update:model-value="chooseProfile">
        <SelectTrigger :id="uid + '-profile'" class="field-select"><SelectValue /></SelectTrigger>
        <SelectContent><SelectItem v-for="(entry, key) in profiles" :key="key" :value="key">{{ entry.label }}</SelectItem></SelectContent>
      </Select>
      <p v-if="config.profile !== 'none'" class="field-note">{{ profiles[config.profile].instruction }}</p>
      <p class="field-note">技能来源 · {{ profiles[config.profile].skills }}</p>
    </div>
    <div v-if="!omitInstruction" class="field">
      <Label :for="uid + '-instructions'">角色指令（选填）</Label>
      <Textarea :id="uid + '-instructions'" :aria-describedby="uid + '-instructions-note'" :model-value="config.instruction" rows="3"
        placeholder="例如，先给结论，再列依据和待确认事项"
        @update:model-value="setField('instruction', String($event))" />
      <p :id="uid + '-instructions-note'" class="field-note">补充长期职责、处理方式和交付格式。首条任务在会话里发送。</p>
    </div>
    <div class="field">
      <Label :for="uid + '-engine'">新会话的默认宿主</Label>
      <Select :model-value="config.engine" @update:model-value="setField('engine', $event as Engine)">
        <SelectTrigger :id="uid + '-engine'" class="field-select"><SelectValue /></SelectTrigger>
        <SelectContent><SelectItem v-for="engine in engines" :key="engine" :value="engine">{{ engine }}</SelectItem></SelectContent>
      </Select>
    </div>
    <div class="field">
      <Label :for="uid + '-model'">新会话的默认模型</Label>
      <Select :model-value="config.model" @update:model-value="setField('model', $event as ModelChoice)">
        <SelectTrigger :id="uid + '-model'" class="field-select"><SelectValue /></SelectTrigger>
        <SelectContent><SelectItem v-for="(label, value) in models" :key="value" :value="value">{{ label }}</SelectItem></SelectContent>
      </Select>
    </div>
  </div>
</template>
