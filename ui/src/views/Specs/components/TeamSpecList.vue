<script setup lang="ts">
import { computed, onMounted, onScopeDispose, shallowRef, watch } from 'vue'
import { useEventListener } from '@vueuse/core'
import { useRealtimeTopic } from '@/hooks/useRealtimeTopic'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import SingleSelect from '@/components/SingleSelect.vue'
import { currentSessionToken, dateLabel, expired } from '@/services/workbench'
import { teamConfig, teamList, teamProjects, type TeamProject, type TeamSpec } from '@/services/workbench-team'

const configured = shallowRef(false)
const expanded = shallowRef(false)
const busy = shallowRef(false)
const q = shallowRef('')
const project = shallowRef('')
const projects = shallowRef<TeamProject[]>([])
const projectOptions = computed(() => [
  { value: '', label: '全部获准项目' },
  ...projects.value.map(entry => ({ value: entry.id, label: entry.title })),
])
const result = shallowRef<{ items: TeamSpec[]; total: number; readAt: string }>()
const error = shallowRef('')
let controller: AbortController | undefined
let account: string | undefined

function clear(reset = false) {
  controller?.abort()
  controller = undefined
  projects.value = []
  result.value = undefined
  busy.value = false
  error.value = ''
  if (reset) {
    project.value = ''
    q.value = ''
    account = undefined
  }
}
async function read() {
  clear()
  if (!expanded.value || expired.value || document.hidden) return
  const current = new AbortController()
  const token = currentSessionToken()
  const stale = () => current.signal.aborted || expired.value || token !== currentSessionToken()
  controller = current
  busy.value = true
  try {
    const access = await teamProjects(current.signal)
    if (stale()) return
    const id = access.accountId ?? access.value.accountId
    if (access.freshness !== 'online' || !id || (access.value.accountId && access.value.accountId !== id)) throw new Error()
    if (account && account !== id) {
      q.value = ''
      project.value = ''
    }
    account = id
    projects.value = access.value.items
    if (project.value && !projects.value.some(row => row.id === project.value)) {
      project.value = ''
      error.value = '当前范围不可用，请重新选择团队项目。'
      return
    }
    const page = await teamList(q.value, project.value || undefined, current.signal)
    if (stale()) return
    if (page.freshness !== 'online' || page.accountId !== id) throw new Error()
    result.value = { ...page.value, readAt: page.readAt }
  } catch {
    if (stale()) return
    clear(true)
    error.value = '无法读取团队规格，请检查连接和当前账号后重试。'
  } finally {
    if (controller === current) busy.value = false
  }
}
function toggle() {
  expanded.value = !expanded.value
  void read()
}
const configRequest = new AbortController()
onMounted(async () => {
  configured.value = (await teamConfig(configRequest.signal).catch(() => ({ configured: false }))).configured
})
useRealtimeTopic(() => configured.value ? 'team' : null, () => { void read() }, { includeResync: true })
useEventListener(window, 'offline', () => {
  clear(true)
  if (expanded.value) error.value = '当前离线，恢复连接后可重新读取团队规格。'
})
useEventListener(window, 'online', () => { void read() })
useEventListener(document, 'visibilitychange', () => { void read() })
watch(expired, () => clear(true), { flush: 'sync' })
onScopeDispose(() => { configRequest.abort(); clear(true) })
</script>

<template>
  <section v-if="configured" class="team-section mb-2 space-y-3" :class="{ 'panel p-3': expanded }" aria-label="团队规格">
    <Button size="sm" variant="outline" :aria-expanded="expanded" @click="toggle">{{ expanded ? '收起团队规格' : '查看团队规格' }}</Button>
    <template v-if="expanded">
      <form class="flex flex-wrap items-end gap-2" @submit.prevent="read">
        <label class="grid gap-1">团队项目
          <SingleSelect v-model="project" :options="projectOptions" :disabled="busy" size="sm" aria-label="团队项目" class="min-w-40" />
        </label>
        <label class="grid gap-1">搜索团队规格 <Input v-model="q" type="search" maxlength="300" :disabled="busy" /></label>
        <Button type="submit" size="sm" :disabled="busy">{{ error ? '重试' : '搜索' }}</Button>
      </form>
      <p v-if="error" role="alert" class="text-sm text-destructive">{{ error }}</p>
      <p v-else-if="busy" role="status" class="text-sm text-muted-foreground">正在读取可见团队规格</p>
      <template v-else-if="result">
        <p role="status" class="text-sm text-muted-foreground">{{ result.total }} 份团队规格 · 读取于 {{ dateLabel(result.readAt) }}</p>
        <ul class="divide-y">
          <li v-for="item in result.items" :key="item.id" class="grid gap-1 py-2">
            <RouterLink class="text-link" :to="{ path: '/specs/team/' + encodeURIComponent(item.id), query: { return: $route.fullPath } }">{{ item.title }}</RouterLink>
            <span class="text-sm text-muted-foreground">{{ projects.find(row => row.id === item.projectId)?.title }}</span>
          </li>
        </ul>
      </template>
    </template>
  </section>
</template>
<style scoped>
.team-section { flex: none; max-height: 45vh; overflow: auto; }
</style>
