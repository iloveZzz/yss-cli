<script setup lang="ts">
import { computed, shallowRef, useTemplateRef, watch } from 'vue'
import { useElementVisibility, useEventListener, useTimeoutFn } from '@vueuse/core'
import { isBotAvatar, type BotAvatarChoice } from '@/services/workbench-bots'
import { useChannelMotion } from '../hooks/useChannelMotion'
import type { AvatarActivity, AvatarExpression } from '../schemas/avatar-activity'
import BotAvatar from './BotAvatar.vue'
import BotAvatarExpression from './BotAvatarExpression.vue'

const props = defineProps<{
  avatar?: BotAvatarChoice
  identity: string
  size: number
  phase?: AvatarActivity['phase']
  selected?: boolean
  arrival?: number
  handoff?: boolean
}>()
const root = useTemplateRef('root')
const visible = useElementVisibility(root)
const { enabled } = useChannelMotion()
const moving = computed(() => visible.value && enabled.value)
// Stagger simultaneous blinks without changing the timing of task feedback.
const blinkDelay = computed(() => {
  let hash = 0
  for (const char of props.identity) hash = Math.imul(31, hash) + char.charCodeAt(0)
  return (Math.abs(hash) % 7) * 225 + 'ms'
})
const winking = shallowRef(false)
const expression = computed<AvatarExpression | undefined>(() => {
  if (winking.value && moving.value) return 'wink'
  if (props.phase === 'checking') return
  return props.phase ?? (props.selected ? 'idle' : undefined)
})

const { start, stop } = useTimeoutFn(() => { winking.value = false }, 1150, { immediate: false })
function wink() {
  if (!moving.value || !isBotAvatar(props.avatar)) return
  winking.value = true
  start()
}
// Keep the existing button as the only hit target, including drag, menu and keyboard semantics.
const button = computed(() => root.value?.closest('button'))
const hover = useTimeoutFn(() => {
  if (!props.phase && !props.handoff) wink()
}, 140, { immediate: false })
function greet() {
  if (moving.value && !props.phase && !props.handoff) hover.start()
}
useEventListener(button, ['pointerleave', 'blur', 'pointerdown'], hover.stop)
useEventListener(button, 'pointerenter', event => { if (event.pointerType === 'mouse') greet() })
useEventListener(button, 'focus', () => { if (button.value?.matches(':focus-visible')) greet() })
watch([moving, () => props.phase, () => props.identity], () => {
  hover.stop()
  stop()
  winking.value = false
})

const poses = {
  thinking: ['scale(1.075,.86)', 'translateY(-8%) rotate(-6deg) scale(.94,1.08)', 'rotate(2deg) scale(1.04,.96)'],
  running: ['translateY(3%) scale(1.08,.86)', 'translateY(-5%) rotate(5deg)', 'translateY(1%) scale(1.04,.95)'],
  waiting: ['scale(.97,1.07) rotate(5deg)', 'rotate(-2deg)'],
  completed: ['scale(1.13,.81)', 'translateY(-16%) rotate(-8deg) scale(.92,1.11)', 'translateY(-11%) rotate(4deg)', 'scale(1.12,.85)', 'translateY(-3%) scale(.97,1.04)'],
  blocked: ['translateX(-6%) rotate(-7deg)', 'translateX(6%) rotate(6deg)', 'translateX(-4%) rotate(-3deg)', 'translateX(2%) rotate(2deg)'],
  wink: ['scale(1.055,.91)', 'translateY(-9%) rotate(9deg)', 'rotate(-2deg)'],
}
const duration = { thinking: 560, running: 490, waiting: 510, completed: 740, blocked: 540, wink: 510 }
watch([expression, moving, () => props.arrival], ([face, allowed, arrival], [last, , previous], cleanup) => {
  if (!allowed || !root.value || !face || face === 'idle') return
  // Only a confirmed new arrival may start the delayed graph handoff.
  const landing = face === 'running' && arrival != null && arrival !== previous
  if (!landing && (face === last || last === 'wink' || props.handoff)) return
  const animation = root.value.animate(['none', ...poses[face], 'none'].map(transform => ({
    transform, easing: 'cubic-bezier(.33,.06,.25,1)',
  })), { duration: duration[face], delay: landing ? arrival : 0 })
  cleanup(() => animation.cancel())
}, { flush: 'post' })
</script>

<template>
  <span ref="root" class="bot-live-avatar" aria-hidden="true" :data-expression="expression"
    :style="{ '--portrait-size': size + 'px' }" @click="!handoff && wink()">
    <BotAvatarExpression v-if="expression && isBotAvatar(avatar)" :avatar="avatar" :expression="expression" :moving="moving"
      :style="{ '--blink-delay': blinkDelay }" />
    <BotAvatar v-else :avatar="avatar" :identity="identity" :size="size" />
  </span>
</template>

<style scoped>
.bot-live-avatar {
  position: relative;
  display: inline-grid;
  flex: none;
  width: var(--portrait-size);
  height: var(--portrait-size);
  line-height: 1;
  transform-origin: 50% 89%;
}
</style>
