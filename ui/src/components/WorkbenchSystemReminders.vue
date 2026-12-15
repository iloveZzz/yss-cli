<script setup lang="ts">
import MarkdownReading from '@/components/MarkdownReading.vue'
import { computed, nextTick, onScopeDispose, shallowRef, useTemplateRef, watch } from 'vue'
import { isNavigationFailure, NavigationFailureType, useRouter } from 'vue-router'
import {
  AlertTriangle,
  ArrowUpRight,
  Bell,
  BellOff,
  Bot,
  CircleAlert,
  Clock,
  FileCheck2,
  RotateCcw,
  ShieldAlert,
} from '@lucide/vue'
import LoadingSkeleton from '@/components/LoadingSkeleton.vue'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { dateLabel, dshReadOnlyView, errorMessage } from '@/services/workbench'
import { dismissBotReminders, markBotWatcherRead } from '@/services/workbench-bots'
import {
  aiSourceKindLabel,
  blockerKindLabel,
  facilityAlertRoute,
  formatCountdownLabel,
  type HomeAiAttentionItem,
  type HomeFacilityAlert,
  type HomeRouteTarget,
  type HomeSpecReminderItem,
  type WorkbenchHomeSummary,
} from '@/services/workbench-home'

type ReminderFilter = 'all' | 'urgent' | 'ai' | 'spec'

const props = defineProps<{
  summary?: WorkbenchHomeSummary
  loading: boolean
  error: string
  expired?: boolean
  desktopDraftError?: string
  changesError?: string
  currentProjectName?: string
  refreshReminders: () => Promise<unknown> | void
  retryDrafts: () => Promise<unknown> | void
}>()

const router = useRouter()
const open = shallowRef(false)
const filter = shallowRef<ReminderFilter>('all')
const navigatingId = shallowRef('')
const actingId = shallowRef('')
const retryingDrafts = shallowRef(false)
const actionError = shallowRef('')
const trigger = useTemplateRef<InstanceType<typeof Button>>('trigger')
const heading = useTemplateRef<HTMLSpanElement>('heading')
const list = useTemplateRef<HTMLDivElement>('list')
let restoreTrigger = true

const busy = computed(() => Boolean(navigatingId.value || actingId.value || retryingDrafts.value))
const nowMs = shallowRef(Date.now())
let countdownTimer: ReturnType<typeof setInterval> | undefined
const firedExpiredKeys = new Set<string>()

const urgentBlockers = computed(() => props.summary?.urgentBlockers ?? [])
const urgentTotal = computed(() => Math.max(urgentBlockers.value.length, props.summary?.urgentTotal ?? 0))
const hasGuiHandoffBlocker = computed(() => urgentBlockers.value.some((item) => item.kind === 'gui_handoff'))
const facilityAlerts = computed(() =>
  (props.summary?.facilityAlerts ?? []).filter(
    (alert) => !(alert.kind === 'cua_handoff_lease' && hasGuiHandoffBlocker.value),
  ),
)
const aiItems = computed(() =>
  (props.summary?.aiAttention.items ?? []).filter((item) => !item.reminderDismissed),
)
const specItems = computed(() => props.summary?.specReminders?.items ?? [])

const systemNotices = computed(() => {
  if (props.expired) return []
  const notices: Array<{ id: string; title: string; detail: string; severity: 'error' | 'warning'; retryable?: boolean }> = []
  if (props.desktopDraftError) {
    notices.push({
      id: 'notice:desktop-draft',
      title: '桌面编辑草稿未保存',
      detail: props.desktopDraftError,
      severity: 'error',
      retryable: true,
    })
  }
  if (props.changesError) {
    notices.push({
      id: 'notice:changes-stream',
      title: '本机实时变更连接波动',
      detail: props.changesError,
      severity: 'warning',
    })
  }
  return notices
})

const urgentAndFacilityCount = computed(
  () => urgentTotal.value + facilityAlerts.value.length + systemNotices.value.length,
)
const aiTotal = computed(() => props.summary?.aiAttention.undismissedTotal ?? aiItems.value.length)
const specTotal = computed(() => props.summary?.specReminders?.total ?? specItems.value.length)

const totalCount = computed<number | null>(() => {
  if (props.expired) return 0
  if (!props.summary) return null
  return urgentAndFacilityCount.value + aiTotal.value + specTotal.value
})

const stale = computed(() => Boolean(props.summary && props.error))

const hasHighRisk = computed(() =>
  !props.expired && (
    urgentBlockers.value.length > 0
    || facilityAlerts.value.some((item) => item.severity === 'error')
    || Boolean(props.desktopDraftError)
  ),
)

const displayCount = computed(() => {
  if (totalCount.value === null) return '?'
  if (totalCount.value > 99) return '99+'
  return String(totalCount.value)
})

const triggerLabel = computed(() => {
  if (totalCount.value === null) return '系统提醒，数量待核对'
  if (totalCount.value === 0) return '系统提醒'
  if (urgentAndFacilityCount.value > 0) {
    return `系统提醒，${totalCount.value} 项（含 ${urgentAndFacilityCount.value} 项高危或设施告警）`
  }
  return `系统提醒，${totalCount.value} 项`
})

const activeExpiryEntries = computed(() =>
  urgentBlockers.value
    .map((item) => ({ key: `${item.id}:${item.expiresAt ?? ''}`, ts: item.expiresAt ? Date.parse(item.expiresAt) : Number.NaN }))
    .filter((entry) => Number.isFinite(entry.ts)),
)

function stopCountdownTimer() {
  if (countdownTimer) {
    clearInterval(countdownTimer)
    countdownTimer = undefined
  }
}

function tickCountdowns() {
  const current = Date.now()
  nowMs.value = current
  let newlyExpired = false
  let hasRemaining = false
  for (const entry of activeExpiryEntries.value) {
    if (entry.ts <= current) {
      if (!firedExpiredKeys.has(entry.key)) {
        firedExpiredKeys.add(entry.key)
        newlyExpired = true
      }
    } else {
      hasRemaining = true
    }
  }
  if (newlyExpired) {
    void props.refreshReminders()
  }
  if (!hasRemaining) {
    stopCountdownTimer()
  }
}

watch(
  [open, activeExpiryEntries],
  ([isOpen, entries]) => {
    stopCountdownTimer()
    const validKeys = new Set(entries.map((entry) => entry.key))
    for (const key of firedExpiredKeys) {
      if (!validKeys.has(key)) firedExpiredKeys.delete(key)
    }
    if (!isOpen) return
    const now = Date.now()
    nowMs.value = now
    if (!entries.some((entry) => entry.ts > now)) return
    countdownTimer = setInterval(tickCountdowns, 1000)
  },
  { immediate: true },
)

onScopeDispose(stopCountdownTimer)

const showUrgentSection = computed(
  () => urgentAndFacilityCount.value > 0 && (filter.value === 'all' || filter.value === 'urgent'),
)
const showAiSection = computed(
  () => aiItems.value.length > 0 && (filter.value === 'all' || filter.value === 'ai'),
)
const showSpecSection = computed(
  () => specItems.value.length > 0 && (filter.value === 'all' || filter.value === 'spec'),
)
const hasAnyVisibleRow = computed(
  () => showUrgentSection.value || showAiSection.value || showSpecSection.value,
)

function setActionError(message: string) {
  actionError.value = message
  if (list.value) list.value.scrollTop = 0
}

function selectFilter(value: unknown) {
  if (value !== 'all' && value !== 'urgent' && value !== 'ai' && value !== 'spec') return
  filter.value = value
  if (list.value) list.value.scrollTop = 0
}

function changeOpen(value: boolean) {
  open.value = value
  if (value) {
    restoreTrigger = true
    filter.value = 'all'
    actionError.value = ''
    void props.refreshReminders()
  }
}

function focusHeading(event: Event) {
  event.preventDefault()
  heading.value?.focus()
}

function focusTrigger(event: Event) {
  event.preventDefault()
  if (restoreTrigger && !navigatingId.value) {
    void nextTick(() => {
      const el: unknown = trigger.value?.$el
      if (el instanceof HTMLElement) el.focus({ preventScroll: true })
    })
  }
}

async function openRoute(target: HomeRouteTarget, id: string) {
  if (busy.value) return
  navigatingId.value = id
  actionError.value = ''
  try {
    const failure = await router.push(target)
    if (isNavigationFailure(failure, NavigationFailureType.aborted)) {
      restoreTrigger = true
      setActionError('暂时无法打开目标页面，请先核对当前页面的未保存草稿。')
      return
    }
    restoreTrigger = false
    changeOpen(false)
  } catch (cause) {
    restoreTrigger = true
    setActionError(errorMessage(cause))
  } finally {
    navigatingId.value = ''
  }
}

function openFacilityAlert(alert: HomeFacilityAlert) {
  void openRoute(facilityAlertRoute(alert), alert.id)
}

async function handleRetryDrafts() {
  if (busy.value || dshReadOnlyView.value) return
  retryingDrafts.value = true
  actionError.value = ''
  try {
    await props.retryDrafts()
  } catch (cause) {
    setActionError(errorMessage(cause))
  } finally {
    retryingDrafts.value = false
  }
}

async function restoreFocusAfterAiRemoval(previousFocus: Element | null, removedId: string, removedIndex: number) {
  await nextTick()
  if (!open.value || !(previousFocus instanceof HTMLElement)) return
  if (document.activeElement !== previousFocus && document.activeElement !== document.body) return
  if (aiItems.value.some((row) => row.id === removedId)) {
    previousFocus.focus()
    return
  }
  const nextRow = aiItems.value[Math.min(removedIndex, aiItems.value.length - 1)]
  const nextButton = nextRow ? document.getElementById(`wb-reminder-source-${nextRow.id}`) : null
  const activeFilter = document.getElementById(`wb-reminder-filter-${filter.value}`)
  ;(nextButton || activeFilter || heading.value)?.focus()
}

async function markWatcherRead(item: HomeAiAttentionItem) {
  if (!item.watcherId || dshReadOnlyView.value || busy.value) return
  const previousFocus = document.activeElement
  const index = aiItems.value.findIndex((row) => row.id === item.id)
  actingId.value = item.id
  actionError.value = ''
  try {
    await markBotWatcherRead(item.watcherId)
  } catch (cause) {
    setActionError(errorMessage(cause))
  } finally {
    await props.refreshReminders()
    actingId.value = ''
  }
  await restoreFocusAfterAiRemoval(previousFocus, item.id, index)
}

async function dismissAiReminder(item: HomeAiAttentionItem) {
  if (!item.reminderIds?.length || dshReadOnlyView.value || busy.value) return
  const previousFocus = document.activeElement
  const index = aiItems.value.findIndex((row) => row.id === item.id)
  actingId.value = item.id
  actionError.value = ''
  try {
    await dismissBotReminders(item.reminderIds)
  } catch (cause) {
    setActionError(errorMessage(cause))
  } finally {
    await props.refreshReminders()
    actingId.value = ''
  }
  await restoreFocusAfterAiRemoval(previousFocus, item.id, index)
}

function specRowMeta(item: HomeSpecReminderItem): string {
  const parts = [item.projectName]
  if (item.title !== item.specTitle) parts.push(item.specTitle)
  return parts.filter(Boolean).join(' · ')
}
</script>

<template>
  <Sheet :open="open" @update:open="changeOpen">
    <SheetTrigger as-child>
      <Button
        ref="trigger"
        type="button"
        variant="ghost"
        size="icon-sm"
        class="workbench-reminder-trigger topbar-no-drag"
        :aria-label="triggerLabel"
        :title="triggerLabel"
      >
        <Bell :size="15" aria-hidden="true" />
        <small
          v-if="!expired && totalCount !== 0"
          class="workbench-reminder-count"
          :data-urgent="hasHighRisk || undefined"
          :data-unknown="totalCount === null || undefined"
          aria-hidden="true"
        >
          {{ displayCount }}
        </small>
      </Button>
    </SheetTrigger>

    <SheetContent
      side="right"
      class="workbench-reminders-sheet"
      @open-auto-focus="focusHeading"
      @close-auto-focus="focusTrigger"
    >
      <SheetHeader class="workbench-reminders-heading">
        <span class="workbench-reminders-heading-icon" :data-urgent="hasHighRisk || undefined">
          <Bell :size="20" aria-hidden="true" />
        </span>
        <div class="workbench-reminders-heading-copy">
          <SheetTitle><span ref="heading" tabindex="-1">系统提醒</span></SheetTitle>
          <SheetDescription aria-live="polite">
            <template v-if="expired">会话已失效</template>
            <template v-else-if="totalCount === null">提醒数量待核对</template>
            <template v-else>
              <template v-if="currentProjectName">全部工程 · </template>
              当前 {{ totalCount }} 项
              <template v-if="urgentAndFacilityCount > 0">
                · 含 {{ urgentAndFacilityCount }} 项高危/设施
              </template>
              <template v-if="stale"> · 待更新</template>
            </template>
          </SheetDescription>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          class="workbench-reminders-refresh"
          :disabled="loading || expired"
          aria-label="刷新系统提醒"
          @click="props.refreshReminders()"
        >
          <RotateCcw :size="14" :class="{ 'motion-safe:animate-spin': loading }" aria-hidden="true" />
        </Button>
      </SheetHeader>

      <ToggleGroup
        v-if="!expired && (totalCount ?? 0) > 0"
        type="single"
        :model-value="filter"
        aria-label="按提醒类别筛选"
        class="workbench-reminders-filters"
        size="sm"
        @update:model-value="selectFilter"
      >
        <ToggleGroupItem id="wb-reminder-filter-all" value="all">
          全部<span aria-hidden="true">{{ totalCount }}</span>
        </ToggleGroupItem>
        <ToggleGroupItem id="wb-reminder-filter-urgent" value="urgent">
          高危与设施<span aria-hidden="true">{{ urgentAndFacilityCount }}</span>
        </ToggleGroupItem>
        <ToggleGroupItem id="wb-reminder-filter-ai" value="ai">
          AI 协同<span aria-hidden="true">{{ aiTotal }}</span>
        </ToggleGroupItem>
        <ToggleGroupItem id="wb-reminder-filter-spec" value="spec">
          Spec 提醒<span aria-hidden="true">{{ specTotal }}</span>
        </ToggleGroupItem>
      </ToggleGroup>

      <div ref="list" class="workbench-reminders-scroll" role="region" aria-label="工作台系统提醒" :aria-busy="loading">
        <LoadingSkeleton v-if="loading && !summary && !error && !expired" variant="text" :rows="3" label="正在读取系统提醒" />

        <div v-if="error && !expired" class="workbench-reminders-feedback" role="status">
          <CircleAlert :size="15" aria-hidden="true" />
          <p>{{ error }}</p>
          <Button type="button" variant="outline" size="sm" :disabled="loading" @click="props.refreshReminders()">
            <RotateCcw :size="13" aria-hidden="true" />重新读取
          </Button>
        </div>

        <div v-if="actionError" class="workbench-reminders-feedback is-error" role="alert">
          <CircleAlert :size="15" aria-hidden="true" />
          <p>{{ actionError }}</p>
        </div>

        <div
          v-if="!loading && !hasAnyVisibleRow && (expired || !error || totalCount === 0)"
          class="workbench-reminders-empty"
          role="status"
        >
          <span><BellOff :size="19" aria-hidden="true" /></span>
          <p>{{ expired ? '会话已失效，请重新连接后查看' : (totalCount ?? 0) === 0 ? '当前没有提醒' : '该分类暂无提醒' }}</p>
        </div>

        <section v-if="showUrgentSection" class="workbench-reminders-section" aria-label="高危阻断与本机设施">
          <h3>
            <ShieldAlert :size="15" class="is-danger" aria-hidden="true" />
            高危阻断与本机设施
          </h3>
          <ul class="workbench-reminders-list" role="list">
            <li v-for="notice in systemNotices" :key="notice.id" class="workbench-reminders-row">
              <div class="workbench-reminders-row-heading">
                <h4>{{ notice.title }}</h4>
                <span class="workbench-reminder-status" :data-tone="notice.severity">
                  {{ notice.severity === 'error' ? '待处理' : '连接提醒' }}
                </span>
              </div>
              <p class="workbench-reminders-row-description">{{ notice.detail }}</p>
              <div v-if="notice.retryable && !dshReadOnlyView" class="workbench-reminders-row-actions">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  class="workbench-reminders-source"
                  :disabled="busy"
                  @click="handleRetryDrafts"
                >
                  {{ retryingDrafts ? '正在重试…' : '重试保存' }}<ArrowUpRight :size="14" aria-hidden="true" />
                </Button>
              </div>
            </li>

            <li v-for="blocker in urgentBlockers" :key="blocker.id" class="workbench-reminders-row">
              <div class="workbench-reminders-row-heading">
                <h4>{{ blocker.title }}</h4>
                <span class="workbench-reminder-status" :data-tone="blocker.severity">
                  {{ blockerKindLabel(blocker.kind) }}
                </span>
              </div>
              <MarkdownReading class="workbench-reminders-row-description" :source="blocker.detail" mode="disclosure" label="阻塞详情" />
              <div class="workbench-reminders-row-meta">
                <span v-if="blocker.projectName">{{ blocker.projectName }}</span>
                <span v-else>全局</span>
                <span v-if="blocker.expiresAt" class="workbench-reminder-countdown" aria-live="off">
                  <Clock :size="11" aria-hidden="true" />{{ formatCountdownLabel(blocker.expiresAt, nowMs) }}
                </span>
                <time :datetime="blocker.updatedAt">{{ dateLabel(blocker.updatedAt) }}</time>
              </div>
              <div class="workbench-reminders-row-actions">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  class="workbench-reminders-source is-danger"
                  :disabled="busy"
                  @click="openRoute(blocker.route, blocker.id)"
                >
                  {{ navigatingId === blocker.id ? '正在打开…' : blocker.actionLabel }}
                  <ArrowUpRight :size="14" aria-hidden="true" />
                </Button>
              </div>
            </li>

            <li v-for="alert in facilityAlerts" :key="alert.id" class="workbench-reminders-row">
              <div class="workbench-reminders-row-heading">
                <h4>{{ alert.label }}</h4>
                <span class="workbench-reminder-status" :data-tone="alert.severity">
                  <AlertTriangle :size="11" aria-hidden="true" />
                  {{ alert.severity === 'error' ? '严重告警' : '设施提醒' }}
                </span>
              </div>
              <p class="workbench-reminders-row-description">{{ alert.detail }}</p>
              <div class="workbench-reminders-row-actions">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  class="workbench-reminders-source"
                  :disabled="busy"
                  @click="openFacilityAlert(alert)"
                >
                  {{ navigatingId === alert.id ? '正在打开…' : '前往本机设置处理' }}
                  <ArrowUpRight :size="14" aria-hidden="true" />
                </Button>
              </div>
            </li>
          </ul>
          <p v-if="urgentTotal > urgentBlockers.length" class="workbench-reminders-more">
            高危阻断已展示前 {{ urgentBlockers.length }} / {{ urgentTotal }} 项，更多请在
            <button
              type="button"
              class="workbench-reminders-more-link"
              :disabled="busy"
              @click="openRoute({ path: '/jobs' }, 'more-jobs')"
            >
              执行记录
            </button>
            查看。
          </p>
        </section>

        <section v-if="showAiSection" class="workbench-reminders-section" aria-label="AI 审批与协同">
          <h3>
            <Bot :size="15" aria-hidden="true" />
            AI 审批与协同
          </h3>
          <TransitionGroup name="wb-reminder-row" tag="ul" class="workbench-reminders-list" role="list">
            <li v-for="item in aiItems" :key="item.id" class="workbench-reminders-row">
              <div class="workbench-reminders-row-heading">
                <h4><MarkdownReading mode="summary" :source="item.title" /></h4>
                <span class="workbench-reminder-status" :data-tone="item.urgent ? 'error' : 'info'">
                  {{ item.stateLabel }}
                </span>
              </div>
              <MarkdownReading class="workbench-reminders-row-description" :source="item.detail" mode="disclosure" label="提醒详情" />
              <div class="workbench-reminders-row-meta">
                <span>{{ aiSourceKindLabel(item.sourceKind) }}</span>
                <span v-if="item.botName">{{ item.botName }}</span>
                <span v-if="item.projectName">{{ item.projectName }}</span>
                <time :datetime="item.updatedAt">{{ dateLabel(item.updatedAt) }}</time>
              </div>
              <div class="workbench-reminders-row-actions">
                <Button
                  :id="`wb-reminder-source-${item.id}`"
                  type="button"
                  size="sm"
                  variant="ghost"
                  class="workbench-reminders-source"
                  :disabled="busy"
                  @click="openRoute(item.route, item.id)"
                >
                  {{ navigatingId === item.id ? '正在打开…' : item.actionLabel }}
                  <ArrowUpRight :size="14" aria-hidden="true" />
                </Button>
                <Button
                  v-if="item.watcherId && !dshReadOnlyView"
                  type="button"
                  size="sm"
                  variant="ghost"
                  :disabled="busy"
                  @click="markWatcherRead(item)"
                >
                  {{ actingId === item.id ? '正在标记…' : '标记已阅' }}
                </Button>
                <Button
                  v-else-if="item.reminderIds?.length && !dshReadOnlyView"
                  type="button"
                  size="sm"
                  variant="ghost"
                  :disabled="busy"
                  @click="dismissAiReminder(item)"
                >
                  {{ actingId === item.id ? '正在清理…' : '清理提醒' }}
                </Button>
              </div>
            </li>
          </TransitionGroup>
          <p v-if="aiTotal > aiItems.length" class="workbench-reminders-more">
            已展示前 {{ aiItems.length }} / {{ aiTotal }} 项，更多请在
            <button
              type="button"
              class="workbench-reminders-more-link"
              :disabled="busy"
              @click="openRoute({ path: '/bots' }, 'more-bots')"
            >
              Bot 总览
            </button>
            查看。
          </p>
        </section>

        <section v-if="showSpecSection" class="workbench-reminders-section" aria-label="Spec 待办">
          <h3>
            <FileCheck2 :size="15" aria-hidden="true" />
            Spec 待办
            <span v-if="summary?.specReminders?.pending">· 待签收 {{ summary.specReminders.pending }} 条</span>
          </h3>
          <ul class="workbench-reminders-list" role="list">
            <li v-for="item in specItems" :key="item.id" class="workbench-reminders-row">
              <div class="workbench-reminders-row-heading">
                <h4><MarkdownReading mode="summary" :source="item.title" /></h4>
                <span class="workbench-reminder-status" :data-tone="item.blocking || item.needsReconfirmation ? 'warning' : 'info'">
                  {{ item.categoryLabel }}<template v-if="item.blocking"> · 阻塞</template>
                </span>
              </div>
              <MarkdownReading class="workbench-reminders-row-description" :source="item.detail" mode="disclosure" label="提醒详情" />
              <div class="workbench-reminders-row-meta">
                <span>{{ specRowMeta(item) }}</span>
                <span v-if="item.count > 1">共 {{ item.count }} 项</span>
              </div>
              <div class="workbench-reminders-row-actions">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  class="workbench-reminders-source"
                  :disabled="busy"
                  @click="openRoute(item.route, item.id)"
                >
                  {{ navigatingId === item.id ? '正在打开…' : item.actionLabel }}
                  <ArrowUpRight :size="14" aria-hidden="true" />
                </Button>
              </div>
            </li>
          </ul>
          <p v-if="specTotal > specItems.length" class="workbench-reminders-more">
            已展示前 {{ specItems.length }} / {{ specTotal }} 项，更多请在
            <button
              type="button"
              class="workbench-reminders-more-link"
              :disabled="busy"
              @click="openRoute({ path: '/specs' }, 'more-specs')"
            >
              规格管理
            </button>
            查看。
          </p>
        </section>
      </div>
    </SheetContent>
  </Sheet>
</template>

<style scoped>
.workbench-reminder-trigger {
  position: relative;
  width: 28px;
  min-width: 28px;
  height: 28px;
  min-height: 28px;
  padding: 0;
  border-radius: 7px;
  color: var(--brand-color-text-secondary);
}
.workbench-reminder-trigger:hover {
  color: var(--yss-colors-text-title);
  background: rgb(23 26 32 / 6%);
}
.workbench-reminder-count {
  position: absolute;
  inset-block-start: -1px;
  inset-inline-end: -2px;
  min-inline-size: 16px;
  block-size: 16px;
  padding-inline: 3px;
  display: grid;
  place-content: center;
  border: 1px solid var(--brand-color-bg-elevated, #ffffff);
  border-radius: 999px;
  background: var(--yss-color-primary-control);
  color: var(--workbench-on-action, #ffffff);
  font-size: 9.5px;
  font-weight: 700;
  line-height: 1;
  font-variant-numeric: tabular-nums;
}
.workbench-reminder-count[data-urgent='true'] {
  background: var(--workbench-danger, #a12830);
}
.workbench-reminder-count[data-unknown='true'] {
  background: var(--brand-color-fill-secondary);
  color: var(--brand-color-text-secondary);
}
:global([data-slot='sheet-content'].workbench-reminders-sheet) {
  inset: 10px 10px 10px auto;
  inline-size: min(424px, calc(100% - 20px));
  max-inline-size: none;
  block-size: auto;
  gap: 0;
  overflow: hidden;
  border: 0;
  border-radius: 14px;
  background: var(--brand-color-bg-elevated);
  box-shadow: var(--workbench-glass-popup-shadow);
}
:global([data-slot='sheet-content'].workbench-reminders-sheet[data-side='right']) {
  --sheet-x: calc(100% + 44px);
}
:global(.workbench-reminders-sheet > [data-slot='sheet-header'].workbench-reminders-heading) {
  display: flex;
  flex-direction: row;
  align-items: center;
  gap: 10px;
  padding: 15px 60px 14px 18px;
  text-align: start;
}
:global(.workbench-reminders-sheet > button) {
  display: grid;
  place-content: center;
  min-inline-size: 34px;
  min-block-size: 34px;
  inset-block-start: 15px;
  inset-inline-end: 12px;
}
:global(.workbench-reminders-sheet > button:hover) {
  background: var(--brand-color-fill-secondary);
}
.workbench-reminders-heading-icon,
.workbench-reminders-empty > span {
  display: grid;
  place-items: center;
  inline-size: 36px;
  block-size: 36px;
  flex: none;
  border-radius: 9px;
  color: var(--yss-color-primary-control);
  background: var(--brand-color-fill-secondary);
}
.workbench-reminders-heading-icon[data-urgent='true'] {
  color: var(--workbench-danger, #a12830);
  background: var(--workbench-danger-bg, #fff0f1);
}
.workbench-reminders-heading-copy {
  flex: 1;
  min-inline-size: 0;
}
.workbench-reminders-heading-copy :deep([data-slot='sheet-title']) {
  font-size: 17px;
  font-weight: 680;
}
.workbench-reminders-heading-copy :deep([data-slot='sheet-description']) {
  margin-block-start: 3px;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.workbench-reminders-refresh {
  flex: none;
  color: var(--brand-color-text-secondary);
}
.workbench-reminders-filters[data-slot='toggle-group'] {
  flex-wrap: wrap;
  justify-content: start;
  inline-size: 100%;
  gap: 4px;
  padding: 0 18px 10px;
  border-block-end: 1px solid var(--yss-colors-border);
  border-radius: 0;
}
.workbench-reminders-filters :deep([data-slot='toggle-group-item']) {
  min-block-size: 32px;
  gap: 4px;
  padding-inline: 9px;
  border-radius: 8px;
}
.workbench-reminders-filters :deep([data-state='on']) {
  background: var(--yss-colors-primary-bg);
  color: var(--yss-color-primary-control-hover);
}
.workbench-reminders-filters span {
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
.workbench-reminders-scroll {
  min-block-size: 0;
  flex: 1;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 0 18px 16px;
}
.workbench-reminders-section {
  padding-block-start: 16px;
}
.workbench-reminders-section > h3 {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 6px 9px;
  border-radius: 7px;
  color: var(--brand-color-text-secondary);
  background: var(--brand-color-fill-secondary);
  font-size: 12px;
  font-weight: 650;
}
.workbench-reminders-section > h3 svg {
  color: var(--yss-color-primary-control);
}
.workbench-reminders-section > h3 svg.is-danger {
  color: var(--workbench-danger, #a12830);
}
.workbench-reminders-list {
  margin: 0;
  padding: 0;
  list-style: none;
}
.workbench-reminders-row {
  display: grid;
  gap: 4px;
  padding: 12px 4px 8px;
}
.workbench-reminders-row + .workbench-reminders-row {
  border-block-start: 1px solid var(--yss-colors-border);
}
.workbench-reminders-row-heading {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 3px 8px;
}
.workbench-reminders-row-heading h4 {
  min-inline-size: 0;
  font-size: 13px;
  font-weight: 670;
  color: var(--yss-colors-text-title);
  overflow-wrap: anywhere;
}
.workbench-reminder-status {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  color: var(--yss-color-primary-control-active);
  background: var(--yss-colors-primary-bg);
}
.workbench-reminder-status[data-tone='error'] {
  color: var(--workbench-danger, #a12830);
  background: var(--workbench-danger-bg, #fff0f1);
}
.workbench-reminder-status[data-tone='warning'] {
  color: var(--workbench-warning, #85531b);
  background: var(--workbench-warning-bg, #fff5e4);
}
.workbench-reminders-row-description {
  min-width: 0;
  margin: 0;
  color: var(--brand-color-text);
  font-size: 13px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.workbench-reminders-row-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px 9px;
  color: var(--brand-color-text-secondary);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}
.workbench-reminder-countdown {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  color: var(--workbench-danger, #a12830);
  font-weight: 600;
}
.workbench-reminders-row-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
  margin-inline-start: -7px;
}
.workbench-reminders-row-actions :deep([data-slot='button']) {
  min-block-size: 32px;
  padding-inline: 7px;
  font-size: 12px;
}
.workbench-reminders-source {
  color: var(--yss-color-primary-control);
}
.workbench-reminders-source.is-danger {
  color: var(--workbench-danger, #a12830);
}
.workbench-reminders-feedback {
  display: flex;
  align-items: start;
  flex-wrap: wrap;
  gap: 8px;
  margin-block-start: 12px;
  padding: 10px;
  border: 1px solid var(--yss-colors-border);
  border-radius: 8px;
  font-size: 12px;
}
.workbench-reminders-feedback.is-error {
  color: var(--workbench-danger, #a12830);
  border-color: color-mix(in srgb, var(--workbench-danger, #a12830) 28%, var(--yss-colors-border));
}
.workbench-reminders-feedback svg {
  margin-block-start: 2px;
  flex: none;
}
.workbench-reminders-feedback p {
  flex: 1;
  min-inline-size: 0;
  margin: 0;
  overflow-wrap: anywhere;
}
.workbench-reminders-empty {
  display: grid;
  justify-items: center;
  gap: 8px;
  padding: 42px 12px 24px;
  color: var(--brand-color-text-secondary);
  font-size: 13px;
}
.workbench-reminders-more {
  margin: 8px 4px 0;
  font-size: 11.5px;
  color: var(--brand-color-text-secondary);
}
.workbench-reminders-more-link {
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--yss-color-primary-control);
  font-weight: 600;
  cursor: pointer;
}
.workbench-reminders-more-link:hover:not(:disabled) {
  text-decoration: underline;
}
.workbench-reminders-more-link:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
@media (prefers-reduced-motion: no-preference) {
  .wb-reminder-row-leave-active {
    transition: opacity 150ms ease, transform 150ms ease;
  }
  .wb-reminder-row-leave-to {
    opacity: 0;
    transform: translateX(12px);
  }
}
@media (width < 600px) {
  :global([data-slot='sheet-content'].workbench-reminders-sheet) {
    inset: 0;
    inline-size: 100%;
    border-radius: 0;
  }
}
@media (width < 720px), (pointer: coarse) {
  :global(.workbench-reminders-sheet > [data-slot='sheet-header'].workbench-reminders-heading) {
    padding-inline-end: 68px;
  }
  :global(.workbench-reminders-sheet > button) {
    min-inline-size: var(--yss-control-min-height, 44px);
    min-block-size: var(--yss-control-min-height, 44px);
    inset-block-start: 10px;
    inset-inline-end: 10px;
  }
  .workbench-reminders-refresh {
    min-inline-size: var(--yss-control-min-height, 44px);
    min-block-size: var(--yss-control-min-height, 44px);
  }
  .workbench-reminders-filters :deep([data-slot='toggle-group-item']),
  .workbench-reminders-row-actions :deep([data-slot='button']) {
    min-block-size: var(--yss-control-min-height, 44px);
  }
}
@media (forced-colors: active) {
  .workbench-reminder-count,
  .workbench-reminder-status {
    border: 1px solid CanvasText;
  }
}
</style>
