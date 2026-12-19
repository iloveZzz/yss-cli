<script setup lang="ts">
import { ArrowRight, LockKeyhole } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import type { Assistant } from '@/services/workbench-bots'
import type { DirectRequest } from '@yss/protocol/contracts/bot-direct.js'
import { directState } from '../hooks/useDirectRequests'
import BotAvatar from './BotAvatar.vue'
defineProps<{ item: DirectRequest; assistant: Assistant; offline: boolean }>()
defineEmits<{ restore: [item: DirectRequest]; preview: []; progress: [item: DirectRequest] }>()
</script>

<template>
  <article class="bot-round">
    <div class="bot-user"><div class="min-w-0"><p>{{ item.prompt }}</p></div></div>
    <div v-if="item.cancelled" class="flex justify-end py-1">
      <Button type="button" size="sm" variant="ghost" @click="$emit('restore', item)">重新编辑原文</Button>
    </div>
    <div v-if="item.pending || item.link || item.localOnly" class="flex items-start gap-2.5 py-2 text-sm">
      <BotAvatar :avatar="assistant.settings.avatar" :identity="assistant.id" :size="30" />
      <div class="min-w-0 space-y-2">
        <strong>{{ assistant.settings.name }}</strong>
        <p v-if="item.localOnly">这条消息仅保留在单聊。频道决定、暂停和恢复请在原事项的回执中处理。</p>
        <template v-else-if="item.pending">
          <p>需要其他成员参与时，可以把必要的摘要交给研发频道。也可以留在这里继续讨论。</p>
          <Button size="sm" type="button" variant="outline" :disabled="offline" @click="$emit('preview')">预览转交内容<ArrowRight /></Button>
          <p class="flex items-center gap-1 text-xs text-muted-foreground"><LockKeyhole :size="13" />你确认前，频道看不到这段对话。</p>
        </template>
        <template v-else>
          <p>已转交确认的摘要，单聊原文留在这里。授权、决定和暂停请在频道的原回执中处理。</p>
          <Button size="sm" type="button" variant="outline" :disabled="offline" @click="$emit('progress', item)">
            {{ directState(item) }} · 查看进度<ArrowRight />
          </Button>
        </template>
      </div>
    </div>
  </article>
</template>
