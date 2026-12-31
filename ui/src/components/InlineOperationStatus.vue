<script setup lang="ts">
import { shallowRef, watch } from 'vue'
import EngineeringProgress from './EngineeringProgress.vue'
import { Button } from '@/components/ui/button'
import { errorMessage } from '@/services/workbench'
import { getJob, jobStatusLabels, terminalJob, type JobRecord } from '@/services/workbench-platform'

const props = defineProps<{ id: string }>()
const emit = defineEmits<{ state: [job: JobRecord] }>()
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
      emit('state', result)
      if (!terminalJob(result.status)) timer = window.setTimeout(read, 1500)
    } catch (cause) {
      if (!reader.signal.aborted) failure.value = errorMessage(cause)
    }
  }
  if (id) void read()
}, { immediate: true })
</script>

<template>
  <div v-if="id" class="notice">
    <template v-if="failure">
      <span role="alert">{{ failure }}</span>
      <Button size="sm" variant="outline" @click="retry++">重新读取状态</Button>
    </template>
    <template v-else-if="job">
      <span role="status"><slot name="title" :job="job">{{ job.title }}</slot> · {{ jobStatusLabels[job.status] ?? job.status }}</span>
      <EngineeringProgress v-if="job.kind === 'engineering'" :job="job" />
      <p v-if="job.error" role="alert">{{ job.error.message }}</p>
      <slot v-if="job.status === 'completed' || job.status === 'succeeded'" />
    </template>
    <span v-else role="status">正在读取操作状态…</span>
  </div>
</template>
