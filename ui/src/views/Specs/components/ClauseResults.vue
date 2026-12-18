<script setup lang="ts">
import { Button } from '@/components/ui/button'
import { rowAction } from '@/lib/press'
import { ChevronDown, ChevronRight, GitCompare, MessageCircleQuestion } from '@lucide/vue'
import {
  AC_BUCKET_META,
  AUTHORITY_SOURCE_LABELS,
  DRIFT_LABELS,
  type GlobalFrRow,
} from '@/services/workbench-clauses'
import { status, tones, type GlobalClause } from './clauseStatus'
defineProps<{ items: GlobalClause[]; dimension: 'fr' | 'ac'; hasMore: boolean; busy: boolean }>()
const emit = defineEmits<{
  open: [i: number, trigger: HTMLElement, link?: string]
  locate: [spec: string, id: string, heading: string]
  more: []
}>()
function show(e: Event, i: number, link?: string) {
  emit('open', i, e.currentTarget as HTMLElement, link)
}
function acLabel(row: GlobalFrRow, n: number) {
  const bucket = row.acStatuses?.[n]
  return row.acRefs[n] + ' · ' + (bucket ? AC_BUCKET_META[bucket].label : '未解析')
}
</script>
<template>
  <div
    class="gridwrap"
    tabindex="0"
    role="region"
    :aria-label="dimension === 'fr' ? '全局 FR 规则明细表' : '全局 AC 验收明细表'"
  >
    <table>
      <thead>
        <tr>
          <th>{{ dimension === 'fr' ? '规则' : '验收项' }}</th>
          <th>所属规格</th>
          <th>{{ dimension === 'fr' ? '验收覆盖' : '关联规则' }}</th>
          <th>{{ dimension === 'fr' ? '关联状态' : '验收状态' }}</th>
          <th>{{ dimension === 'fr' ? '通过 / 适用' : '来源' }}</th>
          <th aria-label="详情" />
        </tr>
      </thead>
      <tbody>
        <tr
          v-for="(r, i) in items"
          :key="r.key"
          v-bind="rowAction(event => show(event, i))"
          tabindex="0"
          @keydown.enter.self="show($event, i)"
        >
          <td>
            <div class="name">
              <Button
                v-if="r.specId && r.line"
                variant="link"
                title="定位正文"
                @click.stop="emit('locate', r.specId, r.id, r.sectionHeading)"
                >{{ r.id }}</Button><span v-else>{{ r.id }}</span>
              <span class="clip" :title="r.title">{{ r.title || r.summary }}</span>
              <GitCompare v-if="r.kind === 'ac' ? r.driftState !== 'none' : r.hasDrift" class="warn"
                ><title>{{ r.kind === 'ac' ? DRIFT_LABELS[r.driftState] : '存在版本差异' }}</title></GitCompare
              >
              <MessageCircleQuestion v-if="r.pendingOqs.length" class="warn"
                ><title>{{ r.pendingOqs.map((x) => x.questionId).join('、') }}</title></MessageCircleQuestion
              >
            </div>
          </td>
          <td>
            <div class="clip" :title="r.projectName + ' / ' + r.specTitle">{{ r.specTitle }}</div>
            <small class="clip">{{ r.projectName }}</small>
          </td>
          <td>
            <div class="refs">
              <template v-if="r.kind === 'fr'">
                <Button
                  v-for="(id, n) in r.acRefs.slice(0, 6)"
                  :key="id"
                  variant="ghost"
                  :disabled="r.acStatuses?.[n] === null"
                  :title="acLabel(r, n)"
                  :aria-label="acLabel(r, n)"
                  @click.stop="show($event, i, id)"
                  ><i :style="{ '--tone': r.acStatuses?.[n] ? tones[r.acStatuses[n]!][0] : '#cbd5e1' }"
                /></Button>
                <Button v-if="r.acRefs.length > 6" variant="ghost" @click.stop="show($event, i)"
                  >+{{ r.acRefs.length - 6 }}</Button
                >
                <span v-if="!r.acRefs.length">—</span>
              </template>
              <template v-else>
                <Button
                  v-for="id in r.frRefs.slice(0, 1)"
                  :key="id"
                  variant="ghost"
                  :disabled="r.undefinedFrRefs.includes(id)"
                  :title="r.undefinedFrRefs.includes(id) ? '未解析的规则引用' : id"
                  @click.stop="show($event, i, id)"
                  >{{ id }}</Button
                >
                <Button
                  v-if="r.frRefs.length > 1"
                  variant="ghost"
                  :title="r.frRefs.join('、')"
                  @click.stop="show($event, i)"
                  >+{{ r.frRefs.length - 1 }}</Button
                >
                <span v-if="!r.frRefs.length">—</span>
              </template>
            </div>
          </td>
          <td>
            <span class="status" :style="{ '--tone': status(r).tone[0] }"
              ><component :is="status(r).tone[1]" />{{ status(r).label }}</span
            >
          </td>
          <td>
            <div v-if="r.kind === 'ac'" class="clip" :title="AUTHORITY_SOURCE_LABELS[r.authoritySource]">
              {{ AUTHORITY_SOURCE_LABELS[r.authoritySource] }}
            </div>
            <span v-else>{{ r.applicableCount ? r.passedCount + ' / ' + r.applicableCount : '—' }}</span>
          </td>
          <td>
            <Button
              variant="ghost"
              size="icon-xs"
              :aria-label="'查看 ' + r.id + ' 详情'"
              @click.stop="show($event, i)"
              ><ChevronRight
            /></Button>
          </td>
        </tr>
      </tbody>
    </table>
    <Button v-if="hasMore" class="more" variant="ghost" :disabled="busy" @click="emit('more')"
      >{{ busy ? '加载中' : '加载更多' }}<ChevronDown
    /></Button>
  </div>
</template>

<style scoped>
svg {
  width: 16px;
  height: 16px;
  flex: none;
}
small,
.refresh,
.info,
footer {
  font-size: 12px;
  color: var(--mut);
  font-weight: 400;
}
i {
  display: inline-block;
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: var(--tone);
}
.gridwrap {
  overflow: auto;
  flex: 1;
  min-height: 140px;
}
table {
  width: 100%;
  text-align: left;
  white-space: nowrap;
  border-spacing: 0;
  border-collapse: separate;
}
th,
td {
  padding: 0 15px;
  border-bottom: 1px solid #eaf0f6;
}
th {
  position: sticky;
  top: 0;
  background: #f5f8fc;
  z-index: 1;
  font-weight: 500;
  font-size: 12px;
  color: #5c6c85;
  height: 36px;
  border-top: 1px solid var(--line);
}
td {
  height: 46px;
  color: #52627b;
}
td:first-child,
th:first-child {
  padding-left: 22px;
  width: 35%;
}
td:last-child {
  width: 42px;
}
tbody tr {
  cursor: pointer;
}
tbody tr:hover {
  background: #f6f9ff;
}
.name {
  font-size: 13px;
  font-weight: 500;
  color: var(--ink);
}
.name button {
  padding: 0;
  color: var(--blue);
  font-size: 12px;
  font-weight: 550;
}
.warn {
  color: #c18024;
  width: 14px;
}
.refs button {
  font-size: 11.5px;
  background: #f1f4fa;
  color: #51627c;
  padding: 0 7px;
  height: 22px;
}
.refs button:has(i) {
  background: none;
  padding: 0 1px;
}
.refs button:enabled:hover {
  background: #dfe9ff;
}
.status {
  background: color-mix(in srgb, var(--tone) 10%, white);
  color: color-mix(in srgb, var(--tone) 76%, #122443);
  display: inline-flex;
  align-items: center;
  font-size: 12px;
  gap: 5px;
  border-radius: 6px;
  font-weight: 550;
  padding: 3px 8px;
}
.status svg {
  width: 14px;
  height: 14px;
}
.more {
  display: flex;
  margin: 12px auto;
}
@container clauses (max-width: 840px) {
  .gridwrap tr td {
    min-width: 0;
  }
  .name .clip {
    white-space: normal;
    overflow-wrap: anywhere;
  }
  .gridwrap table,
  .gridwrap tbody {
    display: block;
  }
  .gridwrap thead {
    display: none;
  }
  .gridwrap tbody tr {
    display: grid;
    grid-template-columns: 1fr auto;
    align-items: center;
    border-top: 1px solid var(--line);
    padding: 10px 14px;
    gap: 4px;
  }
  .gridwrap tr td {
    width: auto;
    height: auto;
    border: none;
    padding: 0;
    font-size: 12px;
  }
  .gridwrap tr td:nth-child(4) {
    grid-row: 1;
    grid-column: 2;
    justify-self: end;
  }
  .gridwrap tr td:nth-child(3) {
    grid-row: 2;
    grid-column: 2;
    justify-self: end;
  }
  .gridwrap tr td:nth-child(n + 5) {
    display: none;
  }
  .name {
    gap: 6px;
    white-space: normal;
    flex-wrap: wrap;
    font-size: 12px;
  }
  .status {
    font-size: 11px;
    padding: 3px 5px;
  }
}
.refs,
.name {
  display: flex;
  align-items: center;
  gap: 6px;
}
.clip {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  display: block;
  min-width: 0;
}
@container clauses (min-width:841px) {
  table {
    table-layout: fixed;
  }
  th:last-child {
    width: 60px;
  }
  th:nth-child(3) {
    width: 145px;
  }
  th:nth-child(4) {
    width: 165px;
  }
  th:nth-child(5) {
    width: 13%;
  }
}
@container clauses (min-width: 841px) and (max-width: 1080px) {
  th,
  td {
    padding-inline: 8px;
  }
  th:first-child,
  td:first-child {
    padding-left: 14px;
    width: 31%;
  }
  th:last-child {
    width: 42px;
  }
  th:nth-child(3) {
    width: 128px;
  }
  .status {
    white-space: normal;
  }
}
@container clauses (max-width: 900px) {
  .gridwrap {
    max-height: 65vh;
  }
}
</style>
