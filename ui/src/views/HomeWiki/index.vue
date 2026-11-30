<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, useTemplateRef, watch } from 'vue'
import { ArrowLeft, ArrowUpRight, BookOpen, ChevronRight, FileText, Folder, House, Link2, List, Search, X } from '@lucide/vue'
import WorkbenchBreadcrumb from '@/components/WorkbenchBreadcrumb.vue'
import LoadingSkeleton from '@/components/LoadingSkeleton.vue'
import WorkbenchErrorAlert from '@/components/WorkbenchErrorAlert.vue'
import { Alert } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { dateLabel, errorFeedback, type ErrorFeedback } from '@/services/workbench'
import { readWikiOriginal, type WikiAddress } from '@/services/workbench-wiki'
import ResourceViewer from '@/views/SpecDetail/components/ResourceViewer.vue'
import SourcePreview from '@/views/SpecDetail/components/SourcePreview.vue'
import { documentHeadings, isWebLink } from '@/views/SpecDetail/schemas/markdown'
import { useWikiReader } from './hooks/useWikiReader'
import { wikiTree } from './schemas/tree'
import WikiTree from './components/WikiTree.vue'
import './wiki.css'

const reader = useTemplateRef<HTMLElement>('reader')
const heading = useTemplateRef<HTMLElement>('heading')
const searchInput = useTemplateRef<HTMLElement>('searchArea')
const {
  home, repo, directory, queryText, pane, catalog, document: work, catalogBusy, documentBusy,
  catalogError, catalogBindingProblem, openError, openProblem, bindingProblem, fragment, previousWiki, returnPath, switchPane,
  selectPage, followLink, wholePage, back, selectLibrary, retry
} = useWikiReader(reader, heading)
const libraryOpen = ref(false)
const libraryRepo = ref('home-root')
const libraryDirectory = ref('')
const references = ref('sources')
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
const homeTitle = computed(() => catalog.value?.homeTitle || '产品 Home')
const ancestors = computed(() => [
  { label: '产品与工程', to: '/projects' },
  { label: homeTitle.value, to: '/projects?home=' + encodeURIComponent(home.value) }
])
const source = computed(() => work.value?.kind === 'markdown' ? {
  specId: work.value.specId ?? '', text: work.value.text ?? '',
  digest: work.value.digest ?? '', readAt: work.value.readAt
} : undefined)
const documentKey = computed(() => work.value ? JSON.stringify(work.value.address) : '')
const pages = computed(() => catalog.value?.pages ?? [])
const toc = computed(() => work.value?.text ? documentHeadings(work.value.text) : [])
const tree = computed(() => wikiTree(pages.value, catalog.value?.directory ?? 'wiki', catalog.value?.index?.path))
const wikiHref = computed(() => ({ name: 'home-wiki', params: { homeId: home.value },
  query: { repo: repo.value || undefined, directory: directory.value || undefined, q: queryText.value || undefined } }))
const bindingHref = computed(() => ({ path: '/projects', query: { home: home.value, wikiReturn: returnPath.value } }))

function matchesAddress(left: WikiAddress | null | undefined, right: WikiAddress | null | undefined) {
  return !!left && !!right && left.repo === right.repo && left.path.normalize('NFC') === right.path.normalize('NFC')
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
  libraryRepo.value = repo.value || 'home-root'
  libraryDirectory.value = directory.value
  libraryOpen.value = !libraryOpen.value
}
function setLibrary() {
  selectLibrary(libraryRepo.value === 'home-root' ? '' : libraryRepo.value, libraryDirectory.value)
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
function clearSearch() {
  queryText.value = ''
  void browseDirectory()
}
function openRelated() {
  const active = work.value
  if (active?.previewPath) preview.value = { path: active.previewPath, fragment: active.fragment }
}
watch(documentKey, () => {
  originalRequest?.abort()
  originalBusy.value = false
  originalError.value = undefined
  preview.value = null
})
onBeforeUnmount(() => originalRequest?.abort())

async function original() {
  const active = work.value
  if (!active || originalBusy.value) return
  const controller = new AbortController()
  originalRequest = controller
  originalBusy.value = true
  originalError.value = undefined
  try {
    const blob = await readWikiOriginal(home.value, active.address, controller.signal)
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
</script>

<template>
  <div class="wiki-page">
    <header class="wiki-page-header">
      <div class="wiki-heading">
        <WorkbenchBreadcrumb title="知识库" :ancestors="ancestors" :home="false" />
        <p v-if="catalog" class="muted path-text">{{ catalog.directory }}</p>
      </div>
      <div class="wiki-actions">
        <Button variant="outline" :aria-expanded="libraryOpen" aria-controls="wiki-library" @click="startLibrary">
          <Folder :size="15" aria-hidden="true" />选择 Wiki 目录
        </Button>
        <Button variant="ghost" :disabled="catalogBusy || documentBusy" @click="retry">重新读取</Button>
      </div>
    </header>
    <Card v-if="libraryOpen" id="wiki-library" class="wiki-library shadow-none">
      <form class="wiki-library-form" aria-label="选择 Wiki 目录" @submit.prevent="setLibrary">
        <div class="wiki-field">
          <label for="wiki-repo">所属工程</label>
          <Select v-model="libraryRepo">
            <SelectTrigger id="wiki-repo"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem v-for="entry in catalog?.repositories ?? [{ id: '', title: homeTitle }]"
                :key="entry.id" :value="entry.id || 'home-root'">{{ entry.title }}</SelectItem>
            </SelectContent>
          </Select>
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
          <RouterLink :to="{ path: '/projects', query: { home } }">返回产品 Home</RouterLink>
        </Button>
      </div>
    </WorkbenchErrorAlert>
    <LoadingSkeleton v-if="catalogBusy && !catalog" variant="detail" :rows="5" label="正在读取 Wiki…" />
    <Card v-else-if="catalog && catalog.status !== 'ready'" class="wiki-empty shadow-none">
      <Folder :size="22" aria-hidden="true" />
      <h2>{{ statuses[catalog.status] }}</h2>
      <span class="muted path-text">{{ catalog.directory }}</span>
      <div class="wiki-actions">
        <Button as-child variant="outline"><RouterLink :to="{ path: '/projects', query: { home } }"><ArrowLeft aria-hidden="true" />返回产品 Home</RouterLink></Button>
      </div>
    </Card>
    <div v-else-if="catalog" class="wiki-container">
      <nav class="wiki-pane-navigation" aria-label="知识库区域">
        <Button v-for="item in panes" :key="item.id" variant="ghost" :aria-pressed="pane === item.id" @click="switchPane(item.id)">
          <component :is="item.icon" :size="15" aria-hidden="true" />{{ item.title }}
        </Button>
      </nav>
      <Card class="wiki-grid shadow-none" :data-pane="pane">
        <nav class="wiki-directory" aria-label="Wiki 页面">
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

        <div ref="reader" class="wiki-reader" tabindex="-1" role="region" aria-label="正文区" :aria-busy="documentBusy">
          <Button v-if="previousWiki" variant="ghost" class="wiki-back" @click="back"><ArrowLeft aria-hidden="true" />返回上一页</Button>
          <div v-if="openError" class="wiki-empty">
            <h2 ref="heading" tabindex="-1">{{ openError.message }}</h2>
            <p v-if="destinationLabel" class="path-text">{{ destinationLabel }}</p>
            <p v-if="openError.hint" class="muted">{{ openError.hint }}</p>
            <div class="wiki-actions">
              <Button v-if="bindingProblem" as-child variant="outline">
                <RouterLink :to="bindingHref">查看工程绑定</RouterLink>
              </Button>
              <Button variant="outline" :disabled="documentBusy" @click="retry">重新打开原链接</Button>
              <Button variant="ghost" @click="back">返回引用位置</Button>
            </div>
          </div>
          <LoadingSkeleton v-if="documentBusy && !work" variant="detail" :rows="5" label="正在打开资料…" />
          <template v-else-if="work && !openError">
            <header ref="heading" tabindex="-1" :aria-label="work.title" class="wiki-document-header">
              <nav class="wiki-trail" aria-label="页面层级">
                <RouterLink v-if="catalog.index" :to="wikiHref">首页</RouterLink>
                <ChevronRight v-if="catalog.index" :size="13" aria-hidden="true" />
                <span v-if="folderPath">{{ folderPath }}</span>
              </nav>
              <div class="wiki-document-meta">
                <Badge variant="outline">{{ work.kind === 'prototype' ? '原型' : work.fileType }}</Badge>
                <span>{{ work.repoTitle }}</span>
                <time v-if="work.modifiedAt" :datetime="work.modifiedAt">修改于 {{ dateLabel(work.modifiedAt) }}</time>
              </div>
              <h2 v-if="work.kind !== 'markdown' || !toc.length">{{ work.title }}</h2>
              <p class="path-text wiki-source-path"><FileText :size="14" aria-hidden="true" />{{ work.address.path }}</p>
              <div v-if="work.specId || work.kind !== 'markdown'" class="wiki-actions">
                <Button v-if="work.kind === 'markdown' && work.specId" as-child variant="outline">
                  <RouterLink :to="{ path: '/specs/' + work.specId, query: { section: work.fragment || undefined, return: returnPath } }">
                    在规格中打开<ArrowUpRight :size="14" aria-hidden="true" />
                  </RouterLink>
                </Button>
                <Button v-if="work.kind === 'prototype'" variant="outline" @click="openRelated">打开交互原型<ArrowUpRight aria-hidden="true" /></Button>
                <Button v-if="work.kind !== 'markdown'" variant="outline" :disabled="originalBusy" @click="original">打开原件</Button>
              </div>
              <WorkbenchErrorAlert v-if="originalError" :feedback="originalError" />
            </header>
            <SourcePreview v-if="source"
              :key="documentKey" :document-key="documentKey" :spec-id="source.specId" :source-path="work.address.path"
              :supplied="source" :fragment="fragment" @follow="openFromCurrent">
              <template #link-recovery>
                <div class="wiki-actions">
                  <Button variant="outline" size="sm" @click="wholePage">阅读整页</Button>
                  <Button variant="ghost" size="sm" @click="back">返回引用位置</Button>
                </div>
              </template>
            </SourcePreview>
            <p v-else class="wiki-attachment muted">文件类型 {{ work.fileType }}。打开原件可保存到本机。</p>
          </template>
          <div v-else-if="!openError" class="wiki-empty">
            <BookOpen :size="22" aria-hidden="true" />
            <h2 ref="heading" tabindex="-1">从页面列表开始阅读</h2>
            <p class="muted">目录中有可读页面，请选择一页继续。</p>
            <Button variant="outline" @click="browseDirectory">查看页面列表</Button>
          </div>
        </div>

        <aside class="wiki-references" aria-label="文档引用">
          <h2><Link2 :size="16" aria-hidden="true" />文档引用</h2>
          <Alert v-if="!catalog.complete" class="wiki-partial" role="status">当前仅展示本次成功读取的 Wiki 页面和引用。</Alert>
          <Tabs v-if="work && !openError" v-model="references">
            <TabsList aria-label="引用方向">
              <TabsTrigger value="sources">来源 <span>{{ outgoing.length }}</span></TabsTrigger>
              <TabsTrigger value="incoming">反向引用 <span>{{ incoming.length }}</span></TabsTrigger>
            </TabsList>
            <TabsContent value="sources">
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
            <TabsContent value="incoming">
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
      </Card>
    </div>
    <ResourceViewer v-if="work?.kind === 'prototype' && work.specId" v-model="preview"
      :spec-id="work.specId" :source-path="work.address.path" :label="work.title" />
  </div>
</template>
