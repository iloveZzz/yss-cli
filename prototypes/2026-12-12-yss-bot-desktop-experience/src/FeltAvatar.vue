<script setup lang="ts">
import { computed, inject } from 'vue'
import type { BotAvatarChoice } from '@/services/workbench-bots'
import DesktopAvatar from '../../../ui/src/views/Bots/components/BotAvatar.vue'
import { feltFor, peerFaces } from './felt'
// 桌面组件保留原有尺寸、排版、默认头像和颜色样本。只覆盖有效选择的画面。
defineOptions({ inheritAttrs: false })
const props = defineProps<{ avatar?: BotAvatarChoice; identity?: string; size?: number; swatch?: boolean }>()
const felt = computed(() => (props.swatch ? undefined : feltFor(props.avatar)))
const peers = inject(peerFaces, undefined)
const preview = computed(() => !!peers && props.size === 96)
const shared = computed(() => (preview.value && felt.value ? peers?.(felt.value.key).join('、') : ''))
</script>
<template>
  <div v-if="preview && felt" class="desk-avatar-choice">
    <DesktopAvatar v-bind="props" :data-felt="felt.key" :style="{ '--felt-art': 'url(' + felt.url + ')' }" />
    <span aria-live="polite" class="desk-duplicate" :data-shared="!!shared">{{
      shared ? shared + ' 也在使用此头像' : '当前头像预览'
    }}</span>
  </div>
  <DesktopAvatar
    v-else
    v-bind="{ ...props, ...$attrs }"
    :data-felt="felt?.key"
    :style="felt ? { '--felt-art': 'url(' + felt.url + ')' } : undefined"
  />
</template>
