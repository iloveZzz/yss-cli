<script setup lang="ts">
import { ref, shallowRef, watch } from 'vue'
import { Button } from '@/components/ui/button'
import { readObservation, type ObservationPage } from '@/services/acceptance-board'
import { errorMessage } from '@/services/workbench'
import { localTime } from '@/features/acceptance-board'

const props=defineProps<{spec:string; version:string; run:string; receipt:string; check?:string}>()
const offset=ref(0)
const loading=ref(false)
const error=ref('')
const report=shallowRef<ObservationPage>()
watch(()=>[props.spec,props.version,props.run,props.receipt,props.check,offset.value],async(_,__,cleanup)=>{
  const ctrl=new AbortController()
  cleanup(()=>ctrl.abort())
  error.value=''
  report.value=undefined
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
li { padding:8px 0; border-block-start:1px solid var(--acb-line); }
small { display:block; color:var(--acb-muted); font-size:12px; }
summary { color:var(--acb-muted); font-size:12px; line-height:32px; cursor:pointer; }
@media (pointer:coarse) { summary { line-height:44px; } }
b { font-weight:550; }
b[data-failed=true], .failure { color:light-dark(#954a06,#ffbf81); }
</style>
