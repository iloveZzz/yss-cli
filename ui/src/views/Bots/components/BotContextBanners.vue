<script setup lang="ts">
import { computed } from 'vue'
import { dshWorkbenchView } from '@/services/workbench'
import { MessageSquarePlus, ShieldAlert } from '@lucide/vue'
import { agentHostLabels, isExecutableAgentHost } from '@/services/workbench-platform'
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
  switchRuntime: [event: MouseEvent]
  openFreshConversation: []
  retryDistill: []
  clearDistillBanner: []
}>()

const conv = computed(() => props.view.conversation)
const contextSession = computed(() => props.view.contextSession ?? null)
const isInvalidatedSession = computed(() => contextSession.value?.invalidatedNeedsFresh === true)
</script>

<template>
  <div v-if="runtime && !isExecutableAgentHost(runtime.host) && !isInvalidatedSession" role="status"
    class="mx-4 mt-2 flex flex-wrap items-center gap-2 text-xs">
    <span v-if="dshWorkbenchView">仅供查阅。请使用 DSH 助手发起新对话，原历史和回执会保留。</span>
    <span v-else>{{ agentHostLabels[runtime.host] }} 已下线，历史记录只读。{{ isChannel ? '请在成员设置中更换运行时。' : '选择 Pi 或 DeepSeek Harness 后可在本话题继续。' }}</span>
    <Button v-if="!dshWorkbenchView && !isChannel && !readOnly && !conv.archived" size="sm" variant="outline" @click="emit('switchRuntime', $event)">切换运行时</Button>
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
