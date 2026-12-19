<script setup lang="ts">
import { computed, useTemplateRef } from 'vue'
import { ChevronRight, CircleCheck, FileCheck2, Files, History, ShieldCheck } from '@lucide/vue'
import { canConsumeCandidate, isolationPlan, isolatedProof, returnedReview, stepState } from '@yss/protocol/contracts/bot-channel-plan.js'
import { deliveryIdentity } from '@yss/protocol/contracts/bot-matter-experience.js'
import { Button } from '@/components/ui/button'
import type { ChannelMatter, MatterCommand } from '@/services/workbench-matters'
import { isClosedMatter, matterSummary, matterStatusLabel, type MatterSection } from '../schemas/channel-matter'
import BotMatterIsolation from './BotMatterIsolation.vue'
import type { SpecUpdate } from '../hooks/useSpecUpdates'
import BotMatterExperience from './BotMatterExperience.vue'
import BotMatterDelivery from './BotMatterDelivery.vue'
import BotMatterProposal from './BotMatterProposal.vue'
import BotSpecWatch from './BotSpecWatch.vue'

const props = defineProps<{
  update?: SpecUpdate; item: ChannelMatter; label?: string; manage: boolean; coordinate: boolean; summaryOnly: boolean
  canStop: boolean; busy: boolean; uncertain: boolean; submit: (command: MatterCommand) => Promise<ChannelMatter>
}>()
const emit = defineEmits<{ details: [target: EventTarget | null, section: MatterSection]; control: [action: 'takeover'|'resume']; stop: []
  refresh: []; compare: []; revision: [version: string]; repair: [id: string] }>()
const isolated = computed(() => isolationPlan(props.item))
const proof = computed(() => isolated.value && isolatedProof(props.item))
const delivery = computed(() => proof.value ? deliveryIdentity(props.item) : undefined)
const canReviewAgain = computed(() => {
  const m = props.item
  return props.manage && !props.summaryOnly && !m.isolation?.suspended &&
    m.budget.maxRounds - m.budget.usedRounds > 2 && m.plan?.steps.some(s => !!returnedReview(m,s))
})
const review = computed(() => {
  const m = props.item
  if (!isolated.value || proof.value) return ''
  if (m.isolation?.verifying) return '正在实测本次组合'
  const step = m.plan?.steps.find(s => s.independent)
  if (step && returnedReview(m,step)) return canReviewAgain.value ? '可再次只读核对，沿用已有候选' : '已退回，请先核对剩余预算'
  const failed = m.checks.filter(c => c.status === 'failed').length
  if (failed) return failed + ' 项未通过'
  if (m.isolation?.suspended || m.budget.blockReason) return '实测暂停，待核对'
  if (step && stepState(m,step) === '候选已核对，等待组合实测') return '候选已核对，等待组合实测'
  return '待验证 · ' + m.checks.length + ' 项'
})
const versionSummary = computed(() => {
  if (delivery.value) return delivery.value.slice(0,10)
  const m = props.item
  const writers = m.plan?.steps.filter(step => step.write) ?? []
  const validated = writers.filter(step => canConsumeCandidate(m,step))
  return validated.length ? '候选已核验 ' + validated.length + ' / ' + writers.length : '待验证'
})
const hostConflict = computed(() => props.item.plan?.steps.some(step =>
  step.assistantId === props.item.hostId && (step.independent || step.write)))
const live = computed(() => !isClosedMatter(props.item) && props.item.status !== 'stopping')
const delivered = computed(() => !!props.item.isolation && props.item.status === 'completed')
const disabled = computed(() => props.busy || props.uncertain)
const budgetWarning = computed(() => {
  const budget = props.item.budget
  return budget.usedRounds >= budget.maxRounds - 1 || budget.usedActiveMs >= budget.maxActiveMs * 0.9 ||
    budget.blockedCount >= budget.blockLimit - 1 && budget.blockedCount > 0 || budget.blockReason
})
const status = computed(() => props.uncertain ? '待核对' : matterStatusLabel(props.item))
const isolation = useTemplateRef('isolation')
function showVersions(event: Event) {
  if (delivered.value && !disabled.value && isolation.value?.openArtifacts()) return
  emit('details', event.currentTarget, 'versions')
}
defineExpose({ approve: (ids?: string[]) => isolation.value?.openApproval(ids) })
</script>
<template>
  <article id="bot-matter-card" class="mx-auto my-3 w-full max-w-3xl rounded-xl border bg-card p-4 text-sm [overflow-wrap:anywhere]" aria-label="协作事项回执">
    <header class="flex items-center gap-2.5">
      <FileCheck2 class="size-5 shrink-0 text-primary" />
      <div class="min-w-0 flex-1">
        <h3 class="truncate font-semibold" :title="label">{{ summaryOnly ? '协作事项' : label }}</h3>
        <p v-if="!summaryOnly" class="mt-0.5 text-xs text-muted-foreground">
          <template v-if="isolated">隔离成果 · </template>{{ new Date(item.updatedAt).toLocaleString('zh-CN',{dateStyle:'short', timeStyle:'short'}) }}
        </p>
      </div>
      <span class="inline-flex shrink-0 items-center gap-1 rounded-md bg-muted px-2 py-1 text-xs font-medium"
        :class="{ 'text-emerald-700 dark:text-emerald-300': delivered && !uncertain }" role="status">
        <CircleCheck v-if="delivered && !uncertain" class="size-4" />{{ status }}
      </span>
    </header>
    <template v-if="!summaryOnly">
      <div v-if="isolated" class="mt-3 divide-y rounded-lg bg-muted/60 text-xs">
        <button type="button" class="flex w-full items-center gap-2 p-3 text-start" @click="emit('details', $event.currentTarget, 'proof')">
          <FileCheck2 class="size-4 shrink-0" /><span class="shrink-0">查看验收</span>
          <span class="ms-auto text-end font-medium">{{ proof ? item.checks.length + ' / ' + item.checks.length + ' 通过' : review }}</span><ChevronRight class="size-4 shrink-0" />
        </button>
        <button type="button" class="flex w-full items-center gap-2 p-3 text-start" @click="showVersions">
          <Files class="size-4" />受测版本
          <span class="ms-auto truncate">{{ versionSummary }}</span><ChevronRight class="size-4" />
        </button>
      </div>
      <p v-if="live && hostConflict" class="mt-3 text-sm" role="status">
        主持人不能向自己派工。请在「过程」中移交主持，或补充独立成员。其他可办步骤继续。
      </p>
      <p v-if="delivered" class="mt-3 flex items-center gap-2 text-xs text-muted-foreground"><ShieldCheck class="size-4 shrink-0" />交付时原工程未改，未发布。</p>
      <p v-else class="mt-2 text-sm leading-relaxed">{{ matterSummary(item) }}</p>
      <p v-if="delivered && !item.isolation?.application" class="mt-1 text-xs text-muted-foreground">本版没有可启动的应用原件，可查看验收和取回变更。</p>
      <Button v-if="manage && item.repairSource" variant="link" size="sm" class="px-0" :disabled="disabled" @click="emit('repair',item.repairSource.matterId)">
        查看原交付版 {{ item.repairSource.deliveryId.slice(0,10) }}
      </Button>
      <BotMatterProposal v-if="manage && item.preparation" :key="item.id" :item="item" :busy="disabled" :submit="submit" />
      <slot />
      <p v-if="live && budgetWarning" class="mt-1 text-xs text-muted-foreground">
        已用 {{ item.budget.usedRounds }}/{{ item.budget.maxRounds }} 轮 · 剩余 {{ Math.max(0, Math.ceil((item.budget.maxActiveMs - item.budget.usedActiveMs) / 60000)) }} 人分钟
        <template v-if="item.budget.blockedCount"> · 同因受阻 {{ item.budget.blockedCount }}/{{ item.budget.blockLimit }} 次</template>
      </p>
    </template>
    <div class="mt-3 flex flex-wrap items-center gap-2">
      <BotMatterDelivery v-if="manage && !summaryOnly && delivery && (delivered || item.isolation?.application)"
        :key="delivery" :item="item" :busy="disabled" @repair="emit('repair',$event)" @refresh="emit('refresh')" />
      <BotMatterIsolation v-if="isolated" ref="isolation" :item="item" :manage="manage" :busy="disabled" :submit="submit" />
      <Button v-if="canReviewAgain" size="sm" type="button" :disabled="disabled" @click="emit('control','resume')">重新只读核对</Button>
      <Button v-if="coordinate && live && !summaryOnly" size="sm" variant="outline" :disabled="disabled"
        @click="emit('control',item.takenOver || item.deferred ? 'resume' : 'takeover')">
        {{ item.takenOver || item.deferred ? '继续' : '接管' }}
      </Button>
      <Button v-if="canStop && live" size="sm" variant="ghost" :disabled="busy" @click="emit('stop')">停止此工作</Button>
      <Button v-if="!summaryOnly" size="sm" class="ms-auto" variant="ghost" @click="emit('details', $event.currentTarget, 'trace')"><History />过程</Button>
    </div>
    <BotMatterExperience v-if="manage && !summaryOnly && isolated && (proof || item.observations?.length)"
      :key="item.id" :item="item" :busy="disabled" :submit="submit" />
    <BotSpecWatch v-if="manage && !item.preparation && !item.repairSource && item.specSource && item.status === 'completed'" :update="update" @compare="emit('compare')" :item="item" :disabled="disabled"
      @refresh="emit('refresh')" @revision="emit('revision',$event)" />
  </article>
</template>
