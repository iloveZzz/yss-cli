<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, useTemplateRef, watch } from 'vue'
import { useElementSize } from '@vueuse/core'
import { useRoute, useRouter } from 'vue-router'
import { SplitterGroup, SplitterPanel, SplitterResizeHandle } from 'reka-ui'
import { ArrowLeft, ArrowUpRight, BookOpen, ChevronRight, FileText, Folder, House, Layers3, Link2, List, Network, RefreshCw, Search, X } from '@lucide/vue'
import CopyReference from '@/components/CopyReference.vue'
import WorkbenchBreadcrumb from '@/components/WorkbenchBreadcrumb.vue'
import LoadingSkeleton from '@/components/LoadingSkeleton.vue'
import ScrollToTopButton from '@/components/ScrollToTopButton.vue'
import WorkbenchErrorAlert from '@/components/WorkbenchErrorAlert.vue'
import { Alert } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import SingleSelect from '@/components/SingleSelect.vue'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { registerWorkbenchRouteReads, useWorkbenchCatalog } from '@/hooks/useWorkbenchReads'
import { useDshPageActions } from '@/hooks/useDshPageActions'
import { dateLabel, dshWorkbenchPanel, errorFeedback, type ErrorFeedback } from '@/services/workbench'
import { readWikiOriginal, type WikiAddress } from '@/services/workbench-wiki'
import { PageOutline, ResourceViewer, SourcePreview } from '@/features/document-viewer'
import { documentHeadings, isWebLink } from '@/domains/markdown'
import { useWikiReader } from './hooks/useWikiReader'
import { useWikiReaderLayout, wikiPaneLimits } from './hooks/useWikiReaderLayout'
import { addressKey, branchPages, branchTrail, wikiTree } from './schemas/tree'
import { makeWikiGraph } from './schemas/graph'
import WikiTree from './components/WikiTree.vue'
import WikiGraph from './components/WikiGraph.vue'
import './wiki.css'

const reader = useTemplateRef<HTMLElement>('reader')
const referencePane = useTemplateRef<HTMLElement>('referencePane')
const documentScroll = useTemplateRef<HTMLElement>('documentScroll')
const readerControls = useTemplateRef<HTMLElement>('readerControls')
const sourcePreview = useTemplateRef<InstanceType<typeof SourcePreview>>('sourcePreview')
const heading = useTemplateRef<HTMLElement>('heading')
const searchInput = useTemplateRef<HTMLElement>('searchArea')
const wikiContainer = useTemplateRef<HTMLElement>('wikiContainer')
const { width: wikiWidth } = useElementSize(wikiContainer)
const canResize = computed(() => wikiWidth.value >= 960)
const { widths, saveError: layoutSaveError, saveLayout } = useWikiReaderLayout()
const paneLayout = shallowRef<number[]>([])

function onSplitterDrag(dragging: boolean) {
  if (!dragging && canResize.value) saveLayout(paneLayout.value)
}

function onSplitterKey(event: KeyboardEvent) {
  if (canResize.value && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) saveLayout(paneLayout.value)
}

const {
  scope, repo, directory, queryText, pane, references, catalog, document: work, catalogBusy, documentBusy, busy, catalogReadAt,
  catalogError, catalogProblem, catalogBindingProblem, openError, openProblem, bindingProblem, fragment, previousWiki, returnPath, switchPane,
  graphView, previousGraph, libraryKey, viewLocation,
  selectPage, followLink, wholePage, back, selectLibrary, retry
} = useWikiReader(reader, heading, documentScroll, referencePane)
registerWorkbenchRouteReads({ busy, readAt: computed(() => work.value?.readAt ?? catalogReadAt.value), refresh: retry })
const route = useRoute()
const router = useRouter()
const { catalog: workbenchCatalog } = useWorkbenchCatalog()
const libraryOpen = ref(false)
const repositoryOptionPrefix = 'repo:'
const libraryRepo = ref(repositoryOptionPrefix)
const libraryRepoOptions = computed(() =>
  (catalog.value?.repositories ?? [{ id: '', title: scopeTitle.value }]).map((entry) => ({
    value: repositoryOptionPrefix + entry.id,
    label: entry.title,
  })),
)
const libraryDirectory = ref('')
const currentChapter = ref('')
const graphExplorer = ref<InstanceType<typeof WikiGraph>>()
const graphVisited = ref(graphView.value)
const preview = ref<{ path: string; fragment: string } | null>(null)
const originalBusy = ref(false)
const originalError = shallowRef<ErrorFeedback>()
let originalRequest: AbortController | undefined

const panes = [
  { id: 'directory' as const, title: '页面', icon: List },
  { id: 'reader' as const, title: '正文', icon: BookOpen },
  { id: 'references' as const, title: '引用', icon: Link2 }
]
const statuses = {
  unconfigured: '尚未设置 Wiki 目录',
  unreadable: '当前无法读取 Wiki 目录',
  empty: 'Wiki 目录中暂无 Markdown 页面'
}
const inProject = computed(() => scope.value?.kind === 'project')
const homeId = computed(() => {
  if (scope.value?.kind === 'home') return scope.value.id
  const relatedHome = catalogProblem.value?.homeId ?? openProblem.value?.homeId
  return typeof relatedHome === 'string' ? relatedHome : catalog.value?.homeId
})
const scopeTitle = computed(() => catalog.value?.homeTitle || (inProject.value
  ? workbenchCatalog.value?.projects.find(project => project.id === scope.value?.id)?.name || '工程 Wiki'
  : '产品 Home'))
const listLocation = '/wiki?list=1'
const homeLocation = computed(() => '/settings?section=homes&home=' + encodeURIComponent(homeId.value ?? ''))
const ancestors = computed(() => inProject.value ? [{ label: '知识库', to: listLocation }] : [
  { label: '本机设置', to: '/settings?section=homes' },
  { label: scopeTitle.value, to: homeLocation.value }
])
const backLocation = computed(() => inProject.value ? listLocation : homeLocation.value)
const backLabel = computed(() => inProject.value ? '返回知识库列表' : '返回产品 Home')
const source = computed(() => work.value?.kind === 'markdown' ? {
  specId: work.value.specId ?? '', text: work.value.text ?? '',
  digest: work.value.digest ?? '', readAt: work.value.readAt
} : undefined)
const documentKey = computed(() => JSON.stringify([scope.value, work.value?.address]))
const pages = computed(() => catalog.value?.pages ?? [])
const toc = computed(() => work.value?.text ? documentHeadings(work.value.text) : [])
// Only carry the user's selected, readable source. Neither opening nor
// copying a page creates a Spec, reactivates an archive or signs a decision.
const reference = computed(() => {
  const page = work.value
  if (busy.value || !page?.digest || page.kind !== 'markdown' || page.specId ||
      !/(?:^|\/)wiki\/.*\.(?:md|markdown)$/i.test(page.address.path) ||
      /(?:^|\/)(?:archives?|backups?)\//i.test(page.address.path)) return ''
  const chapter = toc.value.find(h => h.id === fragment.value)?.title
  const label = [page.title, chapter].filter(Boolean).join(' · ')
  const location = page.repoTitle + ' / ' + page.address.path
  const entry = { kind: 'supplement', targetType: 'local', target: page.address.path,
    label, usage: 'reference', version: page.digest }
  return ['变更依据 · ' + label, location, '原件摘要 ' + page.digest,
    !page.address.repo && inProject.value ? '同仓参考资料（按实际范围补 clauses）\n' + JSON.stringify(entry) :
      '跨工程引用须先核对归属和可读范围，不能直接当作本仓路径。',
    '仅供核对原规则。另行说明本次改变、保持不变的边界及相应验收条件。'].join('\n')
})
const tree = computed(() => catalog.value ? wikiTree(catalog.value) : [])
const homeNavigation = computed(() => {
  const home = pages.value.find(page => matchesAddress(page.address, catalog.value?.index))
  const order = new Map<string, number>()
  for (const link of home?.links ?? []) {
    if (!link.navigation || !link.target) continue
    const id = addressKey(link.target)
    if (!order.has(id)) order.set(id, order.size)
  }
  const position = (address: WikiAddress) => order.get(addressKey(address)) ?? order.size
  return tree.value.flatMap(node => node.kind === 'page' ? [] : [{
    node, pages: branchPages(node).sort((a, b) => position(a.address) - position(b.address))
  }])
})
const readingHome = computed(() => matchesAddress(catalog.value?.index, work.value?.address))
const trail = computed(() => work.value ? branchTrail(tree.value, work.value.address) ?? [] : [])
const graph = computed(() => graphVisited.value && catalog.value ? makeWikiGraph(catalog.value, tree.value) : undefined)
const graphFocus = computed(() => work.value?.address ?? (typeof route.query.path === 'string' ? {
  path: route.query.path, repo: typeof route.query.documentRepo === 'string' ? route.query.documentRepo : ''
} : undefined))
watch([graphView, libraryKey], ([visible, key], [, previous]) => {
  if (visible || key !== previous) graphVisited.value = visible
})
const wikiHref = computed(() => ({ path: route.path,
  query: { repo: repo.value || undefined, directory: directory.value || undefined, q: queryText.value || undefined } }))
const bindingHref = computed(() => ({ path: '/settings', query: { section: 'homes', home: homeId.value ?? '', wikiReturn: returnPath.value } }))
const specLocation = computed(() => work.value?.kind === 'markdown' && work.value.specId
  ? { path: '/specs/' + work.value.specId, query: { section: work.value.fragment || undefined, return: returnPath.value } }
  : undefined)

function matchesAddress(left: WikiAddress | null | undefined, right: WikiAddress | null | undefined) {
  return !!left && !!right && addressKey(left) === addressKey(right)
}

function normalize(text: string) {
  return text.normalize('NFKC').toLocaleLowerCase()
}
const search = computed(() => normalize(queryText.value.trim()))
const hits = computed(() => {
  if (!search.value) return []
  const results = pages.value.flatMap(page => {
    const titleHit = normalize(page.title + ' ' + page.address.path).includes(search.value)
    if (!titleHit && !normalize(page.text).includes(search.value)) return []
    const outline = documentHeadings(page.text)
    const section = !titleHit ? outline.find(heading => normalize(heading.text).includes(search.value)) : undefined
    return [{ page, titleHit, section }]
  })
  return results.sort((left, right) => Number(right.titleHit) - Number(left.titleHit))
})
const outgoing = computed(() => work.value?.links.filter(link =>
  !matchesAddress(link.target, work.value?.address)
) ?? [])
const incoming = computed(() => pages.value.flatMap(page => {
  if (matchesAddress(page.address, work.value?.address)) return []
  const links = page.links.filter(link => matchesAddress(link.target, work.value?.address))
  if (!links.length) return []
  const outline = documentHeadings(page.text)
  return links.map(link => ({ page, link, section: link.chapter === null ? undefined : outline[link.chapter] }))
}))
const folderPath = computed(() => work.value?.address.path.split('/').slice(0, -1).join('/') ?? '')
const destinationLabel = computed(() => [openProblem.value?.destinationRepo, openProblem.value?.destinationPath]
  .filter(item => typeof item === 'string' && item.length).join(' / '))

function startLibrary() {
  libraryRepo.value = repositoryOptionPrefix + repo.value
  libraryDirectory.value = directory.value
  libraryOpen.value = !libraryOpen.value
}
function setLibrary() {
  selectLibrary(libraryRepo.value.slice(repositoryOptionPrefix.length), libraryDirectory.value)
  libraryOpen.value = false
}
function openFromCurrent(href: string) {
  if (work.value) followLink(work.value.address, href)
}
async function browseDirectory() {
  await switchPane('directory')
  await nextTick()
  searchInput.value?.querySelector('input')?.focus()
}
async function jumpToChapter(id: string) {
  await switchPane('reader')
  await sourcePreview.value?.jumpToHeading(id)
}
function clearSearch() {
  queryText.value = ''
  void browseDirectory()
}
function openRelated() {
  const active = work.value
  if (active?.previewPath) preview.value = { path: active.previewPath, fragment: active.fragment }
}
watch(documentKey, () => {
  currentChapter.value = ''
  originalRequest?.abort()
  originalBusy.value = false
  originalError.value = undefined
  preview.value = null
})
onBeforeUnmount(() => originalRequest?.abort())

async function original() {
  const active = work.value
  const activeScope = scope.value
  if (!active || !activeScope || originalBusy.value) return
  if (dshWorkbenchPanel.value) {
    originalError.value = { message: '请在独立 YSS 工作台下载原件。' }
    return
  }
  const controller = new AbortController()
  originalRequest = controller
  originalBusy.value = true
  originalError.value = undefined
  try {
    const blob = await readWikiOriginal(activeScope, active.address, controller.signal)
    if (controller.signal.aborted) return
    const url = URL.createObjectURL(blob)
    const link = window.document.createElement('a')
    link.href = url
    link.download = active.address.path.split('/').at(-1) || 'original'
    window.document.body.appendChild(link)
    link.click()
    link.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  } catch (cause) {
    if (!controller.signal.aborted) originalError.value = errorFeedback(cause)
  } finally {
    if (originalRequest === controller) {
      originalRequest = undefined
      originalBusy.value = false
    }
  }
}
const pageActionsInToolbar = useDshPageActions(() => {
  const location = !graphView.value && !openError.value ? specLocation.value : undefined
  const canPreview = !graphView.value && !openError.value && work.value?.kind === 'prototype'
    && !!work.value.previewPath && !!work.value.specId
  return [
    { id: 'refresh-wiki', label: '重新读取', disabled: busy.value, run: retry },
    ...(location ? [{ id: 'open-spec', label: '在规格中打开', primary: true,
      focusContent: true, run: () => router.push(location) }] : []),
    ...(canPreview ? [{ id: 'open-prototype', label: '打开交互原型', primary: true, focusContent: true, run: openRelated }] : [])
  ]
})
</script>

<template>
  <div class="wiki-page">
    <header class="wiki-page-header wiki-glass wiki-frosted" data-glass-surface>
      <div class="wiki-heading">
        <span class="wiki-heading-icon"><BookOpen aria-hidden="true" /></span>
        <div class="wiki-heading-copy">
          <WorkbenchBreadcrumb :title="inProject ? scopeTitle : '知识库'" :ancestors="ancestors" :home="inProject ? '/workbench' : false" />
          <p v-if="catalog" class="muted path-text">{{ catalog.directory }}</p>
        </div>
      </div>
      <div class="wiki-actions">
        <nav v-if="catalog?.status === 'ready'" class="wiki-segmented" aria-label="知识库视图">
          <Button as-child variant="ghost">
            <RouterLink :to="viewLocation('reader')" :aria-current="graphView ? undefined : 'page'">
              <BookOpen aria-hidden="true" />阅读
            </RouterLink>
          </Button>
          <Button as-child variant="ghost">
            <RouterLink @click="!graphView && graphExplorer?.enterFromReader()" :to="viewLocation('graph')" :aria-current="graphView ? 'page' : undefined">
              <Network aria-hidden="true" />关系图
            </RouterLink>
          </Button>
        </nav>
        <Button variant="outline" class="wiki-library-toggle" aria-label="选择 Wiki 目录" title="选择 Wiki 目录"
          :aria-expanded="libraryOpen" aria-controls="wiki-library" @click="startLibrary">
          <Folder :size="15" aria-hidden="true" /><span>选择 Wiki 目录</span>
        </Button>
        <Button v-if="!pageActionsInToolbar" variant="ghost" class="wiki-refresh" aria-label="重新读取" title="重新读取" :disabled="busy" @click="retry">
          <RefreshCw aria-hidden="true" /><span>重新读取</span>
        </Button>
      </div>
    </header>
    <Card v-if="libraryOpen" id="wiki-library" class="wiki-library wiki-glass wiki-frosted">
      <form class="wiki-library-form" aria-label="选择 Wiki 目录" @submit.prevent="setLibrary">
        <div class="wiki-field">
          <label for="wiki-repo">所属工程</label>
          <SingleSelect id="wiki-repo" v-model="libraryRepo" :options="libraryRepoOptions" />
        </div>
        <div class="wiki-field">
          <label for="wiki-directory">工程内相对目录</label>
          <Input id="wiki-directory" v-model="libraryDirectory" placeholder="默认 wiki" />
        </div>
        <Button type="submit">打开目录</Button>
      </form>
    </Card>

    <WorkbenchErrorAlert v-if="catalogError" :feedback="catalogError">
      <div class="wiki-actions">
        <Button v-if="catalogBindingProblem" as-child variant="outline">
          <RouterLink :to="bindingHref">查看工程绑定</RouterLink>
        </Button>
        <Button as-child variant="ghost">
          <RouterLink :to="backLocation">{{ backLabel }}</RouterLink>
        </Button>
      </div>
    </WorkbenchErrorAlert>
    <LoadingSkeleton v-if="catalogBusy && !catalog" variant="detail" :rows="5" label="正在读取 Wiki…" />
    <Card v-else-if="catalog && catalog.status !== 'ready'" class="wiki-empty shadow-none">
      <Folder :size="22" aria-hidden="true" />
      <h2>{{ statuses[catalog.status] }}</h2>
      <span class="muted path-text">{{ catalog.directory }}</span>
      <div class="wiki-actions">
        <Button as-child variant="outline"><RouterLink :to="backLocation"><ArrowLeft aria-hidden="true" />{{ backLabel }}</RouterLink></Button>
      </div>
    </Card>
    <div v-else-if="catalog" ref="wikiContainer" class="wiki-container">
      <nav v-show="!graphView" class="wiki-pane-navigation" aria-label="知识库区域">
        <Button v-for="item in panes" :key="item.id" variant="ghost" :aria-pressed="pane === item.id" @click="switchPane(item.id)">
          <component :is="item.icon" :size="15" aria-hidden="true" />{{ item.title }}
        </Button>
      </nav>
      <p v-if="layoutSaveError && !graphView" class="wiki-layout-message muted" role="status">栏宽未能保存，当前布局仍可使用。</p>
      <SplitterGroup v-if="widths && !graphView" class="wiki-grid" :data-pane="pane" direction="horizontal"
        :keyboard-resize-by="1" @layout="paneLayout = $event">
        <SplitterPanel class="wiki-panel scroll-frame" data-wiki-pane="directory" size-unit="px"
          :default-size="canResize ? widths.directory : 0"
          :min-size="canResize ? wikiPaneLimits.directory.min : 0" :max-size="wikiPaneLimits.directory.max">
        <nav v-scroll-edges.frame class="wiki-directory wiki-scroll wiki-glass wiki-frosted" aria-label="Wiki 页面" tabindex="0">
          <div ref="searchArea" class="wiki-search">
            <label for="wiki-search">搜索 Wiki</label>
            <div class="wiki-search-field">
              <Search :size="16" aria-hidden="true" />
              <Input id="wiki-search" v-model="queryText" type="search" placeholder="标题、路径或正文" autocomplete="off" />
              <Button v-if="queryText" variant="ghost" size="icon" aria-label="清除搜索" @click="clearSearch"><X aria-hidden="true" /></Button>
            </div>
          </div>
          <template v-if="search">
            <p class="wiki-side-label" role="status">{{ hits.length ? hits.length + ' 个匹配页面' : '没有匹配页面' }}</p>
            <ul v-if="hits.length" class="wiki-search-results">
              <li v-for="{ page, section } in hits" :key="page.address.path">
                <Button variant="ghost" @click="selectPage(page.address, section?.id)">
                  <strong>{{ page.title }}</strong>
                  <small class="path-text">{{ page.address.path }}</small>
                  <span v-if="section">{{ section.title }}</span>
                </Button>
              </li>
            </ul>
            <p v-else class="muted">修改关键词或清除搜索。</p>
          </template>
          <template v-else>
            <h2 class="wiki-side-label">页面目录</h2>
            <Button v-if="catalog.index" variant="ghost" class="wiki-home"
              :aria-current="matchesAddress(catalog.index, work?.address) ? 'page' : undefined"
              @click="selectPage(catalog.index)">
              <House :size="16" aria-hidden="true" />首页
            </Button>
            <WikiTree :nodes="tree" :current="work?.address" @select="selectPage" />
          </template>
        </nav>
        </SplitterPanel>
        <SplitterResizeHandle class="wiki-splitter" :disabled="!canResize || graphView"
          aria-label="调整页面目录宽度" aria-orientation="vertical" title="调整页面目录宽度"
          @dragging="onSplitterDrag" @keyup="onSplitterKey" />

        <SplitterPanel class="wiki-panel" data-wiki-pane="reader" :min-size="44">
        <div ref="reader" class="wiki-reader" tabindex="-1" role="region" aria-label="正文区" :aria-busy="documentBusy">
          <header v-if="work && !openError" ref="heading" tabindex="-1" :aria-label="work.title" class="wiki-document-header wiki-frosted">
            <div class="wiki-document-context">
              <div class="wiki-document-location">
                <Button v-if="previousWiki" variant="ghost" size="sm" class="wiki-back" @click="back">
                  <ArrowLeft aria-hidden="true" />{{ previousGraph ? '返回关系图' : '返回上一页' }}
                </Button>
                <nav class="wiki-trail" aria-label="页面层级">
                  <span v-if="readingHome" aria-current="page"><House :size="14" aria-hidden="true" />首页</span>
                  <RouterLink v-else-if="catalog.index" :to="wikiHref">首页</RouterLink>
                  <template v-for="branch in trail" :key="branch.path">
                    <ChevronRight :size="13" aria-hidden="true" />
                    <Button v-if="branch.anchor && catalog.index" variant="link" class="wiki-trail-link"
                      @click="selectPage(catalog.index, branch.anchor)">{{ branch.name }}</Button>
                    <span v-else>{{ branch.name }}</span>
                  </template>
                  <template v-if="!readingHome && !trail.length && folderPath">
                    <ChevronRight v-if="catalog.index" :size="13" aria-hidden="true" /><span>{{ folderPath }}</span>
                  </template>
                </nav>
              </div>
              <div v-if="source" ref="readerControls" class="wiki-reader-controls" />
            </div>
            <div class="wiki-document-meta-row">
              <div class="wiki-document-meta">
                <Badge variant="outline">{{ work.kind === 'prototype' ? '原型' : work.fileType }}</Badge>
                <p class="path-text wiki-source-path"><FileText :size="14" aria-hidden="true" />{{ work.address.path }}</p>
                <span>{{ work.repoTitle }}</span>
                <time v-if="work.modifiedAt" :datetime="work.modifiedAt">修改于 {{ dateLabel(work.modifiedAt) }}</time>
              </div>
              <div v-if="reference || (!pageActionsInToolbar && specLocation) || work.kind !== 'markdown'" class="wiki-actions wiki-document-actions">
                <CopyReference v-if="reference" label="复制变更依据" :subject="work.title" :text="reference" />
                <Button v-if="!pageActionsInToolbar && specLocation" as-child variant="outline" size="sm">
                  <RouterLink :to="specLocation">
                    在规格中打开<ArrowUpRight :size="14" aria-hidden="true" />
                  </RouterLink>
                </Button>
                <Button v-if="!pageActionsInToolbar && work.kind === 'prototype'" variant="outline" size="sm" @click="openRelated">打开交互原型<ArrowUpRight aria-hidden="true" /></Button>
                <Button v-if="work.kind !== 'markdown'" variant="outline" size="sm" :disabled="originalBusy" @click="original">打开原件</Button>
              </div>
            </div>
          </header>
          <div ref="documentScroll" v-scroll-edges class="wiki-document-scroll wiki-scroll scroll-fade-y" tabindex="0" role="region" aria-label="滚动阅读正文">
            <div v-if="openError" class="wiki-empty">
              <h2 ref="heading" tabindex="-1">{{ openError.message }}</h2>
              <p v-if="destinationLabel" class="path-text">{{ destinationLabel }}</p>
              <p v-if="openError.hint" class="muted">{{ openError.hint }}</p>
              <div class="wiki-actions">
                <Button v-if="bindingProblem" as-child variant="outline">
                  <RouterLink :to="bindingHref">查看工程绑定</RouterLink>
                </Button>
                <Button variant="outline" :disabled="documentBusy" @click="retry">重新打开原链接</Button>
                <Button variant="ghost" @click="back">{{ previousGraph ? '返回关系图' : '返回引用位置' }}</Button>
              </div>
            </div>
            <LoadingSkeleton v-else-if="documentBusy && !work" variant="detail" :rows="5" label="正在打开资料…" />
            <SourcePreview v-else-if="work && source"
              ref="sourcePreview" :key="documentKey" :document-key="documentKey" :spec-id="source.specId" :source-path="work.address.path"
              :supplied="source" :fragment="fragment" :active="!graphView" :scroll-container="documentScroll" :toolbar-target="readerControls"
              :show-outline="false" :home-navigation="readingHome && homeNavigation.length > 0"
              @follow="openFromCurrent" @position="currentChapter = $event">
              <template #home-navigation>
                <nav class="wiki-home-navigation" aria-label="首页导航">
                  <div v-for="{ node, pages: entries } in homeNavigation" :key="node.path" class="wiki-topic wiki-glass">
                    <div class="wiki-topic-header">
                      <span class="wiki-topic-icon"><component :is="node.kind === 'topic' ? Layers3 : Folder" aria-hidden="true" /></span>
                      <div><h2>{{ node.name }}</h2><small>{{ entries.length }} 个页面</small></div>
                    </div>
                    <ul>
                      <li v-for="entry in entries.slice(0, 3)" :key="entry.address.path">
                        <Button variant="ghost" @click="selectPage(entry.address)">{{ entry.title }}<ChevronRight aria-hidden="true" /></Button>
                      </li>
                    </ul>
                    <Button v-if="entries.length > 3" variant="link" class="wiki-topic-more"
                      @click="node.anchor ? jumpToChapter(node.anchor) : browseDirectory()">查看全部 {{ entries.length }} 页</Button>
                  </div>
                </nav>
              </template>
              <template #link-recovery>
                <div class="wiki-actions">
                  <Button variant="outline" size="sm" @click="wholePage">阅读整页</Button>
                  <Button variant="ghost" size="sm" @click="back">返回引用位置</Button>
                </div>
              </template>
            </SourcePreview>
            <div v-else-if="work" class="wiki-empty">
              <h2>{{ work.title }}</h2>
              <p class="muted">文件类型 {{ work.fileType }}。打开原件可保存到本机。</p>
              <WorkbenchErrorAlert v-if="originalError" :feedback="originalError" />
            </div>
            <div v-else class="wiki-empty">
              <BookOpen :size="22" aria-hidden="true" />
              <h2 ref="heading" tabindex="-1">从页面列表开始阅读</h2>
              <p class="muted">目录中有可读页面，请选择一页继续。</p>
              <Button variant="outline" @click="browseDirectory">查看页面列表</Button>
            </div>
            <ScrollToTopButton :target="documentScroll" local :threshold="420" label="回到文档顶部" />
          </div>
        </div>
        </SplitterPanel>
        <SplitterResizeHandle class="wiki-splitter" :disabled="!canResize || graphView"
          aria-label="调整正文与目录引用宽度" aria-orientation="vertical" title="调整目录与引用宽度"
          @dragging="onSplitterDrag" @keyup="onSplitterKey" />

        <SplitterPanel class="wiki-panel scroll-frame" data-wiki-pane="references" size-unit="px"
          :default-size="canResize ? widths.references : 0"
          :min-size="canResize ? wikiPaneLimits.references.min : 0" :max-size="wikiPaneLimits.references.max">
        <aside ref="referencePane" class="wiki-references wiki-glass wiki-frosted" aria-label="目录与引用">
          <h2><Link2 :size="16" aria-hidden="true" />目录与引用</h2>
          <Alert v-if="!catalog.complete" class="wiki-partial" role="status">当前仅展示本次成功读取的 Wiki 页面和引用。</Alert>
          <Tabs v-if="work && !openError" v-model="references" activation-mode="manual">
            <TabsList v-scroll-edges.tabs class="segmented-tabs scroll-fade-x" moving-indicator aria-label="目录与引用">
              <TabsTrigger value="outline">本页目录</TabsTrigger>
              <TabsTrigger value="sources">来源 <span>{{ outgoing.length }}</span></TabsTrigger>
              <TabsTrigger value="incoming">反向引用 <span>{{ incoming.length }}</span></TabsTrigger>
            </TabsList>
            <TabsContent v-show="references === 'outline'" force-mount value="outline">
              <PageOutline v-if="toc.length" :key="documentKey" wiki :headings="toc"
                :current="currentChapter || fragment || toc[0].id" @select="jumpToChapter" />
              <p v-else class="muted">此页暂无章节。</p>
            </TabsContent>
            <TabsContent value="sources" v-scroll-edges class="wiki-scroll scroll-fade-y">
              <ul v-if="outgoing.length" class="wiki-link-list">
                <li v-for="(link, index) in outgoing" :key="index">
                  <a v-if="isWebLink(link.href)" class="wiki-reference-link" :href="link.href" target="_blank" rel="noopener noreferrer">
                    <strong>{{ link.label }}</strong>
                    <small v-if="link.chapter !== null">{{ toc[link.chapter]?.title }}</small>
                    <small>{{ link.href }}</small>
                  </a>
                  <Button v-else variant="ghost" class="wiki-reference-link" @click="openFromCurrent(link.href)">
                    <strong>{{ link.label }}</strong>
                    <small v-if="link.chapter !== null">{{ toc[link.chapter]?.title }}</small>
                    <small class="path-text">{{ link.target?.path || link.href }}</small>
                  </Button>
                </li>
              </ul>
              <p v-else class="muted">此页没有其他资料的链接。</p>
            </TabsContent>
            <TabsContent value="incoming" v-scroll-edges class="wiki-scroll scroll-fade-y">
              <ul v-if="incoming.length" class="wiki-link-list">
                <li v-for="({ page, link, section }, index) in incoming" :key="index">
                  <Button variant="ghost" class="wiki-reference-link" @click="selectPage(page.address, section?.id)">
                    <strong>{{ page.title }}</strong>
                    <small v-if="section">{{ section.title }}</small>
                    <small v-else>{{ link.label }}</small>
                    <small class="path-text">{{ page.address.path }}</small>
                  </Button>
                </li>
              </ul>
              <p v-else class="muted">本库当前没有引用此页的页面。</p>
              <p class="wiki-ref-scope muted">已读取 {{ pages.length }} 个 Wiki 页面</p>
            </TabsContent>
          </Tabs>
          <p v-else class="muted">打开一份可读文档以查看引用。</p>
        </aside>
        </SplitterPanel>
      </SplitterGroup>
      <WikiGraph ref="graphExplorer" v-if="graph" v-show="graphView" :key="libraryKey" :storage="libraryKey" :project-title="catalog.homeTitle" :graph="graph" :focus="graphFocus"
        :complete="catalog.complete" @read="selectPage" @follow="followLink" />
    </div>
    <ResourceViewer v-if="work?.kind === 'prototype' && work.specId" v-model="preview"
      :spec-id="work.specId" :source-path="work.address.path" :label="work.title" />
  </div>
</template>
