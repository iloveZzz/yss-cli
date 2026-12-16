import { mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { normalizeRelativePath } from '../../../kernel/paths.js'
import { digest, identifier, sha256, WorkbenchError } from '../../../protocol.js'

/** Workbench-owned text blobs only. Callers cannot supply filesystem roots, links or commands. */
export interface VerificationInputs {
  digest: string
  files: { projectId: string, path: string, digest: string, text: string }[]
}

export function materializeInputs(runRoot: string, inputs?: VerificationInputs) {
  if (!inputs) return undefined
  const root = join(runRoot, 'upstream')
  mkdirSync(root, { mode: 0o700 })
  digest.parse(inputs.digest)
  if (!inputs.files.length) throw new WorkbenchError('CONFLICT', '上游输入为空。', 409)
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
