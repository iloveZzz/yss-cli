import { existsSync, readdirSync } from 'node:fs'
import { join, posix } from 'node:path'
import { isProtectedFileName } from '../../../kernel/paths.js'
import { projectFile, readLocal } from '../../../kernel/app-paths.js'
import { WorkbenchError, sha256 } from '../../../protocol.js'
import { deliveryRoleSkills } from '../../../protocol/contracts/bot-profiles.js'

export const MAX_SKILL_FILE_BYTES = 64 * 1024
export const SKILL_EXAMPLE = 'references/example.md'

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
