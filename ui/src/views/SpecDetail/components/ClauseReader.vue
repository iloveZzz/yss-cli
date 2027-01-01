<script lang="ts">
import { watch } from 'vue'
import { expired } from '@/services/workbench'
import type { ClauseFilter } from '../schemas/clause-impact'

type ClauseTrail = { id: string; scroll: number; reading: number; filter: string; view: ClauseFilter; via: string }
// Only the current in-memory reader can restore its filter and scroll. Do
// not put local search text, evidence or document bodies in browser history.
let cursor: {
  path: string; position: number; edition: string; kind: 'frs' | 'acs'; clause: string
  queries: { frs: string; acs: string }; view: ClauseFilter; history: ClauseTrail[]
  scroll: number; reading: number
} | undefined
watch(expired, value => { if (value) cursor = undefined })
</script>
<script setup lang="ts">
import { onBeforeRouteLeave, useRoute } from 'vue-router'
import { defineAsyncComponent, computed, nextTick, ref, onMounted } from 'vue'
import { useElementSize } from '@vueuse/core'
import { AlignLeft, ArrowLeft, ArrowUpRight, BookOpenCheck, CheckSquare, ChevronRight, Crosshair,
  FileText, GitFork, Link2, ListTree, Quote, TextSearch } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import MarkdownReading from '@/components/MarkdownReading.vue'
import { acceptanceMethod, expectedResult, removed, requirementBody } from '@yss/protocol/acceptance-criteria'
import { matchesReaderText } from '@yss/protocol/spec-reader'
import ClauseSummary from './ClauseSummary.vue'
import type { Clause, Reader, SourceMention } from '@/services/spec-reader'
import { acceptanceFields, fields, label, topic, sourceLinks, transitions } from '../schemas/clauses'
import { clauseImpact } from '../schemas/clause-impact'
import { groupOf, type Question } from '../schemas/playbook'
import ClauseTransitions from './ClauseTransitions.vue'
import ReaderSearch from './ReaderSearch.vue'
import empty from './art/empty.svg?inline'
import archive from './art/archive.svg?inline'
import spec from './art/spec.svg?inline'
import note from './art/note.svg?inline'

const AcceptanceBoard = defineAsyncComponent(() => import('../../Tasks/components/AcceptanceBoard.vue'))
const props = defineProps<{ stale?: boolean; doc: Reader; focus: string; active: boolean; local: boolean }>()
const emit = defineEmits<{ resource: [path: string, fragment: string]; source: [id: string, line?: number]; locate: [row: SourceMention]; verify: [id: string, question?: Question]; select: [id: string] }>()
type Kind = 'frs' | 'acs'
const kind = ref<Kind>(props.doc.frs.length || !props.doc.acs.length ? 'frs' : 'acs')
const queries = ref({ frs: '', acs: '' })
const selected = ref({ frs: '', acs: '' })
const panel = ref<HTMLElement>()
function showSummary() {
  const target = detail.value?.querySelector<HTMLElement>('.clause-summary')
  target?.scrollIntoView({ block: 'nearest' })
  target?.focus({ preventScroll: true })
}
const list = ref<HTMLElement>()
const detail = ref<HTMLElement>()
const { width } = useElementSize(panel)
const narrow = computed(() => width.value > 0 && width.value < 720)
const single = ref(!!props.focus)
const history = ref<ClauseTrail[]>([])
const view = ref<ClauseFilter>('all')
const impact = computed(() => clauseImpact(props.doc))
const filters = computed(() => {
  const counts = impact.value[kind.value]
  return ([
    { id: 'impact', label: '变化相关', count: counts.impact },
    { id: 'shared', label: '共享', count: counts.shared },
    { id: 'review', label: '待核对', count: counts.review },
  ] as const).filter(item => item.count || item.id === view.value)
})
const fr = computed(() => kind.value === 'frs')
const all = computed(() => [...props.doc.frs, ...props.doc.acs])
const keyword = computed(() => queries.value[kind.value].trim().toLowerCase())
const issues = computed(() => (props.doc.issues ?? []).filter(row => row.dimension === (fr.value ? 'fr' : 'ac') &&
  (!keyword.value || matchesReaderText([row.message, row.excerpt].join(' '), keyword.value))))
const duplicates = computed(() => issues.value.filter(row => row.kind === 'duplicateAc' || row.kind === 'duplicateFr').length)
const uncounted = computed(() => issues.value.filter(row => row.kind === 'malformedAc' || row.kind === 'malformedFr').length)
const otherIssues = computed(() => props.doc.issues?.filter(row => row.dimension === (fr.value ? 'ac' : 'fr')).length)
const matches = computed(() => {
  const extra = new Set(issues.value.map(row => row.clauseId))
  const match = (c:Clause) => matchesReaderText([c.id, c.title, c.summary].join(' '), keyword.value)
  if (fr.value && keyword.value) {
    for (const ac of props.doc.acs) if (match(ac)) ac.frRefs?.forEach(id => extra.add(id))
  }
  const scope = view.value === 'all' ? undefined : impact.value[view.value]
  return props.doc[kind.value].filter(c => (!scope || scope.has(c.id)) && (!keyword.value || extra.has(c.id) || match(c)))
})
const selectedId = computed(() => selected.value[kind.value])
const current = computed(() => selectedId.value
  ? matches.value.find(row => row.id === selectedId.value)
  : matches.value[0])
// The first result is also a selection, even before the user clicks it.
// A later refresh may reorder the list or remove that row.
watch([current, selectedId], ([row, id]) => {
  if (row && !id) selected.value[kind.value] = row.id
}, { immediate: true })
const unavailable = computed(() => {
  if (!selectedId.value || current.value) return ''
  return props.doc[kind.value].some(row => row.id === selectedId.value)
    ? `${selectedId.value} 已不符合当前筛选条件。`
    : `${selectedId.value} 已移除，请重新选择条款。`
})
const related = computed(() => !current.value ? [] : fr.value
  ? props.doc.acs.filter(ac => ac.frRefs?.includes(current.value!.id))
  : props.doc.frs.filter(row => current.value!.frRefs?.includes(row.id)))
const currentNote = computed(() => {
  const row = current.value
  if (!row) return ''
  const message = [impact.value.impact.get(row.id)]
  if (fr.value) {
    const shared = related.value.filter(ac => impact.value.shared.has(ac.id)).length
    if (shared) message.push(related.value.length + ' 条验收条件，其中 ' + shared + ' 条与其他需求共享')
    if (!related.value.length) message.push('还未读到明确对应的验收条件')
  } else if (removed(row)) message.push('已移出本期范围')
  else {
    const method = acceptanceMethod(row)
    if (method.kind === 'both') message.push('需实测，并由' + method.role + '体验')
    if (method.kind === 'human') message.push('由' + method.role + '体验')
    if (method.kind === 'unresolved') message.push('验收方式待核对')
    if (related.value.length > 1) message.push('由 ' + related.value.length + ' 项需求共享，只计一条验收条件')
  }
  return message.filter(Boolean).join(' · ')
})
const decisions = computed(() => props.doc.evidence.filter(row =>
  current.value && row.clauses.includes(current.value.id) && groupOf(row) === '业务决定'))
const documentPath = computed(() => props.local ? props.doc.sourcePath : undefined)
function navigate(path: string, fragment: string) {
  if (props.local) emit('resource', path, fragment)
}
const fieldsWithSources = computed(() => {
  if (!current.value) return []
  const rowFields = fr.value ? fields(current.value) : acceptanceFields(current.value)
  return rowFields.map(field => ({
    ...field, links: props.local ? sourceLinks(props.doc.sourcePath, field.value) : [],
  }))
})
const columns = computed(() => fieldsWithSources.value.filter(field => !field.links.length))
const sources = computed(() => fieldsWithSources.value.flatMap(field => field.links))
const flow = computed(() => fr.value && columns.value.length === 1 && transitions(columns.value[0]!.value))
const body = computed(() => {
  if (!current.value) return ''
  if (fr.value) return requirementBody(current.value) || current.value.title
  const text = current.value.summary
  return text.replace(/^#{1,6} [^\n]+\n+/, '') || text
})
function findRow() {
  return list.value?.querySelector<HTMLElement>('[aria-current="true"]')
}
function select(row: Clause, read = true) {
  kind.value = props.doc.acs.includes(row) ? 'acs' : 'frs'
  if (view.value !== 'all' && !impact.value[view.value].has(row.id)) view.value = 'all'
  if (!matches.value.some(item => item.id === row.id)) queries.value[kind.value] = ''
  selected.value[kind.value] = row.id
  single.value = read
  nextTick(() => {
    if (detail.value) detail.value.scrollTop = 0
    if (narrow.value && read) detail.value?.focus({ preventScroll:true })
    else requestAnimationFrame(() => {
      if (props.active) findRow()?.scrollIntoView({ block: 'nearest' })
    })
  })
}
function pick(row: Clause) {
  history.value = []
  select(row)
  emit('select', row.id)
}
function follow(row: Clause) {
  if (!current.value) return
  history.value.push({ id: current.value.id, scroll: list.value?.scrollTop ?? 0,
    reading: detail.value?.scrollTop ?? 0, filter: queries.value[kind.value], view: view.value, via: row.id })
  select(row)
  emit('select', row.id)
  nextTick(() => detail.value?.focus({ preventScroll:true }))
}
function back() {
  const entry = history.value.pop()
  const row = all.value.find(c => c.id === entry?.id)
  if (!entry || !row) return
  view.value = entry.view
  select(row)
  queries.value[kind.value] = entry.filter
  emit('select', row.id)
  nextTick(() => {
    if (list.value) list.value.scrollTop = entry.scroll
    if (detail.value) detail.value.scrollTop = entry.reading
    const button = Array.from(detail.value?.querySelectorAll<HTMLElement>('[data-related]') ?? [])
      .find(el => el.dataset.related === entry.via)
    button?.focus({ preventScroll:true })
  })
}
function choose(next: Kind, clear = false) {
  if (clear || (view.value !== 'all' && !impact.value[next][view.value])) view.value = 'all'
  kind.value = next
  if (clear) queries.value[next] = ''
  if (unavailable.value) selected.value[next] = ''
  single.value = false
  history.value = []
  emit('select', '')
  nextTick(() => findRow()?.scrollIntoView({ block: 'nearest' }))
}
function toggle(next: ClauseFilter) {
  view.value = view.value === next ? 'all' : next
  search(queries.value[kind.value])
}
function search(text: string) {
  queries.value[kind.value] = text
  selected.value[kind.value] = ''
  history.value = []
  if (list.value) list.value.scrollTop = 0
  if (detail.value) detail.value.scrollTop = 0
  if (props.focus) emit('select', '')
}
function move(event: KeyboardEvent, index: number) {
  const row = matches.value[index]
  if (!row) return
  event.preventDefault()
  select(row, false)
  emit('select', row.id)
  nextTick(() => findRow()?.focus())
}
function directory() {
  single.value = false
  nextTick(() => findRow()?.focus())
}
const route = useRoute()
const edition = () => JSON.stringify([props.local, props.doc.projectId, props.doc.specId, props.doc.version])
onBeforeRouteLeave((to, from) => {
  cursor = undefined
  const id = current.value?.id
  if (!id || !props.active || props.stale || !props.doc.version || to.path !== '/tasks' ||
      to.query.boardSpec !== props.doc.specId || to.query.boardVersion !== props.doc.version || to.query.boardClause !== id) return
  cursor = {
    path: from.fullPath, position: window.history.state?.position, edition: edition(), kind: kind.value,
    clause: id, queries: { ...queries.value }, view: view.value, history: [...history.value],
    scroll: list.value?.scrollTop ?? 0, reading: detail.value?.scrollTop ?? 0,
  }
})
const saved = cursor
cursor = undefined
if (saved && !props.stale && props.active && saved.position === window.history.state?.position &&
    saved.path === route.fullPath && saved.edition === edition() && props.doc[saved.kind].some(c => c.id === saved.clause)) {
  queries.value = saved.queries
  view.value = saved.view
  history.value = saved.history
  kind.value = saved.kind
  selected.value[saved.kind] = saved.clause
  single.value = true
  onMounted(() => nextTick(() => {
    if (current.value?.id !== saved.clause) return
    if (list.value) list.value.scrollTop = saved.scroll
    if (detail.value) {
      detail.value.scrollTop = saved.reading
      const trigger = detail.value.querySelector<HTMLElement>('[data-clause-work]')
      ;(trigger ?? detail.value).focus({ preventScroll: true })
    }
  }))
}
watch([() => props.focus, () => props.active], ([id, active]) => {
  if (!active || !id || (current.value?.id === id && selected.value[kind.value] === id)) return
  const row = all.value.find(c => c.id === id)
  if (row) select(row)
}, { immediate: true })
watch(() => props.doc, (next, previous) => {
  if (view.value !== 'all' && !impact.value[kind.value][view.value]) view.value = 'all'
  if (unavailable.value) {
    single.value = false
  } else if (!props.doc[kind.value].length && all.value.length) {
    kind.value = fr.value ? 'acs' : 'frs'
    single.value = false
  }
  if (next.version !== previous.version || history.value.some(entry => !all.value.some(row => row.id === entry.id))) {
    history.value = []
  }
})
</script>

<template>
  <section ref="panel" class="reader-panel clause-panel" :class="{ narrow }">
    <template v-if="all.length || unavailable || doc.issues?.length">
      <aside v-show="!narrow || !single || !current" class="clause-aside">
        <div class="clause-tools">
          <div class="switch-kind" role="group" aria-label="查找范围">
            <button v-if="doc.frs.length || doc.text || doc.issues?.some(i => i.dimension === 'fr')" type="button" :aria-pressed="fr" @click="choose('frs')"><ListTree />需求 {{ doc.frs.length }}</button>
            <button v-if="doc.acs.length || doc.text || doc.issues?.some(i => i.dimension === 'ac')" type="button" :aria-pressed="!fr" @click="choose('acs')"><CheckSquare />验收 {{ doc.acs.length }}</button>
          </div>
          <ReaderSearch :model-value="queries[kind]" :active="active && (!narrow || !single)"
            :placeholder="fr ? '查找需求或验收条件' : '查找验收编号或内容'" @update:model-value="search" />
          <div v-if="filters.length" class="clause-filters" role="group" aria-label="筛选当前条款">
            <button v-for="item in filters" :key="item.id" type="button" :aria-pressed="view === item.id"
              @click="toggle(item.id)">{{ item.label }} {{ item.count }}</button>
          </div>
          <button v-if="otherIssues" type="button" class="reader-link text-xs" @click="choose(fr ? 'acs' : 'frs', true)">
            查看{{ fr ? '验收' : '需求' }}原文提示（{{ otherIssues }}）
          </button>
          <p v-if="narrow && unavailable" class="text-muted-foreground" role="status">{{ unavailable }}</p>
        </div>
        <nav ref="list" class="reader-index" :aria-label="fr ? '需求列表' : '验收列表'">
          <p v-if="view === 'impact' || impact.omitted" class="clause-issues">
            <template v-if="view === 'impact'">按原采用范围与本稿的明确关联提示复核，不代表验收结果。</template>
            <template v-if="impact.omitted">原采用范围还有 {{ impact.omitted }} 条不在当前可读稿中，请核对原决定。</template>
          </p>
          <p v-if="view === 'review'" class="clause-issues">核对条款提示、缺少的对应关系、验收方式和未能查证的原采用条款。</p>
          <details v-if="issues.length" :key="kind + keyword + view" class="clause-issues"
            :open="!!keyword || !doc[kind].length || view === 'review' || issues.some(i => i.kind.startsWith('malformed'))">
            <summary>原文提示 {{ issues.length }} 处<span v-if="uncounted"> · 未计入 {{ uncounted }} 行</span><span v-if="duplicates"> · 同号 {{ duplicates }} 行</span></summary>
            <section v-for="issue in issues" :key="issue.kind + issue.line + issue.message">
              <button v-if="doc.text" class="reader-link" type="button" @click="emit('source',issue.clauseId ?? '',issue.line)">定位第 {{ issue.line }} 行</button>
              <b>{{ issue.message }}</b>
              <p>{{ issue.excerpt }}</p>
            </section>
          </details>
          <button v-for="(row,i) in matches" :key="row.id" class="reader-item" type="button"
            :aria-current="current?.id === row.id" :data-clause="row.id" :title="label(row)" @click="pick(row)"
            @keydown.up="move($event,i-1)" @keydown.down="move($event,i+1)">
            <span class="reader-icon" :data-tone="doc[kind].indexOf(row) % 6"><component :is="topic(row)" /></span>
            <span class="min-w-0"><small class="font-mono">{{ row.id }}</small><b>{{ label(row) }}</b></span>
            <ChevronRight v-if="current?.id === row.id" class="ml-auto shrink-0" :size="15" />
          </button>
          <p v-if="!matches.length && !unavailable && !issues.length" class="p-4 text-muted-foreground" role="status">当前范围内未找到匹配条款。</p>
        </nav>
      </aside>
      <article v-if="current" v-show="!narrow || single" ref="detail" class="reader-article" tabindex="-1" aria-label="条款原文">
        <div v-if="narrow || history.length" class="mb-3 flex flex-wrap gap-2">
          <Button v-if="narrow" variant="outline" @click="directory"><ArrowLeft />条款目录</Button>
          <Button v-if="history.length" variant="outline" @click="back"><ArrowLeft />返回 {{ history.at(-1)?.id }}</Button>
        </div>
        <header class="clause-title">
          <img :src="fr ? (/归档/.test(current.title) ? archive : spec) : note" alt="" width="60" height="60" />
          <div class="min-w-0 flex-1">
            <div class="reader-meta"><span class="reader-code" :class="{ ac: !fr }">{{ current.id }}</span>{{ fr ? '功能需求' : '验收条件' }}</div>
            <h2>{{ label(current) }}</h2>
            <p v-if="currentNote" class="mt-2 text-xs text-muted-foreground">{{ currentNote }}</p>
          </div>
          <div class="reader-actions">
            <AcceptanceBoard v-if="active && doc.version && !stale && (local || doc.projectId)"
              :key="JSON.stringify([doc.specId, doc.version, doc.projectId])" view="scope" :active="active"
              :reading="{ doc, clause: current.id, requirement: fr, team: local ? '' : doc.projectId! }" />
            <Button v-if="doc.text" variant="outline" size="sm" @click="emit('source',current.id)"><Crosshair />定位正文</Button>
            <Button variant="outline" size="sm" @click="showSummary"><TextSearch />相关查证</Button>
            <Button size="sm" data-reader-verify @click="emit('verify',current.id,'tests')"><BookOpenCheck />查实测</Button>
          </div>
        </header>
        <div class="reader-section">
          <template v-if="fieldsWithSources.length">
            <template v-if="fr">
              <section v-for="col in columns" :key="col.index" class="clause-field">
                <h3><AlignLeft />{{ col.key }}</h3>
                <MarkdownReading :source="col.value" :document-path="documentPath" @navigate="navigate" />
              </section>
            </template>
            <template v-else-if="columns.length">
              <h3><AlignLeft />前提、操作与预期</h3>
              <dl class="acceptance-fields">
                <div v-for="col in columns" :key="col.index" class="acceptance-row">
                  <dt :class="{ expected: /预期|期望|可观察/.test(col.key) }">{{ col.key || `第 ${col.index + 1} 列` }}</dt>
                  <dd class="clause-field">
                    <MarkdownReading :source="col.value" :document-path="documentPath" @navigate="navigate" />
                  </dd>
                </div>
              </dl>
            </template>
            <ClauseTransitions v-if="flow" :key="current.id" :flow="flow" />
            <details :key="current.id" class="mt-2 text-xs text-muted-foreground">
              <summary class="reader-link cursor-pointer">{{ fr ? '查看原始表格行' : '查看原文' }}</summary>
              <pre class="mt-2 whitespace-pre-wrap wrap-anywhere">{{ current.summary }}</pre>
            </details>
          </template>
          <template v-else>
            <h3><AlignLeft />{{ fr ? '业务规则与边界' : '前提、操作与预期' }}</h3>
            <MarkdownReading :source="body" :headers="current.headers" :document-path="documentPath" @navigate="navigate" />
          </template>
        </div>
        <section v-if="doc.issues?.some(issue => issue.clauseId === current?.id)" class="reader-section">
          <h3><TextSearch />核对原文</h3>
          <div v-for="row in doc.issues.filter(issue => issue.clauseId === current?.id)" :key="row.message + row.line" class="mt-2 text-sm">
            <button v-if="doc.text" class="reader-link" type="button" @click="emit('source',current.id,row.line)">定位第 {{ row.line }} 行</button>
            {{ row.message }}
            <p v-if="row.line !== current.line" class="mt-1 wrap-anywhere text-muted-foreground">{{ row.excerpt }}</p>
          </div>
        </section>
        <div class="reader-section clause-support">
          <section>
            <h3><Link2 />{{ fr ? '验收条件' : '对应需求' }} <small v-if="related.length">{{ related.length }} 条</small></h3>
            <div v-if="related.length" class="related-list">
              <button v-for="row in related" :key="row.id" type="button" :data-related="row.id" @click="follow(row)">
                <span class="reader-code" :class="{ ac:fr }">{{ row.id }}</span><span class="min-w-0 wrap-anywhere">{{ label(row) }}
                  <small v-if="impact.impact.has(row.id)" class="block text-xs text-muted-foreground">{{ impact.impact.get(row.id) }}</small>
                  <small v-if="fr && expectedResult(row) && expectedResult(row)!==label(row)" class="block mt-1 text-xs text-muted-foreground">{{ expectedResult(row) }}</small>
                </span><ChevronRight :size="14" />
              </button>
            </div>
            <div v-else class="reader-meta mt-5">
              <img :src="empty" width="52" alt="" />
              <div>原文未明确标注对应关系。<br />
                <button v-if="doc[fr?'acs':'frs'].length" type="button" class="reader-link" @click="choose(fr?'acs':'frs',true)">
                  浏览全部{{ fr ? '验收' : '需求' }} <ArrowUpRight :size="14" />
                </button>
              </div>
            </div>
          </section>
          <section>
            <h3><Quote />条款出处</h3>
            <button v-if="doc.text" class="reader-source" type="button" @click="emit('source',current.id)">
              <span class="reader-icon"><FileText /></span>
              <span class="min-w-0"><b>{{ doc.title }}</b><small>{{ doc.sourcePath }} {{ current.line ? '· 第 ' + current.line + ' 行' : '' }}</small></span>
              <ArrowUpRight :size="14" />
            </button>
            <p v-else class="text-muted-foreground">仅有共享验收内容。</p>
            <button v-for="(link, index) in sources" :key="index" type="button" class="reader-source"
              @click="emit('resource',link.path,link.fragment)">
              <span class="reader-icon" data-tone="4"><Link2 /></span>
              <span class="min-w-0"><b>{{ link.title }}</b><small>{{ link.path }}</small></span>
              <ArrowUpRight :size="14" />
            </button>
            <button class="reader-source" type="button" @click="emit('verify',current.id,'agreement')">
              <span class="reader-icon" data-tone="4"><GitFork /></span>
              <span>核对约定 <small v-if="decisions.length">{{ decisions.length }} 条原始决定</small></span><ArrowUpRight :size="14" />
            </button>
          </section>
        </div>
        <ClauseSummary :doc="doc" :clause="current.id" :team="!local" :active="active"
          @locate="emit('locate',$event)" @all="emit('verify',current.id)" />
      </article>
      <div v-else-if="!narrow" class="reader-empty" role="status">
        <TextSearch />{{ unavailable || (issues.length ? '可按左侧行号核对原文，未将原章节编号计作独立条款。' : '更换关键词，或清空查找后浏览全部条款。') }}
        <Button v-if="doc.text" variant="outline" @click="emit('source','')">阅读正文</Button>
      </div>
    </template>
    <div v-else class="reader-empty col-span-full">
      <img :src="empty" alt="" width="64" />
      {{ doc.text ? '正文中没有可识别的标准条款编号。' : '当前可查的材料不含条款原文。' }}
      <Button v-if="doc.text" variant="outline" @click="emit('source','')">阅读正文</Button>
    </div>
  </section>
</template>
<style scoped src="./clauses.css"></style>
