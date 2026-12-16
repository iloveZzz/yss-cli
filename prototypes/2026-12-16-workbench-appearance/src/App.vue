<script setup lang="ts">
import {ref,computed,watch,nextTick,onMounted,onBeforeUnmount} from 'vue'
import {PanelLeft, ChevronLeft, ChevronRight, Bell, Pin, PanelsTopLeft, Folders, FileCheck, BookOpen, GitPullRequest, CircleDot, Bot, Settings, CircleUserRound, Monitor, Globe, PanelsLeftBottom, RotateCcw, Minus, Plus, Sun, Moon, Palette, ChevronDown, Expand, SlidersHorizontal, LockKeyhole, X, ArrowLeft, Check, Type, Accessibility} from '@lucide/vue'
import {Button} from '@/components/ui/button'
import {Dialog,DialogContent,DialogTitle,DialogDescription} from '@/components/ui/dialog'
import {Popover,PopoverContent,PopoverTrigger} from '@/components/ui/popover'
import Choice from './Choice.vue'
import Example from './Example.vue'
import ThemePicker from './ThemePicker.vue'
import FontChoice from './FontChoice.vue'
import {useDemo} from './useDemo'
import {fonts,themes,zooms,defaults} from './palettes'
const {names,entrances,pref,preview,live,slot,which,locked,blocked,offline,deny,systemDark,systemReduce,mockDark,mockReduce,dark,reduced,scale,feedback,next,problem,pending,checking,cancel,save,zoom,resolve,setContext,resetDemo}=useDemo()
const nav=['工作台','产品工程','规格管理','知识库','PR/MR','Issues','Bot 工作区']
const icons=[PanelsTopLeft,Folders,FileCheck,BookOpen,GitPullRequest,CircleDot,Bot]
const groups=['本机与诊断','外观','Pi 与扩展','桌面控制','移动设备','备份与恢复','存储维护','工程维护','研发关联']
const devices=[Monitor,Globe,PanelsLeftBottom]
const dialog=ref(false),demo=ref(false),isBot=ref(false),wide=ref(false),thread=ref('私聊'),epoch=ref(0)
const screen=ref<HTMLElement>()
const current=computed(()=>themes[live.value].name)
const idx=computed(()=>zooms.indexOf(scale.value))
const darkName=computed(()=>dark.value?'深色':'浅色')
let prev:HTMLElement|null=null
function go(bot:boolean){
 if(isBot.value===bot)return
 if(bot)prev=document.activeElement as HTMLElement
 isBot.value=bot
 nextTick(()=>{if(bot)document.getElementById('return')?.focus();else if(prev?.isConnected)prev.focus()})
}
function routeDir(d:number,s:number){
 setContext(d,s);demo.value=false
}
function retry(){
 if(!checking.value&&pending.value?.reset){cancel();dialog.value=true}
 else resolve()
}
function focusCancel(){document.getElementById('cancel-reset')?.focus()}
function focusRestore(){document.getElementById("restore")?.focus()}
function reset(){resetDemo();thread.value='私聊';wide.value=false;isBot.value=false;demo.value=false;epoch.value++}
function hotkey(e:KeyboardEvent){
 if(e.key==='Escape'&&isBot.value&&!demo.value&&!document.querySelector('[data-slot=popover-content]'))go(false)
}
watch([slot,which],()=>{dialog.value=false})
onMounted(()=>document.addEventListener('keydown',hotkey))
onBeforeUnmount(()=>document.removeEventListener('keydown',hotkey))
</script>
<template>
 <header class="top">
  <div v-if="slot===0" class="lights" aria-hidden="true"><i/><i/><i/></div>
  <button class="icon toggler" aria-label="展开或收起导航" :aria-expanded="wide" @click="wide=!wide"><PanelLeft/></button>
  <div class="history"><ChevronLeft/><ChevronRight/></div><div class="crumb"><b>YSS</b><ChevronRight/><span>{{isBot?'Bot 工作区':'本机设置'}}</span></div>
  <span class="spacer"/>
  <button v-if="scale!==100" class="zoom-short" aria-label="快捷还原 100%" @click="zoom(100)">{{scale}}% <RotateCcw/></button>
  <Popover v-model:open="demo">
   <PopoverTrigger as-child><button class="demo-toggle" aria-label="演示环境"><component :is="devices[slot]"/><span>{{entrances[slot]}} · 演示</span><ChevronDown/></button></PopoverTrigger>
   <PopoverContent class="picker demo-box" align="end" :collision-padding="8">
    <h3><SlidersHorizontal/> 演示环境</h3><p class="note">使用模拟数据，可在另一个标签页打开同一原型对照。</p>
    <strong>工作台数据目录</strong>
    <div class="seg"><button v-for="(d,i) in names" :key="d" :aria-pressed="which===i" @click="routeDir(i,slot)">{{d}}</button></div>
    <strong>当前入口</strong>
    <div class="seg"><button v-for="(s,i) in entrances" :key="s" :aria-pressed="slot===i" @click="routeDir(which,i)">{{s}}</button></div>
    <label><input type="checkbox" v-model="deny"/> DSH 只读会话</label>
    <label><input type="checkbox" v-model="mockDark"/> 模拟系统深色</label>
    <label><input type="checkbox" v-model="mockReduce"/> 模拟系统减弱动效</label>
    <strong>下次保存共享外观</strong>
    <div class="seg"><button v-for="v in ['正常','失败','待核对']" :key="v" :aria-pressed="next===v" @click="next=v;demo=false">{{v}}</button></div>
    <Button variant="outline" @click="reset">重置演示数据</Button>
   </PopoverContent>
  </Popover>
  <div class="chrome"><Bell/><Pin/></div>
 </header>
 <div class="shell" :class="{wide}">
  <aside>
   <div v-for="(n,i) in nav" :key="n">
    <button :disabled="i!==6" :title="n" :aria-label="n" :aria-current="i===6&&isBot?'page':undefined" @click="go(true)"><component :is="icons[i]"/><span>{{n}}</span></button>
   </div>
   <span class="spacer"/>
   <button title="本机设置" aria-label="本机设置" :aria-current="!isBot?'page':undefined" @click="go(false)"><Settings/><span>本机设置</span></button>
   <button disabled aria-label="本机用户"><CircleUserRound/><span>本机用户</span></button>
  </aside>
  <main ref="screen">
   <div class="content" :key="epoch">
    <section v-show="!isBot">
     <div class="page-top">
      <h1>本机设置</h1>
      <Button variant="outline" :disabled="blocked" @click="dialog=true" class="reset" id="restore"><RotateCcw/>恢复全部默认</Button>
     </div>
     <div class="groups">
      <span v-for="g in groups" :key="g" :aria-current="g==='外观'?'page':undefined">{{g}}</span>
     </div>
     <div role="status" class="notice" v-if="locked"><LockKeyhole/> 当前为只读会话。可调整本入口缩放，共享外观仅可查看。</div>
     <div role="status" class="notice" v-if="which||offline||next!=='正常'">{{names[which]}} {{offline?'· 无法持久保存，仅当前窗口生效':''}} {{next!=='正常'?'· 下次模拟'+next:''}}</div>
     <div v-if="problem" role="alert" class="notice warning">
       <span>{{checking?'保存结果待核对。请先读取最新设置，再继续修改。':pending?.reset?'未能恢复默认，已保留原设置。':'外观未保存，已保留原设置。'}}</span>
       <Button variant="outline" @click="retry">{{checking?'核对结果':'重试'}}</Button>
       <button v-if="!checking" class="icon" aria-label="取消重试" @click="cancel"><X/></button>
     </div>
     <div class="layout">
      <div class="paper settings" :key="slot+'-'+which">
       <h2><Palette/>外观 <span class="note">共享配色、字体和动效</span></h2>
       <div class="row"><div><strong>配色方案</strong><p>系统当前为{{systemDark?'深色':'浅色'}}</p></div>
        <div class="seg scheme" aria-label="配色方案"><button v-for="(s,i) in ['跟随系统','浅色','深色']" :key="s" :disabled="blocked" :aria-pressed="pref.mode===s" @click="save({mode:s})"><component :is="[Monitor,Sun,Moon][i]"/>{{s}}</button></div>
       </div>
       <div class="row"><div><strong>主题</strong><p>同时应用于工作台和 Bot</p></div>
        <ThemePicker :saved="pref.theme" :dark="dark" :locked="blocked" @preview="preview=$event" @choose="save({theme:$event})"/>
       </div>
       <h2><Type/>字体</h2>
       <div v-for="f in fonts" :key="f.key" class="row">
        <div><strong>{{f.name}}</strong><p>{{f.desc}}</p></div>
        <FontChoice :item="f" :name="pref[f.key]" :locked="blocked" @save="save({[f.key]:$event})"/>
       </div>
       <h2><Accessibility/>缩放与动效</h2>
       <div class="row"><div><strong>界面缩放</strong><p>当前工作台的{{slot===2?' DSH 面板':entrances[slot]+'入口'}}共用</p></div>
        <div class="zoom">
         <button class="icon" aria-label="缩小" :disabled="idx===0" @click="zoom(zooms[idx-1])"><Minus/></button>
         <Choice :value="scale+'%'" :options="zooms.map(n=>n+'%')" label="缩放比例" @change="zoom(parseInt($event))"/>
         <button class="icon" aria-label="放大" :disabled="idx===zooms.length-1" @click="zoom(zooms[idx+1])"><Plus/></button>
         <button class="icon" aria-label="还原 100%" title="还原 100%" :disabled="scale===100" @click="zoom(100)"><RotateCcw/></button>
        </div>
       </div>
       <div class="row"><div><strong>减弱动态效果</strong><p>{{systemReduce?'系统已要求减弱':reduced?'使用静态反馈':'当前使用常规动效'}}</p></div>
        <Choice :value="pref.motion" :options="['跟随系统','始终减弱']" label="减弱动态效果" :disabled="blocked" @change="save({motion:$event})"/>
       </div>
      </div>
      <div class="paper live">
       <h2>实时预览 <span class="note" role="status">{{preview!==null?'预览 · ':''}}{{current}} · {{darkName}}</span><button class="icon" title="展开 Bot 工作区示例" aria-label="展开 Bot 工作区示例" @click="go(true)"><Expand/></button></h2>
       <Example :full="false" :thread="thread" @thread="thread=$event"/>
       <button class="jump" @click="go(true)">在 Bot 工作区查看<ChevronRight/></button>
      </div>
     </div>
    </section>
    <section v-show="isBot" class="bot-page">
     <div class="page-top"><button class="back" id="return" @click="go(false)"><ArrowLeft/>返回外观设置</button><span class="note">{{current}} · {{scale}}%</span></div>
     <div class="paper"><template v-for="(place,d) in names" :key="place"><Example v-for="t in ['私聊','频道']" v-show="d===which && thread===t" :key="t" :full="true" :thread="t" @thread="thread=$event"/></template></div>
    </section>
   </div>
  </main>
 </div>
 <div role="status" v-if="feedback" class="toast"><Check/>{{feedback}}</div>
 <Dialog v-model:open="dialog">
  <DialogContent @open-auto-focus.prevent="focusCancel" @close-auto-focus.prevent="focusRestore" class="confirm" :show-close-button="false">
   <DialogTitle>恢复全部默认？</DialogTitle>
   <div class="reset-scope" tabindex="0" aria-label="恢复范围">
    <DialogDescription>「{{names[which]}}」的所有入口将恢复 YSS 经典浅色、三项默认字体和跟随系统的动效设置。</DialogDescription>
    <p>本工作台的{{entrances[slot]}}入口（含已打开的同类窗口）将恢复为 100%。其他类型入口的缩放和其他工作台不变。</p>
   </div>
   <div class="end"><Button id="cancel-reset" variant="outline" @click="dialog=false">取消</Button><Button variant="default" :disabled="blocked" @click="dialog=false;save(defaults(),true)">确认恢复</Button></div>
  </DialogContent>
 </Dialog>
</template>
