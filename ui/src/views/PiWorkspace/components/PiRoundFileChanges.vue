<script setup lang="ts">
import { computed, shallowRef, watch } from 'vue'
import { ArrowUpRight, ChevronRight, FileDiff } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { getAgentRoundFileChanges, type AgentRoundFileOutcome } from '@/services/workbench-agent'

const props = defineProps<{
  runId: string
  jobId: string
  ready: boolean
  canReview?: boolean
  direct?: boolean
  summaryOnly?: boolean
  refreshKey?: string
  projectNames: Record<string, string>
}>()
const emit = defineEmits<{ review: [projectId?: string, path?: string] }>()

const outcome = shallowRef<AgentRoundFileOutcome>()
const files = computed(() => outcome.value?.files ?? [])
const knownWrites = computed(() => files.value.filter(file => file.source === 'agent').length)
const unknownSource = computed(() => files.value.some(file => file.source === 'unknown'))
const acceptedFiles = computed(() => files.value.filter(file => file.source === 'accepted').length)
const fileHeading = computed(() => props.direct === false
  ? (acceptedFiles.value && acceptedFiles.value === files.value.length ? '隔离成果已接收' : '隔离成果待审阅')
  : knownWrites.value
  ? `已编辑 ${knownWrites.value} 个文件` : unknownSource.value ? '原工程检测到文件差异 · 来源待核对' : `已检测到 ${files.value.length} 个文件变更`)
const failed = shallowRef(false)
const retry = shallowRef(0)
const previewCount = 3
const projectCount = computed(() => new Set(files.value.map((file) => file.projectId)).size)
const groups = computed(() => [
  { more: false, files: files.value.slice(0, previewCount) },
  { more: true, files: files.value.slice(previewCount) }
])
const kindLabel = { added: '新增', removed: '删除', modified: '修改' }
watch([() => props.runId, () => props.jobId, () => props.ready, () => props.canReview, () => props.refreshKey, retry],
  ([runId, jobId, ready], previous, onCleanup) => {
    if (!previous || previous[0] !== runId || previous[1] !== jobId) outcome.value = undefined
    if (!ready) return
    const request = new AbortController()
    onCleanup(() => request.abort())
    failed.value = false
    void getAgentRoundFileChanges(runId, jobId, request.signal).then((result) => {
      if (request.signal.aborted || result.jobId !== jobId) return
      outcome.value = result
    }).catch(() => {
      if (!request.signal.aborted) failed.value = true
    })
  }, { immediate: true })
</script>

<template>
  <details v-if="outcome?.writeFailures?.length" class="changes-error">
    <summary class="cursor-pointer">写入失败 · {{ outcome.writeFailures.length }} 项</summary>
    <ul class="ps-4">
      <li v-for="(failure, index) in outcome.writeFailures" :key="index">
        <span v-if="failure.path">{{ failure.path }} · </span>{{ failure.reason || '工具报告写入失败' }}
      </li>
    </ul>
  </details>
  <p v-if="summaryOnly && files.length" class="changes-error" role="status">
    {{ fileHeading }}<template v-if="unknownSource && knownWrites"> · 另有文件差异来源待核对</template>
  </p>
  <section v-else-if="files.length" class="file-changes" aria-label="本轮文件变更">
    <header class="file-changes-header">
      <span class="file-changes-icon"><FileDiff :size="17" aria-hidden="true" /></span>
      <h3>{{ fileHeading }}</h3>
      <Button v-if="canReview !== false && files.some(file => file.canReview !== false)" type="button" size="sm" variant="outline" class="review-changes" @click="emit('review')">
        查看变更 <ArrowUpRight :size="14" aria-hidden="true" />
      </Button>
    </header>
    <template v-for="group in groups" :key="String(group.more)">
      <component :is="group.more ? 'details' : 'div'" v-if="group.files.length" class="changes-group">
        <summary v-if="group.more" class="more-changes">
          <ChevronRight :size="14" aria-hidden="true" />
          <span class="more-label">再显示 {{ group.files.length }} 个文件</span>
          <span class="less-label">收起其余文件</span>
        </summary>
        <ul class="changed-files">
          <li v-for="file in group.files" :key="JSON.stringify([file.projectId, file.path])">
            <component :is="canReview !== false && file.canReview !== false ? 'button' : 'span'"
              :type="canReview !== false && file.canReview !== false ? 'button' : undefined"
              class="changed-file" @click="canReview !== false && file.canReview !== false && emit('review', file.projectId, file.path)">
              <span class="changed-path">
                <small v-if="projectCount > 1">{{ projectNames[file.projectId] ?? file.projectId }}</small>
                {{ file.path }}<small v-if="file.source === 'unknown' && knownWrites">来源待核对</small>
                <small v-if="file.source === 'accepted' && acceptedFiles < files.length">已接收</small>
              </span>
              <span v-if="file.lineChanges" class="change-stats">
                <span class="sr-only">新增 {{ file.lineChanges.additions }} 行，删除 {{ file.lineChanges.deletions }} 行</span>
                <span class="lines-added" aria-hidden="true">+{{ file.lineChanges.additions }}</span>
                <span class="lines-removed" aria-hidden="true">−{{ file.lineChanges.deletions }}</span>
              </span>
              <span v-else class="change-stats">{{ kindLabel[file.kind] }}</span>
            </component>
          </li>
        </ul>
      </component>
    </template>
  </section>
  <p v-else-if="outcome?.basis === 'frozen'" class="changes-error" role="status">本轮无文件改动</p>
  <p v-else-if="outcome?.basis === 'pending'" class="changes-error" role="status">
    结果待核对<template v-if="outcome.reason"> · {{ outcome.reason }}</template>
    <Button type="button" variant="ghost" size="sm" @click="retry++">重试</Button>
  </p>
  <p v-else-if="failed" class="changes-error" role="status">
    结果待核对 · 文件变更暂不可读
    <Button type="button" variant="ghost" size="sm" @click="retry++">重试</Button>
  </p>
</template>

<style scoped>
.file-changes {
  min-width: 0; color: var(--foreground); background: var(--card);
  border: 1px solid var(--border); border-radius: 12px; overflow: hidden;
}
.file-changes-header {
  display: flex; align-items: center; flex-wrap: wrap; gap: 8px 10px; min-width: 0;
  padding: 9px 12px; background: color-mix(in srgb, var(--card), var(--muted) 55%);
  border-bottom: 1px solid var(--border);
}
.file-changes-icon {
  display: grid; place-items: center; flex: none; width: 30px; height: 30px;
  border-radius: 8px; color: var(--pi-ink); background: color-mix(in srgb, var(--pi-ink) 9%, var(--card));
}
.file-changes-header h3 { flex: 1; margin: 0; font-size: 14px; font-weight: 650; }
.review-changes { margin-inline-start: auto; box-shadow: none; }
.changed-files { list-style: none; margin: 0; padding: 4px 0; }
.changed-file {
  display: flex; align-items: baseline; gap: 8px 16px; width: 100%; min-height: 34px; padding: 7px 12px;
  text-align: start; font-size: 13px; cursor: pointer;
}
.changed-file:hover, .more-changes:hover { background: var(--accent); }
.changed-file:focus-visible, .more-changes:focus-visible { outline: 2px solid var(--primary); outline-offset: -2px; }
.changed-path { min-width: 0; flex: 1; overflow-wrap: anywhere; }
.changed-path small { display: block; color: var(--muted-foreground); font-size: 11px; }
.change-stats { display: inline-flex; flex: none; gap: 8px; color: var(--muted-foreground); font-variant-numeric: tabular-nums; }
.lines-added { color: var(--brand-color-text-success, #237953); }
.lines-removed { color: var(--brand-color-text-danger, #a7373a); }
.more-changes {
  display: flex; align-items: center; gap: 6px; min-height: 34px; padding: 5px 10px; list-style: none;
  border-top: 1px solid var(--border); color: var(--muted-foreground); font-size: 12px; cursor: pointer;
}
.more-changes::-webkit-details-marker { display: none; }
.changes-group[open] > .more-changes svg { transform: rotate(90deg); }
.less-label, .changes-group[open] > .more-changes .more-label { display: none; }
.changes-group[open] > .more-changes .less-label { display: inline; }
.changes-error { color: var(--muted-foreground); font-size: 12px; }
@media (width < 720px), (pointer: coarse) {
  .changed-file, .review-changes, .more-changes { min-height: 44px; }
}
</style>
