<script setup lang="ts">
import { nextTick, ref, watch, useTemplateRef } from 'vue'
import { useTimeoutFn } from '@vueuse/core'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'

const props = defineProps<{ label: string; text: string; subject: string; primary?: boolean; disabled?: boolean }>()
const field = useTemplateRef<InstanceType<typeof Textarea>>('field')
const copied = ref(false)
const fallback = ref(false)
const { start, stop } = useTimeoutFn(() => { copied.value = false }, 2200, { immediate: false })
watch(() => props.text, () => {
  stop()
  copied.value = false
  fallback.value = false
})

async function copy() {
  const text = props.text
  copied.value = false
  try {
    // The bundled useClipboard also reports success when legacy execCommand
    // returns false. Show success only after the browser acknowledges the write.
    await navigator.clipboard.writeText(text)
    if (text !== props.text) return
    fallback.value = false
    copied.value = true
    start()
  } catch {
    if (text !== props.text) return
    fallback.value = true
    await nextTick()
    field.value?.focus()
    field.value?.select()
  }
}
</script>
<template>
  <Button :variant="primary ? 'default' : 'outline'" size="sm" type="button" :disabled="disabled" :aria-label="label + ' · ' + subject" @click="copy">{{ label }}</Button>
  <span role="status">{{ copied ? '已复制' : fallback ? '请手动复制已选文字' : '' }}</span>
  <Textarea v-if="fallback" ref="field" :aria-label="label + '，请手动复制'" :model-value="text" rows="6" readonly />
</template>
<style scoped>
span { font-size:12px; }
span:empty { position:absolute; }
</style>
