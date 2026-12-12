<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { UserRound } from '@lucide/vue'
import { renderPortrait, type Portrait, type Reaction } from './portraits'
const props = defineProps<{ members: Portrait[]; event?: { kind: Reaction; key: string } }>()
const faces = computed(() => props.members.slice(0, 2).map(renderPortrait))
const face = ref<HTMLElement>()
const gestures = {
  reply: { transform: ['translateY(0)', 'translateY(-3px)', 'translateY(0)'] },
  waiting: { transform: ['none', 'translateX(1px) rotate(-8deg)', 'none'] },
  complete: { transform: ['translateY(0)', 'translateY(-4px)', 'translateY(1px)', 'translateY(0)'] },
}
watch(
  () => props.event,
  (event, previous, cleanup) => {
    if (
      !event ||
      event.key === previous?.key ||
      document.hidden ||
      document.documentElement.dataset.motion === 'reduce' ||
      matchMedia('(prefers-reduced-motion:reduce)').matches
    )
      return
    const animation = face.value?.animate?.(gestures[event.kind], {
      id: 'yss-feedback',
      duration: { reply: 260, waiting: 320, complete: 360 }[event.kind],
      easing: 'ease-in-out',
    })
    cleanup(() => animation?.cancel())
  },
)
</script>
<template>
  <span ref="face" class="avatar" :class="{ pair: faces.length > 1 }" aria-hidden="true">
    <img
      v-for="(f, i) in faces"
      :key="i"
      :style="{ '--tone': f.filter }"
      :src="f.src"
      alt=""
      draggable="false"
    />
    <UserRound v-if="!faces.length" />
    <sup v-if="members.length > 2">+{{ members.length - 2 }}</sup>
  </span>
</template>
<style scoped>
:where(.avatar) {
  display: inline-grid;
  position: relative;
  place-items: center;
  flex: none;
  width: 46px;
  aspect-ratio: 1;
  pointer-events: none;
  user-select: none;
}
.avatar img {
  display: block;
  width: 100%;
  filter: var(--tone) drop-shadow(0 1px 1px #3923131c) drop-shadow(0 3px 3px #6a461c0d);
}
.pair img {
  position: absolute;
  width: 71%;
}
.pair img:first-of-type {
  left: -3%;
  top: -1%;
  transform: rotate(-8deg);
}
.pair img:last-of-type {
  right: -1%;
  bottom: 0;
  transform: rotate(8deg);
}
@media (forced-colors: active) {
  .avatar img {
    filter: none;
  }
}
sup {
  position: absolute;
  bottom: -3px;
  right: -5px;
  padding: 1px 4px;
  background: var(--panel);
  color: var(--ink);
  border-radius: 8px;
  font-size: 11px;
}
</style>
