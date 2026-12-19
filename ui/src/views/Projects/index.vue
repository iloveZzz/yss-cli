<script setup lang="ts">
import { computed, nextTick, shallowRef, useTemplateRef } from 'vue'
import { useRouter } from 'vue-router'
import { Archive, Ellipsis, FolderMinus, RotateCcw, Search, Trash2 } from '@lucide/vue'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import DisclosurePanel from '@/components/DisclosurePanel.vue'
import QueryCollapseToggle from '@/components/QueryCollapseToggle.vue'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import { FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import LoadingIndicator from '@/components/LoadingIndicator.vue'
import LoadingSkeleton from '@/components/LoadingSkeleton.vue'
import ModalDialog from '@/components/ModalDialog.vue'
import ScrollToTopButton from '@/components/ScrollToTopButton.vue'
import SingleSelect from '@/components/SingleSelect.vue'
import WorkbenchBreadcrumb from '@/components/WorkbenchBreadcrumb.vue'
import WorkbenchErrorAlert from '@/components/WorkbenchErrorAlert.vue'
import { useWorkbench } from '@/hooks/useWorkbench'
import { useDshPageActions } from '@/hooks/useDshPageActions'
import { registerWorkbenchRouteReads, useWorkbenchCatalog } from '@/hooks/useWorkbenchReads'
import { projectAppearance } from '@/lib/project-icons'
import { ProjectForm } from '@/features/project-management'
import HomeManager from './components/HomeManager.vue'
import { useProjectDirectoryChecks } from './useProjectDirectoryChecks'
import { useWorkbenchHomes } from '@/hooks/useWorkbenchHomes'
import { errorFeedback, expired, type ErrorFeedback, type ProjectDisposition, type ProjectRecord } from '@/services/workbench'

const { catalog, catalogLoading, catalogError, refreshCatalog } = useWorkbenchCatalog()
const { homeProjectIds, homeLabel, refreshHomes } = useWorkbenchHomes()
const { submit, saving } = useWorkbench()
const router = useRouter()
const ancestors = computed(() => homeLabel.value ? [{ label: homeLabel.value, to: '/projects' }] : [])
const homeManager = useTemplateRef<InstanceType<typeof HomeManager>>('home-manager')
const localHeading = useTemplateRef<HTMLHeadingElement>('local-projects-heading')
const projectListScroll = useTemplateRef<HTMLDivElement>('projectListScroll')
const open = shallowRef(false)
const selected = shallowRef<ProjectRecord>()
const filtersCollapsed = shallowRef(false)
const filterToggle = useTemplateRef<InstanceType<typeof QueryCollapseToggle>>('filter-toggle')
const showInactive = shallowRef(false)
const search = shallowRef('')
const disposition = shallowRef('registered')
const activeFilterCount = computed(() =>
  (search.value.trim() ? 1 : 0) + (showInactive.value ? 1 : 0) + (disposition.value !== 'registered' ? 1 : 0)
)
function resetFilters() {
  search.value = ''
  showInactive.value = false
  disposition.value = 'registered'
  filterToggle.value?.focus()
}
const dispositionOptions = [
  { value: 'registered', label: '当前工程' },
  { value: 'archived', label: '已归档' },
  { value: 'removed', label: '已移除' },
]
const feedback = shallowRef('')
const operationError = shallowRef<ErrorFeedback>()
const deleteOpen = shallowRef(false)
function deletionScope(project: ProjectRecord) {
  const specs = catalog.value?.specs.filter(spec => spec.projectId === project.id) ?? []
  return { project, count: specs.length, key: JSON.stringify([project, specs.map(spec => [spec.id, spec.updatedAt])]) }
}
const deleteTarget = shallowRef<ReturnType<typeof deletionScope>>()
const deleteError = shallowRef<ErrorFeedback>()
const currentTarget = computed(() => catalog.value?.projects.find(p => p.id === deleteTarget.value?.project.id))
const deleteOutdated = computed(() => !currentTarget.value || deletionScope(currentTarget.value).key !== deleteTarget.value?.key)

function reviewDeletion() {
  if (!currentTarget.value) return
  deleteTarget.value = deletionScope(currentTarget.value)
  deleteError.value = undefined
}

type ProjectOperation = ProjectDisposition | 'delete'
let menuAction: { project: ProjectRecord; operation: ProjectOperation; revision: number } | undefined
const specCounts = computed(() => {
  const counts = new Map<string, number>()
  for (const spec of catalog.value?.specs ?? [])
    if (spec.active)
      counts.set(spec.projectId, (counts.get(spec.projectId) ?? 0) + 1)
  return counts
})
const listedProjects = computed(() => catalog.value?.projects.filter((project) =>
  (project.disposition ?? 'registered') === disposition.value &&
  (!homeProjectIds.value || homeProjectIds.value.includes(project.id))
) ?? [])
const projects = computed(() => {
  const needle = search.value.trim().toLocaleLowerCase()
  return listedProjects.value.filter((project) =>
    (disposition.value !== 'registered' || showInactive.value || project.active) &&
    (!needle || `${project.name} ${project.rootPath}`.toLocaleLowerCase().includes(needle))
  )
})
const { directoryCheck, refreshDirectories, checking } = useProjectDirectoryChecks(() => projects.value)
const projectArt = computed(() => projectAppearance(catalog.value?.projects ?? []))
const projectCards = computed(() => projects.value.map((project) => ({
  project,
  directory: directoryCheck(project),
  icon: projectArt.value.iconFor(project.id),
})))
const hasDirectoryErrors = computed(() => projectCards.value.some(({ directory }) => directory?.available === null))

registerWorkbenchRouteReads({
  busy: computed(() => catalogLoading.value || homeManager.value?.refreshing === true),
  readAt: computed(() => catalog.value?.readAt),
  refresh: async () => {
    await Promise.all([homeManager.value?.refresh(), refreshDirectories('all')])
  }
})

function edit(project?: ProjectRecord) {
  if (!catalog.value || expired.value) return
  selected.value = project
  open.value = true
}

function chooseOperation(project: ProjectRecord, operation: ProjectOperation) {
  if (!catalog.value || saving.value) return
  menuAction = { project, operation, revision: catalog.value.revision }
}

function deleteFocusTarget() {
  const id = deleteTarget.value?.project.id
  return (id && document.getElementById(`project-actions-${id}`)) || localHeading.value
}

async function runMenuAction() {
  const action = menuAction
  menuAction = undefined
  await nextTick()
  if (!action || saving.value) return
  const { project, operation, revision } = action
  operationError.value = undefined
  feedback.value = ''
  if (operation === 'delete') {
    deleteError.value = undefined
    deleteTarget.value = deletionScope(project)
    deleteOpen.value = true
    return
  }
  try {
    await submit({ kind: 'setProjectDisposition', projectId: project.id, disposition: operation }, revision, undefined, refreshCatalog)
    const verb = { registered: '已恢复', archived: '已归档', removed: '已移除' }[operation]
    feedback.value = `${verb}「${project.name}」。`
    await nextTick()
    if (document.activeElement === document.body) localHeading.value?.focus({ preventScroll: true })
  } catch (cause) {
    operationError.value = errorFeedback(cause)
  }
}

async function confirmDelete() {
  const target = deleteTarget.value
  if (!target || !catalog.value || saving.value || deleteOutdated.value) return
  try {
    const result = await submit({ kind: 'deleteProject', projectId: target.project.id }, catalog.value.revision, undefined, refreshCatalog)
    deleteOpen.value = false
    feedback.value = result.deletionPending
      ? `「${target.project.name}」已移至“已移除”。作业结束或完成恢复核对后将自动删除。`
      : `已删除「${target.project.name}」的登记和工作台历史，本机文件已保留。`
    void homeManager.value?.refresh()
    void refreshHomes()
  } catch (cause) {
    deleteError.value = errorFeedback(cause)
  }
}

async function retryRead(event: MouseEvent, action: () => Promise<unknown>) {
  const keepFocus = document.activeElement === event.currentTarget
  await action()
  await nextTick()
  if (keepFocus && document.activeElement === document.body)
    localHeading.value?.focus({ preventScroll: true })
}
const pageActionsInToolbar = useDshPageActions(() => [
  { id: 'init-project', label: '初始化工程', focusContent: true, run: () => router.push('/settings?operation=init') },
  { id: 'register-project', label: '登记本机工程', primary: true, focusContent: true, disabled: !catalog.value, run: () => edit() }
])
</script>
<template>
  <template v-if="!expired">
    <div class="page-heading">
      <WorkbenchBreadcrumb title="产品工程" :ancestors="ancestors" />
      <div v-if="!pageActionsInToolbar" class="inline-actions">
        <Button as-child variant="outline"><RouterLink to="/settings?operation=init">初始化工程</RouterLink></Button>
        <Button :disabled="!catalog" @click="edit()">登记本机工程</Button>
      </div>
    </div>
    <HomeManager ref="home-manager" />
    <section class="local-projects" aria-labelledby="local-projects-heading">
      <div class="section-heading project-list-heading">
        <h2 id="local-projects-heading" ref="local-projects-heading" tabindex="-1">本机工程</h2>
        <div v-if="catalog" class="project-list-status">
          <LoadingIndicator :active="catalogLoading" label="正在刷新本机工程" />
          <span class="muted">
            {{ projects.length !== listedProjects.length ? `已筛出 ${projects.length} / ${listedProjects.length} 项` : `${projects.length} 项` }}
          </span>
          <Button v-if="search || showInactive || disposition !== 'registered'" type="button" variant="ghost" size="xs" @click="resetFilters">
            重置筛选
          </Button>
          <QueryCollapseToggle ref="filter-toggle" v-model:collapsed="filtersCollapsed" aria-controls="project-filters"
            :count="activeFilterCount" />
        </div>
      </div>
      <Alert v-if="catalogError" class="notice warning" role="status">
        <AlertTitle>{{ catalog ? '显示上次读取的工程列表' : '未能读取工程列表' }}</AlertTitle>
        <AlertDescription>{{ catalogError }}</AlertDescription>
        <Button type="button" variant="outline" class="justify-self-start" :disabled="catalogLoading" @click="retryRead($event, refreshCatalog)">重试读取</Button>
      </Alert>
      <WorkbenchErrorAlert v-if="operationError" :feedback="operationError" />
      <p v-if="feedback" class="view-note muted" role="status">{{ feedback }}</p>
      <DisclosurePanel v-if="catalog" id="project-filters" :collapsed="filtersCollapsed">
        <div class="project-toolbar">
          <div role="search" aria-label="搜索工程" class="project-search">
            <FieldLabel for="project-search" class="sr-only">查找工程</FieldLabel>
            <Search :size="16" class="project-search-icon" aria-hidden="true" />
            <Input
              id="project-search"
              v-model="search"
              name="projectSearch"
              type="search"
              placeholder="搜索工程名或本机路径"
            />
          </div>
          <div class="project-filters">
            <SingleSelect v-model="disposition" :options="dispositionOptions" aria-label="按工程状态筛选" />
            <FieldLabel v-if="disposition === 'registered'" class="check-label has-data-[state=checked]:bg-transparent has-data-[state=checked]:border-transparent" for="include-inactive-projects">
              <Checkbox id="include-inactive-projects" v-model="showInactive" name="showInactive" />
              显示停用工程
            </FieldLabel>
            <Button v-if="hasDirectoryErrors" type="button" variant="ghost" :disabled="checking" @click="retryRead($event, () => refreshDirectories('failed'))">
              重试目录核验
            </Button>
          </div>
        </div>
      </DisclosurePanel>
      <div ref="projectListScroll" v-scroll-edges class="project-list-scroll workbench-scroll scroll-fade-y">
        <LoadingSkeleton v-if="!catalog && !catalogError" variant="cards" :rows="4" class="project-list-skeleton" label="正在读取工程列表" />
        <ul
          v-else-if="projectCards.length"
          class="project-list-grid"
          role="list"
          aria-labelledby="local-projects-heading"
          :aria-busy="catalogLoading"
        >
        <li v-for="{ project, directory, icon } in projectCards" :key="project.id" class="project-list-item">
          <article class="local-project-card" data-glass-surface :data-inactive="!project.active">
            <header class="project-card-header">
              <span class="project-card-icon" :style="{ '--project-icon-tone': icon.tone }">
                <img :src="icon.src" alt="" width="46" height="46" loading="lazy" decoding="async" draggable="false" />
              </span>
              <div class="project-card-identity">
                <h3 :title="project.name">
                  <span v-if="project.disposition === 'removed'" class="project-name">{{ project.name }}</span>
                  <RouterLink v-else :to="`/projects/${project.id}`" class="project-name">{{ project.name }}</RouterLink>
                </h3>
                <Badge v-if="project.deletionPending" variant="secondary">等待作业收尾</Badge>
                <Badge v-else-if="project.disposition === 'archived'" variant="secondary">已归档</Badge>
                <Badge v-else-if="project.disposition === 'removed'" variant="secondary">已移除</Badge>
                <Badge v-else-if="!project.active" variant="secondary">已停用</Badge>
                <Badge v-else-if="directory?.available" variant="outline">可访问</Badge>
                <Badge v-else-if="directory?.available === false" variant="outline" class="warning-text">目录不可访问</Badge>
                <Badge v-else-if="directory" variant="outline">未核验</Badge>
                <Badge v-else variant="outline">待核验</Badge>
              </div>
            </header>
            <div>
              <p class="path-text project-card-path" :title="project.rootPath">{{ project.rootPath }}</p>
              <p v-if="directory?.message" class="project-card-note warning-text">{{ directory.message }}</p>
            </div>
            <footer class="project-card-footer">
              <span class="muted project-spec-count">{{ specCounts.get(project.id) ?? 0 }} 个关联 Spec</span>
              <div class="project-card-actions">
                <Button v-if="disposition === 'registered'" type="button" variant="outline" size="sm" :aria-label="`编辑 ${project.name}`" :disabled="saving" @click="edit(project)">编辑</Button>
                <DropdownMenu>
                  <DropdownMenuTrigger as-child>
                    <Button :id="`project-actions-${project.id}`" type="button" variant="outline" size="icon-sm" :aria-label="`${project.name} 的更多操作`" :disabled="saving">
                      <Ellipsis :size="16" aria-hidden="true" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" @close-auto-focus="runMenuAction">
                    <DropdownMenuItem v-if="disposition === 'registered'" @select="chooseOperation(project, 'archived')">
                      <Archive aria-hidden="true" />归档工程
                    </DropdownMenuItem>
                    <DropdownMenuItem v-else @select="chooseOperation(project, 'registered')">
                      <RotateCcw aria-hidden="true" />{{ project.deletionPending ? '取消删除并恢复工程' : '恢复工程' }}
                    </DropdownMenuItem>
                    <DropdownMenuItem v-if="disposition !== 'removed'" @select="chooseOperation(project, 'removed')">
                      <FolderMinus aria-hidden="true" />移除登记
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem variant="destructive" @select="chooseOperation(project, 'delete')">
                      <Trash2 aria-hidden="true" />永久删除…
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </footer>
          </article>
        </li>
      </ul>
      <Empty v-else-if="catalog" class="panel" data-workbench-reveal>
        <EmptyHeader>
          <EmptyTitle role="heading" aria-level="2" v-if="search.trim()">没有匹配的工程</EmptyTitle>
          <EmptyTitle role="heading" aria-level="2" v-else-if="disposition !== 'registered'">暂无{{ disposition === 'archived' ? '已归档' : '已移除' }}工程</EmptyTitle>
          <EmptyTitle role="heading" aria-level="2" v-else-if="listedProjects.length">当前没有启用工程</EmptyTitle>
          <EmptyTitle role="heading" aria-level="2" v-else>登记第一个本机工程</EmptyTitle>
          <EmptyDescription v-if="search.trim()" class="break-all">当前搜索词为“{{ search.trim() }}”。</EmptyDescription>
          <EmptyDescription v-else-if="disposition === 'registered' && listedProjects.length">已停用工程的个人记录仍保留。</EmptyDescription>
          <EmptyDescription v-else-if="disposition === 'registered'">选择工程目录后，可关联 Spec、维护技能或参与 Pi Agent 运行。</EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button v-if="search.trim()" type="button" variant="outline" @click="search = ''; filterToggle?.focus()">清除搜索</Button>
          <Button v-else-if="disposition !== 'registered'" type="button" variant="outline" @click="disposition = 'registered'; filterToggle?.focus()">查看当前工程</Button>
          <Button v-else-if="listedProjects.length" type="button" variant="outline" @click="showInactive = true; filterToggle?.focus()">显示停用工程</Button>
          <Button v-else type="button" @click="edit()">登记本机工程</Button>
        </EmptyContent>
        </Empty>
      </div>
      <ScrollToTopButton :target="projectListScroll" label="回到工程列表顶部" />
    </section>
    <ProjectForm v-model="open" :project="selected" :revision="catalog?.revision" :refresh-after="refreshCatalog" />
    <ModalDialog v-model="deleteOpen" title="永久删除工程" :busy="saving" :focus-fallback="deleteFocusTarget">
      <div v-if="deleteTarget" class="form-stack">
        <p>永久删除「{{ deleteTarget.project.name }}」的工作台登记？</p>
        <p class="path-text break-all">{{ deleteTarget.project.rootPath }}</p>
        <p>将一并删除{{ deleteTarget.count ? `${deleteTarget.count} 个关联 Spec、` : '' }}相关任务、专属会话和作业历史。</p>
        <p class="muted">保留本机目录和文件、CLI 会话、独立登记的子工程及共享对话。</p>
        <p class="muted">若有未结束或待核对的专属作业，先移出当前列表，作业收尾后自动删除。</p>
        <WorkbenchErrorAlert v-if="deleteError" :feedback="deleteError" />
        <p v-if="deleteOutdated" class="warning-text" role="status">
          {{ currentTarget ? '工程或关联 Spec 已更新，请重新核对。' : '该工程已不在列表中。' }}
        </p>
        <div class="form-actions">
          <Button type="button" variant="outline" :disabled="saving" autofocus @click="deleteOpen = false">取消</Button>
          <Button v-if="deleteOutdated && currentTarget" type="button" variant="outline" :disabled="saving" @click="reviewDeletion">重新核对</Button>
          <Button v-else-if="!deleteOutdated" type="button" variant="destructive" :disabled="saving" @click="confirmDelete">
            <LoadingIndicator :active="saving" />
            {{ saving ? '正在删除…' : '永久删除' }}
          </Button>
        </div>
      </div>
    </ModalDialog>
  </template>
</template>
<style scoped>
.local-projects {
  --project-grid-gap: 14px;
  position: relative;
  display: flex;
  flex-direction: column;
  flex: 1 1 0%;
  min-block-size: min-content;
}
.project-list-scroll {
  flex: 1 1 0%;
  contain: size;
  min-block-size: 180px;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 2px;
}
.project-list-heading {
  flex-wrap: wrap;
  gap: 6px 12px;
  margin-block-end: 10px;
}
.project-list-status, .project-filters {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.project-list-status {
  font-size: 12px;
}
.project-toolbar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 16px;
  margin-block-end: 12px;
}
.project-search {
  position: relative;
  min-inline-size: 0;
  flex: 1 1 18rem;
}
.project-search [data-slot='input'] {
  min-block-size: var(--workbench-field-height);
  block-size: var(--workbench-field-height);
  font-size: var(--workbench-field-font);
  padding-inline-start: 36px;
  background: var(--workbench-glass-card);
}
.project-search-icon {
  position: absolute;
  inset-block: 0;
  inset-inline-start: 12px;
  margin-block: auto;
  color: var(--brand-color-text-secondary);
  pointer-events: none;
}
@media (min-width: 720px) and (pointer: fine) {
  .project-search [data-slot='input'] { padding-inline-start: 28px; }
  .project-search-icon { inset-inline-start: 8px; width: 14px; height: 14px; }
}
.project-list-grid, .project-list-skeleton :deep(.skeleton-layout) {
  /* Keep a narrow minimum and reserve the empty columns when the list is filtered. */
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, max(248px, calc((100% - 3 * var(--project-grid-gap)) / 4))), 1fr));
  gap: var(--project-grid-gap);
}
.project-list-grid {
  margin: 0;
  padding: 0;
  list-style: none;
}
.project-list-item {
  display: flex;
  min-inline-size: 0;
}
.local-project-card {
  display: grid;
  grid-template-rows: auto 1fr auto;
  gap: 11px;
  inline-size: 100%;
  min-inline-size: 0;
  padding: 14px;
  background: var(--workbench-glass-card);
  background-image: linear-gradient(153deg, #fff, transparent 56%, rgb(228 232 240 / 48%));
  border: 1px solid var(--workbench-glass-edge);
  border-radius: var(--brand-border-radius-lg);
  box-shadow: var(--workbench-glass-rim), 0 2px 4px -3px rgb(47 56 75 / 22%), 0 10px 20px -14px rgb(50 60 82 / 27%);
}
.local-project-card:focus-within {
  border-color: var(--yss-colors-border-control);
  box-shadow: var(--workbench-glass-card-raised);
}
.project-list-skeleton :deep(.skeleton-card) {
  min-block-size: 168px;
}
.project-card-header, .project-card-footer {
  display: flex;
  align-items: center;
  gap: 10px;
}
.project-card-icon {
  display: grid;
  place-items: center;
  flex: none;
  inline-size: 54px;
  block-size: 54px;
  border: 1px solid var(--workbench-glass-edge);
  border-radius: 14px;
  background: var(--brand-color-fill-secondary);
  background-image: linear-gradient(145deg, rgb(255 255 255 / 86%), color-mix(in srgb, var(--project-icon-tone) 28%, #eff0f4));
  box-shadow: inset 1px 2px 5px rgb(59 73 96 / 10%), inset 0 -1px 0 rgb(255 255 255 / 96%);
}
.project-card-icon img { object-fit: contain; }
.local-project-card[data-inactive='true'] .project-card-icon img { opacity: .62; }
.project-card-identity {
  display: grid;
  justify-items: start;
  gap: 4px;
  min-inline-size: 0;
}
.project-card-identity h3 {
  min-inline-size: 0;
  max-inline-size: 100%;
  font-size: 15px;
  font-weight: 650;
  line-height: 1.3;
}
.project-name {
  color: var(--brand-color-text);
}
.project-name:hover, .project-name:focus-visible {
  color: var(--yss-color-primary-control);
  text-decoration: underline;
  text-underline-offset: .16em;
}
.project-name:focus-visible {
  outline: 2px solid var(--yss-color-primary-control);
  outline-offset: 2px;
  border-radius: 2px;
}
.project-name, .project-card-path {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  overflow: clip;
  overflow-wrap: anywhere;
}
.project-card-note {
  margin-block-start: 4px;
  font-size: 12px;
  overflow-wrap: anywhere;
}
.project-card-footer {
  justify-content: space-between;
  flex-wrap: wrap;
  padding-block-start: 8px;
  border-block-start: 1px solid var(--workbench-glass-edge);
}
.project-card-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-inline-start: auto;
}
.project-spec-count {
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
@media (prefers-reduced-motion: no-preference) {
  .local-project-card { transition: border-color var(--workbench-motion-feedback) ease-out; }
}
@media (hover: hover) {
  .local-project-card:hover { border-color: var(--yss-colors-border-control); }
}
@media (prefers-reduced-transparency: reduce), (prefers-contrast: more), (forced-colors: active) {
  .local-project-card,
  .local-project-card:is(:hover, :focus-within),
  .project-card-icon {
    background-image: none;
    box-shadow: none;
    border-color: var(--yss-colors-border-control);
  }
}
@media (width < 720px) {
  .project-search [data-slot='input'] { font-size: 16px; }
  .project-filters :is(.check-label, [data-slot='button']),
  .project-card-footer [data-slot='button'] { min-block-size: var(--yss-control-min-height); }
  .project-card-actions [data-slot='dropdown-menu-trigger'] {
    min-inline-size: var(--yss-control-min-height);
    min-block-size: var(--yss-control-min-height);
  }
}
</style>
