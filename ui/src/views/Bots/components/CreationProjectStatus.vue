<script setup lang="ts">
import { computed } from 'vue'
import { CircleAlert, CircleCheck, FolderGit2, RefreshCw } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import type { CreationProjects } from '../hooks/useCreationProjects'

const props = defineProps<{ check: CreationProjects; busy?: boolean }>()
const needsAttention = computed(() => props.check.rows.some(row => row.status !== 'ready' && !row.canInitialize))
const heading = computed(() => {
  const { check } = props
  if (check.loading) return '正在检查工程…'
  if (check.issue) return check.issue
  if (needsAttention.value) return check.rows.length > 1 ? '部分工程需要处理' : '工程需要处理'
  if (!check.count) return '工程已就绪'
  return check.rows.length > 1 ? check.count + ' 个工程待初始化' : '创建前准备工程'
})
</script>

<template>
  <div v-if="check.loading || check.issue || check.rows.length" class="project-check" aria-live="polite">
    <div class="flex items-center gap-2">
      <CircleAlert v-if="needsAttention || check.issue" class="size-4 shrink-0 text-destructive" />
      <FolderGit2 v-else-if="check.count || check.loading" class="size-4 shrink-0 text-primary" />
      <CircleCheck v-else class="size-4 shrink-0 text-emerald-600" />
      <span class="grow">{{ heading }}</span>
      <Button v-if="!check.loading" type="button" size="xs" variant="ghost" :disabled="busy || check.preparing"
        @click="check.recheck"><RefreshCw class="size-3" />{{ check.retry ? '重新检查并继续' : '重新检查' }}</Button>
    </div>
    <template v-for="row in check.rows" :key="row.projectId">
      <div v-if="check.rows.length > 1 || row.status !== 'ready'" class="grid min-w-0 gap-1 pt-1">
        <div><strong>{{ row.name }}</strong> · {{ row.roles }}<span v-if="row.path && row.canInitialize" class="block">{{ row.path }}</span></div>
        <span :class="{ 'text-destructive': !row.canInitialize && row.status !== 'ready' }">{{ row.reason }}</span>
        <details v-if="row.detail"><summary class="cursor-pointer">技术详情</summary>{{ row.detail }}</details>
        <template v-if="row.status === 'needs_independent_repo'">
          <span>父级仓库　{{ row.parentRoot }}</span>
          <label class="flex cursor-pointer items-center gap-2 font-medium text-foreground">
            <Checkbox :disabled="busy || check.preparing" :model-value="check.independent.includes(row.projectId)"
              @update:model-value="check.confirm(row.projectId, $event === true)" />
            将当前工程初始化为独立 Git 仓库并建立首次空提交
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
  max-height: min(16rem, 34vh);
  overflow: auto;
  padding: 5px 10px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: color-mix(in srgb, var(--muted) 44%, transparent);
  color: var(--muted-foreground);
  font-size: 12px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
</style>
