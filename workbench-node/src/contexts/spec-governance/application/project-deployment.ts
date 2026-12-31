import { z } from 'zod'
import { digest, identifier, sha256 } from '../../../protocol.js'
import { parseBoardJson } from '../../../protocol/board-review.js'
import type { ProjectCheck } from '../../../protocol/board-progress.js'
import { projectFile, readLocal } from '../../../kernel/app-paths.js'
import { scanManagedContent } from '../../../kernel/security/sanitize.js'
import { deliveryDirectory } from './spec-reader.js'

const time = z.iso.datetime({ offset: true })
const identity = { artifact: digest, contract: digest, config: digest, revision: z.int().positive() }
const instance = z.strictObject({ ...identity, id: identifier })
const release = z.strictObject({
  ...identity, entry: identifier, head: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
  replicas: z.int().positive().max(256), instances: z.array(instance).min(1).max(256),
  routes: z.array(z.strictObject({ route: z.string().min(1).max(266), sha256: digest })).min(1).max(512),
})
const snapshot = z.strictObject({
  format: z.literal('yss-deployment/1'), target: identifier, observedAt: time, validUntil: time,
  releases: z.array(release).min(2).max(13),
})
type Release = z.infer<typeof release>
type Snapshot = z.infer<typeof snapshot>
type Deployment = NonNullable<ProjectCheck['deployment']>
type Run = {
  entry: string; head: string; contract: string; instance?: string; artifact?: string; observedAt?: string
  handler?: { path: string; method: string }; databaseId?: string
  bindings?: { type: string; implementations: string[] }[]
  loaded: { path: string; sha256: string }[]
}
export type DeploymentInput = {
  root: string; environment: string; target?: string; route: string
  endpoints: { head: string; current?: string; entry: string }[]
  builds: Map<string, { record: { artifact?: string } }>; runs: Map<string, Run>
}
type Decision = { issue: string; changed?: string } | { deployment: Deployment; original: string; current: string }
const hash = (data: unknown) => sha256(JSON.stringify(data))

// An inventory describes the serving population, not just the instance which
// answered one request. Do not accept partial rollout, stale or mixed traffic.
function consistent(row: Release) {
  return row.replicas === row.instances.length && new Set(row.instances.map(i => i.id)).size === row.replicas &&
    row.instances.every(i => i.revision === row.revision && i.artifact === row.artifact &&
      i.contract === row.contract && i.config === row.config)
}
function scope(run: Run, route: string) {
  return hash([route, run.handler?.path, run.handler?.method, run.databaseId,
    run.loaded.map(f => [f.path, f.sha256]).sort(),
    (run.bindings ?? []).map(b => [b.type, [...b.implementations].sort()]).sort()])
}
function sameScope(row: Release, route: string, expected: string) {
  const matches = row.routes.filter(r => r.route === route)
  return matches.length === 1 && matches[0].sha256 === expected
}
// Refreshing observation times or replacing a healthy replica of the same
// release does not by itself change the technical decision.
function version(record: Snapshot) {
  return hash([record.target, record.releases.map(r =>
    [r.entry, r.head, r.revision, r.artifact, r.contract, r.config]).sort()])
}

function snapshotIssue(source: '原' | '当前', error: z.ZodError) {
  // Only name a field from the schema. Never echo values or unknown keys.
  const field = error.issues[0]?.path.map(part =>
    typeof part === 'number' ? '[' + part + ']' : '.' + String(part)).join('').slice(1) || '清单根对象'
  return { issue: source + '部署清单与 yss-deployment/1 不符，请核对 ' + field + ' 的字段和格式。' }
}

export function deploymentReview(safe: (path: string) => boolean) {
  const current = new Map<string, Snapshot | { issue: string } | undefined>()
  function inventory(root: string, target: string) {
    const path = 'proofs/deployments/' + target + '.json'
    const key = JSON.stringify([root, path])
    if (current.has(key)) return current.get(key)
    if (current.size >= 32 || !safe(path)) return
    current.set(key, undefined)
    try {
      const bytes = readLocal(projectFile(root, deliveryDirectory + '/' + path), 512 * 1024)
      if (!scanManagedContent('部署记录', bytes).clean) return
      const doc = parseBoardJson(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
      const result = snapshot.safeParse(doc)
      if (!result.success) current.set(key, snapshotIssue('当前', result.error))
      else if (result.data.target !== target) current.set(key, { issue: '当前部署清单的 target 与实测目标不符，请核对环境。' })
      else current.set(key, result.data)
    } catch { /* No fallback to a historical snapshot or a project-supplied URL. */ }
    return current.get(key)
  }
  return (doc: unknown, input: DeploymentInput): Decision => {
    const { root, environment, target, route, endpoints, builds, runs } = input
    const parsed = snapshot.safeParse(doc)
    if (!parsed.success) return snapshotIssue('原', parsed.error)
    const captured = parsed.data
    const missing = { issue: '部署记录不完整，请核对实测环境、各端产物和实例。' }
    if (captured.target !== (target ?? environment)) return missing
    const live = inventory(root, captured.target)
    const at = Date.parse(captured.observedAt)
    const now = Date.now()
    if (at >= Date.parse(captured.validUntil) || at > now)
      return { issue: '原部署清单的观测时间或有效期不符，请核对实测时的记录。' }
    if (live && 'issue' in live) return live
    if (!live || at > Date.parse(live.observedAt) ||
        Date.parse(live.observedAt) > now || Date.parse(live.validUntil) <= now)
      return { issue: '当前部署记录缺失、过期或时间不符，请刷新部署观察。' }
    if ([captured, live].some(s => s.releases.length !== endpoints.length)) return missing
    const services: Deployment['services'] = []
    for (const { entry, head, current } of endpoints) {
      const built = builds.get(entry)?.record.artifact
      const run = runs.get(entry)
      const old = captured.releases.find(r => r.entry === entry)
      const latest = live.releases.find(r => r.entry === entry)
      if (!old || !latest || !run?.instance || !run.observedAt || !time.safeParse(run.observedAt).success || Date.parse(run.observedAt) > at ||
          !built || !old.instances.some(i => i.id === run.instance)) return missing
      if (!consistent(old) || !consistent(latest))
        return { issue: entry + ' 部署实例不全或存在混版，请核实全部接收流量的实例。' }
      const expected = scope(run, route)
      if (old.head !== head || old.artifact !== built || run.artifact !== built ||
          old.contract !== run.contract || !sameScope(old, route, expected))
        return { issue: entry + ' 实测命中的实例、产物或调用范围与原部署不符。' }
      const moved = current && current !== head
      if (latest.head !== (current ?? head) || old.contract !== latest.contract || old.config !== latest.config ||
          (moved ? latest.revision <= old.revision || latest.artifact === old.artifact :
            latest.revision !== old.revision || latest.artifact !== old.artifact))
        return { changed: entry, issue: entry + ' 当前部署、配置或契约与受测版本不符，请核实发布和回退记录。' }
      if (!sameScope(latest, route, expected))
        return { changed: entry, issue: entry + ' 当前部署未能证明本接口的加载内容和装配一致，请核对该调用路径。' }
      services.push({ entry, head: latest.head, revision: latest.revision, artifact: latest.artifact,
        instances: latest.replicas, original: moved ? head : undefined })
    }
    return { original: version(captured), current: version(live), deployment: { target: live.target, services } }
  }
}
