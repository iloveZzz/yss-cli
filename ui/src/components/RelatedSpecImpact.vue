<script setup lang="ts">
import { computed, onScopeDispose, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { apiRequest, errorMessage, stages, type Stage } from '@/services/workbench'

interface Item {
  specId: string
  title: string
  projectId: string
  projectName: string
  stage: Stage
  role: string | null
  reportId: string | null
  materialPath: string | null
  inputPaths: string[]
  changedPaths: string[]
  acceptanceRefs: string[]
  attention: 'needsSync' | 'needsReview' | 'unverified' | 'sharedUpdated' | null
  origin: 'existing' | 'new' | 'unknown'
  reason: string
  nextAction: string
}

const props = defineProps<{ specId: string; runId?: string; jobId?: string }>()
const route = useRoute()
const url = computed(() => props.runId
  ? `/api/agent/${encodeURIComponent(props.runId)}/impact${props.jobId ? '?' + new URLSearchParams({ jobId: props.jobId }) : ''}`
  : `/api/specs/${encodeURIComponent(props.specId)}/impact`)
interface Impact {
  changesKnown: boolean
  baselineCompared: boolean
  items: Item[]
}

const result = ref<Impact>()
const loading = ref(false)
const failure = ref('')
let controller: AbortController | undefined

const labels = { needsSync: '证据待更新', unverified: '未核实', needsReview: '需复核', sharedUpdated: '共用材料有新版' }
const originLabels = { existing: '已有提醒', new: '本轮新增提醒', unknown: '归属待核实' }
const groups = computed(() => {
  const groups = new Map<string, { path: string; project: string; items: Item[] }>()
  for (const item of result.value?.items ?? []) {
    const path = item.materialPath ?? item.changedPaths[0] ?? item.inputPaths[0] ?? '输入范围待核实'
    const key = JSON.stringify([item.projectId, path])
    const group = groups.get(key) ?? { path, project: item.projectName, items: [] }
    group.items.push(item)
    groups.set(key, group)
  }
  return groups
})

async function load() {
  controller?.abort()
  const request = new AbortController()
  controller = request
  loading.value = true
  failure.value = ''
  try {
    const data = await apiRequest<Impact>(url.value, { signal: request.signal })
    if (!request.signal.aborted) result.value = data
  } catch (error) {
    if (!request.signal.aborted) failure.value = errorMessage(error)
  } finally {
    if (!request.signal.aborted) loading.value = false
  }
}

function toggle(event: Event) {
  const details = event.currentTarget as HTMLDetailsElement
  if (details.open && !result.value && !loading.value) void load()
}
function link(item: Item) {
  const query: Record<string, string> = { return: route.fullPath }
  if (item.materialPath) {
    Object.assign(query, { tab: 'content', category: 'ready', focus: 'materials' })
  } else {
    Object.assign(query, { tab: 'lifecycle', stage: item.stage, focus: 'diagnostic' })
    if (item.reportId) query.evidence = [item.stage, item.projectId, item.role, item.reportId].join(':')
  }
  return { path: `/specs/${item.specId}`, query }
}

watch(url, () => {
  controller?.abort()
  loading.value = false
  result.value = undefined
  failure.value = ''
})
onScopeDispose(() => controller?.abort())
</script>

<template>
  <details :key="url" class="related-impact" @toggle="toggle">
    <summary>关联 Spec 核查</summary>
    <p v-if="loading" role="status">正在核对关联材料与证据</p>
    <p v-else-if="failure" role="alert">
      {{ failure }}
      <button type="button" class="text-link" @click="load">重新核对</button>
    </p>
    <template v-else-if="result">
      <p v-if="!result.changesKnown" class="muted">当前关联工程的提醒</p>
      <p v-if="result.items.length && !result.baselineCompared" class="muted">提醒归属待核实</p>
      <p v-if="!result.items.length">当前未找到需要核查的关联项。</p>
      <ul v-else class="impact-groups">
        <li v-for="[key, group] in groups" :key="key">
          <p class="impact-path">{{ group.project }} · {{ group.path }}</p>
          <ul class="impact-items">
            <li v-for="(item, index) in group.items" :key="index">
              <RouterLink class="text-link" :to="link(item)">{{ item.title }} · {{ stages[item.stage] }}</RouterLink>
              <span> · {{ item.attention ? labels[item.attention] : '影响待核实' }}</span>
              <span v-if="item.attention && item.origin !== 'unknown'"> · {{ originLabels[item.origin] }}</span>
              <p>{{ item.reason }}</p>
              <p v-if="item.reportId" class="muted">报告 {{ item.reportId }}</p>
              <p v-if="item.acceptanceRefs.length" class="muted">范围 {{ item.acceptanceRefs.join('、') }}</p>
              <p v-if="item.changedPaths.length && (item.changedPaths.length > 1 || item.changedPaths[0] !== group.path)" class="impact-path">{{ item.changedPaths.join('、') }}</p>
              <p v-if="item.nextAction">下一步 {{ item.nextAction }}</p>
            </li>
          </ul>
        </li>
      </ul>
    </template>
  </details>
</template>

<style scoped>
.related-impact {
  margin-block: 0.5rem;
  min-width: 0;
  overflow-wrap: anywhere;
}
.related-impact summary {
  width: fit-content;
  cursor: pointer;
  font-weight: 600;
}
.impact-groups, .impact-items {
  margin-block: 0.375rem 0;
  padding-inline-start: 1rem;
}
.impact-items li + li {
  margin-top: 0.5rem;
}
.impact-path {
  font-weight: 600;
}
</style>
