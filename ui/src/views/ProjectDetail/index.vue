<script setup lang="ts">
import { homeManagementLink, useWorkbenchHomes } from '@/hooks/useWorkbenchHomes'
import { dshReadOnlyView } from '@/services/workbench'
import SpecSyncStatus from '@/components/SpecSyncStatus.vue'
import { computed, nextTick, shallowRef, useTemplateRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import EngineeringPanel from '@/components/EngineeringPanel.vue'
import ExternalLinks from '@/components/ExternalLinks.vue'
import LoadingSkeleton from '@/components/LoadingSkeleton.vue'
import WorkbenchBreadcrumb from '@/components/WorkbenchBreadcrumb.vue'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Empty, EmptyContent, EmptyTitle } from '@/components/ui/empty'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { provideProjectDetailWorkbench } from '@/hooks/useProjectDetailWorkbench'
import { useDshPageActions } from '@/hooks/useDshPageActions'
import { ProjectForm } from '@/features/project-management'
import ProjectSpecs from './components/ProjectSpecs.vue'
import ProjectVerifiersPanel from './components/ProjectVerifiersPanel.vue'

const route = useRoute()
const router = useRouter()
const projectId = computed(() =>
  typeof route.params.projectId === 'string' ? route.params.projectId : undefined
)
const heading = useTemplateRef<InstanceType<typeof WorkbenchBreadcrumb>>('project-heading')
const specPanel = useTemplateRef<InstanceType<typeof ProjectSpecs>>('project-specs')
const {
  project, directoryKnown, registeredCount, loading, error, refresh, reloadProject, refreshing, refreshError, snapshot
} = provideProjectDetailWorkbench(() => projectId.value, () => specPanel.value?.reloadFailed())
const desktopTerminalUrl = (window as Window & { __YSS_DESKTOP_TERMINAL_URL__?: string }).__YSS_DESKTOP_TERMINAL_URL__
const terminalAvailable = computed(() =>
  project.value?.record.active === true && (!directoryKnown.value || project.value.available)
)

function openTerminal() {
  if (!desktopTerminalUrl || !project.value || !terminalAvailable.value) return
  const url = new URL(desktopTerminalUrl)
  url.searchParams.set('projectId', project.value.record.id)
  window.location.assign(url.href)
}

const { homes, loading: homesLoading } = useWorkbenchHomes()
const homeTarget = computed(() => {
  const record = project.value?.record
  const related = homes.value?.filter(home => record && (home.root === record.rootPath ||
    home.projectIds?.includes(record.id) || home.bindings?.some(binding => binding.projectId === record.id))) ?? []
  const target = homeManagementLink(related.length === 1 ? related[0]?.id : undefined)
  return { ...target, query: { ...target.query, projectReturn: route.fullPath } }
})
const edit = shallowRef(false)
const canEdit = computed(() => !dshReadOnlyView.value && !!project.value &&
  (!project.value.record.disposition || project.value.record.disposition === 'registered'))
function editProject() { edit.value = true }
const sections = [
  { value: 'specs', label: 'Spec 与文件' },
  { value: 'maintenance', label: '工程维护' },
  { value: 'verifiers', label: '受控验证器' },
  { value: 'external', label: '研发关联' }
] as const
type Section = typeof sections[number]['value']
const section = computed(() =>
  sections.find((item) => item.value === route.query.section)?.value ?? 'specs'
)
const visited = shallowRef(new Set<Section>())
watch([projectId, section], ([id, value], [previousId]) => {
  if (id !== previousId) {
    edit.value = false
    visited.value = new Set([value])
  } else if (!visited.value.has(value)) {
    visited.value = new Set([...visited.value, value])
  }
}, { immediate: true })

function selectSection(value: string | number) {
  if (typeof value === 'string' && value !== section.value)
    void router.push({ query: { ...route.query, section: value } })
}

async function retryProject(event: MouseEvent) {
  const id = projectId.value
  const focused = document.activeElement === event.currentTarget
  if (await reloadProject() && focused && projectId.value === id) {
    await nextTick()
    if (document.activeElement === document.body) heading.value?.focus({ preventScroll: true })
  }
}
const pageActionsInToolbar = useDshPageActions(() => {
  if (!project.value || project.value.record.id !== projectId.value) return []
  return [
    { id: 'manage-home', label: '管理 Home', disabled: dshReadOnlyView.value || homesLoading.value, focusContent: true, run: () => router.push(homeTarget.value) },
    ...(desktopTerminalUrl && terminalAvailable.value
      ? [{ id: 'open-terminal', label: '打开终端', run: openTerminal }] : []),
    ...(canEdit.value ? [{ id: 'edit-project', label: '编辑项目', primary: true, focusContent: true, run: editProject }] : [])
  ]
})
</script>

<template>
  <template v-if="project">
    <div class="page-heading">
      <div>
        <WorkbenchBreadcrumb
          ref="project-heading"
          :title="project.record.name"
        />
        <p class="path-text">{{ project.record.rootPath }}</p>
      </div>
      <div v-if="!pageActionsInToolbar" class="flex max-w-full shrink-0 flex-wrap gap-2">
        <Button
          v-if="desktopTerminalUrl"
          type="button"
          variant="outline"
          :disabled="!terminalAvailable"
          @click="openTerminal"
        >
          打开终端
        </Button>
        <Button v-if="!dshReadOnlyView && homesLoading" variant="outline" disabled>管理 Home</Button>
        <Button v-else-if="!dshReadOnlyView" as-child variant="outline"><RouterLink :to="homeTarget">管理 Home</RouterLink></Button>
        <Button v-if="canEdit" variant="outline" @click="editProject">编辑项目</Button>
      </div>
    </div>
    <SpecSyncStatus />
    <Alert v-if="project.record.disposition === 'archived' || project.record.disposition === 'removed'" class="notice warning">
      项目{{ project.record.disposition === 'archived' ? '已归档' : '已移除' }}，可在<RouterLink class="text-link" to="/settings?section=projects">本机设置的工程登记</RouterLink>中恢复。
    </Alert>
    <Alert v-else-if="!project.record.active" class="notice warning">
      项目已停用，记录保留。<template v-if="canEdit">可通过“编辑项目”恢复。</template>
    </Alert>
    <Alert v-else-if="directoryKnown && !project.available" class="notice warning">
      目录不可访问：{{ project.message }}。可重新定位项目根。
    </Alert>
  </template>
  <Alert v-if="error" class="notice error" role="alert" variant="destructive">
    {{ error }}
    <Button type="button" variant="outline" :disabled="loading" @click="retryProject">重试读取工程</Button>
  </Alert>
  <template v-if="project">
    <Alert v-if="refreshError && section !== 'specs'" class="notice error" role="alert" variant="destructive">
      {{ refreshError }}
      <Button type="button" variant="outline" :disabled="refreshing" @click="refresh()">重试刷新</Button>
    </Alert>
    <p v-else-if="refreshing && section !== 'specs'" class="view-note muted" role="status">正在核验工程 Spec。</p>
    <Tabs :key="project.record.id" :model-value="section" :unmount-on-hide="false" activation-mode="manual" class="project-detail-tabs min-w-0 gap-0" @update:model-value="selectSection">
      <TabsList v-scroll-edges.tabs moving-indicator class="detail-navigation segmented-tabs scroll-fade-x" aria-label="工程详情分组">
        <TabsTrigger v-for="item in sections" :key="item.value" :value="item.value">{{ item.label }}</TabsTrigger>
      </TabsList>
      <TabsContent value="specs" class="project-specs-tab min-w-0">
        <ProjectSpecs
          v-if="visited.has('specs')"
          ref="project-specs"
          :project="project"
          :directory-known="directoryKnown"
          :registered-count="registeredCount"
          :active="section === 'specs'"
          :refresh="refresh"
          :refreshing="refreshing"
          :refresh-error="refreshError"
          :reload-project="reloadProject"
        />
      </TabsContent>
      <TabsContent value="maintenance" class="min-w-0">
        <EngineeringPanel v-if="visited.has('maintenance')" :root-path="project.record.rootPath" />
      </TabsContent>
      <TabsContent value="verifiers" class="min-w-0">
        <ProjectVerifiersPanel
          v-if="visited.has('verifiers')"
          :project-id="project.record.id"
          :active="section === 'verifiers'"
        />
      </TabsContent>
      <TabsContent value="external" class="min-w-0">
        <ExternalLinks v-if="visited.has('external')" :project-id="project.record.id" :active="section === 'external'" />
      </TabsContent>
    </Tabs>
    <ProjectForm :key="project.record.id" v-model="edit" :project="project.record" :revision="snapshot?.revision" />
  </template>
  <LoadingSkeleton v-else-if="loading" variant="detail" :rows="4" label="正在读取工程详情" />
  <Empty v-else-if="!error" class="panel">
    <EmptyTitle role="heading" aria-level="2">项目不存在</EmptyTitle>
    <EmptyContent>
      <Button as-child variant="outline"><RouterLink to="/settings?section=projects">查看工程登记</RouterLink></Button>
    </EmptyContent>
  </Empty>
</template>

<style scoped>
.project-detail-tabs {
  display: flex;
  flex-direction: column;
  flex: 1 1 0%;
  min-block-size: 240px;
}
.project-specs-tab[data-state='active'] {
  display: flex;
  flex-direction: column;
  flex: 1 1 0%;
  min-block-size: 0;
}
.detail-navigation {
  display: flex;
  flex: none;
  width: 100%;
  margin-bottom: 12px;
}
@media (forced-colors: active) {
  .detail-navigation :deep([data-slot='tabs-trigger'][aria-selected='true']) {
    border-color: Highlight;
  }
}
</style>
