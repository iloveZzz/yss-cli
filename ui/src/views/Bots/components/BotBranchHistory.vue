<script setup lang="ts">
import { computed, shallowRef } from 'vue'
import { ArrowUpRight, ChevronDown, ChevronUp, GitBranch } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import type { BotBranchSource, BotBranchTurn } from '@/services/workbench-bots'

const props = defineProps<{
  source: BotBranchSource
  turns: BotBranchTurn[]
}>()

const emit = defineEmits<{
  openSource: [conversationId: string, roundId: string]
}>()

const expanded = shallowRef(false)
const DEFAULT_VISIBLE = 2
const hiddenCount = computed(() => Math.max(0, props.turns.length - DEFAULT_VISIBLE))
const visibleTurns = computed(() =>
  expanded.value || hiddenCount.value === 0 ? props.turns : props.turns.slice(-DEFAULT_VISIBLE),
)
const firstVisibleIndex = computed(() =>
  expanded.value || hiddenCount.value === 0 ? 1 : props.turns.length - DEFAULT_VISIBLE + 1,
)
</script>

<template>
  <section class="bot-branch-history" aria-label="分支承接的只读上下文">
    <header class="bot-branch-banner">
      <div class="bot-branch-banner-main">
        <span class="bot-branch-icon" aria-hidden="true">
          <GitBranch :size="14" />
        </span>
        <div class="min-w-0">
          <p class="bot-branch-title">
            <span class="bot-branch-pill">分支话题</span>
            <span class="truncate">承接自「{{ source.title }}」· 截至第 {{ source.roundIndex }} 轮</span>
          </p>
          <p class="bot-branch-sub muted">
            以下为分支时复制的只读上下文（共 {{ turns.length }} 轮<template v-if="source.truncatedCount">，已略去更早 {{ source.truncatedCount }} 轮</template>）；此后本话题与原话题独立对话，共享记忆、技能与工作区文件。
          </p>
        </div>
      </div>
      <span v-if="source.sourceDeleted" class="bot-branch-tombstone">{{ source.tombstoneLabel || '原分支话题已删除' }}</span>
      <Button v-else type="button" size="sm" variant="ghost" class="bot-branch-jump"
        @click="emit('openSource', source.conversationId, source.roundId)">
        <span>查看原话题</span>
        <ArrowUpRight :size="13" aria-hidden="true" />
      </Button>
    </header>

    <div v-if="hiddenCount > 0" class="bot-branch-expand">
      <Button type="button" size="sm" variant="ghost" class="bot-branch-expand-btn" @click="expanded = !expanded">
        <ChevronUp v-if="expanded" :size="13" aria-hidden="true" />
        <ChevronDown v-else :size="13" aria-hidden="true" />
        <span>{{ expanded ? '收起更早承接轮次' : `展开更早 ${hiddenCount} 轮承接上下文` }}</span>
      </Button>
    </div>

    <div class="bot-branch-turns">
      <article v-for="(turn, idx) in visibleTurns" :key="turn.roundId + '-' + idx" class="bot-branch-turn">
        <div v-if="turn.prompt" class="bot-branch-user-row">
          <span class="bot-branch-turn-tag">承接 #{{ firstVisibleIndex + idx }}</span>
          <div class="bot-branch-user-bubble">{{ turn.prompt }}</div>
        </div>
        <div v-if="turn.reply" class="bot-branch-reply">
          <div class="bot-branch-reply-head">
            <strong>{{ turn.assistantName }}</strong>
            <span class="muted">只读快照</span>
          </div>
          <div class="bot-branch-reply-body">{{ turn.reply }}</div>
        </div>
      </article>
    </div>

    <div class="bot-branch-divider" role="separator">
      <span>分支起点 · 以下为本话题独立对话</span>
    </div>
  </section>
</template>
