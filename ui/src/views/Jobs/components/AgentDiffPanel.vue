<script setup lang="ts">
import LoadingIndicator from '@/components/LoadingIndicator.vue'
import LoadingSkeleton from '@/components/LoadingSkeleton.vue'
import { computed, onBeforeUnmount, shallowRef, useId, watch } from 'vue'
import { useSessionStorage } from '@vueuse/core'
import { Button } from '@/components/ui/button'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Empty, EmptyDescription } from '@/components/ui/empty'
import { Field, FieldLabel } from '@/components/ui/field'
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import JobDisclosure from './JobDisclosure.vue'
import {
  getAgentDiffSummary,
  getAgentDiffFile,
  getAgentAcceptance,
  acceptAgentFiles,
  verifyAgentAcceptance,
  type AcceptanceDisposition,
  type AgentAcceptance,
  type AgentFileSummary,
  type AgentDiffFile,
  type AgentDiffSummary
} from '@/services/workbench-agent'
import { ApiError, errorMessage } from '@/services/workbench'
import { readableValue, requestId } from '@/services/workbench-platform'
import { useWorkbench } from '@/hooks/useWorkbench'
import { computeLineDiff } from '@/features/assistant-conversation'
import JobReviewSurface from './JobReviewSurface.vue'
import AgentRebindPanel from './AgentRebindPanel.vue'
const props = defineProps<{
  runId: string
  jobId: string
  jobTitle: string
  direct: boolean
  archived: boolean
  running: boolean
  visible: boolean
}>()
const emit = defineEmits<{ accepted: [] }>()
const { snapshot } = useWorkbench()
const comparisonId = useId()
const fullReview = shallowRef(false)
const diff = shallowRef<AgentDiffSummary>()
const fileDetail = shallowRef<AgentDiffFile>()
const fileError = shallowRef('')
const fileReading = shallowRef(false)
const selected = shallowRef<string[]>([])
const expanded = shallowRef('')
const acknowledged = shallowRef<string[]>([])
const reading = shallowRef(false)
const accepting = shallowRef(false)
const verifying = shallowRef(false)
const readFailed = shallowRef(false)
const bindingBusy = shallowRef(false)
const error = shallowRef('')
const receiptError = shallowRef('')
const result = shallowRef<AgentAcceptance | null>()
const pendingAttempts = useSessionStorage<Record<string, string>>('yss:pi-acceptance-requests', {}, {
  writeDefaults: false, flush: 'sync'
})
const scope = computed(() => JSON.stringify([props.runId, props.jobId]))
const pendingAttempt = computed(() => pendingAttempts.value[scope.value])
const direct = computed(() => diff.value?.workspaceMode ? diff.value.workspaceMode === 'direct' : props.direct)
const archived = computed(() => props.archived || !!diff.value?.historical)
const canReceive = computed(() => !direct.value && !archived.value)
const busy = computed(() => reading.value || accepting.value || verifying.value || bindingBusy.value)
const canReview = computed(() =>
  canReceive.value && !props.running && !!diff.value?.reviewToken && !readFailed.value && !pendingAttempt.value
)
const needsVerification = new Set<AcceptanceDisposition>(['recoveryRequired', 'committedPendingCleanup', 'unverified'])
const canVerify = computed(() =>
  canReceive.value && !props.running &&
  (!!pendingAttempt.value || result.value?.projects.some(report => needsVerification.has(report.disposition)))
)
const dispositions: Record<AcceptanceDisposition, string> = {
  applied: '已接收', noWrite: '未写入', rolledBack: '已回滚', recoveryRequired: '需恢复',
  committedPendingCleanup: '已提交待清理', unverified: '结果待核实', verified: '已核对实际文件', writing: '正在接收'
}
const key = (file: AgentFileSummary) => `${file.projectId}:${file.path}`
const files = computed(() => diff.value?.files ?? [])
const chosen = computed(() => files.value.filter((file) => selectable(file) && selected.value.includes(key(file))))
const targets = computed(() => Object.entries(diff.value?.gitBaselines ?? {}))
const conflicts = computed(() => files.value.filter((file) => file.conflict).length)
function projectName(id: string) {
  return snapshot.value?.projects.find((project) => project.record.id === id)?.record.name ?? id
}
function awaitingVerification(file: AgentFileSummary) {
  return !!result.value?.projects.some(report =>
    (report.projectId === file.projectId || report.root === file.gitRoot) &&
    (needsVerification.has(report.disposition) || report.disposition === 'writing'))
}
function selectable(file: AgentFileSummary) {
  return file.pending && !awaitingVerification(file) && (!file.conflict || acknowledged.value.includes(key(file)))
}
function selectSafeFiles() {
  selected.value = files.value.filter((file) => !file.conflict && selectable(file)).map(key)
}
function selectFile(file: AgentFileSummary, checked: boolean) {
  const id = key(file)
  selected.value = checked ? [...selected.value, id] : selected.value.filter((item) => item !== id)
}
function acknowledgeFile(file: AgentFileSummary, checked: boolean) {
  const id = key(file)
  acknowledged.value = checked
    ? [...acknowledged.value, id]
    : acknowledged.value.filter((item) => item !== id)
  selectFile(file, false)
}
watch([expanded, diff, () => props.visible], ([id, preview, visible], _, onCleanup) => {
  fileDetail.value = undefined
  fileError.value = ''
  fileReading.value = false
  const token = preview?.reviewToken
  const file = visible ? preview?.files.find(file => key(file) === id) : undefined
  if (!file || !token) return
  const request = new AbortController()
  onCleanup(() => request.abort())
  fileReading.value = true
  void getAgentDiffFile(props.runId, props.jobId, token, file, true, request.signal).then(value => {
    if (!request.signal.aborted) fileDetail.value = value
  }).catch(cause => {
    if (request.signal.aborted) return
    fileError.value = errorMessage(cause)
    if (cause instanceof ApiError && cause.status === 409) {
      readFailed.value = true
      selected.value = []
      acknowledged.value = []
    }
  }).finally(() => {
    if (!request.signal.aborted) fileReading.value = false
  })
})
// Compare against the write target when available. Never display a truncated diff as a complete file.
const reviewLines = computed(() => {
  const detail = fileDetail.value
  if (!fullReview.value || !detail || detail.binary) return
  const before = canReceive.value ? detail.currentText : detail.initialText
  const after = detail.resultText
  if (before == null || after == null || before === after) return
  const diff = computeLineDiff(before, after)
  if (diff.truncated) return
  return {
    before: diff.lines.filter(line => line.oldLine !== null),
    after: diff.lines.filter(line => line.newLine !== null)
  }
})
function fileText(descriptor: AgentFileSummary['result'], content: string | null | undefined, missing: string) {
  if (!descriptor) return missing
  if (fileDetail.value?.binary) return descriptor.sha256
  return content ?? `正文超出预览范围 · SHA-256 ${descriptor.sha256}`
}
function fileVersions(file: AgentFileSummary, detail: AgentDiffFile) {
  const lines = reviewLines.value
  const versions = [{
    label: '运行起点',
    content: fileText(file.initial, detail.initialText, '文件不存在'),
    lines: canReceive.value ? undefined : lines?.before
  }]
  if (canReceive.value) versions.push({
    label: '原工程当前内容',
    content: fileText(file.current, detail.currentText, '文件不存在'),
    lines: lines?.before
  })
  versions.push({
    label: direct.value ? '本轮结束' : '运行结果',
    content: fileText(file.result, detail.resultText, '文件已删除'),
    lines: lines?.after
  })
  return versions
}
let generation = 0
let acceptGeneration = 0
function clearPending(scopeKey: string, attempt?: string) {
  if (attempt && pendingAttempts.value[scopeKey] === attempt) delete pendingAttempts.value[scopeKey]
}
function readReceipt(own: number) {
  if (!canReceive.value || props.running) return
  const attempt = pendingAttempt.value
  const scopeKey = scope.value
  return getAgentAcceptance(props.runId, attempt).then((value) => {
    if (own !== generation || scopeKey !== scope.value) return
    result.value = value?.notReceived ? null : value
    receiptError.value = ''
    if (attempt && value?.attemptId === attempt && !value.projects.some(report => report.disposition === 'writing')) {
      clearPending(scopeKey, attempt)
    }
  }).catch((cause) => {
    if (own === generation) receiptError.value = errorMessage(cause)
  })
}
function resetChoice() {
  selected.value = []
  acknowledged.value = []
  expanded.value = ''
}
watch([accepting, verifying], ([writing, checking]) => {
  if (!fullReview.value || writing || checking) return
  const target = error.value ? 'error' : receiptError.value ? 'receipt-error' : 'receipt'
  document.getElementById(`${comparisonId}-${target}`)?.focus()
}, { flush: 'post' })
watch(fullReview, (open) => {
  if (!open) resetChoice()
})
function clearReview() {
  diff.value = undefined
  resetChoice()
  readFailed.value = false
}
async function refresh(resetSelection = false) {
  if (reading.value || (direct.value && props.running)) return
  const own = ++generation
  reading.value = true
  error.value = ''
  try {
    const value = await getAgentDiffSummary(props.runId, props.jobId)
    if (own !== generation) return
    if (!value.reviewToken) throw new Error('服务端未提供审阅版本，请刷新工作台后重新读取差异。')
    if (resetSelection || diff.value?.reviewToken !== value.reviewToken) {
      selected.value = []
      acknowledged.value = []
    }
    if (!value.files.some((file) => key(file) === expanded.value)) expanded.value = ''
    diff.value = value
    readFailed.value = false
  } catch (cause) {
    if (own === generation) {
      error.value = errorMessage(cause)
      readFailed.value = true
    }
  } finally {
    if (own === generation) await readReceipt(own)
    if (own === generation) reading.value = false
  }
}
watch(
  () => [props.runId, props.jobId, props.archived, props.running],
  () => {
    // A running view and a finished snapshot use different review baselines.
    fullReview.value = false
    generation++
    acceptGeneration++
    clearReview()
    error.value = ''
    receiptError.value = ''
    result.value = undefined
    reading.value = false
    accepting.value = false
    verifying.value = false
    if (props.visible) void refresh()
  },
  { immediate: true }
)
watch(
  () => props.visible,
  (visible) => {
    if (!visible) {
      fullReview.value = false
      resetChoice()
    } else if (!busy.value) void refresh(true)
  }
)
onBeforeUnmount(() => {
  generation++
  acceptGeneration++
})
function bindingUpdated() {
  result.value = undefined
  clearReview()
  void refresh()
}
async function accept() {
  const reviewed = diff.value
  if (busy.value || !canReview.value || !reviewed || !chosen.value.length) return
  const reviewedFiles = chosen.value
  const own = ++acceptGeneration
  const scopeKey = scope.value
  const attempt = requestId()
  accepting.value = true
  pendingAttempts.value[scopeKey] = attempt
  error.value = ''
  try {
    const value = await acceptAgentFiles(props.runId, reviewed.reviewToken, reviewedFiles, props.jobId, attempt)
    clearPending(scopeKey, attempt)
    if (own !== acceptGeneration) return
    result.value = value
    emit('accepted')
    await refresh(true)
  } catch (cause) {
    const rejected = cause instanceof ApiError && cause.status >= 400 && cause.status < 500 &&
      cause.status !== 408 && !cause.context.acceptanceUnverified
    if (rejected) clearPending(scopeKey, attempt)
    if (own !== acceptGeneration) return
    if (rejected && cause.status === 409) {
      await refresh(true)
      if (own !== acceptGeneration) return
      error.value = readFailed.value
        ? `审阅版本已变化，重新读取差异失败。${error.value}`
        : '审阅版本已变化，已重新读取差异。请核对目标分支与文件后重新选择。'
    } else {
      error.value = rejected ? errorMessage(cause) : '接收结果待核实。'
      if (!rejected) await readReceipt(generation)
    }
  } finally {
    if (own === acceptGeneration) accepting.value = false
  }
}
async function verify() {
  if (busy.value || !canVerify.value) return
  verifying.value = true
  const own = ++acceptGeneration
  const scopeKey = scope.value
  const attempt = pendingAttempt.value
  try {
    const value = await verifyAgentAcceptance(props.runId, props.jobId, attempt)
    if (value?.attemptId === attempt) clearPending(scopeKey, attempt)
    if (own !== acceptGeneration) return
    result.value = value?.notReceived ? null : value
    receiptError.value = ''
    await refresh(true)
    if (own === acceptGeneration && value?.notReceived) error.value = '本次接收未受理，请重新核对后提交。'
  } catch (cause) {
    if (own === acceptGeneration) receiptError.value = errorMessage(cause)
  } finally {
    if (own === acceptGeneration) verifying.value = false
  }
}
</script>
<template>
  <JobReviewSurface
    v-model="fullReview"
    :title="direct ? '运行期间的文件变化' : '变更文件'"
    :job-title="jobTitle"
    :locked="accepting || verifying || bindingBusy"
    :available="!!diff && visible"
  >
    <template v-if="targets.length" #context>
      <span v-for="[root, baseline] in targets" :key="root" class="review-target">
        {{ root }} · {{ baseline.branch?.replace(/^refs\/heads\//, '') || '分离 HEAD' }} · HEAD {{ baseline.head.slice(0, 12) }}
      </span>
    </template>
    <template #refresh>
      <Button type="button" variant="outline" :aria-disabled="busy || (direct && running)" @click="!busy && refresh()">
        重新读取差异
      </Button>
    </template>
    <Alert v-if="error" :id="`${comparisonId}-error`" tabindex="-1" variant="destructive" class="notice error">
      <AlertDescription class="text-current">
        <p>{{ error }}</p>
        <p v-if="readFailed && diff">{{ direct ? '当前显示上次读取的差异。' : '当前显示上次读取的差异，请重新读取后再接收文件。' }}</p>
      </AlertDescription>
    </Alert>
    <AgentRebindPanel
      v-if="canReceive"
      :key="runId"
      :run-id="runId"
      :busy="reading || accepting || verifying || running || !!pendingAttempt"
      @busy="bindingBusy = $event"
      @rebound="bindingUpdated"
    />
    <LoadingSkeleton v-if="reading && !diff && !accepting" variant="table" :rows="4" label="正在读取变更文件" />
    <Alert v-if="running" role="status" class="notice">
      <AlertDescription class="text-current">{{ direct ? '运行结束后可查看运行期间的文件变化。' : '正在展示隔离工作区的变更。运行结束后可接收文件。' }}</AlertDescription>
    </Alert>
    <JobDisclosure v-if="fullReview && targets.length">
      <template #label>完整 Git 基线</template>
      <pre v-for="[root, baseline] in targets" :key="root">{{ root }} · {{ readableValue(baseline) }}</pre>
    </JobDisclosure>
    <Card v-else-if="targets.length" class="accept-targets gap-2 py-4 shadow-none">
      <CardHeader class="px-4"><CardTitle>{{ direct ? '运行基线' : '接收目标' }}</CardTitle></CardHeader>
      <CardContent class="px-4">
        <dl>
          <div v-for="[root, baseline] in targets" :key="root">
            <dt>{{ root }}</dt>
            <dd>
              {{ baseline.branch ? baseline.branch.replace(/^refs\/heads\//, '') : '分离 HEAD' }}
              <span class="path-text">· HEAD {{ baseline.head.slice(0, 12) }}</span>
              <JobDisclosure>
                <template #label>完整 Git 基线</template>
                <pre>{{ readableValue(baseline) }}</pre>
              </JobDisclosure>
            </dd>
          </div>
        </dl>
      </CardContent>
    </Card>
    <div v-if="files.length" class="diff-toolbar">
      <span
        >{{ files.length }} 个文件<span v-if="!direct && conflicts">
          · {{ conflicts }} 项需要核对冲突</span
        ></span
      >
      <div v-if="canReceive" class="inline-actions">
        <Button type="button" variant="ghost" :disabled="busy || running || !canReview" @click="selectSafeFiles"
          >选择无冲突文件</Button
        >
        <Button
          type="button"
          variant="ghost"
          :disabled="busy || !selected.length"
          @click="selected = []"
          >清空选择</Button
        >
      </div>
    </div>
    <div v-if="diff" class="diff-results" :class="{ 'full-review': fullReview }">
      <div
        v-if="files.length"
        class="file-scroll"
        tabindex="0"
        role="region"
        aria-label="变更文件列表"
        :aria-busy="reading || accepting"
      >
        <Table class="files-table">
          <TableCaption class="sr-only">
            {{ direct ? '运行期间的文件变化' : '可审阅的文件变更与冲突状态' }}
          </TableCaption>
          <TableHeader>
            <TableRow>
              <TableHead v-if="canReceive" scope="col" class="select-col">选择</TableHead>
              <TableHead scope="col">文件</TableHead>
              <TableHead scope="col">工程</TableHead>
              <TableHead scope="col">变更</TableHead>
              <TableHead v-if="!direct" scope="col">核对状态</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <template v-for="(file, index) in files" :key="key(file)">
              <TableRow>
                <TableCell v-if="canReceive" class="select-col">
                  <Checkbox
                    :model-value="selected.includes(key(file))"
                    @update:model-value="selectFile(file, $event === true)"
                    :aria-label="`选择 ${file.path}`"
                    :disabled="busy || !canReview || !selectable(file)"
                  />
                </TableCell>
                <TableHead scope="row">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    class="file-trigger"
                    :aria-expanded="expanded === key(file)"
                    :aria-controls="`${comparisonId}-${index}`"
                    @click="expanded = expanded === key(file) ? '' : key(file)"
                  >
                    <span aria-hidden="true">{{ expanded === key(file) ? '▾' : '▸' }}</span>
                    <span>{{ file.path }}</span>
                  </Button>
                </TableHead>
                <TableCell>{{ projectName(file.projectId) }}</TableCell>
                <TableCell>{{ file.result ? (file.initial ? '修改' : '新增') : '删除' }}</TableCell>
                <TableCell v-if="!direct">
                  <Badge
                    :variant="file.conflict && !acknowledged.includes(key(file)) ? 'destructive' : 'secondary'"
                  >
                    {{ file.accepted ? '已接收' : file.contentMatches ? '内容一致' :
                      file.conflict ? (acknowledged.includes(key(file)) ? '冲突已核对' : '有冲突') :
                      file.pending ? '待接收' : '已留存' }}
                  </Badge>
                </TableCell>
              </TableRow>
              <TableRow v-show="expanded === key(file)" :id="`${comparisonId}-${index}`">
                <TableCell v-if="expanded === key(file)" :colspan="canReceive ? 5 : direct ? 3 : 4" class="comparison">
                  <div class="comparison-content">
                    <Alert v-if="!direct && file.conflict" role="note" class="notice warning">
                      <AlertDescription class="text-current">原工程与运行基线已有差异，请核对原工程当前内容和运行结果。</AlertDescription>
                    </Alert>
                    <LoadingSkeleton v-if="fileReading" variant="detail" label="正在读取文件差异" />
                    <p v-if="fileError" class="warning-text" role="alert">{{ fileError }}</p>
                    <p v-if="fileDetail?.binary" class="muted">二进制文件 · SHA-256</p>
                    <div v-if="fileDetail" class="three-way">
                      <section v-for="version in fileVersions(file, fileDetail)" :key="version.label">
                        <h3>{{ version.label }}</h3>
                        <pre v-if="version.lines" tabindex="0" role="region" :aria-label="version.label" class="changes"><span
                          v-for="(line, n) in version.lines"
                          :key="n"
                          :data-kind="line.kind"
                        >{{ line.text }}</span></pre>
                        <pre v-else tabindex="0" role="region" :aria-label="version.label">{{ version.content }}</pre>
                      </section>
                    </div>
                    <Field v-if="canReceive && file.conflict" orientation="horizontal" class="conflict-check">
                      <Checkbox
                        :id="`${comparisonId}-ack-${index}`"
                        :model-value="acknowledged.includes(key(file))"
                        :disabled="busy || !canReview || !fileDetail"
                        @update:model-value="acknowledgeFile(file, $event === true)"
                      />
                      <FieldLabel :for="`${comparisonId}-ack-${index}`">
                        我已核对冲突，可用运行结果更新此文件
                      </FieldLabel>
                    </Field>
                  </div>
                </TableCell>
              </TableRow>
            </template>
          </TableBody>
        </Table>
      </div>
      <Empty v-if="!files.length" class="p-5">
        <EmptyDescription>本轮没有文件变更</EmptyDescription>
      </Empty>
      <LoadingIndicator :active="reading && !accepting" placement="overlay" label="正在重新读取差异" />
    </div>
    <template #actions>
      <div v-if="canReceive" class="form-actions">
        <Button
          type="button"
          :disabled="busy || !canReview || !chosen.length"
          @click="accept"
        >
          <LoadingIndicator :active="accepting" />
          {{ accepting ? '正在接收…' : `接收选中文件（${chosen.length}）` }}
        </Button>
        <Button v-if="canVerify" type="button" variant="outline" :disabled="busy" @click="verify">
          <LoadingIndicator :active="verifying" />
          核实接收结果
        </Button>
      </div>
    </template>
    <p v-if="receiptError" :id="`${comparisonId}-receipt-error`" tabindex="-1" class="warning-text" role="alert">{{ receiptError }}</p>
    <section v-if="canReceive && result" :id="`${comparisonId}-receipt`" tabindex="-1" class="acceptance-result" aria-label="最近接收结果">
      <h3>最近接收结果</h3>
      <p
        v-for="project in result.projects"
        :key="project.projectId || project.root"
        :class="{ 'warning-text': project.status === 'failed' }"
      >
        {{ project.projectId ? projectName(project.projectId) : project.root }} · {{ dispositions[project.disposition] }}
        <span v-if="project.error?.message">· {{ project.error.message }}</span>
        <span v-if="project.verificationError">· {{ project.verificationError }}</span>
      </p>
      <Alert v-if="result.refreshError" class="notice warning">
        <AlertDescription class="text-current">
          文件接收已记录，Spec 刷新遇到问题。{{ result.refreshError.message }}
        </AlertDescription>
      </Alert>
      <JobDisclosure class="result-details">
        <template #label>完整接收回执</template>
        <pre>{{ readableValue(result) }}</pre>
      </JobDisclosure>
    </section>
  </JobReviewSurface>
</template>
<style scoped>
@container (width >= 780px) {
  .comparison-content .three-way:has(> section:nth-child(3)) { grid-template-columns: repeat(3, minmax(0, 1fr)); }
}
@container (width < 780px) {
  .comparison-content .three-way { grid-template-columns: minmax(0, 1fr); }
}
.three-way pre {
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}
.full-review .file-scroll {
  max-height: none;
  overscroll-behavior-y: auto;
}
.full-review .files-table .comparison {
  background: var(--workbench-glass-pane);
  padding-inline: 0;
}
.full-review .comparison-content {
  inset-inline-start: 0;
  max-inline-size: min(100%, 100cqi);
}
.full-review .three-way > section {
  padding: 0;
  margin-top: 10px;
  border: 1px solid var(--yss-colors-border);
  border-radius: 10px;
  overflow: clip;
}
.full-review .three-way h3 {
  padding: 10px 12px;
  color: var(--yss-colors-text-title);
  background: #f1f5fb;
}
.full-review .three-way pre {
  padding: 8px 12px;
  margin: 0;
  max-height: 45vh;
  overflow: auto;
  line-height: 1.75;
  font-size: 12px;
}
.full-review .three-way pre:focus-visible { outline-offset: -3px; }
.changes span {
  display: block;
  min-height: 1lh;
  margin-inline: -12px;
  padding-inline: 12px;
}
.changes [data-kind='added'] { color: #156443; background: #e2f7ea; }
.changes [data-kind='removed'] { color: #9e3036; background: #ffebed; }
.changes [data-kind='added']::before { content: '+ '; }
.changes [data-kind='removed']::before { content: '− '; }
.review-target { display: block; }
.review-target + .review-target { margin-top: 3px; }
.section-heading button[aria-disabled='true'] {
  opacity: 0.65;
}
.accept-targets {
  margin: 18px 0;
  background: var(--brand-color-bg-layout);
}
.accept-targets dl {
  margin: 8px 0 0;
}
.accept-targets dl > div + div {
  margin-top: 12px;
}
.accept-targets dt {
  font-size: 12px;
  overflow-wrap: anywhere;
}
.accept-targets dd {
  margin: 4px 0 0;
  color: #62666c;
  overflow-wrap: anywhere;
}
.diff-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  padding-block: 10px;
  border-bottom: 1px solid var(--yss-colors-border);
}
.diff-results {
  position: relative;
}
.file-scroll {
  overflow: auto;
  max-height: 65vh;
  overscroll-behavior: contain;
  container-type: inline-size;
}
.files-table {
  width: 100%;
  min-width: 660px;
  border-spacing: 0;
  font-size: 13px;
}
.files-table th,
.files-table td {
  padding: 6px 10px;
  height: 40px;
  text-align: left;
  font-weight: 400;
  border-bottom: 1px solid var(--yss-colors-border);
}
.files-table thead th {
  position: sticky;
  top: 0;
  background: #f7f8fa;
  z-index: 1;
  color: var(--brand-color-text-secondary);
}
.files-table .select-col {
  width: 52px;
  text-align: center;
}
.files-table td {
  white-space: nowrap;
}
.file-trigger {
  display: flex;
  align-items: center;
  justify-content: flex-start;
  gap: 8px;
  text-align: left;
  white-space: normal;
  overflow-wrap: anywhere;
  max-width: 100%;
  height: auto;
  min-height: 32px;
  cursor: pointer;
}
.files-table .comparison {
  white-space: normal;
  background: #f7f8fa;
  padding: 12px 16px;
}
.comparison-content {
  position: sticky;
  inset-inline-start: 16px;
  max-inline-size: min(100%, calc(100cqi - 32px));
}
.conflict-check {
  margin-top: 12px;
}
.conflict-check label {
  cursor: pointer;
  min-height: var(--yss-control-min-height);
  align-items: center;
}
@media (width < 720px) {
  .file-trigger {
    min-height: 44px;
  }
}
.acceptance-result {
  margin-top: 16px;
  padding-top: 16px;
  border-top: 1px solid var(--yss-colors-border);
}
.acceptance-result h3 {
  font-size: 14px;
  margin-bottom: 10px;
}
.acceptance-result p {
  overflow-wrap: anywhere;
}
</style>
