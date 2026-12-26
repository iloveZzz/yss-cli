<script setup lang="ts">
import { computed, ref, useId, useTemplateRef, watch } from 'vue'
import { Bot, Check, ChevronDown, ChevronRight, CircleAlert, FileText, FolderOpen, FolderPlus,
  ListPlus, LockKeyhole, Settings2, ShieldCheck, Undo2, UserRound } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import SingleSelect from '@/components/SingleSelect.vue'
import type { ProgressConfig, ProgressView } from '@yss/protocol/board-progress'
import type { BoardSnapshot } from '@/services/acceptance-board'
import type { Reader } from '@/services/spec-reader'
import { dshReadOnlyView } from '@/services/workbench'
import { progress } from '../schemas/board'
import { canResume, inScope, memberName, needsDecision, outcomeRows, phaseNames, projectName, selectedScope,
  type ProgressIntent, type ProgressOperation, type ProgressPanel } from '../schemas/delivery'
import ProgressSetup from './ProgressSetup.vue'

const props = defineProps<{
  panel: ProgressPanel; view: ProgressView; reader?: Reader; board: BoardSnapshot; busy: boolean
}>()
const emit = defineEmits<{
  submit:[operation:ProgressOperation]; cancel:[]; channel:[project:string]; verifier:[project:string, acceptance:boolean]; projects:[]
  progress:[intent:ProgressIntent]; open:[id:string]
}>()
const setup = useTemplateRef<InstanceType<typeof ProgressSetup>>('setup')
const choiceId = useId()
const mode = props.panel.mode
const preparing = mode === 'prepare'
const selecting = mode === 'scope' || preparing
const title = computed(() => props.reader?.title || props.board.specs.find(s=>s.id===props.panel.origin?.spec)?.title)
const runs = computed(() => props.view.runs.filter(run => props.panel.runs?.includes(run.id)))
const scopeName = props.panel.scope.kind === 'all' ? '本版全部条件' :
  props.panel.scope.kind === 'requirement' ? props.panel.scope.requirement + ' 关联条件' : '所选条件'
const prepared = computed(() => new Set(props.view.preparation?.clauses))
const inventory = computed(() => new Map(props.view.inspection?.map(item => [item.clause, item])))
const rows = computed(() => {
  if (!props.reader) return []
  return outcomeRows(progress([...props.board.tasks,...(props.board.related ?? [])],props.reader),props.view.runs)
    .filter(row => inScope(row,props.panel.scope)).map(row => {
      const id = row.c.id
      const fact = inventory.value.get(id)
      const reason = !row.valid ? row.step : row.run ? row.step :
        !preparing && prepared.value.has(id) ? '已在准备清单' :
          !fact ? '尚未核实' : fact.action === 'blocked' ? fact.reason || '需核实原任务' :
            fact.action === 'done' ? '原任务已有验收依据，请核实当前记录' : ''
      const work = row.work.find(w => w.id === fact?.task)
      return { ...row, id, fact, reason, work }
    })
})
const eligible = computed(() => rows.value.filter(row => !row.reason).map(r => r.id))
// The draft is a snapshot, never an expanding "select all" on a live list.
const selection = ref([...(props.panel.initial ?? eligible.value)])
const chosen = computed(() => eligible.value.filter(id => selection.value.includes(id)))
const verificationOnly = computed(() => !!props.panel.verificationOnly ||
  (preparing && chosen.value.some(id => props.view.preparation?.verificationOnly?.includes(id))))
const outside = computed(() => chosen.value.filter(id => props.panel.outside?.includes(id)))
const expanded = ref(!!props.panel.initial || !!outside.value.length || (rows.value.length <= 4 && (!preparing || eligible.value.length !== rows.value.length)))
const labels = {
  selected:'已选', open:'未选', pending:'待准备', blocked:'需核对', tracked:'推进中', paused:'已暂停或停止', done:'已通过',
}
type Bucket = keyof typeof labels
function bucket(row:typeof rows.value[number]):Bucket {
  if (!row.reason) return chosen.value.includes(row.id) ? 'selected' : 'open'
  if (!row.valid) return 'blocked'
  if (row.run) {
    if (row.run.phase === 'passed') return 'done'
    if (needsDecision(row.run)) return 'blocked'
    return canResume(row.run) ? 'paused' : 'tracked'
  }
  return !preparing && prepared.value.has(row.id) ? 'pending' : 'blocked'
}
const breakdown = computed(() => {
  const counts = new Map<Bucket, number>()
  for (const row of rows.value) {
    const key = bucket(row)
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return (Object.keys(labels) as Bucket[]).map(tone => ({
    tone, label:labels[tone], count:counts.get(tone) ?? 0,
  })).filter(part => part.count)
})
const preparedHere = computed(() => breakdown.value.find(part => part.tone==='pending')?.count ?? 0)
// Filtering only changes the rows in view. The delegation remains the explicit selection.
const filter = ref<Bucket | 'outside' | ''>('')
const shown = computed(() => rows.value.filter(row => !filter.value ||
  (filter.value==='outside' ? outside.value.includes(row.id) : bucket(row)===filter.value)))
function show(group:typeof filter.value) {
  filter.value = filter.value===group ? '' : group
  expanded.value = true
}
watch(shown, list => { if (!list.length) filter.value = '' })
const inherited = computed(() => new Set(rows.value.flatMap(r =>
  chosen.value.includes(r.id) && r.work?.executor === 'human' ? [r.work.id] : [])).size)
const withdrawing = ref<string[]>([])
const consent = ref(false)
watch(withdrawing, () => { consent.value = false })
const changed = computed(() => selecting ? props.panel.revision !== props.view.preparation?.revision :
  !!props.panel.runs && (runs.value.length !== props.panel.runs.length ||
    runs.value.some(r => !r.token || props.panel.tokens?.[r.id] !== r.token)))
function toggle(id:string, checked:boolean) {
  selection.value = checked ? [...new Set([...selection.value,id])] : selection.value.filter(i => i !== id)
}
const original = runs.value[0]?.config ?? props.view.config
const different = computed(() => runs.value.some(r => JSON.stringify(r.config ?? props.view.config) !== JSON.stringify(original)))
const proposal = computed(() => {
  if (runs.value.length !== 1 || !original || original.targets.length || runs.value[0].round >= 3) return
  const evidence = runs.value[0].evidence.findLast(e => e.receipt && e.stage !== '自动写回' && e.stage !== '独立验收')
  if (evidence?.result !== 'failed' || !evidence.repairs?.length) return
  return { ...original, targets:evidence.repairs.map(t => ({
    project:t.project, files:[...t.files], channel:'', member:'', verifier:'',
  })) }
})
// Reuse the user's chosen test project without carrying write targets into
// a new request. Restoring a repair file list is always an explicit action.
const saved = props.view.config
const defaultPlan = mode === 'resume' ? original : mode === 'setup' ? saved ?? props.view.recommended :
  saved ? { ...saved, targets:[] } : props.view.recommended
const draft = ref<ProgressConfig | undefined>(props.panel.draft ?? defaultPlan)
const advanced = ref(mode === 'setup' || !!props.panel.draft)
const proposed = ref(false)
function edit(value?:ProgressConfig) {
  draft.value = value
  advanced.value = true
  proposed.value = !!value && value === proposal.value
}
const config = computed(() => advanced.value ? setup.value?.normalized : draft.value)
const target = computed(() => props.view.options.find(o => o.project === config.value?.jointProject))
const method = computed(() => target.value?.verifiers.find(v => v.id===config.value?.jointVerifier && v.reportsAcceptance))
const channel = computed(() => target.value?.channels.find(c => c.id===config.value?.reviewChannel))
const writes = computed(() => !!config.value?.targets.length)
const unbound = computed(() => props.view.options.find(p=>p.project===props.reader?.projectId)?.unbound)
const hasImplementation = computed(() => props.view.options.some(p =>
  p.related || p.testable || p.project !== props.reader?.projectId))
const canRegister = computed(() => selecting && !dshReadOnlyView.value)
const projects = computed(() => props.view.options.map(p => ({
  value:p.project, label:p.name,
  description:p.project===props.reader?.projectId ? '规格来源' : p.related ? '已关联' : undefined,
})))
function selectProject(id:string) {
  if (!selecting || !projects.value.some(p => p.value===id)) return
  edit({targets:[], jointProject:id, jointVerifier:'', reviewChannel:'', reviewer:''})
}
const missing = computed(() => {
  if (advanced.value) return setup.value?.issue ?? '正在核对设置…'
  if (!config.value) {
    if (!hasImplementation.value) return '待关联实现工程'
    return '选择验收工程'
  }
  if (!method.value || (!writes.value && !channel.value?.ready) ||
    !channel.value?.members.some(m => m.id===config.value?.reviewer && m.id!==channel.value?.coordinator))
    return '原验收设置已失效'
  return ''
})
const retain = computed(() => mode === 'scope' && !!missing.value && !writes.value)
const permitted = computed(() => mode === 'resume' && !advanced.value && !different.value &&
  runs.value.every(r => props.view.authorizedClauses?.includes(r.clause)))
const conflict = computed(() => {
  if (changed.value) return '清单或执行状态已变化，请返回查看最新范围。'
  if (withdrawing.value.length || mode === 'stop') return ''
  if (selecting && !chosen.value.length) return eligible.value.length ? '请勾选本次要接手的条件。' : '没有可直接接手的条件。'
  if (mode === 'resume' && (different.value || runs.value.some(r=>!canResume(r))))
    return different.value ? '这些条款的工程或授权范围不同，请分别续办。' : '执行状态已变化，请重新核对。'
  if (verificationOnly.value && writes.value) return '所选条款含仅验收委托，请移除写回范围。'
  if (retain.value) return ''
  if (missing.value) return missing.value
  if (mode !== 'setup' && writes.value && !consent.value && !permitted.value) return '请确认允许修改的文件和复验范围。'
  return ''
})
watch(() => JSON.stringify([config.value, chosen.value, props.view.options, permitted.value]), () => { consent.value = false })
const label = computed(() => {
  if (withdrawing.value.length) return '确认撤回 ' + withdrawing.value.length + ' 条'
  if (mode === 'stop') return '确认停止 ' + runs.value.length + ' 条'
  if (mode === 'setup') return '保存设置'
  if (retain.value) return (props.view.preparation ? '追加 ' : '加入 ') + chosen.value.length + ' 条到准备清单'
  if (mode === 'resume') return proposed.value && writes.value ? '授权修复并复验' : permitted.value ? '继续原委托' : writes.value ? '授权并继续' : '同意并复验'
  return writes.value ? '授权推进并验收' : '开始验收 ' + chosen.value.length + ' 条'
})
function submit() {
  if (props.busy || conflict.value) return
  const {revision, tokens, runs:ids} = props.panel
  if (withdrawing.value.length) return emit('submit',{action:'withdraw',scope:selectedScope(withdrawing.value),revision})
  if (mode === 'stop') return emit('submit',{action:'stop',runs:ids,tokens})
  if (mode === 'setup') return emit('submit',{action:'configure',config:config.value})
  if (mode === 'resume') return emit('submit',{action:'resume',runs:ids,tokens,config:permitted.value ? undefined : config.value})
  emit('submit',{action:retain.value ? 'prepare' : 'start',scope:selectedScope(chosen.value),revision,verificationOnly:verificationOnly.value || undefined,config:retain.value ? undefined : config.value})
}
function snapshot(): ProgressPanel {
  return {...props.panel, initial:[...selection.value], draft:advanced.value && setup.value ? JSON.parse(JSON.stringify(setup.value.config)) : undefined}
}
defineExpose({ snapshot })
</script>

<template>
  <div class="acb-scroll plan-body" tabindex="-1">
    <div class="plan-source">
      <FileText aria-hidden="true" />
      <div><strong>{{title}}</strong>
        <small>{{reader?.projectName || '本机'}} · {{ (reader?.version ?? panel.origin?.version)?.slice(0,12) }}</small>
      </div>
    </div>
    <template v-if="withdrawing.length">
      <h3>撤回 {{withdrawing.length}} 条委托？</h3>
      <p>{{withdrawing.join('、')}}</p>
      <small>仅移出准备清单，原任务和证据保留。</small>
    </template>
    <div v-show="!withdrawing.length" class="plan-content">
      <section v-if="selecting" class="plan-section">
        <div class="acb-line">
          <b>{{preparing ? '准备清单' : scopeName}} · {{rows.length}} 条</b>
          <span class="grow" />
          <button class="accent" :aria-expanded="expanded" @click="expanded=!expanded; filter=''">
            {{expanded?'收起明细':eligible.length?'查看与调整':'查看明细'}}<ChevronDown :class="{turned:expanded}"/>
          </button>
        </div>
        <small v-if="!expanded && preparing && chosen.length && chosen.length===rows.length">
          {{chosen.slice(0,4).join('、')}}{{chosen.length>4?' 等 '+chosen.length+' 条':''}}
        </small>
        <div v-else class="breakdown" aria-live="polite">
          <div v-if="breakdown.length>1" class="segments" aria-hidden="true">
            <span v-for="part in breakdown" :key="part.tone" :class="part.tone" :style="{flex:part.count}" />
          </div>
          <div class="counts">
            <template v-for="part in breakdown" :key="part.tone">
              <button v-if="part.tone==='pending' && preparedHere===prepared.size" class="accent pending"
                @click="emit('progress',{action:'prepare',scope:selectedScope([...prepared])})">已在清单 <b>{{part.count}}</b><ChevronRight/></button>
              <button v-else class="scope-filter" :class="part.tone" :aria-pressed="filter===part.tone"
                :aria-label="'查看'+part.label+' '+part.count+' 条'" @click="show(part.tone)">
                {{part.label}} <b>{{part.count}}</b>
              </button>
            </template>
            <button v-if="!preparing && prepared.size>preparedHere" class="accent"
              @click="emit('progress',{action:'prepare',scope:selectedScope([...prepared])})">
              已有清单 {{prepared.size}} 条<ChevronRight/>
            </button>
          </div>
        </div>
        <div v-if="outside.length" class="acb-line outside">
          <button :aria-pressed="filter==='outside'" @click="show('outside')"><CircleAlert /> 筛选外 {{outside.length}} 条<ChevronRight/></button>
          <button class="accent" @click="selection=selection.filter(id=>!outside.includes(id))">取消选择筛选外条件</button>
        </div>
        <div v-if="expanded && (filter || eligible.length>1)" class="acb-line">
          <button v-if="filter" class="accent" @click="show('')"><Undo2/>查看全部 {{rows.length}} 条</button>
          <button v-else class="accent" @click="selection=chosen.length===eligible.length ? [] : [...eligible]">{{chosen.length===eligible.length?'取消全选':'全选可接手项'}}</button>
        </div>
        <div v-if="expanded" :key="filter" class="plan-list" :class="{long:shown.length>5}">
          <div v-for="row in shown" :key="row.id" class="plan-row">
            <Checkbox v-if="!row.reason" :id="choiceId+row.id" :model-value="chosen.includes(row.id)" :aria-label="'委托 '+row.id"
              @update:model-value="toggle(row.id,$event===true)" />
            <div>
              <label v-if="!row.reason" class="row-choice" :for="choiceId+row.id">{{row.id}}　{{row.c.title}}</label>
              <span v-else>{{row.id}}　{{row.c.title}}</span>
              <small>{{row.c.frRefs?.join(' · ')}}
                <template v-if="row.reason"> · {{row.reason}}</template>
                <template v-if="row.run?.reason"> · {{row.run.reason}}</template>
                <span v-if="outside.includes(row.id)" class="outside"> · 筛选外</span>
                <button v-if="row.work" class="accent" @click="emit('open',row.work.id)">任务 #{{row.work.number}}</button>
                <template v-if="row.fact?.observations && !row.run"> · {{row.fact.observations}} 条实测待核对</template>
              </small>
            </div>
            <button v-if="row.run" class="accent" @click="emit('progress',{action:'history',runs:[row.run.id]})">{{needsDecision(row.run)?'处理异常':'依据'}}<ChevronRight /></button>
            <button v-else-if="preparing" class="accent" :aria-label="'撤回 '+row.id" @click="withdrawing=[row.id]">撤回</button>
          </div>
        </div>
        <div v-if="inherited || (verificationOnly && !advanced)" class="acb-line facts">
          <span v-if="inherited"><UserRound /> 沿用 {{inherited}} 个任务 · 原负责人结案</span>
          <span v-if="verificationOnly && !advanced"><LockKeyhole /> 仅验收</span>
        </div>
      </section>
      <section v-if="mode==='resume' || mode==='stop'" class="plan-section">
        <b>{{mode==='stop'?'停止推进':'继续原委托'}} · {{runs.length}} 条</b>
        <div v-for="run in runs" :key="run.id" class="plan-row">
          <div>
            <p>{{run.clause}}　{{reader?.acs.find(c=>c.id===run.clause)?.title}}</p>
            <small>{{phaseNames[run.phase]}}{{run.reason?' · '+run.reason:''}}</small>
            <details v-if="run.evidence.length"><summary>最近一次回执</summary><small class="preserve">{{run.evidence.at(-1)?.detail}}</small></details>
          </div>
          <button v-if="mode==='resume'" class="accent" @click="emit('progress',{action:'history',runs:[run.id]})">依据<ChevronRight /></button>
        </div>
        <small v-if="mode==='stop'">请求取消在途作业。已写入内容保留，恢复需重新授权。</small>
        <Button v-else-if="proposal && !advanced" variant="outline" @click="edit(proposal)">核对建议修复文件</Button>
      </section>
      <template v-if="mode!=='stop' && (!selecting || eligible.length)">
        <ProgressSetup v-if="advanced" ref="setup" :verification-only="verificationOnly" :initial="draft" :options="view.options"
          @channel="emit('channel',$event)" @verifier="(project,acceptance)=>emit('verifier',project,acceptance)" />
        <section v-else-if="missing" class="setup-step">
          <div class="step-line">
            <FolderOpen aria-hidden="true" />
            <div class="grow"><b>{{missing}}</b>
              <small v-if="unbound?.length">待关联 · {{unbound.join('、')}}</small>
              <small v-else-if="!hasImplementation && reader?.projectName">{{reader.projectName}} 提供规格</small>
              <small v-else-if="preparing">尚未派发</small>
            </div>
            <Button v-if="config || !selecting" :variant="preparing?'default':'outline'" :disabled="!projects.length" @click="edit(config)">
              重新设置<ChevronRight/>
            </Button>
            <Button v-else-if="!hasImplementation && canRegister" :variant="preparing?'default':'outline'" @click="emit('projects')"><FolderPlus/>登记实现工程</Button>
            <button v-else-if="canRegister" class="accent" @click="emit('projects')"><FolderPlus/>登记新工程</button>
          </div>
          <SingleSelect v-if="!config && selecting && projects.length && (hasImplementation || !canRegister)" :options="projects"
            aria-label="选择验收工程" placeholder="选择已有实现所在的工程" @update:model-value="selectProject" />
          <button v-else-if="!config && canRegister && projects.length" class="accent" @click="edit(config)"><Settings2/>使用已登记工程</button>
          <button v-else-if="config && canRegister" class="accent" @click="emit('projects')"><FolderPlus/>登记新工程</button>
        </section>
        <section v-else-if="config" class="setup-step">
          <div class="step-line">
            <ShieldCheck aria-hidden="true" />
            <div class="grow"><b>{{writes?'修复与复验':'仅验收 · 不改代码'}}</b>
              <small v-if="!writes">隔离检查已提交版本，不含未提交改动</small>
            </div>
            <button class="accent" @click="edit(config)"><Settings2 />调整范围</button>
          </div>
          <dl>
            <dt>工程</dt><dd>{{target?.name}} · {{method?.name}}</dd>
            <dt>独立验收</dt><dd>{{memberName(view,config.reviewer)}} · {{channel?.name}}</dd>
          </dl>
          <div v-for="t in config.targets" :key="t.project">
            <b>{{projectName(view,t.project)}} · {{memberName(view,t.member)}}</b>
            <small>{{t.files.join('、')}}</small>
          </div>
        </section>
        <button v-if="selecting && !verificationOnly && !advanced && saved?.targets.length" class="accent" @click="edit(saved)">核对已保存的修复范围</button>
        <div v-if="advanced && mode!=='setup'" class="acb-line">
          <button class="accent" @click="advanced=false; proposed=false; draft=defaultPlan"><Undo2/>返回{{mode==='resume'?'原委托':'默认方案'}}</button>
          <button v-if="canRegister && !writes" class="accent" @click="emit('projects')"><FolderPlus/>登记新工程</button>
        </div>
      </template>
    </div>
  </div>
  <footer class="intake-footer plan-footer">
    <label v-if="writes && mode!=='setup' && mode!=='stop' && !permitted && !retain && !withdrawing.length" class="acb-line">
      <Checkbox v-model="consent" :disabled="busy || !!missing" />
      <span>仅授权所选条款修复、写回和复验
        <small>限上述本机文件，最多返修 3 轮。不提交、不推送、不部署。</small>
      </span>
    </label>
    <small v-if="conflict && !(conflict===missing && (!advanced || setup?.inlineIssue))" role="status">{{conflict}}</small>
    <div class="acb-line">
      <Button variant="ghost" :disabled="busy" @click="withdrawing.length ? withdrawing=[] : emit('cancel')">{{withdrawing.length?'返回':preparing?'稍后决定':'取消'}}</Button>
      <button v-if="preparing && !withdrawing.length && !changed" class="withdraw" @click="withdrawing=[...prepared]">撤回全部</button>
      <span class="grow" />
      <small v-if="mode==='setup'">仅保存设置，不执行</small>
      <small v-else-if="retain && eligible.length">只存清单，不执行</small>
      <Button v-if="withdrawing.length || mode==='stop'" variant="destructive" :disabled="busy || !!conflict" @click="submit">{{label}}</Button>
      <Button v-else-if="!(preparing && missing) && (!selecting || eligible.length)" :disabled="busy || !!conflict" @click="submit">
        <ListPlus v-if="retain"/><Check v-else-if="mode==='setup'"/><Bot v-else/>{{label}}
      </Button>
    </div>
  </footer>
</template>
<style scoped>
.plan-content { display:flex; flex-direction:column; min-width:0; gap:12px; }
.plan-body { --muted:var(--acb-muted); --amber:light-dark(#945814,#f6b565); }
.plan-body .plan-source, .step-line, .counts, .plan-row { display:flex; align-items:center; gap:10px; min-width:0 }
.plan-body .plan-source { padding-block:0 14px; border-bottom:1px solid var(--acb-line); }
.plan-source > svg, .step-line > svg { width:19px; height:19px; flex-shrink:0; color:var(--acb-accent); }
.plan-source > div, .step-line > div, .plan-row > div { min-width:0 }
.plan-source strong, .plan-section b, .step-line b { font-size:14px; font-weight:600; }
.plan-body small, .plan-body .facts { color:var(--muted); font-size:12px; line-height:1.55; }
.plan-body small { display:block; margin-top:2px; }
.plan-body button.accent { display:inline-flex; align-items:center; gap:4px; justify-self:start; font-size:12px; min-height:26px; }
.plan-body button.accent:hover { text-decoration:underline; text-underline-offset:3px; }
.plan-body :is(button.accent,.outside,.facts) svg { height:14px; width:14px; vertical-align:-2px; display:inline-block; }
.plan-body .turned { transform:rotate(180deg); }
.plan-section { display:grid; gap:8px; grid-template-columns:minmax(0,1fr); padding-block:2px 4px; }
.breakdown { display:grid; gap:6px; font-variant-numeric:tabular-nums; }
.segments { display:flex; height:5px; border-radius:4px; overflow:hidden; background:var(--acb-tint) }
.segments span { background:var(--tone); }
.selected { --tone:var(--acb-accent); }
.open { --tone:light-dark(#ccd1ce,#737976); }
.pending { --tone:light-dark(#cd903a,#e5a756); }
.done { --tone:light-dark(#63af93,#90dfc5); }
.paused, .tracked { --tone:light-dark(#7389aa,#a0b7de); }
.blocked { --tone:light-dark(#c16e53,#ec927e); }
.counts { flex-wrap:wrap; gap:5px 14px; font-size:12px; color:var(--muted); }
.counts .scope-filter, .counts .pending { display:inline-flex; align-items:center; gap:5px; min-height:26px; }
.scope-filter:is(:hover,[aria-pressed=true]), .outside button[aria-pressed=true] { color:var(--acb-accent); text-decoration:underline; text-underline-offset:4px; }
.counts .scope-filter::before, .counts .pending::before { content:""; width:7px; height:7px; background:var(--tone); border-radius:50%; }
.counts b { color:var(--acb-ink); }
.outside { font-size:12px; color:var(--amber); }
.plan-list { border-block:1px solid var(--acb-line); padding-block:5px; }
.plan-list.long { max-height:40dvh; overflow:auto; overscroll-behavior:contain; }
.plan-row { padding-block:6px; }
.plan-row + .plan-row { border-top:1px solid var(--acb-line); }
.plan-row > div { flex:1; }
.plan-body .plan-row small button { margin-inline-start:5px; min-height:0; }
.plan-body .plan-row label.row-choice { display:block; cursor:pointer; }
.plan-row [data-slot=checkbox], .plan-footer [data-slot=checkbox] { flex-shrink:0; min-height:0; }
.plan-body .setup-step { display:grid; grid-template-columns:minmax(0,1fr); gap:8px; padding:13px 14px; border:1px solid var(--acb-line); border-radius:10px; }
.step-line { flex-wrap:wrap; gap:8px; }
.step-line > div { flex:1 1 145px; }
.plan-body .setup-step > .accent { margin-left:27px; }
.setup-step dl { display:grid; grid-template-columns:auto 1fr; gap:4px 15px; font-size:12px; padding-top:9px; border-top:1px solid var(--acb-line); }
.setup-step dt, .plan-footer .withdraw { color:var(--acb-muted); }
.plan-footer label { align-items:start; flex-wrap:nowrap; font-size:13px; cursor:pointer; }
.plan-footer label span { min-width:0; }
.plan-footer [data-slot=checkbox] { margin-top:3px; }
.plan-footer .withdraw:hover { color:var(--destructive); }
@media (width < 480px) {
  .plan-body .setup-step { padding:10px; gap:5px; }
  .plan-body .setup-step > .accent { margin-left:0; }
  .plan-footer .acb-line > small { order:-1; flex-basis:100%; }
}
</style>
