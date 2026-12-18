<script setup lang="ts">
import { computed } from 'vue'
import { CircleAlert, CircleCheck, FolderGit2, RefreshCw } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import type { CreationProjects } from '../hooks/useCreationProjects'
import { readinessLabel } from './preparation-project'

const props = defineProps<{ check: CreationProjects; busy?: boolean }>()
const needsAttention = computed(() => props.check.rows.some(row => row.status !== 'ready' && !row.canInitialize))
const emptyDirectory = computed(() => props.check.rows.length === 1 &&
  ['empty', 'metadata'].includes(props.check.rows[0]?.directory ?? ''))
const heading = computed(() => {
  const { check } = props
  if (check.loading) return '正在检查工程…'
  if (check.issue) return check.issue
  if (needsAttention.value) return check.rows.length > 1 ? '部分工程需要处理' : '工程需要处理'
  if (check.rows.length === 1 && check.rows[0]?.status === 'needs_independent_repo')
    return check.blocked ? '请确认在空目录中建立独立仓库' : '创建时将初始化独立仓库'
  if (emptyDirectory.value) return check.rows[0]?.directory === 'metadata' ? '目录中仅有系统文件' : '检测到空目录'
  if (!check.count) return 'Git 已就绪'
  return check.rows.length > 1 ? check.count + ' 个工程待初始化' : '创建前准备工程'
})
</script>

<template>
  <div v-if="check.loading || check.issue || check.rows.length" class="project-check" aria-live="polite">
    <div class="flex items-center gap-2">
      <CircleAlert v-if="needsAttention || check.issue" class="size-4 shrink-0 text-destructive" />
      <FolderGit2 v-else-if="check.count || check.loading || emptyDirectory" class="size-4 shrink-0 text-primary" />
      <CircleCheck v-else class="size-4 shrink-0 text-emerald-600" />
      <span class="grow font-medium text-foreground">{{ heading }}</span>
      <Button v-if="!check.loading" type="button" size="xs" variant="ghost" :disabled="busy || check.preparing"
        @click="check.recheck"><RefreshCw class="size-3" />{{ check.retry ? '重新检查并继续' : '重新检查' }}</Button>
    </div>
    <template v-for="row in check.rows" :key="row.projectId">
      <div v-if="check.rows.length > 1 || row.status !== 'ready' || row.git" class="check-row">
        <div class="check-summary">
          <div class="check-details">
            <div class="check-identity" :title="row.path">
              <strong>{{ row.name }}</strong>
              <span v-if="row.roles">{{ row.roles }}</span>
            </div>
            <div v-if="row.git">{{ readinessLabel(row, !emptyDirectory) }}</div>
            <div v-if="row.path && (row.canInitialize || emptyDirectory)" class="check-path">{{ row.path }}</div>
          </div>
          <slot name="action" :row="row" />
        </div>
        <span v-if="row.status !== 'ready' && !(check.confirmGit && row.status === 'needs_init' && row.canInitialize)"
          :class="{ 'text-destructive': !row.canInitialize }">{{ row.reason }}</span>
        <details v-if="row.detail"><summary class="cursor-pointer">技术详情</summary>{{ row.detail }}</details>
        <template v-if="row.status === 'needs_independent_repo' || (check.confirmGit && row.canInitialize)">
          <span v-if="row.parentRoot">父级仓库　{{ row.parentRoot }}</span>
          <label class="flex cursor-pointer items-center gap-2 font-medium text-foreground">
            <Checkbox :disabled="busy || check.preparing" :model-value="check.confirmed.includes(row.projectId)"
              @update:model-value="check.confirm(row.projectId, $event === true)" />
            {{ row.status === 'needs_independent_repo' ? '将当前工程初始化为独立 Git 仓库并建立首次空提交' :
              '创建时仅准备 Git 并建立首次空提交，不生成工程文件' }}
          </label>
        </template>
      </div>
    </template>
    <details v-if="check.detail && !check.rows.some(p => p.detail === check.detail)"><summary class="cursor-pointer">技术详情</summary>{{ check.detail }}</details>
  </div>
</template>

<style scoped>
.project-check {
  flex: none;
  min-width: 0;
  max-height: min(248px, 40vh);
  overflow: auto;
  padding: 7px 12px;
  border: 1px solid var(--yss-colors-border);
  border-radius: 8px;
  background: color-mix(in srgb, var(--brand-color-bg-layout) 44%, transparent);
  color: var(--brand-color-text-secondary);
  font-size: 12px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.check-row { display: grid; gap: 5px; min-width: 0; padding: 4px 0; }
.check-row + .check-row { border-top: 1px solid var(--yss-colors-border); padding-top: 7px; margin-top: 3px; }
.check-summary, .check-identity { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 9px; }
.check-summary { justify-content: space-between; }
.check-details { display: flex; flex: 1 1 335px; flex-wrap: wrap; align-items: baseline; min-width: 0; gap: 2px 14px; }
.check-identity { color: var(--brand-color-text); }
.check-identity strong { font-weight: 600; }
.check-path { flex-basis: 100%; }
</style>
