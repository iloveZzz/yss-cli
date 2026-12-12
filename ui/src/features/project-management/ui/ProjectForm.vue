<script setup lang="ts">
import LoadingIndicator from '@/components/LoadingIndicator.vue'
import WorkbenchErrorAlert from '@/components/WorkbenchErrorAlert.vue'
import { onBeforeUnmount, reactive, shallowRef, useId, watch } from 'vue'
import { useRouter } from 'vue-router'
import ModalDialog from '@/components/ModalDialog.vue'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Checkbox } from '@/components/ui/checkbox'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { useWorkbench } from '@/hooks/useWorkbench'
import { ApiError, errorFeedback, type ErrorFeedback, type ProjectRecord } from '@/services/workbench'
const props = defineProps<{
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
async function save() {
  if (!open.value || submitting.value || saving.value) return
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
    return reportField('path', { message: '请填写本机绝对路径。' })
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
    if (!props.project && result.projectId) await router.push(`/projects/${result.projectId}`)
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
  <ModalDialog v-model="open" :title="project ? '编辑项目' : '登记本机项目'" :busy="submitting || saving">
    <form class="form-stack" @submit.prevent="save">
      <fieldset :disabled="submitting || saving" class="form-stack plain-fieldset">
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
            placeholder="留空使用目录名称"
            autofocus
          />
        </Field>
        <Field class="gap-1.5">
          <FieldLabel :for="`${id}-path`" class="items-start">本机绝对路径</FieldLabel>
          <Input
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
            登记本机目录后可关联 Spec、维护工程或参与隔离运行。目录移动后在这里重新定位。
          </FieldDescription>
        </Field>
        <FieldLabel v-if="project" :for="`${id}-active`" class="check-label has-data-[state=checked]:bg-transparent has-data-[state=checked]:border-transparent">
          <Checkbox :id="`${id}-active`" v-model="form.active" :disabled="submitting || saving" />
          启用项目（停用后保留全部个人记录）
        </FieldLabel>
        <WorkbenchErrorAlert v-if="error" :id="`${id}-error`" :feedback="error" tabindex="-1" />
        <div class="form-actions">
          <Button type="button" variant="outline" :disabled="submitting || saving" @click="open = false">取消</Button>
          <Button type="submit" :disabled="submitting || saving">
            <LoadingIndicator :active="submitting" />
            {{ submitting ? '保存中…' : '保存项目' }}
          </Button>
        </div>
      </fieldset>
    </form>
  </ModalDialog>
</template>
