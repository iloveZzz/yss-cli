<script setup lang="ts">
import {Button} from './components/ui/button'
import {Sheet,SheetContent,SheetTitle,SheetDescription} from './components/ui/sheet'
import {PanelLeft,Search,RotateCcw,Bell,Settings2,FlaskConical,MessagesSquare,Gauge,LayoutDashboard,ListTodo} from '@lucide/vue'
import {nav,cases,modes,scene,reset,resetVersion,changeScene,ui,desk,pinned,modal,notice} from './model'
import Direct from './Direct.vue'
import Side from './Side.vue'
import Tool from './Tool.vue'
import Panel from './Panel.vue'
import Conversation from './Conversation.vue'
import Dialogs from './Dialogs.vue'
import {useOverlayFocus} from './useOverlayFocus'
const afterNav=useOverlayFocus(()=>ui.nav)
const afterProgress=useOverlayFocus(()=>ui.drawer)
</script>
<template>
 <div v-if="!cases.some(k=>k===scene)" class="error"><h2>无法打开演示场景</h2><p>未找到「{{scene}}」。</p><Button @click="changeScene('signoff')">返回待签收</Button></div>
 <div v-else class="workbench">
 <header class="system row">
  <div class="lights"><i/><i/><i/></div>
  <Tool label="切换左侧导航" @click="desk?ui.left=!ui.left:ui.nav=true"><PanelLeft/></Tool>
  <Tool label="总览" @click="modal='overview'"><LayoutDashboard/></Tool>
  <Tool label="工程任务" @click="modal='tasks'"><ListTodo/></Tool>
  <div class="topic row"><MessagesSquare/>话题 1</div>
  <div class="scenarios row" aria-label="本地演示场景">
   <Button variant="ghost" class="sim" @click="modal='help'" title="场景切换会重置演示数据"><FlaskConical/><span>演示</span></Button>
   <Button variant="ghost" v-for="k in cases" :key="k" :aria-pressed="scene===k" @click="changeScene(k)">{{k==='handoff'?'接力':modes[k].label}}</Button>
   <Tool label="重置演示" @click="reset"><RotateCcw/></Tool>
  </div>
  <div class="utility row">
   <Tool label="工作台搜索" @click="modal='search'"><Search/></Tool>
   <Tool label="上下文用量" @click="modal='context'"><Gauge/></Tool>
   <Tool label="系统提醒" @click="modal='alerts'"><Bell/></Tool>
   <Tool label="成员与设置" @click="modal='roster'"><Settings2/></Tool>
  </div>
 </header>
 <div class="workspace" :key="resetVersion">
  <aside v-if="desk&&ui.left" class="navDock"><Side/></aside>
  <Direct v-if="nav.active!==5"/><Conversation v-else/>
  <aside v-if="pinned&&nav.active===5" class="dock"><Panel/></aside>
 </div>
 <Sheet v-model:open="ui.nav"><SheetContent @close-auto-focus="afterNav" side="left" class="drawer navSheet"><SheetTitle class="sr-only">助手与频道</SheetTitle><SheetDescription class="sr-only">频道导航</SheetDescription><Side/></SheetContent></Sheet>
 <Sheet v-model:open="ui.drawer"><SheetContent @close-auto-focus="afterProgress" class="drawer"><SheetTitle class="sr-only">协作进度</SheetTitle><SheetDescription class="sr-only">事项详情</SheetDescription><Panel sheet/></SheetContent></Sheet>
 <Dialogs/>
 <div v-if="notice" role="status" class="toast">{{notice}}</div>
 </div>
</template>
