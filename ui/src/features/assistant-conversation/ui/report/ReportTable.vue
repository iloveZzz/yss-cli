<script setup lang="ts">
import { computed, ref } from 'vue'
import type { ReportBlock } from '@yss/protocol/openui/bot-report'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'

const props = defineProps<{ data: Extract<ReportBlock, { kind: 'DataTable' }>['data'] }>()
const filter = ref('')
const rows = computed(() => {
  const query = filter.value.trim().toLowerCase()
  return query ? props.data.rows.filter(row => row.some(cell => String(cell).toLowerCase().includes(query))) : props.data.rows
})

function level(cell: string | number, column: string) {
  if (!/级别|优先级|风险|严重度|priority|severity/iu.test(column)) return
  if (/^(P0|高|高风险|紧急)$/iu.test(String(cell))) return 'danger'
  if (/^(P1|中|中风险)$/iu.test(String(cell))) return 'warning'
  if (/^(P2|低|低风险)$/iu.test(String(cell))) return 'info'
}
</script>

<template>
  <section class="report-table openui-card">
    <header>
      <h3>{{ data.title }}</h3>
      <template v-if="data.filterable">
        <span role="status">{{ rows.length }} / {{ data.rows.length }} 项</span>
        <Input v-model="filter" type="search" placeholder="筛选表格" :aria-label="'筛选' + data.title" />
      </template>
    </header>
    <Table scrollable :scroll-label="data.title" :aria-label="data.title">
      <TableHeader>
        <TableRow>
          <TableHead v-for="(name, i) in data.columns" :key="i" scope="col">{{ name }}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        <TableRow v-for="(row, i) in rows" :key="i">
          <TableCell v-for="(cell, j) in row" :key="j">
            <Badge v-if="level(cell, data.columns[j])" :data-tone="level(cell, data.columns[j])">{{ cell }}</Badge>
            <template v-else>{{ cell }}</template>
          </TableCell>
        </TableRow>
        <TableRow v-if="!rows.length"><TableCell :colspan="data.columns.length">没有匹配的记录</TableCell></TableRow>
      </TableBody>
    </Table>
  </section>
</template>
