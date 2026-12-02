import type { WikiAddress, WikiCatalog, WikiPage } from '@/services/workbench-wiki'
import { documentHeadings } from '@/views/SpecDetail/schemas/markdown'

export type WikiBranch = {
  kind: 'folder' | 'topic'
  name: string
  path: string
  anchor?: string
  children: WikiTreeNode[]
}
export type WikiTreeNode =
  | WikiBranch
  | { kind: 'page'; page: WikiPage }

export function addressKey(address: WikiAddress) {
  return JSON.stringify([address.repo, address.path.normalize('NFC')])
}

export function branchPages(branch: WikiTreeNode): WikiPage[] {
  return branch.kind === 'page' ? [branch.page] : branch.children.flatMap(branchPages)
}

export function branchTrail(nodes: WikiTreeNode[], address: WikiAddress): WikiBranch[] | undefined {
  for (const node of nodes) {
    if (node.kind === 'page') {
      if (addressKey(node.page.address) === addressKey(address)) return []
    } else {
      const trail = branchTrail(node.children, address)
      if (trail) return [node, ...trail]
    }
  }
}

export function wikiTree({ pages, directory, index }: WikiCatalog) {
  const root: WikiTreeNode[] = []
  const prefix = directory === '.' ? '' : directory + '/'
  const indexKey = index && addressKey(index)
  for (const page of pages) {
    if (addressKey(page.address) === indexKey) continue
    const relative = page.address.path.slice(prefix.length)
    const parts = relative.split('/').slice(0, -1)
    let branch = root
    let path = prefix
    for (const name of parts) {
      path += name + '/'
      let folder = branch.find((node): node is WikiBranch =>
        node.kind === 'folder' && node.path === path)
      if (!folder) {
        folder = { kind: 'folder', name, path, children: [] }
        branch.push(folder)
      }
      branch = folder.children
    }
    branch.push({ kind: 'page', page })
  }
  const home = pages.find(page => addressKey(page.address) === indexKey)
  if (!home) return root

  // Assign root pages or physical subtrees to their first explicit home navigation entry.
  const branches = new Map(root.flatMap(branch => branchPages(branch).map(page => [addressKey(page.address), branch] as const)))
  const assigned = new Set<WikiTreeNode>()
  const topics = new Map<number | null, WikiBranch>()
  const outline = documentHeadings(home.text)
  for (const link of home.links) {
    if (!link.navigation || !link.target) continue
    const branch = branches.get(addressKey(link.target))
    if (!branch || assigned.has(branch)) continue
    let topic = topics.get(link.chapter)
    if (!topic) {
      const heading = link.chapter === null ? undefined : outline[link.chapter]
      topic = { kind: 'topic', name: heading?.title || '首页索引',
        path: 'topic:' + link.chapter, anchor: heading?.id, children: [] }
      topics.set(link.chapter, topic)
    }
    topic.children.push(branch)
    assigned.add(branch)
  }
  return [...topics.values(), ...root.filter(branch => !assigned.has(branch))]
}
