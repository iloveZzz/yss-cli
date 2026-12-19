<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Sparkles } from '@lucide/vue'
import { listCognitiveReviews, startCognitiveReview, stopCognitiveReview, type CognitiveReviewItem } from '@/services/workbench-bots'
import { useMemoryDistill } from '@/hooks/useMemoryDistill'
import { useBotRecordActions } from '@/hooks/useBotRecordActions'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import SingleSelect, { type SingleSelectOption } from '@/components/SingleSelect.vue'

const props = defineProps<{ readOnly: boolean; projects: Array<{ id: string; name: string }>; focusId?: string; specId?: string; projectId?: string }>()
const emit = defineEmits<{ refreshOverview: [] }>()
const optionalProjectOptions = computed<SingleSelectOption[]>(() => [
  { value: '', label: '未指定工程' },
  ...props.projects.map(p => ({ value: p.id, label: p.name })),
])
const reviewModeOptions: SingleSelectOption[] = [
  { value: 'advisor', label: '独立二审' },
  { value: 'committee', label: '双模型复核' },
]
const reviewTargetKindOptions: SingleSelectOption[] = [
  { value: 'spec', label: 'Spec 规格' },
  { value: 'l1_draft', label: '待审草稿' },
  { value: 'frozen_candidate', label: '已冻结候选' },
]
const reviews = ref<CognitiveReviewItem[]>([])
const reviewFormOpen = ref(false)
const newReviewMode = ref<'advisor' | 'committee'>('advisor')
const newReviewTargetKind = ref<'spec' | 'l1_draft' | 'frozen_candidate'>('spec')
const newReviewTargetId = ref(props.specId || '')
const newReviewProjectId = ref(props.projectId || '')
const newReviewPrompt = ref('')
watch(newReviewTargetKind, kind => { newReviewTargetId.value = kind === 'spec' ? props.specId ?? '' : '' })
const reviewStates = { blindReview: '独立审查中', debateR1: '首轮讨论', debateR2: '二轮讨论', converged: '已达成共识', splitVerdict: '存在分歧', partialFailed: '部分中断' }
const { busy, errorBanner, statusBanner, runAction } = useBotRecordActions(async signal => {
  const result = await listCognitiveReviews(signal)
  if (!signal.aborted) reviews.value = result.items
}, () => emit('refreshOverview'), {
  target: () => props.focusId && 'review-' + props.focusId,
  clearRecords() {
    reviews.value = []
  },
})
async function handleStartCognitiveReview() {
  if (!newReviewTargetId.value.trim()) {
    errorBanner.value = '请填写目标 Spec / 待审草稿 / 冻结候选 ID。'
    return
  }
  await runAction(async () => {
    await startCognitiveReview({
      mode: newReviewMode.value,
      targetKind: newReviewTargetKind.value,
      targetId: newReviewTargetId.value.trim(),
      ...(newReviewProjectId.value ? { projectId: newReviewProjectId.value } : {}),
      ...(newReviewPrompt.value.trim() ? { focusPrompt: newReviewPrompt.value.trim() } : {}),
    })
    reviewFormOpen.value = false
    newReviewPrompt.value = ''
  }, `已发起只读复核（${newReviewMode.value === 'committee' ? 'Committee' : 'Advisor'}）。`)
}
const distillReviewId = ref('')
const { distillBusy, distillRun, distillNotice, distillError, startDistill, stopDistill } =
  useMemoryDistill('cognitive_review', () => distillReviewId.value, () => emit('refreshOverview'))

function handleDistillReview(reviewId: string) {
  if (props.readOnly || distillBusy.value) return
  distillReviewId.value = reviewId
  void startDistill()
}

</script>

<template>
  <section class="min-w-0 space-y-3">
    <p v-if="errorBanner" role="alert" class="text-sm text-destructive">{{ errorBanner }}</p>
    <p v-if="statusBanner" role="status" class="text-sm text-muted-foreground">{{ statusBanner }}</p>
    <div>
      <div class="flex flex-wrap items-center justify-between gap-2">
        <h4 class="text-sm font-medium">只读复核（共 {{ reviews.length }} 条）</h4>
        <Button v-if="!readOnly" type="button" size="sm" variant="outline" @click="reviewFormOpen = !reviewFormOpen">
          {{ reviewFormOpen ? '收起发起表单' : '发起复核' }}
        </Button>
      </div>
      <div v-if="reviewFormOpen && !readOnly" class="mt-2 space-y-2 rounded-md border border-border p-3 text-xs">
        <div class="grid gap-2 sm:grid-cols-4">
          <SingleSelect
            :model-value="newReviewMode"
            :options="reviewModeOptions"
            size="sm"
            aria-label="复核模式"
            class="w-full"
            @update:model-value="value => { newReviewMode = value === 'committee' ? 'committee' : 'advisor' }"
          />
          <SingleSelect
            :model-value="newReviewTargetKind"
            :options="reviewTargetKindOptions"
            size="sm"
            aria-label="目标类型"
            class="w-full"
            @update:model-value="value => { newReviewTargetKind = value as typeof newReviewTargetKind }"
          />
          <SingleSelect
            v-model="newReviewProjectId"
            :options="optionalProjectOptions"
            size="sm"
            aria-label="关联工程"
            class="w-full"
          />
          <Input v-model="newReviewTargetId" placeholder="规格、草稿或冻结候选编号" />
        </div>
        <Input v-model="newReviewPrompt" placeholder="可选复核关注点（只读分析）" />
        <div class="flex justify-end">
          <Button type="button" size="sm" :disabled="busy || !newReviewTargetId.trim()" @click="handleStartCognitiveReview">发起只读复核</Button>
        </div>
      </div>
      <p v-if="!reviews.length" class="mt-1 text-xs text-muted-foreground">当前没有只读协同复核记录。</p>
      <ul v-else class="mt-2 space-y-2">
        <li v-for="rev in reviews" :key="rev.id" :id="'review-' + rev.id" tabindex="-1" class="rounded-md border border-border p-3 text-xs">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <strong>{{ rev.mode === 'committee' ? '双模型复核' : '独立二审' }} · {{ rev.targetKind === 'spec' ? '规格' : rev.targetKind === 'l1_draft' ? '草稿' : '冻结候选' }} · {{ rev.targetId }}</strong>
            <span>{{ reviewStates[rev.status] }}</span>
          </div>
          <p v-if="rev.failureReason" class="mt-1 text-destructive">{{ rev.failureReason }}</p>
          <details v-if="rev.rounds.length" class="mt-2">
            <summary>复核过程 · {{ rev.rounds.length }} 轮</summary>
            <div v-for="round in rev.rounds" :key="round.roundNo">
              <p v-for="result in round.outputs" :key="result.reviewerId" class="mt-1 break-words">{{ result.modelLabel }} · {{ result.verdict }} · {{ result.summary }}</p>
            </div>
          </details>
          <p v-if="rev.degradedHomogeneous" class="mt-1 rounded bg-amber-500/15 px-2 py-1 text-amber-800 dark:text-amber-200">
            {{ rev.degradedWarning || '单模型降级：多视角独立盲审（非异构模型）' }}
          </p>
          <div v-if="rev.disagreements.length" class="mt-2 space-y-2">
            <div v-for="(d, idx) in rev.disagreements" :key="idx" class="rounded border border-amber-500/40 p-2">
              <div class="font-medium">{{ d.topic }}</div>
              <div class="mt-1 grid gap-2 sm:grid-cols-2">
                <div class="rounded bg-muted/40 p-2">
                  <strong>审查员 A（{{ d.sideA.verdict }}）</strong>
                  <p class="mt-0.5">{{ d.sideA.summary }}</p>
                  <p class="mt-0.5 text-muted-foreground">依据：{{ d.sideA.evidence }}</p>
                </div>
                <div class="rounded bg-muted/40 p-2">
                  <strong>审查员 B（{{ d.sideB.verdict }}）</strong>
                  <p class="mt-0.5">{{ d.sideB.summary }}</p>
                  <p class="mt-0.5 text-muted-foreground">依据：{{ d.sideB.evidence }}</p>
                </div>
              </div>
            </div>
          </div>
          <div v-if="rev.consensus.length" class="mt-2">
            <strong>共识发现（{{ rev.consensus.length }}）</strong>：{{ rev.consensus.map(c => `[${c.severity}] ${c.title}`).join('；') }}
          </div>
          <div v-if="!readOnly && (rev.status === 'blindReview' || rev.status === 'debateR1' || rev.status === 'debateR2')" class="mt-2">
            <Button type="button" size="sm" variant="destructive" :disabled="busy" @click="runAction(async () => { await stopCognitiveReview(rev.id) }, '已停止该协同复核。')">紧急停止</Button>
          </div>
          <div v-else-if="!readOnly && rev.status === 'converged' && rev.projectId" class="mt-2">
            <Button type="button" size="sm" variant="outline" :disabled="busy || distillBusy" @click="handleDistillReview(rev.id)">
              <Sparkles :size="12" aria-hidden="true" /><span>{{ distillBusy && rev.id === distillReviewId ? '正在提炼…' : '提炼本次经验为项目事实候选' }}</span>
            </Button>
            <template v-if="rev.id === distillReviewId">
              <Button v-if="distillBusy && distillRun" type="button" variant="destructive" size="sm" @click="stopDistill">停止提炼</Button>
              <p v-if="distillError || distillNotice" role="status" class="text-xs" :class="{ 'text-destructive': distillError }">{{ distillError || distillNotice }}</p>
            </template>
          </div>
        </li>
      </ul>
    </div>
  </section>
</template>
