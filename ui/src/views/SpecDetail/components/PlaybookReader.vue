<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, watch } from 'vue'
import { useElementSize } from '@vueuse/core'
import { ArrowLeft, ChevronDown, ChevronRight, LibraryBig, Link2, ListFilter, X } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { directoryEntry, locations, forQuestion } from '../schemas/mentions'
import type { Reader, Evidence, ReaderResource, SourceMention } from '@/services/spec-reader'
import { categories, forClause, groupOf, keys, kindOf, match, questions, shortVersion, symbolFor, titleOf, type Group, type Question } from '../schemas/playbook'
import EvidenceDetail from './EvidenceDetail.vue'
import EvidenceSheet from './EvidenceSheet.vue'
import SpecResources from './SpecResources.vue'
import ReaderSearch from './ReaderSearch.vue'
import empty from './art/empty.svg?inline'

const props = defineProps<{
  doc: Reader; question?: Question; clause: string; backClause: string; fact: string; team: boolean; active: boolean
}>()
const emit = defineEmits<{
  locate: [row: SourceMention]; filter: [question?: Question]; clear: []; back: []; source: []; open: [id?: string]
  resource: [path: string]; preview: [item: ReaderResource]; clause: [id: string]
}>()
const root = ref<HTMLElement>()
const index = ref<HTMLElement>()
const detail = ref<HTMLElement>()
const search = ref<InstanceType<typeof ReaderSearch>>()
const { width } = useElementSize(root)
const narrow = computed(() => width.value > 0 && width.value < 750)
const single = ref(!!props.fact)
const query = ref('')
const keyword = computed(() => query.value.trim().toLowerCase())
const clues = computed(() => locations(props.doc,props.clause).filter(m => forQuestion(m,props.question)))
const scope = computed(() => {
  const rows = props.doc.evidence.filter(row => !props.clause || row.clauses.includes(props.clause))
  rows.push(...clues.value.map(m => directoryEntry(m,props.clause)))
  if (!props.clause || props.question !== 'agreement') return rows
  const clause = [...props.doc.frs, ...props.doc.acs].find(row => row.id === props.clause)
  if (!clause) return rows
  const rules = props.doc.frs.filter(row => clause.frRefs?.includes(row.id))
  const original = [clause.summary, ...rules.map(row => row.summary)].join('\n\n')
  return [{
    id: 'clause:' + clause.id, stages: ['spec'], kind: '本版条款', title: clause.title,
    source: [props.doc.sourcePath, clause.line && '第 ' + clause.line + ' 行'].filter(Boolean).join(' · '),
    clauses: [clause.id, ...rules.map(row => row.id)], original, version: props.doc.version, observation: original,
  } satisfies Evidence, ...rows]
})
const hasDecision = computed(() => scope.value.some(row => groupOf(row) === '业务决定'))
const attachments = computed(() => props.team ? [] :
  props.doc.attachments?.filter(row => !props.clause || row.clauses.includes(props.clause)) ?? [])
const links = computed(() => props.team ? [] : forClause(props.doc.inline,props.clause))
const sample = computed(() => links.value.find(row => row.kind === 'prototype') ?? links.value[0])
const multiple = computed(() => links.value.filter(link => link.kind === sample.value?.kind).length > 1)
const showLinks = computed(() => props.question === 'prototype' && (sample.value || attachments.value.length))
const selected = computed(() => props.question && questions[props.question])
const groups = computed(() => {
  const allowed: readonly Group[] = selected.value ? [...selected.value.groups, '原文线索'] : categories
  const byGroup = new Map<Group,Evidence[]>()
  for (const row of scope.value) {
    const name = groupOf(row)
    if (!allowed.includes(name) || !match(row,keyword.value)) continue
    if (!byGroup.has(name)) byGroup.set(name,[])
    byGroup.get(name)!.push(row)
  }
  return allowed.map(name => ({ name, rows:byGroup.get(name) ?? [] })).filter(group => group.rows.length)
})
const rows = computed(() => groups.value.flatMap(g => g.rows))
const clueCount = computed(() => rows.value.filter(item => groupOf(item) === '原文线索').length)
const current = computed(() => rows.value.find(item => item.id === props.fact) ?? rows.value[0])
const currentClue = computed(() => clues.value.find(m => m.id === current.value?.id))
const compare = computed(() => {
  const item = current.value
  if (!item || groupOf(item) !== '实测记录') return []
  // The user selects the comparison. Shared scope alone never implies a retest.
  return scope.value.filter(row => row.id !== item.id && groupOf(row) === '实测记录' &&
    (item.related?.includes(row.id) || row.related?.includes(item.id) ||
     row.clauses.some(id => item.clauses.includes(id))))
})
const sheet = shallowRef<{ row: Evidence; compare:boolean; origin: HTMLElement | null }>()
const comparisonClause = computed(() => {
  const row = sheet.value?.row
  if (!row || groupOf(row) !== '业务决定' || !props.clause || !row.clauses.includes(props.clause)) return
  return [...props.doc.frs,...props.doc.acs].find(c => c.id === props.clause)
})
const expanded = ref<Group[]>([])
function openSheet(row: Evidence, compare = false) {
  sheet.value = { row, compare, origin: document.activeElement as HTMLElement | null }
}
function closeSheet() {
  const origin = sheet.value?.origin
  sheet.value = undefined
  nextTick(() => { if (origin?.isConnected) origin.focus({ preventScroll:true }) })
}
function toggle(name: Group, open: boolean) {
  expanded.value = open ? [...expanded.value,name] : expanded.value.filter(g => g !== name)
}
let keyboardTarget = ''
function move(row: Evidence, step: number) {
  const visible = groups.value.filter(group => expanded.value.includes(group.name)).flatMap(group => group.rows)
  const next = visible[visible.indexOf(row) + step]
  if (!next) return
  const target = Array.from(index.value?.querySelectorAll<HTMLElement>('[data-record]') ?? [])
    .find(el => el.dataset.record === next.id)
  target?.focus()
  keyboardTarget = next.id
  emit('open',next.id.startsWith('clause:') ? undefined : next.id)
}
function pick(row: Evidence) {
  keyboardTarget = ''
  single.value = true
  emit('open',row.id.startsWith('clause:') ? undefined : row.id)
  if (narrow.value) nextTick(() => detail.value?.focus({ preventScroll:true }))
}
function directory() {
  single.value = false
  const row = current.value
  if (row && !expanded.value.includes(groupOf(row))) toggle(groupOf(row),true)
  nextTick(() => index.value?.querySelector<HTMLElement>('[aria-current=true]')?.focus())
}
function clear() {
  emit('clear')
  nextTick(() => search.value?.focus())
}
watch([() => props.question, () => props.clause, keyword], () => {
  single.value = !!props.fact && current.value?.id === props.fact && !keyword.value
  expanded.value = props.question || keyword.value ? [...categories] : props.clause ? ['原文线索'] : []
  if (props.fact && current.value?.id === props.fact && !expanded.value.includes(groupOf(current.value))) {
    toggle(groupOf(current.value),true)
  }
  if (index.value) index.value.scrollTop = 0
}, { immediate:true })
watch([() => props.fact, () => props.active], ([id, active]) => {
  if (!id || !active) return
  const row = scope.value.find(item => item.id === id)
  if (!row) return
  if (!match(row,keyword.value)) return
  if (!expanded.value.includes(groupOf(row))) toggle(groupOf(row),true)
  single.value = id !== keyboardTarget
  keyboardTarget = ''
  nextTick(() => index.value?.querySelector<HTMLElement>('[aria-current=true]')?.scrollIntoView({ block:'nearest' }))
}, { immediate:true })
watch(() => current.value?.id, () => { if (detail.value) detail.value.scrollTop = 0 })
watch([() => props.doc, () => props.active, current, () => props.clause], () => { sheet.value = undefined }, { flush:'sync' })
function searchFor(value: string) {
  query.value = value
  if (props.fact && !rows.value.some(row => row.id === props.fact)) emit('open')
}
</script>

<template>
  <div ref="root" class="playbook">
    <div class="questions" role="group" aria-label="按问题查证">
      <button v-for="key in keys" :key="key" type="button" :aria-pressed="question === key" :aria-label="questions[key].label"
        @click="emit('filter',question === key ? undefined : key)">
        <img :src="questions[key].icon" width="52" height="52" alt="" draggable="false" />
        <span><b>{{ questions[key].label }}</b><small>{{ questions[key].hint }}</small></span>
      </button>
    </div>
    <section class="reader-panel evidence-panel">
      <header class="evidence-tools">
        <div class="evidence-trail">
          <Button v-if="clause || backClause" variant="ghost" aria-label="返回条款" @click="emit('back')"><ArrowLeft />返回条款</Button>
          <button v-if="clause" type="button" class="reader-code" :aria-label="'清除条款限制 ' + clause" @click="clear">
            <ListFilter />{{ clause }}<X />
          </button>
          <button type="button" :class="{ chosen: !selected }" @click="emit('filter')"><LibraryBig />全部证据</button>
          <template v-if="selected"><ChevronRight /><h2>{{ selected.label }}</h2></template>
          <span class="count" role="status">{{ rows.length - clueCount }} 条记录<span v-if="clueCount"> · {{ clueCount }} 处线索</span></span>
        </div>
        <ReaderSearch ref="search" :model-value="query" placeholder="查找证据、出处或条款" :active="active && !sheet" @update:model-value="searchFor" />
      </header>
      <p v-if="question === 'agreement' && !hasDecision" class="border-b px-5 py-2 text-xs text-muted-foreground" role="status">
        当前可查范围内没有决定记录。正文记载仅供核对。
      </p>
      <p v-if="doc.mentionCoverage === 'partial' || !doc.mentions || (clueCount && rows.length === clueCount)"
        class="border-b px-5 py-2 text-xs text-muted-foreground" role="status">
        <span v-if="clueCount && rows.length === clueCount">仅找到原文线索，未计作实测。</span>
        <span v-if="doc.mentionCoverage === 'partial'">本次只查到部分材料，请核对来源提示。</span>
        <span v-else-if="!doc.mentions">当前读取服务未提供原文线索。</span>
      </p>
      <div v-if="showLinks" class="available">
        <div><Link2 :size="17" />
          <strong :title="sample?.label">{{ multiple || !sample ? '本规格登记的材料' : sample.label }}</strong>
          <small v-if="links.length">{{ links.length }} 个入口</small>
          <small v-if="sample?.image">静态参考图</small>
          <small v-else-if="!multiple && sample?.version">{{ sample.version }}</small>
        </div>
        <SpecResources :items="links" :attachments="attachments" primary @preview="emit('preview',$event)" />
      </div>
      <div v-if="current" class="records">
        <nav v-show="!narrow || !single" ref="index" class="reader-index" aria-label="证据目录">
          <Collapsible v-for="group in groups" :key="group.name" :open="expanded.includes(group.name)"
            @update:open="toggle(group.name,$event)">
            <CollapsibleTrigger class="group-heading">
              <ChevronDown v-if="expanded.includes(group.name)" /><ChevronRight v-else />{{ group.name }} <span>{{ group.rows.length }}</span>
            </CollapsibleTrigger>
            <CollapsibleContent>
              <button v-for="row in group.rows" :key="row.id" type="button" class="reader-item"
                :aria-current="current.id===row.id" :data-record="row.id" @click="pick(row)"
                @keydown.up.prevent="move(row,-1)" @keydown.down.prevent="move(row,1)">
                <span class="reader-icon" :data-tone="categories.indexOf(group.name) % 5"><component :is="symbolFor(row)" /></span>
                <span class="min-w-0">
                  <b>{{ titleOf(row) }}</b>
                  <small v-if="group.name === '原文线索'" class="truncate">{{ row.action }} · {{ row.source.split(' · ').at(-1) }}</small>
                  <small v-else class="truncate">{{ [group.name === '实测记录' ? kindOf(row) : '', shortVersion(row.version).slice(0,28), row.at?.slice(0,10)].filter(Boolean).join(' · ') }}</small>
                </span>
                <ChevronRight v-if="current.id===row.id" class="ml-auto shrink-0" :size="14" />
              </button>
            </CollapsibleContent>
          </Collapsible>
        </nav>
        <article v-show="!narrow || single" ref="detail" tabindex="-1" class="reader-article" aria-label="证据详情">
          <Button v-if="narrow" variant="outline" class="mb-4" @click="directory"><ArrowLeft />证据目录</Button>
          <EvidenceDetail :key="current.id" :mention="currentClue" @locate="emit('locate',$event)" :item="current" :doc="doc" :clause="clause" :team="team"
            :links="showLinks ? [] : links" :comparable="compare.length>0" @sheet="openSheet" @resource="emit('resource',$event)" @source="emit('source')"
            @clause="emit('clause',$event)" @preview="emit('preview',$event)" />
        </article>
      </div>
      <div v-else class="reader-empty" role="status">
        <img :src="empty" alt="" width="70" />
        <b>{{ doc.mentionCoverage === 'partial' ? '已读材料中没有匹配记录' : keyword ? '当前范围内未找到匹配记录' : question === 'prototype' ? '暂无演示记录' : '在当前可查范围内未找到记录' }}</b>
        <button v-if="keyword" type="button" class="reader-link" @click="searchFor('')">清空查找</button>
        <Button v-else-if="question === 'agreement' && clause" variant="outline" @click="emit('clause',clause)">查看当前条款</Button>
      </div>
    </section>
    <EvidenceSheet v-if="sheet && active" :item="sheet.row" :spec-id="doc.specId" :team="team"
      :current-clause="comparisonClause" :current-version="doc.version"
      :options="sheet.compare ? compare : undefined" @close="closeSheet" />
  </div>
</template>
<style scoped src="./playbook.css"></style>
