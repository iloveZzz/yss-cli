import { realpathSync } from 'node:fs'
import { isAbsolute, relative, resolve } from 'node:path'
import { WorkbenchError } from '../protocol.js'

export * from './app-paths.js'

/** Resolve a canonical realpath, converting missing/unreadable paths into a 503 NOT_READY error. */
export function realpathChecked(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    throw new WorkbenchError('NOT_READY', `无法解析路径：${path}`, 503)
  }
}

/** Match protected configuration/credential filenames blocked from agent file tools. */
export function isProtectedFileName(part: string): boolean {
  const lower = part.toLowerCase()
  return (
    lower === '.git' ||
    lower === '.gitmodules' ||
    lower === '.yss' ||
    lower === '.grok' ||
    lower === '.claude' ||
    lower === '.cursor' ||
    lower === '.mcp.json' ||
    lower === '.env' ||
    lower.startsWith('.env.') ||
    lower.endsWith('.pem') ||
    lower.endsWith('.key') ||
    lower.endsWith('.p12') ||
    lower.endsWith('.pfx')
  )
}

/** Normalize and verify a workspace relative path against protected names and traversal. */
export function normalizeRelativePath(raw: unknown): string {
  if (typeof raw !== 'string') throw new WorkbenchError('INVALID_INPUT', '文件路径必须是字符串。')
  const trimmed = raw.trim()
  if (!trimmed || trimmed.startsWith('/') || trimmed.includes('\\') || trimmed.includes('\0') || /^[a-zA-Z]:/.test(trimmed)) {
    throw new WorkbenchError('UNSAFE_PATH', '仅允许使用工作区内的相对路径。')
  }
  const parts = trimmed.split('/').filter(Boolean)
  if (parts.length === 0) throw new WorkbenchError('UNSAFE_PATH', '文件路径不能为空。')
  for (const part of parts) {
    if (part === '.' || part === '..' || isProtectedFileName(part)) {
      throw new WorkbenchError('UNSAFE_PATH', `禁止访问受保护或越界路径：${part}`)
    }
  }
  return parts.join('/')
}

/** Verify that a candidate path stays strictly within a canonical root directory. */
export function isRelativeWithinRoot(root: string, candidate: string): boolean {
  const rel = relative(resolve(root), resolve(candidate))
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}

/** Check whether a workspace-relative path targets a managed repo project-facts file (CM-Q10 / FR-08.2). */
export function isRepoFactFile(relPath: string): boolean {
  const normalized = relPath.trim().replace(/^\/+/, '').toLowerCase()
  return normalized === 'context.md' || normalized === 'docs/project-facts.md'
}
