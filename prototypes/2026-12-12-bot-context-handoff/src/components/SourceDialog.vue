<script setup lang="ts">
import {computed,ref,watch} from 'vue'
import { Dialog,DialogContent,DialogTitle,DialogDescription } from './ui/dialog'
import { Button } from './ui/button'
import { ArrowRight,FileText,Check,Activity } from '@lucide/vue'
import type {hosts,rows} from '../study'
const props=defineProps<{
  selected:number|null, evidence:typeof rows, host:typeof hosts[keyof typeof hosts],
  spec:boolean, editing:boolean, automatic:boolean, done:boolean, child:boolean, manual:boolean, deleted:boolean, cold:boolean, late:boolean
}>()
const emit=defineEmits<{close:[],restore:[],select:[n:number]}>()
// Retain the current content while the dialog leaves. A cleared selection must never render the trace.
const current=ref(props.selected)
watch(()=>props.selected,n=>{if(n!==null)current.value=n})
const row=computed(()=>props.evidence.find(r=>r.n===current.value))
const file=ref(false)
</script>
<template>
  <Dialog :open="selected!==null" @update:open="open=>{if(!open){file=false;emit('close')}}">
    <DialogContent @close-auto-focus.prevent="emit('restore')" :class="['detail',{'trace-dialog':current===0}]">
      <template v-if="row">
        <DialogTitle>原轮依据 · 第 {{row.n}} 轮</DialogTitle>
        <DialogDescription>{{row.title}} · {{row.time}} · {{row.kind}}。仅供核对，未重新执行原操作。</DialogDescription>
        <blockquote>{{row.text}}</blockquote>
        <p>{{row.note}}</p>
        <Button v-if="!spec&&row.n===8" variant="outline" size="sm" @click="emit('select',23)">查看后续决定<ArrowRight/></Button>
        <template v-if="row.n===15">
          <div class="evidence"><b>诊断日志 · 片段</b><p>读取完成，退出码 0。中间输出已省略，无法恢复全文。不会重跑命令。</p></div>
          <Button v-if="!file" variant="outline" size="sm" @click="file=true"><FileText/>核对文件版本</Button>
          <div v-else class="evidence" role="status"><b>当前可读 · export.md</b><p>原引用 v2，当前 v3。历史原件已不可用，当前内容仅供另行核对。</p></div>
        </template>
        <Button class="return-edit" variant="outline" size="sm" @click="file=false;emit('close')">{{editing?'返回编辑':'返回话题'}}</Button>
      </template>
      <template v-else-if="current===-3">
        <DialogTitle>导出范围复核 · 等待签收</DialogTitle>
        <DialogDescription>交付协作频道　事项 032</DialogDescription>
        <p>范围比对结果已提交，还需负责人签收。请在原事项中完成签收或明确终止。历史批准不能带入新话题。</p>
        <p class="fine">本次演练仅回看事项，不模拟签收。</p>
      </template>
      <template v-else-if="current===-4">
        <DialogTitle>放弃本次交接？</DialogTitle>
        <DialogDescription>将丢弃摘要和备注。原话题和未发送的消息会保留。</DialogDescription>
        <div class="line"><Button variant="outline" @click="emit('close')">继续编辑</Button><Button variant="destructive" @click="emit('select',-5)">确认放弃</Button></div>
      </template>
      <template v-else>
        <DialogTitle><Activity v-if="current===0" :size="17"/>{{current===-1?'摘要来源':'执行追踪 · 上下文'}}</DialogTitle>
        <DialogDescription>{{ host.host }}　{{spec?'分析当前未完成的Spec状态':'联系人导出规则'}}{{child?' · 续办':''}}</DialogDescription>
        <div v-if="current===0" class="trace-metrics">
          <div>上下文窗口<b>{{child?'未知':host.usage}}</b>{{child?'等待新话题上报':host.detail}}</div>
          <div>累计用量<b>{{child?'待上报':host.fee}}</b>本轮模型调用</div>
          <div>费用<b>未上报</b>当前宿主 · {{host.host}}</div>
        </div>
        <dl v-if="current===0" class="facts">
          <dt>宿主压缩</dt><dd>{{spec?'未取得可核实记录':host.host==='Pi'?'宿主自主压缩已关闭':host.host==='MiniMax Code'?'无法关闭，是否发生未知':'关闭结果待核验'}}</dd>
          <template v-if="automatic">
            <dt>工作台整理</dt><dd>第 24 轮从 78% 升至 92%，暂停批量读取，核对后自动采用。新读数为 31%</dd>
            <dt>整理前后</dt><dd>117,760 → 39,680 tokens，窗口 128,000</dd>
            <dt>本次上报</dt><dd>缓存读取 32,000，非缓存输入 7,200，输出 480 tokens</dd>
          </template>
          <dt>本轮恢复</dt><dd>{{automatic?'原话题重建，保留有效决定和写入回执':cold&&child?'重新构建 · 已确认摘要 + 新话题第 1 至 2 轮，本轮输入 1 次':child?'新话题 · 采用已确认的摘要':host.host==='Pi'?'原生续接':'重新核对工作台依据'}}</dd>
          <dt>交接依据</dt><dd>{{automatic?'原话题自动整理记录':manual?'本机事实与人工补充':done?'人工确认的六栏摘要':'以用户最终确认内容为准'}}</dd>
        </dl>
        <div v-if="deleted" class="evidence">原交接话题已删除，不能回读原消息。已确认的独立摘要仍可查看。</div>
        <template v-else>
          <h3>截至第 {{spec?4:late?25:24}} 轮 · 摘录 {{evidence.filter(r=>late||r.n<=24).length}} 轮 · 未纳入 {{(spec?4:late?25:24)-evidence.filter(r=>late||r.n<=24).length}} 轮</h3>
          <p>{{manual?'本机事实预填，未调用模型。':'只读整理，回执仅代表当时状态。'}}<template v-if="!spec">第 15 轮日志仅有片段，不影响本次核对。</template>未发送的内容和旧批准不随摘要转移。</p>
          <Button v-for="r in evidence.filter(r=>late||r.n<=24)" :key="r.n" size="sm" variant="outline" @click="emit('select',r.n)"><Check v-if="r.n===23"/>第 {{r.n}} 轮　{{r.title}}{{r.n===8?'（已由第 23 轮修订）':''}}<ArrowRight/></Button>
        </template>
      </template>
    </DialogContent>
  </Dialog>
</template>
