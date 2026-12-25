import { z } from 'zod'
import { digest, identifier, sha256, WorkbenchError } from '../../../protocol.js'
import type { WorkbenchStore } from '../../../store.js'

export const localPath = z.string().min(1).max(4096)
const field = z.string().refine(value => Buffer.byteLength(value) <= 8192 && !/[\x00-\x08\x0a-\x1f\x7f-\x9f]/.test(value))
const rowType = z.object({
  id: field.refine(value => value.trim().length > 0 && Buffer.byteLength(value) <= 128),
  responsibility: field, git: field, documents: field, relations: field,
  hints: field.default(''), readOnly: z.boolean().optional(),
}).strict()
export const rowsType = z.array(rowType).max(256)
export type HomeRow = z.infer<typeof rowType>

export const homeType = z.object({
  id: identifier, root: localPath, name: z.string().nullish(), sourcePath: localPath, sourceDigest: digest,
  scenarioMapDigest: digest.optional(), rows: rowsType, warnings: z.array(z.string()), requiresReview: z.boolean(), importedAt: z.string(),
  removedAt: z.string().optional(),
})
export type Home = z.infer<typeof homeType>
const bindingType = z.object({ entryId: z.string(), rootPath: localPath, projectId: identifier.nullish() }).strict()
export const bindingRecord = z.object({
  homeId: identifier, sourceDigest: digest, rowsDigest: digest.nullish(), updatedAt: z.string(),
  bindings: z.array(bindingType.extend({ localIdentity: digest.optional() })).max(256),
})
export const bindInput = z.object({
  homeId: identifier, sourceDigest: digest, expectedRevision: digest.optional(), bindings: z.array(bindingType).max(256),
}).strict()
const removeInput = z.object({ homeId: identifier, revision: digest }).strict()

export function storedHomeMaps(store: WorkbenchStore) {
  return store.extensionRows('homeImport').map(record => homeType.parse(record))
}

export function recordedHomes(store: WorkbenchStore) {
  return storedHomeMaps(store).filter(home => !home.removedAt)
}

export function homeRevision(home: Home, binding?: z.infer<typeof bindingRecord>) {
  return sha256(JSON.stringify([home, binding]))
}

// Only withdraw the registration. Existing channel pins and read-only checks still need
// the verified binding, even if the checkout or map is currently inaccessible.
export function removeHome(store: WorkbenchStore, input: unknown) {
  const { homeId, revision } = removeInput.parse(input)
  return store.mutateExtension(() => {
    const record = store.extensionById('homeImport', homeId)
    if (!record) throw new WorkbenchError('NOT_FOUND', 'Home 导入记录不存在。', 404)
    const home = homeType.parse(record)
    const result = { id: homeId, removed: true }
    if (home.removedAt) return { changed: false, result }
    const binding = bindingRecord.nullable().parse(store.extensionById('homeBinding', homeId))
    if (homeRevision(home, binding ?? undefined) !== revision) {
      throw new WorkbenchError('CONCURRENT_CHANGE', 'Home 登记或绑定已变化，请核对最新信息后再移除。', 409)
    }
    store.writeExtension('homeImport', homeId, { ...record, removedAt: new Date().toISOString() })
    return { changed: true, result }
  })
}
