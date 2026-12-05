<script setup lang="ts">
import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import SingleSelect from '@/components/SingleSelect.vue'
import { useWorkbench } from '@/hooks/useWorkbench'
import { apiRequest, errorMessage } from '@/services/workbench'

type AttemptState = 'reserved' | 'dispatched' | 'notDispatched'
interface LoopView {
  sourceJobId: string
  roundId: string
  paused: boolean
  waiting: boolean
  problem: string | null
  projects: string[]
  revokedProjects: string[]
  pendingAuthorization: string[]
  backup?: { host: 'grok' | 'dsh'; projectId: string; edit: boolean } | null
  budget: { limit: number; source: 'round' | 'project' | 'workbench'; used: number; reserved: number; available: number }
  attempts: {
    requestId: string
    issue: { kind: 'acceptance' | 'review' | 'regression'; reference: string }
    reportId: string
    jobId: string | null
    state: AttemptState
    problem?: string
    explanation: string
    backup?: boolean
    resumedFrom?: string
  }[]
}
type Operation = { kind: 'pause' | 'resume' }
  | { kind: 'revoke'; projectId: string }
  | { kind: 'authorizeAcceptance'; references: string[] }
  | { kind: 'setRoundLimit' | 'setProjectLimit'; limit: number | null }

const props = defineProps<{ specId: string; goalVersion: string; writable: boolean }>()
const { snapshot, sourceState } = useWorkbench()
const loop = shallowRef<LoopView | null>(null)
const busy = ref(false)
const problem = ref('')
const budgetValue = ref('')
const budgetScope = ref('setRoundLimit')
const revokeProject = ref('')
const acceptanceReference = ref('')
const endpoint = computed(() => '/api/specs/' + encodeURIComponent(props.specId) + '/quality-loop')
const name = (id: string) => snapshot.value?.projects.find(({ record }) => record.id === id)?.record.name ?? id
const sourceLabels = { round: '本轮', project: '工程', workbench: '工作台默认' }
const stateLabels = { reserved: '派发待核对', dispatched: '已派发', notDispatched: '未派发' }
const kindLabels = { acceptance: '验收修复', review: '定向审查', regression: '回归修复' }
let pending: AbortController | undefined
let timer: ReturnType<typeof setTimeout> | undefined

async function load() {
  if (pending || busy.value) return
  const own = new AbortController()
  pending = own
  try {
    const value = await apiRequest<LoopView | null>(endpoint.value, { signal: own.signal })
    if (!own.signal.aborted) loop.value = value
  } catch (cause) {
    if (!own.signal.aborted && loop.value) problem.value = errorMessage(cause)
  } finally {
    if (pending === own) {
      pending = undefined
      clearTimeout(timer)
      if (loop.value) timer = setTimeout(load, 2400)
    }
  }
}
watch(() => [props.specId, props.goalVersion], () => {
  pending?.abort()
  pending = undefined
  clearTimeout(timer)
  loop.value = null
  void load()
}, { immediate: true })
watch(() => sourceState.value?.jobsVersion, () => { void load() })
onScopeDispose(() => {
  clearTimeout(timer)
  pending?.abort()
  pending = undefined
})

async function update(operation: Operation) {
  if (!props.writable || busy.value) return
  pending?.abort()
  pending = undefined
  clearTimeout(timer)
  busy.value = true
  problem.value = ''
  const url = endpoint.value
  const goalVersion = props.goalVersion
  try {
    const value = await apiRequest<LoopView>(url, { body: { goalVersion, operation } })
    if (url === endpoint.value && goalVersion === props.goalVersion) loop.value = value
  } catch (cause) {
    problem.value = errorMessage(cause)
  } finally {
    busy.value = false
    void load()
  }
}

function editBudget() {
  const value = budgetValue.value.trim()
  const limit = value ? Number(value) : null
  if (limit !== null && (!Number.isSafeInteger(limit) || limit < 0)) {
    problem.value = '请填写非负整数。'
    return
  }
  void update({ kind: budgetScope.value === 'setProjectLimit' ? 'setProjectLimit' : 'setRoundLimit', limit })
}

function authorizeAcceptance() {
  const reference = acceptanceReference.value
  if (loop.value?.pendingAuthorization.includes(reference)) {
    void update({ kind: 'authorizeAcceptance', references: [reference] })
  }
}
</script>

<template>
  <section v-if="loop" class="grid gap-2 rounded-md border p-3" aria-label="本地验收自动接续">
    <h3 class="text-sm font-medium">本地验收自动接续</h3>
    <p class="text-sm" role="status">
      {{ loop.paused ? '已暂停' : loop.waiting ? '正在执行或等待派发回执' : loop.problem || '等待可修复的验收失败' }}
    </p>
    <p class="text-sm">
      {{ sourceLabels[loop.budget.source] }} {{ loop.budget.limit }} 次 · 已用 {{ loop.budget.used }} · 暂留 {{ loop.budget.reserved }} · 可派发 {{ loop.budget.available }}
    </p>
    <p v-if="loop.revokedProjects.length" class="text-sm">已撤销写权 {{ loop.revokedProjects.map(name).join('、') }}</p>
    <p v-if="loop.pendingAuthorization.length" class="text-sm">验收项待授权 {{ loop.pendingAuthorization.join('、') }}</p>
    <p v-if="loop.backup" class="text-sm">备用工具 {{ loop.backup.host === 'grok' ? 'Grok Build（已下线）' : 'DeepSeek Harness' }} · {{ name(loop.backup.projectId) }}<template v-if="loop.backup.host === 'dsh'"> · {{ loop.backup.edit ? '可修复' : '只读' }}</template></p>
    <ul v-if="loop.attempts.length" class="grid gap-2 text-sm">
      <li v-for="attempt in loop.attempts" :key="attempt.requestId">
        {{ kindLabels[attempt.issue.kind] }} {{ attempt.issue.reference }} · {{ stateLabels[attempt.state] }}
        <span v-if="attempt.backup"> · 备用工具接手</span>
        <span class="text-muted-foreground"> · {{ attempt.problem || attempt.explanation }}</span>
        <span v-if="attempt.jobId" class="text-muted-foreground"> · 作业 {{ attempt.jobId }}</span>
        <span v-if="attempt.resumedFrom" class="text-muted-foreground"> · 接续原作业 {{ attempt.resumedFrom }}</span>
      </li>
    </ul>
    <div v-if="writable" class="flex flex-wrap items-center gap-2">
      <Button type="button" size="sm" variant="outline" :disabled="busy || loop.paused" @click="update({ kind: 'pause' })">暂停自动接续</Button>
      <Button type="button" size="sm" variant="outline" :disabled="busy || (!loop.paused && !loop.problem)" @click="update({ kind: 'resume' })">恢复本轮接续</Button>
    </div>
    <details v-if="writable" class="text-sm">
      <summary>调整本轮授权与额度</summary>
      <form class="mt-2 flex flex-wrap items-end gap-2" @submit.prevent="editBudget">
        <label class="grid gap-1">额度来源
          <SingleSelect v-model="budgetScope" :options="[
            { value: 'setRoundLimit', label: '本轮' },
            { value: 'setProjectLimit', label: '工程' }
          ]" />
        </label>
        <label class="grid gap-1">可自动派发次数
          <Input v-model="budgetValue" inputmode="numeric" placeholder="留空沿用上级额度" />
        </label>
        <Button type="submit" size="sm" variant="outline" :disabled="busy">保存额度</Button>
      </form>
      <form v-if="loop.projects.some(id => !loop?.revokedProjects.includes(id))" class="mt-2 flex flex-wrap items-end gap-2"
        @submit.prevent="update({ kind: 'revoke', projectId: revokeProject })">
        <label class="grid gap-1">停止自动写入的工程
          <SingleSelect v-model="revokeProject" :options="loop.projects.filter(id => !loop?.revokedProjects.includes(id)).map(id => ({ value: id, label: name(id) }))" />
        </label>
        <Button type="submit" size="sm" variant="outline" :disabled="busy || !revokeProject">撤销该工程写权</Button>
      </form>
      <form v-if="loop.pendingAuthorization.length && loop.projects.some(id => !loop?.revokedProjects.includes(id))"
        class="mt-2 flex flex-wrap items-end gap-2" @submit.prevent="authorizeAcceptance">
        <label class="grid gap-1">待授权的验收项
          <SingleSelect v-model="acceptanceReference" :options="loop.pendingAuthorization.map(reference => ({ value: reference, label: reference }))" />
        </label>
        <Button type="submit" size="sm" variant="outline" :disabled="busy || !loop.pendingAuthorization.includes(acceptanceReference)">
          授权该项在原工程范围自动续修
        </Button>
      </form>
    </details>
    <p v-if="problem" class="text-sm text-destructive" role="alert">{{ problem }}</p>
  </section>
</template>
