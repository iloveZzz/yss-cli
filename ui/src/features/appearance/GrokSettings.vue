<script setup lang="ts">
import { Check, Layers, Square } from '@lucide/vue'
import type { Appearance } from '@yss/protocol/appearance'
import { grokColors } from './palettes'

defineProps<{
  color: Appearance['grokColor']
  effect: Appearance['grokEffect']
  dark: boolean
  locked: boolean
}>()
const emit = defineEmits<{
  change: [patch: Pick<Appearance, 'grokColor'> | Pick<Appearance, 'grokEffect'>]
}>()
const effects = {
  soft: { name: '柔和', icon: Layers, hint: '大圆角、细腻渐变和轻阴影' },
  flat: { name: '扁平', icon: Square, hint: '小圆角、纯色背景和细边框' },
}
</script>

<template>
  <div class="row" data-setting="grokColor">
    <div>
      <strong id="grok-color-label">主题颜色</strong>
      <p>{{ grokColors[color].name }} · 用于按钮、链接和焦点</p>
    </div>
    <div class="colors" role="group" aria-labelledby="grok-color-label">
      <button
        v-for="(item, id) in grokColors"
        :key="id"
        type="button"
        :disabled="locked"
        :title="item.name"
        :aria-label="item.name"
        :aria-pressed="color === id"
        :style="{ '--swatch': dark ? item.dark : item.light }"
        @click="color !== id && emit('change', { grokColor: id })"
      >
        <span><Check v-if="color === id" aria-hidden="true" /></span>
      </button>
    </div>
  </div>
  <div class="row" data-setting="grokEffect">
    <div>
      <strong id="grok-effect-label">主题效果</strong>
      <p>{{ effects[effect].hint }}</p>
    </div>
    <div class="seg" role="group" aria-labelledby="grok-effect-label">
      <button
        v-for="(item, id) in effects"
        :key="id"
        type="button"
        :disabled="locked"
        :aria-pressed="effect === id"
        @click="effect !== id && emit('change', { grokEffect: id })"
      >
        <component :is="item.icon" aria-hidden="true" />{{ item.name }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.colors {
  display: flex;
  flex-wrap: wrap;
  width: max-content;
  max-width: 100%;
  gap: 4px;
}
.colors button {
  padding: 0;
  width: 32px;
  min-height: 32px;
  border-radius: 50%;
}
.colors button span {
  display: grid;
  place-items: center;
  width: 22px;
  height: 22px;
  border-radius: 50%;
  background: var(--swatch);
  color: var(--ap-on);
  forced-color-adjust: none;
}
.colors button[aria-pressed='true'] span {
  outline: 1.5px solid var(--swatch);
  outline-offset: 2px;
}
.colors button svg {
  stroke-width: 3;
}
@media (max-width: 760px), (pointer: coarse) {
  .colors button {
    width: 44px;
    min-height: 44px;
  }
}
</style>
