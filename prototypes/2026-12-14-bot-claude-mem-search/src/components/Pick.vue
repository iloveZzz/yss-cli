<script setup lang="ts">
import { computed } from 'vue'
import SingleSelect from '@/components/SingleSelect.vue'

const props = defineProps<{ label: string; choices: Record<string, string> }>()
const value = defineModel<string>({ required: true })
const options = computed(() => Object.entries(props.choices).map(([value, label]) => ({ value, label })))
</script>

<template>
  <SingleSelect v-model="value" class="w-full" :aria-label="label" :options="options" />
</template>
