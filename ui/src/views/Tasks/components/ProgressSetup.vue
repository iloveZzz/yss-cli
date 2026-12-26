<script setup lang="ts">
import { computed, reactive, watch } from 'vue'
import { ArrowUpRight, FileCheck2, FolderGit2, Plus, ShieldCheck, Users, X } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import SingleSelect from '@/components/SingleSelect.vue'
import type { ProgressConfig, ProgressOption } from '@yss/protocol/board-progress'
import { names } from '../schemas/board'

const props = defineProps<{ options: ProgressOption[]; initial?: ProgressConfig; verificationOnly?: boolean }>()
const emit = defineEmits<{ channel: [project:string]; verifier: [project:string, acceptance:boolean] }>()
type Target = ProgressConfig['targets'][number]
const only = (items: {id:string}[]) => items.length === 1 ? items[0].id : ''
const project = (id: string) => props.options.find(p => p.project === id)
const channels = (id:string) => project(id)?.channels.filter(c =>
  c.coordinator && c.members.some(m => m.id === c.coordinator) && c.members.some(m => m.writable)) ?? []
const channel = (row: Target) => channels(row.project).find(c => c.id === row.channel)
const executors = (row:Target) => channel(row)?.members.filter(m => m.writable) ?? []
const checks = (id:string) => project(id)?.verifiers ?? []
const jointChecks = (id:string) => checks(id).filter(v => v.reportsAcceptance)
const available = computed(() => props.options.map(p => ({
  value:p.project,label:p.name + (p.readOnly ? '（只读）' : ''), readOnly:!!p.readOnly,
})))
const writableProjects = computed(() => props.options.filter(p => !p.readOnly))
const maxTargets = 12
const joint = props.options.filter(p => jointChecks(p.project).length)
const blank = (id = ''): Target => ({project:id,channel:'',member:'',verifier:'',files:[]})
// A specification source is never a default write target. Selecting a test project cannot enable writes.
const config = reactive<ProgressConfig>(props.initial ? JSON.parse(JSON.stringify(props.initial)) : {
  targets:[], jointProject: joint.length === 1 && joint[0].testable ? joint[0].project : '',
  jointVerifier:'', reviewChannel:'', reviewer:'',
})
const allocated = computed(() => new Set(config.targets.flatMap(row => [row.member,channel(row)?.coordinator])))
const reviewChannels = computed(() => project(config.jointProject)?.channels.filter(c =>
  (config.targets.length || c.ready) &&
  c.members.some(m => m.id !== c.coordinator && !allocated.value.has(m.id))) ?? [])
const reviewChannel = computed(() => reviewChannels.value.find(c => c.id === config.reviewChannel))
const reviewers = computed(() => reviewChannel.value?.members.filter(m =>
  m.id !== reviewChannel.value?.coordinator && !allocated.value.has(m.id)) ?? [])
function chooseProject(row:Target, id:string) {
  if (row.project !== id && !project(id)?.readOnly) Object.assign(row, blank(id))
}
function removeTarget(index:number) {
  config.targets.splice(index,1)
}
function chooseReview(id:string) {
  if (config.jointProject !== id) Object.assign(config, {jointProject:id,jointVerifier:'',reviewChannel:'',reviewer:''})
}
// Prefill only unambiguous, unassigned seats. Never replace a stale explicit choice with another identity.
watch(() => [props.options, config.targets.map(t => [t.project,t.channel,t.member]), config.jointProject, config.reviewChannel], () => {
  for (const t of config.targets) {
    if (project(t.project)?.readOnly) continue
    t.channel ||= only(channels(t.project))
    t.member ||= only(executors(t))
    t.verifier ||= only(checks(t.project))
  }
  config.jointVerifier ||= only(jointChecks(config.jointProject))
  config.reviewChannel ||= only(reviewChannels.value)
  config.reviewer ||= only(reviewers.value)
}, {immediate:true})

const normalized = computed<ProgressConfig>(() => ({
  ...config, targets:config.targets.map(t => ({ ...t, files:t.files.map(f => f.trim()).filter(Boolean) })),
}))
const issue = computed(() => {
  if (props.verificationOnly && config.targets.length) return '仅验收不能添加写回工程。'
  if (!props.options.length) return '当前没有可用的本机工程。'
  if (!config.jointProject) return '请选择已有实现所在的验收工程。'
  if (!config.targets.length && !reviewChannels.value.length) return '请配置协调人和独立验收 Bot。'
  const ids = new Set<string>()
  for (const t of normalized.value.targets) {
    const p = project(t.project)
    if (!p) return '请选择目标工程。'
    if (p.readOnly) return '「'+p.name+'」只读，请移除或更换。'
    if (ids.has(t.project)) return '同一工程只需添加一次。'
    ids.add(t.project)
    if (!channel(t)) return channels(t.project).length ? '请选择「'+p.name+'」的协作频道。' : '请为「'+p.name+'」配置协调人和可写入的执行 Bot。'
    if (!executors(t).some(m => m.id === t.member)) return '请选择「'+p.name+'」的执行 Bot。'
    if (!checks(t.project).some(v => v.id === t.verifier)) return '请选择「'+p.name+'」的验证器。'
    if (!t.files.length || t.files.length > 20 || new Set(t.files).size !== t.files.length ||
        t.files.some(f => f.length > 256 || !/^[\p{L}\d_][\p{L}\d_./-]*$/u.test(f) ||
          f.split('/').some(s => !s || s.startsWith('.') || s.endsWith('.'))))
      return '「'+p.name+'」需要 1 至 20 个不同的相对文件路径，不支持通配符、隐藏文件或上级目录。'
  }
  if (!jointChecks(config.jointProject).some(v => v.id === config.jointVerifier)) return '请选择可逐项实测的验收方法。'
  if (!reviewChannels.value.length) return '请配置独立验收 Bot。'
  if (!reviewChannel.value) return '请选择验收频道。'
  if (!reviewers.value.some(m => m.id === config.reviewer)) return '请选择独立验收 Bot。'
  return ''
})
const inlineIssue = computed(() => !!config.jointProject && !config.targets.length &&
  (!reviewChannels.value.length || !jointChecks(config.jointProject).length))
defineExpose({ normalized, issue, config, inlineIssue })
</script>

<template>
  <div class="setup-grid">
    <div class="acb-line setup-title">
      <b><FolderGit2 v-if="config.targets.length" /><ShieldCheck v-else />{{config.targets.length ? '本机修复与复验' : '仅验收 · 不写回'}}</b>
      <Button v-if="!verificationOnly && writableProjects.length" variant="outline" :disabled="config.targets.length >= Math.min(writableProjects.length,maxTargets)"
        @click="config.targets.push(blank())"><Plus />{{config.targets.length ? '添加工程' : '指定修复范围'}}</Button>
    </div>
    <small v-if="config.targets.length">实测失败才隔离修复，联验通过后仅写回授权文件。</small>
    <small v-else>隔离验收已提交版本，不含未提交改动。</small>
    <section v-for="(row,i) in config.targets" :key="i" class="acb-box">
      <div class="acb-line">
        <label>目标工程 {{ i+1 }}
          <SingleSelect :model-value="row.project" :aria-label="'目标工程 '+(i+1)"
            :options="available.map(p=>({...p, disabled:p.readOnly || config.targets.some(t=> t !== row && t.project === p.value)}))"
            @update:model-value="chooseProject(row,$event)" />
        </label>
        <Button variant="ghost" :aria-label="'移除工程 '+(i+1)" @click="removeTarget(i)"><X />移除</Button>
      </div>
      <small v-if="project(row.project)?.readOnly">此工程只读，请移除或更换。</small>
      <template v-else-if="row.project">
        <div v-if="channels(row.project).length" class="acb-line">
          <label>协作频道<SingleSelect :model-value="row.channel" :aria-label="'协作频道 '+(i+1)" :options="names(channels(row.project))"
            placeholder="选择协作频道" @update:model-value="row.channel=$event;row.member=''" /></label>
          <label>执行 Bot<SingleSelect v-model="row.member" :disabled="!channel(row)" :aria-label="'执行 Bot '+(i+1)" :options="names(executors(row))" /></label>
        </div>
        <small v-if="channel(row)">协调人 · {{ channel(row)?.members.find(m=>m.id===channel(row)?.coordinator)?.name }}</small>
        <div v-else-if="!channels(row.project).length" class="setup-gap">
          <Users /><span>缺少协调人或可写入的执行 Bot</span>
          <button class="accent" @click="emit('channel',row.project)">配置频道<ArrowUpRight /></button>
        </div>
        <label v-if="checks(row.project).length">工程验证器<SingleSelect v-model="row.verifier" :aria-label="'工程验证器 '+(i+1)" :options="names(checks(row.project))" /></label>
        <div v-else class="setup-gap">
          <FileCheck2 /><span>缺少工程验证器</span>
          <button class="accent" @click="emit('verifier',row.project,false)">启用验证器<ArrowUpRight /></button>
        </div>
        <label>允许写回的文件
          <Textarea :model-value="row.files.join('\n')" :aria-label="'允许写回的文件 '+(i+1)" rows="2"
            placeholder="每行一个相对路径，例如 src/contact.ts" @update:model-value="row.files=String($event).split(/\r?\n/)" />
        </label>
      </template>
    </section>
    <section class="acb-box">
      <div class="acb-line setup-title">
        <b><FileCheck2 />{{config.targets.length ? '联合验证' : '独立验收'}}</b>
        <small>本人管理的本机频道 · 关闭团队同步</small>
      </div>
      <label>验收工程<SingleSelect :model-value="config.jointProject" aria-label="验收工程" :options="available" @update:model-value="chooseReview" /></label>
      <template v-if="config.jointProject">
        <div v-if="reviewChannels.length" class="acb-line">
          <label>验收频道<SingleSelect :model-value="config.reviewChannel" aria-label="验收频道" :options="names(reviewChannels)"
            @update:model-value="config.reviewChannel=$event;config.reviewer=''" /></label>
          <label>独立验收 Bot<SingleSelect v-model="config.reviewer" :disabled="!reviewers.length" aria-label="独立验收 Bot" :options="names(reviewers)" /></label>
        </div>
        <div v-else class="setup-gap">
          <Users /><span>{{config.targets.length ? '缺少独立验收 Bot' : '缺少协调人或独立验收 Bot'}}</span>
          <button class="accent" @click="emit('channel',config.jointProject)">配置验收频道<ArrowUpRight /></button>
        </div>
        <label v-if="jointChecks(config.jointProject).length">验收方法<SingleSelect v-model="config.jointVerifier" aria-label="联合验证器" :options="names(jointChecks(config.jointProject))" /></label>
        <div v-else class="setup-gap">
          <FileCheck2 /><span>缺少逐条实测方法</span>
          <button class="accent" @click="emit('verifier',config.jointProject,true)">启用受控验证器<ArrowUpRight /></button>
        </div>
      </template>
    </section>
  </div>
</template>
<style scoped>
.setup-grid { display:grid; gap:8px; grid-template-columns:minmax(0,1fr); }
.setup-grid .acb-line { align-items:end; gap:8px }
.setup-grid .acb-line > label { flex:1 1 140px; min-width:0 }
.setup-grid .setup-title { align-items:center; justify-content:space-between; gap:4px 10px }
.setup-title b, .setup-gap, .setup-gap button { display:flex; gap:6px; align-items:center }
.setup-title b, .setup-gap > svg { color:var(--acb-accent) }
.setup-gap { flex-wrap:wrap; background:var(--acb-tint); padding:5px 9px; border-radius:7px; font-size:12px }
.setup-gap span { min-width:0; flex:1 1 140px; overflow-wrap:anywhere }
.setup-gap button { min-height:28px; gap:2px; margin-inline-start:auto; font-weight:550 }
.setup-grid :deep([data-slot='select-trigger']) { min-width:0; max-width:100% }
@media (pointer:coarse) { .setup-gap button { min-height:40px } }
.setup-grid .acb-box { padding:10px 12px; gap:9px }
.setup-grid textarea { min-height:52px; }
.setup-grid button:not([data-slot]) { justify-self:start; }
</style>
