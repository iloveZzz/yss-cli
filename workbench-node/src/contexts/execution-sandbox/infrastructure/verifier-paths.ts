import { realpathSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'

export function canonicalExistingPath(raw: string): string {
  try {
    return realpathSync(raw)
  } catch {
    return resolve(raw)
  }
}

// Canonical inputs only. A sibling tree, a symlink escape or the data root
// itself cannot qualify for the Application Support sandbox exception.
export function isManagedTrial(directory: string, tree: string, project: string): boolean {
  const root = join(realpathSync(directory), 'delegation-worktrees')
  return /^[a-f0-9]{32}$/.test(relative(root, tree)) && (project === tree || project.startsWith(tree + '/'))
}
