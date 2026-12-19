<script setup lang="ts">
import { latestAttempts } from '@yss/protocol/contracts/bot-channel-activity.js'
import { decidedCheck } from '@yss/protocol/contracts/bot-matter.js'
import { ChevronDown, CircleCheck, CircleDashed, Files, GitBranch, ShieldCheck, TriangleAlert } from '@lucide/vue'
import BotMatterEvidence from './BotMatterEvidence.vue'
import BotMatterCoverage from './BotMatterCoverage.vue'
import MarkdownReading from '@/components/MarkdownReading.vue'
import { computed } from 'vue'
import { Button } from '@/components/ui/button'
import { dateLabel, dshReadOnlyView } from '@/services/workbench'
import type { BotCatalog } from '@/services/workbench-bots'
import { DELEGATION_STATUS_LABELS, delegationReceiptLabels, type DelegationTreeNodeView } from '@/services/workbench-delegation'
import type { ChannelMatter } from '@/services/workbench-matters'
import { checkLabel, formatVersions, minutes, nameOf, scopeLabels } from '../schemas/channel-matter'

const props = defineProps<{
  item: ChannelMatter; catalog: BotCatalog; mode: 'proof' | 'trace' | 'control'; nodes: DelegationTreeNodeView[]
}>()
const emit = defineEmits<{ trace: [traceId: string, id: string]; round: [id: string] }>()
const project = (id: string | null) => props.catalog.projects.find(row => row.id === id)?.name || id || '未绑定工程'
const name = (id: string) => nameOf(id, props.catalog.catalog.assistants)
const latest = computed(() => latestAttempts(props.item))
const traceNodes = computed(() => new Map(props.nodes.filter(node => node.canViewTrace && !node.maskedUnauthorized).map(row => [row.task.id, row.task])))
const changedFiles = computed(() => {
  const edits = new Set<string>()
  const attributed = new Set<string>()
  for (const round of props.item.rounds) {
    for (const path of round.changedFiles) {
      edits.add(project(round.projectId) + ' · ' + path)
      attributed.add(path)
    }
  }
  for (const task of props.item.tasks) {
    if (task.candidate !== 'written') continue
    for (const path of task.changedFiles) {
      edits.add(project(task.projectId) + ' · ' + path)
      attributed.add(path)
    }
  }
  for (const path of props.item.changedFiles) if (!attributed.has(path)) edits.add(path)
  return [...edits]
})
const fileSummary = computed(() => {
  const files = changedFiles.value
  if (!files.length) return '暂无记录'
  if (files.length > 2) return files.length + ' 个文件'
  return files.map(file => file.split(' · ').at(-1)).join('、')
})
const checkedWrites = computed(() => {
  const written = latest.value.filter(task => task.managed && task.candidate === 'written')
  const checked = written.filter(task => task.validation?.verified && !task.validation.failed && task.validation.checkedHead)
  return written.length ? checked.length + '/' + written.length + ' 已核实' : '尚未写回'
})
const checks = computed(() => props.item.checks.map(check => {
  const entries = props.item.evidence.filter(e => e.checkId === check.id).reverse()
  const current = entries.find(e => e.id === check.evidenceId)
  const label = checkLabel(props.item, check)
  return { check, label, current, passed: label === '已通过',
    history: entries.filter(e => e !== current) }
}))
const passed = computed(() => checks.value.filter(row => row.passed).length)
const decisionLabels = { accepted: '已采纳', returned: '已退回', follow_up: '继续跟进', stale: '已过期' }
const openRounds = computed(() => props.item.rounds.filter(row => !row.endedAt))
const queued = computed(() => latest.value.filter(row => row.status === 'queued'))
const outstanding = computed(() => props.item.receipts.filter(row => !['processed', 'aborted'].includes(row.status)))
const roundStates = { running: '执行中', waiting: '等待中', completed: '已结束', failed: '失败', interrupted: '已中断', canceled: '已中止', unverifiable: '退出待核对' }
</script>

<template>
  <div class="review grid gap-3">
    <details v-if="mode === 'proof'" class="goal">
      <summary>
        <span class="min-w-0 flex-1 truncate">{{ item.displayTitle || item.goal }}</span>
        <span class="shrink-0 text-[12px] text-primary">原始需求</span><ChevronDown :size="14" />
      </summary>
      <p class="whitespace-pre-wrap pt-2">{{ item.originalGoal || item.goal }}</p>
      <p v-if="item.originalGoal && item.originalGoal !== item.goal" class="whitespace-pre-wrap">当前目标 · {{ item.goal }}</p>
    </details>
    <strong v-else>{{ item.goal }}</strong>
    <p v-if="mode !== 'proof'">{{ name(item.hostId) }}主持 · 自动轮次 {{ item.budget.usedRounds }}/{{ item.budget.maxRounds }}
      · 活跃 {{ minutes(item.budget.usedActiveMs) }}/{{ minutes(item.budget.maxActiveMs) }} 分钟</p>
    <details v-if="mode === 'proof'" class="meta">
      <summary>
        <Files :size="15" /><span class="shrink-0">文件改动</span>
        <span class="ms-auto truncate">{{ fileSummary }}</span><ChevronDown :size="14" />
      </summary>
      <p v-for="file in changedFiles" :key="file" class="select-text">{{ file }}</p>
      <p v-if="!changedFiles.length">尚未记录文件改动。</p>
    </details>
    <p v-else-if="changedFiles.length" class="whitespace-pre-wrap">实际改动 · {{ changedFiles.join('、') }}</p>
    <p v-else>尚未记录文件改动。</p>
    <details v-if="mode === 'proof' && item.tasks.some(t => t.managed)" class="meta">
      <summary><ShieldCheck :size="15" />写回与验证凭据<span class="ms-auto">{{ checkedWrites }}</span><ChevronDown :size="14" /></summary>
      <div v-for="task in item.tasks.filter(t => t.managed)" :key="task.id + ':' + task.attempt" class="mt-2 border-t pt-2">
        <strong>{{ name(task.calleeAssistantId) }} · {{ project(task.projectId) }} · 第 {{ task.attempt }} 次<template v-if="!latest.includes(task)"> · 历史</template></strong>
        <p>检出版本 · {{ task.inputVersion || '未记录' }}</p>
        <p>{{ task.candidate === 'written' ? '已写回，提交状态以工程为准' : '未写回' }} · {{ task.changedFiles.join('、') || '未记录文件' }}</p>
        <p>验证凭据 · {{ task.validation?.digest || '未提供' }}</p>
        <p v-for="check in task.validation?.checks" :key="check.id">{{ check.source }} · {{ check.status || '未记录结果' }} · {{ check.evidence || '待核对' }}</p>
      </div>
    </details>
    <details v-if="mode === 'proof' && Object.keys(item.versions).length" tabindex="-1" data-matter-section="versions" class="meta">
      <summary><GitBranch :size="15" />当前版本<span class="ms-auto">{{ Object.keys(item.versions).length }} 项</span><ChevronDown :size="14" /></summary>
      <p class="select-text">{{ formatVersions(item.versions, project, false) }}</p>
    </details>
    <details v-else-if="Object.keys(item.versions).length">
      <summary class="cursor-pointer text-primary">当前版本 · {{ formatVersions(item.versions, project) }}</summary>
      <p class="select-text pt-1">{{ formatVersions(item.versions, project, false) }}</p>
    </details>
    <p v-else tabindex="-1" data-matter-section="versions">未记录版本</p>
    <div v-for="entry in item.deliveries" :key="entry.id" class="rounded-lg bg-muted p-2">
      独立交付「{{ entry.title }}」由 {{ entry.owner }} 负责 · {{ entry.accepted ? '已验收' : '尚未验收' }} · {{ entry.gaps.join('、') }}
      <p>接管和终止频道事项不会暂停该交付。</p>
    </div>
    <template v-if="mode !== 'proof'">
      <div v-for="scope in item.scopes" :key="scope.id">
        {{ scopeLabels[scope.status] }} · {{ project(scope.projectId) }} · {{ name(scope.assistantId) }} · {{ scope.scope }} · {{ scope.checkout }}
      </div>
      <div v-if="mode === 'control'" class="rounded-lg bg-muted/60 p-2">
        <strong>在途 {{ openRounds.length }} 轮 · 排队 {{ queued.length }} 项 · 待处理 {{ outstanding.length }} 批</strong>
        <p v-for="row in openRounds" :key="row.jobId">{{ name(row.assistantId) }} · {{ project(row.projectId) }} · {{ roundStates[row.status] }}</p>
        <p v-for="row in queued" :key="row.id">{{ name(row.calleeAssistantId) }} · <MarkdownReading mode="summary" :source="row.title" /> · 排队中</p>
        <p v-for="row in outstanding" :key="row.batchId">{{ name(row.recipientId) }} · {{ delegationReceiptLabels[row.status] }} · {{ row.reason }}</p>
      </div>
      <details v-if="item.rounds.length || item.tasks.length || item.receipts.length" :open="mode === 'trace'">
        <summary class="cursor-pointer text-primary">轮次、分工和回执记录</summary>
        <div class="mt-2 grid gap-3">
          <div v-for="row in [...item.rounds].reverse()" :key="row.jobId" class="border-t pt-2">
            <strong>{{ name(row.assistantId) }} · {{ project(row.projectId) }} · {{ roundStates[row.status] }}</strong>
            <p>{{ row.automatic ? '自动' : '手动' }} · 已启动 {{ dateLabel(row.startedAt) }} · {{ minutes(row.activeMs) }} 分钟</p>
            <MarkdownReading v-if="row.reason || row.summary" mode="disclosure" label="回执内容" :source="row.reason || row.summary || ''" />
            <Button v-if="!row.delegationId" type="button" variant="link" @click="emit('round', row.jobId)">返回原轮次</Button>
          </div>
          <div v-for="row in [...item.tasks].reverse()" :key="row.id + ':' + row.attempt" class="border-t pt-2">
            <strong>{{ name(row.callerAssistantId) }} → {{ name(row.calleeAssistantId) }} · {{ project(row.projectId) }} · 第 {{ row.attempt }} 次</strong>
            <p><MarkdownReading mode="summary" :source="row.title" /> · {{ DELEGATION_STATUS_LABELS[row.status] }} · {{ row.startedAt ? '启动于 ' + dateLabel(row.startedAt) : '尚未启动' }}</p>
            <p>检出版本 {{ row.inputVersion || '未记录' }}<template v-if="row.candidate === 'written'"> · 已写回，提交状态以工程为准</template> · {{ row.evidenceRef || '尚未提供证据' }}</p>
            <MarkdownReading v-if="row.reason || row.summary" mode="disclosure" label="回执内容" :source="row.reason || row.summary || ''" />
            <Button v-if="!dshReadOnlyView && traceNodes.get(row.id)?.attemptCount === row.attempt" variant="link" type="button" @click="emit('trace', traceNodes.get(row.id)!.traceId, row.id)">查看分工与回执全文</Button>
          </div>
          <div v-for="receipt in item.receipts" :key="receipt.batchId" class="space-y-1 border-t pt-2">
            <p>{{ delegationReceiptLabels[receipt.status] }} · 原接收者 {{ name(receipt.recipientId) }} · {{ dateLabel(receipt.updatedAt) }} {{ receipt.reason }}</p>
            <p v-for="(decision, taskId) in receipt.decisions" :key="taskId">
              {{ item.tasks.find(task => task.id === taskId)?.title || taskId }} · 第 {{ decision.attempt }} 次 · {{ decisionLabels[decision.decision] }} · {{ dateLabel(decision.at) }}
              <MarkdownReading v-if="decision.reason" mode="summary" class="block" :source="decision.reason" />
            </p>
          </div>
        </div>
      </details>
      <details v-if="mode === 'trace' && (item.budget.blockReason || item.isolation?.suspended)" class="rounded-md bg-muted p-2">
        <summary class="cursor-pointer font-medium">受阻原始记录</summary>
        <p v-if="item.budget.blockReason" class="mt-1 select-text whitespace-pre-wrap [overflow-wrap:anywhere]">{{ item.budget.blockReason }}</p>
        <p v-if="item.isolation?.suspended && item.isolation.suspended !== item.budget.blockReason" class="mt-1 select-text whitespace-pre-wrap [overflow-wrap:anywhere]">{{ item.isolation.suspended }}</p>
      </details>
      <div v-if="item.blockers.length" class="text-amber-800">
        <p v-for="reason in item.blockers" :key="reason">{{ reason }}</p>
      </div>
      <p v-if="item.nextStep && !item.blockers.includes(item.nextStep)">下一步 · {{ item.nextStep }}</p>
    </template>
    <ol v-if="mode === 'trace'" data-matter-section="trace" tabindex="-1" class="divide-y divide-border">
      <li v-for="(row,index) in [...item.history].reverse()" :key="index" class="py-2">{{ dateLabel(row.at) }} · {{ row.message }}</li>
    </ol>
    <p v-else-if="mode === 'control'">已通过 {{ item.checks.filter(check => checkLabel(item, check) === '已通过').length }} / {{ item.checks.length }} 项验收条件</p>
    <template v-else>
      <details v-if="item.verifiedLabels?.length" class="meta">
        <summary>已核实来源<ChevronDown class="ms-auto" :size="14" /></summary>
        <div v-for="label in item.verifiedLabels" :key="label.name + label.at" class="rounded-lg bg-muted/60 p-2">
          {{ label.name }} · {{ label.value }} · {{ label.source }}<br>
          {{ label.confirmedBy }} 于 {{ dateLabel(label.at) }} 核实 · {{ item.checks.filter(c => label.checkIds.includes(c.id)).map(c => decidedCheck(item, c)).join('、') }}
        </div>
      </details>
      <div v-if="checks.length" data-matter-section="proof" tabindex="-1" class="checks">
        <div class="flex items-center justify-between gap-2 pb-1 font-semibold">
          验收条件<span :class="{ verified: passed === checks.length }">{{ passed }}/{{ checks.length }} 已通过</span>
        </div>
        <details v-for="{ check, current, history, label, passed: valid } in checks" :key="check.id" class="check">
          <summary>
            <CircleCheck v-if="valid" class="verified" :size="16" />
            <CircleDashed v-else-if="check.status === 'pending'" :size="16" />
            <TriangleAlert v-else class="text-amber-700" :size="16" />
            <span class="min-w-0 flex-1">{{ check.id }} · {{ decidedCheck(item, check) }}</span>
            <span :class="valid ? 'sr-only' : 'text-[12px] text-amber-700'">{{ label }}</span>
            <ChevronDown :size="14" />
          </summary>
          <div class="grid gap-2 pb-3 text-[12px]">
            <p v-if="check.needsSources" class="text-amber-800">尚需明确必需工程。</p>
            <template v-if="check.requiredSources">
              <p>需要 · {{ check.requiredSources.names.map(project).join(' × ') }}</p>
              <p v-for="file in check.requiredSources.files" :key="file.projectId + file.path" class="text-muted-foreground">{{ project(file.projectId) }} · {{ file.path }}</p>
            </template>
            <p v-if="check.reason" class="text-amber-800">{{ check.reason }}</p>
            <p v-if="!check.evidenceId">{{ dshReadOnlyView ? '无权查看原始证据' : '尚未提供证据' }}</p>
            <p v-else-if="!current">{{ dshReadOnlyView ? '无权查看原始证据' : '原始证据暂不可用' }}</p>
            <div v-if="current" class="rounded-md bg-muted/60 p-2">
              <strong>{{ current.stale ? '已失效' : check.status === 'returned' ? '已退回' : '当前证据' }} · {{ current.passed ? valid ? '已通过' : '待核对' : '未通过' }}</strong>
              <BotMatterEvidence :entry="current" :project="project" :name="name" />
            </div>
            <details v-for="entry in history" :key="entry.id" class="rounded-md bg-muted/60 p-2">
              <summary class="cursor-pointer">历史证据 · {{ dateLabel(entry.at) }} · {{ entry.passed ? '当时上报通过' : '未通过' }}{{ entry.stale ? ' · 已失效' : '' }}</summary>
              <BotMatterEvidence :entry="entry" :project="project" :name="name" />
            </details>
          </div>
        </details>
      </div>
      <p v-else class="text-amber-800">还没有验收条件。</p>
      <BotMatterCoverage :item="item" />
    </template>
  </div>
</template>

<style scoped>
.review { grid-template-columns: minmax(0, 1fr); font-size: 12px; overflow-wrap: anywhere; line-height: 1.6; }
.goal > summary, .meta > summary, .check > summary {
  display: flex; align-items: center; gap: 9px; list-style: none; cursor: pointer; font-size: 13px;
}
.goal > summary::-webkit-details-marker, .meta > summary::-webkit-details-marker, .check > summary::-webkit-details-marker { display: none; }
.goal > summary { font-weight: 600; }
.meta > summary { min-height: 30px; }
.meta > summary .ms-auto, summary > svg:last-child { color: var(--muted-foreground, #536584); }
summary > svg { flex: none; }
.meta[open] > summary > svg:last-child, .goal[open] > summary > svg, .check[open] > summary > svg:last-child { transform: rotate(180deg); }
.checks { font-size: 13px; }
.check { border-top: 1px solid var(--border, #e4e9f0); }
.check > summary { min-height: 42px; padding-block: 7px; }
.check > summary:hover, .meta > summary:hover { color: var(--primary); }
.verified { color: #13765c; }
</style>
