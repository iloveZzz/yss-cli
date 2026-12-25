<script setup lang="ts">
import { computed, nextTick, shallowRef, useTemplateRef } from 'vue'
import { Ellipsis } from '@lucide/vue'
import { Alert } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import LoadingIndicator from '@/components/LoadingIndicator.vue'
import ModalDialog from '@/components/ModalDialog.vue'
import SingleSelect from '@/components/SingleSelect.vue'
import WorkbenchErrorAlert from '@/components/WorkbenchErrorAlert.vue'
import { ProjectActions } from '@/features/project-management'
import { useWorkbench } from '@/hooks/useWorkbench'
import { useWorkbenchCatalog } from '@/hooks/useWorkbenchReads'
import { useWorkbenchHomes } from '@/hooks/useWorkbenchHomes'
import { useProjectDirectoryChecks } from '../hooks/useProjectDirectoryChecks'
import { dshReadOnlyView, errorFeedback, expired, type ErrorFeedback, type ProjectRecord } from '@/services/workbench'

const { catalog, catalogLoading, catalogError, refreshCatalog } = useWorkbenchCatalog()
const { refreshHomes } = useWorkbenchHomes()
const { submit, saving } = useWorkbench()
const localHeading = useTemplateRef<HTMLHeadingElement>('local-projects-heading')
const search = shallowRef('')
const status = shallowRef('inactive')
const options = [
  { value: 'inactive', label: '全部未启用' },
  { value: 'disabled', label: '已停用' },
  { value: 'archived', label: '已归档' },
  { value: 'removed', label: '已移除' },
  { value: 'active', label: '已启用' },
]
function state(project: ProjectRecord) {
  if (project.disposition && project.disposition !== 'registered') return project.disposition
  return project.active ? 'active' : 'disabled'
}
const projects = computed(() => {
  const needle = search.value.trim().toLocaleLowerCase()
  return catalog.value?.projects.filter(project =>
    (status.value === 'inactive' ? !project.active : state(project) === status.value) &&
    (!needle || `${project.name} ${project.rootPath}`.toLocaleLowerCase().includes(needle))
  ) ?? []
})
const duplicateNames = computed(() => {
  const seen = new Set<string>()
  const duplicates = new Set<string>()
  for (const project of projects.value) {
    if (seen.has(project.name)) duplicates.add(project.name)
    seen.add(project.name)
  }
  return duplicates
})
const { directoryCheck, refreshDirectories, checking } = useProjectDirectoryChecks(() => dshReadOnlyView.value ? [] : projects.value)
defineExpose({
  refreshing: computed(() => catalogLoading.value || checking.value || saving.value),
  refresh: async () => {
    await refreshCatalog()
    await refreshDirectories('all')
  }
})
const feedback = shallowRef('')
const failed = shallowRef(false)
async function notify(message: string, error: boolean) {
  failed.value = error
  feedback.value = message
  await nextTick()
  if (document.activeElement === document.body) localHeading.value?.focus({ preventScroll: true })
}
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

function deleteFocusTarget() {
  const id = deleteTarget.value?.project.id
  return (id && document.getElementById(`registration-${id}`)?.querySelector<HTMLElement>('[aria-haspopup="menu"]')) || localHeading.value
}

function review(project: ProjectRecord) {
  if (saving.value || dshReadOnlyView.value || expired.value) return
  deleteError.value = undefined
  deleteTarget.value = deletionScope(project)
  deleteOpen.value = true
}

async function confirmDelete() {
  const target = deleteTarget.value
  if (dshReadOnlyView.value || expired.value || !target || !catalog.value || saving.value || deleteOutdated.value) return
  try {
    const result = await submit({ kind: 'deleteProject', projectId: target.project.id }, catalog.value.revision, undefined, refreshCatalog)
    deleteOpen.value = false
    failed.value = false
    feedback.value = result.deletionPending
      ? `「${target.project.name}」已移至“已移除”。作业结束或完成恢复核对后将自动删除。`
      : `已删除「${target.project.name}」的登记和工作台历史，本机文件已保留。`
    void refreshHomes()
  } catch (cause) {
    deleteError.value = errorFeedback(cause)
  }
}
</script>

<template>
  <Card v-if="!expired" class="gap-3 p-4" aria-labelledby="local-projects-heading">
    <div class="flex flex-wrap items-center gap-3">
      <h2 id="local-projects-heading" ref="local-projects-heading" tabindex="-1">工程登记</h2>
      <LoadingIndicator :active="catalogLoading" />
      <Input v-model="search" type="search" class="min-w-36 flex-1" aria-label="搜索工程名或本机路径" placeholder="搜索工程名或本机路径" />
      <SingleSelect v-model="status" :options="options" aria-label="工程状态" />
    </div>
    <Alert v-if="catalogError" role="alert" variant="destructive">
      {{ catalogError }}
      <Button variant="outline" :disabled="catalogLoading" @click="refreshCatalog()">重新读取</Button>
    </Alert>
    <Alert v-if="feedback" :role="failed ? 'alert' : 'status'" :variant="failed ? 'destructive' : 'default'">{{ feedback }}</Alert>
    <ul v-if="projects.length" class="divide-y">
      <li v-for="project in projects" :id="'registration-' + project.id" :key="project.id" class="flex items-center gap-3 py-3">
        <div class="min-w-0 flex-1">
          <span v-if="project.disposition === 'removed'" class="font-medium break-all">{{ project.name }}</span>
          <RouterLink v-else class="text-link break-all" :to="'/projects/' + encodeURIComponent(project.id)">{{ project.name }}</RouterLink>
          <p class="path-text break-all">{{ project.rootPath }}</p>
          <p v-if="directoryCheck(project)?.message" class="warning-text">{{ directoryCheck(project)?.message }}</p>
        </div>
        <Badge variant="outline">{{ project.deletionPending ? '等待作业收尾' : options.find(o => o.value === state(project))?.label }}</Badge>
        <ProjectActions v-if="!dshReadOnlyView || project.disposition !== 'removed'" :project="project" administration :notify="notify" @remove-permanently="review">
          <Button type="button" variant="outline" size="icon-sm"
            :aria-label="(duplicateNames.has(project.name) ? project.name + ' · ' + project.rootPath : project.name) + ' 的更多操作'">
            <Ellipsis :size="16" aria-hidden="true" />
          </Button>
        </ProjectActions>
      </li>
    </ul>
    <p v-else-if="catalog" class="muted">{{ search.trim() ? '没有匹配的工程' : '当前状态下没有工程' }}</p>
    <p class="muted">归档和移除登记会保留历史，可在更多操作中恢复。<RouterLink class="text-link" to="/workbench">前往工作台</RouterLink></p>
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
  </Card>
</template>
