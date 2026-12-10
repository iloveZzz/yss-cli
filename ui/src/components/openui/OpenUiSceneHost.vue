<script setup lang="ts">
import { Renderer, type Library } from '@openuidev/vue-lang'
import { onErrorCaptured } from 'vue'

/**
 * Reusable controlled OpenUI renderer host (Phase 2 frontend kernel).
 * - Renders canonical OpenUI Lang produced by the backend orchestrator (single authoritative merge on server).
 * - Captures Vue render errors and non-warning parser errors to trigger lossless fallback to fixed Vue.
 */
defineProps<{
  library: Library
  program: string
  streaming: boolean
  actionName: string
}>()

const emit = defineEmits<{
  failure: []
  action: [params: Record<string, unknown>]
}>()

onErrorCaptured(() => {
  emit('failure')
  return false
})
</script>

<template>
  <Renderer
    :library="library"
    :response="program"
    :is-streaming="streaming"
    @error="errors => { if (errors.some(error => error.severity !== 'warning')) emit('failure') }"
    @action="event => { if (event.type === actionName) emit('action', event.params) }"
  />
</template>
