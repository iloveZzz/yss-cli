<script setup lang="ts">
import { botPermissionLabels } from '@/services/workbench-bots'
import { ref, watch } from 'vue'
import { AlertTriangle, History, RotateCcw } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { dateLabel, errorMessage } from '@/services/workbench'
import {
  executeBotConfigRollback,
  listBotConfigHistory,
  previewBotConfigRollback,
  type BotConfigSnapshot,
  type BotRollbackPreview,
} from '@/services/workbench-bots'

const props = defineProps<{
  targetKind: 'assistants' | 'channels'
  targetId: string
  readOnly?: boolean
}>()

const emit = defineEmits<{ restored: [] }>()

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

const sourceLabel: Record<BotConfigSnapshot['source'], string> = {
  proposal: '对话提案',
  manual: '手工编辑',
  rollback: '一键回滚',
}

async function load() {
  if (!props.targetId) return
  loading.value = true
  error.value = ''
  try {
    const res = await listBotConfigHistory(props.targetKind, props.targetId)
    snapshots.value = res.items
  } catch (err) {
    error.value = errorMessage(err)
  } finally {
    loading.value = false
  }
}

watch([() => props.targetKind, () => props.targetId], () => {
  void load()
}, { immediate: true })

async function openRollback(snap: BotConfigSnapshot) {
  if (props.readOnly || busy.value) return
  busy.value = true
  rollbackError.value = ''
  confirmWarnings.value = false
  riskAck.value = false
  try {
    rollbackPreview.value = await previewBotConfigRollback(props.targetKind, props.targetId, snap.id)
    rollbackDialogOpen.value = true
  } catch (err) {
    error.value = errorMessage(err)
  } finally {
    busy.value = false
  }
}

async function confirmRollback() {
  if (!rollbackPreview.value || busy.value || rollbackPreview.value.blockedReason) return
  busy.value = true
  rollbackError.value = ''
  try {
    const res = await executeBotConfigRollback(props.targetKind, props.targetId, rollbackPreview.value.snapshot.id, {
      expectedVersion: rollbackPreview.value.currentVersion,
      confirmWarnings: confirmWarnings.value,
      riskAcknowledged: riskAck.value,
    })
    rollbackDialogOpen.value = false
    notice.value = res.requireNewChatHint
      ? `已恢复至修订 ${rollbackPreview.value.snapshot.revision}（当前独立头像未覆盖，待发送编辑授权已作废；指令或技能已变化，建议新建单聊干净生效）。`
      : `已恢复至修订 ${rollbackPreview.value.snapshot.revision}（当前独立头像未覆盖，待发送编辑授权已作废）。`
    await load()
    emit('restored')
  } catch (err) {
    rollbackError.value = errorMessage(err)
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
        <span>配置历史快照（最近 {{ snapshots.length }}/20 条）</span>
      </div>
      <Button type="button" size="sm" variant="ghost" :disabled="loading" @click="load">刷新</Button>
    </div>
    <p class="text-muted-foreground">
      每次非纯头像配置修改前自动留存快照；纯更换头像不入历史，回滚时绝不覆盖当前独立头像，并立即作废待发送编辑授权。
    </p>

    <p v-if="error" role="alert" class="text-destructive">{{ error }}</p>
    <p v-if="notice" role="status" class="bot-notice">{{ notice }}</p>
    <p v-if="!loading && !snapshots.length" class="text-muted-foreground">暂无历史配置快照。</p>

    <ul v-else class="space-y-2">
      <li v-for="snap in snapshots" :key="snap.id" class="rounded-md border border-border p-2.5 space-y-1.5">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex items-center gap-1.5">
            <span class="rounded bg-muted px-1.5 py-0.5 font-medium">{{ sourceLabel[snap.source] }}</span>
            <strong>修订 {{ snap.revision }}</strong>
            <span class="text-muted-foreground">{{ dateLabel(snap.createdAt) }}</span>
          </div>
          <div class="flex gap-1.5">
            <Button type="button" size="sm" variant="ghost" @click="expandedId = expandedId === snap.id ? null : snap.id">
              {{ expandedId === snap.id ? '收起详情' : '查看快照' }}
            </Button>
            <Button v-if="!readOnly" type="button" size="sm" variant="outline" :disabled="busy" @click="openRollback(snap)">
              <RotateCcw :size="12" aria-hidden="true" /><span>恢复到此版本</span>
            </Button>
          </div>
        </div>
        <p class="text-muted-foreground">{{ snap.summary }}</p>
        <div v-if="expandedId === snap.id" class="rounded bg-muted/40 p-2 space-y-1">
          <p><strong>名称：</strong>{{ snap.snapshot.name }}<template v-if="snap.snapshot.title"> · {{ snap.snapshot.title }}</template></p>
          <p v-if="typeof snap.snapshot.settings.instruction === 'string'" class="whitespace-pre-wrap">
            <strong>指令：</strong>{{ snap.snapshot.settings.instruction || '（空）' }}
          </p>
          <p v-if="snap.snapshot.options">
            <strong>权限上限：</strong>{{ botPermissionLabels[snap.snapshot.options.permission] }}
            · <strong>工程目录规则：</strong>{{ Object.keys(snap.snapshot.options.folders).length }} 项
          </p>
        </div>
      </li>
    </ul>

    <Dialog v-model:open="rollbackDialogOpen">
      <DialogContent class="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>核对配置历史回滚</DialogTitle>
          <DialogDescription>
            恢复操作本身将写入新快照支持二次撤销；不会覆盖当前独立头像，不会复活历史编辑授权。
          </DialogDescription>
        </DialogHeader>
        <div v-if="rollbackPreview" class="space-y-3 text-xs">
          <p>目标快照：修订 {{ rollbackPreview.snapshot.revision }}（{{ rollbackPreview.snapshot.summary }}）</p>

          <div v-if="rollbackPreview.blockedReason" class="rounded border border-destructive/60 bg-destructive/10 p-2.5 text-destructive" role="alert">
            <strong>无法回滚：</strong>{{ rollbackPreview.blockedReason }}
          </div>

          <div v-if="rollbackPreview.warnings.length" class="rounded border border-amber-500/50 bg-amber-500/10 p-2.5 text-amber-800 dark:text-amber-200 space-y-1.5">
            <strong>依赖与环境核验提醒：</strong>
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
              <AlertTriangle :size="14" aria-hidden="true" /><span>高风险权限/范围放宽警示</span>
            </div>
            <ul class="list-disc pl-4 space-y-0.5">
              <li v-for="(w, idx) in rollbackPreview.riskWarnings" :key="idx">{{ w }}</li>
            </ul>
            <div class="flex items-center gap-2 pt-1">
              <Checkbox id="rollback-risk-ack" :model-value="riskAck" @update:model-value="riskAck = $event === true" />
              <Label for="rollback-risk-ack" class="cursor-pointer text-xs font-medium">我已核对权限与工程目录放宽风险</Label>
            </div>
          </div>

          <p v-if="rollbackError" role="alert" class="text-destructive">{{ rollbackError }}</p>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" size="sm" @click="rollbackDialogOpen = false">取消</Button>
          <Button
            type="button"
            size="sm"
            :disabled="
              busy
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
