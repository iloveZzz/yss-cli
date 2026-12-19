<script setup lang="ts">
import { computed, shallowRef } from 'vue'
import { ChevronRight, RefreshCw } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { apiRequest, errorMessage } from '@/services/workbench'
import type { ChannelMatter } from '@/services/workbench-matters'
import { revisionPath, type SpecUpdate } from '../hooks/useSpecUpdates'
import { registeredVersion } from '../schemas/channel-matter'

const props = defineProps<{ item: ChannelMatter; disabled: boolean; update?: SpecUpdate }>()
const emit = defineEmits<{ refresh: []; compare: []; revision: [version: string] }>()
const diff = computed(() => props.update?.diff)
const writing = shallowRef(false)
const notice = shallowRef('')
function describe(value: string) {
  if (!value.trim().startsWith('|')) return value
  return value.trim().split(/(?<!\\)\|/).map(cell => cell.trim()).filter(Boolean).slice(1).join(' · ')
}
async function toggle() {
  if (writing.value || props.disabled) return
  writing.value = true
  notice.value = ''
  try {
    await apiRequest(revisionPath(props.item), { method: 'POST', body: { version: props.item.version, enabled: !props.item.subscribed } })
  } catch (cause) { notice.value = errorMessage(cause) }
  finally { writing.value = false; emit('refresh') }
}
</script>
<template>
  <section class="mt-3 border-t pt-2 text-xs" aria-label="规格订阅">
    <div class="flex flex-wrap items-center gap-2">
      <Button variant="link" size="sm" class="px-0" :disabled="disabled || writing" @click="toggle">
        {{ item.subscribed ? '取消订阅' : '订阅新版差异' }}<ChevronRight />
      </Button>
      <span class="text-muted-foreground">{{ item.subscribed ? '已订阅 · 只比较确认版' : '新版确认后，只比较变化。' }}</span>
      <Button v-if="item.subscribed" variant="ghost" size="icon-sm" aria-label="重新比较" :disabled="disabled || writing" @click="emit('compare')"><RefreshCw /></Button>
    </div>
    <p v-if="notice || update?.notice" role="status">{{ notice || update?.notice }}</p>
    <div v-if="diff" class="mt-1 space-y-2 rounded-lg bg-muted/50 p-3 leading-5">
      <strong>{{ diff.edition ? registeredVersion(diff) : '新确认版' }} · {{ diff.version.slice(0,10) }} · 验收变化</strong>
      <p v-if="!diff.added.length && !diff.changed.length && !diff.removed.length">验收条款未变，其他内容请核对原文。</p>
      <template v-for="(label, kind) in { added: '新增', changed: '修改', removed: '移除' }" :key="kind">
        <div v-for="row in diff[kind]" :key="row.id" class="border-t pt-2">
          <span class="font-medium">{{ label }} {{ row.id }}</span>
          <p v-if="row.previous" class="text-muted-foreground">原先 · {{ describe(row.previous) }}</p>
          <p>{{ row.previous ? '现在 · ' : '' }}{{ describe(row.expected) }}</p>
        </div>
      </template>
      <p>继续将另开工作，重新核对授权。原交付保留。</p>
      <Button size="sm" :disabled="disabled || writing" @click="emit('revision',diff.version)">继续新版</Button>
    </div>
  </section>
</template>
