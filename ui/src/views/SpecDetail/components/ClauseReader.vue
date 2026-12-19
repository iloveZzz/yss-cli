<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { ArrowUpRight, BookOpenCheck, FileText, Search } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import MarkdownReading from '@/components/MarkdownReading.vue'
import type { Clause, Reader } from '@/services/spec-reader'

const props = defineProps<{ doc: Reader; focus: string; active: boolean }>()
const emit = defineEmits<{ source: [id: string]; verify: [id: string]; select: [id: string] }>()
const kind = ref<'frs' | 'acs'>(props.doc.frs.length ? 'frs' : 'acs')
const queries = ref({ frs: '', acs: '' })
const query = computed({ get: () => queries.value[kind.value], set: (v: string) => { queries.value[kind.value] = v } })
const all = computed(() => [...props.doc.frs, ...props.doc.acs])
const current = computed(() => all.value.find(c => c.id === props.focus))
const related = computed(() => !current.value ? [] : kind.value === 'acs'
  ? props.doc.frs.filter(fr => current.value!.frRefs?.includes(fr.id))
  : props.doc.acs.filter(ac => ac.frRefs?.includes(current.value!.id)))
const matches = computed(() => props.doc[kind.value].filter(row =>
  [row.id, row.title, row.summary].join(' ').toLowerCase().includes(query.value.trim().toLowerCase())))
const list = ref<HTMLElement>()
const detail = ref<HTMLElement>()
const selected = ref<HTMLElement>()
function excerpt(row: Clause) {
  if (!row.headers?.length) return row.summary || row.title
  return ['| ' + row.headers.join(' | ') + ' |', '| ' + row.headers.map(() => '---').join(' | ') + ' |', row.summary].join('\n')
}
function label(row: Clause) {
  const title = row.title.replace(row.id, '').trim()
  return title || row.summary.split('\n')[0]?.split('|').map(v => v.trim()).find(v => v && !v.includes(row.id)) || '原文'
}
function choose(next: 'frs' | 'acs') {
  if (next === kind.value) return
  kind.value = next
  emit('select', '')
}
watch([() => props.focus, () => props.doc], async () => {
  if (!current.value) return
  kind.value = props.doc.acs.includes(current.value) ? 'acs' : 'frs'
  await nextTick()
  if (!props.active) return
  selected.value = Array.from(list.value?.querySelectorAll<HTMLElement>('[data-clause]') ?? [])
    .find(el => el.dataset.clause === props.focus)
  if (selected.value && !selected.value.matches(':focus')) {
    selected.value.scrollIntoView({ block: 'nearest' })
    selected.value.focus({ preventScroll: true })
  } else if (!selected.value) detail.value?.focus()
}, { immediate: true })
</script>

<template>
  <section class="reader-panel">
    <div v-if="all.length" class="clause-tools">
      <div class="segmented" role="group" aria-label="查找范围">
        <Button size="sm" variant="ghost" :aria-pressed="kind === 'frs'" @click="choose('frs')">需求 · FR</Button>
        <Button size="sm" variant="ghost" :aria-pressed="kind === 'acs'" @click="choose('acs')">验收 · AC</Button>
      </div>
      <label class="relative min-w-0 flex-1 sm:max-w-sm">
        <Search :size="14" aria-hidden="true" class="absolute top-1/2 left-2.5 -translate-y-1/2 text-muted-foreground" />
        <Input v-model="query" type="search" class="pl-8" :placeholder="kind === 'acs' ? '查验收编号或内容' : '查需求编号或内容'"
          :aria-label="kind === 'acs' ? '查验收编号或内容' : '查需求编号或内容'" @update:model-value="emit('select', '')" />
      </label>
    </div>
    <div v-if="all.length" class="clauses">
      <div ref="list" class="clause-index" :aria-label="kind === 'acs' ? '验收列表' : '需求列表'">
        <button v-for="row in matches" :key="row.id + ':' + row.line" type="button"
          :data-clause="row.id" :aria-current="current?.id === row.id" @click="emit('select', row.id)">
          <span class="font-mono text-xs text-muted-foreground">{{ row.id }}</span>
          <span class="line-clamp-2">{{ label(row) }}</span>
        </button>
        <p v-if="!matches.length" class="muted p-4">当前范围内未找到匹配条款。</p>
      </div>
      <section ref="detail" tabindex="-1" aria-label="条款原文" class="min-w-0 p-4 sm:p-5">
        <template v-if="current">
          <div class="flex flex-wrap items-center gap-2">
            <h2 class="mr-auto font-mono text-sm font-semibold">{{ current.id }}</h2>
            <Button v-if="doc.text" variant="outline" size="sm" @click="emit('source', current.id)">
              <FileText /> 定位正文
            </Button>
            <Button size="sm" data-reader-verify @click="emit('verify', current.id)"><BookOpenCheck /> 查验证依据</Button>
          </div>
          <div class="my-4 wrap-anywhere">
            <MarkdownReading :source="excerpt(current)" mode="full" />
          </div>
          <h3 class="border-t pt-4 text-sm font-medium">{{ kind === 'frs' ? '对应验收' : '对应需求' }}</h3>
          <button v-for="row in related" :key="row.id" type="button" class="related" @click="emit('select', row.id)">
            <span class="font-mono">{{ row.id }}</span> <span class="truncate">{{ label(row) }}</span>
            <ArrowUpRight class="ml-auto shrink-0" :size="14" aria-hidden="true" />
          </button>
          <p v-if="!related.length" class="muted mt-2">原文未明确标注对应关系。</p>
        </template>
        <p v-else class="muted">{{ matches.length ? '选择一条，查看原文及对应条款。' : '可更换关键词或回到规格阅读原文。' }}</p>
      </section>
    </div>
    <div v-else class="flex flex-wrap items-center justify-center gap-3 py-10">
      <span class="muted">{{ doc.text ? '正文中没有可识别的标准条款编号。' : '当前可查的材料不含条款原文。' }}</span>
      <Button v-if="doc.text" variant="outline" @click="emit('source', '')">阅读正文</Button>
    </div>
  </section>
</template>

<style scoped>
.clause-tools { display:flex; align-items:center; gap:12px; padding:12px; border-bottom:1px solid var(--workbench-border); flex-wrap:wrap }
.clauses { display:grid; grid-template-columns:minmax(230px, 31%) minmax(0, 1fr) }
.clause-index { max-height:65vh; overflow:auto; overscroll-behavior:contain; border-right:1px solid var(--workbench-border); padding:6px }
.clause-index button, .related { display:flex; gap:6px; width:100%; text-align:left; padding:10px 12px; border-radius:7px; font-size:13px; line-height:1.5; cursor:pointer }
.clause-index button { flex-direction:column; overflow-wrap:anywhere }
.related { color:var(--workbench-action-hover); align-items:center; margin-top:6px }
button:hover { background:var(--workbench-choice-hover) }
button[aria-current="true"] { background:var(--workbench-choice-pressed); box-shadow:inset 0 0 0 1px var(--workbench-choice-edge) }
@container reader (width < 660px) {
  .clauses { grid-template-columns:minmax(0, 1fr) }
  .clause-index { max-height:26vh; border-right:0; border-bottom:1px solid var(--workbench-border) }
  .clause-tools label { flex-basis:100% }
}
</style>
