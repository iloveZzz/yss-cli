<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Archive, ArrowDownToLine, Check, GitMerge, LoaderCircle, Lock, ShieldCheck, Sparkles, Square } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { errorMessage } from '@/services/workbench'
import {
  applyTidyPlan,
  dismissTidyPlan,
  listTidyPlans,
  runTidyAnalysis,
  stopTidyPlan,
  type BotTidyOperation,
  type BotTidyPlanItem,
} from '@/services/workbench-bots'

const props = defineProps<{
  scope: 'personal' | 'project_fact'
  ownerId: string
  projects?: Array<{ id: string; name: string }>
  warning?: boolean
  readOnly?: boolean
}>()

const emit = defineEmits<{
  applied: [notice: string]
}>()

const busy = ref(false)
const plan = ref<BotTidyPlanItem | null>(null)
const selectedOps = ref<string[]>([])
const notice = ref('')
const error = ref('')

const opMeta: Record<BotTidyOperation['kind'], { label: string; tone: 'brand' | 'warn' | 'danger'; icon: typeof GitMerge }> = {
  merge: { label: '合并去重', tone: 'brand', icon: GitMerge },
  demote: { label: '降级为按专题召回', tone: 'warn', icon: ArrowDownToLine },
  retire: { label: '归档退役', tone: 'danger', icon: Archive },
}

const isAnalyzing = computed(() => plan.value?.status === 'analyzing')
const isPending = computed(() => plan.value?.status === 'planPending')

let requestVersion = 0
async function loadLatest() {
  if (!props.ownerId || props.readOnly) return
  try {
    const request = ++requestVersion
    const res = await listTidyPlans(props.scope, props.ownerId)
    if (request !== requestVersion) return
    const latest = res.items.find(p => p.status === 'planPending' || p.status === 'analyzing' || p.status === 'staleConflict')
    plan.value = latest ?? null
    selectedOps.value = latest?.status === 'planPending' ? latest.operations.map(o => o.opId) : []
  } catch {
    // Non-fatal background check
  }
}

async function triggerTidy() {
  if (busy.value || props.readOnly || !props.ownerId) return
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    requestVersion++
    const res = await runTidyAnalysis(props.scope, props.ownerId)
    plan.value = res.plan
    if (res.plan.status === 'planPending') {
      selectedOps.value = res.plan.operations.map(o => o.opId)
      notice.value = `已生成 ${res.plan.operations.length} 项精简提案（已豁免锁定条目 ${res.plan.exemptLockedCount} 条），请逐项勾选后应用。`
    } else if (res.plan.status === 'failed') {
      selectedOps.value = []
      error.value = res.plan.failureReason || '记忆体检失败。'
    } else if (res.plan.status === 'noOp') {
      selectedOps.value = []
      notice.value = res.plan.failureReason || '当前记忆条目状态良好，无需精简。'
    }
  } catch (err) {
    error.value = errorMessage(err)
  } finally {
    busy.value = false
  }
}

function toggleOp(opId: string, checked: boolean) {
  if (checked) {
    if (!selectedOps.value.includes(opId)) selectedOps.value = [...selectedOps.value, opId]
  } else {
    selectedOps.value = selectedOps.value.filter(id => id !== opId)
  }
}

async function handleApply() {
  if (!plan.value || busy.value || !selectedOps.value.length) return
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    const res = await applyTidyPlan(plan.value.id, selectedOps.value)
    plan.value = res.plan
    selectedOps.value = []
    notice.value = '已整批应用所选整理操作（支持单次 LIFO Undo 完整回滚并同步撤销 30 天抑重指纹）。'
    emit('applied', notice.value)
  } catch (err) {
    error.value = errorMessage(err)
    await loadLatest()
  } finally {
    busy.value = false
  }
}

async function handleDismiss() {
  if (!plan.value || busy.value) return
  busy.value = true
  error.value = ''
  try {
    await dismissTidyPlan(plan.value.id)
    plan.value = null
    selectedOps.value = []
    notice.value = '已忽略本次体检提案。'
  } catch (err) {
    error.value = errorMessage(err)
  } finally {
    busy.value = false
  }
}

async function handleStop() {
  if (!plan.value || busy.value) return
  busy.value = true
  error.value = ''
  try {
    const res = await stopTidyPlan(plan.value.id)
    plan.value = res.plan
    notice.value = res.stalledNotice || '已停止本次记忆体检。'
  } catch (err) {
    error.value = errorMessage(err)
  } finally {
    busy.value = false
  }
}

watch(() => [props.scope, props.ownerId], () => {
  notice.value = ''
  error.value = ''
  void loadLatest()
}, { immediate: true })
</script>

<template>
  <div v-if="!readOnly" class="space-y-2.5">
    <div class="flex flex-wrap items-center gap-2">
      <Button
        type="button"
        size="sm"
        :variant="warning ? 'default' : 'outline'"
        :class="warning ? 'bg-[#3e6ae1] text-white hover:bg-[#345cc9]' : ''"
        :disabled="busy || isAnalyzing"
        @click="triggerTidy"
      >
        <LoaderCircle v-if="isAnalyzing" :size="13" class="animate-spin" aria-hidden="true" />
        <Sparkles v-else :size="13" aria-hidden="true" />
        <span>{{ isAnalyzing ? '正在体检分析…' : '记忆体检 · 调用模型' }}</span>
      </Button>
      <Button v-if="isAnalyzing && plan" type="button" size="sm" variant="destructive" :disabled="busy" @click="handleStop">
        <Square :size="12" aria-hidden="true" />
        <span>停止体检</span>
      </Button>
    </div>

    <Transition name="bot-panel-reveal">
      <p v-if="plan?.analysis" class="break-words text-xs text-muted-foreground">
        {{ plan.analysis.host }} · {{ plan.analysis.provider }} / {{ plan.analysis.model }} · {{ plan.scopeCount }} 组 · 豁免锁定 {{ plan.exemptLockedCount }} 条
      </p>
    </Transition>
    <Transition name="bot-panel-reveal">
      <p v-if="error" class="rounded-lg border border-destructive/25 bg-destructive/10 px-3 py-2 text-xs text-destructive" role="alert">{{ error }}</p>
      <p v-else-if="notice" class="rounded-lg border border-primary/20 bg-primary/5 px-3 py-2 text-xs text-foreground" role="status">{{ notice }}</p>
    </Transition>

    <Transition name="bot-panel-reveal" appear>
      <div
        v-if="plan && (isPending || plan.status === 'staleConflict' || plan.status === 'noOp')"
        class="bot-ui-surface p-3.5 text-xs space-y-3"
        data-tone="brand"
        data-glass-surface
        data-a2ui-surface="memory-tidy"
        aria-label="记忆体检整理提案"
      >
        <header class="bot-ui-surface-header">
          <div class="bot-ui-surface-title">
            <span class="bot-ui-icon-badge" data-tone="brand">
              <Sparkles :size="14" aria-hidden="true" />
            </span>
            <span>记忆体检提案（rev {{ plan.baseRevision }}）</span>
          </div>
          <div class="flex flex-wrap items-center gap-1.5">
            <span class="bot-ui-pill" data-tone="brand">
              <Lock :size="11" aria-hidden="true" />
              已豁免锁定 {{ plan.exemptLockedCount }} 条
            </span>
            <span class="bot-ui-pill" data-tone="neutral">
              未锁定 {{ plan.unlockedActiveCount }} 条 · 本次最多净减 {{ plan.maxReductionAllowed }} 条
            </span>
          </div>
        </header>

        <p v-if="plan.scopeCount !== undefined" class="text-muted-foreground">
          {{ plan.scopeCount }} 个范围分别整理 · {{ plan.chunkCount ?? 0 }} 批
          <span v-if="plan.blockedSecretCount"> · 已拦截 {{ plan.blockedSecretCount }} 条敏感内容</span>
        </p>
        <p v-if="plan.highRatioNotice" class="rounded-lg border border-amber-500/30 bg-amber-50/90 px-3 py-2 text-amber-900">
          {{ plan.highRatioNotice }}
        </p>
        <p v-if="plan.status === 'staleConflict'" class="rounded-lg border border-destructive/25 bg-destructive/10 px-3 py-2 text-destructive">
          数据已更新导致基线版本过期，请点击「记忆体检」重新分析。
        </p>
        <p v-else-if="plan.status === 'noOp'" class="text-muted-foreground">
          {{ plan.failureReason || '当前记忆条目状态良好，无需精简。' }}
        </p>

        <TransitionGroup v-if="isPending && plan.operations.length" name="bot-list-flow" tag="ul" class="space-y-2">
          <li v-for="op in plan.operations" :key="op.opId" class="bot-ui-row p-3">
            <label class="flex items-start gap-2.5 cursor-pointer">
              <Checkbox
                class="mt-0.5"
                :model-value="selectedOps.includes(op.opId)"
                :disabled="busy"
                @update:model-value="toggleOp(op.opId, $event === true)"
              />
              <div class="min-w-0 flex-1 space-y-2">
                <div class="flex flex-wrap items-center gap-2">
                  <span class="bot-ui-pill" :data-tone="opMeta[op.kind]?.tone ?? 'brand'">
                    <component :is="opMeta[op.kind]?.icon ?? GitMerge" :size="11" aria-hidden="true" />
                    {{ opMeta[op.kind]?.label ?? op.kind }}
                  </span>
                  <span v-if="scope === 'personal' && op.projectId !== undefined" class="bot-ui-pill" data-tone="neutral">
                    {{ op.projectId ? (projects?.find(project => project.id === op.projectId)?.name ?? op.projectId) + ' · 私用' : '本助手通用' }}
                  </span>
                  <span class="text-foreground/80 leading-relaxed">{{ op.reason }}</span>
                </div>

                <div class="space-y-1.5">
                  <div v-if="op.beforeTexts.length" class="bot-ui-diff-before space-y-1">
                    <div v-for="(beforeText, idx) in op.beforeTexts" :key="`${op.opId}-src-${idx}`" class="break-words leading-relaxed">
                      <span class="font-medium text-[#9f2c33]">原条目 {{ idx + 1 }}：</span>{{ beforeText }}
                    </div>
                  </div>
                  <div v-if="op.kind === 'merge' && op.mergedText" class="bot-ui-diff-after break-words leading-relaxed">
                    <span class="font-semibold">合并后 [{{ op.mergedTopic || '默认' }}]（{{ op.mergedPinned === false ? '按专题召回' : '常驻' }}）：</span>{{ op.mergedText }}
                  </div>
                </div>
              </div>
            </label>
          </li>
        </TransitionGroup>

        <footer v-if="isPending" class="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2.5">
          <span class="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground">
            <ShieldCheck :size="13" class="text-[#197357]" aria-hidden="true" />
            <span>锁定条目 100% 豁免 · 应用后支持单次 LIFO Undo 整批回滚</span>
          </span>
          <div class="flex flex-wrap items-center gap-2">
            <Button type="button" size="sm" variant="ghost" :disabled="busy" @click="handleDismiss">忽略全部</Button>
            <Button
              type="button"
              size="sm"
              class="bg-[#3e6ae1] text-white hover:bg-[#345cc9]"
              :disabled="busy || !selectedOps.length"
              @click="handleApply"
            >
              <Check :size="13" aria-hidden="true" />
              <span>应用勾选（{{ selectedOps.length }} 项）</span>
            </Button>
          </div>
        </footer>
      </div>
    </Transition>
  </div>
</template>
