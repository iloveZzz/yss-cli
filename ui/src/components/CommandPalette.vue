<script setup lang="ts">
import { useEventListener, useIntervalFn } from '@vueuse/core'
import { readBoard } from '@/services/acceptance-board'
import { computed, nextTick, onBeforeUnmount, onMounted, shallowRef, useTemplateRef, watch } from 'vue'
import { useRouter, type LocationQueryRaw } from 'vue-router'
import {
  Activity,
  BookOpen,
  Bookmark,
  Bot,
  CircleDot,
  CornerDownLeft,
  FileText,
  FolderKanban,
  GitBranch,
  GitPullRequest,
  Hash,
  LayoutDashboard,
  ListTodo,
  Pin,
  PinOff,
  RefreshCw,
  Search,
  Settings,
  Sparkles,
  X,
} from '@lucide/vue'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { encodeWorkQuery, savedSpecQuery } from '@/domains/spec'
import {
  getBotCatalog,
  searchBotRecords,
  type BotCatalog,
  type BotSearchHit,
} from '@/services/workbench-bots'
import {
  DELEGATION_STATUS_LABELS,
  listOverviewDelegations,
  type DelegationTreeNodeView,
} from '@/services/workbench-delegation'
import { listWikiLibraries, type WikiLibraryEntry } from '@/services/workbench-wiki'
import { isMacPlatform } from '@/services/desktop-window'
import type { HomeRunningItem } from '@/services/workbench-home'
import type { ProjectRecord, SavedView } from '@/services/workbench-model'

interface SpecEntry {
  id: string
  projectId: string
  title: string
  status?: string
}

type PaletteGroup =
  | '导航'
  | '运行中'
  | '收藏视图'
  | '工程'
  | '规格'
  | '知识库'
  | '助手与频道'
  | '记忆与对话命中'
  | '交付任务'
  | '多 Bot 协作'
  | '跨模块搜索'
  | '快捷操作'

interface PaletteItem {
  id: string
  group: PaletteGroup
  title: string
  subtitle?: string
  keywords: string
  icon:
    | 'workbench'
    | 'projects'
    | 'specs'
    | 'wiki'
    | 'mr'
    | 'tasks'
    | 'issues'
    | 'bots'
    | 'settings'
    | 'project'
    | 'spec'
    | 'assistant'
    | 'channel'
    | 'pin'
    | 'refresh'
    | 'savedView'
    | 'running'
    | 'memory'
    | 'delegation'
    | 'search'
  run: () => void
}

const props = defineProps<{
  projects: readonly ProjectRecord[]
  specs: readonly SpecEntry[]
  savedViews?: readonly SavedView[]
  runningItems?: readonly HomeRunningItem[]
  currentProjectId?: string
  isDesktop: boolean
  alwaysOnTop: boolean
  canRefresh: boolean
}>()

const open = defineModel<boolean>('open', { required: true })
const emit = defineEmits<{
  toggleAlwaysOnTop: []
  refresh: []
}>()

const router = useRouter()
const boardHits = shallowRef<PaletteItem[]>([])
const query = shallowRef('')
const activeIndex = shallowRef(0)
const inputRef = useTemplateRef<HTMLInputElement>('inputRef')
const listRef = useTemplateRef<HTMLElement>('listRef')
const botCatalog = shallowRef<BotCatalog | null>(null)
const wikiLibraries = shallowRef<WikiLibraryEntry[]>([])
const deepSearchHits = shallowRef<BotSearchHit[]>([])
const delegationHits = shallowRef<DelegationTreeNodeView[]>([])
const deepSearching = shallowRef(false)
let openFetchController: AbortController | undefined
let deepSearchController: AbortController | undefined
let deepSearchTimer: ReturnType<typeof setTimeout> | undefined

const shortcutHint = isMacPlatform ? '⌘K' : 'Ctrl+K'

const EMPTY_QUERY_GROUP_LIMITS: Record<PaletteGroup, number> = {
  导航: 9,
  运行中: 4,
  收藏视图: 4,
  工程: 5,
  规格: 6,
  知识库: 4,
  助手与频道: 5,
  记忆与对话命中: 4,
  交付任务: 4,
  '多 Bot 协作': 4,
  跨模块搜索: 4,
  快捷操作: 4,
}

const projectNameMap = computed(() => new Map(props.projects.map(p => [p.id, p.name])))

function go(target: string | { path: string; query?: LocationQueryRaw }) {
  open.value = false
  void router.push(target)
}

function searchHitTypeLabel(hit: BotSearchHit): string {
  if (hit.experience) return '工作经验'
  switch (hit.type) {
    case 'personal_memory':
      return '个人记忆'
    case 'project_fact':
      return '工程事实'
    case 'episodic_log':
      return '情景日志'
    case 'conversation_round':
      return '对话回合'
    default:
      return 'Bot'
  }
}

function openSearchHit(hit: BotSearchHit) {
  if (hit.conversationId) {
    const q: Record<string, string> = { conversation: hit.conversationId }
    if (hit.roundId) q.round = hit.roundId
    go({ path: '/bots', query: q })
    return
  }
  if (hit.specId) {
    go(`/specs/${encodeURIComponent(hit.specId)}`)
    return
  }
  go('/bots')
}

const staticItems = computed<PaletteItem[]>(() => {
  const items: PaletteItem[] = [
    { id: 'nav-workbench', group: '导航', title: '工作台首页', subtitle: '查看规格、AI 审批与作业', keywords: 'workbench home 首页 工作台', icon: 'workbench', run: () => go('/workbench') },
    { id: 'nav-projects', group: '导航', title: '工程登记', subtitle: '本机设置 · 停用、归档与恢复', keywords: 'projects repos 工程 项目 移除 删除 初始化', icon: 'projects', run: () => go('/settings?section=projects') },
    { id: 'nav-homes', group: '导航', title: '产品 Home', subtitle: '本机设置 · 仓库地图与绑定', keywords: 'home 工程 绑定', icon: 'projects', run: () => go('/settings?section=homes') },
    { id: 'nav-specs', group: '导航', title: '规格', subtitle: '按标题、工程、正文或条款查找规格', keywords: 'specs 规格 需求 clauses FR AC 条款 验收', icon: 'specs', run: () => go('/specs') },
    { id: 'nav-wiki', group: '导航', title: '知识库', subtitle: '工程与产品 Wiki 文档', keywords: 'wiki docs 知识库 文档', icon: 'wiki', run: () => go('/wiki') },
    { id: 'nav-tasks', group: '导航', title: '任务', subtitle: '我的工作、团队任务、需求进展', keywords: 'tasks 待办 待我处理 个人计划 已处理 需求 验收', icon: 'tasks', run: () => go('/tasks') },
    { id: 'nav-mr', group: '导航', title: '仓库 · PR/MR', subtitle: '合并请求列表', keywords: 'merge requests pr mr 合并请求', icon: 'mr', run: () => go('/merge-requests') },
    { id: 'nav-issues', group: '导航', title: '仓库 · 议题', subtitle: '问题与工单追踪', keywords: 'issues 工单 缺陷', icon: 'issues', run: () => go('/issues') },
    { id: 'nav-bots', group: '导航', title: 'Bot 工作区', subtitle: '助手、频道、对话画布', keywords: 'bots assistant agent 助手 频道 机器人', icon: 'bots', run: () => go('/bots') },
    { id: 'nav-settings', group: '导航', title: '本机设置', subtitle: '诊断、桌面控制、移动设备与备份恢复', keywords: 'settings config cua mobile 设置 配置', icon: 'settings', run: () => go('/settings') },
  ]

  for (const runItem of (props.runningItems ?? []).slice(0, 8)) {
    items.push({
      id: `run-${runItem.id}`,
      group: '运行中',
      title: runItem.title,
      subtitle: [runItem.stateLabel, runItem.projectName, runItem.botName].filter(Boolean).join(' · '),
      keywords: `${runItem.title} ${runItem.stateLabel} ${runItem.projectName ?? ''} ${runItem.botName ?? ''} running 运行中 job`,
      icon: 'running',
      run: () => go(runItem.route),
    })
  }

  for (const view of props.savedViews ?? []) {
    if (view.query.entity !== 'spec') continue
    items.push({
      id: `view-${view.id}`,
      group: '收藏视图',
      title: view.name,
      subtitle: 'Spec 收藏筛选视图',
      keywords: `${view.name} saved view 视图 收藏 筛选`,
      icon: 'savedView',
      run: () => go({ path: '/specs', query: encodeWorkQuery(savedSpecQuery(view), view.id) }),
    })
  }

  for (const project of props.projects) {
    if (project.disposition === 'removed') continue
    const suffix = project.disposition === 'archived' ? '（已归档）' : project.active ? '' : '（已停用）'
    items.push({
      id: `proj-${project.id}`,
      group: '工程',
      title: project.name + suffix,
      subtitle: project.rootPath,
      keywords: `${project.name} ${project.rootPath} project 工程`,
      icon: 'project',
      run: () => go(`/projects/${encodeURIComponent(project.id)}`),
    })
  }

  for (const spec of props.specs) {
    const projectName = projectNameMap.value.get(spec.projectId) ?? ''
    items.push({
      id: `spec-${spec.id}`,
      group: '规格',
      title: spec.title,
      subtitle: projectName ? `${projectName} · ${spec.id.slice(0, 8)}` : spec.id.slice(0, 8),
      keywords: `${spec.title} ${projectName} ${spec.id} spec 规格`,
      icon: 'spec',
      run: () => go(`/specs/${encodeURIComponent(spec.id)}`),
    })
  }

  for (const lib of wikiLibraries.value) {
    items.push({
      id: `wiki-${lib.kind}-${lib.id}`,
      group: '知识库',
      title: lib.title,
      subtitle: lib.kind === 'home' ? '产品 Home 知识库' : '工程知识库',
      keywords: `${lib.title} ${lib.root} wiki 知识库 文档`,
      icon: 'wiki',
      run: () => go(
        lib.kind === 'home'
          ? `/projects/homes/${encodeURIComponent(lib.id)}/wiki`
          : `/wiki/projects/${encodeURIComponent(lib.id)}`,
      ),
    })
  }

  if (botCatalog.value) {
    for (const bot of botCatalog.value.catalog.assistants) {
      if (bot.archived) continue
      const conv = botCatalog.value.conversations.find(c => c.ownerId === bot.id && !c.archived)
      items.push({
        id: `bot-${bot.id}`,
        group: '助手与频道',
        title: bot.settings.name,
        subtitle: bot.settings.title || 'Bot 助手',
        keywords: `${bot.settings.name} ${bot.settings.title} assistant bot 助手`,
        icon: 'assistant',
        run: () => go(conv ? { path: '/bots', query: { conversation: conv.id } } : '/bots'),
      })
    }
    for (const channel of botCatalog.value.catalog.channels) {
      if (channel.archived) continue
      items.push({
        id: `ch-${channel.id}`,
        group: '助手与频道',
        title: channel.settings.name,
        subtitle: channel.settings.title || '协作频道',
        keywords: `${channel.settings.name} ${channel.settings.title} channel 频道`,
        icon: 'channel',
        run: () => go(channel.currentId ? { path: '/bots', query: { conversation: channel.currentId } } : '/bots'),
      })
    }
  }

  if (props.canRefresh) {
    items.push({
      id: 'act-refresh',
      group: '快捷操作',
      title: '刷新当前页面',
      subtitle: '重新拉取当前视图数据',
      keywords: 'refresh reload 刷新 重新加载',
      icon: 'refresh',
      run: () => {
        open.value = false
        emit('refresh')
      },
    })
  }
  if (props.isDesktop) {
    items.push({
      id: 'act-pin',
      group: '快捷操作',
      title: props.alwaysOnTop ? '取消窗口置顶' : '置顶当前窗口',
      subtitle: '切换桌面窗口 Always on Top',
      keywords: 'pin top always on top 置顶 窗口',
      icon: 'pin',
      run: () => {
        open.value = false
        emit('toggleAlwaysOnTop')
      },
    })
  }

  return items
})

const filteredItems = computed<PaletteItem[]>(() => {
  const rawQuery = query.value.trim()
  const tokens = rawQuery.toLocaleLowerCase().split(/\s+/).filter(Boolean)
  if (!tokens.length) {
    const quick: PaletteItem[] = []
    const byGroup = new Map<string, number>()
    for (const item of staticItems.value) {
      const limit = EMPTY_QUERY_GROUP_LIMITS[item.group] ?? 4
      const count = byGroup.get(item.group) ?? 0
      if (count >= limit) continue
      byGroup.set(item.group, count + 1)
      quick.push(item)
    }
    return quick
  }

  const localMatches: PaletteItem[] = []
  const byGroup = new Map<string, number>()
  for (const item of staticItems.value) {
    const hay = `${item.title} ${item.subtitle ?? ''} ${item.keywords}`.toLocaleLowerCase()
    if (!tokens.every(token => hay.includes(token))) continue
    const limit = item.group === '规格' ? 12 : 6
    const count = byGroup.get(item.group) ?? 0
    if (count >= limit) continue
    byGroup.set(item.group, count + 1)
    localMatches.push(item)
  }


  const delegationItems: PaletteItem[] = delegationHits.value.slice(0, 6).map(node => ({
    id: `dlg-${node.task.id}`,
    group: '多 Bot 协作',
    title: node.task.title,
    subtitle: [
      DELEGATION_STATUS_LABELS[node.task.status] ?? node.task.status,
      node.task.targetProjectName,
    ].filter(Boolean).join(' · '),
    keywords: node.task.title,
    icon: 'delegation',
    run: () => go(
      node.canOpenConversation && !node.maskedUnauthorized && node.task.calleeConversationId
        ? { path: '/bots', query: { conversation: node.task.calleeConversationId } }
        : { path: '/bots', query: { collaboration: node.task.id } },
    ),
  }))

  const memoryItems: PaletteItem[] = deepSearchHits.value.slice(0, 8).map(hit => {
    const pName = hit.projectId ? projectNameMap.value.get(hit.projectId) : undefined
    const label = searchHitTypeLabel(hit)
    return {
      id: `hit-${hit.type}-${hit.id}`,
      group: '记忆与对话命中',
      title: hit.title || hit.snippet.slice(0, 48),
      subtitle: [label, pName, hit.snippet.slice(0, 68)].filter(Boolean).join(' · '),
      keywords: hit.title,
      icon: 'memory',
      run: () => openSearchHit(hit),
    }
  })

  const projectParam = props.currentProjectId ? { project: props.currentProjectId } : {}
  const crossModuleJumps: PaletteItem[] = [
    {
      id: 'jump-specs',
      group: '跨模块搜索',
      title: `在 Spec 列表搜索「${rawQuery}」`,
      subtitle: '在规格中搜索全文',
      keywords: rawQuery,
      icon: 'search',
      run: () => go({ path: '/specs', query: { q: rawQuery, ...projectParam } }),
    },
    {
      id: 'jump-clauses',
      group: '跨模块搜索',
      title: `在需求与验收中搜索「${rawQuery}」`,
      subtitle: '按编号或原文查找条款',
      keywords: rawQuery,
      icon: 'spec',
      run: () => go({ path: '/specs', query: {
        view: 'clauses', cDim: /^FR-/i.test(rawQuery) ? 'fr' : 'ac', cQ: rawQuery, ...projectParam
      } }),
    },
    {
      id: 'jump-mr',
      group: '跨模块搜索',
      title: `在 PR / MR 中搜索「${rawQuery}」`,
      subtitle: '打开仓库中的 PR/MR 列表检索',
      keywords: rawQuery,
      icon: 'mr',
      run: () => go({ path: '/merge-requests', query: { q: rawQuery, ...projectParam } }),
    },
    {
      id: 'jump-issues',
      group: '跨模块搜索',
      title: `在议题中搜索「${rawQuery}」`,
      subtitle: '打开仓库中的议题列表检索',
      keywords: rawQuery,
      icon: 'issues',
      run: () => go({ path: '/issues', query: { q: rawQuery, ...projectParam } }),
    },
  ]

  const remoteMatches = [...memoryItems, ...delegationItems].slice(0, 20)
  return [
    ...boardHits.value,
    ...localMatches.slice(0, 32),
    ...remoteMatches,
    ...crossModuleJumps,
  ]
})

const groupedItems = computed(() => {
  const map = new Map<string, { item: PaletteItem; index: number }[]>()
  filteredItems.value.forEach((item, index) => {
    const bucket = map.get(item.group)
    if (bucket) bucket.push({ item, index })
    else map.set(item.group, [{ item, index }])
  })
  return Array.from(map.entries(), ([group, entries]) => ({ group, entries }))
})

watch(filteredItems, (list) => {
  if (activeIndex.value >= list.length) activeIndex.value = 0
})

let boardController: AbortController | undefined
function refreshBoardHits() {
  boardController?.abort()
  const trimmed = query.value.trim()
  if (!open.value || trimmed.length < 2 || document.hidden) return
  const controller = new AbortController()
  boardController = controller
  const { team } = router.currentRoute.value.query
  const scope = typeof team === 'string' ? team : ''
  void readBoard(scope, controller.signal).then(board => {
    if (controller.signal.aborted || !open.value || team !== router.currentRoute.value.query.team) return
    const words = trimmed.toLowerCase().split(/\s+/)
    boardHits.value = board.tasks.filter(t => {
      const text = [`#${t.number}`, t.title, t.next, t.owner, t.product, ...t.scope?.clauses ?? [],
        ...t.scope?.requirements ?? [], ...t.attempts.map(a => a.actor), ...t.proofs.map(p => p.scenario)].join(' ').toLowerCase()
      return words.every(w => text.includes(w))
    }).slice(0, 6).map(t => ({
      id: 'board-' + t.id, group: '交付任务', title: `#${t.number} ${t.title}`, icon: 'tasks',
      subtitle: [t.personal ? '个人计划' : t.shared ? '团队' : '本机', t.stage, t.next].join(' · '),
      keywords: '', run: () => go({path:'/tasks',query:{team:scope || undefined,work:t.id}}),
    }))
  }).catch(() => { if (!controller.signal.aborted) boardHits.value = [] })
}
const boardPoll = useIntervalFn(refreshBoardHits, 15000, { immediate: false })
useEventListener(window, 'focus', refreshBoardHits)
onBeforeUnmount(() => boardController?.abort())

watch(query, (val) => {
  boardController?.abort()
  if (deepSearchTimer) clearTimeout(deepSearchTimer)
  deepSearchController?.abort()
  boardHits.value = []
  const trimmed = val.trim()
  if (!open.value || trimmed.length < 2) {
    deepSearchHits.value = []
    delegationHits.value = []
    deepSearching.value = false
    return
  }
  deepSearching.value = true
  deepSearchTimer = setTimeout(() => {
    const controller = new AbortController()
    deepSearchController = controller
    refreshBoardHits()
    void Promise.allSettled([
      searchBotRecords(trimmed, { limit: 8 }, controller.signal),
      listOverviewDelegations({ q: trimmed, limit: 6 }, controller.signal),
    ])
      .then(([botRes, dlgRes]) => {
        if (controller.signal.aborted) return
        deepSearchHits.value = botRes.status === 'fulfilled' ? botRes.value.hits.filter(hit => hit.type !== 'delivery_summary' && (!hit.deliveryId || !!hit.conversationId)) : []
        delegationHits.value = dlgRes.status === 'fulfilled' ? dlgRes.value.items : []
      })
      .finally(() => {
        if (deepSearchController === controller) {
          deepSearching.value = false
        }
      })
  }, 200)
})

watch(() => router.currentRoute.value.fullPath, () => {
  boardController?.abort()
  boardHits.value = []
})
watch(open, (visible) => {
  if (visible) boardPoll.resume()
  else {
    boardPoll.pause()
    boardController?.abort()
  }
  boardHits.value = []
  if (!visible) {
    query.value = ''
    activeIndex.value = 0
    deepSearchHits.value = []
    delegationHits.value = []
    deepSearching.value = false
    if (deepSearchTimer) clearTimeout(deepSearchTimer)
    openFetchController?.abort()
    deepSearchController?.abort()
    return
  }
  void nextTick(() => {
    inputRef.value?.focus({ preventScroll: true })
  })
  openFetchController?.abort()
  const controller = new AbortController()
  openFetchController = controller
  void getBotCatalog(controller.signal)
    .then(data => {
      if (!controller.signal.aborted) botCatalog.value = data
    })
    .catch(() => {})
  void listWikiLibraries(controller.signal)
    .then(data => {
      if (!controller.signal.aborted) wikiLibraries.value = data
    })
    .catch(() => {})
})

function scrollActiveIntoView() {
  void nextTick(() => {
    const el = listRef.value?.querySelector<HTMLElement>(`[data-palette-index="${activeIndex.value}"]`)
    el?.scrollIntoView({ block: 'nearest' })
  })
}

function onInputKeydown(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return
  const total = filteredItems.value.length
  if (event.key === 'ArrowDown') {
    event.preventDefault()
    if (!total) return
    activeIndex.value = (activeIndex.value + 1) % total
    scrollActiveIntoView()
  } else if (event.key === 'ArrowUp') {
    event.preventDefault()
    if (!total) return
    activeIndex.value = (activeIndex.value - 1 + total) % total
    scrollActiveIntoView()
  } else if (event.key === 'Enter') {
    event.preventDefault()
    event.stopPropagation()
    if (!event.repeat) filteredItems.value[activeIndex.value]?.run()
  } else if (event.key === 'Escape' && query.value) {
    event.preventDefault()
    event.stopPropagation()
    query.value = ''
  }
}

function onGlobalKeydown(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229 || event.repeat) return
  const hotkey = isMacPlatform
    ? (event.metaKey && !event.ctrlKey && !event.altKey && event.key.toLowerCase() === 'k')
    : (event.ctrlKey && !event.metaKey && !event.altKey && event.key.toLowerCase() === 'k')
  if (!hotkey) return
  event.preventDefault()
  open.value = !open.value
}

onMounted(() => {
  window.addEventListener('keydown', onGlobalKeydown)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onGlobalKeydown)
  if (deepSearchTimer) clearTimeout(deepSearchTimer)
  openFetchController?.abort()
  deepSearchController?.abort()
})
</script>

<template>
  <Dialog v-model:open="open">
    <DialogContent :show-close-button="false" class="command-palette-dialog p-0 gap-0 translate-y-0">
      <DialogTitle class="sr-only">全局快捷搜索与命令面板</DialogTitle>
      <DialogDescription class="sr-only">搜索并快速跳转到工程、规格、Bot 助手与工作台页面</DialogDescription>

      <div class="palette-search-row">
        <Search :size="15" class="palette-search-icon" aria-hidden="true" />
        <input
          ref="inputRef"
          v-model="query"
          type="text"
          role="combobox"
          aria-expanded="true"
          aria-controls="command-palette-listbox"
          :aria-activedescendant="filteredItems[activeIndex] ? `command-palette-opt-${activeIndex}` : undefined"
          aria-label="搜索工程、规格、记忆、协作、知识库或页面"
          placeholder="搜索工程、Spec、记忆、协作、视图、Wiki…"
          autocomplete="off"
          spellcheck="false"
          class="palette-search-input"
          @keydown="onInputKeydown"
        >
        <button
          v-if="query"
          type="button"
          class="palette-clear-btn"
          aria-label="清除搜索"
          @click="query = ''; inputRef?.focus()"
        >
          <X :size="13" aria-hidden="true" />
        </button>
        <kbd class="palette-kbd">Esc</kbd>
      </div>

      <div
        id="command-palette-listbox"
        ref="listRef"
        v-scroll-edges
        class="palette-results workbench-scroll scroll-fade-y"
        role="listbox"
        aria-label="快捷搜索结果"
      >
        <div v-for="section in groupedItems" :key="section.group" class="palette-group" role="group" :aria-label="section.group">
          <div class="palette-group-title">{{ section.group }}</div>
          <button
            v-for="{ item, index } in section.entries"
            :id="`command-palette-opt-${index}`"
            :key="item.id"
            type="button"
            role="option"
            :data-palette-index="index"
            :data-active="index === activeIndex || undefined"
            :aria-selected="index === activeIndex"
            class="palette-item"
            @pointermove="activeIndex = index"
            @click="item.run()"
          >
              <span class="palette-item-icon" aria-hidden="true">
                <LayoutDashboard v-if="item.icon === 'workbench'" :size="14" />
                <FolderKanban v-else-if="item.icon === 'projects' || item.icon === 'project'" :size="14" />
                <FileText v-else-if="item.icon === 'specs' || item.icon === 'spec'" :size="14" />
                <BookOpen v-else-if="item.icon === 'wiki'" :size="14" />
                <GitPullRequest v-else-if="item.icon === 'mr'" :size="14" />
                <ListTodo v-else-if="item.icon === 'tasks'" :size="14" />
                <CircleDot v-else-if="item.icon === 'issues'" :size="14" />
                <Bot v-else-if="item.icon === 'bots' || item.icon === 'assistant'" :size="14" />
                <Hash v-else-if="item.icon === 'channel'" :size="14" />
                <Settings v-else-if="item.icon === 'settings'" :size="14" />
                <Bookmark v-else-if="item.icon === 'savedView'" :size="14" />
                <Activity v-else-if="item.icon === 'running'" :size="14" />
                <Sparkles v-else-if="item.icon === 'memory'" :size="14" />
                <GitBranch v-else-if="item.icon === 'delegation'" :size="14" />
                <Search v-else-if="item.icon === 'search'" :size="14" />
                <RefreshCw v-else-if="item.icon === 'refresh'" :size="14" />
                <PinOff v-else-if="item.icon === 'pin' && alwaysOnTop" :size="14" />
                <Pin v-else :size="14" />
              </span>
              <span class="palette-item-copy">
                <span class="palette-item-title truncate">{{ item.title }}</span>
                <span v-if="item.subtitle" class="palette-item-sub truncate">{{ item.subtitle }}</span>
              </span>
              <CornerDownLeft v-if="index === activeIndex" :size="13" class="palette-enter-hint" aria-hidden="true" />
          </button>
        </div>
      </div>

      <div class="palette-footer">
        <span aria-hidden="true"><kbd>↑</kbd><kbd>↓</kbd> 选择</span>
        <span aria-hidden="true"><kbd>↵</kbd> 打开</span>
        <span role="status" class="palette-searching-hint">{{ deepSearching ? '正在检索记忆与协作记录…' : '' }}</span>
        <span class="ms-auto" aria-hidden="true">快捷键 <kbd>{{ shortcutHint }}</kbd></span>
      </div>
    </DialogContent>
  </Dialog>
</template>

<style scoped>
:global(.command-palette-dialog[data-slot='dialog-content']) {
  --palette-top: clamp(calc(var(--workbench-topbar-height, 40px) + 16px), 14vh, 132px);
  top: var(--palette-top);
  left: 50%;
  translate: -50% 0;
  transform-origin: 50% 0;
  display: flex;
  flex-direction: column;
  gap: 0;
  width: min(560px, calc(100vw - 24px));
  max-width: 560px;
  max-height: calc(100dvh - var(--palette-top) - 24px);
  padding: 0;
  overflow: hidden;
  border-radius: 14px;
  border: 1px solid var(--workbench-glass-edge);
  background-color: var(--workbench-glass-popup);
  -webkit-backdrop-filter: var(--workbench-glass-blur);
  backdrop-filter: var(--workbench-glass-blur);
}
.palette-search-row {
  display: flex;
  flex: none;
  align-items: center;
  gap: 8px;
  min-width: 0;
  padding: 11px 14px;
  border-bottom: 1px solid var(--yss-colors-border);
}
.palette-search-icon {
  flex: none;
  color: var(--brand-color-text-secondary);
}
.palette-search-input {
  flex: 1 1 auto;
  min-width: 0;
  height: 28px;
  min-height: 28px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--yss-colors-text-title);
  font-size: 14px;
  line-height: 1.4;
  outline: none;
}
.palette-search-input::placeholder {
  color: var(--brand-color-text-secondary);
  opacity: 0.78;
}
.palette-clear-btn {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  min-height: 22px;
  padding: 0;
  border: 0;
  border-radius: 999px;
  background: rgb(23 26 32 / 6%);
  color: var(--brand-color-text-secondary);
}
.palette-clear-btn:hover {
  background: rgb(23 26 32 / 12%);
  color: var(--yss-colors-text-title);
}
.palette-kbd {
  flex: none;
  padding: 1px 6px;
  border: 1px solid var(--yss-colors-border);
  border-radius: 5px;
  background: var(--brand-color-fill-secondary);
  color: var(--brand-color-text-secondary);
  font-family: inherit;
  font-size: 11px;
  line-height: 1.45;
}
.palette-results {
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  height: min(56dvh, 420px);
  overflow-x: hidden;
  overflow-y: auto;
  padding: 6px;
  overscroll-behavior: contain;
  scrollbar-gutter: stable;
}
.palette-group {
  min-width: 0;
}
.palette-group + .palette-group {
  margin-top: 6px;
  padding-top: 6px;
  border-top: 1px solid rgb(23 26 32 / 5%);
}
.palette-group-title {
  padding: 3px 10px 4px;
  font-size: 11px;
  font-weight: 600;
  color: var(--brand-color-text-secondary);
}
.palette-item {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-width: 0;
  min-height: 36px;
  padding: 6px 10px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--brand-color-text);
  text-align: left;
}
.palette-item:focus-visible {
  outline: 2px solid var(--yss-color-primary-control);
  outline-offset: -2px;
}
.palette-item[data-active='true'] {
  background: var(--yss-colors-primary-bg);
  color: var(--yss-color-primary-control-active);
}
.palette-item-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 24px;
  height: 24px;
  border-radius: 6px;
  background: rgb(23 26 32 / 5%);
  color: var(--brand-color-text-secondary);
}
.palette-item[data-active='true'] .palette-item-icon {
  background: rgb(62 106 225 / 14%);
  color: var(--yss-color-primary-control);
}
.palette-item-copy {
  display: flex;
  flex-direction: column;
  min-width: 0;
  flex: 1 1 auto;
}
.palette-item-title {
  font-size: 13px;
  font-weight: 540;
  line-height: 1.3;
}
.palette-item-sub {
  font-size: 11px;
  line-height: 1.3;
  color: var(--brand-color-text-secondary);
}
.palette-item[data-active='true'] .palette-item-sub {
  color: var(--yss-color-primary-control-active);
}
.palette-enter-hint {
  flex: none;
  opacity: 0.72;
}
.palette-empty {
  margin: 0;
  padding: 26px 14px;
  text-align: center;
  font-size: 12.5px;
  color: var(--brand-color-text-secondary);
}
.palette-footer {
  display: flex;
  flex: none;
  align-items: center;
  gap: 12px;
  min-width: 0;
  padding: 8px 14px;
  border-top: 1px solid var(--yss-colors-border);
  background: rgb(245 246 249 / 68%);
  font-size: 11px;
  color: var(--brand-color-text-secondary);
}
.palette-footer > span {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  white-space: nowrap;
}
.palette-searching-hint {
  color: var(--yss-color-primary-control-active);
  font-weight: 500;
}
.palette-searching-hint:empty {
  display: none;
}
.palette-footer kbd {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 17px;
  padding: 0 4px;
  border: 1px solid var(--yss-colors-border);
  border-radius: 4px;
  background: #fff;
  font-family: inherit;
  font-size: 10.5px;
  line-height: 1;
}
@media (prefers-reduced-transparency: reduce), (prefers-contrast: more), (forced-colors: active) {
  :global(.command-palette-dialog[data-slot='dialog-content']) {
    -webkit-backdrop-filter: none;
    backdrop-filter: none;
  }
}
</style>
