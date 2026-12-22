import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { inside, isProtectedFileName } from '../../../kernel/paths.js'
import { sha256, WorkbenchError } from '../../../protocol.js'
import type { ModelRow } from '../../../store.js'
import type { BotHomeMap, BotHomeMember } from '../../spec-governance/index.js'
import { computeBotFolderScope, type StoredOptions } from './admin/admin-types-and-options.js'

export type SavedSibling = { id: string; name: string }
export function visibleMembers(map: WorkspaceMap) {
  return map.members.filter(member => !map.productLayout || member.choices.some(c => c.active && !c.denied))
}

// A repository name is only a hint for non-mutating calls. Never choose a checkout here.
export function resolveHomeMember(map: WorkspaceMap, project: string | undefined, action: string) {
  const exact = map.members.find(member => member.key === project)
  if (exact) return exact
  const visible = visibleMembers(map)
  const matches = project ? map.members.filter(member => !member.extra && member.repositoryName === project) : []
  const alias = matches.length === 1 && visible.includes(matches[0]) && !matches[0].reason &&
    matches[0].choices.some(choice => !choice.denied && choice.disposition !== 'archived') ? matches[0] : undefined
  if (alias && ['select', 'list', 'read', 'search'].includes(action)) return alias
  const hint = alias ? '请使用成员标识 project=' + alias.key + '。'
    : '请传 project 指定 Home 成员标识。可用成员：' + visible.map(member => member.key).join('、')
  throw new WorkbenchError('INVALID_INPUT', hint, 400)
}

export type ScopeAccess = (projectId: string | undefined, mode: 'read' | 'write') => Promise<void>
export type WorkspaceChoice = BotHomeMember['choices'][number] & {
  identity?: string; denied?: string; viewOnly?: boolean; allowedDirectories?: string[]; source?: 'project' | 'home' | 'manual'
}
export type WorkspaceMember = Omit<BotHomeMember, 'choices'> & {
  choices: WorkspaceChoice[]; extra?: 'manual' | 'project'
}
export type WorkspaceMap = Omit<BotHomeMap, 'members'> & { members: WorkspaceMember[]; localOnly?: boolean }

export function boundHomeRoot(map: WorkspaceMap, projectId: unknown, root: unknown) {
  if (map.localOnly || map.root !== root || typeof projectId !== 'string' || !projectId) return
  const members = map.members.filter(member => !member.extra && !member.reason && member.choices.some(choice =>
    choice.root === root && choice.projectId === projectId && choice.active && !choice.denied &&
    choice.disposition === 'registered'))
  return members.length === 1 ? members[0] : undefined
}

// Only the bound root of this map can make a removed member available without a saved restoration.
export function rootForRemovedMember(map: WorkspaceMap, member: WorkspaceMember, choice: WorkspaceChoice, bound: ModelRow) {
  if (choice.disposition !== 'removed' || choice.source !== 'home' || choice.denied || member.extra || member.reason) return
  return boundHomeRoot(map, bound.projectId, bound.path)
}

function directoryKey(path: string) {
  const st = lstatSync(path, { bigint: true })
  if (!st.isDirectory() || realpathSync(path) !== path) throw new WorkbenchError('UNSAFE_PATH', '目录不可用或包含链接。')
  return [path, String(st.dev), String(st.ino), String(st.birthtimeNs)]
}

// Bind the saved grant to the directory and repository, never to a branch name or a mutable HEAD.
export function folderIdentity(root: string) {
  const dir = directoryKey(root)
  const marker = join(root, '.git')
  const st = lstatSync(marker, { throwIfNoEntry: false })
  if (!st) return sha256(JSON.stringify(dir))
  let git = marker
  if (st.isFile() && st.size < 4096) {
    const path = /^gitdir: (.+)$/.exec(readFileSync(marker, 'utf8').trim())?.[1]
    if (!path) throw new WorkbenchError('UNSAFE_PATH', '无效的工作树。')
    git = resolve(root, path)
  }
  if (!st.isDirectory() && git === marker) throw new WorkbenchError('UNSAFE_PATH', '无效的 Git 标识。')
  const key = directoryKey(git)
  const common = join(git, 'commondir')
  const info = lstatSync(common, { throwIfNoEntry: false })
  if (info && (!info.isFile() || info.size > 4096)) throw new WorkbenchError('UNSAFE_PATH', '无效的 Git 目录。')
  const base = info ? resolve(git, readFileSync(common, 'utf8').trim()) : git
  const commonKey = directoryKey(base)
  if (info && !inside(base, git)) throw new WorkbenchError('UNSAFE_PATH', '工作树身份不匹配。')
  const config = join(base, 'config')
  const cfg = lstatSync(config)
  if (!cfg.isFile() || cfg.size > 1024 * 1024) throw new WorkbenchError('UNSAFE_PATH', '无效的 Git 配置。')
  return sha256(JSON.stringify([dir, key, commonKey, sha256(readFileSync(config))]))
}

export function siblingAt(anchor: string, name: string) {
  if (!name || name.startsWith('.') || name === 'node_modules' || /[\\/:\p{Cc}]/u.test(name) ||
      isProtectedFileName(name) || name === basename(anchor) || dirname(anchor) === anchor)
    throw new WorkbenchError('UNSAFE_PATH', '请选择工程的普通同级目录。')
  const root = join(dirname(anchor), name)
  const identity = folderIdentity(root)
  return { root, identity, id: sha256(JSON.stringify([directoryKey(anchor), identity])), name }
}

export function siblingCandidates(anchor: string) {
  let entries
  try { entries = readdirSync(dirname(anchor), { withFileTypes: true }) } catch { return [] }
  return entries.flatMap(entry => {
    if (!entry.isDirectory()) return []
    try { return [siblingAt(anchor, entry.name)] } catch { return [] }
  }).sort((a, b) => a.name.localeCompare(b.name))
}

export function checkSiblingSelection(anchor: string, ids: string[], verified: SavedSibling[] = []) {
  if (ids.length !== new Set(ids).size || ids.length !== verified.length ||
      ids.some(id => !verified.some(item => item.id === id && siblingAt(anchor, item.name).id === id)))
    throw new WorkbenchError('CONCURRENT_CHANGE', '同级文件夹已变化或不可用，请重新选择。', 409)
  return verified.map(({ id, name }) => ({ id, name }))
}

export function projectChoice(root: string, projects: ModelRow[]): WorkspaceChoice {
  const p = projects.find(p => p.rootPath === root)
  return { root, projectId: p ? String(p.id) : undefined, disposition: String(p?.disposition ?? 'registered'),
    active: p?.active === true, updatedAt: typeof p?.updatedAt === 'string' ? p.updatedAt : undefined }
}

export function mountedRoots(maps: WorkspaceMap[]) {
  return new Set(maps.flatMap(map => map.members.flatMap(member => member.choices.map(c => c.root))))
}

// Never allow a manual parent or subdirectory to shadow another target's independent rules.
export function overlapsProtectedRoot(root: string, data: string, projects: ModelRow[], mounted: Set<string>) {
  const overlaps = (other: string) => inside(root, other) || inside(other, root)
  return overlaps(data) || projects.some(project => typeof project.rootPath === 'string' &&
    project.rootPath !== root && overlaps(project.rootPath)) || [...mounted].some(overlaps)
}

export function localProjectMap(anchor: string, projects: ModelRow[]): WorkspaceMap {
  return { id: sha256(anchor).slice(0, 32), name: basename(anchor), root: anchor, localOnly: true,
    sourcePath: '', members: [{ key: 'project', description: basename(anchor), extra: 'project', readOnly: false,
      fingerprint: folderIdentity(anchor), choices: [projectChoice(anchor, projects)] }] }
}

export function attachSiblings(maps: WorkspaceMap[], anchor: string, saved: SavedSibling[], projects: ModelRow[], data: string) {
  const existing = mountedRoots(maps)
  const additions: WorkspaceMember[] = []
  for (const item of saved) {
    const member: WorkspaceMember = { key: 'dir-' + item.id.slice(0, 16), description: item.name,
      fingerprint: item.id, readOnly: false, extra: 'manual', choices: [] }
    try {
      const current = siblingAt(anchor, item.name)
      if (current.id !== item.id) throw new Error()
      if (existing.has(current.root)) continue
      if (overlapsProtectedRoot(current.root, data, projects, existing)) throw new Error()
      member.choices.push(projectChoice(current.root, projects))
    } catch { member.reason = '目录已失效，请重新添加。' }
    additions.push(member)
  }
  if (!maps.length && additions.length) {
    maps.push(localProjectMap(anchor, projects))
  }
  for (const map of maps) {
    for (const item of additions) {
      if (map.members.some(member => member.key === item.key)) throw new WorkbenchError('CONFLICT', '关联工程标识冲突。', 409)
      map.members.push(structuredClone(item))
    }
  }
}

export async function resolveChoice(choice: WorkspaceChoice, source: WorkspaceChoice['source'],
  options: StoredOptions, access: ScopeAccess) {
  choice.source = source
  const scope = computeBotFolderScope(options, choice.projectId ?? '', choice.root)
  try {
    await access(choice.projectId, 'read')
    choice.identity = folderIdentity(choice.root)
    if (scope.mode === 'selected') choice.allowedDirectories = Object.keys(scope.directories)
    if (scope.reason || scope.mode === 'blocked') choice.denied = scope.reason ?? '禁止访问'
    if (choice.disposition === 'archived') choice.denied = '已归档'
    if (source === 'manual' && choice.disposition === 'removed') choice.denied = '已移除'
    try { await access(choice.projectId, 'write') } catch { choice.viewOnly = true }
  } catch { choice.denied = '目录已失效或无权访问' }
  return scope
}
