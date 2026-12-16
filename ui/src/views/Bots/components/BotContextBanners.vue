<script setup lang="ts">
import { computed, shallowRef, watch } from 'vue'
import { MessageSquarePlus, ShieldAlert } from '@lucide/vue'
import { agentHostLabels, isControlledBotHost } from '@/services/workbench-platform'
import { Button } from '@/components/ui/button'
import type { BotConversationView, BotRuntime } from '@/services/workbench-bots'

const props = defineProps<{
  view: BotConversationView
  isChannel: boolean
  runtime?: BotRuntime | null
  readOnly: boolean
  distillBusy: boolean
  distillError: string
  distillNotice: string
}>()

const emit = defineEmits<{
  openFreshConversation: []
  retryDistill: []
  clearDistillBanner: []
}>()

const conv = computed(() => props.view.conversation)
const contextSession = computed(() => props.view.contextSession ?? null)
const isInvalidatedSession = computed(() => contextSession.value?.invalidatedNeedsFresh === true)
const limitedKey = computed(() => props.runtime && isControlledBotHost(props.runtime.host) && !conv.value.archived && !isInvalidatedSession.value
  ? ['bot-restricted-v1',conv.value.id,props.runtime.host,props.runtime.model?.provider,props.runtime.model?.id].join('/') : '')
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
</script>

<template>
  <div v-if="limitedKey" class="mx-4 mt-1 flex flex-wrap items-center gap-2 text-[12px]">
    <Button variant="outline" size="sm" class="h-6 text-xs" :aria-expanded="showLimits" @click="showLimits ? acknowledgeLimits() : showLimits = true">
      <ShieldAlert :size="13" /> {{ runtime && agentHostLabels[runtime.host] }} · 受限续聊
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
