import envelope from '@/assets/project-icons/envelope.png?inline'
import folder from '@/assets/project-icons/folder.png?inline'
import cloud from '@/assets/project-icons/cloud.png?inline'
import diamond from '@/assets/project-icons/diamond.png?inline'
import bean from '@/assets/project-icons/bean.png?inline'
import peak from '@/assets/project-icons/peak.png?inline'
import moon from '@/assets/project-icons/moon.png?inline'
import arch from '@/assets/project-icons/arch.png?inline'
import { sorted } from '@/lib/collections'
import type { ProjectRecord } from '@/services/workbench-model'

// The loopback workbench's image policy permits data URLs for local artwork.
const icons = [
  { src: envelope, tone: '#e7a562' },
  { src: folder, tone: '#7d9be0' },
  { src: cloud, tone: '#83bda1' },
  { src: diamond, tone: '#b48bcb' },
  { src: bean, tone: '#de8fa4' },
  { src: peak, tone: '#e6b964' },
  { src: moon, tone: '#6bb7b7' },
  { src: arch, tone: '#e68882' },
]

export type ProjectIcon = typeof icons[number]

function preferredIndex(id: string) {
  let hash = 0
  for (const character of id) hash = Math.imul(31, hash) + character.charCodeAt(0)
  return (hash >>> 0) % icons.length
}

export function projectAppearance(projects: readonly ProjectRecord[]) {
  const recentProjects = sorted(projects.filter((project) => project.active), (a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, 6)
  const compareIds = (a: string, b: string) => a.localeCompare(b)
  // Keep the recent shortcuts distinct and assign from the full catalog so filtering never changes an icon.
  const orderedIds = new Set([
    ...sorted(recentProjects.map(({ id }) => id), compareIds),
    ...sorted(projects.map(({ id }) => id), compareIds),
  ])
  const assigned = new Map<string, ProjectIcon>()
  const unused = new Set(icons.keys())
  for (const id of orderedIds) {
    const next = unused.values().next()
    if (next.done) break
    const preferred = preferredIndex(id)
    const index = unused.has(preferred) ? preferred : next.value
    unused.delete(index)
    assigned.set(id, icons[index])
  }
  return {
    recentProjects,
    iconFor: (id: string) => assigned.get(id) ?? icons[preferredIndex(id)],
  }
}
