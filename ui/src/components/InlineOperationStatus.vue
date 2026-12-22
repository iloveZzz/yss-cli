<script setup lang="ts">
import { shallowRef, watch } from 'vue'
import { Button } from '@/components/ui/button'
import { errorMessage } from '@/services/workbench'
import { getJob, jobStatusLabels, terminalJob, type JobRecord } from '@/services/workbench-platform'

const props = defineProps<{ id: string }>()
const job = shallowRef<JobRecord>()
const failure = shallowRef('')
const retry = shallowRef(0)
watch([() => props.id, retry], ([id], _, cleanup) => {
  const reader = new AbortController()
  let timer: number | undefined
  cleanup(() => {
    reader.abort()
    window.clearTimeout(timer)
  })
  failure.value = ''
  job.value = undefined
  async function read() {
    try {
      const result = await getJob(id, reader.signal)
      if (reader.signal.aborted) return
      job.value = result
      if (!terminalJob(result.status)) timer = window.setTimeout(read, 1500)
    } catch (cause) {
      if (!reader.signal.aborted) failure.value = errorMessage(cause)
    }
  }
  if (id) void read()
}, { immediate: true })
</script>

<template>
  <div v-if="id" class="notice" role="status">
    <template v-if="failure">
      {{ failure }}
      <Button size="sm" variant="outline" @click="retry++">重新读取状态</Button>
    </template>
    <template v-else-if="job">
      {{ job.title }} · {{ jobStatusLabels[job.status] ?? job.status }}
      <p v-if="job.error" role="alert">{{ job.error.message }}</p>
      <slot v-if="job.status === 'completed' || job.status === 'succeeded'" />
    </template>
    <span v-else>正在读取操作状态…</span>
  </div>
</template>
