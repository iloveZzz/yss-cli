<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, shallowRef, useTemplateRef } from 'vue'
import { BookOpen, ChevronRight, LibraryBig } from '@lucide/vue'
import { useRouter } from 'vue-router'
import LoadingSkeleton from '@/components/LoadingSkeleton.vue'
import WorkbenchBreadcrumb from '@/components/WorkbenchBreadcrumb.vue'
import WorkbenchErrorAlert from '@/components/WorkbenchErrorAlert.vue'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { registerWorkbenchRouteReads } from '@/hooks/useWorkbenchReads'
import { pendingRoute } from '@/router'
import { errorFeedback, type ErrorFeedback } from '@/services/workbench'
import { getHomes, type HomeImport } from '@/services/workbench-engineering'

const router = useRouter()
const heading = useTemplateRef<InstanceType<typeof WorkbenchBreadcrumb>>('heading')
const homes = shallowRef<HomeImport[]>()
const loading = shallowRef(true)
const error = shallowRef<ErrorFeedback>()
const readAt = shallowRef<string>()
let request: AbortController | undefined

function wikiRoute(homeId: string) {
  return { name: 'home-wiki', params: { homeId } }
}

function homeName(root: string) {
  return root.split(/[\\/]/).filter(Boolean).at(-1) || root
}

async function load() {
  request?.abort()
  const controller = new AbortController()
  request = controller
  loading.value = true
  try {
    const result = await getHomes(controller.signal)
    if (controller.signal.aborted) return
    homes.value = result.homes
    readAt.value = new Date().toISOString()
    error.value = undefined
    const [home] = result.homes
    if (home && result.homes.length === 1 && !pendingRoute.value)
      await router.replace(wikiRoute(home.id))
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
onMounted(load)
onBeforeUnmount(() => request?.abort())
</script>

<template>
  <div class="page-heading">
    <WorkbenchBreadcrumb ref="heading" title="知识库" />
  </div>
  <LoadingSkeleton v-if="!homes && !error" variant="cards" :rows="2" label="正在读取知识库列表" />
  <WorkbenchErrorAlert v-if="error" :feedback="error">
    <Button type="button" variant="outline" class="justify-self-start" :disabled="loading" @click="retry">
      {{ loading ? '正在重试…' : '重试读取' }}
    </Button>
  </WorkbenchErrorAlert>
  <Card v-if="homes && !homes.length" class="py-0">
    <Empty>
      <EmptyHeader>
        <EmptyMedia variant="icon"><LibraryBig aria-hidden="true" /></EmptyMedia>
        <EmptyTitle>暂无知识库</EmptyTitle>
        <EmptyDescription>导入产品 Home 后可打开其中的 Wiki。</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button as-child variant="outline"><RouterLink to="/projects">管理产品 Home</RouterLink></Button>
      </EmptyContent>
    </Empty>
  </Card>
  <section v-else-if="homes?.length" class="grid gap-3" aria-labelledby="wiki-directory-title">
    <h2 id="wiki-directory-title">选择产品 Home</h2>
    <ul class="grid gap-2">
      <li v-for="home in homes" :key="home.id" class="min-w-0">
        <RouterLink
          :to="wikiRoute(home.id)"
          class="flex min-h-11 items-center gap-3 rounded-lg border bg-card px-4 py-3 shadow-sm hover:bg-accent"
        >
          <BookOpen class="size-5 shrink-0 text-primary" aria-hidden="true" />
          <span class="min-w-0 flex-1 wrap-anywhere">
            <span class="block font-semibold">{{ homeName(home.root) }}</span>
            <span class="path-text block">{{ home.root }}</span>
          </span>
          <ChevronRight class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        </RouterLink>
      </li>
    </ul>
  </section>
</template>
