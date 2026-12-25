<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import {
  checkFields,
  initialValue,
  type StructuredField,
  type FieldValues,
} from '@yss/protocol/structured-fields'
import { Button } from '@/components/ui/button'
import StructuredFields from '@/components/StructuredFields.vue'

const props = defineProps<{
  fields: StructuredField[]
  owner?: string
  append?: (text: string) => boolean | Promise<boolean>
}>()
const values = ref<FieldValues>({})
const checked = computed(() => checkFields(props.fields, values.value))
const tried = ref(false),
  busy = ref(false),
  message = ref('')
const storage = computed(() => (props.owner ? 'yss:a2ui-form:' + props.owner : ''))
watch(
  [storage, () => props.fields],
  ([key, fields], prev) => {
    let raw: FieldValues = {}
    if (prev[0] === key) raw = values.value
    else if (key) {
      try {
        raw = JSON.parse(sessionStorage.getItem(key) ?? '{}') ?? {}
      } catch {
        /* Keep tab-local drafts optional. */
      }
    }
    values.value = Object.fromEntries(
      fields.map((f) => {
        const value = raw[f.id]
        return [
          f.id,
          (
            f.type === 'multi'
              ? Array.isArray(value) && value.every((v) => typeof v === 'string')
              : typeof value === 'string'
          )
            ? value
            : initialValue(f),
        ]
      }),
    )
    tried.value = false
  },
  { immediate: true },
)
watch(values, (value) => {
  message.value = ''
  if (!props.append || !storage.value) return
  try {
    sessionStorage.setItem(storage.value, JSON.stringify(value))
  } catch {
    message.value = '草稿仅在本页保留'
  }
})
async function fill(event: MouseEvent) {
  if (event.detail > 1) return
  tried.value = true
  const { summary, errors } = checked.value
  if (!props.append || busy.value || Object.keys(errors).length) return
  if (!summary) {
    message.value = '请填写后再加入草稿'
    return
  }
  const key = storage.value
  busy.value = true
  try {
    const ok = await props.append(summary)
    if (storage.value === key)
      message.value = ok ? '已填入草稿，尚未发送' : '未填入，请核对当前会话'
  } catch {
    if (storage.value === key) message.value = '无法填入草稿，请重试'
  } finally {
    busy.value = false
  }
}
</script>
<template>
  <div class="grid gap-2 text-xs">
    <StructuredFields
      v-model="values"
      :fields="fields"
      :disabled="!append || busy"
      :errors="tried ? checked.errors : {}"
    />
    <div v-if="append" class="flex items-center gap-2">
      <Button type="button" size="sm" :disabled="busy" @click="fill">填入草稿</Button>
      <span role="status">{{ message }}</span>
    </div>
  </div>
</template>
