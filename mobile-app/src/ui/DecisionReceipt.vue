<script setup lang="ts">
import { Clock3, CircleAlert, ShieldMinus, CheckCircle2 } from '@lucide/vue'
defineProps<{
  source: string
  time: string
  decision: string
  title: string
  progress: string
  warning?: boolean
  declined?: boolean
}>()
</script>
<template>
  <div class="task-top">
    <span>{{ source }}</span
    ><time><Clock3 />{{ time }}</time>
  </div>
  <span class="stamp"
    ><CircleAlert v-if="warning" /><ShieldMinus v-else-if="declined" /><CheckCircle2 v-else
  /></span>
  <strong>{{ decision }}</strong>
  <p>{{ title }}</p>
  <small class="result-progress">{{ progress }}</small>
</template>
