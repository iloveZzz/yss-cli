<script setup lang="ts">
import { delegationLabel, revisionLabel } from '../schemas/assistant-controls'
import { guiControlLevelShortLabels } from '@/services/workbench-cua'
import { botPermissionLabels } from '@/services/workbench-bots'
import { onMounted, ref } from 'vue'
import { AlertTriangle, History, RotateCcw } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { ApiError, dateLabel, errorMessage } from '@/services/workbench'
import {
  deleteBotConfigSnapshot,
  executeBotConfigRollback,
  listBotConfigHistory,
  previewBotConfigRollback,
  type Assistant,
  type AssistantDelegationPolicy,
  type BotConfigSnapshot,
  type BotRollbackPreview,
} from '@/services/workbench-bots'

const props = defineProps<{
  targetKind: 'assistants' | 'channels'
  targetId: string
  assistants?: Assistant[]
  readOnly?: boolean
}>()

const emit = defineEmits<{ restored: []; refresh: [] }>()

function snapshotLabel(snap: BotConfigSnapshot) {
  return revisionLabel(snap.revision, snap.snapshot.options?.revision)
}

function policyText(policy?: AssistantDelegationPolicy) {
  if (!policy) return '快照未记录，恢复时保留当前策略'
  const summary = delegationLabel(policy)
  if (!policy.canDelegate || policy.allowedTargetMode !== 'selected') return summary
  const names = props.assistants?.filter(a => !a.archived && policy.allowedTargetIds.includes(a.id)).map(a => a.settings.name)
  return names?.length ? summary + '（' + names.join('、') + '）' : summary
}

function refreshHistory() {
  if (loading.value || busy.value) return
  emit('refresh')
  void load()
}

const snapshots = ref<BotConfigSnapshot[]>([])
const loading = ref(false)
const busy = ref(false)
const error = ref('')
const notice = ref('')
const expandedId = ref<string | null>(null)

const rollbackPreview = ref<BotRollbackPreview | null>(null)
const rollbackDialogOpen = ref(false)
const confirmWarnings = ref(false)
const riskAck = ref(false)
const rollbackError = ref('')
const recheck = ref(false)

const historyHeading = ref<HTMLElement | null>(null)
const deleteTarget = ref<BotConfigSnapshot | null>(null)
const deleteDialogOpen = ref(false)
const deleteError = ref('')
let historyActionTrigger: HTMLElement | null = null

const sourceLabel: Record<BotConfigSnapshot['source'], string> = {
  proposal: '对话提案',
  manual: '手工编辑',
  rollback: '一键回滚',
  migration: '技能迁移',
}

async function load() {
  if (!props.targetId || loading.value) return
  loading.value = true
  error.value = ''
  try {
    const res = await listBotConfigHistory(props.targetKind, props.targetId)
    snapshots.value = res.items
  } catch (err) {
    snapshots.value = []
    expandedId.value = null
    error.value = errorMessage(err)
  } finally {
    loading.value = false
  }
}

onMounted(load)

function removeSnapshot(snapshotId: string) {
  snapshots.value = snapshots.value.filter(item => item.id !== snapshotId)
  if (expandedId.value === snapshotId) expandedId.value = null
}

function dismissMissingSnapshot(err: unknown, snapshotId: string) {
  if (!(err instanceof ApiError) || err.status !== 404) return false
  removeSnapshot(snapshotId)
  notice.value = ''
  error.value = '这条配置快照已不存在，列表已更新。'
  return true
}

function openDelete(snapshot: BotConfigSnapshot, event: MouseEvent) {
  if (props.readOnly || loading.value || busy.value) return
  deleteTarget.value = snapshot
  historyActionTrigger = event.currentTarget instanceof HTMLElement ? event.currentTarget : null
  deleteError.value = ''
  deleteDialogOpen.value = true
}

function closeDelete() {
  if (!busy.value) deleteDialogOpen.value = false
}

function restoreHistoryFocus(event: Event) {
  event.preventDefault()
  if (deleteDialogOpen.value || rollbackDialogOpen.value) return
  if (historyActionTrigger?.isConnected && !historyActionTrigger.matches(':disabled')) historyActionTrigger.focus()
  else historyHeading.value?.focus()
  historyActionTrigger = null
  deleteTarget.value = null
}

async function confirmDelete() {
  const snapshot = deleteTarget.value
  if (!snapshot || props.readOnly || busy.value) return
  busy.value = true
  deleteError.value = ''
  try {
    await deleteBotConfigSnapshot(props.targetKind, props.targetId, snapshot.id)
    removeSnapshot(snapshot.id)
    error.value = ''
    notice.value = `已删除配置快照（${snapshotLabel(snapshot)}）。`
    deleteDialogOpen.value = false
  } catch (err) {
    deleteError.value = errorMessage(err)
  } finally {
    busy.value = false
  }
}

async function openRollback(snap: BotConfigSnapshot, event?: MouseEvent) {
  if (props.readOnly || loading.value || busy.value) return
  if (event) historyActionTrigger = event.currentTarget instanceof HTMLElement ? event.currentTarget : null
  busy.value = true
  error.value = ''
  rollbackError.value = ''
  confirmWarnings.value = false
  riskAck.value = false
  try {
    rollbackPreview.value = await previewBotConfigRollback(props.targetKind, props.targetId, snap.id)
    recheck.value = false
    rollbackDialogOpen.value = true
    if (!event) emit('refresh')
  } catch (err) {
    if (dismissMissingSnapshot(err, snap.id)) {
      rollbackDialogOpen.value = false
      historyHeading.value?.focus()
    } else if (rollbackDialogOpen.value) rollbackError.value = errorMessage(err)
    else error.value = errorMessage(err)
  } finally {
    busy.value = false
  }
}

async function confirmRollback() {
  const preview = rollbackPreview.value
  if (!preview || props.readOnly || busy.value || recheck.value || preview.blockedReason) return
  busy.value = true
  rollbackError.value = ''
  try {
    const res = await executeBotConfigRollback(props.targetKind, props.targetId, preview.snapshot.id, {
      expectedVersion: preview.currentVersion,
      expectedOptionsRevision: preview.currentOptionsRevision,
      confirmWarnings: confirmWarnings.value,
      riskAcknowledged: riskAck.value,
    })
    rollbackDialogOpen.value = false
    notice.value = '已恢复快照（' + snapshotLabel(preview.snapshot) + '）。保留当前头像，待发送编辑授权已作废。' +
      (res.requireNewChatHint ? '建议新建单聊以使用更新后的设置。' : '')
    await load()
    emit('restored')
  } catch (err) {
    if (dismissMissingSnapshot(err, preview.snapshot.id)) rollbackDialogOpen.value = false
    else {
      rollbackError.value = errorMessage(err)
      recheck.value = err instanceof ApiError && err.status === 409
    }
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <section class="space-y-3 text-xs" aria-label="配置历史快照">
    <div class="flex items-center justify-between gap-2">
      <div class="flex items-center gap-1.5 font-medium">
        <History :size="14" aria-hidden="true" />
        <span ref="historyHeading" tabindex="-1">最近 {{ snapshots.length }} 条快照 · 最多保留 20 条</span>
      </div>
      <Button type="button" size="sm" variant="ghost" class="aria-disabled:opacity-50" :aria-disabled="loading || busy" @click="refreshHistory">刷新</Button>
    </div>
    <p v-if="readOnly" class="text-muted-foreground">配置变更前自动留存。仅更换头像时不记录。</p>
    <p v-else class="text-muted-foreground">
      变更前自动留存。连续 60 秒内的手动调整合并记录，单独换头像不留快照。
    </p>

    <p v-if="error" role="alert" class="text-destructive">{{ error }}</p>
    <p v-if="notice" role="status" class="bot-notice">{{ notice }}</p>
    <p v-if="!loading && !snapshots.length" class="text-muted-foreground">暂无历史配置快照。</p>

    <ul v-else class="space-y-2">
      <li v-for="snap in snapshots" :key="snap.id" class="rounded-md border border-border p-2.5 space-y-1.5">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex items-center gap-1.5">
            <span class="rounded bg-muted px-1.5 py-0.5 font-medium">{{ sourceLabel[snap.source] }}</span>
            <strong>{{ snapshotLabel(snap) }}</strong>
            <span class="text-muted-foreground">{{ dateLabel(snap.createdAt) }}</span>
          </div>
          <div class="flex flex-wrap gap-1.5">
            <Button type="button" size="sm" variant="ghost" @click="expandedId = expandedId === snap.id ? null : snap.id">
              {{ expandedId === snap.id ? '收起详情' : '查看快照' }}
            </Button>
            <Button v-if="!readOnly" type="button" size="sm" variant="outline" :disabled="loading || busy" @click="openRollback(snap, $event)">
              <RotateCcw :size="12" aria-hidden="true" /><span>恢复到此版本</span>
            </Button>
            <Button v-if="!readOnly" type="button" size="sm" variant="ghost" class="text-destructive hover:text-destructive"
              :disabled="loading || busy" @click="openDelete(snap, $event)">
              删除
            </Button>
          </div>
        </div>
        <p class="text-muted-foreground">{{ snap.summary }}</p>
        <div v-if="expandedId === snap.id" class="rounded bg-muted/40 p-2 space-y-1">
          <p><strong>名称：</strong>{{ snap.snapshot.name }}<template v-if="snap.snapshot.title"> · {{ snap.snapshot.title }}</template></p>
          <p v-if="typeof snap.snapshot.settings.instruction === 'string'" class="whitespace-pre-wrap">
            <strong>指令：</strong>{{ snap.snapshot.settings.instruction || '（空）' }}
          </p>
          <details v-if="snap.snapshot.options && Object.keys(snap.snapshot.options.skills).length" class="text-xs">
            <summary class="cursor-pointer">技能来源记录 · {{ Object.keys(snap.snapshot.options.skills).length }}</summary>
            <p v-for="(choice,id) in snap.snapshot.options.skills" :key="id" class="break-all">
              {{ id }} · {{ choice.enabled ? '已选' : '停用或待核对' }} · {{ choice.fingerprint?.slice(0,12) || '未记录' }}
            </p>
          </details>
          <p v-if="targetKind === 'assistants'" class="wrap-anywhere">
            <strong>委派策略</strong> · {{ policyText(snap.snapshot.options?.delegation) }}
          </p>
          <p v-if="snap.snapshot.options?.guiControl">
            <strong>控制上限</strong> · {{ guiControlLevelShortLabels[snap.snapshot.options.guiControl.maxLevel] }}
          </p>
          <p v-if="snap.snapshot.options">
            <strong>单聊默认权限：</strong>{{ botPermissionLabels[snap.snapshot.options.permission] }}
            · <strong>工程目录规则：</strong>{{ Object.keys(snap.snapshot.options.folders).length }} 项
          </p>
        </div>
      </li>
    </ul>

    <Dialog :open="deleteDialogOpen" @update:open="!$event && closeDelete()">
      <DialogContent :show-close-button="false" @interact-outside.prevent @close-auto-focus="restoreHistoryFocus">
        <DialogHeader>
          <DialogTitle>删除配置快照？</DialogTitle>
          <DialogDescription v-if="deleteTarget">
            {{ snapshotLabel(deleteTarget) }}（{{ dateLabel(deleteTarget.createdAt) }}）的快照将永久删除，当前生效配置保持原样。
          </DialogDescription>
        </DialogHeader>
        <p v-if="deleteError" role="alert" class="text-xs text-destructive">{{ deleteError }}</p>
        <DialogFooter>
          <Button type="button" size="sm" variant="outline" autofocus :disabled="busy" @click="closeDelete">取消</Button>
          <Button type="button" size="sm" variant="destructive" :disabled="busy || readOnly" @click="confirmDelete">
            {{ busy ? '正在删除…' : '确认删除' }}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    <Dialog v-model:open="rollbackDialogOpen">
      <DialogContent class="sm:max-w-lg" @close-auto-focus="restoreHistoryFocus">
        <DialogHeader>
          <DialogTitle>核对恢复内容</DialogTitle>
          <DialogDescription>
            恢复前会保存当前配置。当前头像保持不变，待发送的编辑授权会失效。
          </DialogDescription>
        </DialogHeader>
        <div v-if="rollbackPreview" class="space-y-3 text-xs">
          <p>目标快照 · {{ snapshotLabel(rollbackPreview.snapshot) }}（{{ rollbackPreview.snapshot.summary }}）</p>
          <div v-if="targetKind === 'assistants'" class="space-y-1 wrap-anywhere">
            <p>委派策略 · {{ policyText(rollbackPreview.restoredDelegation) }}</p>
            <p v-if="rollbackPreview.snapshot.snapshot.options?.guiControl">
              控制上限 · {{ guiControlLevelShortLabels[rollbackPreview.snapshot.snapshot.options.guiControl.maxLevel] }}
            </p>
          </div>

          <div v-if="rollbackPreview.blockedReason" class="rounded border border-destructive/60 bg-destructive/10 p-2.5 text-destructive" role="alert">
            <strong>暂时无法恢复</strong> {{ rollbackPreview.blockedReason }}
          </div>

          <div v-if="rollbackPreview.warnings.length" class="rounded border border-amber-500/50 bg-amber-500/10 p-2.5 text-amber-800 dark:text-amber-200 space-y-1.5">
            <strong>请核对以下变化</strong>
            <ul class="list-disc pl-4 space-y-0.5">
              <li v-for="(w, idx) in rollbackPreview.warnings" :key="idx">{{ w }}</li>
            </ul>
            <div class="flex items-center gap-2 pt-1">
              <Checkbox id="rollback-warn-ack" :model-value="confirmWarnings" @update:model-value="confirmWarnings = $event === true" />
              <Label for="rollback-warn-ack" class="cursor-pointer text-xs font-medium">我已知悉上述依赖变化并确认继续恢复</Label>
            </div>
          </div>

          <div v-if="rollbackPreview.riskWarnings.length" class="rounded border border-amber-500/70 bg-amber-500/15 p-2.5 text-amber-900 dark:text-amber-200 space-y-1.5">
            <div class="flex items-center gap-1.5 font-semibold">
              <AlertTriangle :size="14" aria-hidden="true" /><span>恢复将扩大权限或范围</span>
            </div>
            <ul class="list-disc pl-4 space-y-0.5">
              <li v-for="(w, idx) in rollbackPreview.riskWarnings" :key="idx">{{ w }}</li>
            </ul>
            <div class="flex items-center gap-2 pt-1">
              <Checkbox id="rollback-risk-ack" :model-value="riskAck" @update:model-value="riskAck = $event === true" />
              <Label for="rollback-risk-ack" class="cursor-pointer text-xs font-medium">我已核对以上变化并同意扩大范围</Label>
            </div>
          </div>

          <p v-if="rollbackError" role="alert" class="text-destructive">{{ rollbackError }}</p>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" size="sm" :disabled="busy" @click="rollbackDialogOpen = false">取消</Button>
          <Button v-if="recheck && rollbackPreview" type="button" size="sm" :disabled="busy" @click="openRollback(rollbackPreview.snapshot)">
            重新核对
          </Button>
          <Button v-else
            type="button"
            size="sm"
            :disabled="
              busy || readOnly
              || !rollbackPreview
              || Boolean(rollbackPreview.blockedReason)
              || (rollbackPreview.requiresConfirm && !confirmWarnings)
              || (rollbackPreview.requiresRiskAck && !riskAck)
            "
            @click="confirmRollback"
          >
            确认恢复到此版本
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </section>
</template>
