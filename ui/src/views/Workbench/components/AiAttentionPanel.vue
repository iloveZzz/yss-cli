<script setup lang="ts">
import MarkdownReading from '@/components/MarkdownReading.vue'
import DelegationAttentionAction from '@/components/DelegationAttentionAction.vue'
import { computed } from 'vue'
import { ArrowRight } from '@lucide/vue'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Empty, EmptyDescription } from '@/components/ui/empty'
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { dateLabel } from '@/services/workbench'
import {
  aiSourceKindLabel,
  hiddenScopeSummary,
  type HomeAiAttentionItem,
} from '@/services/workbench-home'

const props = defineProps<{
  items: HomeAiAttentionItem[]
  total: number
  scopedHiddenGlobalCount: number
  scopedHiddenOtherCount?: number
  projectId?: string
  error?: string
  loading?: boolean
}>()

const emit = defineEmits<{
  retry: []
}>()

const hiddenGlobal = computed(() => props.scopedHiddenGlobalCount ?? 0)
const hiddenOther = computed(() => props.scopedHiddenOtherCount ?? 0)
const hasHiddenScopeItems = computed(() => Boolean(props.projectId && (hiddenGlobal.value > 0 || hiddenOther.value > 0)))
const hiddenScopeCopy = computed(() => hiddenScopeSummary(hiddenGlobal.value, hiddenOther.value, '待办'))
</script>

<template>
  <div class="ai-attention-wrap">
    <div v-if="items.length" class="scroll-frame">
      <div
        v-scroll-edges.frame
        class="table-scroll table-scroll-capped ai-attention-table"
        tabindex="0"
        role="region"
        aria-label="AI 审批与协同待办"
      >
        <Table class="spec-table">
          <TableCaption class="sr-only">AI 审批与协同待办</TableCaption>
          <TableHeader>
            <TableRow>
              <TableHead scope="col">事项 / 归属</TableHead>
              <TableHead scope="col">待处理状态与原因</TableHead>
              <TableHead scope="col">操作</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow v-for="item in items" :key="item.id">
              <TableHead scope="row">
                <RouterLink :to="item.route"><MarkdownReading mode="summary" :source="item.title" /></RouterLink>
                <span class="row-sub">
                  {{ aiSourceKindLabel(item.sourceKind) }}
                  <template v-if="item.botName"> · {{ item.botName }}</template>
                  <template v-if="item.projectName"> · {{ item.projectName }}</template>
                </span>
              </TableHead>
              <TableCell>
                <div class="ai-reason-line">
                  <Badge
                    variant="outline"
                    :class="['ai-state-badge', { 'is-urgent': item.urgent || item.stateCode === 'delegation_failed' }]"
                  >
                    {{ item.stateLabel }}
                  </Badge>
                  <time class="ai-time" :datetime="item.updatedAt">{{ dateLabel(item.updatedAt) }}</time>
                </div>
                <p class="ai-detail"><MarkdownReading mode="summary" :source="item.detail" /></p>
              </TableCell>
              <TableCell class="ai-action-cell">
                <div class="ai-actions">
                  <RouterLink :to="item.route" class="ai-action-link">
                    {{ item.actionLabel }}
                    <ArrowRight :size="13" aria-hidden="true" />
                  </RouterLink>
                  <DelegationAttentionAction v-if="item.delegationRemoval" :item="item" />
                </div>
              </TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </div>
    </div>

    <Empty v-else class="ai-empty">
      <EmptyDescription v-if="error">
        AI 待办读取失败：{{ error }}
      </EmptyDescription>
      <EmptyDescription v-else>
        {{
          hasHiddenScopeItems
            ? '当前工程暂无 AI 审批与协同待办'
            : '当前没有待处理的 AI 审批或委派阻塞'
        }}
      </EmptyDescription>
      <Button v-if="error" type="button" variant="outline" size="sm" :disabled="loading" @click="emit('retry')">
        重试读取
      </Button>
    </Empty>

    <footer class="home-panel-footer">
      <div class="ai-footer-left">
        <RouterLink to="/bots" class="home-panel-link">
          进入 Bot 总览 <ArrowRight :size="14" aria-hidden="true" />
        </RouterLink>
        <span v-if="hasHiddenScopeItems" class="ai-global-hint">
          {{ hiddenScopeCopy }} ·
          <RouterLink to="/workbench" class="ai-global-hint-link">切回总览</RouterLink>
        </span>
      </div>
      <span v-if="total > 0" class="home-panel-footer-count muted">
        {{ items.length < total ? `已显示 ${items.length} / ${total} 项` : `共 ${total} 项` }}
      </span>
    </footer>
  </div>
</template>

<style scoped>
.ai-attention-wrap {
  container-type: inline-size;
  display: flex;
  flex: 1 1 0%;
  flex-direction: column;
  min-inline-size: 0;
  min-block-size: 0;
}
.ai-attention-table {
  flex: 1;
  min-block-size: 0;
  max-block-size: none;
  scroll-padding-block-start: var(--home-table-header-size, 34px);
}
.ai-attention-table :deep(.spec-table) {
  min-inline-size: 420px;
  table-layout: fixed;
}
.ai-attention-table :deep(thead th:first-child) { inline-size: 38%; }
.ai-attention-table :deep(thead th:last-child) { inline-size: 152px; }
@container (width < 600px) {
  .ai-attention-table :deep(thead th:last-child) { inline-size: 96px; }
}
.ai-attention-table :deep(:is(th, td)) {
  white-space: normal;
  overflow-wrap: anywhere;
}
.ai-attention-table :deep(tbody th > a) {
  display: block;
  font-size: 12px;
  font-weight: 600;
}
.ai-reason-line {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.ai-state-badge {
  font-size: 10.5px;
  color: var(--yss-color-primary-control-active);
  border-color: color-mix(in srgb, var(--yss-color-primary-control-active) 28%, transparent);
}
.ai-state-badge.is-urgent {
  color: var(--workbench-danger, #a12830);
  border-color: color-mix(in srgb, var(--workbench-danger, #a12830) 32%, transparent);
}
.ai-time {
  font-size: 11px;
  color: var(--brand-color-text-secondary);
  font-variant-numeric: tabular-nums;
}
.ai-detail {
  margin: 3px 0 0;
  font-size: 12px;
  color: var(--brand-color-text-secondary);
}
.ai-action-cell {
  font-size: 12px;
  color: var(--yss-color-primary-control-active);
}
.ai-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
}
.ai-action-link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-block-size: 28px;
  font-weight: 500;
}
.ai-empty {
  flex: 1;
  min-block-size: 0;
  overflow: auto;
  border: 0;
  padding: 20px 12px;
  gap: 10px;
  color: var(--brand-color-text-secondary);
  font-size: 12px;
}
.ai-footer-left {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 12px;
}
.ai-footer-left > .home-panel-link {
  margin-inline-start: -7px;
}
.ai-global-hint {
  font-size: 11.5px;
  color: var(--workbench-warning, #85531b);
}
.ai-global-hint-link {
  color: var(--yss-color-primary-control-active);
  font-weight: 600;
}
@media (width < 720px), (pointer: coarse) {
  .ai-action-link {
    min-block-size: var(--yss-control-min-height, 44px);
  }
}
@media (forced-colors: active) {
  .ai-state-badge {
    border-color: CanvasText;
  }
}
</style>
