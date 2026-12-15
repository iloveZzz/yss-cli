<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import {
  ArrowDownLeft, ArrowDownRight, ArrowLeft, ArrowRight, ArrowUpRight, BookOpen,
  BookOpenText, ChevronRight, CircleAlert, File, FileText, FolderOpen, GitBranch,
  House, Layers3, Link2, List, Network, Search, Workflow, X,
} from '@lucide/vue'
import { Badge } from './components/ui/badge'
import { Button } from './components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from './components/ui/collapsible'
import { Input } from './components/ui/input'
import { Tabs, TabsContent, TabsList, TabsTrigger } from './components/ui/tabs'
import { documents, kindLabels, repositories, repositoryName, searchablePages, wikiReferences, wikiTopics } from './documents'
import type { Reference, WikiDocument } from './documents'
import { createReadingPositions } from './reading-positions'
import WikiGraph from './WikiGraph.vue'

type Location = {
  page: string
  section?: string
  from?: string
  fromSection?: string
  target?: string
  view?: 'graph'
  fromView?: 'graph'
  fromVisit?: string
  restoreVisit?: string
}
type IndexState = 'ready' | 'no-index' | 'unset' | 'empty' | 'unreadable'
type Pane = 'directory' | 'reader' | 'references'

const scenarios: { id: IndexState; label: string }[] = [
  { id: 'ready', label: '首页可读' },
  { id: 'no-index', label: '缺少首页' },
  { id: 'unset', label: '未设置目录' },
  { id: 'empty', label: '目录为空' },
  { id: 'unreadable', label: '目录不可读' },
]
const panes: { id: Pane; label: string; icon: typeof List }[] = [
  { id: 'directory', label: '页面', icon: List },
  { id: 'reader', label: '正文', icon: BookOpen },
  { id: 'references', label: '引用', icon: Link2 },
]
const topicIcons: Record<string, typeof Layers3> = {
  'topic-scope': Layers3,
  'topic-design': Workflow,
  'topic-evidence': GitBranch,
}

function readLocation(): Location {
  const parameters = new URLSearchParams(window.location.hash.slice(1))
  return {
    page: parameters.get('page') || 'index',
    section: parameters.get('section') || undefined,
    from: parameters.get('from') || undefined,
    fromSection: parameters.get('fromSection') || undefined,
    target: parameters.get('target') || undefined,
    view: parameters.get('view') === 'graph' ? 'graph' : undefined,
    fromView: parameters.get('fromView') === 'graph' ? 'graph' : undefined,
    fromVisit: parameters.get('fromVisit') || undefined,
    restoreVisit: parameters.get('restoreVisit') || undefined,
  }
}

function routeHref({ page, section, from, fromSection, target, view, fromView, fromVisit, restoreVisit }: Location) {
  const parameters = new URLSearchParams({ page })
  if (section) parameters.set('section', section)
  if (from) parameters.set('from', from)
  if (fromSection) parameters.set('fromSection', fromSection)
  if (target) parameters.set('target', target)
  if (view) parameters.set('view', view)
  if (fromView) parameters.set('fromView', fromView)
  if (fromVisit) parameters.set('fromVisit', fromVisit)
  if (restoreVisit) parameters.set('restoreVisit', restoreVisit)
  return '#' + parameters.toString()
}

function href(page: string, section?: string, from?: string, fromSection?: string) {
  return routeHref({ page, section, from, fromSection })
}

const location = ref(readLocation())
const indexState = ref<IndexState>('ready')
const webBound = ref(false)
const pane = ref<Pane>('reader')
const query = ref<string | number>('')
const tab = ref('sources')
const readerSurface = ref<HTMLElement>()
const paneNavigation = ref<HTMLElement>()
const readingPositions = createReadingPositions()
const currentVisit = ref('')
const openTopics = ref(new Set(wikiTopics.map(topic => topic.id)))
const topicIds = new Set(wikiTopics.map(topic => topic.id))
const doc = computed(() => documents.find(item => item.id === location.value.page))
const currentTopic = computed(() => wikiTopics.find(topic => topic.pages.some(page => page.page === doc.value?.id)))
const chapters = computed(() => (doc.value?.sections ?? []).filter(section => doc.value?.id !== 'index' || !topicIds.has(section.id)))
const specialTarget = computed(() => documents.find(item => item.id === location.value.target))
const bookAvailable = computed(() => indexState.value === 'ready' || indexState.value === 'no-index')
const directory = computed(() => searchablePages.filter(item => indexState.value !== 'no-index' || item.id !== 'index'))
const isHome = computed(() => location.value.page === 'home')
const isBindings = computed(() => location.value.page === 'bindings')
const isHandoff = computed(() => location.value.page === 'handoff')
const isKnowledge = computed(() => !isHome.value && !isBindings.value && !isHandoff.value)
const graphAvailable = computed(() => indexState.value === 'ready')
const graphShown = computed(() => isKnowledge.value && graphAvailable.value && location.value.view === 'graph')
const graphFocus = computed(() => location.value.page === 'index' && topicIds.has(location.value.section ?? '')
  ? location.value.section!
  : location.value.page)
const graphHref = computed(() => routeHref({ ...location.value, view: 'graph' }))
const readingHref = computed(() => routeHref({ ...location.value, view: undefined }))
const unbound = computed(() => doc.value?.repository === 'web' && !webBound.value)
const activeSection = computed(() => doc.value?.sections?.find(section => section.id === location.value.section))
const missingSection = computed(() => Boolean(doc.value?.sections && location.value.section && !activeSection.value))
const headingForWiki = computed(() => {
  if (indexState.value === 'unset') return '尚未设置 Wiki 目录'
  if (indexState.value === 'empty') return 'Wiki 目录中暂无页面'
  if (indexState.value === 'unreadable') return '当前无法读取 Wiki 目录'
  if (indexState.value === 'no-index' && location.value.page === 'index') return '从页面列表开始阅读'
  return ''
})
const returnHref = computed(() => location.value.from
  ? routeHref({
      page: location.value.from,
      section: location.value.fromSection,
      view: location.value.fromView,
      restoreVisit: location.value.fromVisit,
    })
  : href('index'))
const auxReturnHref = computed(() => routeHref({ ...location.value, page: location.value.target ?? 'index', target: undefined }))
const outbound = computed(() => (doc.value?.sections ?? []).flatMap(section =>
  (section.links ?? []).filter(link => link.page !== doc.value?.id).map(link => ({ link, section })),
))
const inbound = computed(() => wikiReferences.filter(item =>
  item.link.page === doc.value?.id && item.citingPage.id !== doc.value?.id &&
  directory.value.some(page => page.id === item.citingPage.id),
))
const visibleContent = computed(() => Boolean(doc.value && !doc.value.failure && !unbound.value && !headingForWiki.value))

function normalize(value: string) {
  return value.normalize('NFKC').toLocaleLowerCase()
}

const searchTerm = computed(() => normalize(String(query.value).trim()))
const matches = computed(() => {
  if (!searchTerm.value) return []
  const results = directory.value.flatMap(item => {
    const titleMatch = normalize(item.title + ' ' + item.path).includes(searchTerm.value)
    const section = item.sections?.find(block =>
      normalize([
        block.title, ...(block.paragraphs ?? []), ...(block.rows?.flat() ?? []),
        ...(block.links?.flatMap(link => [link.label, link.note ?? '']) ?? []),
      ].join(' ')).includes(searchTerm.value),
    )
    const summaryMatch = normalize(item.summary ?? '').includes(searchTerm.value)
    return titleMatch || section || summaryMatch ? [{ item, section, titleMatch }] : []
  })
  return results.sort((a, b) => Number(b.titleMatch) - Number(a.titleMatch))
})

function destination(link: Reference) {
  return documents.find(item => item.id === link.page)
}

function fromHere(page: string, section?: string, originSection?: string) {
  return routeHref({
    page,
    section,
    from: location.value.page,
    fromSection: originSection ?? location.value.section,
    fromVisit: originSection === undefined ? currentVisit.value : undefined,
  })
}

function fromGraph(page: string, section?: string) {
  return routeHref({ page, section, from: location.value.page, fromSection: location.value.section, fromView: 'graph' })
}

function setTopicOpen(id: string, open: boolean) {
  if (open) openTopics.value.add(id)
  else openTopics.value.delete(id)
}

function keepOriginChapter(event: MouseEvent, section: string) {
  const current = location.value
  if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || current.section === section) return
  window.history.replaceState(window.history.state, '', routeHref({ ...current, section }))
}

function displayPath(item: WikiDocument) {
  return repositoryName(item.repository) + ' / ' + item.path
}

function rememberReadingPosition() {
  if (!currentVisit.value || !visibleContent.value || !readerSurface.value?.getClientRects().length) return
  readingPositions.remember(currentVisit.value, location.value, window.scrollY)
}

function changeLocation() {
  rememberReadingPosition()
  const next = readLocation()
  currentVisit.value = readingPositions.registerVisit()
  location.value = next
  pane.value = 'reader'
  const top = readingPositions.restore(next, currentVisit.value, next.restoreVisit)
  void focusReader(top)
}

async function focusReader(scrollTop?: number) {
  const expected = location.value
  await nextTick()
  if (location.value !== expected) return
  const chapter = !graphShown.value && visibleContent.value && activeSection.value
    ? document.getElementById('chapter-' + activeSection.value.id)
    : undefined
  const reader = readerSurface.value
  if (scrollTop !== undefined && visibleContent.value && reader?.getClientRects().length) {
    window.scrollTo({ top: scrollTop, behavior: 'instant' })
    const navigationBottom = Math.max(0, paneNavigation.value?.getBoundingClientRect().bottom ?? 0)
    const headings = [...reader.querySelectorAll<HTMLElement>('[data-reader-title], .chapter h3, .topic-card h4')]
      .filter(heading => {
        const bounds = heading.getBoundingClientRect()
        return bounds.top >= navigationBottom && bounds.bottom <= window.innerHeight
      })
    const inView = chapter && headings.includes(chapter) ? chapter : headings[0] ?? reader
    inView.focus({ preventScroll: true })
    return
  }
  const target = chapter ?? document.querySelector<HTMLElement>('[data-reader-title]')
  target?.focus({ preventScroll: true })
  target?.scrollIntoView({ block: chapter ? 'start' : 'nearest' })
}

watch(currentTopic, topic => { if (topic) setTopicOpen(topic.id, true) }, { immediate: true })
const previousScrollRestoration = window.history.scrollRestoration
onMounted(() => {
  window.history.scrollRestoration = 'manual'
  currentVisit.value = readingPositions.registerVisit()
  window.addEventListener('hashchange', changeLocation)
  if (location.value.section) void focusReader()
})
onUnmounted(() => {
  window.removeEventListener('hashchange', changeLocation)
  window.history.scrollRestoration = previousScrollRestoration
})

async function switchPane(next: Pane) {
  if (pane.value === next) return
  rememberReadingPosition()
  pane.value = next
  if (next !== 'reader') return
  const expected = location.value
  const top = readingPositions.restore(expected, currentVisit.value)
  await nextTick()
  if (pane.value === next && location.value === expected && top !== undefined) {
    window.scrollTo({ top, behavior: 'instant' })
  }
}

async function clearSearch() {
  query.value = ''
  await nextTick()
  document.getElementById('wiki-search')?.focus()
}

async function browseDirectory() {
  await switchPane('directory')
  await nextTick()
  document.getElementById('wiki-search')?.focus()
}

function chooseScenario(state: IndexState) {
  indexState.value = state
  query.value = ''
  webBound.value = false
  readingPositions.clear()
}

const readerProblem = computed(() => {
  if (doc.value?.failure === 'missing' || !doc.value) return '找不到目标文件'
  if (doc.value.failure === 'denied') return '当前无法访问该材料'
  if (unbound.value) return '目标工程尚未绑定'
  return ''
})
</script>

<template>
  <div class="app-shell">
    <aside class="app-rail" aria-label="工作台">
      <div class="product-mark" aria-hidden="true"><BookOpenText :size="19" /></div>
      <a class="rail-link" :href="href('home')" aria-label="产品 Home" :aria-current="isHome ? 'page' : undefined" title="产品 Home">
        <House :size="20" aria-hidden="true" />
      </a>
      <a class="rail-link" :href="href('index')" aria-label="知识库" :aria-current="isKnowledge ? 'page' : undefined" title="知识库">
        <BookOpen :size="20" aria-hidden="true" />
      </a>
    </aside>

    <main class="app-main">
      <header class="topbar">
        <nav class="crumbs" aria-label="当前位置">
          <span class="crumb-root">产品与工程</span>
          <ChevronRight :size="13" aria-hidden="true" />
          <a :href="href('home')">SCRM 产品 Home</a>
          <template v-if="!isHome">
            <ChevronRight :size="13" aria-hidden="true" />
            <span aria-current="page">{{ isBindings ? '工程绑定' : isHandoff ? '资料入口' : '知识库' }}</span>
          </template>
        </nav>
        <Badge variant="secondary" class="demo-badge">原型演示</Badge>
      </header>

      <div v-if="!isHome" v-show="isKnowledge" class="workspace">
        <div class="workspace-heading">
          <div class="workspace-heading-context">
            <h1>知识库</h1>
            <span class="workspace-project">pd-spec <span aria-hidden="true">/</span> wiki</span>
          </div>
          <nav v-if="graphAvailable" class="knowledge-views" aria-label="知识库视图">
            <Button as="a" variant="ghost" :href="readingHref" :aria-current="!graphShown ? 'page' : undefined">
              <BookOpen aria-hidden="true" />阅读
            </Button>
            <Button as="a" variant="ghost" :href="graphHref" :aria-current="graphShown ? 'page' : undefined">
              <Network aria-hidden="true" />关系图
            </Button>
          </nav>
        </div>

        <KeepAlive>
          <KeepAlive><WikiGraph v-if="graphShown" :focus-id="graphFocus" :web-bound="webBound" :read-href="fromGraph" /></KeepAlive>
        </KeepAlive>

        <nav v-if="isKnowledge && bookAvailable && !graphShown" ref="paneNavigation" class="pane-nav" aria-label="知识库区域">
          <Button v-for="item in panes" :key="item.id" variant="ghost" :aria-pressed="pane === item.id" @click="switchPane(item.id)">
            <component :is="item.icon" :size="17" aria-hidden="true" />
            {{ item.label }}
          </Button>
        </nav>

        <div v-if="isKnowledge && !graphShown" class="workspace-grid" :class="{ 'workspace-unavailable': !bookAvailable }" :data-pane="pane">
          <nav v-if="bookAvailable" class="directory" aria-label="Wiki 页面">
            <div class="directory-inner">
              <label for="wiki-search">搜索 Wiki</label>
              <div class="search-field">
                <Search :size="17" aria-hidden="true" class="search-icon" />
                <Input id="wiki-search" v-model="query" type="search" placeholder="标题、路径或正文" autocomplete="off" />
                <Button v-if="String(query)" class="clear-search" variant="ghost" size="icon" aria-label="清除搜索" @click="clearSearch">
                  <X :size="16" aria-hidden="true" />
                </Button>
              </div>

              <template v-if="searchTerm">
                <p class="side-heading search-count" role="status">{{ matches.length ? '匹配页面 · ' + matches.length : '没有匹配页面' }}</p>
                <ul v-if="matches.length" class="search-results">
                  <li v-for="hit in matches" :key="hit.item.id">
                    <a :href="fromHere(hit.item.id, hit.section?.id)">
                      <strong>{{ hit.item.title }}</strong>
                      <span class="path">{{ hit.item.path }}</span>
                      <span v-if="hit.section" class="result-chapter">{{ hit.section.title }}</span>
                    </a>
                  </li>
                </ul>
                <p v-else class="side-empty">修改关键词或清除搜索。</p>
              </template>
              <template v-else>
                <h2 class="side-heading">页面目录</h2>
                <ul class="directory-links directory-tree">
                  <li v-if="indexState === 'ready'">
                    <a :href="fromHere('index')" :aria-current="doc?.id === 'index' ? 'page' : undefined" class="directory-home">
                      <House :size="16" aria-hidden="true" />首页
                    </a>
                  </li>
                  <Collapsible v-for="topic in wikiTopics" :key="topic.id" as="li" :open="openTopics.has(topic.id)"
                    @update:open="setTopicOpen(topic.id, $event)">
                    <CollapsibleTrigger as-child>
                      <Button variant="ghost" class="sidebar-topic-trigger" :class="{ 'sidebar-current-topic': currentTopic?.id === topic.id }">
                        <component :is="topicIcons[topic.id]" :size="16" aria-hidden="true" />
                        <span>{{ topic.title }}</span>
                        <ChevronRight class="sidebar-topic-chevron" :size="14" aria-hidden="true" />
                      </Button>
                    </CollapsibleTrigger>
                    <CollapsibleContent as="ul" class="directory-branch">
                      <li v-for="item in topic.pages" :key="item.page">
                        <a :href="fromHere(item.page)" :aria-current="doc?.id === item.page ? 'page' : undefined">
                          <FileText :size="15" aria-hidden="true" /><span>{{ item.label }}</span>
                        </a>
                      </li>
                    </CollapsibleContent>
                  </Collapsible>
                </ul>
              </template>
            </div>
          </nav>

          <div ref="readerSurface" class="reader" tabindex="-1" role="region" aria-label="文档正文">
            <div v-if="headingForWiki" class="empty-reader">
              <FolderOpen :size="26" aria-hidden="true" />
              <h2 tabindex="-1" data-reader-title>{{ headingForWiki }}</h2>
              <p v-if="indexState === 'no-index'">该目录中有可读页面。请选择一页继续。</p>
              <p v-else>当前入口为 <code>pd-spec / wiki</code>。</p>
              <Button v-if="indexState === 'no-index'" variant="outline" @click="browseDirectory">查看页面列表</Button>
              <Button v-else as="a" variant="outline" :href="href('home')"><ArrowLeft aria-hidden="true" />返回产品 Home</Button>
            </div>

            <div v-else-if="readerProblem" class="empty-reader">
              <CircleAlert :size="26" aria-hidden="true" />
              <h2 tabindex="-1" data-reader-title>{{ readerProblem }}</h2>
              <p v-if="doc" class="path">{{ displayPath(doc) }}</p>
              <p v-else>此链接指向的页面地址无效。</p>
              <p v-if="unbound">在产品 Home 核对工程绑定后，可重新打开这个引用。</p>
              <div class="actions">
                <Button v-if="unbound" as="a" :href="routeHref({ ...location, page: 'bindings', target: doc?.id })">
                  <GitBranch aria-hidden="true" />查看工程绑定
                </Button>
                <Button as="a" variant="outline" :href="returnHref"><ArrowLeft aria-hidden="true" />{{ location.fromView ? '返回关系图' : location.from ? '返回引用位置' : '返回首页' }}</Button>
              </div>
            </div>

            <article v-else-if="doc" class="article">
              <div v-if="location.fromView || (location.from && location.from !== doc.id)" class="back-row">
                <a :href="returnHref"><ArrowLeft :size="15" aria-hidden="true" />{{ location.fromView ? '返回关系图' : '返回上一页' }}</a>
              </div>
              <nav v-if="doc.id !== 'index' && indexState === 'ready'" class="article-trail" aria-label="页面层级">
                <a :href="href('index')">首页</a>
                <ChevronRight :size="13" aria-hidden="true" />
                <template v-if="currentTopic">
                  <a :href="href('index', currentTopic.id)">{{ currentTopic.title }}</a>
                  <ChevronRight :size="13" aria-hidden="true" />
                </template>
                <span aria-current="page">{{ doc.title }}</span>
              </nav>
              <header class="article-header" :class="{ 'index-header': doc.id === 'index' }">
                <div class="doc-meta">
                  <Badge variant="outline" class="kind-badge">{{ kindLabels[doc.kind] }}</Badge>
                  <span>{{ repositoryName(doc.repository) }}</span>
                  <time v-if="doc.date" :datetime="doc.date">{{ doc.date }}</time>
                </div>
                <h2 tabindex="-1" data-reader-title>{{ doc.title }}</h2>
                <p class="doc-path path"><FileText :size="14" aria-hidden="true" /><span>{{ doc.path }}</span></p>
                <p v-if="doc.summary" class="doc-summary">{{ doc.summary }}</p>
                <div v-if="doc.registered || doc.kind === 'attachment' || doc.kind === 'prototype'" class="article-actions">
                  <Button as="a" variant="outline" :href="routeHref({ ...location, page: 'handoff', target: doc.id })">
                    {{ doc.registered ? '在规格中打开' : doc.kind === 'attachment' ? '打开原件' : '打开交互原型' }}
                    <ArrowUpRight aria-hidden="true" />
                  </Button>
                </div>
              </header>

              <div v-if="missingSection" class="inline-notice" role="status">
                <CircleAlert :size="18" aria-hidden="true" />
                <div>
                  <strong>找不到章节「{{ location.section }}」</strong>
                  <div class="notice-actions">
                    <a :href="routeHref({ ...location, section: undefined })">阅读整页</a>
                    <a v-if="location.from" :href="returnHref">返回引用位置</a>
                  </div>
                </div>
              </div>

              <dl v-if="doc.kind === 'attachment'" class="file-info">
                <dt>文件类型</dt><dd>XLSX</dd>
                <dt>来源位置</dt><dd class="path">{{ displayPath(doc) }}</dd>
              </dl>

              <section v-for="section in chapters" :key="section.id" class="chapter">
                <h3 :id="'chapter-' + section.id" tabindex="-1">{{ section.title }}</h3>
                <div v-if="doc.id === 'index' && section.id === '主题入口'" class="topic-overview">
                  <section v-for="topic in wikiTopics" :key="topic.id" class="topic-card" :data-topic="topic.id">
                    <div class="topic-icon"><component :is="topicIcons[topic.id]" :size="17" aria-hidden="true" /></div>
                    <h4 :id="'chapter-' + topic.id" tabindex="-1">{{ topic.title }}</h4>
                    <p>{{ topic.summary }}</p>
                    <ul>
                      <li v-for="item in topic.pages" :key="item.page">
                        <a :href="fromHere(item.page, undefined, topic.id)" @click="keepOriginChapter($event, topic.id)">
                          {{ item.label }}<ChevronRight :size="14" aria-hidden="true" />
                        </a>
                      </li>
                    </ul>
                  </section>
                </div>
                <p v-for="paragraph in section.paragraphs" :key="paragraph">{{ paragraph }}</p>
                <div v-if="section.columns" class="table-wrap">
                  <table>
                    <thead><tr><th v-for="column in section.columns" :key="column" scope="col">{{ column }}</th></tr></thead>
                    <tbody><tr v-for="row in section.rows" :key="row[0]"><td v-for="(cell, index) in row" :key="index">{{ cell }}</td></tr></tbody>
                  </table>
                </div>
                <p v-if="section.notice" class="chapter-note">{{ section.notice }}</p>
                <ul v-if="section.links" class="doc-links">
                  <li v-for="link in section.links" :key="link.label">
                    <a :href="fromHere(link.page, link.section, section.id)" @click="keepOriginChapter($event, section.id)">
                      <FileText :size="17" aria-hidden="true" />
                      <span class="doc-link-text"><strong>{{ link.label }}</strong><small v-if="link.note">{{ link.note }}</small></span>
                      <component :is="destination(link)?.repository ? ArrowUpRight : ArrowRight" class="doc-link-arrow" :size="15" aria-hidden="true" />
                    </a>
                  </li>
                </ul>
              </section>
              <nav v-if="currentTopic" class="article-related" aria-label="同主题页面">
                <h3>同主题页面</h3>
                <a v-for="item in currentTopic.pages.filter(item => item.page !== doc?.id)" :key="item.page" :href="fromHere(item.page)">
                  <FileText :size="16" aria-hidden="true" />{{ item.label }}<ArrowRight :size="15" aria-hidden="true" />
                </a>
              </nav>
            </article>
          </div>

          <aside v-if="bookAvailable" class="reference-panel" aria-label="文档引用">
            <div class="reference-inner">
              <h2 class="reference-title"><Link2 :size="18" aria-hidden="true" />文档引用</h2>
              <Tabs v-if="visibleContent" v-model="tab" class="reference-tabs">
                <TabsList aria-label="引用方向">
                  <TabsTrigger value="sources">来源 <span>{{ outbound.length }}</span></TabsTrigger>
                  <TabsTrigger value="incoming">反向引用 <span>{{ inbound.length }}</span></TabsTrigger>
                </TabsList>
                <TabsContent value="sources">
                  <ul v-if="outbound.length" class="reference-list">
                    <li v-for="{ link, section } in outbound" :key="section.id + link.label">
                      <a :href="fromHere(link.page, link.section, section.id)" @click="keepOriginChapter($event, section.id)">
                        <ArrowDownRight :size="15" aria-hidden="true" />
                        <span><strong>{{ link.label }}</strong><small>从 {{ section.title }}</small><small v-if="destination(link)" class="path">{{ displayPath(destination(link)!) }}</small></span>
                      </a>
                    </li>
                  </ul>
                  <p v-else class="side-empty">此页没有其他资料的链接。</p>
                </TabsContent>
                <TabsContent value="incoming">
                  <ul v-if="inbound.length" class="reference-list">
                    <li v-for="{ link, citingPage, citingSection } in inbound" :key="citingPage.id + citingSection.id + link.label">
                      <a :href="fromHere(citingPage.id, citingSection.id)">
                        <ArrowDownLeft :size="15" aria-hidden="true" />
                        <span><strong>{{ citingPage.title }}</strong><small>{{ citingSection.title }}</small><small class="path">{{ citingPage.path }}</small></span>
                      </a>
                    </li>
                  </ul>
                  <p v-else class="side-empty">本库当前没有引用此页的页面。</p>
                  <p class="reference-scope">已核对范围 · pd-spec / wiki</p>
                </TabsContent>
              </Tabs>
              <p v-else class="side-empty">打开一份可读文档以查看引用。</p>

              <nav v-if="visibleContent && doc?.sections?.length" class="page-outline" aria-label="本页目录">
                <h3 class="side-heading">本页目录</h3>
                <a v-for="section in doc.sections" :key="section.id" :href="href(doc.id, section.id, location.from, location.fromSection)"
                  :aria-current="location.section === section.id ? 'location' : undefined">{{ section.title }}</a>
              </nav>
            </div>
          </aside>
        </div>
      </div>

      <div v-if="!isKnowledge" class="aux-layout">
        <section v-if="isHome" class="aux-card">
          <div class="aux-icon"><House :size="23" aria-hidden="true" /></div>
          <h1 tabindex="-1" data-reader-title>SCRM 产品 Home</h1>
          <p class="aux-meta">产品仓库 · pd-spec</p>
          <a class="entrance-card" :href="href('index')">
            <BookOpenText :size="24" aria-hidden="true" />
            <span><strong>知识库</strong><small>浏览 Wiki、确认记录和工程来源</small></span>
            <ArrowRight :size="18" aria-hidden="true" />
          </a>
          <fieldset class="demo-control">
            <legend>演示数据状态</legend>
            <Button v-for="scenario in scenarios" :key="scenario.id" :variant="indexState === scenario.id ? 'secondary' : 'outline'"
              :aria-pressed="indexState === scenario.id" @click="chooseScenario(scenario.id)">{{ scenario.label }}</Button>
          </fieldset>
        </section>

        <section v-else-if="isBindings" class="aux-card">
          <a class="aux-back" :href="auxReturnHref">
            <ArrowLeft :size="16" aria-hidden="true" />返回资料
          </a>
          <h1 tabindex="-1" data-reader-title>产品 Home 工程绑定</h1>
          <p class="aux-meta">演示绑定仅影响本次原型会话。</p>
          <ul class="binding-list">
            <li v-for="repo in repositories" :key="repo.id">
              <GitBranch :size="18" aria-hidden="true" />
              <div><strong>{{ repo.label }}</strong><small>{{ repo.name }}</small></div>
              <Badge variant="secondary" aria-live="polite">{{ repo.id === 'api' || webBound ? '已绑定' : '待绑定' }}</Badge>
              <Button v-if="repo.id === 'web' && !webBound" variant="outline" @click="webBound = true">采用演示绑定</Button>
            </li>
          </ul>
          <Button as="a" :href="auxReturnHref">重新打开原链接<ArrowRight aria-hidden="true" /></Button>
        </section>

        <section v-else class="aux-card">
          <a class="aux-back" :href="auxReturnHref">
            <ArrowLeft :size="16" aria-hidden="true" />返回知识库
          </a>
          <div class="aux-icon"><File :size="23" aria-hidden="true" /></div>
          <Badge v-if="specialTarget" variant="secondary">{{ specialTarget.registered ? '规格详情' : kindLabels[specialTarget.kind] }} · 演示</Badge>
          <h1 tabindex="-1" data-reader-title>{{ specialTarget?.title ?? '找不到此资料' }}</h1>
          <p v-if="specialTarget" class="aux-meta path">{{ displayPath(specialTarget) }}</p>
          <p v-if="specialTarget?.kind === 'attachment'">文件类型 XLSX · 2026-11-16 冻结基线 · 72 表</p>
          <p v-else-if="specialTarget?.kind === 'prototype'">原型入口已定位到销售设置。本次范围及交互依据可回知识库继续核对。</p>
          <p v-else-if="specialTarget?.registered">{{ specialTarget.summary }}</p>
        </section>
      </div>
    </main>
  </div>
</template>
