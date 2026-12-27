<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ArrowUpRight, CheckCircle2, ChevronRight, Cloud, Laptop, Users } from '@lucide/vue'
import type { ProgressView } from '@yss/protocol/board-progress'
import type { BoardSnapshot, ChannelSettings } from '@/services/acceptance-board'
import SingleSelect from '@/components/SingleSelect.vue'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { names } from '../schemas/board'
import { homeProjects } from '../schemas/collaboration'

const props = defineProps<{
  board:BoardSnapshot; view?:ProgressView; team:string; busy:boolean; canConfigure:boolean; project:string; source?:string
}>()
const emit = defineEmits<{
  save:[settings:ChannelSettings]; preferences:[]; manage:[conversation?:string]; cancel:[]
}>()
const sharing = ref(!!props.team)
const teams = computed(() => props.board.teams.map(t => ({value:t.id,label:t.title})))
const projects = computed(() => props.board.localProjects ?? (!props.team ? props.board.projects : []))
const product = computed(() => props.view?.config?.automatic ? props.view.recommended : props.view?.config || props.view?.recommended)
const members = computed(() => props.view ? homeProjects(props.view, props.source) : [])
const assignments = computed(() => {
  const plan = product.value
  return props.view?.options.filter(p=>props.project ? props.project===p.project :
    p.related || p.testable || p.suggested?.saved || props.view?.home?.bound.includes(p.project) || plan?.jointProject===p.project ||
    plan?.targets.some(t=>t.project===p.project) || plan?.inputs?.some(t=>t.project===p.project)).map(p=>{
    const review = plan?.jointProject===p.project
    const assignment = plan?.targets.find(t=>t.project===p.project) || p.suggested
    const id = review ? plan?.reviewChannel : assignment?.channel
    const channel = p.channels.find(c=>c.id===id)
    const member = channel?.members.find(m=>m.id===(review ? plan?.reviewer : assignment?.member))
    const coordinator = channel?.members.find(m=>m.id===channel.coordinator)
    const read = plan?.inputs?.some(input=>input.project===p.project)
    const detail = channel && member && coordinator ? [channel.name,'协调 '+coordinator.name,
      (review?'验收 ':p.suggested?.saved ? '研发 ':'建议研发 ')+member.name].join(' · ') : read ? '只读受测 · 由验收工程统一核验' : p.reason ||
      (p.channels.some(c=>c.ready) ? '请选择独立成员和验收方法' : p.readOnly ? '只读受测工程' : '待补本机频道或协调人')
    return {...p,detail,channel}
  }) ?? []
})
const channels = computed(() => props.board.channels.map(c => {
  const options = props.view?.options.filter(p => p.channels.some(v => v.id === c.id && v.ready &&
    v.members.some(m => m.id !== v.coordinator))) ?? []
  return { ...c, options }
}))
const channel = ref('')
const current = computed(() => channels.value.find(c => c.id===channel.value))
const sync = ref(false)
const group = ref('')
const shared = ref<string[]>([])
const assistant = ref('')
function choose(id:string) {
  channel.value = id
  const c = current.value
  sync.value = !!c?.sync
  group.value = c?.team || props.team || ''
  shared.value = [...(c?.projects ?? [])]
  assistant.value = c?.defaultBot ?? ''
}
watch(channels, list => {
  if (!current.value) choose((list.find(c => props.team && c.sync && c.team===props.team) ??
    list.find(c=>!!props.project && !c.sync && c.members.some(m=>m.project===props.project)) ??
    list.find(c=>!c.sync && c.members.some(m=>m.project===props.source)) ??
    list.find(c=>!c.sync && c.members.some(m=>members.value.some(p=>p.project===m.project))) ??
    list.find(c => c.id===product.value?.reviewChannel) ?? list.find(c => c.options.length) ??
    list.find(c => !c.sync) ?? list[0])?.id ?? '')
}, { immediate:true })
const caption = computed(() => {
  const c = current.value
  if (!c) return ''
  if (c.sync) return '该频道保留团队同步。请改选本机频道用于验收。'
  if (props.project && !c.members.some(m=>m.project===props.project)) return '此频道没有本工程成员。请在现有频道补齐分工，或另选本机频道。'
  if (!props.project) {
    if (!c.members.some(m => m.available || m.blocked === '正在执行其他工作')) return '当前没有可接手任务的成员。'
    if (members.value.length && !c.members.some(m=>members.value.some(p=>p.project===m.project)))
      return '本频道成员未关联当前 Home Repo。'
    return ''
  }
  if (!c.coordinator || !c.members.some(m => m.id===c.coordinator)) return '尚未设置可用的协调人。'
  if (!c.members.some(m => m.id !== c.coordinator && m.available)) return '缺少可用的独立验收成员。'
  if (!props.view) return '选择本机当前规格，可核对实际可用的验收成员。'
  if (!c.options.length) return '请核对频道归属、成员工程和委派权限。'
  return ''
})
const defaultOptions = computed(() => [{value:'',label:'每次选择'},...(current.value?.members.map(m => ({
  value:m.id, label:m.name, disabled:!m.available, description:!m.available ? m.blocked : undefined,
})) ?? [])])
const issue = computed(() => {
  if (sharing.value && sync.value) {
    if (!teams.value.some(t=>t.value===group.value)) return '请选择要同步到的团队。'
    if (!shared.value.length) return '请勾选允许共享的工程。'
  }
  if (!sharing.value && current.value?.sync && !teams.value.some(t=>t.value===current.value?.team))
    return '此频道原同步团队不可用，请改选本机频道。'
  const bot = sharing.value ? current.value?.defaultBot : assistant.value
  return bot && !current.value?.members.some(m=>m.id===bot && m.available) ? '请先更换或清除不可用的默认助手。' : ''
})
function save() {
  const c = current.value
  if (!c || props.busy || issue.value) return
  // Editing local defaults must never enable sync or publish a draft team choice.
  const settings = sharing.value
    ? {sync:sync.value, team:sync.value ? group.value : '', projects:sync.value ? shared.value : [], defaultBot:c.defaultBot}
    : {sync:c.sync, team:c.team, projects:c.projects, defaultBot:assistant.value}
  emit('save',{...settings,channel:c.id})
}
</script>
<template>
  <div class="acb-scroll collaboration" tabindex="-1">
    <div class="switch" role="group" aria-label="协作方式">
      <button :aria-pressed="!sharing" @click="sharing=false"><Laptop />本机协作</button>
      <button :aria-pressed="sharing" @click="sharing=true"><Cloud />团队同步</button>
    </div>
    <template v-if="!sharing && view">
      <div v-if="!project" class="assignments">
        <b>{{ members.length ? 'Home Repo · ' + members.length + ' 个工程' : '自动推进与验收' }}</b>
        <small>按频道权限核查已有实现和测试，记录每条验收依据。</small>
        <div v-for="m in members" :key="m.entry || m.project">
          <b>{{m.name}}</b> <small>{{ [m.role,m.readOnly ? '只读' : ''].filter(Boolean).join(' · ') }}</small>
        </div>
      </div>
      <details v-if="canConfigure || assignments.length" :open="!!project">
        <summary>自定义工程分工与验收方法</summary>
        <div v-if="canConfigure" class="preference">
          <b>{{view.product?.name ? view.product.name+' · 产品验收偏好' : '本版验收设置'}}</b>
          <button class="accent" @click="emit('preferences')">查看与调整<ChevronRight /></button>
        </div>
        <div v-if="assignments.length" class="assignments">
          <div v-for="item in assignments" :key="item.project">
            <b>{{item.name}}</b> <small>{{item.checkout}}</small>
            <small>{{item.detail}}</small>
          </div>
        </div>
      </details>
    </template>
    <template v-if="sharing && !teams.length && !current?.sync">
      <b>暂无可同步的团队</b>
      <small>本机协作可直接使用。加入团队后，可在这里选择同步的工程。</small>
      <Button variant="outline" @click="sharing=false">返回本机协作</Button>
    </template>
    <template v-else-if="!channels.length">
      <b><Users /> 暂无可用频道</b>
      <small>可在 Bot 工作区使用已有助手创建频道。</small>
      <Button variant="outline" @click="emit('manage')">管理频道<ArrowUpRight /></Button>
    </template>
    <template v-else-if="current">
      <label>协作频道
        <SingleSelect :model-value="channel" aria-label="协作频道" :options="names(channels)" @update:model-value="choose" />
      </label>
      <template v-if="!sharing">
        <div v-if="caption" class="gap-note" role="status">{{caption}}
          <button v-if="current.sync" class="accent" @click="sharing=true">查看团队同步</button>
        </div>
        <small v-else-if="project" class="available"><CheckCircle2 /> 可用于本机协作 · {{current.options.map(p=>p.name).join('、')}}</small>
        <small v-else>成员的绑定工程用于定位工作，实际范围由 Home Repo 与频道权限共同决定。</small>
        <div class="members">
          <b>频道成员 · {{current.members.length}} 人</b>
          <div v-for="m in current.members" :key="m.id" class="person">
            <div><b>{{m.name}}</b>　{{m.id===current.coordinator?'协调人':m.duty || '频道成员'}}
              <small>绑定工程 · {{projects.find(p=>p.id===m.project)?.name || '未绑定工程'}} · {{m.runtime}}</small>
            </div>
            <small>{{m.available ? '可选' : m.blocked || '待核对委派能力'}}</small>
          </div>
        </div>
        <details>
          <summary>普通交办偏好</summary>
          <label>普通交办默认助手
            <SingleSelect v-model="assistant" aria-label="普通交办默认助手" :options="defaultOptions" />
          </label>
          <small>普通交办默认交给该助手。自动推进会结合任务和成员权限选择执行者。</small>
        </details>
      </template>
      <template v-else>
        <label v-if="teams.length" class="acb-line"><Checkbox v-model="sync" />同步明确交办的工作摘要</label>
        <div v-else-if="current.sync" class="gap-note">
          原同步团队已不可用。
          <button v-if="sync" class="accent" @click="sync=false">关闭原同步</button>
        </div>
        <template v-if="sync && teams.length">
          <label>同步团队<SingleSelect v-model="group" aria-label="同步团队" :options="teams" /></label>
          <b>允许共享的工程 · {{shared.length}} / {{projects.length}}</b>
          <label v-for="project in projects" :key="project.id" class="acb-line">
            <Checkbox :model-value="shared.includes(project.id)" @update:model-value="shared=$event===true ? [...shared,project.id] : shared.filter(p=>p!==project.id)" />
            {{project.name}}
          </label>
        </template>
        <small>仅同步所选工程的频道工作。私聊、个人计划和关闭期间的工作不补发。启用同步的频道不能用于本机验收。</small>
      </template>
      <small v-if="issue" role="status">{{issue}}</small>
      <div class="controls">
        <button v-if="!sharing" class="accent" @click="emit('manage',current.conversation)">管理现有成员<ArrowUpRight /></button>
        <button v-if="!sharing && project && caption" class="accent" @click="emit('manage')">新建本机频道<ArrowUpRight /></button>
        <Button variant="ghost" @click="emit('cancel')">{{!sharing && assistant===(current.defaultBot || '')?'返回':'取消'}}</Button>
        <Button v-if="sharing || assistant!==(current.defaultBot || '')" :disabled="busy || !!issue" @click="save">{{sharing?'保存同步设置':'保存默认助手'}}</Button>
      </div>
    </template>
  </div>
</template>
<style scoped>
.acb-sheet .collaboration { gap:10px; padding:16px 20px 20px; font-size:13px; }
.acb-sheet .collaboration label { flex:none; gap:5px; }
.collaboration small { display:block; color:var(--acb-muted); line-height:1.5; font-size:12px; }
.switch, .switch button, .controls, .controls button, .preference, .preference button, .person { display:flex; align-items:center; gap:6px; }
.switch { padding:3px; background:var(--acb-tint); border-radius:8px; }
.switch button { flex:1; min-height:30px; justify-content:center; border-radius:6px; }
.switch [aria-pressed=true] { color:var(--acb-accent); background:var(--acb-paper); font-weight:600; box-shadow:0 1px 4px #0001; }
.preference, .person { justify-content:space-between; flex-wrap:wrap; }
.preference { padding-block:4px 11px; border-bottom:1px solid var(--acb-line) }
.gap-note,.members { background:var(--acb-tint); border-radius:8px; padding:9px 11px; }
.members { display:grid; gap:6px; }
.assignments { display:grid; gap:6px; }
.assignments small:first-of-type { display:inline }
summary { cursor:pointer }
details label { margin-block:8px }
.person { border-top:1px solid var(--acb-line); padding-top:6px; }
.collaboration .available { color:var(--acb-accent); }
.controls { justify-content:flex-end; border-top:1px solid var(--acb-line); padding-top:10px; flex-wrap:wrap; }
.controls .accent { margin-right:auto }
@media (pointer:coarse), (width < 720px) { .switch button, .controls button, summary { min-height:44px; } }
</style>
