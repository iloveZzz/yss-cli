<script setup lang="ts">
import { ref, watch } from 'vue'
import { getBotBaselineMetrics, type BaselineMetricsSnapshot } from '@/services/workbench-bots'
import { useBotRecordActions } from '@/hooks/useBotRecordActions'
import { Button } from '@/components/ui/button'

const props = defineProps<{ projectId?: string }>()
const metricsWindow = ref<number | 'all'>(30)
const baseline = ref<BaselineMetricsSnapshot | null>(null)
const { statusBanner, errorBanner, refresh } = useBotRecordActions(async signal => {
  baseline.value = null
  const result = await getBotBaselineMetrics(metricsWindow.value, props.projectId, signal)
  if (!signal.aborted) baseline.value = result
}, () => {}, { clearRecords: () => { baseline.value = null } })
watch([metricsWindow, () => props.projectId], () => refresh())

</script>

<template>
  <section class="min-w-0 space-y-3">
    <p v-if="errorBanner" role="alert" class="text-sm text-destructive">{{ errorBanner }}</p>
    <p v-if="statusBanner" role="status" class="text-sm text-muted-foreground">{{ statusBanner }}</p>
    <div class="rounded-md border border-border p-3">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <h4 class="text-sm font-medium">运行统计</h4>
        <div class="flex gap-1">
          <Button type="button" size="sm" :variant="metricsWindow === 7 ? 'secondary' : 'ghost'" @click="metricsWindow = 7">7 天</Button>
          <Button type="button" size="sm" :variant="metricsWindow === 30 ? 'secondary' : 'ghost'" @click="metricsWindow = 30">30 天</Button>
          <Button type="button" size="sm" :variant="metricsWindow === 'all' ? 'secondary' : 'ghost'" @click="metricsWindow = 'all'">全部</Button>
        </div>
      </div>
      <div v-if="baseline" class="mt-2 grid gap-2 text-xs sm:grid-cols-4">
        <div class="rounded bg-muted/50 p-2">
          <div class="text-muted-foreground">工程执行记录</div>
          <div class="mt-1 text-base font-semibold tabular-nums">{{ baseline.mandates.total }}</div>
          <div class="text-muted-foreground">{{ baseline.mandates.emptyNotice || `完成 ${baseline.mandates.completed} · 熔断 ${baseline.mandates.circuitBroken}` }}</div>
        </div>
        <div class="rounded bg-muted/50 p-2">
          <div class="text-muted-foreground">平均人工介入</div>
          <div class="mt-1 text-base font-semibold tabular-nums">{{ baseline.mandates.avgHumanInterventions ?? '暂无样本' }}</div>
          <div class="text-muted-foreground">运行期挂起/待答/升版</div>
        </div>
        <div class="rounded bg-muted/50 p-2">
          <div class="text-muted-foreground">草稿采纳率</div>
          <div class="mt-1 text-base font-semibold tabular-nums">
            {{ baseline.l1Drafts.adoptionRate === null ? '暂无样本' : `${Math.round(baseline.l1Drafts.adoptionRate * 100)}%` }}
          </div>
          <div class="text-muted-foreground">待审 {{ baseline.l1Drafts.pendingReview }} · 已转正 {{ baseline.l1Drafts.converted }}</div>
        </div>
        <div class="rounded bg-muted/50 p-2">
          <div class="text-muted-foreground">只读协同复核</div>
          <div class="mt-1 text-base font-semibold tabular-nums">{{ baseline.cognitiveReviews.total }}</div>
          <div class="text-muted-foreground">收敛 {{ baseline.cognitiveReviews.convergedCount }} · 分歧 {{ baseline.cognitiveReviews.splitVerdictCount }}</div>
        </div>
      </div>
      <p v-if="baseline" class="mt-2 text-xs text-muted-foreground">{{ baseline.l1ShadowGate.reason }}</p>
    </div>
  </section>
</template>
