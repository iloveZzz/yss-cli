<script setup lang="ts">
import { onUnmounted, ref } from 'vue'
import { readScene } from './study'
import Workspace from './Workspace.vue'
import Inventory from './Inventory.vue'
const scene = ref(readScene())
const epoch = ref(0)
const change = () => { scene.value = readScene() }
window.addEventListener('hashchange', change)
onUnmounted(() => window.removeEventListener('hashchange', change))
</script>
<template>
  <Inventory v-if="scene==='inventory'" :key="epoch" @reset="epoch++"/>
  <Workspace v-else :key="scene+epoch" :scene="scene" @reset="epoch++"/>
</template>
