<script setup lang="ts">
import { canConsumeCandidate, locating, stepState } from '@yss/protocol/contracts/bot-channel-plan.js'
import { computed, shallowRef } from 'vue'
import { useClipboard } from '@vueuse/core'
import { ChevronDown, ClipboardList, FileText, Users, ScrollText, CircleCheck, CircleDashed, FileCheck, Hand, History, Pencil, PauseCircle, Play, TriangleAlert } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import type { BotCatalog } from '@/services/workbench-bots'
import type { ChannelMatter, MatterCommand } from '@/services/workbench-matters'
import BotReceiptTransfer from './BotReceiptTransfer.vue'
import { DELEGATION_STATUS_LABELS, type DelegationTreeNodeView } from '@/services/workbench-delegation'
import { checkLabel, describeGap, formatVersions, isClosedMatter, matterName, matterStatusLabel, nameOf, type MatterDialog } from '../schemas/channel-matter'
import BotMatterCoverage from './BotMatterCoverage.vue'
import BotMatterProjects from './BotMatterProjects.vue'
import type { ProjectDecision } from '@/services/workbench-matters'
import BotAvatar from './BotAvatar.vue'

const props = defineProps<{
  mainProject?: string; label?: string
  submit: (command: MatterCommand) => Promise<ChannelMatter>
  item: ChannelMatter; catalog: BotCatalog; nodes: DelegationTreeNodeView[]
  coordinate: boolean; manage: boolean; canStop: boolean; busy: boolean; emergencyOnly: boolean
}>()
const emit = defineEmits<{
  projects: [change: ProjectDecision]
  bind: [event: MouseEvent]; pause: []; confirmRules: [revision: number]; adopt: [projectId: string]; action: [action: MatterDialog]; manual: []; trace: [traceId: string, id: string]; respond: [conversationId: string]
}>()
const intent = computed(() => {
  const last = props.item.rounds.at(-1)?.intent
  return last && ({ answer: '问答', direct: '单人办理', status: '进度查询', coordinate: '协作分工', receipt: '回执处理',
    manualStep: '手动一步', continue: '计划接续', scheduledContinue: '定时接续' })[last]
})
const live = computed(() => !isClosedMatter(props.item) && props.item.status !== 'stopping')
const missingApproval = computed(() => props.item.scopes.some(scope => scope.status === 'pending'))
const reports = computed(() => props.item.receipts.filter(receipt => !['processed','aborted'].includes(receipt.status)))
const awaiting = computed(() => props.item.checks.filter(check => checkLabel(props.item, check) !== '已通过'))
const member = (id: string) => {
  const match = props.catalog.catalog.assistants.find(a => a.id === id)
  if (!match) return '原成员不可用'
  return props.catalog.catalog.assistants.some(a => a.id !== id && a.settings.name === match.settings.name)
    ? match.settings.name + ' · ' + id.slice(0, 6) : match.settings.name
}
const pendingChanges = computed(() => props.item.scopes.filter(s => s.status === 'pending' && !s.withdrawnAt)
  .map(s => member(s.assistantId) + ' · ' + project(s.projectId) + ' / ' + s.scope))
const rulesPending = computed(() => props.item.plan?.confirmation === 'required')
const canConfirm = computed(() => !props.item.plan?.steps.some(s => s.role === 'spec' && stepState(props.item, s) !== '已核实'))
const canPause = computed(() => props.canStop && live.value && !!props.item.projectId &&
  (!props.item.readOnly || props.item.objective === 'phased') && !props.item.writeHolds?.some(h => h.role === 'all'))
const inFlight = computed(() => props.item.rounds.some(r => ['running', 'waiting'].includes(r.status)) ||
  props.item.tasks.some(t => ['queued', 'running', 'waiting_children', 'waiting_human', 'unverifiable', 'canceling'].includes(t.status)))
const steps = computed(() => ['确认范围', props.item.readOnly ? '只读核查' : '分工协作', '复验', '报结'])
const progress = computed(() => {
  if (props.item.status === 'completed') return 4
  if (missingApproval.value || rulesPending.value || props.item.status === 'pending') return 0
  if (props.item.status === 'signoff' || (props.item.status === 'summary' && !reports.value.length)) return 3
  return props.item.evidence.length || props.item.status === 'recheck' ? 2 : 1
})
const { copy, copied, text: copiedValue } = useClipboard({ legacy: true })
const copyFailure = shallowRef('')
async function copyVersion(version: string) {
  copyFailure.value = ''
  try { await copy(version) }
  catch { copyFailure.value = version }
}
function taskState(task: ChannelMatter['tasks'][number]) {
  return task.status === 'completed' && live.value ? '本次已回报' : DELEGATION_STATUS_LABELS[task.status]
}
const currentTasks = computed(() => {
  const tasks = new Map<string, ChannelMatter['tasks'][number]>()
  for (const task of props.item.tasks) if ((tasks.get(task.id)?.attempt ?? 0) < task.attempt) tasks.set(task.id, task)
  return [...tasks.values()].map(task => ({
    task, node: props.nodes.find(row => row.task.id === task.id),
    assistant: props.catalog.catalog.assistants.find(row => row.id === task.calleeAssistantId),
  }))
})
const project = (id: string | null) => props.catalog.projects.find(row => row.id === id)?.name || id || '仅本次材料'
const resultText = computed(() => {
  const { final, versions, nextStep } = props.item
  if (!final || !Object.keys(versions).length) return final || nextStep
  return final.replace(formatVersions(versions), () => formatVersions(versions, project))
})
const writes = computed(() => currentTasks.value.filter(({ task }) => task.managed))
const title = computed(() => props.item.displayTitle || (props.label || matterName(props.item)).replace(/ · #[a-f0-9]{8}$/i, ''))
const verifiedSteps = computed(() => props.item.plan?.steps.filter(step => stepState(props.item, step) === '已核实').length)
const warning = computed(() => {
  const m = props.item
  if (m.hostUnavailable) return '主持不可用，请接管或移交。'
  if (m.unavailableMemberIds.length) return '成员不可用，请核对分工。'
  if (m.writeHolds?.length) return '已停写，请核对剩余范围。'
  if (m.sourceChange) return '验收来源变更，需确认。'
  const lost = writes.value.find(({ task }) => task.candidate === 'written' && task.validation?.checkedHead === null)
  if (lost) return project(lost.task.projectId) + ' 的写回或凭据待核实'
  if (rulesPending.value) return '等待确认业务规则'
  if (missingApproval.value) return '等待确认修改范围'
  if (m.blockers[0]) return describeGap(m, m.blockers[0], project)
  const first = awaiting.value[0]
  return first ? checkLabel(m, first) + ' · ' + first.expected : ''
})
const reasons = computed(() => {
  const m = props.item
  const lines = m.blockers.map(b => describeGap(m, b, project))
  if (m.unavailableMemberIds.length) lines.unshift(m.unavailableMemberIds.map(member).join('、'))
  if (live.value && m.nextStep) lines.push(m.nextStep)
  return [...new Set(lines)].filter(line => line !== warning.value)
})
</script>

<template>
  <article id="matter-progress" tabindex="-1" aria-label="当前协作事项" class="matter-card">
    <header class="flex items-start gap-3">
      <h3 class="min-w-0 flex-1 truncate text-[15px] font-semibold" :title="title">{{ title }}</h3>
      <Button v-if="manage && live" size="icon-sm" variant="ghost" aria-label="编辑事项标题" :disabled="busy" @click="emit('action','renameMatter')"><Pencil /></Button>
      <span class="matter-status" :class="item.status === 'completed' ? 'good' : item.status === 'running' ? 'working' : 'caution'" role="status">
        <CircleCheck v-if="item.status === 'completed'" :size="14" /><Hand v-else-if="item.takenOver" :size="14" />
        <CircleDashed v-else-if="item.status === 'running'" :size="14" /><PauseCircle v-else :size="14" />
        {{ matterStatusLabel(item) }}
      </span>
    </header>
    <div class="flex flex-wrap items-center gap-x-2 text-muted-foreground">
      <span>主持 · {{ member(item.hostId) }}</span><span>{{ project(item.projectId) }}</span>
      <span v-if="item.rounds.some(row => !row.endedAt)">{{ item.rounds.filter(row => !row.endedAt).length }} 轮在途</span>
    </div>
    <ol v-if="live || item.status === 'completed'" class="matter-steps">
      <li v-for="(label,index) in steps" :key="label" :class="{ done: index < progress, active: index === progress }">
        <CircleCheck v-if="index < progress" :size="14" aria-hidden="true" />
        <span v-else>{{ index + 1 }}</span>{{ label }}
      </li>
    </ol>
    <footer class="flex flex-wrap items-center gap-2">
      <Button type="button" size="sm" variant="outline" @click="emit('action', !item.checks.length && manage && live ? 'checks' : 'proof')"><FileCheck /><span v-if="item.checks.length">有效检查 {{ item.checks.length - awaiting.length }}/{{ item.checks.length }}</span><span v-else>待补条件</span></Button>
      <Button v-if="writes.length" variant="outline" size="sm" @click="emit('action','proof')">写回 {{ writes.filter(t => t.task.candidate === 'written').length }}/{{ writes.length }}</Button>
      <Button type="button" variant="ghost" size="sm" @click="emit('action','trace')"><History />追踪</Button>
    </footer>
    <details v-if="live && warning && reasons.length" class="warning caution">
      <summary>
        <TriangleAlert :size="15" /><span class="flex-1 font-medium" role="status">{{ warning }}</span>
        <span class="flex items-center gap-1">详情<ChevronDown :size="14" /></span>
      </summary>
      <ul class="mt-2 list-disc space-y-1 ps-5">
        <li v-for="reason in reasons" :key="reason">{{ reason }}</li>
      </ul>
    </details>
    <p v-else-if="live && warning" class="caution flex items-center gap-2" role="status">
      <TriangleAlert class="shrink-0" :size="15" />{{ warning }}
    </p>
    <p v-else-if="live && item.nextStep">{{ item.nextStep }}</p>
    <BotMatterProjects v-if="manage && live && !inFlight" :item="item" :busy="busy" @decide="emit('projects', $event)" />
    <div v-if="item.deferred && live && !item.takenOver" class="caution">
      许可已保存，可在治理与协同工具设置定时计划。
      <Button v-if="coordinate" variant="outline" size="xs" :disabled="busy" @click="emit('action','resume')">手动恢复</Button>
    </div>
    <div v-if="item.takenOver && live" class="caution flex items-center gap-2"><Hand :size="14" />暂停新派发、再派和自动汇总。已启动的轮次仍可回报。</div>
    <p v-if="item.status === 'stopping'" class="caution">正在核对执行是否全部退出，暂不可重试或签收。</p>
    <p v-if="item.status === 'terminated'" class="caution">已终止，未验收。已发生的修改仍可在证据和追踪中核对。</p>
    <p v-if="live && reports.length" class="flex items-center gap-1 text-primary"><TriangleAlert :size="14" />有结果待汇总 · {{ reports.length }} 批</p>
    <template v-if="manage">
      <BotReceiptTransfer v-for="receipt in item.receipts" :key="receipt.batchId"
        :item="item" :receipt="receipt" :member="member" :busy="busy" :live="live" :submit="submit" />
    </template>
    <p v-if="live && rulesPending && !canConfirm" class="text-muted-foreground">规则成果核实后，可确认本版规则。确认不会授予写入权限。</p>
    <div v-if="live && pendingChanges.length && manage" class="rounded-md border p-2 text-xs">
      <strong>待核对写入申请 · {{ pendingChanges.length }}</strong>
      <p v-for="(change, i) in pendingChanges" :key="i" class="break-all">{{ change }}</p>
      <p class="text-muted-foreground">仅授权所选成员和文件。受管候选需单独验证和写回。</p>
    </div>
    <div class="pending-actions">

      <Button v-if="manage && (item.status === 'stopping' || item.writeHolds?.length) && item.rounds.some(row => !row.delegationId && row.status === 'unverifiable')" type="button" size="sm" @click="emit('action','reconcileStop')">核销已退出轮次</Button>
      <template v-if="live">
        <Button v-if="manage && !item.takenOver && !item.writeHolds?.length && item.plan && rulesPending && canConfirm" size="sm" :disabled="busy"
          @click="emit('confirmRules', item.plan.revision)">确认本版规则 · 不授权写入</Button>
        <Button v-if="manage && item.writeHolds?.length" type="button" size="sm" @click="emit('action','reviewWrites')">
          {{ item.writeHolds.some(h => h.group.length > 1) ? '核对停写范围' : item.writeHolds.some(h => item.rounds.some(r => !r.endedAt && h.jobIds.includes(r.jobId))) ? '核对在途结果' : '核对恢复范围' }}
        </Button>
        <Button v-if="manage && item.sourceChange" type="button" size="sm" @click="emit('action','replaceSource')">核对来源迁移</Button>
        <Button v-if="manage && item.objective === 'clarifying'" type="button" size="sm" @click="emit('action','addRepair')">确认本次目标</Button>
        <Button v-else-if="manage && item.proposedGoal" type="button" size="sm" @click="emit('action',item.objective === 'conflict' ? 'unlockRepair' : 'narrowGoal')">
          {{ item.objective === 'conflict' ? '补充决定' : '调整目标' }}
        </Button>
        <Button v-if="manage && item.takenOver && !item.blockers.length" type="button" size="sm" @click="emit('action','finish')">手动收尾</Button>
        <Button v-if="manage && item.deliveryAmbiguous" type="button" size="sm" @click="emit('action','linkDelivery')">选择原交付</Button>
        <Button v-if="manage && !rulesPending && item.projectId && !item.deliveryAmbiguous && !item.proposedGoal && missingApproval && item.scopes.some(s => s.status === 'pending' && !item.writeHolds?.some(h => h.role === 'all' || h.actors.includes(s.assistantId)))" type="button" size="sm" @click="emit('action','approveScope')">核对并授权</Button>
        <template v-if="manage && item.status === 'signoff'">
          <Button type="button" size="sm" class="sign-action" :disabled="busy || !item.checks.length || !!awaiting.length || !!item.checkingSources || !!item.writeHolds?.length || !!item.sourceChange || !!item.blockers.length" @click="emit('action','sign')">核对并签收</Button>
          <Button type="button" variant="outline" size="sm" @click="emit('action','return')">退回复验</Button>
        </template>
        <Button v-if="manage && (item.checkingSources || item.tasks.some(t => t.candidate === 'written') || awaiting.some(c => checkLabel(item,c) === '暂无法核对'))" type="button" :variant="item.status === 'signoff' ? 'outline' : 'default'" size="sm" @click="emit('action','verifySources')">重新核对来源</Button>
        <Button v-if="manage && item.status === 'recheck'" type="button" size="sm" @click="emit('action', Object.keys(item.versions).length ? 'evidence' : 'version')">核对版本并复验</Button>
        <Button v-if="manage && !rulesPending && !item.proposedGoal && !item.sourceChange && !item.writeHolds?.length && !item.deliveryAmbiguous && item.status === 'blocked'" type="button" size="sm" @click="emit('action','decision')">补充决定</Button>
        <Button v-if="coordinate && (reports.length || item.takenOver)" type="button" variant="outline" size="sm" @click="emit('action','summarize')">
          {{ item.takenOver ? '手动汇总' : '只恢复汇总' }}</Button>
        <Button v-if="coordinate && item.takenOver" type="button" variant="outline" size="sm" @click="emit('manual')">手动办理一步</Button>
        <Button v-if="coordinate && (item.takenOver || item.hostUnavailable)" type="button" variant="outline" size="sm" @click="emit('action','resume')"><Play />恢复主持</Button>
      </template>
    </div>
    <div v-if="live" class="flex flex-wrap gap-1">
      <Button v-if="(coordinate || emergencyOnly) && !item.takenOver" type="button" variant="outline" size="xs" @click="emit('action','takeover')"><Hand />接管</Button>
      <Button v-if="manage" variant="outline" size="xs" @click="emit('action','handover')">移交主持</Button>
      <Button v-if="canPause" variant="outline" size="xs" class="text-destructive" :disabled="busy" @click="emit('pause')">停止本事项写入</Button>
    </div>
    <BotMatterCoverage v-if="item.status === 'completed'" :item="item" />
    <div v-if="manage && live && !item.projectId && !rulesPending" class="space-y-1">
      <Button v-if="mainProject" size="sm" class="max-w-full" variant="outline" :disabled="inFlight || busy" @click="emit('adopt', mainProject)">
        <span class="truncate">仅本事项采用「{{ project(mainProject) }}」并复核</span>
      </Button>
      <Button v-else size="sm" variant="outline" @click="emit('bind', $event)">首次绑定工程</Button>
      <p class="text-muted-foreground">{{ mainProject && inFlight ? '等待在途结果核实后再采用主工程。' : '仅需查阅工程时绑定，其他事项保持原范围。' }}</p>
    </div>
    <details class="fold">
      <summary><FileText :size="15" />原始需求<ChevronDown class="ms-auto" :size="15" /></summary>
      <p class="whitespace-pre-wrap">{{ item.originalGoal || item.goal }}</p>
      <p v-if="item.originalGoal && item.originalGoal !== item.goal" class="whitespace-pre-wrap">当前目标 · {{ item.goal }}</p>
      <p v-if="intent" class="text-muted-foreground">最近一轮 · {{ intent }}</p>
      <p v-if="item.home">{{ item.home.name }} · {{ item.home.members.map(p => p.name + (p.readOnly ? '（只读）' : '')).join('、') }}</p>
    </details>
    <details v-if="item.plan" class="fold">
      <summary><Users :size="15" />分工与依赖
        <span class="ms-auto text-muted-foreground">{{ verifiedSteps }}/{{ item.plan.steps.length }} 已核实</span>
        <ChevronDown :size="15" />
      </summary>
      <div class="flex flex-wrap items-center justify-between gap-2">
        <strong>第 {{ item.plan.revision }} 版</strong>
        <span v-if="item.plan.confirmation === 'confirmed'">规则已确认</span>
      </div>
      <details v-for="s in item.plan.steps" :key="s.key" class="plan-seat">
        <summary class="flex items-center gap-2">
          <BotAvatar :avatar="catalog.catalog.assistants.find(a => a.id === s.assistantId)?.settings.avatar" :identity="s.assistantId" :size="24" />
          <span class="truncate">{{ member(s.assistantId) }}</span><span class="ms-auto text-primary">{{ stepState(item, s) }}</span>
        </summary>
        <span>{{ project(s.projectId) }}</span>
        <span class="text-muted-foreground">{{ locating(item, s) ? '先只读定位' : s.write ? '按范围修改' : s.independent ? '独立验收' : '只读核对' }}</span>
        <span v-if="s.needs.length" class="text-muted-foreground">依赖 {{ s.needs.map(key => member(item.plan?.steps.find(step => step.key === key)?.assistantId ?? key)).join('、') }}</span>
        <span v-if="canConsumeCandidate(item,s)" class="text-muted-foreground">可供获准的下游使用</span>
        <p v-if="s.remaining" class="w-full">改派自 {{ s.replaced.map(id => nameOf(id, catalog.catalog.assistants)).join('、') }} · {{ s.remaining }}</p>
      </details>
    </details>
    <details v-if="currentTasks.length" class="fold" :open="currentTasks.some(t => t.task.status === 'waiting_human' || t.task.candidate === 'candidate')">
      <summary><ClipboardList :size="15" />执行回执<span class="ms-auto text-muted-foreground">{{ currentTasks.length }}</span><ChevronDown :size="15" /></summary>
      <div v-for="{ task, node, assistant } in currentTasks" :key="task.id" class="task-line">
        <BotAvatar :avatar="assistant?.settings.avatar" :identity="task.calleeAssistantId" :size="26" />
        <strong>{{ assistant?.settings.name || task.calleeAssistantId }}</strong>
        <span class="min-w-0 text-muted-foreground">{{ project(task.projectId) }} · {{ task.title }}
          <template v-if="task.inputVersion">
            · <button v-if="/^[a-f0-9]{40,64}$/i.test(task.inputVersion)" type="button" class="inline cursor-copy font-mono hover:underline"
              :title="task.inputVersion" :aria-label="'复制检出版本 ' + task.inputVersion" @click="copyVersion(task.inputVersion)">
              {{ copyFailure === task.inputVersion ? task.inputVersion : task.inputVersion.slice(0, 8) }}
              <small v-if="copied && copiedValue === task.inputVersion" role="status"> 已复制</small>
            </button>
            <span v-else>{{ task.inputVersion }}</span>
          </template>
          <span v-if="task.service" class="block text-xs">{{ task.service }} · {{ task.readOnly ? '只读' : '受管写入' }} · 接收范围 v{{ task.audienceRevision }}</span>
          <span v-if="task.managed" class="block text-xs">
            {{ task.candidate === 'written' ? '已写回' : task.candidate === 'candidate' ? '候选待写回' : '隔离工作树' }}
            · {{ task.validation?.snapshot?.stale ? '候选依据已过期' : task.validation?.checkedHead === null ? '写回待复验' : task.validation?.checkedHead ? '写回与验证凭据已核对' : task.validation?.verified ? '候选验证通过' : task.validation?.failed ? '候选验证未通过' : '未验证' }}
            <span v-if="task.validation?.snapshot?.stale" class="text-destructive">上游版本已变化</span>
            <span v-if="task.upstreamSnapshotIds?.length"> · 引用 {{ task.upstreamSnapshotIds.length }} 份候选</span>
            <span v-if="task.validation" :title="task.validation.digest">{{ task.validation.digest.slice(0, 10) }}</span>
          </span>
          <details v-if="task.validation?.checks.length" class="text-xs">
            <summary>查看该版本检查依据</summary>
            <p v-for="check in task.validation.checks" :key="check.id" class="break-all">{{ check.source }} ·
              {{ check.status === 'failed' ? '未通过' : check.evidence && check.status !== 'unavailable' ? '通过' : '未验证' }}
              <span v-if="check.evidence"> · {{ check.evidence }}</span>
            </p>
          </details>
          <span v-if="task.reason" class="block text-xs">{{ task.reason }}</span>
        </span>
        <Button v-if="node?.canOpenConversation && node.task.calleeConversationId && task.status === 'waiting_human'"
          type="button" variant="outline" size="sm" @click="emit('respond', node.task.calleeConversationId)">{{ node.task.waitingType === 'writeApproval' ? '办理本轮审批' : '前往处理' }}</Button>
        <Button v-else-if="node?.canViewTrace && !node.maskedUnauthorized" type="button" size="sm" variant="ghost"
          @click="emit('trace', node.task.traceId, task.id)">{{ node.task.paused ? '已暂停' : task.candidate === 'candidate' ? (task.validation?.verified ? '核对写回' : '查看候选与验证') : taskState(task) }}</Button>
        <small v-else>{{ taskState(task) }}</small>
      </div>
    </details>
    <details v-if="item.final" class="fold">
      <summary><ScrollText :size="15" />统一汇报<ChevronDown class="ms-auto" :size="15" /></summary>
      <p class="whitespace-pre-wrap select-text">{{ resultText }}</p>
    </details>
  </article>
</template>

<style scoped>
.matter-card { --primary: var(--desk-action, #365fd5); --primary-foreground: #fff; display: grid; grid-template-columns: minmax(0, 1fr); gap: 10px; line-height: 1.55;
  overflow-wrap: anywhere; font-size: 12px; padding-bottom: 14px; border-bottom: 1px solid var(--border); }
.matter-card:focus-visible { outline: 2px solid var(--primary); outline-offset: 2px; }
.pending-actions { display: none; }
.pending-actions:has(button) { display: flex; flex-wrap: wrap; gap: 6px; background: var(--muted); padding: 10px; border-radius: 9px; }
.pending-actions :deep(button ~ button:not(:hover):not(.sign-action)) { color: var(--primary); background: var(--card); }
.pending-actions :deep(button) { max-width: 100%; height: auto; min-height: 28px; white-space: normal; text-align: left; }
summary { cursor: pointer; font-weight: 500; }
.plan-seat { padding: 7px 0; border-top: 1px solid var(--border); }
.plan-seat > span { display: block; padding-left: 32px; color: var(--muted-foreground); font-size: 12px; }
.plan-seat summary::after { content: '›'; }
.plan-seat[open] summary::after { transform: rotate(90deg); }
.matter-status { display: inline-flex; align-items: center; gap: 5px; font-weight: 600; flex-shrink: 0; }
.working { background: color-mix(in srgb, var(--primary) 8%, transparent); color: var(--primary); }
.caution, .good, .working { border-radius: 8px; font-size: 12px; padding: 7px 10px; }
.caution { background: #fff5e4; color: #904a09; }
.good { background: #e5f7ee; color: #14634c; }
.matter-steps { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 4px; }
.matter-steps li { display: flex; justify-content: center; align-items: center; gap: 4px; font-size: 11px; color: var(--muted-foreground); }
.matter-steps li:first-child { justify-content: flex-start; }
.matter-steps li:last-child { justify-content: flex-end; }
.matter-steps span { width: 18px; height: 18px; display: grid; place-items: center; border: 1px solid var(--border); border-radius: 50%; font-size: 11px; }
.matter-steps .active { color: var(--primary); }
.matter-steps .done { color: #168269; }
.matter-steps .active span { background: var(--primary); color: var(--primary-foreground); }
.task-line { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: center; gap: 6px; padding-block: 9px; }
.task-line > span:nth-child(3) { grid-column: 1 / -1; grid-row: 2; }
.matter-card :deep(button) { border-radius: 8px; }
.fold { border-top: 1px solid var(--border); }
.fold + .fold { margin-top: -10px; }
.fold > summary, .warning > summary { display: flex; gap: 8px; align-items: center; list-style: none; }
.fold > summary { min-height: 40px; font-size: 13px; }
.fold > summary svg, .warning svg { flex: none; }
.fold > summary svg { color: var(--muted-foreground); }
.fold > summary:hover { color: var(--primary); }
.fold[open] { padding-bottom: 10px; }
.fold[open] > summary > svg:last-child, .warning[open] > summary span > svg { transform: rotate(180deg); }
.fold > summary::-webkit-details-marker, .warning > summary::-webkit-details-marker { display: none; }
.warning { padding: 10px 12px; }
</style>
