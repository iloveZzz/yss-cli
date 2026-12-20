<script setup lang="ts">
import { computed } from 'vue'
import type { Appearance } from '@yss/protocol/appearance'
import type { BotAvatarChoice } from '@yss/protocol/bot-avatar'
import { flatColors, renderPortrait, silhouettes } from './portrait'

const props = defineProps<{
  avatar: BotAvatarChoice
  variant: Appearance['avatarStyle']
  bare?: boolean
}>()
const plush = computed(() => renderPortrait(props.avatar))
const shape = computed(() => silhouettes[props.avatar.shape])
</script>

<template>
  <span class="bot-portrait" :data-variant="variant" :data-shape="avatar.shape" aria-hidden="true">
    <svg v-if="variant === 'flat'" viewBox="0 0 100 100" stroke="none">
      <path :d="shape.path" :fill="flatColors[avatar.color]" />
      <path v-if="!bare" :d="shape.eyes" fill="none" stroke="white" stroke-width="10" stroke-linecap="round" />
    </svg>
    <span v-else-if="bare" class="plush" :style="{ '--fur': 'url(' + plush.src + ')', filter: plush.filter }">
      <span class="patch" />
    </span>
    <img v-else :src="plush.src" :style="{ filter: plush.filter }" alt="" draggable="false" />
  </span>
</template>

<style scoped>
.bot-portrait {
  position: relative;
  display: block;
  width: 100%;
  height: 100%;
  line-height: 0;
  pointer-events: none;
  forced-color-adjust: none;
}
.bot-portrait > svg, .bot-portrait > img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: contain;
}
.plush, .patch, .patch::after {
  position: absolute;
  display: block;
  inset: 0;
}
.plush, .patch::after { background: var(--fur) center / contain no-repeat; }
/* Cover the baked-in eyes with nearby fibres from the same WebP. Tint only
   the fur so the embroidery stays consistent across all eight palettes. */
.patch { mask-image: radial-gradient(ellipse var(--eye-area), #000 76%, transparent); }
.patch::after { content: ''; transform: var(--sample); }
[data-shape="crop"] { --eye-area: 26% 13% at 33.2% 49%; --sample: translateY(-23%); }
[data-shape="side-part"] { --eye-area: 26% 13% at 52% 44%; --sample: translateY(-23%) scaleX(1.2); }
[data-shape="updo"] { --eye-area: 25% 16% at 53% 58.5%; --sample: translateY(31%) scaleX(1.4); }
[data-shape="shoulder-length"] { --eye-area: 23% 16% at 62% 48%; --sample: translateY(-24%) scaleX(1.2); }
[data-shape="glasses"] { --eye-area: 27% 20% at 39% 49.5%; --sample: translateX(-136%) scale(2.3,1.4); }
[data-shape="glasses"] .patch::after { transform-origin: 0 50%; }
[data-shape="stand-collar"] { --eye-area: 26% 15% at 51% 65%; --sample: translateY(26%) scaleX(1.7); }
</style>
