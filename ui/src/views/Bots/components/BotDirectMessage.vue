<script setup lang="ts">
import { ArrowRight } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import type { Assistant } from '@/services/workbench-bots'
import type { DirectRequest } from '@yss/protocol/contracts/bot-direct.js'
import BotAvatar from './BotAvatar.vue'
defineProps<{ item: DirectRequest; assistant: Assistant; offline: boolean }>()
defineEmits<{ restore: [item: DirectRequest]; progress: [item: DirectRequest] }>()
</script>

<template>
  <article class="bot-round">
    <div class="bot-user"><div class="min-w-0"><p>{{ item.prompt }}</p></div></div>
    <div v-if="item.cancelled || item.pending" class="flex justify-end py-1">
      <Button type="button" size="sm" variant="ghost" @click="$emit('restore', item)">重新编辑原文</Button>
    </div>
    <div v-if="item.pending || item.link || item.localOnly" class="flex items-start gap-2.5 py-2 text-sm">
      <BotAvatar :avatar="assistant.settings.avatar" :identity="assistant.id" :size="30" />
      <div class="min-w-0 space-y-2">
        <strong>{{ assistant.settings.name }}</strong>
        <p v-if="item.localOnly || item.pending">这条消息仅保留在单聊。</p>
        <template v-else>
          <Button size="sm" type="button" variant="outline" :disabled="offline" @click="$emit('progress', item)">
            返回原频道<ArrowRight />
          </Button>
        </template>
      </div>
    </div>
  </article>
</template>
