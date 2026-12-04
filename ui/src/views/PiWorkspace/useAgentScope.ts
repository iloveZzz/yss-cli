import { computed } from 'vue'
import { useLocalStorage } from '@vueuse/core'
import { useWorkbench } from '@/hooks/useWorkbench'
import { useWorkbenchCatalog } from '@/hooks/useWorkbenchReads'
import { useWorkbenchHomes } from '@/hooks/useWorkbenchHomes'
import { sorted } from '@/lib/collections'

const { catalog } = useWorkbenchCatalog()
const { sourceState, changesError } = useWorkbench()
const scopeReady = computed(() => sourceState.value?.activeGoalSpecIds != null)
const scopeError = computed(() => {
  if (scopeReady.value) return ''
  if (sourceState.value?.verification === 'failed') {
    return sourceState.value.verificationError || '读取 Spec 进度失败。'
  }
  return changesError.value
})
const scopeOptions = computed(() => {
  const activeGoals = new Set(sourceState.value?.activeGoalSpecIds)
  const projects = new Map(catalog.value?.projects.filter((project) => project.active)
    .map((project) => [project.id, project.name]))
  return sorted((catalog.value?.specs ?? [])
    .filter((spec) => spec.active && projects.has(spec.projectId) && activeGoals.has(spec.id)), (left, right) =>
      right.updatedAt.localeCompare(left.updatedAt) || left.title.localeCompare(right.title, 'zh-CN'))
    .map((record) => ({ value: record.id, label: record.title, description: projects.get(record.projectId) }))
})

export function useAgentScope() {
  const lastAgentSpec = useLocalStorage('yss:agent-last-spec', '', { writeDefaults: false })
  const { homeProjectIds } = useWorkbenchHomes()
  const preferredSpecId = computed(() => {
    const ids = homeProjectIds.value
    const allowed = ids ? new Set(catalog.value?.specs.filter(spec => ids.includes(spec.projectId)).map(spec => spec.id)) : undefined
    const options = allowed ? scopeOptions.value.filter(option => allowed.has(option.value)) : scopeOptions.value
    return options.find(option => option.value === lastAgentSpec.value)?.value ?? options[0]?.value
  })
  return { scopeOptions, scopeReady, scopeError, preferredSpecId, lastAgentSpec }
}
