<script lang="ts">
// Only keep the current return trip in memory. A permission change discards it.
let previousView: { identity: string; restore: string } | undefined
</script>
<script setup lang="ts">
import { onBeforeRouteLeave } from 'vue-router'
import { computed, ref, reactive, watch, nextTick } from 'vue'
import {
  List,
  Columns3,
  FolderTree,
  Search,
  ChevronRight,
  ChevronDown,
  Layers,
  FileText,
  UserRoundPlus,
  CheckCircle2,
  CircleDot,
  Clock,
  CircleDashed,
  FileQuestion,
  Inbox,
  SlidersHorizontal,
} from '@lucide/vue'
import { Input } from '@/components/ui/input'
import { Checkbox } from '@/components/ui/checkbox'
import { Button } from '@/components/ui/button'
import SingleSelect from '@/components/SingleSelect.vue'
import type { BoardSnapshot, Work } from '@/services/acceptance-board'
import type { Reader } from '@/services/spec-reader'
import { decisionKey } from '@/features/acceptance-board'
import { choices, person, executor, progress, coverage, stages, hierarchy, inbox, match, removed } from '../schemas/board'
const props = defineProps<{ board: BoardSnapshot; reader?: Reader; view: string; project: string; busy: boolean }>()
const emit = defineEmits<{ open: [id: string, target?: string]; clause: [id: string]; remind: [t: Work]; compose: [mode: string] }>()
const selected = defineModel<string[]>('selected', { required: true })
const spec = defineModel<string>('spec', { required: true })
const tab = computed(() => (props.view === 'scope' ? 'scope' : props.view === 'inbox' ? 'inbox' : 'team'))
const initial = (mode: string) => ({ mode, q: '', status: '', filter: '', more: false })
const filters = reactive({ team: initial('层级'), scope: initial('列表'), inbox: initial('列表') })
const f = computed(() => filters[tab.value])
const onlySelected = ref(false)
const selectedIds = computed(() => new Set(selected.value))
function selectClauses(ids: string[], checked: boolean) {
  const next = new Set(selectedIds.value)
  for (const id of ids) {
    if (checked) next.add(id)
    else next.delete(id)
  }
  selected.value = [...next]
}
const toolbar = ref<HTMLElement>()
const scroller = () => toolbar.value?.closest<HTMLElement>('.workbench-scroll')
watch(
  () => props.reader?.version,
  () => {
    onlySelected.value = false
    filters.scope.filter = ''
  },
)
watch(selected, (items) => {
  if (!items.length) onlySelected.value = false
})
const source = ref('')
const group = ref('按交付任务')
const fold = reactive(new Set<string>())
const reviewFold = reactive(new Set<string>())
const clauseFold = computed(() => onlySelected.value ? reviewFold : fold)
watch(onlySelected, () => reviewFold.clear())
function accessKey() {
  const b = props.board
  return JSON.stringify([
    b.identity,
    b.members.find((m) => m.id === b.actor)?.roles,
    b.tasks.map((t) => t.id),
    b.specs.map((s) => [s.id, !!s.versions]),
  ])
}
onBeforeRouteLeave((to) => {
  previousView = ['/bots', '/specs/', '/repositories'].some((path) => to.path.startsWith(path))
    ? {
        identity: accessKey(),
        restore: JSON.stringify({
          top: scroller()?.scrollTop ?? 0,
          tab: tab.value,
          filters,
          selected: selected.value,
          spec: spec.value,
          version: props.reader?.version,
          source: source.value,
          group: group.value,
          fold: [...fold],
          only: onlySelected.value,
        }),
      }
    : undefined
})
const restore = previousView?.identity === accessKey() ? JSON.parse(previousView.restore) : undefined
previousView = undefined
if (restore) {
  Object.assign(filters, restore.filters)
  source.value = restore.source
  group.value = restore.group
  for (const id of restore.fold) fold.add(id)
  spec.value = restore.spec
  watch(
    () => props.reader,
    (reader) => {
      if (!reader || reader.specId !== restore.spec || reader.version !== restore.version) return
      selected.value = restore.selected.filter((id: string) => reader.acs.some((c) => c.id === id))
      void nextTick(() => {
        filters.scope.filter = restore.filters.scope.filter
        onlySelected.value = restore.only && selected.value.length > 0
        if (tab.value === restore.tab) void nextTick(() => scroller()?.scrollTo(0, restore.top))
      })
    },
    { once: true },
  )
}
function toggle(id: string, folded = fold) {
  if (folded.has(id)) folded.delete(id)
  else folded.add(id)
}
const tasks = computed(() =>
  props.board.tasks.filter((t) =>
    source.value === '个人计划'
      ? t.personal
      : !t.personal && (!source.value || (source.value === '频道工作' ? !!t.channel : !t.scope)),
  ),
)
const filtered = computed(() =>
  tasks.value.filter(
    (t) =>
      (!props.project || t.projects.includes(props.project)) &&
      (!filters.team.filter || t.owner === filters.team.filter) &&
      match(t, filters.team.q.trim(), props.board),
  ),
)
const acs = computed(() => (props.reader ? progress(props.board.tasks, props.reader) : []))
const filteredAcs = computed(() =>
  acs.value.filter(({ c }) =>
    onlySelected.value
      ? selectedIds.value.has(c.id)
      : (!filters.scope.filter || c.frRefs?.includes(filters.scope.filter)) &&
        [c.title, c.summary, c.id, ...(c.frRefs ?? [])].join(' ').toLowerCase().includes(filters.scope.q.trim().toLowerCase()),
  ),
)
const related = computed(
  () => new Set(acs.value.filter((x) => selectedIds.value.has(x.c.id)).flatMap((x) => x.work.map((t) => t.id))).size,
)
const todos = computed(() => inbox(props.board))
const filteredTodos = computed(() =>
  todos.value.filter(
    (i) =>
      (!f.value.filter || f.value.filter === i.kind) &&
      (match(i.task, f.value.q.trim(), props.board) || i.label.includes(f.value.q.trim())),
  ),
)
const statusOf = (done: boolean) => (done ? '已处理' : '待处理')
const counts = computed(() =>
  tab.value === 'team'
    ? filtered.value.map((t) => t.stage)
    : tab.value === 'scope'
      ? filteredAcs.value.map((i) => i.status)
      : filteredTodos.value.map((i) => statusOf(i.done)),
)
const states = computed(() => (tab.value === 'team' ? stages : tab.value === 'scope' ? coverage : ['待处理', '已处理']))
const icons = [CircleDashed, CircleDot, Clock, FileQuestion, CheckCircle2]
const scopeStatus = computed(() => onlySelected.value ? '' : filters.scope.status)
const activeStatus = computed(() => tab.value === 'scope' ? scopeStatus.value : f.value.status)
const accept = (s: string) => !activeStatus.value || activeStatus.value === s
function filterStatus(status: string) {
  if (tab.value === 'scope') onlySelected.value = false
  f.value.status = status
}
// Each tab keeps its own filters. Inbox always counts all outstanding actions.
const visibleTasks = computed(() => filtered.value.filter((t) => !filters.team.status || t.stage === filters.team.status))
const visibleAcs = computed(() => filteredAcs.value.filter((i) => !scopeStatus.value || i.status === scopeStatus.value))
const outside = computed(() => selectedIds.value.size - visibleAcs.value.filter(({ c }) => selectedIds.value.has(c.id)).length)
const totals = computed(() => ({
  team: visibleTasks.value.length,
  scope: spec.value && !props.reader ? undefined : visibleAcs.value.length,
  inbox: todos.value.filter((item) => !item.done).length,
}))
const kanban = computed(() => f.value.mode === '看板')
const taskGroups = computed(() => {
  const tree = f.value.mode === '层级'
  const result = hierarchy(tasks.value, visibleTasks.value, f.value.q.trim() ? new Set() : fold, tree)
  const groups = new Map<string, typeof result>()
  for (const item of result) {
    const t = tree ? tasks.value.find((t) => t.id === item.group)! : item.t
    const title = kanban.value
      ? t.stage
      : group.value === '按状态'
        ? t.stage
        : group.value === '按负责人'
          ? person(t.owner)
          : group.value === '按工程'
            ? t.projects.map((i) => props.board.projects.find((p) => p.id === i)?.name).join(' · ')
            : group.value === '按规格与需求'
              ? t.scope?.primary || '待归属'
              : props.board.specs.find((s) => s.id === t.scope?.spec)?.title || (t.personal ? '个人计划' : '工程维护')
    if (!groups.has(title)) groups.set(title, [])
    groups.get(title)!.push(item)
  }
  return [...groups].sort(([a], [b]) => (kanban.value ? states.value.indexOf(a) - states.value.indexOf(b) : 0))
})
const acGroups = computed(() => {
  const groups = new Map<string, typeof acs.value>()
  for (const row of visibleAcs.value) {
    const key = kanban.value || removed(row.c) ? row.status : (!onlySelected.value && filters.scope.filter) || row.fr || '待核实归属'
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key)!.push(row)
  }
  return [...groups].sort(([a, x], [b, y]) =>
    kanban.value
      ? coverage.indexOf(a) - coverage.indexOf(b)
      : Number(y.some((i) => i.status === '有在办')) - Number(x.some((i) => i.status === '有在办')),
  ).map(([fr, items]) => {
    const ids = items.filter(({ c }) => !removed(c)).map(({ c }) => c.id)
    const checked = ids.filter((id) => selectedIds.value.has(id)).length
    return { fr, items, ids, checked, linked: items.filter((x) => x.work.length).length }
  })
})
const options = computed(() =>
  tab.value === 'team'
    ? [
        { value: '', label: '全部负责人' },
        ...[...new Set(tasks.value.map((t) => t.owner))].map((value) => ({ value, label: person(value) })),
      ]
    : tab.value === 'scope'
      ? [{ value: '', label: '全部需求' }, ...(props.reader?.frs.map((c) => ({ value: c.id, label: c.id + ' ' + c.title })) ?? [])]
      : [{ value: '', label: '全部类型' }, ...choices([...new Set(todos.value.map((i) => i.kind))])],
)
function todoTarget(kind: string, done: boolean) {
  if (done) return
  if (['配置与派发', '核实交接', '执行异常'].includes(kind)) return 'handoff'
  if (['人工处理', '审阅'].includes(kind)) return 'delivery'
}
function coverageLabel(work: import('@/services/acceptance-board').Work[], clause:string) {
  const seen = new Set<string>()
  const passed = new Set<string>()
  const signed = new Set<string>()
  for (const t of work) {
    for (const p of t.proofs) {
      if (p.version !== t.scope?.version || !p.clauses.includes(clause) || !['联调','复验','实测'].includes(p.kind)) continue
      seen.add(p.id)
      if (p.result === 'passed') passed.add(p.id)
    }
    for (const d of t.decisions) {
      if (d.review && d.review.version === t.scope?.version && d.review.clauses.includes(clause) &&
          d.answer === '确认此分支' && !d.invalid) signed.add(d.id)
    }
  }
  return [seen.size && '实测记录 ' + seen.size + '（通过 ' + passed.size + '）',
    signed.size && '历史签收 ' + signed.size + ' 项'].filter(Boolean).join(' · ')
}
const hint = computed(() => ({ team: '搜任务、编号或技能', scope: '搜需求、验收或编号', inbox: '搜待办、任务或编号' })[tab.value])
const rowNumber = (id: string) => props.board.tasks.find((t) => t.id === id)?.number
</script>
<template>
  <slot :totals="totals" />
  <div ref="toolbar" class="acb-tools" :class="{ more: f.more }">
    <div class="acb-search">
      <Search /><Input v-model="f.q" :aria-label="hint" :placeholder="hint" @input="tab === 'scope' && (onlySelected = false)" />
    </div>
    <Button class="acb-filter" variant="outline" aria-label="筛选" :aria-expanded="f.more" @click="f.more = !f.more"
      ><SlidersHorizontal
    /></Button>
    <SingleSelect
      v-if="tab === 'team'"
      v-model="group"
      aria-label="分组"
      :options="choices(['按交付任务', '按规格与需求', '按工程', '按负责人', '按状态'])"
    />
    <SingleSelect v-model="f.filter" aria-label="筛选范围" @update:model-value="tab === 'scope' && (onlySelected = false)" :options="options" />
    <SingleSelect
      v-if="tab === 'team'"
      v-model="source"
      aria-label="工作来源"
      :options="[{ value: '', label: '全部工作' }, ...choices(['频道工作', '工程维护', '个人计划'])]"
    />
    <span class="grow" />
    <template v-if="tab === 'scope'">
      <SingleSelect
        v-model="spec"
        aria-label="规格"
        placeholder="选择规格"
        :options="board.specs.map((s) => ({ value: s.id, label: s.title }))"
      />
      <code>{{ reader?.version?.slice(0, 12) }}</code>
    </template>
    <small v-if="tab === 'inbox'">{{ person(board.actor) }} · 我的工作</small>
    <div v-else class="acb-modes">
      <button
        v-for="mode in tab === 'team' ? ['层级', '看板', '列表'] : ['列表', '看板']"
        :key="mode"
        :aria-pressed="f.mode === mode"
        @click="f.mode = mode"
      >
        <component :is="mode === '层级' ? FolderTree : mode === '看板' ? Columns3 : List" />{{ mode }}
      </button>
    </div>
  </div>
  <div class="acb-states">
    <button v-for="(s, i) in ['', ...states]" :key="s" :aria-pressed="activeStatus === s" @click="filterStatus(s)">
      <component
        :is="tab === 'team' ? icons[i - 1] : i === 1 ? CircleDot : i === 2 ? CircleDashed : CheckCircle2"
        v-if="i"
        :data-stage="s"
      />
      {{ s || '全部' }} <b>{{ counts.filter((v) => !s || s === v).length }}</b>
    </button>
    <small>{{ tab === 'scope' ? '仅统计可见团队工作' : tab === 'team' ? '匹配 ' + totals.team + ' 项' : '' }}</small>
  </div>
  <div v-if="!counts.filter(accept).length" class="acb-empty">
    <Inbox /><b>{{
      tab === 'scope' && !spec ? '尚无可读规格' : tab === 'team' && !board.tasks.length ? '还没有交付任务' : '没有匹配项'
    }}</b>
    <span v-if="tab === 'team' && !board.tasks.length">从需求进展选择验收条款，或直接交办工程维护。</span>
  </div>
  <div v-else class="acb-table" :class="{ kanban }">
    <template v-if="tab === 'team'">
      <div v-if="!kanban" class="acb-grid acb-head">
        <span><FolderTree /> 交付目标 / 子任务</span><span>当前进展 / 下一步</span><span>对应验收</span><span>负责人 / 执行者</span
        ><span>工作状态</span>
      </div>
      <section v-for="[title, items] in taskGroups" :key="title">
        <button class="acb-group" @click="toggle('t' + title)">
          <component :is="fold.has('t' + title) ? ChevronRight : ChevronDown" /><Layers class="accent" />{{ title
          }}<small>{{ items.filter((i) => !i.context).length }} 项工作</small>
        </button>
        <template v-if="!fold.has('t' + title)">
          <div
            v-for="{ t, depth, context, direct, success } in items"
            :key="t.id"
            class="acb-grid acb-row"
            :class="{ context }"
            :style="{ '--nest': Math.min(depth, 6) }"
          >
            <div class="acb-title">
              <button
                v-if="direct.length && f.mode === '层级'"
                :aria-label="(fold.has(t.id) ? '展开' : '收起') + '子任务'"
                @click="toggle(t.id)"
              >
                <component :is="fold.has(t.id) ? ChevronRight : ChevronDown" /></button
              ><span v-else />
              <component :is="icons[stages.indexOf(t.stage)]" :data-stage="t.stage" />
              <button :data-work="t.id" @click="emit('open', t.id)">
                <small>#{{ t.number }}</small> {{ t.title }}
              </button>
              <small v-if="direct.length"
                ><progress :max="direct.length" :value="success" /> {{ success }}/{{ direct.length }} 子任务</small
              >
            </div>
            <span
              >{{ t.blocked || t.next }}<small v-if="t.parent && f.mode !== '层级'">上级 #{{ rowNumber(t.parent) }}</small></span
            >
            <button class="accent" @click="emit('open', t.id)">
              {{
                t.scope?.clauses.length === 1
                  ? t.scope.clauses[0]
                  : t.scope?.clauses.length
                    ? t.scope.clauses.length + ' 条验收'
                    : t.scope?.primary || '工程维护'
              }}
            </button>
            <span><UserRoundPlus v-if="!t.executor" /> {{ person(t.owner) }} · {{ executor(t, board) }}</span>
            <span
              ><b class="acb-badge" :data-stage="t.stage">{{ t.result || t.stage }}</b
              ><small v-if="t.unsynced">未同步</small></span
            >
            <ChevronRight />
          </div>
        </template>
      </section>
    </template>
    <template v-else-if="tab === 'scope'">
      <div v-if="!kanban" class="acb-grid acb-ac acb-head">
        <span>需求 / 验收条件</span><span>工作状态</span><span>团队任务</span><span>进展与验收依据</span>
      </div>
      <section
        v-for="{ fr, items, ids, checked, linked } in acGroups"
        :key="fr"
        :class="{ 'acb-scope-tree': !kanban }"
        role="group"
        :aria-label="fr"
      >
        <div class="acb-group acb-scope-group">
          <Checkbox
            v-if="!kanban"
            :aria-label="'全选 ' + fr + ' 当前筛选的验收条款'"
            :disabled="!ids.length"
            :model-value="!checked ? false : checked === ids.length ? true : 'indeterminate'"
            @update:model-value="selectClauses(ids, $event === true)"
          />
          <button :aria-expanded="!clauseFold.has(fr)" @click="toggle(fr, clauseFold)">
            <span class="acb-scope-name">
              <component :is="clauseFold.has(fr) ? ChevronRight : ChevronDown" /><FileText class="accent" />
              <span>{{ fr }} {{ reader?.frs.find((c) => c.id === fr)?.title }}</span>
            </span>
            <small class="acb-scope-count">
              <progress aria-hidden="true" :value="linked" :max="items.length" />{{ linked }}/{{ items.length }} 已关联
            </small>
          </button>
        </div>
        <template v-if="!clauseFold.has(fr)">
          <div v-for="{ c, work, status } in items" :key="c.id" class="acb-grid acb-ac acb-row" :class="{ 'is-selected': selectedIds.has(c.id) }">
            <div class="acb-line">
              <Checkbox
                :aria-label="'选择 ' + c.id"
                :disabled="!!removed(c)"
                :model-value="selectedIds.has(c.id)"
                @update:model-value="selectClauses([c.id], $event === true)"
              />
              <button :data-clause="c.id" @click="emit('clause', c.id)">
                <small>{{ c.id }}</small>
                <span>
                  {{ c.title }}
                  <small v-if="(c.frRefs?.length ?? 0) > 1">另 {{ c.frRefs!.length - 1 }} 项需求</small>
                </span>
              </button>
            </div>
            <span
              ><b class="acb-badge" :data-stage="status">{{ status }}</b></span
            >
            <span>{{ work.length ? work.length + ' 项' : '—' }}</span><span>{{
              work.find((t) => !t.result)?.next || work[0]?.next
            }}<small v-if="work.length">{{ coverageLabel(work,c.id) }}</small></span
            ><ChevronRight />
          </div>
        </template>
      </section>
    </template>
    <template v-else>
      <section v-for="done in [false, true]" v-show="accept(statusOf(done))" :key="String(done)">
        <button class="acb-group" @click="toggle('d' + done)">
          {{ done ? '已处理' : '待我处理' }} {{ filteredTodos.filter((i) => i.done === done).length }} <ChevronDown />
        </button>
        <template v-if="!!f.status || fold.has('d' + done) === done">
          <div
            v-for="{ task, kind, label, request } in filteredTodos.filter((i) => i.done === done)"
            :key="task.id + kind + request?.id + request?.revision"
            class="acb-grid acb-todo acb-row"
          >
            <div class="acb-line">
              <Checkbox
                v-if="task.personal"
                :model-value="done"
                aria-label="处理或恢复提醒"
                :disabled="busy"
                @update:model-value="emit('remind', task)"
              /><Inbox v-else />
              <button @click="emit('open', task.id, request ? decisionKey(request) : todoTarget(kind, done))">
                {{ label }}<small>#{{ task.number }} · {{ task.title }}</small>
              </button>
            </div>
            <span>{{ executor(task, board) }}</span><span>{{ kind }}</span
            ><button class="accent" @click="emit('open', task.id, request ? decisionKey(request) : todoTarget(kind, done))">
              {{ done ? '查看任务' : request?.review ? '去验收' : request ? '去答复' : '去处理' }} <ChevronRight />
            </button>
          </div>
        </template>
      </section>
    </template>
  </div>
  <div v-if="tab === 'scope' && selected.length" class="acb-selected" role="group" aria-label="批量操作">
    <div class="acb-selection-info">
      <span role="status">
        <b>已选 {{ selected.length }} 条</b>
        <span v-if="outside">{{ outside }} 条在筛选外</span>
        <span>关联 {{ related }} 项</span>
      </span>
      <Button variant="ghost" class="accent" @click="onlySelected = !onlySelected">{{ onlySelected ? '返回筛选' : '查看已选' }}</Button>
      <Button variant="ghost" @click="selected = []">清空</Button>
    </div>
    <div class="acb-selection-actions">
      <Button
        v-for="mode in ['建个人计划', '准备 Bot 草稿', '交办任务']"
        :key="mode"
        :variant="mode === '交办任务' ? 'default' : 'outline'"
        @click="emit('compose', mode)"
      >{{ mode }}</Button>
    </div>
  </div>
</template>
