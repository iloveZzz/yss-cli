<script setup lang="ts">
import { computed, shallowRef } from 'vue'
import { ChevronDown, Gauge, GitBranch } from '@lucide/vue'
import BotHandoffSummary from './BotHandoffSummary.vue'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import type { BotContextUsageSnapshot, BotConversationView } from '@/services/workbench-bots'

const props = defineProps<{
  view: BotConversationView
  readOnly: boolean
  hasActiveRound: boolean
  handoffBusy: boolean
  handoffBlocker?: string
  liveContextUsage?: BotContextUsageSnapshot | null
}>()

const emit = defineEmits<{
  chooseConversation: [id: string]
  generateHandoff: []
}>()

const open = shallowRef(false)
const usage = computed(() => props.liveContextUsage !== undefined ? props.liveContextUsage : props.view.contextSession?.contextUsage)
const automatic = computed(() => usage.value?.automaticContext ??
  (!props.hasActiveRound && usage.value ? props.view.contextSession?.automaticContext : undefined))
const source = computed(() => props.view.conversation.handoffSource)
const canHandoff = computed(() => !props.readOnly && props.view.rounds.length > 0 && !props.view.contextSession?.invalidatedNeedsFresh)
const drafting = computed(() => props.handoffBusy || props.view.handoffDraft?.status === 'handoffDrafting')
const occupancy = computed(() => {
  const current = usage.value
  if (!current || current.warningLevel === 'unknown' || current.ratio === null || current.used === null || current.size === null) return null
  return {
    percent: Math.floor(current.ratio * 100 + 1e-9),
    small: current.ratio > 0 && current.ratio < 0.01,
    tokens: `${current.used.toLocaleString('zh-CN')} / ${current.size.toLocaleString('zh-CN')} tokens`,
  }
})
const warning = computed(() => {
  if (usage.value?.warningLevel === 'warn90') return '接近上限，暂缓大批读取，优先核对操作回执。'
  if ((usage.value?.ratio ?? 0) >= 0.8) return '下次请求前自动整理，在原话题继续。'
  if (usage.value?.warningLevel === 'warn75') return '上下文较长，优先在原话题继续。'
  return ''
})
const tone = computed(() => usage.value?.warningLevel === 'warn90' ? 'danger' : usage.value?.warningLevel === 'warn75' ? 'warn' : 'brand')
const percentage = computed(() => occupancy.value?.small ? '<1' : occupancy.value?.percent)
const label = computed(() => occupancy.value ? `上下文 ${percentage.value}%` : '上下文未知')
</script>

<template>
  <Popover v-if="!view.conversation.archived && (usage || source || canHandoff)" v-model:open="open">
    <PopoverTrigger as-child>
      <Button type="button" variant="ghost" size="sm" class="bot-context-trigger"
        :data-tone="tone" :title="label" :aria-label="warning ? `${label}。${warning}` : label">
        <svg v-if="occupancy" viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="3" aria-hidden="true">
          <circle cx="10" cy="10" r="8" opacity=".18" />
          <circle cx="10" cy="10" r="8" pathLength="100" transform="rotate(-90 10 10)"
            :stroke-dasharray="Math.min(100, Math.max(0, (usage?.ratio ?? 0) * 100)) + ' 100'" />
        </svg>
        <Gauge v-else :size="15" aria-hidden="true" />
        <strong class="bot-context-trigger-value">{{ occupancy ? `${percentage}%` : '未知' }}</strong>
        <ChevronDown :size="12" class="bot-context-chevron" aria-hidden="true" />
      </Button>
    </PopoverTrigger>
    <PopoverContent align="end" :side-offset="10" aria-label="上下文与交接" class="bot-context-popover" :data-tone="tone">
      <section class="bot-context-metric" aria-label="上下文占用">
        <div class="bot-context-metric-heading">
          <span class="bot-context-metric-icon"><Gauge :size="17" aria-hidden="true" /></span>
          <div>
            <h2>上下文占用</h2>
            <p v-if="occupancy">{{ occupancy.tokens }}</p>
            <p v-else-if="automatic">已整理，等待新的占用读数</p>
            <p v-else>最近一次模型调用的窗口占用未知</p>
          </div>
          <strong v-if="occupancy" class="bot-context-metric-value">{{ percentage }}<span>%</span></strong>
        </div>
        <template v-if="occupancy">
          <div class="bot-ui-meter" role="progressbar" aria-label="最近一次模型调用的上下文占用"
            :aria-valuenow="Math.min(100, Math.max(0, occupancy.percent))" :aria-valuetext="`${percentage}%`">
            <div class="bot-context-meter-fill" :style="{ '--bot-context-fill': Math.min(1, Math.max(0, occupancy.percent / 100)) }" />
          </div>
        </template>
        <details v-if="automatic" class="text-xs text-muted-foreground">
          <summary class="cursor-pointer">工作台已自动整理 · 原话题接续</summary>
          <p v-if="automatic.previousUsed != null && automatic.previousSize" class="mt-1">
            整理前 {{ Math.floor(automatic.previousUsed / automatic.previousSize * 100) }}% ·
            {{ occupancy ? '最近 ' + percentage + '%' : '等待读数' }}
          </p>
          <p v-if="automatic.changed">收起 {{ automatic.changed }} 项已读工具结果，保留原调用和回执。</p>
          <p v-else>{{ automatic.unknownReceipt ? '原写入待核对，不重复执行。' : automatic.historyGap ? '部分依据需核对。' : '已按允许的记录和回执重建。' }}</p>
        </details>
        <p v-if="warning" class="bot-context-warning">{{ warning }}</p>
      </section>
      <div v-if="source || canHandoff" class="bot-context-handoff">
        <div v-if="source" class="bot-context-source">
          <span>交接来源</span>
          <p v-if="source.browserScopeNarrowed">新话题已收窄浏览器权限，不再连接本机 Chrome。</p>
          <p v-if="source.sourceDeleted">{{ source.tombstoneLabel || '原交接话题已删除' }}</p>
          <Button v-else type="button" variant="link" size="sm" class="h-auto max-w-full px-0"
            @click="open = false; emit('chooseConversation', source.conversationId)">
            <span class="truncate" :title="source.sourceTitle || source.title">{{ source.sourceTitle || source.title || '查看原话题' }}</span>
          </Button>
        </div>
        <BotHandoffSummary v-if="source" :conversation="view.conversation" />
        <Button v-if="canHandoff" type="button" size="sm" :variant="tone === 'danger' ? 'default' : 'outline'"
          class="w-full" :disabled="hasActiveRound || !!handoffBlocker" @click="open = false; emit('generateHandoff')">
          <GitBranch :size="14" aria-hidden="true" />{{ drafting ? '查看生成进度' : view.handoffDraft?.status === 'handoffReady' ? '审阅交接摘要' : '整理交接' }}
        </Button>
        <p v-if="canHandoff && (hasActiveRound || handoffBlocker) && !drafting" class="text-xs text-muted-foreground">{{ hasActiveRound ? '本轮结束后可生成交接摘要。' : handoffBlocker }}</p>
      </div>
    </PopoverContent>
  </Popover>
</template>
