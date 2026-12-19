<script setup lang="ts">
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import type { BotCatalog } from '@/services/workbench-bots'
import { useWorkDirectory } from '../hooks/useWorkDirectory'
import BotMatterDirectory from './BotMatterDirectory.vue'

const props = defineProps<{ scope: 'channel'|'all'; source: BotCatalog; id: string; selected: string; create: boolean }>()
const emit = defineEmits<{ close: []; choose: [conversation: string, matter: string]; compose: [] }>()
const { rows, loading, error, refresh } = useWorkDirectory(() => props.scope === 'channel' ? props.id : '')
</script>
<template>
  <Dialog open @update:open="v => { if (!v) emit('close') }">
    <DialogContent class="flex max-h-[min(680px,90dvh)] flex-col gap-0 overflow-hidden bg-card p-0 sm:max-w-[520px]">
      <DialogHeader class="border-b px-5 py-4 text-start">
        <DialogTitle>协作事项</DialogTitle>
        <DialogDescription class="sr-only">选择一件工作查看原回执。不会启动、恢复或批准执行。</DialogDescription>
      </DialogHeader>
      <div class="min-h-0 overflow-y-auto overscroll-contain">
        <BotMatterDirectory overview :items="rows" :channel="scope === 'channel'" :selected="selected"
          :catalog="source" :loading="loading" :error="error" @refresh="refresh" @choose="(id, matter) => emit('choose',id,matter)" />
      </div>
      <div v-if="create && scope === 'channel'" class="flex justify-end gap-2 border-t px-4 py-3">
        <Button size="sm" variant="ghost" @click="emit('choose',id,'')">频道消息</Button>
        <Button size="sm" @click="emit('compose')">新交办</Button>
      </div>
    </DialogContent>
  </Dialog>
</template>
