<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { ChevronDown, ChevronRight, CircleDashed, CircleDot, FileText, History, ListChecks, ListFilter, Search, X } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { fr, notes, type AC, type Task } from './model'
import { summary, scopeStates } from './progress'
import { phase, phases } from './team'
import QuickActions from './QuickActions.vue'
import Choice from './Choice.vue'
import type { Pilot } from './pilot'
import extracts from './extracts.json'

const props = defineProps<{
  items: AC[]
  chosen: string[]
  readonly: boolean
  pilot: Pilot
  state: (a: AC) => string
  linked: (id: string) => Task[]
}>()
const emit = defineEmits<{
  quick: [id: string, mode: string]
  open: [a: AC]
  source: [id: string]
  work: [id: number]
  board: [id: string]
  toggle: [id: string]
  clear: []
}>()
const current = defineModel<string>('current', { required:true })
const query = defineModel<string>('query', { required:true })
const status = defineModel<string>('status', { required:true })
const scope = defineModel<string>('scope', { required:true })
const expanded = defineModel<string[]>('expanded', { required:true })
const mobileList = ref(false)
const list = ref<HTMLElement>()
const pane = ref<HTMLElement>()
const excerpts: Record<string,string[]> = extracts
const states = { all: '全部状态', ...Object.fromEntries(scopeStates.map(k=>[k,k])) }
const groups = computed(() => Object.keys(fr).filter(k => scope.value==='all' || scope.value===k).map(id=>{
  const cards = props.items.filter(a => a.fr.includes(id))
  return { id, cards, active: cards.filter(a => props.state(a)===scopeStates[0]).length,
    linked: cards.filter(a => !a.excluded && props.linked(a.id).length).length }
}).filter(group => group.cards.length))
const group = computed(() => groups.value.find(g => g.id === current.value) ?? groups.value[0])
const rows = computed(() => (group.value?.cards ?? []).map(a => {
  const links = props.linked(a.id)
  return { a, state:props.state(a), links, note:summary(a,links,props.pilot) }
}))
const highlight = computed(() =>
  rows.value.find(({a,links}) => links.length && !a.excluded && notes[a.id])?.a ??
  rows.value.find(({a}) => !a.excluded && notes[a.id])?.a)
const allowed = computed(() => rows.value.flatMap(r => r.a.excluded ? [] : [r.a.id]))
const all = computed(() => allowed.value.every(id => props.chosen.includes(id)))
const tasks = computed(() => [...new Map(rows.value.flatMap(row => row.links.map(t => [t.id,t] as const))).values()])
const ongoing = computed(() => tasks.value.filter(t => phase(t)!==4))
function selectGroup() {
  const selecting = !all.value
  for (const id of allowed.value) if (props.chosen.includes(id)!==selecting) emit('toggle',id)
}
function select(id: string) {
  current.value = id
  mobileList.value = false
  void nextTick(() => {
    pane.value?.scrollTo({top:0})
    pane.value?.querySelector('h2')?.focus({ preventScroll:true })
  })
}
function toggle(id:string) {
  expanded.value = expanded.value.includes(id) ? expanded.value.filter(k=>k!==id) : [...expanded.value,id]
}
watch(() => group.value?.id, () => {
  void nextTick(() => list.value?.querySelector('[aria-pressed=true]')?.scrollIntoView({block:'nearest'}))
},{immediate:true})
function position() {
  return { active: group.value?.id, list: list.value?.scrollTop, detail: pane.value?.scrollTop, compact: mobileList.value }
}
function restore(saved: ReturnType<typeof position>, trigger?: string) {
  mobileList.value = saved.compact
  void nextTick(() => {
    list.value?.scrollTo(0, saved.list ?? 0)
    pane.value?.scrollTo(0, saved.detail ?? 0)
    if (trigger) pane.value?.querySelector<HTMLButtonElement>(`[data-board-link="${trigger}"]`)?.focus({ preventScroll: true })
  })
}
defineExpose({ position, restore })
</script>
<template>
  <div class="requirements-workspace p4-master">
    <div class="requirements-layout" :class="{'show-list':mobileList || !group}">
      <aside class="requirements" aria-label="需求列表">
        <div class="searchbox">
          <Search/>
          <Input v-model="query" aria-label="搜索需求或验收条件" placeholder="搜需求、验收或 #任务号"/>
          <Button v-if="query" class="clear" variant="ghost" aria-label="清空搜索" @click="query=''"><X/></Button>
        </div>
        <div class="list-head">
          <span>需求 {{groups.length}} 项 · 验收 {{items.length}} 条</span>
          <Choice label="按关联状态筛选" :options="states" v-model="status" />
        </div>
        <div v-if="query || status!=='all' || scope!=='all'" class="tools">
          <Button variant="ghost" @click="emit('clear')">清除筛选<X/></Button>
        </div>
        <div ref="list" class="fr-list">
          <Button v-for="g in groups" :key="g.id" variant="ghost" :aria-pressed="group?.id===g.id" @click="select(g.id)">
            <span class="fr-title"><small>{{g.id}}</small>{{fr[g.id]}}</span>
            <span class="frac"><small>{{g.active ? '在办 '+g.active : g.linked?'有关联':'本版未关联'}}</small>{{g.cards.length}} 条</span>
          </Button>
          <p v-if="!groups.length" class="quiet">没有匹配的需求或验收条件。</p>
        </div>
      </aside>
      <section v-if="group" ref="pane" class="focus-pane" :aria-label="fr[group.id]">
        <div class="requirement-content">
          <div class="eyebrow">
            <Button variant="ghost" class="mobile-back" @click="mobileList=true"><ListFilter/>需求列表</Button>
            <b class="green">{{ group.id }}</b>
            <span>{{ group.linked }} 条已关联工作</span>
          </div>
          <div class="requirement-title">
            <h2 tabindex="-1">{{ fr[group.id] }}</h2>
            <Button v-if="tasks.length" variant="outline" :data-board-link="group.id" @click="emit('board', group.id)">按需求看任务<ChevronRight/></Button>
          </div>
          <div v-if="highlight" class="rule-preview">
            <p>{{ notes[highlight.id] }}</p>
            <button type="button" data-slot="read-rule" class="subtle" @click="emit('source',highlight.id)">
              <FileText />{{ highlight.id }} · {{ highlight.title }}<ChevronRight/>
            </button>
          </div>
          <div v-if="tasks.length" class="next-step">
            <b>{{ ongoing.length }} 项在办 · {{ tasks.length-ongoing.length }} 项已结束</b>
            <button data-slot="open-work" v-for="task in ongoing.slice(0,2)" :key="task.id" class="subtle" @click="emit('work',task.id)">
              <span>#{{task.id}} {{task.title}}</span><small>{{phases[phase(task)]}}</small><ChevronRight/>
            </button>
          </div>
          <div class="section-title checks-title">
            <b>验收条件 {{ rows.length }}</b>
            <button data-slot="select-group" v-if="!readonly && allowed.length" class="subtle" @click="selectGroup">
              <ListChecks/>{{ all ? '取消本组' : '全选本组' }}
            </button>
          </div>
          <div v-for="{a,state,links,note} in rows" :key="a.id" class="p4-check" :class="{picked:chosen.includes(a.id)}">
            <div class="p4-condition">
              <label v-if="!readonly && !a.excluded" class="p4-pick">
                <Checkbox :model-value="chosen.includes(a.id)" :aria-label="'选择 '+a.id" @update:model-value="emit('toggle',a.id)"/>
              </label>
              <button type="button" data-slot="read-clause" class="p4-row" :aria-expanded="expanded.includes(a.id)" :data-clause="a.id" @click="toggle(a.id)">
                <component :is="state===scopeStates[0]?CircleDot:state===scopeStates[2]?History:CircleDashed" :class="{green:state===scopeStates[0]}"/>
                <span><strong>{{a.title}}</strong><small>{{a.id}} {{a.fr.length>1?' · 共享':''}}</small></span>
                <small>{{state}}</small>
                <component :is="expanded.includes(a.id) ? ChevronDown : ChevronRight"/>
              </button>
              <QuickActions v-if="!readonly && !a.excluded" :id="a.id" @choose="emit('quick',a.id,$event)" />
            </div>
            <div v-if="expanded.includes(a.id)" class="points">
              <dl v-if="excerpts[a.id]" class="check-steps">
                <dt>操作与前提</dt><dd>{{excerpts[a.id][0]}}</dd>
                <dt>预期结果</dt><dd>{{excerpts[a.id][1]}}</dd>
              </dl>
              <p v-if="notes[a.id]">{{notes[a.id]}}</p>
              <p v-if="note">{{note}}</p>
              <div class="tools">
                <Button variant="outline" @click="emit('open',a)">{{a.excluded ? '查看条件' : '查看验收与安排工作'}}</Button>
                <Button variant="ghost" @click="emit('source',a.id)"><FileText/>规格依据</Button>
                <Button v-if="links.length" variant="ghost" :data-board-link="a.id" @click="emit('board',a.id)">{{links.length}} 项关联工作<ChevronRight/></Button>
              </div>
            </div>
          </div>
        </div>
      </section>
    </div>
  </div>
</template>
<style scoped src="../../../ui/src/views/Tasks/components/requirement-workspace.css"></style>
<style scoped>
.p4-master .requirements { margin:0; width:auto; }
.p4-master .requirements-layout { height:100%; }
.p4-master { height:100%; }
.p4-master .focus-pane { text-align:start; }
.p4-master .fr-list .fr-title { display:block;white-space:normal; }
.p4-master .next-step { display:grid; gap:5px; margin-top:16px; }
.p4-master .next-step .subtle { text-align:left; }
.p4-master :is(.subtle,.p4-row) { height:auto; border:0; background:transparent; }
.p4-master .subtle { padding:3px 0; text-align:start; }
.p4-master .p4-row { padding:10px 2px; }
.p4-master .p4-condition:has(.p4-row:hover) { background:var(--base); }
.p4-master .rule-preview { margin-top:10px; font-size:14px; line-height:1.8; }
.p4-master .rule-preview p { margin:0; }
.p4-master .rule-preview button { line-height:1.45; margin-top:5px; }
@media (width < 720px),(pointer:coarse) {
  .p4-master .subtle { min-height:44px; }
}
.next-step .subtle span { min-width:0;flex:1; }
.p4-check { border-top:1px solid var(--acb-line); }
.p4-check.picked { background:var(--wash); }
.p4-condition,.p4-row,.p4-pick { display:flex;gap:9px;align-items:center; }
.p4-row { flex:1;padding:11px 0;text-align:left;min-width:0;font-size:14px; }
.p4-row span { min-width:0;flex:1; }
.p4-row strong { font-weight:500; }
.p4-row small { display:block; }
.p4-row[aria-expanded=true] { color:var(--acb-accent); }
.p4-row:hover,.p4-row:focus-visible { color:var(--acb-accent); }
.p4-pick { padding:6px; }
.p4-master .p4-condition button:has(>svg:only-child) { padding:6px; }
.p4-check .points { padding:4px 14px 14px; }
@container requirements (width <720px) {
  .p4-master .requirements-layout {height:auto}
  .p4-condition,.p4-row { gap:5px; }
  .p4-row > small { max-width:4em; }
  .p4-master .p4-pick { min-height:44px; }
}
</style>
