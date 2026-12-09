<script setup lang="ts">
import { computed, ref, watch, type Component } from 'vue'
import {
  ArrowRight,
  Ban,
  CheckCircle2,
  ChevronDown,
  FileCode2,
  GitBranchPlus,
  LoaderCircle,
  RefreshCw,
  ShieldAlert,
  Square,
  Target,
  Waypoints,
} from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { errorMessage } from '@/services/workbench'
import {
  confirmConversationHandoff,
  discardConversationHandoff,
  generateConversationHandoff,
  stopConversationHandoff,
  type BotHandoffDraft,
  type BotHandoffSections,
} from '@/services/workbench-bots'

const props = defineProps<{
  conversationId: string
  draft: BotHandoffDraft | null
  invalidatedNeedsFresh: boolean
  readOnly?: boolean
}>()

const emit = defineEmits<{
  updated: []
  openedNewConversation: [conversationId: string]
  createFreshConversation: []
}>()

const busy = ref(false)
const collapsed = ref(false)
const error = ref('')
const notice = ref('')
const sections = ref<BotHandoffSections>({
  goalAndStage: '',
  confirmedDecisions: '',
  filesAndState: '',
  excludedAttempts: '',
  pendingConstraints: '',
  nextSteps: '',
})

const fieldDefs: Array<{ key: keyof BotHandoffSections; label: string; icon: Component; hint: string }> = [
  { key: 'goalAndStage', label: '任务目标与当前阶段', icon: Target, hint: '明确交接终点与当前进展' },
  { key: 'confirmedDecisions', label: '已确认的业务决策与口径', icon: CheckCircle2, hint: '新会话须直接沿用的共识' },
  { key: 'filesAndState', label: '涉及文件路径与当前状态', icon: FileCode2, hint: '关键文件、分支与修改现状' },
  { key: 'excludedAttempts', label: '已尝试并排除的方案及原因', icon: Ban, hint: '避免新会话重复踩坑' },
  { key: 'pendingConstraints', label: '必须保留的未决约束与红线', icon: ShieldAlert, hint: '合规、安全与架构边界' },
  { key: 'nextSteps', label: '推荐的下一步动作', icon: Waypoints, hint: '干净新会话首轮即可执行' },
]

watch(() => props.draft, (next) => {
  if (next?.sections) {
    sections.value = { ...next.sections }
  }
}, { immediate: true, deep: true })

const isDrafting = computed(() => props.draft?.status === 'handoffDrafting')
const isReady = computed(() => props.draft?.status === 'handoffReady')
const isStaleRegular = computed(() => props.draft?.status === 'handoffStaleRegular')
const isStaleBlocked = computed(() => props.draft?.status === 'handoffStaleBlocked' || props.invalidatedNeedsFresh)

const statusMeta = computed(() => {
  if (isStaleBlocked.value) return { label: '已受类别 B 封闭', tone: 'danger' as const }
  if (isStaleRegular.value) return { label: '已有新轮次 · 需重生成', tone: 'warn' as const }
  if (isDrafting.value) return { label: '只读提取中', tone: 'brand' as const }
  return { label: '草稿就绪 · 可人工微调', tone: 'success' as const }
})

const surfaceTone = computed(() => {
  if (isStaleBlocked.value) return 'danger'
  if (isStaleRegular.value) return 'warn'
  return 'brand'
})

async function handleRegenerate() {
  if (busy.value || props.readOnly || isStaleBlocked.value) return
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    await generateConversationHandoff(props.conversationId)
    notice.value = '已重新生成结构化 6 栏交接摘要。'
    emit('updated')
  } catch (err) {
    error.value = errorMessage(err)
  } finally {
    busy.value = false
  }
}

async function handleConfirm() {
  if (!props.draft || busy.value || props.readOnly || !isReady.value) return
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    const res = await confirmConversationHandoff(props.draft.id, {
      expectedRevision: props.draft.revision,
      sections: sections.value,
    })
    emit('openedNewConversation', res.conversation.id)
  } catch (err) {
    error.value = errorMessage(err)
  } finally {
    busy.value = false
  }
}

async function handleDiscard() {
  if (!props.draft || busy.value || props.readOnly) return
  busy.value = true
  error.value = ''
  try {
    await discardConversationHandoff(props.draft.id)
    emit('updated')
  } catch (err) {
    error.value = errorMessage(err)
  } finally {
    busy.value = false
  }
}

async function handleStop() {
  if (!props.draft || busy.value) return
  busy.value = true
  error.value = ''
  try {
    const res = await stopConversationHandoff(props.draft.id)
    notice.value = res.stalledNotice || '已停止交接摘要生成，无损返回原会话。'
    emit('updated')
  } catch (err) {
    error.value = errorMessage(err)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <Transition name="bot-panel-reveal" appear>
    <section
      v-if="draft && draft.status !== 'discarded' && draft.status !== 'confirmed'"
      class="bot-ui-surface mx-4 mt-2.5 p-3.5 text-xs space-y-3"
      :data-tone="surfaceTone"
      data-glass-surface
      data-a2ui-surface="handoff"
      aria-label="结构化交接摘要草稿"
    >
      <header class="bot-ui-surface-header">
        <div class="flex flex-wrap items-center gap-2 min-w-0">
          <span class="bot-ui-icon-badge" :data-tone="statusMeta.tone">
            <GitBranchPlus :size="14" aria-hidden="true" />
          </span>
          <div class="min-w-0">
            <div class="flex flex-wrap items-center gap-2">
              <strong class="text-[13px] font-semibold tracking-tight text-foreground">结构化交接摘要</strong>
              <span class="bot-ui-pill" :data-tone="statusMeta.tone">
                <span class="bot-ui-dot" aria-hidden="true" />
                {{ statusMeta.label }}
              </span>
              <span v-if="draft.hostUsed" class="bot-ui-pill" data-tone="neutral">
                只读分析宿主 · {{ draft.hostUsed.toUpperCase() }}
              </span>
            </div>
          </div>
        </div>
        <Button
          v-if="isReady"
          type="button"
          size="sm"
          variant="ghost"
          class="h-7 min-h-7 px-2 text-xs text-muted-foreground"
          :aria-expanded="!collapsed"
          @click="collapsed = !collapsed"
        >
          <span>{{ collapsed ? '展开 6 栏内容' : '收起' }}</span>
          <ChevronDown
            :size="14"
            aria-hidden="true"
            class="transition-transform duration-200"
            :class="collapsed ? '-rotate-90' : ''"
          />
        </Button>
      </header>

      <Transition name="bot-panel-reveal">
        <p v-if="error" class="rounded-lg border border-destructive/25 bg-destructive/10 px-3 py-2 text-destructive" role="alert">{{ error }}</p>
        <p v-else-if="notice" class="rounded-lg border border-primary/20 bg-primary/5 px-3 py-2 text-foreground" role="status">{{ notice }}</p>
      </Transition>

      <div v-if="isDrafting" class="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-primary/20 bg-white/80 px-3 py-2.5">
        <span class="inline-flex items-center gap-2 text-foreground">
          <LoaderCircle :size="14" class="animate-spin text-primary" aria-hidden="true" />
          <span>正在以零工具只读模式提取 6 栏结构化交接摘要…</span>
        </span>
        <Button type="button" size="sm" variant="destructive" :disabled="busy" @click="handleStop">
          <Square :size="12" aria-hidden="true" /><span>停止生成</span>
        </Button>
      </div>

      <div v-else-if="isStaleBlocked" class="rounded-xl border border-destructive/30 bg-white/80 p-3 text-destructive space-y-2">
        <div class="flex items-center gap-1.5 font-medium">
          <ShieldAlert :size="14" aria-hidden="true" />
          <span>原会话已触发类别 B 敏感失效，严禁沿用或基于旧会话重新生成交接摘要。</span>
        </div>
        <p class="text-destructive/85">{{ draft.staleReason || '请直接新建干净会话继续工作。' }}</p>
        <div v-if="!readOnly" class="flex flex-wrap gap-2 pt-0.5">
          <Button type="button" size="sm" @click="emit('createFreshConversation')">新建干净会话</Button>
          <Button type="button" size="sm" variant="ghost" :disabled="busy" @click="handleDiscard">关闭草稿</Button>
        </div>
      </div>

      <div v-else-if="isStaleRegular" class="rounded-xl border border-amber-500/30 bg-white/80 p-3 text-amber-900 space-y-2">
        <p>{{ draft.staleReason || '源会话新增了问答轮次，当前交接摘要已过期，请重新生成后再确认开启新会话。' }}</p>
        <div v-if="!readOnly" class="flex flex-wrap gap-2 pt-0.5">
          <Button type="button" size="sm" variant="outline" :disabled="busy" @click="handleRegenerate">
            <RefreshCw :size="12" aria-hidden="true" /><span>重新生成交接摘要</span>
          </Button>
          <Button type="button" size="sm" variant="ghost" :disabled="busy" @click="handleDiscard">放弃留在原会话</Button>
        </div>
      </div>

      <Transition name="bot-panel-reveal">
        <div v-if="isReady && !collapsed" class="space-y-3">
          <div class="grid gap-2.5 sm:grid-cols-2">
            <div v-for="(field, idx) in fieldDefs" :key="field.key" class="bot-handoff-field">
              <Label :for="`handoff-${draft.id}-${field.key}`" class="flex items-center justify-between gap-2 text-[11.5px] font-semibold text-foreground/90">
                <span class="inline-flex items-center gap-1.5 min-w-0">
                  <component :is="field.icon" :size="13" class="shrink-0 text-[#3e6ae1]" aria-hidden="true" />
                  <span class="truncate">{{ idx + 1 }}. {{ field.label }}</span>
                </span>
              </Label>
              <Textarea
                :id="`handoff-${draft.id}-${field.key}`"
                v-model="sections[field.key]"
                :rows="2"
                :placeholder="field.hint"
                :disabled="busy || readOnly"
              />
            </div>
          </div>

          <footer v-if="!readOnly" class="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2.5">
            <span class="text-[11px] text-muted-foreground">确认后将开启干净新会话并自动附带上述 6 栏结构化交接上下文。</span>
            <div class="flex flex-wrap items-center gap-2">
              <Button type="button" size="sm" variant="ghost" :disabled="busy" @click="handleDiscard">放弃留在原会话</Button>
              <Button
                type="button"
                size="sm"
                class="bg-[#3e6ae1] text-white hover:bg-[#345cc9]"
                :disabled="busy"
                @click="handleConfirm"
              >
                <ArrowRight :size="13" aria-hidden="true" />
                <span>确认并开启干净新会话</span>
              </Button>
            </div>
          </footer>
        </div>
      </Transition>
    </section>
  </Transition>
</template>
