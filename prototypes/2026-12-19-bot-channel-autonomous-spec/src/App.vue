<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted } from 'vue'
import { Button } from '@/components/ui/button'
import { TooltipProvider } from 'reka-ui'
import { TriangleAlert } from '@lucide/vue'
import { scenes } from './catalog'
import Studio from './Studio.vue'
const defaultScene = innerWidth >= 1280 ? 'settings' : 'delivered'
const read = () => location.hash.slice(1) || defaultScene
const scene = ref(read()),
  cycle = ref(0)
const valid = computed(() => scenes.some(([id]) => id === scene.value))
function update() {
  scene.value = read()
}
function choose(v: string) {
  if (v === scene.value) cycle.value++
  else location.hash = v
}
onMounted(() => addEventListener('hashchange', update))
onUnmounted(() => removeEventListener('hashchange', update))
</script>
<template>
  <TooltipProvider>
    <Studio v-if="valid" :key="scene + cycle" :scene="scene" @scene="choose" />
    <div v-else class="empty">
      <TriangleAlert />
      <h1>找不到这个演示场景</h1>
      <p>请检查地址中的场景名，或重新选择。</p>
      <Button @click="choose('delivered')">打开交付示例</Button>
    </div>
  </TooltipProvider>
</template>
