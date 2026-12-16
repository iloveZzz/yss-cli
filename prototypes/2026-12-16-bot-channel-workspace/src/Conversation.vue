<script setup lang="ts">
import {ref, nextTick, watch,computed} from 'vue'
import {Table,TableBody,TableRow,TableCell,TableHeader,TableHead} from './components/ui/table'
import {Button} from './components/ui/button'
import {Textarea} from './components/ui/textarea'
import {Popover,PopoverContent,PopoverTrigger} from './components/ui/popover'
import {Hash, Star, Network, Layers, ChevronDown, Plus, Ellipsis, PanelRight, CircleCheck, ShieldCheck, AtSign, SlidersHorizontal, ListChecks, Sparkles, ArrowUp, CornerUpLeft, History, Copy, FileCheck2, ChevronRight, Shield, Paperclip, Files, FileText, Clock3, MessagesSquare} from '@lucide/vue'
import {display,users,current as c,index,modal,ui,pinned,showPanel,files,toast,route,state as s,phase,handoff,focusStep,locateStep,memberState,draftBody} from './model'
import Face from './Face.vue'
import Tool from './Tool.vue'
import Fold from './Fold.vue'
const stream=ref<HTMLElement>()
const reply=computed(()=>{
 if(c.value.custom)return '尚未派发，补充需求后可以在当前事项继续讨论。'
 if(c.value.result==='handoff')return '规则已确认，前后端已接手。'
 return {approval:'规则已确认，前端修改还需要你的授权。',running:'前端文件已写回，后端正在处理。',blocked:'后端验证凭据暂不可读，尚不能签收。',signoff:'前后端均已写回，3 项检查全部通过。',done:'已签收本次合成样例。',recheck:'已退回复验。',stopped:'已暂停写入。',testing:'正在复验。',reviewing:'正在核对回执。',askBack:'后端等待授权。'}[c.value.result]
})
const original=ref(false)
watch(index,()=>{original.value=false;if(stream.value)stream.value.scrollTop=0})
function quoteReply(){
 const item=c.value
 const body=draftBody(item)
 item.quote='> '+reply.value+'\n'
 item.draft=item.quote+body
}
function editDraft(value:string|number){
 const item=c.value
 item.draft=String(value)
 if(!item.draft.startsWith(item.quote))item.quote=''
}
async function send(){
 const item=c.value
 if(!item.draft.trim()||phase.value==='done')return
 item.sent.push({body:item.draft,to:route.value});item.draft=item.quote='';item.to=[]
 await nextTick()
 if(stream.value)stream.value.scrollTop=stream.value.scrollHeight
}
function key(e:KeyboardEvent){
 if(e.key==='Enter'&&!e.isComposing&&!e.shiftKey){e.preventDefault();send()}
}
const response=ref<HTMLElement>()
async function copy(){
 try{await navigator.clipboard.writeText(response.value?.innerText||'');toast('已复制完整回复')}
 catch{const range=document.createRange();range.selectNodeContents(response.value!);getSelection()?.removeAllRanges();getSelection()?.addRange(range);toast('已选中回复，请按 ⌘C 复制')}
}
</script>
<template>
<main>
 <header class="bar row">
 <Button variant="ghost" class="channel" @click="modal='channel'" title="返回频道消息"><Hash/>五人协作验收</Button>
 <Button variant="ghost" class="project" @click="modal='tasks'">pd-spec</Button>
 <Button variant="ghost" class="cluster" aria-label="5 位成员" title="5 位成员" @click="modal='roster'"><Face v-for="i in [0,1,3]" :key="i" :i="i" :size="21"/><small>+2</small></Button>
 <div class="roles row">
 <Button variant="ghost" aria-label="调整默认答复助手" :title="'默认答复 · '+users[ui.answer].name" @click="modal='answer'"><Star class="amber"/><Face :i="ui.answer" :size="20"/></Button>
 <Button variant="ghost" aria-label="调整新事项协调员" :title="'新事项协调 · '+users[ui.lead].name" @click="modal='lead'"><Network class="blue"/><Face :i="ui.lead" :size="20"/></Button>
 </div>
 <Button variant="ghost" class="push switch" aria-label="切换协作事项" :title="c.title" @click="modal='switch'"><Layers/><span class="cut">{{display(c)}}</span><ChevronDown/></Button>
 <Tool v-if="!pinned" data-open-panel label="打开进度" @click="showPanel()"><PanelRight/></Tool>
 <Tool label="新建协作事项" @click="modal='new'"><Plus/></Tool>
 <Tool label="频道设置" @click="modal='roster'"><Ellipsis/></Tool>
 </header>
 <div class="stream" ref="stream" aria-label="频道消息">
 <div class="column">
 <div class="divider"><Button variant="ghost" @click="original=!original"><History/>{{original?'收起历史消息':'查看历史消息'}}<ChevronDown/></Button></div>
 <div v-if="original" class="previous"><p>{{c.goal}}</p><p v-if="!c.custom">需求规格 · 空列表时两端各保留一行，末尾使用 LF。规则已确认。</p></div>
 <template v-if="!c.custom">
 <div class="question">{{c.result==='signoff'?'请仅核对本事项的结果和证据，给出结论或待补项，不重复派发。':c.result==='approval'?'只处理空列表样例。先确认各自的文件和修改权限。':'请核对两端的最新进展，不重复执行已经完成的任务。'}}</div>
 <div class="author row"><Face :i="0" :size="34"/><strong>频道协调员</strong><small>13:20</small><small v-if="phase!==c.result" class="historyTag">当轮记录</small><span class="tiny row"><ShieldCheck/>仅工作区</span></div>
 <article>
 <Fold title="工具调用" :value="c.result==='signoff'?'3 项已完成':'2 项已完成'"><template #icon><CircleCheck class="green"/></template>
   <p>读取事项与工程范围</p><p>核对执行回执</p><p v-if="c.result==='signoff'">核对两侧写回凭据</p>
 </Fold>
 <div ref="response" class="response">
 <h1>{{reply}}</h1>
 <template v-if="c.result==='signoff'">
 <p>测试验收助手已独立复验。两份文件都只有一行，末尾保留换行符。当前没有待补证据，是否签收由你决定。</p>
 <h3>写回结果</h3>
 <div class="tableWrap"><Table><TableHeader><TableRow><TableHead>工程</TableHead><TableHead>文件</TableHead><TableHead>写回内容</TableHead><TableHead>验证</TableHead></TableRow></TableHeader>
 <TableBody><TableRow v-for="(f,i) in files" :key="i"><TableCell>{{users[i+2].project}}</TableCell><TableCell><FileText/>{{f[1]}}</TableCell><TableCell><code>{{f[2]}}\n</code></TableCell><TableCell class="green"><CircleCheck/>通过</TableCell></TableRow></TableBody></Table></div>
 <h3>核对依据</h3>
 <p>已读取 <code>pd-spec</code> 中的 README.md 和 REPOSITORIES.md，核对示例内容、修改范围与空列表结果。两端的验证凭据分别为 <code>ee6e36fa</code> 和 <code>c51ec43a</code>。</p>
 <p class="boundary"><strong>未覆盖范围</strong>　仅验证合成样例的文件内容，未运行真实服务、浏览器或运行时测试。文件已写回，未暂存、未提交。</p>
 </template>
 <template v-else-if="c.result==='handoff'"><p>前端已获准修改 <code>empty.txt</code>，后端先只读定位 <code>result.txt</code>。我会分别核对两份回执，等测试接手后再汇报复验结果。</p></template>
 <template v-else-if="c.result==='approval'"><p>Spec 已确认空列表的业务规则。前端与后端分别定位了目标文件，后端已单独获得许可。</p><h3>本次申请</h3><p>前端开发助手只需要修改 <code>pd-frontend / empty.txt</code>，写入 <code>[]\n</code>。其他文件不在申请范围内。</p></template>
 <template v-else-if="c.result==='running'"><p>前端已完成 <code>empty.txt</code>，内容为 <code>[]\n</code>。后端正在受管工作树修改 <code>result.txt</code>。</p><p>等待后端写回后，测试验收助手再核对两端的实际结果。</p></template>
 <template v-else><p>两端均已写回。本工程示例内容已核对，另外两项检查仍缺后端证据。请恢复凭据读取后再安排独立复验。</p><p class="boundary">当前证据不足，无法据此判断后端实现是否有缺陷。已写回的工作无需重做。</p></template>
 </div>
 <div class="messageActions row">
 <Tool label="复制完整回复" @click="copy"><Copy/></Tool>
 <Button variant="ghost" @click="showPanel('log')"><History/>追踪</Button>
 <Button variant="ghost" @click="quoteReply"><CornerUpLeft/>引用结论</Button>
 <Button variant="ghost" @click="showPanel('proof')"><FileCheck2/>查看证据</Button>
 </div>
 </article>
 <section class="crew" v-if="handoff" aria-label="定位本事项成员的分工">
  <div class="row"><strong>本事项成员</strong><small class="push">点击定位分工</small></div>
  <div class="crewGrid"><Button v-for="i in [1,2,3,4]" :key="i" variant="ghost" :aria-pressed="focusStep===i" @click="locateStep(i)">
   <Face :i="i" :size="30"/><span>{{users[i].short}}<small>{{memberState(i)}}</small></span>
  </Button></div>
 </section>
 </template>
 <div v-else class="previous">{{c.goal}}</div>
 <div v-for="(msg,i) in c.sent" :key="i" class="question">{{msg.body}}<small>{{msg.to}} · 仅在本地演示</small></div>
 </div></div>
 <footer class="column">
  <Button variant="ghost" class="compactState" v-if="!pinned" @click="showPanel()"><component :is="c.custom?Clock3:s.icon" :class="s.tone"/>{{c.custom?'待确认':s.label}} <span v-if="!c.custom">· 检查通过 {{s.count}}/3</span><span class="push">查看进度</span><ChevronRight/></Button>
  <div class="composer" v-if="phase!=='done'">
   <div class="row routing">
    <Button variant="ghost" class="target" @click="modal='target'" aria-label="消息归属"><Layers/><span class="cut">{{display(c)}}</span><ChevronDown/></Button>
    <Button variant="ghost" class="to" @click="modal='mention'"><Face :i="c.to.length===1?c.to[0]:c.host" :size="18"/>{{route}}</Button>
    <Button variant="ghost" class="push" @click="modal='mention'"><AtSign/>点名</Button>
   </div>
   <Textarea :model-value="c.draft" @update:model-value="editDraft" @keydown="key" rows="2" placeholder="跟进当前事项…" aria-label="本轮任务"/>
   <div class="row tools">
    <Tool label="添加材料" @click="modal='material'"><Plus/></Tool>
    <Tool label="运行设置" @click="modal='runtime'"><SlidersHorizontal/></Tool>
    <Tool label="交付要求" :class="{blue:ui.request}" @click="modal='request'"><ListChecks/></Tool>
    <Tool label="提炼记忆与事实" @click="modal='memory'"><Sparkles/></Tool>
    <Button variant="ghost" class="scope" @click="modal='scope'"><ShieldCheck/><span>pd-spec · </span>仅工作区</Button>
    <Tool class="send push" label="发送演示消息" :disabled="!c.draft.trim()" @click="send"><ArrowUp/></Tool>
   </div>
  </div>
  <Button v-else variant="outline" class="compactState" @click="modal='new'">已办结 · 另建事项</Button>
  <div class="row footnote">
   <Button variant="ghost" @click="modal='runtime'"><i/>OpenCode · {{ui.model}}<ChevronDown/></Button>
   <Popover><PopoverTrigger as-child><Button variant="ghost" aria-label="上下文恢复范围" title="上下文恢复范围"><Shield/></Button></PopoverTrigger>
    <PopoverContent><strong>上下文恢复范围</strong><p>仅从获准记录恢复上下文。历史原图不会重发，执行前核对原决定，缺失时先补问。</p></PopoverContent></Popover>
   <small class="push">Enter 发送　Shift + Enter 换行</small>
  </div>
 </footer>
</main>
</template>
