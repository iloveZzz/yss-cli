<script setup lang="ts">
import { onMounted, onBeforeUnmount, ref, useId } from 'vue'
import WorkbenchErrorAlert from '../../../ui/src/components/WorkbenchErrorAlert.vue'
import type { ErrorFeedback } from '@/services/workbench'

const props = defineProps<{ feedback: ErrorFeedback & { field?: 'name' | 'path' } }>()
const host = ref<HTMLElement>()
const visible = ref(true)
const id = useId()
let cleanup: (() => void) | undefined

// ProjectForm owns the fields. Only annotate its local, offline validation errors.
onMounted(() => {
  const field = props.feedback.field
  if (!field) return
  const input = host.value?.closest('form')?.querySelector<HTMLInputElement>(`input[id$="-${field}"]`)
  if (!input) return
  const help = input.getAttribute('aria-describedby')
  input.setAttribute('aria-describedby', [help, id].filter(Boolean).join(' '))
  input.setAttribute('aria-invalid', 'true')
  input.focus()
  const clear = () => {
    input.removeEventListener('input', clear)
    input.removeAttribute('aria-invalid')
    if (help) input.setAttribute('aria-describedby', help)
    else input.removeAttribute('aria-describedby')
    visible.value = false
  }
  input.addEventListener('input', clear)
  cleanup = clear
})
onBeforeUnmount(() => cleanup?.())
</script>

<template>
  <div v-if="feedback.field" ref="host" v-show="visible" :id="id" class="project-field-error">
    <WorkbenchErrorAlert :feedback="feedback"><slot /></WorkbenchErrorAlert>
  </div>
  <WorkbenchErrorAlert v-else :feedback="feedback"><slot /></WorkbenchErrorAlert>
</template>

<style scoped>
.project-field-error :deep([role='alert']) {
  color: #a12a38;
  background: #fff6f6;
  border-color: #f1c5cc;
  padding: 8px 10px;
}
</style>
