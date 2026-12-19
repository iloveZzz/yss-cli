<script setup lang="ts">
import { computed, defineAsyncComponent, shallowRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { errorMessage } from '@/services/workbench'
import { getBotCatalog, type BotProject } from '@/services/workbench-bots'

const CrossRepositoryTasks = defineAsyncComponent(() => import('./CrossRepositoryTasks.vue'))
const DeliveryReviews = defineAsyncComponent(() => import('./DeliveryReviews.vue'))
const DeliveryDrafts = defineAsyncComponent(() => import('./DeliveryDrafts.vue'))
const DeliveryMetrics = defineAsyncComponent(() => import('./DeliveryMetrics.vue'))
const BotNoteHistory = defineAsyncComponent(() => import('./BotNoteHistory.vue'))
const props = defineProps<{ readOnly: boolean; embedded?: boolean; specId?: string; projectId?: string }>()
const emit = defineEmits<{ refresh: [] }>()
const route = useRoute()
const router = useRouter()
const actions = {
  draft: ['待审草稿', '核对工程范围与验证要求后签发。已处理的草稿在历史中保留。'],
  coordinator: ['跨仓任务', '跟踪各仓库的任务进度，按原授权处理暂停与恢复。'],
  review: ['独立复核', '对规格、草稿或冻结候选发起只读复核。'],
  notes: ['下轮补充', '请在原任务中追加说明。这里可以查阅和处理已保留的补充。'],
  metrics: ['运行统计', '按时间查看工程任务的执行与验收情况。'],
} as const
const panel = shallowRef<keyof typeof actions>()
const projects = shallowRef<BotProject[]>([])
const error = shallowRef('')
const source = computed(() => {
  if (props.embedded) return undefined
  for (const key of ['review', 'coordinator', 'draft'] as const) {
    const id = route.query[key]
    if (typeof id === 'string' && id) return { key, id }
  }
  return undefined
})
watch(source, value => { panel.value = value?.key }, { immediate: true })
watch([panel, () => props.readOnly], async ([value], _, cleanup) => {
  error.value = ''
  projects.value = []
  if (props.readOnly || (value !== 'review' && value !== 'coordinator')) return
  const reader = new AbortController()
  cleanup(() => reader.abort())
  try {
    const result = await getBotCatalog(reader.signal)
    if (!reader.signal.aborted) projects.value = result.projects
  } catch (cause) {
    if (!reader.signal.aborted) error.value = errorMessage(cause)
  }
}, { immediate: true })
function close() {
  panel.value = undefined
  if (source.value) void router.replace({ query: { ...route.query, [source.value.key]: undefined } })
}
</script>
<template>
  <nav aria-label="工程任务操作" class="flex flex-wrap gap-1">
    <Button v-for="([label], key) in actions" :key="key" type="button" size="sm" variant="ghost" aria-haspopup="dialog" @click="panel = key">{{ label }}</Button>
  </nav>
  <Sheet :open="!!panel" @update:open="!$event && close()">
    <SheetContent v-if="panel" side="right" class="flex w-full flex-col gap-0 p-0 sm:max-w-[760px]">
      <SheetHeader class="border-b py-4 pr-12 pl-4 text-start">
        <SheetTitle>{{ actions[panel][0] }}</SheetTitle>
        <SheetDescription>{{ actions[panel][1] }}</SheetDescription>
      </SheetHeader>
      <div class="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4">
        <p v-if="error" role="alert" class="text-sm text-destructive">{{ error }}</p>
        <DeliveryDrafts v-if="panel === 'draft'" :focus-id="source?.id" :read-only="readOnly" @refresh-overview="emit('refresh')" />
        <CrossRepositoryTasks v-else-if="panel === 'coordinator'" :focus-id="source?.id" :projects="projects" :spec-id="specId" :read-only="readOnly || !!error" @refresh-overview="emit('refresh')" />
        <DeliveryReviews v-else-if="panel === 'review'" :focus-id="source?.id" :projects="projects" :spec-id="specId" :project-id="projectId" :read-only="readOnly || !!error" @refresh-overview="emit('refresh')" />
        <BotNoteHistory v-else-if="panel === 'notes'" target-kind="mandate" :read-only="readOnly" @changed="emit('refresh')" />
        <DeliveryMetrics v-else :project-id="projectId" />
      </div>
    </SheetContent>
  </Sheet>
</template>
