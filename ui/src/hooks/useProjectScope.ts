import { computed } from 'vue'
import { useRoute } from 'vue-router'
import { useWorkbenchCatalog } from '@/hooks/useWorkbenchReads'
import { singleProject } from '@/router/project-navigation'

export function useProjectScope() {
  const route = useRoute()
  const { catalog } = useWorkbenchCatalog()
  const projectId = computed(() => singleProject(route.query.project))
  const projectName = computed(() => catalog.value?.projects.find(({ id }) => id === projectId.value)?.name)
  return { projectId, projectName }
}
