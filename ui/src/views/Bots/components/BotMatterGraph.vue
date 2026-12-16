<script setup lang="ts">
import { computed, nextTick, shallowRef, toRef, useTemplateRef, watch } from 'vue'
import { CircleCheck, CircleDashed, List, Network, Orbit, Pause, ShieldQuestion, TriangleAlert } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { canReviewScopes } from '@yss/protocol/contracts/bot-channel-activity.js'
import type { ChannelMatter } from '@/services/workbench-matters'
import type { DelegationTreeNodeView } from '@/services/workbench-delegation'
import { connectors, type ChannelFlow, type FlowNode } from '../schemas/channel-flow'
import { useChannelMotion } from '../hooks/useChannelMotion'
import { useHandoffMotion } from '../hooks/useHandoffMotion'
import BotActivityRing from './BotActivityRing.vue'
import BotAvatar from './BotAvatar.vue'

const props = defineProps<{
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
const detail = computed(() => selection.value == null ? undefined : props.flow.nodes[selection.value])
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
            <BotActivityRing :identity="seat.step.assistantId" :running="!!seat.token" :pending="seat.state === 'ask'"
              :arrival="flashes.has(seat.step.key) && !!seat.token ? row.wires?.join ? 950 : 800 : undefined">
              <BotAvatar :avatar="seat.avatar" :identity="seat.step.assistantId" :size="26" />
            </BotActivityRing>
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
  <Dialog :open="!!detail" @update:open="!$event && (selection = undefined)">
    <DialogContent v-if="detail" class="matter-dialog text-sm break-words sm:max-w-md" @close-auto-focus="restore">
      <DialogHeader>
        <DialogTitle>{{ detail.name }} · {{ detail.label }}</DialogTitle>
        <DialogDescription>{{ project(detail.step.projectId) }} · 第 {{ flow.revision }} 版分工
          {{ item.plan?.confirmation === 'confirmed' ? ' · 规则已确认' : '' }}</DialogDescription>
      </DialogHeader>
      <div class="grid max-h-[65dvh] gap-2 overflow-y-auto [overflow-wrap:anywhere]">
        <p>{{ detail.locating ? '先只读定位' : detail.step.write ? '按范围修改' : detail.step.independent ? '独立验收' : '只读核对' }} · {{ detail.detail }}</p>
        <p v-if="detail.dependencyText">依赖 {{ detail.dependencyText }}</p>
        <p v-if="detail.usable">可供获准的下游使用</p>
        <p v-if="detail.step.remaining">改派自 {{ detail.step.replaced.map(member).join('、') }} · {{ detail.step.remaining }}</p>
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
      </div>
    </DialogContent>
  </Dialog>
</template>

<style scoped src="./bot-matter-graph.css"></style>
