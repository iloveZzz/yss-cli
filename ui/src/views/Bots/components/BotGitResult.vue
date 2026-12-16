<script setup lang="ts">
import { computed } from 'vue'
import type { BotRound } from '@/services/workbench-bots'

const props = defineProps<{ bot: BotRound['bot'] }>()
const local = computed(() => props.bot.gitReceipt)
const remote = computed(() => props.bot.gitPushReceipt)
const summary = computed(() => local.value ?? props.bot.gitSummary)
const skipped = computed(() => [...(summary.value?.skipped ?? []), ...(remote.value?.skipped ?? [])])
const label = computed(() => {
  if (props.bot.gitPending) return '本地提交待核对'
  if (props.bot.gitPushFailure) return local.value ? '已本地提交 · 推送失败' : '推送失败'
  if (props.bot.gitPushPending) return '远端待核对'
  if (remote.value) return local.value ? '已提交并推送' : '已推送'
  if (local.value) return '已本地提交'
  return '未提交'
})
</script>

<template>
  <section v-if="local || remote || bot.gitPending || bot.gitPushPending || bot.gitFailure || bot.gitPushFailure"
    class="bot-preference-card min-w-0 text-xs">
    <details>
      <summary class="cursor-pointer" role="status">
        <strong>{{ label }}</strong>
        <span v-if="local"> · 提交 {{ local.files.length }} 个文件 · <code>{{ local.sha.slice(0, 10) }}</code></span>
        <span v-if="remote"> · 推送 {{ remote.files.length }} 个文件 · <code>{{ remote.remote }}/{{ remote.branch }}</code></span>
        <span v-if="skipped.length" class="text-destructive"> · {{ skipped.length }} 项未处理</span>
      </summary>
      <p v-if="summary || remote" class="muted my-1">
        本话题累计 {{ summary?.total ?? remote?.total ?? '未知' }} 个文件
        <template v-if="summary?.excluded != null"> · 已排除其他来源的修改，涉及 {{ summary.excluded }} 个文件</template>
      </p>
      <template v-if="local">
        <p>{{ local.project }} / {{ local.branch }} · {{ local.message }}</p>
        <code class="break-all select-text">{{ local.sha }}</code>
        <ul><li v-for="path in local.files" :key="path" class="break-all">{{ path }}</li></ul>
      </template>
      <template v-if="remote">
        <p>远端 SHA · <code class="break-all select-text">{{ remote.sha }}</code></p>
        <ul><li v-for="path in remote.files" :key="path" class="break-all">{{ path }}</li></ul>
      </template>
      <p v-for="path in summary?.covered" :key="path" class="muted break-all">{{ path }} · 已在 HEAD 中或已抵消</p>
    </details>
    <p v-if="bot.gitPending || bot.gitPushPending" class="break-all">待回读核对 · {{ bot.gitPending?.sha ?? bot.gitPushPending?.sha }}</p>
    <p v-if="bot.gitFailure || bot.gitPushFailure" class="break-all">{{ bot.gitFailure }} {{ bot.gitPushFailure }}</p>
    <details v-if="skipped.length">
      <summary class="cursor-pointer">查看未处理文件</summary>
      <p v-for="(item, i) in skipped" :key="i" class="break-all">{{ item.path }} · {{ item.reason }}</p>
    </details>
  </section>
</template>
