<script setup lang="ts">
import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import LoadingIndicator from './LoadingIndicator.vue'
import ModalDialog from './ModalDialog.vue'
import { notifySpecAction } from '@/hooks/useWorkbenchHomeSummary'
import { useWorkbenchCatalog } from '@/hooks/useWorkbenchReads'
import { ApiError, dshWorkbenchView, errorMessage, expired, type WorkQuery } from '@/services/workbench'
import { changeSpecRegistrations, loadCompactWorkPage, type CompactWorkItem, type RegistrationOperation } from '@/services/workbench-read'

const props = defineProps<{ query: WorkQuery }>()
const { refreshCatalog } = useWorkbenchCatalog()
const open = ref(false)
const loading = ref(false)
const saving = ref(false)
const error = ref('')
const outdated = ref(false)
const batch = ref(false)
const more = ref(false)
const candidates = shallowRef<CompactWorkItem[]>([])
const selection = ref(new Set<string>())
const selected = computed(() => candidates.value.filter(item => selection.value.has(item.specId)))
const missing = computed(() => candidates.value.filter(item => item.sourceHealth === 'missing'))
const operation = ref<RegistrationOperation>()
const visibleRows = computed(() => operation.value ? selected.value : candidates.value)
const commonRoot = computed(() => {
  const root = visibleRows.value[0]?.projectRoot
  return root && visibleRows.value.every(row => row.projectRoot === root) ? root : undefined
})
const deleting = computed(() => operation.value === 'delete')
const title = computed(() => !operation.value ? '批量处理 Spec 登记' :
  (deleting.value ? '删除' : '释放') + ' ' + selected.value.length + ' 条 Spec 登记')
let controller: AbortController | undefined

watch([() => JSON.stringify(props.query), expired, dshWorkbenchView], () => { open.value = false })
watch(open, value => { if (!value) controller?.abort() })
onScopeDispose(() => controller?.abort())

function reason(item: CompactWorkItem) {
  if (item.sourceHealth === 'missing') return '主文件缺失'
  if (item.sourceHealth === 'unreadable') return item.sourceProblem?.message || '来源不可读'
  if (item.sourceProblem?.resourcePath) return '关联资源异常 · ' + item.sourceProblem.resourcePath
  return item.sourceProblem?.message || item.verificationReason || '进度待核实'
}
function reset(items: CompactWorkItem[]) {
  selection.value = new Set(items.map(item => item.specId))
}
function toggle(id: string) {
  if (selection.value.has(id)) selection.value.delete(id)
  else selection.value.add(id)
}
function confirm(value: RegistrationOperation) {
  operation.value = value
  error.value = ''
}
async function show(item?: CompactWorkItem, action?: RegistrationOperation) {
  if (saving.value || expired.value || dshWorkbenchView.value) return
  controller?.abort()
  error.value = ''
  outdated.value = more.value = loading.value = false
  batch.value = !item
  operation.value = action
  candidates.value = item ? [item] : []
  reset(candidates.value)
  open.value = true
  if (item) return
  const request = new AbortController()
  controller = request
  loading.value = true
  try {
    const page = await loadCompactWorkPage(props.query, { limit: 200 }, request.signal)
    if (request.signal.aborted) return
    candidates.value = page.items.filter(row => row.registrationToken)
    more.value = page.total > page.items.length
  } catch (cause) {
    if (!request.signal.aborted) error.value = errorMessage(cause)
  } finally {
    if (!request.signal.aborted) loading.value = false
  }
}
async function apply() {
  if (!operation.value || saving.value || !selected.value.length || outdated.value || expired.value || dshWorkbenchView.value) return
  saving.value = true
  error.value = ''
  try {
    const result = await changeSpecRegistrations(operation.value, selected.value)
    open.value = false
    notifySpecAction()
    await refreshCatalog(result.revision)
  } catch (cause) {
    error.value = errorMessage(cause)
    if (cause instanceof ApiError && [403, 404, 409].includes(cause.status)) {
      outdated.value = true
      notifySpecAction()
    }
  } finally {
    saving.value = false
  }
}
defineExpose({ show })
</script>

<template>
  <ModalDialog v-model="open" :title="title" :busy="saving">
    <div class="grid min-w-0 gap-3 text-sm">
      <p v-if="!operation" class="text-muted-foreground">仅列出当前筛选中来源异常或待核实的登记。请核对工程和主文件路径。</p>
      <p v-else-if="deleting">将永久删除本机登记及其阶段记录、任务、答复和确认记录。原草稿将无法再打开。此操作无法撤销，同一路径需手动重新登记。</p>
      <p v-else>释放后不再显示在工作台的推进和待办中。记录会保留，可在规格列表筛选「停用记录」，打开 Spec 后在设置中重新启用。</p>
      <p v-if="operation" class="text-muted-foreground">不删除工程文件、附件或团队数据，保留作业和审计历史。</p>
      <p v-if="loading" role="status"><LoadingIndicator active /> 正在读取登记…</p>
      <p v-else-if="!candidates.length && !error" role="status">当前没有可处理的登记。</p>
      <template v-if="candidates.length">
        <div v-if="!operation" class="flex flex-wrap items-center gap-2 text-xs">
          <label class="flex items-center gap-2">
            <Checkbox :model-value="selected.length === candidates.length ? true : selected.length ? 'indeterminate' : false"
              @update:model-value="reset(selected.length === candidates.length ? [] : candidates)" />
            全选（{{ candidates.length }}）
          </label>
          <Button v-if="missing.length" type="button" variant="link" @click="reset(missing)">只选主文件缺失（{{ missing.length }}）</Button>
          <span class="ms-auto text-muted-foreground" aria-live="polite">已选 {{ selected.length }} 条</span>
        </div>
        <p v-if="more && !operation" class="text-xs text-muted-foreground">本次仅检查前 200 条筛选结果，可缩小筛选范围后继续。</p>
        <p v-if="commonRoot" class="text-xs text-muted-foreground wrap-anywhere">工程目录 · {{ commonRoot }}</p>
        <ul :key="operation || 'choose'" class="max-h-[40dvh] min-w-0 divide-y overflow-auto rounded-md border">
          <li v-for="row in visibleRows" :key="row.specId">
            <component :is="operation ? 'div' : 'label'" class="flex items-start gap-2 px-3 py-2" :class="{ 'cursor-pointer hover:bg-muted': !operation }">
              <Checkbox v-if="!operation" class="mt-0.5" :model-value="selection.has(row.specId)" @update:model-value="toggle(row.specId)" />
              <span class="grid min-w-0 flex-1 gap-0.5 text-xs wrap-anywhere">
                <span class="font-medium">{{ row.title }}</span>
                <span class="text-muted-foreground">{{ row.projectName }} · {{ row.sourcePath }}</span>
                <span v-if="!commonRoot && row.projectRoot" class="text-muted-foreground">{{ row.projectRoot }}</span>
                <span class="text-foreground">{{ row.active ? '' : '已停用 · ' }}{{ reason(row) }}</span>
              </span>
            </component>
          </li>
        </ul>
      </template>
      <p v-if="error" role="alert" class="text-destructive">{{ error }}</p>
      <div class="form-actions flex-wrap">
        <Button type="button" variant="outline" autofocus :disabled="saving" @click="open = false">取消</Button>
        <template v-if="!operation">
          <Button type="button" variant="outline" class="text-destructive" :disabled="!selected.length" @click="confirm('delete')">删除登记…</Button>
          <Button type="button" :disabled="!selected.length || selected.some(row => !row.active)" @click="confirm('release')">释放登记…</Button>
        </template>
        <template v-else>
          <Button v-if="batch && !outdated" type="button" variant="outline" :disabled="saving" @click="operation = undefined">返回选择</Button>
          <Button type="button" :variant="deleting ? 'destructive' : 'default'" :disabled="saving || outdated" @click="apply">
            <LoadingIndicator :active="saving" />{{ deleting ? '永久删除' : '确认释放' }}
          </Button>
        </template>
      </div>
    </div>
  </ModalDialog>
</template>
