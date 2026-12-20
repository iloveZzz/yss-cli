<script setup lang="ts">
import { ConversationMessage } from '@/features/assistant-conversation'
import { Button } from '@/components/ui/button'
import { Copy } from '@lucide/vue'
import { docText, path } from './data'
defineEmits<{ copy: [text: string] }>()
</script>
<template>
  <div class="bot-round">
    <div class="bot-round-assistant">
      <ConversationMessage :text="docText" bot-history />
      <Button size="sm" class="copy-path" variant="ghost" @click="$emit('copy', path)"><Copy />复制路径</Button>
    </div>
  </div>
</template>
