<script setup lang="ts">
import { computed, useTemplateRef } from 'vue'
import { ArrowUpRight, CircleAlert, CircleCheck, Clock3, FlaskConical, Folder, GitMerge, Inbox, ListTodo, MessagesSquare, RotateCcw, SlidersHorizontal } from '@lucide/vue'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import BotFeltAvatar from './BotFeltAvatar.vue'
import { kindLabels, noProject, overviewSections, type DeliveryTask, type OverviewRead, type OverviewRow, type OverviewSection, type OverviewTarget } from './overview'
import { demoReadTime, type OverviewDemoAction } from './useBotOverview'
import { objectLabel, type Bot, type Project, type Scene } from './model'

const props = defineProps<{
  rows: OverviewRow[]
  tasks: DeliveryTask[]
  total: number | null
  read: OverviewRead
  staleSource: 'conversation' | 'all' | ''
  otherEntry: boolean
  notice: string
  bots: Bot[]
  projects: Project[]
  scene: Scene
  hrefFor: (target: OverviewTarget) => string
}>()
const filters = defineModel<{ bot: string; project: string; kind: string }>('filters', { required: true })
const triageOpen = defineModel<boolean>('triageOpen', { required: true })
const emit = defineEmits<{
  open: [target: OverviewTarget, row?: OverviewRow]
  simulate: [event: OverviewDemoAction]
  resetFilters: []
}>()

const region = useTemplateRef<HTMLElement>('overviewRegion')
const sectionIcons = { attention: Inbox, running: Clock3, recent: CircleCheck }
const isFiltered = computed(() => Object.values(filters.value).some(value => value !== 'all'))
function matches(item: { bot: string; project: string; kind: string }) {
  return (filters.value.bot === 'all' || filters.value.bot === item.bot)
    && (filters.value.project === 'all' || filters.value.project === (item.project || 'none'))
    && (filters.value.kind === 'all' || filters.value.kind === item.kind)
}
const matched = computed(() => props.rows.filter(matches))
const sections = computed(() => overviewSections.map(section => ({
  ...section, rows: matched.value.filter(row => row.section === section.id),
})))
const triageOnly = computed(() => props.tasks.filter(task => task.triage && matches({ ...task, kind: 'engineering' })
  && !matched.value.some(row => row.target.kind === 'engineering' && row.target.id === task.id)))
const demoEvents = computed<{ id: OverviewDemoAction; label: string }[]>(() => {
  const events: { id: OverviewDemoAction; label: string }[] = [
    { id: 'read-error', label: '模拟首次读取失败' },
    { id: 'disconnect', label: '模拟短时断线' },
    { id: 'refresh', label: '模拟重新读回' },
  ]
  if (props.scene === 'overview') {
    events.push({ id: 'remote-answer', label: '模拟另一入口答复原问题' })
    if (!props.otherEntry) events.push({ id: 'local-admission', label: '模拟本入口受理未知' })
    events.push({ id: 'other-entry', label: props.otherEntry ? '回到发起入口视图' : '查看另一入口的共享记录' })
  }
  if (props.scene === 'overview-queue') events.push(
    { id: 'channel-stop', label: '模拟频道停止待核对' },
    { id: 'engineering-hold', label: '模拟分诊工程实际挂起' },
    { id: 'triage-revoke', label: '模拟撤回关联工程权限' },
  )
  if (props.tasks.some(task => task.current === 'A' && !task.listed)) events.push(
    { id: 'new-candidate', label: '冻结候选 B · A 仍可读' },
    { id: 'new-candidate-hidden', label: '冻结候选 B · A 已失去权限' },
  )
  return events
})

function setFilter(key: keyof typeof filters.value, value: unknown) {
  if (typeof value === 'string') filters.value = { ...filters.value, [key]: value }
}

function readScroll() {
  return region.value?.scrollTop ?? 0
}

function focusPosition(section?: OverviewSection, rowId?: string, position?: number) {
  const scroll = region.value
  if (!scroll) return
  if (position !== undefined) scroll.scrollTop = position
  const original = rowId ? document.getElementById('overview-row-' + rowId) : undefined
  const title = document.getElementById(section ? 'overview-' + section : 'overview-title')
  const row = !section || title?.parentElement?.contains(original ?? null) ? original : undefined
  const triageTrigger = !section && rowId?.endsWith('-triage') ? document.getElementById('overview-triage-trigger') : undefined
  const target = row ?? triageTrigger ?? title ?? document.getElementById('overview-title')
  if (target) {
    if (position === undefined || !row) target.scrollIntoView({ block: 'nearest' })
    target.focus({ preventScroll: true })
  }
}

defineExpose({ readScroll, focusPosition })
</script>

<template>
  <div ref="overviewRegion" class="overview-scroll">
    <div class="overview-page overview-board-page">
      <header class="overview-page-heading">
        <div>
          <h2 id="overview-title" tabindex="-1">总览</h2>
          <p v-if="otherEntry" class="overview-muted">另一入口 · 共享记录</p>
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger as-child>
            <Button variant="outline" size="sm" class="overview-demo"><FlaskConical aria-hidden="true" />演练控制</Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" class="workspace-menu overview-demo-menu">
            <DropdownMenuItem v-for="item in demoEvents" :key="item.id" @select="emit('simulate', item.id)">
              {{ item.label }}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </header>

      <Alert v-if="read === 'error'" class="overview-alert" role="alert">
        <CircleAlert aria-hidden="true" />
        <AlertTitle>暂时无法读取总览</AlertTitle>
        <AlertDescription>尚未取得可用记录，全部待办数未知。</AlertDescription>
        <Button variant="outline" size="sm" @click="emit('simulate', 'refresh')"><RotateCcw aria-hidden="true" />重试</Button>
      </Alert>
      <template v-else>
        <Alert v-if="read === 'stale'" class="overview-alert" role="status">
          <CircleAlert aria-hidden="true" />
          <AlertTitle>待更新</AlertTitle>
          <AlertDescription>{{ staleSource === 'conversation' ? '来源会话等待重新读回' : '工程和会话来源暂不可读' }}。显示最后可见结果，最近成功读取 {{ demoReadTime }}。</AlertDescription>
          <Button variant="outline" size="sm" @click="emit('simulate', 'refresh')"><RotateCcw aria-hidden="true" />重新读取</Button>
        </Alert>

        <div class="overview-filters">
          <div class="overview-filter-title"><SlidersHorizontal aria-hidden="true" :size="15" /><span>筛选</span></div>
          <div class="overview-filter-grid">
            <Select :model-value="filters.bot" @update:model-value="setFilter('bot', $event)">
              <SelectTrigger class="overview-filter" aria-label="按 Bot 筛选"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">全部 Bot</SelectItem>
                <SelectItem v-for="bot in bots" :key="bot.id" :value="bot.id">{{ objectLabel(bot, bots) }}</SelectItem>
              </SelectContent>
            </Select>
            <Select :model-value="filters.project" @update:model-value="setFilter('project', $event)">
              <SelectTrigger class="overview-filter" aria-label="按工程筛选"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">全部工程</SelectItem>
                <SelectItem v-for="project in projects" :key="project.id" :value="project.id">{{ project.name }}</SelectItem>
                <SelectItem value="none">{{ noProject }}</SelectItem>
              </SelectContent>
            </Select>
            <Select :model-value="filters.kind" @update:model-value="setFilter('kind', $event)">
              <SelectTrigger class="overview-filter" aria-label="按记录类型筛选"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">全部类型</SelectItem>
                <SelectItem v-for="(label, kind) in kindLabels" :key="kind" :value="kind">{{ label }}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div class="overview-filter-result">
            <span aria-live="polite">
              <template v-if="isFiltered">匹配 {{ matched.length }} 项 · </template>
              全部待办 <strong>{{ total }}</strong> 项<template v-if="read === 'stale'"> · 待更新</template>
            </span>
            <Button v-if="isFiltered" variant="ghost" size="sm" @click="emit('resetFilters')">清除筛选</Button>
          </div>
        </div>

        <p v-if="notice" class="overview-notice" role="status">{{ notice }}</p>
        <Collapsible v-if="triageOnly.length" v-model:open="triageOpen" class="overview-triage-shelf">
          <CollapsibleTrigger as-child>
            <Button id="overview-triage-trigger" variant="ghost" class="overview-triage-toggle">
              <GitMerge aria-hidden="true" />工程分诊 <span>{{ triageOnly.length }}</span>
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <ul class="overview-triage-items">
              <li v-for="task in triageOnly" :key="task.id">
                <div>
                  <strong>{{ task.title }}</strong>
                  <p>{{ task.projectLabel }} · MR {{ task.triage?.mergeRequest }} · {{ task.triage?.title }} · 最近核对 {{ task.triage?.checkedAt }}</p>
                </div>
                <Button :id="'overview-row-' + task.id + '-triage'" as="a" :href="hrefFor({ kind: 'engineering', id: task.id, view: 'triage' })"
                  size="sm" variant="outline" @click.exact.prevent="emit('open', { kind: 'engineering', id: task.id, view: 'triage' })">
                  查看原分诊<ArrowUpRight aria-hidden="true" />
                </Button>
              </li>
            </ul>
          </CollapsibleContent>
        </Collapsible>

        <div class="overview-board">
          <section v-for="section in sections" :key="section.id" class="overview-column" :aria-labelledby="'overview-' + section.id">
            <h3 :id="'overview-' + section.id" class="overview-column-heading" tabindex="-1">
              <span class="overview-column-icon" :data-section="section.id"><component :is="sectionIcons[section.id]" aria-hidden="true" /></span>
              <span>{{ section.label }}</span>
              <span class="overview-column-count">{{ section.rows.length }}</span>
            </h3>
            <p v-if="!section.rows.length" class="overview-column-empty">
              {{ isFiltered ? '没有符合筛选条件的记录' : section.empty }}
            </p>
            <ul v-else class="overview-list">
              <li v-for="row in section.rows" :key="row.id">
                <article class="overview-card" :data-tone="row.tone">
                  <a :id="'overview-row-' + row.id" :href="hrefFor(row.target)" :aria-label="row.action + ' · ' + row.title"
                    class="overview-card-link" @click.exact.prevent="emit('open', row.target, row)">
                    <header class="overview-card-header">
                      <BotFeltAvatar :profile="row.profile" :size="28" />
                      <div class="overview-card-bot">
                        <strong>{{ row.botLabel }}</strong>
                        <span>{{ kindLabels[row.kind] }}</span>
                      </div>
                      <span class="overview-status" :data-tone="row.tone">{{ row.state }}</span>
                    </header>
                    <h4>{{ row.title }}</h4>
                    <p v-if="row.description" class="overview-card-summary">{{ row.description }}</p>
                    <p v-if="row.context" class="overview-card-context">{{ row.context }}</p>
                    <div class="overview-card-meta">
                      <span v-if="row.owner" class="overview-card-source"><MessagesSquare aria-hidden="true" />{{ row.owner }}</span>
                      <span class="overview-card-source"><Folder aria-hidden="true" />{{ row.projectLabel }}</span>
                      <span>{{ row.host }}</span>
                      <time v-if="row.time" :datetime="row.time">{{ row.time }}</time>
                    </div>
                    <span class="overview-card-action">{{ row.action }}<ArrowUpRight aria-hidden="true" /></span>
                  </a>
                  <footer v-if="row.triage && row.target.kind === 'engineering'" class="overview-card-triage">
                    <span><GitMerge aria-hidden="true" />MR {{ row.triage.mergeRequest }} · {{ row.triage.title }} · 最近核对 {{ row.triage.checkedAt }}</span>
                    <Button :id="'overview-row-' + row.id + '-triage'" as="a"
                      :href="hrefFor({ kind: 'engineering', id: row.target.id, view: 'triage' })" variant="ghost" size="sm"
                      @click.exact.prevent="emit('open', { kind: 'engineering', id: row.target.id, view: 'triage' }, row)">查看原分诊</Button>
                  </footer>
                </article>
              </li>
            </ul>
          </section>
        </div>
        <p v-if="!rows.length" class="overview-footnote"><ListTodo :size="15" aria-hidden="true" />可从工作区导航打开助手、频道或工程任务。</p>
      </template>
    </div>
  </div>
</template>
