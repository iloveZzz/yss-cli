import { existsSync, readdirSync } from 'node:fs'
import { join, posix } from 'node:path'
import { isProtectedFileName } from '../../../kernel/paths.js'
import { projectFile, readLocal } from '../../../kernel/app-paths.js'
import { WorkbenchError, sha256 } from '../../../protocol.js'
import { deliveryRoleSkills } from '../../../protocol/contracts/bot-profiles.js'

export const MAX_SKILL_FILE_BYTES = 64 * 1024
export const SKILL_EXAMPLE = 'references/example.md'

// A profile may borrow individual references without installing their owner.
// Require an intact managed-only directory. A missing, unreadable or modified
// project skill must keep blocking automatic substitution of a bundle source.
export function borrowedReferences(root: string, allowed?: (path: string) => boolean) {
  const receipt = '.yss/project.json'
  let files: Map<string, Map<string, string>> | undefined
  function managed() {
    const result = new Map<string, Map<string, string>>()
    if (allowed && !allowed(receipt)) return result
    let record
    try {
      record = JSON.parse(readLocal(projectFile(root, receipt), 4 * 1024 * 1024).toString('utf8'))
    } catch {
      return result
    }
    if (record?.format !== 'yss.project' || record.formatVersion !== 1 ||
        !Array.isArray(record.explicitSkills) || !record.managed || typeof record.managed !== 'object' ||
        Array.isArray(record.managed)) return result
    const explicit = new Set(record.explicitSkills)
    for (const [path, file] of Object.entries(record.managed)) {
      const name = /^\.agents\/skills\/([^/]+)\//.exec(path)?.[1]
      if (!name || explicit.has(name)) continue
      const descriptor = file as { ownership?: string; lastInstalled?: { sha256?: string } }
      const digest = descriptor?.ownership === 'managed' && descriptor.lastInstalled?.sha256
      const group = result.get(name) ?? new Map<string, string>()
      group.set(path, typeof digest === 'string' ? digest : '')
      result.set(name, group)
    }
    return result
  }
  return (name: string) => {
    const dir = '.agents/skills/' + name
    const references = dir + '/references'
    try {
      if (allowed && (!allowed(dir) || !allowed(references))) return false
      files ??= managed()
      const expected = files.get(name)
      if (!expected?.size || expected.size > 64) return false
      const entries = readdirSync(projectFile(root, dir), { withFileTypes: true })
      if (entries.length !== 1 || entries[0].name !== 'references' || !entries[0].isDirectory()) return false
      const docs = readdirSync(projectFile(root, references), { withFileTypes: true })
      return docs.length === expected.size && docs.every(doc => {
        const path = references + '/' + doc.name
        const digest = expected.get(path)
        return doc.isFile() && doc.name.endsWith('.md') && !isProtectedFileName(doc.name) && !!digest && (!allowed || allowed(path)) &&
          digest === sha256(readLocal(projectFile(root, path), MAX_SKILL_FILE_BYTES))
      })
    } catch {
      return false
    }
  }
}

// Display-only metadata for an explicitly linked template or helper. Never mix
// these with read_skill documents, copied assets, or tool execution permissions.
export function projectSupportFiles(text: string, root: string, manifest: string, allowed?: (rel: string) => boolean) {
  const files: Record<string, string | null> = {}
  const links = text.matchAll(/\]\((scripts\/[a-zA-Z0-9_-]{1,100}\.mjs|\.\.\/\.\.\/\.\.\/\.template-spec\/(?:templates\/[a-zA-Z0-9_-]{1,100}\.md|agents\/spec-reader\.md))(?:#[^)]*)?\)/g)
  let count = 0
  for (const [, link] of links) {
    if (++count > 16) break
    const path = posix.join(posix.dirname(manifest), link)
    if (Object.hasOwn(files, path)) continue
    files[path] = null
    if ((allowed && !allowed(path)) || isProtectedFileName(posix.basename(path))) continue
    try {
      files[path] = sha256(readLocal(projectFile(root, path), 1024 * 1024))
    } catch {
      // The manifest remains usable even when the auxiliary file cannot be verified.
    }
  }
  return files
}

/** The version selected by a Bot covers the same material that read_skill can return. */
export function readSkillVersion(
  name: string,
  content: string,
  root: string,
  manifest: string,
  allowed?: (rel: string) => boolean,
): { fingerprint: string; example?: Buffer; reason?: string } {
  const manifestHash = sha256(content)
  if (!Object.values(deliveryRoleSkills).some((method) => method === name) || !content.includes(`](${SKILL_EXAMPLE})`)) {
    return { fingerprint: manifestHash }
  }
  const path = posix.join(posix.dirname(manifest), SKILL_EXAMPLE)
  if (allowed && !allowed(path)) {
    return { fingerprint: manifestHash, reason: '技能示例不在本轮允许的工程目录中' }
  }
  try {
    const example = readLocal(projectFile(root, path), MAX_SKILL_FILE_BYTES)
    return { fingerprint: sha256([manifestHash, SKILL_EXAMPLE, sha256(example)].join('\0')), example }
  } catch {
    return { fingerprint: manifestHash, reason: '技能引用的场景示例不可用，请核对当前来源' }
  }
}

// Resolve only declared documentation. Never traverse linked files.
export function projectSkillReferences(content: string, root: string, manifest: string, allowed?: (rel: string) => boolean) {
  const digests: Record<string, string> = {}
  const links = content.matchAll(/\]\((?:\.\/)?(references\/(?:[\p{L}\p{N}_-]+\/)*[\p{L}\p{N}_.-]+\.md)(?:#[^\s)]*)?\)/gu)
  for (const [, reference] of links) {
    if (reference.length > 512 || Object.hasOwn(digests, reference)) continue
    const path = posix.join(posix.dirname(manifest), reference)
    if (allowed && !allowed(path)) continue
    try {
      digests[reference] = sha256(readLocal(projectFile(root, path), MAX_SKILL_FILE_BYTES))
    } catch {
      // Missing or unsafe optional references must not disable the manifest.
    }
  }
  return digests
}

export function combinedFingerprint(manifest: string, references: Record<string, string> = {}, assets: Record<string, string> = {}) {
  const entries = [...Object.entries(references), ...Object.entries(assets)].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return entries.length ? sha256(JSON.stringify([manifest, entries])) : manifest
}

/** Check exactly the same CLI version for direct tools, manual injection and frozen runs. */
export function matchesBundleVersion(
  selected: { fingerprint: string; sourceFingerprint?: string },
  payload: { fingerprint: string; content: string; contentDigest: string; resources?: {
    references: Record<string, string>; assets: Record<string, string>; missing: string[]
  } },
) {
  if (payload.fingerprint !== (selected.sourceFingerprint ?? selected.fingerprint) || sha256(payload.content) !== payload.contentDigest) return false
  if (!payload.resources) return selected.fingerprint === payload.fingerprint
  return !payload.resources.missing.length &&
    combinedFingerprint(payload.fingerprint, payload.resources.references, payload.resources.assets) === selected.fingerprint
}

export function assetDigests(root: string, manifest: string, allowed?: (rel: string) => boolean, copy?: Record<string, string>) {
  let bytes = 0
  const result: Record<string, string> = {}
  const base = posix.dirname(manifest)
  const walk = (relative: string) => {
    const dir = base + '/' + relative
    if (allowed && !allowed(dir)) return
    for (const entry of readdirSync(projectFile(root, dir), { withFileTypes: true })) {
      const key = relative + '/' + entry.name
      if (isProtectedFileName(entry.name)) throw new WorkbenchError('UNSAFE_PATH', '禁止读取受保护的技能资源。')
      if (entry.isSymbolicLink()) throw new WorkbenchError('UNSAFE_PATH', '技能资源不能是符号链接。')
      if (entry.isDirectory()) {
        walk(key)
        continue
      }
      if (!entry.isFile() || (allowed && !allowed(base + '/' + key))) continue
      const data = readLocal(projectFile(root, base + '/' + key), 8 * 1024 * 1024)
      bytes += data.byteLength
      if (copy && bytes > 8 * 1024 * 1024) throw new WorkbenchError('INVALID_INPUT', '副本资源合计超过 8 MiB。')
      result[key] = sha256(data)
      if (copy) copy[key] = data.toString('base64')
    }
  }
  if (existsSync(join(root, base, 'assets'))) walk('assets')
  return result
}
