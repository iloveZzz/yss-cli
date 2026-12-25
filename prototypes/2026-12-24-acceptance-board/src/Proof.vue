<script setup lang="ts">
import type { Pilot } from './pilot'
import { CalendarX2, CalendarSearch, ArrowRight, CircleCheck, TriangleAlert } from '@lucide/vue'
import { Button } from '@/components/ui/button'
const emit = defineEmits<{ run: [ref: string] }>()
defineProps<{ p: Pilot; version?: string; locate?: boolean }>()
</script>
<template>
  <section class="proof">
    <h3>组合联调 · #53 <small>模拟证据</small></h3>
    <p>AC-MUI-19、AC-MUI-33 · 取消 A9 后补建次日计划，分两天查询。</p>
    <div
      v-for="r in version ? [version] : p.step === 'done' ? ['M1', 'M2'] : ['M1']"
      :key="r"
      class="proofitem"
      :class="{ pass: r === 'M2' }"
    >
      <b
        ><component :is="r === 'M2' ? CircleCheck : TriangleAlert" />{{
          r === 'M2' ? '复测通过' : '首次失败'
        }}
        · {{ r }} × B7</b
      >
      <div class="proofdays22">
        <span
          ><CalendarX2 />原日期<small>{{
            r === 'M2' ? '旧 A9 保持取消' : '旧 A9 已取消，新计划落在当天'
          }}</small></span
        >
        <ArrowRight /><span
          ><CalendarSearch />次日<small>{{
            r === 'M2' ? '次日查回 1 条新计划。' : '次日查询为 0 条，预期 1 条。'
          }}</small></span
        >
      </div>
      <small
        >隔离样例 · E53-{{ r === 'M2' ? 2 : 1 }} ·
        {{ p.member !== 'engineer' ? '仅限共享摘要' : '移动端 ' + r + ' / 后端 B7' }}</small
      >
      <details v-if="p.member === 'engineer'">
        <summary>查看模拟原件</summary>
        <code
          >query(old).A9 = cancelled<br />query(next).count = {{ r === 'M2' ? 1 : 0 }}<br />expected = 1</code
        >
      </details>
      <Button
        v-if="p.member === 'engineer' && locate"
        variant="ghost"
        @click="emit('run', r === 'M1' ? 'R53-1' : 'R53-2')"
        >定位原轮次 · R53-{{ r === 'M1' ? 1 : 2 }}</Button
      >
    </div>
    <small v-if="!version || version === 'M2'"
      >仅限取消后补建分支 ·
      {{
        {
          none: '尚无业务验收意见',
          pending: '待苏晴验收',
          accepted: '苏晴已确认此分支',
          returned: '已退回补充材料',
        }[p.sign]
      }}</small
    >
  </section>
</template>
