<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import { ArrowLeft, Ellipsis, LayoutGrid, MessagesSquare, UsersRound, CircleAlert, CheckCircle2, Plus, ArrowUp } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Checkbox } from '@/components/ui/checkbox'
import { Textarea } from '@/components/ui/textarea'
import { Label } from '@/components/ui/label'
import Icon from './components/WorkbenchRailIcon.vue'
import BotAssistantTemplateLibrary from './BotAssistantTemplateLibrary.vue'
import BotAssistantTemplateSheet from './BotAssistantTemplateSheet.vue'
import BotChannelSetup from './BotChannelSetup.vue'
import BotSetupConversation from './BotSetupConversation.vue'
import Pick from './Pick.vue'
import { channels, description, findTemplate, initialSetup, lead, type Scenario, type Setup } from './catalog'
import { useStudio } from './useStudio'
import bot from './bot.svg'

const studio = useStudio()
const { state, tab, project, viewing, entry, previewOnly, missingSkill, running, blocked, offline, pending, session, runtime, storageIssue } = studio
const section = ref<'setup'|'overview'>('setup')
const channelId = ref(channels[0].id)
const inspecting = ref<Scenario>()
const conversation = ref<InstanceType<typeof BotSetupConversation>>()
const conflict = ref<Setup>()
const menu = ref(false)
const warning = computed(() => previewOnly.value ? '只读预览，无法创建或修改配置。' :
  offline.value ? '当前模型不可用，请在顶部选择可用模型。已有提案仍可核对。' :
    running.value && tab.value !== 'chat' ? '搭建会话正在进行，请先到「对话搭建」完成或停止本轮。' : '')
let opener: HTMLElement | null
function inspect(item:Scenario) {
  opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
  inspecting.value = item
}
function closeInspector() {
  inspecting.value = undefined
  nextTick(() => opener?.focus({ preventScroll:true }))
}
function selectChannel(id:string) {
  channelId.value = id
  tab.value = 'channels'
  nextTick(() => document.querySelector<HTMLElement>('.presets [aria-pressed="true"]')?.focus())
}
function fill(plan?:Setup) {
  if (plan) {
    session.value.draft = description(plan)
    session.value.source = plan
  }
  conflict.value = undefined
  tab.value = 'chat'
  nextTick(() => conversation.value?.focusDraft())
}
function submit(action:'apply'|'proposal'|'draft', plan:Setup) {
  if (previewOnly.value || (blocked.value && action !== 'draft')) return
  inspecting.value = undefined
  if (action === 'draft') {
    if (session.value.draft.trim() && session.value.draft !== description(plan)) conflict.value = plan
    else fill(plan)
    return
  }
  if (action === 'proposal') {
    tab.value = 'chat'
    const id = studio.propose(plan)
    nextTick(() => conversation.value?.locate(id))
  } else studio.apply(plan)
}
function showSetup() {
  section.value = 'setup'
  tab.value = entry()
}
function back() {
  if (viewing.value) viewing.value = undefined
  else section.value = 'overview'
}
function sendFirst() {
  const entity = viewing.value
  if (!entity || !entity.draft.trim() || previewOnly.value || offline.value) return
  entity.sent.push(entity.draft.trim())
  entity.draft = ''
}
</script>

<template>
  <header class="topbar">
    <div class="row">
      <Button variant="ghost" size="icon" v-if="viewing || section !== 'overview'" aria-label="返回" @click="back"><ArrowLeft /></Button>
      <img :src="bot" alt="" />
      <h1>{{ viewing?.setup.name ?? (section === 'setup' ? '搭建助手与频道' : 'Bot 总览') }}</h1>
    </div>
    <div class="row controls">
      <span class="local"><i />本地演练</span>
      <template v-if="!viewing && section === 'setup'">
        <Pick v-model="state.host" label="搭建宿主" :options="['Pi','DSH']" :disabled="running || previewOnly"/>
        <Pick v-model="state.model" label="搭建模型" :options="['当前默认模型','magpie / group/yss','模型不可用']" :disabled="running || previewOnly" />
        <Popover v-model:open="menu">
          <PopoverTrigger as-child><Button variant="ghost" size="icon" aria-label="演练设置"><Ellipsis /></Button></PopoverTrigger>
          <PopoverContent align="end" class="demo-menu">
            <h3>演练设置</h3>
            <p>仅使用示例工程和模拟数据，在本标签页内保留会话。</p>
            <Label class="row"><Checkbox v-model="previewOnly" :disabled="running"/>只读预览</Label>
            <Label class="row"><Checkbox v-model="missingSkill"/>模拟前端技能不可用</Label>
            <Button variant="outline" :disabled="!pending.length || previewOnly" @click="studio.invalidate(); menu = false; tab = 'chat'">模拟待处理提案过期</Button>
            <Button variant="ghost" @click="section = 'overview'; menu = false">查看已创建的助手和频道</Button>
          </PopoverContent>
        </Popover>
      </template>
    </div>
  </header>
  <Tabs v-model="tab" class="studio" v-show="!viewing && section === 'setup'">
    <div class="tab-bar">
      <TabsList aria-label="搭建方式">
        <TabsTrigger value="assistants"><LayoutGrid />助手模板</TabsTrigger>
        <TabsTrigger value="channels"><UsersRound />协作频道</TabsTrigger>
        <TabsTrigger value="chat"><MessagesSquare />对话搭建
          <span class="count" v-if="pending.length" :aria-label="pending.length + ' 个待处理提案'">{{ pending.length }}</span>
          <i v-else-if="running" class="busy-dot" />
        </TabsTrigger>
      </TabsList>
    </div>
    <div v-if="warning || storageIssue" class="banner row" role="alert"><CircleAlert />{{ warning || '浏览器禁止本地存储，刷新后会话将重置。' }}</div>
    <TabsContent value="assistants" force-mount>
      <BotAssistantTemplateLibrary :read-only="previewOnly" v-model:project="project" :bots="state.bots" :disabled="blocked" :missing="missingSkill"
        @create="item => submit('apply', initialSetup(item, project, runtime, state.bots))" @inspect="inspect" @channel="selectChannel" />
    </TabsContent>
    <TabsContent value="channels" force-mount>
      <BotChannelSetup :channel-names="studio.channelNames.value" v-model:project="project" v-model:channel-id="channelId" :bots="state.bots" :runtime="runtime"
        :blocked="blocked" :read-only="previewOnly" :missing="missingSkill" @coordinator="inspect(findTemplate(lead))" @submit="submit"/>
    </TabsContent>
    <TabsContent value="chat" force-mount>
      <BotSetupConversation ref="conversation" :studio="studio" />
    </TabsContent>
  </Tabs>

  <BotAssistantTemplateSheet v-if="inspecting" :item="inspecting" :runtime="runtime" :project="project" :bots="state.bots"
    :blocked="blocked" :reason="warning" :missing="missingSkill && inspecting.id === 'frontend-engineer'" :read-only="previewOnly"
    @close="closeInspector" @submit="submit"/>
  <Dialog :open="!!conflict" @update:open="open => { if (!open) conflict = undefined }">
    <DialogContent @close-auto-focus.prevent>
      <DialogTitle>已有未发送的搭建草稿</DialogTitle>
      <DialogDescription>使用「{{ conflict?.name }}」的配置替换当前草稿？两种选择都不会发送消息。</DialogDescription>
      <div class="hint excerpt">{{ session.draft }}</div>
      <div class="row actions">
        <Button variant="outline" @click="fill()">保留原草稿</Button>
        <Button @click="fill(conflict)">替换草稿</Button>
      </div>
    </DialogContent>
  </Dialog>
  <main v-if="viewing" class="result">
    <div class="result-meta">
      <Icon :name="findTemplate(viewing.setup.template).icon"/>
      <h2>{{ viewing.setup.name }}</h2>
      <p>{{ viewing.setup.project }} · {{ viewing.setup.runtime }} · 默认只读</p>
      <div v-if="viewing.setup.members.length" class="row wrap">
        <span v-for="m in viewing.setup.members" :key="m.role" class="tag">
          {{ m.name }}{{ m.role === viewing.setup.reply ? ' · 默认答复' : '' }}{{ m.role === viewing.setup.coordinator ? ' · 协调员' : '' }}
        </span>
      </div>
      <small class="row read-only" v-if="!viewing.sent.length"><CheckCircle2 />已在演练中创建，尚未发送消息</small>
    </div>
    <div class="sent" v-for="(text,i) in viewing.sent" :key="i">{{ text }}</div>
    <div class="composer">
      <Textarea v-model="viewing.draft" aria-label="消息草稿" placeholder="输入第一条消息…" :disabled="previewOnly" />
      <div class="row spread"><small>本地模拟 · 不会执行真实任务</small>
        <Button :disabled="!viewing.draft.trim() || previewOnly || offline" @click="sendFirst">发送<ArrowUp /></Button>
      </div>
    </div>
  </main>
  <main v-else-if="section === 'overview'" class="overview page">
    <div class="row spread"><h2>本次演练创建的助手与频道</h2>
      <Button @click="showSetup"><Plus />搭建助手与频道</Button>
    </div>
    <div class="empty" v-if="!state.entities.length">暂未创建助手或频道</div>
    <Button v-for="e in state.entities" :key="e.id" variant="outline" class="sample" @click="viewing = e">
      <Icon :name="findTemplate(e.setup.template).icon"/><span>{{ e.setup.name }}<small>{{ e.setup.project }}</small></span>
    </Button>
  </main>
</template>
