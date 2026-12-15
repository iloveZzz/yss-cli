import { posix } from 'node:path'
import { projectFile, readLocal } from '../../../kernel/app-paths.js'
import { sha256 } from '../../../protocol.js'
import { deliveryRoleSkills } from '../../../protocol/contracts/bot-profiles.js'

export const MAX_SKILL_FILE_BYTES = 64 * 1024
export const SKILL_EXAMPLE = 'references/example.md'

/** The version selected by a Bot covers the same material that read_skill can return. */
export function readSkillVersion(
  name: string, content: string, root: string, manifest: string,
  allowed?: (rel: string) => boolean,
): { fingerprint: string; example?: Buffer; reason?: string } {
  const manifestHash = sha256(content)
  if (!Object.values(deliveryRoleSkills).some(method => method === name) || !content.includes(`](${SKILL_EXAMPLE})`)) {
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

// Lock project attachments separately so existing manifest-only opt-ins and
// CLI bundle versions retain their fingerprints. Never traverse linked files.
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
