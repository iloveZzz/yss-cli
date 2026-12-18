<script setup lang="ts">
import { useCreationProjects, type CreationTarget } from '../hooks/useCreationProjects'
import CreationProjectStatus from './CreationProjectStatus.vue'
import { computed, ref, useId, watch, onScopeDispose } from 'vue'
import { AlertTriangle, CheckCircle2, ChevronDown, ChevronRight, ExternalLink, Pencil, RotateCcw, Sparkles, XCircle } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Textarea } from '@/components/ui/textarea'
import SingleSelect, { type SingleSelectOption } from '@/components/SingleSelect.vue'
import { errorMessage } from '@/services/workbench'
import { channelFolderName, channelSeatCanEdit } from '@yss/protocol/contracts/bot-setup-scenarios.js'
import { botRuntimeLabel } from './bot-runtime-label'
import {
  applyBotSetupProposal,
  botPermissionLabels, botProfiles,
  dismissBotSetupProposal,
  dryRunBotSetupProposal,
  retryBotSetupReceipt,
  type AppliedSetupEntity,
  type BotSetupProposal,
  type BotRuntime,
  type SetupScenarioCatalogView,
  type SetupOperation,
} from '@/services/workbench-bots'
import BotAvatar from './BotAvatar.vue'
import BotAvatarPicker from './BotAvatarPicker.vue'

const props = defineProps<{
  proposal: BotSetupProposal
  scenarioCatalog?: SetupScenarioCatalogView | null
  guideRuntime?: BotRuntime
  readOnly?: boolean
}>()

const emit = defineEmits<{
  changed: []
  openEntity: [entity: AppliedSetupEntity]
  fillDraft: [text: string]
}>()

const differsFromGuide = computed(() => {
  const current = props.guideRuntime
  if (props.proposal.scenarioRequest?.perSeat || !current || !['pending', 'stale'].includes(props.proposal.status)) return false
  return props.proposal.operations.some(op => op.kind === 'create_assistant' && (
    op.runtime?.host !== current.host || op.runtime.model?.provider !== current.model?.provider ||
    op.runtime.model?.id !== current.model?.id || op.runtime.thinkingLevel !== current.thinkingLevel
  ))
})

const drawerId = useId()
const expanded = ref(false)
const profileSelectOptions: SingleSelectOption[] = Object.entries(botProfiles).map(([key, meta]) => ({
  value: key,
  label: meta.label,
}))
const templateId = computed(() => props.proposal.scenarioRequest?.channelTemplateId)
const createPermissionOptions: SingleSelectOption[] = [
  { value: 'readOnly', label: '仅工作区（只读）' },
  { value: 'requestEdit', label: '先询问' },
]
function permissionOptions(op: Extract<SetupOperation, { kind: 'create_assistant' | 'update_assistant' }>) {
  if (op.kind === 'update_assistant') return [{ value: '', label: '保持不变' }, ...createPermissionOptions]
  if (!templateId.value) return createPermissionOptions
  const channel = props.proposal.operations.find(item => item.kind === 'create_channel')
  return channelSeatCanEdit(templateId.value, op.scenarioId ?? '', op.profile ?? '', channel?.mainProjectId)
    ? [...createPermissionOptions, { value: 'fullAccess', label: '完全访问' }] : createPermissionOptions.slice(0, 1)
}
const riskAck = ref(false)
const dismissOpen = ref(false)
const dismissFeedback = ref('')
const busy = ref(false)
const error = ref('')
const notice = ref('')
const clientIdempotencyKey = ref(`prop_${props.proposal.id}_${crypto.randomUUID().slice(0, 8)}`)

// Path B tweak drawer state
const tweakOpen = ref(false)
const tweakItems = ref<Array<{ included: boolean; op: SetupOperation; referenceName?: string }>>([])
const tweakRiskWarnings = ref<string[]>([])
const tweakRequiresRiskAck = ref(false)
const tweakRiskAck = ref(false)
const tweakSyncNotice = ref('')
const tweakError = ref('')
const tweakDryRunBusy = ref(false)
let tweakCheck: AbortController | undefined
onScopeDispose(() => tweakCheck?.abort())

const statusBadge = computed(() => {
  switch (props.proposal.status) {
    case 'applied': return { label: '已应用', cls: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300' }
    case 'dismissed': return { label: '已暂不采用', cls: 'bg-muted text-muted-foreground' }
    case 'stale': return { label: '已过期需微调', cls: 'bg-amber-500/15 text-amber-700 dark:text-amber-300' }
    default: return { label: '待确认', cls: 'bg-primary/15 text-primary' }
  }
})

const canAct = computed(() =>
  !props.readOnly && (props.proposal.status === 'pending' || props.proposal.status === 'stale'),
)

const canOneClickApply = computed(() =>
  !props.readOnly
  && props.proposal.status === 'pending'
  && (!props.proposal.requiresRiskAck || riskAck.value),
)

function opTitle(op: SetupOperation): string {
  switch (op.kind) {
    case 'create_assistant': return `新建助手 · ${op.name}`
    case 'update_assistant': return `修改助手 · ${op.name || op.assistantId}`
    case 'create_channel': return `新建频道 · ${op.name}`
    case 'update_channel': return `修改频道 · ${op.name || op.channelId}`
    case 'create_folder': return `新建文件夹 · ${op.name}`
  }
}

function assistantLabel(id?: string) {
  return id && (props.scenarioCatalog?.activeAssistants.find(item => item.id === id)?.name ?? id)
}

function reuseDetail(id: string) {
  const member = props.scenarioCatalog?.activeAssistants.find(item => item.id === id)
  if (!canAct.value || !member?.runtime) return '保留原工具、权限和位置'
  return [botRuntimeLabel(member.runtime), member.runtime.thinkingLevel,
    member.permission && '原上限 ' + botPermissionLabels[member.permission], '原位置不变'].filter(Boolean).join(' · ')
}

function projectLabel(id?: string | null) {
  return id ? props.scenarioCatalog?.projects.find(item => item.id === id)?.name ?? '工程待核对' : '暂不绑定'
}

function seatLabel(ref: string) {
  return ref.startsWith('name:') ? ref.slice(5) : assistantLabel(ref.replace(/^id:/, ''))
}

function opSubtitle(op: SetupOperation): string {
  if (op.kind === 'create_assistant') {
    const profileLabel = botProfiles[op.profile ?? 'custom']?.label ?? op.profile ?? '自定义'
    const perm = op.permission === 'readOnly' ? '仅工作区（只读）' : botPermissionLabels[op.permission ?? 'readOnly']
    const binding = templateId.value || op.projectBindingId ? ' · ' + projectLabel(op.projectBindingId) : ''
    const runtime = op.runtime ? [botRuntimeLabel(op.runtime), op.runtime.thinkingLevel].filter(Boolean).join(' · ') : '默认宿主'
    const dirs = op.projectFolders?.length ? ` · 预设目录 ${op.projectFolders.length} 项（待核对关闭）` : ''
    return `${op.title ? op.title + ' · ' : ''}${profileLabel}${binding} · ${runtime} · ${perm}${dirs}`
  }
  if (op.kind === 'update_assistant') {
    const changes: string[] = []
    if (op.name) changes.push(`改名→${op.name}`)
    if (op.title !== undefined) changes.push(`称号`)
    if (op.profile) changes.push(`Profile→${op.profile}`)
    if (op.instruction !== undefined) changes.push('角色指令')
    if (op.permission) changes.push(`权限→${op.permission === 'requestEdit' ? '可申请编辑' : '仅只读'}`)
    if (op.enableSkills?.length) changes.push(`启用技能 ${op.enableSkills.length} 个`)
    if (op.projectFolders?.length) changes.push(`预设目录 ${op.projectFolders.length} 项（待核对关闭）`)
    if (op.folderId === null) changes.push('移回未分组')
    else if (op.folderId || op.folderName) changes.push(`移入文件夹 ${op.folderName || op.folderId}`)
    return `稳定 ID ${op.assistantId} · 调整：${changes.join('、') || '配置微调'}`
  }
  if (op.kind === 'create_channel') {
    const members = [...(op.memberIds ?? []).map(assistantLabel), ...(op.memberNames ?? [])]
    const answer = op.defaultAssistantName || assistantLabel(op.defaultAssistantId) || members[0] || '未定'
    const coordinator = op.coordinatorName || assistantLabel(op.coordinatorId) || answer
    return `${templateId.value ? '按专业分配 · ' : ''}成员 ${members.length} 位 · 答复 ${answer} · ${op.dedicatedCoordinator ? '专职协调' : '兼任协调'} ${coordinator}`
  }
  if (op.kind === 'update_channel') {
    return `稳定 ID ${op.channelId} · ${op.removeMemberIds?.length ? `移出 ${op.removeMemberIds.length} 人 · ` : ''}${op.instruction !== undefined ? '更新频道指令' : '调整频道配置'}`
  }
  return '左栏文件夹分组'
}

// Compute dangling batch-forward references inside tweak drawer
const danglingRefs = computed(() => {
  const createdAssistants = new Set<string>()
  const createdFolders = new Set<string>()
  const issues = new Map<number, string[]>()

  for (let i = 0; i < tweakItems.value.length; i += 1) {
    const item = tweakItems.value[i]!
    if (!item.included) continue
    const op = item.op
    const errs: string[] = []
    if ((op.kind === 'create_assistant' || op.kind === 'create_folder') && op.name.trim() !== item.referenceName) {
      errs.push('请填写未重复的名称，再核对成员引用。')
    }
    if (op.kind === 'create_folder') {
      createdFolders.add(op.name.trim().toLowerCase())
    } else if (op.kind === 'create_assistant') {
      if (op.folderName && !createdFolders.has(op.folderName.trim().toLowerCase())) {
        errs.push(`归属新建文件夹「${op.folderName}」已取消勾选或不存在`)
      }
      createdAssistants.add(op.name.trim().toLowerCase())
    } else if (op.kind === 'update_assistant') {
      if (op.folderName && !createdFolders.has(op.folderName.trim().toLowerCase())) {
        errs.push(`归属新建文件夹「${op.folderName}」已取消勾选或不存在`)
      }
    } else if (op.kind === 'create_channel') {
      if (op.folderName && !createdFolders.has(op.folderName.trim().toLowerCase())) {
        errs.push(`归属新建文件夹「${op.folderName}」已取消勾选或不存在`)
      }
      for (const m of op.memberNames ?? []) {
        if (!createdAssistants.has(m.trim().toLowerCase())) {
          errs.push(`成员「${m}」所属前序新建助手已取消勾选`)
        }
      }
      if (op.defaultAssistantName && !createdAssistants.has(op.defaultAssistantName.trim().toLowerCase())) {
        errs.push(`默认助手「${op.defaultAssistantName}」所属前序新建助手已取消勾选`)
      }
    } else if (op.kind === 'update_channel') {
      if (op.folderName && !createdFolders.has(op.folderName.trim().toLowerCase())) {
        errs.push(`归属新建文件夹「${op.folderName}」已取消勾选或不存在`)
      }
      for (const m of op.addMemberNames ?? []) {
        if (!createdAssistants.has(m.trim().toLowerCase())) {
          errs.push(`新增成员「${m}」所属前序新建助手已取消勾选`)
        }
      }
    }
    if (errs.length) issues.set(i, errs)
  }
  return issues
})

const includedTweakOps = computed(() => tweakItems.value.filter(it => it.included).map(it => it.op))
const effectiveOps = computed(() => tweakOpen.value ? includedTweakOps.value : props.proposal.operations)
const projects = useCreationProjects(() => {
  const targets: CreationTarget[] = []
  if (!canAct.value) return targets
  for (const op of effectiveOps.value) {
    if (op.kind === 'create_assistant') targets.push({ id: op.projectBindingId, label: op.name })
    if (op.kind === 'create_channel') {
      targets.push({ id: op.mainProjectId, label: op.name + ' · 主工程' })
      for (const [member, id] of Object.entries(op.memberProjects ?? {}))
        targets.push({ id, label: seatLabel(member) ?? '成员工程' })
    }
  }
  return targets
}, () => JSON.stringify([props.proposal.id, props.proposal.updatedAt, tweakOpen.value, effectiveOps.value]))

function openTweakDrawer() {
  tweakItems.value = props.proposal.operations.map(op => ({
    included: true,
    referenceName: 'name' in op ? op.name : undefined,
    op: JSON.parse(JSON.stringify(op)) as typeof op,
  }))
  tweakRiskWarnings.value = [...props.proposal.riskWarnings]
  tweakRequiresRiskAck.value = props.proposal.requiresRiskAck
  tweakRiskAck.value = riskAck.value
  tweakSyncNotice.value = ''
  tweakError.value = ''
  tweakOpen.value = true
}

function handleRenameOp(idx: number, nextName: string) {
  const item = tweakItems.value[idx]
  if (!item) return
  const op = item.op
  const prevName = item.referenceName
  if ('name' in op) op.name = nextName
  // Selecting all and typing a replacement can pass through an empty or duplicate name.
  // Keep references attached to the last unambiguous seat until the new name is usable.
  nextName = nextName.trim()
  if (!prevName || !nextName || prevName === nextName) return
  if (tweakItems.value.some((row, index) => index !== idx && row.op.kind === op.kind &&
    row.referenceName?.toLowerCase() === nextName.toLowerCase())) return
  item.referenceName = nextName
  if (templateId.value && op.kind === 'create_channel') {
    const folderIndex = tweakItems.value.findIndex(row => row.op.kind === 'create_folder')
    if (folderIndex >= 0) handleRenameOp(folderIndex, channelFolderName(nextName, props.scenarioCatalog?.folderNames ?? []))
  }

  let syncedCount = 0
  for (let j = idx + 1; j < tweakItems.value.length; j += 1) {
    const later = tweakItems.value[j]!.op
    if (op.kind === 'create_assistant') {
      if (later.kind === 'create_channel') {
        if (later.memberNames?.some(n => n === prevName)) {
          later.memberNames = later.memberNames.map(n => (n === prevName ? nextName : n))
          syncedCount++
        }
        if (later.coordinatorName === prevName) later.coordinatorName = nextName
        if (later.unassignedMemberRefs) later.unassignedMemberRefs = later.unassignedMemberRefs
          .map(ref => ref === 'name:' + prevName ? 'name:' + nextName : ref)
        if (later.memberProjects?.['name:' + prevName]) {
          later.memberProjects['name:' + nextName] = later.memberProjects['name:' + prevName]!
          delete later.memberProjects['name:' + prevName]
        }
        for (const example of later.suggestedCases ?? []) {
          if (!example.recipientRefs?.includes('name:' + prevName)) continue
          example.recipientRefs = example.recipientRefs.map(ref => ref === 'name:' + prevName ? 'name:' + nextName : ref)
          const priorPrompt = example.prompt
          example.prompt = priorPrompt.replaceAll('@' + prevName, () => '@' + nextName)
          if ('suggestedPrompts' in later && Array.isArray(later.suggestedPrompts)) {
            later.suggestedPrompts = later.suggestedPrompts.map(prompt => prompt === priorPrompt ? example.prompt : prompt)
          }
        }
        if (later.defaultAssistantName === prevName) {
          later.defaultAssistantName = nextName
          syncedCount++
        }
        if (later.memberDuties && prevName in later.memberDuties) {
          later.memberDuties[nextName] = later.memberDuties[prevName]!
          delete later.memberDuties[prevName]
        }
      } else if (later.kind === 'update_channel') {
        if (later.addMemberNames?.some(n => n === prevName)) {
          later.addMemberNames = later.addMemberNames.map(n => (n === prevName ? nextName : n))
          syncedCount++
        }
        if (later.coordinatorName === prevName) later.coordinatorName = nextName
        if (later.memberProjects?.['name:' + prevName]) {
          later.memberProjects['name:' + nextName] = later.memberProjects['name:' + prevName]!
          delete later.memberProjects['name:' + prevName]
        }
        for (const example of later.suggestedCases ?? []) {
          if (!example.recipientRefs?.includes('name:' + prevName)) continue
          example.recipientRefs = example.recipientRefs.map(ref => ref === 'name:' + prevName ? 'name:' + nextName : ref)
          const priorPrompt = example.prompt
          example.prompt = priorPrompt.replaceAll('@' + prevName, () => '@' + nextName)
          if ('suggestedPrompts' in later && Array.isArray(later.suggestedPrompts)) {
            later.suggestedPrompts = later.suggestedPrompts.map(prompt => prompt === priorPrompt ? example.prompt : prompt)
          }
        }
        if (later.defaultAssistantName === prevName) {
          later.defaultAssistantName = nextName
          syncedCount++
        }
      }
    } else if (op.kind === 'create_folder') {
      if ('folderName' in later && later.folderName === prevName) {
        later.folderName = nextName
        syncedCount++
      }
    }
  }
  if (syncedCount > 0) {
    tweakSyncNotice.value = `已自动同步更新同批次后序 ${syncedCount} 处对「${nextName}」的按名引用。`
  }
}

async function recalculateTweakRisks() {
  tweakCheck?.abort()
  tweakDryRunBusy.value = false
  tweakError.value = ''
  if (!tweakOpen.value || includedTweakOps.value.length === 0 || danglingRefs.value.size > 0) return
  const controller = new AbortController()
  tweakCheck = controller
  tweakDryRunBusy.value = true
  try {
    const res = await dryRunBotSetupProposal({
      summary: props.proposal.summary,
      operations: includedTweakOps.value,
    }, props.proposal.id, controller.signal)
    if (controller.signal.aborted) return
    tweakRiskWarnings.value = res.riskWarnings
    tweakRequiresRiskAck.value = res.requiresRiskAck
    if (!res.requiresRiskAck) tweakRiskAck.value = false
  } catch (err) {
    if (!controller.signal.aborted) tweakError.value = errorMessage(err)
  } finally {
    if (!controller.signal.aborted) tweakDryRunBusy.value = false
  }
}

watch([includedTweakOps, tweakOpen], (_, [, wasOpen]) => {
  if (wasOpen && tweakOpen.value) tweakRiskAck.value = false
  void recalculateTweakRisks()
}, { deep: true })

async function handleOneClickApply() {
  if (!canOneClickApply.value || busy.value || projects.blocked) return
  projects.start()
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    const res = await applyBotSetupProposal(props.proposal.id, {
      idempotencyKey: clientIdempotencyKey.value,
      riskAcknowledged: riskAck.value,
      projectConfirmations: projects.confirmations,
    })
    notice.value = res.requireNewChatHint
      ? '配置提案已原子落盘（未自动运行模型）。指令或技能已变化，建议新建单聊以干净生效。'
      : '配置提案已原子落盘（未自动运行模型）。'
    emit('changed')
  } catch (err) {
    projects.failed(err)
    error.value = errorMessage(err)
    emit('changed')
  } finally {
    projects.stop()
    busy.value = false
  }
}

async function handleTweakSubmit() {
  if (busy.value || projects.blocked || tweakDryRunBusy.value || includedTweakOps.value.length === 0 || danglingRefs.value.size > 0) return
  if (tweakRequiresRiskAck.value && !tweakRiskAck.value) {
    tweakError.value = '请先勾选「我已核对以上权限/范围变更风险」。'
    return
  }
  projects.start()
  busy.value = true
  tweakError.value = ''
  try {
    const res = await applyBotSetupProposal(props.proposal.id, {
      idempotencyKey: clientIdempotencyKey.value,
      riskAcknowledged: tweakRiskAck.value,
      projectConfirmations: projects.confirmations,
      operationsOverride: includedTweakOps.value,
    })
    tweakOpen.value = false
    notice.value = res.requireNewChatHint
      ? '微调后的配置已原子落盘（预设工程目录保持待核对关闭，未自动运行模型）。建议新建单聊干净生效。'
      : '微调后的配置已原子落盘（未自动运行模型）。'
    emit('changed')
  } catch (err) {
    projects.failed(err)
    tweakError.value = errorMessage(err)
    emit('changed')
  } finally {
    projects.stop()
    busy.value = false
  }
}

async function handleDismiss() {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    await dismissBotSetupProposal(props.proposal.id, {
      ...(dismissFeedback.value.trim() ? { feedback: dismissFeedback.value.trim() } : {}),
    })
    dismissOpen.value = false
    notice.value = '已标记「暂不采用」并写入只读回执（绝不自动运行模型）。'
    emit('changed')
  } catch (err) {
    error.value = errorMessage(err)
  } finally {
    busy.value = false
  }
}

async function handleRetryReceipt() {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    await retryBotSetupReceipt(props.proposal.id)
    notice.value = '已补写只读回执记录。'
    emit('changed')
  } catch (err) {
    error.value = errorMessage(err)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <article class="my-2 rounded-lg border border-border bg-card p-3.5 text-xs shadow-xs" :aria-label="`配置提案：${proposal.summary}`">
    <header class="flex flex-wrap items-center justify-between gap-2">
      <div class="flex items-center gap-2">
        <Sparkles :size="15" class="text-primary" aria-hidden="true" />
        <strong class="text-sm">配置变更提案</strong>
        <span class="rounded px-1.5 py-0.5 font-medium" :class="statusBadge.cls">{{ statusBadge.label }}</span>
        <span v-if="proposal.appliedAt" class="text-muted-foreground">历史记录 · {{ new Date(proposal.appliedAt).toLocaleString() }}</span>
      </div>
      <span class="text-muted-foreground">{{ proposal.operations.length }} 项原子操作</span>
    </header>

    <p class="mt-2 text-sm font-medium">{{ proposal.summary }}</p>

    <p v-if="differsFromGuide" role="status" class="mt-2 rounded bg-muted px-2.5 py-2">
      顶部选择与本提案不同。确认应用将使用卡片中的 Agent 和模型。如需使用顶部选择，请重新生成提案。
    </p>

    <!-- Advisory notes (unready host / skill drift) -->
    <div v-if="proposal.advisoryNotes.length" class="mt-2 rounded border border-border/70 bg-muted/40 p-2 text-muted-foreground">
      <p v-for="(note, idx) in proposal.advisoryNotes" :key="idx">{{ note }}</p>
    </div>

    <!-- In-flight notice -->
    <p v-if="proposal.inFlightNotice && proposal.status === 'pending'" class="mt-2 rounded bg-muted/60 px-2.5 py-1.5 text-muted-foreground">
      提示：{{ proposal.inFlightNotice }}
    </p>

    <!-- Stale reasons -->
    <div v-if="proposal.status === 'stale' && proposal.staleReasons.length" class="mt-2 rounded border border-amber-500/50 bg-amber-500/10 p-2 text-amber-800 dark:text-amber-200" role="alert">
      <strong>配置基线已变化，需微调后重新应用：</strong>
      <ul class="mt-1 list-disc pl-4">
        <li v-for="(reason, idx) in proposal.staleReasons" :key="idx">{{ reason }}</li>
      </ul>
      <p v-if="proposal.staleUnrecoverable" class="mt-1 font-medium">唯一目标已被归档或删除，无法修复应用，请点击「暂不采用」关闭卡片。</p>
    </div>

    <!-- Automatic Risk Warning Banner (FR-03.2) -->
    <div
      v-if="proposal.requiresRiskAck && (proposal.status === 'pending' || proposal.status === 'stale')"
      class="mt-2 rounded border border-amber-500/60 bg-amber-500/10 p-2.5 text-amber-900 dark:text-amber-200"
      role="region"
      aria-label="权限与范围变更风险警示"
    >
      <div class="flex items-center gap-1.5 font-semibold">
        <AlertTriangle :size="14" aria-hidden="true" />
        <span>高风险权限 / 范围变更警示</span>
      </div>
      <ul class="mt-1 list-disc space-y-0.5 pl-4">
        <li v-for="(warn, idx) in proposal.riskWarnings" :key="idx">{{ warn }}</li>
      </ul>
      <div v-if="!readOnly" class="mt-2 flex items-center gap-2">
        <Checkbox
          :id="`prop-risk-${proposal.id}`"
          :model-value="riskAck"
          @update:model-value="riskAck = $event === true"
        />
        <Label :for="`prop-risk-${proposal.id}`" class="cursor-pointer text-xs font-medium">
          我已核对以上权限/范围变更风险
        </Label>
      </div>
    </div>

    <!-- Operations list summary -->
    <ul class="mt-2.5 space-y-1.5">
      <li v-for="(op, idx) in proposal.operations" :key="idx" class="rounded border border-border/70 bg-background/60 p-2">
        <div class="flex items-center gap-2">
          <BotAvatar v-if="op.kind === 'create_assistant' && op.avatar" :avatar="op.avatar" :size="24" />
          <div class="min-w-0 flex-1">
            <div class="font-medium">{{ idx + 1 }}. {{ opTitle(op) }}</div>
            <div class="text-muted-foreground [overflow-wrap:anywhere]">{{ opSubtitle(op) }}</div>
            <template v-if="op.kind === 'create_channel'">
              <p>主工程 · {{ projectLabel(op.mainProjectId) }} · {{ op.channelReadOnly ? '频道只读' : !op.mainProjectId ? '仅本次材料' : '协作事项写入需另行授权' }}</p>
              <template v-if="templateId">
                <p v-for="id in op.memberIds" :key="id">复用 · {{ assistantLabel(id) }} · {{ reuseDetail(id) }}</p>
              </template>
              <p v-for="(pid, refId) in op.memberProjects" :key="refId">{{ seatLabel(refId) }} · {{ projectLabel(pid) }}（频道指定）</p>
              <p v-for="refId in op.unassignedMemberRefs" :key="refId">{{ seatLabel(refId) }} · 工程未分配（只读）</p>
              <p v-if="op.starterCaseId" class="font-medium">首条草稿 · {{ op.suggestedCases?.find(item => item.caseId === op.starterCaseId)?.title }}（不会自动发送）</p>
            </template>
          </div>
        </div>
        <div v-if="expanded" class="mt-2 space-y-1 border-t border-border/50 pt-1.5 text-muted-foreground">
          <p v-if="'instruction' in op && op.instruction" class="whitespace-pre-wrap"><strong>指令：</strong>{{ op.instruction }}</p>
          <template v-if="op.kind === 'create_assistant' || op.kind === 'update_assistant'">
            <p v-for="sid in op.kind === 'create_assistant' ? op.skills : op.enableSkills" :key="sid">
              {{ sid }} · {{ op.manualSkills?.includes(sid) ? '仅手动' : '自动' }} · {{ op.skillVersions?.[sid]?.slice(0,10) || '版本待核对' }}
            </p>
            <p v-if="op.kind === 'create_assistant' && op.pendingSkills?.length">待指定来源 {{ op.pendingSkills.join('、') }}</p>
          </template>
          <p v-if="op.kind === 'create_assistant' && op.suggestedPrompts?.length"><strong>首条任务建议：</strong>{{ op.suggestedPrompts.join(' / ') }}</p>
          <p v-if="op.kind === 'create_channel' && op.purpose"><strong>频道用途：</strong>{{ op.purpose }}</p>
          <p v-if="op.kind === 'create_channel' && op.suggestedPrompts?.length"><strong>频道示例任务：</strong>{{ op.suggestedPrompts.join(' / ') }}</p>
        </div>
      </li>
    </ul>

    <Button type="button" size="sm" variant="ghost" class="mt-1.5 h-7 px-2 text-xs text-muted-foreground" @click="expanded = !expanded">
      <component :is="expanded ? ChevronDown : ChevronRight" :size="13" aria-hidden="true" />
      <span>{{ expanded ? '收起完整指令与技能明细' : '展开完整指令与技能明细' }}</span>
    </Button>

    <CreationProjectStatus v-if="canAct && !tweakOpen" class="mt-2" :check="projects" :busy="busy" />
    <!-- Pending / Stale actions (hidden in DSH read-only) -->
    <div v-if="canAct" class="mt-2.5 flex flex-wrap items-center gap-2 border-t border-border/60 pt-2.5">
      <Button
        v-if="proposal.status === 'pending'"
        type="button"
        size="sm"
        :disabled="busy || projects.blocked || !canOneClickApply"
        @click="handleOneClickApply"
      >
        <CheckCircle2 :size="14" aria-hidden="true" />
        <span>{{ projects.label('确认应用', '应用') }}</span>
      </Button>
      <Button
        v-if="!proposal.staleUnrecoverable"
        type="button"
        size="sm"
        variant="outline"
        :disabled="busy"
        @click="openTweakDrawer"
      >
        <Pencil :size="13" aria-hidden="true" />
        <span>微调后应用</span>
      </Button>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        :disabled="busy"
        @click="dismissOpen = !dismissOpen"
      >
        <XCircle :size="13" aria-hidden="true" />
        <span>暂不采用</span>
      </Button>
    </div>

    <!-- Dismiss feedback box -->
    <div v-if="dismissOpen && canAct" class="mt-2 space-y-2 rounded border border-border bg-muted/30 p-2.5">
      <Label :for="`prop-dismiss-${proposal.id}`" class="text-xs">可选修改意见（仅写只读系统回执，绝不自动运行模型）</Label>
      <Input :id="`prop-dismiss-${proposal.id}`" v-model="dismissFeedback" maxlength="1000" placeholder="例如：名字太长，换成精简版" />
      <div class="flex justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" @click="dismissOpen = false">取消</Button>
        <Button type="button" size="sm" variant="secondary" :disabled="busy" @click="handleDismiss">确认暂不采用</Button>
      </div>
    </div>

    <!-- Applied entities direct links (FR-03.3) -->
    <div v-if="proposal.status === 'applied' && proposal.appliedEntities.length" class="mt-2.5 space-y-1.5 border-t border-border/60 pt-2.5">
      <div class="font-medium text-emerald-700 dark:text-emerald-300">已落盘对象（零自动模型调用）</div>
      <div class="flex flex-wrap gap-1.5">
        <template v-for="ent in proposal.appliedEntities" :key="`${ent.kind}-${ent.id}`">
          <Button
            v-if="(ent.kind === 'assistant' || ent.kind === 'channel') && ent.lifecycleState !== 'deleted'"
            type="button"
            size="sm"
            variant="outline"
            :disabled="!ent.conversationId"
            @click="emit('openEntity', ent)"
          >
            <ExternalLink :size="12" aria-hidden="true" />
            <span>{{ ent.kind === 'assistant' ? '打开助手' : '打开频道' }}：{{ ent.name }}</span>
            <span v-if="ent.lifecycleState === 'archived'" class="ml-1 text-muted-foreground">（已归档）</span>
          </Button>
          <span v-else-if="ent.lifecycleState === 'deleted'" class="rounded bg-muted px-2 py-1 text-muted-foreground">
            {{ ent.name }}（已删除）
          </span>
          <span v-else class="rounded bg-muted px-2 py-1 text-muted-foreground">
            文件夹：{{ ent.name }}
          </span>
        </template>
      </div>
      <p v-if="proposal.requireNewChatHint" class="text-muted-foreground">提示：已修改指令或技能，建议在对应助手新建单聊以干净生效。</p>
    </div>

    <!-- Dismissed state quick fill & retry receipt (FR-03.4) -->
    <div v-if="proposal.status === 'dismissed'" class="mt-2 space-y-1.5 border-t border-border/60 pt-2 text-muted-foreground">
      <p v-if="proposal.dismissFeedback">修改意见：{{ proposal.dismissFeedback }}</p>
      <div v-if="!readOnly" class="flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          @click="emit('fillDraft', proposal.dismissFeedback ? `关于刚才的提案「${proposal.summary}」，请按以下意见调整：${proposal.dismissFeedback}` : `请重新调整提案「${proposal.summary}」：`)"
        >
          将修改意见填入输入框
        </Button>
        <Button
          v-if="proposal.receiptSyncState === 'failed'"
          type="button"
          size="sm"
          variant="ghost"
          :disabled="busy"
          @click="handleRetryReceipt"
        >
          <RotateCcw :size="12" aria-hidden="true" />
          <span>重试同步回执</span>
        </Button>
      </div>
    </div>

    <p v-if="error" role="alert" class="mt-2 text-destructive">{{ error }}</p>
    <p v-if="notice" role="status" class="mt-2 text-muted-foreground">{{ notice }}</p>

    <!-- Path B: Tweak & Apply Sheet (preserves readOnly default, syncs renames, catches dangling refs & 0-op block) -->
    <Sheet v-model:open="tweakOpen">
      <SheetContent class="setup-tweak-sheet w-full gap-0 overflow-hidden sm:max-w-xl">
        <SheetHeader class="shrink-0 border-b border-border px-4 pe-12 sm:px-6 sm:pe-12">
          <SheetTitle>微调后应用配置提案</SheetTitle>
          <SheetDescription>
            {{ templateId ? '频道、文件夹和新助手一起创建。修改频道名会同步更新文件夹名。' : '勾选要应用的配置项。' }}
            新增或放宽的工程目录保存为「待核对关闭」。应用提案只保存配置。
          </SheetDescription>
        </SheetHeader>

        <div class="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-4 py-4 text-xs sm:px-6">
          <p v-if="tweakSyncNotice" class="rounded bg-muted px-2.5 py-1.5 text-foreground" role="status">{{ tweakSyncNotice }}</p>
          <CreationProjectStatus :check="projects" :busy="busy" />
          <p v-if="includedTweakOps.length === 0" class="rounded bg-amber-500/15 px-2.5 py-1.5 text-amber-800 dark:text-amber-200" role="alert">
            已取消全部子操作，请至少保留 1 项子操作，或关闭抽屉改用「暂不采用」。
          </p>

          <div
            v-if="tweakRequiresRiskAck && includedTweakOps.length > 0"
            class="rounded border border-amber-500/60 bg-amber-500/10 p-2.5 text-amber-900 dark:text-amber-200"
          >
            <strong>动态风险重算警示</strong>
            <ul class="mt-1 list-disc pl-4">
              <li v-for="(w, i) in tweakRiskWarnings" :key="i">{{ w }}</li>
            </ul>
            <div class="mt-2 flex items-center gap-2">
              <Checkbox :id="`tweak-risk-${proposal.id}`" :disabled="tweakDryRunBusy || busy" :model-value="tweakRiskAck" @update:model-value="tweakRiskAck = $event === true" />
              <Label :for="`tweak-risk-${proposal.id}`" class="cursor-pointer text-xs font-medium">我已核对以上权限/范围变更风险</Label>
            </div>
          </div>

          <div
            v-for="(item, idx) in tweakItems"
            :key="idx"
            class="@container min-w-0 rounded-lg border bg-card"
            :class="danglingRefs.has(idx) ? 'border-destructive bg-destructive/5' : 'border-border'"
          >
            <div class="flex items-start gap-2 px-3 py-2.5" :class="{ 'border-b border-border': item.included }">
              <Checkbox :id="`${drawerId}-op-${idx}`" :model-value="item.included" :disabled="!!templateId" @update:model-value="item.included = $event === true" />
              <Label :for="`${drawerId}-op-${idx}`" class="min-w-0 cursor-pointer break-words leading-5">
                {{ idx + 1 }}. {{ opTitle(item.op) }}
              </Label>
            </div>

            <div v-if="danglingRefs.has(idx)" class="mx-3 mt-2 rounded bg-destructive/10 px-2 py-1 text-destructive" role="alert">
              <p v-for="(msg, mIdx) in danglingRefs.get(idx)" :key="mIdx">引用悬空：{{ msg }}</p>
            </div>

            <div v-if="item.included" class="grid gap-3 p-3 sm:p-4">
              <p v-if="item.op.kind === 'create_assistant' && item.op.runtime" class="text-muted-foreground [overflow-wrap:anywhere]">
                {{ botRuntimeLabel(item.op.runtime) }} · {{ projectLabel(item.op.projectBindingId) }}
              </p>
              <div v-if="'name' in item.op" class="grid gap-1">
                <Label :for="`${drawerId}-name-${idx}`">名称</Label>
                <Input :id="`${drawerId}-name-${idx}`" size="mini" :disabled="!!templateId && item.op.kind === 'create_folder'" :model-value="item.op.name ?? ''" @update:model-value="handleRenameOp(idx, String($event))" />
              </div>
              <div v-if="item.op.kind === 'create_assistant' || item.op.kind === 'update_assistant'" class="grid min-w-0 gap-3">
                <div class="grid gap-3 @min-[26rem]:grid-cols-2">
                  <div class="grid min-w-0 gap-1">
                    <Label :for="`${drawerId}-title-${idx}`">称号</Label>
                    <Input :id="`${drawerId}-title-${idx}`" v-model="item.op.title" size="mini" placeholder="例如：规格架构师" />
                  </div>
                  <div class="grid min-w-0 gap-1">
                    <Label :for="`${drawerId}-profile-${idx}`">角色类型</Label>
                    <SingleSelect
                      :id="`${drawerId}-profile-${idx}`"
                      :model-value="item.op.profile ?? ''"
                      :options="profileSelectOptions" :disabled="!!templateId"
                      size="mini"
                      class="w-full min-w-0"
                      @update:model-value="value => { if (item.op.kind === 'create_assistant' || item.op.kind === 'update_assistant') item.op.profile = value as typeof item.op.profile }"
                    />
                  </div>
                </div>
                <div v-if="item.op.kind === 'create_assistant' && item.op.avatar">
                  <span class="mb-1 block font-medium">头像</span>
                  <BotAvatarPicker :model-value="item.op.avatar" :occupied="[]" @update:model-value="item.op.avatar = $event" />
                </div>
                <div class="grid min-w-0 gap-1">
                  <Label :for="`${drawerId}-permission-${idx}`">工程权限上限</Label>
                  <SingleSelect
                    :id="`${drawerId}-permission-${idx}`"
                    :model-value="item.op.permission ?? (item.op.kind === 'create_assistant' ? 'readOnly' : '')"
                    :options="permissionOptions(item.op)" :disabled="permissionOptions(item.op).length === 1"
                    size="mini"
                    aria-label="工程权限上限"
                    class="w-full"
                    @update:model-value="value => { if (item.op.kind === 'create_assistant' || item.op.kind === 'update_assistant') item.op.permission = (value || undefined) as typeof item.op.permission }"
                  />
                </div>
                <div class="grid min-w-0 gap-1">
                  <Label :for="`${drawerId}-instruction-${idx}`">角色指令</Label>
                  <Textarea :id="`${drawerId}-instruction-${idx}`" v-model="item.op.instruction" rows="3" maxlength="32000" />
                </div>
              </div>
              <div v-if="item.op.kind === 'create_channel' || item.op.kind === 'update_channel'" class="grid min-w-0 gap-3">
                <div class="grid gap-1">
                  <Label :for="`${drawerId}-purpose-${idx}`">频道用途</Label>
                  <Input :id="`${drawerId}-purpose-${idx}`" v-model="item.op.purpose" size="mini" />
                </div>
                <div class="grid gap-1">
                  <Label :for="`${drawerId}-instruction-${idx}`">频道指令</Label>
                  <Textarea :id="`${drawerId}-instruction-${idx}`" v-model="item.op.instruction" rows="3" maxlength="32000" />
                </div>
              </div>
            </div>
          </div>
        </div>

        <SheetFooter class="mt-0 shrink-0 border-t border-border px-4 py-3 sm:px-6">
          <p v-if="tweakError" role="alert" class="max-h-24 overflow-auto text-xs break-words text-destructive">{{ tweakError }}</p>
          <div class="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="outline" size="xs" @click="tweakOpen = false">取消</Button>
            <Button
              type="button"
              size="xs"
              :disabled="busy || projects.blocked || tweakDryRunBusy || includedTweakOps.length === 0 || danglingRefs.size > 0 || (tweakRequiresRiskAck && !tweakRiskAck)"
              @click="handleTweakSubmit"
            >
              {{ projects.label('提交并应用', '应用') }}（{{ includedTweakOps.length }} 项）
            </Button>
          </div>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  </article>
</template>

<style scoped>
:global(.setup-tweak-sheet[data-slot='sheet-content']) {
  background-color: var(--brand-color-bg-container);
  background-image: none;
}
</style>
