<script setup lang="ts">
import { computed, reactive, watch } from 'vue'
import { Plus, X } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import SingleSelect from '@/components/SingleSelect.vue'
import type { ProgressConfig, ProgressOption } from '@yss/protocol/board-progress'
import { names } from '../schemas/board'

const props = defineProps<{ options: ProgressOption[]; initial?: ProgressConfig }>()
const emit = defineEmits<{ channel: [project:string]; verifier: [project:string] }>()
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
const ready = writableProjects.value.filter(p => channels(p.project).length && checks(p.project).length)
// Home membership is a first-use suggestion only. Never refill a removed target on polling or return.
const suggested = !props.initial ? writableProjects.value.filter(p => p.related) : []
const blank = (id = ''): Target => ({project:id,channel:'',member:'',verifier:'',files:[]})
const config = reactive<ProgressConfig>(props.initial ? JSON.parse(JSON.stringify(props.initial)) : {
  targets:suggested.length ? suggested.slice(0,maxTargets).map(p => blank(p.project))
    : [blank(ready.length === 1 ? ready[0].project : writableProjects.value.length === 1 ? writableProjects.value[0].project : '')],
  jointProject: joint.length === 1 ? joint[0].project : props.options.length === 1 ? props.options[0].project : '',
  jointVerifier:'', reviewChannel:'', reviewer:'',
})
const allocated = computed(() => new Set(config.targets.flatMap(row => [row.member,channel(row)?.coordinator])))
const reviewChannels = computed(() => project(config.jointProject)?.channels.filter(c =>
  c.members.some(m => !allocated.value.has(m.id))) ?? [])
const reviewers = computed(() => reviewChannels.value.find(c => c.id === config.reviewChannel)
  ?.members.filter(m => !allocated.value.has(m.id)) ?? [])
function chooseProject(row:Target, id:string) {
  if (row.project !== id && !project(id)?.readOnly) Object.assign(row, blank(id))
}
function removeTarget(index:number) {
  if (config.targets.length === 1) config.targets[0] = blank()
  else config.targets.splice(index,1)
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
  if (!props.options.length) return '当前没有可用的本机工程。'
  if (!writableProjects.value.length) return '本机工程均为只读，可用于验收。请先配置可写的交付工程。'
  const ids = new Set<string>()
  for (const t of normalized.value.targets) {
    const p = project(t.project)
    if (!p) return '请选择目标工程。'
    if (p.readOnly) return '「'+p.name+'」目前为只读，请从写回范围中移除或更换工程。'
    if (ids.has(t.project)) return '同一工程只需添加一次。'
    ids.add(t.project)
    if (!channel(t)) return '请为「'+p.name+'」配置同工程的协调人与可申请写入的助手。'
    if (!executors(t).some(m => m.id === t.member)) return '请选择「'+p.name+'」的执行 Bot。'
    if (!checks(t.project).some(v => v.id === t.verifier)) return '请选择「'+p.name+'」的验证器。'
    if (!t.files.length || t.files.length > 20 || new Set(t.files).size !== t.files.length ||
        t.files.some(f => f.length > 256 || !/^[\p{L}\d_][\p{L}\d_./-]*$/u.test(f) ||
          f.split('/').some(s => !s || s.startsWith('.') || s.endsWith('.'))))
      return '「'+p.name+'」需要 1 至 20 个不同的相对文件路径，不支持通配符、隐藏文件或上级目录。'
  }
  if (!jointChecks(config.jointProject).some(v => v.id === config.jointVerifier)) return '请选择能上报逐项实测的联合验证器。'
  if (!reviewers.value.some(m => m.id === config.reviewer)) return '请选择独立于协调人和执行者的验收 Bot。'
  return ''
})
defineExpose({ normalized, issue, config })
</script>

<template>
  <div class="setup-grid">
    <div class="acb-line">
      <b>允许写回的本机工程</b>
      <Button variant="outline" :disabled="config.targets.length >= Math.min(writableProjects.length,maxTargets)"
        @click="config.targets.push(blank())"><Plus />添加工程</Button>
    </div>
    <small>各仓在隔离工作区开发，通过联合验证后按下列文件写回。使用本人管理的本机频道，关闭团队同步。</small>
    <small v-if="suggested.length">已按同一 Home 预选关联工程，可移除或更换。<template v-if="suggested.length>maxTargets">共 {{suggested.length}} 个，首批预选前 {{maxTargets}} 个。</template></small>
    <small v-if="!initial && writableProjects.length && !writableProjects.some(p=>channels(p.project).length)">
      尚无可执行频道。选择目标工程后可带着本页设置前往配置。请为该工程指定协调人和另一位可申请写入的成员。
    </small>
    <section v-for="(row,i) in config.targets" :key="i" class="acb-box">
      <div class="acb-line">
        <label>目标工程 {{ i+1 }}
          <SingleSelect :model-value="row.project" :aria-label="'目标工程 '+(i+1)"
            :options="available.map(p=>({...p, disabled:p.readOnly || config.targets.some(t=> t !== row && t.project === p.value)}))"
            @update:model-value="chooseProject(row,$event)" />
        </label>
        <Button v-if="config.targets.length>1 || row.project" variant="ghost" :aria-label="'移除工程 '+(i+1)" @click="removeTarget(i)"><X />移除</Button>
      </div>
      <small v-if="project(row.project)?.readOnly">原配置保留，仅可用于验收。请移除或更换该写回目标。</small>
      <template v-else-if="row.project">
        <div class="acb-line">
          <label>协作频道<SingleSelect :model-value="row.channel" :aria-label="'协作频道 '+(i+1)" :options="names(channels(row.project))"
            placeholder="暂无匹配或待选择" @update:model-value="row.channel=$event;row.member=''" /></label>
          <label>执行 Bot<SingleSelect v-model="row.member" :aria-label="'执行 Bot '+(i+1)" :options="names(executors(row))" /></label>
        </div>
        <small v-if="channel(row)">协调人 · {{ channel(row)?.members.find(m=>m.id===channel(row)?.coordinator)?.name }}</small>
        <div v-else-if="!channels(row.project).length">
          <small>需同工程协调人和可申请写入的执行 Bot。验收成员可在下方的验收工程单独指定。</small>
          <button class="accent" @click="emit('channel',row.project)">配置协作频道并返回</button>
        </div>
        <label>工程验证器<SingleSelect v-model="row.verifier" :aria-label="'工程验证器 '+(i+1)" :options="names(checks(row.project))" /></label>
        <button v-if="!checks(row.project).length" class="accent" @click="emit('verifier',row.project)">前往工程启用受控验证器</button>
        <label>允许写回的文件
          <Textarea :model-value="row.files.join('\n')" :aria-label="'允许写回的文件 '+(i+1)" rows="2"
            placeholder="每行一个相对路径，例如 src/contact.ts" @update:model-value="row.files=String($event).split(/\r?\n/)" />
        </label>
      </template>
    </section>
    <b>跨仓联合验证</b>
    <section class="acb-box">
      <label>验收工程<SingleSelect :model-value="config.jointProject" aria-label="验收工程" :options="available" @update:model-value="chooseReview" /></label>
      <template v-if="config.jointProject">
        <div class="acb-line">
          <label>验收频道<SingleSelect :model-value="config.reviewChannel" aria-label="验收频道" :options="names(reviewChannels)"
            @update:model-value="config.reviewChannel=$event;config.reviewer=''" /></label>
          <label>独立验收 Bot<SingleSelect v-model="config.reviewer" aria-label="独立验收 Bot" :options="names(reviewers)" /></label>
        </div>
        <button v-if="!reviewChannels.length" class="accent" @click="emit('channel',config.jointProject)">配置独立验收成员并返回</button>
        <label>联合验证器<SingleSelect v-model="config.jointVerifier" aria-label="联合验证器" :options="names(jointChecks(config.jointProject))" /></label>
        <button v-if="!jointChecks(config.jointProject).length" class="accent" @click="emit('verifier',config.jointProject)">前往工程启用上报逐项实测的受控验证器</button>
      </template>
    </section>
  </div>
</template>
<style scoped>
.setup-grid { display:grid; gap:8px; grid-template-columns:minmax(0,1fr); }
.setup-grid .acb-line { align-items:end; gap:8px }
.setup-grid .acb-line > label { flex:1 1 140px }
.setup-grid .acb-box { padding:10px 12px; gap:9px }
.setup-grid textarea { min-height:52px; }
.setup-grid button:not([data-slot]) { justify-self:start; }
</style>
