<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useRealtimeTopic } from '@/hooks/useRealtimeTopic'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import SingleSelect, { type SingleSelectOption } from '@/components/SingleSelect.vue'
import { dateLabel, errorMessage } from '@/services/workbench'
import { teamConfig, teamList, teamProjects, teamStageName, teamStatus, type RoundSummary, type TeamProject, type TeamSpec } from '@/services/workbench-team'

const configured = ref(false)
const expanded = ref(false)
const busy = ref(false)
const q = ref('')
const project = ref('')
const filters = ref({ q: '', project: '' })
const projects = ref<TeamProject[]>([])
const projectOptions = computed<SingleSelectOption[]>(() => [
  { value: '', label: '全部获准项目' },
  ...projects.value.map(entry => ({ value: entry.id, label: entry.title })),
])
const items = ref<(TeamSpec & { round: RoundSummary | null })[]>([])
const count = ref(0)
const readAt = ref('')
const freshness = ref('')
const error = ref('')
let controller: AbortController | undefined

async function read(restart = false) {
  if (!expanded.value || (busy.value && !restart)) return
  controller?.abort()
  const current = new AbortController()
  controller = current
  busy.value = true
  try {
    const access = await teamProjects(current.signal)
    if (current.signal.aborted) return
    projects.value = access.value.items
    if (filters.value.project && !projects.value.some(row => row.id === filters.value.project)) {
      error.value = '当前账号已无权查看所选团队项目。'
      items.value = []
      count.value = 0
      readAt.value = ''
      project.value = ''
      filters.value = { q: '', project: '' }
      return
    }
    const result = await teamList(filters.value.q, filters.value.project || undefined, current.signal)
    if (current.signal.aborted) return
    items.value = result.value.items
    count.value = result.value.total
    readAt.value = result.readAt
    freshness.value = result.freshness
    error.value = ''
  } catch (cause) {
    if (current.signal.aborted) return
    items.value = []
    count.value = 0
    readAt.value = ''
    projects.value = []
    error.value = errorMessage(cause)
  } finally {
    if (!current.signal.aborted) busy.value = false
  }
}
function search() {
  filters.value = { q: q.value, project: project.value }
  void read(true)
}
function toggle() {
  expanded.value = !expanded.value
  if (expanded.value) void read(true)
}
onMounted(async () => {
  configured.value = (await teamConfig().catch(() => ({ configured: false }))).configured
})
useRealtimeTopic(() => (configured.value ? 'team' : null), () => {
  if (!document.hidden) void read()
})
onUnmounted(() => { controller?.abort() })
</script>

<template>
  <section v-if="configured" class="team-section space-y-3 rounded-lg border p-4" aria-label="团队规格">
    <Button size="sm" variant="outline" :aria-expanded="expanded" @click="toggle">团队规格 {{ expanded ? '收起' : '查看' }}</Button>
    <template v-if="expanded">
      <form class="flex flex-wrap items-end gap-2" @submit.prevent="search">
        <div class="grid gap-1">
          <span class="text-xs text-muted-foreground">团队项目</span>
          <SingleSelect
            v-model="project"
            :options="projectOptions"
            size="sm"
            aria-label="团队项目"
            class="min-w-[160px]"
          />
        </div>
        <label class="grid gap-1">搜索团队规格 <input v-model="q" type="search" maxlength="300" class="team-control" /></label>
        <Button type="submit" size="sm">搜索</Button>
      </form>
      <p v-if="error" role="alert" class="text-sm text-destructive">{{ error }}</p>
      <p v-else-if="readAt" class="text-sm text-muted-foreground">
        {{ count }} 份团队规格 · {{ freshness === 'cached' ? '离线缓存，待刷新' : '已读取' }} {{ dateLabel(readAt) }}
      </p>
      <p v-else-if="busy" role="status" class="text-sm text-muted-foreground">正在读取可见团队规格</p>
      <ul v-if="items.length" class="divide-y">
        <li v-for="item in items" :key="item.id" class="grid gap-1 py-2">
          <div class="flex flex-wrap items-center gap-2">
            <RouterLink class="underline" :to="'/specs/team/' + encodeURIComponent(item.id)">{{ item.title }}</RouterLink>
            <Badge v-if="item.round" variant="outline">{{ freshness === 'cached' ? '离线 · 待核实' : item.round.status === 'todo' ? '进行中' : teamStatus[item.round.status] ?? '待核实' }} · 修订 {{ item.round.revision }}</Badge>
          </div>
          <span class="text-sm text-muted-foreground">{{ projects.find(row => row.id === item.projectId)?.title }}
            <template v-if="item.round">
              <template v-if="item.round.acceptance.total"> · 必验 {{ item.round.acceptance.passed }}/{{ item.round.acceptance.total }}</template>
              <template v-else> · 验收条件待核实</template>
              · {{ item.round.stages.map(row => teamStageName(row.stage) + ' ' + row.completed + '/' + row.total).join(' · ') }}
            </template>
          </span>
        </li>
      </ul>
    </template>
  </section>
</template>

