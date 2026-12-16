<script setup lang="ts">
import {computed} from 'vue'
import {Search, Plus, FolderOpen, FolderClosed, ChevronDown,LayoutGrid,ListTodo,SlidersHorizontal,Pin,PinOff,X,FolderPlus,ArrowRightLeft,Info,MessagesSquare,Clock,LoaderCircle,CircleAlert,Check} from '@lucide/vue'
import {Input} from './components/ui/input'
import {Button} from './components/ui/button'
import {PopoverClose} from 'reka-ui'
import {Popover,PopoverContent,PopoverTrigger} from './components/ui/popover'
import {Collapsible, CollapsibleContent, CollapsibleTrigger} from './components/ui/collapsible'
import {display,users,ui,modal,index,samples,modes,switchTo,inspect,memberState,nav,names,shortNames,clocks,snippet,launch,pin,selected} from './model'
import Face from './Face.vue'
import Tool from './Tool.vue'
// 列表使用简短展示名。打开、查找和菜单仍用原始身份。
const rows = [
  ['频道协调员', '协作编排'],
  ['Spec', '需求与规格'],
  ['前端开发', 'Vue 工程师'],
  ['Java 后端', '后端工程师'],
  ['测试验收', '独立复验'],
  [names[5], '5 位成员']
]
const q=computed(()=>ui.query.trim().toLowerCase())
const match=(text:string)=>text.toLowerCase().includes(q.value)
const filtered=(g:number)=>[5,0,1,2,3,4].filter(i=>nav.group[i]===g&&(!nav.onlyUnread||nav.unread.includes(i))&&match(names[i]+shortNames[i]+rows[i].join('')+nav.folders[g]))
const matches=computed(()=>!nav.onlyUnread?samples.value.filter(c=>match(c.title+c.id)):[])
const found=computed(()=>matches.value.length||nav.folders.some((_,g)=>filtered(g).length))
function fold(g:number){
 if(q.value||nav.onlyUnread)return
 nav.collapsed=nav.collapsed.includes(g)?nav.collapsed.filter(v=>v!==g):[...nav.collapsed,g]
}
</script>
<template>
<div class="side catalog">
 <div class="row find">
 <div class="search row"><Search/><Input v-model="ui.query" aria-label="搜索助手、频道或事项" placeholder="搜索助手、频道或事项"/><Tool v-if="ui.query" label="清除搜索" @click="ui.query=''"><X/></Tool></div>
 <Popover><PopoverTrigger as-child><Tool class="add" label="新建"><Plus/></Tool></PopoverTrigger><PopoverContent @close-auto-focus="event=>{if(modal)event.preventDefault()}" class="quickMenu" align="end">
 <PopoverClose as-child><Button variant="ghost" @click="modal='new'"><MessagesSquare/>新建事项</Button></PopoverClose>
 <PopoverClose as-child><Button variant="ghost" @click="modal='folder'"><FolderPlus/>新建文件夹</Button></PopoverClose>
 </PopoverContent></Popover>
 </div>
 <div class="row filters">
 <Button variant="ghost" :aria-pressed="!nav.onlyUnread" @click="nav.onlyUnread=false">全部</Button>
 <Button variant="ghost" :aria-pressed="nav.onlyUnread" @click="nav.onlyUnread=true">未读 <small v-if="nav.unread.length">{{nav.unread.length}}</small></Button>
 <Tool class="push" :label="nav.compact?'显示消息预览':'切换紧凑列表'" :aria-pressed="nav.compact" @click="nav.compact=!nav.compact"><SlidersHorizontal/></Tool>
 </div>
 <div class="navList">
 <template v-if="!q&&!nav.onlyUnread">
 <div v-if="nav.pinned.length" class="favorites" aria-label="常用助手与频道">
  <Button v-for="i in nav.pinned" :key="i" :aria-pressed="nav.active===i" :aria-label="'打开常用 · '+names[i]" :title="names[i]" variant="ghost" @click="launch(i)">
   <span v-if="i===5" class="mosaic"><Face v-for="j in [0,1,3]" :key="j" :i="j" :size="19"/><b>+2</b></span>
   <Face v-else :i="i" :size="39"/><span class="cut">{{shortNames[i]}}</span><i v-if="nav.unread.includes(i)"/>
  </Button>
 </div>
 <div class="row shortcuts"><Button variant="ghost" @click="modal='overview'"><LayoutGrid/>总览</Button><Button variant="ghost" @click="modal='tasks'"><ListTodo/>工程任务</Button></div>
 </template>
 <template v-if="matches.length">
 <div class="sectionTitle row">协作事项 <small>{{samples.filter(c=>c.mode!=='done').length}} 未结</small><Tool class="push" label="添加协作事项" @click="modal='new'"><Plus/></Tool></div>
 <template v-for="(c,i) in samples" :key="c.id">
 <Button v-if="matches.includes(c)" variant="ghost" class="entry matter" :class="{chosen:i===index&&nav.active===5}" @click="switchTo(i)" :title="c.title+' · #'+c.id">
 <component :is="c.custom?Clock:modes[c.mode].icon" :class="c.custom?'amber':modes[c.mode].tone"/><span class="cut">{{c.title}}<small v-if="display(c)!==c.title" class="disambiguate">#{{c.id}}</small></span><small :class="c.custom?'amber':modes[c.mode].tone">{{c.custom?'待确认':modes[c.mode].label}}</small>
 </Button></template></template>
 <template v-for="(folder,g) in nav.folders" :key="g">
 <Collapsible v-if="(!q&&!nav.onlyUnread)||filtered(g).length" :open="!!q||nav.onlyUnread||!nav.collapsed.includes(g)" @update:open="fold(g)" class="folderSet">
 <div class="row folderHead">
 <CollapsibleTrigger class="row" :disabled="!!q||nav.onlyUnread" :title="folder+' · '+filtered(g).length+' 个会话'" :aria-label="folder+' '+filtered(g).length">
 <span class="cut">{{folder}}</span><ChevronDown v-if="!q&&!nav.onlyUnread" aria-hidden="true"/></CollapsibleTrigger>
 <Tool class="push" :label="folder+' 文件夹操作'" @click="nav.folder=g;modal='renameFolder'"><FolderClosed v-if="!q&&!nav.onlyUnread&&nav.collapsed.includes(g)"/><FolderOpen v-else/></Tool>
 </div>
 <CollapsibleContent>
 <div v-for="i in filtered(g)" :key="i" class="entryWrap" :class="{active:nav.active===i,compact:nav.compact}">
 <Button variant="ghost" class="row navItem" :title="names[i]+' · '+rows[i][1]" :aria-label="'打开 '+names[i]" :aria-current="nav.active===i?'location':undefined" @click="launch(i)">
 <span v-if="i===5" class="mosaic"><Face v-for="j in [0,1,3]" :key="j" :i="j" :size="nav.compact?14:20"/><b>+2</b></span>
 <Face v-else :i="i" :size="nav.compact?29:42"/>
 <span class="navInfo"><span class="row navTitle"><strong class="cut">{{nav.compact?names[i]:rows[i][0]}}</strong>
 <span class="roleTag" v-if="!nav.compact">{{rows[i][1]}}</span>
 <LoaderCircle v-if="i<5&&memberState(i)==='执行中'" aria-label="执行中" class="blue spin"/><CircleAlert v-if="i<5&&memberState(i)==='受阻'" aria-label="受阻" class="red"/>
 <small class="push">{{i===5?samples[index].sent.length?'刚刚':clocks[i]:nav.history[i].length?'刚刚':clocks[i]}}</small></span>
 <span class="row" v-if="!nav.compact"><small class="cut">{{snippet(i)}}</small><i v-if="nav.unread.includes(i)" class="push" aria-label="未读"/></span>
 <i v-else-if="nav.unread.includes(i)" aria-label="未读" class="compactDot"/></span>
 </Button>
 <Popover><PopoverTrigger as-child><Tool class="entryMore" :label="names[i]+' 操作'"><ChevronDown/></Tool></PopoverTrigger>
 <PopoverContent @close-auto-focus="event=>{if(modal)event.preventDefault()}" class="quickMenu" align="start">
 <PopoverClose as-child><Button variant="ghost" @click="pin(i)"><PinOff v-if="nav.pinned.includes(i)"/><Pin v-else/>{{nav.pinned.includes(i)?'移出常用':'加入常用'}}</Button></PopoverClose>
 <PopoverClose as-child><Button variant="ghost" @click="selected=i;modal='move'"><ArrowRightLeft/>移动到文件夹</Button></PopoverClose>
 <PopoverClose as-child><Button variant="ghost" @click="i===5?modal='roster':inspect(i)"><Info/>查看资料</Button></PopoverClose>
 </PopoverContent></Popover>
 </div>
 <p v-if="!filtered(g).length" class="empty">暂无会话</p>
 </CollapsibleContent></Collapsible>
 </template>
 <p v-if="!found" class="empty"><span>{{q?'没有匹配结果':'没有未读会话'}}</span><Button variant="link" @click="ui.query='';nav.onlyUnread=false">查看全部</Button></p>
 </div>
</div>
</template>
