<script setup lang="ts">
import LoadingIndicator from '@/components/LoadingIndicator.vue'
import WorkbenchErrorAlert from '@/components/WorkbenchErrorAlert.vue'
import { FolderOpen } from '@lucide/vue'
import { computed, nextTick, onBeforeUnmount, reactive, shallowRef, useId, watch } from 'vue'
import { useRouter } from 'vue-router'
import ModalDialog from '@/components/ModalDialog.vue'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Checkbox } from '@/components/ui/checkbox'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { useWorkbench } from '@/hooks/useWorkbench'
import { chooseDesktopProjectDirectory } from '@/services/desktop-window'
import { ApiError, dshWorkbenchView, errorFeedback, type ErrorFeedback, type ProjectRecord } from '@/services/workbench'
const props = defineProps<{
  afterRegistration?: (projectId:string) => void
  project?: ProjectRecord
  revision: number | undefined
  refreshAfter?: (minimumRevision?: number) => Promise<unknown>
}>()
const open = defineModel<boolean>({ required: true })
const router = useRouter()
const id = useId()
const { submit, saving } = useWorkbench()
const form = reactive({ name: '', rootPath: '', active: true })
const error = shallowRef<ErrorFeedback>()
const submitting = shallowRef(false)
const canPickDirectory = computed(() => !!chooseDesktopProjectDirectory && !dshWorkbenchView.value)
const picking = shallowRef(false)
const pickerLabel = computed(() => picking.value ? '选择中…' : form.rootPath ? '重新选择' : '选择文件夹')
const busy = computed(() => submitting.value || saving.value || picking.value)
let openVersion = 0
type FieldName = 'name' | 'path'
const invalidField = shallowRef<FieldName>()
let openedRevision: number | undefined
let openedProject: string | undefined
let disposed = false
onBeforeUnmount(() => { disposed = true })

watch(error, (issue) => {
  if (!issue || !open.value) return
  document.getElementById(`${id}-${invalidField.value ?? 'error'}`)?.focus()
}, { flush: 'post' })
function reportField(field: FieldName, feedback: ErrorFeedback) {
  error.value = feedback
  invalidField.value = field
}
function clearField(field: FieldName) {
  if (invalidField.value !== field) return
  error.value = undefined
  invalidField.value = undefined
}
watch(open, (value) => {
  openVersion++
  picking.value = false
  if (value) {
    Object.assign(form, {
      name: props.project?.name ?? '',
      rootPath: props.project?.rootPath ?? '',
      active: props.project?.active ?? true
    })
    openedProject = props.project?.id
    invalidField.value = undefined
    openedRevision = props.revision
    error.value = undefined
  }
})
async function pickDirectory() {
  if (!open.value || busy.value || !canPickDirectory.value || !chooseDesktopProjectDirectory) return
  const version = openVersion
  const current = () => !disposed && open.value && version === openVersion && openedProject === props.project?.id
  picking.value = true
  try {
    const path = await chooseDesktopProjectDirectory()
    if (!current() || !path) return
    form.rootPath = path
    clearField('path')
  } catch {
    if (current()) reportField('path', { message: '无法打开文件夹选择窗口，请重试。' })
  } finally {
    if (version === openVersion) {
      picking.value = false
      await nextTick()
      if (current()) document.getElementById(`${id}-path`)?.focus()
    }
  }
}
async function save() {
  if (!open.value || busy.value) return
  invalidField.value = undefined
  if (openedProject !== props.project?.id) {
    error.value = { message: '工程已切换，请关闭后重新打开表单。' }
    return
  }
  if (openedRevision === undefined) {
    error.value = { message: '请先读取工程列表，再打开此表单。' }
    return
  }
  const name = form.name.trim()
  if (props.project && !name) return reportField('name', { message: '请填写项目名称。' })
  if (name.length > 200) return reportField('name', { message: '项目名称不能超过 200 个字符。' })
  // The service checks the directory on its own host, which may differ from this browser.
  if (!/^(?:[\\/]|[a-z]:[\\/])/i.test(form.rootPath)) {
    return reportField('path', { message: canPickDirectory.value ? '请选择项目文件夹。' : '请填写本机绝对路径。' })
  }
  if (form.rootPath.length > 4096) return reportField('path', { message: '路径不能超过 4096 个字符。' })
  submitting.value = true
  error.value = undefined
  try {
    const result = await submit(
      props.project
        ? { kind: 'updateProject', projectId: props.project.id, ...form }
        : {
            kind: 'addProject',
            rootPath: form.rootPath,
            ...(form.name.trim() ? { name: form.name } : {})
          },
      openedRevision,
      undefined,
      props.refreshAfter
    )
    if (disposed || !open.value || openedProject !== props.project?.id) return
    open.value = false
    if (!props.project && result.projectId) {
      if (props.afterRegistration) props.afterRegistration(result.projectId)
      else await router.push(`/projects/${result.projectId}`)
    }
  } catch (e) {
    if (disposed || !open.value || openedProject !== props.project?.id) return
    const feedback = errorFeedback(e)
    if (e instanceof ApiError && !e.context.uncertain &&
        (e.context.code === 'UNSAFE_PATH' || e.context.kind === 'NotFound' || e.context.kind === 'PermissionDenied')) {
      reportField('path', feedback)
    } else {
      error.value = feedback
    }
  } finally {
    submitting.value = false
  }
}
</script>
<template>
  <ModalDialog v-model="open" :title="project ? '编辑项目' : '登记本机项目'" :busy="busy">
    <form class="form-stack" @submit.prevent="save">
      <fieldset :disabled="busy" class="form-stack plain-fieldset">
        <legend class="sr-only">项目信息</legend>
        <Field class="gap-1.5">
          <FieldLabel :for="`${id}-name`" class="items-start">项目名称</FieldLabel>
          <Input
            :id="`${id}-name`"
            v-model="form.name"
            :required="!!project"
            :aria-invalid="invalidField === 'name' || undefined"
            :aria-describedby="invalidField === 'name' ? `${id}-error` : undefined"
            @input="clearField('name')"
            :placeholder="project ? '请输入项目名称' : '留空使用目录名称'"
            :autofocus="!canPickDirectory || !!project"
          />
        </Field>
        <Field class="gap-1.5">
          <FieldLabel :for="`${id}-path`" class="items-start">{{ canPickDirectory ? '项目目录' : '本机绝对路径' }}</FieldLabel>
          <div v-if="canPickDirectory" class="flex min-w-0 items-center gap-3">
            <span v-if="form.rootPath" :id="`${id}-selected`" class="min-w-0 flex-1 select-text text-[13px] [overflow-wrap:anywhere]" aria-live="polite">{{ form.rootPath }}</span>
            <Button
              :id="`${id}-path`" type="button" variant="outline" size="lg"
              :class="{ 'w-full': !form.rootPath }"
              :autofocus="!project"
              :aria-label="pickerLabel"
              :aria-invalid="invalidField === 'path' || undefined"
              :aria-describedby="[`${id}-path-help`, form.rootPath && `${id}-selected`, invalidField === 'path' && `${id}-error`].filter(Boolean).join(' ')"
              @click="pickDirectory"
            >
              <FolderOpen aria-hidden="true" />
              {{ pickerLabel }}
            </Button>
          </div>
          <Input
            v-else
            :id="`${id}-path`"
            v-model="form.rootPath"
            required
            placeholder="/Users/you/Projects/my-project"
            spellcheck="false"
            autocorrect="off"
            :aria-invalid="invalidField === 'path' || undefined"
            :aria-describedby="invalidField === 'path' ? `${id}-path-help ${id}-error` : `${id}-path-help`"
            @input="clearField('path')"
          />
          <FieldDescription :id="`${id}-path-help`">
            <template v-if="canPickDirectory">{{ project ? '项目移动后，重新选择所在文件夹并保存。' : '请选择存放整个项目的文件夹。' }}</template>
            <template v-else>登记本机目录后可关联 Spec、维护工程或参与隔离运行。目录移动后在这里重新定位。</template>
          </FieldDescription>
        </Field>
        <FieldLabel v-if="project" :for="`${id}-active`" class="check-label has-data-[state=checked]:bg-transparent has-data-[state=checked]:border-transparent">
          <Checkbox :id="`${id}-active`" v-model="form.active" :disabled="busy" />
          启用项目（停用后保留全部个人记录）
        </FieldLabel>
        <WorkbenchErrorAlert v-if="error" :id="`${id}-error`" :feedback="error" tabindex="-1" />
        <div class="form-actions">
          <Button type="button" variant="outline" :disabled="busy" @click="open = false">取消</Button>
          <Button type="submit" :disabled="busy">
            <LoadingIndicator :active="submitting" />
            {{ submitting ? '保存中…' : '保存项目' }}
          </Button>
        </div>
      </fieldset>
    </form>
  </ModalDialog>
</template>
