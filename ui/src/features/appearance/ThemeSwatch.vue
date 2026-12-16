<script setup lang="ts">
import { themes } from './palettes'
defineProps<{ index: number; dark: boolean }>()
</script>
<template>
  <span aria-hidden="true" class="swatch">
    <i
      v-for="j of [3, 0, 1, 2]"
      :key="j"
      :style="{ background: themes[index][dark ? 'dark' : 'light'][j] }"
    ></i>
  </span>
</template>
