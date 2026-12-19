<script setup lang="ts">
import { FolderTree, PanelsTopLeft, UsersRound } from '@lucide/vue'
import type { ChannelAnswer } from '@yss/protocol/contracts/bot-channel-info'

defineProps<{ item: ChannelAnswer; suggest?: boolean; reviewHome?: boolean }>()
defineEmits<{ draft: [text: string]; home: [] }>()
</script>

<template>
  <article class="bot-round" aria-label="频道信息答复">
    <div class="bot-user"><div class="min-w-0"><p>{{ item.prompt }}</p></div></div>
    <section class="bot-round-assistant">
      <header class="bot-round-heading">
        <div class="bot-round-meta">
          <span class="grid size-6 place-items-center rounded-md bg-primary/10 text-primary">
            <PanelsTopLeft :size="15" aria-hidden="true" />
          </span>
          <strong>工作台 · 频道信息</strong>
          <span class="muted">{{ item.partial ? '可核实范围' : '当前频道' }}</span>
          <time class="muted" :datetime="item.createdAt">{{ new Date(item.createdAt).toLocaleString() }}</time>
        </div>
      </header>
      <p class="whitespace-pre-wrap break-words py-2 leading-relaxed">{{ item.answer }}</p>
      <div v-if="suggest && item.topics.length === 1 && item.topics[0] === 'counts'"
        class="flex flex-wrap gap-1.5" role="group" aria-label="追问频道信息">
        <button type="button" class="query" title="填入输入框，确认后发送" @click="$emit('draft', '本频道有哪些工程？')">
          <FolderTree :size="14" aria-hidden="true" />工程清单
        </button>
        <button type="button" class="query" title="填入输入框，确认后发送" @click="$emit('draft', '频道成员怎么分工？')">
          <UsersRound :size="14" aria-hidden="true" />成员分工
        </button>
      </div>
      <button v-if="reviewHome && item.homeDraft" type="button" class="query" @click="$emit('home')">
        <FolderTree :size="14" aria-hidden="true" />核对并登记已有三仓
      </button>
      <details class="text-xs text-muted-foreground">
        <summary class="w-fit cursor-pointer py-1 hover:text-foreground">查看追踪</summary>
        <p class="py-1">依据频道配置第 {{ item.channelVersion }} 版、在用成员和工程登记{{ item.productSource ? '，并核对产品 Home 绑定' : '' }}。</p>
        <p>主工程和分配工程按工程去重，兼任成员只计一次。结果反映查询当时的配置。</p>
      </details>
    </section>
  </article>
</template>

<style scoped>
.query {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 10px;
  border-radius: 8px;
  color: var(--workbench-action);
  background: color-mix(in srgb, currentColor 7%, transparent);
  font-size: 13px;
}
.query:hover, .query:focus-visible { background: color-mix(in srgb, currentColor 13%, transparent); }
</style>
