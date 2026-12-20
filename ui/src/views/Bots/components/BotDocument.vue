<script setup lang="ts">
import { onErrorCaptured, shallowRef } from 'vue'
import { FileText, ChevronRight, Copy } from '@lucide/vue'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogTrigger } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import MarkdownReading from '@/components/MarkdownReading.vue'
import { reading } from '../hooks/useBotReading'
defineProps<{ title: string; source: string; description: string }>()
defineEmits<{ copy: [source: string] }>()
const plainText = shallowRef(false)
onErrorCaptured((_, instance) => {
  if (instance?.$options.__name !== 'MarkdownReading') return
  plainText.value = true
  return false
})
</script>

<template>
  <Dialog>
    <div class="bot-artifact">
      <FileText class="document-type" aria-hidden="true" />
      <div><strong>{{ title }}</strong><small>{{ description }}</small></div>
      <DialogTrigger as-child>
        <Button type="button" variant="ghost" size="sm">查看正文<ChevronRight aria-hidden="true" /></Button>
      </DialogTrigger>
    </div>
    <DialogContent :data-reading="reading" class="grid max-h-[88dvh] grid-rows-[auto_minmax(0,1fr)_auto] sm:max-w-3xl">
      <DialogHeader>
        <DialogTitle class="wrap-anywhere pr-6">{{ title }}</DialogTitle>
        <DialogDescription>{{ description }}</DialogDescription>
      </DialogHeader>
      <div class="bot-document overflow-auto" tabindex="0" aria-label="文档正文">
        <pre v-if="plainText" class="whitespace-pre-wrap wrap-anywhere">{{ source }}</pre>
        <MarkdownReading v-else :source="source" />
      </div>
      <Button type="button" class="justify-self-end" variant="outline" @click="$emit('copy', source)"><Copy />复制正文</Button>
    </DialogContent>
  </Dialog>
</template>
