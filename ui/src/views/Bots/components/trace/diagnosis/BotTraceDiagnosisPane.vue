<script lang="ts">
import type { TraceDiagnosisResult } from '@/services/workbench-trace-diagnosis'

const MAX_CACHED_DIAGNOSES = 16
const diagnosisResultCache = new Map<string, TraceDiagnosisResult>()

function rememberDiagnosis(key: string, value: TraceDiagnosisResult) {
  diagnosisResultCache.delete(key)
  diagnosisResultCache.set(key, value)
  if (diagnosisResultCache.size > MAX_CACHED_DIAGNOSES) {
    const oldest = diagnosisResultCache.keys().next().value
    if (oldest !== undefined) diagnosisResultCache.delete(oldest)
  }
}
</script>

<script setup lang="ts">
import { computed, onScopeDispose, provide, shallowRef, watch } from 'vue'
import { ArrowRight, RotateCw } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { consumeOpenUiNdjsonStream } from '@/components/openui/useOpenUiStream'
import { dshReadOnlyView, errorMessage } from '@/services/workbench'
import {
  traceDiagnosisApi,
  traceDiagnosisRequestId,
  type TraceDiagnosisFacts,
  type TraceDiagnosisPlan,
} from '@/services/workbench-trace-diagnosis'
import BotTraceDiagnosisOpenUi, {
  traceDiagnosisHostKey,
  type TraceDiagnosisAction,
} from './BotTraceDiagnosisOpenUi.vue'

const props = defineProps<{
  open: boolean
  conversationId: string
  jobId: string
  liveStepCount: number
  focusedStepTitle?: string
  canFillDraft: boolean
  canSendFixTurn: boolean
  sendingFix: boolean
  fillDraftAction?: (text: string) => Promise<boolean> | boolean
  sendFixTurnAction?: (text: string) => Promise<boolean> | boolean
}>()

const emit = defineEmits<{
  locateStep: [stepId: string]
  inspectStep: []
  fillDraft: [text: string]
  sendFixTurn: [text: string]
}>()

const owner = new AbortController()
const cacheKey = computed(() => `${props.conversationId}:${props.jobId}`)
const api = computed(() => traceDiagnosisApi(props.conversationId, props.jobId))
const facts = shallowRef<TraceDiagnosisFacts>()
const current = shallowRef<TraceDiagnosisResult | undefined>(diagnosisResultCache.get(cacheKey.value))
const preview = shallowRef<TraceDiagnosisPlan>()
const question = shallowRef('定位本轮失败、拦截或耗时异常的根因步骤')
const loading = shallowRef(false)
const busy = shallowRef(false)
const correcting = shallowRef(false)
const error = shallowRef('')
const notice = shallowRef('')
const crashedResultId = shallowRef('')
const locatedInDiagnosis = shallowRef(false)
let runCtrl: AbortController | undefined

const canFill = computed(() => props.canFillDraft && !dshReadOnlyView.value && Boolean(facts.value?.canTriggerLocalFix))
const canSend = computed(() => props.canSendFixTurn && !dshReadOnlyView.value && Boolean(facts.value?.canTriggerLocalFix))
const traceUpdated = computed(() =>
  Boolean(current.value && props.liveStepCount > current.value.stepCount),
)
const established = computed(() =>
  current.value && current.value.id !== crashedResultId.value ? current.value : undefined,
)

provide(traceDiagnosisHostKey, {
  facts,
  canFillDraft: canFill,
  canSendFixTurn: canSend,
  sendingFix: computed(() => props.sendingFix),
})

async function refreshFacts() {
  if (owner.signal.aborted) return
  loading.value = true
  error.value = ''
  try {
    const next = await api.value.facts(owner.signal)
    if (!owner.signal.aborted) facts.value = next
  } catch (cause) {
    if (!owner.signal.aborted) error.value = errorMessage(cause)
  } finally {
    loading.value = false
  }
}

async function runDiagnosis() {
  if (busy.value || !question.value.trim() || owner.signal.aborted) return
  await refreshFacts()
  const shown = facts.value
  if (!shown?.generation) return
  runCtrl?.abort()
  const ctrl = new AbortController()
  runCtrl = ctrl
  const signal = AbortSignal.any([owner.signal, ctrl.signal])
  const id = traceDiagnosisRequestId()
  busy.value = true
  correcting.value = false
  error.value = ''
  notice.value = ''
  preview.value = undefined
  try {
    await api.value.submit(
      {
        id,
        basisKey: shown.basisKey,
        question: question.value.trim(),
        previous: established.value?.basisKey === shown.basisKey ? established.value.id : undefined,
      },
      signal,
    )
    let terminalResult: TraceDiagnosisResult | undefined
    let terminalMessage: string | undefined
    const sawTerminal = await consumeOpenUiNdjsonStream<TraceDiagnosisPlan, TraceDiagnosisResult>(
      api.value.streamUrl(id),
      signal,
      frame => {
        if (signal.aborted) return
        if (frame.type === 'preview') {
          correcting.value = false
          preview.value = frame.plan
        } else if (frame.type === 'correcting') {
          correcting.value = true
          preview.value = undefined
        } else if (frame.type === 'complete' && frame.result) {
          terminalResult = frame.result
        } else if (frame.type === 'failed') {
          terminalMessage = frame.message || '本次智能诊断未完成。'
        }
      },
    )
    if (signal.aborted) return
    if (!sawTerminal) {
      const checked = await api.value.run(id, signal)
      if (checked.state === 'complete') terminalResult = checked.result
      else if (checked.state === 'failed') terminalMessage = checked.message
    }
    if (terminalResult) {
      current.value = terminalResult
      rememberDiagnosis(cacheKey.value, terminalResult)
    } else if (terminalMessage) {
      error.value = terminalMessage
      notice.value = established.value
        ? '本次追问未完成，已保留上次诊断结果。'
        : '智能诊断未完成，请直接查看左侧瀑布与当前步骤。'
    }
  } catch (cause) {
    if (!signal.aborted) {
      error.value = errorMessage(cause)
    }
  } finally {
    busy.value = false
    correcting.value = false
    preview.value = undefined
  }
}

function handleRenderFailure() {
  if (current.value?.id) crashedResultId.value = current.value.id
  error.value = '诊断视图渲染异常，已安全回退至原始追踪视图。'
}

async function handleAction(action: TraceDiagnosisAction) {
  if (action.kind === 'locate_step') {
    locatedInDiagnosis.value = true
    emit('locateStep', action.stepId)
  } else if (action.kind === 'fill_draft') {
    if (props.fillDraftAction) {
      const ok = await props.fillDraftAction(action.text)
      notice.value = ok ? '已填入会话草稿，核对后手动发送。' : '当前轮次不可写入草稿，请复制建议后手动使用。'
    } else {
      emit('fillDraft', action.text)
      notice.value = '已填入会话草稿，核对后手动发送。'
    }
  } else if (action.kind === 'send_fix_turn') {
    if (props.sendFixTurnAction) {
      const ok = await props.sendFixTurnAction(action.text)
      notice.value = ok ? '已发起排障修复轮次。' : '当前状态暂不可直接发起修复轮次。'
    } else {
      emit('sendFixTurn', action.text)
      notice.value = '已发起排障修复轮次。'
    }
  } else if (action.kind === 'copy_summary') {
    try {
      await navigator.clipboard.writeText(action.text)
      notice.value = '已复制建议。'
    } catch {
      notice.value = '复制失败，请手动选中复制。'
    }
  }
}

watch(() => [props.conversationId, props.jobId], () => {
  current.value = diagnosisResultCache.get(cacheKey.value)
  preview.value = undefined
  facts.value = undefined
  locatedInDiagnosis.value = false
  notice.value = ''
  if (props.open) void refreshFacts()
})
watch(() => props.open, (isOpen) => {
  if (isOpen && !facts.value) void refreshFacts()
}, { immediate: true })
onScopeDispose(() => {
  owner.abort()
  runCtrl?.abort()
})
</script>

<template>
  <div class="bt-diagnosis-pane space-y-2.5 text-xs" aria-label="智能排障诊断">
    <form v-if="facts?.generation" class="flex items-center gap-1.5" @submit.prevent="runDiagnosis">
      <input
        v-model="question"
        type="text"
        maxlength="600"
        required
        class="h-7 min-w-0 flex-1 rounded-md border border-input bg-background px-2 text-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        placeholder="输入排障问题，如：为什么工具报错或上下文被压缩？"
      />
      <Button type="submit" size="xs" class="h-7 min-h-7 px-2.5 text-xs shrink-0" :disabled="busy || !question.trim()">
        {{ busy ? (correcting ? '自纠错…' : '诊断中…') : traceUpdated ? '重诊' : established ? '追问' : '诊断' }}
      </Button>
      <Button
        type="button"
        size="icon-xs"
        variant="ghost"
        class="h-7 w-7 min-h-7 shrink-0"
        :disabled="loading"
        title="刷新追踪快照"
        aria-label="刷新追踪快照"
        @click="refreshFacts"
      >
        <RotateCw :size="13" :class="loading ? 'animate-spin' : ''" aria-hidden="true" />
      </Button>
    </form>

    <div
      v-if="locatedInDiagnosis && focusedStepTitle"
      class="flex items-center justify-between gap-2 rounded border border-border/80 bg-muted/40 px-2 py-1 text-[11px]"
    >
      <span class="truncate text-muted-foreground">已定位：<strong class="text-foreground font-medium">{{ focusedStepTitle }}</strong></span>
      <button
        type="button"
        class="inline-flex shrink-0 items-center gap-0.5 font-medium text-primary hover:underline"
        @click="emit('inspectStep')"
      >
        查看步骤详情
        <ArrowRight :size="11" aria-hidden="true" />
      </button>
    </div>

    <p v-if="facts?.problem" role="status" class="text-[11px] text-muted-foreground">{{ facts.problem }}</p>
    <p v-if="traceUpdated" role="status" class="text-[11px] text-amber-700">
      新步骤已到达，点击「重诊」基于最新快照刷新。
    </p>
    <p v-if="error || notice" role="status" class="text-[11px]" :class="error ? 'text-destructive' : 'text-muted-foreground'">
      {{ error || notice }}
    </p>

    <div v-if="busy && preview?.openui" class="space-y-1.5" aria-live="polite">
      <p class="text-[11px] text-muted-foreground">正在流式核验步骤锚点…</p>
      <BotTraceDiagnosisOpenUi :program="preview.openui" :streaming="true" @failure="() => {}" @action="handleAction" />
    </div>

    <div v-else-if="busy" class="space-y-2" aria-live="polite">
      <div class="rounded-lg border border-border/75 bg-muted/25 px-3 py-2.5 space-y-2">
        <div class="flex items-center gap-2 text-[11px] text-muted-foreground">
          <span class="size-1.5 rounded-full bg-primary animate-pulse" aria-hidden="true" />
          <span>{{ correcting ? '正在自纠错并校验步骤锚点…' : '正在流式分析追踪链路与根因步骤…' }}</span>
        </div>
        <div class="space-y-1.5 animate-pulse">
          <div class="h-2.5 w-3/4 rounded bg-muted" />
          <div class="h-2.5 w-5/6 rounded bg-muted/80" />
          <div class="h-2.5 w-1/2 rounded bg-muted/70" />
        </div>
      </div>
      <div v-if="established" class="opacity-55 pointer-events-none transition-opacity">
        <BotTraceDiagnosisOpenUi
          :program="established.plan.openui"
          :streaming="false"
          @failure="handleRenderFailure"
          @action="handleAction"
        />
      </div>
    </div>

    <BotTraceDiagnosisOpenUi
      v-else-if="established"
      :program="established.plan.openui"
      :streaming="false"
      @failure="handleRenderFailure"
      @action="handleAction"
    />

    <div v-else-if="loading && !facts" class="rounded-lg border border-border/60 bg-muted/20 px-3 py-2.5 space-y-1.5 animate-pulse" aria-live="polite">
      <div class="h-2.5 w-2/3 rounded bg-muted" />
      <div class="h-2.5 w-1/2 rounded bg-muted/80" />
    </div>

    <div v-else-if="facts && !busy" class="rounded border border-dashed border-border/80 px-2.5 py-2 text-[11px] text-muted-foreground space-y-1">
      <p class="tabular-nums">
        宿主 {{ facts.host }} · {{ facts.stepCount }} 步 · 失败 {{ facts.errorCount }} · 拦截 {{ facts.policyBlockCount }}{{ facts.hostCompacted ? ' · 宿主已压缩' : '' }}
      </p>
      <p>点击「诊断」生成步骤锚点归因与修复建议。</p>
    </div>
  </div>
</template>
