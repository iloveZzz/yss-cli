<script setup lang="ts">
import MarkdownReading from '@/components/MarkdownReading.vue'
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell, TableCaption } from '@/components/ui/table'
import { computed, useId, useTemplateRef } from 'vue'
import { Empty, EmptyDescription } from '@/components/ui/empty'
import { useRoute } from 'vue-router'
import { Badge } from '@/components/ui/badge'
import { useDiscussionMarkers } from '@/hooks/useSpecDiscussion'
import ProgressSummary from './ProgressSummary.vue'
import TableLoadingOverlay from './TableLoadingOverlay.vue'
import SpecRegistrationDialog from './SpecRegistrationDialog.vue'
import { Button } from '@/components/ui/button'
import { dateLabel, contentStatuses, validityLabels, dshWorkbenchView, expired, type WorkQuery } from '@/services/workbench'
import type { CompactWorkItem, WorkReminder } from '@/services/workbench-read'
import { contentReminders, lifecycleLabel } from '@/services/workbench-content'
const props = withDefaults(defineProps<{
  items: CompactWorkItem[]
  registrationQuery?: WorkQuery
  registrationDisabled?: boolean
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
const registrationDialog = useTemplateRef<InstanceType<typeof SpecRegistrationDialog>>('registration-dialog')
const manage = computed(() => props.registrationQuery && !dshWorkbenchView.value && !expired.value &&
  props.items.some(item => item.registrationToken))
const drafts = useDiscussionMarkers(() => props.items.map(item => item.specId))
const id = useId()
const reminders = contentReminders(undefined).filter((reminder) => reminder.id !== 'ready')
function reminderLinks(item: CompactWorkItem) {
  const questions: WorkReminder[] = item.reminders ?? reminders
    .filter(reminder => item.reminderCounts?.[reminder.id])
    .map(reminder => ({ kind: reminder.id }))
  return questions.filter(entry => entry.kind !== 'ready').map(entry => {
    const sign = entry.kind === 'signoff'
    const round = entry.round ?? (sign ? item.progress?.roundId : undefined)
    const count = entry.pending ?? item.progress?.toSign?.length ?? 0
    const label = sign ? `待签收 ${count} 条`
      : entry.task?.title || entry.question?.title || reminders.find(reminder => reminder.id === entry.kind)?.label
    const to = round
      ? detail(item, {
          team: '1', tab: 'lifecycle', round,
          ...(entry.item || sign ? { item: entry.item ?? item.progress?.toSign?.[0] ?? '' } : {}),
          ...(entry.task ? { task: entry.task.id } : {})
        })
      : detail(item, { tab: 'content', category: entry.kind, ...(entry.question ? { questionId: entry.question.id } : {}) })
    return { id: entry.task?.id ?? entry.question?.id ?? entry.kind, label, to }
  })
}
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
      : item.sourcePath,
    reminders: reminderLinks(item)
  }))
})
function detail(item: CompactWorkItem, query: Record<string, string> = {}) {
  return { path: `/specs/${item.specId}`, query: { return: route.fullPath, ...query } }
}
function sourceDetails(item: CompactWorkItem) {
  const resource = item.sourceProblem?.resourcePath
  return detail(item, resource ? { tab: 'resources', resource } : { focus: 'source' })
}
function review(item: CompactWorkItem) {
  const stage = item.progress?.diagnosisStage ?? item.progress?.primaryStage
  return detail(item, { tab: 'lifecycle', ...(stage ? { stage } : {}), focus: 'diagnostic' })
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
          <TableHead scope="col">有效进度</TableHead>
          <TableHead scope="col">内容与待办</TableHead>
          <TableHead scope="col">下一步与阻塞</TableHead>
          <TableHead scope="col">
            最近更新
            <Button v-if="manage" type="button" variant="link" class="px-1" :disabled="refreshing || registrationDisabled"
              @click="registrationDialog?.show()">批量处理</Button>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        <TableRow v-for="{ item, path, reminders: pending } in rows" :key="item.id" :data-spec-id="item.specId">
          <TableHead scope="row" class="item-title">
            <RouterLink :to="detail(item)"><MarkdownReading mode="summary" :source="item.title" /></RouterLink>
            <span v-if="item.sourceTitle && item.sourceTitle !== item.title" class="row-sub">文件标题 · {{ item.sourceTitle }}</span>
            <span class="row-sub">{{ item.projectName }}{{ !item.active ? ' · 已停用' : '' }}</span>
            <span class="row-sub item-path" :title="path">{{ path }}</span>
            <RouterLink
              v-if="item.hasSourceProblem"
              :to="sourceDetails(item)"
              class="source-warning"
            >
              {{ item.sourceProblem?.message || '来源异常 · 查看' }}
            </RouterLink>
            <span v-if="item.sourceProblem?.resourcePath" class="row-sub">{{ item.sourceProblem.resourcePath }}</span>
          </TableHead>
          <TableCell class="item-progress">
            <Badge variant="secondary">{{ lifecycleLabel(item) }}</Badge>
            <span v-if="item.progress?.acceptance?.total" class="row-sub">必验 {{ item.progress.acceptance.passed }}/{{ item.progress.acceptance.total }}</span>
            <template v-if="item.progress?.goalVersion">
              <span v-if="item.progress.sourceKind === 'archive'" class="row-sub">历史归档</span>
              <span v-else-if="item.progress.sourceKind === 'team'" class="row-sub">
                {{ item.progress.teamFreshness === 'cached'
                  ? `团队轮次（离线缓存${item.progress.teamReadAt ? ` · ${dateLabel(item.progress.teamReadAt)}` : ''}）`
                  : '团队轮次' }}
              </span>
              <span v-if="item.progress.status==='blocked'" class="source-warning">有阻塞</span>
              <span v-if="item.progress.validity !== 'current'" class="row-sub">进展 {{ validityLabels[item.progress.validity] }}</span>
            </template>
            <span v-else class="row-sub" :title="item.verificationReason">
              {{ item.goalState === 'unverified' ? '进度待核实' : '个人记录' }}
            </span>
          </TableCell>
          <TableCell class="item-content">
            <RouterLink v-if="drafts.has(item.specId)" class="row-sub"
              :to="detail(item, { draft: '1' })">
              <Badge variant="secondary">有新草稿</Badge>
            </RouterLink>
            <RouterLink
              :to="detail(item, item.adoptedScope ? { tab: 'clauses', cScope: 'adopted', cView: 'ac' }
                : { tab: 'content', category: 'ready', ...((item.hasUnadoptedChanges || item.needsReconfirmation || item.materialReview) ? { focus: 'materials' } : {}) })"
              :class="(!item.hasUnadoptedChanges && item.needsReconfirmation) || item.materialReview || item.ledgerIssue ? 'reconfirm-link' : 'content-state'"
            >
              {{ item.adoptedScope ? (item.adoptedScope.unavailable.length ? '部分已确认 · 材料待核实' : '部分已确认')
                : item.ledgerIssue ? '账本待核对' : item.hasSourceProblem ? '材料待核实' : item.hasUnadoptedChanges ? '查看未采用差异' : item.needsReconfirmation ? '材料待核实' : item.materialReview
                ? '材料待核实' : contentStatuses[item.contentStatus ?? 'unmarked'] }}
            </RouterLink>
            <div v-if="pending.length" class="reminder-links">
              <RouterLink
                v-for="reminder in pending"
                :key="reminder.id"
                :to="reminder.to"
              >
                {{ reminder.label }}
              </RouterLink>
            </div>
          </TableCell>
          <TableCell class="item-next">
            <RouterLink v-if="pending[0]" :to="pending[0].to">
              {{ item.progress?.toSign?.length ? '逐项签收' : '办理事项' }}
            </RouterLink>
            <RouterLink v-else-if="item.progress?.status === 'done' && item.progress.validity === 'current'"
              :to="detail(item, { tab: 'lifecycle' })">查看结案依据</RouterLink>
            <RouterLink v-else-if="item.goalState === 'unverified'" :to="detail(item, { tab: 'lifecycle' })">
              {{ item.verificationReason || '核实进度' }}
            </RouterLink>
            <RouterLink v-else-if="!item.progress && item.adoptedScope"
              :to="detail(item, { tab: 'clauses', cView: 'ac', cScope: 'adopted' })">查看采用条款</RouterLink>
            <ProgressSummary v-else :progress="item.progress" :review-to="review(item)" compact />
          </TableCell>
          <TableCell class="item-updated">
            <time :datetime="item.updatedAt" title="登记记录更新">{{ dateLabel(item.updatedAt) }}</time>
            <span v-if="item.sourceModifiedAt" class="row-sub">文件 {{ dateLabel(item.sourceModifiedAt) }}</span>
            <RouterLink :to="detail(item)" class="row-sub row-open">打开 Spec →</RouterLink>
            <div v-if="manage && item.registrationToken" class="flex items-center gap-3">
              <Button v-if="item.active" type="button" class="px-0" variant="link" :disabled="refreshing || registrationDisabled"
                :aria-label="'释放登记 · ' + item.title" @click="registrationDialog?.show(item, 'release')">释放</Button>
              <Button type="button" class="px-0 text-destructive" variant="link" :disabled="refreshing || registrationDisabled"
                :aria-label="'删除登记 · ' + item.title" @click="registrationDialog?.show(item, 'delete')">删除</Button>
            </div>
          </TableCell>
        </TableRow>
      </TableBody>
    </Table>
      <TableLoadingOverlay :active="!!refreshing && !!items.length" :label="refreshLabel" />
    </div>
  </div>
  <SpecRegistrationDialog v-if="registrationQuery" ref="registration-dialog" :query="registrationQuery" />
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
  min-width: 840px;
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
  padding: 13px 16px;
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
.item-progress {
  min-width: 100px;
  vertical-align: top;
}
.item-content {
  min-width: 165px;
  max-width: 250px;
  vertical-align: top;
}
.content-state {
  display: inline-block;
  font-size: 12px;
}
.reconfirm-link,
.source-warning {
  display: block;
  margin-top: 5px;
  color: #9b5a0e;
  font-size: 11px;
}
.reminder-links {
  display: flex;
  flex-wrap: wrap;
  gap: 5px 10px;
  margin-top: 7px;
}
.reminder-links a {
  font-size: 11px;
  color: #315dcf;
  white-space: nowrap;
}
.item-next {
  min-width: 200px;
  max-width: 340px;
  vertical-align: top;
  font-size: 12px;
  overflow-wrap: anywhere;
  white-space: normal;
}
.item-updated {
  min-width: 145px;
  color: var(--brand-color-text-secondary);
  font-size: 11px;
  vertical-align: top;
  white-space: nowrap;
}
.row-open {
  margin-top: 7px;
  color: #315dcf;
}
@media (width < 720px) {
  .work-items .item-title {
    min-width: 150px;
    max-width: 190px;
  }
  .work-items {
    min-width: 800px;
  }
}
</style>
