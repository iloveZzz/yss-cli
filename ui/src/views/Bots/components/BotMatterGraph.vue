<script setup lang="ts">
import { computed, nextTick, shallowRef, toRef, useTemplateRef, watch } from 'vue'
import { CircleCheck, CircleDashed, List, Network, Orbit, Pause, ShieldQuestion, TriangleAlert } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, useDialogSnapshot } from '@/components/ui/dialog'
import { canReviewScopes } from '@yss/protocol/contracts/bot-channel-activity.js'
import { capabilityIssue, type ChannelCapability } from '@yss/protocol/contracts/bot-channel-capabilities.js'
import { handoffIssue } from '@yss/protocol/contracts/bot-channel-plan.js'
import { errorMessage } from '@/services/workbench'
import { Input } from '@/components/ui/input'
import { isClosedMatter } from '../schemas/channel-matter'
import type { ChannelMatter, MatterCommand } from '@/services/workbench-matters'
import type { DelegationTreeNodeView } from '@/services/workbench-delegation'
import { connectors, type ChannelFlow, type FlowNode } from '../schemas/channel-flow'
import { useChannelMotion } from '../hooks/useChannelMotion'
import { useHandoffMotion } from '../hooks/useHandoffMotion'
import BotLiveAvatar from './BotLiveAvatar.vue'

const props = defineProps<{
  members: ChannelCapability[]
  submit: (command: MatterCommand) => Promise<ChannelMatter>
  flow: ChannelFlow; item: ChannelMatter; nodes: DelegationTreeNodeView[]; manage: boolean; covered: boolean
  project: (id: string | null) => string; member: (id: string) => string; target?: string; located?: string
}>()
const emit = defineEmits<{
  located: []; approve: [ids: string[]]; trace: [traceId: string, id: string]; respond: [id: string]
}>()
const stage = useTemplateRef('stage')
const { reduced, system } = useChannelMotion()
const list = shallowRef(false)
const asList = computed(() => !!props.flow.fallback || list.value)
const rows = computed(() => {
  const levels = asList.value ? [props.flow.nodes] : props.flow.levels
  return levels.map((seats,i) => ({ seats, wires: i ? connectors(levels[i-1]!, seats) : undefined }))
})
const selection = shallowRef<number>()
const selectedDetail = computed(() => selection.value == null ? undefined : props.flow.nodes[selection.value])
const { displayed: detail, release } = useDialogSnapshot(() => selectedDetail.value)
const replacement = shallowRef('')
const remaining = shallowRef('')
const handoffError = shallowRef('')
const assigning = shallowRef(false)
const canChange = computed(() => props.manage && !props.flow.uncertain && !isClosedMatter(props.item) && props.item.status !== 'stopping')
const issue = computed(() => detail.value && handoffIssue(props.item, detail.value.step))
const candidates = computed(() => {
  const step = detail.value?.step
  const m = props.item
  if (!step || !canChange.value || issue.value) return []
  return props.members.filter(c => c.role === step.role && !c.dedicated && !c.blocked && c.hostCanAssign &&
    c.assistantId !== m.hostId && (!m.projectId || c.projectId === step.projectId) &&
    !m.plan?.steps.some(s => s.assistantId === c.assistantId || s.replaced.includes(c.assistantId)) &&
    !m.scopes.some(s => s.assistantId === c.assistantId && ['pending', 'approved'].includes(s.status)) &&
    !capabilityIssue(m.goal, step.role, c, true))
})
const recipient = computed(() => props.item.audience?.members.find(m => m.id === replacement.value))
function resetHandoff() {
  replacement.value = remaining.value = handoffError.value = ''
}
watch([selection, () => props.item.version], resetHandoff)
async function handoff() {
  const step = selectedDetail.value?.step
  const to = recipient.value
  if (!step || !to || !remaining.value.trim() || assigning.value || !candidates.value.some(m => m.assistantId === to.id)) return
  assigning.value = true
  handoffError.value = ''
  try {
    await props.submit({ action: 'reassignStep', matterId: props.item.id, requestId: crypto.randomUUID(),
      version: props.item.version, key: step.key, from: step.assistantId, to: to.id, digest: to.digest,
      remaining: remaining.value.trim(), reviewed: true })
    selection.value = undefined
  } catch (cause) { handoffError.value = errorMessage(cause) }
  finally { assigning.value = false }
}
const delegation = computed(() => props.nodes.find(n => !n.maskedUnauthorized && n.task.id === detail.value?.task?.id &&
  n.task.attemptCount === detail.value?.task?.attempt))
const flashes = useHandoffMotion(toRef(props,'flow'), stage, computed(() => asList.value || props.covered || !!detail.value))
const motionLabel = computed(() => system.value === 'reduce' ? '工作台或系统已减少动效' : reduced.value ? '开启动效' : '减少动效')
const review = (seat: FlowNode) => !!seat.requests.length && props.manage && !props.flow.uncertain && canReviewScopes(props.item)
let origin: HTMLElement | undefined
function inspect(seat: FlowNode, event: MouseEvent) {
  origin = event.currentTarget as HTMLElement
  origin.focus({ preventScroll: true })
  if (review(seat)) emit('approve', seat.requests.map(r => r.id))
  else selection.value = seat.index
}
function restore(event: Event) {
  event.preventDefault()
  if (origin?.isConnected) origin.focus({ preventScroll: true })
}
watch(() => props.flow.revision, () => { selection.value = undefined })
watch([stage, () => props.target], async ([root, target]) => {
  if (!root || !target) return
  await nextTick()
  if (target !== props.target || !root.isConnected) return
  const button = [...root.querySelectorAll<HTMLElement>('[data-step]')].find(el => el.dataset.step === target)
  button?.focus({ preventScroll: true })
  button?.scrollIntoView({ block: 'nearest', behavior: 'instant' })
  emit('located')
}, { flush: 'post', immediate: true })
</script>

<template>
  <section ref="stage" class="flow" aria-label="分工与依赖">
    <div class="flex items-center gap-1">
      <strong class="text-[13px]">分工与依赖</strong>
      <span class="me-auto ms-1 text-[11px] text-muted-foreground" :title="'第 ' + flow.revision + ' 版'">
        <template v-if="!flow.uncertain">{{ flow.nodes.filter(n => n.state === 'done').length }}/{{ flow.nodes.length }} 已核实</template>
        <template v-else>待核对</template>
      </span>
      <Button type="button" variant="ghost" size="icon-sm" :title="motionLabel" :aria-label="motionLabel"
        :disabled="system === 'reduce'" :aria-pressed="reduced || system === 'reduce'" @click="reduced = !reduced">
        <Pause v-if="reduced || system === 'reduce'" /><Orbit v-else />
      </Button>
      <Button v-if="!flow.fallback" type="button" variant="ghost" size="icon-sm"
        :title="list ? '切换为协作图' : '切换为分工列表'" :aria-label="list ? '切换为协作图' : '切换为分工列表'" @click="list = !list">
        <Network v-if="list" /><List v-else />
      </Button>
    </div>
    <p v-if="flow.fallback" class="text-muted-foreground">{{ flow.fallback }}</p>
    <div class="map" :class="{ list: asList }">
      <template v-for="(row, i) in rows" :key="i">
        <svg v-if="row.wires" class="wires" :class="{ join: row.wires.join }" viewBox="0 0 300 43" preserveAspectRatio="none" fill="none" aria-hidden="true">
          <g v-for="line in row.wires.paths" :key="line.d + line.target" :class="{ stem: line.stem }">
            <path :d="line.d" class="wire" :class="{ waiting: !line.ready }" />
            <g v-if="line.ready && flashes.has(line.target) && !flashes.get(line.target)?.request" :key="flashes.get(line.target)?.token" class="comet">
              <path v-for="part in ['aura','tail','spark']" :key="part" :class="part" :d="line.d" pathLength="100" />
            </g>
          </g>
          <circle v-if="row.wires.join" cx="150" cy="22" r="3" class="joint" />
        </svg>
        <div class="seats">
          <Button v-for="seat in row.seats" :key="seat.index" type="button" variant="outline" class="seat"
            :class="{ located: located === seat.locator, pulse: flashes.get(seat.step.key)?.request }"
            :data-state="seat.state" :data-step="seat.locator"
            :title="[seat.name,project(seat.step.projectId),seat.label,seat.detail].join(' · ')"
            :aria-label="[seat.caption, seat.label, seat.dependencyText, review(seat) ? '核对授权' : '查看分工与回执'].filter(Boolean).join(' · ')"
            @click="inspect(seat, $event)">
            <BotLiveAvatar handoff :identity="seat.step.assistantId" :avatar="seat.avatar" :size="26"
              :phase="seat.avatarPhase"
              :arrival="flashes.has(seat.step.key) && !!seat.token ? row.wires?.join ? 950 : 800 : undefined" />
            <span class="seat-copy min-w-0">
              <strong class="block truncate">{{ seat.caption }}</strong>
              <small class="block truncate">{{ seat.label }}</small>
              <span v-if="asList" class="extras">{{ project(seat.step.projectId) }} · {{ seat.task?.title || seat.detail }}
                <span v-if="seat.dependencyText" class="block">依赖 {{ seat.dependencyText }}</span>
              </span>
            </span>
            <CircleCheck v-if="seat.state === 'done'" /><ShieldQuestion v-else-if="seat.state === 'ask'" />
            <TriangleAlert v-else-if="seat.state === 'blocked'" /><i v-else-if="seat.state === 'active'" /><CircleDashed v-else />
          </Button>
        </div>
      </template>
    </div>
  </section>
  <Dialog :open="!!selectedDetail" @update:open="!$event && (selection = undefined)">
    <DialogContent v-if="detail" class="matter-dialog text-sm break-words sm:max-w-md" @close-auto-focus="release(); restore($event)">
      <DialogHeader>
        <DialogTitle>{{ detail.name }} · {{ detail.label }}</DialogTitle>
        <DialogDescription>{{ project(detail.step.projectId) }} · 第 {{ flow.revision }} 版分工
          {{ item.plan?.confirmation === 'confirmed' ? ' · 规则已确认' : '' }}</DialogDescription>
      </DialogHeader>
      <div class="grid max-h-[65dvh] gap-2 overflow-y-auto [overflow-wrap:anywhere]">
        <p>{{ detail.locating ? '先只读定位' : detail.step.write ? '按范围修改' : detail.step.independent ? '独立验收' : '只读核对' }} · {{ detail.detail }}</p>
        <p v-if="detail.dependencyText">依赖 {{ detail.dependencyText }}</p>
        <p v-if="detail.usable">可供获准的下游使用</p>
        <p v-if="detail.step.remaining || detail.step.handoff">改派自 {{ detail.step.replaced.map(member).join('、') }} · {{ detail.step.handoff || detail.step.remaining }}</p>
        <template v-if="detail.task">
          <strong>{{ detail.task.title }} · 第 {{ detail.task.attempt }} 次</strong>
          <p v-if="detail.task.candidate === 'written'">已写回 {{ detail.task.changedFiles.join('、') || '文件范围待核对' }}
            · {{ detail.task.validation?.checkedHead ? '已核对写回版本' : '验证凭据待核对' }}</p>
          <p v-if="detail.task.reason || detail.task.summary" class="whitespace-pre-wrap">{{ detail.task.reason || detail.task.summary }}</p>
          <p v-if="detail.receipt">本次回执 · {{ detail.receipt.status === 'processed' && detail.decision ?
            ({ accepted: '已接收', returned: '已退回', follow_up: '需跟进', stale: '已过期' })[detail.decision.decision] : '待核对' }}
            {{ detail.decision?.reason || detail.receipt.reason }}</p>
          <p v-else>暂无本次回执</p>
          <Button v-if="delegation?.canOpenConversation && delegation.task.calleeConversationId && detail.task.status === 'waiting_human'"
            variant="outline" size="sm" @click="emit('respond', delegation.task.calleeConversationId)">前往处理本轮申请</Button>
          <Button v-if="delegation?.canViewTrace" variant="outline" size="sm"
            @click="emit('trace',delegation.task.traceId,detail.task.id)">查看原任务追踪</Button>
        </template>
        <p v-else>暂无可核对的任务回执</p>
        <details v-if="(canChange || assigning) && detail.step.assistantId !== item.hostId" class="border-t pt-2">
          <summary class="cursor-pointer">更换接手人</summary>
          <p v-if="issue" class="py-2 text-xs">{{ issue }}</p>
          <p v-else-if="!candidates.length && !assigning" class="py-2 text-xs">暂无其他可接手此工程的同岗成员。</p>
          <div v-else class="mt-2 grid gap-2 text-xs">
            <p>原接手人 {{ detail.name }} · 已记录改动 {{ detail.task?.changedFiles.join('、') || '无' }}</p>
            <select v-model="replacement" class="rounded-md border bg-background p-1" aria-label="新接手人" :disabled="assigning">
              <option disabled value="">选择新接手人</option>
              <option v-for="c in candidates" :key="c.assistantId" :value="c.assistantId">{{ member(c.assistantId) }} · {{ c.projectName || '仅材料' }} · {{ c.service }}</option>
            </select>
            <p v-if="replacement && !recipient">请先在本事项接收范围中核对并批准该成员。</p>
            <template v-if="recipient">
              <p>交给 {{ recipient.name }} 的内容限本事项已批准的材料和剩余工作。原主持和已完成成果保留。确认后暂停，恢复主持前不会派发，写入需重新申请。</p>
              <Input v-model="remaining" maxlength="1200" aria-label="未完成的工作" placeholder="仅填写仍需完成的工作" :disabled="assigning" />
            </template>
            <p v-if="handoffError" role="alert">{{ handoffError }}</p>
            <div class="flex justify-end gap-2">
              <Button type="button" size="sm" variant="ghost" :disabled="assigning" @click="resetHandoff">取消</Button>
              <Button type="button" size="sm" :disabled="assigning || !recipient || !remaining.trim()" @click="handoff">已核对改动，确认更换</Button>
            </div>
          </div>
        </details>
      </div>
    </DialogContent>
  </Dialog>
</template>

<style scoped src="./bot-matter-graph.css"></style>
