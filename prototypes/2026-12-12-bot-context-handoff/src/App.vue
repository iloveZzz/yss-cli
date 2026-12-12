<script setup lang="ts">
import { onUnmounted, ref } from 'vue'
import { readScene, scenes, type Scene } from './study'
import Workspace from './Workspace.vue'
import { Select,SelectContent,SelectItem,SelectTrigger,SelectValue } from './components/ui/select'
import { Button } from './components/ui/button'
import { RotateCcw, Clapperboard } from '@lucide/vue'
import logo from './assets/blue.webp'
const scene = ref<Scene>(readScene())
const epoch = ref(0)
const choose = (value:unknown) => {if(value) location.hash=String(value)}
const change = () => {scene.value=readScene()}
window.addEventListener('hashchange',change)
onUnmounted(()=>window.removeEventListener('hashchange',change))
</script>
<template>
  <div class="shell">
    <header class="top line">
      <div class="brand"><img :src="logo" alt="" />YSS Bot</div>
      <span class="crumb">销售工作台 <span>/</span> 联系人管理</span>
      <div class="sample"><Clapperboard :size="15"/> 场景演练</div>
      <Select :model-value="scene" @update:model-value="choose">
        <SelectTrigger aria-label="切换演练场景，切换会重置样例" size="sm"><SelectValue/></SelectTrigger>
        <SelectContent position="popper" align="end" :side-offset="5">
          <SelectItem v-for="(name,id) in scenes" :key="id" :value="id">{{ name }}</SelectItem>
        </SelectContent>
      </Select>
      <Button class="reset" title="重置当前演练" aria-label="重置当前演练" variant="ghost" size="icon-sm" @click="epoch++"><RotateCcw/></Button>
    </header>
    <Workspace :key="scene+epoch" :scene="scene"/>
  </div>
</template>
