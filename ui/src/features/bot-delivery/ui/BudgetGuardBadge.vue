<script setup lang="ts">
import { computed } from 'vue'
import { Badge } from '@/components/ui/badge'

const props = defineProps<{
  roundsUsed: number
  maxRounds: number
  activeDurationMs: number
  maxActiveDurationMs: number
  tokensUsed?: number | null
  maxTokens?: number | null
}>()

const roundRatio = computed(() => (props.maxRounds > 0 ? props.roundsUsed / props.maxRounds : 0))
const minutesUsed = computed(() => Math.floor(props.activeDurationMs / 60_000))
const maxMinutes = computed(() => Math.max(1, Math.round(props.maxActiveDurationMs / 60_000)))
const timeRatio = computed(() => (props.maxActiveDurationMs > 0 ? props.activeDurationMs / props.maxActiveDurationMs : 0))
const nearLimit = computed(() => roundRatio.value >= 0.8 || timeRatio.value >= 0.8)
</script>

<template>
  <span class="inline-flex flex-wrap items-center gap-1.5" data-testid="budget-guard-badge">
    <Badge :variant="nearLimit ? 'destructive' : 'secondary'">
      轮次 {{ roundsUsed }}/{{ maxRounds }}
    </Badge>
    <Badge :variant="timeRatio >= 0.8 ? 'destructive' : 'outline'">
      时长 {{ minutesUsed }}/{{ maxMinutes }} 分钟
    </Badge>
    <Badge v-if="maxTokens && maxTokens > 0" variant="outline">
      Token {{ tokensUsed ?? 0 }}/{{ maxTokens }}
    </Badge>
  </span>
</template>
