<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, shallowRef, watch } from 'vue'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { apiRequest, errorMessage } from '@/services/workbench'
import type { ChannelIntake } from '@/services/workbench-bots'
import { projectLabel, type InitializationInput, type InitializationRow, type InitializationView,
  type ProjectRole, type ProjectSelection } from '@yss/protocol/contracts/bot-initialization.js'

const props = defineProps<{
  conversationId: string
  item: ChannelIntake
  takeSubmission?: (item: ChannelIntake) => { directory: string; identity: string } | undefined
  selection: ProjectSelection
  disabled: boolean
  canBind: boolean
}>()
const emit = defineEmits<{
  cancel: []
  edit: []
  bind: [event: MouseEvent]
  status: [value: InitializationView['status']]
}>()
const actions = {
  init: '新建 Spec 工程', attach: '接入已有目录', reuse: '核实已有工程', directories: '仅补齐目录',
  scaffoldDdd7: '生成七模块 DDD', scaffoldDdd: '生成六模块 DDD', scaffoldMvc: '生成 Java MVC', scaffoldFrontend: '生成 Vue 3 前端',
}
const selected = ref([...props.selection.roles])
const directories = reactive({ spec: '', frontend: '', backend: '' })
const java = reactive<Pick<InitializationInput, 'backend' | 'basePackage' | 'groupId'>>({
  backend: /mvc/i.test(props.item.draft.text) ? 'mvc' : /六模块|6\s*模块|scaffold\s+ddd\b/i.test(props.item.draft.text) ? 'ddd' : 'ddd7', basePackage: '', groupId: '',
})
const input = computed<InitializationInput>(() => ({
  targets: selected.value.map(role => ({ role, directory: directories[role].trim() })), ...java,
}))
const task = shallowRef<InitializationView>()
const root = ref('')
const error = ref('')
const attach = ref(false)
const pending = ref('')
const unknownReceipt = computed(() => task.value?.rows.some(r => r.receiptUnknown))
const editable = computed(() => !['running', 'completed'].includes(task.value?.status ?? ''))
const current = computed(() => {
  const saved = task.value?.input
  if (saved && java.groupId === saved.groupId && java.basePackage === saved.basePackage &&
      java.backend === saved.backend && saved.targets.length === input.value.targets.length &&
      saved.targets.every(({ role, directory }, i) => input.value.targets[i]?.role === role && directories[role].trim() === directory))
    return task.value
  return undefined
})
const remaining = computed(() => current.value?.rows.filter(r => !r.done && !r.issue) ?? [])
const needsAttach = computed(() => remaining.value.some(r => r.operation === 'attach'))
const completed = computed(() => task.value?.rows.filter(r => r.done).length ?? 0)
const invalid = computed(() => !selected.value.length || input.value.targets.some(row => !row.directory))
const title = computed(() => {
  if (pending.value === 'preview' || pending.value === 'submit') return '正在核对目录和写入差异…'
  if (pending.value === 'confirm') return '正在核对授权…'
  if (task.value?.status === 'completed') return '初始化完成'
  if (task.value?.status === 'running') return '初始化中 · 已核验 ' + completed.value + '/' + task.value.rows.length
  if (unknownReceipt.value) return '初始化结果待核对'
  if (task.value?.status === 'blocked') return completed.value ? '部分完成' : '初始化未完成'
  if (!selected.value.length) return props.selection.ambiguous ? '要哪两个工程？' : '待确认 · 工程初始化'
  return current.value && remaining.value.length ? '请确认初始化范围' : '核对工程与目录'
})
function status(row: InitializationRow) {
  if (row.issue) return '需处理'
  if (row.waiting) return '等待当前工程写入结束'
  if (row.done) return row.operation === 'reuse' ? '已复用' : '已完成'
  if (task.value?.status !== 'running') return '待确认'
  return row.jobId ? '执行与核验中' : '等待执行'
}
function select(role: ProjectRole, included: boolean) {
  if (included && !selected.value.includes(role)) selected.value.push(role)
  if (!included) selected.value = selected.value.filter(item => item !== role)
}
function restore(plan: InitializationView) {
  selected.value = plan.input.targets.map(t => t.role)
  for (const target of plan.input.targets) directories[target.role] = target.directory
  const { backend, basePackage, groupId } = plan.input
  Object.assign(java, { backend, basePackage, groupId })
}
function suggest(path: string) {
  const prefix = path.split('/').at(-1) ?? ''
  const base = /^[a-zA-Z][\w-]*$/.test(prefix) ? prefix + '-' : ''
  const text = props.item.draft.text
  directories.spec = base + 'spec'
  directories.frontend = base ? base + 'web' : 'frontend'
  directories.backend = base ? base + 'server' : 'backend'
  for (const role of selected.value) {
    const suffix = { spec: 'spec', frontend: '(?:web|frontend)', backend: '(?:server|backend)' }[role]
    const named = text.match(new RegExp('(?:^|[^a-zA-Z0-9_./-])([a-zA-Z0-9_][a-zA-Z0-9_.-]*-' + suffix + ')(?![a-zA-Z0-9_.-])', 'i'))
    if (named?.[1]) directories[role] = named[1]
  }
  const explicit = text.match(/(?:目录(?:名)?(?:为|是|用)?|放到|放在|--root)\s*[\x60"“]?([a-zA-Z0-9_./\\-]+)/)
  if (selected.value.length === 1 && explicit?.[1]) directories[selected.value[0]!] = explicit[1]
}
watch(input, () => { attach.value = false })
let timer: ReturnType<typeof setTimeout> | undefined
let disposed = false
onBeforeUnmount(() => { disposed = true; clearTimeout(timer) })
type Operation = 'latest' | 'preview' | 'submit' | 'confirm' | 'advance' | 'stop'
async function request(action: Operation, direct?: string) {
  if (pending.value || disposed) return
  clearTimeout(timer)
  error.value = ''
  pending.value = action
  const extra = action === 'latest' ? {} : action === 'preview' || action === 'submit'
    ? { input: input.value, previous: task.value?.id, direct }
    : { id: task.value?.id, ...(action === 'confirm' ? { attach: attach.value } : {}) }
  let first = false
  try {
    const result = await apiRequest<{ root: string; task?: InitializationView }>('/api/home/channel/initialize', {
      body: { action, intakeId: props.item.id, conversationId: props.conversationId, revision: props.item.revision, ...extra },
    })
    if (disposed) return
    root.value = result.root
    if (!task.value) suggest(result.root)
    task.value = result.task
    if (result.task) {
      if (action === 'latest') {
        restore(result.task)
        attach.value = false
      }
      if (action === 'preview') attach.value = false
      emit('status', result.task.status)
      if (result.task.status === 'running') timer = setTimeout(() => void request('advance'), 650)
    } else if (action === 'latest' && !invalid.value && !props.disabled) first = true
  } catch (cause) {
    if (!disposed) error.value = errorMessage(cause)
  } finally { pending.value = '' }
  if (action === 'latest') {
    const submission = props.takeSubmission?.(props.item)
    if (first && submission) directories.spec = submission.directory
    if (first) await request(submission ? 'submit' : 'preview', submission?.identity)
  }
}
onMounted(() => void request('latest'))
</script>

<template>
  <section class="grid min-w-0 gap-2 border-s-2 border-primary/40 ps-3" aria-label="工作台工程初始化">
    <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
      <strong role="status">{{ title }}</strong>
      <span class="text-xs text-muted-foreground">工作台执行 · 当前 Git 根仓 · 保留频道绑定</span>
      <span v-if="task?.status === 'completed'" class="text-xs text-muted-foreground">已复用 {{ task.rows.filter(r => r.operation === 'reuse').length }} 项 · 新建或补齐 {{ task.rows.filter(r => r.operation !== 'reuse').length }} 项</span>
    </div>
    <p v-if="root" class="break-all text-xs text-muted-foreground">{{ root }}</p>
    <fieldset v-if="editable && root" :disabled="disabled || !!pending || unknownReceipt" class="grid min-w-0 gap-2">
      <p v-if="!selected.length" class="text-xs text-muted-foreground">请选择需要初始化的工程，可多选。保留已有工程与文件。</p>
      <div class="flex flex-wrap gap-4">
        <label v-for="role in selection.candidates" :key="role" class="inline-flex items-center gap-1.5">
          <Checkbox :model-value="selected.includes(role)" @update:model-value="select(role, $event === true)" />
          {{ projectLabel[role] }}
        </label>
      </div>
      <label v-for="role in selected" :key="role" class="flex min-w-0 flex-wrap items-center gap-2">
        <span class="w-20 text-xs">{{ projectLabel[role] }} 目录</span>
        <Input v-model="directories[role]" class="h-8 min-w-28 flex-1" :aria-label="projectLabel[role] + ' 目录'" maxlength="80" />
      </label>
      <div v-if="selected.includes('backend') && !current?.rows.some(r => r.role === 'backend' && r.done)"
        class="flex min-w-0 flex-wrap items-end gap-2 text-xs">
        <label class="grid gap-1">分层方式
          <select v-model="java.backend" class="h-8 rounded-md border bg-background px-2">
            <option value="ddd7">七模块 DDD · ACL 空骨架</option><option value="ddd">六模块 DDD</option><option value="mvc">MVC</option>
          </select>
        </label>
        <label class="grid min-w-40 flex-1 gap-1">Java 包名<Input v-model="java.basePackage" class="h-8" maxlength="150" /></label>
        <label class="grid min-w-36 flex-1 gap-1">Group ID<Input v-model="java.groupId" class="h-8" maxlength="150" /></label>
      </div>
    </fieldset>
    <div v-for="row in current?.rows" :key="row.role" class="grid min-w-0 gap-1 border-t pt-2 text-xs">
      <div class="flex flex-wrap gap-2">
        <strong class="break-all">{{ projectLabel[row.role] }} · {{ row.directory }}/</strong>
        <span v-if="!row.issue">{{ actions[row.operation] }}</span>
        <span :class="row.issue ? 'text-destructive' : 'text-muted-foreground'">{{ status(row) }}</span>
      </div>
      <span v-if="row.detail" class="break-words">{{ row.detail }}</span>
      <span v-if="row.directories.length">{{ row.done ? '已补齐' : '需补齐' }} {{ row.directories.filter(dir => dir !== 'docs').join('/、') }}/</span>
      <details v-if="row.count">
        <summary class="cursor-pointer">{{ row.done ? '已执行' : '预计' }} {{ row.count }} 项变更<span v-if="row.existing"> · 保留已有 {{ row.existing }} 项</span></summary>
        <p class="break-all text-muted-foreground">{{ current?.root }}/{{ row.directory }}/</p>
        <p v-if="row.retained?.length" class="break-all">保留 {{ row.retained.join('、') }}{{ (row.existing ?? 0) > row.retained.length ? ' 等' : '' }}</p>
        <p v-if="row.additions" class="break-all">新增位置包括 {{ row.additions.join('、') }}</p>
        <p v-if="row.jobId" class="break-all">作业 {{ row.jobId }}</p>
      </details>
      <p v-if="row.issue" class="break-words text-destructive">{{ row.issue }}</p>
    </div>
    <p v-if="task?.status === 'running' && task.rows.some(r => r.operation === 'attach' && r.jobId && !r.done)" class="text-xs text-muted-foreground">
      正在已有目录逐项安装，可能需要几分钟。返回此话题可继续查看进度，无需重复提交。
    </p>
    <p v-if="error" role="alert" class="break-words text-xs text-destructive">{{ error }}</p>
    <label v-if="needsAttach && current?.status === 'preview'" class="flex items-center gap-2">
      <Checkbox v-model="attach" :disabled="disabled || !!pending" />同意接入已有目录，保留原文件
    </label>
    <div v-if="task?.status !== 'completed' || error" class="flex flex-wrap gap-2">
      <Button v-if="canBind" type="button" size="sm" variant="outline" @click="emit('bind', $event)">选择工程</Button>
      <Button v-if="error" type="button" variant="outline" size="sm" :disabled="!!pending" @click="request('latest')">刷新进度</Button>
      <Button v-if="current?.status === 'preview' && remaining.length && !error" type="button" size="sm"
        :disabled="disabled || !!pending || needsAttach && !attach" @click="request('confirm')">
        {{ current.rows.some(r => r.issue) ? '仅初始化可用项' : '确认并初始化' }}
      </Button>
      <Button v-if="editable && root" type="button" size="sm" variant="outline" :disabled="disabled || !!pending || invalid"
        @click="request('preview')">{{ pending === 'preview' ? '核对中…' : unknownReceipt ? '核对回执' : task?.status === 'blocked' ? '重试未完成部分' : '核对差异' }}</Button>
      <Button v-if="editable && task && !current" type="button" size="sm" variant="ghost" :disabled="!!pending" @click="restore(task)">取消编辑</Button>
      <Button v-if="editable && !unknownReceipt" type="button" size="sm" variant="ghost" :disabled="disabled || !!pending" @click="emit('edit')">调整原请求</Button>
      <Button v-if="editable" type="button" size="sm" variant="ghost" :disabled="disabled || !!pending" @click="emit('cancel')">取消请求</Button>
      <Button v-else-if="task?.status === 'running'" type="button" size="sm" variant="outline" :disabled="!!pending" @click="request('stop')">停止后续操作</Button>
    </div>
  </section>
</template>
