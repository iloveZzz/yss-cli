<script setup lang="ts">
import { NotebookPen, FileText, Users, ChevronDown, ChevronRight, ListChecks } from '@lucide/vue'
import { Button } from '@/components/ui/button'
defineProps<{ count: number; outside: number; related: number; reviewing: boolean; shared: boolean }>()
const compact = defineModel<boolean>({ required: true })
defineEmits<{ review: []; clear: []; plan: []; brief: []; assign: [] }>()
</script>
<template>
  <section class="acb-selected guide23" :class="{ compact }" aria-label="处理已选验收">
    <div class="acb-selection-info range23">
      <b aria-live="polite"><ListChecks />已选 {{ count }} 条</b>
      <span v-if="outside" class="outside23">筛选外 {{ outside }} 条</span>
      <span>关联<span>团队任务</span> {{ related }} 项</span>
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
      <Button variant="outline" @click="$emit('plan')"
        ><NotebookPen /><span
          >建个人计划<small v-if="!compact"><span>自己跟进 · </span>仅本机</small></span
        ><ChevronRight v-if="!compact"
      /></Button>
      <Button variant="outline" @click="$emit('brief')"
        ><FileText /><span
          >准备 Bot 草稿<small v-if="!compact"><span>预览与复制 · </span>不发送</small></span
        ><ChevronRight v-if="!compact"
      /></Button>
      <Button variant="outline" @click="$emit('assign')"
        ><Users /><span
          >交办任务<small v-if="!compact"
            ><span>{{ shared ? '团队登记' : '本机登记' }} · </span>另行启动</small
          ></span
        ><ChevronRight v-if="!compact"
      /></Button>
    </div>
  </section>
</template>
