<script setup lang="ts">
import { computed, onMounted, nextTick, watch } from 'vue'
import { Button as B } from '@/components/ui/button'
import {
  DropdownMenu as Menu,
  DropdownMenuTrigger as Trigger,
  DropdownMenuContent as Popup,
  DropdownMenuItem as Option,
} from '@/components/ui/dropdown-menu'
import {
  Hash,
  Ellipsis,
  Layers,
  Monitor,
  Plus,
  Folder,
  Save,
  X,
  ChevronRight,
  ClipboardCheck,
  Settings2,
  Bell,
  History,
} from '@lucide/vue'
import { SplitterGroup, SplitterPanel, SplitterResizeHandle } from 'reka-ui'
import { useWindowSize, useEventListener } from '@vueuse/core'
import BotSidebar from '@/views/Bots/components/BotSidebar.vue'
import WorkbenchHeader from './WorkbenchHeader.vue'
import { provideWorkspace } from './workspace'
import { useShell } from './shell'
import { states, closed, needsMe, matchesWork, type Work } from './catalog'
import Face from './Face.vue'
import DirectBar from './DirectBar.vue'
import Thread from './Thread.vue'
import Settings from './Settings.vue'
import Dialogs from './Dialogs.vue'
const props = defineProps<{ scene: string }>()
const emit = defineEmits<{ scene: [string] }>()
const w = provideWorkspace(props.scene)
const { s, dm, room, work, works, open, channelView, close } = w
const shell = useShell(w)
const { nav, owner, activity, source, visit, folded, seen } = shell
const { width } = useWindowSize()
const wide = computed(() => width.value >= 960)
const drawer = computed(() => s.panel === 'settings' && width.value < 1280)
const dock = computed(() => s.panel === 'settings' && !drawer.value)
const remaining = computed(() => works.value.filter((t) => !closed(t)))
const shortcuts = (query: string) =>
  query.trim()
    ? works.value.filter((t) => matchesWork(t, query))
    : remaining.value.filter(needsMe).slice(0, 2)
function goTo(t: Work) {
  w.jump(t)
  if (!wide.value) nav.value = false
}
const last = computed(() => work.value ?? s.current.find((t) => !closed(t)))
function search() {
  nav.value = true
  nextTick(() => document.querySelector<HTMLInputElement>('.bot-catalog input[type=search]')?.focus())
}
function setup() {
  if (dm.value) open('assistant')
  else if (s.panel === 'settings') close()
  else open('settings')
}
function newRoom(kind: string) {
  open(kind === 'channel' ? 'new' : 'about')
}
function menu() {
  open('about')
}
function compose() {
  if (!wide.value) nav.value = false
  w.compose()
}
watch(
  () => s.composing,
  (active) => {
    if (active)
      nextTick(() =>
        requestAnimationFrame(() =>
          document.querySelector<HTMLTextAreaElement>('textarea[aria-label="输入消息"]')?.focus(),
        ),
      )
  },
)
// Retain the active form control when the dock changes to a sheet or back.
watch(dock, () => {
  if (s.panel !== 'settings') return
  const el = document.activeElement as HTMLElement | null
  const id = el?.id
  const name = el?.closest('#channel-form') ? el?.getAttribute('aria-label') : null
  if (!id && !name) return
  nextTick(() =>
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        if (s.panel !== 'settings') return
        const focus = id
          ? document.getElementById(id)
          : document.querySelector<HTMLElement>('#channel-form [aria-label="' + CSS.escape(name!) + '"]')
        focus?.focus()
      }),
    ),
  )
})
watch(
  () => s.panel,
  (current, old) => {
    if (old === 'settings' && !current && width.value >= 1280) {
      nextTick(() =>
        document.querySelector<HTMLElement>('button[aria-label="频道设置"]')?.focus({ preventScroll: true }),
      )
    }
    if (
      current === 'settings' &&
      width.value >= 1280 &&
      old !== 'settings' &&
      !(props.scene === 'settings' && document.activeElement === document.body)
    ) {
      nextTick(() =>
        document
          .getElementById(old === 'skills' ? 'member-search' : 'room-name')
          ?.focus({ preventScroll: true }),
      )
    }
  },
)
function roster() {
  if (s.panel !== 'settings') open('settings')
  nextTick(() => requestAnimationFrame(() => document.getElementById('member-search')?.focus()))
}
onMounted(() => {
  if (props.scene === 'settings') open('settings')
  if (props.scene === 'matters') open('work')
})
watch(wide, (a) => (nav.value = a))
watch(
  () => s.panel,
  (v) => {
    if (v && !wide.value) nav.value = false
  },
)
useEventListener(window, 'keydown', (e) => {
  if (e.key === 'Escape' && dock.value && !document.querySelector('[data-slot=select-content]')) close()
  if (e.key === 'Escape' && !wide.value && !s.panel) nav.value = false
})
</script>
<template>
  <div v-if="s.minimized" class="empty">
    <Monitor />
    <h2>已模拟关闭聊天窗口</h2>
    <p>
      {{ s.suspended ? '服务已中断' : '本机服务在线' }} ·
      {{
        last
          ? last.status === 'run' && !last.bg
            ? '仅获前台许可，等待返回'
            : states[last.status]
          : '当前没有在办工作'
      }}
    </p>
    <p v-if="last?.bg && last.status === 'run' && !s.suspended">本次允许在后台继续。可以留在这里观察结果。</p>
    <B @click="s.minimized = false">返回对话</B>
  </div>
  <div
    v-else
    class="app-shell shell"
    data-conversation-workspace="true"
    data-bot-workspace="true"
    data-rail-collapsed="true"
    data-project-rail-visible="false"
  >
    <WorkbenchHeader :shell="shell" @scene="(id) => emit('scene', id)" @settings="setup" @search="search" />
    <main id="main" class="pi-main">
      <div class="pi-workspace bot-workbench" :data-history="nav && wide" :data-settings="dock">
        <div v-if="!wide && nav" class="backdrop" @click="nav = false" />
        <SplitterGroup class="bot-splitter-group" direction="horizontal">
          <SplitterPanel
            v-if="nav"
            id="bot-nav-pane"
            :order="1"
            class="bot-pane bot-pane-nav"
            size-unit="px"
            :default-size="Math.max(310, Math.min(420, width / 8 + 160))"
            :min-size="200"
            :max-size="420"
          >
            <BotSidebar
              :source="source"
              :owner="owner"
              :last-seen="{}"
              :seen="seen"
              :blocked="new Set()"
              :pending="false"
              :activity="activity"
              :uncertain="false"
              @pick="visit"
              @fold="folded = !folded"
              @create="newRoom"
              @open-setup-guide="open('new')"
              @rename="menu"
              @remove="menu"
              @move="menu"
              @move-direct="menu"
              @archive="menu"
              @copy="menu"
              @session="menu"
            >
              <template #matters="{ query }">
                <div v-if="!dm" class="demo-list">
                  <B variant="ghost" size="sm" @click="open('work')"
                    ><span>协作事项 · {{ remaining.length }} 未结</span><ChevronRight :size="14"
                  /></B>
                  <B variant="ghost" size="icon-sm" aria-label="新交办" title="新交办" @click="compose"
                    ><Plus :size="14"
                  /></B>
                  <template v-if="shortcuts(query).length">
                    <B
                      v-for="a in shortcuts(query)"
                      :key="a.id"
                      class="matter-shortcut"
                      variant="ghost"
                      :aria-current="a.id === work?.id ? 'true' : undefined"
                      @click="goTo(a)"
                    >
                      <span class="truncate">{{ a.title }} · 第 {{ a.version }} 版</span
                      ><span>{{ states[a.status] }}</span>
                    </B>
                  </template>
                </div>
              </template>
            </BotSidebar>
          </SplitterPanel>
          <SplitterResizeHandle v-if="wide && nav" class="bot-splitter" aria-label="调整话题管理区宽度" />
          <SplitterPanel id="bot-main-pane" class="bot-pane bot-pane-main" :order="2" :min-size="35">
            <section class="pi-stage bot-stage">
              <header v-if="!dm" class="matter-channel-bar">
                <B
                  id="matter-channel"
                  size="sm"
                  variant="ghost"
                  title="返回频道消息"
                  @click="channelView(s.room, 0)"
                  ><Hash /><span class="truncate font-semibold">{{ room.title }}</span></B
                >
                <div class="channel-identity">
                  <span class="channel-project truncate">{{ room.project || '仅讨论' }}</span>
                  <B
                    variant="ghost"
                    class="channel-roster"
                    aria-label="频道成员与设置"
                    title="频道成员与设置"
                    @click="roster"
                  >
                    <Face v-for="i in room.team.slice(0, 3)" :key="i" :person="i" :size="22" /><small
                      v-if="room.team.length > 3"
                      >+{{ room.team.length - 3 }}</small
                    >
                  </B>
                </div>
                <span class="flex-1" />
                <B
                  size="sm"
                  variant="ghost"
                  class="channel-switch"
                  aria-label="查看工作"
                  @click="open('work')"
                  ><Layers /><span class="truncate">{{
                    work
                      ? work.title +
                        (works.some((a) => a.title === work?.title && a.id !== work?.id)
                          ? ' · 第 ' + work.version + ' 版'
                          : '')
                      : '协作事项 · ' + works.length
                  }}</span></B
                >
                <Menu
                  ><Trigger as-child
                    ><B size="sm" variant="ghost" aria-label="更多频道操作"><Ellipsis /></B
                  ></Trigger>
                  <Popup align="end"
                    ><Option @select="setup"><Settings2 />频道设置</Option>
                    <Option v-if="s.room === 0" @select="open('subscription')"><Bell />订阅新版差异</Option>
                    <Option @select="compose"><Plus />新交办</Option>
                    <Option @select="open('new')"><Plus />新建频道</Option>
                    <Option @select="open('history')"><History />变更记录</Option>
                  </Popup>
                </Menu>
              </header>
              <DirectBar v-else />
              <Thread />
            </section>
          </SplitterPanel>
          <SplitterResizeHandle v-if="dock" class="bot-splitter" aria-label="调整设置宽度" />
          <SplitterPanel
            v-if="dock"
            id="bot-settings-pane"
            :order="3"
            class="bot-pane bot-pane-settings"
            size-unit="px"
            :default-size="Math.min(520, Math.round(width * 0.1875 + 140))"
            :min-size="280"
            :max-size="520"
          >
            <aside class="bot-settings" aria-label="频道设置">
              <header class="bot-settings-header">
                <h2 class="bot-settings-title flex min-w-0 flex-1 items-center gap-2">
                  <Face :group="room.team" :size="30" /><span class="min-w-0"
                    ><small>频道设置</small><strong class="truncate">{{ room.title }}</strong></span
                  >
                </h2>
                <B
                  size="icon-sm"
                  variant="ghost"
                  title="核对成员能力"
                  aria-label="核对成员能力"
                  @click="open('skills')"
                  ><ClipboardCheck
                /></B>
                <B
                  size="icon-sm"
                  variant="ghost"
                  title="项目范围"
                  aria-label="项目范围"
                  @click="open('scope')"
                  ><Folder
                /></B>
                <B size="icon-sm" type="submit" form="channel-form" aria-label="保存" title="保存"
                  ><Save
                /></B>
                <B size="icon-sm" variant="ghost" aria-label="关闭设置" @click="close"><X /></B>
              </header>
              <Settings docked />
            </aside>
          </SplitterPanel>
        </SplitterGroup>
      </div>
    </main>
    <Dialogs v-if="!dock" />
  </div>
</template>
