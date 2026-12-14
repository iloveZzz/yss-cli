<script setup lang="ts">
import { computed } from 'vue'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import SingleSelect from '@/components/SingleSelect.vue'
import type { WorkExperience } from '@/services/workbench-bots'

const model = defineModel<WorkExperience>({required:true})
const props = defineProps<{review?:boolean; busy:boolean; acceptance?:boolean}>()
defineEmits<{save:[]; cancel:[]}>()
const fields = [
  ['title','经验标题',80], ['symptom','问题现象',240],
  ['conditions','适用条件（逗号分隔，需逐项满足）',200], ['exclusions','不适用条件（有限制时填写）',180],
  ['cause','原因分析（可选，按待核实展示）',180], ['solution','已验证解法',500], ['result','验证结果',240],
] as const
const valid = computed(() => fields.every(([key]) => ['exclusions','cause'].includes(key) || model.value[key]?.trim()) &&
  (!props.review || model.value.proof === 'acceptance' || !!model.value.evidence?.trim()))
</script>

<template>
  <form class="grid min-w-0 gap-2.5 rounded-xl border bg-background p-3 text-xs" aria-label="工作经验审核" @submit.prevent="valid && $emit('save')">
    <b>{{ review ? '核对工作经验' : '提出工作经验' }}</b>
    <p class="text-muted-foreground">只填写已验证的做法，不粘贴工具日志或凭据。经验不会授予执行权限。</p>
    <div class="grid gap-2.5 sm:grid-cols-2">
      <label v-for="[key,label,max] in fields" :key="key" class="grid min-w-0 gap-1" :class="{'sm:col-span-2': key === 'solution'}">
        {{ label }}<Input v-model="model[key]" :maxlength="max" :aria-label="label" />
      </label>
      <template v-if="review">
        <SingleSelect v-if="acceptance" v-model="model.proof" aria-label="验证方式" class="w-full"
          :options="[{value:'manual',label:'人工补充验证依据'},{value:'acceptance',label:'关联 YSS 验收通过记录'}]" />
        <label v-if="model.proof !== 'acceptance'" class="grid min-w-0 gap-1">
          人工验证依据<Input v-model="model.evidence" maxlength="240" aria-label="人工验证依据" placeholder="复验环境、步骤与通过结果" />
        </label>
      </template>
    </div>
    <div class="flex flex-wrap justify-end gap-2">
      <Button type="button" variant="outline" :disabled="busy" @click="$emit('cancel')">取消</Button>
      <Button type="submit" :disabled="busy || !valid">{{ review ? '确认条件与解法并入库' : '提交经验候选' }}</Button>
    </div>
  </form>
</template>

<style scoped>
@media (width < 720px), (pointer: coarse) {
  form :deep(:is(input,button)) { min-height: 44px; border-radius: 8px; }
  form :deep(input) { font-size: 16px; }
}
</style>
