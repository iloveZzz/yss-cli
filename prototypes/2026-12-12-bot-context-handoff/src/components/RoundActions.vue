<script setup lang="ts">
import { ref } from 'vue'
import { Workflow, Quote, GitBranchPlus, CornerDownRight, ChevronDown, ChevronUp } from '@lucide/vue'
import { Button } from './ui/button'
const expanded=ref(false)
defineEmits<{trace:[],quote:[],branch:[],resume:[]}>()
</script>
<template>
  <div class="round-actions">
    <Button size="sm" variant="ghost" @click="$emit('trace')"><Workflow/>查看追踪</Button>
    <Button size="sm" variant="ghost" @click="$emit('quote')"><Quote/>引用结论</Button>
    <Button size="sm" variant="ghost" title="演练分支，仅在本页复制截至本轮的上下文" @click="$emit('branch')"><GitBranchPlus/>分支到新话题</Button>
    <Button size="sm" variant="outline" @click="$emit('resume')"><CornerDownRight/>继续处理</Button>
    <Button size="sm" variant="ghost" :aria-expanded="expanded" @click="expanded=!expanded">
      <ChevronUp v-if="expanded"/><ChevronDown v-else/>{{expanded?'收起':'展开'}}依据与差异
    </Button>
  </div>
  <section v-if="expanded" class="round-evidence"><slot/></section>
</template>
