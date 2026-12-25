<script setup lang="ts">
import { computed, useId, nextTick } from 'vue'
import {
  applicableFields,
  type StructuredField,
  type FieldValues,
} from '@yss/protocol/structured-fields'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import SingleSelect from './SingleSelect.vue'

const props = defineProps<{
  fields: StructuredField[]
  disabled: boolean
  errors: Record<string, string>
}>()
const values = defineModel<FieldValues>({ required: true })
const prefix = useId()
const visible = computed(() => applicableFields(props.fields, values.value))
const text = (id: string) => String(values.value[id] ?? '')
function update(key: string, value: string | string[]) {
  values.value = { ...values.value, [key]: value }
}
function clear(field: StructuredField) {
  update(field.id, field.type === 'multi' ? [] : '')
  nextTick(() => document.getElementById(prefix + field.id)?.focus())
}
function toggle(id: string, option: string, checked: boolean) {
  const current = values.value[id]
  const next = new Set(Array.isArray(current) ? current : [])
  if (checked) next.add(option)
  else next.delete(option)
  update(id, [...next])
}
</script>
<template>
  <div v-for="(f, i) in visible" :key="f.id" class="grid min-w-0 gap-1.5">
    <h4 v-if="f.section && f.section !== visible[i - 1]?.section" class="border-b pb-1 font-medium">
      {{ f.section }}
    </h4>
    <div class="flex items-center justify-between">
      <Label :for="prefix + f.id"
        >{{ f.label }}<span v-if="f.required" class="text-destructive">*</span></Label
      >
      <button
        v-if="!disabled && text(f.id)"
        class="px-2 hover:text-primary"
        type="button"
        :aria-label="'清空' + f.label"
        @click="clear(f)"
      >
        ×
      </button>
    </div>
    <div
      v-if="f.type === 'multi'"
      role="group"
      tabindex="-1"
      :id="prefix + f.id"
      :aria-label="f.label"
      class="flex flex-wrap gap-3"
    >
      <Label v-for="option in f.options" :key="option">
        <Checkbox
          :disabled="disabled"
          :model-value="Array.isArray(values[f.id]) && values[f.id].includes(option)"
          @update:model-value="(v) => toggle(f.id, option, v === true)"
        />{{ option }}
      </Label>
    </div>
    <SingleSelect
      v-else-if="f.type === 'select' || f.type === 'object'"
      :id="prefix + f.id"
      :disabled="disabled"
      :model-value="text(f.id)"
      :searchable="f.type === 'object'"
      :aria-label="f.label"
      :options="(f.options ?? []).map((value) => ({ value, label: value }))"
      :placeholder="f.placeholder"
      size="sm"
      @update:model-value="(v) => update(f.id, v)"
    />
    <component
      :is="f.type === 'textarea' ? Textarea : Input"
      v-else
      :id="prefix + f.id"
      :type="f.type === 'date' ? 'date' : 'text'"
      :model-value="text(f.id)"
      :disabled="disabled"
      :aria-invalid="!!errors[f.id]"
      :aria-required="!!f.required"
      :placeholder="f.placeholder"
      @update:model-value="(value: string | number) => update(f.id, String(value))"
    />
    <p v-if="f.previousValue !== undefined" class="text-muted-foreground break-words">
      原值 {{ f.previousValue || '空' }} → {{ text(f.id) || '空' }}
    </p>
    <p v-if="errors[f.id]" class="text-destructive" role="alert">{{ errors[f.id] }}</p>
  </div>
</template>
