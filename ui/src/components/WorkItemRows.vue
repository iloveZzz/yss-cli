<script setup lang="ts">
import MarkdownReading from '@/components/MarkdownReading.vue'
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell, TableCaption } from '@/components/ui/table'
import { computed, useId } from 'vue'
import { Empty, EmptyDescription } from '@/components/ui/empty'
import { useRoute } from 'vue-router'
import TableLoadingOverlay from './TableLoadingOverlay.vue'
import { dateLabel } from '@/services/workbench'
import type { CompactWorkItem } from '@/services/workbench-read'
const props = withDefaults(defineProps<{
  items: CompactWorkItem[]
  caption?: string
  refreshing?: boolean
  refreshLabel?: string
  bounded?: boolean
}>(), {
  caption: 'Spec 查询结果',
  refreshLabel: '正在刷新 Spec 结果',
  bounded: false
})
const route = useRoute()
const id = useId()
const rows = computed(() => {
  const projectNames = new Map<string, Set<string>>()
  for (const { projectName, projectId } of props.items) {
    const projects = projectNames.get(projectName) ?? new Set()
    projects.add(projectId)
    projectNames.set(projectName, projects)
  }
  return props.items.map((item) => ({
    item,
    path: item.projectRoot && (projectNames.get(item.projectName)?.size ?? 0) > 1
      ? `${item.projectRoot}/${item.sourcePath}`
      : item.sourcePath
  }))
})
function detail(item: CompactWorkItem) {
  return { path: '/specs/' + encodeURIComponent(item.specId), query: { return: route.fullPath } }
}
</script>
<template>
  <div class="scroll-frame work-items-frame" :class="{ 'work-items-frame-bounded': bounded }">
    <div
      v-scroll-edges.frame
      class="table-scroll work-items-scroll"
      :class="{ 'table-scroll-bounded': bounded }"
      tabindex="0"
      role="region"
      :aria-labelledby="id"
      :aria-busy="refreshing"
    >
      <Table class="spec-table work-items">
      <TableCaption :id="id" class="sr-only">{{ caption }}</TableCaption>
      <TableHeader>
        <TableRow>
          <TableHead scope="col">Spec / 工程</TableHead>
          <TableHead scope="col">来源</TableHead>
          <TableHead scope="col">
            最近更新
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        <TableRow v-for="{ item, path } in rows" :key="item.id" :data-spec-id="item.specId">
          <TableHead scope="row" class="item-title">
            <RouterLink :to="detail(item)"><MarkdownReading mode="summary" :source="item.title" /></RouterLink>
            <span v-if="item.sourceTitle && item.sourceTitle !== item.title" class="row-sub">文件标题 · {{ item.sourceTitle }}</span>
            <span class="row-sub">{{ item.projectName }}{{ !item.active ? ' · 已停用' : '' }}</span>
          </TableHead>
          <TableCell class="item-source">
            <span class="row-sub item-path" :title="path">{{ path }}</span>
            <RouterLink
              v-if="item.hasSourceProblem"
              :to="detail(item)"
              class="source-warning"
            >
              {{ item.sourceProblem?.message || '来源异常 · 查看' }}
            </RouterLink>
            <span v-if="item.sourceProblem?.resourcePath" class="row-sub">{{ item.sourceProblem.resourcePath }}</span>
          </TableCell>
          <TableCell class="item-updated">
            <time :datetime="item.updatedAt" title="最近更新">{{ dateLabel(item.updatedAt) }}</time>
            <span v-if="item.sourceModifiedAt && item.sourceModifiedAt !== item.updatedAt" class="row-sub">文件 {{ dateLabel(item.sourceModifiedAt) }}</span>
          </TableCell>
        </TableRow>
      </TableBody>
    </Table>
      <TableLoadingOverlay :active="!!refreshing && !!items.length" :label="refreshLabel" />
    </div>
  </div>
  <slot v-if="!items.length" name="empty">
      <Empty><EmptyDescription>当前筛选没有匹配记录，可清除条件或查看全部记录。</EmptyDescription></Empty>
  </slot>
</template>
<style scoped>
.work-items-frame {
  border-radius: inherit;
  min-width: 0;
}
.work-items-frame-bounded {
  --scroll-edge-top: 36px;
  display: flex;
  flex: 1;
  flex-direction: column;
  min-block-size: 0;
}
.work-items-scroll {
  max-width: 100%;
  border-radius: inherit;
}
.work-items {
  min-width: 540px;
  width: 100%;
  border-collapse: separate;
  border-spacing: 0;
}
.work-items thead th {
  white-space: nowrap;
}
.work-items thead th:first-child {
  position: sticky;
  inset-inline-start: 0;
  z-index: 2;
  background: #f7f8fa;
}
.table-scroll-bounded .work-items thead th:first-child {
  z-index: 3;
}
.work-items tbody th {
  position: sticky;
  inset-inline-start: 0;
  z-index: 1;
  background: #fff;
  text-align: left;
  font-weight: 400;
}
.work-items tbody tr:hover th {
  background: #fafbfc;
}
.work-items .item-title {
  min-width: 200px;
  max-width: 310px;
  padding: 8px 16px;
  vertical-align: top;
  white-space: normal;
  overflow-wrap: anywhere;
}
.item-title > a:first-child {
  display: block;
  color: #303743;
  font-size: 13px;
  font-weight: 550;
}
.item-title > a:first-child:hover {
  color: var(--yss-color-primary-control);
}
.item-source {
  max-width: 360px;
  white-space: normal;
  overflow-wrap: anywhere;
}
.source-warning {
  display: block;
  margin-top: 5px;
  color: #9b5a0e;
  font-size: 11px;
}
.item-updated {
  min-width: 145px;
  color: var(--brand-color-text-secondary);
  font-size: 11px;
  vertical-align: top;
  white-space: nowrap;
}
@media (width < 720px) {
  .work-items .item-title {
    min-width: 150px;
    max-width: 190px;
  }
  .work-items {
    min-width: 480px;
  }
}
</style>
