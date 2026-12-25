import type { LocationQueryValue, RouteLocationNormalized, RouteLocationRaw } from 'vue-router'

const projectSections = ['/workbench', '/projects', '/specs', '/wiki', '/tasks', '/repositories'] as const
type ProjectSection = typeof projectSections[number]

export function projectSection(route: RouteLocationNormalized): ProjectSection | undefined {
  if (route.meta.conversationWorkspace) return undefined
  if (route.name === 'home-wiki') return '/wiki'
  return projectSections.find(path => route.path === path || route.path.startsWith(path + '/'))
}

export function singleProject(value: LocationQueryValue | LocationQueryValue[] | undefined) {
  const id = Array.isArray(value) && value.length === 1 ? value[0] : value
  return typeof id === 'string' && id ? id : undefined
}

export function projectWiki(projectId: string): RouteLocationRaw {
  return { name: 'project-wiki', params: { projectId } }
}

export function projectDestination(section: ProjectSection, projectId: string): RouteLocationRaw {
  if (section === '/projects') return { path: '/projects/' + encodeURIComponent(projectId) }
  if (section === '/wiki') return projectWiki(projectId)
  return { path: section, query: { project: projectId } }
}

export function associateSpecLocation(projectId: string) {
  return { path: '/projects/' + encodeURIComponent(projectId), query: { associate: '1' } }
}
