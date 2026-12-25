<script setup lang="ts">
import { CircleDot } from '@lucide/vue'
import { Badge } from '@/components/ui/badge'
import { rowAction } from '@/lib/press'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { issueDate, platformLabels } from '../schemas/issues'
import type { IssueRow } from '../hooks/useIssueBrowser'
import IssueState from './IssueState.vue'

defineProps<{ rows: IssueRow[] }>()
const emit = defineEmits<{ open: [row: IssueRow, trigger: HTMLElement | null] }>()
function show(row: IssueRow, event: MouseEvent) {
  const el = event.currentTarget
  emit('open', row, el instanceof HTMLButtonElement ? el : el instanceof HTMLElement ? el.querySelector('button') : null)
}
</script>

<template>
  <div class="task-results">
    <Table aria-label="议题列表">
      <TableHeader>
        <TableRow>
          <TableHead>标题 / 来源</TableHead>
          <TableHead>工程</TableHead>
          <TableHead>状态</TableHead>
          <TableHead class="text-right">最近更新</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        <TableRow v-for="row in rows" :key="row.key" v-bind="rowAction(event => show(row, event))">
          <TableCell>
            <button type="button" class="task-title" aria-haspopup="dialog" @click.stop="show(row, $event)">
              <CircleDot class="issue-icon" aria-hidden="true" />
              <span>
                <strong>{{ row.item.title || '标题不可用' }}</strong>
                <small :title="row.source.origin + '/' + row.source.slug">
                  {{ platformLabels[row.source.platform] }} ·
                  <template v-if="row.source.origin !== 'https://' + row.source.platform + '.com'">{{ row.source.origin }}/</template>{{ row.source.slug }}
                  #{{ row.item.number }}
                </small>
                <small class="mobile-project">{{ row.names.join('、') }}</small>
                <span v-if="row.item.labels.length" class="labels">
                  <Badge v-for="label in row.item.labels" :key="label" variant="outline">{{ label }}</Badge>
                </span>
              </span>
            </button>
          </TableCell>
          <TableCell>{{ row.names.join('、') || '—' }}</TableCell>
          <TableCell>
            <IssueState :status="row.item.status" />
          </TableCell>
          <TableCell class="text-right muted"><time :datetime="row.item.updatedAt ?? undefined">{{ issueDate(row.item.updatedAt) }}</time></TableCell>
        </TableRow>
      </TableBody>
    </Table>
  </div>
</template>

<style scoped>
.task-results { container: task-table / inline-size; }
.task-results :deep(table) { table-layout:fixed; width:100%; }
.task-results :deep(:is(th,td)) { padding:7px 14px; white-space:normal; overflow-wrap:anywhere; font-size:12px; }
.task-results :deep(th) { background:var(--brand-color-fill-secondary); }
.task-results :deep(th:first-child) { width:48%; }
.task-results :deep(th:last-child) { width:160px; }
.task-title { display:flex; gap:10px; align-items:center; width:100%; text-align:start; }
.task-title > svg { width:16px; height:16px; flex:none; color:var(--brand-color-text-secondary); }
.task-title > .issue-icon { color:var(--yss-color-primary-control-active); }
.task-title strong { font-size:13px; font-weight:600; }
.task-title small { display:block; color:var(--brand-color-text-secondary); font-size:11.5px; margin-top:2px; }
.task-title .mobile-project { display:none; }
.labels { display:flex; flex-wrap:wrap; gap:4px; }
@container task-table (width < 680px) {
  .task-results :deep(:is(th,td):nth-child(2)) { display:none; }
  .task-title .mobile-project { display:block; }
  .task-results :deep(:is(th,td)) { padding:7px; }
  .task-results :deep(th:last-child) { width:98px; }
}
@container task-table (width < 470px) {
  .task-results :deep(thead) { display:none; }
  .task-results :deep(tr) { display:grid; grid-template-columns:minmax(0,1fr) 100px; }
  .task-results :deep(td:first-child) { grid-row:span 2; align-self:center; }
  .task-results :deep(td:last-child) { padding-top:0; font-size:11px; }
  .labels { justify-content:end; }
}
</style>
