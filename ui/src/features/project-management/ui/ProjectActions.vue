<script setup lang="ts">
import { computed, nextTick, shallowRef, useTemplateRef } from 'vue'
import { useRouter } from 'vue-router'
import { Archive, FolderMinus, RotateCcw, Trash2 } from '@lucide/vue'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { useWorkbench } from '@/hooks/useWorkbench'
import { useWorkbenchCatalog } from '@/hooks/useWorkbenchReads'
import { useWorkbenchHomes } from '@/hooks/useWorkbenchHomes'
import { isDesktopElectron, listDesktopProjectApps, openDesktopProjectDirectory } from '@/services/desktop-window'
import { dshReadOnlyView, errorFeedback, expired, type ProjectDisposition, type ProjectRecord } from '@/services/workbench'
import { associateSpecLocation } from '@/router/project-navigation'
import ProjectForm from './ProjectForm.vue'

const props = defineProps<{ project: ProjectRecord; administration?: boolean; notify: (message: string, failed: boolean) => void }>()
const emit = defineEmits<{
  removePermanently: [project: ProjectRecord]
}>()
const router = useRouter()
const { catalog, refreshCatalog } = useWorkbenchCatalog()
const { refreshHomes } = useWorkbenchHomes()
const { saving, submit } = useWorkbench()
const trigger = useTemplateRef<InstanceType<typeof DropdownMenuTrigger>>('trigger')
const menu = shallowRef(false)
const editing = shallowRef(false)
const registered = computed(() => !props.project.disposition || props.project.disposition === 'registered')
const writable = computed(() => !!catalog.value && !expired.value && !saving.value && !dshReadOnlyView.value)
let pending: (() => void) | undefined

function defer(action: () => void) {
  pending = action
}
async function afterClose() {
  const action = pending
  pending = undefined
  if (!action) return
  await nextTick()
  // The dialog records its invoker before Reka's delayed focus restoration.
  const element = trigger.value?.$el
  if (element instanceof HTMLElement) element.focus({ preventScroll: true })
  action()
}

async function openDirectory() {
  const path = props.project.rootPath
  try {
    if (!isDesktopElectron) {
      await navigator.clipboard.writeText(path)
      props.notify('已复制工程路径', false)
      return
    }
    const manager = (await listDesktopProjectApps()).find(app => app.kind === 'file-manager')
    if (!manager) throw new Error('找不到文件管理器')
    const result = await openDesktopProjectDirectory(manager.id, path)
    if (!result.ok) throw new Error(result.error || '无法打开工程目录')
  } catch (cause) {
    props.notify(errorFeedback(cause).message, true)
  }
}

function change(disposition: ProjectDisposition) {
  const origin = router.currentRoute.value
  const revision = catalog.value?.revision
  const { id, name } = props.project
  defer(async () => {
    if (!writable.value || revision === undefined) return
    try {
      await submit({ kind: 'setProjectDisposition', projectId: id, disposition }, revision, undefined, refreshCatalog)
      void refreshHomes()
      const verb = { registered: '已恢复', archived: '已归档', removed: '已移除' }[disposition]
      props.notify(`${verb}「${name}」。`, false)
      // Never widen an explicit Spec, issue or merge request filter to every project.
      if (disposition !== 'registered' && origin.path === '/workbench' &&
          router.currentRoute.value === origin && origin.query.project === id)
        await router.replace({ path: origin.path, query: { ...origin.query, project: undefined } })
    } catch (cause) {
      props.notify(errorFeedback(cause).message, true)
    }
  })
}
</script>

<template>
  <DropdownMenu v-model:open="menu">
    <slot name="shortcut" :show="() => menu = true" />
    <DropdownMenuTrigger ref="trigger" as-child><slot /></DropdownMenuTrigger>
    <DropdownMenuContent :side="administration ? 'bottom' : 'right'" :align="administration ? 'end' : 'start'" @close-auto-focus="afterClose">
      <DropdownMenuItem v-if="!dshReadOnlyView" @select="openDirectory">{{ isDesktopElectron ? '打开工程目录' : '复制工程路径' }}</DropdownMenuItem>
      <DropdownMenuItem v-if="registered && !dshReadOnlyView" :disabled="!writable" @select="defer(() => editing = true)">编辑工程</DropdownMenuItem>
      <DropdownMenuItem v-if="project.disposition !== 'removed'" as-child>
        <RouterLink :to="'/projects/' + encodeURIComponent(project.id)">工程设置</RouterLink>
      </DropdownMenuItem>
      <DropdownMenuItem v-if="project.active && !dshReadOnlyView" as-child>
        <RouterLink :to="associateSpecLocation(project.id)">关联更多 Spec</RouterLink>
      </DropdownMenuItem>
      <template v-if="!dshReadOnlyView">
        <DropdownMenuSeparator />
        <DropdownMenuItem v-if="registered" :disabled="!writable" @select="change('archived')"><Archive />归档工程</DropdownMenuItem>
        <DropdownMenuItem v-if="!registered || !project.active" :disabled="!writable" @select="change('registered')">
          <RotateCcw />{{ project.deletionPending ? '取消删除并恢复工程' : '恢复工程' }}
        </DropdownMenuItem>
        <DropdownMenuItem v-if="project.disposition !== 'removed'" :disabled="!writable || project.deletionPending" @select="change('removed')">
          <FolderMinus />移除登记
        </DropdownMenuItem>
        <DropdownMenuItem v-if="administration && !project.deletionPending" :disabled="!writable" variant="destructive" @select="defer(() => emit('removePermanently', project))">
          <Trash2 />永久删除…
        </DropdownMenuItem>
      </template>
    </DropdownMenuContent>
  </DropdownMenu>
  <ProjectForm v-if="registered && !dshReadOnlyView" v-model="editing" :project="project" :revision="catalog?.revision" :refresh-after="refreshCatalog" />
</template>
