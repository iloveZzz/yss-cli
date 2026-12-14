<script setup lang="ts">
import { stepState } from '@yss/protocol/contracts/bot-channel-plan.js'
import { computed, shallowRef } from 'vue'
import { useClipboard } from '@vueuse/core'
import { CircleCheck, CircleDashed, FileCheck, Hand, History, PauseCircle, Play, TriangleAlert } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import type { BotCatalog } from '@/services/workbench-bots'
import type { ChannelMatter } from '@/services/workbench-matters'
import { DELEGATION_STATUS_LABELS, type DelegationTreeNodeView } from '@/services/workbench-delegation'
import { checkLabel, describeGap, formatVersions, isClosedMatter, matterStatusLabel, nameOf, type MatterDialog } from '../schemas/channel-matter'
import BotAvatar from './BotAvatar.vue'

const props = defineProps<{
  mainProject?: string
  item: ChannelMatter; catalog: BotCatalog; nodes: DelegationTreeNodeView[]
  coordinate: boolean; manage: boolean; summaryOnly: boolean; emergencyOnly: boolean
}>()
const emit = defineEmits<{
  confirmRules: [revision: number]; adopt: [projectId: string]; action: [action: MatterDialog]; manual: []; trace: [traceId: string, id: string]; respond: [conversationId: string]
}>()
const live = computed(() => !isClosedMatter(props.item) && props.item.status !== 'stopping')
const missingApproval = computed(() => props.item.scopes.some(scope => scope.status === 'pending'))
const reports = computed(() => props.item.receipts.filter(receipt => !['processed','aborted'].includes(receipt.status)))
const awaiting = computed(() => props.item.checks.filter(check => checkLabel(props.item, check) !== '已通过'))
const steps = computed(() => ['确认范围', props.item.readOnly ? '只读核查' : '分工协作', '复验', '报结'])
const progress = computed(() => {
  if (props.item.status === 'completed') return 4
  if (missingApproval.value) return 0
  if (['summary','signoff'].includes(props.item.status)) return 3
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
const project = (id: string | null) => props.catalog.projects.find(row => row.id === id)?.name || id || '未绑定工程'
const resultText = computed(() => {
  const { final, versions, nextStep } = props.item
  if (!final || !Object.keys(versions).length) return final || nextStep
  return final.replace(formatVersions(versions), () => formatVersions(versions, project))
})
</script>

<template>
  <article id="bot-matter-card" tabindex="-1" aria-label="当前协作事项" class="matter-card">
    <header class="flex items-start gap-3">
      <h3 class="min-w-0 flex-1 text-[15px] font-semibold">{{ item.goal }}</h3>
      <span class="matter-status" :class="item.status === 'completed' ? 'good' : item.status === 'running' ? 'working' : 'caution'" role="status">
        <CircleCheck v-if="item.status === 'completed'" :size="14" /><Hand v-else-if="item.takenOver" :size="14" />
        <CircleDashed v-else-if="item.status === 'running'" :size="14" /><PauseCircle v-else :size="14" />
        {{ matterStatusLabel(item) }}
      </span>
    </header>
    <div v-if="item.plan && !summaryOnly" class="space-y-1 rounded-md border px-3 py-2 text-xs">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <strong>分工与依赖 · 第 {{ item.plan.revision }} 版</strong>
        <Button v-if="live && manage && item.plan.confirmation === 'required'" size="sm" variant="outline"
          :disabled="item.plan.steps.some(s => s.role === 'spec' && stepState(item, s) !== '已核实')"
          @click="emit('confirmRules', item.plan.revision)">确认本版规则 · 不授权写入</Button>
        <span v-if="item.plan.confirmation === 'confirmed'">规则已确认</span>
      </div>
      <div v-for="s in item.plan.steps" :key="s.key" class="flex flex-wrap items-center gap-x-2 py-1">
        <span>{{ nameOf(s.assistantId, catalog.catalog.assistants) }} · {{ project(s.projectId) }}</span>
        <span class="text-muted-foreground">{{ s.write ? '按范围修改' : s.independent ? '独立验收' : '只读核对' }}</span>
        <span v-if="s.needs.length" class="text-muted-foreground">依赖 {{ s.needs.map(key => nameOf(item.plan?.steps.find(step => step.key === key)?.assistantId ?? key, catalog.catalog.assistants)).join('、') }}</span>
        <strong class="ms-auto">{{ stepState(item, s) }}</strong>
        <p v-if="s.remaining" class="w-full">改派自 {{ s.replaced.map(id => nameOf(id, catalog.catalog.assistants)).join('、') }} · {{ s.remaining }}</p>
      </div>
    </div>
    <div v-if="live && !item.projectId" class="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
      仅本次材料 · 不读取工程
      <Button v-if="manage && mainProject" type="button" size="sm" variant="outline" @click="emit('adopt', mainProject)">
        仅本事项采用「{{ project(mainProject) }}」并复核范围
      </Button>
      <span v-else-if="manage">需要代码时，在运行设置首次绑定主工程。</span>
    </div>
    <ol v-if="!summaryOnly && (live || item.status === 'completed')" class="matter-steps">
      <li v-for="(label,index) in steps" :key="label" :class="{ done: index < progress, active: index === progress }">
        <CircleCheck v-if="index < progress" :size="14" aria-hidden="true" />
        <span v-else>{{ index + 1 }}</span>{{ label }}
      </li>
    </ol>
    <div v-if="currentTasks.length" class="divide-y divide-border/70">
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
          <span v-if="task.reason" class="block text-xs">{{ task.reason }}</span>
        </span>
        <Button v-if="!summaryOnly && node?.canOpenConversation && node.task.calleeConversationId && task.status === 'waiting_human'"
          type="button" variant="outline" size="sm" @click="emit('respond', node.task.calleeConversationId)">{{ node.task.waitingType === 'writeApproval' ? '办理本轮审批' : '前往处理' }}</Button>
        <Button v-else-if="!summaryOnly && node?.canViewTrace && !node.maskedUnauthorized" type="button" size="sm" variant="ghost"
          @click="emit('trace', node.task.traceId, task.id)">{{ node.task.paused ? '已暂停' : taskState(task) }}</Button>
        <small v-else>{{ taskState(task) }}</small>
      </div>
    </div>
    <p v-else-if="!summaryOnly" class="text-muted-foreground">{{ nameOf(item.hostId, catalog.catalog.assistants) }}主持 · {{ project(item.projectId) }}
      · {{ item.rounds.filter(row => !row.endedAt).length }} 轮在途</p>
    <div v-if="item.takenOver && live" class="caution flex items-center gap-2"><Hand :size="14" />暂停新派发、再派和自动汇总。已启动的轮次仍可回报。</div>
    <div v-if="!summaryOnly && (item.blockers.length || item.hostUnavailable || item.unavailableMemberIds.length)" class="caution" role="status">
      <p v-if="item.hostUnavailable">主持已不可用，请接管或移交给其他成员。</p>
      <p v-if="item.unavailableMemberIds.length">原点名成员已不可用，请重新核对分工。{{ item.unavailableMemberIds.map(id => nameOf(id, catalog.catalog.assistants)).join('、') }}</p>
      <p v-for="blocker in item.blockers" :key="blocker">{{ describeGap(item,blocker,project) }}</p>
    </div>
    <p v-if="item.status === 'stopping'" class="caution">正在核对执行是否全部退出，暂不可重试或签收。</p>
    <p v-if="item.status === 'terminated'" class="caution">已终止，未验收。已发生的修改仍可在证据和追踪中核对。</p>
    <p v-if="live && reports.length" class="flex items-center gap-1 text-primary"><TriangleAlert :size="14" />有结果待汇总 · {{ reports.length }} 批</p>
    <p v-if="item.final || (item.nextStep && !item.blockers.includes(item.nextStep))" class="whitespace-pre-wrap">{{ resultText }}</p>
    <p v-if="summaryOnly" class="text-muted-foreground">仅可查看脱敏摘要，请回到本机核对原始证据和追踪。</p>
    <footer v-else class="flex flex-wrap items-center gap-2">
      <Button v-if="manage && (item.status === 'stopping' || item.writeHolds?.length) && item.rounds.some(row => !row.delegationId && row.status === 'unverifiable')" type="button" size="lg" @click="emit('action','reconcileStop')">核销已退出轮次</Button>
      <template v-if="live">
        <Button v-if="manage && item.writeHolds?.length" type="button" size="lg" @click="emit('action','reviewWrites')">
          {{ item.writeHolds.some(h => h.group.length > 1) ? '核对停写范围' : item.writeHolds.some(h => item.rounds.some(r => !r.endedAt && h.jobIds.includes(r.jobId))) ? '核对在途结果' : '核对恢复范围' }}
        </Button>
        <Button v-if="manage && item.sourceChange" type="button" size="lg" @click="emit('action','replaceSource')">核对来源迁移</Button>
        <Button v-if="manage && item.objective === 'clarifying'" type="button" size="lg" @click="emit('action','addRepair')">确认本次目标</Button>
        <Button v-else-if="manage && item.proposedGoal" type="button" size="lg" @click="emit('action',item.objective === 'conflict' ? 'unlockRepair' : 'narrowGoal')">
          {{ item.objective === 'conflict' ? '补充决定' : '调整目标' }}
        </Button>
        <Button v-if="manage && item.takenOver && !item.blockers.length" type="button" size="lg" @click="emit('action','finish')">手动收尾</Button>
        <Button v-if="manage && (item.checkingSources || awaiting.some(c => checkLabel(item,c) === '暂无法核对'))" type="button" size="lg" @click="emit('action','verifySources')">重新核对来源</Button>
        <Button v-if="manage && item.deliveryAmbiguous" type="button" size="lg" @click="emit('action','linkDelivery')">选择原交付</Button>
        <Button v-if="manage && !item.deliveryAmbiguous && !item.proposedGoal && missingApproval && item.scopes.some(s => s.status === 'pending' && !item.writeHolds?.some(h => h.role === 'all' || h.actors.includes(s.assistantId)))" type="button" size="lg" @click="emit('action','approveScope')">确认工程和动作</Button>
        <template v-if="manage && item.status === 'signoff'">
          <Button type="button" size="lg" @click="emit('action','sign')">核对并签收</Button>
          <Button type="button" variant="outline" size="lg" @click="emit('action','return')">退回复验</Button>
        </template>
        <Button v-if="manage && item.status === 'recheck'" type="button" size="lg" @click="emit('action', Object.keys(item.versions).length ? 'evidence' : 'version')">核对版本并复验</Button>
        <Button v-if="manage && !item.proposedGoal && !item.sourceChange && !item.writeHolds?.length && !item.deliveryAmbiguous && item.status === 'blocked'" type="button" size="lg" @click="emit('action','decision')">补充决定</Button>
        <Button v-if="coordinate && (reports.length || item.takenOver)" type="button" variant="outline" size="lg" @click="emit('action','summarize')">
          {{ item.takenOver ? '手动汇总' : '只恢复汇总' }}</Button>
        <Button v-if="coordinate && item.takenOver" type="button" variant="outline" size="lg" @click="emit('manual')">手动办理一步</Button>
        <Button v-if="coordinate && (item.takenOver || item.hostUnavailable)" type="button" variant="outline" size="lg" @click="emit('action','resume')"><Play />恢复主持</Button>
        <Button v-if="(coordinate || emergencyOnly) && !item.takenOver" type="button" variant="outline" size="lg" @click="emit('action','takeover')"><Hand />接管</Button>
      </template>
      <Button type="button" size="lg" variant="ghost" class="ms-auto" @click="emit('action','proof')"><FileCheck />证据 {{ item.checks.length - awaiting.length }}/{{ item.checks.length }}</Button>
      <Button type="button" variant="ghost" size="lg" @click="emit('action','trace')"><History />追踪</Button>
    </footer>
  </article>
</template>

<style scoped>
.matter-card { display: grid; gap: 14px; padding: 18px 20px; border-radius: 14px; line-height: 1.55; overflow-wrap: anywhere;
  border: 1px solid color-mix(in srgb,var(--primary) 18%,var(--border)); font-size: 13px;
  box-shadow: 0 5px 18px rgb(30 60 100 / 5%); background: linear-gradient(155deg,color-mix(in srgb,var(--primary) 3%,var(--card)),var(--card) 42%); }
.matter-status { display: inline-flex; align-items: center; gap: 5px; font-weight: 600; flex-shrink: 0; }
.working { background: color-mix(in srgb, var(--primary) 8%, transparent); color: var(--primary); }
.caution, .good, .working { border-radius: 8px; font-size: 12px; padding: 7px 10px; }
.caution { background: #fff5e4; color: #904a09; }
.good { background: #e5f7ee; color: #14634c; }
.matter-steps, .matter-steps li { display: flex; align-items: center; gap: 6px; font-size: 12px; color: var(--muted-foreground); }
.matter-steps { flex-wrap: wrap; gap: 12px; }
.matter-steps li:not(:last-child) { flex: auto; }
.matter-steps li:not(:last-child)::after { content: ''; flex: 1; margin-left: 5px; border-bottom: 1px solid var(--border); }
.matter-steps span { width: 18px; height: 18px; display: grid; place-items: center; border: 1px solid var(--border); border-radius: 50%; font-size: 11px; }
.matter-steps .active { color: var(--primary); }
.matter-steps .done { color: #168269; }
.matter-steps .active span { background: var(--primary); color: var(--primary-foreground); }
.task-line { display: grid; grid-template-columns: auto minmax(68px,auto) 1fr auto; align-items: center; gap: 10px; padding-block: 9px; }
.matter-card :deep(button) { border-radius: 8px; }
@container (max-width: 530px) {
  .matter-card { padding: 12px; gap: 10px; }
  .task-line { grid-template-columns: auto 1fr auto; }
  .task-line > span:nth-child(3) { grid-column: 2 / -1; grid-row: 2; }
}
</style>
