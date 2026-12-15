<script setup lang="ts">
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
const traceNodes = computed(() => new Map(props.nodes.filter(node => node.canViewTrace && !node.maskedUnauthorized).map(row => [row.task.id, row.task.traceId])))
const changedFiles = computed(() => {
  const edits = new Set<string>()
  const attributed = new Set<string>()
  for (const round of props.item.rounds) {
    for (const path of round.changedFiles) {
      edits.add(project(round.projectId) + ' · ' + path)
      attributed.add(path)
    }
  }
  for (const path of props.item.changedFiles) if (!attributed.has(path)) edits.add(path)
  return [...edits]
})
const decisionLabels = { accepted: '已采纳', returned: '已退回', follow_up: '继续跟进', stale: '已过期' }
const openRounds = computed(() => props.item.rounds.filter(row => !row.endedAt))
const queued = computed(() => props.item.tasks.filter(row => row.status === 'queued'))
const outstanding = computed(() => props.item.receipts.filter(row => !['processed', 'aborted'].includes(row.status)))
const roundStates = { running: '执行中', waiting: '等待中', completed: '已结束', failed: '失败', interrupted: '已中断', canceled: '已中止', unverifiable: '退出待核对' }
</script>

<template>
  <div class="review grid gap-3 text-xs">
    <strong>{{ item.goal }}</strong>
    <p v-if="mode !== 'proof'">{{ name(item.hostId) }}主持 · 自动轮次 {{ item.budget.usedRounds }}/{{ item.budget.maxRounds }}
      · 活跃 {{ minutes(item.budget.usedActiveMs) }}/{{ minutes(item.budget.maxActiveMs) }} 分钟</p>
    <p v-if="changedFiles.length" class="whitespace-pre-wrap">实际改动 · {{ changedFiles.join('、') }}</p>
    <p v-else>尚未记录文件改动。</p>
    <details v-if="Object.keys(item.versions).length">
      <summary class="cursor-pointer text-primary">当前版本 · {{ formatVersions(item.versions, project) }}</summary>
      <p class="select-text pt-1">{{ formatVersions(item.versions, project, false) }}</p>
    </details>
    <p v-else>未记录版本</p>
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
            <p>采用 {{ row.inputVersion || '未记录版本' }} · {{ row.evidenceRef || '尚未提供证据' }}</p>
            <MarkdownReading v-if="row.reason || row.summary" mode="disclosure" label="回执内容" :source="row.reason || row.summary || ''" />
            <Button v-if="!dshReadOnlyView && traceNodes.has(row.id)" variant="link" type="button" @click="emit('trace', traceNodes.get(row.id)!, row.id)">查看分工与回执全文</Button>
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
      <div v-if="item.blockers.length" class="text-amber-800">
        <p v-for="reason in item.blockers" :key="reason">{{ reason }}</p>
      </div>
      <p v-if="item.nextStep && !item.blockers.includes(item.nextStep)">下一步 · {{ item.nextStep }}</p>
    </template>
    <ol v-if="mode === 'trace'" class="divide-y divide-border">
      <li v-for="(row,index) in [...item.history].reverse()" :key="index" class="py-2">{{ dateLabel(row.at) }} · {{ row.message }}</li>
    </ol>
    <p v-else-if="mode === 'control'">已通过 {{ item.checks.filter(check => checkLabel(item, check) === '已通过').length }} / {{ item.checks.length }} 项验收条件</p>
    <template v-else>
      <div v-for="label in item.verifiedLabels" :key="label.name + label.at" class="rounded-lg bg-muted/60 p-2">
        {{ label.name }} · {{ label.value }} · {{ label.source }}<br>
        {{ label.confirmedBy }} 于 {{ dateLabel(label.at) }} 核实 · {{ item.checks.filter(c => label.checkIds.includes(c.id)).map(c => c.expected).join('、') }}
      </div>
      <p v-if="!item.checks.length" class="text-amber-800">还没有验收条件。</p>
      <section v-for="check in item.checks" :key="check.id" class="space-y-1 border-t pt-2">
        <strong>{{ checkLabel(item, check) }} · {{ check.expected }}</strong>
        <p v-if="check.needsSources" class="text-amber-800">尚需明确必需工程。</p>
        <template v-if="check.requiredSources">
          <p>需要 · {{ check.requiredSources.names.map(project).join(' × ') }}</p>
          <p v-for="file in check.requiredSources.files" :key="file.projectId + file.path" class="text-muted-foreground">{{ project(file.projectId) }} · {{ file.path }}</p>
        </template>
        <p v-if="check.reason" class="text-amber-800">{{ check.reason }}</p>
        <p v-if="!check.evidenceId">{{ dshReadOnlyView ? '无权查看原始证据' : '尚未提供证据' }}</p>
        <p v-else-if="!item.evidence.some(e => e.id === check.evidenceId)">{{ dshReadOnlyView ? '无权查看原始证据' : '原始证据暂不可用' }}</p>
        <div v-for="entry in [...item.evidence].reverse().filter(row => row.checkId === check.id)" :key="entry.id"
          class="space-y-1 rounded-md bg-muted/60 p-2">
          <strong>{{ entry.stale ? '未采纳或已失效' : entry.id !== check.evidenceId ? '历史证据' : check.status === 'returned' ? '已退回' : '当前证据' }}
            · {{ entry.passed ? '上报通过' : '未通过' }}</strong>
          <details>
            <summary class="cursor-pointer">采用 · {{ formatVersions(entry.versions, project) }}</summary>
            <p class="select-text">{{ formatVersions(entry.versions, project, false) }}</p>
          </details>
          <p v-if="entry.unavailable?.length && !entry.stale" class="text-amber-800">暂无法核对 · {{ entry.unavailable.join('、') }}</p>
          <p v-for="file in entry.files" :key="file.projectId + file.path">{{ project(file.projectId) }} · {{ file.path }}</p>
          <p>{{ entry.independent ? '独立验证' : '依赖版本 · ' + entry.dependsOn.map(project).join('、') }}</p>
          <p>来源 · {{ entry.source }} · {{ entry.assistantId ? name(entry.assistantId) : '人工登记' }} · {{ dateLabel(entry.at) }}</p>
          <p>环境 · {{ entry.environment }}</p>
          <p class="whitespace-pre-wrap">步骤 · {{ entry.steps }}</p>
          <p class="whitespace-pre-wrap">实测 · {{ entry.actual }}</p>
          <p>未覆盖范围 · {{ entry.uncovered || '未说明' }}</p>
        </div>
      </section>
    </template>
  </div>
</template>

<style scoped>
.review { overflow-wrap: anywhere; line-height: 1.6; }
</style>
