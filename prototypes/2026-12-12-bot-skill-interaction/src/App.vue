<script setup lang="ts">
import {computed,ref,onScopeDispose,nextTick} from 'vue'
import {ArrowLeft,ArrowUp,Check,ChevronRight,MessagesSquare,PanelRight,RotateCcw,FileText,Layers,FlaskConical,History,TriangleAlert,LockKeyhole,Users,Send} from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { Label } from '@/components/ui/label'
import { Dialog,DialogContent,DialogTitle,DialogDescription,DialogFooter } from '@/components/ui/dialog'
import { type Answer, scenes, recommended,empty,places,needs,contacts,field,complete,summary,clauses,insights } from './logic'
import Pick from './Pick.vue'
import AgeCard from './AgeCard.vue'
import Trial from './Trial.vue'
import Analysis from './Analysis.vue'
import mint from './mint.webp'
import grape from './grape.webp'

const attempt=ref(0)
const scene=ref('solo'), mode=ref('impact'),focus=ref('all'),smallPanel=ref(false)
const live=ref<Answer>(empty()),history=ref<Answer[]>([]),editing=ref(true),failed=ref(false)
const plain=ref(''),message=ref(''),dialog=ref(''),joint=ref(false),candidate=ref(false),fixed=ref(false)
const approved=ref<string[]>([]),written=ref(''),intent=ref(''),faultUsed=ref(false)
const area=ref<HTMLElement>(),side=ref<HTMLElement>()
const route=ref('')
const rev=computed(()=>history.value.length)
const channel=computed(()=>scene.value==='channel')
const locked=computed(()=>['mobile','stale'].includes(scene.value)||failed.value)
const subject=computed(()=>channel.value?'产品协作频道':'Spec 需求与规格助手')
const current=computed(()=>history.value.at(-1))
const rows=computed(()=>insights(live.value,fixed.value&&!editing.value,focus.value))
const changed=computed(()=>Object.keys(recommended).filter(k=>live.value[k as keyof Answer] && live.value[k as keyof Answer]!==recommended[k as keyof Answer]))
const version=computed(()=>rev.value+'.'+Number(fixed.value))
const c=computed(()=>clauses(live.value))
const isText=computed(()=>scene.value==='text')
const status=computed(()=>locked.value?(failed.value?'等待重试':'只读回看'):editing.value?'待你答复':candidate.value?(fixed.value?'待评审':'有冲突'):'已答复')
const goTop=()=>nextTick(()=>{area.value?.scrollTo(0,0);area.value?.focus({preventScroll:true})})
function start(key:string){
  attempt.value+=1;scene.value=key; smallPanel.value=false;mode.value='impact';focus.value='all'
  route.value='';history.value=[];live.value=empty();editing.value=true;candidate.value=false;fixed.value=false;joint.value=false
  plain.value=message.value=dialog.value=intent.value=written.value='';faultUsed.value=failed.value=false;approved.value=[]
  if(locked.value){live.value={...recommended};history.value=[{...recommended}];editing.value=false}
  if(key==='project')live.value={...recommended}
  goTop()
}
function onHash(){start(location.hash.slice(1)||'solo')}
function changeScene(key:string){if(key===scene.value)start(key);else location.hash=key}
onHash();window.addEventListener('hashchange',onHash)
onScopeDispose(()=>window.removeEventListener('hashchange',onHash))
function view(v:string){
  mode.value=v;smallPanel.value=true
  nextTick(()=>{side.value?.scrollTo(0,0);side.value?.focus({preventScroll:true})})
}
function locate(key:string) {
  if(key==='test'&&!candidate.value&&!locked.value){view('trial');return}
  smallPanel.value=false
  nextTick(()=>{
    const q=key==='required'?6:key==='edit'?5:4
    const input=key==='edit'?'[aria-label="地址格式"]':key==='required'?'[aria-label="登录信息"]':key==='more'?'[aria-label="优先顺序"] button':'.a2 button'
    const idx=key==='edit'?1:key==='required'?2:key==='test'?3:0
    const selector=editing.value&&!locked.value?input:candidate.value?'.clause':'.receipt p'
    const node=area.value?.querySelectorAll<HTMLElement>(selector)[editing.value?0:candidate.value?idx:q-4]||area.value
    if(!node)return
    if(!node.matches('button'))node.tabIndex=-1
    node.focus({preventScroll:true});node.scrollIntoView({block:'center'})
  })
}
function pick(k:string,v:string){
  if(locked.value||!editing.value)return
  if(k==='age'&&live.value.age!==v){
    const prior=!!live.value.age
    Object.assign(live.value,{age:v,priority:'',need:'',extra:''})
    message.value=prior?'Q4 已改选。请复查 Q6 年龄相关项，地址和登录选择保留。':''
  }
  if(k==='priority')live.value.priority=v
}
function fill(submit=false){
  if(locked.value||!editing.value)return
  if(changed.value.length){dialog.value=submit?'send':'fill';return}
  live.value={...recommended};message.value='推荐已填入，可逐项调整，尚未提交。'
  if(submit)commit()
}
function decide(){
  const op=dialog.value
  dialog.value=''
  if(locked.value)return
  if(op==='write'){
    if(scene.value==='project'&&fixed.value&&!editing.value&&candidate.value)written.value=version.value
    return
  }
  if(!editing.value)return
  live.value={...recommended}
  if(op==='send')commit()
  else message.value='已用推荐替换，尚未提交。'
}
function commit(retry=false){
  if(!editing.value||(!retry&&locked.value)||!complete(live.value))return
  if(scene.value==='fail'&&!faultUsed.value){
    faultUsed.value=true;failed.value=true;message.value='本次答复未送达。内容已锁定，可用原答复重试。';return
  }
  failed.value=false
  history.value.push({...live.value});editing.value=false;candidate.value=false;fixed.value=false;approved.value=[]
  message.value='';plain.value='';goTop()
  if(intent.value){generate(intent.value==='joint',true);intent.value=''}
}
function textReply(){
  const s=plain.value.trim().replace(/[。！!]$/,'')
  if(!s||locked.value)return
  if(/^(全部采用推荐|按推荐继续|采纳推荐|全部按推荐)([，, ]*(然后)?(输出\s*spec|生成规格和原型))?$/i.test(s)){
    if(isText.value&&s.includes('生成规格和原型')){
      message.value='当前为纯文字。请先明确是否切换为含原型的演练，或只要求输出 Spec。';return
    }
    intent.value=s.includes('生成规格和原型')?'joint':/spec/i.test(s)?'doc':''
    fill(true)
  }else if(!isText.value&&/^Q4\s*手填(年龄)?[，, ]+其他按推荐$/i.test(s)){
    if(changed.value.length){message.value='已有改选，请核对当前选项，逐项保留或修改后提交。';return}
    live.value={...recommended,age:'manual',need:''};plain.value=''
    message.value='已按文字填入 Q4、地址和登录规则。请补选手填年龄是否必填，再提交本轮。'
  }else if(isText.value && s==='Q4 手填年龄，Q5 单行地址，Q6 手机号必填，年龄选填'){
    live.value={...recommended,age:'manual',place:'line',contact:'mobile',need:'no'};commit()
  }else message.value='示例无法唯一匹配这句答复，请用“全部采用推荐”或按题号选择。'
}
function revise(){
  if(!current.value||locked.value)return
  live.value={...current.value};editing.value=true;mode.value='impact';focus.value='all';smallPanel.value=false
  message.value='正在修订。提交前，原答复仍然有效。';goTop()
}
function cancelEdit(){
  if(!current.value||locked.value)return
  live.value={...current.value};editing.value=false;plain.value=message.value=intent.value='';goTop()
}
function generate(combined:boolean,byText=false){
  route.value=combined?'yss-build-spec':byText?'规格预览':'to-spec'
  candidate.value=true;joint.value=combined&&!isText.value;mode.value='impact';focus.value='all'
  message.value='';goTop()
}
function confirmPart(k:string){
  if(!editing.value&&fixed.value&&!locked.value&&!approved.value.includes(k))approved.value.push(k)
}
const panelTitle=computed(()=>mode.value==='trial'?'规则试验':mode.value==='history'?'答复版本':'影响分析')
</script>

<template>
 <main class="shell" v-if="Object.hasOwn(scenes,scene)">
  <header class="bar">
    <div class="row"><span class="brand"><MessagesSquare/> YSS Bot</span><ChevronRight/><span>用户信息管理</span></div>
    <div class="scenario"><small>本地演练</small><Pick :options="scenes" label="演练场景" :model-value="scene" @update:model-value="changeScene"/>
      <Button variant="ghost" size="sm" aria-label="重置演练" @click="start(scene)"><RotateCcw/>重置</Button></div>
  </header>
  <div class="space" :class="{detail:smallPanel,plain:isText||scene==='mobile'}">
   <nav class="rail" aria-label="话题示例">
    <b>助手与频道</b>
    <Button v-for="(name,k) in {solo:'Spec 需求与规格助手',channel:'产品协作频道'}" :key="k" variant="ghost" class="bot" :class="{selected:channel===(k==='channel')}" @click="changeScene(k)">
      <img :src="k==='solo'?mint:grape" alt=""><span>{{name}}<small>{{k==='solo'?'需求调研 · 规格成稿':'产品与研发 · 主持汇总'}}</small></span>
    </Button>
    <div class="rail-note"><LockKeyhole/>仅供演练<br>切换场景会重新开始。<br>不会发送消息或写入文件。</div>
   </nav>
   <section class="chat" aria-label="当前话题">
    <div class="head between"><div class="row"><img :src="channel?grape:mint" alt=""><div><b>{{subject}}</b><small>{{scene==='project'?'演示工程 · 先询问':channel?'用户资料事项 · 主持统一答复':'独立只读讨论'}}</small></div></div>
      <Button v-if="!isText&&scene!=='mobile'" variant="ghost" size="sm" @click="view('impact')"><PanelRight/>分析</Button>
    </div>
    <div class="scroll" ref="area" tabindex="-1">
     <div class="thread">
      <div class="user"><b v-if="!channel">$grilling</b> {{channel?'请梳理用户资料规则，把需要我决定的内容列出来。':'请协助我分析用户信息管理需求。'}}</div>
      <div class="byline"><img :src="mint" alt=""><b>{{channel?'Spec 助手 · 主持':'Spec 需求与规格助手'}}</b><small>{{status}}</small></div>
      <div v-if="channel" class="callout"><Users/>研发助手建议核对年龄字段，已合并到主持的 Q4。只需答复一次。</div>
      <template v-if="scene==='mobile'||scene==='stale'">
       <div class="sheet"><h2>{{scene==='mobile'?'手机端 · 兼容回看':'历史问题 · 已被新版取代'}}</h2>
        <p v-for="s in summary(live)" :key="s">{{s}}</p><p>{{scene==='mobile'?'这组联动问题需要回到桌面原话题办理。':'旧版只保留当时答复，不能再次提交。'}}</p>
        <Button variant="outline" @click="changeScene('solo')">{{scene==='mobile'?'模拟返回桌面原话题':'查看当前问题'}}</Button>
       </div>
      </template>
      <template v-else-if="editing">
       <p class="intro">登录方式已经明确。还有三项规则会影响个人资料的填写和验收。</p>
       <section v-if="!isText" class="sheet" aria-label="本轮澄清">
        <div class="between"><h2>个人资料规则</h2><Button variant="ghost" size="sm" :disabled="locked" @click="fill()">填入本轮推荐</Button></div>
        <AgeCard :topic="scene" :revision="rev" :value="live.age" :priority="live.priority" :locked="locked" @choose="pick"/>
        <p class="hint">{{live.age==='manual'?'生日过后手填值不会自动变化。':live.age==='both'?'用户输入可能与计算结果不同，需要明确显示依据。':'按生日自动更新，避免用户每年重新填写。'}}</p>
        <h3>Q5　本人如何维护地址？</h3>
        <Pick v-model="live.place" label="地址格式" :options="places" :disabled="locked" placeholder="推荐分开填写省、市、区和详细地址"/>
        <p class="hint">{{live.place==='line'?'单行录入更快，后续不便按地区统计。':'分开填写便于按地区检索，录入步骤稍多。'}}</p>
        <h3>Q6　首次保存时，哪些信息必填？</h3>
        <div class="fields">
         <div><Label>登录信息</Label><Pick v-model="live.contact" label="登录信息" :options="contacts" :disabled="locked" placeholder="推荐随登录方式变化"/></div>
         <div v-if="live.age"><Label>{{field(live)}}</Label><Pick v-model="live.need" :label="field(live)" :options="needs" :disabled="locked" :placeholder="live.age==='birth'?'推荐必填':'请决定'"/></div>
         <div v-if="live.age==='both'"><Label>手填年龄</Label><Pick v-model="live.extra" label="手填年龄" :options="needs" :disabled="locked"/></div>
        </div>
        <div v-if="!live.age" class="hint">若按出生日期计算，推荐出生日期必填。其他录入方式需另选。</div>
        <div class="between endrow">
         <Button size="sm" variant="ghost" @click="view('trial')"><FlaskConical/>试用规则</Button>
         <div class="row">
          <Button v-if="current&&!failed" size="sm" variant="outline" @click="cancelEdit">取消修订</Button>
          <Button v-if="failed" size="sm" @click="commit(true)">重试原答复</Button>
          <Button v-else size="sm" :disabled="!complete(live)" @click="commit()">提交答复<Send/></Button>
         </div>
        </div>
       </section>
       <div v-else class="text-block"><p>Q4　年龄怎么录入？推荐由出生日期计算，手填不会随生日更新。</p><p>Q5　地址怎么维护？推荐省市区和详细地址分开填写，单行地址则录入更快。</p><p>Q6　首次保存哪些必填？推荐根据登录方式要求对应信息，并要求出生日期。</p><p>可发送“全部采用推荐”，也可试答“Q4 手填年龄，Q5 单行地址，Q6 手机号必填，年龄选填”。</p></div>
       <p v-if="message" class="notice" role="status">{{message}}</p>
       <div v-if="!failed" class="compose"><Textarea aria-label="本轮文字答复" v-model="plain" :rows="2" placeholder="也可输入「全部采用推荐」答复本轮…"/>
         <div class="between"><small>答复当前问题 · 不消耗下一轮草稿</small><Button size="sm" aria-label="发送文字答复" :disabled="!plain.trim()" @click="textReply"><ArrowUp/></Button></div>
       </div>
      </template>
      <template v-else>
       <div class="receipt">
        <div class="between"><b><Check/>本轮答复已收到 · 第 {{rev}} 版</b><Button variant="ghost" size="sm" @click="revise">修订答复</Button></div>
        <p v-for="r in summary(live)" :key="r">{{r}}</p>
       </div>
       <div v-if="!candidate" class="next">
        <h2>接下来想看什么？</h2><p>确认了本轮选择。你可以先验证规则，也可以起草规格。</p>
        <div class="row">
         <Button variant="outline" @click="generate(false)"><FileText/>只起草规格</Button>
         <Button v-if="!isText" @click="generate(true)"><Layers/>生成规格与原型</Button>
        </div>
        <p v-if="!isText" class="hint">前者显式选用 to-spec，后者使用 yss-build-spec。</p>
       </div>
       <section v-else class="sheet draft">
        <div class="between"><h2>用户信息管理 · 草稿 {{version}}</h2><small>{{route}}</small></div>
        <div v-if="!fixed" class="alert"><TriangleAlert/>原稿的 R2 要求年龄只读，R4 和验收却允许直接编辑。下列为待应用建议。</div>
        <div v-else class="ok"><Check/>已修订此版规则和验收。{{written===version?'已模拟写入演示工程。':'尚未写入工程。'}}</div>
        <div v-for="(line,k) in {'R2 · 年龄':c.rule,'R4 · 资料维护':c.edit,'R5 · 必填':c.validation,'验收 · 生日边界':c.ac}" :key="k" class="clause"><b>{{k}}</b><p>{{line}}</p></div>
        <div class="row" v-if="!fixed"><Button @click="fixed=true">将建议应用到草稿</Button><Button v-if="!isText" variant="outline" @click="view('impact')">核对依据</Button></div>
        <template v-else>
         <p class="hint" v-if="scene!=='project'">仅话题草稿。未绑定工程，不会写入项目。</p>
         <div class="row">
          <Button variant="outline" :disabled="approved.includes('doc')" @click="confirmPart('doc')">{{approved.includes('doc')?'已确认规格与验收':'确认规格与验收'}}</Button>
          <Button variant="outline" v-if="joint&&!isText" @click="view('trial')">查看原型</Button>
          <Button variant="outline" v-if="joint" :disabled="approved.includes('ui')" @click="confirmPart('ui')">{{approved.includes('ui')?'已确认原型与说明':'确认原型与说明'}}</Button>
          <Button v-if="scene==='project'" :disabled="written===version" @click="dialog='write'">{{written===version?'此版已模拟写入':'模拟应用到项目'}}</Button>
         </div>
        </template>
       </section>
      </template>
     </div>
    </div>
   </section>
   <aside v-if="!isText&&scene!=='mobile'" aria-label="话题分析区" ref="side" tabindex="-1">
    <div class="side-head">
      <div class="between"><h2>{{panelTitle}}</h2><Button size="sm" class="return" variant="ghost" @click="smallPanel=false;area?.focus()"><ArrowLeft/>返回话题</Button></div>
      <div class="tabs row">
       <Button v-for="(v,k) in {impact:'规则影响',trial:'试用原型',history:'决定历史'}" :key="k" size="sm" variant="ghost" :aria-pressed="mode===k" @click="view(k)">{{v}}</Button>
      </div>
    </div>
    <div class="side-content">
      <template v-if="mode==='impact'">
        <div class="between"><small>{{editing?'基于试选 · 尚未提交':'依据答复第 '+rev+' 版'}}</small><small>{{scene==='fallback'?'固定视图':'OpenUI'}}</small></div>
        <Pick v-model="focus" label="关注内容" :options="{all:'哪些条款受到影响？',age:'年龄改动会影响什么？',test:'如何验收？',pending:'还有什么没定？'}"/>
        <Analysis :items="rows" @locate="locate" :fallback="scene==='fallback'"/>
        <Button variant="outline" @click="view('trial')"><FlaskConical/>试验生日边界</Button>
      </template>
      <div v-show="mode==='trial'">
       <Trial :key="attempt" :a="live"/>
       <section class="finding"><b>交互说明 · 原型试验</b><p>更改出生日期后实时核对周岁。采用手填规则时，保留输入的年龄。选择双来源时以 Q4.1 决定的字段为准。</p><p>地址按 Q5 所选结构展示。{{c.validation}}</p></section>
      </div>
      <template v-if="mode==='history'">
        <p v-if="!rev">还没有提交答复。试选内容不会写入决定历史。</p>
        <section class="finding" v-for="(entry,i) in history" :key="i"><b><History/>第 {{i+1}} 版 · {{i===rev-1?'当前有效':'历史只读'}}</b><p v-for="s in summary(entry)" :key="s">{{s}}</p></section>
      </template>
    </div>
   </aside>
  </div>
  <Dialog :open="!!dialog" @update:open="v=>{if(!v){dialog='';intent=''}}">
   <DialogContent>
    <template v-if="dialog==='write'">
     <DialogTitle>确认本次模拟写入</DialogTitle>
     <DialogDescription>演示工程 / 用户信息管理 · 草稿 {{version}}。本次仅模拟更新{{joint?'规格、原型和说明':'规格正文'}}，不授予后续版本写入权限。</DialogDescription>
    </template>
    <template v-else>
     <DialogTitle>你的选择与推荐不同</DialogTitle>
     <DialogDescription>当前内容尚未提交。采用本轮推荐将替换下列选择。</DialogDescription>
     <template v-for="(r,i) in summary(live)" :key="r"><div class="compare" v-if="r!==summary(recommended)[i]"><p>{{r}}</p><p>推荐改为 {{summary(recommended)[i]}}</p></div></template>
    </template>
    <DialogFooter>
     <Button variant="outline" @click="dialog='';intent=''">{{dialog==='write'?'取消':'保留我的选择'}}</Button>
     <Button @click="decide">{{dialog==='write'?'允许本次模拟写入':dialog==='send'?'采用推荐并提交':'替换为推荐，暂不提交'}}</Button>
    </DialogFooter>
   </DialogContent>
  </Dialog>
 </main>
 <div v-else class="missing"><h2>找不到这个演练场景</h2><Button @click="changeScene('solo')">返回单聊</Button></div>
</template>
