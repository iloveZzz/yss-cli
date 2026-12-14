<script setup lang="ts">
import { BookOpen, ChevronRight, Search, SlidersHorizontal, UsersRound } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { SheetTrigger } from '@/components/ui/sheet'
import { entries } from '../demo'
import blue from '../assets/blue.webp'
import grape from '../assets/grape.webp'
import mint from '../assets/mint.webp'

defineProps<{ entry: string }>()
defineEmits<{ enter: [entry: string] }>()
</script>

<template>
  <div class="overview app-shell" data-bot-workspace>
    <header class="workbar">
      <img :src="blue" alt="" width="24" height="24">
      <strong>YSS Bot</strong>
      <span class="divider" />
      <span>Bot 总览</span>
      <span class="grow" />
      <SheetTrigger as-child>
        <Button variant="ghost" size="sm" aria-label="治理与协同工具"><SlidersHorizontal />治理与协同工具</Button>
      </SheetTrigger>
    </header>
    <div class="overview-body">
      <nav class="overview-nav" aria-label="模拟检索入口">
        <h2>模拟入口</h2>
        <Button v-for="(name, id) in entries" :key="id" variant="ghost" class="owner-link"
          :aria-pressed="entry===id" @click="$emit('enter', id)">
          <img v-if="id==='user'" :src="blue" alt="">
          <img v-else-if="id==='lin'||id==='xia'" :src="id==='lin'?mint:grape" alt="">
          <UsersRound v-else class="channel-icon" />
          {{ name }}
          <ChevronRight class="ml-auto" />
        </Button>
      </nav>
      <main class="overview-main">
        <h1>Bot 总览</h1>
        <section class="bot-ui-surface overview-card" data-glass-surface>
          <h2 class="bot-ui-surface-title"><BookOpen :size="16" />项目事实与全文检索</h2>
          <p>查找工程事实和已确认的记忆，核对来源与检索范围。</p>
          <Button size="sm" @click="$emit('enter','user')"><Search />打开本机检索</Button>
        </section>
        <p class="overview-hint">离线演练 · 仅使用示例资料</p>
      </main>
    </div>
  </div>
</template>
