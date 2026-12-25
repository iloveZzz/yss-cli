<script setup lang="ts">
import { ArrowRight } from '@lucide/vue'
import { owners } from './model'
defineProps<{ bot: string; purpose: string }>()
</script>
<template>
  <span class="route22"
    ><span><img :src="owners['协调 Bot']" alt="" />协调 Bot</span><ArrowRight /><span
      ><img :src="owners[bot]" alt="" />{{ bot }}</span
    ><small>{{ purpose }}</small></span
  >
</template>
