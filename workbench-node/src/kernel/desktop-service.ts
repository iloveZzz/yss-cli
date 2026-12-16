import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { publishPrivateFile, readLocal } from './app-paths.js'
import { digest, opaqueId, type SessionInfo, WorkbenchError } from '../protocol.js'

export const serviceTask = z.object({
  id: z.string(), jobId: z.string(), kind: z.enum(['job', 'question', 'card', 'maintenance', 'schedule', 'automation']),
  title: z.string(), status: z.string(),
})
const serviceDevice = z.object({ id: z.string(), name: z.string() })

export const serviceImpact = z.object({
  instanceId: opaqueId, databaseId: opaqueId, hostId: z.string(), fingerprint: z.string(),
  manager: digest, mode: z.enum(['desktop', 'daemon']), revision: digest,
  tasks: z.array(serviceTask), devices: z.array(serviceDevice), busy: z.boolean(),
})
export type ServiceImpact = z.infer<typeof serviceImpact>
export type ServiceTask = z.infer<typeof serviceTask>

const stopReceipt = z.object({
  id: opaqueId, actor: z.string(), at: z.string(), reason: z.enum(['stop', 'quit', 'switch', 'restart']),
  instanceId: opaqueId, databaseId: opaqueId, hostId: z.string(), mode: z.enum(['desktop', 'daemon']),
  tasks: z.array(serviceTask.extend({ result: z.string() })), devices: z.array(serviceDevice),
  service: z.enum(['pending', 'stopped']), verifiedAt: z.string().optional(),
})
export type StopReceipt = z.infer<typeof stopReceipt>

// One private receipt per operation. No mutable "last stop" state shared across restarts.
function file(directory: string, id: string) {
  return join(directory, 'workbench-stop-' + opaqueId.parse(id) + '.json')
}

export function saveStop(directory: string, receipt: StopReceipt) {
  publishPrivateFile(file(directory, receipt.id), JSON.stringify(stopReceipt.parse(receipt)))
}

export function readStop(directory: string, id: string) {
  const record = stopReceipt.parse(JSON.parse(readLocal(file(directory, id), 4 * 1024 * 1024, { privateFile: true }).toString()))
  if (record.id !== id) throw new WorkbenchError('RECOVERY_REQUIRED', '停服记录与请求不一致，请核对本机操作记录。', 409)
  return record
}

export function stopHistory({ dataDir, databaseId }: Pick<SessionInfo, 'dataDir' | 'databaseId'>): StopReceipt[] {
  const records: StopReceipt[] = []
  for (const name of readdirSync(dataDir)) {
    const id = /^workbench-stop-([0-9a-f]{32})\.json$/.exec(name)?.[1]
    if (!id) continue
    const record = readStop(dataDir, id)
    if (record.databaseId === databaseId) records.push(record)
  }
  return records.sort((a, b) => b.at.localeCompare(a.at))
}
