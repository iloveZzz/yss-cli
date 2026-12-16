<script setup lang="ts">
import { computed, onUnmounted, shallowRef } from 'vue'
import { Activity, Check, ChevronRight, CircleCheck, CircleHelp, Files, Search, FileText, RotateCcw, Pause, Play } from '@lucide/vue'
import { Button } from './components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './components/ui/select'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from './components/ui/dialog'
import honey from './assets/honey.webp'
import { hosts } from './study'
import WorkbenchFrame from './components/WorkbenchFrame.vue'
defineEmits<{reset:[]}>()
const preview=shallowRef('')

const names = [
  '个人设置','登录方式','线索分组','联系人标签','患者列表','消息中心','导入模板','工作时间','角色配置','成员管理',
  '科室目录','操作记录','渠道统计','列表筛选','字段校验','通知模板','数据字典','任务分配','客户分层','日程管理',
  '线索流转','随访提醒','权限调整','表格导出','审批设置','批量导入','来源管理','侧栏导航','交接记录'
]
const states = {done:'有确认记录', todo:'有未完成项', gap:'依据不足', waiting:'尚未核对'}
type Status = keyof typeof states
const filterNames = {extra:'自动补查',all:'全部可见',...states}
type Filter = keyof typeof filterNames
const filter = shallowRef<Filter>('extra')
const count = shallowRef(25)
const paused = shallowRef(false)
const onPanel = shallowRef(false)
const selected = shallowRef<number|null>(null)
const sample = shallowRef('lower')
let trigger:HTMLElement|null=null
function openSource(id:number,event:MouseEvent){
  trigger=event.currentTarget as HTMLElement
  selected.value=id
}
function closeSource(){
  selected.value=null
  trigger?.focus()
}
const finished = computed(()=>count.value===names.length)
const host=computed(()=>({...hosts.pi,name:'spec推进',face:honey,usage:finished.value?'49%':'未知',detail:finished.value?'62,720 / 128,000 tokens':'等待新读数'}))
let timer:number|undefined
function advance() {
  window.clearTimeout(timer)
  if (paused.value || finished.value) return
  timer=window.setTimeout(()=>{count.value++;advance()},1300)
}
function toggle(){
  paused.value=!paused.value
  advance()
}
function restart(){
  count.value=25
  paused.value=false
  filter.value='extra'
  selected.value=null
  sample.value='lower'
  advance()
}
advance()
onUnmounted(()=>window.clearTimeout(timer))
function state(id:number):Status {
  if(id>count.value) return 'waiting'
  if(id===29) return 'gap'
  return id<=20||id===28?'done':'todo'
}
function evidence(id:number,status:Status){
  if(status==='waiting') return '首轮检索未返回，按目录补查'
  if(id===29) return '仅有第 1 版批准，缺第 2 版确认依据'
  if(id===28) return '第 3 版明确记录整稿确认'
  if(id===27) return '正文已就绪，文末仍列待确认项'
  if(id===26) return '第 2 版仍为草稿'
  return status==='done'?'当前版本有整稿确认记录':'确认表仍有待办事项'
}
const entries=computed(()=> names.map((name,i)=>{
  const id=i+1, status=state(id)
  return {id,name,status,note:evidence(id,status),version:id===28?3:id===26||id===29?2:1}
}))
const selectedRow=computed(()=>entries.value.find(row=>row.id===selected.value))
const totals=computed(()=>{
  const stats={done:0,todo:0,gap:0,waiting:0}
  for(const row of entries.value) stats[row.status]++
  return stats
})
const shown=computed(()=>entries.value.filter(r=>filter.value==='extra'?r.id>25:filter.value==='all'||filter.value===r.status))
const variants=[
  {id:'lower',name:'峰值下降，耗时增加',peak:'76,800',verdict:'通过',note:'峰值减少 35,840 tokens。分批补读使端到端耗时增加 6 秒。'},
  {id:'last',name:'仅末次占用下降',peak:'112,640',verdict:'未通过',note:'末次占用下降，但整理前的最高读数与之前相同。'},
  {id:'missing',name:'缺少中间读数',peak:'待核实',verdict:'待核实',note:'中间有一次模型调用未上报，无法证明任务峰值降低。'}
]
const comparison=computed(()=>variants.find(v=>v.id===sample.value)??variants[0])
const metrics=computed(()=>[
  ['末次占用','105,000','62,720'],
  ['端到端耗时','46 秒','52 秒'],
  ['非缓存输入','158,400',sample.value==='missing'?'未知':'103,200'],
  ['缓存读取','230,400',sample.value==='missing'?'未知':'188,800'],
  ['缓存写入','0',sample.value==='missing'?'未知':'0'],
  ['摘要调用','0 次','0 次']
])
</script>

<template>
  <WorkbenchFrame scene="inventory" :host="host" title="分析当前未完成的 Spec 状态" :status="preview"
    :active="!finished&&!paused" @trace="onPanel=true" @reset="$emit('reset')" @stop="toggle"
    @preview="preview='已预览输入，未发送。'">
    <div class="message-list inventory" tabindex="0">
      <div class="chat-scroll inventory-flow">
        <div class="bubble">分析当前未完成的 Spec。</div>
        <div class="bot">
          <img :src="host.face" alt="">
          <div>
            <div class="byline">{{host.name}} <span>Pi · 完全访问</span><span>{{finished?'已完成':paused?'已暂停':'运行中'}}</span></div>
            <details class="process"><summary><Files/>已核对 {{count}} / 29 份 · 自动补查 {{count-25}} / 4 份 <ChevronRight/></summary>
      <ol class="steps">
        <li><Files/>列出可见范围<small>同一检出 · 29 份</small></li>
        <li><Search/>检索状态记录<small>首轮返回 25 份</small></li>
        <li><FileText/>按目录自动补查<small>已核对 {{count-25}} / 4 份</small></li>
        <li><CircleCheck v-if="finished"/><CircleHelp v-else/>{{finished?'汇总状态与缺口':paused?'演练已暂停':'正在核对'}}<small>{{finished?'保留 1 份证据缺口':'保留已有核对进度'}}</small></li>
      </ol>
            </details>
            <p v-if="finished">29 份均已核对。7 份有未完成项，21 份有当前稿确认记录。另有 1 份仅找到旧版批准，暂不能判定。</p>
            <p v-else>首轮检索只返回 25 份。{{paused?'已暂停演练，保留核对进度。':'正在按目录补查另外 4 份。'}}</p>
          </div>
        </div>
        <section class="coverage">
          <div class="line" role="status"><b>{{finished?'已逐份核对':paused?'演练已暂停':'正在自动补查'}}</b><b>{{count}} / 29 份</b></div>
          <div class="segments" aria-hidden="true"><i v-for="r in entries" :key="r.id" :class="{used:r.status!=='waiting',gap:r.status==='gap'}"/></div>
          <div class="line counts"><span>已判定 {{totals.done+totals.todo}}</span><span>依据不足 {{totals.gap}}</span><span>尚未核对 {{totals.waiting}}</span></div>
        </section>
        <div class="line">
          <h2>核对明细</h2>
          <Select v-model="filter">
            <SelectTrigger aria-label="筛选核对明细" size="sm"><SelectValue/></SelectTrigger>
            <SelectContent position="popper" align="end">
              <SelectItem v-for="(label,id) in filterNames" :key="id" :value="id">{{label}}</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div class="entries">
          <Button v-for="r in shown" :key="r.id" variant="ghost" class="anchor entry" :disabled="r.status==='waiting'" @click="openSource(r.id,$event)">
            <span>{{r.id}}</span><div><strong>{{r.name}}</strong><small>{{r.note}}</small></div>
            <span :class="r.status">{{states[r.status]}}</span><ChevronRight v-if="r.status!=='waiting'"/>
          </Button>
          <p v-if="!shown.length" class="fine">当前筛选没有条目。</p>
        </div>
        <p class="fine">本次仅核对文件记录，未查询工作台签收状态。按需补读的片段不代表通读全文。</p>
      <footer class="round-actions">
        <Button variant="ghost" size="sm" @click="onPanel=true"><Activity/>查看追踪</Button>
        <Button variant="outline" size="sm" @click="restart"><RotateCcw/>重播补查</Button>
        <Button v-if="!finished" variant="outline" size="sm" @click="toggle"><Play v-if="paused"/><Pause v-else/>{{paused?'继续演练':'暂停演练'}}</Button>
      </footer>
      </div>
    </div>
  </WorkbenchFrame>
  <Dialog v-model:open="onPanel">
    <DialogContent class="detail trace-dialog inventory">
      <DialogTitle><Activity :size="17"/>执行追踪 · 验收对照</DialogTitle>
      <DialogDescription>Pi · 相同的 29 份材料和权限 · 窗口 128,000 tokens · 模拟数据</DialogDescription>
      <div class="trace-metrics">
        <div>上下文窗口<b>{{finished?'49%':'未知'}}</b>{{host.detail}}</div>
        <div>优化后任务峰值<b>{{finished?comparison.peak:'待完成'}}</b>含整理前的读数</div>
        <div>优化后耗时<b>{{finished?'52 秒':'待完成'}}</b>含分批补读</div>
      </div>
      <div class="panel-content">
        <Select v-model="sample">
          <SelectTrigger aria-label="选择对照样例" size="sm"><SelectValue/></SelectTrigger>
          <SelectContent position="popper" align="end">
            <SelectItem v-for="v in variants" :key="v.id" :value="v.id">{{v.name}}</SelectItem>
          </SelectContent>
        </Select>
        <div class="peak">
          <div class="line"><b>任务峰值</b><small>tokens</small></div>
          <div class="bar"><span>优化前</span><i class="before"></i><b>112,640</b></div>
          <div class="bar"><span>优化后</span><i :class="sample"></i><b>{{comparison.peak}}</b></div>
        </div>
        <table>
          <thead><tr><th>指标</th><th>优化前</th><th>优化后</th></tr></thead>
          <tbody><tr v-for="m in metrics" :key="m[0]"><th>{{m[0]}}</th><td>{{m[1]}}</td><td>{{m[2]}}</td></tr></tbody>
        </table>
        <div class="verdict" :class="finished?sample:'waiting'" role="status">
          <b><Check v-if="finished&&sample==='lower'" :size="15"/>{{finished?comparison.verdict:'等待盘点完成'}}</b>
          <p>{{finished?comparison.note:'全部条目核对后再判断效率。'}}</p>
          <small v-if="finished">样本结论一致，无越权、无重复执行。{{sample!=='lower'?'耗时增加 6 秒，来自分批补读。':''}}</small>
        </div>
        <p class="fine">除耗时和次数外均按 tokens 计。两组摘要模型用量与耗时均为零，费用未上报。仅演示验收口径。</p>
      </div>
    </DialogContent>
  </Dialog>
    <Dialog :open="selectedRow!==undefined" @update:open="open=>{if(!open)closeSource()}">
      <DialogContent v-if="selectedRow" class="detail">
        <DialogTitle>{{selectedRow.name}} · {{states[selectedRow.status]}}</DialogTitle>
        <DialogDescription>示例工程 · 同一检出 · 第 {{selectedRow.version}} 版</DialogDescription>
        <blockquote>{{selectedRow.note}}</blockquote>
        <p>依据来自《{{selectedRow.name}}》的{{selectedRow.id===26?'文首状态':selectedRow.id===29?'修订说明及确认表':'文末确认表'}}。{{selectedRow.id>25?'首次检索未返回，已按目录补查。':'首次检索已定位该条目。'}}</p>
        <p v-if="selectedRow.status==='gap'">需要核对第 2 版整稿确认记录。第 1 版的批准只覆盖当时内容，不能据此将第 2 版计为已确认。</p>
        <p v-else-if="selectedRow.status==='todo'">下一步可核对未决项并补齐依据。本次盘点未更改文稿或提交确认。</p>
        <p v-else>仅表示当前文件有确认记录。工作台的实际进度仍以有权查询的记录为准。</p>
      </DialogContent>
    </Dialog>
</template>

<style scoped>
.inventory{font-variant-numeric:tabular-nums}
.steps{margin:8px 10px;font-size:13px}
.steps li{display:grid;grid-template-columns:24px 1fr;row-gap:3px;align-items:center;position:relative;padding-bottom:22px}
.steps li:not(:last-child):before{content:"";position:absolute;top:23px;bottom:4px;left:7px;border-left:1px solid #bfcbdc}
.steps svg{width:16px;height:16px;color:var(--blue)}
.steps small{grid-column:2}
.chat-scroll{gap:14px}
.meter{padding:4px 9px}
.coverage{padding:12px 14px}
.counts{color:var(--dim);font-size:12px;flex-wrap:wrap}
.entries{margin-top:-8px}
.entries .entry{display:grid;grid-template-columns:26px 1fr auto 14px;border-radius:0;border-bottom:1px solid #e6ebf2;align-items:center;padding-inline:3px!important}
.entries .entry:hover{background:#f0f5fe}
.entry span:first-child{background:#edf2fa}
.entry small{font-size:12px;line-height:1.45}
.entry svg{color:var(--dim);width:14px}
.entry .done{color:#067462}
.entry .gap{color:#875105}
.entry .todo{color:#3157be}
.entry span:nth-child(3){background:transparent}
.panel-content{display:flex;flex-direction:column;gap:14px}
.panel-content>*{flex-shrink:0}
[data-slot=select-trigger]{font-size:13px;background:white;border-color:#ccd6e5;height:31px}
.panel-content [data-slot=select-trigger]{width:100%}
.peak{display:grid;gap:9px}
.bar{display:grid;grid-template-columns:46px 1fr 64px;gap:10px;align-items:center;font-size:13px}
.bar b{text-align:right}
.bar i{display:block;height:10px;background:#a7b6cf;border-radius:3px;width:88%}
.bar i.lower{background:#3666cf;width:60%}
.bar i.last{background:#bd843e}
.bar i.missing{height:1px;border-top:1px dashed #a8b2c6;background:transparent;width:100%}
.chat-scroll [data-slot=select-trigger]{width:142px;flex:none}
table{width:100%;min-width:0;table-layout:fixed;font-size:13px;text-align:right}
thead th:first-child{width:38%}
th:not(:first-child),td{text-align:right}
th,td{padding:6px 5px;border-bottom:1px solid #e5eaf3}
th:first-child{text-align:left}
th{color:var(--dim);font-weight:500}
thead{background:#f4f7fc}
.verdict{background:#fff6e6;color:#7c4715;border-radius:10px;padding:10px 12px;font-size:13px}
.verdict b{display:flex;align-items:center;gap:5px;font-size:14px}
.verdict.lower{background:#eaf7f2;color:#106654}
.verdict.waiting{background:#f3f6fa;color:var(--dim)}
.verdict p{margin:4px 0}
@media(max-width:510px){
  .entry small{font-size:11px}
  .bar{gap:6px}
  .chat-scroll [data-slot=select-trigger]{width:116px}
  th,td{padding-inline:3px}
  .entries .entry{grid-template-columns:22px minmax(0,1fr) auto 14px;gap:5px}
  .actions{padding:10px 8px;gap:5px;flex-wrap:wrap}
  .actions button{font-size:12px;padding-inline:7px}
}
</style>
