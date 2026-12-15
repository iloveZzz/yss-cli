<script setup lang="ts">
import { renderPortrait } from '../schemas/portrait'
import { computed, shallowRef, watch } from 'vue'
import { chooseBotAvatar, isBotAvatar, type BotAvatarChoice } from '@/services/workbench-bots'

export type AvatarActivity = { id: string; phase: 'thinking' | 'running' | 'checking' | 'completed' }

const props = withDefaults(defineProps<{ activity?: AvatarActivity; avatar?: BotAvatarChoice; identity?: string; size?: number; swatch?: boolean }>(), { size: 32 })
// Only celebrate a live transition for the same task, never a history render.
const settling = shallowRef(false)
watch(() => props.activity, (next, last) => {
  if (next?.id === last?.id && next?.phase === last?.phase) return
  settling.value = next?.phase === 'completed' && last?.id === next.id && !document.hidden
})
const phase = computed(() => {
  const state = props.activity?.phase
  if (state === 'checking') return
  if (state === 'completed') return settling.value ? 'settle' : undefined
  return state
})
const stagger = computed(() => {
  const seed = [...(props.identity ?? '')].reduce((hash, char) => (hash * 31 + char.charCodeAt(0)) >>> 0, 0)
  return (seed % 701) + 'ms'
})
const appearance = computed(() => isBotAvatar(props.avatar) ? props.avatar : props.identity
  ? chooseBotAvatar([], props.identity)
  : { shape: 'side-part', color: 'slate' })
const felt = computed(() => !props.swatch && isBotAvatar(props.avatar) ? renderPortrait(props.avatar) : undefined)
</script>

<template>
  <span class="bot-avatar" :data-motion="phase" @animationend.self="settling = false" :data-felt="felt ? true : undefined" :data-shape="appearance.shape" :data-color="appearance.color" :data-swatch="swatch || undefined"
    :style="{ '--bot-avatar-size': size + 'px', '--bot-stagger': phase ? stagger : undefined }" aria-hidden="true">
    <img v-if="felt" :src="felt.src" :style="{ filter: felt.filter }" alt="" draggable="false" />
    <template v-else-if="!swatch">
      <span class="bot-avatar-back-hair"></span>
      <span class="bot-avatar-jacket"></span>
      <span class="bot-avatar-neck"></span>
      <span class="bot-avatar-shirt"></span>
      <span class="bot-avatar-face"></span>
      <span class="bot-avatar-hair"></span>
      <span v-if="appearance.shape === 'glasses'" class="bot-avatar-glasses"></span>
    </template>
  </span>
</template>

<style scoped>
.bot-avatar {
  --avatar-tone: #536176;
  --avatar-surface: var(--card, var(--brand-color-bg-container));
  --avatar-suit: color-mix(in srgb, var(--avatar-tone) 58%, #202b3d);
  --avatar-skin: #e6ba9c;
  --avatar-hair: #34303a;
  position: relative;
  display: inline-block;
  flex: none;
  vertical-align: middle;
  inline-size: var(--bot-avatar-size);
  block-size: var(--bot-avatar-size);
  border-radius: 25%;
  overflow: hidden;
  isolation: isolate;
  background: linear-gradient(145deg,
    color-mix(in srgb, var(--avatar-tone) 12%, var(--avatar-surface)),
    color-mix(in srgb, var(--avatar-tone) 34%, var(--avatar-surface)));
}
.bot-avatar[data-color='indigo'] { --avatar-tone: #645c88; }
.bot-avatar[data-color='teal'] { --avatar-tone: #497971; }
.bot-avatar[data-color='marine'] { --avatar-tone: #476888; }
.bot-avatar[data-color='plum'] { --avatar-tone: #866179; }
.bot-avatar[data-color='rust'] { --avatar-tone: #996557; }
.bot-avatar[data-color='gold'] { --avatar-tone: #8c7245; }
.bot-avatar[data-color='moss'] { --avatar-tone: #61744d; }
.bot-avatar[data-swatch] {
  border-radius: 50%;
  background: var(--avatar-tone);
}
.bot-avatar > span { position: absolute; display: block; }
.bot-avatar-back-hair {
  visibility: hidden;
  inset: 13% 29% 27%;
  border-radius: 49% 49% 23% 25%;
  background: var(--avatar-hair);
}
.bot-avatar-jacket {
  inset: 64% 12% -10%;
  border-radius: 46% 46% 0 0;
  background: linear-gradient(115deg, var(--avatar-suit), color-mix(in srgb, var(--avatar-suit) 78%, #181d28));
}
.bot-avatar-neck {
  inset: 48% 42% 26%;
  background: color-mix(in srgb, var(--avatar-skin) 76%, #8f6157);
}
.bot-avatar-shirt {
  inset: 65% 30% 0;
  background: #f2ede5;
  clip-path: polygon(14% 0, 50% 23%, 86% 0, 57% 100%, 43% 100%);
}
.bot-avatar-face {
  inset: 23% 33% 42%;
  border-radius: 44% 44% 48% 48% / 34% 34% 60% 60%;
  background: linear-gradient(105deg, var(--avatar-skin) 64%, color-mix(in srgb, var(--avatar-skin) 80%, #9a6458));
}
.bot-avatar-hair {
  inset: 15% 31% 60%;
  border-radius: 55% 49% 26% 20%;
  background: var(--avatar-hair);
  clip-path: polygon(0 0, 100% 0, 100% 95%, 69% 68%, 47% 52%, 22% 79%, 5% 100%);
}
[data-shape='crop'] { --avatar-skin: #bc8666; --avatar-hair: #2d2931; }
[data-shape='crop'] .bot-avatar-hair { inset: 15% 32% 65%; clip-path: none; border-radius: 50% 50% 23% 22%; }
[data-shape='crop'] .bot-avatar-shirt { inset-inline: 36%; }
[data-shape='updo'] { --avatar-skin: #ebc8ac; --avatar-hair: #5a403a; }
[data-shape='updo'] .bot-avatar-hair { inset: 16% 32% 61%; transform: rotate(-10deg); clip-path: none; }
[data-shape='updo'] .bot-avatar-back-hair {
  visibility: visible;
  inset: 12% 25% 63% 53%;
  border-radius: 50%;
}
[data-shape='shoulder-length'] { --avatar-skin: #cda284; --avatar-hair: #302831; }
[data-shape='shoulder-length'] .bot-avatar-back-hair { visibility: visible; }
[data-shape='shoulder-length'] .bot-avatar-hair { inset: 15% 30% 58%; transform: rotate(7deg); }
[data-shape='shoulder-length'] .bot-avatar-shirt { inset-inline: 25%; }
[data-shape='glasses'] { --avatar-skin: #edc2a1; --avatar-hair: #59473e; }
[data-shape='glasses'] .bot-avatar-hair { transform: scaleX(-1); }
.bot-avatar-glasses {
  inset: 37% 34% 55%;
  border-radius: 18%;
  background: linear-gradient(90deg, var(--avatar-suit) 43%, transparent 43% 57%, var(--avatar-suit) 57%);
  opacity: .78;
}
[data-shape='stand-collar'] { --avatar-skin: #9d674e; --avatar-hair: #272833; }
[data-shape='stand-collar'] .bot-avatar-hair { inset: 16% 33% 67%; border-radius: 44% 44% 16% 16%; clip-path: none; }
[data-shape='stand-collar'] .bot-avatar-shirt { inset: 62% 37% 23%; border-radius: 3px; clip-path: none; }
@media (forced-colors: active) {
  .bot-avatar { forced-color-adjust: none; border: 1px solid CanvasText; }
}
.bot-avatar[data-felt] {
  background: transparent;
  box-shadow: none;
  border-radius: 0;
  overflow: visible;
  filter: drop-shadow(0 1px 1px #3923131c) drop-shadow(0 2px 2px #6a461c10);
}
.bot-avatar img { display: block; width: 100%; height: 100%; object-fit: contain; }
.bot-avatar[data-swatch][data-color="indigo"] { background: #5666d8; }
.bot-avatar[data-swatch][data-color="teal"] { background: #43bb90; }
.bot-avatar[data-swatch][data-color="marine"] { background: #2fb5bc; }
.bot-avatar[data-swatch][data-color="plum"] { background: #a866d7; }
.bot-avatar[data-swatch][data-color="rust"] { background: #e48443; }
.bot-avatar[data-swatch][data-color="gold"] { background: #efbb40; }
.bot-avatar[data-swatch][data-color="moss"] { background: #8caf56; }
.bot-avatar[data-swatch][data-color="slate"] { background: #728294; }
/* Keep the layout box and the workbench's existing portrait scale intact. */
@media (prefers-reduced-motion: no-preference) {
  .bot-avatar[data-motion] { transform-origin: 50% 85%; }
  .bot-avatar:is([data-motion="thinking"], [data-motion="running"]) {
    animation: bot-wake 380ms ease-out, bot-breathe 2.6s ease-in-out calc(380ms + var(--bot-stagger)) infinite;
  }
  .bot-avatar[data-motion="running"] {
    animation-name: bot-wake, bot-bob;
    animation-duration: 380ms, 1.65s;
  }
  .bot-avatar[data-motion="settle"] { animation: bot-settle 380ms ease-out; }
}
@keyframes bot-wake {
  35% { translate: 0 -11%; rotate: -5deg; }
  72% { translate: 0 2%; rotate: 2deg; }
}
@keyframes bot-breathe {
  30% { translate: 0 -5%; rotate: -4deg; }
  68% { translate: 0 -2%; rotate: 3deg; }
}
@keyframes bot-bob {
  22% { translate: 0 -9%; rotate: 4deg; }
  44% { translate: 0 0; rotate: -2deg; }
  64% { translate: 0 -5%; rotate: -4deg; }
  88% { translate: 0 0; rotate: 0deg; }
}
@keyframes bot-settle {
  32% { translate: 0 -8%; rotate: 4deg; }
  70% { translate: 0 2%; rotate: -2deg; }
}
</style>
