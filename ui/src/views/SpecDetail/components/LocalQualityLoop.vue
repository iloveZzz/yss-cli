<script setup lang="ts">
import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue'
import { useWorkbench } from '@/hooks/useWorkbench'
import { apiRequest, errorMessage } from '@/services/workbench'

type AttemptState = 'reserved' | 'dispatched' | 'notDispatched'
interface LoopView {
  problem: string | null
  revokedProjects: string[]
  backup?: { host: 'grok' | 'dsh'; projectId: string; edit: boolean } | null
  budget: { limit: number; source: 'round' | 'project' | 'workbench'; used: number; reserved: number }
  attempts: {
    requestId: string
    issue: { kind: 'acceptance' | 'review' | 'regression'; reference: string }
    jobId: string | null
    state: AttemptState
    problem?: string
    explanation: string
    backup?: boolean
    resumedFrom?: string
  }[]
}
const props = defineProps<{ specId: string; goalVersion: string }>()
const { snapshot, sourceState } = useWorkbench()
const loop = shallowRef<LoopView | null>(null)
const problem = ref('')
const endpoint = computed(() => '/api/specs/' + encodeURIComponent(props.specId) + '/quality-loop')
const name = (id: string) => snapshot.value?.projects.find(({ record }) => record.id === id)?.record.name ?? id
const sourceLabels = { round: '本轮', project: '工程', workbench: '工作台默认' }
const stateLabels = { reserved: '派发待核对', dispatched: '已派发', notDispatched: '未派发' }
const kindLabels = { acceptance: '验收修复', review: '定向审查', regression: '回归修复' }
let pending: AbortController | undefined

async function load() {
  if (pending) return
  const own = new AbortController()
  pending = own
  try {
    const value = await apiRequest<LoopView | null>(endpoint.value, { signal: own.signal })
    if (!own.signal.aborted) {
      loop.value = value
      problem.value = ''
    }
  } catch (cause) {
    if (!own.signal.aborted && loop.value) problem.value = errorMessage(cause)
  } finally {
    if (pending === own) pending = undefined
  }
}
watch(() => [props.specId, props.goalVersion], () => {
  pending?.abort()
  pending = undefined
  loop.value = null
  void load()
}, { immediate: true })
watch(() => sourceState.value?.jobsVersion, () => { void load() })
onScopeDispose(() => {
  pending?.abort()
  pending = undefined
})

</script>

<template>
  <section v-if="loop" class="grid gap-2 rounded-md border p-3" aria-label="本地验收接续记录">
    <h3 class="text-sm font-medium">本地验收接续记录</h3>
    <p class="text-sm">自动接续已下线。后续办理请在 DSH 原生会话中发起。</p>
    <p v-if="loop.problem" class="text-sm">{{ loop.problem }}</p>
    <p class="text-sm">
      原额度 {{ sourceLabels[loop.budget.source] }} {{ loop.budget.limit }} 次 · 已用 {{ loop.budget.used }}<template v-if="loop.budget.reserved"> · 待核对 {{ loop.budget.reserved }}</template>
    </p>
    <p v-if="loop.revokedProjects.length" class="text-sm">已撤销写权 {{ loop.revokedProjects.map(name).join('、') }}</p>
    <p v-if="loop.backup" class="text-sm">备用工具 {{ loop.backup.host === 'grok' ? 'Grok Build（已下线）' : 'DeepSeek Harness' }} · {{ name(loop.backup.projectId) }}<template v-if="loop.backup.host === 'dsh'"> · {{ loop.backup.edit ? '可修复' : '只读' }}</template></p>
    <ul v-if="loop.attempts.length" class="grid gap-2 text-sm">
      <li v-for="attempt in loop.attempts" :key="attempt.requestId">
        {{ kindLabels[attempt.issue.kind] }} {{ attempt.issue.reference }} · {{ stateLabels[attempt.state] }}
        <span v-if="attempt.backup"> · 备用工具接手</span>
        <span class="text-muted-foreground"> · {{ attempt.problem || attempt.explanation }}</span>
        <RouterLink v-if="attempt.jobId" :to="'/jobs/' + encodeURIComponent(attempt.jobId)" class="text-link">查看执行记录</RouterLink>
        <span v-if="attempt.resumedFrom" class="text-muted-foreground"> · 接续原作业 {{ attempt.resumedFrom }}</span>
      </li>
    </ul>
    <p v-if="problem" class="text-sm text-destructive" role="alert">{{ problem }}</p>
  </section>
</template>
