<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { FileDiff, RefreshCw } from '@lucide/vue'
import { Checkbox } from '@/components/ui/checkbox'
import { Button } from '@/components/ui/button'
import type { ProgressChanges } from '@yss/protocol/board-progress'
import { apiRequest, errorMessage } from '@/services/workbench'
import type { TestInput } from '../schemas/collaboration'

const props = defineProps<{
  spec:string; version:string; project:string; name:string; clauses:string[]; input?: TestInput; busy:boolean
}>()
const emit = defineEmits<{ accept:[value:TestInput]; pending:[value:boolean] }>()
type Change = ProgressChanges['files'][number]
const opened = ref(false)
const sequence = ref(0)
const snapshot = shallowRef<ProgressChanges>()
const problem = ref('')
const selected = ref<Change[]>([])
const query = computed(() => new URLSearchParams({spec:props.spec,version:props.version,
  project:props.project,clauses:props.clauses.join(',')}).toString())
// Only fetch local diffs on demand. No patch text is retained in a delegated task or browser storage.
watch([query, opened, sequence], async ([request, visible],_,cleanup) => {
  problem.value = ''
  selected.value = []
  snapshot.value = undefined
  if (!visible || !props.clauses.length) return
  const controller = new AbortController()
  cleanup(() => controller.abort())
  try {
    const data = await apiRequest<ProgressChanges>('/api/acceptance-board/progress/changes?'+request,{signal:controller.signal})
    if (controller.signal.aborted || props.project!==data.project) return
    snapshot.value = data
    if (data.head===props.input?.head) selected.value = data.files.filter(f=>props.input?.files?.some(item=>f.path===item.path && f.digest===item.digest))
  } catch (error) {
    if (!controller.signal.aborted) problem.value = errorMessage(error)
  }
})
const matches = (file:Change) => selected.value.some(item=>item.path===file.path && item.digest===file.digest && item.source===file.source)
const pending = computed(() => opened.value && !!snapshot.value && (selected.value.length!==(props.input?.files?.length || 0) ||
  selected.value.some(file=>!props.input?.files?.some(item=>item.path===file.path && item.digest===file.digest))))
watch(pending, value => emit('pending',value))
onBeforeUnmount(() => emit('pending',false))
function toggle(file:Change, include:boolean) {
  selected.value = selected.value.filter(item => item.path!==file.path)
  if (include) selected.value.push(file)
}
function accept() {
  if (!snapshot.value || !selected.value.length || selected.value.length>20) return
  emit('accept',{ project:props.project,head:snapshot.value.head,clauses:[...props.clauses],
    files:selected.value.map(({path,digest})=>({path,digest})) })
  opened.value = false
}
</script>
<template>
  <div class="changes">
    <div class="actions">
      <button class="accent" :aria-label="'核对本机改动 '+name" :aria-expanded="opened" :disabled="busy || !clauses.length" @click="opened=!opened">
        <FileDiff/>{{opened ? pending?'取消本次勾选':'收起改动' : input?.files?.length ? '已选入 '+input.files.length+' 个文件':'核对本机改动'}}
      </button>
      <button v-if="input?.files?.length" class="accent" :disabled="busy" @click="emit('accept',{project}); opened=false">仅用已提交版本</button>
    </div>
    <small v-for="file in input?.files" :key="file.path">{{file.path}} · {{file.digest.slice(0,10)}}</small>
    <div v-if="opened" class="details">
      <div class="actions">
        <small role="status">{{problem || (snapshot ? '基于 '+snapshot.head.slice(0,12)+' · '+snapshot.files.length+' 项差异' : '正在核对…')}}</small>
        <button class="accent" :disabled="!!(!problem && !snapshot)" @click="sequence++"><RefreshCw />重新核对</button>
      </div>
      <small v-if="snapshot?.notice">{{snapshot.notice}}</small>
      <template v-if="snapshot?.files.length">
        <small>默认排除所有未提交改动。同一路径只能选一个版本。推荐内容须确认后才纳入本次只读验收。</small>
        <div v-for="file in snapshot.files" :key="file.path+file.source+file.digest" class="change">
          <label class="acb-line">
            <Checkbox :model-value="matches(file)" :disabled="busy" :aria-label="'选入 '+file.path+' '+(file.source==='staged'?'暂存区':'工作区')"
              @update:model-value="toggle(file,$event===true)" />
            <b>{{file.path}}</b> · {{file.source==='staged'?'暂存区':'工作区完整版本'}}
          </label>
          <small>{{file.recommended?'Bot 推荐 · ':''}}{{file.reason}}</small>
          <details :open="matches(file)">
            <summary>查看差异 · {{file.digest.slice(0,10)}}</summary>
            <pre>{{file.diff}}</pre>
          </details>
        </div>
        <div class="actions">
          <small>{{selected.length>20 ? '每个工程最多选入 20 个文件' : '未选 '+(snapshot.files.length-selected.length)+' 项'}}</small>
          <Button variant="outline" :disabled="busy || !selected.length || selected.length>20" @click="accept">确认选入 {{selected.length}} 个文件</Button>
        </div>
      </template>
    </div>
  </div>
</template>
<style scoped>
.changes { font-size:12px; min-width:0; }
.actions { display:flex; flex-wrap:wrap; justify-content:space-between; gap:4px; align-items:center; }
.changes .accent { display:inline-flex; gap:4px; align-items:center; min-height:26px; }
.changes small { display:block; font-size:12px; color:var(--acb-muted); }
.details { display:grid; grid-template-columns:minmax(0,1fr); gap:7px; }
.change { padding-block:6px; border-block-start:1px solid var(--acb-line); }
.change label { flex:none; gap:5px; cursor:pointer; }
.change b { min-width:0; overflow-wrap:anywhere; }
.change summary { font-size:12px; padding-block:4px; border:none; }
.change pre { user-select:text; max-height:200px; overflow:auto; padding:8px; background:var(--acb-paper); white-space:pre-wrap; overflow-wrap:anywhere; }
</style>
