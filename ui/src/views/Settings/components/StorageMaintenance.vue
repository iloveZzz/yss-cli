<script setup lang="ts">
import { computed, onScopeDispose, shallowRef, useTemplateRef, watch } from 'vue'
import LoadingIndicator from '@/components/LoadingIndicator.vue'
import ModalDialog from '@/components/ModalDialog.vue'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import {
  acknowledgeRequest, ApiError, dshWorkbenchView, errorMessage, pendingRequestBody, pendingRequests, resolvePendingRequest
} from '@/services/workbench'
import { getGuiMediaStats, purgeGuiMedia, type GuiMediaStats } from '@/services/workbench-cua'
import {
  getChatMediaStats,
  purgeChatMedia,
  type ChatMediaPurgeMode,
  type ChatMediaStats,
} from '@/services/workbench-media'
import {
  getJob, getReceipt, jobStatusLabels, maintainStorage, previewStorage, requestId, storageMaintenancePath,
  terminalJob, type JobRecord, type StorageMaintenanceRequest, type StoragePreview, type StoragePreviewRequest
} from '@/services/workbench-platform'
import { byteLabel } from '../schemas/system'

const { active } = defineProps<{ active: boolean }>()
const guiMediaStats = shallowRef<GuiMediaStats | null>(null)
const guiMediaBusy = shallowRef(false)
const guiMediaNotice = shallowRef('')
const guiMediaError = shallowRef('')

const chatMediaStats = shallowRef<ChatMediaStats | null>(null)
const chatMediaBusy = shallowRef(false)
const chatMediaNotice = shallowRef('')
const chatMediaError = shallowRef('')
const chatPurgeModalOpen = shallowRef(false)
const chatPurgeScope = shallowRef<'archived_history' | 'all_history'>('archived_history')
const chatMediaUsageRatio = computed(() => {
  const stats = chatMediaStats.value
  if (!stats || stats.quotaBytes <= 0) return 0
  return Math.min(1, stats.totalBytes / stats.quotaBytes)
})

async function loadChatMediaStats() {
  try {
    chatMediaStats.value = await getChatMediaStats()
  } catch {
    // non-fatal
  }
}

async function handlePurgeChatMedia(mode: ChatMediaPurgeMode) {
  if (chatMediaBusy.value || dshWorkbenchView.value) return
  chatMediaBusy.value = true
  chatMediaError.value = ''
  chatMediaNotice.value = ''
  chatPurgeModalOpen.value = false
  try {
    const res = await purgeChatMedia(mode)
    const label = mode === 'orphans'
      ? '孤立草稿图片'
      : mode === 'archived_history'
        ? '已归档历史聊天上传图片原图'
        : '全部历史聊天上传图片原图'
    chatMediaNotice.value = `已清理 ${res.removedFiles} 份${label}，释放 ${byteLabel(res.freedBytes)}。`
    await loadChatMediaStats()
  } catch (cause) {
    chatMediaError.value = errorMessage(cause)
  } finally {
    chatMediaBusy.value = false
  }
}

async function loadGuiMediaStats() {
  try {
    guiMediaStats.value = await getGuiMediaStats()
  } catch {
    // non-fatal
  }
}
async function handlePurgeGuiMedia() {
  if (guiMediaBusy.value || dshWorkbenchView.value) return
  guiMediaBusy.value = true
  guiMediaError.value = ''
  guiMediaNotice.value = ''
  try {
    const res = await purgeGuiMedia()
    guiMediaNotice.value = `已清理 ${res.removedRounds} 个轮次的桌面控制媒体与隔离下载，释放 ${byteLabel(res.freedBytes)}。`
    await loadGuiMediaStats()
  } catch (cause) {
    guiMediaError.value = errorMessage(cause)
  } finally {
    guiMediaBusy.value = false
  }
}
watch(() => active, (isActive) => {
  if (isActive) {
    void loadGuiMediaStats()
    void loadChatMediaStats()
  }
}, { immediate: true })
const action = shallowRef<StoragePreviewRequest['action']>('reclaim')
const before = shallowRef('')
const archivePath = shallowRef('')
const compact = shallowRef(false)
const heading = useTemplateRef('heading')
const confirmationOpen = shallowRef(false)
const preview = shallowRef<StoragePreview>()
const previewing = shallowRef(false)
const formError = shallowRef('')
const scope = computed<StoragePreviewRequest>(() => action.value === 'archive'
  ? { action: 'archive', before: before.value }
  : { action: 'reclaim' })
const pathValid = computed(() => archivePath.value.endsWith('.jsonl.gz') &&
  /^(?:\/|[a-z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+[\\/])/iu.test(archivePath.value))
let previewRead: AbortController | undefined

const job = shallowRef<JobRecord>()
const jobReadError = shallowRef('')
const jobReadVersion = shallowRef(0)
const running = computed(() => !!job.value && !terminalJob(job.value.status))
const submitting = shallowRef(false)
const checking = shallowRef(false)
const unresolved = shallowRef<StorageMaintenanceRequest>()
const pending = computed(() => pendingRequests.value.find((item) => item.path === storageMaintenancePath))
const pendingId = computed(() => unresolved.value?.requestId ?? pending.value?.requestId)
const receiptNotice = shallowRef('')
const missingReceipt = shallowRef<string>()
const retryInput = computed(() => {
  const id = pendingId.value
  if (!id || missingReceipt.value !== id) return
  return unresolved.value ?? pendingRequestBody(storageMaintenancePath, id) as StorageMaintenanceRequest | undefined
})
const locked = computed(() => submitting.value || !!pendingId.value || running.value)
let receiptRead: AbortController | undefined
let disposed = false

const hasCandidates = computed(() => !!preview.value && (action.value === 'archive'
  ? preview.value.events > 0
  : preview.value.events > 0 || preview.value.blobs > 0))
const canConfirm = computed(() => !!preview.value && !previewing.value && !locked.value && (
  action.value === 'archive'
    ? hasCandidates.value && pathValid.value
    : hasCandidates.value || (compact.value && preview.value.freePageBytes > 0)
))
const operationLabel = computed(() => action.value === 'archive'
  ? '归档并清理日志'
  : hasCandidates.value ? '回收垃圾' : '压缩数据库')
const emptyPreview = computed(() => {
  if (!preview.value || hasCandidates.value) return ''
  if (action.value === 'archive') return '该日期前没有可归档的日志。'
  if (!preview.value.freePageBytes) return '没有可回收的记录或可释放的空闲页。'
  return compact.value
    ? '没有可回收的记录。此次维护可释放现有空闲页。'
    : '没有可回收的记录。勾选压缩数据库，可单独释放现有空闲页。'
})

function selectAction(value: unknown) {
  if (!locked.value && (value === 'reclaim' || value === 'archive')) action.value = value
}

function cancelPreview() {
  previewRead?.abort()
  previewRead = undefined
  previewing.value = false
}

watch(scope, () => {
  cancelPreview()
  preview.value = undefined
  formError.value = ''
  confirmationOpen.value = false
}, { flush: 'sync' })
watch([archivePath, compact], () => { confirmationOpen.value = false }, { flush: 'sync' })

async function inspect() {
  if (!active || locked.value || previewing.value) return
  const read = new AbortController()
  previewRead = read
  previewing.value = true
  preview.value = undefined
  formError.value = ''
  try {
    const next = await previewStorage(scope.value, read.signal)
    if (!read.signal.aborted) preview.value = next
  } catch (cause) {
    if (!read.signal.aborted) formError.value = errorMessage(cause)
  } finally {
    if (previewRead === read) cancelPreview()
  }
}

function acceptJob(value: unknown, id: string) {
  const record = value as Partial<JobRecord> | undefined
  if (record?.kind !== 'storageMaintenance' || record.requestId !== id ||
      typeof record.id !== 'string' || !record.id || typeof record.status !== 'string' || !record.status)
    throw new Error('维护回执与原请求不一致。')
  job.value = record as JobRecord
  jobReadError.value = ''
  formError.value = ''
  unresolved.value = undefined
  missingReceipt.value = undefined
  receiptNotice.value = ''
}

async function checkReceipt() {
  const id = pendingId.value
  if (!active || !id || submitting.value || checking.value || pending.value?.status === 'sending') return
  const read = new AbortController()
  receiptRead = read
  checking.value = true
  missingReceipt.value = undefined
  receiptNotice.value = ''
  try {
    const receipt = await getReceipt(id, read.signal)
    if (read.signal.aborted || pendingId.value !== id) return
    if (receipt.found === false) {
      missingReceipt.value = id
      receiptNotice.value = '暂未找到受理回执。'
      return
    }
    if (receipt.found !== true) throw new Error('维护回执格式无效。')
    acceptJob(receipt.result, id)
    resolvePendingRequest(id)
    void acknowledgeRequest(id)
  } catch (cause) {
    if (!read.signal.aborted) receiptNotice.value = errorMessage(cause)
  } finally {
    if (receiptRead === read) {
      receiptRead = undefined
      checking.value = false
    }
  }
}

async function dispatch(input: StorageMaintenanceRequest) {
  submitting.value = true
  confirmationOpen.value = false
  preview.value = undefined
  formError.value = ''
  missingReceipt.value = undefined
  try {
    const accepted = await maintainStorage(input)
    if (!disposed) acceptJob(accepted, input.requestId)
  } catch (cause) {
    if (disposed) return
    if (cause instanceof ApiError && cause.context.uncertain !== true) {
      resolvePendingRequest(input.requestId)
      unresolved.value = undefined
      formError.value = errorMessage(cause)
    } else {
      unresolved.value = input
      if (!(cause instanceof ApiError) || cause.status !== 0) formError.value = errorMessage(cause)
    }
  } finally {
    submitting.value = false
    if (!disposed && unresolved.value) void checkReceipt()
  }
}

function execute() {
  if (!confirmationOpen.value || !canConfirm.value || !preview.value) return
  const common = { compact: compact.value, previewDigest: preview.value.previewDigest, requestId: requestId() }
  const selection = scope.value
  void dispatch(selection.action === 'archive'
    ? { ...selection, ...common, archivePath: archivePath.value }
    : { ...selection, ...common })
}

function retryPending() {
  if (!submitting.value && !checking.value && retryInput.value) void dispatch(retryInput.value)
}

watch(() => active, (visible) => {
  if (visible) void checkReceipt()
  else {
    cancelPreview()
    receiptRead?.abort()
    confirmationOpen.value = false
  }
}, { immediate: true })

watch([() => active, () => running.value ? job.value?.id : undefined, jobReadVersion], ([visible, id], _, onCleanup) => {
  if (!visible || !id) return
  const connection = new AbortController()
  let timer: number | undefined
  jobReadError.value = ''
  onCleanup(() => {
    connection.abort()
    window.clearTimeout(timer)
  })

  async function read() {
    if (!id || connection.signal.aborted) return
    try {
      const next = await getJob(id, connection.signal)
      if (connection.signal.aborted) return
      job.value = next
      if (!terminalJob(next.status)) timer = window.setTimeout(() => void read(), 1000)
    } catch (cause) {
      if (!connection.signal.aborted) jobReadError.value = errorMessage(cause)
    }
  }
  void read()
})

onScopeDispose(() => {
  disposed = true
  cancelPreview()
  receiptRead?.abort()
})
</script>

<template>
  <Card class="platform-section block gap-0 py-0 shadow-none">
    <h2 id="storage-maintenance-heading" ref="heading" tabindex="-1">存储维护</h2>
    <form class="form-stack" aria-labelledby="storage-maintenance-heading" @submit.prevent="inspect">
      <RadioGroup :model-value="action" :disabled="locked" aria-label="维护方式" @update:model-value="selectAction">
        <div class="flex items-center gap-2">
          <RadioGroupItem id="storage-reclaim" value="reclaim" />
          <FieldLabel for="storage-reclaim" class="check-label">回收垃圾</FieldLabel>
        </div>
        <div class="flex items-center gap-2">
          <RadioGroupItem id="storage-archive" value="archive" />
          <FieldLabel for="storage-archive" class="check-label">归档并清理日志</FieldLabel>
        </div>
      </RadioGroup>
      <p v-if="action === 'reclaim'" class="muted">移除既无有效作业归属、也无保留引用的孤立事件，以及无引用的内容快照。</p>
      <template v-else>
        <p class="muted">
          日志归档只收录所选作业的原始命令输出和推理增量。工作台保留作业状态、对话正文与成果。
          完整备份请前往 <RouterLink :to="{ query: { section: 'backup' } }" class="text-link">备份与恢复</RouterLink>。
        </p>
        <Field class="max-w-56 gap-1.5">
          <FieldLabel for="storage-before" class="items-start">归档截止日期（UTC）</FieldLabel>
          <Input id="storage-before" v-model="before" type="date" min="0001-01-01" max="9999-12-31"
            required :disabled="locked" aria-describedby="storage-before-help" />
          <FieldDescription id="storage-before-help">归档最后更新时间早于此日 00:00 UTC 的已结束作业。</FieldDescription>
        </Field>
        <Field class="max-w-2xl gap-1.5">
          <FieldLabel for="storage-archive-path" class="items-start">日志归档位置</FieldLabel>
          <Input id="storage-archive-path" v-model="archivePath" :disabled="locked" spellcheck="false"
            autocapitalize="none" autocorrect="off" placeholder="/absolute/path/workbench-logs.jsonl.gz"
            :aria-invalid="!!archivePath && !pathValid || undefined" aria-describedby="storage-archive-help" />
          <FieldDescription id="storage-archive-help">执行前填写以 .jsonl.gz 结尾的本机绝对路径。</FieldDescription>
        </Field>
      </template>
      <div class="flex items-center gap-2">
        <Checkbox id="storage-compact" :model-value="compact" :disabled="locked"
          @update:model-value="compact = $event === true" />
        <FieldLabel for="storage-compact" class="check-label">压缩数据库以释放磁盘空间</FieldLabel>
      </div>
      <div class="form-actions">
        <Button type="submit" variant="outline" :disabled="locked" :aria-disabled="previewing">
          <LoadingIndicator :active="previewing" />{{ previewing ? '正在预览…' : '预览维护范围' }}
        </Button>
      </div>
    </form>

    <Alert v-if="formError" role="alert" class="notice error mt-4" variant="destructive">{{ formError }}</Alert>
    <div v-if="preview" class="form-stack">
      <h3 class="font-semibold">预览结果</h3>
      <dl class="grid grid-cols-[repeat(auto-fit,minmax(min(100%,9rem),1fr))] gap-3" aria-label="维护范围">
        <div><dt class="muted">当前数据库</dt><dd>{{ byteLabel(preview.databaseBytes) }}</dd></div>
        <div><dt class="muted">空闲数据库页</dt><dd>{{ byteLabel(preview.freePageBytes) }}</dd></div>
        <div v-if="action === 'archive'"><dt class="muted">符合条件的作业</dt><dd>{{ preview.jobs }} 个</dd></div>
        <div><dt class="muted">{{ action === 'archive' ? '原始日志事件' : '孤立事件' }}</dt><dd>{{ preview.events }} 条 · {{ byteLabel(preview.eventBytes) }}</dd></div>
        <div v-if="action === 'reclaim'"><dt class="muted">无引用内容快照</dt><dd>{{ preview.blobs }} 个 · {{ byteLabel(preview.blobBytes) }}</dd></div>
      </dl>
      <p v-if="emptyPreview" role="status" class="muted">{{ emptyPreview }}</p>
      <div class="form-actions">
        <Button type="button" :disabled="!canConfirm" @click="confirmationOpen = canConfirm">继续确认</Button>
      </div>
    </div>

    <Alert v-if="submitting || pending?.status === 'sending'" class="notice mt-4" role="status">
      <div class="flex items-center gap-2"><LoadingIndicator :active="true" />正在提交维护请求…</div>
    </Alert>
    <Alert v-else-if="pendingId" class="notice warning mt-4">
      <div class="flex flex-wrap items-center gap-3">
        <span role="status">{{ checking ? '正在核对维护请求…' : ['维护请求待核对。', receiptNotice].filter(Boolean).join(' ') }}</span>
        <Button type="button" variant="outline" :aria-disabled="checking" @click="checkReceipt">核对回执</Button>
        <Button v-if="retryInput" type="button" variant="outline" @click="retryPending">重试同一请求</Button>
      </div>
    </Alert>
    <Alert v-if="job" class="notice mt-4" :variant="job.error ? 'destructive' : 'default'">
      <div class="flex flex-wrap items-center gap-2">
        <LoadingIndicator :active="running && !jobReadError" />
        <span role="status">{{ job.title }} · {{ jobStatusLabels[job.status] ?? job.status }}</span>
        <RouterLink :to="`/jobs/${encodeURIComponent(job.id)}`" class="text-link">查看执行记录</RouterLink>
      </div>
      <p v-if="job.error" role="alert">{{ job.error.message }}</p>
      <div v-if="jobReadError && running" class="flex flex-wrap items-center gap-2">
        <span role="alert">读取维护状态失败。{{ jobReadError }}</span>
        <Button type="button" variant="outline" @click="jobReadVersion++">重新读取状态</Button>
      </div>
    </Alert>

    <div class="mt-6 border-t border-border pt-4 space-y-2.5">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 class="font-semibold text-sm m-0">桌面控制媒体与隔离下载</h3>
          <p class="muted text-xs m-0">
            独立落盘于工作台私有媒体目录，不写入核心 SQLite 数据库亦不包含在核心备份内；永久删除归档会话/频道/助手时自动同步清理。
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          :disabled="guiMediaBusy || dshWorkbenchView || !guiMediaStats || guiMediaStats.totalBytes === 0"
          @click="handlePurgeGuiMedia"
        >
          {{ guiMediaBusy ? '清理中…' : '清理媒体与隔离下载' }}
        </Button>
      </div>
      <dl v-if="guiMediaStats" class="grid grid-cols-[repeat(auto-fit,minmax(min(100%,9rem),1fr))] gap-3 text-sm">
        <div><dt class="muted">总占用</dt><dd>{{ byteLabel(guiMediaStats.totalBytes) }} / {{ byteLabel(guiMediaStats.quotaBytes) }}</dd></div>
        <div><dt class="muted">含媒体轮次</dt><dd>{{ guiMediaStats.roundCount }} 个</dd></div>
        <div><dt class="muted">隔离下载占用</dt><dd>{{ byteLabel(guiMediaStats.downloadBytes) }}</dd></div>
      </dl>
      <Alert v-if="guiMediaError" variant="destructive" class="notice error" role="alert">{{ guiMediaError }}</Alert>
      <Alert v-else-if="guiMediaNotice" class="notice" role="status">{{ guiMediaNotice }}</Alert>
    </div>

    <div class="mt-6 border-t border-border pt-4 space-y-2.5">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 class="font-semibold text-sm m-0">对话上传图片媒体</h3>
          <p class="muted text-xs m-0">
            独立落盘于工作台私有 <code>chat-media</code> 目录，不写入核心 SQLite 数据库亦不包含在核心备份内；永久删除归档会话/频道/助手时自动同步清理。
          </p>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            :disabled="chatMediaBusy || dshWorkbenchView || !chatMediaStats || chatMediaStats.locked || chatMediaStats.orphanCount === 0"
            @click="handlePurgeChatMedia('orphans')"
          >
            {{ chatMediaBusy ? '清理中…' : '清理孤立草稿图片' }}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            :disabled="chatMediaBusy || dshWorkbenchView || !chatMediaStats || chatMediaStats.locked || chatMediaStats.historyCount === 0"
            @click="chatPurgeModalOpen = true"
          >
            清理历史原图…
          </Button>
        </div>
      </div>
      <template v-if="chatMediaStats">
        <div class="h-1.5 w-full overflow-hidden rounded-full bg-muted" role="progressbar"
          :aria-valuenow="Math.round(chatMediaUsageRatio * 100)" aria-valuemin="0" aria-valuemax="100" aria-label="对话上传图片配额占用">
          <div
            class="h-full origin-left motion-safe:transition-transform"
            :class="chatMediaUsageRatio >= 0.85 ? 'bg-destructive' : 'bg-primary'"
            :style="{ transform: `scaleX(${chatMediaUsageRatio})` }"
          />
        </div>
        <dl class="grid grid-cols-[repeat(auto-fit,minmax(min(100%,9rem),1fr))] gap-3 text-sm">
          <div><dt class="muted">总占用 / 配额</dt><dd>{{ byteLabel(chatMediaStats.totalBytes) }} / {{ byteLabel(chatMediaStats.quotaBytes) }}</dd></div>
          <div><dt class="muted">活跃草稿</dt><dd>{{ chatMediaStats.draftCount }} 份 · {{ byteLabel(chatMediaStats.draftBytes) }}</dd></div>
          <div><dt class="muted">孤立图片</dt><dd>{{ chatMediaStats.orphanCount }} 份 · {{ byteLabel(chatMediaStats.orphanBytes) }}</dd></div>
          <div><dt class="muted">历史轮次原图</dt><dd>{{ chatMediaStats.historyCount }} 份 · {{ byteLabel(chatMediaStats.historyBytes) }}</dd></div>
          <div><dt class="muted">其中已归档</dt><dd>{{ chatMediaStats.archivedHistoryCount }} 份 · {{ byteLabel(chatMediaStats.archivedHistoryBytes) }}</dd></div>
        </dl>
        <p v-if="chatMediaStats.locked" class="muted text-xs m-0" role="status">
          {{ chatMediaStats.lockReason || '存在进行中的 Bot 轮次或正在上传的图片，清理入口已临时锁定。' }}
        </p>
      </template>
      <Alert v-if="chatMediaError" variant="destructive" class="notice error" role="alert">{{ chatMediaError }}</Alert>
      <Alert v-else-if="chatMediaNotice" class="notice" role="status">{{ chatMediaNotice }}</Alert>
    </div>

    <ModalDialog v-model="chatPurgeModalOpen" title="确认清理历史聊天上传图片原图？" :focus-fallback="() => heading">
      <div class="grid gap-3 text-sm">
        <p class="m-0 text-muted-foreground">
          清理后聊天文字与时间线完整保留，但被清理的图片原图在气泡与分支承接历史中将显示为「原图已清理」占位卡片，且不可恢复。
        </p>
        <RadioGroup
          :model-value="chatPurgeScope"
          aria-label="选择清理范围"
          @update:model-value="chatPurgeScope = $event === 'all_history' ? 'all_history' : 'archived_history'"
        >
          <div class="flex items-center gap-2">
            <RadioGroupItem id="chat-purge-archived" value="archived_history" />
            <FieldLabel for="chat-purge-archived" class="check-label">
              仅清理已归档话题原图（{{ chatMediaStats?.archivedHistoryCount ?? 0 }} 份 · {{ byteLabel(chatMediaStats?.archivedHistoryBytes ?? 0) }}）
            </FieldLabel>
          </div>
          <div class="flex items-center gap-2">
            <RadioGroupItem id="chat-purge-all" value="all_history" />
            <FieldLabel for="chat-purge-all" class="check-label">
              清理全部历史话题原图（{{ chatMediaStats?.historyCount ?? 0 }} 份 · {{ byteLabel(chatMediaStats?.historyBytes ?? 0) }}，含活跃会话与分支承接引用）
            </FieldLabel>
          </div>
        </RadioGroup>
        <div class="form-actions flex-wrap">
          <Button type="button" variant="outline" autofocus @click="chatPurgeModalOpen = false">取消</Button>
          <Button
            type="button"
            variant="destructive"
            :disabled="chatMediaBusy || (chatPurgeScope === 'archived_history' ? (chatMediaStats?.archivedHistoryCount ?? 0) === 0 : (chatMediaStats?.historyCount ?? 0) === 0)"
            @click="handlePurgeChatMedia(chatPurgeScope)"
          >
            确认清理原图
          </Button>
        </div>
      </div>
    </ModalDialog>

    <ModalDialog v-model="confirmationOpen" :title="`确认${operationLabel}？`" :focus-fallback="() => heading">
      <div v-if="preview" class="grid gap-3">
        <p v-if="action === 'archive'">
          将最后更新早于 {{ before }} 00:00 UTC 的 {{ preview.jobs }} 个已结束作业的 {{ preview.events }} 条原始日志写入
          <code class="break-all">{{ archivePath }}</code>，归档校验通过后从工作台数据库移除这些日志。
        </p>
        <p v-else-if="hasCandidates">将永久移除 {{ preview.events }} 条孤立事件和 {{ preview.blobs }} 个无引用内容快照。</p>
        <p v-if="compact">压缩当前数据库以释放磁盘空间。</p>
        <div class="form-actions flex-wrap">
          <Button type="button" variant="outline" autofocus @click="confirmationOpen = false">取消</Button>
          <Button type="button" variant="destructive" :disabled="!canConfirm" @click="execute">{{ operationLabel }}</Button>
        </div>
      </div>
    </ModalDialog>
  </Card>
</template>
