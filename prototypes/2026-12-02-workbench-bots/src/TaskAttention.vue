<script setup lang="ts">
import { ArrowRight, Inbox } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from '@/components/ui/sheet'
import { attentionLabels, type AttentionItem } from './lifecycle'

defineProps<{ items: AttentionItem[] }>()
const emit = defineEmits<{ openItem: [item: AttentionItem]; closeFocus: [event: Event] }>()
const open = defineModel<boolean>({ required: true })
</script>

<template>
  <Sheet v-model:open="open">
    <SheetTrigger as-child>
      <Button id="open-attention" type="button" variant="ghost" size="icon" class="attention-trigger"
        :aria-label="items.length ? '待处理 ' + items.length + ' 项' : '待处理'" title="待处理">
        <Inbox aria-hidden="true" /><span v-if="items.length" aria-hidden="true">{{ items.length }}</span>
      </Button>
    </SheetTrigger>
    <SheetContent class="pi-sheet object-settings-sheet" @close-auto-focus="emit('closeFocus', $event)">
      <div class="pi-sheet-header">
        <SheetTitle>待处理</SheetTitle>
        <SheetDescription class="sr-only">打开事项可定位原问题、回执或结果。</SheetDescription>
      </div>
      <div class="pi-sheet-body attention-body">
        <p v-if="!items.length" class="field-note">暂无待处理任务</p>
        <ul v-else class="attention-list">
          <li v-for="item in items" :key="item.conversationId + '-' + (item.roundId || item.state)">
            <Button type="button" variant="ghost" class="attention-item" @click="emit('openItem', item)">
              <span class="attention-item-content">
                <strong>{{ item.owner }}</strong>
                <span>{{ item.prompt }}</span>
                <small>{{ attentionLabels[item.state] }}<template v-if="item.assistant !== item.owner"> · {{ item.assistant }}</template></small>
              </span>
              <ArrowRight aria-hidden="true" />
            </Button>
          </li>
        </ul>
      </div>
    </SheetContent>
  </Sheet>
</template>
