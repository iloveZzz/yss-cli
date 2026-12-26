<script setup lang="ts">
import { Button } from '@/components/ui/button'
import type { BotDraft } from '@/services/workbench-bots'
import type { DraftCopy, DraftInput } from '../hooks/draftCopies'

defineProps<{
  copies: DraftCopy[]
  server?: BotDraft
  currentOrigin?: string
  changedOrigin?: boolean
  reviewing: boolean
  cacheFailed?: boolean
  busy: boolean
}>()
defineEmits<{
  choose: [copy?: DraftCopy]
  save: []
  refresh: []
}>()

function summary(draft: DraftInput) {
  return [draft.text.trim(), ...(draft.images ?? []).map(image => '图片 · ' + image.name),
    ...(draft.composerReferences ?? []).map(ref => ref.name), ...(draft.expectedDelivery ?? [])]
    .filter(Boolean).join(' · ') || '无正文'
}
</script>

<template>
  <div v-if="reviewing || cacheFailed || copies.length" class="bot-notice space-y-1">
    <p v-if="cacheFailed" role="alert">无法在此设备保留副本，未保存的修改仅在当前页签中。请先保存再关闭。</p>
    <template v-if="reviewing">
      <p role="status">输入框保留了本机草稿。请核对后选择要继续使用的版本。</p>
      <div v-if="server" class="space-y-1">
        <p class="max-h-20 overflow-auto whitespace-pre-wrap">工作台版本 {{ server.version }} · {{ summary(server) }}</p>
        <div class="flex flex-wrap gap-2">
          <span v-if="changedOrigin">待办来源已变化，本机稿仅可查看。请先处理当前待办。</span>
          <Button v-else size="sm" variant="outline" type="button" :disabled="busy" @click="$emit('save')">保存本机草稿</Button>
          <Button size="sm" variant="ghost" type="button" :disabled="busy || cacheFailed" @click="$emit('choose')">使用工作台版本</Button>
        </div>
      </div>
      <Button v-else size="sm" variant="outline" type="button" :disabled="busy" @click="$emit('refresh')">重新读取工作台版本</Button>
    </template>
    <details v-if="copies.length">
      <summary class="cursor-pointer">查看本机其他草稿（{{ copies.length }}）</summary>
      <div class="max-h-40 overflow-y-auto">
        <div v-for="(copy, index) in copies" :key="copy.key" class="mt-1 border-t pt-1">
          <div class="flex flex-wrap items-center justify-between gap-1">
            <span>副本 {{ index + 1 }} · 基于版本 {{ copy.draft.version }} · {{ new Date(copy.modified).toLocaleString() }}</span>
            <span v-if="copy.origin !== currentOrigin">与当前待办来源不同，仅可查看</span>
            <Button v-else size="sm" variant="outline" type="button" :disabled="busy || cacheFailed" @click="$emit('choose', copy)">载入核对</Button>
          </div>
          <p class="max-h-20 overflow-auto whitespace-pre-wrap">{{ summary(copy.draft) }}</p>
        </div>
      </div>
    </details>
  </div>
</template>
