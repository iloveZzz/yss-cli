<script setup lang="ts">
import { faces, faceOf, type Face } from '@yss/protocol/bot-interactions'
import { useId } from 'vue'
import HelpTip from '@/components/HelpTip.vue'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { botProfiles, type AssistantDraftSuggestion, type AssistantSettings, type BotAvatarChoice, type BotProfile } from '@/services/workbench-bots'
import AssistantDraftSuggestionPanel from './AssistantDraftSuggestion.vue'
import BotAvatarPicker from './BotAvatarPicker.vue'
import BotRuntimeFields from './BotRuntimeFields.vue'

const fields = defineModel<AssistantSettings>({ required: true })
const props = defineProps<{
  basicsOnly?: boolean
  draftTools?: boolean
  avatar?: BotAvatarChoice
  occupied: BotAvatarChoice[]
  idleFace?: Face
  saveAvatar?: (avatar: BotAvatarChoice, idleFace?: Face | null) => Promise<boolean>
  avatarError?: string
  pending?: boolean
}>()
const id = useId()
async function changeFace(event: Event) {
  const select = event.target as HTMLSelectElement
  const face = faceOf(select.value)
  if (props.saveAvatar && props.avatar) {
    select.value = faceOf(props.idleFace) ?? ''
    await props.saveAvatar(props.avatar, face ?? null)
  } else fields.value.idleFace = face
}


function applySuggestion(suggestion: AssistantDraftSuggestion) {
  fields.value = { ...fields.value, ...suggestion }
}
</script>

<template>
  <div class="bot-fields">
    <div class="bot-assistant-name">
      <BotAvatarPicker v-if="avatar ?? fields.avatar" :model-value="(avatar ?? fields.avatar)!" :occupied="occupied"
        :save="saveAvatar" :save-error="avatarError" :disabled="pending" @update:model-value="fields.avatar = $event" />
      <div class="min-w-0 flex-1">
        <Label :for="id + '-name'">名称</Label>
        <Input :id="id + '-name'" v-model="fields.name" maxlength="120" required placeholder="例如 产品需求工程师 / 前端开发工程师" />
      </div>
    </div>
    <div>
      <Label :for="id + '-idle'">空闲表情</Label>
      <select :id="id + '-idle'" class="mt-1 h-8 w-full rounded-md border bg-background px-2 text-sm"
        :disabled="pending" :value="faceOf(saveAvatar ? idleFace : fields.idleFace) ?? ''" @change="changeFace">
        <option value="">跟随工作台</option>
        <option v-for="(name, key) in faces" :key="key" :value="key">{{ name }}</option>
      </select>
      <p v-if="avatarError" class="text-xs text-destructive" role="alert">{{ avatarError }}</p>
    </div>
    <div><Label :for="id + '-title'">称号</Label><Input :id="id + '-title'" v-model="fields.title" maxlength="120" /></div>
    <div>
      <div class="flex items-center gap-1">
        <Label :for="id + '-role'">角色类型</Label>
        <HelpTip label="查看角色与技能说明" :title="botProfiles[fields.profile].label" :text="botProfiles[fields.profile].description"
          meta="角色建议仅用于新建。已保存或复制的助手沿用原组合，可在「技能组合」中导入本机技能副本。" />
      </div>
      <Select :model-value="fields.profile" @update:model-value="fields.profile = $event as BotProfile">
        <SelectTrigger :id="id + '-role'" aria-label="角色类型" class="w-full">
          <SelectValue>{{ botProfiles[fields.profile].label }}</SelectValue>
        </SelectTrigger>
        <SelectContent class="w-(--reka-select-trigger-width)">
          <SelectItem
            v-for="(profile, key) in botProfiles"
            :key="key"
            :value="key"
            :text-value="profile.label"
            class="items-start py-2"
          >
            <div class="grid min-w-0 gap-0.5">
              <span class="leading-tight font-medium">{{ profile.label }}</span>
              <span class="text-xs leading-snug text-muted-foreground whitespace-normal">{{ profile.description }}</span>
            </div>
          </SelectItem>
        </SelectContent>
      </Select>
      <p v-if="fields.profile === 'review'" class="mt-1 rounded-md border border-border bg-muted/40 px-2.5 py-1.5 text-xs text-muted-foreground">
        代码审查助手默认以只读（readOnly）运行，权限上限为按次审批修改（不支持完全放开），对外跨助手委派亦锁定只读；将既有可写助手切换为此角色时，权限会自动收紧为只读。
      </p>
    </div>
    <div v-if="!basicsOnly"><Label :for="id + '-instruction'">角色指令（选填）</Label>
      <Textarea :id="id + '-instruction'" v-model="fields.instruction" :rows="4" maxlength="16000" placeholder="例如，先给结论，再列依据和待确认事项" />
      <p class="muted">补充助手长期遵守的职责、处理方式或交付格式。首条任务在会话里发送。</p></div>
    <AssistantDraftSuggestionPanel v-if="draftTools" :fields="fields" :disabled="pending" @apply="applySuggestion" />
    <p class="border-t pt-2 text-muted-foreground">未单独设置的所有话题跟随此模型。已有任务的话题切换前需确认。频道按接手助手派发。</p>
    <BotRuntimeFields v-model="fields.runtime" :host-label="draftTools ? '默认 Agent' : '默认宿主'"
      model-label="默认模型" :allow-test="draftTools || fields.runtime.host === 'opencode'" :disabled="pending" />
  </div>
</template>

<style scoped>
.bot-fields > .bot-assistant-name:has(.bot-avatar-edit) {
  grid-template-columns: auto minmax(0, 1fr);
  align-items: end;
  gap: 8px;
}
</style>
