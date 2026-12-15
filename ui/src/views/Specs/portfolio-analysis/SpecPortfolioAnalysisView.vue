<script setup lang="ts">
import { computed, nextTick, onMounted, onScopeDispose, provide, ref, shallowRef, watch } from 'vue'
import { useRouter } from 'vue-router'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import SingleSelect, { type SingleSelectOption } from '@/components/SingleSelect.vue'
import { consumeOpenUiNdjsonStream } from '@/components/openui/useOpenUiStream'
import { dateLabel, errorMessage } from '@/services/workbench'
import {
  portfolioAnalysisApi,
  portfolioRequestId,
  type PortfolioFacts,
  type PortfolioPlan,
  type PortfolioResult,
} from '@/services/workbench-portfolio-analysis'
import SpecPortfolioOpenUi, { portfolioHostKey, type PortfolioViewAction } from './SpecPortfolioOpenUi.vue'

const props = defineProps<{
  projects: Array<{ id: string; name: string }>
  initialProjectId?: string
  initialQuestion?: string
}>()

const emit = defineEmits<{
  switchToClauses: []
}>()

const router = useRouter()
const api = portfolioAnalysisApi()
const owner = new AbortController()

const projectId = shallowRef(props.initialProjectId ?? '')
const sourceFilter = shallowRef<'all' | 'local' | 'team'>('all')
const includeInactive = shallowRef(false)
const question = shallowRef(props.initialQuestion ?? '')
watch(
  () => props.initialProjectId,
  (val) => {
    const next = val ?? ''
    if (next !== projectId.value) projectId.value = next
  },
)
const questionField = ref<InstanceType<typeof Input>>()

const projectSelectOptions = computed<SingleSelectOption[]>(() => [
  { value: '', label: '全部工程' },
  ...props.projects.map(p => ({ value: p.id, label: p.name })),
])

const sourceSelectOptions: SingleSelectOption[] = [
  { value: 'all', label: '全部来源' },
  { value: 'local', label: '仅本机' },
  { value: 'team', label: '仅纯团队' },
]

function updateSourceFilter(value: string) {
  sourceFilter.value = value === 'local' || value === 'team' ? value : 'all'
}

const facts = shallowRef<PortfolioFacts>()
const current = shallowRef<PortfolioResult>()
const preview = shallowRef<PortfolioPlan>()
const loading = shallowRef(false)
const busy = shallowRef(false)
const correcting = shallowRef(false)
const error = shallowRef('')
const runError = shallowRef('')
const notice = shallowRef('')
const crashedResultId = shallowRef('')
const historyOpen = shallowRef(false)
const recent = shallowRef<PortfolioResult[]>([])
let activeController: AbortController | undefined

const basisUpdated = computed(() => !!(current.value && facts.value && current.value.basisKey !== facts.value.basisKey))
const established = computed(() =>
  current.value &&
  facts.value &&
  current.value.basisKey === facts.value.basisKey &&
  current.value.id !== crashedResultId.value
    ? current.value
    : undefined,
)
const allowSuggestions = computed(() => !busy.value && !basisUpdated.value && !current.value?.hidden)

provide(portfolioHostKey, { facts, allowSuggestions })

async function refresh() {
  if (owner.signal.aborted) return
  loading.value = true
  error.value = ''
  try {
    const next = await api.facts(
      {
        projectId: projectId.value || undefined,
        sourceFilter: sourceFilter.value,
        includeInactive: includeInactive.value,
      },
      owner.signal,
    )
    if (!owner.signal.aborted) {
      facts.value = next
    }
  } catch (cause) {
    if (!owner.signal.aborted) error.value = errorMessage(cause)
  } finally {
    loading.value = false
  }
}

async function loadHistory() {
  if (owner.signal.aborted) return
  try {
    const res = await api.history(owner.signal)
    if (!owner.signal.aborted) recent.value = res.items
  } catch { /* ignore */ }
}

async function submit() {
  const shown = facts.value
  if (busy.value || !shown?.generation || !question.value.trim() || owner.signal.aborted) return
  activeController?.abort()
  const ctrl = new AbortController()
  activeController = ctrl
  const signal = AbortSignal.any([owner.signal, ctrl.signal])
  const id = portfolioRequestId()
  busy.value = true
  correcting.value = false
  runError.value = ''
  notice.value = ''
  preview.value = undefined
  try {
    await api.submit(
      {
        id,
        basisKey: shown.basisKey,
        question: question.value.trim(),
        projectId: projectId.value || undefined,
        sourceFilter: sourceFilter.value,
        includeInactive: includeInactive.value,
        previous: established.value?.id,
      },
      signal,
    )
    let terminalResult: PortfolioResult | undefined
    let terminalMessage: string | undefined
    const sawTerminal = await consumeOpenUiNdjsonStream<PortfolioPlan, PortfolioResult>(
      api.streamUrl(id),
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
          terminalMessage = frame.message || '跨 Spec 态势问答未完成。'
        }
      },
    )
    if (signal.aborted) return
    if (!sawTerminal) {
      const checked = await api.run(id, signal)
      if (checked.state === 'complete') terminalResult = checked.result
      else if (checked.state === 'failed') terminalMessage = checked.message
    }
    if (terminalResult) {
      current.value = terminalResult
      preview.value = undefined
      if (historyOpen.value) void loadHistory()
    } else if (terminalMessage) {
      runError.value = terminalMessage
      if (established.value) {
        notice.value = '本次追问未完成，已保留当前态势视图。可重试或切换固定统计视图。'
      } else {
        notice.value = '本次态势问答未完成，可重试或切换至固定「FR / AC 索引与统计」视图。'
      }
    }
  } catch (cause) {
    if (!signal.aborted) {
      runError.value = errorMessage(cause)
      if (established.value) {
        notice.value = '本次追问未完成，已保留当前态势视图。'
      }
    }
  } finally {
    busy.value = false
    correcting.value = false
    preview.value = undefined
  }
}

function handleRenderFailure() {
  if (current.value?.id) crashedResultId.value = current.value.id
  notice.value = '生成视图渲染异常，已切换至固定「FR / AC 索引与统计」视图。'
  emit('switchToClauses')
}

function handleAction(action: PortfolioViewAction) {
  if (action.kind === 'open_fixed_clauses') {
    emit('switchToClauses')
    return
  }
  if (action.kind === 'filter_project') {
    projectId.value = action.projectId
    return
  }
  if (action.kind === 'suggestion') {
    question.value = action.text
    notice.value = '已将追问建议填入输入框，请核对后手动提交。'
    void nextTick(() => {
      const el = questionField.value?.$el as HTMLInputElement | undefined
      el?.focus({ preventScroll: true })
    })
    return
  }
  const basePath = action.source === 'team' ? '/specs/team/' : '/specs/'
  const path = basePath + encodeURIComponent(action.specId)
  if (action.kind === 'open_spec') {
    void router.push({ path })
  } else if (action.kind === 'open_spec_clauses') {
    void router.push({ path, query: { tab: 'clauses', ...(action.clauseId ? { clause: action.clauseId } : {}) } })
  } else if (action.kind === 'open_spec_analysis') {
    void router.push({ path, query: { tab: 'analysis' } })
  }
}

watch([projectId, sourceFilter, includeInactive], () => { void refresh() })
watch(historyOpen, open => { if (open) void loadHistory() })
onMounted(() => { void refresh() })
onScopeDispose(() => {
  owner.abort()
  activeController?.abort()
})

defineExpose({ refresh })
</script>

<template>
  <section class="space-y-2.5" aria-label="跨 Spec 研发态势问答台">
    <Card class="p-3 space-y-2 shadow-none" data-glass-surface>
      <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div class="flex flex-wrap items-center gap-2">
          <strong class="text-sm font-semibold text-foreground">态势问答</strong>
          <SingleSelect
            v-model="projectId"
            :options="projectSelectOptions"
            size="sm"
            aria-label="筛选工程"
            class="h-7 min-w-[116px] text-xs"
          />
          <SingleSelect
            :model-value="sourceFilter"
            :options="sourceSelectOptions"
            size="sm"
            aria-label="筛选来源"
            class="h-7 min-w-[100px] text-xs"
            @update:model-value="updateSourceFilter"
          />
          <label class="inline-flex items-center gap-1.5 text-muted-foreground select-none cursor-pointer">
            <Checkbox :model-value="includeInactive" @update:model-value="includeInactive = $event === true" />
            <span>含非活跃</span>
          </label>
          <span v-if="facts" class="text-muted-foreground tabular-nums">
            可见 {{ facts.totalVisibleSpecs }} 份{{ facts.truncated ? `（聚焦前 ${facts.analyzedSpecsCount}）` : '' }}
          </span>
        </div>
        <div class="flex items-center gap-1">
          <Button size="sm" variant="ghost" class="h-7 px-2 text-xs" type="button" @click="historyOpen = !historyOpen">
            {{ historyOpen ? '返回问答' : '历史' }}
          </Button>
          <Button size="sm" variant="ghost" class="h-7 px-2 text-xs" type="button" :disabled="loading" @click="refresh">
            {{ loading ? '刷新中…' : '刷新' }}
          </Button>
          <Button size="sm" variant="ghost" class="h-7 px-2 text-xs" type="button" @click="emit('switchToClauses')">
            固定统计
          </Button>
        </div>
      </div>

      <Alert v-if="error" variant="destructive" role="alert" class="py-1.5 text-xs">{{ error }}</Alert>
      <p v-if="facts?.problem" role="status" class="text-[11px] text-muted-foreground">{{ facts.problem }}</p>
      <p v-if="notice || runError || basisUpdated" role="status" class="text-[11px] text-amber-700">
        {{ notice || runError || '作用域或事实已更新，请重新提问。' }}
      </p>

      <div v-if="historyOpen" class="space-y-1.5 border-t border-border pt-2">
        <p v-if="!recent.length" class="text-xs text-muted-foreground">暂无历史记录。</p>
        <ul v-else class="divide-y divide-border/60 text-xs">
          <li v-for="item in recent" :key="item.id" class="py-1.5 space-y-0.5">
            <div class="flex items-center justify-between gap-2">
              <strong class="font-medium">{{ item.question }}</strong>
              <span class="text-[11px] text-muted-foreground shrink-0">{{ dateLabel(item.createdAt) }}</span>
            </div>
            <p class="text-[11px] text-muted-foreground">{{ item.summaryText }}</p>
            <p v-if="item.hidden" class="text-[11px] text-amber-700">部分工程引用因权限变化已收起。</p>
          </li>
        </ul>
      </div>

      <form v-else-if="facts?.generation" class="space-y-1.5" @submit.prevent="submit">
        <div class="flex items-center gap-1.5">
          <Input
            ref="questionField"
            v-model="question"
            type="text"
            maxlength="600"
            required
            class="h-8 min-w-0 flex-1 text-xs"
            placeholder="提问：哪些活跃 Spec 卡在验收阻塞或存在孤立 FR？"
          />
          <Button type="submit" size="sm" class="h-8 px-3 text-xs shrink-0" :disabled="busy || !question.trim()">
            {{ busy ? (correcting ? '自纠错…' : '编排中…') : established ? '追问' : '开始问答' }}
          </Button>
        </div>
        <div v-if="!busy && !question.trim()" class="flex flex-wrap items-center gap-1.5 text-[11px]">
          <span class="text-muted-foreground">快捷提问：</span>
          <button
            type="button"
            class="rounded border border-border/80 bg-muted/30 px-2 py-0.5 text-foreground hover:bg-accent transition-colors"
            @click="question = '哪些活跃 Spec 存在验收阻塞或孤立 FR？'"
          >
            验收阻塞与孤立 FR
          </button>
          <button
            type="button"
            class="rounded border border-border/80 bg-muted/30 px-2 py-0.5 text-foreground hover:bg-accent transition-colors"
            @click="question = '哪些 Spec 正文改稿后存在条文漂移或未决 OQ 阻塞？'"
          >
            条文漂移与未决 OQ
          </button>
        </div>
      </form>
    </Card>

    <div v-if="busy && preview?.openui" class="space-y-1.5" aria-live="polite">
      <p class="text-[11px] text-muted-foreground">正在流式核验跨 Spec 态势视图…</p>
      <SpecPortfolioOpenUi :program="preview.openui" :streaming="true" @failure="() => {}" @action="handleAction" />
    </div>

    <SpecPortfolioOpenUi
      v-if="established"
      :program="established.plan.openui"
      :streaming="false"
      @failure="handleRenderFailure"
      @action="handleAction"
    />

    <Card v-else-if="facts && !busy" class="p-3 space-y-2 shadow-none">
      <div class="flex items-center justify-between text-xs">
        <strong class="font-medium">工程客观概览</strong>
        <span class="text-[11px] text-muted-foreground">{{ dateLabel(facts.readAt) }}</span>
      </div>
      <div v-if="facts.projects.length" class="grid gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
        <div v-for="p in facts.projects" :key="p.id" class="rounded border border-border/70 px-2.5 py-1.5 text-xs space-y-0.5">
          <div class="flex items-center justify-between gap-2">
            <strong class="truncate font-medium">{{ p.name }}</strong>
            <span class="text-[11px] text-muted-foreground tabular-nums shrink-0">{{ p.specCount }} Spec</span>
          </div>
          <p class="text-[11px] text-muted-foreground tabular-nums">
            阻塞 {{ p.blockedSpecCount }} · 孤立FR {{ p.uncoveredFrCount }} · OQ {{ p.oqBlockedCount }} · 漂移 {{ p.driftedSpecCount }}
          </p>
        </div>
      </div>
      <p v-else class="text-xs text-muted-foreground">当前作用域下暂无可见工程与 Spec。</p>
    </Card>
  </section>
</template>
