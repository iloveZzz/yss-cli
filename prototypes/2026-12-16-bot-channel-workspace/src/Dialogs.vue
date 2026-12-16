<script setup lang="ts">
import {useOverlayFocus} from './useOverlayFocus'
import {ref,watch,computed,nextTick} from 'vue'
import {Dialog,DialogContent,DialogHeader,DialogTitle,DialogDescription} from './components/ui/dialog'
import {Button} from './components/ui/button'
import {Checkbox} from './components/ui/checkbox'
import {Input} from './components/ui/input'
import {Textarea} from './components/ui/textarea'
import {Label} from './components/ui/label'
import {Check, Plus, ChevronRight, CircleAlert, FileText} from '@lucide/vue'
import {nav,names,launch,current as c,modal,users,ui,state as s,phase,selected,memberState,transition,create,switchTo,samples,index,modes,inspect,toast,showPanel,route} from './model'
import Face from './Face.vue'
import Proof from './Proof.vue'
import {files,workPhase,moveDraft,draftBody,focusPanel} from './model'
const backendRequest=computed(()=>phase.value==='askBack')
const backendWrite=computed(()=>workPhase.value==='running')
const requestName=computed(()=>backendRequest.value?'后端':'前端')
function grant(){
 c.value.denied=false
 transition('running',backendRequest.value?'模拟后端获准执行，前端已写回':'前端已获授权，模拟完成前端写回')
}
const titles:Record<string,string>={
 receipt:'分工与回执',
 folder:'新建文件夹',renameFolder:'重命名文件夹',move:'移动到文件夹',channel:'五人协作验收 · 频道消息',edit:'编辑显示标题',goal:'需求原文',signoff:'核对并签收',return:'退回复验',blocked:'重新核对来源',verify:'重新核对来源',approval:'核对修改授权',activity:'执行进度',stop:'停止本事项写入',stopped:'核对恢复范围',take:'人工接管与交还',manage:'事项管理',overview:'协作总览',switch:'切换协作事项',target:'消息归属',new:'新建事项',bring:'带入草稿另建事项',answer:'默认答复助手',lead:'新事项协调员',mention:'点名成员',roster:'频道成员与设置',member:'成员详情',scope:'本轮权限',runtime:'运行设置',tasks:'工程任务',request:'交付要求',material:'演示材料',memory:'提炼记忆与事实',search:'工作台搜索',context:'上下文恢复范围',alerts:'系统提醒',help:'原型体验',confirmMove:'另存为目标事项草稿'
}
const title=ref(''),text=ref(''),people=ref<number[]>([]),checked=ref(false),fail=ref(false),destination=ref(0)
// Keep the same surface and heading position throughout a multi-step dialog.
const m=ref(''),entry=ref('')
const body=ref<HTMLElement>()
const restoreFocus=useOverlayFocus(()=>!!modal.value)
let panelDestination=''
function goToPanel(page:string){
 panelDestination=page
 finish()
 showPanel(page)
}
function afterClose(event:Event){
 const destination=panelDestination
 panelDestination=''
 if(!destination)return restoreFocus(event)
 event.preventDefault()
 nextTick(()=>focusPanel(destination))
}
watch(modal,(k,previous)=>{
 if(!k)return
 panelDestination=''
 if(!previous)entry.value=k
 m.value=k
 if(previous)nextTick(()=>{
   if(modal.value!==k || !body.value)return
   body.value.scrollTop=0
   const box=body.value.parentElement
   const target=body.value.querySelector<HTMLElement>('input,textarea')
     ?? box?.querySelector<HTMLElement>('[data-slot=dialog-title]')
   target?.focus({preventScroll:true})
 })
 title.value=k==='renameFolder'?nav.folders[nav.folder]:k==='edit'?c.value.title:''
 text.value=k==='request'?ui.request:k==='bring'?draftBody():''
 people.value=k==='mention'?[...c.value.to]:[k==='answer'?ui.answer:ui.lead]
 checked.value=false;fail.value=false
})
const suggestion=computed(()=>{
  const goal=text.value.trim()
  if(!goal)return ''
  if(goal.includes('空列表')&&goal.includes('前后端'))return '空列表前后端验收'
  return Array.from(goal.replace(/^请先?|[。，！；].*$/gu,'')).slice(0,16).join('') || '协作事项'
})
function finish(note=''){modal.value='';if(note)toast(note)}
function choose(i:number){
 if(m.value==='roster')return inspect(i)
 if(m.value==='mention')people.value=people.value.includes(i)?people.value.filter(n=>n!==i):[...people.value,i]
 else people.value=[i]
}
function apply(){
 if(m.value==='mention')c.value.to=[...people.value]
 else if(m.value==='answer')ui.answer=people.value[0]
 else ui.lead=people.value[0]
 finish('已更新，当前事项主持不变')
}
function move(i:number){
 if(m.value==='target'&&i!==index.value){
   destination.value=i;modal.value='confirmMove';return
 }
 switchTo(i)
}
function transfer(){
 const other=samples.value[destination.value]
 if(other.draft||other.to.length||other.mode==='done')return
 moveDraft(other)
 switchTo(destination.value)
}
const person=computed(()=>users[selected.value])
</script>
<template>
<Dialog :open="!!modal" @update:open="v=>{if(!v)finish()}">
 <DialogContent class="dialogBox" :data-entry="entry" @close-auto-focus="afterClose">
 <DialogHeader><DialogTitle tabindex="-1">{{titles[m]}}</DialogTitle>
 <DialogDescription>{{['move','folder','renameFolder'].includes(m)?'助手与频道':c.title+' · #'+c.id}} · 本地演示</DialogDescription></DialogHeader>
 <div ref="body" class="dialogBody">
 <template v-if="m==='folder'||m==='renameFolder'">
 <Label for="foldername">文件夹名称</Label><Input id="foldername" v-model="title" maxlength="40"/>
  <p class="red validation" aria-live="polite">{{nav.folders.includes(title.trim())&&(m==='folder'||title.trim()!==nav.folders[nav.folder])?'请换一个名称':''}}</p>
 <Button :disabled="!title.trim()||nav.folders.includes(title.trim())" @click="m==='folder'?nav.folders.push(title.trim()):nav.folders[nav.folder]=title.trim();ui.query='';nav.onlyUnread=false;finish('文件夹已更新')">保存文件夹</Button>
 </template>
 <template v-else-if="m==='move'"><p>{{names[selected]}} · 仅改变目录位置，保留会话和常用入口。</p>
 <Button v-for="(f,i) in nav.folders" :key="i" variant="outline" :disabled="nav.group[selected]===i" @click="nav.group[selected]=i;nav.collapsed=nav.collapsed.filter(v=>v!==i);finish('已移动到'+f)">{{f}}<Check v-if="nav.group[selected]===i"/></Button></template>
 <template v-else-if="m==='edit'||m==='new'||m==='bring'">
  <Label for="title">显示标题</Label><Input id="title" v-model="title" maxlength="32" placeholder="输入简短、易区分的名称"/>
  <template v-if="m!=='edit'"><Label for="goal">完整需求</Label><Textarea id="goal" v-model="text" placeholder="补充目标与范围"/>
  <div class="suggestion"><Button v-if="suggestion" variant="link" @click="title=suggestion"><span class="cut">采用建议标题「{{suggestion}}」</span></Button></div>
  <p>新事项由{{users[ui.lead].name}}主持，不继承授权。{{m==='bring'?'保留草稿和点名，移除原引用。':''}}</p></template>
  <p v-else>仅改变标题，原始需求、验收依据与审批记录保持不变。</p>
 </template>
 <template v-else-if="m==='channel'"><p>本频道有 {{samples.length}} 个事项。选择消息可返回对应事项。</p>
 <Button v-for="(v,i) in samples" :key="v.id" variant="outline" class="option" @click="switchTo(i)"><span class="cut">{{v.title}}</span><small>#{{v.id}}</small><ChevronRight class="push"/></Button>
 <p>普通问答由{{users[ui.answer].name}}答复。</p></template>
 <template v-else-if="m==='goal'"><p>{{c.goal}}</p><Button variant="outline" @click="modal='edit'">编辑显示标题</Button></template>
 <template v-else-if="m==='signoff'">
  <p>签收只针对本次事项，未覆盖范围不会自动标为通过。</p><Proof/>
  <div class="row"><Checkbox id="stale" v-model="checked"/><Label for="stale">模拟确认时后端凭据失效</Label></div>
 </template>
 <template v-else-if="m==='return'"><Label for="reason">复验原因</Label><Textarea id="reason" v-model="text" placeholder="说明还需核对的内容"/>
 <p>保留两端写回，仅退回目标范围与空列表结果两项。</p>
 </template>
 <template v-else-if="m==='blocked'||m==='verify'">
  <Proof/><p role="alert" class="red validation proofError">{{fail?'仍无法读取后端凭据，已保留写回，未重复派发。':''}}</p>
 </template>
 <template v-else-if="m==='approval'">
  <div class="row"><Face :i="backendRequest?3:2"/>{{users[backendRequest?3:2].name}}</div>
  <code>{{backendRequest?'pd-backend / result.txt':'pd-frontend / empty.txt'}}</code>
  <p>仅允许在受管工作树修改这一个文件，写入 {{backendRequest?'total=0':'[]'}} 并保留末尾换行。{{backendRequest?'前端':'后端'}}许可独立生效。</p>
 </template>
 <template v-else-if="m==='receipt'">
  <div class="row"><Face :i="selected"/><strong>{{person.name}}</strong><small class="push">{{memberState(selected)}}</small></div>
  <code>{{person.project}}{{selected===2||selected===3?' / '+files[selected-2][1]:''}}</code>
  <p v-if="selected===1">已确认空列表规则。前端显示空数组，后端返回总数零。两端均依赖本规则。</p>
  <template v-else-if="selected===4">
   <p>依赖前端与后端的有效结果。{{phase==='blocked'?'后端凭据不可读，请先核对来源。':phase==='testing'?'独立复验已启动，等待实测结果。':s.count===3?'独立复验通过，签收另行判断。':phase==='recheck'?'等待独立复验。':'尚未接手，没有复验回执。'}}</p>
   <Button variant="outline" @click="goToPanel('proof')">查看验收依据</Button>
  </template>
  <template v-else>
   <p>依赖已确认的需求规格。{{s.written>=selected-1?'文件已写回。':memberState(selected)==='只读定位'?'仅定位目标，尚未申请修改。':'尚未写回。'}}</p>
   <p v-if="selected===3&&phase==='blocked'" class="red">后端凭据不可读，保留写回结果。</p>
   <p v-else-if="selected===3&&phase==='reviewing'">已收到后端回执，主持尚未核实。测试仍在等待。</p>
   <p v-else-if="s.written>=selected-1">写回内容 <code>{{files[selected-2][2]}}</code> · 凭据 <code>{{files[selected-2][4]}}</code></p>
   <p v-else-if="phase==='stopped' && selected===3 && workPhase==='askBack'">当前事项已临时停写。恢复原范围后可核对后端申请，未授予后端写入许可。</p>
   <p v-else>该分工还没有可核对的写回回执。</p>
   <Button v-if="selected===3&&phase==='blocked'" variant="outline" @click="modal='blocked'">重新核对来源</Button>
  </template>
  <Button variant="link" @click="inspect(selected)">查看成员资料</Button>
 </template>
 <template v-else-if="m==='activity'">
  <p v-for="i in [1,2,3,4]" :key="i" class="row"><Face :i="i"/>{{users[i].name}}<b class="push">{{memberState(i)}}</b></p>
  <p>以下按钮模拟外部回报。只改变示例状态，不启动实际任务。</p>
  <Button v-if="phase==='handoff'" @click="transition('askBack','后端已定位，等待授权')">模拟后端申请写入</Button>
  <Button v-else-if="phase==='running'" @click="transition('blocked','后端已写回，凭据暂不可读')">模拟后端写回但缺证</Button>
  <Button v-else-if="phase==='recheck'" @click="transition('testing','测试已接手，保留原写回')">模拟测试接手</Button>
  <Button v-else-if="phase==='testing'" @click="transition('signoff','独立复验通过，等待人工签收')">模拟独立复验通过</Button>
 </template>
 <template v-else-if="m==='stop'||m==='stopped'">
  <p>{{m==='stop'?'仅停止以下已授权写入，演示将模拟核实退出。':'仅恢复以下文件的原批准范围。'}}</p>
  <code>{{backendWrite?'pd-backend / result.txt':'pd-frontend / empty.txt'}}</code>
  <p>{{backendWrite?'保留前端写回，不重复执行。':'后端仍无写入许可，原申请和只读工作不变。'}}</p>
  <Button @click="m==='stop'?transition('stopped','模拟已核对停写'):transition(workPhase,'已恢复原范围')">{{m==='stop'?'确认停写':'确认恢复'}}</Button>
 </template>
 <template v-else-if="m==='take'"><p>接管后不自动新增派工，已有回执保留。交还主持不会扩大授权。</p>
 <Button @click="c.taken=!c.taken;finish(c.taken?'已接管':'已交还主持')">{{c.taken?'确认交还主持':'确认接管'}}</Button></template>
 <template v-else-if="m==='manage'"><Button variant="outline" @click="modal='goal'">查看需求原文</Button><Button variant="outline" @click="modal='edit'">编辑显示标题</Button><Button v-if="phase!=='done'&&!c.custom" variant="outline" @click="modal='take'">{{c.taken?'交还主持':'接管'}}</Button><p>签收方式 · 人工签收</p></template>
 <template v-else-if="['switch','overview','target','search'].includes(m)">
  <Input v-if="m==='search'" aria-label="搜索" v-model="text" placeholder="搜索事项或成员"/>
  <p v-if="m==='switch'">切换查看时，各事项草稿分别保留。</p>
  <template v-for="(v,i) in samples" :key="v.id">
   <Button v-if="(v.title+v.id).includes(text)" variant="outline" class="option" @click="move(i)"><Check v-if="index===i"/><span class="cut">{{v.title}}</span><small>#{{v.id}}</small><small class="push">{{v.custom?'待确认':modes[v.mode].label}}</small></Button>
  </template>
  <template v-if="m==='search'"><template v-for="(u,i) in users" :key="i"><Button variant="ghost" v-if="u.name.includes(text)" @click="inspect(i)"><Face :i="i"/>{{u.name}}</Button></template><p v-if="!users.some(u=>u.name.includes(text))&&!samples.some(v=>(v.title+v.id).includes(text))">没有匹配结果</p></template>
 </template>
 <template v-else-if="m==='confirmMove'"><p>改为「{{samples[destination].title}}」 · #{{samples[destination].id}}，保留正文和点名，移除原引用。不会自动发送。</p>
  <p v-if="samples[destination].draft||samples[destination].to.length||samples[destination].mode==='done'" class="red">目标已有草稿、点名或已办结，请另选事项。</p>
  </template>
 <template v-else-if="['mention','answer','lead','roster'].includes(m)">
  <p>{{m==='mention'?'单选直达，多选由事项主持分工。仅输入 @名字 不会点名。':m==='lead'?'仅影响新事项，已有主持不变。':m==='answer'?'普通问答由默认答复助手接收。':'选择成员查看职责和工程。'}}</p>
  <Button v-for="(u,i) in users" :key="i" variant="outline" class="option" :aria-pressed="m!=='roster'&&people.includes(i)" @click="choose(i)">
    <Face :i="i"/>{{u.name}}<small class="push">{{m==='roster'?(ui.answer===i?'答复 ':'')+(ui.lead===i?'协调':''):u.project}}</small>
    <ChevronRight v-if="m==='roster'"/><Check v-else-if="people.includes(i)"/>
  </Button>
 </template>
 <template v-else-if="m==='member'">
  <div class="row"><Face :i="selected" :size="44"/><strong>{{person.name}}</strong><small class="push">{{memberState(selected)}}</small></div>
  <dl class="memberInfo">
   <dt>职责</dt><dd>{{person.role}}</dd>
   <dt>工程</dt><dd>{{person.project}}</dd>
   <dt>权限</dt><dd>{{[2,3].includes(selected)?'修改需单独授权':'只读'}}</dd>
  </dl>
  <p v-if="selected>1">依赖 · {{selected===4?'前端开发、Java 后端':'需求规格'}}</p>
 </template>
 <template v-else-if="m==='tasks'"><p>主工程 pd-spec · {{c.custom?'未派发':s.info}}</p><Proof v-if="!c.custom"/></template>
 <template v-else-if="m==='material'"><p>仅使用本地合成示例。选择材料插入草稿引用。</p><Button v-for="f in ['README.md','REPOSITORIES.md']" variant="outline" @click="c.draft+='['+f+'] ';finish()"><FileText/>{{f}}</Button></template>
 <template v-else-if="m==='runtime'"><p>OpenCode · ACP · 模拟模型选择</p><Button v-for="v in ['Magpie','模型默认']" variant="outline" @click="ui.model=v;finish()">{{v}}<Check v-if="v===ui.model"/></Button><p>本地演示未连接模型或服务。</p></template>
 <template v-else-if="m==='request'"><Textarea aria-label="交付要求" v-model="text" placeholder="例如，附上每项核对依据"/><Button @click="ui.request=text;finish('本地演示已更新交付要求')">保存要求</Button></template>
 <template v-else-if="m==='memory'"><p>候选事实 · 当前事项归属 pd-spec。仅插入草稿，不写入记忆。</p><Button @click="c.draft+='本事项归属 pd-spec。';finish()">插入草稿</Button></template>
 <template v-else-if="m==='scope'"><p>pd-spec · 仅工作区</p><p>本轮仅可访问获准的工作区。前后端修改需分别核对执行人、工程与文件范围。</p></template>
 <template v-else-if="m==='context'"><p>本地示例没有实时用量。仅从获准记录恢复，历史原图不会重发。文件权限见本轮消息头。</p></template>
 <template v-else-if="m==='alerts'"><p>{{c.custom?'待确认范围':s.info}}</p><Button @click="goToPanel('progress')">查看事项</Button></template>
 <template v-else-if="m==='help'"><p>使用顶部场景切换模拟状态。切换和重置将清空本次演示修改，不影响真实工程、消息或权限。</p><p>从「待授权」开始，允许前端修改，查看进度并模拟后端缺证。恢复来源后模拟复验，再核对签收。</p></template>
 </div>
 <template v-if="['edit','new','bring'].includes(m)"><div class="row end"><Button variant="outline" @click="finish()">取消</Button>
  <Button v-if="m==='edit'" :disabled="!title.trim()" @click="c.title=title.trim();finish('显示标题已更新')">保存标题</Button>
  <Button v-else :disabled="!title.trim()||!text.trim()" @click="create(title.trim(),text.trim(),m==='bring')">建立演示事项</Button></div></template>
 <template v-else-if="m==='signoff'"><div class="row end"><Button variant="outline" @click="finish()">取消</Button><Button @click="checked?transition('blocked','凭据失效，未签收'):transition('done','已人工签收，未触发发布')">确认签收</Button></div></template>
 <template v-else-if="m==='return'"><Button :disabled="!text.trim()" @click="transition('recheck','退回复验 · '+text.trim())">确认退回</Button></template>
 <template v-else-if="m==='blocked'||m==='verify'"><div class="row end"><Button variant="outline" @click="fail=true;if(phase==='signoff')transition('blocked','凭据不可读，暂停签收')">模拟仍不可读</Button>
  <Button @click="phase==='blocked'?transition('recheck','来源已恢复，等待独立复验'):finish('来源核对一致，尚未签收')">{{phase==='blocked'?'模拟来源恢复':'核对一致'}}</Button></div></template>
 <template v-else-if="m==='approval'"><div class="row end"><Button variant="outline" @click="c.denied=true;finish(requestName+'未获许可')">暂不授权</Button>
  <Button @click="grant">允许本次修改</Button></div></template>
 <template v-else-if="m==='confirmMove'"><div class="row end"><Button variant="outline" @click="modal='target'">返回选择</Button><Button :disabled="!!samples[destination].draft||!!samples[destination].to.length||samples[destination].mode==='done'" @click="transfer">确认变更归属</Button></div></template>
 <template v-else-if="['switch','overview','target','search'].includes(m)"><Button @click="modal=m==='target'?'bring':'new'"><Plus/>{{m==='target'?'带入草稿另建事项':'新建事项'}}</Button></template>
 <template v-else-if="m==='roster'"><div class="row end"><Button variant="outline" @click="modal='answer'">默认答复</Button><Button variant="outline" @click="modal='lead'">新事项协调</Button></div></template>
 <template v-else-if="['mention','answer','lead'].includes(m)"><div class="row end"><Button v-if="entry==='roster'" variant="outline" @click="modal='roster'">返回成员</Button><Button v-if="m==='mention'" variant="ghost" @click="people=[]">清除点名</Button><Button @click="apply">确认选择</Button></div></template>
 <template v-else-if="m==='member'"><div class="row end"><Button v-if="entry==='roster'" variant="outline" @click="modal='roster'">返回成员</Button><Button v-if="phase!=='done'" @click="c.to=[selected];nav.active=5;nav.onlyUnread=false;ui.nav=false;ui.drawer=false;finish('已点名，尚未发送')">点名此成员</Button></div></template>
 </DialogContent>
</Dialog>
</template>
