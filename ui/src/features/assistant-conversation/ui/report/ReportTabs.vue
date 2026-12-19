<script setup lang="ts">
import { ref, watch } from 'vue'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'

defineProps<{ labels: string[]; segmented: boolean }>()
const current = ref('0')
const visited = ref(new Set(['0']))
watch(current, key => visited.value.add(key))
</script>

<template>
  <Tabs v-model="current" activation-mode="manual" :unmount-on-hide="false" :class="{ 'report-segmented': segmented }">
    <TabsList aria-label="报告视图">
      <TabsTrigger v-for="(label, i) in labels" :key="i" :value="String(i)">{{ label }}</TabsTrigger>
    </TabsList>
    <TabsContent v-for="(_, i) in labels" :key="i" :value="String(i)">
      <slot v-if="visited.has(String(i))" :name="String(i)" />
    </TabsContent>
  </Tabs>
</template>
