<script setup lang="ts">
import { getMemberContextStatus, type MemberContextStatus } from '@/services/workbench-bots'
import { computed, shallowRef, watch } from 'vue'
import { ChevronDown, CircleAlert, Gauge, GitBranch, Layers, RefreshCw, Users } from '@lucide/vue'
import BotHandoffSummary from './BotHandoffSummary.vue'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import type { BotConversationView } from '@/services/workbench-bots'
import type { BotContextSelection } from '../hooks/useBotContext'
import { contextLabel, contextPhase, displayReading, lastOnly, occupancyOf, phaseLabels } from '../schemas/bot-context'
import BotContextDetails from './BotContextDetails.vue'

const props = defineProps<{
  view: BotConversationView
  readOnly: boolean
  hasActiveRound: boolean
  handoffBusy: boolean
  handoffBlocker?: string
  memberId?: string
  memberName?: string
  memberHost?: string
  memberModel?: { id: string; provider: string } | null
  context: BotContextSelection
}>()

const emit = defineEmits<{
  inspectJob: [id: string]
  chooseConversation: [id: string]
  generateHandoff: [factsOnly?: boolean]
}>()

const open = shallowRef(false)
const member = shallowRef<MemberContextStatus | null>(null)
watch(() => [open.value, props.memberId, props.memberHost, props.memberModel?.id, props.memberModel?.provider,
  props.hasActiveRound, props.readOnly, props.view.contextSession?.invalidatedNeedsFresh, props.view.conversation.id,
  props.context.job?.id, props.context.multiple, props.context.pending, props.context.unmatched, props.view.conversation.contextStart,
  props.view.rounds.length] as const, (_, __, cleanup) => {
  member.value = null
  const id = props.memberId
  if (!id || props.readOnly || props.view.contextSession?.invalidatedNeedsFresh || props.context.pending || props.context.multiple ||
      props.context.unmatched || (props.context.job && (!open.value || props.hasActiveRound || props.context.job.bot.assistantId !== id)) ||
      (!open.value && !props.memberName)) return
  const conversationId = props.view.conversation.id
  const request = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  cleanup(() => { request.abort(); clearTimeout(timer) })
  async function refresh(memberId: string) {
    try {
      const { context } = await getMemberContextStatus(conversationId, memberId, request.signal)
      if (request.signal.aborted || !context || context.assistantId !== memberId || context.host !== props.memberHost ||
          context.usage.model?.provider !== props.memberModel?.provider || context.usage.model?.id !== props.memberModel?.id) return
      member.value = context
      if (open.value && context.preparing) timer = setTimeout(() => void refresh(memberId), 1500)
    } catch { /* Optional on older or read-only servers. */ }
  }
  void refresh(id)
}, { immediate: true })
const status = computed(() => props.context.status)
const phase = computed(() => props.context.pending ? 'running' : contextPhase(props.context.job, status.value))
const memberLabel = computed(() => {
  if (props.context.multiple) return
  const bot = props.context.job?.bot
  return bot && bot.assistantId !== props.view.conversation.ownerId ? bot.assistantName : props.memberName
})
const usage = computed(() => props.context.usage ?? (
  !props.context.job && !props.context.pending && !props.context.multiple && !props.context.unmatched ? member.value?.usage : undefined))
const reading = computed(() => status.value ? displayReading(status.value, phase.value) : usage.value)
const automatic = computed(() => usage.value?.automaticContext ??
  (!props.memberName && !props.hasActiveRound && usage.value ? props.view.contextSession?.automaticContext : undefined))
const source = computed(() => props.view.conversation.handoffSource)
const canHandoff = computed(() => props.view.conversation.contextMode !== 'temporary' && !props.readOnly && props.view.rounds.length > 0 && !props.view.contextSession?.invalidatedNeedsFresh)
const drafting = computed(() => props.handoffBusy || props.view.handoffDraft?.status === 'handoffDrafting')
const occupancy = computed(() => occupancyOf(reading.value))
const warning = computed(() => {
  if (phase.value && lastOnly(phase.value)) return ''
  if ((occupancy.value?.ratio ?? 0) >= 0.9) return '接近上限，暂缓大批读取，优先核对操作回执。'
  if ((occupancy.value?.ratio ?? 0) >= 0.75) return '上下文较长，优先在原话题继续。'
  return ''
})
const tone = computed(() => lastOnly(phase.value) || (occupancy.value?.ratio ?? 0) >= 0.9 ? 'danger' :
  (occupancy.value?.ratio ?? 0) >= 0.75 ? 'warn' : 'brand')
const icon = computed(() => props.context.multiple ? Users : lastOnly(phase.value) ? CircleAlert :
  phase.value === 'organizing' ? Layers : phase.value === 'recovering' ? RefreshCw : Gauge)
const summary = computed(() => props.context.multiple ? `${props.context.multiple} 个任务进行中` :
  contextLabel(phase.value, occupancy.value?.compact, status.value?.recoveryCount))
const label = computed(() => [memberLabel.value, '上下文', summary.value].filter(Boolean).join(' · '))
</script>

<template>
  <Popover v-if="!view.conversation.archived" v-model:open="open">
    <PopoverTrigger as-child>
      <Button type="button" variant="ghost" size="sm" class="bot-context-trigger"
        :data-tone="tone" :title="label" :aria-label="warning ? `${label}。${warning}` : label">
        <svg v-if="occupancy && !lastOnly(phase)" viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="3" aria-hidden="true">
          <circle cx="10" cy="10" r="8" opacity=".18" />
          <circle cx="10" cy="10" r="8" pathLength="100" transform="rotate(-90 10 10)"
            :stroke-dasharray="occupancy.meter + ' 100'" />
        </svg>
        <component :is="icon" v-else :size="15" aria-hidden="true" />
        <strong class="bot-context-trigger-value">{{ summary }}</strong>
        <ChevronDown :size="12" class="bot-context-chevron" aria-hidden="true" />
      </Button>
    </PopoverTrigger>
    <PopoverContent align="end" :side-offset="10" aria-label="上下文与交接" class="bot-context-popover" :data-tone="tone">
      <RouterLink v-if="!readOnly && !memberName" class="text-xs underline" :to="{ path: '/memory-context', query: { conversation: view.conversation.id, tab: '上下文' } }" @click="open = false">查看上下文 · 下一轮{{ view.conversation.contextMode === 'lean' ? '精简' : view.conversation.contextMode === 'temporary' ? '临时' : '自动' }}</RouterLink>
      <section class="bot-context-metric" aria-label="上下文占用" tabindex="0">
        <div class="bot-context-metric-heading">
          <span class="bot-context-metric-icon"><component :is="icon" :size="17" aria-hidden="true" /></span>
          <div>
            <h2>{{ memberLabel ? memberLabel + ' · ' : '' }}{{ phase && lastOnly(phase) ? phaseLabels[phase] + ' · 末次占用' : '上下文占用' }}</h2>
            <p v-if="context.multiple">{{ summary }}<template v-if="context.candidates">，选择任务查看用量</template>。</p>
            <p v-else-if="occupancy">{{ occupancy.tokens }} tokens</p>
            <p v-else-if="reading?.used != null">{{ reading.used.toLocaleString('zh-CN') }} tokens · 窗口未知</p>
            <p v-else-if="phase && phase !== 'completed'">{{ summary }}</p>
            <p v-else-if="member?.hostCompacted || automatic">已整理，等待新的占用读数</p>
            <p v-else>当前模型暂无可核对的用量记录</p>
            <p v-if="member?.preparing">正在后台准备摘要</p>
            <p v-else-if="member?.throughRound">已准备至第 {{ member.throughRound }} 轮 · {{ member.host }}</p>
          </div>
          <strong v-if="occupancy" class="bot-context-metric-value">{{ occupancy.precise }}<span>%</span></strong>
        </div>
        <div v-if="context.candidates" role="group" aria-label="查看任务用量" class="flex flex-wrap gap-1">
          <Button v-for="item in context.candidates" :key="item.id" size="sm" variant="outline" type="button"
            :aria-pressed="context.job?.id === item.id" :title="item.label" class="h-7 max-w-full text-xs aria-pressed:bg-accent"
            @click="emit('inspectJob', item.id)">
            <span class="truncate">{{ item.label }}</span>
          </Button>
        </div>
        <div v-if="occupancy" class="bot-ui-meter" role="meter" aria-label="上下文占用"
          aria-valuemin="0" aria-valuemax="100" :aria-valuenow="occupancy.meter" :aria-valuetext="`${occupancy.precise}%`">
          <div class="bot-context-meter-fill" :style="{ '--bot-context-fill': occupancy.meter / 100 }" />
        </div>
        <BotContextDetails v-if="status" :status="status" :phase="phase" />
        <details v-if="automatic" class="text-xs text-muted-foreground">
          <summary class="cursor-pointer">工作台已自动整理 · 原话题接续</summary>
          <p v-if="automatic.previousUsed != null && automatic.previousSize" class="mt-1">
            整理前 {{ Math.floor(automatic.previousUsed / automatic.previousSize * 100) }}% ·
            {{ occupancy ? '最近 ' + occupancy.compact : '等待读数' }}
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
          class="w-full" :disabled="(hasActiveRound || !!handoffBlocker) && !drafting && !view.handoffDraft" @click="open = false; emit('generateHandoff')">
          <GitBranch :size="14" aria-hidden="true" />{{ drafting ? '查看生成进度' : view.handoffDraft?.status === 'handoffStaleRegular' ? '更新交接摘要' : view.handoffDraft?.status === 'handoffReady' ? '审阅交接摘要' : '整理交接' }}
        </Button>
        <Button v-if="canHandoff && !hasActiveRound && !handoffBlocker && !drafting && !view.handoffDraft"
          type="button" size="sm" variant="ghost" class="w-full" @click="open = false; emit('generateHandoff', true)">
          仅预填事实 · 不调用模型
        </Button>
        <p v-if="canHandoff && (hasActiveRound || handoffBlocker) && !drafting" class="text-xs text-muted-foreground">{{ hasActiveRound ? '本轮结束后可生成交接摘要。' : handoffBlocker }}</p>
      </div>
    </PopoverContent>
  </Popover>
</template>

<style scoped>
:global([data-slot="popover-content"].bot-context-popover) {
  inline-size: min(352px, calc(100vw - 20px));
  max-block-size: min(calc(100vh - 56px), var(--reka-popover-content-available-height, 80vh));
  overflow: auto;
  overscroll-behavior: contain;
  overflow-wrap: anywhere;
}
.bot-context-metric:focus-visible { outline: 2px solid var(--brand-color-text-secondary); outline-offset: -3px; }
.bot-context-metric-heading p { font-size: 12px; }
@media (width < 370px) {
  .bot-context-metric-heading { grid-template-columns: minmax(0, 1fr) auto; }
  .bot-context-metric-icon { display: none; }
}
.bot-context-metric-value { font-size: 21px; }
</style>
