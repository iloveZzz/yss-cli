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
const toggle = (id: string) => (fold.has(id) ? fold.delete(id) : fold.add(id))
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
      (!f.value.filter || t.owner === f.value.filter) &&
      match(t, f.value.q.trim(), props.board),
  ),
)
const acs = computed(() => (props.reader ? progress(props.board.tasks, props.reader) : []))
const filteredAcs = computed(() =>
  acs.value.filter(({ c }) =>
    onlySelected.value
      ? selected.value.includes(c.id)
      : (!f.value.filter || c.frRefs?.includes(f.value.filter)) &&
        [c.title, c.summary, c.id, ...(c.frRefs ?? [])].join(' ').toLowerCase().includes(f.value.q.trim().toLowerCase()),
  ),
)
const related = computed(
  () => new Set(acs.value.filter((x) => selected.value.includes(x.c.id)).flatMap((x) => x.work.map((t) => t.id))).size,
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
const accept = (s: string) => !f.value.status || f.value.status === s
const kanban = computed(() => f.value.mode === '看板')
const taskGroups = computed(() => {
  const matches = filtered.value.filter((t) => accept(t.stage))
  const tree = f.value.mode === '层级'
  const result = hierarchy(tasks.value, matches, f.value.q.trim() ? new Set() : fold, tree)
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
  for (const row of filteredAcs.value.filter((i) => accept(i.status))) {
    const key = kanban.value || removed(row.c) ? row.status : f.value.filter || row.fr || '待核实归属'
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key)!.push(row)
  }
  return [...groups].sort(([a, x], [b, y]) =>
    kanban.value
      ? coverage.indexOf(a) - coverage.indexOf(b)
      : Number(y.some((i) => i.status === '有在办')) - Number(x.some((i) => i.status === '有在办')),
  )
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
const hint = computed(() => ({ team: '搜任务、编号或技能', scope: '搜需求、验收或编号', inbox: '搜待办、任务或编号' })[tab.value])
const rowNumber = (id: string) => props.board.tasks.find((t) => t.id === id)?.number
</script>
<template>
  <div ref="toolbar" class="acb-tools" :class="{ more: f.more }">
    <div class="acb-search">
      <Search /><Input v-model="f.q" :aria-label="hint" :placeholder="hint" @input="onlySelected = false" />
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
    <SingleSelect v-model="f.filter" aria-label="筛选范围" :options="options" />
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
    <button v-for="(s, i) in ['', ...states]" :key="s" :aria-pressed="f.status === s" @click="f.status = s">
      <component
        :is="tab === 'team' ? icons[i - 1] : i === 1 ? CircleDot : i === 2 ? CircleDashed : CheckCircle2"
        v-if="i"
        :data-stage="s"
      />
      {{ s || '全部' }} <b>{{ counts.filter((v) => !s || s === v).length }}</b>
    </button>
    <small>{{ tab === 'scope' ? '仅统计可见团队工作' : tab === 'team' ? '匹配 ' + counts.filter(accept).length + ' 项' : '' }}</small>
  </div>
  <div v-if="tab === 'scope' && selected.length" class="acb-selected acb-line">
    <b>已选 {{ selected.length }} 条</b> ·
    {{ selected.filter((id) => !filteredAcs.some((i) => i.c.id === id && accept(i.status))).length }} 条在筛选外 · 关联
    {{ related }} 项
    <button @click="onlySelected = !onlySelected">{{ onlySelected ? '返回筛选' : '查看已选' }}</button>
    <button
      @click="selected = []"
    >
      清空</button
    ><span class="grow" />
    <Button
      v-for="mode in ['建个人计划', '准备 Bot 草稿', '交办任务']"
      :key="mode"
      :variant="mode === '交办任务' ? 'default' : 'outline'"
      @click="emit('compose', mode)"
      >{{ mode }}</Button
    >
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
      <section v-for="[fr, items] in acGroups" :key="fr">
        <button class="acb-group" @click="toggle(fr)">
          <component :is="fold.has(fr) ? ChevronRight : ChevronDown" /><FileText class="accent" />{{ fr }}
          {{ reader?.frs.find((c) => c.id === fr)?.title }} <small>{{ items.length }} 条</small
          ><progress :value="items.filter((x) => x.work.length).length" :max="items.length" />{{
            items.filter((x) => x.work.length).length
          }}/{{ items.length }} 已关联
        </button>
        <template v-if="!fold.has(fr)">
          <div v-for="{ c, work, status } in items" :key="c.id" class="acb-grid acb-ac acb-row">
            <div class="acb-line">
              <Checkbox
                :aria-label="'选择 ' + c.id"
                :disabled="!!removed(c)"
                :model-value="selected.includes(c.id)"
                @update:model-value="(v) => (selected = v ? [...selected, c.id] : selected.filter((i) => i !== c.id))"
              />
              <button :data-clause="c.id" @click="emit('clause', c.id)">
                <small>{{ c.id }}</small>　{{ c.title }}
                <small v-if="(c.frRefs?.length ?? 0) > 1">另 {{ c.frRefs!.length - 1 }} 项需求</small>
              </button>
            </div>
            <span
              ><b class="acb-badge" :data-stage="status">{{ status }}</b></span
            >
            <span>{{ work.length ? work.length + ' 项' : '—' }}</span><span>{{
              work.find((t) => !t.result)?.next || work[0]?.next
            }}</span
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
              <button @click="emit('open', task.id, request ? decisionKey(request) : undefined)">
                {{ label }}<small>#{{ task.number }} · {{ task.title }}</small>
              </button>
            </div>
            <span>{{ executor(task, board) }}</span><span>{{ kind }}</span
            ><button class="accent" @click="emit('open', task.id, request ? decisionKey(request) : undefined)">
              {{ done ? '查看任务' : request?.review ? '去验收' : request ? '去答复' : '去处理' }} <ChevronRight />
            </button>
          </div>
        </template>
      </section>
    </template>
  </div>
</template>
