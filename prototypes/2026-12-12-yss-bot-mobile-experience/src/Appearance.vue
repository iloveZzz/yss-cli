<script setup lang="ts">
import { Sun, Moon } from '@lucide/vue'
import { Button } from '@/components/ui/button'
defineProps<{ night: boolean }>()
defineEmits<{ change: [] }>()
</script>
<template>
  <Button
    class="icon orb"
    variant="ghost"
    :title="night ? '切换浅色' : '切换深色'"
    :aria-label="night ? '切换浅色' : '切换深色'"
    @click="$emit('change')"
  >
    <Sun v-if="night" /><Moon v-else />
  </Button>
</template>
