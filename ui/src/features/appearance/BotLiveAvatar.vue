<script setup lang="ts">
import { computed, onScopeDispose, useTemplateRef, watch } from 'vue'
import { useElementVisibility, useEventListener, useTimeoutFn } from '@vueuse/core'
import { chooseBotAvatar, isBotAvatar, type BotAvatarChoice } from '@yss/protocol/bot-avatar'
import { faceOf, type Face, type InteractionState, type Rule, type Style } from '@yss/protocol/bot-interactions'
import { flatColors } from '@/components/bot-portrait/portrait'
import { pref } from './appearance'
import { useChannelMotion } from './useChannelMotion'
import { useAvatarEnvironment } from './useAvatarEnvironment'
import BotAvatarExpression from './BotAvatarExpression.vue'

const props = withDefaults(defineProps<{
  avatar?: BotAvatarChoice
  identity: string
  size: number
  state?: Exclude<InteractionState, 'notify'> | 'approval' | 'completed' | 'blocked' | 'checking' | 'queued'
  scene?: 'direct' | 'sidebar'
  idleFace?: Face
  unread?: boolean
  follow?: boolean
  uncertain?: boolean
  pulse?: number
  variant?: Style
  preview?: Record<InteractionState, Rule>
}>(), { scene: 'sidebar', follow: true })
const root = useTemplateRef('root')
const emit = defineEmits<{ sleeping: [value: boolean] }>()
const visible = useElementVisibility(root)
const { enabled } = useChannelMotion()
const { sleeping, pointer, wake } = useAvatarEnvironment()
const portrait = computed(() => isBotAvatar(props.avatar) ? props.avatar : chooseBotAvatar([], props.identity))
const variant = computed(() => props.variant ?? pref.value.avatarStyle)
const rules = computed(() => props.preview ?? pref.value.interactions[variant.value])
const direct = computed(() => props.scene === 'direct')
const state = computed(() => props.state ?? (!props.preview && sleeping.value && !props.unread && !props.uncertain ? 'sleeping' : 'idle'))
watch(() => state.value === 'sleeping', value => emit('sleeping', value), { immediate: true })
const rule = computed<Rule>(() => {
  switch (state.value) {
    case 'approval': return rules.value.waiting
    case 'completed': return { face: 'happy' }
    case 'blocked': return { face: 'confused', strength: 'off' }
    case 'checking': case 'queued': return { face: 'focused', strength: 'off' }
    default: return rules.value[state.value]
  }
})
const face = computed(() => {
  if (state.value === 'sleeping') return 'sleepy'
  if (state.value === 'idle' && faceOf(props.idleFace)) return props.idleFace!
  return rule.value.face ?? 'natural'
})
const moving = computed(() => enabled.value && visible.value && rule.value.strength !== 'off' &&
  rule.value.effect !== 'still' && (direct.value || state.value !== 'sleeping'))
const shape = computed(() => {
  if (!direct.value || rule.value.effect === 'portrait') return 'portrait'
  if (variant.value === 'flat') {
    if (state.value === 'thinking') return 'dots'
    if (state.value === 'failed') return 'mark'
    if (state.value === 'sleeping') return 'ball'
  }
  return 'portrait'
})
const aim = computed(() => {
  if (!moving.value || !props.follow || state.value !== 'idle' || !rule.value.follow || props.uncertain) return
  const pos = pointer.value
  const element = root.value
  if (!pos || !element) return
  if (!direct.value && (!(pos.target instanceof Node) || !element.closest('button')?.contains(pos.target))) return
  const rect = element.getBoundingClientRect()
  const dx = pos.x - rect.left - rect.width / 2
  const dy = pos.y - rect.top - rect.height / 2
  const scale = (rule.value.strength === 'soft' ? 4 : 8) / Math.max(36, Math.hypot(dx, dy))
  return { '--look-x': dx * scale + '%', '--look-y': dy * scale * .78 + '%' }
})
const blink = computed(() => -(Array.from(props.identity).reduce((n, c) => n + c.charCodeAt(0), 0) % 17) * 233 + 'ms')
const { isPending: wink, start, stop } = useTimeoutFn(() => {}, 420, { immediate: false })
const button = computed(() => root.value?.closest('button'))
useEventListener(button, 'click', () => {
  if (!props.preview && moving.value && state.value === 'idle') start()
})
watch([() => props.state, () => props.unread, () => props.uncertain], () => {
  stop()
  if (!props.preview) wake()
})
// Only a new terminal event (or an explicit preview replay) gets a shake.
let feedback: Animation | undefined
function cancelFeedback() {
  feedback?.cancel()
  feedback = undefined
}
watch([state, moving, variant], cancelFeedback)
onScopeDispose(cancelFeedback)
watch(() => props.pulse, pulse => {
  if (!pulse || state.value !== 'failed' || !moving.value || !root.value || rule.value.effect === 'portrait') return
  const factor = rule.value.strength === 'soft' ? .48 : 1
  cancelFeedback()
  feedback = root.value.animate([0,-1,1,-.72,.5,0].map(v => ({
    transform: 'translateX(' + v * 6 * factor + '%) rotate(' + v * factor * (variant.value === 'flat' ? 13 : 8) + 'deg)',
  })), { duration: 580, easing: 'ease-in-out' })
}, { flush: 'post' })
</script>

<template>
  <span ref="root" class="bot-live-avatar" aria-hidden="true" :data-state="state" :data-shape="shape"
    :data-variant="variant" :class="{ moving, soft: rule.strength === 'soft' }"
    :style="[{ '--portrait-size': size + 'px', '--blink-delay': blink,
      '--tone': flatColors[portrait.color] }, aim]">
    <svg v-if="shape === 'mark'" class="symbol" viewBox="0 0 100 100" fill="currentColor">
      <path d="M36 19C35 1 65 1 64 19L59 57C58 68 42 68 41 57Z"/><circle cx="50" cy="83" r="11"/>
    </svg>
    <span v-else-if="shape === 'ball'" class="ball" />
    <BotAvatarExpression v-else-if="shape === 'portrait'"
      :avatar="portrait" :variant="variant" :face="face" :moving="moving && state !== 'failed'" :wink="wink && moving" />
    <span v-if="shape === 'dots' || (direct && state === 'thinking' && rule.effect !== 'portrait')" class="dots">
      <i /><i /><i />
    </span>
    <span v-if="direct && state === 'sleeping' && variant === 'plush'" class="zzz"><i>Z</i><i>z</i><i>z</i></span>
    <span v-if="state === 'failed' && shape === 'portrait' && (!direct || face !== 'sad')" class="warning">!</span>
    <span v-if="unread" class="badge" :class="{ pulse: enabled && visible && rules.notify.strength !== 'off', gentle: rules.notify.strength === 'soft' }" />
  </span>
</template>

<style scoped>
.bot-live-avatar {
  position: relative; display: inline-grid; flex: none; place-items: center;
  width: var(--portrait-size); height: var(--portrait-size); line-height: 1;
  transform-origin: 50% 79%; pointer-events: none; color: var(--tone);
  --bounce: -65%; --lift: -12%; --tempo: 1.12s;
}
.soft { --bounce: -32%; --lift: -6%; --tempo: 1.56s; }
.symbol { width: 100%; height: 100%; }
.ball, .dots i { border-radius: 50%; background: currentColor; aspect-ratio: 1; }
.ball { width: 38%; }
.dots { position: absolute; inset: 0; display: flex; justify-content: center; gap: 10%; align-items: center; }
.dots i { width: 21%; }
[data-shape="portrait"] .dots { width: 52%; left: 26%; top: -9%; height: 20%; gap: 9%; }
[data-shape="portrait"]:has(.dots, .zzz) > .felt { transform: translateY(8%) scale(.85); }
.zzz { position: absolute; top: -2%; right: 6%; font: 800 calc(var(--portrait-size) * .23)/1 var(--ap-sans,sans-serif); }
.zzz i { display: inline-block; font-style: normal; transform: rotate(-10deg); }
.zzz i:first-child { margin-top: 12%; }
.badge, .warning { position: absolute; border-radius: 50%; display: grid; place-items: center; }
.badge {
  width: max(7px,24%); aspect-ratio: 1; right: 0; top: 0; background: #218af0;
  box-shadow: 0 0 0 max(1.5px,calc(var(--portrait-size) * .045)) var(--ap-bg,white);
}
.warning { bottom: 1%; left: -3%; color: white; background: #c74b33; width: 32%; aspect-ratio: 1; font: bold calc(.26 * var(--portrait-size))/1 sans-serif; }
.moving .ball { animation: hop var(--tempo) ease-in-out infinite; }
.moving .dots i { animation: bounce var(--tempo) ease-in-out infinite; }
.moving .zzz i { animation: float calc(var(--tempo) * 1.8) ease-out infinite; }
.moving :is(.dots, .zzz) i:nth-child(2) { animation-delay: .14s; }
.moving :is(.dots, .zzz) i:nth-child(3) { animation-delay: .28s; }
.moving[data-state="running"] .felt { animation: read calc(2 * var(--tempo)) ease-in-out infinite; }
.moving:is([data-state="waiting"],[data-state="approval"]) .felt { animation: ask calc(2 * var(--tempo)) ease-in-out infinite; }
.pulse { animation: pop .38s ease-out; }
.gentle { --pop: 1.1; }
@keyframes bounce { 0%,60%,100% { opacity: .65; transform: none } 30% { opacity: 1; transform: translateY(var(--bounce)) } }
@keyframes hop { 0%,100% { transform: translateY(42%) scale(1.1,.9) } 50% { transform: translateY(var(--bounce)) } }
@keyframes float { 0% { opacity: 0; transform: scale(.6) } 33% { opacity: 1 } 100% { opacity: 0; transform: translate(35%,var(--bounce)) scale(1.1) } }
@keyframes read { 40% { transform: rotate(3deg) } 70% { transform: rotate(-3deg) } }
@keyframes ask { 20%,45% { transform: translateY(var(--lift)) rotate(6deg) } }
@keyframes pop { 50% { transform: scale(var(--pop,1.4)) } }
</style>
