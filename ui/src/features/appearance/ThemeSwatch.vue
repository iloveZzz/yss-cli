<script setup lang="ts">
import { computed } from 'vue'
import { paletteFor } from './appearance'
import { themes } from './palettes'
const props = defineProps<{ index: number }>()
const colors = computed(() => paletteFor(themes[props.index]))
</script>
<template>
  <span aria-hidden="true" class="swatch">
    <i
      v-for="j of [3, 0, 1, 2]"
      :key="j"
      :style="{ background: colors[j] }"
    ></i>
  </span>
</template>
