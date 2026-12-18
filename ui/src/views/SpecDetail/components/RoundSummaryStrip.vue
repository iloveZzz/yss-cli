<script setup lang="ts">
import { computed } from 'vue'
import { ChevronRight } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import { dateLabel, type ProgressSummary } from '@/services/workbench'
import type { TeamRoundSummary } from '@/services/workbench-team'

const props = defineProps<{
  team?: TeamRoundSummary; progress?: ProgressSummary; version?: string; label: string; next: string
}>()
defineEmits<{ follow: [] }>()
const acceptance = computed(() => props.team?.acceptance ?? props.progress?.acceptance)
const percent = computed(() => {
  const value = acceptance.value
  return value?.total ? 100 * value.passed / value.total : undefined
})
const mode = computed(() => {
  if (props.team) return '团队轮次 · ' + (props.team.number ? '第 ' + props.team.number + ' 轮' : props.team.id.slice(0, 10))
  if (props.progress?.sourceKind === 'team') return '团队轮次'
  if (props.progress?.remoteIssue) return '工单轮次'
  if (props.progress?.sourceKind === 'archive') return '历史归档'
  if (props.progress?.goalVersion) return '本机轮次 · ' + props.label
  return props.label === '探索中' ? '个人探索 · 未开轮' : props.label
})
const adopted = computed(() => props.team?.version ?? props.progress?.goalVersion ?? props.version)
</script>
<template>
  <div class="round-summary" role="region" aria-label="本轮进展">
    <span class="round-dot" :class="{ done: label === '已完成' && !team?.review.length }" aria-hidden="true" />
    <strong :title="team?.id">{{ mode }}</strong>
    <span v-if="team" class="tabular-nums">修订 {{ team.revision }}</span>
    <span :title="adopted ?? undefined">{{ adopted ? '采用版 ' + adopted.slice(0, 10) : '尚未采用' }}</span>
    <template v-if="acceptance">
      <Progress v-if="percent !== undefined" :model-value="percent" class="meter" aria-label="本轮有效通过率" />
      <strong class="tabular-nums">必验 {{ !acceptance.total ? '待核对' : acceptance.passed + '/' + acceptance.total }}</strong>
    </template>
    <span v-if="team && !team.online" role="status">离线缓存 · {{ dateLabel(team.readAt) }}</span>
    <Button variant="link" size="sm" class="next" @click="$emit('follow')">
      {{ next }}<ChevronRight :size="14" aria-hidden="true" />
    </Button>
  </div>
</template>
<style scoped>
.round-summary {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 12px;
  margin-bottom: 10px;
  border: 1px solid var(--workbench-glass-edge, var(--border));
  border-radius: 8px;
  padding: 7px 12px;
  font-size: 12px;
  background: var(--brand-color-bg-container);
  overflow-wrap: anywhere;
}
.round-summary .meter { width: clamp(110px, 16vw, 210px); height: 6px; background: var(--yss-colors-primary-bg); }
.round-dot { width: 7px; height: 7px; border-radius: 50%; border: 2px solid var(--yss-color-primary-control); }
.round-dot.done { background: #168268; }
.round-summary .next { margin-left: auto; height: auto; max-width: 100%; min-width: 0; white-space: normal; text-align: left; }
@media (width < 900px) { .round-summary { gap: 6px; } }
@media (width < 720px) {
  .round-summary .meter { width: 90px; }
  .round-summary .next { margin-left: 0; }
}
</style>
