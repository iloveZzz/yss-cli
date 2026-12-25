<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, shallowRef, useTemplateRef, watch } from 'vue'
import { BookOpen, ChevronRight, LibraryBig } from '@lucide/vue'
import { useRoute, useRouter } from 'vue-router'
import LoadingSkeleton from '@/components/LoadingSkeleton.vue'
import WorkbenchBreadcrumb from '@/components/WorkbenchBreadcrumb.vue'
import WorkbenchErrorAlert from '@/components/WorkbenchErrorAlert.vue'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { registerWorkbenchRouteReads } from '@/hooks/useWorkbenchReads'
import { useDshPageActions } from '@/hooks/useDshPageActions'
import { pendingRoute } from '@/router'
import { projectWiki } from '@/router/project-navigation'
import { errorFeedback, type ErrorFeedback } from '@/services/workbench'
import { listWikiLibraries, type WikiLibraryEntry } from '@/services/workbench-wiki'
import './wiki.css'

const router = useRouter()
const route = useRoute()
const heading = useTemplateRef<InstanceType<typeof WorkbenchBreadcrumb>>('heading')
const libraries = shallowRef<WikiLibraryEntry[]>()
const loading = shallowRef(true)
const error = shallowRef<ErrorFeedback>()
const readAt = shallowRef<string>()
let request: AbortController | undefined

function wikiRoute(entry: WikiLibraryEntry) {
  return entry.kind === 'project' ? projectWiki(entry.id) : { name: 'home-wiki', params: { homeId: entry.id } }
}

function libraryLocation(root: string) {
  const parts = root.split(/[/\\]/).filter(Boolean)
  if (parts.length <= 2) return root
  const separator = root.includes('\\') ? '\\' : '/'
  return `…${separator}${parts.slice(-2).join(separator)}`
}

async function load() {
  request?.abort()
  const controller = new AbortController()
  request = controller
  loading.value = true
  try {
    const result = await listWikiLibraries(controller.signal)
    if (controller.signal.aborted) return
    libraries.value = result
    readAt.value = new Date().toISOString()
    error.value = undefined
    const [library] = result
    if (library && result.length === 1 && route.query.list !== '1' && !pendingRoute.value)
      await router.replace(wikiRoute(library))
  } catch (cause) {
    if (!controller.signal.aborted) error.value = errorFeedback(cause)
  } finally {
    if (request === controller) {
      request = undefined
      loading.value = false
    }
  }
}

async function retry(event: MouseEvent) {
  const hadFocus = document.activeElement === event.currentTarget
  await load()
  await nextTick()
  if (hadFocus && !error.value && document.activeElement === document.body)
    heading.value?.focus({ preventScroll: true })
}

registerWorkbenchRouteReads({ busy: loading, readAt, refresh: load })
const pageActionsInToolbar = useDshPageActions(() => [
  { id: 'refresh-wiki', label: '重新读取', disabled: loading.value, run: load },
  ...(libraries.value?.length === 0
    ? [{ id: 'manage-projects', label: '前往工作台', primary: true, focusContent: true, run: () => router.push('/workbench') }] : [])
])
onMounted(load)
watch(() => route.query.list, () => { if (route.name === 'wiki-directory') void load() })
onBeforeUnmount(() => request?.abort())
</script>

<template>
  <div class="wiki-library-page">
    <header class="wiki-page-header wiki-glass wiki-frosted">
      <div class="wiki-heading">
        <span class="wiki-heading-icon"><LibraryBig aria-hidden="true" /></span>
        <WorkbenchBreadcrumb ref="heading" title="知识库" />
      </div>
    </header>
    <LoadingSkeleton v-if="!libraries && !error" class="wiki-library-skeleton" variant="cards" :rows="2" label="正在读取知识库列表" />
    <WorkbenchErrorAlert v-if="error" :feedback="error">
      <Button type="button" variant="outline" class="justify-self-start" :disabled="loading" @click="retry">
        {{ loading ? '正在重试…' : '重试读取' }}
      </Button>
    </WorkbenchErrorAlert>
    <Card v-if="libraries && !libraries.length" class="wiki-glass wiki-library-empty py-0">
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon"><LibraryBig aria-hidden="true" /></EmptyMedia>
          <EmptyTitle>暂无知识库</EmptyTitle>
          <EmptyDescription>已纳管工程和产品 Home 中暂无可读的 wiki/ 目录。</EmptyDescription>
        </EmptyHeader>
        <EmptyContent v-if="!pageActionsInToolbar">
          <Button as-child variant="outline"><RouterLink to="/workbench">前往工作台</RouterLink></Button>
        </EmptyContent>
      </Empty>
    </Card>
    <section v-else-if="libraries?.length" class="grid min-w-0 gap-3" aria-labelledby="wiki-directory-title">
      <h2 id="wiki-directory-title">选择知识库</h2>
      <ul class="wiki-library-choice" role="list">
        <li v-for="entry in libraries" :key="entry.kind + ':' + entry.id">
          <Tooltip>
            <TooltipTrigger as-child>
              <RouterLink :to="wikiRoute(entry)" class="wiki-library-card">
                <span class="wiki-library-icon"><BookOpen class="size-5" aria-hidden="true" /></span>
                <span class="wiki-library-copy">
                  <span class="wiki-library-title">{{ entry.title }}</span>
                  <span class="path-text wiki-library-location">{{ libraryLocation(entry.root) }}</span>
                </span>
                <ChevronRight class="size-4 text-muted-foreground" aria-hidden="true" />
              </RouterLink>
            </TooltipTrigger>
            <TooltipContent class="wiki-library-path-tooltip" side="bottom">{{ entry.root }}</TooltipContent>
          </Tooltip>
        </li>
      </ul>
    </section>
  </div>
</template>
