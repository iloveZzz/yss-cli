<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { Copy, FileText, RefreshCw } from '@lucide/vue'
import { useClipboard } from '@vueuse/core'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Button } from '@/components/ui/button'
import WorkbenchBreadcrumb from '@/components/WorkbenchBreadcrumb.vue'
import LoadingIndicator from '@/components/LoadingIndicator.vue'
import { SourcePreview, ResourceViewer } from '@/features/document-viewer'
import { stages, type Stage } from '@/services/spec-reader'
import { useReader } from './hooks/useReader'
import ClauseReader from './components/ClauseReader.vue'
import PlaybookReader from './components/PlaybookReader.vue'
import './components/detail-tabs.css'

const props = defineProps<{ team?: boolean }>()
const route = useRoute()
const router = useRouter()
const id = computed(() => String((props.team ? route.params.teamSpecId : route.params.specId) || ''))
const { reader, error, busy, readAt, refresh } = useReader(() => id.value, !!props.team)
const { copy, copied } = useClipboard({ legacy: true })
const target = shallowRef<{path: string; fragment: string} | null>(null)
const linkError = ref('')
const root = ref<HTMLElement>()
const param = (key: string) => typeof route.query[key] === 'string' ? route.query[key] : ''
const list = computed(() => /^\/(specs|projects|workbench)(\?|\/|$)/.test(param('return')) ? param('return') : '/specs')
const supplied = computed(() => {
  const doc = reader.value
  if (!doc || doc.text == null) return
  return { text: doc.text, digest: doc.version ?? readAt.value ?? '', readAt: readAt.value ?? '', specId: doc.specId }
})
const linked = computed(() => {
  const clause = param('clause') || param('ac') || param('fr')
  return [...reader.value?.frs ?? [], ...reader.value?.acs ?? []].some(c => c.id === clause) ? clause : ''
})
const tab = computed(() => {
  if (reader.value && (param('clause') || param('ac') || param('fr')) && !linked.value) return 'overview'
  if (reader.value && param('fact') && !reader.value.evidence.some(item => item.id === param('fact') &&
    (!linked.value || item.clauses.includes(linked.value)) &&
    (!param('stage') || item.stages.some(key => key === param('stage'))))) return 'overview'
  if (param('tab') === 'playbook') return 'playbook'
  if (param('tab') === 'clauses' || linked.value) return 'clauses'
  return 'overview'
})
const stage = computed(() => Object.hasOwn(stages, param('stage')) ? param('stage') as Stage : undefined)
const position = new Map<string, number>()

const scrollport = () => root.value?.closest<HTMLElement>('.loading-region-scroll')

function go(next: string, query: Record<string, string | undefined> = {}, push = false) {
  const destination = { path: route.path, query: { return: param('return') || undefined, tab: next === 'overview' ? undefined : next, ...query } }
  if (next !== tab.value) {
    position.set(tab.value, scrollport()?.scrollTop ?? 0)
  }
  return push ? router.push(destination) : router.replace(destination)
}
function filter(next?: Stage) {
  void go('playbook', { clause: linked.value || undefined, stage: next })
}
function openFact(fact?: string) {
  void go('playbook', { clause: linked.value || undefined, stage: stage.value, fact })
}
function source(clause: string) {
  void go('overview', { locate: clause || undefined }, true)
}
function verify(clause: string) {
  void go('playbook', { clause, stage: 'verification' }, true)
}
function openResource(path: string, fragment: string) {
  if (props.team) { linkError.value = '共享内容未提供此原件。'; return }
  target.value = { path, fragment }
}
watch([id, reader], () => {
  target.value = null
  linkError.value = ''
})
watch(id, () => position.clear())
watch(tab, async (next, before) => {
  const restore = next === 'clauses' && before === 'playbook' && linked.value
  // Reka removes the hidden attribute on the frame after the selected tab changes.
  await nextTick()
  await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
  await nextTick()
  if (tab.value !== next) return
  if (restore) root.value?.querySelector<HTMLElement>('[data-reader-verify]')?.focus({ preventScroll: true })
  const port = scrollport()
  if (port && !(next === 'overview' && param('locate'))) port.scrollTop = position.get(next) ?? 0
}, { flush: 'post' })
</script>

<template>
  <div ref="root" class="reader">
    <WorkbenchBreadcrumb :title="reader?.title ?? '规格'" :ancestors="[{ label: '规格管理', to: list }]" />
    <LoadingIndicator :active="busy" label="正在读取规格" />
    <div v-if="error" role="alert" class="my-6 flex flex-wrap items-center gap-3">
      {{ error }} <Button variant="outline" @click="refresh(true)"><RefreshCw /> 重新读取</Button>
    </div>
    <template v-if="reader">
      <div class="source-line">
        <span v-if="team" class="font-medium">团队共享</span>
        <span v-if="reader.projectName" class="font-medium">{{ reader.projectName }}</span>
        <span v-if="reader.sourcePath" class="min-w-0 truncate font-mono" :title="reader.sourcePath">{{ reader.sourcePath }}</span>
        <Button v-if="reader.sourcePath && !team" variant="ghost" size="xs" aria-label="复制来源路径" @click="copy(reader.sourcePath)">
          <Copy /> {{ copied ? '已复制' : '复制路径' }}
        </Button>
      </div>
      <Tabs :key="reader.specId" :model-value="tab" :unmount-on-hide="false" activation-mode="manual"
        @update:model-value="next => go(String(next))">
        <TabsList class="tabs spec-detail-tabs" aria-label="Spec 内容">
          <TabsTrigger value="overview">规格</TabsTrigger>
          <TabsTrigger value="clauses">需求与验收</TabsTrigger>
          <TabsTrigger value="playbook">Playbook</TabsTrigger>
        </TabsList>
        <div v-if="reader.notices.length" class="source-notes" role="status">
          <div><p v-for="notice in reader.notices" :key="notice">{{ notice }}</p></div>
          <Button variant="outline" size="xs" :disabled="busy" @click="refresh()"><RefreshCw /> 重试</Button>
        </div>
        <TabsContent value="overview">
          <p v-if="linkError" role="alert" class="my-2">{{ linkError }}</p>
          <SourcePreview v-if="supplied" spec-reader :supplied="supplied" :spec-id="reader.specId"
            :source-path="reader.sourcePath || 'spec.md'" :active="tab === 'overview' && !target"
            :clause="param('locate')" :fallback-section="param('locateSection')" :fragment="param('section')"
            @navigate="openResource" @position="tab === 'overview' && go('overview', { section: $event })" @clear-clause="tab === 'overview' && go('overview')">
            <template #references>
              <div v-if="!team && reader.inline?.length" class="flex min-w-0 flex-wrap items-center gap-1">
                <Button v-for="item in reader.inline" :key="item.path" variant="link" size="xs"
                  class="max-w-full" :title="item.path" @click="openResource(item.path, '')">
                  <span class="truncate">{{ item.label }}</span>
                </Button>
              </div>
            </template>
          </SourcePreview>
          <section v-else class="reader-panel flex flex-wrap items-center gap-3 p-5">
            <FileText :size="20" />
            <p>{{ reader.acs.length ? '当前仅可查阅共享的验收内容。' : '当前可查范围未提供主规格正文。' }}</p>
            <Button v-if="reader.acs.length" variant="outline" @click="go('clauses', { clause: reader.acs[0]?.id })">查看验收内容</Button>
          </section>
        </TabsContent>
        <TabsContent value="clauses">
          <ClauseReader :doc="reader" :focus="linked" :active="tab === 'clauses'"
            @select="go('clauses', { clause: $event || undefined })" @source="source" @verify="verify" />
        </TabsContent>
        <TabsContent value="playbook">
          <PlaybookReader :doc="reader" :active="tab === 'playbook'" :team="!!team" :stage="stage" :clause="linked"
            :fact="param('fact')" @filter="filter" @open="openFact" @clear="go('playbook', { stage })"
            @source="source('')" @back="go('clauses', { clause: linked })" />
        </TabsContent>
      </Tabs>
      <ResourceViewer v-if="!team" v-model="target" spec-layout :refresh-key="reader.version"
        :spec-id="reader.specId" :source-path="reader.sourcePath || 'spec.md'" />
    </template>
  </div>
</template>

<style scoped>
.reader { min-width:0; container:reader / inline-size }
.source-line { display:flex; min-width:0; align-items:center; gap:10px; font-size:12px; margin:7px 0 12px; color:var(--workbench-muted) }
.source-line > :not(.truncate) { flex-shrink:0 }
.reader :deep(.reader-panel) { background:var(--workbench-surface); border:1px solid var(--workbench-border); border-radius:12px; min-width:0; overflow-wrap:anywhere }
.source-notes { display:flex; gap:12px; align-items:center; justify-content:space-between; padding:8px 12px; margin-bottom:10px; border:1px solid var(--workbench-border); border-radius:8px; color:var(--workbench-muted); font-size:12px; overflow-wrap:anywhere }
.reader :deep(button:active) { transform:none; translate:none; scale:none }
.reader :deep([data-slot="tabs-content"]) { min-width:0 }
@container reader (max-width:440px) { .source-line { flex-wrap:wrap; gap:4px } }
</style>
