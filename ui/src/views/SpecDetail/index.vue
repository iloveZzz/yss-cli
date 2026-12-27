<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ArrowLeft, BookOpen, Check, Copy, FileText, ListTodo, RefreshCw, X } from '@lucide/vue'
import { useClipboard } from '@vueuse/core'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Button } from '@/components/ui/button'
import SpecSyncStatus from '@/components/SpecSyncStatus.vue'
import WorkbenchBreadcrumb from '@/components/WorkbenchBreadcrumb.vue'
import LoadingIndicator from '@/components/LoadingIndicator.vue'
import { SourcePreview, ResourceViewer } from '@/features/document-viewer'
import { CurrentVerification } from '@/features/acceptance-board'
import { projectAppearance } from '@/lib/project-icons'
import { useDshPageActions } from '@/hooks/useDshPageActions'
import { apiRequest, dshWorkbenchPanel } from '@/services/workbench'
import DshSessionRecords from './components/DshSessionRecords.vue'
import { useWorkbenchCatalog } from '@/hooks/useWorkbenchReads'
import MentionPreview from './components/MentionPreview.vue'
import { directoryEntry, forQuestion } from './schemas/mentions'
import type { ReaderResource, SourceMention } from '@/services/spec-reader'
import { groupOf, questions, type Question } from './schemas/playbook'
import SpecResources from './components/SpecResources.vue'
import { useReader } from './hooks/useReader'
import ClauseReader from './components/ClauseReader.vue'
import PlaybookReader from './components/PlaybookReader.vue'
import './components/detail-tabs.css'
import './components/reader.css'

const props = defineProps<{ team?: boolean }>()
const route = useRoute()
const router = useRouter()
const id = computed(() => String((props.team ? route.params.teamSpecId : route.params.specId) || ''))
const { reader, error, busy, readAt, refresh, syncEnabled, synchronize, resourceVersion } = useReader(() => id.value, !!props.team)
const sessionRecords = ref<InstanceType<typeof DshSessionRecords>>()
const handingOff = ref(false)
const handoffError = ref('')
watch([id, () => reader.value?.version], () => { handoffError.value = '' })
useDshPageActions(() => !props.team && reader.value?.version && reader.value.specId === id.value ? [{
  id: 'dsh-records', label: '会话记录', focusContent: true, run: () => sessionRecords.value?.show(),
}, {
  id: 'dsh-draft', label: '在 DSH 中核对', primary: true,
  disabled: busy.value || !!error.value || handingOff.value,
  run: async () => {
    const specId = id.value
    const sourceDigest = reader.value?.version
    if (handingOff.value || !sourceDigest || reader.value?.specId !== specId) return
    handingOff.value = true
    handoffError.value = ''
    try {
      await apiRequest('/api/dsh-view/handoff', { body: { specId, sourceDigest }, trackIntent: false })
    } catch (cause) {
      if (id.value === specId) handoffError.value = cause instanceof Error ? cause.message : '请刷新规格后重试。'
    } finally {
      handingOff.value = false
    }
  },
}] : [])
const { catalog } = useWorkbenchCatalog()
const appearance = computed(() => projectAppearance(catalog.value?.projects ?? []))
const pages = [
  { key: 'overview', label: '规格', icon: FileText },
  { key: 'playbook', label: 'Playbook', icon: BookOpen },
  { key: 'clauses', label: '需求与验收', icon: ListTodo },
]
const { copy, copied } = useClipboard({ legacy: true })
const target = shallowRef<{path: string; fragment: string} | null>(null)
const linkError = ref('')
const root = ref<HTMLElement>()
const param = (key: string) => typeof route.query[key] === 'string' ? route.query[key] : ''
const list = computed(() => /^\/(specs|projects|workbench|tasks)(\?|\/|$)/.test(param('return')) ? param('return') : '/specs')
const supplied = computed(() => {
  const doc = reader.value
  if (!doc || doc.text == null) return
  return { text: doc.text, digest: doc.version ?? readAt.value ?? '', readAt: readAt.value ?? '', specId: doc.specId }
})
const requestedClause = computed(() => param('clause') || param('ac') || param('fr'))
const linked = computed(() => {
  const clause = requestedClause.value
  return [...reader.value?.frs ?? [], ...reader.value?.acs ?? []].some(c => c.id === clause) ? clause : ''
})
const mention = shallowRef<SourceMention>()
const cited = computed(() => reader.value?.mentions?.find(m => m.id === param('fact') && (!linked.value || m.clauses.includes(linked.value))))
const fact = computed(() => cited.value ? directoryEntry(cited.value, linked.value) : reader.value?.evidence.find(item =>
  item.id === param('fact') && (!linked.value || item.clauses.includes(linked.value))))
const question = computed(() => {
  const key = param('question') as Question
  if (Object.hasOwn(questions, key)) {
    const groups: readonly string[] = questions[key].groups
    if (!fact.value || groups.includes(groupOf(fact.value)) || (cited.value && forQuestion(cited.value,key))) return key
  }
  // A historical bookmark with a fact opens that fact even if its category changed.
  if (fact.value) return undefined
  switch (param('stage')) {
    case 'research': return 'basis'
    case 'prototype': return 'prototype'
    case 'spec': return 'agreement'
    case 'verification': return 'tests'
    default: return undefined
  }
})
// An invalid bookmark still opens the overview. If a clause disappears while
// being read, keep its list mounted so the reader can choose where to go next.
const viewedFact = shallowRef('')
watch([() => route.fullPath, fact], ([path, row], [previous]) => {
  if (path !== previous || row || !reader.value) viewedFact.value = row?.id ?? ''
}, { immediate: true })
const viewedClause = shallowRef('')
const tab = computed(() => {
  if (requestedClause.value && !linked.value) return requestedClause.value === viewedClause.value ? 'clauses' : 'overview'
  if (fact.value || (viewedFact.value && viewedFact.value === param('fact'))) return 'playbook'
  if (param('fact') || (param('stage') || param('question')) && !question.value)
    return linked.value ? 'clauses' : 'overview'
  if (param('tab') === 'playbook') return 'playbook'
  if (param('tab') === 'clauses' || linked.value) return 'clauses'
  return 'overview'
})
watch([() => route.fullPath, linked], ([path, clause], [previous]) => {
  if (path !== previous || clause || !reader.value) viewedClause.value = tab.value === 'clauses' ? clause : ''
}, { immediate: true })
const backClause = ref('')
const returnFocus = shallowRef<HTMLElement>()
const resource = computed(() => reader.value?.inline?.find(row => row.path === target.value?.path))
const position = new Map<string, number>()

const scrollport = () => root.value?.closest<HTMLElement>('.loading-region-scroll')

function go(next: string, query: Record<string, string | undefined> = {}, push = false) {
  const destination = { path: route.path, query: { return: param('return') || undefined, tab: next === 'overview' ? undefined : next, ...query } }
  if (next !== tab.value) {
    position.set(tab.value, scrollport()?.scrollTop ?? 0)
  }
  return push ? router.push(destination) : router.replace(destination)
}
function changePage(key: string) {
  if (key === tab.value) return
  if (key === 'clauses' && backClause.value) return toClause(backClause.value)
  backClause.value = ''
  void go(key)
}
function filter(next?: Question) {
  const selected = fact.value
  const keep = selected && (!next || (cited.value ? forQuestion(cited.value,next) : (questions[next].groups as readonly string[]).includes(groupOf(selected))))
  void go('playbook', { clause: linked.value || undefined, question: next, fact: keep ? selected.id : undefined })
}
function openFact(id?: string) {
  void go('playbook', { clause: linked.value || undefined, question: question.value, fact: id })
}
function remember(clause: string) {
  backClause.value = clause
  returnFocus.value = document.activeElement instanceof HTMLElement ? document.activeElement : undefined
}
const locatedLine = computed(() => {
  const line = Number(param('line'))
  if (param('version') === reader.value?.version && reader.value?.issues?.some(row => row.line === line)) return line
  return undefined
})
function source(clause: string, line?: number) {
  if (tab.value === 'clauses') remember(clause)
  else backClause.value = ''
  void go('overview', { locate: clause || undefined, line: line ? String(line) : undefined,
    version: line ? reader.value?.version : undefined }, true)
}
function verify(clause: string, key?: Question) {
  remember(clause)
  void go('playbook', { clause, question: key }, true)
}
function toClause(clause: string) {
  void go('clauses', { clause }, true)
}
function preview(item: ReaderResource) {
  if (reader.value?.inline?.includes(item)) openResource(item.path, '')
}
function openResource(path: string, fragment: string) {
  if (props.team) { linkError.value = '共享内容未提供此原件。'; return }
  if (path === reader.value?.sourcePath && tab.value === 'clauses') {
    if (linked.value) remember(linked.value)
    void go('overview', { section: fragment || undefined }, true)
    return
  }
  target.value = { path, fragment }
}
watch([id, reader], ([, doc], [, previous]) => {
  if (!doc?.mentions || doc.specId !== previous?.specId || doc.projectId !== previous?.projectId ||
    doc.sourcePath !== previous?.sourcePath) mention.value = undefined
  if (!doc || (backClause.value && ![...doc.frs, ...doc.acs].some(row => row.id === backClause.value))) {
    backClause.value = ''
    returnFocus.value = undefined
    position.clear()
  }
  if (doc && previous && doc.specId === previous.specId && doc.version === previous.version &&
    (!target.value || resource.value || !previous.inline?.some(link => link.path === target.value?.path))) return
  target.value = null
  linkError.value = ''
})
watch(id, () => {
  position.clear()
  backClause.value = ''
  returnFocus.value = undefined
})
watch([tab, linked, () => param('fact')], () => { mention.value = undefined })
watch(tab, async (next, before) => {
  const restore = next === 'clauses' && before !== next && linked.value === backClause.value
  // Reka removes the hidden attribute on the frame after the selected tab changes.
  await nextTick()
  await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
  await nextTick()
  if (tab.value !== next) return
  if (restore) {
    const el = returnFocus.value
    if (el?.isConnected) el.focus({ preventScroll: true })
    backClause.value = ''
  }
  const port = scrollport()
  if (port && !(next === 'overview' && param('locate'))) port.scrollTop = position.get(next) ?? 0
}, { flush: 'post' })
</script>

<template>
  <div ref="root" class="reader" :class="{ 'has-notices': reader?.notices.length }">
    <div v-if="reader && error" class="refresh-notice">
      <div role="alert" class="refresh-error flex items-center gap-2">
        <span><strong>刷新失败，仍显示上次内容。</strong>{{ error }}</span>
        <Button variant="outline" size="sm" @click="refresh()"><RefreshCw /> 重试</Button>
        <Button variant="ghost" size="icon-sm" aria-label="关闭刷新提示" @click="error = ''"><X /></Button>
      </div>
    </div>
    <div class="reader-top">
      <img v-if="reader?.projectId" :src="appearance.iconFor(reader.projectId).src" width="42" height="42" alt="" />
      <div class="min-w-0 reader-title">
        <WorkbenchBreadcrumb :title="reader?.title ?? '规格'" :ancestors="[{ label: list.split('?')[0] === '/tasks' ? '返回任务' : '规格', to: list }]" />
      <div v-if="reader" class="source-line">
        <span v-if="team" class="font-medium">团队共享</span>
        <span v-if="reader.projectName" class="project-name font-medium" :title="reader.projectName">{{ reader.projectName }}</span>
        <span v-if="reader.version" class="font-mono" :title="reader.version">稿本 {{ reader.version.slice(0,10) }}</span>
        <span v-if="reader.sourcePath" class="min-w-0 truncate font-mono" :title="reader.sourcePath">{{ reader.sourcePath }}</span>
        <Button v-if="reader.sourcePath && !team" variant="ghost" size="xs" aria-label="复制来源路径" @click="copy(reader.sourcePath)">
          <Check v-if="copied" /><Copy v-else /><span class="sr-only">{{ copied ? '已复制' : '复制路径' }}</span>
        </Button>
      </div>
      </div>
      <CurrentVerification v-if="!team && !error && !busy && tab==='overview' && reader?.specId===id && reader?.version && reader.acs.length"
        :project="reader.projectId" :spec="reader.specId" :version="reader.version" />
      <p v-if="handoffError" role="alert" class="text-sm text-destructive">{{ handoffError }}</p>
      <SpecSyncStatus v-if="reader && syncEnabled" :reader="reader" :stale="!!error" />
    </div>
    <DshSessionRecords v-if="dshWorkbenchPanel && !team" :key="id" ref="sessionRecords" :spec-id="id" />
    <LoadingIndicator :active="busy && !reader" label="正在读取规格" />
    <div v-if="!reader && error" role="alert" class="my-6 flex flex-wrap items-center gap-3">
      {{ error }} <Button variant="outline" @click="refresh(true)"><RefreshCw /> 重新读取</Button>
    </div>
    <template v-if="reader">
      <Tabs :key="reader.specId" :model-value="tab" :unmount-on-hide="false" activation-mode="manual" class="gap-0">
        <TabsList v-scroll-edges.tabs class="tabs spec-detail-tabs scroll-fade-x" aria-label="Spec 内容" moving-indicator>
          <TabsTrigger v-for="page in pages" :key="page.key" :value="page.key"
            @click="changePage(page.key)" @keydown.enter.capture.stop.prevent="changePage(page.key)"
            @keydown.space.capture.stop.prevent="changePage(page.key)">
            <component :is="page.icon" />{{ page.label }}
          </TabsTrigger>
        </TabsList>
        <div v-if="reader.notices.length" class="source-notes" role="status">
          <details v-if="reader.notices.length > 1">
            <summary>{{ reader.notices.length }} 处来源提示</summary>
            <p v-for="notice in reader.notices" :key="notice">{{ notice }}</p>
          </details>
          <span v-else>{{ reader.notices[0] }}</span>
          <Button variant="outline" size="xs" :disabled="busy" @click="synchronize()"><RefreshCw /> 重试</Button>
        </div>
        <TabsContent value="overview">
          <p v-if="linkError" role="alert" class="my-2">{{ linkError }}</p>
          <Button v-if="locatedLine && !backClause" variant="link" size="sm" @click="go('clauses')"><ArrowLeft />返回需求与验收</Button>
          <Button v-if="backClause" variant="link" size="sm" @click="toClause(backClause)">
            <ArrowLeft /> 返回条款 {{ backClause }}
          </Button>
          <SourcePreview v-if="supplied" spec-reader :supplied="supplied" :spec-id="reader.specId"
            :source-path="reader.sourcePath || 'spec.md'" :active="tab === 'overview' && !target"
            :source-line="locatedLine" :clause="locatedLine ? '第 ' + locatedLine + ' 行' : param('locate')" :fallback-section="param('locateSection')" :fragment="param('section')"
            @navigate="openResource" @position="tab === 'overview' && go('overview', { section: $event })" @clear-clause="tab === 'overview' && go('overview')">
            <template #references>
              <SpecResources v-if="!team && (reader.inline?.length || reader.attachments?.length)" :items="reader.inline ?? []" :attachments="reader.attachments" @preview="preview" />
            </template>
          </SourcePreview>
          <section v-else class="reader-panel flex flex-wrap items-center gap-3 p-5">
            <FileText :size="20" />
            <p>{{ reader.acs.length ? '当前仅可查阅共享的验收内容。' : '当前可查范围未提供主规格正文。' }}</p>
            <Button v-if="reader.acs.length" variant="outline" @click="go('clauses', { clause: reader.acs[0]?.id })">查看验收内容</Button>
          </section>
        </TabsContent>
        <TabsContent value="clauses">
          <ClauseReader :doc="reader" :stale="!!error" @locate="mention = $event" :local="!team" @resource="openResource" :focus="linked" :active="tab === 'clauses'"
            @select="go('clauses', { clause: $event || undefined })" @source="source" @verify="verify" />
        </TabsContent>
        <TabsContent value="playbook">
          <PlaybookReader :doc="reader" @locate="mention = $event" :active="tab === 'playbook'" :team="!!team" :question="question" :clause="linked" :back-clause="backClause"
            :fact="param('fact')" @filter="filter" @open="openFact" @clear="go('playbook', { question, fact: fact?.id })" @preview="preview" @clause="toClause"
            @resource="openResource($event, '')" @source="source('')" @back="toClause(backClause || linked)" />
        </TabsContent>
      </Tabs>
      <MentionPreview v-model="mention" :doc="reader" :team="!!team" />
      <ResourceViewer v-if="!team" v-model="target" :label="resource?.label" spec-layout :refresh-key="resourceVersion"
        :spec-id="reader.specId" :source-path="reader.sourcePath || 'spec.md'" />
    </template>
  </div>
</template>

<style scoped>
.reader { min-width:0; container:reader / inline-size }
.refresh-notice { position:sticky; top:4px; z-index:3; height:0 }
.refresh-error {
  margin-left:auto; width:fit-content; max-width:min(100%, 34rem); padding:8px 12px;
  color:var(--workbench-danger); background:var(--workbench-surface); font-size:13px;
  border:1px solid var(--workbench-border); border-radius:8px; box-shadow:0 4px 14px rgb(0 0 0 / 9%);
  overflow-wrap:anywhere;
}
.reader-top { display:flex; align-items:center; gap:13px; margin-bottom:12px }
.source-line { display:flex; min-width:0; align-items:center; gap:10px; font-size:12px; margin-top:1px; color:var(--workbench-secondary) }
.source-line > :not(.truncate) { flex-shrink:0 }
.project-name { max-width:35%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap }
.has-notices { --notice-height:54px }
.source-notes details { max-height:140px; overflow:auto }
.source-notes summary { cursor:pointer; font-weight:550 }
.source-notes p { margin-top:5px }
.source-notes { display:flex; gap:12px; align-items:center; justify-content:space-between; padding:8px 12px; margin-bottom:10px; border:1px solid var(--workbench-border); border-radius:8px; color:var(--workbench-secondary); font-size:12px; overflow-wrap:anywhere }
.reader :deep(button:active:not(.spec-search-box button)) { transform:none; translate:none; scale:none }
.reader :deep([data-slot="tabs-content"]) { min-width:0 }
@container reader (max-width:700px) {
  .reader-top { flex-wrap:wrap; row-gap:7px }
  .reader-title { flex:1 1 0 }
}
@container reader (max-width:440px) {
  .reader-top > img { display:none }
  .reader-top > div { width:100% }
  .source-line { gap:4px }
}
</style>
