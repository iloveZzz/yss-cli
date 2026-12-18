<script setup lang="ts">
import { problems } from './model'
defineProps<{ field: string }>()
</script>
<template>
  <p v-if="problems[field]" :id="field + '-error'" class="field-error" role="alert">{{ problems[field] }}</p>
</template>
