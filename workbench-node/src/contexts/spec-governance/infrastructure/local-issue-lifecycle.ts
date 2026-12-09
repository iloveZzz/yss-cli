import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { digest, identifier, sha256, WorkbenchError } from '../../../protocol.js'
import type { ModelRow, WorkbenchStore } from '../../../store.js'
import { getRoot, type Workbench } from './workbench.js'

export interface IssueMatchForgePort {
  issueKey(input: { sourceId: string; number: number }, signal: AbortSignal): Promise<{ key?: unknown; issue?: { message: string } | null }>
}

export type IssueSourcesLoader = (store: WorkbenchStore, signal: AbortSignal) => Promise<{
  sources: ReadonlyArray<{ id: string; projectId: string }>
}>

const recordKind = 'issueLifecycleBinding'
const recordedOnly = '当前显示本机留存的工单轮次，远端状态待核对。'
const queryRound = z.object({ round: z.string().min(1).max(160).optional() }).strict()
const adoptedQuery = queryRound.extend({ digest: digest }).strict()
const object = (value: unknown): ModelRow => value && typeof value === 'object' && !Array.isArray(value) ? value as ModelRow : {}
const captureKey = (specId: string, adopted: string) => sha256(JSON.stringify([specId, adopted]))

function matchesRound(store: WorkbenchStore, specId: string, bindings: ModelRow[], round?: string) {
  if (round) return bindings.find(entry => object(entry.summary).round === round)
  const pointer = store.extensionById('currentLifecycleGoal', specId)
  const goals = store.extensionRows('lifecycleGoal').filter(row => (row.specId ?? object(row.goal).specId) === specId)
  const goal = pointer ? goals.find(row => row.goalVersion === pointer.goalVersion)
    : goals.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0]
  if (!goal) return
  const current = store.extensionRows('lifecycleGoalRound', '$.specId', specId)
    .find(row => row.goalVersion === goal.goalVersion)
  const known = new Set([current?.roundId ?? goal.goalVersion])
  if (!current && goals.length === 1) known.add(sha256(JSON.stringify(['initial-round', specId])))
  return bindings.find(entry => known.has(entry.localRound))
}

export function findLocalIssueRound(store: WorkbenchStore, specId: string, round?: string) {
  const entries = store.extensionRows(recordKind, '$.specId', specId)
  const selected = entries.length ? matchesRound(store, specId, entries, round) : undefined
  return { entries, selected }
}

export function localIssueRound(workbench: Workbench, specId: string, input: unknown) {
  workbench.spec(specId)
  const { round } = queryRound.parse(input)
  const { entries, selected } = findLocalIssueRound(workbench.store, specId, round)
  const summary = selected ? { ...object(selected.summary), pending: true } : null
  return {
    bound: selected?.head != null,
    adoptedLocally: !!selected?.localRound,
    summary, title: null, observed: selected?.observed ?? null, managedLabels: [],
    version: null, issueVersion: null, canWrite: false,
    scope: selected?.scope ?? null, outcome: selected?.outcome ?? null,
    problem: selected ? recordedOnly : entries.length ? '请从原工单记录选择要查看的轮次。' : null,
    history: [], rounds: entries.map(entry => ({ ...object(entry.summary), pending: true })),
    canRetry: false, externalChange: false, requirementChanged: false,
  }
}

export async function localIssueMatch(
  store: WorkbenchStore,
  reads: IssueMatchForgePort,
  input: unknown,
  signal: AbortSignal,
  loadIssueSources: IssueSourcesLoader,
) {
  const { sourceId, number } = z.object({ sourceId: digest, number: z.int().positive() }).strict().parse(input)
  const source = (await loadIssueSources(store, signal)).sources.find(row => row.id === sourceId)
  if (!source) throw new WorkbenchError('NOT_FOUND', '工单来源已变化，请重新选择仓库。', 404)
  const observed = await reads.issueKey({ sourceId, number }, signal)
  if ('issue' in observed && observed.issue)
    throw new WorkbenchError('UNAVAILABLE', observed.issue.message, 409)
  if (!('key' in observed) || !observed.key)
    throw new WorkbenchError('RECOVERY_REQUIRED', '无法核对工单身份。', 409)
  const rows = store.extensionRows(recordKind).filter(row => isDeepStrictEqual(object(row.summary).issue, observed.key))
    .filter(row => typeof row.specId === 'string' && !!store.find('specs', row.specId))
  const found = rows.length === 1 ? rows[0] : undefined
  const scope = object(found?.scope)
  const adopted = digest.safeParse(scope.adopted)
  const spec = identifier.safeParse(found?.specId)
  return { scope: found?.scope ?? null, summary: found ? { ...object(found.summary), pending: true } : null,
    outcome: found?.outcome ?? null, specId: spec.success ? spec.data : null, projectId: source.projectId,
    adoptedAvailable: spec.success && adopted.success && store.hasExtension('issueLifecycleAdopted', captureKey(spec.data, adopted.data)),
    problem: found ? recordedOnly : rows.length ? '本机有多个工单轮次，请从原规格选择。' : null,
  }
}

export function localAdoptedSource(workbench: Workbench, specId: string, input: unknown) {
  const { round, digest: adopted } = adoptedQuery.parse(input)
  const spec = workbench.spec(specId)
  const { store } = workbench
  if (round) {
    const { selected } = findLocalIssueRound(store, specId, round)
    if (!selected || object(selected.scope).adopted !== adopted)
      throw new WorkbenchError('CONCURRENT_CHANGE', '请求的正文版本与原轮次不一致。', 409)
  }
  const capture = store.extensionById('issueLifecycleAdopted', captureKey(specId, adopted))
  if (capture) {
    const saved = z.object({ path: z.string(), digest: digest, capturedAt: z.string() }).parse(capture)
    const bytes = store.readArtifactBlob(saved.digest)
    return { specId, sourcePath: saved.path, readAt: saved.capturedAt, digest: saved.digest,
      text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes),
    }
  }
  const confirmation = store.rows('confirmations').find(row => row.specId === specId && row.artifactDigest === adopted)
  if (confirmation) {
    const files = store.extensionById('confirmationSnapshot', String(confirmation.id))?.files
    const file = Array.isArray(files) && files.find(value => object(value).kind === 'spec')
    if (file) {
      const saved = z.object({ path: z.string(), sha256: digest, size: z.int().nonnegative() }).parse(file)
      const bytes = store.readArtifactBlob(saved.sha256, saved.size)
      return { specId, sourcePath: saved.path, readAt: confirmation.createdAt, digest: saved.sha256,
        text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes),
      }
    }
  }
  if (workbench.adoptedVersion(spec, getRoot(workbench.project(String(spec.projectId)))) === adopted) return workbench.source(specId)
  throw new WorkbenchError('NOT_FOUND', '本机未留存该轮采用的正文。', 404)
}
