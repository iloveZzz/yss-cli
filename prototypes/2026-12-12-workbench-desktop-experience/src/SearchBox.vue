<script setup lang="ts">
import { Search, X } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
defineProps<{ placeholder: string }>()
const term = defineModel<string>({ required: true })
</script>
<template>
  <div class="search-box">
    <Search aria-hidden="true" />
    <Input v-model="term" :aria-label="placeholder" :placeholder="placeholder" />
    <Button v-if="term" variant="ghost" aria-label="清空搜索" @click="term = ''"><X /></Button>
  </div>
</template>
