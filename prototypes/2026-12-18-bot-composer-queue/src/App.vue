<script setup lang="ts">
import { computed, ref, watch, nextTick } from 'vue'
import { useMediaQuery, useEventListener } from '@vueuse/core'
import {
  PanelLeft,
  PanelLeftClose,
  ChevronDown,
  Settings2,
  Sun,
  Moon,
  Hash,
  Check,
  RotateCcw,
  FlaskConical,
  CircleCheck,
  CircleX,
  ChevronRight,
  ChevronLeft,
  Search,
  TriangleAlert,
  ArrowLeft,
  LayoutGrid,
  ListChecks,
  Bell,
  LayoutPanelTop,
  Gauge,
  Star,
  Route,
  Plus,
  Ellipsis,
  X,
  Keyboard,
  Bot,
  Monitor,
} from '@lucide/vue'
import { Button as B } from '@/components/ui/button'
import {
  DropdownMenu as Menu,
  DropdownMenuTrigger as Trigger,
  DropdownMenuContent as Popup,
  DropdownMenuItem as Option,
  DropdownMenuSeparator as Line,
} from '@/components/ui/dropdown-menu'
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog'
import { SplitterGroup, SplitterPanel, SplitterResizeHandle, TooltipProvider } from 'reka-ui'
import BotSidebar from '@/views/Bots/components/BotSidebar.vue'
import BotTopicTabs from '@/views/Bots/components/BotTopicTabs.vue'
import BotMatterDirectory from '@/views/Bots/components/BotMatterDirectory.vue'
import BotAvatar from '@/views/Bots/components/BotAvatar.vue'
import BotChannelMembers from '@/views/Bots/components/BotChannelMembers.vue'
import {
  prefs,
  route,
  valid,
  lab,
  room,
  scenes,
  setting,
  chooseScene,
  switchRoom,
  confirm,
  selected,
  accept,
  busy,
  finish,
  storageError,
  changeId,
  toName,
  who,
  writing,
  describe,
  focusDraft,
  details,
} from './model'
import { members, roster, active, activity, source, toggleFolder, channelName } from './catalog'
import Feed from './Feed.vue'
import Composer from './Composer.vue'
import Queue from './Queue.vue'
import Preferences from './Preferences.vue'

const wide = useMediaQuery('(min-width:960px)')
const sidebar = ref(wide.value)
const panel = ref<'' | 'canvas' | 'settings'>('')
const memberDialog = ref<InstanceType<typeof BotChannelMembers>>()
const dialog = ref('')
const composer = ref<InstanceType<typeof Composer>>()
const sceneName = computed(() => scenes.find(([id]) => route.value === id)?.[1] ?? '输入设置')
const seen = Object.fromEntries(members.map((m) => [m.id, 1]).concat([['0', 1]]))
const navShortcut = ref(false)
function navigate(id: string) {
  if (!wide.value) sidebar.value = false
  if (lab.value.active !== Number(id)) switchRoom(Number(id))
  panel.value = ''
  focusDraft()
}
watch(wide, (value) => {
  sidebar.value = value
  panel.value = ''
})
watch(changeId, () => {
  panel.value = ''
  dialog.value = ''
  if (!wide.value) sidebar.value = false
})
function showSettings() {
  if (!wide.value) sidebar.value = false
  setting.value = true
}
function leaveSettings() {
  setting.value = false
  if (route.value === 'settings') chooseScene('channel')
  focusDraft()
}
function createMatter() {
  navigate('0')
  nextTick(() => composer.value?.newMatter())
}
function search() {
  sidebar.value = true
  nextTick(() => document.querySelector<HTMLInputElement>('.bot-nav-search input')?.focus())
}
function setPane(name: 'canvas' | 'settings') {
  panel.value = panel.value === name ? '' : name
  if (!wide.value) sidebar.value = false
}
useEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('[role="dialog"], [role="menu"]'))
    return
  if (setting.value) leaveSettings()
  else if (!wide.value && sidebar.value) sidebar.value = false
  else panel.value = ''
})
</script>
<template>
  <TooltipProvider>
    <div v-if="!valid" class="missing">
      <TriangleAlert />
      <h2>找不到这个演示场景</h2>
      <B @click="chooseScene('channel')">返回频道</B>
    </div>
    <div
      v-else
      class="app-shell shell"
      :data-conversation-workspace="!setting"
      :data-bot-workspace="!setting || undefined"
      data-rail-collapsed="true"
      data-project-rail-visible="false"
    >
      <header
        id="workbench-topbar"
        class="workbench-topbar"
        :data-conversation="!setting || undefined"
        data-focused="true"
        aria-label="工作台顶栏"
      >
        <div class="topbar-leading">
          <B
            v-if="setting"
            class="topbar-icon-btn"
            size="icon-sm"
            variant="ghost"
            aria-label="返回 Bot 工作区"
            title="返回 Bot 工作区"
            @click="leaveSettings"
            ><ArrowLeft :size="15"
          /></B>
          <Menu v-else v-model:open="navShortcut">
            <Trigger as-child
              ><B class="topbar-icon-btn" size="icon-sm" variant="ghost" aria-label="工作台" title="工作台"
                ><ArrowLeft :size="15" /></B
            ></Trigger>
            <Popup class="popup" align="start">
              <Option @select="showSettings"><Settings2 />本机设置 · 输入与发送</Option>
              <Option @select="navigate('0')"><Bot />返回频道消息</Option>
            </Popup>
          </Menu>
          <div class="topbar-nav-group topbar-no-drag" aria-hidden="true">
            <span class="topbar-icon-btn topbar-history-btn"><ChevronLeft :size="14" /></span>
            <span class="topbar-icon-btn topbar-history-btn"><ChevronRight :size="14" /></span>
          </div>
          <div v-if="!setting" class="topbar-slot-left">
            <B
              size="icon-sm"
              variant="ghost"
              class="bot-topbar-icon-btn"
              :data-active="sidebar || undefined"
              :aria-expanded="sidebar"
              aria-label="切换会话侧栏"
              title="切换会话侧栏"
              @click="sidebar = !sidebar"
              ><PanelLeftClose v-if="sidebar && wide" :size="15" /><PanelLeft v-else :size="15"
            /></B>
            <B
              id="bot-nav-overview"
              size="icon-sm"
              class="bot-topbar-icon-btn"
              variant="ghost"
              aria-label="Bot 总览"
              title="Bot 总览"
              @click="dialog = 'Bot 总览'"
              ><LayoutGrid :size="15"
            /></B>
            <B
              id="bot-nav-tasks"
              size="icon-sm"
              class="bot-topbar-icon-btn"
              variant="ghost"
              aria-label="协作事项"
              title="协作事项"
              @click="dialog = '协作事项'"
              ><ListChecks :size="15"
            /></B>
          </div>
        </div>
        <div class="topbar-center">
          <div v-if="!setting" class="topbar-slot-center">
            <div class="bot-topbar-center-wrap">
              <BotTopicTabs
                class="bot-topic-bar-inline bot-topic-bar-topbar"
                :sessions="[active]"
                :current-id="active.id"
                :owner-id="active.ownerId"
                :is-channel="room.channel"
                :pending="false"
                :avatar="roster[room.who].avatar"
                :channel-members="members"
                :session-blocked="() => false"
                read-only
                @pick="navigate"
              />
            </div>
          </div>
          <div v-else class="topbar-ordinary-center">
            <nav class="topbar-crumbs">
              <span class="topbar-crumb-text">工作台</span><span class="topbar-crumb-sep">/</span
              ><span class="topbar-crumb-current">本机设置</span>
            </nav>
            <span class="topbar-search-pill" aria-hidden="true"
              ><Search class="topbar-search-pill-icon" :size="13" /><span class="topbar-search-pill-text"
                >搜索工程、Spec、记忆、事项…</span
              ><kbd class="topbar-search-pill-kbd">⌘ K</kbd></span
            >
          </div>
        </div>
        <div class="topbar-trailing">
          <B
            v-if="!setting"
            size="icon-sm"
            class="topbar-icon-btn"
            variant="ghost"
            aria-label="搜索会话"
            title="搜索会话"
            @click="search"
            ><Search :size="14"
          /></B>
          <div v-if="!setting" class="topbar-slot-right">
            <div class="bot-topbar-right-wrap">
              <div class="bot-topbar-status">
                <B
                  class="bot-context-trigger"
                  variant="ghost"
                  size="sm"
                  title="本轮运行信息"
                  @click="details = true"
                  ><Gauge :size="13" /><strong class="bot-context-trigger-value">未知</strong
                  ><ChevronDown :size="12"
                /></B>
                <B
                  class="bot-reminder-trigger"
                  variant="ghost"
                  size="icon"
                  title="提醒"
                  aria-label="提醒"
                  @click="dialog = '提醒'"
                  ><Bell :size="14"
                /></B>
              </div>
              <div class="bot-topbar-pane-segment">
                <B
                  variant="ghost"
                  class="bot-topbar-seg-btn"
                  :data-active="panel === 'canvas' || undefined"
                  aria-label="画布"
                  title="画布"
                  @click="setPane('canvas')"
                >
                  <LayoutPanelTop :size="13" /><span class="bot-topbar-seg-label">画布</span
                  ><span class="bot-topbar-seg-count">0</span>
                </B>
                <B
                  variant="ghost"
                  class="bot-topbar-seg-btn"
                  :data-active="panel === 'settings' || undefined"
                  :title="room.channel ? '频道设置' : '助手设置'"
                  @click="setPane('settings')"
                >
                  <Settings2 :size="13" /><span class="bot-topbar-seg-label">设置</span>
                </B>
              </div>
            </div>
          </div>
          <span v-else class="topbar-datadir-pill"><Monitor :size="14" /> 浏览器</span>
          <Menu>
            <Trigger as-child
              ><B
                size="icon-sm"
                variant="ghost"
                class="topbar-icon-btn lab-trigger"
                aria-label="演示场景"
                :title="'演示场景 · ' + sceneName"
                ><FlaskConical :size="14" /></B
            ></Trigger>
            <Popup class="popup lab" align="end">
              <Option v-if="!setting" @select="showSettings"><Keyboard />输入与发送设置</Option>
              <Option v-else @select="leaveSettings"><ArrowLeft />返回对话</Option>
              <Option :disabled="!busy || room.state === 'waiting' || !!room.pending" @select="finish('ok')"
                ><CircleCheck />模拟完成本轮</Option
              >
              <Option :disabled="!busy || !!room.pending" @select="finish('fail')"
                ><CircleX />模拟本轮失败</Option
              >
              <Line />
              <Option v-for="[id, label] in scenes" :key="id" @select="chooseScene(id)"
                >{{ label }}<Check v-if="id === route" class="end"
              /></Option>
              <Line />
              <Option @select="prefs.dark = !prefs.dark"
                ><Sun v-if="prefs.dark" /><Moon v-else />{{ prefs.dark ? '切换浅色' : '切换深色' }}</Option
              >
              <Option @select="confirm = 'reset'"><RotateCcw />重置场景与偏好</Option>
            </Popup>
          </Menu>
        </div>
      </header>
      <Preferences v-if="setting" @back="leaveSettings" />
      <main v-show="!setting" id="main" class="pi-main">
        <div class="pi-workspace bot-workbench" :data-history="sidebar && wide" :data-settings="!!panel">
          <div
            v-if="!wide && (sidebar || panel)"
            class="backdrop"
            @click="
              () => {
                sidebar = false
                panel = ''
              }
            "
          />
          <SplitterGroup class="bot-splitter-group" direction="horizontal">
            <SplitterPanel
              v-if="sidebar"
              :order="1"
              class="bot-pane bot-pane-nav"
              id="bot-nav-pane"
              size-unit="px"
              :default-size="320"
              :min-size="200"
              :max-size="420"
            >
              <BotSidebar
                :source="source"
                :owner="active.ownerId"
                :last-seen="{}"
                :seen="seen"
                :pending="false"
                :blocked="new Set()"
                :activity="activity"
                :uncertain="false"
                @pick="navigate"
                @fold="toggleFolder"
                @create="dialog = '新建'"
                @open-setup-guide="dialog = '新建'"
                @rename="dialog = '管理分组'"
                @remove="dialog = '管理分组'"
                @move="dialog = '管理分组'"
                @move-direct="dialog = '管理分组'"
                @archive="dialog = '归档'"
                @copy="dialog = '复制助手'"
                @session="dialog = '新话题'"
              >
                <template #matters="{ query }"
                  ><BotMatterDirectory
                    :items="[]"
                    :catalog="source"
                    :query="query"
                    can-create
                    @create="createMatter"
                /></template>
              </BotSidebar>
            </SplitterPanel>
            <SplitterResizeHandle
              v-if="sidebar && wide"
              class="bot-splitter"
              aria-label="调整话题管理区宽度"
            />
            <SplitterPanel id="bot-main-pane" class="bot-pane bot-pane-main" :order="2" :min-size="35">
              <section class="pi-stage bot-stage">
                <header v-if="room.channel" class="matter-channel-bar">
                  <B id="matter-channel" size="sm" variant="ghost" @click="navigate('0')"
                    ><Hash /><span class="truncate font-semibold">{{ channelName }}</span></B
                  >
                  <div class="channel-identity">
                    <span class="channel-project truncate">cacc</span>
                    <B
                      variant="ghost"
                      class="channel-roster"
                      aria-label="频道成员与设置"
                      @click="memberDialog?.show('list')"
                    >
                      <BotAvatar
                        v-for="m in roster.slice(0, 3)"
                        :key="m.id"
                        :avatar="m.avatar"
                        :size="22"
                      /><small>+1</small>
                    </B>
                    <BotChannelMembers
                      ref="memberDialog"
                      :members="roster"
                      :channel="channelName"
                      :version="1"
                      :editable="false"
                      :save="async () => ''"
                      can-mention
                      @mention="
                        (id) => {
                          room.draft.target = Number(id) - 1
                          focusDraft()
                        }
                      "
                    />
                    <B variant="ghost" title="默认答复" @click="memberDialog?.show('member', '1')">
                      <Star class="text-amber-500" /><BotAvatar :avatar="roster[0].avatar" :size="20" /><span
                        >答复</span
                      ><b>{{ roster[0].name }}</b>
                    </B>
                    <B variant="ghost" title="新事项协调" @click="memberDialog?.show('member', '4')">
                      <Route class="text-blue-600" /><BotAvatar :avatar="roster[3].avatar" :size="20" /><span
                        >兼任协调</span
                      ><b>{{ roster[3].name }}</b>
                    </B>
                  </div>
                  <span class="flex-1" />
                  <B size="sm" variant="ghost" class="text-primary" title="新建事项" @click="createMatter"
                    ><Plus /><span class="channel-action-label">新建事项</span></B
                  >
                  <Menu
                    ><Trigger as-child
                      ><B size="sm" variant="ghost" aria-label="更多频道操作"><Ellipsis /></B
                    ></Trigger>
                    <Popup class="popup" align="end"
                      ><Option @select="memberDialog?.show('list')">频道成员与设置</Option
                      ><Option @select="setPane('settings')">频道设置</Option></Popup
                    >
                  </Menu>
                </header>
                <Feed :key="changeId" />
                <div class="bot-composer dock">
                  <div v-if="storageError" role="alert">演示缓存不可用，刷新前请保留草稿。</div>
                  <Queue v-if="room.entries.length" :key="'queue-' + changeId" />
                  <Composer ref="composer" :key="'composer-' + changeId" @settings="showSettings" />
                </div>
              </section>
            </SplitterPanel>
            <SplitterResizeHandle v-if="panel && wide" class="bot-splitter" aria-label="调整右侧面板宽度" />
            <SplitterPanel
              v-if="panel"
              :order="3"
              class="bot-pane bot-pane-settings"
              size-unit="px"
              :default-size="348"
              :min-size="270"
            >
              <aside class="bot-settings">
                <header class="bot-settings-header">
                  <h2 class="bot-settings-title">
                    {{
                      panel === 'canvas'
                        ? '画布'
                        : room.channel
                          ? '频道设置 · ' + channelName
                          : '助手设置 · ' + who.name
                    }}
                  </h2>
                  <B variant="ghost" size="icon" aria-label="关闭面板" @click="panel = ''"><X /></B>
                </header>
                <div class="bot-settings-body p-4">
                  <p v-if="panel === 'canvas'" class="muted">当前话题暂无画布。</p>
                  <template v-else>
                    <h3>{{ room.channel ? '频道成员' : '当前助手' }}</h3>
                    <div
                      v-for="m in room.channel ? roster : [roster[room.who]]"
                      :key="m.id"
                      class="rail my-3"
                    >
                      <BotAvatar :avatar="m.avatar" :size="26" />
                      <div>
                        {{ m.name }}
                        <p class="muted text-xs">{{ m.duty }}</p>
                      </div>
                    </div>
                    <B variant="outline" @click="showSettings"><Keyboard />本机设置 · 输入与发送</B>
                  </template>
                </div>
              </aside>
            </SplitterPanel>
          </SplitterGroup>
        </div>
      </main>
    </div>
    <Dialog
      :open="!!dialog"
      @update:open="
        (v) => {
          if (!v) dialog = ''
        }
      "
    >
      <DialogContent class="modal">
        <DialogTitle>{{ dialog }}</DialogTitle>
        <DialogDescription v-if="dialog === '提醒'">{{
          room.pending ? '原请求待核对' : room.state === 'waiting' ? '本轮有一条待审批请求' : '没有新提醒'
        }}</DialogDescription>
        <DialogDescription v-else-if="dialog === '协作事项'">当前频道暂无未结事项。</DialogDescription>
        <DialogDescription v-else-if="dialog === 'Bot 总览'"
          >{{ channelName }} · 4 位助手 · {{ room.entries.length }} 条待发送</DialogDescription
        >
        <DialogDescription v-else>此原型仅演示输入与消息排队，未连接工作台管理服务。</DialogDescription>
        <B
          v-if="dialog === '协作事项'"
          @click="
            () => {
              dialog = ''
              createMatter()
            }
          "
          ><Plus />新建事项</B
        >
        <B v-else @click="dialog = ''">返回对话</B>
      </DialogContent>
    </Dialog>
    <Dialog v-model:open="details"
      ><DialogContent class="modal info">
        <DialogTitle>本轮运行信息</DialogTitle>
        <DialogDescription>当前输入偏好不会改变生效中的权限。</DialogDescription>
        <p>cacc · {{ who.name }} · {{ room.host }}</p>
        <p>
          {{
            room.locked
              ? '写入已暂停'
              : room.state === 'waiting'
                ? '等待你审批文件写入'
                : '权限待核对 · 仅模拟只读分析'
          }}
        </p>
        <p>追加只对原助手生效。排队发送时会重新核对接手人和权限。</p>
        <B class="primary end" @click="details = false">知道了</B>
      </DialogContent></Dialog
    >
    <Dialog
      :open="!!confirm"
      @update:open="
        (v) => {
          if (!v) confirm = ''
        }
      "
    >
      <DialogContent class="modal confirm" @close-auto-focus.prevent="focusDraft">
        <DialogTitle>{{
          confirm === 'reset'
            ? '重置当前演示？'
            : confirm === 'run'
              ? '确认继续这条消息？'
              : '中止当前任务并发送？'
        }}</DialogTitle>
        <DialogDescription v-if="confirm === 'reset'"
          >清空当前场景的模拟消息和草稿，并恢复默认输入偏好。其他场景的消息不变。</DialogDescription
        >
        <template v-else>
          <DialogDescription v-if="confirm === 'interrupt'"
            >将停止{{ who.name }}的当前任务。已完成的操作无法撤销。{{
              room.state === 'waiting' ? '当前审批卡将失效。' : ''
            }}确认停止后才会发送新消息。</DialogDescription
          >
          <DialogDescription v-else-if="writing(selected ?? room.draft)"
            >按生成任务继续，原轮的许可不沿用。写入前将另行申请。</DialogDescription
          >
          <DialogDescription v-else>本次只读，原任务的写入许可不会沿用。当前草稿保持不变。</DialogDescription>
          <div class="review">
            <strong
              >{{
                toName(selected ?? room.draft) === '频道分配'
                  ? confirm === 'interrupt'
                    ? who.name
                    : 'Java 后端（频道建议）'
                  : toName(selected ?? room.draft)
              }}
              · cacc · {{ writing(selected ?? room.draft) ? '生成任务，写入需批准' : '只读' }}</strong
            >
            <p>{{ describe(selected ?? room.draft) }}</p>
            <img v-if="(selected ?? room.draft).pic" :src="(selected ?? room.draft).pic" alt="待发图片" />
          </div>
        </template>
        <div class="rail">
          <span class="spacer" /><B variant="outline" @click="confirm = ''">取消</B>
          <B :class="confirm === 'run' ? 'primary' : 'danger'" @click="accept">{{
            confirm === 'reset'
              ? '确认重置'
              : confirm === 'run'
                ? writing(selected ?? room.draft)
                  ? '继续生成任务'
                  : '确认只读发送'
                : '确认中止并发送'
          }}</B>
        </div>
      </DialogContent>
    </Dialog>
  </TooltipProvider>
</template>
