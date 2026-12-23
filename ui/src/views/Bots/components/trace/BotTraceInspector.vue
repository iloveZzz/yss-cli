<script setup lang="ts">
import { vManualTabs } from '@/hooks/useManualTabs'
import { computed, inject, ref, watch } from 'vue'
import BotInventoryEvidence from './BotInventoryEvidence.vue'
import BotTraceChildren from './BotTraceChildren.vue'
import {
  AlertTriangle,
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  Cpu,
  Download,
  ExternalLink,
  Layers,
  ShieldAlert,
  Sparkles,
  Terminal,
  Wrench,
  X,
} from '@lucide/vue'
import { Button } from '@/components/ui/button'
import AuthenticatedMediaImage from '@/components/AuthenticatedMediaImage.vue'
import AuthenticatedMediaVideo from '@/components/AuthenticatedMediaVideo.vue'
import { byteLabel } from '@/lib/file-size'
import { memoryActionsKey } from '../../hooks/memoryActions'
import type { BotTrace, BotTraceReadOnlyToolCall, GuiEvidenceItem } from '@/services/workbench-bots'
import { guiMediaAssetUrl } from '@/services/workbench-cua'
import {
  downloadBlobSafely,
  fetchAuthenticatedMediaBlob,
  type LightboxImageItem,
} from '@/services/workbench-media'
import {
  cleanCommandLog,
  formatCount,
  formatToolSourceLabel,
  formatTraceTime,
  formatWaitResolutionLabel,
  STEP_KIND_LABELS,
  TOOL_SOURCE_LABELS,
  WAIT_TYPE_LABELS,
  type NormalizedTokenBreakdown,
  type RepeatedAnomalyGroup,
  type TraceRenderRow,
  type WallClockSegment,
} from './trace-model'

const props = defineProps<{
  trace: BotTrace
  selectedRow: TraceRenderRow | null
  selectedHiddenByFilter: boolean
  activeTab: 'step' | 'overview' | 'diagnosis'
  showDiagnosisTab?: boolean
  allRows: readonly TraceRenderRow[]
  totalDuration: number
  wallClockSegments: readonly WallClockSegment[]
  tokenBreakdown: NormalizedTokenBreakdown | null
  repeatedAnomalies: readonly RepeatedAnomalyGroup[]
  readOnlyCallsAtCursor: readonly BotTraceReadOnlyToolCall[]
  guiEvidenceAtCursor?: readonly GuiEvidenceItem[]
  isFullView?: boolean
  isDrawer: boolean
}>()

const emit = defineEmits<{
  'update:activeTab': [tab: 'step' | 'overview' | 'diagnosis']
  selectStep: [stepId: string]
  jumpTimestamp: [ms: number]
  jumpQuestion: [requestId: string]
  jumpAnomaly: [kind: 'failed' | 'denied']
  jumpFullView: []
  closeDrawer: []
  leaveTrace: []
}>()

const copiedKey = ref('')
const reasoningExpanded = ref(false)
const errorDetailExpanded = ref(true)
const expandedCommands = ref<Record<string, boolean>>({})

watch(() => props.selectedRow?.step.id, () => {
  reasoningExpanded.value = false
  errorDetailExpanded.value = true
})

const stepDurationMs = computed(() => {
  const row = props.selectedRow
  if (!row) return 0
  return Math.max(0, row.end - row.step.start)
})

const stepSharePct = computed(() => {
  if (!props.selectedRow || props.totalDuration <= 0) return 0
  return Math.round((stepDurationMs.value / props.totalDuration) * 1000) / 10
})

const failedCount = computed(() => props.allRows.filter(row => row.outcome === 'failed').length)
const deniedCount = computed(() => props.allRows.filter(row => row.outcome === 'denied').length)

const malformedToolArgsHint = computed<{ title: string; detail: string } | null>(() => {
  const row = props.selectedRow
  if (!row || row.outcome !== 'failed') return null
  const combined = `${row.error ?? ''}\n${row.errorDetail ?? ''}`
  if (!/Invalid arguments for tool\b/i.test(combined) || !/not valid JSON|Unexpected token|JSON/i.test(combined)) {
    return null
  }
  const hasArrayBraceDrop = /\[[a-zA-Z_][a-zA-Z0-9_]*"\s*:/.test(combined)
  const providerHint = props.trace.model ? `${props.trace.model.provider} / ${props.trace.model.id}` : '当前上游模型或代理网关'
  return {
    title: hasArrayBraceDrop
      ? '归因提示：上游模型或代理网关返回的参数 JSON 在数组开头丢失了 `{"`'
      : '归因提示：上游模型或代理网关返回的工具调用参数 JSON 破损',
    detail: hasArrayBraceDrop
      ? `该参数在进入工作台工具执行前即被 Pi 校验拦截（0ms），特征为数组对象开头缺失 \`{"\`（如 \`[key":...\`）。这通常来自 ${providerHint} 的流式 tool_calls 转换缺陷，而非工作台或页面故障；请核查中转代理/模型配置，非关键进度工具失败不会阻断主任务。`
      : `该参数在进入工作台工具执行前即被 Pi 校验拦截（0ms），通常源于 ${providerHint} 输出了截断或非法 JSON。可核查代理网关日志或切换模型后重试。`,
  }
})

const injectionItems = computed(() => {
  const inj = props.trace.contextInjection
  if (!inj) return []
  return [
    { key: 'residentMemory', label: '常驻记忆', count: inj.residentMemoryCount ?? 0 },
    { key: 'dynamicMemory', label: '动态召回记忆', count: inj.dynamicMemoryCount ?? 0 },
    { key: 'residentFact', label: '项目常驻事实', count: inj.residentFactCount ?? 0 },
    { key: 'dynamicFact', label: '项目动态事实', count: inj.dynamicFactCount ?? 0 },
    { key: 'repoFact', label: '随仓事实', count: inj.repoFactCount ?? 0 },
    { key: 'recentWork', label: '近况摘要', count: inj.recentWorkCount ?? 0 },
    { key: 'skillIndex', label: '技能索引', count: inj.skillIndexCount ?? 0 },
  ]
})

const hasAnyInjection = computed(() => injectionItems.value.some(item => item.count > 0))
const maxInjectionCount = computed(() => Math.max(1, ...injectionItems.value.map(item => item.count)))

async function copyText(key: string, text: string | null | undefined) {
  if (!text) return
  try {
    await navigator.clipboard.writeText(text)
    copiedKey.value = key
    window.setTimeout(() => {
      if (copiedKey.value === key) copiedKey.value = ''
    }, 1500)
  } catch {
    // Clipboard unavailable in restricted context.
  }
}

function handleReadOnlyCallClick(call: BotTraceReadOnlyToolCall) {
  if (call.stepId) {
    emit('selectStep', call.stepId)
  } else if (typeof call.at === 'number') {
    emit('jumpTimestamp', call.at)
  }
}

function toggleCommand(id: string) {
  expandedCommands.value = {
    ...expandedCommands.value,
    [id]: !expandedCommands.value[id],
  }
}

interface TraceGuiFrame {
  id: string
  role: string
  label: string
  fileName: string
  alt: string
  url: string
  badge: string
  badgeTone: 'info' | 'muted'
  lightboxItem: LightboxImageItem
}

function evidenceFrames(ev: GuiEvidenceItem): TraceGuiFrame[] {
  if (props.trace.viewerAccess?.restricted || ev.mediaHiddenForReadonly) return []
  const convId = props.trace.job.bot.conversationId
  const jobId = props.trace.job.id
  const out: TraceGuiFrame[] = []
  if (ev.mediaRefs?.length) {
    for (const ref of ev.mediaRefs) {
      if (!ref.file) continue
      if (ref.kind === 'download' && !ref.mimeType.startsWith('image/')) continue
      const url = guiMediaAssetUrl(convId, jobId, ref.file)
      const sent = ref.visionSent === true
      const label = ref.kind === 'before' ? '操作前'
        : ref.kind === 'after' ? '操作后'
        : ref.kind === 'click' ? '点击落点'
        : ref.kind === 'download' ? '下载图片'
        : (sent ? '视觉截屏' : '本机回显')
      const baseName = ref.file.split('/').at(-1) || ref.file
      const stepTitle = `${ev.actionSummary || ev.toolName} · ${label}`
      const lightboxItem: LightboxImageItem = {
        id: `trace:${ev.id}:${ref.mediaId}`,
        url,
        downloadUrl: url,
        sourceKind: ref.kind === 'download' ? 'isolated_download' : 'cua_screenshot',
        name: baseName,
        mimeType: ref.mimeType,
        stepTitle,
        visionSent: sent,
      }
      out.push({
        id: lightboxItem.id,
        role: ref.kind,
        label,
        fileName: baseName,
        alt: stepTitle,
        url,
        badge: sent ? '已发模型' : '仅本机回显',
        badgeTone: sent ? 'info' : 'muted',
        lightboxItem,
      })
    }
    return out
  }
  const legacy: Array<{ role: string; label: string; file?: string }> = [
    { role: 'before', label: '操作前', file: ev.beforeImageFile },
    { role: 'click', label: '点击落点', file: ev.clickImageFile },
    { role: 'after', label: '操作后', file: ev.afterImageFile },
  ]
  for (const item of legacy) {
    if (!item.file) continue
    const url = guiMediaAssetUrl(convId, jobId, item.file)
    const sent = ev.visionSent === true
    const stepTitle = `${ev.actionSummary || ev.toolName} · ${item.label}`
    const lightboxItem: LightboxImageItem = {
      id: `trace:${ev.id}:${item.file}`,
      url,
      downloadUrl: url,
      sourceKind: 'cua_screenshot',
      name: item.file,
      stepTitle,
      visionSent: sent,
    }
    out.push({
      id: lightboxItem.id,
      role: item.role,
      label: item.label,
      fileName: item.file,
      alt: stepTitle,
      url,
      badge: sent ? '已发模型' : '仅本机回显',
      badgeTone: sent ? 'info' : 'muted',
      lightboxItem,
    })
  }
  return out
}

const cursorLightboxSequence = computed<LightboxImageItem[]>(() => {
  const list = props.guiEvidenceAtCursor ?? []
  const items: LightboxImageItem[] = []
  for (const ev of list) {
    for (const frame of evidenceFrames(ev)) items.push(frame.lightboxItem)
  }
  return items
})

function cursorLightboxIndex(frameId: string): number {
  const idx = cursorLightboxSequence.value.findIndex(item => item.id === frameId)
  return idx >= 0 ? idx : 0
}

const selectedStepGuiEvidence = computed<GuiEvidenceItem[]>(() => {
  const step = props.selectedRow?.step
  if (!step || step.kind !== 'tool') return []
  const list = props.guiEvidenceAtCursor ?? []
  return list.filter((ev) => {
    if (step.toolCallId && ev.toolCallId && ev.toolCallId === step.toolCallId) return true
    if (ev.stepId && ev.stepId === step.id) return true
    return false
  })
})

const selectedStepBeforeAfter = computed(() => {
  for (const ev of selectedStepGuiEvidence.value) {
    const frames = evidenceFrames(ev)
    const before = frames.find(f => f.role === 'before')
    const after = frames.find(f => f.role === 'after')
    if (before && after) return { before, after }
  }
  return null
})

const isSelectedStepCua = computed(() => {
  const op = props.selectedRow?.step.operation ?? ''
  return op.startsWith('cua_')
})

const hasOverviewUnattributedMedia = computed(() =>
  (props.guiEvidenceAtCursor ?? []).some(ev => !ev.toolCallId && (evidenceFrames(ev).length > 0 || Boolean(ev.videoFile))),
)

const canShowFullRoundVideo = computed(() => props.isFullView !== false)

async function downloadGuiFile(fileName: string) {
  try {
    const url = guiMediaAssetUrl(props.trace.job.bot.conversationId, props.trace.job.id, fileName)
    const { blob } = await fetchAuthenticatedMediaBlob(url)
    downloadBlobSafely(blob, fileName)
  } catch {
    // Silent failure avoided by keeping download button responsive on retry.
  }
}
const memoryActions = inject(memoryActionsKey, null)
function currentSource(id: string, revision: number) {
  const row = memoryActions?.current?.(props.trace.job.bot.conversationId, id, revision)
  return row?.sourceRefs?.find(ref => ref.conversationId)
}
function openMemory(id: string, revision: number, source: boolean) {
  const ref = currentSource(id, revision)
  emit('leaveTrace')
  if (source && ref?.conversationId) memoryActions?.openSource?.(ref.conversationId, ref.roundId)
  else memoryActions?.manage?.(id)
}
const usage = computed(() => props.trace.contextInjection?.memoryUsage)
const historyRefs = computed(() => props.trace.job.bot.composerReferences?.filter(ref => ref.kind === 'history') ?? [])
const omittedReasons = computed(() => [...new Set(usage.value?.omittedReasons ?? [])].join('、'))
const memorySources: Record<string, string> = {
  personal: '个人记忆', personal_memory: '个人记忆', project: '项目事实', project_fact: '项目事实', repo: '随仓事实',
}
const recovery = computed(() => props.trace.contextInjection?.recovery)
const compactions: Record<string, string> = {
  disabled:'已核实关闭自动压缩', started:'开始压缩', completed:'已完成压缩', aborted:'已取消压缩',
  canceled:'已取消压缩', cancelled:'已取消压缩', failed:'压缩失败', unknown:'无法核实压缩状态',
}
</script>

<template>
  <aside class="bt-inspector" :data-drawer="isDrawer || undefined" aria-label="步骤与上下文检查器">
    <div class="bt-inspector-tabs" v-manual-tabs role="tablist" aria-label="检查器视图">
      <button
        type="button"
        role="tab"
        class="bt-inspector-tab"
        :aria-selected="activeTab === 'step'"
        :data-active="activeTab === 'step' || undefined"
        :disabled="!selectedRow"
        @click="emit('update:activeTab', 'step')"
      >
        当前步骤
      </button>
      <button
        type="button"
        role="tab"
        class="bt-inspector-tab"
        :aria-selected="activeTab === 'overview'"
        :data-active="activeTab === 'overview' || undefined"
        @click="emit('update:activeTab', 'overview')"
      >
        总览与上下文
      </button>
      <button
        v-if="showDiagnosisTab"
        type="button"
        role="tab"
        class="bt-inspector-tab inline-flex items-center gap-1"
        :aria-selected="activeTab === 'diagnosis'"
        :data-active="activeTab === 'diagnosis' || undefined"
        @click="emit('update:activeTab', 'diagnosis')"
      >
        <Sparkles :size="12" aria-hidden="true" />
        <span>智能诊断</span>
      </button>
      <Button
        v-if="isDrawer"
        type="button"
        variant="ghost"
        size="icon-sm"
        class="ml-auto"
        aria-label="关闭检查器抽屉"
        @click="emit('closeDrawer')"
      >
        <X :size="15" />
      </Button>
    </div>

    <div v-if="trace.viewerAccess?.restricted" class="bt-inspector-banner bt-banner-warn" role="note">
      <ShieldAlert :size="14" aria-hidden="true" />
      <span>{{ trace.viewerAccess.reason || '当前查阅权限受限，已收起受限工程命令输出与目标路径细节。' }}</span>
    </div>

    <div v-if="activeTab === 'step' && selectedRow && selectedHiddenByFilter" class="bt-inspector-banner bt-banner-info" role="status">
      <span>当前步已被筛选隐藏</span>
      <button type="button" class="bt-inline-link" @click="emit('update:activeTab', 'overview')">切回总览</button>
    </div>

    <div class="bt-inspector-body">
      <div v-if="showDiagnosisTab" v-show="activeTab === 'diagnosis'" class="bt-diagnosis-slot">
        <slot name="diagnosis" />
      </div>

      <!-- STEP DETAIL VIEW -->
      <template v-if="activeTab === 'step' && selectedRow">
        <header class="bt-step-header">
          <div class="bt-step-badges">
            <span class="bt-chip-badge" :data-kind="selectedRow.step.kind">
              <Cpu v-if="selectedRow.step.kind === 'model'" :size="12" aria-hidden="true" />
              <Brain v-else-if="selectedRow.step.kind === 'reasoning'" :size="12" aria-hidden="true" />
              <Wrench v-else-if="selectedRow.step.kind === 'tool'" :size="12" aria-hidden="true" />
              <Clock v-else :size="12" aria-hidden="true" />
              {{ STEP_KIND_LABELS[selectedRow.step.kind] }}
            </span>
            <span v-if="selectedRow.step.source" class="bt-chip-badge bt-chip-neutral">
              {{ TOOL_SOURCE_LABELS[selectedRow.step.source] ?? selectedRow.step.source }}
            </span>
            <span class="bt-chip-badge" :data-outcome="selectedRow.outcome ?? 'running'">
              {{ selectedRow.state }}
            </span>
            <span v-if="selectedRow.step.masked || selectedRow.step.truncated" class="bt-chip-badge bt-chip-neutral">
              {{ selectedRow.step.masked && selectedRow.step.truncated ? '已脱敏 · 已截断' : selectedRow.step.masked ? '已脱敏' : '已截断' }}
            </span>
          </div>
          <h3 class="bt-step-title">{{ selectedRow.step.title }}</h3>
          <dl class="bt-meta-grid tabular-nums">
            <div>
              <dt>起点</dt>
              <dd>{{ formatTraceTime(selectedRow.step.start) }}</dd>
            </div>
            <div>
              <dt>耗时</dt>
              <dd>{{ selectedRow.outcome === 'unknown' ? '耗时未知' : formatTraceTime(stepDurationMs) }}</dd>
            </div>
            <div>
              <dt>占本轮耗时</dt>
              <dd>{{ selectedRow.outcome === 'unknown' ? '—' : `${stepSharePct}%` }}</dd>
            </div>
          </dl>
        </header>

        <!-- ERROR / POLICY DENIAL DIAGNOSTIC CARD -->
        <section
          v-if="selectedRow.outcome === 'failed' || selectedRow.outcome === 'denied'"
          class="bt-diag-card"
          :data-severity="selectedRow.outcome"
          aria-label="异常诊断"
        >
          <div class="bt-diag-head">
            <span class="bt-diag-title">
              <ShieldAlert v-if="selectedRow.outcome === 'denied'" :size="15" aria-hidden="true" />
              <AlertTriangle v-else :size="15" aria-hidden="true" />
              {{ selectedRow.outcome === 'denied' ? '策略拒访诊断' : '执行失败诊断' }}
            </span>
            <div class="bt-diag-tags">
              <span v-if="selectedRow.step.exitCode !== null && selectedRow.step.exitCode !== undefined" class="bt-code-pill tabular-nums">
                退出码 {{ selectedRow.step.exitCode }}
              </span>
              <span v-if="selectedRow.step.errorCode" class="bt-code-pill">
                {{ selectedRow.step.errorCode }}
              </span>
            </div>
          </div>
          <p class="bt-diag-summary">{{ selectedRow.error || '宿主未返回详细错误正文。' }}</p>

          <div
            v-if="malformedToolArgsHint"
            class="mt-2 space-y-1 rounded-md border border-amber-500/35 bg-amber-500/10 px-2.5 py-2 text-xs leading-relaxed text-foreground"
            role="note"
          >
            <strong class="block font-semibold">{{ malformedToolArgsHint.title }}</strong>
            <p class="text-muted-foreground">{{ malformedToolArgsHint.detail }}</p>
          </div>

          <div v-if="selectedRow.errorDetail" class="bt-code-section">
            <div class="bt-code-toolbar">
              <button type="button" class="bt-collapse-btn" @click="errorDetailExpanded = !errorDetailExpanded">
                <ChevronDown v-if="errorDetailExpanded" :size="13" aria-hidden="true" />
                <ChevronRight v-else :size="13" aria-hidden="true" />
                <span>错误详情（已脱敏）</span>
              </button>
              <button type="button" class="bt-copy-btn" @click="copyText('err-detail', selectedRow.errorDetail)">
                <Check v-if="copiedKey === 'err-detail'" :size="12" aria-hidden="true" />
                <Copy v-else :size="12" aria-hidden="true" />
                {{ copiedKey === 'err-detail' ? '已复制' : '复制详情' }}
              </button>
            </div>
            <pre v-if="errorDetailExpanded" class="bt-code-block">{{ selectedRow.errorDetail }}</pre>
          </div>
          <p v-else class="bt-muted-note">
            宿主未返回详细错误正文（仅提供上述状态与摘要）。
          </p>
        </section>

        <!-- MODEL STEP DETAILS -->
        <section v-if="selectedRow.step.kind === 'model'" class="bt-card">
          <h4 class="bt-card-title">模型调用信息</h4>
          <dl class="bt-kv-list">
            <div>
              <dt>模型</dt>
              <dd>{{ trace.model ? `${trace.model.provider} / ${trace.model.id}` : '未记录模型信息' }}</dd>
            </div>
            <div>
              <dt>执行宿主</dt>
              <dd>{{ trace.runtime?.hostLabel ?? '未知宿主' }}<span v-if="trace.runtime?.thinkingLevel"> · 思考强度 {{ trace.runtime.thinkingLevel }}</span></dd>
            </div>
            <div v-if="selectedRow.outcome && selectedRow.step.detail">
              <dt>响应状态</dt>
              <dd>{{ selectedRow.step.detail }}</dd>
            </div>
            <div v-if="tokenBreakdown">
              <dt>轮次累计用量</dt>
              <dd class="tabular-nums">
                总计 {{ formatCount(tokenBreakdown.total) }}（输入 {{ formatCount(tokenBreakdown.totalInput) }} · 输出 {{ formatCount(tokenBreakdown.output) }}）
              </dd>
            </div>
          </dl>
        </section>

        <!-- REASONING STEP DETAILS -->
        <section v-if="selectedRow.step.kind === 'reasoning'" class="bt-card">
          <div class="bt-card-head">
            <h4 class="bt-card-title">
              思考内容（脱敏）
              <span v-if="selectedRow.step.charCount" class="bt-muted-inline tabular-nums">{{ formatCount(selectedRow.step.charCount) }} 字</span>
            </h4>
            <div class="bt-card-actions">
              <button
                v-if="selectedRow.step.detail"
                type="button"
                class="bt-copy-btn"
                @click="copyText('reasoning', selectedRow.step.detail)"
              >
                <Check v-if="copiedKey === 'reasoning'" :size="12" aria-hidden="true" />
                <Copy v-else :size="12" aria-hidden="true" />
                {{ copiedKey === 'reasoning' ? '已复制' : '复制' }}
              </button>
            </div>
          </div>
          <template v-if="selectedRow.step.detail">
            <p v-if="!reasoningExpanded" class="bt-reasoning-preview">
              {{ selectedRow.step.detail.slice(0, 220) }}{{ selectedRow.step.detail.length > 220 ? '…' : '' }}
            </p>
            <pre v-else class="bt-code-block bt-prose-pre">{{ selectedRow.step.detail }}</pre>
            <button
              v-if="selectedRow.step.detail.length > 220"
              type="button"
              class="bt-inline-link mt-1.5"
              @click="reasoningExpanded = !reasoningExpanded"
            >
              {{ reasoningExpanded ? '收起思考内容' : '展开全部（脱敏）' }}
            </button>
          </template>
          <p v-else class="bt-muted-note">本思考步骤暂无正文片段。</p>
        </section>

        <!-- TOOL STEP DETAILS -->
        <section v-if="selectedRow.step.kind === 'tool'" class="bt-card">
          <div class="bt-card-head">
            <h4 class="bt-card-title">工具与目标</h4>
            <button
              v-if="selectedRow.step.target"
              type="button"
              class="bt-copy-btn"
              @click="copyText('tool-target', selectedRow.step.target)"
            >
              <Check v-if="copiedKey === 'tool-target'" :size="12" aria-hidden="true" />
              <Copy v-else :size="12" aria-hidden="true" />
              {{ copiedKey === 'tool-target' ? '已复制' : '复制目标' }}
            </button>
          </div>
          <dl class="bt-kv-list">
            <div>
              <dt>工具操作</dt>
              <dd><code>{{ selectedRow.step.operation || 'tool' }}</code></dd>
            </div>
            <div>
              <dt>来源</dt>
              <dd>{{ formatToolSourceLabel(selectedRow.step) }}</dd>
            </div>
            <div v-if="selectedRow.step.target">
              <dt>参数 / 目标路径</dt>
              <dd><pre class="bt-code-inline">{{ selectedRow.step.target }}</pre></dd>
            </div>
          </dl>
        </section>

        <!-- STEP-LEVEL CUA MEDIA EVIDENCE -->
        <section v-if="selectedRow.step.kind === 'tool' && (selectedStepGuiEvidence.length || (isSelectedStepCua && hasOverviewUnattributedMedia))" class="bt-card">
          <h4 class="bt-card-title">本步视觉与操作截图</h4>
          <p v-if="trace.viewerAccess?.restricted" class="bt-muted-note">
            当前为 DSH 只读会话，已隐藏桌面与浏览器截图。
          </p>
          <template v-else-if="selectedStepGuiEvidence.length">
            <div v-if="selectedStepBeforeAfter" class="grid grid-cols-2 gap-2 mb-2">
              <div class="space-y-1">
                <span class="text-[11px] text-muted-foreground">操作前</span>
                <AuthenticatedMediaImage
                  :url="selectedStepBeforeAfter.before.url"
                  :alt="selectedStepBeforeAfter.before.alt"
                  :download-name="selectedStepBeforeAfter.before.fileName"
                  :badge="selectedStepBeforeAfter.before.badge"
                  :badge-tone="selectedStepBeforeAfter.before.badgeTone"
                  :lightbox-sequence="cursorLightboxSequence"
                  :lightbox-index="cursorLightboxIndex(selectedStepBeforeAfter.before.id)"
                  compact
                />
              </div>
              <div class="space-y-1">
                <span class="text-[11px] text-muted-foreground">操作后</span>
                <AuthenticatedMediaImage
                  :url="selectedStepBeforeAfter.after.url"
                  :alt="selectedStepBeforeAfter.after.alt"
                  :download-name="selectedStepBeforeAfter.after.fileName"
                  :badge="selectedStepBeforeAfter.after.badge"
                  :badge-tone="selectedStepBeforeAfter.after.badgeTone"
                  :lightbox-sequence="cursorLightboxSequence"
                  :lightbox-index="cursorLightboxIndex(selectedStepBeforeAfter.after.id)"
                  compact
                />
              </div>
            </div>
            <div v-for="ev in selectedStepGuiEvidence" :key="ev.id" class="space-y-1.5">
              <div class="flex flex-wrap gap-2">
                <AuthenticatedMediaImage
                  v-for="frame in evidenceFrames(ev)"
                  :key="frame.id"
                  :url="frame.url"
                  :alt="frame.alt"
                  :download-name="frame.fileName"
                  :badge="frame.badge"
                  :badge-tone="frame.badgeTone"
                  :lightbox-sequence="cursorLightboxSequence"
                  :lightbox-index="cursorLightboxIndex(frame.id)"
                  compact
                />
              </div>
              <p v-if="!evidenceFrames(ev).length" class="bt-muted-note">
                本步未产生可展示的截图（{{ ev.visionReason || ev.outcome }}）。
              </p>
            </div>
          </template>
          <div v-else class="space-y-1.5">
            <p class="bt-muted-note">本步暂无单步归属截图；可前往总览查看本轮录制归档的截图与轨迹视频。</p>
            <button type="button" class="bt-inline-link" @click="emit('update:activeTab', 'overview')">前往本轮总览查看</button>
          </div>
        </section>

        <!-- WAIT STEP DETAILS -->
        <section v-if="selectedRow.step.kind === 'wait'" class="bt-card">
          <h4 class="bt-card-title">人工等待详情</h4>
          <dl class="bt-kv-list">
            <div>
              <dt>等待类型</dt>
              <dd>{{ selectedRow.step.waitType ? (WAIT_TYPE_LABELS[selectedRow.step.waitType] ?? selectedRow.step.waitType) : '人工交互' }}</dd>
            </div>
            <div>
              <dt>终态结果</dt>
              <dd>{{ selectedRow.outcome !== null && selectedRow.step.waitResolution ? formatWaitResolutionLabel(selectedRow.step.waitType, selectedRow.step.waitResolution) : selectedRow.state }}</dd>
            </div>
            <div v-if="selectedRow.step.detail">
              <dt>摘要</dt>
              <dd class="whitespace-pre-wrap">{{ selectedRow.step.detail }}</dd>
            </div>
          </dl>
          <div v-if="selectedRow.step.questionId" class="mt-3">
            <Button type="button" size="sm" variant="outline" @click="emit('jumpQuestion', selectedRow.step.questionId)">
              <ExternalLink :size="13" aria-hidden="true" />
              {{ selectedRow.step.waitType === 'question' ? '查看原问题' : '定位原卡片' }}
            </Button>
          </div>
        </section>
      </template>

      <!-- OVERVIEW & CONTEXT VIEW -->
      <template v-else-if="activeTab === 'overview'">
        <slot name="context" />
        <BotTraceChildren :trace="trace" :cursor="totalDuration" :full="isFullView" />
        <!-- GUI Evidence Summary (spoiler-free up to replay cursor `t`, media hidden for DSH readonly) -->
        <section v-if="guiEvidenceAtCursor?.length" class="bt-card">
          <h4 class="bt-card-title">桌面控制取证（{{ guiEvidenceAtCursor.length }} 条）</h4>
          <p v-if="trace.viewerAccess?.restricted" class="bt-muted-note">
            当前为 DSH 只读会话，已隐藏原始截图、点击落点与轨迹视频，仅展示脱敏文本摘要。
          </p>
          <ul class="space-y-2 text-xs">
            <li v-for="ev in guiEvidenceAtCursor" :key="ev.id" class="rounded border border-border p-2 space-y-1">
              <div class="flex flex-wrap items-center justify-between gap-1">
                <strong>{{ ev.actionSummary || ev.toolName }}</strong>
                <span class="text-muted-foreground">
                  {{ ev.outcome }}<template v-if="ev.route"> · {{ ev.route }}</template>
                  <template v-if="ev.recordedPartial"> · 部分轨迹</template>
                </span>
              </div>
              <p v-if="ev.executionCarrierLabel" class="text-muted-foreground m-0">
                执行载体：{{ ev.executionCarrierLabel }}
              </p>
              <p v-if="ev.videoInactiveReason" class="text-muted-foreground m-0">视频录制未激活：{{ ev.videoInactiveReason }}</p>
              <div v-if="ev.downloads?.length" class="flex flex-wrap items-center gap-2 text-muted-foreground">
                <span>隔离下载：</span>
                <button
                  v-for="d in ev.downloads"
                  :key="d.fileName"
                  type="button"
                  class="bt-inline-link inline-flex items-center gap-1"
                  :disabled="Boolean(trace.viewerAccess?.restricted || ev.mediaHiddenForReadonly)"
                  @click="downloadGuiFile(d.fileName)"
                >
                  <Download :size="11" aria-hidden="true" />
                  <span>{{ d.fileName }} ({{ byteLabel(d.bytes) }})</span>
                </button>
              </div>
              <div v-if="!trace.viewerAccess?.restricted && !ev.mediaHiddenForReadonly && evidenceFrames(ev).length" class="flex flex-wrap gap-2 pt-1">
                <AuthenticatedMediaImage
                  v-for="frame in evidenceFrames(ev)"
                  :key="frame.id"
                  :url="frame.url"
                  :alt="frame.alt"
                  :download-name="frame.fileName"
                  :badge="frame.badge"
                  :badge-tone="frame.badgeTone"
                  :lightbox-sequence="cursorLightboxSequence"
                  :lightbox-index="cursorLightboxIndex(frame.id)"
                  compact
                />
              </div>
              <div v-if="!trace.viewerAccess?.restricted && !ev.mediaHiddenForReadonly && ev.videoFile" class="pt-1.5">
                <AuthenticatedMediaVideo
                  v-if="canShowFullRoundVideo"
                  :url="guiMediaAssetUrl(trace.job.bot.conversationId, trace.job.id, ev.videoFile)"
                  label="本轮操作轨迹视频"
                />
                <div v-else class="rounded border border-dashed border-border px-2.5 py-2 text-muted-foreground space-y-1">
                  <p class="m-0">当前处于时间轴中间时刻回放，为避免剧透已隐藏整轮轨迹视频。</p>
                  <button type="button" class="bt-inline-link" @click="emit('jumpFullView')">切回完整视图播放轨迹视频</button>
                </div>
              </div>
            </li>
          </ul>
        </section>
        <!-- Wall-clock breakdown -->
        <section class="bt-card">
          <h4 class="bt-card-title"><Layers :size="14" aria-hidden="true" />本轮去重墙钟耗时构成</h4>
          <div class="bt-breakdown-bar" role="img" aria-label="去重墙钟耗时占比条">
            <span
              v-for="seg in wallClockSegments"
              :key="seg.key"
              class="bt-breakdown-seg"
              :data-seg="seg.key"
              :style="{ width: `${seg.percent}%` }"
              :title="`${seg.label}：${formatTraceTime(seg.ms)}（${seg.percent}%）`"
            />
          </div>
          <ul class="bt-breakdown-legend tabular-nums">
            <li v-for="seg in wallClockSegments" :key="seg.key">
              <span class="bt-legend-dot" :data-seg="seg.key" />
              <span>{{ seg.label }}</span>
              <strong>{{ formatTraceTime(seg.ms) }} ({{ seg.percent }}%)</strong>
            </li>
          </ul>
        </section>

        <!-- Anomaly Summary -->
        <section v-if="failedCount > 0 || deniedCount > 0" class="bt-card">
          <h4 class="bt-card-title">异常与拒访快速入口</h4>
          <div class="bt-anomaly-actions">
            <Button v-if="failedCount > 0" type="button" size="sm" variant="outline" class="bt-btn-fail" @click="emit('jumpAnomaly', 'failed')">
              <AlertTriangle :size="13" aria-hidden="true" />定位执行失败（{{ failedCount }}）
            </Button>
            <Button v-if="deniedCount > 0" type="button" size="sm" variant="outline" class="bt-btn-deny" @click="emit('jumpAnomaly', 'denied')">
              <ShieldAlert :size="13" aria-hidden="true" />定位策略拒访（{{ deniedCount }}）
            </Button>
          </div>
          <ul v-if="repeatedAnomalies.length" class="bt-repeat-list">
            <li v-for="group in repeatedAnomalies" :key="group.key">
              <button type="button" class="bt-repeat-btn" :data-kind="group.kind" @click="emit('selectStep', group.stepIds[0]!)">
                <span class="min-w-0 truncate">{{ group.kind === 'denied' ? '[策略拒访]' : '[重复失败]' }} {{ group.label }}</span>
                <strong class="shrink-0 tabular-nums">{{ group.count }} 次</strong>
              </button>
            </li>
          </ul>
        </section>

        <!-- Context Injection & Compaction -->
        <section v-if="trace.contextInjection || trace.hostCompacted" class="bt-card">
          <h4 class="bt-card-title">上下文注入与会话连续性</h4>
          <div v-if="trace.hostCompacted" class="bt-alert-inline" role="alert">
            <AlertTriangle :size="14" aria-hidden="true" />
            <span>本轮检测到宿主发生异常压缩，下轮将自动冷重建并重注静态基线。</span>
          </div>
          <template v-if="trace.contextInjection">
            <div class="bt-ctx-status">
              <span class="bt-chip-badge" :data-outcome="trace.contextInjection.sessionResumed ? 'completed' : 'denied'">
                {{ trace.contextInjection.sessionResumed ? '原生续接轮（静态基线已去重）' : '冷启动完整基线注入' }}
              </span>
              <span v-if="trace.contextInjection.hasHandoffSummary" class="bt-chip-badge bt-chip-neutral">已载入交接摘要</span>
              <span v-if="trace.contextInjection.coldRebuildReason" class="bt-chip-badge" data-outcome="denied">
                冷重建原因：{{ trace.contextInjection.coldRebuildReason }}
              </span>
            </div>

            <!-- Compact pill grid when all 7 counts are 0 (typical resumed turn); full bar chart when > 0 -->
            <div v-if="hasAnyInjection" class="bt-injection-bars tabular-nums">
              <div v-for="item in injectionItems" :key="item.key" class="bt-inj-row">
                <span class="bt-inj-label">{{ item.label }}</span>
                <span class="bt-inj-track">
                  <span class="bt-inj-fill" :style="{ width: `${item.count > 0 ? Math.max(6, (item.count / maxInjectionCount) * 100) : 0}%` }" />
                </span>
                <strong class="bt-inj-val">{{ item.count }}</strong>
              </div>
            </div>
            <div v-else class="bt-injection-compact tabular-nums" aria-label="7 项注入计数">
              <span v-for="item in injectionItems" :key="item.key" class="bt-inj-pill">
                <span>{{ item.label }}</span>
                <strong>{{ item.count }}</strong>
              </span>
            </div>

            <div v-if="trace.contextInjection.automaticContext" class="bt-sub-block space-y-1 text-xs">
              <strong>工作台自动整理 · 原话题接续</strong>
              <p v-if="trace.contextInjection.automaticContext.deferredBulk">已暂缓大批读取，优先保留操作回执。</p>
              <p v-if="trace.contextInjection.automaticContext.changed">已收起 {{ trace.contextInjection.automaticContext.changed }} 项早期工具返回，保留原调用定位。</p>
              <p v-else>按当前权限核对原话、决定和回执，没有另开话题或发送草稿。</p>
            </div>
            <div v-if="recovery" class="bt-sub-block space-y-1 text-xs">
              <strong>{{ recovery.host }} · {{ recovery.restricted ? '部分上下文恢复，文件权限见消息头' : '恢复依据' }}</strong>
              <p v-if="recovery.source">{{ recovery.source === 'topic' ? '本话题 · 可见历史对话与用户答复' : recovery.source === 'parent' ? '原话题交接' : recovery.source === 'current' ? '本话题确认摘要' : '分支记录' }}{{ recovery.through ? ' · 至第 ' + recovery.through + ' 轮' : '' }}</p>
              <p v-if="recovery.rounds.length">本话题轮次 {{ recovery.rounds.join('、') }}</p>
              <p v-if="recovery.earlier || recovery.omitted">早期原话和回执 {{ recovery.earlier }} 轮 · 未完整带入 {{ recovery.omitted }} 轮</p>
              <p v-if="recovery.unknownReceipt">写入结果待核对，禁止重放原操作。</p>
              <p v-else-if="recovery.historyGap">材料有缺口，执行前需核对条件。</p>
              <p>{{ trace.contextInjection.compactionStates?.map(s => compactions[s] || '状态未知').join(' → ') || '自动压缩状态未核实' }}</p>
            </div>
            <div v-for="(part,i) in trace.contextInjection.excerpts" :key="i" class="bt-sub-block break-all text-xs">
              <BotInventoryEvidence v-if="part.inventory" :data="part.inventory" :project="part.project" :shown="part.end" />
              <template v-else>
                {{ part.path || part.tool }} ·
                <span v-if="part.kind === 'changed'">原件版本已变化</span>
                <span v-else-if="part.end === part.start">暂缓返回 · 已读 {{ part.start }} / {{ part.total }} 字符</span>
                <span v-else-if="part.kind === 'file'">读取字符 {{ part.start + 1 }}–{{ part.end }} / {{ part.total }}<template v-if="part.end < part.total"> · 未读 {{ part.end + 1 }}–{{ part.total }}</template></span>
                <span v-else>仅保留节选 · 原文 {{ part.total }} 字符</span>
              </template>
              <span v-if="part.previousDigest"> · 旧版本 {{ part.previousDigest.slice(0,12) }} 无法续读</span>
              <span v-if="part.digest"> · 版本 {{ part.digest.slice(0,12) }}</span>
            </div>
            <div v-if="trace.contextInjection.historyReferenceBytes || trace.contextInjection.historyReduced" class="bt-sub-block text-xs">
              <template v-if="trace.contextInjection.historyReferenceBytes">
                <strong>用户选定的历史背景 · {{ historyRefs.length }}/3 项 · {{ byteLabel(trace.contextInjection.historyReferenceBytes) }} / 12 KiB</strong>
                <ul class="mt-1 space-y-1">
                  <li v-for="ref in historyRefs" :key="ref.id" class="break-words">{{ ref.name }} · 版本 {{ ref.fingerprint.slice(0, 8) }}</li>
                </ul>
              </template>
              <p v-if="trace.contextInjection.historyReduced">已精简历史内容，按需回查原件。</p>
            </div>
            <div v-if="usage" class="bt-sub-block">
              <strong>动态召回 · {{ usage.items.length }}/8 条 · {{ byteLabel(usage.bytes) }} / {{ byteLabel(usage.limitBytes) }}</strong>
              <p v-if="usage.omitted" class="text-xs text-muted-foreground">已省略 {{ usage.omitted }} 条<span v-if="omittedReasons"> · {{ omittedReasons }}</span></p>
              <ul class="mt-1 space-y-1.5 text-xs">
                <li v-for="item in usage.items" :key="item.source + item.id" class="break-words">
                  <span :title="item.id">{{ memorySources[item.source] ?? item.source }} · {{ item.topic }} · v{{ item.revision }} · {{ byteLabel(item.bytes) }}</span>
                  <p>{{ item.reason }}</p>
                  <template v-if="item.source === 'personal' && memoryActions?.current?.(trace.job.bot.conversationId, item.id, item.revision)">
                    <Button v-if="currentSource(item.id, item.revision)" type="button" size="sm" variant="link" class="h-6 px-1 text-xs"
                      @click="openMemory(item.id, item.revision, true)">查看原文</Button>
                    <Button type="button" size="sm" variant="link" class="h-6 px-1 text-xs"
                      @click="openMemory(item.id, item.revision, false)">纠正与管理</Button>
                  </template>
                  <Button v-if="item.source === 'personal' && memoryActions?.canIgnore(trace.job.bot.conversationId, item.id)" type="button" size="sm" variant="outline"
                    class="mt-1 h-6 text-xs" :disabled="memoryActions.ignored(item.id)"
                    @click="memoryActions.ignore(trace.job.bot.conversationId, item.id)">
                    {{ memoryActions.ignored(item.id) ? '已加入草稿' : '下一轮忽略' }}
                  </Button>
                </li>
              </ul>
            </div>
            <div v-if="trace.contextInjection.deltaSummary?.length" class="bt-sub-block">
              <h5>围栏 Delta 增量热同步</h5>
              <ul class="bt-bullet-list">
                <li v-for="(line, idx) in trace.contextInjection.deltaSummary" :key="idx">{{ line }}</li>
              </ul>
            </div>
            <div v-if="!usage && trace.contextInjection.topicHitReasons?.length" class="bt-sub-block">
              <h5>非常驻专题召回命中原因</h5>
              <ul class="bt-bullet-list">
                <li v-for="(line, idx) in trace.contextInjection.topicHitReasons" :key="idx">{{ line }}</li>
              </ul>
            </div>
          </template>
        </section>

        <!-- Scoped Read-only Retrieval Table -->
        <section v-if="readOnlyCallsAtCursor.length" class="bt-card">
          <h4 class="bt-card-title">受控只读检索工具记录（{{ readOnlyCallsAtCursor.length }} 次）</h4>
          <ul class="bt-ro-list">
            <li v-for="(call, idx) in readOnlyCallsAtCursor" :key="idx">
              <button type="button" class="bt-ro-item" :data-denied="call.denied || undefined" @click="handleReadOnlyCallClick(call)">
                <div class="bt-ro-top">
                  <span class="bt-ro-tool"><code>{{ call.tool }}</code></span>
                  <span v-if="typeof call.at === 'number'" class="bt-ro-at tabular-nums">{{ formatTraceTime(call.at) }}</span>
                  <span class="bt-chip-badge" :data-outcome="call.denied ? 'denied' : 'completed'">
                    {{ call.denied ? '策略拒访' : `命中 ${call.hitCount}` }}
                  </span>
                </div>
                <p class="bt-ro-meta">{{ call.scope }} · {{ call.query || call.target || '-' }}</p>
                <p v-if="call.denied && call.reason" class="bt-ro-reason">{{ call.reason }}</p>
              </button>
            </li>
          </ul>
        </section>

        <!-- Home Commands (overflow-proof!) -->
        <section v-if="trace.homeCommands?.length" class="bt-card">
          <h4 class="bt-card-title"><Terminal :size="14" aria-hidden="true" />Home 命令执行清单（{{ trace.homeCommands.length }}）</h4>
          <ul class="bt-cmd-list">
            <li v-for="cmd in trace.homeCommands" :key="cmd.commandId" class="bt-cmd-item">
              <div class="bt-cmd-head">
                <button
                  type="button"
                  class="bt-cmd-trigger"
                  :aria-expanded="Boolean(expandedCommands[cmd.commandId])"
                  :title="`${cmd.project} · ${cmd.argv.join(' ')}`"
                  @click="toggleCommand(cmd.commandId)"
                >
                  <ChevronDown v-if="expandedCommands[cmd.commandId]" :size="13" class="shrink-0" aria-hidden="true" />
                  <ChevronRight v-else :size="13" class="shrink-0" aria-hidden="true" />
                  <span class="bt-cmd-label">{{ cmd.project }} · <code>{{ cmd.argv.join(' ') }}</code></span>
                </button>
                <span class="bt-chip-badge bt-cmd-status tabular-nums" :data-outcome="cmd.status === 'failed' ? 'failed' : cmd.status === 'completed' ? 'completed' : 'unknown'">
                  {{ cmd.status === 'unknown' ? '待核对' : cmd.status === 'running' ? '运行中' : cmd.code == null ? cmd.status : `退出码 ${cmd.code}` }}
                </span>
              </div>
              <div v-if="expandedCommands[cmd.commandId]" class="bt-cmd-body">
                <p class="bt-muted-note break-all">{{ cmd.checkout }} · {{ cmd.branch ?? '分离 HEAD' }} · {{ cmd.head }}</p>
                <p v-if="cmd.reason" class="bt-muted-note">{{ cmd.reason }}</p>
                <p v-if="cmd.restricted" class="bt-muted-note">当前查阅权限受限，命令输出已收起。</p>
                <template v-else-if="cmd.output">
                  <div class="bt-code-toolbar">
                    <span class="bt-muted-inline">{{ cmd.masked ? '已脱敏' : '' }}{{ cmd.truncated ? ' · 已截断' : '' }}</span>
                    <button type="button" class="bt-copy-btn" @click="copyText(`cmd-${cmd.commandId}`, cleanCommandLog(cmd.output))">
                      <Check v-if="copiedKey === `cmd-${cmd.commandId}`" :size="12" aria-hidden="true" />
                      <Copy v-else :size="12" aria-hidden="true" />
                      {{ copiedKey === `cmd-${cmd.commandId}` ? '已复制' : '复制输出' }}
                    </button>
                  </div>
                  <pre class="bt-code-block">{{ cleanCommandLog(cmd.output) }}</pre>
                </template>
              </div>
            </li>
          </ul>
        </section>

        <!-- Plan & Questions -->
        <section v-if="trace.plan?.length || trace.questions?.length" class="bt-card">
          <h4 class="bt-card-title">关联计划与问题</h4>
          <ul v-if="trace.plan?.length" class="bt-bullet-list">
            <li v-for="(step, idx) in trace.plan" :key="idx">
              [{{ step.status === 'completed' ? '已完成' : step.status === 'inProgress' ? '进行中' : '待执行' }}] {{ step.title }}
            </li>
          </ul>
          <ul v-if="trace.questions?.length" class="bt-bullet-list mt-2">
            <li v-for="q in trace.questions" :key="q.id">
              <strong>问题：</strong>{{ q.prompt }}（{{ q.state === 'answered' ? '已答复' : q.state === 'open' ? '待答复' : '已关闭' }}）
            </li>
          </ul>
        </section>
      </template>
    </div>
  </aside>
</template>
