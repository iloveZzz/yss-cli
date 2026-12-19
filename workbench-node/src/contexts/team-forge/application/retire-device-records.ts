import { lstatSync, readdirSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { dataDirectory, missing, readLocal } from '../../../kernel/app-paths.js'
import { digest, fingerprint, id, parseAction, progressMarker, roles, source } from '../domain/team-protocol.js'

const spec = z.object({ id, projectId: id, title: z.string(), source })
const cache = z.object({
  readAt: z.iso.datetime(), sourceDigest: digest.optional(),
  value: z.union([
    z.object({ accountId: id, delegatedBy: id.optional(), items: z.array(z.object({
      id, title: z.string(), repositories: z.array(z.string()), permissions: z.array(roles),
    })) }).strict(),
    z.object({ items: z.array(spec.extend({ round: z.object({ id, revision: z.number() }).nullable() })), total: z.int() }).strict(),
    z.object({
      spec, workbenchPath: z.string(), permissions: z.array(roles), state: z.literal('found').optional(),
      history: z.array(z.unknown()), aliases: z.array(z.unknown()), legacy: z.array(z.unknown()),
      round: z.object({ id, specId: id, projectId: id, revision: z.number(), reports: z.array(z.unknown()),
        decisions: z.array(z.unknown()), progress: z.object({}) }).nullable(),
    }).strict(),
    z.object({ state: z.enum(['unopened', 'ambiguous']), legacy: z.array(z.unknown()).optional() }).strict(),
  ]),
}).strict()
const pending = z.array(z.object({
  specId: id, savedAt: z.iso.datetime(), action: z.unknown(),
  state: z.enum(['saved', 'unknown', 'review', 'accepted']),
}).strict()).min(1)

function onlyProgress(name: string, raw: unknown) {
  return pending.parse(raw).every(row => {
    const action = parseAction(row.action)
    return action.kind === 'report' && !action.endpoint && !action.evidence.length && !action.deliveryArtifact &&
      !action.next && !action.handoffOrigin && progressMarker.test(action.summary) &&
      name === 'pending-' + fingerprint([action.projectId, row.specId]) + '.json'
  })
}

/** Old cache entries were copies of server responses. Queued observations,
 * staged originals and unrecognised files may be unique. Never submit, expose
 * or dispose of those files when retiring the progress-only queue. */
export function retireDeviceRecords(directory: string, identity: string, check: () => void) {
  const root = join(directory, 'team-device', identity)
  try {
    if (dataDirectory(root) !== root) return
  } catch (error) {
    if (missing(error)) return
    throw error
  }
  for (const name of readdirSync(root)) {
    if (!/^(?:cache|pending)-[a-f0-9]{64}\.json$/.test(name)) continue
    try {
      const path = join(root, name)
      const before = lstatSync(path, { bigint: true })
      const raw = JSON.parse(readLocal(path, 16 * 1024 * 1024, { privateFile: true, expected: before }).toString('utf8'))
      if (name.startsWith('cache-') ? !cache.safeParse(raw).success : !onlyProgress(name, raw)) continue
      check()
      const now = lstatSync(path, { bigint: true })
      if (before.dev === now.dev && before.ino === now.ino && before.ctimeNs === now.ctimeNs && dataDirectory(root) === root) {
        unlinkSync(path)
      }
    } catch { /* Keep unrelated or changed records in the original private directory. */ }
  }
}
