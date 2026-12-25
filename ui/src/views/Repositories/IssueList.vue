<script setup lang="ts">
import { computed, nextTick, onScopeDispose, shallowRef, toRef, toRefs, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ChevronLeft, ChevronRight, Search, TriangleAlert } from '@lucide/vue'
import WorkLoading from '@/components/LoadingSkeleton.vue'
import DisclosurePanel from '@/components/DisclosurePanel.vue'
import SingleSelect from '@/components/SingleSelect.vue'
import QueryCollapseToggle from '@/components/QueryCollapseToggle.vue'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { registerWorkbenchRouteReads } from '@/hooks/useWorkbenchReads'
import { useDshPageActions } from '@/hooks/useDshPageActions'
import { useProjectScope } from '@/hooks/useProjectScope'
import IssueReader from './components/IssueReader.vue'
import IssueSourcePicker from './components/IssueSourcePicker.vue'
import IssueTable from './components/IssueTable.vue'
import { useIssueBrowser, type IssueFilters, type IssueRow } from './hooks/useIssueBrowser'
import { issueStates } from './schemas/issues'

const props = defineProps<{ platform: string; filters: IssueFilters }>()
const emit = defineEmits<{ count: [value?: number]; search: [value: string] }>()
const { projectId } = useProjectScope()
const route = useRoute()
const router = useRouter()
const { state, repo, collapsed, order } = toRefs(props.filters)
const query = computed(() => typeof route.query.q === 'string' ? route.query.q.trim() : '')
const draft = shallowRef<string | number>(query.value)
let timer: ReturnType<typeof setTimeout>
watch(query, value => { clearTimeout(timer); draft.value = value })
function submit() {
  clearTimeout(timer)
  const q = String(draft.value ?? '').trim()
  if (q !== query.value) void router.replace({ query: { ...route.query, q: q || undefined } })
}
watch(draft, () => {
  emit('search', String(draft.value ?? '').trim())
  clearTimeout(timer)
  timer = setTimeout(submit, 350)
})
onScopeDispose(() => clearTimeout(timer))
const {
  sources, reader, visible, results, page, complete, hasMore, open, closeReader, warnings, busy, readAt,
  refresh, more
} = useIssueBrowser(projectId, toRef(props, 'platform'), props.filters, query)
registerWorkbenchRouteReads({ busy, readAt, refresh })
useDshPageActions(() => [{ id: 'refresh', label: '刷新', disabled: busy.value, run: refresh }])
watch(() => complete.value ? results.value.length : undefined, n => emit('count', n), { immediate: true })

let trigger: HTMLElement | null
let selected: IssueRow | undefined
function show(row: IssueRow, button: HTMLElement | null) {
  trigger = button
  selected = row
  void open(row)
}
async function restore(event: Event) {
  event.preventDefault()
  await nextTick()
  if (trigger?.isConnected) trigger.focus({ preventScroll: true })
  trigger = null
  selected = undefined
}
function clear() {
  draft.value = ''
  state.value = 'open'
  order.value = 'updated'
  repo.value = ''
  submit()
}
</script>

<template>
  <div class="query panel">
    <div class="tools">
      <form role="search" class="search-box" @submit.prevent="submit">
        <Search :size="15" aria-hidden="true" />
        <Input v-model="draft" type="search" maxlength="256" placeholder="搜索议题标题、正文或 #编号" aria-label="搜索议题" />
      </form>
      <SingleSelect v-model="order" :options="[{ value: 'updated', label: '最近更新' }, { value: 'oldest', label: '最早更新' }]" aria-label="排序" />
      <QueryCollapseToggle v-model:collapsed="collapsed" aria-controls="task-filters" :count="Number(!!repo) + Number(state !== 'open')" chevron />
    </div>
    <DisclosurePanel id="task-filters" :collapsed="collapsed" persistent>
      <div class="tools extra">
        <SingleSelect v-model="state" :options="issueStates" aria-label="议题状态" />
        <IssueSourcePicker v-model="repo" :sources="sources" />
      </div>
    </DisclosurePanel>
  </div>
  <Alert v-if="warnings.length" class="notice warning">
    <TriangleAlert aria-hidden="true" />
    <AlertTitle>部分来源待核对</AlertTitle>
    <AlertDescription>
      <ul><li v-for="note in warnings" :key="note">{{ note }}</li></ul>
      <Button variant="outline" :disabled="busy" @click="refresh">重试</Button>
    </AlertDescription>
  </Alert>
  <div class="tools summary" role="status">
    <span v-if="busy">正在读取…</span>
    <span v-else><strong>{{ results.length }}</strong> {{ complete ? '项结果' : '项已读结果' }} · {{ repo ? Number(sources.some(s => s.url === repo)) : sources.length }} 个仓库</span>
    <Button v-if="repo || order !== 'updated' || state !== 'open' || draft" variant="ghost" @click="clear">清除筛选</Button>
  </div>
  <section class="panel task-list" :aria-busy="busy">
    <IssueTable v-if="visible.length" :rows="visible" @open="show" />
    <WorkLoading v-else-if="busy" variant="table" :rows="5" label="正在读取议题" />
    <div v-else class="empty-tasks">
      <strong>{{ !sources.length ? '暂无可用的仓库来源' : !complete ? '当前范围尚未读完' : query || repo || state !== 'open' ? '没有匹配的议题' : '当前范围暂无议题' }}</strong>
      <template v-if="!sources.length">
        <span>在「工程设置 → 研发关联」核对已启用工程的 Issue 跟踪仓库或远端地址。</span>
        <Button as-child variant="outline"><RouterLink :to="projectId ? '/projects/' + encodeURIComponent(projectId) + '?section=external' : '/settings?section=external'">研发关联</RouterLink></Button>
      </template>
    </div>
    <footer v-if="hasMore || results.length > 25" class="tools paging">
      <Button v-if="hasMore" variant="outline" :disabled="busy" @click="more">继续读取</Button>
      <template v-if="results.length > 25">
        <Button variant="outline" size="icon" :disabled="page <= 1" aria-label="上一页" @click="page--"><ChevronLeft /></Button>
        第 {{ page }} 页
        <Button variant="outline" size="icon" :disabled="page * 25 >= results.length" aria-label="下一页" @click="page++"><ChevronRight /></Button>
      </template>
    </footer>
  </section>
  <IssueReader :source="reader?.source" :reader="reader" @close="closeReader" @retry="selected && open(selected)" @restore-focus="restore" />
</template>

<style scoped>
.query { padding:10px 13px; }
.tools { display:flex; flex-wrap:wrap; align-items:center; gap:10px; font-size:12px; }
.search-box { flex:1 1 190px; min-width:0; position:relative; }
.search-box svg { position:absolute; inset-inline-start:8px; top:50%; transform:translateY(-50%); color:var(--brand-color-text-secondary); }
.search-box input { padding-inline-start:29px; }
.extra,.paging { margin-top:10px; border-top:1px solid var(--yss-colors-border); padding-top:10px; }
.summary { justify-content:space-between; color:var(--brand-color-text-secondary); }
.summary strong { font-size:15px; color:var(--brand-color-text); }
.task-list { overflow:clip; }
.empty-tasks { display:grid; justify-items:center; gap:10px; padding:50px 12px; text-align:center; }
.empty-tasks span { color:var(--brand-color-text-secondary); font-size:12px; }
.paging { justify-content:flex-end; padding:10px 14px; margin:0; }
@media (width < 720px) {
  .tools { justify-content:space-between; }
  .search-box { flex-basis:100%; }
}
</style>
