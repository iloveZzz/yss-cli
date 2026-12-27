import { mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { normalizeRelativePath } from '../../../kernel/paths.js'
import { digest, identifier, sha256, WorkbenchError } from '../../../protocol.js'
import type { TreeChange } from '../worktree/delegation-worktree.js'

/** Workbench-owned text blobs only. Callers cannot supply filesystem roots, links or commands. */
export interface VerificationInputs {
  digest: string
  /** Local-only material for the detached verifier checkout. Never serialized
   * into the upstream manifest, sent to a Bot, or applied to the user's tree. */
  trialOverlay?: { projectId: string; baseline: string; changes: TreeChange[] }
  manifest?: {
    specDigest: string
    candidates: { projectId: string; snapshot: string; baseline: string; changes: { path: string; deleted: boolean; executable: boolean }[] }[]
  }
  files: { projectId: string, path: string, digest: string, text: string }[]
}

export function materializeInputs(runRoot: string, inputs?: VerificationInputs) {
  if (!inputs) return undefined
  const root = join(runRoot, 'upstream')
  mkdirSync(root, { mode: 0o700 })
  digest.parse(inputs.digest)
  if (inputs.manifest) {
    digest.parse(inputs.manifest.specDigest)
    writeFileSync(join(root,'.yss-inputs.json'), JSON.stringify(inputs.manifest), { flag:'wx',mode:0o400 })
  } else if (!inputs.files.length) throw new WorkbenchError('CONFLICT', '上游输入为空。', 409)
  for (const item of inputs.files) {
    const rel = normalizeRelativePath(item.path)
    const project = identifier.parse(item.projectId)
    if (rel !== item.path || sha256(item.text) !== item.digest) {
      throw new WorkbenchError('CONFLICT', '上游文件路径或内容摘要不一致。', 409)
    }
    const dest = join(root, project, rel)
    mkdirSync(dirname(dest), { mode: 0o700, recursive: true })
    writeFileSync(dest, item.text, { flag: 'wx', mode: 0o400 })
  }
  return realpathSync(root)
}
