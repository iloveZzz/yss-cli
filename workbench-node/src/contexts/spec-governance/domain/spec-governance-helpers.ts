import { z } from 'zod'
import { digest, sha256, WorkbenchError } from '../../../protocol.js'

export const metadataBlock = /<!--\s*yss-spec\s+([\s\S]*?)-->/

export function withdrawnSpec(text: string) {
  return !metadataBlock.test(text) && /^#[ \t]+已移出[：:]/.test(text.trimStart())
}

export function documentTitle(text: string) {
  if (withdrawnSpec(text)) return undefined
  return text.match(/^#[ \t]+([^\r\n]+)$/m)?.[1].trim().slice(0, 200) || undefined
}

export function registrationTitle(record: Record<string, unknown>, text: string) {
  return record.titleOrigin === 'document' ? documentTitle(text) ?? String(record.title) : String(record.title)
}

const uuidV4Pattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export interface CapturedFileLike {
  path: string
  sha256: string
  bytes: Buffer
  size: number
}

export function validDshSessionId(id: string, specId: string): boolean {
  const prefix = `yss-local-draft-${specId}-`
  if (!id.startsWith(prefix)) return false
  return uuidV4Pattern.test(id.slice(prefix.length))
}

export function materialDigest(scope: string, files: Pick<CapturedFileLike, 'path' | 'sha256'>[]) {
  return sha256(JSON.stringify([scope, files.map(file => [file.path, file.sha256])]) + '\n')
}

const currentFileRequest = z.object({
  path: z.string().min(1).max(4096),
  sha256: digest.nullish(),
  basis: z.enum(['candidate', 'latest']).default('candidate'),
}).strict()

export function currentArtifactFile<TFile extends Pick<CapturedFileLike, 'path' | 'sha256'>>(
  query: unknown,
  capture: () => { files: TFile[] },
  latest: (path: string) => TFile,
): TFile {
  const { path, sha256: expectedSha, basis } = currentFileRequest.parse(query)
  const file = basis === 'latest' ? latest(path) : capture().files.find(f => f.path === path)
  if (!file) throw new WorkbenchError('NOT_FOUND', '文件不在本轮确认材料中。', 404)
  if (expectedSha && expectedSha !== file.sha256) {
    throw new WorkbenchError('CONCURRENT_CHANGE', '对比文件已变化，请重新比较后查看。', 409)
  }
  return file
}

export function archiveReportProjects(value: Record<string, unknown>, owner: string): string[] {
  const ids = new Set([typeof value.projectId === 'string' ? value.projectId : owner])
  for (const field of [value.versions, value.inputPaths]) {
    if (Array.isArray(field)) {
      for (const entry of field) {
        if (entry && typeof entry.projectId === 'string') ids.add(entry.projectId)
      }
    }
  }
  return [...ids]
}
