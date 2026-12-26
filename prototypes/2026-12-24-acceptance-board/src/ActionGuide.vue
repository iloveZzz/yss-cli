<script setup lang="ts">
import { NotebookPen, FileText, Bot, ChevronDown, ChevronRight, ListChecks } from '@lucide/vue'
import { Button } from '@/components/ui/button'
defineProps<{ count: number; ids: string[]; outside: number; related: number; reviewing: boolean; shared: boolean; ongoing:boolean }>()
const compact = defineModel<boolean>({ required: true })
defineEmits<{ review: []; clear: []; start: []; plan: []; brief: []; assign: [] }>()
</script>
<template>
  <section class="acb-selected guide23" :class="{ compact }" aria-label="处理已选验收">
    <div class="acb-selection-info range23">
      <b aria-live="polite"><ListChecks />已选 {{ count }} 条</b>
      <span :title="ids.join('、')">{{ ids.slice(0,2).join('、') }}{{ ids.length > 2 ? '…' : '' }}</span>
      <span v-if="outside" class="outside23">筛选外 {{ outside }} 条</span>
      <span>关联工作 {{ related }} 项</span>
      <Button variant="ghost" class="accent" @click="$emit('review')">{{
        reviewing ? '返回筛选' : '查看已选'
      }}</Button>
      <Button variant="ghost" @click="$emit('clear')">清空</Button>
      <Button
        variant="ghost"
        :aria-expanded="!compact"
        @click="compact = !compact"
        :aria-label="compact ? '展开引导' : '收起引导'"
        ><span>{{ compact ? '展开引导' : '收起引导' }}</span
        ><ChevronDown
      /></Button>
    </div>
    <div class="acb-selection-actions paths23">
      <Button class="primary" @click="$emit('start')"><NotebookPen/><span>{{ ongoing?'继续已有工作':related?'查看已有工作':'我来处理' }}<small v-if="!compact">{{ related?'保留原编号与记录':'仅本机 · 直接开始' }}</small></span></Button>
      <Button variant="outline" @click="$emit('assign')"><Bot/><span>交给 Bot<small v-if="!compact">确认后启动 · 模拟执行</small></span></Button>
      <details class="extra-p3"><summary>更多</summary>
      <Button variant="ghost" @click="$emit('plan')">编辑个人计划</Button>
      <Button variant="ghost" @click="$emit('brief')"><FileText/>准备 Bot 草稿</Button></details>
    </div>
  </section>
</template>
