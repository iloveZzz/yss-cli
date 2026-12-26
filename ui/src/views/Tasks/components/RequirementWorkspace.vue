<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { Bot, CheckCheck, ChevronDown, ChevronRight, CircleAlert, CircleCheck, Clock3, FileText, History, Pause, Play, Search, Square, X } from '@lucide/vue'
import { matchesReaderText } from '@yss/protocol/spec-reader'
import type { ProgressRun, ProgressView } from '@yss/protocol/board-progress'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Input } from '@/components/ui/input'
import SingleSelect from '@/components/SingleSelect.vue'
import { clauseCells } from '@/domains/markdown'
import type { Clause, Reader } from '@/services/spec-reader'
import { workStatus } from '@/services/acceptance-board'
import { isActive, needsDecision, outcomes, requirementScope, selectedScope, type outcomeRows, type ProgressIntent } from '../schemas/delivery'
import ClauseActions from './ClauseActions.vue'

type Row = ReturnType<typeof outcomeRows>[number]
const props = defineProps<{
  reader: Reader
  entries: Row[]
  delivery?: ProgressView
  busy: boolean
  canWrite: boolean
  local: boolean
}>()
const emit = defineEmits<{
  progress: [intent: ProgressIntent]
  open: [id: string]
  clause: [id: string]
  single: [mode: string, id: string]
  compose: [mode: string]
  records: []
}>()
const selected = defineModel<string[]>('selected', { required: true })
const current = defineModel<string>('current', { required: true })
const query = defineModel<string>('query', { required: true })
const status = defineModel<string>('status', { required: true })
const expanded = defineModel<string[]>('expanded', { required: true })
const deferred = defineModel<string[]>('deferred', { required: true })
const side = ref<HTMLElement>()
const pane = ref<HTMLElement>()
const mobileList = ref(false)
const search = computed(() => query.value.trim())
const filtering = computed(() => !!(search.value || status.value))
const known = computed(() => !!props.delivery || !props.local)
const canStart = computed(() => props.local && props.canWrite && !!props.delivery)
const prepared = computed(() => new Set(canStart.value ? props.delivery?.preparation?.clauses : []))
const hasDecision = (r: Row) => canStart.value && (prepared.value.has(r.c.id) || (r.run && needsDecision(r.run)))
const inventory = computed(() => new Map(props.delivery?.inspection?.map(item => [item.clause, item])))
const obstacle = (r: Row) => {
  if (r.run || !r.valid || prepared.value.has(r.c.id) || !canStart.value) return
  const item = inventory.value.get(r.c.id)
  if (!item) return '本版工作尚未核实'
  if (item.action === 'blocked') return item.reason || '请先核对原任务'
  if (item.action === 'done') return '原任务已有验收依据，需核对当前版本'
}
const available = (r: Row) => r.valid && !r.run && !prepared.value.has(r.c.id) && !obstacle(r)
const passed = (r: Row) => r.outcome === '已通过'
const relevant = (r: Row) => matchesReaderText(r.c.id + ' ' + r.c.title, search.value)
const workable = (r: Row) => available(r) || !props.local
const manual = (r: Row) => !r.run && r.valid && !prepared.value.has(r.c.id) &&
  r.work.some(w => w.stage !== '已结束' && (w.responsibility === '本人处理' || w.executor === 'human'))
const stages: Record<string,(r:Row)=>boolean> = {
  '待我决定': r => !!hasDecision(r),
  '可交给 Bot': r => canStart.value && available(r),
  '人工跟进': manual,
  'Bot 推进中': r => !!r.run && isActive(r.run) && r.run.phase !== 'queued',
  '排队中': r => r.run?.phase === 'queued',
  '等待环境': r => r.run?.phase === 'waiting',
  '已暂停': r => r.run?.phase === 'paused',
  '已停止': r => r.run?.phase === 'stopped',
}
function matchesState(r:Row, name:string) {
  return !name || (Object.hasOwn(stages,name) ? stages[name](r) : r.outcome === name)
}

// A shared clause belongs to every referenced requirement. The ledger, selection
// and filter use the clause id, never the number of times it appears in the tree.
const groups = computed(() => {
  const byFr = new Map<string, Row[]>()
  const invalid = new Map<string, Row[]>()
  for (const row of props.entries) {
    const index = row.valid ? byFr : invalid
    for (const id of row.valid ? new Set(row.c.frRefs) : [row.outcome]) {
      const entries = index.get(id) ?? []
      entries.push(row)
      index.set(id, entries)
    }
  }
  const list = props.reader.frs.map(fr => ({ fr, rows: byFr.get(fr.id) ?? [], valid: true }))
  for (const [id, rows] of invalid)
    list.push({ fr: { id, title: id, summary: '这些条件不计入本版有效验收，请核对规格原文。' }, rows, valid: false })
  return list.map(group => {
    const { fr, rows } = group
    const full = matchesReaderText(fr.id + ' ' + fr.title, search.value)
    const hits = rows.filter(r => (full || relevant(r)) && matchesState(r,status.value))
    return {
      ...group, hits, passed: rows.filter(passed).length,
      matched: !!hits.length || (!rows.length && full && !status.value),
    }
  })
})
const matched = computed(() => groups.value.filter(g => g.matched))
const visible = computed(() => new Set(matched.value.flatMap(g => g.hits.map(row => row.c.id))))
const outside = computed(() => selected.value.filter(id => !visible.value.has(id)))
const related = computed(() => new Set(props.entries.filter(r => selected.value.includes(r.c.id)).flatMap(r => r.work.map(w => w.id))).size)
const active = computed(() => matched.value.find(group => group.fr.id === current.value) ?? matched.value[0])
// Actions on the detail pane follow the displayed matches. The full requirement
// is available separately, with a preview that names any excluded clauses.
const rows = computed(() => active.value?.hits ?? [])
const excluded = computed(() => active.value?.rows.filter(r => !rows.value.includes(r)) ?? [])
const selectable = computed(() => rows.value.filter(row => row.valid && workable(row)))
const remaining = computed(() => rows.value.filter(available))
const constrained = computed(() => rows.value.filter(obstacle))
const complete = computed(() => rows.value.length > 0 && rows.value.every(passed))
const tasks = computed(() => [...new Map(rows.value.flatMap(r => r.work).map(w => [w.id, w])).values()])
const runs = computed(() => rows.value.flatMap(r => r.run ? [r.run] : []))
const paused = computed(() => runs.value.filter(r => r.phase === 'paused'))
const stopped = computed(() => runs.value.filter(r => r.phase === 'stopped'))
const pausable = computed(() => runs.value.filter(r => isActive(r) || r.phase === 'waiting'))
const question = computed(() => canStart.value ? runs.value.find(needsDecision) : undefined)
const reserved = computed(() => rows.value.filter(r => prepared.value.has(r.c.id)))
const key = computed(() => reserved.value.length ? props.delivery?.preparation?.revision : question.value && question.value.id + question.value.updated)
const postponed = computed(() => !!key.value && deferred.value.includes(key.value))
const isMixed = computed(() => !!(key.value || paused.value.length || stopped.value.length || pausable.value.length))
const allExpanded = computed(() => rows.value.every(r => expanded.value.includes(r.c.id)))
const allSelected = computed(() => selectable.value.every(r => selected.value.includes(r.c.id)))
const ready = computed(() => props.delivery?.config || props.delivery?.recommended)
const direct = computed(() => {
  const view = props.delivery
  const setup = view?.config
  if (!view?.verificationKey || !setup || setup.targets.length || filtering.value || prepared.value.size ||
      selected.value.length || !rows.value.length || rows.value.length !== remaining.value.length) return undefined
  const project = view.options.find(p => p.project === setup.jointProject)
  const method = project?.verifiers.find(v => v.id === setup.jointVerifier && v.reportsAcceptance)
  const channel = project?.channels.find(c => c.id === setup.reviewChannel && c.ready)
  const reviewer = channel?.members.find(m => m.id === setup.reviewer && m.id !== channel.coordinator)
  if (!project || !method || !reviewer) return undefined
  return {
    key: view.verificationKey,
    description: [project.name, method.name, '独立验收 ' + reviewer.name].join(' · '),
  }
})
const states = computed(() => [
  {value:'',label:'全部状态'},
  ...[...Object.keys(stages), ...outcomes].flatMap(name => {
    const count = props.entries.filter(r => matchesState(r,name)).length
    return count || status.value === name
      ? [{ value:name, group:outcomes.includes(name) ? '验收结果' : '当前进展', label:name + ' · ' + count + ' 条' }]
      : []
  }),
])
function describe(c: Clause) {
  const cells = c.cells ?? clauseCells(c.summary.split('\n')[0])
  const goal = c.headers?.findIndex(text => /业务目标|业务规则|业务结果|可观察结果|预期结果|需求描述|业务描述/.test(text)) ?? -1
  const compact = (text:string) => text.replace(/[\s*\x60：:]/g,'')
  const omit = [c.id, c.title, c.id + c.title].map(compact)
  const text = cells?.[goal] || cells?.find((cell,index) =>
    cell && !omit.includes(compact(cell)) && !/依据|来源|编号|关联/.test(c.headers?.[index] ?? '') &&
    !/^FR-[\w-]+$/.test(cell)) || (!cells ? c.summary : '')
  if (omit.includes(compact(text))) return ''
  return text.replace(/!?\[([^\]]*)\]\([^)]*\)/g,'$1').replace(/\*\*|\x60/g,'').trim()
}
const showGoal = ref(false)
const goal = computed(() => active.value ? describe(active.value.fr) : '')
const shortGoal = computed(() => {
  const text = goal.value
  if (text.length <= 54) return text
  const boundary = text.lastIndexOf('。', 53)
  return boundary >= 14 ? text.slice(0,boundary+1) : text.slice(0,52) + '…'
})
function phase(row: Row) {
  if (prepared.value.has(row.c.id)) return '待确认准备 · 尚未派发'
  if (obstacle(row)) return obstacle(row)
  if (row.run) {
    const written = row.run.evidence.some(item => item.stage === '自动写回' && item.result === 'passed' && item.receipt)
    return (written ? '本机已写回 · ' : '') + row.step + (needsDecision(row.run) && canStart.value ? ' · 待你决定' : '')
  }
  if (manual(row)) return '人工跟进'
  return row.step
}
const summary = computed(() => {
  if (!rows.value.length) return ['尚无有效验收条件']
  if (!props.local) return ['仅本机当前版本支持 Bot 推进']
  if (!known.value) return ['执行进度待核实']
  if (!props.canWrite) return ['只读 · 可查看验收依据']
  if (reserved.value.length) return [
    postponed.value ? '已暂缓决定' : '待确认工程与验收方式',
    reserved.value.length + ' 条待准备' +
      (prepared.value.size > reserved.value.length ? ' · 清单共 ' + prepared.value.size + ' 条' : '') + ' · 尚未派发',
  ]
  if (question.value) return [
    question.value.clause + ' · ' + (postponed.value ? '已暂缓决定' : '待你决定'),
    question.value.reason,
  ]
  if (complete.value) return [excluded.value.length ? '命中条件均已通过' : '验收条件全部通过']
  if (isMixed.value) {
    const progress = rows.value.filter(r => r.run && !passed(r))
    const head = progress.slice(0, 2).map(r => r.c.id + ' ' + phase(r)).join('，') + (progress.length > 2 ? ' 等 ' + progress.length + ' 条' : '')
    const reason = progress.find(r => r.run?.reason)?.run?.reason
    return [head, reason]
  }
  if (selected.value.length) return ['本需求已选 ' + rows.value.filter(r => selected.value.includes(r.c.id)).length + ' 条']
  if (constrained.value.length) return [
    remaining.value.length ? '可接手 ' + remaining.value.length + ' 条，另有 ' + constrained.value.length + ' 条需核对' : '请先核对原工作与归属',
    constrained.value[0].c.id + ' · ' + obstacle(constrained.value[0]),
  ]
  const n = remaining.value.length
  if (!ready.value) return [n + ' 条待核查', '只读盘点已有任务和证据']
  if (direct.value) return ['立即验收 ' + n + ' 条 · 只读已提交版本', direct.value.description]
  return ['Bot 可接手 ' + n + ' 条验收', '先核对再补测 · 修改代码另行授权']
})
function choose(id: string, focus = false) {
  if (!matched.value.some(g => g.fr.id === id)) clearFilters(false)
  current.value = id
  const move = focus || mobileList.value
  mobileList.value = false
  void nextTick(() => {
    if (move) pane.value?.querySelector('h2')?.focus({ preventScroll: true })
    pane.value?.scrollTo(0, 0)
    side.value?.querySelector<HTMLElement>('[aria-pressed=true]')?.scrollIntoView({block:'nearest'})
  })
}
function locate(id: string) {
  const target = groups.value.find(g => g.rows.some(r => r.c.id === id) && g.fr.id === current.value) ??
    groups.value.find(g => g.rows.some(r => r.c.id === id))
  if (!target) return
  if (!target.hits.some(r => r.c.id === id)) clearFilters(false)
  choose(target.fr.id)
  void nextTick(() => {
    const el = [...(pane.value?.querySelectorAll<HTMLElement>('[data-clause]') ?? [])].find(node => node.dataset.clause === id)
    el?.focus({preventScroll:true})
    el?.scrollIntoView({block:'nearest'})
  })
}
defineExpose({
  locate,
  outsideIds: () => outside.value,
  outsideAllIds: () => props.entries.filter(row=>row.valid && !visible.value.has(row.c.id)).map(row=>row.c.id),
})
watch(() => active.value?.fr.id, () => { showGoal.value = false; pane.value?.scrollTo(0, 0) })
function openList() {
  mobileList.value = true
  void nextTick(() => side.value?.querySelector('input')?.focus())
}
function clearFilters(focus = true) {
  query.value = status.value = ''
  if (focus) void nextTick(() => side.value?.querySelector('input')?.focus())
}
function toggle(list: string[], ids: string[], add: boolean) {
  return add ? [...new Set([...list, ...ids])] : list.filter(id => !ids.includes(id))
}
function delegate() {
  if (!active.value) return
  if (filtering.value) return inspect(remaining.value)
  const scope = requirementScope(active.value.fr.id)
  emit('progress', {action: prepared.value.size ? 'inspect' : 'start', scope,
    verificationKey: direct.value?.key})
}
function inspect(items: Row[]) {
  const ids = items.map(r => r.c.id)
  emit('progress', {action:'inspect', scope:selectedScope(ids), outside:ids.filter(id => !visible.value.has(id))})
}
function preparation() {
  emit('progress', {action:'prepare', scope:selectedScope([...prepared.value])})
}
function command(action: 'pause'|'stop'|'resume'|'history', records: ProgressRun[]) {
  emit('progress', {action, runs:records.map(r => r.id)})
}
</script>
<template>
  <div class="requirements-workspace">
    <div v-if="canWrite && selected.length" class="selection-bar" role="group" aria-label="批量操作">
      <div class="tools" role="status">
        <b>已选 {{ selected.length }} 条</b>
        <span v-if="outside.length" class="amber" :title="outside.join('、')">筛选外 {{ outside.length }} 条</span>
        <span v-if="related">关联工作 {{ related }} 项</span>
        <Button v-if="outside.length" variant="ghost" @click="selected=selected.filter(id=>visible.has(id))">移除筛选外</Button>
      </div>
      <div class="tools">
        <Button variant="ghost" class="clear-selection" aria-label="清空选择" @click="selected = []"><X /><span>清空选择</span></Button>
        <Button v-if="canStart" :disabled="busy" @click="emit('progress', { action:'inspect', scope:selectedScope(selected), outside })">
          核对已选 {{ selected.length }} 条<ChevronRight />
        </Button>
        <Button v-else :disabled="busy" @click="emit('compose','交办任务')">普通交办</Button>
        <ClauseActions label="批量" extra @choose="emit('compose',$event)" />
      </div>
    </div>
    <div class="requirements-layout" :class="{ 'show-list': mobileList }">
      <aside ref="side" class="requirements" aria-label="需求列表">
        <div class="searchbox">
          <Search />
          <Input v-model="query" aria-label="搜索需求或验收条件" placeholder="搜需求、验收或编号" />
          <Button v-if="query" class="clear" variant="ghost" aria-label="清空搜索" @click="query=''; side?.querySelector('input')?.focus()"><X /></Button>
        </div>
        <div class="list-head">
          <span>需求 {{ matched.filter(g => g.valid).length }} 项</span>
          <SingleSelect v-if="known" v-model="status" aria-label="按进展或验收结果筛选" :options="states" :searchable="false" />
        </div>
        <div v-if="filtering" class="filter-note">
          <span role="status">命中 {{ visible.size }} 条验收条件</span>
          <Button variant="ghost" @click="clearFilters()"><X />清除筛选</Button>
        </div>
        <div class="fr-list">
          <Button v-for="group in matched" :key="group.fr.id" variant="ghost" :aria-pressed="active === group" @click="choose(group.fr.id)">
            <small v-if="group.valid">{{ group.fr.id }}</small><span>{{ group.fr.title }}</span>
            <CircleAlert v-if="group.rows.some(hasDecision)" class="amber" aria-label="待决定" />
            <Clock3 v-else-if="group.rows.some(r => r.run?.phase === 'waiting')" aria-label="等待环境" />
            <Clock3 v-else-if="group.rows.some(r => r.run && isActive(r.run))" class="green" aria-label="推进中" />
            <Pause v-else-if="group.rows.some(r => r.run && ['paused','stopped'].includes(r.run.phase))" aria-label="已暂停或停止" />
            <CircleCheck v-else-if="group.rows.length && group.passed === group.rows.length" class="green" aria-label="已通过" />
            <small v-if="group.valid && group.rows.length" class="frac" title="已通过 / 关联">{{ known ? group.passed : '—' }}/{{ group.rows.length }}</small>
            <small v-else>{{ group.rows.length ? group.rows.length + ' 条' : '未关联' }}</small>
          </Button>
          <p v-if="!matched.length" class="quiet">{{ filtering ? '没有匹配需求。' : '本版尚无需求。' }}
          </p>
        </div>
      </aside>
      <section v-if="!active" class="empty focus-pane">
        <p>{{ filtering ? '没有匹配的需求，已保留原选择。' : '未识别到需求或验收条件，请核对规格原文。' }}</p>
        <Button v-if="filtering" variant="outline" @click="clearFilters()">显示全部需求</Button>
        <Button variant="ghost" class="mobile-back" @click="openList">查看需求<ChevronDown /></Button>
      </section>
      <section v-else ref="pane" class="focus-pane" :aria-label="active.fr.title">
        <div class="eyebrow">
          <Button variant="ghost" class="mobile-back" @click="openList">查看需求<ChevronDown /></Button>
          <template v-if="active.valid"><FileText />{{ active.fr.id }}</template>
          <span v-if="tasks.length">关联任务</span>
          <button v-for="work in tasks" :key="work.id" :data-work="work.id" class="accent" @click="emit('open',work.id)">
            {{ work.originLink?.title }} #{{ work.number }}
          </button>
        </div>
        <div class="section-title">
          <h2 tabindex="-1">{{ active.fr.title }}</h2>
          <span v-if="active.valid && rows.length">{{ known ? active.passed + ' / ' + active.rows.length + ' 条已通过' : '验收结果待核实' }}</span>
        </div>
        <div v-if="filtering" class="filter-note">
          <span>已筛选 {{ rows.length }} / {{ active.rows.length }} 条</span>
          <Button variant="ghost" @click="choose(active.fr.id); clearFilters(false)">显示全部</Button>
        </div>
        <div v-if="goal" class="goal">
          <span v-if="showGoal">{{ goal }}</span>
          <span v-else class="goal-preview">{{ shortGoal }}</span>
          <button class="accent goal-toggle" :class="{brief:goal===shortGoal}" :aria-expanded="showGoal" @click="showGoal=!showGoal">
            {{ showGoal ? '收起' : '需求说明' }}<ChevronDown :class="{turned:showGoal}" />
          </button>
        </div>
        <div v-if="active.valid && (!selected.length || isMixed || complete)" class="next-block" :class="{ attention: key || constrained.length, standby: !key && isMixed }">
          <div class="advice">
            <div class="bot-mark"><CircleCheck v-if="complete" /><CircleAlert v-else-if="key" /><Clock3 v-else-if="isMixed" /><Bot v-else /></div>
            <div aria-live="polite"><b>{{ summary[0] }}</b>
              <details v-if="summary[1] && summary[1].length>62 && !direct" :key="summary[1]">
                <summary>查看原因</summary><p>{{ summary[1] }}</p>
              </details>
              <p v-else-if="summary[1]">{{ summary[1] }}</p>
            </div>
          </div>
          <div v-if="rows.length && (!selected.length || isMixed || complete)" class="inline-actions">
            <template v-if="canStart">
              <template v-if="key">
                <Button v-if="postponed" variant="outline" @click="deferred = deferred.filter(id => id !== key)">继续决定</Button>
                <template v-else>
                  <Button v-if="reserved.length" :disabled="busy" @click="preparation">查看准备清单<ChevronRight /></Button>
                  <template v-else-if="question">
                    <Button :disabled="busy" @click="command('resume',[question])">核对并继续</Button>
                    <Button variant="outline" @click="command('history',[question])">查看依据</Button>
                    <Button variant="ghost" :disabled="busy" @click="command('stop',[question])">停止本条</Button>
                  </template>
                  <Button variant="ghost" @click="deferred = [...deferred, key]">稍后决定</Button>
                </template>
              </template>
              <template v-if="pausable.length">
                <Button variant="outline" :disabled="busy" @click="command('pause',pausable)"><Pause />暂停 {{ pausable.length }} 条</Button>
                <Button variant="ghost" :disabled="busy" @click="command('stop',pausable)"><Square />停止 {{ pausable.length }} 条</Button>
              </template>
              <Button v-if="paused.length" variant="outline" :disabled="busy" @click="command('resume',paused)"><Play />继续已暂停的 {{ paused.length }} 条</Button>
              <Button v-if="stopped.length" variant="outline" :disabled="busy" @click="command('resume',stopped)">核对已停止的 {{ stopped.length }} 条</Button>
              <Button v-if="!isMixed && remaining.length && !selected.length" :disabled="busy" @click="delegate">
                <Bot />{{ filtering ? '仅核对命中 ' + remaining.length + ' 条' : prepared.size ? '加入准备清单' : ready ? '让 Bot 推进并验收' : '先核查并准备验收' }}
                <span v-if="remaining.length !== rows.length">余下 {{ remaining.length }} 条</span>
              </Button>
              <Button v-if="direct" variant="outline" :disabled="busy" @click="inspect(remaining)">调整范围</Button>
              <Button v-if="constrained.length && !selected.length" variant="outline" :disabled="busy" @click="inspect(constrained)">核对受限的 {{ constrained.length }} 条</Button>
              <Button v-if="excluded.length && !selected.length && excluded.some(available)" :disabled="busy" variant="outline" @click="inspect(active.rows.filter(available))">核对本需求全部可接手项</Button>
            </template>
            <Button v-if="complete" variant="outline" @click="expanded=toggle(expanded,rows.map(r=>r.c.id),!allExpanded)">
              <CheckCheck />{{ allExpanded ? '收起验收明细' : '展开验收明细' }}
            </Button>
            <Button v-if="runs.length" variant="ghost" class="to-records" aria-label="查看执行记录" title="查看执行记录" @click="emit('records')">
              <History /><span>执行记录</span>
            </Button>
          </div>
        </div>
        <div v-if="canStart && isMixed && !selected.length && remaining.length" class="other-work">
          <span>{{ remaining.length }} 条未委托</span>
          <Button variant="outline" :disabled="busy" @click="inspect(remaining)">{{ reserved.length ? '追加' : '推进余下' }} {{ remaining.length }} 条</Button>
        </div>
        <div class="section-title checks-title">
          <h3>验收条件 <span>{{ rows.length }}</span></h3>
          <Button v-if="canWrite && selectable.length" variant="ghost" @click="selected = toggle(selected,selectable.map(r=>r.c.id),!allSelected)">
            {{ allSelected ? '取消全选' : filtering ? '选中命中项' : '全选本组' }}
          </Button>
        </div>
        <div v-for="row in rows" :key="row.c.id" class="check-line">
          <Checkbox v-if="canWrite && row.valid && (workable(row) || selected.includes(row.c.id))"
            :aria-label="'选择 ' + row.c.id" :model-value="selected.includes(row.c.id)"
            @update:model-value="selected = toggle(selected,[row.c.id],$event===true)" />
          <Pause v-else-if="row.run?.phase === 'paused'" /><Square v-else-if="row.run?.phase === 'stopped'" />
          <CircleAlert v-else-if="hasDecision(row)" class="amber" /><CircleCheck v-else-if="passed(row)" class="green" />
          <Clock3 v-else-if="row.run" /><FileText v-else />
          <Collapsible :open="expanded.includes(row.c.id)" @update:open="expanded = toggle(expanded,[row.c.id],$event)">
            <CollapsibleTrigger as-child>
              <Button variant="ghost" class="ac-row" :data-clause="row.c.id">
                <small>{{ row.c.id }}</small><b>{{ row.c.title }}</b>
                <span class="result" :class="{ green:passed(row), amber:row.outcome==='未通过' }">{{ known || !row.valid ? row.outcome : '待核实' }}</span>
                <ChevronDown :class="{ turned:expanded.includes(row.c.id) }" />
              </Button>
            </CollapsibleTrigger>
            <div class="meta">
              {{ known ? phase(row) : '进度待核实' }}
              <span v-for="work in row.work" :key="work.id"> · {{ work.originLink?.title }} #{{ work.number }}</span>
              <span v-if="row.valid && (row.c.frRefs?.length ?? 0)>1"> · 共享 {{ row.c.frRefs?.filter(id=>id!==active?.fr.id).join('、') }}</span>
            </div>
            <CollapsibleContent class="points">
              <p v-if="row.run?.reason">{{ row.run.reason }}</p>
              <template v-if="describe(row.c)"><b>核查要点</b><p>{{ describe(row.c) }}</p></template>
              <p v-if="row.run?.evidence.length" class="muted">最近依据 · {{ row.run.evidence.at(-1)?.detail }}</p>
              <div class="inline-actions">
                <Button v-if="row.run" variant="outline" @click="command('history',[row.run])">查看过程与依据</Button>
                <Button v-else-if="canStart && prepared.has(row.c.id)" variant="outline" @click="preparation">查看准备清单</Button>
                <Button v-else-if="canStart && available(row)" variant="outline" :disabled="busy" @click="inspect([row])">只委托这一条</Button>
                <Button variant="ghost" @click="emit('clause',row.c.id)">原文与关联工作</Button>
                <Button v-for="work in row.work" :key="work.id" variant="ghost" @click="emit('open',work.id)">
                  {{ work.originLink?.title }} #{{ work.number }} · {{ workStatus(work) }}
                </Button>
                <Button v-for="id in row.c.frRefs?.filter(x=>x!==active?.fr.id && groups.some(g=>g.fr.id===x))" :key="id" variant="ghost" @click="choose(id,true)">查看 {{ id }}<ChevronRight /></Button>
                <ClauseActions v-if="canWrite && row.valid" :label="row.c.id" extra @choose="emit('single',$event,row.c.id)" />
              </div>
            </CollapsibleContent>
          </Collapsible>
        </div>

      </section>
    </div>
  </div>
</template>
<style scoped src="./requirement-workspace.css"></style>
