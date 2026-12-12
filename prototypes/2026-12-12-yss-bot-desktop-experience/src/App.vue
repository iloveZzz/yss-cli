<script setup lang="ts">
import { computed, ref, onMounted, onBeforeUnmount, nextTick, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useMediaQuery, useWindowSize } from '@vueuse/core'
import { SplitterGroup, SplitterPanel, SplitterResizeHandle } from 'reka-ui'
import {
  WifiOff,
  ExternalLink,
  ArrowUpRight,
  Search,
  LayoutGrid,
  Laptop,
  ListTodo,
  Check,
  Settings2,
  X,
} from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs'
import { TooltipProvider } from '@/components/ui/tooltip'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog'
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from '@/components/ui/sheet'
import WorkbenchTopBar from '@/components/WorkbenchTopBar.vue'
import BotSidebar from '@/views/Bots/components/BotSidebar.vue'
import BotOverviewPanel from '@/views/Bots/components/BotOverviewPanel.vue'
import MobileDevicesSettingsPanel from '@/views/Settings/components/MobileDevicesSettingsPanel.vue'
import type { BotOverviewTarget, BotOverviewSection, ConversationSummary } from '@/services/workbench-bots'
import { taskId } from './destination'
import { online, tasks, scene, params } from './offline'
import {
  source,
  owners,
  projects,
  items,
  past,
  assistants,
  attention,
  bots,
  assistantMap,
  hidden,
  channel,
  sessions,
} from './catalog'
import { newTask, scenes, type Task } from './model'
import Toolbar from './Toolbar.vue'
import AvatarSettings from './AvatarSettings.vue'
import BotAvatar from '@/views/Bots/components/BotAvatar.vue'
import Thread from './Thread.vue'

const router = useRouter()
const route = useRoute()
const wide = useMediaQuery('(min-width: 960px)')
const { width } = useWindowSize()
const navChoice = ref<boolean>()
// 预留三栏容器 740、内边距 40、分隔栏和默认 260 的左栏。
const desktopNav = computed(() => wide.value && (navChoice.value ?? width.value >= 1041))
const sections = [
  { id: 'attention', label: '待你处理' },
  { id: 'running', label: '进行中' },
  { id: 'recent', label: '近期结果' },
]
function jumpSection(key: string) {
  const target = document.getElementById('bot-overview-' + key)
  target?.focus({ preventScroll: true })
  target?.scrollIntoView({ block: 'start' })
}
const mounted = ref(false)
const modal = ref('')
const right = ref('')
const query = ref('')
const board = ref<InstanceType<typeof BotOverviewPanel>>()
const navPanel = ref<InstanceType<typeof SplitterPanel>>()
const last = ref<Record<string, string>>({})
const id = computed(() => route.path.split('/')[2])
const active = computed(() => tasks.value.find((t) => t.id === id.value))
const devices = computed(() => route.path === '/devices' || route.path === '/settings')
const settingTabs = [
  '本机与诊断',
  'Pi 与扩展',
  '桌面控制',
  '移动设备',
  '备份与恢复',
  '存储维护',
  '工程维护',
  '研发关联',
]
const workbench = computed(() => route.path === '/workbench')
const boardView = computed(() => !active.value && !devices.value)
const bad = computed(() => !!id.value && !active.value)
const boardFilters = () => ({ bot: 'all', project: 'all', kind: 'all' })
const filters = ref(boardFilters())
const nextItem = computed(() => {
  const f = filters.value
  return attention.value.find(
    (item) =>
      item.id !== id.value &&
      (f.bot === 'all' || item.botId === f.bot) &&
      (f.project === 'all' || item.projectId === f.project) &&
      (f.kind === 'all' || item.kind === f.kind),
  )
})
const triage = ref(false)
const refreshing = ref(false)
const iterationOpen = ref(false)
const message = ref('')
let toastTimer: number
function announce(label = '离线原型仅展示此入口。') {
  message.value = label
  clearTimeout(toastTimer)
  toastTimer = window.setTimeout(() => (message.value = ''), 3400)
}
function unavailable() {
  announce()
}
function dismiss() {
  modal.value = ''
  query.value = ''
}
function toggleNav() {
  if (wide.value) navChoice.value = !desktopNav.value
  else modal.value = 'navigation'
}
function toggleRight(key: string) {
  right.value = right.value === key ? '' : key
}
async function refresh() {
  if (!online.value || refreshing.value) return
  refreshing.value = true
  await new Promise<void>((resolve) => setTimeout(resolve, 250))
  refreshing.value = false
}
let origin: { section?: BotOverviewSection; trigger?: string; scroll: number } | undefined
function visit(path: string) {
  dismiss()
  right.value = ''
  void router.push(path)
}
function overview() {
  visit('/inbox')
}
function go(value: string) {
  visit('/inbox/' + value)
}
function choose(target: BotOverviewTarget, trigger: string, section?: BotOverviewSection) {
  origin = { trigger, section, scroll: board.value?.readScroll() || 0 }
  go(taskId(target))
}
let serial = 0
function newTopic(owner: string) {
  const i = owners.findIndex((o) => o.id === owner)
  if (i < 0 || !online.value) return
  const draft = newTask('new-' + ++serial, i, tasks.value.find((t) => t.agent === i)?.project || '订单服务')
  tasks.value.unshift(draft)
  go(draft.id)
}
const renaming = ref('')
const title = ref('')
function rename(item: ConversationSummary) {
  renaming.value = item.id
  title.value = item.title
  modal.value = 'rename'
}
function changeTitle() {
  const item = tasks.value.find((t) => t.id === renaming.value)
  if (item && title.value.trim()) item.title = title.value.trim()
  dismiss()
}
function archive(item: ConversationSummary) {
  if (item.archived) hidden.value = hidden.value.filter((x) => x !== item.id)
  else {
    if (blocked(item.id)) return
    hidden.value.push(item.id)
    if (id.value === item.id) overview()
  }
}
function blocked(key: string) {
  return tasks.value.some((t) => t.id === key && !['draft', 'finished'].includes(t.phase))
}
const sideProps = computed(() => ({
  source: source.value,
  owner: active.value ? owners[active.value.agent].id : undefined,
  lastSeen: last.value,
  pending: !online.value,
  overviewActive: boardView.value,
  overviewTotal: attention.value.length,
  readOnly: !online.value,
}))
const sideActions = {
  openOverview: overview,
  openDeliveries: () => (modal.value = 'delivery'),
  pick: go,
  session: newTopic,
  fold: (f: { id: string }) => {
    const folder = source.value.catalog.folders.find((g) => g.id === f.id)
    if (folder) folder.collapsed = !folder.collapsed
  },
  moveDirect: (oid: string, folderId: string | null) => {
    const o = owners.find((x) => x.id === oid)
    if (o) o.folderId = folderId
  },
  move: unavailable,
  archive: unavailable,
  create: unavailable,
  openSetupGuide: unavailable,
  copy: unavailable,
  rename: unavailable,
  remove: unavailable,
  deleteAssistant: unavailable,
  deleteChannel: unavailable,
}
const matches = computed(() =>
  tasks.value.filter((t) =>
    (t.title + t.project + owners[t.agent].settings.name + t.summary)
      .toLowerCase()
      .includes(query.value.trim().toLowerCase()),
  ),
)
function command() {
  if (workbench.value) overview()
  query.value = ''
  modal.value = 'search'
}
function keys(event: KeyboardEvent) {
  if (
    event.isComposing ||
    event.defaultPrevented ||
    document.querySelector('[role="dialog"],[role="menu"],[role="listbox"]')
  )
    return
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault()
    command()
  }
  if (
    event.altKey &&
    event.code === 'KeyV' &&
    !event.metaKey &&
    !event.ctrlKey &&
    !(event.target as HTMLElement)?.closest('input,textarea,[contenteditable]')
  ) {
    event.preventDefault()
    baseline.value = !baseline.value
  }
  if (
    event.altKey &&
    event.code === 'KeyJ' &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.shiftKey &&
    !right.value &&
    !(event.target as HTMLElement)?.closest('input,textarea,[contenteditable]') &&
    active.value?.receipt &&
    ['question', 'write', 'window'].includes(active.value.type) &&
    !hidden.value.includes(active.value.id) &&
    nextItem.value
  ) {
    event.preventDefault()
    go(nextItem.value.id)
  }
  if (event.key === 'Escape' && right.value) right.value = ''
}
const baseline = ref(params.get('style') === 'current')
watch(baseline, (b) => (document.documentElement.dataset.design = b ? 'current' : 'updated'), {
  immediate: true,
})
function switchDesign() {
  baseline.value = !baseline.value
  dismiss()
}
function launch(key: string) {
  const url = new URL(location.href)
  url.searchParams.set('scene', key)
  url.searchParams.set('style', baseline.value ? 'current' : 'updated')
  url.hash = '/inbox/' + (key === 'history' ? 'sync' : key === 'manual' || key === 'queue' ? 'print' : 'order')
  if (url.search === location.search) {
    location.hash = url.hash
    location.reload()
  } else location.assign(url.href)
}
const isPalette = computed(() => modal.value === 'search' || workbench.value || bad.value)
function closePalette() {
  dismiss()
  if (workbench.value || bad.value) overview()
}
function manage() {
  dismiss()
  if (workbench.value) overview()
  modal.value = 'demo'
}
function itemOpen(t: Task) {
  go(t.id)
}
watch(
  () => route.path,
  async (path, prior) => {
    if (path === '/people') modal.value = 'delivery'
    if (path === '/focus') {
      void router.replace('/inbox/order')
      return
    }
    if (path === '/' && scene === 'manual') {
      void router.replace('/inbox/print')
      return
    }
    if (!path.startsWith('/inbox/') && !path.startsWith('/focus/')) right.value = ''
    if (path !== prior && prior && modal.value === 'navigation') dismiss()
    if (active.value) {
      const owner = owners[active.value.agent]
      last.value[owner.id] = active.value.id
      if (active.value.agent === 3) channel.currentId = active.value.id
    }
    document.title =
      (active.value?.title || (devices.value ? '本机设置 · 移动设备' : 'Bot 总览')) + ' · YSS 工作台'
    if (boardView.value && prior && prior !== '/' && !isPalette.value) {
      await nextTick()
      board.value?.focusPosition(origin?.section, origin?.trigger, origin?.scroll)
      origin = undefined
    }
  },
  { immediate: true },
)
onMounted(() => {
  mounted.value = true
  window.addEventListener('keydown', keys)
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', keys)
  clearTimeout(toastTimer)
})
</script>
<template>
  <TooltipProvider :delay-duration="220">
    <div class="app-shell">
      <span class="sr-only" role="status">{{ baseline ? '现有样式' : '新版样式' }}</span>
      <WorkbenchTopBar
        :conversation-workspace="true"
        :rail-collapsed="!desktopNav"
        :can-toggle-rail="false"
        :show-refresh="false"
        :refresh-busy="false"
        :refresh-disabled="false"
        :breadcrumbs="[]"
        current-title="Bot 总览"
        :is-custom-data-dir="false"
        @open-command-palette="command"
      />
      <Toolbar
        v-if="mounted"
        :active="active"
        :devices="devices"
        :desktop-nav="desktopNav"
        :wide="wide"
        :busy="refreshing"
        :right="right"
        :blocked="blocked"
        :refresh="refresh"
        @toggle="toggleNav"
        @go="go"
        @start="newTopic"
        @rename="rename"
        @archive="archive"
        @unsupported="unavailable"
        @panel="toggleRight"
        @iteration="iterationOpen = !iterationOpen"
        @overview="overview"
      />
      <div v-if="!online" class="preview-offline" role="alert">
        <WifiOff :size="14" />连接已中断，当前显示上次读取的内容。<Button
          variant="outline"
          @click="online = true"
          >恢复连接</Button
        >
      </div>
      <main class="pi-main">
        <div class="workbench-view">
          <section v-if="devices" class="settings-example">
            <Tabs model-value="移动设备" activation-mode="manual">
              <TabsList v-scroll-edges class="settings-navigation scroll-fade-x" aria-label="设置分组">
                <TabsTrigger
                  v-for="name in settingTabs"
                  :key="name"
                  :value="name"
                  :disabled="name !== '移动设备'"
                  :title="name === '移动设备' ? name : '本次仅预览移动设备'"
                  >{{ name }}</TabsTrigger
                >
              </TabsList>
              <TabsContent value="移动设备" class="min-w-0">
                <p class="settings-note">
                  离线原型 · 仅使用示例数据，请勿填写真实凭据。配对和通知不会连接外部设备。
                </p>
                <MobileDevicesSettingsPanel :active="true" />
              </TabsContent>
            </Tabs>
          </section>
          <div
            v-show="!devices"
            class="pi-workspace bot-workbench"
            :data-history="desktopNav"
            :data-settings="!!right"
          >
            <SplitterGroup class="bot-splitter-group" direction="horizontal" :keyboard-resize-by="1">
              <template v-if="desktopNav">
                <SplitterPanel
                  ref="navPanel"
                  id="bot-nav-pane"
                  :order="1"
                  class="bot-pane bot-pane-nav"
                  size-unit="px"
                  :default-size="260"
                  :min-size="200"
                  :max-size="420"
                >
                  <BotSidebar v-bind="sideProps" v-on="sideActions" />
                </SplitterPanel>
                <SplitterResizeHandle
                  class="bot-splitter"
                  aria-label="调整话题管理区宽度"
                  title="拖动调整宽度，双击恢复默认"
                  @dblclick="navPanel?.resize(260)"
                />
              </template>
              <SplitterPanel id="bot-main-pane" :order="2" class="bot-pane bot-pane-main" :min-size="35">
                <section class="pi-stage bot-stage">
                  <nav v-if="boardView" class="board-shortcuts" aria-label="定位总览分区">
                    <Button
                      v-for="sec in sections"
                      :key="sec.id"
                      size="sm"
                      variant="ghost"
                      @click="jumpSection(sec.id)"
                      >{{ sec.label }}</Button
                    >
                  </nav>
                  <BotOverviewPanel
                    v-show="boardView"
                    ref="board"
                    v-model:filters="filters"
                    v-model:triage-open="triage"
                    v-model:iteration-drawer-open="iterationOpen"
                    :items="items"
                    :archived-recent="past"
                    :triage-only="[]"
                    :read-only="!online"
                    :total-attention="attention.length"
                    :assistants="assistantMap"
                    :bots="bots"
                    :projects="projects"
                    :loading="refreshing"
                    error=""
                    :stale="false"
                    last-read-at=""
                    @open="choose"
                    @refresh="refresh"
                    @reset-filters="filters = boardFilters()"
                    @open-delegation-conversation="go"
                  />
                  <KeepAlive>
                    <Thread
                      v-if="active && !devices"
                      :key="active.id"
                      :focus-on-open="!!origin"
                      :next-item="nextItem"
                      @next="go"
                      @overview="overview"
                      :baseline="baseline"
                      :task="active"
                      :archived="hidden.includes(active.id)"
                      @settings="toggleRight('settings')"
                      @unsupported="unavailable"
                      @restore="archive(sessions.find((s) => s.id === id)!)"
                    />
                  </KeepAlive>
                </section>
              </SplitterPanel>
              <template v-if="right && active && wide">
                <SplitterResizeHandle class="bot-splitter" aria-label="调整右侧面板宽度" />
                <SplitterPanel
                  id="bot-detail-pane"
                  :order="3"
                  class="bot-pane bot-pane-settings"
                  size-unit="px"
                  :default-size="340"
                  :min-size="280"
                  :max-size="520"
                >
                  <aside class="preview-inspector">
                    <header>
                      <strong>{{
                        right === 'browser' ? '浏览器' : active.agent === 3 ? '频道设置' : '助手设置'
                      }}</strong><Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label="关闭面板"
                        @click="right = ''"
                        ><X
                      /></Button>
                    </header>
                    <template v-if="right === 'settings'">
                      <AvatarSettings :agent="active.agent" />
                      <dl class="bot-scope-facts">
                        <dt>关联工程</dt>
                        <dd>{{ active.project }}</dd>
                        <dt>{{ active.agent === 3 ? '频道成员' : '当前模型' }}</dt>
                        <dd>
                          {{
                            active.agent === 3
                              ? channel.settings.title
                              : assistants[active.agent].settings.runtime.model?.id || '默认模型'
                          }}
                        </dd>
                      </dl>
                      <p class="muted">
                        {{ active.agent === 3 ? '仅展示本频道的示例配置。' : '更换头像只在本次演练中生效。' }}
                      </p>
                    </template>
                    <template v-else
                      ><p>未打开网页</p>
                      <p class="muted">离线原型未连接受控浏览器。</p></template
                    >
                  </aside>
                </SplitterPanel>
              </template>
            </SplitterGroup>
          </div>
        </div>
      </main>
      <div v-if="message" class="preview-toast" role="status">{{ message }}</div>
    </div>
    <Sheet :open="modal === 'navigation'" @update:open="!$event && dismiss()">
      <SheetContent side="left" class="bot-nav-sheet"
        ><SheetTitle class="sr-only">助手与频道</SheetTitle
        ><SheetDescription class="sr-only">选择助手、频道或总览</SheetDescription
        ><BotSidebar v-bind="sideProps" v-on="sideActions"
      /></SheetContent>
    </Sheet>
    <Sheet :open="modal === 'delivery'" @update:open="!$event && dismiss()">
      <SheetContent side="right" class="flex w-full flex-col gap-0 p-0 sm:max-w-[820px]">
        <SheetHeader
          class="flex flex-row items-center justify-between gap-3 border-b border-border px-5 py-4 pe-12 text-start"
        >
          <div class="min-w-0 space-y-0.5">
            <SheetTitle class="text-base font-semibold">工程任务</SheetTitle>
            <SheetDescription class="text-xs">查看与推进 Bot 工程交付任务、验收记录与自治状态</SheetDescription>
          </div>
          <Button variant="ghost" size="sm" class="shrink-0 text-xs text-muted-foreground" @click="unavailable"
            ><ExternalLink :size="13" />独立页打开</Button
          >
        </SheetHeader>
        <div class="p-5 grid gap-3">
          <Button
            v-for="t in tasks.filter((t) => t.delivery)"
            :key="t.id"
            variant="outline"
            class="preview-delivery"
            @click="go(t.id)"
          >
            <span class="delivery-glyph" aria-hidden="true"></span>
            <span class="min-w-0 flex-1"
              ><strong>{{ t.title }}</strong
              ><small>{{ t.project }} · {{ t.delivery }}</small
              ><small>{{ t.summary }}</small></span
            ><ArrowUpRight />
          </Button></div
      ></SheetContent>
    </Sheet>
    <Dialog :open="isPalette" @update:open="!$event && closePalette()">
      <DialogContent class="preview-dialog">
        <DialogHeader
          ><DialogTitle>{{ bad ? '找不到原话题' : workbench ? '工作台' : '全局搜索' }}</DialogTitle
          ><DialogDescription>{{
            bad
              ? '演练中新建的话题仅在当前页面保留。'
              : workbench
                ? '离线原型仅包含 Bot 工作区与本机设置中的移动设备。'
                : '搜索示例话题、工程和助手。'
          }}</DialogDescription></DialogHeader
        >
        <Input
          v-if="!workbench && !bad"
          v-model="query"
          type="search"
          aria-label="搜索话题、工程和助手"
          placeholder="搜索话题、工程和助手…"
        />
        <div class="preview-results">
          <Button v-if="!query" variant="ghost" @click="overview"><LayoutGrid />Bot 总览</Button>
          <Button v-if="!query || '移动设备本机设置'.includes(query)" variant="ghost" @click="visit('/devices')"
            ><Laptop />本机设置 · 移动设备</Button
          >
          <Button v-if="!query && !bad" variant="ghost" @click="manage"><Settings2 />原型演练</Button>
          <template v-if="!workbench && !bad">
            <Button v-for="t in matches" :key="t.id" variant="ghost" @click="itemOpen(t)"
              ><BotAvatar v-if="!baseline" :size="22" :avatar="assistants[t.author].settings.avatar" />
              <ListTodo v-else-if="t.delivery" /><Search v-else />{{ t.title
              }}<small>{{ t.project }}</small></Button
            >
            <p
              v-if="query && !matches.length && !'移动设备本机设置'.includes(query)"
              class="muted text-center py-4"
            >
              未找到相关话题
            </p>
          </template>
        </div>
      </DialogContent>
    </Dialog>
    <Dialog :open="modal === 'demo'" @update:open="!$event && dismiss()">
      <DialogContent class="preview-dialog"
        ><DialogHeader
          ><DialogTitle>原型演练</DialogTitle
          ><DialogDescription
            >按 Option / Alt + V 在同一页切换样式。选择下方场景会重置示例数据。</DialogDescription
          ></DialogHeader
        >
        <Button variant="outline" @click="switchDesign">{{ baseline ? '查看毛毡版' : '对照现有样式' }}</Button>
        <div class="preview-results">
          <Button v-for="[key, name, note] in scenes" :key="key" variant="ghost" @click="launch(key)"
            >{{ name }}<small>{{ note }}</small
            ><Check v-if="key === scene"
          /></Button>
        </div>
      </DialogContent>
    </Dialog>
    <Dialog :open="modal === 'rename'" @update:open="!$event && dismiss()">
      <DialogContent
        ><DialogHeader
          ><DialogTitle>重命名话题</DialogTitle
          ><DialogDescription>仅在本次演练中生效。</DialogDescription></DialogHeader
        >
        <form class="flex gap-2" @submit.prevent="changeTitle">
          <Input v-model="title" aria-label="话题标题" maxlength="120" /><Button
            type="submit"
            :disabled="!title.trim()"
            >保存</Button
          >
        </form>
      </DialogContent>
    </Dialog>
    <Sheet :open="!!right && !wide && !!active" @update:open="!$event && (right = '')">
      <SheetContent
        ><SheetHeader
          ><SheetTitle>{{ right === 'browser' ? '浏览器' : '设置' }}</SheetTitle
          ><SheetDescription>{{
            right === 'browser'
              ? '离线原型未连接受控浏览器。'
              : active?.project + ' · ' + owners[active?.agent || 0].settings.name
          }}</SheetDescription></SheetHeader
        >
        <div v-if="right === 'settings' && active" class="px-4"><AvatarSettings :agent="active.agent" /></div
      ></SheetContent>
    </Sheet>
  </TooltipProvider>
</template>
