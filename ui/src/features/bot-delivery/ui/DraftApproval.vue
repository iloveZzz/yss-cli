<script setup lang="ts">
import { computed, onScopeDispose, ref, shallowRef } from 'vue'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { errorMessage } from '@/services/workbench'
import { getProjectVerifiers, type StoredVerifierSpec } from '@/services/workbench-autonomy'
import { submitOverviewSignL1Draft, type L1DraftItem } from '@/services/workbench-bots'

const props = defineProps<{ draft: L1DraftItem; disabled: boolean }>()
const emit = defineEmits<{ signed: [] }>()
const goal = ref(props.draft.goalSummary)
const paths = ref(props.draft.suggestedAllowedPaths.join(', '))
const writePaths = computed(() => paths.value.split(/[,，\n]/).map(path => path.trim()).filter(Boolean))
const rounds = ref(props.draft.recommendedBudget.maxRounds)
const minutes = props.draft.recommendedBudget.maxActiveDurationMinutes
const available = shallowRef<StoredVerifierSpec[]>()
const selected = ref<string[]>([])
const failure = ref('')
const signing = ref(false)
let reader: AbortController | undefined
onScopeDispose(() => reader?.abort())

async function readChecks(event: Event) {
  if (!(event.target as HTMLDetailsElement).open || signing.value) return
  reader?.abort()
  const current = reader = new AbortController()
  failure.value = ''
  available.value = undefined
  selected.value = []
  try {
    const result = await getProjectVerifiers(props.draft.projectId, current.signal)
    if (!current.signal.aborted) available.value = result.items.filter(item => item.enabled)
  } catch (cause) {
    if (!current.signal.aborted) failure.value = errorMessage(cause)
  }
}
async function sign() {
  if (props.disabled || signing.value || !selected.value.length || !goal.value.trim() || !writePaths.value.length ||
    !Number.isInteger(rounds.value) || rounds.value < 1 || rounds.value > 24) return
  signing.value = true
  failure.value = ''
  try {
    const { id, revision, deliveryId } = props.draft
    await submitOverviewSignL1Draft({
      draftId: id, expectedRevision: revision, goalSummary: goal.value.trim(), suggestedAllowedPaths: writePaths.value,
      recommendedBudget: { maxRounds: rounds.value, maxActiveDurationMinutes: minutes },
      mandateIssue: {
        ...(deliveryId ? { deliveryId } : {}), writePaths: writePaths.value, requiredVerifierIds: selected.value,
        budget: { maxRounds: rounds.value, maxActiveDurationMs: minutes * 60000 },
      },
    })
    emit('signed')
  } catch (cause) {
    failure.value = errorMessage(cause)
    signing.value = false
  }
}
</script>
<template>
  <details class="mt-3" @toggle="readChecks">
    <summary class="cursor-pointer font-medium">核对范围并签发</summary>
    <form class="mt-2 space-y-2" @submit.prevent="sign">
      <label class="block">目标<Input v-model="goal" required /></label>
      <label class="block">允许写入的路径（逗号分隔）<Input v-model="paths" required /></label>
      <label class="flex items-center gap-2">最多<Input v-model.number="rounds" class="w-20" type="number" min="1" max="24" required />轮 · {{ minutes }} 分钟</label>
      <fieldset class="flex flex-wrap gap-2">
        <legend>必需的验证（至少一项）</legend>
        <label v-for="item in available" :key="item.id" class="flex items-center gap-1">
          <input v-model="selected" type="checkbox" :value="item.id" />{{ item.name }}
        </label>
        <span v-if="available && !available.length">该工程没有已启用的验证，暂不能签发。</span>
      </fieldset>
      <p v-if="failure" role="alert" class="text-destructive">{{ failure }}</p>
      <Button type="submit" size="sm" :disabled="disabled || signing || !selected.length || !goal.trim() || !writePaths.length">签发工程任务</Button>
    </form>
  </details>
</template>
