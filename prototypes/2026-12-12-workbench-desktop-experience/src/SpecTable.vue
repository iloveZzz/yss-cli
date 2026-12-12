<script setup lang="ts">
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import { Empty, EmptyDescription } from '@/components/ui/empty'
import Status from './Status.vue'
import { go, groups, projects, specs } from './state'
defineProps<{ items: typeof specs; compact?: boolean }>()
</script>
<template>
  <Table v-if="items.length" scrollable scroll-label="规格进展" class="spec-grid">
    <TableHeader
      ><TableRow
        ><TableHead>规格 / 工程</TableHead><TableHead>当前状态</TableHead><TableHead>目标进度</TableHead
        ><TableHead v-if="!compact">下一步</TableHead><TableHead>最近更新</TableHead></TableRow
      ></TableHeader
    >
    <TableBody
      ><TableRow v-for="s in items" :key="s.id">
        <TableCell
          ><Button :id="'spec-' + s.id" class="text-link" variant="link" @click="go('specs', s.id)">{{
            s.title
          }}</Button>
          <small>{{ projects[s.project].name }}{{ s.team ? ' · 团队' : '' }}</small></TableCell
        >
        <TableCell><Status :value="s.progress === 100 ? '已完成' : groups[s.group]" /></TableCell>
        <TableCell
          ><div v-if="s.progress" class="meter">
            <Progress :model-value="s.progress" :aria-label="s.title + '进度'" />{{ s.progress }}%
          </div>
          <span v-else>待核实</span></TableCell
        >
        <TableCell v-if="!compact">{{
          s.group === 3
            ? '核对目录'
            : s.category === 4
              ? '核对规格'
              : s.category >= 0
                ? '处理待办'
                : '查看进度'
        }}</TableCell>
        <TableCell
          ><time>{{ s.time }}</time></TableCell
        >
      </TableRow></TableBody
    >
  </Table>
  <Empty v-else class="blank"><EmptyDescription>没有符合条件的规格</EmptyDescription><slot /></Empty>
</template>
