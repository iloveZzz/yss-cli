import { z } from 'zod'
import { verificationScopes } from '../../../protocol/acceptance-criteria.js'

export const MAX_TIMEOUT_MS = 30 * 60 * 1000
export const MIN_TIMEOUT_MS = 1_000
const VERIFIER_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

const filterSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('none') }).strict(),
  z.object({
    mode: z.literal('file'),
    prefixArgs: z.array(z.string().min(1).max(128)).max(8).default([]),
    separator: z.enum(['--', 'none']).default('none'),
    allowedDirs: z.array(z.string().min(1).max(256)).max(32).default([]),
    allowedExtensions: z.array(z.string().regex(/^\.[A-Za-z0-9._-]{1,16}$/)).max(16).default([]),
  }).strict(),
  z.object({
    mode: z.literal('pattern'),
    flag: z.string().regex(/^--?[A-Za-z0-9][A-Za-z0-9-]{0,63}$/),
    maxLength: z.int().min(1).max(128).default(128),
  }).strict(),
])

const acceptanceMeasurement = z.object({
  specDigest: z.string().regex(/^[a-f0-9]{64}$/),
  item: z.string().trim().min(1).max(100),
  // A reporter must explicitly attest to the frozen inputs it consumed.
  // A verifier merely receiving a directory is not proof of a combined test.
  upstreamDigest: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  failureFile: z.object({
    projectId: z.string().trim().min(1).max(128), path: z.string().trim().min(1).max(1024),
  }).strict().optional(),
  scope: z.enum(verificationScopes).optional(),
  environment: z.string().trim().min(1).max(160).optional(),
  check: z.string().trim().min(1).max(2048),
  observation: z.string().trim().min(1).max(4000),
  result: z.enum(['pass', 'fail']),
}).strict()

/** Only a registered reporter can attribute checks. Never infer coverage from a successful exit. */
export function verifierMeasurements(log: string, batched = false) {
  const measured = new Map<string, z.infer<typeof acceptanceMeasurement>>()
  for (const line of log.split(/\r?\n/)) {
    if (!line.startsWith('YSS_ACCEPTANCE ')) continue
    const measurement = acceptanceMeasurement.safeParse(parseLine(line))
    if (!measurement.success) return []
    const row = measurement.data
    const key = JSON.stringify([row.specDigest, row.item, row.check])
    // Duplicate output from a retried or parallel test must not erase a failure.
    const previous = measured.get(key)
    if (previous && (previous.upstreamDigest !== row.upstreamDigest ||
        previous.environment !== row.environment || previous.scope !== row.scope)) return []
    if (previous?.result !== 'fail') measured.set(key,row)
    else if (row.result === 'fail' &&
        (previous.failureFile?.projectId !== row.failureFile?.projectId || previous.failureFile?.path !== row.failureFile?.path))
      measured.set(key,{...previous, failureFile:undefined})
    if (measured.size > (batched ? 192 : 48)) return []
  }
  return [...measured.values()]
}

function parseLine(line: string): unknown {
  try { return JSON.parse(line.slice('YSS_ACCEPTANCE '.length)) } catch { return undefined }
}

export const verifierSpecInputSchema = z.object({
  reportsAcceptance: z.boolean().optional(),
  id: z.string().regex(VERIFIER_ID_RE),
  name: z.string().trim().min(1).max(128),
  enabled: z.boolean().default(true),
  command: z.array(z.string().min(1).max(512)).min(1).max(32),
  filter: filterSchema.default({ mode: 'none' }),
  expectedArtifactPaths: z.array(z.string().min(1).max(256)).max(32).default([]),
  readOnlyCacheDirs: z.array(z.string().min(1).max(1024)).max(16).default([]),
  extraEnv: z.record(z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/), z.string().max(512)).default({}),
  defaultTimeoutMs: z.int().min(MIN_TIMEOUT_MS).max(MAX_TIMEOUT_MS).default(120_000),
}).strict()

export type VerifierSpecInput = z.infer<typeof verifierSpecInputSchema>
