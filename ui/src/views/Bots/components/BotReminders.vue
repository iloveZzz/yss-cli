<script setup lang="ts">
import MarkdownReading from '@/components/MarkdownReading.vue'
import { computed, nextTick, ref, shallowRef, useTemplateRef, watch } from 'vue'
import { ArrowUpRight, Bell, BellOff, Building2, CircleAlert, MessageSquare, Radio, RotateCcw } from '@lucide/vue'
import type { RouteLocationRaw } from 'vue-router'
import LoadingSkeleton from '@/components/LoadingSkeleton.vue'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, useDialogSnapshot } from '@/components/ui/dialog'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { dateLabel, errorMessage } from '@/services/workbench'
import { dismissBotReminders, markBotWatcherRead, type BotCatalog, type BotOverviewItem } from '@/services/workbench-bots'
import { overviewDestination } from '@/domains/bot'
import { useWorkDirectory } from '../hooks/useWorkDirectory'
import { needsDecision } from '../schemas/channel-matter'
import BotMatterDirectory from './BotMatterDirectory.vue'

const { source, activity, items, total, loading, error, stale, readOnly, navigate, refresh, refreshAfterChange } = defineProps<{
  source?: BotCatalog
  activity?: Array<{ channelId: string; decisions?: number }>
  items: readonly BotOverviewItem[]
  total: number | null
  loading: boolean
  error: string
  stale: boolean
  readOnly: boolean
  navigate: (to: RouteLocationRaw) => Promise<boolean>
  refresh: () => Promise<void>
  refreshAfterChange: () => Promise<void>
}>()

const emit = defineEmits<{ choose: [conversationId: string, matterId: string] }>()
const open = shallowRef(false)
const attention = shallowRef(true)
const directory = useWorkDirectory(() => source && open.value ? '' : undefined)
const active = computed(() => new Set(source?.catalog.channels.filter(row => !row.archived).map(row => row.id)))
const pending = computed(() => directory.rows.value.filter(row => active.value.has(row.channelId) && needsDecision(row)))
const decisions = computed(() => activity?.reduce((sum, row) => sum + (active.value.has(row.channelId) ? row.decisions ?? 0 : 0), 0) ?? 0)
const badge = computed(() => total === null ? null : total + decisions.value)
function choose(id: string, matter: string) {
  if (!source || !pending.value.some(row => row.id === matter && row.conversationId === id)) return
  restoreTrigger = false
  changeOpen(false)
  emit('choose', id, matter)
}
const markingId = shallowRef('')
const navigatingId = shallowRef('')
const actionError = shallowRef('')
const trigger = useTemplateRef<InstanceType<typeof Button>>('trigger')
const heading = useTemplateRef<HTMLSpanElement>('heading')
const list = useTemplateRef<HTMLDivElement>('list')
const filter = shallowRef('all')
let restoreTrigger = true

function watcherId(row: BotOverviewItem) {
  return row.stateCode === 'watcher_alerted' && row.id.startsWith('watcher:') ? row.id.slice('watcher:'.length) : ''
}

const groups = computed(() => {
  const conversation: BotOverviewItem[] = []
  const engineering: BotOverviewItem[] = []
  const subscription: BotOverviewItem[] = []
  for (const item of items) {
    if (item.stateCode === 'watcher_alerted' || item.stateCode === 'watchers_restart_paused') subscription.push(item)
    else if (item.kind === 'engineering') engineering.push(item)
    else conversation.push(item)
  }
  return [
    { id: 'conversation', label: '会话', title: '会话与频道', icon: MessageSquare, rows: conversation },
    { id: 'engineering', label: '工程', title: '工程事项', icon: Building2, rows: engineering },
    { id: 'subscription', label: '订阅', title: '盯盘与会话跟进', icon: Radio, rows: subscription },
  ]
})
const visibleGroups = computed(() => groups.value.filter(group => group.rows.length && (filter.value === 'all' || group.id === filter.value)))
const visibleRows = computed(() => visibleGroups.value.flatMap(group => group.rows))

const selected = ref(new Set<string>())
const confirming = shallowRef<BotOverviewItem[]>([])
const { displayed: confirmCount, release } = useDialogSnapshot(() => confirming.value.length || undefined)
const clearing = shallowRef(false)
const busy = computed(() => Boolean(clearing.value || markingId.value || navigatingId.value))
const selectable = computed(() => !readOnly && visibleRows.value.length > 0
  && visibleRows.value.every(row => row.reminderIds?.length))
const selectionState = computed(() => !selected.value.size ? false
  : selected.value.size === visibleRows.value.length ? true : 'indeterminate')
const categoryLabel = computed(() => groups.value.find(group => group.id === filter.value)?.label ?? '全部')

// A replacement event for the same task must not inherit the old checkbox.
function rowKey(row: BotOverviewItem) {
  return row.reminderIds?.join(',') || row.id
}

watch(visibleRows, rows => {
  const keys = new Set(rows.map(rowKey))
  for (const key of selected.value) if (!keys.has(key)) selected.value.delete(key)
})

function selectAll(checked: boolean | 'indeterminate') {
  selected.value = new Set(checked === true ? visibleRows.value.map(rowKey) : [])
}

async function clearReminders(rows: BotOverviewItem[]) {
  if (readOnly || busy.value || !rows.length) return
  const ids = rows.flatMap(row => row.reminderIds ?? [])
  confirming.value = []
  clearing.value = true
  actionError.value = ''
  try {
    await dismissBotReminders(ids)
    selected.value.clear()
    await refreshAfterChange()
    await nextTick()
    if (open.value) (document.getElementById('bot-reminder-filter-' + filter.value) ?? heading.value)?.focus()
  } catch (cause) {
    actionError.value = errorMessage(cause)
    if (list.value) list.value.scrollTop = 0
  } finally {
    clearing.value = false
  }
}

function selectFilter(value: unknown) {
  if (value !== 'all' && !groups.value.some(group => group.id === value)) return
  if (value !== filter.value) selected.value.clear()
  filter.value = String(value)
  if (list.value) list.value.scrollTop = 0
}

function changeOpen(value: boolean) {
  open.value = value
  selected.value.clear()
  confirming.value = []
  if (value) {
    attention.value = !!source && (decisions.value > 0 || !total || !activity?.every(row => row.decisions !== undefined))
    restoreTrigger = true
    filter.value = 'all'
    actionError.value = ''
    void refresh()
  }
}

function focusHeading(event: Event) {
  event.preventDefault()
  heading.value?.focus()
}

function focusTrigger(event: Event) {
  event.preventDefault()
  if (restoreTrigger && !navigatingId.value) {
    void nextTick(() => trigger.value?.$el?.focus({ preventScroll: true }))
  }
}

function destination(row: BotOverviewItem): RouteLocationRaw {
  if (row.stateCode === 'watchers_restart_paused') {
    return { name: 'workbench-bots', query: { section: 'restart-watchers' } }
  }
  const id = watcherId(row)
  if (id && row.target.kind === 'engineering' && (!row.target.deliveryId || row.target.deliveryId === id)) {
    return { name: 'workbench-bots', query: { watcher: id } }
  }
  return overviewDestination(row.target)
}

function sourceLabel(row: BotOverviewItem) {
  if (row.stateCode === 'watchers_restart_paused') return '查看待恢复项'
  if (watcherId(row)) return row.target.kind === 'conversation' ? '查看原会话' : '查看盯盘来源'
  return row.actionLabel
}

async function openSource(row: BotOverviewItem) {
  if (busy.value) return
  navigatingId.value = row.id
  actionError.value = ''
  try {
    if (await navigate(destination(row))) {
      restoreTrigger = false
      changeOpen(false)
    } else actionError.value = '暂时无法打开来源，请先核对当前会话的草稿。'
  } catch (cause) {
    actionError.value = errorMessage(cause)
  } finally {
    navigatingId.value = ''
  }
}

async function markRead(id: string) {
  if (!id || readOnly || busy.value) return
  const previousFocus = document.activeElement
  const index = visibleRows.value.findIndex(row => watcherId(row) === id)
  markingId.value = id
  actionError.value = ''
  try {
    await markBotWatcherRead(id)
  } catch (cause) {
    actionError.value = errorMessage(cause)
  } finally {
    await refreshAfterChange()
    markingId.value = ''
  }
  await nextTick()
  if (!open.value || !(previousFocus instanceof HTMLButtonElement) || previousFocus.dataset.reminderRead !== id) return
  if (document.activeElement !== previousFocus && document.activeElement !== document.body) return
  if (visibleRows.value.some(row => watcherId(row) === id)) {
    previousFocus.focus()
    return
  }
  const nextRow = visibleRows.value[Math.min(index, visibleRows.value.length - 1)]
  const nextButton = nextRow && document.getElementById('bot-reminder-source-' + nextRow.id)
  const activeFilter = document.getElementById('bot-reminder-filter-' + filter.value)
  const focusTarget = nextButton || activeFilter || heading.value
  focusTarget?.focus()
}
</script>

<template>
  <Sheet :open="open" @update:open="changeOpen">
    <SheetTrigger as-child>
      <Button ref="trigger" type="button" size="icon" variant="ghost" class="bot-reminder-trigger"
        :aria-label="total === null ? '通知，系统消息数量待核对' : `通知，需要我处理 ${decisions} 项，系统消息 ${total} 项`" title="需要我处理与系统消息">
        <Bell :size="17" aria-hidden="true" />
        <small v-if="badge !== 0" class="bot-reminder-count" :data-unknown="badge === null" aria-hidden="true">{{ badge === null ? '?' : badge > 99 ? '99+' : badge }}</small>
      </Button>
    </SheetTrigger>
    <SheetContent class="bot-reminders-sheet" @open-auto-focus="focusHeading" @close-auto-focus="focusTrigger">
      <SheetHeader class="bot-reminders-heading">
        <span class="bot-reminders-heading-icon"><Bell :size="20" aria-hidden="true" /></span>
        <div>
          <SheetTitle><span ref="heading" tabindex="-1">通知</span></SheetTitle>
          <SheetDescription aria-live="polite">
            {{ total === null ? '系统消息数量待核对' : `系统消息 ${total} 项` }}<template v-if="stale"> · 待更新</template>
          </SheetDescription>
        </div>
      </SheetHeader>
      <div v-if="source" class="flex gap-1 border-b px-4 py-2" role="group" aria-label="通知类型">
        <Button size="sm" :variant="attention ? 'secondary' : 'ghost'" :aria-pressed="attention" :disabled="busy" @click="attention = true; selected.clear()">
          需要我处理<span v-if="pending.length">{{ pending.length }}</span>
        </Button>
        <Button size="sm" :variant="attention ? 'ghost' : 'secondary'" :aria-pressed="!attention" :disabled="busy" @click="attention = false">系统消息</Button>
      </div>
      <div v-if="source && attention" class="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <BotMatterDirectory overview attention :items="pending" :catalog="source" :loading="directory.loading.value"
          :error="directory.error.value" @refresh="directory.refresh" @choose="choose" />
      </div>
      <template v-else>
        <ToggleGroup v-if="items.length" type="single" :model-value="filter" aria-label="按提醒类别筛选"
          class="bot-reminders-filters" size="sm" @update:model-value="selectFilter">
          <ToggleGroupItem id="bot-reminder-filter-all" value="all">
            全部<span aria-hidden="true">{{ items.length }}</span>
          </ToggleGroupItem>
          <ToggleGroupItem v-for="group in groups" :id="'bot-reminder-filter-' + group.id" :key="group.id" :value="group.id">
            {{ group.label }}<span aria-hidden="true">{{ group.rows.length }}</span>
          </ToggleGroupItem>
        </ToggleGroup>

        <div v-if="selectable" class="bot-reminders-tools">
          <label>
            <Checkbox :model-value="selectionState" :disabled="busy" aria-label="全选" @update:model-value="selectAll" />
            全选
          </label>
          <Button type="button" variant="ghost" size="sm" :disabled="busy || !selected.size"
            @click="clearReminders(visibleRows.filter(row => selected.has(rowKey(row))))">
            清理选中（{{ selected.size }}）
          </Button>
          <Button type="button" variant="outline" size="sm" :disabled="busy" @click="confirming = [...visibleRows]">
            {{ filter === 'all' ? '清理全部' : '清理本类' }}
          </Button>
        </div>
        <Dialog :open="confirming.length > 0" @update:open="value => { if (!value) confirming = [] }">
          <DialogContent class="sm:max-w-sm" :show-close-button="false" @close-auto-focus="release">
            <DialogHeader>
              <DialogTitle>确定清理{{ categoryLabel }} {{ confirmCount }} 条提醒吗？</DialogTitle>
              <DialogDescription>清理后不再显示这些提醒，原会话、任务和订阅状态不受影响。</DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button type="button" variant="outline" @click="confirming = []">取消</Button>
              <Button type="button" :disabled="busy || readOnly" @click="clearReminders(confirming)">确认清理</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        <div ref="list" class="bot-reminders-scroll" role="region" aria-label="当前提醒" :aria-busy="loading">
          <LoadingSkeleton v-if="loading && total === null && !error" variant="text" :rows="3" label="正在读取系统提醒" />
          <div v-if="error" class="bot-reminders-feedback" role="status">
            <CircleAlert :size="15" aria-hidden="true" />
            <p>{{ error }}</p>
            <Button type="button" variant="outline" size="sm" :disabled="loading" @click="refresh()">
              <RotateCcw aria-hidden="true" />重新读取
            </Button>
          </div>
          <div v-if="actionError" class="bot-reminders-feedback text-destructive" role="alert">
            <CircleAlert :size="15" aria-hidden="true" /><p>{{ actionError }}</p>
          </div>
          <div v-if="total === 0 || (filter !== 'all' && !visibleGroups.length)" class="bot-reminders-empty" role="status">
            <span><BellOff :size="19" aria-hidden="true" /></span>
            <p>{{ total === 0 ? '当前没有提醒' : '该分类暂无提醒' }}</p>
          </div>

          <section v-for="group in visibleGroups" :key="group.id" class="bot-reminders-section" :aria-label="group.title">
            <h3>
              <component :is="group.icon" :size="15" aria-hidden="true" />{{ group.title }}
            </h3>
            <TransitionGroup name="bot-reminder-row" tag="ul" class="bot-reminders-list" role="list">
              <li v-for="row in group.rows" :key="rowKey(row)" class="bot-reminders-row">
                <Checkbox v-if="selectable" class="bot-reminders-check" :aria-label="'选择提醒：' + row.title"
                  :model-value="selected.has(rowKey(row))" :disabled="busy"
                  @update:model-value="checked => checked ? selected.add(rowKey(row)) : selected.delete(rowKey(row))" />
                <div class="bot-reminders-row-heading">
                  <h4><MarkdownReading mode="summary" :source="row.title" /></h4>
                  <span class="bot-overview-status" :data-tone="row.tone">{{ row.stateLabel }}</span>
                </div>
                <MarkdownReading v-if="row.description" class="bot-reminders-row-description" mode="disclosure" :source="row.description" label="提醒详情" />
                <div class="bot-reminders-row-meta">
                  <span>{{ row.ownerName || row.botName }}</span><span v-if="row.projectName">{{ row.projectName }}</span>
                  <time v-if="row.updatedAt" :datetime="row.updatedAt">{{ dateLabel(row.updatedAt) }}</time>
                </div>
                <div class="bot-reminders-row-actions">
                  <Button :id="'bot-reminder-source-' + row.id" type="button" size="sm" variant="ghost"
                    class="bot-reminders-source" :disabled="busy" @click="openSource(row)">
                    {{ navigatingId === row.id ? '正在打开…' : sourceLabel(row) }}<ArrowUpRight :size="14" aria-hidden="true" />
                  </Button>
                  <Button v-if="watcherId(row) && !readOnly" type="button" size="sm" variant="ghost"
                    :data-reminder-read="watcherId(row)" :disabled="busy" @click="markRead(watcherId(row))">
                    {{ markingId === watcherId(row) ? '正在标记…' : '标记已阅' }}
                  </Button>
                </div>
              </li>
            </TransitionGroup>
          </section>
        </div>
      </template>
    </SheetContent>
  </Sheet>
</template>
