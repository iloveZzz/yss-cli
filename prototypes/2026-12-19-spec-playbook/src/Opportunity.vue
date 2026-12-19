<script setup lang="ts">
import { ref } from 'vue'
import { Archive, CircleDollarSign, CircleMinus, Trophy, Info, Workflow } from '@lucide/vue'
import { Button } from '@/components/ui/button'
const states=[
 {label:'成单',icon:Trophy,meaning:'默认隐藏，可重新显示。按权限切回普通阶段后恢复为待成单，归属与历史保留。'},
 {label:'丢单',icon:CircleMinus,meaning:'仍保留归属与历史。需要归档时，先按权限切回普通阶段，恢复为待成单。'},
 {label:'待成单',icon:CircleDollarSign,meaning:'只有待成单机会可以归档。执行归档的员工需要具备编辑资格。'},
 {label:'归档',icon:Archive,meaning:'删除采用归档方式，历史记录保留。成单或丢单机会需先恢复为待成单。'},
]
const picked=ref(2)
</script>
<template>
  <section class="map-area">
    <div class="section-head"><Workflow/><h3>机会状态关系</h3><span>点选状态查看条件</span></div>
    <div class="map-paper">
      <div class="state-map" role="group" aria-label="机会状态关系">
        <Button v-for="(state,i) in states" :key="i" :class="'state s'+i" variant="ghost" :aria-pressed="i===picked"
          @click="picked=i">
          <span><component :is="state.icon" /></span>{{state.label}}
        </Button>
        <div class="joining" aria-hidden="true">
          <svg viewBox="0 0 120 84" preserveAspectRatio="none">
            <path d="M0 8H12Q23 8 23 19V65Q23 76 12 76H0M23 42H118" />
          </svg>
          <b>按权限恢复</b><i/>
        </div>
        <div class="tofile" aria-hidden="true"><b>有编辑资格</b><i/></div>
      </div>
      <div class="map-note" aria-live="polite"><Info/><strong>{{states[picked].label}}</strong><span>{{states[picked].meaning}}</span></div>
    </div>
  </section>
</template>
