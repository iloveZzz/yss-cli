<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, shallowRef, useTemplateRef, watch } from 'vue'
import { useRouter } from 'vue-router'
import {
  BookOpen,
  Bot,
  CircleDot,
  CornerDownLeft,
  FileText,
  FolderKanban,
  GitPullRequest,
  Hash,
  History,
  LayoutDashboard,
  Pin,
  PinOff,
  RefreshCw,
  Search,
  Settings,
  X,
} from '@lucide/vue'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { getBotCatalog, type BotCatalog } from '@/services/workbench-bots'
import { isMacPlatform } from '@/services/desktop-window'
import type { ProjectRecord } from '@/services/workbench-model'

interface SpecEntry {
  id: string
  projectId: string
  title: string
  status?: string
}

interface PaletteItem {
  id: string
  group: '导航' | '工程' | '规格' | '助手与频道' | '快捷操作'
  title: string
  subtitle?: string
  keywords: string
  icon:
    | 'workbench'
    | 'projects'
    | 'specs'
    | 'wiki'
    | 'mr'
    | 'issues'
    | 'bots'
    | 'jobs'
    | 'settings'
    | 'project'
    | 'spec'
    | 'assistant'
    | 'channel'
    | 'pin'
    | 'refresh'
  run: () => void
}

const props = defineProps<{
  projects: readonly ProjectRecord[]
  specs: readonly SpecEntry[]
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
const query = shallowRef('')
const activeIndex = shallowRef(0)
const inputRef = useTemplateRef<HTMLInputElement>('inputRef')
const listRef = useTemplateRef<HTMLElement>('listRef')
const botCatalog = shallowRef<BotCatalog | null>(null)
let botFetchController: AbortController | undefined

const shortcutHint = isMacPlatform ? '⌘K' : 'Ctrl+K'

const projectNameMap = computed(() => new Map(props.projects.map(p => [p.id, p.name])))

function go(target: string | { path: string; query?: Record<string, string> }) {
  open.value = false
  void router.push(target)
}

const allItems = computed<PaletteItem[]>(() => {
  const items: PaletteItem[] = [
    { id: 'nav-workbench', group: '导航', title: '工作台首页', subtitle: '待办、执行与 Spec 推进', keywords: 'workbench home 首页 工作台', icon: 'workbench', run: () => go('/workbench') },
    { id: 'nav-projects', group: '导航', title: '产品工程', subtitle: '已登记工程与 Home 地图', keywords: 'projects repos 工程 项目', icon: 'projects', run: () => go('/projects') },
    { id: 'nav-specs', group: '导航', title: '规格管理', subtitle: '全部业务规格与进度', keywords: 'specs 规格 需求', icon: 'specs', run: () => go('/specs') },
    { id: 'nav-wiki', group: '导航', title: '知识库', subtitle: '工程与产品 Wiki 文档', keywords: 'wiki docs 知识库 文档', icon: 'wiki', run: () => go('/wiki') },
    { id: 'nav-mr', group: '导航', title: 'PR / MR', subtitle: '合并请求列表', keywords: 'merge requests pr mr 合并请求', icon: 'mr', run: () => go('/merge-requests') },
    { id: 'nav-issues', group: '导航', title: 'Issues', subtitle: '问题与工单追踪', keywords: 'issues 工单 缺陷', icon: 'issues', run: () => go('/issues') },
    { id: 'nav-bots', group: '导航', title: 'Bot 工作区', subtitle: '助手、频道与对话画布', keywords: 'bots assistant agent 助手 频道 机器人', icon: 'bots', run: () => go('/bots') },
    { id: 'nav-jobs', group: '导航', title: '执行记录', subtitle: '历史运行日志与成果', keywords: 'jobs runs 执行 记录 日志', icon: 'jobs', run: () => go('/jobs') },
    { id: 'nav-settings', group: '导航', title: '本机设置', subtitle: '诊断、备份恢复与环境配置', keywords: 'settings config 设置 配置', icon: 'settings', run: () => go('/settings') },
  ]

  for (const project of props.projects) {
    items.push({
      id: `proj-${project.id}`,
      group: '工程',
      title: project.active ? project.name : `${project.name}（已停用）`,
      subtitle: project.rootPath,
      keywords: `${project.name} ${project.rootPath} project 工程`,
      icon: 'project',
      run: () => go(`/projects/${encodeURIComponent(project.id)}`),
    })
  }

  for (const spec of props.specs.slice(0, 120)) {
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

const filteredItems = computed(() => {
  const tokens = query.value.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean)
  if (!tokens.length) {
    const quick: PaletteItem[] = []
    const byGroup = new Map<string, number>()
    for (const item of allItems.value) {
      const limit = item.group === '导航' ? 9 : item.group === '工程' ? 6 : item.group === '助手与频道' ? 6 : item.group === '规格' ? 6 : 4
      const count = byGroup.get(item.group) ?? 0
      if (count >= limit) continue
      byGroup.set(item.group, count + 1)
      quick.push(item)
    }
    return quick
  }
  return allItems.value
    .filter(item => {
      const hay = `${item.title} ${item.subtitle ?? ''} ${item.keywords}`.toLocaleLowerCase()
      return tokens.every(token => hay.includes(token))
    })
    .slice(0, 40)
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

watch(open, (visible) => {
  if (!visible) {
    query.value = ''
    activeIndex.value = 0
    return
  }
  void nextTick(() => {
    inputRef.value?.focus({ preventScroll: true })
  })
  botFetchController?.abort()
  const controller = new AbortController()
  botFetchController = controller
  void getBotCatalog(controller.signal)
    .then(data => {
      if (!controller.signal.aborted) botCatalog.value = data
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
  botFetchController?.abort()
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
          aria-label="搜索工程、规格、助手或页面"
          placeholder="搜索工程、Spec、Bot 助手或页面…"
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

      <div ref="listRef" v-scroll-edges class="palette-results workbench-scroll scroll-fade-y" role="listbox" aria-label="快捷搜索结果">
        <template v-if="groupedItems.length">
          <div v-for="section in groupedItems" :key="section.group" class="palette-group" role="group" :aria-label="section.group">
            <div class="palette-group-title">{{ section.group }}</div>
            <button
              v-for="{ item, index } in section.entries"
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
                <CircleDot v-else-if="item.icon === 'issues'" :size="14" />
                <Bot v-else-if="item.icon === 'bots' || item.icon === 'assistant'" :size="14" />
                <Hash v-else-if="item.icon === 'channel'" :size="14" />
                <History v-else-if="item.icon === 'jobs'" :size="14" />
                <Settings v-else-if="item.icon === 'settings'" :size="14" />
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
        </template>
        <p v-else class="palette-empty">未找到匹配「{{ query.trim() }}」的工程、规格或助手</p>
      </div>

      <div class="palette-footer" aria-hidden="true">
        <span><kbd>↑</kbd><kbd>↓</kbd> 选择</span>
        <span><kbd>↵</kbd> 打开</span>
        <span class="ms-auto">快捷键 <kbd>{{ shortcutHint }}</kbd></span>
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
  max-height: min(56dvh, 420px);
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
  transition: background-color 110ms ease, color 110ms ease;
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
  color: color-mix(in srgb, var(--yss-color-primary-control-active) 76%, transparent);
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
