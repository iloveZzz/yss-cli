<script setup lang="ts">
import { computed } from 'vue'
import { Button } from '@/components/ui/button'
import { WifiOff, CircleAlert } from '@lucide/vue'
import type { Host } from './model'
const props = defineProps<{ hosts: Host[]; scope: string }>()
const at = computed(() => props.hosts.findIndex((a) => a.id === props.scope) + 1)
defineEmits<{ filter: [id: string] }>()
</script>
<template>
  <div
    class="seg machine-filter"
    role="group"
    aria-label="筛选主机"
    :style="{ '--at': at, '--n': hosts.length + 1 }"
  >
    <Button variant="ghost" :aria-pressed="!scope" @click="$emit('filter', '')">全部主机</Button>
    <Button
      v-for="a in hosts"
      :key="a.id"
      variant="ghost"
      :aria-label="a.name + ' · ' + a.id + ' ' + (!a.online ? '离线' : a.stalled ? '停滞' : '在线')"
      :aria-pressed="scope === a.id"
      @click="$emit('filter', a.id)"
    >
      <WifiOff v-if="!a.online" aria-hidden="true" /><CircleAlert v-else-if="a.stalled" class="attention" /><i
        v-else
        class="dot"
      />{{ a.id }}
    </Button>
  </div>
</template>
