<script setup lang="ts">
import { reduced } from '@/features/appearance'
import { computed, nextTick, shallowRef, useTemplateRef, watch } from 'vue'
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
  sessionBlocked: (id: string) => boolean
}>()

const emit = defineEmits<{
  pick: [id: string]
  create: []
  pin: [session: ConversationSummary]
  rename: [session: ConversationSummary, trigger: HTMLElement | undefined]
  archive: [session: ConversationSummary]
  remove: [session: ConversationSummary, trigger: HTMLElement | undefined]
}>()

const trackRef = useTemplateRef<HTMLElement>('trackRef')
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

watch(() => props.currentId, async (id) => {
  if (!id) return
  await nextTick()
  const el = trackRef.value?.querySelector<HTMLElement>(`[data-topic-id="${id}"]`)
  el?.scrollIntoView({ behavior: reduced.value ? 'instant' : 'smooth', inline: 'nearest', block: 'nearest' })
})

watch(managerOpen, (open) => {
  if (open) {
    query.value = ''
    managerTab.value = archivedSessions.value.some(item => item.id === props.currentId) ? 'archived' : 'active'
  }
})

function onTrackWheel(event: WheelEvent) {
  const track = trackRef.value
  if (!track || track.scrollWidth <= track.clientWidth) return
  if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) {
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
</script>

<template>
  <div class="bot-topic-bar" role="region" aria-label="话题切换栏">
    <div ref="trackRef" class="bot-topic-track" role="tablist" aria-label="当前话题列表" @wheel="onTrackWheel">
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
            >
              <button
                type="button"
                role="tab"
                class="bot-topic-tab-main"
                :aria-selected="item.id === currentId"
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
                  :data-pinned="item.pinned || undefined"
                  :disabled="pending || sessionBlocked(item.id)"
                  :aria-label="item.pinned ? '取消置顶话题' : '置顶话题'"
                  :aria-pressed="Boolean(item.pinned)"
                  :title="item.pinned ? '取消置顶' : '置顶话题'"
                  @click.stop="emit('pin', item)"
                >
                  <Pin :size="12" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  class="bot-topic-mini-btn"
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
            <div class="bot-topic-popover-tabs" role="tablist" aria-label="话题状态筛选">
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
                    class="bot-topic-popover-row"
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
                        @click.stop="emit('pin', item)">
                        <Pin :size="12" aria-hidden="true" />
                      </button>
                      <button type="button" class="bot-topic-mini-btn" :disabled="pending || sessionBlocked(item.id)"
                        title="重命名话题" @click.stop="managerOpen = false; emit('rename', item, undefined)">
                        <PencilLine :size="12" aria-hidden="true" />
                      </button>
                      <button type="button" class="bot-topic-mini-btn" :disabled="pending || sessionBlocked(item.id)"
                        title="归档话题" @click.stop="emit('archive', item)">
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
                    class="bot-topic-popover-row"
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
                        @click.stop="emit('pin', item)">
                        <Pin :size="12" aria-hidden="true" />
                      </button>
                      <button type="button" class="bot-topic-mini-btn" :disabled="pending || sessionBlocked(item.id)"
                        title="重命名话题" @click.stop="managerOpen = false; emit('rename', item, undefined)">
                        <PencilLine :size="12" aria-hidden="true" />
                      </button>
                      <button type="button" class="bot-topic-mini-btn" :disabled="pending || sessionBlocked(item.id)"
                        title="归档话题" @click.stop="emit('archive', item)">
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
                  class="bot-topic-popover-row"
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
                      @click.stop="emit('archive', item)">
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
