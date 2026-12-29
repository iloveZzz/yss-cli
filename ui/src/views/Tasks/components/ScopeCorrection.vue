<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, watch } from 'vue'
import { ArrowRight, Check, Search } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import DrawerTitle from './DrawerTitle.vue'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import SingleSelect from '@/components/SingleSelect.vue'
import type { BoardAction, BoardSnapshot, Work } from '@/services/acceptance-board'
import { readSpec, type Reader } from '@/services/spec-reader'
import { errorMessage } from '@/services/workbench'
import { progress } from '../schemas/board'

const props = defineProps<{task:Work; board:BoardSnapshot; team:string; busy:boolean}>()
const emit = defineEmits<{bind:[action: Extract<BoardAction,{kind:'bind'}>]; cancel:[]}>()
// The board may be displaying a different spec. Editing here must not replace its selection.
const original = props.task.scope
const revision = props.task.revision
const spec = ref(original?.spec ?? '')
const doc = shallowRef<Reader>()
const problem = ref('')
const retry = ref(0)
const query = ref('')
const reason = ref('')
const selected = ref<string[]>([])
const primary = ref('')
const review = ref(false)
const preview = ref<HTMLElement>()
const reasonLabel = ref<HTMLLabelElement>()
function edit() {
  review.value = false
  void nextTick(() => reasonLabel.value?.querySelector('input')?.focus())
}
defineExpose({ review, edit })
const onlySelected = ref(false)
const specs = computed(() => props.board.specs.map(s=>({value:s.id,label:s.title})))
const visible = computed(() => specs.value.some(s=>s.value===spec.value))
watch([spec,visible,retry], async ([id,allowed],_,cleanup) => {
  doc.value = undefined
  problem.value = query.value = ''
  onlySelected.value = review.value = false
  selected.value = id===original?.spec ? [...original.clauses] : []
  primary.value = id===original?.spec ? original.primary : ''
  if (!id || !allowed) return
  const request = new AbortController()
  cleanup(() => request.abort())
  try {
    const result = await readSpec(id,!!props.team,request.signal)
    if (!request.signal.aborted && result.specId===id) doc.value = result
  } catch (e) {
    if (!request.signal.aborted) problem.value = errorMessage(e)
  }
}, {immediate:true})

const clauses = computed(() => doc.value ? progress([],doc.value).filter(row=>row.valid).map(row=>row.c) : [])
const chosen = computed(() => clauses.value.filter(c=>selected.value.includes(c.id)))
const unavailable = computed(() => selected.value.filter(id=>!chosen.value.some(c=>c.id===id)))
const shown = computed(() => clauses.value.filter(c => (!onlySelected.value || selected.value.includes(c.id)) &&
  [c.id,c.title,...(c.frRefs??[])].join(' ').toLowerCase().includes(query.value.trim().toLowerCase())))
const requirements = computed(() => {
  const possible = new Set(chosen.value.flatMap(c=>c.frRefs ?? []))
  const common = [...possible].filter(id=>chosen.value.every(c=>c.frRefs?.includes(id)))
  return (doc.value?.frs ?? []).filter(fr=> (!possible.size || (common.length ? common.includes(fr.id) : possible.has(fr.id))) &&
    !doc.value?.issues?.some(issue=>issue.clauseId===fr.id))
    .map(fr=>({value:fr.id,label:fr.id+' '+fr.title}))
})
watch(requirements, options => {
  if (!doc.value) return
  if (!options.some(option=>option.value===primary.value)) primary.value = options.length===1 ? options[0].value : ''
})
const children = computed(() => {
  if (!original || original.spec!==spec.value || !doc.value?.version || doc.value.version===original.version) return []
  const seen = new Set([props.task.id])
  const result:Work[] = []
  for (const id of seen) {
    for (const child of props.board.tasks) {
      if (child.parent!==id || seen.has(child.id)) continue
      seen.add(child.id)
      result.push(child)
    }
  }
  return result
})
const descendants = computed(() => children.value.map(({id,revision})=>({id,revision})))
watch(() => JSON.stringify([props.task.revision,descendants.value]), () => { review.value = false })
const stale = computed(() => props.task.revision!==revision)
const valid = computed(() => !props.busy && !stale.value && !!doc.value?.version && visible.value &&
  !unavailable.value.length && requirements.value.some(o=>o.value===primary.value) && !!reason.value.trim())
function submit() {
  if (!valid.value || !doc.value?.version) return
  if (!review.value) {
    review.value = true
    void nextTick(() => preview.value?.focus())
    return
  }
  emit('bind',{kind:'bind',spec:spec.value,version:doc.value.version,clauses:[...selected.value],primary:primary.value,
    reason:reason.value.trim(), descendants:children.value.length ? descendants.value : undefined})
}
</script>
<template>
  <div class="acb-scroll correction" tabindex="-1">
    <DrawerTitle :title="'#' + task.number + '　' + task.title" />
    <small v-if="original">{{original.primary}} · {{original.clauses.length}} 条 · {{original.version.slice(0,12)}}</small>
    <p v-if="stale" role="alert">任务已更新，请返回并重新核对。</p>
    <template v-else-if="!review">
      <label>目标规格<SingleSelect v-model="spec" :options="specs" aria-label="目标规格" /></label>
      <div v-if="problem" role="alert">{{problem}} <Button variant="outline" @click="retry++">重试</Button></div>
      <small v-else-if="!visible">请选取可读规格</small>
      <small v-else-if="!doc" role="status">正在读取当前版…</small>
      <small v-else-if="!doc.version" role="alert">当前版本无法核实</small>
      <template v-else>
        <div class="acb-line"><b>验收条件</b><small>{{doc.version.slice(0,12)}}</small><span class="grow" />
          <button class="accent" :aria-pressed="onlySelected" @click="onlySelected=!onlySelected;query=''">
            {{onlySelected?'显示全部':'已选 '+selected.length+' 条'}}
          </button>
        </div>
        <div v-if="unavailable.length" role="alert">{{ unavailable.join('、') }} 已移出或待核实
          <Button variant="outline" @click="selected=chosen.map(c=>c.id)">移除失效项</Button>
        </div>
        <div class="acb-search"><Search/><Input v-model="query" type="search" aria-label="查找验收条件" placeholder="搜需求编号、验收编号或名称" /></div>
        <div class="correction-list">
          <label v-for="c in shown" :key="c.id" class="acb-line">
            <Checkbox :model-value="selected.includes(c.id)" :aria-label="c.id+' '+c.title"
              @update:model-value="selected=$event===true ? [...selected,c.id] : selected.filter(id=>id!==c.id)" />
            <span>{{c.id}}　{{c.title}}</span><small>{{c.frRefs?.join(' · ')}}</small>
          </label>
          <small v-if="!shown.length">没有匹配的验收条件</small>
        </div>
        <label>主需求<SingleSelect v-model="primary" aria-label="主需求" :options="requirements" /></label>
        <small v-if="!selected.length">仅关联主需求，不含验收条件</small>
        <label ref="reasonLabel">更正理由<Input v-model="reason" placeholder="说明调整原因" /></label>
      </template>
    </template>
    <template v-else>
      <b ref="preview" tabindex="-1">{{doc?.title}} · {{doc?.version?.slice(0,12)}}</b>
      <small v-if="original">原范围　{{original.primary}} · {{original.clauses.join('、') || '仅主需求'}}</small>
      <p>新范围　{{primary}} · {{selected.join('、') || '仅主需求'}}</p>
      <p>{{reason}}</p>
      <section v-if="children.length" class="acb-box">
        <b>同时更正 {{children.length}} 项下级任务</b>
        <p v-for="child in children" :key="child.id">#{{child.number}} {{child.title}} · {{child.scope?.clauses.join('、')}} · {{child.stage}}</p>
      </section>
      <p role="status">更正后回到待开始，需重新核实执行者与授权。原版意见和证据不迁移。</p>
    </template>
  </div>
  <footer class="intake-footer">
    <div class="acb-line">
      <Button variant="ghost" :disabled="busy" @click="review ? edit() : emit('cancel')">{{ review?'返回修改':'取消' }}</Button>
      <span class="grow" />
      <Button :disabled="!valid" @click="submit">
        <Check v-if="review" />{{review ? children.length ? '确认整组更正' : '确认更正' : '核对更正范围'}}<ArrowRight v-if="!review" />
      </Button>
    </div>
  </footer>
</template>
<style scoped>
.correction .acb-search { flex:none; max-width:none; }
.correction-list { overflow-y:auto; flex:none; max-height:min(30dvh,260px); }
.correction-list label { padding:8px 4px; border-bottom:1px solid var(--acb-line); cursor:pointer; }
.correction-list label:hover { background:var(--acb-tint); }
.correction-list label span { flex:1; min-width:100px; }
.correction button[aria-pressed=true] { text-decoration:underline; }
</style>
