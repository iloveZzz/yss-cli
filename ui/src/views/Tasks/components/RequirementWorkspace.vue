<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { ChevronDown, ChevronRight, CircleAlert, CircleCheck, CircleDashed, Clock3, ListFilter, Pause, Search, Square, X } from '@lucide/vue'
import { matchesReaderText } from '@yss/protocol/spec-reader'
import type { ProgressRun, ProgressView } from '@yss/protocol/board-progress'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Input } from '@/components/ui/input'
import SingleSelect from '@/components/SingleSelect.vue'
import type { Reader } from '@/services/spec-reader'
import { workStatus } from '@/services/acceptance-board'
import { isActive, needsDecision, outcomes, selectedScope, type outcomeRows, type ProgressIntent } from '../schemas/delivery'
import ClauseActions from './ClauseActions.vue'
import { availableForVerification, canFillGap, canRecord, describe, observationSummary, precheckNotes, progressLabel,
  recheckHeld, statusCounts, statusLabel, verificationContext } from '../schemas/acceptance'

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
const side = ref<HTMLElement>()
const pane = ref<HTMLElement>()
const mobileList = ref(false)
const search = computed(() => query.value.trim())
const taskNumber = computed(() => /^#\d+$/.test(search.value) ? Number(search.value.slice(1)) : undefined)
const historicalSearch = computed(() => taskNumber.value !== undefined &&
  props.entries.some(row => row.work.some(work => work.number === taskNumber.value && work.deliveryHistory)))
const filtering = computed(() => !!(search.value || status.value))
const known = computed(() => !!props.delivery || !props.local)
const canStart = computed(() => props.local && props.canWrite && !!props.delivery)
const hasDecision = (r: Row) => canStart.value && r.run && needsDecision(r.run)
const inventory = computed(() => new Map(props.delivery?.inspection?.map(item => [item.clause, item])))
const obstacle = (r: Row) => {
  if (r.run || !r.valid || !canStart.value) return
  const item = inventory.value.get(r.c.id)
  if (!item) return '本版工作尚未核实'
  if (item.action === 'blocked') return item.reason || '请先核对原任务'
  if (item.action === 'done') return '原任务已有验收依据，需核对当前版本'
}
const available = (r: Row) => canStart.value && availableForVerification(r, inventory.value.get(r.c.id))
const passed = (r: Row) => r.outcome === '已通过'
// Only search work already linked to a visible clause in this edition.
function matchesClause(c: Row['c']) {
  return matchesReaderText(c.id + ' ' + c.title, search.value) ||
    (!/^(?:ac|fr)-/i.test(search.value) && matchesReaderText(describe(c), search.value))
}
const relevant = (r: Row) => taskNumber.value === undefined ? matchesClause(r.c) :
  r.work.some(work => work.number === taskNumber.value)
const workable = (r: Row) => r.valid && (!props.local || available(r))
const manual = (r: Row) => !r.run && r.valid &&
  r.work.some(w => !w.deliveryHistory && w.stage !== '已结束' && (w.responsibility === '本人处理' || w.executor === 'human'))
function phase(row:Row) {
  if (!row.valid) return row.outcome
  if (!known.value) return '待核实'
  if (row.run) return progressLabel(row.run)
  if (manual(row)) return '人工跟进'
  return obstacle(row) ? '需核对' : row.outcome
}
function matchesState(r:Row, name:string) {
  if (!name || r.outcome===name) return true
  if (name==='待验收') return available(r)
  return r.run ? statusLabel(r.run)===name : phase(r)===name
}
function icon(r:Row) {
  if (passed(r)) return CircleCheck
  if (hasDecision(r) || r.run?.phase==='blocked' || r.outcome==='未通过' || obstacle(r)) return CircleAlert
  if (r.run?.phase==='paused') return Pause
  if (r.run?.phase==='stopped') return Square
  return r.run ? Clock3 : CircleDashed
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
    const full = taskNumber.value === undefined && matchesClause(fr)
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
const active = computed(() => matched.value.find(group => group.fr.id === current.value) ?? matched.value[0])
const rows = computed(() => active.value?.hits ?? [])
const work = (row:Row) => row.work.find(w=>!w.deliveryHistory && w.id===row.run?.task)
const notes = (row:Row) => row.run ? precheckNotes(row.run,work(row)) : []
watch(() => rows.value.length===1 ? rows.value[0].c.id : '', id => {
  if (id && !expanded.value.includes(id)) expanded.value = [...expanded.value,id]
},{immediate:true})
const selectable = computed(() => rows.value.filter(workable))
const choosing = ref(false)
const selecting = computed(() => props.canWrite && (choosing.value || !!selected.value.length))
const allSelected = computed(() => selectable.value.every(r => selected.value.includes(r.c.id)))
const chosen = computed(() => props.entries.filter(row => selected.value.includes(row.c.id) && available(row)))
const canVerify = computed(() => canStart.value && !outside.value.length && !!selected.value.length &&
  selected.value.length<=1000 && chosen.value.length===selected.value.length)
const modeButton = ref<HTMLButtonElement>()
watch([() => props.reader.specId,() => props.reader.version,canStart], () => { choosing.value=false })
watch(() => selected.value.length, (count, previous) => {
  if (previous && !count) choosing.value=false
})
function toggleChoosing() {
  const opening = !selecting.value
  choosing.value=opening
  if (!opening) selected.value=[]
  void nextTick(() => {
    if (opening) pane.value?.querySelector<HTMLElement>('[role=checkbox]')?.focus()
    else modeButton.value?.focus()
  })
}
function verify(ids:string[]) {
  if (props.busy || !canStart.value || !ids.length || ids.length>1000) return
  emit('progress',{action:'auto',scope:selectedScope(ids),verificationOnly:true})
}
function summary(rows:Row[]) {
  const runs = rows.flatMap(r => r.run ? [r.run] : [])
  const stats = statusCounts(runs).map(s => s.label+' '+s.count)
  const waiting = rows.filter(available).length
  if (waiting && runs.length) stats.push('待验收 '+waiting)
  return stats.join(' · ')
}
const states = computed(() => {
  const names = new Set(['待验收', '人工跟进', '需核对', ...props.entries.flatMap(r => r.run ? [statusLabel(r.run)] : []), ...outcomes])
  if (status.value) names.add(status.value)
  names.delete('验收通过')
  return [{value:'',label:'全部状态'}, ...[...names].flatMap(name => {
    const count = props.entries.filter(r => matchesState(r,name)).length
    return count || status.value === name
      ? [{ value:name, group:outcomes.includes(name) ? '验收结果' : '当前进展', label:name + ' · ' + count }]
      : []
  })]
})
const showGoal = ref(false)
const goal = computed(() => active.value ? describe(active.value.fr) : '')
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
  expanded.value = toggle(expanded.value,[id],true)
  void nextTick(() => {
    const el = [...(pane.value?.querySelectorAll<HTMLElement>('[data-clause]') ?? [])].find(node => node.dataset.clause === id)
    el?.focus({preventScroll:true})
    el?.scrollIntoView({block:'nearest'})
  })
}
defineExpose({
  locate, selecting, openList, focusRows:rows,
  showMatches: () => { mobileList.value=true; side.value?.querySelector('.fr-list')?.scrollTo(0,0) },
  outsideIds: () => outside.value,
  outsideAllIds: () => props.entries.filter(row=>row.valid && !visible.value.has(row.c.id)).map(row=>row.c.id),
})
watch(() => active.value?.fr.id, () => { showGoal.value = false; pane.value?.scrollTo(0, 0) })
function openList(anchor?:string) {
  // Keep the open condition in context without clearing a filter or hiding the list on small screens.
  if (anchor) {
    const target = matched.value.find(g=>g.fr.id===current.value && g.hits.some(r=>r.c.id===anchor)) ??
      matched.value.find(g=>g.hits.some(r=>r.c.id===anchor))
    if (target) {
      current.value=target.fr.id
      expanded.value=toggle(expanded.value,[anchor],true)
    }
  }
  mobileList.value = true
  void nextTick(() => {
    side.value?.querySelector('input')?.focus()
    if (anchor) side.value?.querySelector<HTMLElement>('[aria-pressed=true]')?.scrollIntoView({block:'nearest'})
  })
}
function clearFilters(focus = true) {
  query.value = status.value = ''
  if (focus) void nextTick(() => side.value?.querySelector('input')?.focus())
}
function toggle(list: string[], ids: string[], add: boolean) {
  return add ? [...new Set([...list, ...ids])] : list.filter(id => !ids.includes(id))
}
function command(action: 'history', run: ProgressRun) {
  emit('progress', {action, runs:[run.id]})
}
</script>
<template>
  <div class="requirements-workspace">
    <div v-if="selecting" class="selection-bar" role="group" aria-label="批量操作">
      <div class="tools" role="status">
        <b>已选 {{ selected.length }} 条</b>
        <Button v-if="outside.length" variant="ghost" @click="selected=selected.filter(id=>visible.has(id))">移除筛选外 {{ outside.length }} 条</Button>
        <span v-else-if="selected.length>1000">每次最多 1000 条</span>
        <span v-else-if="canStart && selected.length && !canVerify">部分条件的进度已改变</span>
      </div>
      <div class="tools">
        <Button v-if="canStart" :disabled="busy || !canVerify" @click="verify(selected)">验收所选</Button>
        <Button v-else-if="!local" :disabled="busy || !selected.length || !!outside.length" @click="emit('compose','交办任务')">普通交办</Button>
        <ClauseActions v-if="!local && selected.length && !outside.length" label="批量" @choose="emit('compose',$event)" />
        <Button variant="ghost" @click="toggleChoosing">取消选择</Button>
      </div>
    </div>
    <div class="requirements-layout" :class="{ 'show-list': mobileList }">
      <aside ref="side" class="requirements" aria-label="需求列表">
        <div class="searchbox">
          <Search />
          <Input v-model="query" aria-label="搜索需求或验收条件" aria-description="输入 # 和任务号可查关联条件" placeholder="搜需求、验收或 #任务号" />
          <Button v-if="query" class="clear" variant="ghost" aria-label="清空搜索" @click="query=''; side?.querySelector('input')?.focus()"><X /></Button>
        </div>
        <div class="list-head">
          <span>需求 {{ matched.filter(g => g.valid).length }} 项</span>
          <SingleSelect v-if="known" v-model="status" aria-label="按进展或验收结果筛选" :options="states" :searchable="false" />
        </div>
        <div v-if="filtering" class="filter-note">
          <span role="status">{{ historicalSearch ? '历史关联' : '命中' }} {{ visible.size }} 条验收条件</span>
          <Button variant="ghost" @click="clearFilters()"><X />清除筛选</Button>
        </div>
        <div class="fr-list">
          <Button v-for="group in matched" :key="group.fr.id" variant="ghost" :aria-pressed="active === group" @click="choose(group.fr.id)">
            <small v-if="group.valid">{{ group.fr.id }}</small>
            <span>{{ group.fr.title }}
              <small v-if="group.hits.some(hasDecision)" class="warn">待决定</small>
              <small v-else-if="group.hits.some(r=>r.outcome==='未通过')" class="warn">未通过</small>
              <small v-else-if="group.hits.some(r=>phase(r)==='待复验')" class="warn">待复验</small>
            </span>
            <CircleCheck v-if="group.rows.length && group.passed===group.rows.length" class="green" aria-label="已通过" />
            <Clock3 v-else-if="group.hits.some(r=>r.run && isActive(r.run))" class="green" aria-label="执行中" />
            <small v-if="group.valid && group.rows.length" class="frac" aria-label="已通过数量">{{ known ? group.passed : '—' }}/{{ group.rows.length }}</small>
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
          <Button variant="ghost" class="mobile-back" @click="openList"><ListFilter />需求列表</Button>
          <span v-if="active.valid">{{ active.fr.id }}</span>
          <span v-if="active.valid && known && active.rows.length">{{ active.passed }} / {{ active.rows.length }} 通过</span>
          <Button v-if="filtering" variant="ghost" @click="clearFilters(false)"><X />清除筛选</Button>
        </div>
        <h2 tabindex="-1">{{ active.fr.title }}</h2>
        <div class="section-title">
          <span class="scope-status">{{ summary(rows) }}</span>
          <button v-if="goal" class="subtle" :aria-expanded="showGoal" @click="showGoal=!showGoal">
            需求说明<ChevronDown :class="{turned:showGoal}" />
          </button>
        </div>
        <p v-if="showGoal" class="goal">{{ goal }}</p>
        <div class="section-title checks-title">
          <h3>验收条件 <small>{{ rows.length }}</small></h3>
          <button v-if="canWrite && selectable.length && !selecting" ref="modeButton" class="subtle" @click="toggleChoosing">选择范围</button>
          <button v-if="selecting && selectable.length" class="subtle" @click="selected=toggle(selected,selectable.map(r=>r.c.id),!allSelected)">
            {{ allSelected ? '取消本组' : '全选本组' }}
          </button>
        </div>
        <p v-if="!rows.length" class="quiet">此需求尚未关联验收条件</p>
        <div v-for="row in rows" :key="row.c.id" class="check-line">
          <label v-if="selecting && (workable(row) || selected.includes(row.c.id))" class="pick">
            <Checkbox :aria-label="'选择 ' + row.c.id" :model-value="selected.includes(row.c.id)"
              @update:model-value="selected=toggle(selected,[row.c.id],$event===true)" />
          </label>
          <Collapsible class="check-body" :open="expanded.includes(row.c.id)" @update:open="expanded=toggle(expanded,[row.c.id],$event)">
            <CollapsibleTrigger as-child>
              <button class="ac-row" :data-clause="row.c.id" :aria-label="[row.c.id,row.c.title,phase(row)].join(' ')">
                <component :is="icon(row)" aria-hidden="true" :class="{green:passed(row),warn:icon(row)===CircleAlert}" />
                <small>{{ row.c.id }}</small><b>{{ row.c.title }}</b>
                <span class="result" :class="{green:passed(row),warn:icon(row)===CircleAlert}">{{ phase(row) }}</span>
                <ChevronDown :class="{turned:expanded.includes(row.c.id)}" aria-hidden="true" />
              </button>
            </CollapsibleTrigger>
            <CollapsibleContent class="points">
              <template v-if="verificationContext(row.c).steps && verificationContext(row.c).steps!==describe(row.c)">
                <small>验证操作</small><p>{{verificationContext(row.c).steps}}</p>
              </template>
              <template v-if="describe(row.c)"><small>预期结果</small><p>{{ describe(row.c) }}</p></template>
              <template v-if="verificationContext(row.c).boundary">
                <small>验证范围</small><p>{{verificationContext(row.c).boundary}}</p>
              </template>
              <div v-for="note in notes(row)" :key="note.label" class="finding">
                <b>{{note.label}} · 任务 #{{work(row)?.number}}</b>
                <p>{{note.text}}</p>
              </div>
              <p v-if="obstacle(row)" class="warn">{{ obstacle(row) }}</p>
              <p v-if="row.run && observationSummary(row.run)" class="quiet">{{observationSummary(row.run)}}</p>
              <p v-if="row.run?.priorReason && !row.run.renewal">上次原因 · {{row.run.priorReason}}</p>
              <p v-if="row.run?.reason" class="excerpt">{{ row.run.reason }}</p>
              <p v-if="row.run?.evidence.some(e=>e.stage==='自动写回' && e.result==='passed' && e.receipt)">本机已写回</p>
              <div class="tools">
                <Button v-if="row.run && canStart && canRecord(row.run,work(row))" variant="outline" :disabled="busy"
                  @click="emit('progress',{action:'finding',runs:[row.run.id]})">记录实测</Button>
                <Button v-if="row.run?.renewal?.token && canStart && rows.length>1" variant="outline" :disabled="busy"
                  @click="emit('progress',{action:'renew',runs:[row.run.id]})">{{row.run.precheckHold ? '修复后复验' : '只核对本条'}}</Button>
                <Button v-else-if="row.run && canStart && rows.length>1 && canFillGap(row.run,work(row))" variant="outline" :disabled="busy"
                  @click="emit('progress',{action:'gap',runs:[row.run.id]})">{{row.run.precheckHold ? '修复后复验' : '只补验本条'}}</Button>
                <Button v-else-if="row.run && canStart && rows.length>1 && recheckHeld(row.run)" variant="outline" :disabled="busy"
                  @click="emit('progress',{action:'resume',runs:[row.run.id]})">{{row.run.currentTarget ? '按当前 Home 验收' : '修复后复验'}}</Button>
                <Button v-if="row.run" variant="outline" @click="command('history',row.run)">执行依据</Button>
                <Button v-else-if="!selecting && available(row)" variant="outline" :disabled="busy" @click="verify([row.c.id])">验收此项</Button>
                <Button variant="ghost" @click="emit('clause',row.c.id)">原文与关联工作</Button>
                <ClauseActions v-if="!local && canWrite && row.valid" :label="row.c.id" @choose="emit('single',$event,row.c.id)" />
              </div>
              <div v-if="row.work.length || (row.c.frRefs?.length ?? 0)>1" class="tools references">
                <button v-for="work in row.work" :key="work.id" class="subtle" @click="emit('open',work.id)">
                  {{ work.originLink?.title }} #{{ work.number }} · {{ work.deliveryHistory ? '历史关联' : work.id===row.run?.task ? '当前任务' : workStatus(work) }}
                </button>
                <button v-for="id in row.c.frRefs?.filter(x=>x!==active?.fr.id && groups.some(g=>g.fr.id===x))"
                  :key="id" class="subtle" @click="choose(id,true)">共享 {{ id }}<ChevronRight /></button>
              </div>
            </CollapsibleContent>
          </Collapsible>
        </div>
      </section>
    </div>
  </div>
</template>
<style scoped src="./requirement-workspace.css"></style>
