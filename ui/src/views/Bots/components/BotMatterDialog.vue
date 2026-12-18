<script setup lang="ts">
import { computed, nextTick, onScopeDispose, reactive, shallowRef, watch } from 'vue'
import { returnedInspections } from '@yss/protocol/contracts/bot-channel-plan.js'
import { pendingScope } from '@yss/protocol/contracts/bot-channel-activity.js'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { dateLabel, errorMessage } from '@/services/workbench'
import type { BotCatalog, Channel } from '@/services/workbench-bots'
import type { DelegationTreeNodeView } from '@/services/workbench-delegation'
import type { MatterCommand } from '@/services/workbench-matters'
import { listDeliveries, type DeliverySummary } from '@/services/workbench-delivery'
import { deliveryStatusLabel } from '@/features/bot-delivery'
import type { useBotMatters } from '../hooks/useBotMatters'
import { suggestTitle, withdrawable, checkLabels, formatVersions, matterDialogTitles, minutes, nameOf, scopeLabels, signoffLabels, type MatterDialog } from '../schemas/channel-matter'
import BotMatterChange from './BotMatterChange.vue'
import BotMatterReview from './BotMatterReview.vue'

const props = defineProps<{
  scopeIds?: string[]
  initialGoal?: string
  action: MatterDialog
  channel: Channel
  catalog: BotCatalog
  matters: ReturnType<typeof useBotMatters>
  nodes: DelegationTreeNodeView[]
}>()
const emit = defineEmits<{
  action: [action: MatterDialog]; close: []; accepted: [id: string]; trace: [traceId: string, id: string]; round: [id: string]
}>()
const origin = document.activeElement instanceof HTMLElement ? document.activeElement : undefined
const item = props.action === 'create' ? undefined : props.matters.current
const inspections = item && props.action === 'decision' ? returnedInspections(item) : []
const requested = item?.scopes.filter(s => pendingScope(item,s) && (!props.scopeIds || props.scopeIds.includes(s.id))) ?? []
const change = shallowRef<InstanceType<typeof BotMatterChange>>()
const initialHost = props.channel.settings.coordinatorId ?? props.channel.settings.defaultAssistantId
const changed = computed(() => item ? item.id !== props.matters.current?.id || item.version !== props.matters.current.version
  : initialHost !== (props.channel.settings.coordinatorId ?? props.channel.settings.defaultAssistantId))
const selectable = computed(() => (props.matters.canManage && (props.action !== 'approveScope' || !props.matters.uncertain))
  || (props.matters.canCoordinate && ['create','takeover','resume','summarize'].includes(props.action))
  || (props.matters.emergencyOnly && (props.action === 'takeover' || (props.matters.canStop && ['terminate','revokeInvite','revokeScope'].includes(props.action)))))
const inspecting = ['proof','trace'].includes(props.action)
const title = props.action === 'summarize' && item?.takenOver ? '手动汇总' : matterDialogTitles[props.action]
const confirmText: Partial<Record<MatterDialog, string>> = {
  keepGoal: item?.objective === 'clarifying' ? '只问可行性，保留原目标' : '保留原目标',
  narrowGoal: '确认仅保留定位', confirmSource: '已对照原件，确认适用项', finish: '仅核对现有结果',
  approveScope: item?.objective === 'phased' ? '确认方案并批准所列修改' : '确认所选范围', requestScope: '提交申请', revokeScope: '撤销所选许可', invite: '确认邀请并共享',
  renameMatter: '保存标题', sign: '确认签收', return: '确认退回', create: '建立事项', takeover: '确认接管', resume: '确认恢复', terminate: '确认终止',
}
const error = shallowRef('')
const errorField = shallowRef('')
const saving = shallowRef(false)
const preview = shallowRef(false)
const deliveries = shallowRef<DeliverySummary[]>([])
const loadingDeliveries = shallowRef(false)
const form = reactive({
  limitSharing: false, sharedFiles: '',
  displayTitle: item?.displayTitle ?? '', defer: false, goal: props.initialGoal || '', checks: '', readOnly: false, signoff: item?.signoff ?? 'default', assistant: '', reason: '', scope: '', impact: '',
  project: '', rounds: '', minutes: '', purpose: '', brief: '', expires: '', inviteId: '', deliveryId: '',
  selected: props.action === 'approveScope' && requested.length === 1 ? [requested[0]!.id] : [] as string[],
  versionName: '', version: '', dependsOn: props.action === 'evidence' ? Object.keys(item?.versions ?? {}) : [] as string[],
  files: '', exitJob: '', checkedExit: false, independent: false, checkId: '', environment: '', source: '', steps: '', actual: '', uncovered: '', outcome: '',
})
const assistants = computed(() => props.catalog.catalog.assistants.filter(bot => !bot.archived
  && (props.action === 'invite' ? !props.channel.settings.memberIds.includes(bot.id) && !item?.invitations.some(row => row.assistantId === bot.id && row.status === 'active')
    : props.channel.settings.memberIds.includes(bot.id) && bot.id !== item?.hostId)))
const writable = computed(() => props.matters.projectOptions.filter(option => option.canWrite && item?.projectId
  && item.plan?.confirmation !== 'required' && !item.plan?.steps.some(s => s.assistantId === option.assistantId
    && (s.projectChanged || s.projectId !== option.projectId || s.remaining || s.independent))))
const projectKey = (row: { assistantId: string; projectId: string; checkout: string }) => JSON.stringify([row.assistantId, row.projectId, row.checkout])
const target = computed(() => writable.value.find(row => projectKey(row) === form.project))
const project = (id: string) => props.catalog.projects.find(row => row.id === id)?.name || id
const changeNotice = computed(() => {
  const latest = props.matters.current
  if (props.action === 'sign' && latest && latest.id === item?.id) {
    const gap = latest.tasks.find(task => task.candidate === 'written' && task.validation?.checkedHead === null)
    if (gap?.projectId) return `${project(gap.projectId)} 的写回文件或验证凭据无法核实。请重新核对来源并复验。`
  }
  return '事项已变化。请关闭并重新核对后再确认。'
})
const name = (id: string) => nameOf(id, props.catalog.catalog.assistants)
const diagnosis = item?.checks.find(c => c.purpose === 'diagnosis')
const finding = item?.evidence.find(e => e.id === diagnosis?.evidenceId && !e.stale && !e.unavailable?.length)
const selectedCandidate = computed(() => item?.candidates?.find(d => d.id === form.deliveryId))
const selectableScopes = computed(() => props.action === 'approveScope' && props.scopeIds ? requested : item?.scopes.filter(scope => props.action === 'withdrawScope'
  ? withdrawable(item,scope) : props.action === 'revokeScope'
  ? scope.status === 'approved' : scope.status === 'approved' || requested.includes(scope)) ?? [])
const availableEvidence = computed(() => item?.evidence.filter(e => !e.stale && (!preview.value || form.selected.includes(e.id))))
const canReject = computed(() => props.action === 'approveScope' && !saving.value && !changed.value && selectable.value)
const canWithdraw = computed(() => canReject.value && item && form.selected.length > 0 &&
  form.selected.every(id => item.scopes.some(s => s.id === id && withdrawable(item,s))))
const load = new AbortController()
onScopeDispose(() => load.abort())
if (props.action === 'linkDelivery' && !item?.deliveryAmbiguous) {
  loadingDeliveries.value = true
  void listDeliveries(undefined, load.signal).then(rows => {
    deliveries.value = rows.filter(row => !item?.deliveries.some(linked => linked.id === row.id))
  }).catch(cause => { if (!load.signal.aborted) error.value = errorMessage(cause) })
    .finally(() => { loadingDeliveries.value = false })
}

watch(() => form.versionName, value => {
  if (props.action === 'confirmSource') { form.selected = []; form.source = '' }
  const current = item?.versionDependencies[value.trim()]
  form.dependsOn = Array.isArray(current) ? [...current] : []
})
function toggle(list: string[], value: string, enabled: boolean | 'indeterminate') {
  const index = list.indexOf(value)
  if (enabled === true && index < 0) list.push(value)
  if (enabled !== true && index >= 0) list.splice(index, 1)
}

function invalid(field: string, message: string): never {
  errorField.value = field
  void nextTick(() => document.getElementById('matter-' + field)?.focus())
  throw new Error(message)
}
function required(value: string, field: string, message: string) {
  return value.trim() || invalid(field, message)
}

function selectedVersions() {
  const keys = new Set(form.dependsOn)
  for (const key of keys) for (const parent of item?.versionDependencies[key] ?? []) keys.add(parent)
  return Object.fromEntries(Object.entries(item?.versions ?? {}).filter(([key]) => keys.has(key)))
}

function buildCommand(reject: boolean, withdraw: boolean): MatterCommand {
  const action = withdraw ? 'withdrawScope' : reject ? 'rejectScope' : props.action
  const requestId = crypto.randomUUID()
  const checks = form.checks.split('\n').map(line => line.trim()).filter(Boolean)
  if (action === 'create') {
    const goal = required(form.goal, 'goal', '请填写事项目标。')
    return { action, requestId, goal, displayTitle: form.displayTitle.trim() || undefined, signoff: form.signoff, readOnly: form.readOnly, checks: checks.length ? checks : undefined }
  }
  if (!item || changed.value) throw new Error('事项已变化，请重新核对。')
  const base = { requestId, matterId: item.id, version: item.version }
  if (change.value) return change.value.build(requestId)
  switch (action) {
    case 'renameMatter': return { ...base, action, displayTitle: required(form.displayTitle, 'title', '请填写显示标题。') }
    case 'withdrawScope':
      if (!form.selected.length) invalid('choices', '请选择非必要动作。')
      return { ...base, action, scopeIds: form.selected, reason: required(form.reason, 'reason', '请说明撤回为何不影响验收。') }
    case 'confirmSource': {
      const name = required(form.versionName, 'versionName', '请选择已登记版本。')
      if (!form.selected.length) invalid('choices', '请勾选原件适用的检查项。')
      return { ...base, action, name, value: item.versions[name]!, source: required(form.source,'source','请指定可读原件。'), checkIds: form.selected }
    }
    case 'independentGoal': return { ...base, action, goal: required(form.goal, 'goal', '请说明业务对象和独立目标。') }
    case 'verifySources': case 'finish': case 'unlockRepair': case 'narrowGoal': case 'keepGoal':
    case 'takeover': case 'resume': case 'terminate': case 'sign': return { ...base, action }
    case 'reconcileStop':
      if (!form.checkedExit) invalid('checkedExit', '请先核对该轮次确已退出。')
      return { ...base, action, jobId: required(form.exitJob, 'exitJob', '请选择已核对的轮次。') }
    case 'summarize': return { ...base, action, manual: item.takenOver }
    case 'handover': return { ...base, action, hostId: required(form.assistant,'assistant','请选择新主持。') }
    case 'budget': {
      if ((!form.rounds && !form.minutes) || [form.rounds,form.minutes].some(n => n && (!Number.isSafeInteger(Number(n)) || Number(n) <= 0)))
        invalid('rounds','请填写正整数轮次或分钟数，未追加的项目留空。')
      return { ...base, action, addRounds: Number(form.rounds) || undefined, addMinutes: Number(form.minutes) || undefined }
    }
    case 'decision': return form.selected.length && inspections.length
      ? { ...base, action, continueLocated: form.selected, reason: form.reason.trim() || '已核对所选成员的定位结果，按原许可继续。' }
      : { ...base, action, reason: required(form.reason,'reason','请补充处理决定。') }
    case 'signoff': return { ...base, action, signoff: form.signoff }
    case 'return':
      if (!form.selected.length) invalid('choices','请选择需要复验的项目。')
      return { ...base, action, checkIds: form.selected, reason: required(form.reason,'reason','请说明退回原因。') }
    case 'invite': {
      const assistantId = required(form.assistant,'assistant','请选择频道外专家。')
      const purpose = required(form.purpose,'purpose','请填写邀请目的。')
      const brief = required(form.brief,'brief','请填写任务简报。')
      if (!(Date.parse(form.expires) > Date.now())) invalid('expires','请选择未来的有效期。')
      return { ...base, action, assistantId, purpose, brief, evidenceIds: form.selected, expiresAt: new Date(form.expires).toISOString() }
    }
    case 'revokeInvite': return { ...base, action, invitationId: required(form.inviteId,'inviteId','请选择邀请。') }
    case 'requestScope': {
      const row = target.value
      if (!row) return invalid('project','请选择执行者、工程和检出。')
      const scope = required(form.scope,'scope','请填写一个相对文件或目录。')
      if (/^\/|(?:^|\/)\.{1,2}(?:\/|$)|[\\*?]/.test(scope)) invalid('scope','请使用工程内的相对文件或以 / 结尾的目录。')
      return { ...base, action, assistantId: row.assistantId, projectId: row.projectId, checkout: row.checkout,
        scope, impact: required(form.impact,'impact','请说明修改动作和影响。') }
    }
    case 'approveScope': case 'rejectScope': case 'revokeScope':
      if (!form.selected.length) invalid('choices','请至少选择一项范围。')
      if (props.action === 'approveScope' && form.selected.some(id => !requested.some(s => s.id === id)))
        invalid('choices','申请范围已变化，请重新核对。')
      return { ...base, action, scopeIds: form.selected, defer: action === 'approveScope' && form.defer || undefined,
        sharedFiles: action === 'approveScope' && form.limitSharing ? form.sharedFiles.split('\n').map(line => line.trim()).filter(Boolean) : undefined,
        signoff: action === 'approveScope' ? form.signoff : undefined }
    case 'checks':
      if (!checks.length) invalid('checks','请填写至少一条验收条件。')
      return { ...base, action, checks }
    case 'linkDelivery': return { ...base, action, deliveryId: required(form.deliveryId,'deliveryId','请选择原交付。') }
    case 'version': {
      const name = required(form.versionName,'versionName','请填写工程或成果名称。')
      if (name === 'prototype' || Object.hasOwn(Object.prototype, name)) invalid('versionName', '名称与系统保留字冲突，请换一个名称。')
      return { ...base, action, name, value: required(form.version,'version','请填写采用版本。'), dependsOn: form.dependsOn }
    }
    case 'evidence':
      if (!Object.keys(item.versions).length) invalid('versions','请先登记采用版本。')
      if (!form.dependsOn.length) invalid('versions','请勾选本项实际采用的版本。')
      if (!form.checkId) invalid('checkId','请选择验收条件。')
      if (!form.outcome) invalid('outcome','请选择实测结果。')
      return { ...base, action, checkId: form.checkId, passed: form.outcome === 'passed', actual: required(form.actual,'actual','请填写实测情况。'),
        source: required(form.source,'source','请填写证据来源。'), environment: required(form.environment,'environment','请填写验证环境。'),
        steps: required(form.steps,'steps','请填写操作步骤。'), versions: selectedVersions(), independent: form.independent,
        files: form.files.split('\n').map(line => line.trim()).filter(Boolean).map(line => {
          const i = line.indexOf(':')
          if (i < 1 || !line.slice(i+1).trim()) invalid('files','每行填写工程 ID、英文冒号和相对路径。')
          return { projectId: line.slice(0,i).trim(), path: line.slice(i+1).trim() }
        }),
        dependsOn: form.dependsOn, uncovered: form.uncovered }
    default: throw new Error('当前仅可查看。')
  }
}

async function submit(reject = false, withdraw = false) {
  if (!selectable.value || saving.value || (reject && !canReject.value)) return
  error.value = errorField.value = ''
  try {
    const command = buildCommand(reject,withdraw)
    if (command.action === 'invite' && !preview.value) { preview.value = true; return }
    saving.value = true
    const accepted = await props.matters.submit(command)
    emit('accepted', accepted.id)
  } catch (cause) { error.value = errorMessage(cause) }
  finally { saving.value = false }
}

async function verify() {
  const receipt = await props.matters.refresh(true)
  if (receipt?.state === 'accepted') emit('accepted', receipt.matterId ?? item?.id ?? '')
  else if (receipt?.state === 'notAccepted') error.value = '原操作未受理，请核对后重新提交。'
}

function focusBack(event: Event) {
  event.preventDefault()
  const target = origin?.isConnected && origin.getClientRects().length ? origin : document.getElementById('matter-channel')
  target?.focus({ preventScroll: true })
}
const dialogOpen = shallowRef(true)
</script>

<template>
  <Dialog :open="dialogOpen" @update:open="value => { if (!saving) dialogOpen = value }">
    <DialogContent class="matter-dialog sm:max-w-xl" :data-action="action" :show-close-button="!saving" @close-auto-focus="if (!dialogOpen) emit('close'); focusBack($event)">
      <DialogHeader class="pe-6">
        <DialogTitle>{{ title }}</DialogTitle>
        <DialogDescription>{{ item ? '当前事项 · ' + item.id.slice(0,8) : channel.settings.name + ' · 由 ' + name(initialHost) + ' 主持' }}</DialogDescription>
      </DialogHeader>
      <form class="matter-dialog-form" novalidate :aria-busy="saving" @submit.prevent="submit()">
        <div class="matter-dialog-body grid content-start gap-3 px-1 py-1 text-[13px]" :inert="saving || (!inspecting && !!matters.pending)">
          <BotMatterChange v-if="item && ['reviewWrites','addRepair','requireSources','proposeSource','replaceSource','keepSource'].includes(action)"
            ref="change" :action="action" :name="name" :project="project" :matters="matters" @action="next => emit('action', next)" />
          <BotMatterReview v-if="item && ['sign','trace','proof','finish','verifySources','takeover','resume','handover','terminate','summarize'].includes(action)"
            :item="action === 'sign' && matters.current?.id === item.id ? matters.current : item"
            :nodes="nodes" :catalog="catalog" :mode="action === 'trace' ? 'trace' : action === 'proof' || action === 'sign' ? 'proof' : 'control'"
            @trace="(traceId, id) => emit('trace', traceId, id)" @round="id => emit('round', id)" />
          <template v-if="item && ['decision','unlockRepair','narrowGoal','keepGoal','independentGoal'].includes(action)">
            <div class="space-y-2 rounded-lg bg-muted/60 p-3">
              <p>当前目标 · {{ item.goal }}</p>
              <p v-if="item.proposedGoal">新要求 · {{ item.proposedGoal }}</p>
              <p v-for="gap in item.blockers" :key="gap" class="text-amber-800">{{ gap }}</p>
            </div>
            <fieldset v-if="inspections.length" class="grid gap-2">
              <legend>确认已完成的只读检查，交原成员继续实施</legend>
              <label v-for="row in inspections" :key="row.task.id" class="choice">
                <Checkbox :model-value="form.selected.includes(row.task.id)" @update:model-value="value => toggle(form.selected, row.task.id, value)" />
                <span class="min-w-0 break-words">{{ name(row.step.assistantId) }} · {{ row.scopes.map(s => s.scope).join('、') }}
                  <small class="block text-muted-foreground">退回原因 · {{ row.reason }}</small>
                </span>
              </label>
            </fieldset>
            <div v-if="action === 'decision'" class="flex flex-wrap gap-2">
              <Button v-if="item.objective === 'conflict'" type="button" variant="outline" @click="emit('action','unlockRepair')">核对只读限制</Button>
              <Button v-if="!item.readOnly || item.objective === 'phased'" type="button" variant="outline" @click="emit('action','requestScope')">补充授权</Button>
              <Button v-if="item.scopes.some(s => withdrawable(item!,s))" type="button" variant="outline" @click="emit('action','withdrawScope')">撤回非必要动作</Button>
              <Button v-if="['repair','phased','narrowing'].includes(item.objective || '')" type="button" variant="outline" @click="emit('action','narrowGoal')">调整目标</Button>
            </div>
            <Button v-if="action === 'unlockRepair'" type="button" variant="outline" @click="emit('action','narrowGoal')">维持只读，核对仅定位目标</Button>
            <p v-if="action === 'unlockRepair'">解除只读限制后追加实际修复与复验。仍需申请并批准具体修改范围。</p>
            <template v-if="action === 'narrowGoal'">
              <p v-for="check in item.checks" :key="check.id">{{ check.purpose === 'repair' || check.purpose === 'retest' || /修复|修好|复验|回归/.test(check.expected) ? '取消' : '保留' }} · {{ check.expected }}</p>
              <p>仍未确认修复 · {{ item.goal }}</p>
              <p>在途轮次 {{ item.rounds.filter(r => !r.endedAt).length }} · 已发生修改 {{ item.changedFiles.join('、') || '无' }}</p>
              <p>只验收定位结果，停止后续修改。既有 {{ item.changedFiles.length }} 处变更不会撤销，仍按约定签收。</p>
              <Button v-if="item.objective === 'narrowing'" type="button" variant="outline" @click="emit('action','keepGoal')">保留原修复目标</Button>
            </template>
            <p v-if="action === 'independentGoal'" class="hint">独立办理后，原许可失效，原检查留作历史。请重新明确验收条件。</p>
            <label v-if="action === 'independentGoal'" for="matter-goal">业务差异和独立目标<Textarea id="matter-goal" v-model="form.goal" placeholder="说明不同的业务对象、工程或交付范围" /></label>
          </template>
          <p v-if="action === 'keepGoal' && item?.objective === 'clarifying'">按原查因条件重新核对已收到的结论。不会启动修复或声称已修复。</p>
          <p v-if="action === 'finish'" class="hint">仅重判已有证据与回执，不新增派发，不追加预算。有修改时仍按原约定签收。</p>
          <p v-if="action === 'takeover'" class="hint">确认后暂停排队、派发、重试和自动汇总。已启动的轮次可以继续，原专项审批仍独立办理。独立交付继续运行。</p>
          <p v-else-if="action === 'resume'" class="hint">只接续未完成且有权的工作，保留已有结果和预算。缺少必要条件时维持暂停。</p>
          <p v-else-if="action === 'terminate'" class="hint">请求停止关联任务。退出未证实时将保持停止待核对。独立交付和已发生的修改不撤回。</p>
          <p v-else-if="action === 'sign'" class="hint">确认时重新核验，仅办结本事项，不发布。</p>
          <p v-else-if="action === 'summarize'" class="hint">{{ item?.takenOver ? '只手动汇总一次，保留接管状态和自动预算。' : '核对原发起人的接收进度，只接续缺失处理。自动汇总计入预算。' }}</p>
          <template v-if="action === 'reconcileStop'">
            <label for="matter-exitJob">待核对的直接轮次</label>
            <Select v-model="form.exitJob" @update:model-value="form.checkedExit = false">
              <SelectTrigger id="matter-exitJob" class="w-full"><SelectValue placeholder="选择已退出的轮次" /></SelectTrigger>
              <SelectContent>
                <SelectItem v-for="row in item?.rounds.filter(row => !row.delegationId && row.status === 'unverifiable')" :key="row.jobId" :value="row.jobId">
                  {{ name(row.assistantId) }} · {{ dateLabel(row.startedAt) }} · {{ row.jobId }}
                </SelectItem>
              </SelectContent>
            </Select>
            <label class="choice"><Checkbox id="matter-checkedExit" v-model="form.checkedExit" :disabled="!form.exitJob" />我已核对该轮次的实际执行进程，确认已经退出。</label>
            <p class="hint">仅核销所选轮次。其他直接轮次需逐个核对，子任务请到委派追踪核销。</p>
          </template>
          <template v-if="matters.canManage && (action === 'create' || action === 'renameMatter')">
            <label for="matter-title">显示标题{{ action === 'create' ? '（选填）' : '' }}</label>
            <Input id="matter-title" v-model="form.displayTitle" maxlength="32" placeholder="简短、易区分的名称" :aria-invalid="errorField === 'title'" />
            <div class="h-7 min-w-0">
              <Button v-if="suggestTitle(item?.goal || form.goal)" type="button" size="xs" variant="link" class="max-w-full p-0"
                @click="form.displayTitle = suggestTitle(item?.goal || form.goal)">
                <span class="truncate">采用建议标题「{{ suggestTitle(item?.goal || form.goal) }}」</span>
              </Button>
            </div>
            <template v-if="item">
              <p>仅修改显示标题，原始需求、审批依据和已授权范围保持不变。</p>
              <p class="max-h-32 overflow-auto whitespace-pre-wrap text-muted-foreground">{{ item.goal }}</p>
            </template>
          </template>
          <template v-if="action === 'create'">
            <label for="matter-goal">事项目标<Textarea id="matter-goal" v-model="form.goal" maxlength="32768" :aria-invalid="errorField === 'goal'" /></label>
            <label class="choice"><Checkbox v-model="form.readOnly" />限定只读，不申请修改</label>
            <p class="hint">仅建立事项。之后可在原事项发起工作，现有草稿保持原样。</p>
          </template>
          <label v-if="action === 'checks' || action === 'create'" for="matter-checks">验收条件{{ action === 'create' ? '（可稍后补充）' : '' }}
            <Textarea id="matter-checks" v-model="form.checks" placeholder="每行写一条预期结果" :aria-invalid="errorField === 'checks'" />
          </label>
          <template v-if="action === 'handover' || action === 'invite'">
            <p v-if="action === 'handover'" class="hint">只交接有权的资料和未完成工作。原发起人、回执接收者、私有记忆及一次性审批保持原归属。</p>
            <p v-if="preview">邀请 {{ name(form.assistant) }} · 有效至 {{ dateLabel(form.expires) }}</p>
            <div v-else class="grid gap-1.5">
              <label for="matter-assistant">{{ action === 'handover' ? '新主持' : '频道外专家' }}</label>
              <Select v-model="form.assistant">
                <SelectTrigger id="matter-assistant" class="w-full" :aria-invalid="errorField === 'assistant'"><SelectValue placeholder="请选择助手" /></SelectTrigger>
                <SelectContent><SelectItem v-for="bot in assistants" :key="bot.id" :value="bot.id">{{ name(bot.id) }}</SelectItem></SelectContent>
              </Select>
              <p v-if="!assistants.length">{{ action === 'invite' ? '没有未邀请的频道外专家。如需调整共享范围，请先撤销原邀请。' : '没有其他可选助手。' }}</p>
            </div>
          </template>
          <template v-if="action === 'invite'">
            <template v-if="!preview">
              <label for="matter-purpose">邀请目的<Input id="matter-purpose" v-model="form.purpose" size="lg" :aria-invalid="errorField === 'purpose'" /></label>
              <label for="matter-brief">任务简报<Textarea id="matter-brief" v-model="form.brief" :aria-invalid="errorField === 'brief'" /></label>
              <label for="matter-expires">有效至（本地时间）<Input id="matter-expires" v-model="form.expires" size="lg" type="datetime-local" :aria-invalid="errorField === 'expires'" /></label>
            </template>
            <template v-else>
              <p>目的 · {{ form.purpose }}</p><p class="whitespace-pre-wrap">共享简报 · {{ form.brief }}</p>
            </template>
            <p>{{ preview ? '将共享' : '选择共享证据' }} · {{ form.selected.length }} 份</p>
            <label v-for="entry in availableEvidence" :key="entry.id" class="choice">
              <Checkbox v-if="!preview" :model-value="form.selected.includes(entry.id)" @update:model-value="value => toggle(form.selected, entry.id, value)" />
              <span>{{ entry.expected }} · {{ formatVersions(entry.versions, project, false) }} · {{ entry.source }}
                <span v-if="preview" class="block whitespace-pre-wrap">{{ entry.environment }} · {{ entry.steps }} · {{ entry.actual }} · {{ entry.uncovered || '未说明未覆盖范围' }}</span>
              </span>
            </label>
            <p class="hint">专家可基于简报与选定证据答复和追问，不共享频道历史、工程权限或转派能力。撤销不能收回已发资料。</p>
          </template>
          <template v-if="action === 'revokeInvite'">
            <Select v-model="form.inviteId">
              <SelectTrigger id="matter-inviteId" aria-label="选择要撤销的邀请"><SelectValue placeholder="选择要撤销的邀请" /></SelectTrigger>
              <SelectContent><SelectItem v-for="row in item?.invitations.filter(row => row.status === 'active')" :key="row.id" :value="row.id">{{ name(row.assistantId) }} · {{ row.purpose }}</SelectItem></SelectContent>
            </Select>
            <p class="hint">撤销后停止后续共享和启动，已发出的资料无法收回。</p>
          </template>
          <template v-if="action === 'requestScope'">
            <label for="matter-project">执行者与目标工程</label>
            <Select v-model="form.project">
              <SelectTrigger id="matter-project" class="w-full" :aria-invalid="errorField === 'project'"><SelectValue placeholder="请选择执行者及实际工程" /></SelectTrigger>
              <SelectContent><SelectItem v-for="row in writable" :key="projectKey(row)" :value="projectKey(row)">{{ name(row.assistantId) }} · {{ row.projectName }}</SelectItem></SelectContent>
            </Select>
            <p v-if="target">检出 · {{ target.checkout }}</p>
            <p v-if="item?.plan?.confirmation === 'required'">请先返回事项卡，确认本版规则后再逐人申请写入。</p>
            <p v-else-if="!writable.length">当前没有允许申请修改的执行者和工程，请核对成员权限与工程绑定。</p>
            <label for="matter-scope">修改范围<Input id="matter-scope" v-model="form.scope" size="lg" placeholder="相对文件或以 / 结尾的目录" :aria-invalid="errorField === 'scope'" /></label>
            <label for="matter-impact">修改动作和影响<Textarea id="matter-impact" v-model="form.impact" :aria-invalid="errorField === 'impact'" /></label>
            <p class="hint">提交申请后仍需确认范围，本轮文件审批单独办理。</p>
          </template>
          <div v-if="action === 'approveScope' && item?.objective === 'phased'" class="space-y-1 rounded-lg bg-muted/60 p-3">
            <strong>定位原因 · {{ finding?.actual || '等待有效定位结论' }}</strong>
            <p>修复方案 · {{ selectableScopes.filter(s => form.selected.includes(s.id)).map(s => s.impact).join('；') || '请勾选所需修改' }}</p>
            <p class="hint">只批准勾选范围。其他工程保持原权限，本轮专项审批仍需单独办理。</p>
          </div>
          <fieldset v-if="action === 'approveScope' || action === 'revokeScope' || action === 'withdrawScope'" id="matter-choices" tabindex="-1" class="grid gap-2">
            <legend>仅处理勾选的工程和动作</legend>
            <label v-for="row in selectableScopes" :key="row.id" class="choice">
              <Checkbox :model-value="form.selected.includes(row.id) || (action === 'approveScope' && row.status === 'approved')"
                :disabled="action === 'approveScope' && row.status === 'approved'" @update:model-value="value => toggle(form.selected, row.id, value)" />
              <span><strong>{{ project(row.projectId) }} · {{ name(row.assistantId) }} · {{ scopeLabels[row.status] }}</strong>
                <span class="block">检出 {{ row.checkout }}</span>修改 {{ row.scope }} · {{ row.impact }}
                <span v-if="row.sharedFiles" class="block">下游共享 · {{ row.sharedFiles.join('、') || '不共享此范围的文件' }}</span></span>
            </label>
            <p class="hint">限定于本事项和上列检出。仅有事项许可时，仍需遵守每轮文件审批和实际工程权限。</p>
          </fieldset>
          <label v-if="canWithdraw || action === 'withdrawScope'" for="matter-reason">撤回原因（仅撤回时必填）
            <span class="hint">保留验收条件 · {{ item?.checks.map(c => c.expected).join('、') || '尚未明确' }}</span>
            <Textarea id="matter-reason" v-model="form.reason" placeholder="说明为何不影响本次验收。撤回后仍禁止写入。" />
          </label>
          <Button v-if="canWithdraw" type="button" variant="outline" @click="submit(false,true)">拒绝并撤回此动作</Button>
          <template v-if="action === 'budget' && item">
            <p>已用 {{ item.budget.usedRounds }} / {{ item.budget.maxRounds }} 轮 · {{ minutes(item.budget.usedActiveMs) }} / {{ minutes(item.budget.maxActiveMs) }} 分钟</p>
            <label for="matter-rounds">追加自动轮次<Input id="matter-rounds" v-model="form.rounds" type="number" min="1" size="lg" :aria-invalid="errorField === 'rounds'" /></label>
            <label for="matter-minutes">追加活跃分钟数<Input id="matter-minutes" v-model="form.minutes" type="number" min="1" size="lg" /></label>
            <p class="hint">至少追加一项。接管、权限与已用预算保持不变，无进展暂停还需补充决定或新证据。</p>
          </template>
          <template v-if="action === 'approveScope' && item?.plan">
            <label class="flex items-center gap-2 text-sm">
              <Checkbox v-model="form.limitSharing" />
              限定下游可读取的候选文件
            </label>
            <label v-if="form.limitSharing" for="matter-shared-files">共享文件
              <Textarea id="matter-shared-files" v-model="form.sharedFiles" placeholder="每行一个相对文件路径，如 docs/api/contract.json" />
              <span class="hint">每次选择同一成员在同一工程检出的范围。只共享明确列出的已验证变更，留空则本次不新增共享文件。</span>
            </label>
          </template>
          <label v-if="action === 'approveScope' && item?.plan" class="flex items-center gap-2 text-sm">
            <Checkbox v-model="form.defer" />
            仅保存本次许可，等待定时授权或手动恢复
          </label>
          <template v-if="['approveScope','signoff','create'].includes(action) && matters.canManage">
            <label for="matter-signoff">轻量事项签收方式</label>
            <Select v-model="form.signoff">
              <SelectTrigger id="matter-signoff" class="w-full"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem v-for="(label,key) in signoffLabels" :key="key" :value="key">{{ label }}</SelectItem></SelectContent>
            </Select>
          </template>
          <fieldset v-if="action === 'return'" id="matter-choices" tabindex="-1" class="grid gap-2">
            <legend>选择需要复验的项目</legend>
            <label v-for="check in item?.checks" :key="check.id" class="choice">
              <Checkbox :disabled="!check.evidenceId" :model-value="form.selected.includes(check.id)" @update:model-value="value => toggle(form.selected, check.id, value)" />
              <span>{{ check.expected }} · {{ checkLabels[check.status] }}</span>
            </label>
          </fieldset>
          <label v-if="action === 'return' || action === 'decision'" for="matter-reason">{{ action === 'return' ? '退回原因' : '新的处理决定' }}
            <Textarea id="matter-reason" v-model="form.reason" :aria-invalid="errorField === 'reason'" /></label>
          <template v-if="action === 'linkDelivery'">
            <Select v-model="form.deliveryId">
              <SelectTrigger id="matter-deliveryId" class="w-full" aria-label="原交付"><SelectValue :placeholder="loadingDeliveries ? '正在核对交付…' : '选择原交付'" /></SelectTrigger>
              <SelectContent>
                <SelectItem v-for="row in item?.candidates" :key="row.id" :value="row.id">{{ row.title }} · {{ row.id }} · {{ row.accepted ? '已验收' : '待核对' }}</SelectItem>
                <SelectItem v-for="row in deliveries" :key="row.id" :value="row.id">{{ row.title }} · {{ deliveryStatusLabel(row.status) }} · {{ row.id.slice(0,8) }}</SelectItem></SelectContent>
            </Select>
            <p v-if="!item?.candidates?.length && !deliveries.length && !loadingDeliveries">没有其他可关联的交付。</p>
            <p v-if="deliveries.length">{{ deliveries.find(row => row.id === form.deliveryId)?.goal }}</p>
            <div v-if="selectedCandidate" class="space-y-1 rounded-lg bg-muted/60 p-3">
              <strong>{{ selectedCandidate.title }} · {{ selectedCandidate.id }}</strong>
              <p>{{ selectedCandidate.scope }} · {{ selectedCandidate.owner }}</p>
              <p>{{ selectedCandidate.projectIds.map(project).join('、') }} · {{ selectedCandidate.version }}</p>
              <p>本次目标 · {{ item?.goal }}</p>
              <p>{{ selectedCandidate.gaps.join('、') || selectedCandidate.status }}</p>
            </div>
            <div v-if="item?.deliveryAmbiguous" class="flex gap-2">
              <Button type="button" variant="outline" @click="dialogOpen = false">仅查询，关闭</Button>
              <Button type="button" variant="outline" @click="emit('action','independentGoal')">确认独立目标</Button>
            </div>
            <p class="hint">关联后以原交付的版本、缺口和验收为准。频道接管不会暂停独立交付。</p>
          </template>
          <template v-if="action === 'confirmSource' && item">
            <Select v-model="form.versionName"><SelectTrigger id="matter-versionName"><SelectValue placeholder="选择已登记的契约或制品版本" /></SelectTrigger>
              <SelectContent><SelectItem v-for="(value,key) in item.versions" :key="key" :value="key">{{ project(key) }} · {{ value }}</SelectItem></SelectContent>
            </Select>
            <label for="matter-source">原件来源<Input id="matter-source" v-model="form.source" placeholder="工程ID:工程内原件相对路径" /></label>
            <fieldset id="matter-choices" tabindex="-1" class="grid gap-2">
              <legend>仅勾选已对照原件核实的适用项</legend>
              <label v-for="check in item.checks" :key="check.id" class="choice"><Checkbox :model-value="form.selected.includes(check.id)" @update:model-value="value => toggle(form.selected,check.id,value)" />{{ check.expected }}</label>
            </fieldset>
            <p class="hint">系统将检查原件是否可读，记录核实时间、来源和范围。不能替代工程检出或实际复验。</p>
          </template>
          <template v-if="action === 'version'">
            <Button v-if="item?.checks.length && Object.keys(item.versions).length" type="button" variant="outline" @click="emit('action','confirmSource')">核实版本原件</Button>
            <p>当前 · {{ formatVersions(item?.versions ?? {}, project, false) }}</p>
            <div class="flex flex-wrap gap-1">
              <Button v-for="id in [...new Set(matters.projectOptions.map(p => p.projectId))]" :key="id" type="button" variant="outline" size="sm" @click="form.versionName = id">{{ project(id) }}</Button>
            </div>
            <label for="matter-versionName">工程 ID 或成果名称<Input id="matter-versionName" v-model="form.versionName" size="lg" maxlength="128" placeholder="例如接口契约" /></label>
            <label for="matter-version">采用版本<Input id="matter-version" v-model="form.version" size="lg" /></label>
            <p class="hint">更新同名成果会标旧依赖旧版的证据，原始记录仍可查询。</p>
          </template>
          <fieldset v-if="(action === 'version' || action === 'evidence') && item && Object.keys(item.versions).length" id="matter-versions" tabindex="-1" class="grid gap-2">
            <legend>依赖的版本</legend>
            <label v-for="key in Object.keys(item.versions).filter(key => key !== form.versionName.trim())" :key="key" class="choice">
              <Checkbox :model-value="form.dependsOn.includes(key)" @update:model-value="value => toggle(form.dependsOn,key,value)" />{{ project(key) }} · {{ item.versions[key] }}
            </label>
            <label v-if="action === 'evidence'" class="choice"><Checkbox v-model="form.independent" />此项独立验证，仅采用勾选版本及其上游</label>
          </fieldset>
          <p v-if="['confirmSource','version','evidence'].includes(action)" class="hint">工程 ID · {{ [...new Set(matters.projectOptions.map(p => p.projectId))].map(id => project(id) + ' ' + id).join('、') }}</p>
          <template v-if="action === 'evidence'">
            <label for="matter-files">实际采用的文件或制品<Textarea id="matter-files" v-model="form.files" placeholder="每行一个 工程ID:相对路径，包含间接依赖的工程" /></label>
            <Select v-model="form.checkId">
              <SelectTrigger id="matter-checkId" class="w-full" aria-label="验收条件"><SelectValue placeholder="选择验收条件" /></SelectTrigger>
              <SelectContent><SelectItem v-for="row in item?.checks" :key="row.id" :value="row.id">{{ row.expected }}</SelectItem></SelectContent>
            </Select>
            <Select v-model="form.outcome">
              <SelectTrigger id="matter-outcome" class="w-full" aria-label="实测结果"><SelectValue placeholder="选择实测结果" /></SelectTrigger>
              <SelectContent><SelectItem value="passed">通过</SelectItem><SelectItem value="failed">未通过</SelectItem></SelectContent>
            </Select>
            <label for="matter-source">证据来源<Input id="matter-source" v-model="form.source" size="lg" /></label>
            <label for="matter-environment">验证环境<Input id="matter-environment" v-model="form.environment" size="lg" /></label>
            <label for="matter-steps">操作步骤<Textarea id="matter-steps" v-model="form.steps" /></label>
            <label for="matter-actual">实测情况<Textarea id="matter-actual" v-model="form.actual" /></label>
            <label for="matter-uncovered">未覆盖范围（可选）<Input id="matter-uncovered" v-model="form.uncovered" size="lg" /></label>
          </template>
        </div>
        <div class="matter-dialog-actions grid gap-2">
          <p v-if="changed && !inspecting" role="alert" class="text-[12px] text-amber-800">{{ changeNotice }}</p>
          <p v-if="matters.readError || (error && !(changed && action === 'sign'))" class="text-xs text-destructive" role="alert">{{ error || matters.readError }}</p>
          <DialogFooter class="flex-wrap">
            <Button v-if="canReject" type="button" size="lg" variant="ghost" class="me-auto text-destructive" :disabled="!form.selected.length" @click="submit(true)">拒绝所选申请</Button>
            <Button v-if="preview" type="button" size="lg" variant="outline" :disabled="saving" @click="preview = false">返回编辑</Button>
            <Button type="button" size="lg" variant="outline" :disabled="saving" @click="dialogOpen = false">{{ inspecting ? '关闭' : '取消' }}</Button>
            <Button v-if="matters.pending && !saving" type="button" size="lg" :disabled="matters.loading" @click="verify">核对原操作</Button>
            <Button v-else-if="!inspecting" type="submit" size="lg" :disabled="!selectable || saving || changed || change?.blocked || (action === 'approveScope' && (!form.selected.length || (item?.objective === 'phased' && !finding?.passed)))" :variant="['terminate','revokeInvite','revokeScope'].includes(action) ? 'destructive' : 'default'">
              {{ saving ? '正在办理…' : action === 'invite' && !preview ? '预览共享内容' : change?.label || confirmText[action] || title }}
            </Button>
          </DialogFooter>
        </div>
      </form>
    </DialogContent>
  </Dialog>
</template>

<style>
/* DialogContent uses a portal, so its container does not carry the parent's scoped attribute. */
.matter-dialog[data-slot="dialog-content"] {
  display: grid;
  grid-template-rows: auto minmax(0, 1fr);
  grid-template-columns: minmax(0, 1fr);
  max-height: min(90dvh, 860px);
  max-width: min(calc(100vw - 24px), 560px);
  overflow: hidden;
  border-radius: 14px;
  overflow-wrap: anywhere;
}
.matter-dialog:is([data-action=sign], [data-action=proof]) { height: min(600px, 90dvh); }
.matter-dialog:is([data-action=sign], [data-action=proof]) .matter-dialog-body { scrollbar-gutter: stable; }
.matter-dialog[data-action=renameMatter] { height: min(350px,90dvh); }
.matter-dialog-form {
  display: grid;
  min-height: 0;
  grid-template-rows: minmax(0, 1fr) auto;
  grid-template-columns: minmax(0, 1fr);
  gap: 16px;
}
.matter-dialog-body { grid-template-columns: minmax(0, 1fr); min-height: 0; overflow: auto; overscroll-behavior: contain; }
.matter-dialog-body fieldset { min-width: 0; }
.matter-dialog-actions { max-height: 35dvh; overflow-y: auto; }
.matter-dialog label { display: grid; gap: 6px; }
.matter-dialog .choice { display: flex; align-items: center; gap: 10px; background: var(--muted, var(--brand-color-bg-layout)); padding: 10px; border-radius: 8px; cursor: pointer; }
.matter-dialog .hint { color: var(--muted-foreground, var(--brand-color-text-secondary)); line-height: 1.6; font-size: 12px; }
.matter-dialog [data-slot="select-trigger"] { min-height: 34px; }
.matter-dialog button:not([role="checkbox"]) { border-radius: 8px; }
.matter-dialog label.hold-choice { display: flex; align-items: center; gap: 9px; cursor: pointer; }
.matter-dialog .hold-choice [role="checkbox"] { border-radius: 4px; }
.matter-dialog .hold-choice [role="checkbox"][aria-checked="false"] { background: var(--background); border: 1px solid var(--muted-foreground); }
@media (max-width: 640px), (max-height: 540px) {
  .matter-dialog[data-slot="dialog-content"], .matter-dialog-form { gap: 10px; }
  .matter-dialog[data-slot="dialog-content"] { padding: 16px; }
  .matter-dialog-actions [data-slot="dialog-footer"] { flex-flow: row wrap; justify-content: flex-end; }
}
</style>
