<script setup lang="ts">
import { computed, ref, useId, useTemplateRef, watch } from 'vue'
import { Bot, Check, ChevronDown, ChevronRight, CircleAlert, FileText, FolderOpen, FolderPlus,
  LockKeyhole, Settings2, ShieldCheck, Undo2, UserRound } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import SingleSelect from '@/components/SingleSelect.vue'
import type { ProgressConfig, ProgressView } from '@yss/protocol/board-progress'
import type { BoardSnapshot } from '@/services/acceptance-board'
import type { Reader } from '@/services/spec-reader'
import { observationIndex } from '@yss/protocol/spec-reader'
import { dshReadOnlyView } from '@/services/workbench'
import { progress } from '../schemas/board'
import { canResume, inScope, memberName, needsDecision, outcomeRows, phaseName, projectName, selectedScope,
  type ProgressIntent, type ProgressOperation, type ProgressPanel } from '../schemas/delivery'
import ProgressSetup from './ProgressSetup.vue'
import ProgressSources from './ProgressSources.vue'
import HomeAssociations from './HomeAssociations.vue'
import { assignedChannels, assignedPlan, readInputs, reviewProject, type TestInput } from '../schemas/collaboration'

const props = defineProps<{
  panel: ProgressPanel; view: ProgressView; reader?: Reader; board: BoardSnapshot; busy: boolean
}>()
const emit = defineEmits<{
  submit:[operation:ProgressOperation]; cancel:[]; channel:[project:string]; verifier:[project:string, acceptance:boolean]; projects:[]
  progress:[intent:ProgressIntent]; open:[id:string]
}>()
const setup = useTemplateRef<InstanceType<typeof ProgressSetup>>('setup')
const sources = useTemplateRef<InstanceType<typeof ProgressSources>>('sources')
const choiceId = useId()
const mode = props.panel.mode
const preparing = mode === 'prepare'
const selecting = mode === 'scope' || preparing
const title = computed(() => props.reader?.title || props.board.specs.find(s=>s.id===props.panel.origin?.spec)?.title)
const runs = computed(() => props.view.runs.filter(run => props.panel.runs?.includes(run.id)))
const scopeName = props.panel.scope.kind === 'all' ? '本版全部条件' :
  props.panel.scope.kind === 'requirement' ? props.panel.scope.requirement + ' 关联条件' : '所选条件'
const prepared = computed(() => new Set(props.view.preparation?.clauses.filter(id =>
  props.panel.scope.kind!=='selected' || props.panel.scope.clauses?.includes(id))))
const inventory = computed(() => new Map(props.view.inspection?.map(item => [item.clause, item])))
const observations = computed(() => observationIndex(props.reader))
const rows = computed(() => {
  if (!props.reader) return []
  return outcomeRows(progress([...props.board.tasks,...(props.board.related ?? [])],props.reader),props.view.runs,props.view.inspection)
    .filter(row => inScope(row,props.panel.scope)).map(row => {
      const id = row.c.id
      const fact = inventory.value.get(id)
      const reason = !row.valid ? row.step : row.run ? row.step :
          !fact ? '尚未核实' : fact.action === 'blocked' ? fact.reason || '需核实原任务' :
            fact.reviewedAt ? '已采信工程实测，无需重复执行' : fact.reviewAvailable ? '请在原任务核对工程实测' :
            fact.action === 'done' ? '原任务已有验收依据，请核实当前记录' : ''
      const work = row.work.find(w => w.id === fact?.task)
      return { ...row, id, fact, reason, work, references:observations.value.get(id)?.size ?? fact?.observations }
    })
})
const eligible = computed(() => rows.value.filter(row => !row.reason).map(r => r.id))
// The draft is a snapshot, never an expanding "select all" on a live list.
const selection = ref([...(props.panel.initial ?? eligible.value)])
const chosen = computed(() => eligible.value.filter(id => selection.value.includes(id)))
const verificationOnly = computed(() => !!props.panel.verificationOnly ||
  chosen.value.some(id => props.view.preparation?.verificationOnly?.includes(id)))
const outside = computed(() => chosen.value.filter(id => props.panel.outside?.includes(id)))
const expanded = ref(!!props.panel.initial || !!outside.value.length || (rows.value.length <= 4 && (!preparing || eligible.value.length !== rows.value.length)))
const labels = {
  selected:'已选', open:'未选', blocked:'需核对', tracked:'推进中', paused:'已暂停或撤销', done:'已通过',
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
  return 'blocked'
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
const saved = props.view.config?.automatic ? undefined : props.view.config
const baseline = mode === 'resume' ? original : mode === 'setup' ? saved ?? props.view.recommended :
  saved ? { ...saved, targets:[] } : props.view.recommended
const assigned = computed(() => selecting ? assignedChannels(props.view,chosen.value) : [])
const defaultPlan = computed(() => assignedPlan(props.view,assigned.value,baseline))
const draft = ref<ProgressConfig | undefined>(props.panel.draft ?? defaultPlan.value)
function defaults() {
  if (mode==='resume') return original?.inputs ?? []
  const list = readInputs(props.view,saved ?? defaultPlan.value)
  if (baseline && defaultPlan.value && baseline.jointProject!==defaultPlan.value.jointProject &&
      !list.some(input=>input.project===baseline.jointProject)) list.push({project:baseline.jointProject})
  const joint = defaultPlan.value?.jointProject ?? reviewProject(props.view.options)
  return list.filter(input=>input.project!==joint)
}
const inputs = ref<TestInput[]>(props.panel.draft?.inputs ?? defaults())
const automatic = ref(selecting && !props.panel.draft)
const advanced = ref(mode === 'setup' || !!props.panel.draft || (draft.value ? !draft.value.reviewer || !draft.value.jointVerifier : !!reviewProject(props.view.options)))
const product = props.view.product
const saveProduct = ref(false)
function reset() {
  proposed.value = false
  draft.value = defaultPlan.value
  advanced.value = !!draft.value && (!draft.value.reviewer || !draft.value.jointVerifier)
  inputs.value = defaults()
  saveProduct.value = false
}
watch(() => JSON.stringify(assigned.value), () => {
  if (advanced.value && (setup.value?.modified || props.panel.draft || draft.value?.targets.length)) return
  const previous = draft.value
  draft.value = defaultPlan.value
  if (previous?.jointProject!==draft.value?.jointProject) inputs.value = defaults()
  advanced.value = draft.value ? !draft.value.reviewer || !draft.value.jointVerifier : !!reviewProject(props.view.options)
})
const preference = computed(() => (mode==='setup' || (saveProduct.value && selecting)) && product ?
  {saveProduct:true,productRevision:product.revision} : {})
const home = computed(() => selecting && props.view.home?.rows.length ? props.view.home : undefined)
const clauses = computed(() => selecting ? chosen.value : runs.value.map(r=>r.clause))
const version = computed(() => props.reader?.version ?? props.panel.origin?.version)
const spec = computed(() => props.reader?.specId ?? props.panel.origin?.spec)
const proposed = ref(false)
function edit(value?:ProgressConfig) {
  draft.value = value
  advanced.value = true
  proposed.value = !!value && value === proposal.value
}
const config = computed<ProgressConfig|undefined>(() => {
  const plan = advanced.value ? setup.value?.normalized : draft.value
  if (!plan) return
  const remaining = plan.targets.length ? inputs.value
    .filter(i=>i.project!==plan.jointProject && !plan.targets.some(t=>t.project===i.project))
    .map(({project})=>({project})) : inputs.value
  return {...plan,inputs:remaining.length ? remaining : undefined}
})
const target = computed(() => props.view.options.find(o => o.project === config.value?.jointProject))
const method = computed(() => target.value?.verifiers.find(v => v.id===config.value?.jointVerifier && v.reportsAcceptance))
const channel = computed(() => target.value?.channels.find(c => c.id===config.value?.reviewChannel))
const writes = computed(() => !!config.value?.targets.length)
const unbound = computed(() => props.view.home?.rows.map(r=>r.entry) ?? props.view.options.find(p=>p.project===props.reader?.projectId)?.unbound)
const hasImplementation = computed(() => props.view.options.some(p =>
  p.related || p.testable || p.project !== props.reader?.projectId))
const canRegister = computed(() => selecting && !dshReadOnlyView.value)
const needsRegistration = computed(() => canRegister.value && !hasImplementation.value && !home.value?.rows.some(r=>r.choices.length))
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
    return '请从已登记工程中选择验收工程'
  }
  if (!method.value || (!writes.value && !channel.value?.ready) ||
    !channel.value?.members.some(m => m.id===config.value?.reviewer && m.id!==channel.value?.coordinator))
    return target.value?.reason || (!method.value ? '需要补齐逐条验收方法' : '请核对验收频道和独立成员')
  return ''
})
const permitted = computed(() => mode === 'resume' && !advanced.value && !different.value &&
  JSON.stringify(inputs.value)===JSON.stringify(original?.inputs ?? []) &&
  runs.value.every(r => props.view.authorizedClauses?.includes(r.clause)))
const conflict = computed(() => {
  if (changed.value) return '清单或执行状态已变化，请返回查看最新范围。'
  if (withdrawing.value.length || mode === 'stop') return ''
  if (selecting && !chosen.value.length) return eligible.value.length ? '请勾选本次要接手的条件。' : '没有可直接接手的条件。'
  if (automatic.value) return props.view.receiver===null ? '暂无可运行验收测试的频道成员，请核对工程与权限。' : ''
  if (sources.value?.pending.size) return '本机改动尚未确认，请确认选入或取消本次勾选。'
  if (preference.value.saveProduct && props.view.product?.revision!==product?.revision) return '产品偏好已更新，请重新打开核对。'
  if (mode === 'resume' && (different.value || runs.value.some(r=>!canResume(r))))
    return different.value ? '这些条款的工程或授权范围不同，请分别续办。' : '执行状态已变化，请重新核对。'
  if (verificationOnly.value && writes.value) return '所选条款含仅验收委托，请移除写回范围。'
  if (!writes.value && assigned.value.length>1) return '原任务分属不同频道，请按频道分别勾选验收条件。'
  if (assigned.value.some(id=>writes.value ? !config.value?.targets.some(t=>t.channel===id) : id!==config.value?.reviewChannel))
    return '请使用原任务频道。不可用时，请先恢复频道或在原任务交接。'
  if (missing.value) return missing.value
  if (config.value?.inputs?.some(i=>!props.view.options.some(p=>p.project===i.project))) return '受测工程不可用，请核对权限。'
  if ((config.value?.inputs?.length ?? 0)>12) return '受测范围最多额外包含 12 个工程。'
  if (mode !== 'setup' && writes.value && !consent.value && !permitted.value) return '请确认允许修改的文件和复验范围。'
  return ''
})
watch(() => JSON.stringify([config.value, chosen.value, props.view.options, permitted.value]), () => { consent.value = false })
const label = computed(() => {
  if (withdrawing.value.length) return '确认撤回 ' + withdrawing.value.length + ' 条'
  if (mode === 'stop') return '确认撤销 ' + runs.value.length + ' 条'
  if (mode === 'setup') return product ? '保存产品偏好' : '保存本版设置'
  if (automatic.value) return (verificationOnly.value ? '自动验收 ' : '自动推进 ') + chosen.value.length + ' 条'
  if (mode === 'resume') return proposed.value && writes.value ? '授权修复并复验' : permitted.value ? '继续原委托' : writes.value ? '授权并继续' : '同意并复验'
  return writes.value ? '授权推进并验收' : '开始验收 ' + chosen.value.length + ' 条'
})
function submit() {
  if (props.busy || conflict.value) return
  const {revision, tokens, runs:ids} = props.panel
  if (withdrawing.value.length) return emit('submit',{action:'withdraw',scope:selectedScope(withdrawing.value),revision})
  if (mode === 'stop') return emit('submit',{action:'stop',runs:ids,tokens})
  if (mode === 'setup') return emit('submit',{action:'configure',config:config.value,...preference.value})
  if (mode === 'resume') return emit('submit',{action:'resume',runs:ids,tokens,config:permitted.value ? undefined : config.value})
  const scope = selectedScope(chosen.value,props.panel.scope.requirement)
  const verification = verificationOnly.value || undefined
  if (automatic.value) return emit('submit',{action:'auto', scope, revision, verificationOnly:verification})
  emit('submit',{action:'start', scope, revision, verificationOnly:verification, config:config.value, ...preference.value})
}
function snapshot(): ProgressPanel {
  if (automatic.value) return {...props.panel, initial:[...selection.value], draft:undefined}
  const customized = JSON.stringify(inputs.value)!==JSON.stringify(defaults())
  const selectedInputs = writes.value ? config.value?.inputs : inputs.value
  const current = advanced.value && setup.value && (setup.value.modified || props.panel.draft || draft.value || customized) ?
    {...setup.value.config,inputs:selectedInputs} :
    (customized || mode==='resume') && config.value ? {...config.value,inputs:selectedInputs} : undefined
  return {...props.panel, initial:[...selection.value], draft:current ? JSON.parse(JSON.stringify(current)) : undefined}
}
function cancelWithdrawal() {
  withdrawing.value = []
}
defineExpose({ snapshot, withdrawing: computed(() => !!withdrawing.value.length), cancelWithdrawal })
</script>

<template>
  <div class="acb-scroll plan-body" tabindex="-1">
    <div class="plan-source">
      <FileText aria-hidden="true" />
      <div><strong>{{title}}</strong>
        <small>规格来源 · {{reader?.projectName || '本机'}} · {{ version?.slice(0,12) }}</small>
      </div>
    </div>
    <template v-if="withdrawing.length">
      <h3>从待验清单撤回 {{withdrawing.length}} 条？</h3>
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
              <button class="scope-filter" :class="part.tone" :aria-pressed="filter===part.tone"
                :aria-label="'查看'+part.label+' '+part.count+' 条'" @click="show(part.tone)">
                {{part.label}} <b>{{part.count}}</b>
              </button>
            </template>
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
                <template v-if="row.fact?.channel"> · {{board.channels.find(c=>c.id===row.fact?.channel)?.name || '原频道待恢复'}}</template>
                <template v-if="row.references && !row.run"> · {{row.references}} 条参考实测</template>
              </small>
            </div>
            <button v-if="row.run" class="accent" @click="emit('progress',{action:'history',runs:[row.run.id]})">{{needsDecision(row.run)?'处理异常':'依据'}}<ChevronRight /></button>
            <button v-else-if="preparing" class="accent" :aria-label="'撤回 '+row.id" @click="withdrawing=[row.id]">撤回</button>
          </div>
        </div>
        <div v-if="inherited || (verificationOnly && (!advanced || automatic))" class="acb-line facts">
          <span v-if="inherited"><UserRound /> 沿用 {{inherited}} 个任务 · 原负责人结案</span>
          <span v-if="verificationOnly && (!advanced || automatic)"><LockKeyhole /> 仅验收</span>
        </div>
      </section>
      <section v-if="mode==='resume' || mode==='stop'" class="plan-section">
        <b>{{mode==='stop'?'撤销委托':'继续原委托'}} · {{runs.length}} 条</b>
        <div v-for="run in runs" :key="run.id" class="plan-row">
          <div>
            <p>{{run.clause}}　{{reader?.acs.find(c=>c.id===run.clause)?.title}}</p>
            <small>{{phaseName(run)}}{{run.reason?' · '+run.reason:''}}</small>
            <details v-if="run.evidence.length"><summary>最近一次回执</summary><small class="preserve">{{run.evidence.at(-1)?.detail}}</small></details>
          </div>
          <button v-if="mode==='resume'" class="accent" @click="emit('progress',{action:'history',runs:[run.id]})">依据<ChevronRight /></button>
        </div>
        <small v-if="mode==='stop'">将取消在途作业，保留已有改动和证据。撤销后不能继续原委托。</small>
        <Button v-else-if="proposal && !advanced" variant="outline" @click="edit(proposal)">核对建议修复文件</Button>
      </section>
      <template v-if="mode!=='stop' && (!selecting || eligible.length)">
        <button v-if="selecting" class="accent" :aria-expanded="!automatic" @click="automatic=!automatic">
          <Settings2 />{{ automatic ? '自定义工程、分工与验收方法' : '恢复自动匹配' }}
        </button>
        <small v-if="automatic">{{verificationOnly ? '按当前规格逐条验收，不修改代码。' : '按频道权限核查已有实现，补齐缺口并逐条验收。'}}</small>
        <template v-else>
        <HomeAssociations v-if="home" :key="home.revision" :home="home" :busy="busy" :can-register="canRegister"
          @submit="emit('submit',$event)" @register="emit('projects')" />
        <ProgressSetup v-if="advanced" :key="draft?.reviewChannel" ref="setup" :preferences="mode==='setup' && !!product"
          :verification-only="verificationOnly" :initial="draft" :options="view.options"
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
            <Button v-else-if="needsRegistration && !home" :variant="preparing?'default':'outline'" @click="emit('projects')"><FolderPlus/>登记实现工程</Button>
          </div>
          <SingleSelect v-if="!config && selecting && projects.length && (hasImplementation || !canRegister)" :options="projects"
            aria-label="选择验收工程" placeholder="选择已有实现所在的工程" @update:model-value="selectProject" />
          <button v-else-if="!config && canRegister && projects.length" class="accent" @click="edit(config)"><Settings2/>使用已登记工程</button>
        </section>
        <section v-else-if="config" class="setup-step">
          <div class="step-line">
            <ShieldCheck aria-hidden="true" />
            <div class="grow"><b>{{writes?'修复与复验':'仅验收 · 不改代码'}}</b>
              <small>{{mode==='resume' || assigned.length ? '沿用原任务分工' : product?.saved ? '沿用「'+product.name+'」产品偏好' : saved ? '沿用本版已确认设置' : '已匹配现有协作成员'}}</small>
            </div>
            <button class="accent" @click="edit(config)"><Settings2 />调整范围</button>
          </div>
          <dl>
            <dt>验收方法</dt><dd>{{target?.name}} · {{method?.name}}</dd>
            <dt v-if="channel?.coordinator">协调人</dt><dd v-if="channel?.coordinator">{{memberName(view,channel.coordinator)}} · {{channel.name}}</dd>
            <dt>独立验收</dt><dd>{{memberName(view,config.reviewer)}} · {{channel?.name}}</dd>
          </dl>
          <div v-for="t in config.targets" :key="t.project">
            <b>{{projectName(view,t.project)}} · {{view.options.find(p=>p.project===t.project)?.channels.find(c=>c.id===t.channel)?.name || '原频道待核对'}} · {{memberName(view,t.member)}}</b>
            <small>{{t.files.join('、')}}</small>
          </div>
        </section>
        <ProgressSources v-if="spec && version && config?.jointProject && !writes" ref="sources" v-model="inputs"
          :spec="spec" :version="version" :clauses="clauses" :joint="config.jointProject" :view="view" :busy="busy" :settings="mode==='setup'"/>
        <section v-if="writes && (config?.inputs?.length || inputs.some(i=>i.files?.length))" class="setup-step">
          <b v-if="config?.inputs?.length">只读受测 · 不写回</b>
          <small v-for="input in config?.inputs" :key="input.project">
            {{projectName(view,input.project)}} · {{view.options.find(p=>p.project===input.project)?.checkout || '已提交版本'}}
          </small>
          <small v-if="mode==='setup'">仅记录受测工程，验收默认采用各仓已提交版本。</small>
          <small v-else>修复仅以各仓已提交版本为基础。本机未提交改动不参与本次修复与复验。</small>
          <small v-for="input in inputs.filter(i=>i.files?.length)" :key="input.project">
            排除 {{projectName(view,input.project)}} · {{input.files?.map(f=>f.path).join('、')}}
          </small>
        </section>
        <label v-if="product && selecting && !missing" class="acb-line preference">
          <Checkbox v-model="saveProduct" :disabled="busy" />
          <span>同时保存为「{{product.name}}」的产品偏好
            <small>默认只调整本次任务。按仓保存分工，保留未选中的原分工，不保存人工改动或写入授权。</small>
          </span>
        </label>
        <button v-if="selecting && !verificationOnly && !advanced && saved?.targets.length" class="accent" @click="edit(saved)">核对已保存的修复范围</button>
        <div v-if="advanced && mode!=='setup'" class="acb-line">
          <button class="accent" @click="reset"><Undo2/>返回{{mode==='resume'?'原委托':'默认方案'}}</button>
          <button v-if="needsRegistration && !writes && !home" class="accent" @click="emit('projects')"><FolderPlus/>登记实现工程</button>
        </div>
        </template>
      </template>
    </div>
  </div>
  <footer class="intake-footer plan-footer">
    <label v-if="writes && mode!=='setup' && mode!=='stop' && !permitted && !automatic && !withdrawing.length" class="acb-line">
      <Checkbox v-model="consent" :disabled="busy || !!missing" />
      <span>仅授权所选条款修复、写回和复验
        <small>限上述本机文件，最多返修 3 轮。不提交、不推送、不部署。</small>
      </span>
    </label>
    <small v-if="conflict && !(conflict===missing && (!advanced || setup?.inlineIssue))" role="status">{{conflict}}</small>
    <div class="acb-line">
      <Button variant="ghost" :disabled="busy" @click="withdrawing.length ? cancelWithdrawal() : emit('cancel')">{{withdrawing.length?'返回':'取消'}}</Button>
      <button v-if="preparing && !withdrawing.length && !changed" class="withdraw" @click="withdrawing=[...prepared]">撤回这 {{prepared.size}} 条</button>
      <span class="grow" />
      <small v-if="mode==='setup'">{{product?.name}} · 仅保存分工，不执行或授权</small>
      <Button v-if="withdrawing.length || mode==='stop'" variant="destructive" :disabled="busy || !!conflict" @click="submit">{{label}}</Button>
      <Button v-else-if="automatic && view.receiver===null" :disabled="busy" @click="emit('channel',reader?.projectId ?? '')">配置频道</Button>
      <Button v-else-if="!selecting || eligible.length" :disabled="busy || !!conflict" @click="submit">
        <Check v-if="mode==='setup'"/><Bot v-else/>{{label}}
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
.done { --tone:light-dark(#63af93,#90dfc5); }
.paused, .tracked { --tone:light-dark(#7389aa,#a0b7de); }
.blocked { --tone:light-dark(#c16e53,#ec927e); }
.counts { flex-wrap:wrap; gap:5px 14px; font-size:12px; color:var(--muted); }
.counts .scope-filter { display:inline-flex; align-items:center; gap:5px; min-height:26px; }
.scope-filter:is(:hover,[aria-pressed=true]), .outside button[aria-pressed=true] { color:var(--acb-accent); text-decoration:underline; text-underline-offset:4px; }
.counts .scope-filter::before { content:""; width:7px; height:7px; background:var(--tone); border-radius:50%; }
.counts b { color:var(--acb-ink); }
.outside { font-size:12px; color:var(--amber); }
.plan-list { border-block:1px solid var(--acb-line); padding-block:5px; }
.plan-list.long { max-height:40dvh; overflow:auto; overscroll-behavior:contain; }
.plan-row { padding-block:6px; }
.plan-row + .plan-row { border-top:1px solid var(--acb-line); }
.plan-row > div { flex:1; }
.plan-body .plan-row small button { margin-inline-start:5px; min-height:0; }
.plan-body .plan-row label.row-choice { display:block; cursor:pointer; }
.plan-body label.preference { align-items:flex-start; flex-wrap:nowrap; cursor:pointer; font-size:13px; flex:none; }
.preference [data-slot=checkbox] { flex:none; margin-top:2px; }
.preference span { min-width:0; }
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
