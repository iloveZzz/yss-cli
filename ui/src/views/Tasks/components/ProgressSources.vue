<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { ChevronDown, GitBranch } from '@lucide/vue'
import { Checkbox } from '@/components/ui/checkbox'
import type { ProgressView } from '@yss/protocol/board-progress'
import type { TestInput } from '../schemas/collaboration'
import LocalChangePicker from './LocalChangePicker.vue'

const props = defineProps<{
  spec:string; version:string; clauses:string[]; joint:string; view:ProgressView; busy:boolean; settings:boolean
}>()
const inputs = defineModel<TestInput[]>({required:true})
const expanded = ref(false)
const pending = reactive(new Set<string>())
defineExpose({pending})
const projects = computed(() => props.view.options.filter(p => p.project===props.joint || inputs.value.some(i=>i.project===p.project)))
const alternatives = computed(() => props.view.options.filter(p=>p.project!==props.joint))
const find = (id:string) => inputs.value.find(input=>input.project===id)
function toggle(project:string, checked:boolean) {
  const before = inputs.value.filter(input=>input.project!==project)
  inputs.value = checked ? [...before,{project}] : before
}
function accept(input:TestInput) {
  const before = inputs.value.filter(i=>i.project!==input.project)
  inputs.value = input.files?.length || input.project!==props.joint ? [...before,input] : before
}
const selected = computed(() => inputs.value.reduce((n,i)=>n+(i.files?.length ?? 0),0))
const notice = ref('')
watch(() => JSON.stringify(props.clauses), () => {
  if (!selected.value) return
  inputs.value = inputs.value.map(({project}) => ({project}))
  notice.value = '验收条件已变化，需重新确认本机改动。'
})
watch(() => new Map(props.view.options.map(p=>[p.project,p.checkout])), (next,prior) => {
  const changed = inputs.value.filter(i=>i.files?.length && prior.get(i.project)!==next.get(i.project))
  if (!changed.length) return
  inputs.value = inputs.value.map(i=>changed.includes(i) ? {project:i.project} : i)
  notice.value = '部分工作树已变化，请重新核对相应改动。'
})
</script>

<template>
  <section class="sources">
    <div class="line">
      <b><GitBranch/> 受测工程 · {{projects.length}} 个</b>
      <button v-if="alternatives.length" class="accent" :aria-expanded="expanded" @click="expanded=!expanded">
        {{expanded?'收起':'调整受测工程'}}<ChevronDown />
      </button>
    </div>
    <small>{{selected ? '已确认 '+selected+' 个本机文件，其他改动排除。仅本次有效，无写入权限。' : '使用各仓已提交版本，排除未提交改动。'}}</small>
    <small v-if="notice" role="status">{{notice}}</small>
    <div v-if="expanded" class="choices">
      <label v-for="p in alternatives" :key="p.project" class="acb-line">
        <Checkbox :model-value="!!find(p.project)" :disabled="busy || (!find(p.project) && inputs.length>=12)"
          :aria-label="'受测工程 '+p.name" @update:model-value="toggle(p.project,$event===true)" />
        {{p.name}} <small>{{p.checkout || p.reason}}</small>
      </label>
    </div>
    <div v-for="p in projects" :key="p.project" class="source">
      <div class="line">
        <b>{{p.name}} <small v-if="p.project===joint">· 运行验收方法</small></b>
        <small>{{p.checkout || p.reason || '待核对版本'}}</small>
      </div>
      <LocalChangePicker v-if="!settings && clauses.length" :key="p.checkout" :spec="spec" :version="version"
        @pending="$event ? pending.add(p.project) : pending.delete(p.project)"
        :busy="busy" :project="p.project" :input="find(p.project)" :name="p.name" :clauses="clauses" @accept="accept" />
    </div>
  </section>
</template>
<style scoped>
.sources { border:1px solid var(--acb-line); border-radius:9px; padding:10px 13px; min-width:0; }
.line { display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:3px 9px; }
.line b { font-size:13px; font-weight:600; }
.line b small { display:inline; }
.sources .accent { font-size:12px; }
.sources small { font-size:12px; color:var(--acb-muted); font-weight:400; line-height:1.55; }
.source, .choices { border-top:1px solid var(--acb-line); padding-top:7px; margin-top:7px; }
.choices label { cursor:pointer; padding-block:4px; }
</style>
