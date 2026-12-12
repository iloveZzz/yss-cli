<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useEventListener, useMediaQuery } from '@vueuse/core'
import {
  ChevronLeft,
  ChevronRight,
  PanelLeft,
  Pin,
  PinOff,
  Search,
  RefreshCw,
  ArrowRight,
  Command,
} from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog'
import ProjectRail from '@/components/WorkbenchProjectRail.vue'
import { TooltipProvider } from '@/components/ui/tooltip'
import RailIcon from '@/components/WorkbenchRailIcon.vue'
import bot from '@/assets/bot/blue.webp'
import {
  routes,
  nav,
  view,
  current,
  activeProject,
  go,
  projects,
  projectRecords,
  specs,
  toast,
  refresh,
  busy,
  notify,
  matches,
  type Place,
} from './state'
import SearchBox from './SearchBox.vue'
import Home from './Home.vue'
import Projects from './Projects.vue'
import Specs from './Specs.vue'
import Wiki from './Wiki.vue'
import Repositories from './Repositories.vue'
import Jobs from './Jobs.vue'
import Settings from './Settings.vue'
import Components from './Components.vue'

const wide = useMediaQuery('(min-width: 720px)')
const expand = ref(false)
const pinned = ref(false)
const modal = ref('')
const query = ref('')
const frame = ref<HTMLElement>()
const hasScope = computed(() => !['jobs', 'settings', 'components'].includes(view.page))
// Dialog drafts and selections belong to one record, never to the next history entry.
const pageKey = computed(() =>
  view.page === 'jobs' || view.page === 'projects' ? [view.page, view.id, view.scope].join('/') : view.page,
)
const pages = {
  workbench: Home,
  projects: Projects,
  specs: Specs,
  wiki: Wiki,
  'merge-requests': Repositories,
  issues: Repositories,
  jobs: Jobs,
  settings: Settings,
  components: Components,
  bots: Home,
}
const offline = location.protocol === 'file:'
const historyIndex = ref(0)
const limit = ref(0)
history.replaceState({ index: 0 }, '', location.href)
useEventListener(window, 'hashchange', () => {
  if (history.state?.index === undefined) {
    limit.value = historyIndex.value + 1
    history.replaceState({ index: limit.value }, '', location.href)
  }
  historyIndex.value = history.state.index
})
const canForward = computed(() => historyIndex.value < limit.value)
const offsets = new Map<string, { scroll: number; focus: string }>()
watch(
  () => [view.page, view.id, view.scope].join('/'),
  async (_, old) => {
    toast.value = ''
    offsets.set(old, { scroll: frame.value?.scrollTop ?? 0, focus: document.activeElement?.id ?? '' })
    await nextTick()
    const remembered = offsets.get([view.page, view.id, view.scope].join('/'))
    frame.value?.scrollTo(0, remembered?.scroll ?? 0)
    const focus = remembered?.focus && document.getElementById(remembered.focus)
    if (focus) focus.focus({ preventScroll: true })
    else frame.value?.focus({ preventScroll: true })
  },
)
function pick(page: Place, id = -1, scope = -1) {
  modal.value = ''
  if (page === 'bots') {
    modal.value = 'Bot 工作区'
    return
  }
  go(page, id, '', scope)
}
const recentProjects = computed(() =>
  projectRecords.value.filter((p, i) => p.active && !projects[i].archived).slice(0, 6),
)
const projectIcon = (id: string) => ({ src: projects[Number(id)].icon, tone: '#365fd5' })
function projectTarget(id: string) {
  const path = '/' + view.page
  return ['projects', 'wiki'].includes(view.page)
    ? { path: path + '/' + id }
    : { path, query: { project: id } }
}
const actions = [
  ['terminal', '终端'],
  ['desktop', '桌面设置'],
  ['settings', '本机设置'],
  ['profile', '本机用户'],
] as const
const results = computed(() =>
  [
    ...routes
      .filter((r) => r[0] !== 'bots')
      .map((r) => ({ label: r[1], page: r[0], id: -1, section: '导航' })),
    ...projects.map((p) => ({ label: p.name, page: 'projects' as const, id: p.id, section: '产品工程' })),
    ...specs.map((s) => ({
      label: s.title,
      page: 'specs' as const,
      id: s.id,
      section: projects[s.project].name,
    })),
  ].filter((r) => matches(r.label + r.section, query.value)),
)
function pickResult(result: (typeof results.value)[number]) {
  const { page, id } = result
  const scope = page === 'projects' ? id : page === 'specs' ? (specs[id]?.project ?? -1) : -1
  pick(page, id, scope)
}
function submitSearch(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229 || !(event.target instanceof HTMLInputElement)) return
  // Suppress the implicit click when closing the dialog restores the previous button.
  event.preventDefault()
  event.stopPropagation()
  if (!event.repeat && results.value[0]) pickResult(results.value[0])
}
function search() {
  query.value = ''
  modal.value = '快速搜索'
}
useEventListener(window, 'keydown', (e) => {
  if (e.isComposing || !(e.metaKey || e.ctrlKey) || document.querySelector('[role="dialog"]')) return
  if (e.key.toLowerCase() === 'k') {
    e.preventDefault()
    search()
  }
  if (e.key === '[' && historyIndex.value > 0) {
    e.preventDefault()
    history.back()
  }
  if (e.key === ']' && canForward.value) {
    e.preventDefault()
    history.forward()
  }
})
function back() {
  history.back()
}
function forward() {
  history.forward()
}
</script>
<template>
  <div class="desktop" :class="{ expanded: wide && expand }">
    <header class="topbar">
      <span class="lights" aria-hidden="true"><i /><i /><i /></span>
      <Button
        v-if="wide"
        variant="ghost"
        aria-label="切换侧栏"
        :aria-pressed="expand"
        @click="expand = !expand"
        ><PanelLeft
      /></Button>
      <Button variant="ghost" aria-label="后退" :disabled="!historyIndex" @click="back"
        ><ChevronLeft
      /></Button>
      <Button variant="ghost" aria-label="前进" :disabled="!canForward" @click="forward"
        ><ChevronRight
      /></Button>
      <div class="crumb">
        <strong>YSS</strong><ChevronRight /><span>{{ current[1] }}</span>
        <template v-if="activeProject && hasScope"
          ><ChevronRight /><span>{{ activeProject.name }}</span></template
        >
      </div>
      <Button
        v-if="hasScope && activeProject"
        variant="ghost"
        class="open-project"
        aria-label="打开当前工程"
        title="打开当前工程"
        @click="modal = '打开当前工程'"
        ><RailIcon name="projects"
      /></Button>
      <Button variant="ghost" class="quick" aria-label="快速搜索" @click="search"
        ><Search /><span>搜索工程、规格或页面</span><kbd><Command /> K</kbd></Button
      >
      <Button variant="ghost" aria-label="刷新" title="刷新" :disabled="busy" @click="refresh"
        ><RefreshCw :class="{ spin: busy }"
      /></Button>
      <Button
        variant="ghost"
        aria-label="置顶"
        title="模拟窗口置顶"
        :aria-pressed="pinned"
        @click="
          () => {
            pinned = !pinned
            notify(pinned ? '已模拟窗口置顶' : '已取消模拟置顶')
          }
        "
        ><component :is="pinned ? PinOff : Pin"
      /></Button>
    </header>
    <nav class="rail" aria-label="主导航">
      <Button
        v-for="[page, label, icon] in nav"
        :key="page"
        variant="ghost"
        :aria-label="label"
        :title="label"
        :aria-current="(view.page === 'jobs' ? 'workbench' : view.page) === page ? 'page' : undefined"
        @click="pick(page)"
      >
        <img v-if="page === 'bots'" class="bubble" :src="bot" alt="" /><RailIcon
          v-else
          :name="icon"
        /><span>{{ label }}</span>
      </Button>
      <div class="rail-end">
        <Button
          v-for="[icon, name] in actions"
          :key="icon"
          variant="ghost"
          :title="name"
          :aria-label="name"
          :aria-current="view.page === icon ? 'page' : undefined"
          @click="icon === 'settings' ? pick('settings') : (modal = name)"
          ><RailIcon :name="icon" /><span>{{ name }}</span></Button
        >
        <Button
          v-if="wide"
          variant="ghost"
          :aria-label="expand ? '收起导航' : '展开导航'"
          @click="expand = !expand"
          ><RailIcon :name="expand ? 'close' : 'open'" /><span>收起导航</span></Button
        >
      </div>
    </nav>
    <div class="workarea" :class="{ 'no-scope': !hasScope }">
      <TooltipProvider v-if="hasScope">
        <ProjectRail
          class="scope"
          :recent-projects="recentProjects"
          :current-project="projectRecords[view.scope]"
          :icon-for="projectIcon"
          :target-for="projectTarget"
          :compact="!wide"
          :loading="false"
          :error="false"
        />
      </TooltipProvider>
      <main ref="frame" tabindex="-1" :aria-label="current[1]">
        <component :is="pages[view.page]" :key="pageKey" />
      </main>
    </div>
    <div v-if="toast" class="note" role="status">{{ toast }}</div>
  </div>
  <Dialog :open="!!modal" @update:open="!$event && (modal = '')">
    <DialogContent class="popup">
      <DialogTitle>{{ modal }}</DialogTitle>
      <DialogDescription class="meta">{{
        modal === '快速搜索'
          ? '搜索本机示例内容'
          : modal === 'Bot 工作区'
            ? 'Bot 保留现有设计，独立查看已完成的原型。'
            : '仅演示当前窗口中的操作，不访问本机文件或系统设置。'
      }}</DialogDescription>
      <template v-if="modal === '快速搜索'">
        <SearchBox v-model="query" placeholder="输入工程、规格或页面名称" @keydown.enter="submitSearch" />
        <div class="scroll-menu">
          <Button
            v-for="result in results"
            :key="result.page + result.id"
            variant="ghost"
            @click="pickResult(result)"
          >
            {{ result.label }} <small>{{ result.section }}</small></Button
          >
          <p v-if="!results.length" class="blank">没有匹配的内容</p>
        </div>
      </template>
      <template v-else-if="modal === '打开当前工程' && activeProject">
        <p class="callout">{{ activeProject.root }}</p>
        <Button variant="outline" @click="pick('projects', activeProject.id, activeProject.id)"
          >查看工程详情</Button
        >
        <Button :disabled="activeProject.missing" variant="outline" @click="modal = '终端'">终端预览</Button>
      </template>
      <template v-else-if="modal === '本机用户'">
        <Button variant="outline" @click="pick('settings')">本机设置</Button>
        <Button variant="outline" @click="pick('components')">组件预览 <ArrowRight /></Button>
      </template>
      <template v-else-if="modal === 'Bot 工作区'">
        <Button v-if="offline" as-child
          ><a
            href="../../2026-12-12-yss-bot-desktop-experience/dist/index.html"
            target="_blank"
            rel="noopener"
            >查看 Bot 桌面原型 <ArrowRight /></a
        ></Button>
        <code v-else>prototypes/2026-12-12-yss-bot-desktop-experience/dist/index.html</code>
      </template>
      <pre v-else-if="modal === '终端'" class="console"
        >{{ activeProject?.root || '~/Projects' }} % git branch --show-current
{{ activeProject?.branch || 'main' }}
% ▍</pre>
      <div v-else class="between">
        <span>窗口置顶</span
        ><Button variant="outline" :aria-pressed="pinned" @click="pinned = !pinned">{{
          pinned ? '取消置顶' : '置顶'
        }}</Button>
      </div>
    </DialogContent>
  </Dialog>
</template>
