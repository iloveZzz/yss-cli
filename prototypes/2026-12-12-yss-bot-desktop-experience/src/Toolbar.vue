<script setup lang="ts">
import { computed } from 'vue'
import { useRouter, type RouteLocationRaw } from 'vue-router'
import { PanelLeftClose, PanelLeft, PanelRight, Globe, Settings2, LayoutGrid } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import BotWorkspaceIcon from '@/components/BotWorkspaceIcon.vue'
import BotTopicTabs from '@/views/Bots/components/BotTopicTabs.vue'
import BotReminders from '@/views/Bots/components/BotReminders.vue'
import BotContextStatus from '@/views/Bots/components/BotContextStatus.vue'
import BotQuickModelMenu from '@/views/Bots/components/BotQuickModelMenu.vue'
import type { BotConversationView, ConversationSummary } from '@/services/workbench-bots'
import { attention, owners, assistants, members, sessions, pinned } from './catalog'
import { online } from './offline'
import type { Task } from './model'
const props = defineProps<{
  active?: Task
  devices: boolean
  wide: boolean
  desktopNav: boolean
  right: string
  busy: boolean
  blocked: (id: string) => boolean
  refresh: () => Promise<void>
}>()
const emit = defineEmits<{
  toggle: []
  overview: []
  iteration: []
  panel: [key: string]
  go: [id: string]
  start: [id: string]
  rename: [item: ConversationSummary]
  archive: [item: ConversationSummary]
  unsupported: []
}>()
const router = useRouter()
const owner = computed(() => (props.active ? owners[props.active.agent] : undefined))
const bot = computed(() => (props.active ? assistants[props.active.agent] : undefined))
const ownSessions = computed(() => sessions.value.filter((s) => s.ownerId === owner.value?.id))
const view = computed<BotConversationView | undefined>(() => {
  const item = ownSessions.value.find((s) => s.id === props.active?.id)
  if (!item) return
  return {
    conversation: {
      ...item,
      runtime: null,
      checkout: null,
      grant: null,
      draft: { version: 1, text: '', assistantId: null, needsRecipient: false },
    },
    rounds: [],
  }
})
const usage = computed(() => ({
  ratio: 0.18,
  used: 23040,
  size: 128000,
  reportedAt: new Date().toISOString(),
  model: bot.value?.settings.runtime.model || null,
  warningLevel: 'none' as const,
}))
const navTitle = computed(() =>
  !props.wide ? '打开助手与频道' : props.desktopNav ? '收起左侧菜单' : '展开左侧菜单',
)
function pin(s: ConversationSummary) {
  pinned.value = s.pinned ? pinned.value.filter((x) => x !== s.id) : [s.id, ...pinned.value]
}
async function navigate(to: RouteLocationRaw) {
  await router.push(to)
  return true
}
</script>
<template>
  <Teleport to="#workbench-topbar-left-extra">
    <Button
      v-if="!devices"
      id="bot-open-navigation"
      size="icon-sm"
      variant="ghost"
      class="bot-topbar-icon-btn topbar-no-drag"
      :aria-label="navTitle"
      :title="navTitle"
      :aria-expanded="desktopNav"
      @click="emit('toggle')"
    >
      <PanelLeftClose v-if="desktopNav" :size="15" /><PanelLeft v-else :size="15" />
    </Button>
  </Teleport>
  <Teleport to="#workbench-topbar-center">
    <div class="bot-topbar-center-wrap">
      <BotTopicTabs
        v-if="active && owner"
        class="bot-topic-bar-inline bot-topic-bar-topbar"
        :sessions="ownSessions"
        :current-id="active.id"
        :is-channel="active.agent === 3"
        :owner-id="owner.id"
        :avatar="bot?.settings.avatar"
        :channel-members="members"
        :pending="false"
        :read-only="!online"
        :session-blocked="blocked"
        @pick="emit('go', $event)"
        @create="emit('start', owner.id)"
        @pin="pin"
        @archive="emit('archive', $event)"
        @rename="emit('rename', $event)"
        @remove="emit('unsupported')"
      />
      <div v-else-if="devices" class="bot-topbar-identity">
        <Settings2 :size="16" /><span class="bot-topbar-identity-title">本机设置</span>
      </div>
      <div v-else class="bot-topbar-identity">
        <BotWorkspaceIcon class="bot-topbar-identity-icon" /><span class="bot-topbar-identity-title truncate"
          >Bot 总览</span
        ><span class="bot-topbar-identity-sub truncate">全部待办 {{ attention.length }} 项</span>
      </div>
    </div>
  </Teleport>
  <Teleport to="#workbench-topbar-right">
    <Button v-if="devices" size="sm" variant="ghost" @click="emit('overview')"><LayoutGrid />总览</Button>
    <div v-else class="bot-topbar-right-wrap">
      <BotQuickModelMenu
        v-if="bot"
        :runtime="bot.settings.runtime"
        :read-only="!online"
        @select-model="bot.settings.runtime.model = $event"
        @open-settings="emit('panel', 'settings')"
      />
      <div class="bot-topbar-status" aria-label="状态与提醒" role="group">
        <BotContextStatus
          v-if="view"
          :key="view.conversation.id"
          :view="view"
          :read-only="!online"
          :has-active-round="blocked(view.conversation.id)"
          :handoff-busy="false"
          :live-context-usage="usage"
        />
        <BotReminders
          :items="attention"
          :total="attention.length"
          :loading="busy"
          error=""
          :stale="false"
          :read-only="!online"
          :navigate="navigate"
          :refresh="refresh"
          :refresh-after-change="refresh"
        />
      </div>
      <template v-if="active">
        <Button
          size="sm"
          :variant="right === 'browser' ? 'secondary' : 'ghost'"
          class="bot-topbar-action-pill topbar-no-drag"
          :data-active="right === 'browser' || undefined"
          title="打开或收起内置受控浏览器"
          @click="emit('panel', 'browser')"
          ><Globe :size="13" /><span>浏览器</span
          ><span v-if="active.phase === 'handoff'" class="bot-top-canvas-dot" aria-label="等待人工接管"
        /></Button>
        <Button
          size="icon-sm"
          variant="ghost"
          class="bot-topbar-icon-btn topbar-no-drag"
          :data-active="right === 'settings' || undefined"
          :aria-label="active.agent === 3 ? '频道设置' : '助手设置'"
          :title="active.agent === 3 ? '频道设置' : '助手设置'"
          @click="emit('panel', 'settings')"
          ><Settings2 :size="15"
        /></Button>
      </template>
      <Button
        v-else
        size="icon-sm"
        variant="ghost"
        class="bot-topbar-icon-btn topbar-no-drag"
        aria-label="治理与协同工具"
        title="闭环基线、盯盘、协同复核与检索"
        @click="emit('iteration')"
        ><PanelRight :size="15"
      /></Button>
    </div>
  </Teleport>
</template>
