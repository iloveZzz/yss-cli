<script setup lang="ts">
import { navigateTabs, vManualTabs } from '@/hooks/useManualTabs'
import { reduced } from '@/features/appearance'
import { layoutRect } from '@/lib/layout-geometry'
import { computed, nextTick, shallowRef, useTemplateRef, watch } from 'vue'
import { useElementSize, useResizeObserver } from '@vueuse/core'
import { Archive, ChevronDown, GitBranch, PencilLine, Pin, PinOff, Plus, RotateCcw, Search, Trash2 } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from '@/components/ui/context-menu'
import type { Assistant, BotAvatarChoice, ConversationSummary } from '@/services/workbench-bots'
import BotAvatar from './BotAvatar.vue'
import BotChannelAvatar from './BotChannelAvatar.vue'

const props = defineProps<{
  sessions: ConversationSummary[]
  currentId?: string
  isChannel: boolean
  ownerId?: string
  avatar?: BotAvatarChoice
  channelMembers?: Assistant[]
  ownerArchived?: boolean
  pending: boolean
  readOnly?: boolean
  cleanable?: boolean
  hasTraces?: boolean
  sessionBlocked: (id: string) => boolean
}>()

const emit = defineEmits<{
  pick: [id: string]
  create: []
  clearHistory: []
  showTraces: []
  pin: [session: ConversationSummary]
  rename: [session: ConversationSummary, trigger: HTMLElement | undefined]
  archive: [session: ConversationSummary]
  remove: [session: ConversationSummary, trigger: HTMLElement | undefined]
}>()

const trackRef = useTemplateRef<HTMLElement>('trackRef')
// Measure the app's actual control widths. CSS zoom and the native title bar
// both change the space left for the topic label without a viewport resize.
const bar = computed(() => trackRef.value?.closest<HTMLElement>('#workbench-topbar'))
const { width: available } = useElementSize(bar)
const { width: leading } = useElementSize(() => bar.value?.querySelector<HTMLElement>('.topbar-leading'))
const { width: actions } = useElementSize(() => bar.value?.querySelector<HTMLElement>('.topbar-trailing'))
// Wrapping also resizes the observed top bar. Commit the new row count
// outside the observer delivery cycle and discard superseded measurements.
const wrapTopics = shallowRef(false)
watch(() => available.value > 0 && available.value - leading.value - actions.value < 190,
  (wrap, _, onCleanup) => {
    if (wrapTopics.value === wrap) return
    const frame = requestAnimationFrame(() => { wrapTopics.value = wrap })
    onCleanup(() => cancelAnimationFrame(frame))
  })
const managerOpen = shallowRef(false)
const query = shallowRef('')
const managerTab = shallowRef<'active' | 'archived'>('active')
const openMenuId = shallowRef<string>()
let triggerEl: HTMLElement | undefined
let restoreFocus = false

function formatShortTime(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const now = new Date()
  const sameDay = date.getFullYear() === now.getFullYear()
    && date.getMonth() === now.getMonth()
    && date.getDate() === now.getDate()
  const hh = String(date.getHours()).padStart(2, '0')
  const mm = String(date.getMinutes()).padStart(2, '0')
  if (sameDay) return `${hh}:${mm}`
  return `${date.getMonth() + 1}/${date.getDate()} ${hh}:${mm}`
}

function sortSessions(rows: ConversationSummary[]): ConversationSummary[] {
  return [...rows].sort((a, b) => {
    const pinDiff = Number(Boolean(b.pinned && !b.archived)) - Number(Boolean(a.pinned && !a.archived))
    if (pinDiff !== 0) return pinDiff
    if (a.pinned && b.pinned && !a.archived && !b.archived) {
      const pinnedAtDiff = String(b.pinnedAt ?? '').localeCompare(String(a.pinnedAt ?? ''))
      if (pinnedAtDiff !== 0) return pinnedAtDiff
    }
    return String(b.createdAt).localeCompare(String(a.createdAt))
  })
}

const activeSessions = computed(() => sortSessions(props.sessions.filter(item => !item.archived)))
const archivedSessions = computed(() => sortSessions(props.sessions.filter(item => item.archived)))

const visibleTabs = computed(() => {
  const list = [...activeSessions.value]
  if (props.currentId) {
    const currentArchived = archivedSessions.value.find(item => item.id === props.currentId)
    if (currentArchived) list.push(currentArchived)
  }
  return list
})

const filteredActive = computed(() => {
  const term = query.value.trim().toLocaleLowerCase()
  if (!term) return activeSessions.value
  return activeSessions.value.filter(item => item.title.toLocaleLowerCase().includes(term))
})

const filteredArchived = computed(() => {
  const term = query.value.trim().toLocaleLowerCase()
  if (!term) return archivedSessions.value
  return archivedSessions.value.filter(item => item.title.toLocaleLowerCase().includes(term))
})

const filteredPinned = computed(() => filteredActive.value.filter(item => item.pinned))
const filteredRegular = computed(() => filteredActive.value.filter(item => !item.pinned))

const canManageItem = computed(() => !props.ownerArchived && !props.readOnly && !props.isChannel)

const focusedId = shallowRef<string>()
const tabStop = computed(() => focusedId.value ?? visibleTabs.value.find(item => item.id === props.currentId)?.id ?? visibleTabs.value[0]?.id)

// Scroll only the topic strip. Native scrollIntoView can also move its hosts.
function revealTopic(tab?: Element | null, animate = false) {
  const track = trackRef.value
  const item = tab ?? track?.querySelector<HTMLElement>('[data-active]')
  if (!track || !item || track.scrollWidth <= track.clientWidth) return
  const bounds = layoutRect(track)
  const rect = layoutRect(item)
  const delta = rect.left < bounds.left || rect.width > bounds.width
    ? rect.left - bounds.left : Math.max(0, rect.right - bounds.right)
  // An already visible target must also stop an earlier smooth scroll.
  track.scrollTo({ left: track.scrollLeft + delta, behavior: animate && delta && !reduced.value ? 'smooth' : 'instant' })
}

const topicOrder = computed(() => visibleTabs.value.map(item => item.id).join('\0'))
// Moving a keyed tab during pinning can make the browser drop its focus.
watch(topicOrder, async () => {
  const control = document.activeElement
  if (!(control instanceof HTMLButtonElement) || !trackRef.value?.contains(control)) return
  await nextTick()
  if (document.activeElement === document.body && control.isConnected && !control.disabled) {
    control.focus({ preventScroll: true })
    revealTopic(control.closest('.bot-topic-tab'))
  }
})
watch([trackRef, () => props.currentId, topicOrder, reduced], ([track, id], [previous, oldId]) => {
  revealTopic(null, track === previous && !!oldId && id !== oldId)
}, { flush: 'post' })
useResizeObserver(trackRef, () => revealTopic(trackRef.value?.querySelector('.bot-topic-tab:focus-within')))

function navigateTopics(event: KeyboardEvent) {
  const target = navigateTabs(event)
  if (target) revealTopic(target.closest('.bot-topic-tab'))
}

watch(managerOpen, (open) => {
  if (open) {
    query.value = ''
    managerTab.value = archivedSessions.value.some(item => item.id === props.currentId) ? 'archived' : 'active'
  }
})

// Pin and archive disable their trigger while saving. Keep focus in this
// popover, including when the row moves between groups or leaves the list.
function focusManagerRow(event: MouseEvent) {
  const control = event.currentTarget
  if (control instanceof HTMLButtonElement && control === document.activeElement)
    control.closest('.bot-topic-popover-row')?.querySelector<HTMLElement>('.bot-topic-popover-main')?.focus({ preventScroll: true })
}

watch([filteredActive, filteredArchived], async () => {
  if (!managerOpen.value) return
  const row = document.activeElement?.closest<HTMLElement>('[data-topic-row]')
  const panel = row?.closest('.bot-topic-popover')
  if (!row || !panel) return
  const selector = '.bot-topic-popover-main'
  const index = Array.from(panel.querySelectorAll(selector)).findIndex(el => row.contains(el))
  await nextTick()
  if (!managerOpen.value || !panel.isConnected || document.activeElement !== document.body) return
  const rows = panel.querySelectorAll<HTMLElement>(selector)
  const target = panel.querySelector<HTMLElement>(`[data-topic-row="${CSS.escape(row.dataset.topicRow!)}"] ${selector}`) ??
    rows[Math.min(index, rows.length - 1)] ?? panel.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')
  target?.focus()
})

function onTrackWheel(event: WheelEvent) {
  const track = trackRef.value
  if (event.ctrlKey || event.metaKey || !track || track.scrollWidth <= track.clientWidth) return
  if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) {
    if (event.deltaY < 0 ? track.scrollLeft <= 0 : track.scrollLeft + track.clientWidth >= track.scrollWidth - 1) return
    event.preventDefault()
    track.scrollLeft += event.deltaY
  }
}

function rememberTrigger(event: Event) {
  if (event.currentTarget instanceof HTMLElement) triggerEl = event.currentTarget
}

function restoreTrigger(event: Event) {
  if (!restoreFocus) return
  restoreFocus = false
  event.preventDefault()
  triggerEl?.focus({ preventScroll: true })
}

function openMenuWithKeyboard(id: string, event: KeyboardEvent) {
  if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return
  event.preventDefault()
  rememberTrigger(event)
  openMenuId.value = id
}

function pickFromManager(id: string) {
  managerOpen.value = false
  emit('pick', id)
}

function pinFromTab(item: ConversationSummary, event: MouseEvent) {
  // The pin button is disabled while saving. Keep keyboard focus on its topic.
  const button = event.currentTarget
  if (button instanceof HTMLButtonElement && button === document.activeElement) {
    button.closest('.bot-topic-tab')?.querySelector<HTMLElement>('[role="tab"]')?.focus({ preventScroll: true })
  }
  emit('pin', item)
}
</script>

<template>
  <div class="bot-topic-bar" :data-wrap-topics="wrapTopics || undefined" role="region" aria-label="话题切换栏">
    <div ref="trackRef" class="bot-topic-track" role="tablist" aria-label="当前话题列表" @wheel="onTrackWheel"
      @keydown="navigateTopics" @focusout="focusedId = undefined">
      <template v-for="item in visibleTabs" :key="item.id">
        <ContextMenu :open="openMenuId === item.id" @update:open="openMenuId = $event ? item.id : undefined">
          <ContextMenuTrigger as-child>
            <div
              class="bot-topic-tab"
              :data-topic-id="item.id"
              :data-active="item.id === currentId || undefined"
              :data-pinned="(item.pinned && !item.archived) || undefined"
              :data-archived="item.archived || undefined"
              :data-menu-open="openMenuId === item.id || undefined"
              @focusin="focusedId = item.id"
            >
              <button
                type="button"
                role="tab"
                class="bot-topic-tab-main"
                :aria-selected="item.id === currentId"
                :tabindex="item.id === tabStop ? 0 : -1"
                :title="item.title"
                @click="emit('pick', item.id)"
                @pointerdown="rememberTrigger"
                @contextmenu="rememberTrigger"
                @keydown="openMenuWithKeyboard(item.id, $event)"
              >
                <span class="bot-topic-tab-avatar" aria-hidden="true">
                  <BotChannelAvatar v-if="isChannel && channelMembers?.length" :members="channelMembers" :size="18" />
                  <BotAvatar v-else :avatar="avatar" :identity="ownerId" :size="18" />
                </span>
                <Pin v-if="item.pinned && !item.archived" :size="11" class="bot-topic-tab-icon" data-kind="pin" aria-hidden="true" />
                <GitBranch v-else-if="item.isBranch" :size="11" class="bot-topic-tab-icon" data-kind="branch" aria-hidden="true" />
                <span class="bot-topic-tab-title">{{ item.title }}</span>
                <span v-if="item.archived" class="bot-topic-archived-pill">{{ isChannel ? '历史' : '已归档' }}</span>
              </button>
              <div v-if="canManageItem" class="bot-topic-tab-actions">
                <button
                  v-if="!item.archived"
                  type="button"
                  class="bot-topic-mini-btn"
                  :tabindex="item.id === tabStop ? 0 : -1"
                  :data-pinned="item.pinned || undefined"
                  :disabled="pending || sessionBlocked(item.id)"
                  :aria-label="item.pinned ? '取消置顶话题' : '置顶话题'"
                  :aria-pressed="Boolean(item.pinned)"
                  :title="item.pinned ? '取消置顶' : '置顶话题'"
                  @click.stop="pinFromTab(item, $event)"
                >
                  <Pin :size="12" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  class="bot-topic-mini-btn"
                  :tabindex="item.id === tabStop ? 0 : -1"
                  :disabled="pending || sessionBlocked(item.id)"
                  :aria-label="item.archived ? '恢复话题' : '归档话题'"
                  :title="item.archived ? '恢复话题' : '归档话题'"
                  @click.stop="emit('archive', item)"
                >
                  <RotateCcw v-if="item.archived" :size="12" aria-hidden="true" />
                  <Archive v-else :size="12" aria-hidden="true" />
                </button>
              </div>
            </div>
          </ContextMenuTrigger>
          <ContextMenuContent v-if="!isChannel && (!ownerArchived || item.archived)" :aria-label="item.title + ' 话题操作'"
            @escape-key-down="restoreFocus = true" @close-auto-focus="restoreTrigger">
            <ContextMenuItem v-if="canManageItem && !item.archived" :disabled="pending || sessionBlocked(item.id)" @select="emit('pin', item)">
              <PinOff v-if="item.pinned" aria-hidden="true" /><Pin v-else aria-hidden="true" />
              {{ item.pinned ? '取消置顶' : '置顶话题' }}
            </ContextMenuItem>
            <ContextMenuItem v-if="canManageItem && !item.archived" :disabled="pending || sessionBlocked(item.id)" @select="emit('rename', item, triggerEl)">
              <PencilLine aria-hidden="true" />重命名话题
            </ContextMenuItem>
            <ContextMenuItem v-if="canManageItem" :disabled="pending || sessionBlocked(item.id)" @select="emit('archive', item)">
              <RotateCcw v-if="item.archived" aria-hidden="true" /><Archive v-else aria-hidden="true" />
              {{ item.archived ? '恢复话题' : '归档话题' }}
            </ContextMenuItem>
            <template v-if="item.id === currentId && cleanable">
              <ContextMenuItem v-if="hasTraces" @select="emit('showTraces')">查看保留的执行追踪</ContextMenuItem>
              <ContextMenuItem variant="destructive" :disabled="pending" @select="emit('clearHistory')">
                <Trash2 aria-hidden="true" />清空当前话题聊天记录
              </ContextMenuItem>
            </template>
            <ContextMenuItem v-if="item.archived && !readOnly" variant="destructive" :disabled="pending" @select="emit('remove', item, triggerEl)">
              <Trash2 aria-hidden="true" />删除话题
            </ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>
      </template>
    </div>

    <div class="bot-topic-controls">
      <Button
        v-if="!ownerArchived && !readOnly"
        type="button"
        variant="ghost"
        size="icon-sm"
        class="bot-topic-ctrl-btn"
        :disabled="pending"
        aria-label="新建话题"
        title="新建话题"
        @click="emit('create')"
      >
        <Plus :size="15" aria-hidden="true" />
      </Button>

      <Popover v-model:open="managerOpen">
        <PopoverTrigger as-child>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            class="bot-topic-ctrl-btn"
            :aria-label="isChannel ? '全部与历史话题' : '全部与已归档话题'"
            :title="isChannel ? '全部与历史话题' : '全部与已归档话题'"
          >
            <ChevronDown :size="15" aria-hidden="true" />
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" :side-offset="8" class="bot-topic-popover">
          <div class="bot-topic-popover-head">
            <div class="bot-topic-popover-title">
              <strong>{{ isChannel ? '频道话题' : '全部话题' }}</strong>
            </div>
            <div class="bot-topic-popover-tabs" role="tablist" aria-label="话题状态筛选" v-manual-tabs>
              <button
                type="button"
                role="tab"
                class="bot-topic-popover-tab"
                :aria-selected="managerTab === 'active'"
                :data-active="managerTab === 'active' || undefined"
                @click="managerTab = 'active'"
              >
                <span>活跃</span>
                <span class="tabular-nums">{{ activeSessions.length }}</span>
              </button>
              <button
                type="button"
                role="tab"
                class="bot-topic-popover-tab"
                :aria-selected="managerTab === 'archived'"
                :data-active="managerTab === 'archived' || undefined"
                @click="managerTab = 'archived'"
              >
                <span>{{ isChannel ? '历史' : '归档' }}</span>
                <span class="tabular-nums">{{ archivedSessions.length }}</span>
              </button>
            </div>
          </div>

          <div v-if="cleanable && !isChannel && managerTab === 'active'" class="flex flex-wrap items-center justify-end gap-1 px-2">
            <Button v-if="hasTraces" size="sm" variant="ghost" @click="managerOpen = false; emit('showTraces')">查看保留的执行追踪</Button>
            <Button size="sm" variant="ghost" class="text-destructive" :disabled="pending" @click="managerOpen = false; emit('clearHistory')">
              <Trash2 />清空当前话题聊天记录
            </Button>
          </div>
          <div v-if="sessions.length >= 4" class="bot-topic-popover-search">
            <div class="bot-topic-search-box">
              <Search :size="14" class="bot-topic-search-icon" aria-hidden="true" />
              <Input v-model="query" type="search" aria-label="搜索话题" placeholder="搜索话题标题…" class="bot-topic-search-input" />
            </div>
          </div>

          <div class="bot-topic-popover-scroll">
            <template v-if="managerTab === 'active'">
              <template v-if="filteredPinned.length">
                <div class="bot-topic-section-label">
                  <Pin :size="11" aria-hidden="true" />
                  <span>已置顶</span>
                  <span class="tabular-nums">{{ filteredPinned.length }}</span>
                </div>
                <div class="bot-topic-popover-group">
                  <div
                    v-for="item in filteredPinned"
                    :key="item.id"
                    class="bot-topic-popover-row" :data-topic-row="item.id"
                    :data-active="item.id === currentId || undefined"
                    data-pinned="true"
                  >
                    <button type="button" class="bot-topic-popover-main" :title="item.title" @click="pickFromManager(item.id)">
                      <span class="bot-topic-tab-avatar" aria-hidden="true">
                        <BotChannelAvatar v-if="isChannel && channelMembers?.length" :members="channelMembers" :size="18" />
                        <BotAvatar v-else :avatar="avatar" :identity="ownerId" :size="18" />
                      </span>
                      <GitBranch v-if="item.isBranch" :size="11" class="bot-topic-tab-icon" data-kind="branch" aria-hidden="true" />
                      <span class="bot-topic-popover-name truncate">{{ item.title }}</span>
                      <time v-if="formatShortTime(item.createdAt)" class="bot-topic-popover-time tabular-nums">{{ formatShortTime(item.createdAt) }}</time>
                    </button>
                    <div v-if="canManageItem" class="bot-topic-popover-actions">
                      <button type="button" class="bot-topic-mini-btn" data-pinned="true"
                        :disabled="pending || sessionBlocked(item.id)" title="取消置顶"
                        @click.stop="focusManagerRow($event); emit('pin', item)">
                        <Pin :size="12" aria-hidden="true" />
                      </button>
                      <button type="button" class="bot-topic-mini-btn" :disabled="pending || sessionBlocked(item.id)"
                        title="重命名话题" @click.stop="managerOpen = false; emit('rename', item, undefined)">
                        <PencilLine :size="12" aria-hidden="true" />
                      </button>
                      <button type="button" class="bot-topic-mini-btn" :disabled="pending || sessionBlocked(item.id)"
                        title="归档话题" @click.stop="focusManagerRow($event); emit('archive', item)">
                        <Archive :size="12" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                </div>
              </template>

              <template v-if="filteredRegular.length">
                <div v-if="filteredPinned.length" class="bot-topic-section-label">
                  <span>全部活跃</span>
                  <span class="tabular-nums">{{ filteredRegular.length }}</span>
                </div>
                <div class="bot-topic-popover-group">
                  <div
                    v-for="item in filteredRegular"
                    :key="item.id"
                    class="bot-topic-popover-row" :data-topic-row="item.id"
                    :data-active="item.id === currentId || undefined"
                  >
                    <button type="button" class="bot-topic-popover-main" :title="item.title" @click="pickFromManager(item.id)">
                      <span class="bot-topic-tab-avatar" aria-hidden="true">
                        <BotChannelAvatar v-if="isChannel && channelMembers?.length" :members="channelMembers" :size="18" />
                        <BotAvatar v-else :avatar="avatar" :identity="ownerId" :size="18" />
                      </span>
                      <GitBranch v-if="item.isBranch" :size="11" class="bot-topic-tab-icon" data-kind="branch" aria-hidden="true" />
                      <span class="bot-topic-popover-name truncate">{{ item.title }}</span>
                      <time v-if="formatShortTime(item.createdAt)" class="bot-topic-popover-time tabular-nums">{{ formatShortTime(item.createdAt) }}</time>
                    </button>
                    <div v-if="canManageItem" class="bot-topic-popover-actions">
                      <button type="button" class="bot-topic-mini-btn"
                        :disabled="pending || sessionBlocked(item.id)" title="置顶话题"
                        @click.stop="focusManagerRow($event); emit('pin', item)">
                        <Pin :size="12" aria-hidden="true" />
                      </button>
                      <button type="button" class="bot-topic-mini-btn" :disabled="pending || sessionBlocked(item.id)"
                        title="重命名话题" @click.stop="managerOpen = false; emit('rename', item, undefined)">
                        <PencilLine :size="12" aria-hidden="true" />
                      </button>
                      <button type="button" class="bot-topic-mini-btn" :disabled="pending || sessionBlocked(item.id)"
                        title="归档话题" @click.stop="focusManagerRow($event); emit('archive', item)">
                        <Archive :size="12" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                </div>
              </template>

              <p v-if="!filteredActive.length" class="bot-topic-popover-empty">
                {{ query.trim() ? '没有匹配的活跃话题' : '暂无活跃话题' }}
              </p>
            </template>

            <template v-else>
              <div v-if="filteredArchived.length" class="bot-topic-popover-group">
                <div
                  v-for="item in filteredArchived"
                  :key="item.id"
                  class="bot-topic-popover-row" :data-topic-row="item.id"
                  :data-active="item.id === currentId || undefined"
                  data-archived="true"
                >
                  <button type="button" class="bot-topic-popover-main" :title="item.title" @click="pickFromManager(item.id)">
                    <span class="bot-topic-tab-avatar" aria-hidden="true">
                      <BotChannelAvatar v-if="isChannel && channelMembers?.length" :members="channelMembers" :size="18" />
                      <BotAvatar v-else :avatar="avatar" :identity="ownerId" :size="18" />
                    </span>
                    <span class="bot-topic-popover-name truncate">{{ item.title }}</span>
                    <time v-if="formatShortTime(item.createdAt)" class="bot-topic-popover-time tabular-nums">{{ formatShortTime(item.createdAt) }}</time>
                  </button>
                  <div v-if="!isChannel && !readOnly" class="bot-topic-popover-actions">
                    <button v-if="!ownerArchived" type="button" class="bot-topic-mini-btn"
                      :disabled="pending || sessionBlocked(item.id)" title="恢复话题"
                      @click.stop="focusManagerRow($event); emit('archive', item)">
                      <RotateCcw :size="12" aria-hidden="true" />
                    </button>
                    <button type="button" class="bot-topic-mini-btn bot-topic-mini-danger"
                      :disabled="pending || sessionBlocked(item.id)" title="永久删除话题"
                      @click.stop="emit('remove', item, undefined)">
                      <Trash2 :size="12" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              </div>
              <p v-else class="bot-topic-popover-empty">
                {{ query.trim() ? '没有匹配的归档话题' : (isChannel ? '暂无历史话题' : '暂无已归档话题') }}
              </p>
            </template>
          </div>
        </PopoverContent>
      </Popover>
    </div>
  </div>
</template>
