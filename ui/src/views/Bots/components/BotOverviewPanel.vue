<script setup lang="ts">
import { computed, useTemplateRef } from 'vue'
import { useRouter } from 'vue-router'
import { ArrowUpRight, CircleAlert, CircleCheck, Clock3, GitMerge, Inbox, ListTodo, RotateCcw, SlidersHorizontal } from '@lucide/vue'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import LoadingSkeleton from '@/components/LoadingSkeleton.vue'
import { dateLabel } from '@/services/workbench'
import type {
  BotOverviewItem, BotOverviewKind, BotOverviewSection, BotOverviewTarget, BotOverviewTriageOnlyItem, BotProfile,
} from '@/services/workbench-bots'
import BotAvatar from './BotAvatar.vue'
import { overviewDestination, type OverviewFilters } from '../overview-navigation'

const router = useRouter()

const props = defineProps<{
  items: BotOverviewItem[]
  triageOnly: BotOverviewTriageOnlyItem[]
  totalAttention: number | null
  bots: Array<{ id: string; name: string; title: string; profile: string }>
  projects: Array<{ id: string; name: string }>
  loading: boolean
  error: string
  stale: boolean
  lastReadAt: string
}>()

const filters = defineModel<OverviewFilters>('filters', { required: true })
const triageOpen = defineModel<boolean>('triageOpen', { required: true })

const emit = defineEmits<{
  open: [target: BotOverviewTarget, trigger: string, section?: BotOverviewSection]
  refresh: []
  resetFilters: []
}>()

const region = useTemplateRef<HTMLElement>('overviewRegion')

const kindLabels: Record<BotOverviewKind, string> = {
  conversation: '助手会话',
  channel: '频道',
  engineering: '工程交付',
}

const sectionDefs: Array<{ id: BotOverviewSection; label: string; empty: string }> = [
  { id: 'attention', label: '待你处理', empty: '当前没有需要你处理的事项' },
  { id: 'running', label: '进行中', empty: '当前没有进行中的事项' },
  { id: 'recent', label: '近期结果', empty: '当前没有近期结果' },
]

const sectionIcons = {
  attention: Inbox,
  running: Clock3,
  recent: CircleCheck,
}

const isFiltered = computed(() =>
  filters.value.bot !== 'all' || filters.value.project !== 'all' || filters.value.kind !== 'all',
)

function matchesItem(item: { botId: string | null; projectId: string | null; kind: string }) {
  const botMatch = filters.value.bot === 'all' || filters.value.bot === item.botId
  const projectMatch = filters.value.project === 'all'
    || (filters.value.project === 'none' ? !item.projectId : filters.value.project === item.projectId)
  const kindMatch = filters.value.kind === 'all' || filters.value.kind === item.kind
  return botMatch && projectMatch && kindMatch
}

const matched = computed(() => props.items.filter(matchesItem))

const sections = computed(() => sectionDefs.map(section => ({
  ...section,
  rows: matched.value.filter(row => row.section === section.id),
})))

const visibleTriageOnly = computed(() =>
  props.triageOnly.filter(item => matchesItem({ botId: item.botId, projectId: item.projectId, kind: 'engineering' })),
)

const firstLoadFailed = computed(() => Boolean(props.error) && !props.stale && props.totalAttention === null)

function setFilter(key: keyof OverviewFilters, value: unknown) {
  if (typeof value === 'string') {
    filters.value = { ...filters.value, [key]: value }
  }
}

function asProfile(value: string | null): BotProfile | undefined {
  if (value === 'custom' || value === 'spec' || value === 'frontend' || value === 'backend') return value
  return undefined
}

function formatTime(iso: string) {
  if (!iso) return ''
  return dateLabel(iso)
}

function readScroll() {
  return region.value?.scrollTop ?? 0
}

function focusPosition(section?: BotOverviewSection, trigger?: string, position?: number) {
  const scroll = region.value
  if (!scroll) return
  if (position !== undefined) scroll.scrollTop = position
  const heading = document.getElementById(section ? 'bot-overview-' + section : 'bot-overview-title')
  const original = trigger ? document.getElementById(trigger) : null
  const row = !section || heading?.parentElement?.contains(original) ? original : null
  const target = row || (trigger?.startsWith('bot-overview-triage-') && document.getElementById('bot-overview-triage-toggle'))
    || heading || document.getElementById('bot-overview-title')
  target?.scrollIntoView({ block: 'nearest' })
  target?.focus({ preventScroll: true })
}

function href(target: BotOverviewTarget) {
  return router.resolve(overviewDestination(target)).href
}

function triageDestination(deliveryId: string, specId: string): BotOverviewTarget {
  return { kind: 'engineering', deliveryId, specId, frozenId: null, mandateId: null, queueItemId: null, requestId: null, view: 'triage' }
}

defineExpose({ readScroll, focusPosition })
</script>

<template>
  <div ref="overviewRegion" v-scroll-edges class="bot-overview-scroll scroll-fade-y">
    <div class="bot-overview-page">
      <header class="bot-overview-heading">
        <div>
          <h2 id="bot-overview-title" tabindex="-1">总览</h2>
          <p class="muted text-xs">
            <template v-if="totalAttention === null">待办数未知</template>
            <template v-else>全部待办 {{ totalAttention }} 项<template v-if="stale"> · 待更新</template></template>
          </p>
        </div>
        <Button type="button" variant="outline" size="sm" :disabled="loading" @click="emit('refresh')">
          <RotateCcw aria-hidden="true" /><span>刷新</span>
        </Button>
      </header>

      <LoadingSkeleton v-if="loading && totalAttention === null && !error" variant="text" :rows="4" label="正在读取 Bot 总览" />

      <Alert v-else-if="firstLoadFailed" class="bot-overview-alert" role="alert">
        <CircleAlert aria-hidden="true" />
        <AlertTitle>暂时无法读取 Bot 总览</AlertTitle>
        <AlertDescription>{{ error }}。尚未取得可用记录，全部待办数未知。</AlertDescription>
        <Button type="button" variant="outline" size="sm" @click="emit('refresh')">
          <RotateCcw aria-hidden="true" />重试
        </Button>
      </Alert>

      <template v-else>
        <Alert v-if="stale" class="bot-overview-alert" role="status">
          <CircleAlert aria-hidden="true" />
          <AlertTitle>待更新</AlertTitle>
          <AlertDescription>
            {{ error || '部分来源暂不可读' }}。当前展示最后可见结果<template v-if="lastReadAt">（最近成功读取 {{ formatTime(lastReadAt) }}）</template>。
          </AlertDescription>
          <Button type="button" variant="outline" size="sm" @click="emit('refresh')">
            <RotateCcw aria-hidden="true" />重新读取
          </Button>
        </Alert>

        <div class="bot-overview-filters">
          <div class="bot-overview-filter-title">
            <SlidersHorizontal :size="14" aria-hidden="true" />
            <span>筛选</span>
          </div>
          <div class="bot-overview-filter-grid">
            <Select :model-value="filters.bot" @update:model-value="setFilter('bot', $event)">
              <SelectTrigger class="w-full" aria-label="按 Bot 筛选"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">全部 Bot</SelectItem>
                <SelectItem v-for="bot in bots" :key="bot.id" :value="bot.id">
                  {{ bot.title ? `${bot.name} · ${bot.title}` : bot.name }}
                </SelectItem>
              </SelectContent>
            </Select>
            <Select :model-value="filters.project" @update:model-value="setFilter('project', $event)">
              <SelectTrigger class="w-full" aria-label="按工程筛选"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">全部工程</SelectItem>
                <SelectItem v-for="project in projects" :key="project.id" :value="project.id">{{ project.name }}</SelectItem>
                <SelectItem value="none">未关联工程</SelectItem>
              </SelectContent>
            </Select>
            <Select :model-value="filters.kind" @update:model-value="setFilter('kind', $event)">
              <SelectTrigger class="w-full" aria-label="按记录类型筛选"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">全部类型</SelectItem>
                <SelectItem v-for="(label, kind) in kindLabels" :key="kind" :value="kind">{{ label }}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div class="bot-overview-filter-result">
            <span aria-live="polite">
              <template v-if="isFiltered">匹配 {{ sections.reduce((sum, item) => sum + item.rows.length, 0) }} 项（待办 {{ sections[0]?.rows.length ?? 0 }}） · </template>
              全部待办 <strong>{{ totalAttention ?? 0 }}</strong> 项<template v-if="stale"> · 待更新</template>
            </span>
            <Button v-if="isFiltered" type="button" variant="ghost" size="sm" @click="emit('resetFilters')">清除筛选</Button>
          </div>
        </div>

        <Collapsible v-if="visibleTriageOnly.length" v-model:open="triageOpen" class="bot-overview-triage-shelf">
          <CollapsibleTrigger as-child>
            <Button type="button" variant="ghost" id="bot-overview-triage-toggle" class="bot-overview-triage-toggle">
              <GitMerge aria-hidden="true" />
              <span>工程分诊</span>
              <span class="muted text-xs">{{ visibleTriageOnly.length }}</span>
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <ul class="bot-overview-triage-items">
              <li v-for="entry in visibleTriageOnly" :key="entry.deliveryId">
                <div class="min-w-0">
                  <strong>{{ entry.title }}</strong>
                  <p class="muted text-xs">
                    {{ entry.projectName || '未关联工程' }} · MR {{ entry.triage.mergeRequest }}<template v-if="entry.triage.latestTitle"> · {{ entry.triage.latestTitle }}</template><template v-if="entry.triage.checkedAt"> · 最近核对 {{ formatTime(entry.triage.checkedAt) }}</template><template v-if="entry.triage.stale"> · 待更新</template>
                  </p>
                </div>
                <Button as-child size="sm" variant="outline">
                  <a :id="'bot-overview-triage-' + entry.deliveryId" :href="href(triageDestination(entry.deliveryId, entry.specId))"
                    @click.exact.prevent="emit('open', triageDestination(entry.deliveryId, entry.specId), 'bot-overview-triage-' + entry.deliveryId)">
                    查看原分诊<ArrowUpRight aria-hidden="true" />
                  </a>
                </Button>
              </li>
            </ul>
          </CollapsibleContent>
        </Collapsible>

        <div class="bot-overview-board">
          <section v-for="section in sections" :key="section.id" class="bot-overview-section" :aria-labelledby="'bot-overview-' + section.id">
            <h3 :id="'bot-overview-' + section.id" class="bot-overview-section-heading" tabindex="-1">
              <span class="bot-overview-section-icon" :data-section="section.id">
                <component :is="sectionIcons[section.id]" :size="14" aria-hidden="true" />
              </span>
              <span>{{ section.label }}</span>
              <span class="bot-overview-section-count tabular-nums">{{ section.rows.length }}</span>
            </h3>

            <p v-if="!section.rows.length" class="bot-overview-empty">
              {{ isFiltered ? '没有符合筛选条件的记录' : section.empty }}
            </p>

            <ul v-else class="bot-overview-list" role="list">
              <li v-for="row in section.rows" :key="row.id" class="bot-overview-row" :data-tone="row.tone">
                <a :id="'bot-overview-row-' + row.id" :href="href(row.target)"
                  :aria-label="row.actionLabel + ' · ' + row.title" class="bot-overview-row-content"
                  @click.exact.prevent="emit('open', row.target, 'bot-overview-row-' + row.id, section.id)">
                  <header class="bot-overview-card-header">
                    <BotAvatar :profile="asProfile(row.botProfile)" :size="28" />
                    <div class="min-w-0">
                      <strong>{{ row.botName }}</strong>
                      <span class="muted">{{ kindLabels[row.kind] }}</span>
                    </div>
                    <span class="bot-overview-status" :data-tone="row.tone">{{ row.stateLabel }}</span>
                  </header>
                  <div class="bot-overview-row-copy">
                    <span v-if="row.localOnly" class="bot-overview-local-tag">本入口待核对</span>
                    <span v-if="row.teamSync?.status === 'cached'" class="bot-overview-local-tag">团队同步待更新 · {{ formatTime(row.teamSync.readAt) }}</span>
                    <h4>{{ row.title }}</h4>
                    <p v-if="row.description">{{ row.description }}</p>
                    <p v-if="row.context" class="bot-overview-row-context">{{ row.context }}</p>
                  </div>
                  <div class="bot-overview-row-meta">
                    <span v-if="row.ownerName">{{ row.ownerName }}</span>
                    <span>{{ row.projectName || '未关联工程' }}</span>
                    <span>{{ row.host }}</span>
                    <time v-if="row.updatedAt" :datetime="row.updatedAt">{{ formatTime(row.updatedAt) }}</time>
                  </div>
                  <span class="bot-overview-row-action">{{ row.actionLabel }}<ArrowUpRight :size="14" aria-hidden="true" /></span>
                </a>
                <div v-if="row.triage && row.target.kind === 'engineering'" class="bot-overview-row-triage">
                  <GitMerge :size="14" aria-hidden="true" />
                  <span class="min-w-0 flex-1">
                    MR {{ row.triage.mergeRequest }} · {{ row.triage.itemCount }} 条建议<template v-if="row.triage.latestTitle"> · {{ row.triage.latestTitle }}</template><template v-if="row.triage.checkedAt"> · 最近核对 {{ formatTime(row.triage.checkedAt) }}</template><template v-if="row.triage.stale"> · 待更新</template>
                  </span>
                  <Button as-child variant="ghost" size="sm">
                    <a :id="'bot-overview-row-' + row.id + '-triage'" :href="href(triageDestination(row.target.deliveryId, row.target.specId))"
                      @click.exact.prevent="emit('open', triageDestination(row.target.deliveryId, row.target.specId), 'bot-overview-row-' + row.id + '-triage', section.id)">
                      查看原分诊
                    </a>
                  </Button>
                </div>
              </li>
            </ul>
          </section>
        </div>

        <p v-if="!items.length && !triageOnly.length" class="bot-overview-footnote muted">
          <ListTodo :size="14" aria-hidden="true" />
          <span>当前没有待办或运行记录，可从左栏打开助手、频道或工程任务。</span>
        </p>
      </template>
    </div>
  </div>
</template>
