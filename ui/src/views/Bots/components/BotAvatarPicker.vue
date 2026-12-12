<script setup lang="ts">
import { computed, shallowRef, watch } from 'vue'
import { Check, PencilLine, Shuffle } from '@lucide/vue'
import { RadioGroupItem, RadioGroupRoot } from 'reka-ui'
import { vWorkbenchArrival } from '@/hooks/useWorkbenchMotion'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { botAvatarColors, botAvatarShapes, chooseBotAvatar, type BotAvatarChoice } from '@/services/workbench-bots'
import BotAvatar from './BotAvatar.vue'

const props = defineProps<{
  modelValue: BotAvatarChoice
  occupied: BotAvatarChoice[]
  disabled?: boolean
  save?: (avatar: BotAvatarChoice) => Promise<boolean>
  saveError?: string
}>()
const emit = defineEmits<{ 'update:modelValue': [avatar: BotAvatarChoice] }>()
const open = shallowRef(false)
const draft = shallowRef(props.modelValue)
const saving = shallowRef(false)
const failed = shallowRef(false)
const previewRevision = shallowRef(0)
const shapeNames = { 'side-part': '菱形', crop: '方块', updo: '云朵',
  'shoulder-length': '半圆', glasses: '胶囊', 'stand-collar': '三角' }
const duplicate = computed(() => props.occupied.some(item =>
  item.shape === draft.value.shape && item.color === draft.value.color))
const colorNames = { indigo: '靛蓝', teal: '青绿', marine: '海蓝', plum: '梅紫', rust: '陶红', gold: '赭金', moss: '苔绿', slate: '岩灰' }
const previewName = computed(() => colorNames[draft.value.color] + ' · ' + shapeNames[draft.value.shape])

watch(open, (visible) => {
  if (visible) {
    draft.value = props.modelValue
    previewRevision.value = 0
    failed.value = false
  }
})

function updateDraft(avatar: BotAvatarChoice) {
  if (avatar.shape === draft.value.shape && avatar.color === draft.value.color) return
  draft.value = avatar
  previewRevision.value++
  failed.value = false
}

function shuffle() {
  updateDraft(chooseBotAvatar(props.occupied, String(Math.random()), draft.value))
}

async function apply() {
  if (saving.value) return
  if (props.save) {
    failed.value = false
    saving.value = true
    try {
      if (!await props.save(draft.value)) {
        failed.value = true
        return
      }
    } finally {
      saving.value = false
    }
  } else emit('update:modelValue', draft.value)
  open.value = false
}
</script>

<template>
  <Dialog :open="open" @update:open="!saving && (open = $event)">
    <DialogTrigger as-child>
      <Button variant="outline" type="button" :disabled="disabled" aria-label="更换 Bot 头像" title="更换 Bot 头像" class="bot-avatar-edit">
        <BotAvatar :avatar="modelValue" :size="34" /><PencilLine class="bot-avatar-pencil" aria-hidden="true" />
      </Button>
    </DialogTrigger>
    <DialogContent class="bot-avatar-dialog" :show-close-button="false">
      <DialogHeader>
        <DialogTitle>选择 Bot 头像</DialogTitle>
        <DialogDescription>选择毛毡造型和配色，或换一组搭配。</DialogDescription>
      </DialogHeader>
      <div class="bot-avatar-picker-body">
        <div class="bot-avatar-preview">
          <div v-workbench-arrival="previewRevision" class="bot-avatar-preview-art">
            <BotAvatar :avatar="draft" :size="96" />
          </div>
          <p class="bot-avatar-preview-name" aria-live="polite" aria-atomic="true">{{ previewName }}</p>
          <p v-if="duplicate" class="duplicate-hint" role="status">已有助手使用同款，仍可应用</p>
          <Button type="button" size="sm" variant="outline" :disabled="saving" @click="shuffle">
            <Shuffle aria-hidden="true" />换一个
          </Button>
        </div>
        <div class="bot-avatar-choices">
          <section class="bot-avatar-options">
            <p>毛毡造型</p>
            <RadioGroupRoot class="bot-avatar-shapes" loop aria-label="毛毡造型" :model-value="draft.shape" :disabled="saving"
              @update:model-value="updateDraft({ ...draft, shape: $event as BotAvatarChoice['shape'] })">
              <RadioGroupItem v-for="shape in botAvatarShapes" :key="shape" class="bot-avatar-option"
                :value="shape" :aria-label="shapeNames[shape]" :title="shapeNames[shape]">
                <BotAvatar :avatar="{ ...draft, shape }" :size="32" />
                <Check v-if="draft.shape === shape" class="bot-avatar-option-mark" aria-hidden="true" />
              </RadioGroupItem>
            </RadioGroupRoot>
          </section>
          <section class="bot-avatar-options">
            <p>配色</p>
            <RadioGroupRoot class="bot-avatar-colors" loop aria-label="配色" :model-value="draft.color" :disabled="saving"
              @update:model-value="updateDraft({ ...draft, color: $event as BotAvatarChoice['color'] })">
              <RadioGroupItem v-for="color in botAvatarColors" :key="color" class="bot-avatar-option"
                :value="color" :aria-label="colorNames[color]" :title="colorNames[color]">
                <BotAvatar :avatar="{ ...draft, color }" :size="22" swatch />
                <Check v-if="draft.color === color" class="bot-avatar-option-mark" aria-hidden="true" />
              </RadioGroupItem>
            </RadioGroupRoot>
          </section>
        </div>
      </div>
      <p v-if="failed" role="alert" class="bot-notice">{{ saveError || '头像保存失败，请重试。' }}</p>
      <DialogFooter>
        <Button type="button" variant="outline" :disabled="saving" @click="open = false">取消</Button>
        <Button type="button" :disabled="saving" :aria-busy="saving" @click="apply">{{ saving ? '正在保存…' : save ? '保存头像' : '应用' }}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>

<style scoped>
.bot-avatar-edit {
  inline-size: 44px;
  min-block-size: 44px;
  padding: 3px;
  position: relative;
}
.bot-avatar-pencil {
  position: absolute;
  inset-inline-end: -3px;
  inset-block-end: -3px;
  border: 1px solid var(--border);
  border-radius: 50%;
  padding: 2px;
  background: var(--card, var(--brand-color-bg-container));
}
:global(.bot-avatar-dialog[data-slot='dialog-content']) {
  max-inline-size: min(490px, calc(100% - 24px));
  max-block-size: calc(100dvh - 24px);
  gap: 14px;
  padding: 16px;
  overflow-y: auto;
}
.bot-avatar-picker-body {
  --picker-accent: var(--primary, var(--yss-color-primary-control));
  display: grid;
  grid-template-columns: minmax(148px, .8fr) minmax(0, 1fr);
  gap: 16px;
}
.bot-avatar-preview {
  display: grid;
  justify-items: center;
  align-content: center;
  gap: 8px;
  padding: 12px;
  border-radius: 12px;
  background: var(--muted, var(--brand-color-bg-layout));
}
.bot-avatar-preview-art { line-height: 0; }
.bot-avatar-preview-name {
  color: var(--muted-foreground, var(--brand-color-text-secondary));
  font-size: 12px;
  font-weight: 500;
  text-align: center;
}
.bot-avatar-choices { display: grid; align-content: start; gap: 12px; }
.bot-avatar-options { display: grid; gap: 5px; }
.bot-avatar-options p { font-size: 12px; font-weight: 600; }
.bot-avatar-options [role='radiogroup'] { display: grid; gap: 5px; }
.bot-avatar-shapes { grid-template-columns: repeat(3, minmax(0, 1fr)); }
.bot-avatar-colors { grid-template-columns: repeat(4, minmax(0, 1fr)); }
.bot-avatar-option {
  position: relative;
  display: grid;
  place-items: center;
  min-inline-size: 0;
  min-block-size: 44px;
  border: 1px solid var(--border, var(--yss-colors-border));
  border-radius: 8px;
  transition: border-color 130ms ease-out, background-color 130ms ease-out;
}
.bot-avatar-option:hover:enabled { background: var(--accent, var(--brand-color-bg-layout)); }
.bot-avatar-option[data-state='checked'] {
  border-color: var(--picker-accent);
  background: color-mix(in srgb, var(--picker-accent) 8%, var(--popover, var(--brand-color-bg-container)));
}
.bot-avatar-option:disabled { opacity: .65; }
.bot-avatar-option-mark {
  position: absolute;
  inset-inline-end: 3px;
  inset-block-start: 3px;
  color: var(--picker-accent);
  inline-size: 11px;
  block-size: 11px;
  stroke-width: 2.5;
}
@media (max-width: 500px) {
  .bot-avatar-picker-body { grid-template-columns: minmax(0, 1fr); gap: 12px; }
  .bot-avatar-preview { padding: 8px; gap: 6px; }
}
@media (prefers-reduced-motion: reduce) {
  :global(.bot-avatar-dialog[data-slot='dialog-content']) { animation: none; }
}
.bot-avatar-dialog .bot-avatar-preview { background: linear-gradient(150deg, #fff2dd, #edf4ff 50%, #ebe8fc); }
.bot-avatar-dialog .bot-avatar-option[data-state="checked"] { border-color: #3861c5; background: #eaf1ff; }
.duplicate-hint { font-size: 12px; color: #874113; text-align: center; }
</style>
