<script setup lang="ts">
import { computed, ref } from 'vue'
import { dismissL1Draft, listL1Drafts, runL1PreAnalysis, type L1DraftItem } from '@/services/workbench-bots'
import { useBotRecordActions } from '@/hooks/useBotRecordActions'
import { Button } from '@/components/ui/button'
import DraftApproval from './DraftApproval.vue'

const props = defineProps<{ readOnly: boolean; focusId?: string }>()
const emit = defineEmits<{ refreshOverview: [] }>()
const l1Drafts = ref<L1DraftItem[]>([])
const activeL1Drafts = computed(() => l1Drafts.value.filter(d => d.status === 'pendingReview'))
const foldedL1Drafts = computed(() => l1Drafts.value.filter(d => d.status !== 'pendingReview'))
const { busy, errorBanner, statusBanner, runAction, acknowledge } = useBotRecordActions(async signal => {
  const result = await listL1Drafts(true, signal)
  if (!signal.aborted) l1Drafts.value = result.items
}, () => emit('refreshOverview'), {
  target: () => props.focusId && 'draft-' + props.focusId,
  clearRecords() {
    l1Drafts.value = []
  },
})
async function handlePreAnalysis(id: string) {
  await runAction(async () => { await runL1PreAnalysis(id) }, '已完成只读预分析。')
}

async function handleDismissDraft(id: string) {
  await runAction(async () => { await dismissL1Draft(id) }, '已忽略此草稿。')
}


</script>

<template>
  <section class="min-w-0 space-y-3">
    <p v-if="errorBanner" role="alert" class="text-sm text-destructive">{{ errorBanner }}</p>
    <p v-if="statusBanner" role="status" class="text-sm text-muted-foreground">{{ statusBanner }}</p>
    <div>
      <h4 class="text-sm font-medium">待审草稿（{{ activeL1Drafts.length }} 活跃 / {{ foldedL1Drafts.length }} 已折叠）</h4>
      <p v-if="!activeL1Drafts.length" class="mt-1 text-xs text-muted-foreground">当前没有待审草稿。</p>
      <ul v-else class="mt-2 space-y-2">
        <li v-for="draft in activeL1Drafts" :key="draft.id" :id="'draft-' + draft.id" tabindex="-1" class="rounded-md border border-border p-3 text-xs">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <strong>{{ draft.title }}</strong>
            <span class="rounded bg-amber-500/15 px-1.5 py-0.5 text-amber-700 dark:text-amber-300">合并请求 · 第 {{ draft.revision }} 版</span>
          </div>
          <p class="mt-1 text-muted-foreground">{{ draft.goalSummary }}</p>
          <div class="mt-2 grid gap-2 sm:grid-cols-2">
            <div class="rounded bg-muted/40 p-2">
              <div class="font-medium">已采用 Spec 条款</div>
              <p class="mt-1 whitespace-pre-wrap text-muted-foreground">{{ draft.adoptedSpecClauses.join('\n') || '（无摘录）' }}</p>
            </div>
            <div class="rounded bg-muted/40 p-2">
              <div class="font-medium">不可信外部摘录（仅作信息）</div>
              <p class="mt-1 whitespace-pre-wrap text-muted-foreground">{{ draft.untrustedExternalExcerpts.join('\n') || '（无）' }}</p>
            </div>
          </div>
          <div v-if="draft.preAnalysis" class="mt-2 rounded bg-muted/60 p-2">
            <strong>只读预分析（{{ draft.preAnalysis.host || draft.preAnalysis.mode }}）</strong>：{{ draft.preAnalysis.rootCauseSummary }}
          </div>
          <div v-if="!readOnly" class="mt-2 flex flex-wrap gap-2">
            <Button type="button" size="sm" variant="outline" :disabled="busy" @click="handlePreAnalysis(draft.id)">只读预分析</Button>
            <Button type="button" size="sm" variant="ghost" :disabled="busy" @click="handleDismissDraft(draft.id)">忽略草稿</Button>
          </div>
          <DraftApproval v-if="!readOnly && draft.sourceKind === 'mr_triage'" :key="draft.revision"
            :draft="draft" :disabled="busy" @signed="acknowledge('已签发工程任务。')" />
        </li>
      </ul>
      <details v-if="foldedL1Drafts.length" class="mt-3 text-xs" :open="foldedL1Drafts.some(item => item.id === focusId)">
        <summary>历史草稿 · {{ foldedL1Drafts.length }}</summary>
        <article v-for="draft in foldedL1Drafts" :key="draft.id" :id="'draft-' + draft.id" tabindex="-1" class="mt-2 rounded-md border p-3">
          <strong>{{ draft.title }}</strong>
          <p>{{ draft.status === 'converted' ? '已签发' : draft.status === 'dismissed' ? '已忽略' : '已失效' }} · {{ draft.staleReason || draft.goalSummary }}</p>
        </article>
      </details>
    </div>
  </section>
</template>
