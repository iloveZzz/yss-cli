<script setup lang="ts">
import { computed, ref } from 'vue'
import { listCoordinatorMandates, confirmChildRevoked, revokeCoordinatorMandate, type CoordinatorMandateItem } from '@/services/workbench-bots'
import { useBotRecordActions } from '@/hooks/useBotRecordActions'
import { Button } from '@/components/ui/button'

const props = defineProps<{ readOnly: boolean; specId?: string; projects: Array<{ id: string; name: string }>; focusId: string }>()
const emit = defineEmits<{ refreshOverview: [] }>()
const coordinators = ref<CoordinatorMandateItem[]>([])
const ended = (item: CoordinatorMandateItem) => ['completed', 'revoked', 'superseded'].includes(item.status)
const states: Record<string, string> = {
  active: '进行中', completed: '已完成', revoked: '已撤权', revoking: '撤权中', suspended: '已暂停', superseded: '已替代',
  running: '执行中', waitingStage: '等待派发', paused: '已暂停', failedOrSuspended: '执行中断', upstreamChanged: '上游已变化',
  blockedByDependency: '等待依赖', revoking_paused: '撤权待核对', frozen: '已冻结', frozenWaived: '已豁免重跑',
}
const label = (projectId: string) => props.projects.find(item => item.id === projectId)?.name || projectId
const visible = computed(() => coordinators.value.filter(row => row.id === props.focusId && !ended(row)))
const { busy, errorBanner, statusBanner, runAction } = useBotRecordActions(async signal => {
  const result = await listCoordinatorMandates(signal)
  if (signal.aborted) return
  coordinators.value = result.items
}, () => emit('refreshOverview'), {
  target: () => props.focusId && 'coord-' + props.focusId,
  clearRecords() {
    coordinators.value = []
  },
})
async function handleRevokeCoordinator(id: string) {
  await runAction(async () => {
    const result = await revokeCoordinatorMandate(id, { reason: '操作者撤销全部子仓授权' })
    return result.stalledNotice || (result.mandate.status === 'revoked' ? '全部子仓授权已撤回。' : '已请求撤回授权，正在等待子仓停止。')
  }, '已请求撤回授权。')
}

</script>

<template>
  <section class="min-w-0 space-y-3">
    <p v-if="errorBanner" role="alert" class="text-sm text-destructive">{{ errorBanner }}</p>
    <p v-if="statusBanner" role="status" class="text-sm text-muted-foreground">{{ statusBanner }}</p>
    <div>
      <p v-if="!visible.length" class="text-xs text-muted-foreground">该授权已处理或不可访问。</p>
      <ul v-else class="mt-2 space-y-2">
        <li v-for="coord in visible" :key="coord.id" :id="'coord-' + coord.id" tabindex="-1" class="rounded-md border border-border p-3 text-xs">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <strong>v{{ coord.version }} · {{ coord.specId }}（{{ states[coord.status] || coord.status }}）</strong>
            <span class="tabular-nums text-muted-foreground">全局轮次 {{ coord.usedTotalRounds }}/{{ coord.globalBudget.maxTotalRounds }}</span>
          </div>
          <div class="mt-2 grid gap-2 sm:grid-cols-2">
            <div v-for="child in coord.children" :key="child.projectId" class="rounded border border-border/70 p-2">
              <div class="flex items-center justify-between">
                <strong :title="child.projectId">{{ label(child.projectId) }}</strong>
                <span>{{ states[child.status] || child.status }}</span>
              </div>
              <div class="mt-0.5 text-muted-foreground">
                依赖：{{ child.dependsOn.map(label).join('、') || '无（阶段 1）' }} · 轮次 {{ child.usedRounds }}/{{ child.budget.maxRounds }}
              </div>
              <p v-if="child.suspendedReason" class="mt-1 text-amber-700 dark:text-amber-300">{{ child.suspendedReason }}</p>
              <Button v-if="!readOnly && child.status === 'revoking_paused'" :disabled="busy" size="sm" variant="outline"
                @click="runAction(async () => { await confirmChildRevoked(coord.id, child.projectId) }, '已核对撤权。')">确认子仓已撤权</Button>
              <p v-if="child.mixedModeNotice" class="mt-1 text-muted-foreground">{{ child.mixedModeNotice }}</p>
            </div>
          </div>
          <div v-if="!readOnly && !ended(coord) && coord.status !== 'revoking'" class="mt-2 flex gap-2">
            <Button type="button" size="sm" variant="destructive" :disabled="busy" @click="handleRevokeCoordinator(coord.id)">撤销全部子仓授权</Button>
          </div>
        </li>
      </ul>
    </div>
  </section>
</template>
