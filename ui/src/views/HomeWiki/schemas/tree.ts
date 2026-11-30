import type { WikiPage } from '@/services/workbench-wiki'

export type WikiTreeNode =
  | { kind: 'folder'; name: string; path: string; children: WikiTreeNode[] }
  | { kind: 'page'; page: WikiPage }

export function wikiTree(pages: WikiPage[], directory: string, index?: string) {
  const root: WikiTreeNode[] = []
  const prefix = directory === '.' ? '' : directory + '/'
  for (const page of pages) {
    if (page.address.path === index) continue
    const relative = page.address.path.slice(prefix.length)
    const parts = relative.split('/').slice(0, -1)
    let branch = root
    let path = prefix
    for (const name of parts) {
      path += name + '/'
      let folder = branch.find((node): node is Extract<WikiTreeNode, { kind: 'folder' }> =>
        node.kind === 'folder' && node.path === path)
      if (!folder) {
        folder = { kind: 'folder', name, path, children: [] }
        branch.push(folder)
      }
      branch = folder.children
    }
    branch.push({ kind: 'page', page })
  }
  return root
}
