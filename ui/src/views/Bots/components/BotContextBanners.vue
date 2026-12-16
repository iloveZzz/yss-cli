<script setup lang="ts">
import { computed, shallowRef, watch } from 'vue'
import { AlertTriangle, GitBranch, MessageSquarePlus, ShieldAlert } from '@lucide/vue'
import { agentHostLabels, isControlledBotHost } from '@/services/workbench-platform'
import { Button } from '@/components/ui/button'
import type { BotContextUsageSnapshot, BotConversationView, BotRuntime } from '@/services/workbench-bots'

const props = defineProps<{
  view: BotConversationView
  isChannel: boolean
  runtime?: BotRuntime | null
  readOnly: boolean
  distillBusy: boolean
  distillError: string
  distillNotice: string
  hasActiveRound?: boolean
  handoffBusy?: boolean
  liveContextUsage?: BotContextUsageSnapshot | null
}>()

const emit = defineEmits<{
  openFreshConversation: []
  generateHandoff: []
  retryDistill: []
  clearDistillBanner: []
}>()

const conv = computed(() => props.view.conversation)
const contextSession = computed(() => props.view.contextSession ?? null)
const isInvalidatedSession = computed(() => contextSession.value?.invalidatedNeedsFresh === true)
const effectiveUsage = computed(() => props.liveContextUsage !== undefined ? props.liveContextUsage : contextSession.value?.contextUsage ?? null)
const limitedKey = computed(() => props.runtime && isControlledBotHost(props.runtime.host) && !conv.value.archived && !isInvalidatedSession.value
  ? ['bot-restricted-v1',conv.value.id,props.runtime.model?.provider,props.runtime.model?.id].join('/') : '')
const showLimits = shallowRef(false)
watch(limitedKey, key => {
  try {
    showLimits.value = !!key && localStorage.getItem(key) !== 'seen'
    if (showLimits.value) localStorage.setItem(key, 'seen')
  }
  catch { showLimits.value = !!key }
}, { immediate:true })
function acknowledgeLimits() {
  showLimits.value = false
}
const dismissedWarn75Key = shallowRef('')
const watermarkBanner = computed(() => {
  if (conv.value.archived || isInvalidatedSession.value) return null
  const usage = effectiveUsage.value
  if (!usage || (usage.warningLevel !== 'warn75' && usage.warningLevel !== 'warn90')) return null
  const level = usage.warningLevel
  if (level === 'warn75' && dismissedWarn75Key.value === `${conv.value.id}:warn75`) return null
  const percent = usage.ratio !== null ? Math.floor(usage.ratio * 100 + 1e-9) : null
  const tokens = usage.used !== null && usage.size !== null
    ? `${usage.used.toLocaleString('zh-CN')} / ${usage.size.toLocaleString('zh-CN')} tokens`
    : ''
  return {
    level,
    tone: level === 'warn90' ? 'danger' : 'warn',
    percent,
    tokens,
    title: level === 'warn90'
      ? `上下文水位已达 ${percent !== null ? `${percent}%` : '高危区间'}（接近上限）`
      : `上下文水位偏高（${percent !== null ? `${percent}%` : '≥ 75%'}）`,
    description: level === 'warn90'
      ? '继续在当前话题执行容易导致超长思考、遗忘早期约束或执行中断。建议立即生成交接摘要并新开干净会话。'
      : '长上下文会显著拖慢思考与工具调用；建议先收敛当前子任务，或按需生成交接摘要切换到新话题。',
  }
})
const canHandoff = computed(() => !props.readOnly && props.view.rounds.length > 0 && !isInvalidatedSession.value)
const draftingHandoff = computed(() => Boolean(props.handoffBusy) || props.view.handoffDraft?.status === 'handoffDrafting')
</script>

<template>
  <div v-if="limitedKey" class="mx-4 mt-1 flex flex-wrap items-center gap-2 text-[12px]">
    <Button variant="outline" size="sm" class="h-6 text-xs" :aria-expanded="showLimits" @click="showLimits ? acknowledgeLimits() : showLimits = true">
      <ShieldAlert :size="13" /> {{ runtime && agentHostLabels[runtime.host] }} · 上下文恢复范围
    </Button>
    <template v-if="showLimits">
      <p role="status" class="min-w-40 flex-1 text-muted-foreground max-sm:order-last max-sm:basis-full">{{ runtime?.host === 'opencode' ? '每轮仅从工作台获准的记录恢复上下文，历史原图不会重发。' : '宿主可能自行整理历史，工作台无法核实完整范围。' }}文件权限见本轮消息头。执行前会核对原决定，缺失时先补问。交接可用事实预填。</p>
      <Button size="sm" variant="ghost" class="ms-auto" @click="acknowledgeLimits">知道了</Button>
    </template>
  </div>
  <!-- FR-02.3 Category B Invalidation Banner -->
  <Transition name="bot-panel-reveal" appear>
    <div
      v-if="isInvalidatedSession"
      class="bot-ui-surface mx-4 mt-2.5 flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 text-xs"
      data-tone="danger"
      data-glass-surface
      data-a2ui-surface="category-b-banner"
      role="alert"
    >
      <div class="flex items-start gap-2.5 min-w-0 flex-1">
        <span class="bot-ui-icon-badge mt-0.5" data-tone="danger">
          <ShieldAlert :size="14" aria-hidden="true" />
        </span>
        <div class="min-w-0 space-y-0.5">
          <div class="flex flex-wrap items-center gap-2">
            <strong class="text-[12.5px] font-semibold text-[#a12229]">当前会话上下文已失效（类别 B 安全封闭）</strong>
            <span class="bot-ui-pill" data-tone="danger">
              <span class="bot-ui-dot" aria-hidden="true" />
              旧轮续办与交接已冻结
            </span>
          </div>
          <p class="text-[#7f2d32] leading-relaxed">
            {{ contextSession?.invalidatedReason || '发生敏感撤回、已读技能停用或权限变更，请新建干净会话继续（原轮准备续办与交接已禁用）。' }}
          </p>
        </div>
      </div>
      <Button
        v-if="!readOnly && !conv.archived"
        type="button"
        size="sm"
        class="bg-[#3e6ae1] text-white hover:bg-[#345cc9] shrink-0"
        @click="emit('openFreshConversation')"
      >
        <MessageSquarePlus :size="13" aria-hidden="true" />
        <span>新建干净会话</span>
      </Button>
    </div>
  </Transition>

  <!-- FR-03.1 Proactive Context Watermark Banner (75% warn / 90% danger) -->
  <Transition name="bot-panel-reveal" appear>
    <div
      v-if="watermarkBanner"
      class="bot-ui-surface mx-4 mt-2.5 flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 text-xs"
      :data-tone="watermarkBanner.tone"
      data-glass-surface
      data-a2ui-surface="context-watermark-banner"
      :role="watermarkBanner.level === 'warn90' ? 'alert' : 'status'"
    >
      <div class="flex items-start gap-2.5 min-w-0 flex-1">
        <span class="bot-ui-icon-badge mt-0.5" :data-tone="watermarkBanner.tone">
          <AlertTriangle :size="14" aria-hidden="true" />
        </span>
        <div class="min-w-0 space-y-0.5">
          <div class="flex flex-wrap items-center gap-2">
            <strong
              class="text-[12.5px] font-semibold"
              :class="watermarkBanner.level === 'warn90' ? 'text-[#a12229]' : 'text-[#8a5200]'"
            >{{ watermarkBanner.title }}</strong>
            <span v-if="watermarkBanner.tokens" class="bot-ui-pill tabular-nums" :data-tone="watermarkBanner.tone">
              <span class="bot-ui-dot" aria-hidden="true" />
              {{ watermarkBanner.tokens }}
            </span>
          </div>
          <p
            class="leading-relaxed"
            :class="watermarkBanner.level === 'warn90' ? 'text-[#7f2d32]' : 'text-[#6e4b16]'"
          >
            {{ watermarkBanner.description }}
          </p>
        </div>
      </div>
      <div class="flex flex-wrap items-center gap-1.5 shrink-0">
        <Button
          v-if="canHandoff"
          type="button"
          size="sm"
          :variant="watermarkBanner.level === 'warn90' ? 'default' : 'outline'"
          :disabled="Boolean(hasActiveRound)"
          :title="hasActiveRound ? '本轮结束后可生成交接摘要' : undefined"
          @click="emit('generateHandoff')"
        >
          <GitBranch :size="13" aria-hidden="true" />
          <span>{{ draftingHandoff ? '查看生成进度' : '整理交接' }}</span>
        </Button>
        <Button
          v-if="watermarkBanner.level === 'warn90' && !readOnly"
          type="button"
          size="sm"
          variant="outline"
          @click="emit('openFreshConversation')"
        >
          <MessageSquarePlus :size="13" aria-hidden="true" />
          <span>新开干净会话</span>
        </Button>
        <Button
          v-if="watermarkBanner.level === 'warn75'"
          type="button"
          size="sm"
          variant="ghost"
          @click="dismissedWarn75Key = `${conv.id}:warn75`"
        >
          暂不提醒
        </Button>
      </div>
    </div>
  </Transition>

  <!-- FR-06 /learn Distillation Feedback Banner -->
  <div
    v-if="distillError || distillNotice"
    class="mx-4 mt-2 flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-1.5 text-xs"
    :class="distillError ? 'border-destructive/40 bg-destructive/10 text-destructive' : 'border-border bg-muted/40 text-foreground'"
    role="status"
  >
    <span>{{ distillError || distillNotice }}</span>
    <div class="flex gap-1.5">
      <Button v-if="distillError && !distillBusy" type="button" size="sm" variant="outline" @click="emit('retryDistill')">重试蒸馏</Button>
      <Button type="button" size="sm" variant="ghost" @click="emit('clearDistillBanner')">关闭</Button>
    </div>
  </div>

  <div
    v-if="!isChannel && !conv.archived && view.firstRunShapingState === 'eligible'"
    class="mx-4 mt-2 rounded-md border border-primary/35 bg-primary/5 px-3 py-2 text-xs text-foreground"
    role="status"
  >
    尚未设置角色指令。首个任务会先以只读方式试做，再生成可保存的指令建议。
  </div>
</template>
