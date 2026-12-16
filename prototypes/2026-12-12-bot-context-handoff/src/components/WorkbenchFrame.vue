<script setup lang="ts">
import { computed, ref } from 'vue'
import { useMediaQuery } from '@vueuse/core'
import { Bell, ChevronDown, ChevronLeft, ChevronRight, Clapperboard, Folder, Gauge, GitBranch, Globe, Keyboard,
  List, FolderOpen, Eye, PanelLeftClose, ListTodo, PanelLeft, PanelsTopLeft, Pin, Plus, RotateCcw, Search, ShieldCheck, SlidersHorizontal, Sparkles, X,
  ArrowUp, Square, Rows2, BookOpen, Brain, Layers, FolderKanban, Monitor, Users, History } from '@lucide/vue'
import PaneResize from './PaneResize.vue'
import { Button } from './ui/button'
import { Textarea } from './ui/textarea'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select'
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from './ui/dialog'
import { scenes, type hosts, type Scene, type Mode } from '../study'

const props=defineProps<{
  scene: Scene, host:typeof hosts[keyof typeof hosts], title:string, mode?:Mode,
  reference?:string, active?:boolean, channel?:boolean, child?:boolean, deleted?:boolean, status?:string
}>()
const emit=defineEmits<{clear:[],reset:[],trace:[],review:[],topic:[child:boolean],preview:[],stop:[]}>()
const composed=defineModel<string>({default:''})
const current=props.scene==='current'
const isSpec=current||props.scene==='running'||props.scene==='inventory'
const preview=ref(current)
const group=ref(true)
const navWidth=ref(current?420:310)
const settingsWidth=ref(current?520:340)
const narrow=useMediaQuery('(width < 960px)')
const wide=useMediaQuery('(width >= 1410px)')
const collapsed=ref(false)
const sheet=ref<'nav'|'settings'|null>(null)
const hideSettings=ref(false)
const pop=ref(false)
const help=ref(false)
const queue=ref(false)
const navOpen=computed(()=>narrow.value?sheet.value==='nav':!collapsed.value)
const settingsOpen=computed(()=>wide.value?!hideSettings.value:sheet.value==='settings')
function toggle(side:'nav'|'settings'){
  if(side==='nav'&&!narrow.value) collapsed.value=!collapsed.value
  else if(side==='settings'&&wide.value) hideSettings.value=!hideSettings.value
  else sheet.value=sheet.value===side?null:side
}
const archived=computed(()=>props.mode==='done'&&props.channel&&!props.child)
const clean=computed(()=>props.mode==='clean'||props.mode==='revoked')
const inventory=computed(()=>props.scene==='inventory')
const usage=computed(()=>props.child||clean.value||props.host.usage==='未知'?null:parseInt(props.host.usage))
const tone=computed(()=>usage.value===null?'normal':usage.value>=90?'danger':usage.value>=75?'warn':'normal')
const model=computed(()=>props.host.host==='Pi'?'group/ccoder':props.host.host)
const action=computed(()=>props.mode==='loading'?'查看生成进度':props.mode==='ready'?'审阅交接摘要':props.mode==='unknown'?'核对原请求':'整理交接')
const settings=computed(()=>[
  {title:'',rows:[[SlidersHorizontal,'基础与模型',model.value]]},
  {title:'知识',rows:[[BookOpen,'指令','未配置'],[Brain,'记忆','已保存 0 条'],[Layers,'技能组合','已分配 0 项']]},
  {title:'规则',rows:[[FolderKanban,'绑定项目',isSpec?'pd-spec':'销售工作台'],[ShieldCheck,'访问权限','完全访问'],[Folder,'文件夹','本工程及关联工程'],[Monitor,'桌面与浏览器控制','G2 隔离浏览器'],[Users,'委派协作','默认完全开放']]},
  {title:'透明与历史',rows:[[Eye,'生效上下文与边界','预算与边界'],[History,'配置历史','修订 0']]}
])
function choose(id:unknown){ if(id) location.hash=String(id) }
function jump(child:boolean){ pop.value=false;emit('topic',child) }
function review(){pop.value=false;emit('review')}
function trace(){pop.value=false;emit('trace')}
</script>
<template>
  <div class="workbench" :class="{moss:isSpec&&!current,current,graphite:scene==='running'}" @keydown.esc="sheet=null">
    <header class="titlebar" aria-label="工作台顶栏">
      <span class="lights decoration" aria-hidden="true"><i/><i/><i/></span>
      <span class="decoration icons"><ChevronLeft/><ChevronRight/></span>
      <Button variant="ghost" size="icon-sm" :aria-label="navOpen?'收起左侧菜单':'展开左侧菜单'" :aria-expanded="navOpen" @click="toggle('nav')"><PanelLeftClose v-if="navOpen"/><PanelLeft v-else/></Button>
      <div class="topic-tabs" aria-label="当前话题列表">
        <span class="active-tab" :title="title"><img :src="host.face" alt=""><strong>{{title}}</strong></span>
        <Button v-if="mode==='done'&&!deleted" variant="ghost" size="sm" class="related" @click="jump(!child)"><GitBranch/>{{child?'原话题':'续办话题'}}</Button>

      </div>
      <div class="demo" aria-label="场景演练">
        <Button size="icon-xs" variant="ghost" aria-label="演练说明" title="演练说明" @click="help=true"><Clapperboard/></Button>
        <Select :model-value="scene" @update:model-value="choose">
          <SelectTrigger aria-label="切换演练场景，切换会重置样例" :title="scenes[scene]" size="sm">
            <SelectValue>{{current?'场景演练':scenes[scene]}}</SelectValue>
          </SelectTrigger>
          <SelectContent position="popper" align="end" :side-offset="5">
            <SelectItem v-for="(name,id) in scenes" :key="id" :value="id">{{name}}</SelectItem>
          </SelectContent>
        </Select>
        <Button size="icon-xs" variant="ghost" title="重置当前演练" aria-label="重置当前演练" @click="emit('reset')"><RotateCcw/></Button>
      </div>
      <span class="decoration icons tools"><Plus/><ChevronDown/><Search/></span>
      <span class="decoration icons model"><Folder/><Sparkles/><b>{{model==='group/ccoder'?'ccoder':model}}</b><ChevronDown/></span>
      <Popover v-if="!archived&&!clean" v-model:open="pop">
        <PopoverTrigger as-child>
          <Button variant="ghost" size="sm" class="usage-trigger" :data-tone="tone" :aria-label="'上下文 '+(usage===null?'未知':host.usage)">
            <Gauge v-if="usage===null"/>
            <svg v-else viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="3" aria-hidden="true">
              <circle cx="10" cy="10" r="8" opacity=".18"/>
              <circle cx="10" cy="10" r="8" pathLength="100" transform="rotate(-90 10 10)" :stroke-dasharray="usage+' 100'"/>
            </svg>
            <strong>{{usage===null?'未知':host.usage}}</strong><ChevronDown/>
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" :side-offset="10" :collision-padding="8" aria-label="上下文与交接" class="context-pop" :data-tone="tone">
          <section class="metric">
            <div class="metric-title">
              <span><Gauge :size="17"/></span>
              <div><h2>上下文占用</h2><p>{{usage===null?'最近一次模型调用的窗口占用未知':host.detail}}</p></div>
              <strong v-if="usage!==null">{{usage}}<small>%</small></strong>
            </div>
            <div v-if="usage!==null" class="usage-bar" role="progressbar" aria-label="最近一次模型调用的上下文占用" :aria-valuenow="usage"><i :style="{width:host.usage}"/></div>
            <p v-if="current&&!child" class="sample-caption">63% 来自截图，已用量为模拟值。</p>
            <p v-if="tone==='danger'" class="context-warning">接近上下文上限。继续时先暂停大批读取，核对后再恢复。</p>
            <p v-else-if="tone==='warn'" class="context-warning">上下文较长，当前宿主仅支持受限续聊。</p>
            <Button v-if="scene==='auto'&&!child" class="auto-link" variant="ghost" size="xs" @click="trace">已自动整理 · 92% → 31% <ChevronRight/></Button>
          </section>
          <section v-if="!inventory" class="handoff-actions">
            <template v-if="child">
              <b>交接来源</b>
              <p v-if="deleted">原交接话题已删除</p>
              <Button v-else variant="link" size="sm" @click="jump(false)">{{current?'分析当前未完成的Spec状态':'联系人导出规则'}}</Button>
              <Button variant="outline" size="sm" @click="review">查看已确认摘要 · 不继承批准</Button>
            </template>
            <Button v-else-if="mode==='done'" variant="outline" size="sm" @click="jump(true)">查看关联话题</Button>
            <template v-else>
              <Button :variant="tone==='danger'?'default':'outline'" size="sm" :disabled="active" @click="review"><GitBranch/>{{action}}</Button>
              <p v-if="active">本轮结束后可生成交接摘要。</p>
            </template>
          </section>
          <section v-else class="handoff-actions"><Button variant="outline" size="sm" @click="trace">查看追踪</Button></section>
        </PopoverContent>
      </Popover>
      <span class="decoration icons"><Bell/><Globe/>浏览器</span>
      <Button size="icon-sm" variant="ghost" aria-label="助手设置" :aria-expanded="settingsOpen" @click="toggle('settings')"><SlidersHorizontal/></Button>
      <span class="decoration icons"><Pin/></span>
    </header>
    <div class="panes">
      <button v-if="(narrow&&sheet==='nav')||(!wide&&sheet==='settings')" class="scrim" aria-label="关闭侧栏" @click="sheet=null"/>
      <aside v-if="navOpen" class="bot-nav" :style="{flexBasis:navWidth+'px'}" :class="{sheet:narrow}" aria-label="助手与频道导航">
        <div class="line"><span class="search-box"><Search/>搜索助手、频道或事项</span><span class="new-icon"><Plus/></span></div>
        <div class="filters"><b>全部</b>未读<Button variant="ghost" size="icon-xs" :aria-label="preview?'切换紧凑列表':'显示消息预览'" :title="preview?'切换紧凑列表':'显示消息预览'" @click="preview=!preview"><List v-if="preview"/><Rows2 v-else/></Button></div>
        <div class="line overview"><span><PanelsTopLeft/>总览</span><span><ListTodo/>工程任务<ChevronDown/></span></div>
        <Button v-if="current" class="group-label" variant="ghost" :aria-expanded="group" @click="group=!group">scrm项目<FolderOpen/></Button>
        <p v-else>未分组</p>
        <div v-if="group" class="nav-bot" :class="{preview}">
          <img :src="host.face" alt="">
          <div>
            <div class="line"><strong>{{host.name}}</strong><small>{{current?'23:17':scene==='running'?'22:17':'10:43'}}</small></div>
            <p v-if="preview">{{current?(child?'已在关联新话题接续':'提交未执行成功。本轮调用 git_commit 两次（含重新 select 后一次）均被工作台拒绝。'):inventory?'分析当前未完成的 Spec。':'先核对一下现在的规则，文件先别改。'}}</p>
          </div>
        </div>
      </aside>
      <PaneResize v-if="navOpen&&!narrow" v-model="navWidth" side="nav"/>
      <main class="stage" aria-label="对话">
        <slot/>
        <div v-if="archived" class="editor-foot"><Button size="sm" variant="outline" @click="jump(true)">查看关联话题</Button> 原话题已归档，仅供回看。未发草稿仍保留。<p>{{composed}}</p></div>
        <div v-else-if="mode!=='revoked'" class="editor-foot">
          <Button v-if="active" size="sm" class="queue" variant="ghost" :aria-expanded="queue" @click="queue=!queue"><ListTodo/>下轮补充队列 · 0 条<span>添加补充</span><ChevronDown/></Button>
          <p v-if="queue&&active" class="fine">在下方填写下一轮草稿。演练不会实际入队或发送。</p>
          <div class="compose-box">
            <div v-if="reference" class="reference line"><span>引用 · {{reference}}</span><Button size="icon-xs" variant="ghost" aria-label="取消引用" @click="emit('clear')"><X/></Button></div>
            <Textarea v-model="composed" rows="1" :aria-label="active?'下一轮草稿':'当前话题未发草稿'" placeholder="发送任务，@ 引用历史或忽略记忆，$ 选择技能…"/>
            <div class="compose-actions">
              <span class="icons"><Plus/><ListTodo/><Sparkles/><Keyboard/></span>
              <span class="permission"><ShieldCheck/>{{isSpec?'医疗 SCRM Home · 2 个工程 · 2 个待核对 · ':''}}完全访问 <ChevronDown/></span>
              <Button size="icon-sm" variant="ghost" class="send" :disabled="!active&&!composed.trim()" :aria-label="active?'停止运行':scene==='mini'?'核对续聊依据':'预览输入'" @click="active?emit('stop'):emit('preview')"><Square v-if="active"/><ArrowUp v-else/></Button>
            </div>
          </div>
          <p v-if="status" role="status" class="fine">{{status}}</p>
          <div class="runtime"><i/><b>{{host.host}} · {{channel?'频道':'直跑'}}</b><span v-if="host.host==='Pi'">·　{{model}} <ChevronDown :size="12"/></span><span>支持视觉</span><span>G2 隔离浏览器</span></div>
        </div>
      </main>
      <PaneResize v-if="settingsOpen&&wide" v-model="settingsWidth" side="settings"/>
      <aside v-if="settingsOpen" class="settings" :style="{flexBasis:settingsWidth+'px'}" :class="{sheet:!wide}" aria-label="助手设置">
        <div class="line"><div class="settings-name"><img :src="host.face" alt=""><h2><small>助手设置</small>{{host.name}}</h2></div><Button variant="ghost" size="icon-sm" aria-label="收起设置区" @click="toggle('settings')"><X/></Button></div>
        <section v-for="group in settings" :key="group.title">
          <h3 v-if="group.title">{{group.title}}</h3>
          <div class="settings-group">
            <div v-for="[icon,label,value] in group.rows" :key="String(label)"><component :is="icon"/>{{label}}<small>{{value}}</small><ChevronRight/></div>
          </div>
        </section>
      </aside>
    </div>
    <Dialog v-model:open="help">
      <DialogContent class="detail">
        <DialogTitle>场景演练</DialogTitle><DialogDescription>示例仅保存在本页。切换场景、重置或刷新都会还原输入。</DialogDescription>
        <p>点顶栏圆环查看最近一次占用。点「查看追踪」核对整理前后的读数和来源。要另开话题，空闲时从圆环选择「整理交接」。</p>
        <p>顶栏的场记板、场景选择与重置仅供演练。导航和设置内容为只读示意。输入仅预览，不发送、不写入。</p>
      </DialogContent>
    </Dialog>
  </div>
</template>
