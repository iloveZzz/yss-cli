<script setup lang="ts">
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Badge } from '@/components/ui/badge'
defineProps<{ labels: string[]; counts?: number[]; label: string; modelValue: string }>()
defineEmits<{ 'update:modelValue': [value: string] }>()
</script>
<template>
  <Tabs
    :model-value="modelValue"
    activation-mode="manual"
    @update:model-value="$emit('update:modelValue', String($event))"
  >
    <TabsList :aria-label="label" class="segments">
      <TabsTrigger v-for="(name, i) in labels" :key="name" :value="name">
        {{ name }} <Badge v-if="counts" variant="secondary">{{ counts[i] }}</Badge>
      </TabsTrigger>
    </TabsList>
  </Tabs>
</template>
