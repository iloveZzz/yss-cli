<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import DockedModalDialog from '@/components/DockedModalDialog.vue'
import { SourcePreview } from '@/features/document-viewer'
import { readSpec, type Reader, type SourceMention } from '@/services/spec-reader'
import { loadDocument, loadSource, type SourceDocument } from '@/services/workbench'

const props = defineProps<{ doc: Reader; team: boolean }>()
const row = defineModel<SourceMention>()
const open = computed({ get: () => !!row.value, set: value => { if (!value) row.value = undefined } })
const body = ref<HTMLElement>()
const document = shallowRef<SourceDocument>()
const notice = ref('')
const line = ref<number>()
const retry = ref(0)
const failed = ref(false)

// A byte-identical row may now belong to another spec, be excluded, or sit
// inside an example. Require the current reader to still identify its scope.
function relocate(fresh: SourceDocument, item: SourceMention, latest: Reader) {
  if (!item.anchorDigest) return
  const matches = latest.mentions?.filter(m =>
    m.sourceRef === item.sourceRef && m.sourceVersion === fresh.digest && m.anchorDigest === item.anchorDigest &&
    m.heading === item.heading && m.kind === item.kind && m.interaction === item.interaction &&
    m.scenario === item.scenario && m.environment === item.environment && m.excerpt === item.excerpt &&
    m.clauses.join() === item.clauses.join() && (m.excluded ?? []).join() === (item.excluded ?? []).join())
  if (matches?.length !== 1) return
  const { lineStart, lineEnd } = matches[0]!
  // A second copy outside the indexed blocks (or beyond the result limit)
  // is still ambiguous. Do not guess which occurrence the user meant.
  const text = fresh.text.replace(/\r\n/g, '\n')
  const block = text.split('\n').slice(lineStart - 1, lineEnd).join('\n').trim()
  if (block && block.length === item.anchorLength && text.indexOf(block) === text.lastIndexOf(block)) return lineStart
}

watch([row, retry, () => props.doc], async ([item,, doc], [previousItem,, previousDoc], cleanup) => {
  document.value = undefined
  line.value = undefined
  notice.value = ''
  failed.value = false
  if (!item || !doc.mentions) return
  const refreshed = item === previousItem && doc !== previousDoc
  if (item !== previousItem && !doc.mentions.some(m => m.id === item.id)) {
    row.value = undefined
    return
  }
  const controller = new AbortController()
  const signal = controller.signal
  cleanup(() => controller.abort())
  try {
    const { specId, projectId, sourcePath } = doc
    let fresh: SourceDocument
    const currentReader = async () => {
      const next = await readSpec(specId, props.team, signal)
      if (next.specId !== specId || next.projectId !== projectId || next.sourcePath !== sourcePath ||
        !next.mentions) throw new Error()
      return next
    }
    let latest = refreshed ? doc : undefined
    if (props.team) {
      latest ??= await currentReader()
      if (latest.sourcePath !== item.sourceRef || latest.text == null || !latest.version) throw new Error()
      fresh = { specId, digest: latest.version, text: latest.text, readAt: new Date().toISOString() }
    } else {
      fresh = item.sourceRef === sourcePath ? await loadSource(specId,signal)
        : await loadDocument(specId,item.sourceRef,signal)
      if ('sourcePath' in fresh && fresh.sourcePath !== item.sourceRef) throw new Error()
    }
    if (signal.aborted) return
    if (fresh.specId !== specId) throw new Error()
    if (fresh.digest === item.sourceVersion) {
      if (latest && !latest.mentions?.some(m => m.id === item.id)) throw new Error()
      line.value = item.lineStart
    } else {
      latest ??= await currentReader()
      if (signal.aborted) return
      line.value = relocate(fresh, item, latest)
      notice.value = line.value ? '材料版本已变化，已按原句重新定位。' : '材料已变化，无法唯一确认原句及其归属。下方显示可读现文。'
    }
    document.value = fresh
  } catch {
    if (!signal.aborted) failed.value = true
  }
}, { flush: 'sync' })
</script>

<template>
  <DockedModalDialog v-model="open" :title="row?.sourceRef.split('/').at(-1) || '原文线索'" close-label="关闭原文">
    <div v-if="row" ref="body" class="mention-body">
      <p v-if="notice" class="mb-3 text-sm" role="status">{{ notice }}</p>
      <p v-if="failed" role="alert">原件暂不可读，请核对来源和权限。
        <button type="button" class="reader-link" @click="retry++">重试</button>
      </p>
      <SourcePreview v-else-if="document" spec-reader :spec-id="doc.specId" :supplied="document"
        :source-path="doc.sourcePath || row.sourceRef" :document-path="row.sourceRef"
        :source-line="line" :clause="line ? '第 ' + line + ' 行' : undefined" :scroll-container="body"
        @navigate="notice = '请从规格页打开其他材料。'" />
      <p v-else role="status">正在核对原件…</p>
    </div>
  </DockedModalDialog>
</template>

<style scoped>
.mention-body { height:100%; min-height:0; overflow:auto; padding:16px 24px; overscroll-behavior:contain }
</style>
