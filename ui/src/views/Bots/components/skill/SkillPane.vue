<script setup lang="ts">
import { computed, defineAsyncComponent, ref, watch } from 'vue'
import { ArrowLeft } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { loadBotCanvasPane } from '@/features/assistant-conversation'
import type { BotCanvasSnapshot, BotStructuredInputCard as Card } from '@/services/workbench-bots'
import { skillAnswerSchema, type SkillValues } from '@yss/protocol/bot-skill-interaction'
import SkillAnalysis from './SkillAnalysis.vue'
import SkillPreview from './SkillPreview.vue'
const Canvas = defineAsyncComponent(loadBotCanvasPane)
const props = defineProps<{
  card: Card; cards: Card[]; values: SkillValues; tab: 'trial' | 'impact' | 'history'
  assistant: string; assistantId: string; allowFeedback: boolean; fullscreen: boolean
}>()
const emit = defineEmits<{ back: [question?: string]; draft: [text: string]; expand: [] }>()
const active = ref(props.tab)
watch(() => [props.tab,props.card.id], () => { active.value = props.tab })
const pack = computed(() => props.card.interaction!)
const records = computed(() => props.cards.filter(c => c.conversationId === props.card.conversationId &&
  c.matterId === props.card.matterId && c.interaction && c.status === 'answered'))
const testing = computed(() => {
  if (props.card.status !== 'answered') return true
  const saved = skillAnswerSchema.safeParse(props.card.lockedPayload).data?.answers ?? {}
  return Object.keys({ ...saved, ...props.values }).some(key => saved[key] !== props.values[key])
})
const previous = computed(() => records.value.filter(c => c.interaction?.key === pack.value.key &&
  c.interaction.purpose === pack.value.purpose && c.createdAt < props.card.createdAt &&
  (c.revision ?? 0) < (props.card.revision ?? 0)).at(-1)?.interaction)
const openedTrial = ref(active.value === 'trial')
watch(active, next => { if (next === 'trial') openedTrial.value = true })
const snapshots = computed<BotCanvasSnapshot[]>(() => {
  const html = pack.value.prototypeHtml
  if (!html) return []
  const card = props.card
  return [{
    id: card.id, conversationId: card.conversationId, roundId: card.jobId, roundIndex: 0,
    indexInRound: 0, logicalId: card.id, explicitLogicalId: true, title: card.title,
    version: card.revision ?? 1, summary: card.reason, status: 'ready', reason: null,
    assistantId: props.assistantId, assistantName: props.assistant, createdAt: card.createdAt,
    html, previewSnippet: null, byteSize: new TextEncoder().encode(html).length, blockedExternalCount: 0,
    blockedExternalReasons: [], inheritedFromBranch: false, sourceConversationId: null,
  }]
})
watch(active, tab => { if (tab !== 'trial' && props.fullscreen) emit('expand') })
</script>

<template>
  <aside class="flex h-full min-h-0 flex-col gap-3 bg-background/80 p-3 text-sm [overflow-wrap:anywhere]" aria-label="技能分析">
    <header class="flex flex-wrap items-center justify-between gap-1">
      <h3 class="font-semibold">{{ card.title }} · 第 {{ card.revision }} 版</h3>
      <Button size="sm" variant="ghost" @click="emit('back')"><ArrowLeft />返回话题</Button>
    </header>
    <div class="flex flex-wrap gap-1 border-b pb-2">
      <Button size="sm" :variant="active === 'impact' ? 'secondary' : 'ghost'" @click="active = 'impact'">{{ pack.spec ? '规格预览' : '规则影响' }}</Button>
      <Button v-if="pack.prototypeHtml" size="sm" :variant="active === 'trial' ? 'secondary' : 'ghost'" @click="active = 'trial'">试用原型</Button>
      <Button size="sm" :variant="active === 'history' ? 'secondary' : 'ghost'" @click="active = 'history'">决定历史</Button>
    </div>
    <div v-show="active === 'impact'" class="min-h-0 flex-1 space-y-2 overflow-auto">
      <p v-for="item in pack.conflicts" :key="item" class="rounded-md bg-amber-500/10 p-2">待复查 · {{ item }}</p>
      <SkillAnalysis v-if="pack.purpose === 'clarify'" :pack="pack" :values="values" :pending="testing" @locate="id => emit('back',id)" />
      <SkillPreview v-else :pack="pack" :previous="previous" />
    </div>
    <div v-if="openedTrial && snapshots.length" v-show="active === 'trial'" class="flex min-h-0 flex-1 flex-col gap-2">
      <div class="min-h-0 flex-1">
        <Canvas :conversation-id="card.conversationId" :snapshots="snapshots" :active-logical-id="card.id" :active-version="card.revision ?? 1"
          :can-fill-draft="allowFeedback" :fullscreen="fullscreen" :is-channel="card.isChannel"
          @close="active = 'impact'" @toggle-fullscreen="emit('expand')"
          @fill-draft="p => emit('draft','原型 ' + card.id + ' 第 ' + card.revision + ' 版反馈（仅讨论）\\n' + p.text)" />
      </div>
      <details open class="max-h-[34%] overflow-auto"><summary class="cursor-pointer font-medium">交互说明</summary>
        <p class="mt-2 whitespace-pre-wrap text-muted-foreground">{{ pack.guide }}</p>
      </details>
    </div>
    <div v-if="active === 'history'" class="min-h-0 flex-1 overflow-auto">
      <p v-if="!records.length">还没有受理答复。试选不会写入决定历史。</p>
      <article v-for="record in records" :key="record.id" class="space-y-1 border-b py-3">
        <h4 class="font-medium">{{ record.title }} · 第 {{ record.revision }} 版</h4>
        <time class="text-xs text-muted-foreground">{{ new Date(record.updatedAt).toLocaleString() }} · {{ record.revises ? '修订记录' : '原轮回执' }}</time>
        <p class="whitespace-pre-wrap">{{ record.readableSummary }}</p>
        <details v-if="record.interaction?.spec"><summary>回看当时规格</summary><p class="whitespace-pre-wrap">{{ record.interaction.spec }}</p></details>
      </article>
    </div>
  </aside>
</template>
