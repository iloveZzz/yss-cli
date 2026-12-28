<script setup lang="ts">
import { ref, shallowRef, watch } from 'vue'
import { Button } from '@/components/ui/button'
import { readObservation, readTrialImage, type ObservationPage } from '@/services/acceptance-board'
import { errorMessage } from '@/services/workbench'
import { localTime } from '@/features/acceptance-board'

const props=defineProps<{spec:string; version:string; run:string; receipt:string; check?:string}>()
const offset=ref(0)
const loading=ref(false)
const error=ref('')
const report=shallowRef<ObservationPage>()
const selected=shallowRef<{name:string;digest:string}>()
const image=ref('')
const previewError=ref('')
const format=(v:number|boolean)=>typeof v==='boolean' ? v?'是':'否' : v
watch(selected,async (shot,_,cleanup)=>{
  const ctrl=new AbortController()
  cleanup(()=>ctrl.abort())
  image.value=previewError.value=''
  if (!shot) return
  try {
    const result=await readTrialImage(props.spec,props.version,props.run,props.receipt,shot.digest,ctrl.signal,props.check)
    if (!ctrl.signal.aborted && result.image===shot.digest && result.receipt===props.receipt) image.value='data:image/png;base64,'+result.data
  } catch {
    if (!ctrl.signal.aborted) previewError.value='本次截图暂不可用，已保留原实测记录。'
  }
})
watch(()=>[props.spec,props.version,props.run,props.receipt,props.check,offset.value],async(_,__,cleanup)=>{
  const ctrl=new AbortController()
  cleanup(()=>ctrl.abort())
  error.value=''
  report.value=undefined
  selected.value=undefined
  loading.value=true
  try {
    const result=await readObservation(props.spec,props.version,props.run,props.receipt,offset.value,ctrl.signal,props.check)
    if (!ctrl.signal.aborted && result.receipt===props.receipt) report.value=result
  } catch (err) {
    if (!ctrl.signal.aborted) error.value=errorMessage(err)
  } finally {
    if (!ctrl.signal.aborted) loading.value=false
  }
},{immediate:true})
</script>
<template>
  <div class="trial">
    <p v-if="error" role="alert">{{error}}</p>
    <p v-else-if="loading" role="status">正在读取原始用例…</p>
    <template v-else-if="report">
      <small v-if="check">对应原始用例 · {{localTime(report.at)}} · {{report.runner}}</small>
      <small v-else>{{localTime(report.at)}} · {{report.runner}} · 已执行 {{report.total}} 个用例<template v-if="report.skipped"> · 另跳过 {{report.skipped}} 个</template></small>
      <div v-if="report.readback" class="readback">
        <b>实测前后 · 按身份</b>
        <div v-for="(counters,actor) in report.readback.after" :key="actor" class="view">
          <strong>{{actor}}</strong>
          <span v-for="(value,name) in counters" :key="name">{{name}} {{format(report.readback.before[actor][name])}} → {{format(value)}}</span>
        </div>
        <div v-if="report.readback.screenshots.length" class="view">
          <strong>本机截图</strong>
          <button v-for="s in report.readback.screenshots" :key="s.name" :aria-pressed="selected?.name===s.name"
            @click="selected=selected?.name===s.name?undefined:s">{{s.name}}</button>
        </div>
        <img v-if="image && selected" :src="image" :alt="'实测截图 · '+selected.name"/>
        <small v-else-if="selected" role="status">{{previewError || '正在读取截图…'}}</small>
      </div>
      <ol :start="offset+1">
        <li v-for="(row,i) in report.cases" :key="i">
          <b :data-failed="!row.passed">{{row.passed?'成功':'失败'}} · {{row.partial?'局部证据':row.service?'服务实测':'工程实测'}}</b>
          <div>{{row.name}}</div>
          <div v-if="row.errorCode || row.failureLine" class="failure">{{row.errorCode}}<template v-if="row.failureLine"> 第 {{row.failureLine}} 行失败</template></div>
          <small>{{row.path}}{{row.line?' · 第 '+row.line+' 行':''}}</small>
          <small v-if="row.assertions?.length">断言行 {{row.assertions.map(a=>a.line).join('、')}}</small>
        </li>
      </ol>
      <div v-if="offset || report.next" class="acb-line">
        <Button variant="outline" :disabled="!offset" @click="offset=Math.max(0,offset-30)">上一页</Button>
        <span>{{offset+1}}–{{offset+report.cases.length}} / {{report.total}}</span>
        <Button variant="outline" :disabled="!report.next" @click="offset=report.next ?? offset">下一页</Button>
      </div>
      <details v-if="report.digest">
        <summary>报告摘要 · {{report.digest.slice(0,12)}}</summary>
        <small>{{report.digest}}</small>
      </details>
    </template>
  </div>
</template>
<style scoped>
.trial { overflow-wrap:anywhere; font-size:13px; }
.readback { padding:10px 0; }
.view { display:flex; flex-wrap:wrap; align-items:baseline; gap:3px 12px; padding-top:6px; font-size:12px; font-variant-numeric:tabular-nums; }
.view strong { color:var(--acb-muted); }
.view button { min-height:32px; color:var(--acb-accent); cursor:pointer; }
.view button[aria-pressed=true] { text-decoration:underline; text-underline-offset:4px; font-weight:600; }
.readback img { width:100%; height:auto; border:1px solid var(--acb-line); border-radius:6px; }
li { padding:8px 0; border-block-start:1px solid var(--acb-line); }
small { display:block; color:var(--acb-muted); font-size:12px; }
summary { color:var(--acb-muted); font-size:12px; line-height:32px; cursor:pointer; }
@media (pointer:coarse) { summary { line-height:44px; } }
b { font-weight:550; }
b[data-failed=true], .failure { color:light-dark(#954a06,#ffbf81); }
</style>
