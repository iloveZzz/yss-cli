<script setup lang="ts">
import BotPortrait from '@/components/bot-portrait/BotPortrait.vue'
import { botAvatarStyle } from '@/features/appearance'
import { computed } from 'vue'
import { chooseBotAvatar, isBotAvatar, type BotAvatarChoice } from '@/services/workbench-bots'

const props = withDefaults(defineProps<{ avatar?: BotAvatarChoice; identity?: string; size?: number; swatch?: boolean }>(), { size: 32 })
const appearance = computed(() => isBotAvatar(props.avatar) ? props.avatar : props.identity
  ? chooseBotAvatar([], props.identity)
  : { shape: 'side-part', color: 'slate' })
const portrait = computed(() => !props.swatch && isBotAvatar(props.avatar) ? props.avatar : undefined)
</script>

<template>
  <span class="bot-avatar" :data-portrait="portrait ? botAvatarStyle : undefined" :data-shape="appearance.shape" :data-color="appearance.color" :data-swatch="swatch || undefined"
    :style="{ '--bot-avatar-size': size + 'px' }" aria-hidden="true">
    <BotPortrait v-if="portrait" :avatar="portrait" :variant="botAvatarStyle" />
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
.bot-avatar:not([data-portrait]) > span { position: absolute; display: block; }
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
.bot-avatar[data-portrait] {
  background: transparent;
  box-shadow: none;
  border-radius: 0;
  overflow: visible;
}
.bot-avatar[data-portrait="plush"] {
  filter: drop-shadow(0 1px 1px #3923131c) drop-shadow(0 2px 2px #6a461c10);
}
.bot-avatar[data-swatch][data-color="indigo"] { background: #5666d8; }
.bot-avatar[data-swatch][data-color="teal"] { background: #43bb90; }
.bot-avatar[data-swatch][data-color="marine"] { background: #2fb5bc; }
.bot-avatar[data-swatch][data-color="plum"] { background: #a866d7; }
.bot-avatar[data-swatch][data-color="rust"] { background: #e48443; }
.bot-avatar[data-swatch][data-color="gold"] { background: #efbb40; }
.bot-avatar[data-swatch][data-color="moss"] { background: #8caf56; }
.bot-avatar[data-swatch][data-color="slate"] { background: #728294; }
</style>
