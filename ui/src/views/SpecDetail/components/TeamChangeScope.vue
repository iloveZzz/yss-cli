<script setup lang="ts">
import { Checkbox } from '@/components/ui/checkbox'
import type { TeamGoal } from '@/services/workbench-team'

defineProps<{ previous: TeamGoal }>()
const steps = defineModel<string[]>('steps', { required: true })
const items = defineModel<string[]>('items', { required: true })
function toggle(values: string[], id: string, checked: boolean | 'indeterminate') {
  return checked === true ? [...values, id] : values.filter(value => value !== id)
}
</script>

<template>
  <fieldset class="grid min-w-0 gap-2 text-xs">
    <legend class="mb-1 font-medium">暂停哪些原有动作</legend>
    <p class="text-muted-foreground">可选整步或其中的条款。相关依赖与结案一起等待，其余工作按原约定继续。</p>
    <div v-for="step in previous.steps" :key="step.id" class="grid min-w-0 gap-2 rounded border p-2">
      <label class="flex items-center gap-2 font-medium">
        <Checkbox :model-value="steps.includes(step.id)" @update:model-value="steps = toggle(steps, step.id, $event)" />
        整步 · {{ step.title }} · {{ step.assignee ?? '未指定负责人' }}
      </label>
      <div class="flex flex-wrap gap-2 pl-6">
        <label v-for="item in previous.items.filter(row => row.step === step.id && !previous.exclusions.some(entry => entry.id === row.id))" :key="item.id"
          class="flex items-center gap-1" :title="item.rule">
          <Checkbox :model-value="steps.includes(step.id) || items.includes(item.id)" :disabled="steps.includes(step.id)"
            @update:model-value="items = toggle(items, item.id, $event)" />
          {{ item.id }}
        </label>
      </div>
    </div>
  </fieldset>
</template>
