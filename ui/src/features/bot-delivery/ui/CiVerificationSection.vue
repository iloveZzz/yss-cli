<script setup lang="ts">
import { Button } from '@/components/ui/button'
import SingleSelect from '@/components/SingleSelect.vue'

export interface CiVerifyFormState {
  itemId: string
  jobId: string
  platform: 'auto' | 'gitlab' | 'github'
  ciRef: string
  observation: string
}

const props = defineProps<{
  modelValue: CiVerifyFormState
  itemOptions: ReadonlyArray<{ value: string; label: string }>
  roundOptions: ReadonlyArray<{ value: string; label: string }>
  busy: boolean
}>()

const emit = defineEmits<{
  'update:modelValue': [value: CiVerifyFormState]
  submit: []
}>()

const ciPlatformOptions = [
  { value: 'auto', label: '自动识别（GitLab / GitHub Actions）' },
  { value: 'gitlab', label: 'GitLab CI Job' },
  { value: 'github', label: 'GitHub Actions Run / Job' },
]

function patch(partial: Partial<CiVerifyFormState>) {
  emit('update:modelValue', { ...props.modelValue, ...partial })
}
</script>

<template>
  <form class="delivery-form" method="post" @submit.prevent="emit('submit')">
    <h4>核验远端 CI 凭证（GitLab CI / GitHub Actions）</h4>
    <label>
      验收项
      <SingleSelect :model-value="modelValue.itemId" :options="[...itemOptions]" placeholder="选择验收项" required @update:model-value="patch({ itemId: String($event) })" />
    </label>
    <label>
      来源轮次
      <SingleSelect :model-value="modelValue.jobId" :options="[...roundOptions]" placeholder="选择原轮或自驱轮" required @update:model-value="patch({ jobId: String($event) })" />
    </label>
    <label>
      托管平台
      <SingleSelect :model-value="modelValue.platform" :options="ciPlatformOptions" @update:model-value="patch({ platform: $event as CiVerifyFormState['platform'] })" />
    </label>
    <label>
      CI 作业链接或编号
      <input
        :value="modelValue.ciRef"
        required
        maxlength="2048"
        placeholder="GitLab Job URL/ID 或 GitHub Actions Run/Job URL/ID"
        @input="patch({ ciRef: ($event.target as HTMLInputElement).value })"
      />
    </label>
    <label>
      补充核验备注（可选）
      <input
        :value="modelValue.observation"
        maxlength="2000"
        placeholder="说明本次 CI 覆盖的验证范围"
        @input="patch({ observation: ($event.target as HTMLInputElement).value })"
      />
    </label>
    <Button type="submit" variant="outline" :disabled="busy || !modelValue.ciRef.trim()">核验提交树并记入凭证</Button>
  </form>
</template>
