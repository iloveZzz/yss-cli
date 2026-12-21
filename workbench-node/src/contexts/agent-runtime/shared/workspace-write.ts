import { randomBytes } from 'node:crypto'
import { renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export function writeAtomicRegularFile(absPath: string, bytes: Buffer, mode = 0o644): void {
  const dir = dirname(absPath)
  const tmp = join(dir, `.yss-edit-${process.pid}-${randomBytes(6).toString('hex')}.tmp`)
  try {
    writeFileSync(tmp, bytes, { mode, flag: 'wx' })
    renameSync(tmp, absPath)
  } catch (error) {
    try {
      unlinkSync(tmp)
    } catch {
      // Best-effort cleanup of temp file.
    }
    throw error
  }
}

export function rollbackWorkspaceFile(absPath: string, existed: boolean, prevBytes: Buffer | null, prevMode: number): void {
  if (existed && prevBytes !== null) {
    writeAtomicRegularFile(absPath, prevBytes, prevMode)
  } else {
    rmSync(absPath, { force: true })
  }
}
