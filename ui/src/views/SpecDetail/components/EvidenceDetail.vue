<script setup lang="ts">
import { computed } from 'vue'
import { useClipboard } from '@vueuse/core'
import { ArrowUpRight, Boxes, CalendarDays, Check, Copy, FileSearch, FolderOpen, GitCompareArrows,
  Info, Link2, Quote, UserRound } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import type { Evidence, Reader, ReaderResource, SourceMention } from '@/services/spec-reader'
import { fields, label } from '../schemas/clauses'
import { artFor, groupOf, kindOf, shortVersion, titleOf } from '../schemas/playbook'
import SpecResources from './SpecResources.vue'

const props = defineProps<{
  mention?: SourceMention; item: Evidence; doc: Reader; clause: string; team: boolean
  links: ReaderResource[]; comparable: boolean
}>()
const emit = defineEmits<{
  locate: [row: SourceMention]; resource: [path: string]; sheet: [row: Evidence, compare?: boolean]; source: []; clause: [id: string]; preview: [link: ReaderResource]
}>()
const { copy, copied } = useClipboard({ legacy:true })
const group = computed(() => groupOf(props.item))
const current = computed(() => props.doc.text && props.item.id === 'text:' + props.doc.version)
const canRead = computed(() => props.item.original || (!props.team && /^(decision|scope|test|bot):/.test(props.item.id)))
const related = computed(() => {
  const row = props.item
  const report = row.id.startsWith('summary:') ? 'report:' + row.id.slice(8) + ':' : ''
  return props.doc.evidence.filter(r => {
    if (r.id === row.id) return false
    if (row.related?.includes(r.id) && !r.clauses.length && groupOf(r) === '版本记录') return true
    return (!props.clause || r.clauses.includes(props.clause)) &&
      (row.related?.includes(r.id) || (report && r.id.startsWith(report)))
  })
})
const linked = computed(() => props.links.filter(link =>
  group.value === '原型样例' && !!link.version && link.version === props.item.version &&
  link.path === props.item.target && link.kind === 'prototype'))
const clauses = computed(() => [...props.doc.frs, ...props.doc.acs]
  .filter(row => props.item.clauses.includes(row.id) && (props.item.kind === '本版条款' || !props.clause || row.id === props.clause)))
function clausePreview(row: Reader['acs'][number]) {
  const columns = fields(row)
  return columns.length ? columns.map(col => col.key + ' · ' + col.value).join('　') : ''
}
const kind = computed(() => kindOf(props.item))
const cut = (value: string, max: number) => value.length > max ? value.slice(0,max) + '…' : value
</script>
<template>
  <div class="reader-meta">
    <span class="font-medium text-foreground"><img :src="artFor(item)" width="26" alt="" />{{ kind }}</span>
    <span v-if="mention" class="reader-code">{{ item.action }}</span>
    <span v-else class="reader-code" :title="item.version">{{ item.version === doc.version && doc.version ? '当前正文' : cut(shortVersion(item.version),56) }}</span>
    <span v-if="item.version && item.version !== doc.version">原记录条件</span>
  </div>
  <div class="evidence-title">
    <h2>{{ titleOf(item) }}</h2>
    <div class="reader-actions">
      <Button v-if="comparable" variant="outline" size="sm" @click="emit('sheet',item,true)"><GitCompareArrows />对照实测</Button>
      <Button v-if="mention" variant="outline" size="sm" @click="emit('locate',mention)">
        <FileSearch />查看第 {{ mention.lineStart }} 行原句
      </Button>
      <Button v-else-if="current" variant="outline" size="sm" @click="emit('source')"><FileSearch />阅读正文</Button>
      <Button v-else-if="!team && item.id.startsWith('citation:') && item.target" variant="outline" size="sm" @click="emit('resource',item.target)">
        <FileSearch />阅读引用
      </Button>
      <Button v-else :variant="comparable ? 'default' : 'outline'" size="sm" @click="emit('sheet',item)">
        <FileSearch />{{ canRead ? '查看原件' : '核对出处' }}
      </Button>
    </div>
  </div>
  <div v-if="item.actor || item.at || item.environment" class="reader-meta evidence-meta">
    <span v-if="item.actor"><UserRound :size="14" />{{ item.actor }}</span>
    <span v-if="item.at"><CalendarDays :size="14" />{{ item.at.replace('T',' ').slice(0,16) }}</span>
    <span v-if="item.environment" :title="item.environment"><FolderOpen :size="14" />{{ cut(shortVersion(item.environment),80) }}</span>
  </div>
  <div v-if="mention" class="reader-meta mt-3">材料版本 {{ shortVersion(mention.sourceVersion) }} · {{ mention.heading }}</div>
  <blockquote v-if="!current">
    <Quote :size="19" />
    <div>
      <p v-if="item.action && !mention" class="text-xs text-muted-foreground">{{ item.action }}</p>
      <p class="whitespace-pre-wrap wrap-anywhere">{{ item.kind === '引用材料' ? item.observation.replace(/\*\*([^*]+)\*\*/g, '$1') : item.observation }}</p>
      <p v-if="item.target" class="text-xs text-muted-foreground">目标 · {{ item.target }}</p>
    </div>
  </blockquote>
  <div v-else class="body-summary">
    <FileSearch :size="18" />{{ doc.frs.length }} 条需求 · {{ doc.acs.length }} 条验收
  </div>
  <p v-if="item.limits" class="limits"><Info :size="14" />{{ item.limits }}</p>
  <p v-if="group === '原型样例'" class="limits"><Info :size="14" />{{ /静态|图片/.test(kind) ? '静态参考只展示画面。' : '演示仅说明当时样例的表现。' }}</p>
  <p v-else-if="kind === '模拟' || kind === '模拟测试'" class="limits"><Info :size="14" />本次使用模拟条件，真实环境的结果需另查。</p>
  <SpecResources v-if="linked.length" :items="linked" @preview="emit('preview',$event)" />
  <section v-if="related.length" class="reader-section">
    <h3><Boxes />{{ related.every(r=>groupOf(r)==='版本记录') ? '对应版本的记录' : '引用材料' }}</h3>
    <button v-for="row in related" :key="row.id" type="button" class="reader-source" @click="emit('sheet',row)">
      <img :src="artFor(row)" width="34" alt="" />
      <span><b>{{ titleOf(row) }}</b><small>{{ [row.kind,shortVersion(row.version),row.at?.slice(0,10)].filter(Boolean).join(' · ') }}</small></span>
      <ArrowUpRight :size="15" />
    </button>
  </section>
  <section v-if="(group === '业务决定' || kind === '本版条款') && clauses.length" class="reader-section">
    <p v-if="group === '业务决定' && item.version !== doc.version" class="mb-3 text-xs text-muted-foreground">
      {{ canRead ? '查看原件可核对当时的适用版本和条件。' : '当前摘录无法还原当时全文，请核对原始出处。' }}
    </p>
    <h3><Link2 />对照当前条款</h3>
    <button v-for="row in clauses" :key="row.id" type="button" class="reader-source" @click="emit('clause',row.id)">
      <span class="reader-code" :class="{ ac: !row.id.startsWith('FR-') }">{{ row.id }}</span>
      <span><b>{{ label(row) }}</b><small v-if="row.cells" class="line-clamp-2">{{ clausePreview(row) }}</small></span>
      <ArrowUpRight :size="15" />
    </button>
  </section>
  <section v-else-if="clauses.length" class="reader-section flex flex-wrap items-center gap-2">
    <Link2 :size="15" />{{ mention ? '原文提及' : '适用条款' }}
    <button v-for="row in clauses" :key="row.id" type="button" class="reader-code" :class="{ac: !row.id.startsWith('FR-')}"
      :title="row.title" @click="emit('clause',row.id)">{{ row.id }}</button>
  </section>
  <footer class="reader-section reader-meta">
    <span :title="item.source">出处 · {{ cut(shortVersion(item.source),95) }}</span>
    <Button size="xs" variant="ghost" aria-label="复制出处" @click="copy(item.source)">
      <Check v-if="copied" /><Copy v-else />
    </Button>
  </footer>
</template>
<style scoped>
.evidence-title { display:flex; flex-wrap:wrap; align-items:center; gap:14px; justify-content:space-between; margin-top:12px }
.evidence-title h2 { flex:1 1 260px }
.evidence-meta { margin-top:13px; gap:10px 21px }
blockquote,.body-summary { padding:20px; display:flex; gap:14px; background:var(--rail); border-radius:10px; border:1px solid var(--line); margin-top:24px; font-size:14px; line-height:1.9; white-space:pre-wrap }
blockquote > svg { color:var(--workbench-action); opacity:.64; margin-top:4px }
p + p { margin-top:8px }
.limits { display:flex; gap:7px; margin:14px 0; line-height:1.8; color:var(--workbench-secondary); font-size:12px }
.limits svg { margin-top:4px }
svg { flex:none }
.reader-code:hover { text-decoration:underline }
.reader-article footer { padding-top:9px; margin-top:18px }
</style>
