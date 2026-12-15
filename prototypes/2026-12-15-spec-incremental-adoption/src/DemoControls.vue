<script setup lang="ts">
import { inject } from 'vue'
import { Bell, ChevronDown, RotateCcw, Eye, UserRound, Check } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { DropdownMenu,DropdownMenuTrigger,DropdownMenuContent,DropdownMenuLabel,DropdownMenuItem,DropdownMenuSeparator } from '@/components/ui/dropdown-menu'
import { scenes, type Model } from './useScenario'
defineOptions({inheritAttrs:false})
const m=inject<Model>('model')!
const {scene,readonly,choose,issues,stale}=m
const showReset=inject<()=>void>('showReset')!
const role=inject<(role:Model['role']['value'])=>void>('role')!
</script>
<template>
  <div class="inline-actions demo-controls">
    <DropdownMenu>
      <DropdownMenuTrigger as-child><Button variant="outline" aria-label="演示场景与视角"><Eye v-if="readonly"/><span class="demo-prefix">{{ m.reviewer.value?'验收 AC-11':readonly?'只读成员':'离线演示' }} · </span>{{ scenes[scene] }}<ChevronDown/></Button></DropdownMenuTrigger>
      <DropdownMenuContent align="end" class="min-w-48">
        <DropdownMenuLabel>离线演示 · 各场景独立保存</DropdownMenuLabel>
        <DropdownMenuItem v-for="(name,key) in scenes" :key="key" @select="choose(key)">{{name}}<Check class="ml-auto" v-if="scene===key"/></DropdownMenuItem>
        <DropdownMenuSeparator/>
        <DropdownMenuItem v-if="readonly" @select="role('owner')"><UserRound/>切换为负责人</DropdownMenuItem>
        <DropdownMenuItem v-if="!m.reviewer.value" @select="role('reviewer')"><UserRound/>仅验收 AC-11</DropdownMenuItem>
        <DropdownMenuItem v-if="m.role.value!=='reader'" @select="role('reader')"><Eye/>切换为只读成员</DropdownMenuItem>
        <DropdownMenuItem v-if="!readonly" :disabled="!!stale.size" @select="showReset"><RotateCcw/>重置演示数据</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
    <Button variant="ghost" size="icon-sm" as-child class="bell"><RouterLink to="/workbench" aria-label="工作台待办"><Bell/><i v-if="issues && m.role.value!=='reader'">{{issues}}</i></RouterLink></Button>
  </div>
</template>
