<script setup lang="ts">
import { computed } from 'vue'
import { Gauge, GitBranch, History, MessageSquarePlus, ShieldAlert } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import type { BotConversationView } from '@/services/workbench-bots'
import BotHandoffPanel from './BotHandoffPanel.vue'

const props = defineProps<{
  view: BotConversationView
  isChannel: boolean
  readOnly: boolean
  hasActiveRound: boolean
  handoffBusy: boolean
  distillBusy: boolean
  distillError: string
  distillNotice: string
}>()

const emit = defineEmits<{
  openFreshConversation: []
  chooseConversation: [id: string]
  generateHandoff: []
  handoffUpdated: []
  handoffOpened: [newConvId: string]
  retryDistill: []
  clearDistillBanner: []
}>()

const conv = computed(() => props.view.conversation)
const contextSession = computed(() => props.view.contextSession ?? null)
const isInvalidatedSession = computed(() => contextSession.value?.invalidatedNeedsFresh === true)
const contextUsage = computed(() => contextSession.value?.contextUsage ?? null)
const contextUsageLabel = computed(() => {
  const u = contextUsage.value
  if (!u) return null
  if (u.warningLevel === 'unknown' || u.ratio === null || u.used === null || u.size === null) {
    return '窗口占用未知（单次最新调用）'
  }
  const pct = Math.round(u.ratio * 100)
  return `上下文占用 ${pct}%（${u.used.toLocaleString('zh-CN')} / ${u.size.toLocaleString('zh-CN')} tokens）`
})
</script>

<template>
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

  <!-- FR-03.1 Context Occupancy & Handoff Provenance Bar -->
  <Transition name="bot-panel-reveal" appear>
    <div
      v-if="!conv.archived && (contextUsageLabel || conv.handoffSource || (view.rounds.length > 0 && !isInvalidatedSession && !readOnly))"
      class="bot-context-strip"
      :data-level="contextUsage?.warningLevel ?? 'none'"
      data-glass-surface
      data-openui-surface="context-strip"
    >
      <div class="flex flex-wrap items-center gap-2.5 min-w-0 flex-1">
        <div v-if="contextUsageLabel" class="flex flex-wrap items-center gap-2 min-w-0">
          <span
            class="bot-ui-icon-badge"
            :data-tone="contextUsage?.warningLevel === 'warn90' ? 'danger' : contextUsage?.warningLevel === 'warn75' ? 'warn' : 'brand'"
          >
            <Gauge :size="14" aria-hidden="true" />
          </span>
          <div class="flex flex-wrap items-center gap-2 min-w-0">
            <span
              class="bot-ui-pill"
              :data-tone="contextUsage?.warningLevel === 'warn90' ? 'danger' : contextUsage?.warningLevel === 'warn75' ? 'warn' : 'neutral'"
            >
              <span class="bot-ui-dot" aria-hidden="true" />
              {{ contextUsageLabel }}
              <template v-if="contextUsage?.warningLevel === 'warn90'"> · 强烈建议生成交接摘要</template>
              <template v-else-if="contextUsage?.warningLevel === 'warn75'"> · 建议择机生成交接摘要</template>
            </span>
            <div
              v-if="contextUsage && contextUsage.ratio !== null"
              class="bot-ui-meter w-24 shrink-0"
              :title="`最新单次调用上下文窗口占比 ${Math.round(contextUsage.ratio * 100)}%`"
            >
              <div
                class="bot-ui-meter-fill"
                :data-tone="contextUsage.warningLevel === 'warn90' ? 'danger' : contextUsage.warningLevel === 'warn75' ? 'warn' : 'brand'"
                :style="{ width: `${Math.min(100, Math.max(4, Math.round(contextUsage.ratio * 100)))}%` }"
              />
            </div>
          </div>
        </div>

        <div v-if="conv.handoffSource" class="flex flex-wrap items-center gap-1.5 min-w-0">
          <span class="bot-ui-pill" :data-tone="conv.handoffSource.sourceDeleted ? 'neutral' : 'brand'">
            <History v-if="conv.handoffSource.sourceDeleted" :size="12" aria-hidden="true" />
            <GitBranch v-else :size="12" aria-hidden="true" />
            <span>交接来源：</span>
            <template v-if="conv.handoffSource.sourceDeleted">
              <span>{{ conv.handoffSource.tombstoneLabel || '原交接会话已删除' }}</span>
            </template>
            <Button
              v-else
              type="button"
              variant="link"
              size="sm"
              class="h-auto min-h-0 p-0 text-[11px] font-semibold text-[#2f55be]"
              @click="emit('chooseConversation', conv.handoffSource.conversationId)"
            >
              {{ conv.handoffSource.title }}
            </Button>
          </span>
        </div>
      </div>

      <div v-if="!readOnly && view.rounds.length > 0 && !isInvalidatedSession" class="flex flex-wrap items-center gap-1.5 shrink-0">
        <Button
          type="button"
          size="sm"
          :variant="contextUsage?.warningLevel === 'warn90' ? 'default' : 'outline'"
          :class="contextUsage?.warningLevel === 'warn90' ? 'bg-[#3e6ae1] text-white hover:bg-[#345cc9]' : ''"
          :disabled="handoffBusy || hasActiveRound || view.handoffDraft?.status === 'handoffDrafting'"
          @click="emit('generateHandoff')"
        >
          <GitBranch :size="13" aria-hidden="true" />
          <span>{{ handoffBusy || view.handoffDraft?.status === 'handoffDrafting' ? '正在提取交接摘要…' : '生成交接摘要' }}</span>
        </Button>
      </div>
    </div>
  </Transition>

  <!-- FR-03.2 Structured 6-Section Handoff Panel -->
  <BotHandoffPanel
    v-if="view.handoffDraft"
    :conversation-id="conv.id"
    :draft="view.handoffDraft"
    :invalidated-needs-fresh="isInvalidatedSession"
    :read-only="readOnly || conv.archived"
    @updated="emit('handoffUpdated')"
    @opened-new-conversation="emit('handoffOpened', $event)"
    @create-fresh-conversation="emit('openFreshConversation')"
  />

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
    尚未填写角色指令——直接发第一个真实任务，我先只读完成一小块工作，再为你整理可一键保存的角色指令提案。
  </div>
</template>
