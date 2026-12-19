<script setup lang="ts">
import { Button as B } from '@/components/ui/button'
import {
  DropdownMenu as Menu,
  DropdownMenuTrigger as Trigger,
  DropdownMenuContent as Popup,
  DropdownMenuItem as Option,
  DropdownMenuSeparator as Line,
} from '@/components/ui/dropdown-menu'
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  PanelLeft,
  PanelLeftClose,
  LayoutGrid,
  ListChecks,
  Search,
  Gauge,
  ChevronDown,
  Bell,
  LayoutPanelTop,
  Settings2,
  FlaskConical,
  Check,
  Sun,
  Moon,
  RotateCcw,
} from '@lucide/vue'
import BotTopicTabs from '@/views/Bots/components/BotTopicTabs.vue'
import { workspace } from './workspace'
import { prefs, faces, type useShell } from './shell'
import { scenes } from './catalog'
const { s, open, dm, channelView } = workspace()
const props = defineProps<{ shell: ReturnType<typeof useShell> }>()
const { active, owner, team, nav, visit, step, pos, recent } = props.shell
const emit = defineEmits<{ scene: [string]; settings: []; search: [] }>()
</script>
<template>
  <header
    id="workbench-topbar"
    class="workbench-topbar"
    data-conversation="true"
    data-focused="true"
    aria-label="工作台顶栏"
  >
    <div class="topbar-leading">
      <B
        class="topbar-icon-btn"
        size="icon-sm"
        variant="ghost"
        title="返回频道消息"
        aria-label="返回频道消息"
        @click="channelView(s.room, 0)"
        ><ArrowLeft :size="15"
      /></B>
      <div class="topbar-nav-group topbar-no-drag">
        <B
          class="topbar-icon-btn topbar-history-btn"
          variant="ghost"
          size="icon-sm"
          :disabled="pos === 0"
          aria-label="后退"
          @click="step(-1)"
          ><ChevronLeft :size="14"
        /></B>
        <B
          class="topbar-icon-btn topbar-history-btn"
          variant="ghost"
          size="icon-sm"
          :disabled="pos >= recent.length - 1"
          aria-label="前进"
          @click="step(1)"
          ><ChevronRight :size="14"
        /></B>
      </div>
      <div class="topbar-slot-left">
        <B
          size="icon-sm"
          variant="ghost"
          class="bot-topbar-icon-btn"
          :data-active="nav || undefined"
          :aria-expanded="nav"
          aria-label="切换会话侧栏"
          title="切换会话侧栏"
          @click="nav = !nav"
          ><PanelLeftClose v-if="nav" /><PanelLeft v-else
        /></B>
        <B
          id="bot-nav-overview"
          variant="ghost"
          class="bot-topbar-icon-btn"
          aria-label="Bot 总览"
          title="Bot 总览"
          @click="open('about')"
          ><LayoutGrid :size="15"
        /></B>
        <B
          id="bot-nav-tasks"
          variant="ghost"
          class="bot-topbar-icon-btn"
          aria-label="全部协作事项"
          title="全部协作事项"
          @click="open('allWork')"
          ><ListChecks :size="15"
        /></B>
      </div>
    </div>
    <div class="topbar-center">
      <div class="topbar-slot-center">
        <div class="bot-topbar-center-wrap">
          <BotTopicTabs
            class="bot-topic-bar-inline bot-topic-bar-topbar"
            :sessions="[active]"
            :current-id="active.id"
            :owner-id="owner"
            :is-channel="!dm"
            :pending="false"
            :avatar="faces[s.person]"
            :channel-members="team"
            :session-blocked="() => false"
            read-only
            @pick="visit"
          />
        </div>
      </div>
    </div>
    <div class="topbar-trailing">
      <B
        size="icon-sm"
        variant="ghost"
        class="topbar-icon-btn"
        aria-label="搜索会话"
        title="搜索会话"
        @click="emit('search')"
        ><Search :size="14"
      /></B>
      <div class="topbar-slot-right">
        <div class="bot-topbar-right-wrap">
          <div class="bot-topbar-status">
            <B
              class="bot-context-trigger"
              variant="ghost"
              size="sm"
              title="本轮运行信息"
              @click="open('service')"
              ><Gauge :size="13" /><strong class="bot-context-trigger-value">{{
                s.suspended ? '离线' : '本机'
              }}</strong
              ><ChevronDown :size="12"
            /></B>
            <B
              class="bot-reminder-trigger"
              variant="ghost"
              size="icon"
              title="提醒"
              aria-label="提醒"
              @click="open('attention')"
              ><Bell :size="14"
            /></B>
          </div>
          <div class="bot-topbar-pane-segment">
            <B variant="ghost" class="bot-topbar-seg-btn" title="画布" aria-label="画布" @click="open('spec')"
              ><LayoutPanelTop :size="13" /><span class="bot-topbar-seg-label">画布</span
              ><span class="bot-topbar-seg-count">1</span></B
            >
            <B
              variant="ghost"
              class="bot-topbar-seg-btn"
              :aria-label="dm ? '助手信息' : '频道设置'"
              :title="dm ? '助手信息' : s.savedDrafts[s.room] ? '频道设置 · 有未保存的修改' : '频道设置'"
              @click="emit('settings')"
              ><Settings2 :size="13" /><span class="bot-topbar-seg-label">设置</span
              ><span
                v-if="!dm && s.savedDrafts[s.room] && s.panel !== 'settings'"
                class="editing"
                aria-label="有未保存的修改"
              ></span
            ></B>
          </div>
        </div>
      </div>
      <Menu>
        <Trigger as-child
          ><B
            variant="ghost"
            size="icon-sm"
            aria-label="演示场景"
            title="演示场景、外观与重置"
            class="topbar-icon-btn lab-trigger"
            ><FlaskConical :size="14" /><span>演示</span></B
          ></Trigger
        >
        <Popup align="end" class="lab-menu"
          ><Option v-for="[id, title] in scenes" :key="id" @select="emit('scene', id)"
            ><Check v-if="s.scene === id" /><span v-else class="size-4"></span>{{ title }}</Option
          >
          <Line /><Option @select="prefs.dark = !prefs.dark"
            ><Sun v-if="prefs.dark" /><Moon v-else />{{ prefs.dark ? '浅色外观' : '深色外观' }}</Option
          >
          <Option @select="emit('scene', s.scene)"><RotateCcw />重置当前场景</Option></Popup
        >
      </Menu>
    </div>
  </header>
</template>
