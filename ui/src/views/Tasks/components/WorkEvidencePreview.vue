<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { localTime } from '@/features/acceptance-board'
import { RefreshCw } from '@lucide/vue'
import type { Inspection } from '@yss/protocol/board-progress'
import type { Work } from '@yss/protocol/acceptance-board'
import { readProgress } from '@/services/acceptance-board'
import type { Reader } from '@/services/spec-reader'
import { currentPreview, previewLabels } from '../schemas/evidence-preview'

const props = defineProps<{
  task: Work
  reader: Reader
  excluded?: Set<string>
  page?: { inspection?: Inspection[]; reading: boolean; unavailable: boolean }
}>()
const emit = defineEmits<{ refresh: [] }>()
const other = shallowRef<Inspection[]>()
const loading = ref(false)
const retry = ref(0)
const sameEdition = computed(() => !!props.reader.version && props.reader.specId === props.task.scope?.spec &&
  props.reader.version === props.task.scope.version)
// Tasks can be opened without selecting their Spec. In that case read its
// ledger once, without switching the board, polling it or receiving a grant.
watch(() => props.page || !sameEdition.value ? '' :
  JSON.stringify([props.task.id, props.task.revision, props.reader.specId, props.reader.version, retry.value]),
  async (key, _, cleanup) => {
    other.value = undefined
    loading.value = !!key
    if (!key || !props.reader.version) return
    const request = new AbortController()
    cleanup(() => request.abort())
    try {
      const view = await readProgress(props.reader.specId, props.reader.version, request.signal)
      if (!request.signal.aborted) other.value = view.inspection
    } catch {
      if (!request.signal.aborted) other.value = undefined
    } finally {
      if (!request.signal.aborted) loading.value = false
    }
  }, { immediate: true, flush: 'sync' })
const busy = computed(() => props.page?.reading ?? loading.value)
const items = computed(() => {
  if (!sameEdition.value || props.page?.unavailable) return []
  const inventory = new Map((props.page ? props.page.inspection : other.value)?.map(i => [i.clause, i]))
  const clauses = new Map(props.reader.acs.map(c => [c.id, c]))
  return (props.task.scope?.clauses ?? []).flatMap(id => {
    if (props.excluded?.has(id)) return []
    const hint = currentPreview(props.task, inventory.get(id))
    const clause = clauses.get(id)
    return hint && clause ? [{ id, title: clause.title, requirements: [...new Set(clause.frRefs)], ...hint }] : []
  })
})
// Show a shared reason and provenance once. Every AC keeps its own record.
function bySource(rows: typeof items.value) {
  const sections = new Map<string, { key: string; reason: string; source: typeof rows[number]['source']; rows: typeof rows }>()
  for (const row of rows) {
    const source = row.source
    const key = JSON.stringify([row.reason, source?.number, source?.version, source?.at,
      source?.file, source?.original, source?.current])
    const section = sections.get(key) ?? { key, reason: row.reason, source, rows: [] as typeof rows }
    section.rows.push(row)
    sections.set(key, section)
  }
  return [...sections.values()]
}
const groups = computed(() => {
  const buckets = new Map<string, typeof items.value>()
  for (const item of items.value) {
    const list = buckets.get(item.state) ?? []
    list.push(item)
    buckets.set(item.state, list)
  }
  return Object.entries(previewLabels).flatMap(([state, label]) => {
    const rows = buckets.get(state)
    return rows ? [{ state, label, count: rows.length, sections: bySource(rows) }] : []
  })
})
function refresh() {
  if (props.page) emit('refresh')
  else retry.value++
}
</script>

<template>
  <section class="evidence-preview" aria-label="验收预览" :aria-busy="busy">
    <div v-if="!excluded?.size" class="preview-head">
      <b>验收预览</b>
      <span v-if="items.length" role="status">
        {{ groups.map(g => g.label + '\u00a0' + g.count).join('　') }}
      </span>
      <button type="button" class="accent" :disabled="busy" aria-label="刷新验收预览" @click="refresh">
        <RefreshCw aria-hidden="true" />{{ busy ? '刷新中' : '刷新' }}
      </button>
    </div>
    <small v-if="!items.length" role="status">{{ busy ? '正在核对依据…' : '暂时无法核实本版范围，请刷新或核对原任务。' }}</small>
    <template v-else>
      <small v-if="!excluded?.size">{{ task.stage==='等待中' ? '继续处理并完成任务后，可核对实测。' : '完成任务后可逐条核对，采信后计入实测进度。' }}共享条件只计一次，预览不启动测试。</small>
      <p v-if="items.length + (excluded?.size ?? 0) !== task.scope?.clauses.length" class="warn">部分条款无法预览，请回到原任务核对。</p>
      <details v-for="g in groups" :key="g.state" :open="g.state === 'affected' || g.state === 'verify'">
        <summary>{{ g.label }} · {{ g.count }} 条</summary>
        <div v-for="part in g.sections" :key="part.key" class="preview-reason">
          <span>{{ part.reason }}</span>
          <template v-if="part.source">
            <small>任务 #{{ part.source.number }} · 规格 {{ part.source.version.slice(0, 12) }}
              <time :datetime="part.source.at"> · {{ localTime(part.source.at) }}</time>
            </small>
            <small v-if="part.source.original">原核对 {{ part.source.original.slice(0, 12) }} · 当前 {{ part.source.current?.slice(0, 12) }}</small>
            <small>{{ part.source.file }}</small>
          </template>
          <ul>
            <li v-for="row in part.rows" :key="row.id">
              <b>{{ row.id }}　{{ row.title }}</b>
              <small v-if="row.requirements.length">{{ row.requirements.length > 1 ? '共享需求' : '对应需求' }} · {{ row.requirements.join('、') }}</small>
              <small v-if="row.source">记录 {{ row.source.record }}</small>
            </li>
          </ul>
        </div>
      </details>
    </template>
  </section>
</template>

<style scoped>
.evidence-preview { min-width: 0; display: grid; gap: 5px; font-size: 13px; overflow-wrap: anywhere; }
.preview-head { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; gap: 4px 10px; align-items: center; }
.preview-head span { word-break: keep-all; text-wrap: balance; }
.preview-head b { font-size: 14px; }
.preview-head button { grid-column: 3; display: inline-flex; align-items: center; gap: 4px; margin-inline-start: auto; min-height: 30px; }
.preview-head svg { width: 14px; height: 14px; }
.evidence-preview small { color: var(--acb-muted); font-size: 12px; }
.evidence-preview details { min-width: 0; background: var(--acb-tint); border-radius: 7px; padding: 0 10px; }
.evidence-preview summary { min-height: 32px; padding-block: 6px; cursor: pointer; font-weight: 550; }
.preview-reason { display: grid; gap: 2px; padding-block: 8px; }
.preview-reason + .preview-reason { border-top: 1px solid var(--acb-line); }
.evidence-preview ul { display: grid; gap: 5px; padding: 0; margin: 3px 0 0; list-style: none; }
.evidence-preview li { display: grid; gap: 2px; }
.evidence-preview li b { font-weight: 500; }
@media (width < 720px), (pointer: coarse) {
  .preview-head button, .evidence-preview summary { min-height: 44px; }
}
</style>
