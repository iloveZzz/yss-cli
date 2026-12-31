import { z } from 'zod'
import { parseBoardJson } from '../../../protocol/board-review.js'
import { digest, identifier, sha256 } from '../../../protocol.js'
import { acceptanceChecks, acceptanceMethod, checkLabel, expectedResult, removed, verificationNeeds, verificationScopes } from '../../../protocol/acceptance-criteria.js'
import { observationResult } from '../../../protocol/acceptance-board.js'
import { unobserved, type ReaderClause, type SpecEvidence, type SpecReader } from '../../../protocol/spec-reader.js'
import { projectFile, readLocal } from '../../../kernel/app-paths.js'
import { scanManagedContent } from '../../../kernel/security/sanitize.js'
import { executionGap, matchesReading, readArtifact, reading } from './project-measurement.js'
import { runtimeArtifact, type Runtime } from './project-runtime.js'
import { projectImports } from './project-imports.js'
import { peerWorkspaceIssue, type Pairing } from './project-contract.js'
import { deliveryDirectory, projectRecord } from './spec-reader.js'

const instant = z.iso.datetime({ offset: true })
const timeOf = (at?: string) => instant.safeParse(at).success ? Date.parse(at!) : NaN
const label = z.string().trim().min(1).max(1024)
const file = z.object({ path: z.string().min(1).max(256), sha256: digest }).strict()
const distinct = (rows: { path: string }[]) => new Set(rows.map(r => r.path.normalize('NFC').toLowerCase())).size === rows.length
const files = z.array(file).max(128).refine(distinct)
const artifacts = z.array(file).max(16).refine(distinct)
const check = z.object({
  recordId: label, clause: identifier, sha256: digest,
  points: z.array(z.object({ expected: label, observed: label }).strict()).max(100).optional(),
  files: files.optional(), artifacts: artifacts.optional(),
  readings: z.array(reading).max(64).optional(),
}).strict()
const operation = z.object({
  id: identifier, environment: label, scope: z.enum(verificationScopes), target: label.optional(),
  peers: z.array(identifier).min(1).max(12).refine(ids => new Set(ids).size === ids.length).optional(),
  artifacts, files: files.optional(),
  checks: z.array(check).min(1).max(500),
}).strict()
const manifest = z.object({
  format: z.literal('yss-evidence/1'), specId: identifier, version: digest,
  files,
  operations: z.array(operation).min(1).max(100),
}).strict().refine(p => new Set(p.operations.map(op => op.id)).size === p.operations.length &&
  p.operations.reduce((n, op) => n + op.checks.length, 0) <= 500)

export function projectProof(body: string, view: SpecReader, prior?: ReadonlySet<string>) {
  try {
    const result = manifest.safeParse(parseBoardJson(body))
    if (result.success && result.data.specId === view.specId &&
        (result.data.version === view.version || prior?.has(result.data.version)) &&
        scanManagedContent('工程实测清单', body).clean) return result.data
  } catch { /* Invalid exports are not technical evidence. */ }
}

type Stamp = z.infer<typeof file>
type Content = { digest: string; artifact?: ReturnType<typeof readArtifact> }

// A checklist never overrides wider dependencies. Reopen files per request,
// including on decisions. Share a single bounded read across all its clauses.
export function proofFiles(root: string, safePath: (path: string) => boolean) {
  const imports = projectImports(root, safePath)
  const cache = new Map<string, Content | undefined>()
  let remaining = 32 * 1024 * 1024
  function read(row: Stamp, artifact: boolean) {
    if (!safePath(row.path) || (artifact && !row.path.startsWith('proofs/'))) return
    const name = artifact ? deliveryDirectory + '/' + row.path : row.path
    if (!cache.has(name)) {
      if (cache.size >= 256 || remaining <= 0) return
      cache.set(name, undefined)
      try {
        const bytes = readLocal(projectFile(root, name), Math.min(remaining, 2 * 1024 * 1024))
        remaining -= bytes.length
        if (!bytes.length || (artifact && !scanManagedContent('实测原件', bytes).clean)) return
        if (!artifact) imports.inspect(name, bytes)
        cache.set(name, { digest: sha256(bytes), artifact: artifact ? readArtifact(row.path, bytes) : undefined })
      } catch { return }
    }
    const stored = cache.get(name)
    if (stored?.digest === row.sha256) return stored
  }
  return (shared: Stamp[], op: Operation, check: Check,
    pairing?: Pairing) => {
    const inputs = [...shared, ...op.files ?? [], ...check.files ?? []]
    const outputs = [...op.artifacts, ...check.artifacts ?? []]
    if (!inputs.length || !outputs.length || inputs.length > 128 || outputs.length > 16 ||
        !distinct(inputs) || !distinct(outputs)) return { issue: '受测文件或原件缺失、重复或超限。' }
    // Report the whole affected scope in one pass. A failed or bounded read
    // cannot prove a change. Neither case may reuse the old observation.
    const changed: string[] = []
    const unavailable: string[] = []
    for (const row of inputs) {
      if (read(row, false)) continue
      const paths = cache.get(row.path) ? changed : unavailable
      paths.push(row.path)
    }
    if (changed.length || unavailable.length) {
      // A new observation may use the current files only if all runtime
      // dependencies are accounted for. Never extend the historical manifest.
      const currentFiles = unavailable.length ? undefined :
        inputs.map(f => ({ path: f.path, sha256: cache.get(f.path)!.digest }))
      const dependencyIssue = currentFiles && imports.issue(currentFiles)
      const simple = () => outputs.every(row => {
        const evidence = read(row, true)?.artifact
        if (!evidence || evidence.error || evidence.cases) return false
        const doc = evidence.doc
        return !runtimeArtifact(row.path, doc) &&
          !(doc && typeof doc === 'object' && ('format' in doc || 'run' in doc))
      })
      return {
        differences: { changed, unavailable }, currentFiles, dependencyIssue, simple,
        issue: unavailable.length
          ? '暂时读不到部分工程文件，请恢复工程访问后重新检查。'
          : '工程内容已变化，原实测仅供参考。请按当前版本复验。',
      }
    }
    const tests = new Set<string>()
    const docs = new Map<string, unknown>()
    let cases = 0
    let scopedCases = true
    for (const row of outputs) {
      const evidence = read(row, true)?.artifact
      if (!evidence) return { issue: '缺少原始实测文件或文件摘要已变化。请核对 ' + row.path }
      if (evidence.error) return { issue: evidence.error }
      if (evidence.cases) {
        const paths = evidence.cases.get(check.clause.toUpperCase())
        if (op.scope !== '本地交互' || !paths?.length || paths.some(p => !inputs.some(f => f.path === p)))
          return { issue: '运行报告未证明本条本地用例通过，请核对编号、受测文件和跳过项。' }
        if (paths.some(path => !check.files?.some(f => f.path === path))) scopedCases = false
        for (const path of paths) tests.add(path)
        cases += paths.length
      }
      docs.set(row.path, evidence.doc)
    }
    const active = outputs.some(f => runtimeArtifact(f.path, docs.get(f.path)))
    const omitted = !active && imports.issue(inputs, tests)
    // An incomplete historical declaration can surface even without a file
    // mismatch (for example, after upgrading dependency analysis). Only a
    // fresh measurement on a verified workspace may resolve that gap.
    const remeasure = (issue:string) => ({ issue, differences: {changed, unavailable},
      dependencyIssue:issue, currentFiles:inputs, simple:() => !cases && !active && !check.readings?.length &&
        ![...docs.values()].some(doc => doc && typeof doc === 'object' && ('format' in doc || 'run' in doc)) })
    if (omitted) return remeasure(omitted)
    const readings = check.readings ?? []
    // A missing readback holds this AC only, not every sibling in the export.
    if (check.readings?.length === 0 || readings.some(r => !matchesReading(docs.get(r.path), r)) ||
        new Set(readings.map(r => JSON.stringify([r.path, r.pointer]))).size !== readings.length)
      return { issue: '结构化读回缺失、重复或与原件不符。' }
    const pairs = outputs.filter(f => /\.yss-contract\.json$/i.test(f.path) ||
      /^yss-contract\//i.test(String((docs.get(f.path) as { format?: unknown } | undefined)?.format)))
    if (active && !pairs.length) return { issue: '运行记录缺少同次联调的契约原件。' }
    let paired: ReturnType<Pairing['verify']> | undefined
    let runtime: Runtime | undefined
    let contract: string | undefined
    if (pairs.length) {
      if (!pairing || op.scope !== '跨端联调' || pairs.length !== 1 || !op.peers?.length ||
          !readings.length || readings.some(r => r.path === pairs[0].path))
        return { issue: '联调原件须能对应双端工程与独立的业务读回。' }
      const pair = pairing.verify(docs.get(pairs[0].path), pairing.sources, inputs, outputs.filter(f => f !== pairs[0]),
        active ? { docs, readings, environment: op.environment, target: op.target } : undefined, pairing.carry)
      paired = pair
      if (!pair.digest) return { issue: pair.issue, changedPeer: pair.changed }
      contract = pair.digest
      runtime = pair.runtime
    } else if (op.peers?.length) {
      const issue = pairing ? peerWorkspaceIssue(pairing.sources, inputs) : '参与实测的工作区暂不可核实。'
      if (issue) return remeasure(issue)
    }
    return { peer: paired?.peer, deployment: paired?.deployment, scopedCases: scopedCases && cases > 0, verified: cases || readings.length ?
      { cases, readings: readings.length, contract, runtime } : undefined }
  }
}

type Operation = z.infer<typeof operation>
type Check = z.infer<typeof check>
const resultText = (value: string) => value.normalize('NFKC').replace(/[`*_]/g, '').trim()
  .replace(/\s+/g, ' ').replace(/[。.!！,，;；]+$/, '').trim()

// A verdict alone is not an observation. A visible business state such as
// “待确认提醒保留” describes the screen, not a pending test.
export function measured(value: string) {
  const text = resultText(value)
  if (!/[\p{L}\p{N}]/u.test(text) || '通过'.includes(text) || executionGap(text)) return false
  if (/^(?:本次|本条|本项)?(?:测试|验证|核对|检查|实测|执行|验收|复验|用例|断言)?(?:结果)?[: ]*(?:均已|全部|均|已)?(?:通过|完成|成功|正常|符合预期|OK|PASSED?)$/i.test(text)) return false
  if (/(?:^|[。;,\s])(?:仅做静态检查|仅静态检查|(?:未|没有)(?:实际)?(?:执行|验证|实测|测试)(?:本条|此项|该项|该场景|本场景|本用例|此场景|本次|过)?(?:$|[。;,\s]))/.test(text)) return false
  if (/^(?:待确认|待复核|待核实|失败|未通过)(?:提醒|提示|按钮|状态|标签|消息|通知|弹窗|记录|原因|文案|标识)/.test(text)) return true
  return !unobserved(text) && !/^(?:(?:执行|测试|实测|核对|验证|复验)?失败|未通过|待复核|待核实|待确认)/.test(text)
}

// Negative configuration statements are common in genuine service runs.
export function substitute(value: string) {
  const text = value.normalize('NFKC')
    .replace(/(?:未(?:使用|启用|开启)|不使用|没有使用|已关闭|关闭了|禁用|停用)\s*(?:MSW|mock(?:ed)?|模拟接口|模拟服务|测试替身)/gi, '')
    .replace(/(?:\bMSW\b|\bmock(?:ed)?\b|模拟接口|模拟服务|测试替身)\s*(?:已(?:禁用|关闭|停用)|未启用|[:=]?\s*(?:off|false|disabled)\b)/gi, '')
  return /模拟服务|模拟接口|纯组件|测试替身|替换为测试响应|\b(?:msw|mock(?:ed)?)\b|(?:未|没有)(?:接入|连接|调用|请求|使用)(?:真实|实际)?(?:后端|服务|接口)/i.test(text)
}

export function observationIssue(ac: ReaderClause, fact: SpecEvidence, item: Check, op: Operation) {
  const method = acceptanceMethod(ac)
  if (removed(ac) || method.kind !== 'measured' && method.kind !== 'both') return '请按本条要求另行核对验收方式与体验意见。'
  const needs = verificationNeeds(ac)
  if (needs.invalid || (needs.browser && op.scope !== '跨端联调') || (needs.service && op.scope === '本地交互') ||
      (needs.environment && op.target !== needs.environment) || (op.target && !op.environment.includes(op.target)) ||
      op.environment !== fact.environment) return '实测环境或验证范围与本条要求不一致。'
  if (op.scope !== '本地交互' && [fact.environment, fact.action, fact.observation, fact.limits].some(t => t && substitute(t)))
    return '缺少与本条要求一致的服务实测。'
  const seen = fact.observation.replace(/^通过[ ·，。]+/, '').trim()
  if (observationResult(fact) !== 'passed' || seen === fact.observation ||
      !fact.action || !fact.actor || !fact.scenario || !fact.at || !fact.limits ||
      fact.clauses.length !== 1 || fact.clauses[0] !== ac.id) return '缺少独立的操作、结果、人员、时间或适用边界。'
  if (!measured(seen) || resultText(seen) === resultText(expectedResult(ac) ?? ''))
    return '请核对本次实际观察，仅有结论或照录预期不能采信。'
  const expected = acceptanceChecks(ac).map(checkLabel)
  const points = item.points ?? []
  if (!expected.length || (expected.length > 1 || points.length) && (points.length !== expected.length ||
      new Set(points.map(p => checkLabel(p.observed))).size !== points.length ||
      points.some(p => !measured(p.observed) || resultText(p.expected) === resultText(p.observed) || !seen.includes(p.observed)) ||
      expected.some(name => !points.some(p => checkLabel(p.expected) === name))))
    return '本条仍有未单独核对的结果。'
}

// Legacy exports also mark counterexamples by kind, or use “未通过”.
// A successful negative-path test is not a failure merely because of its kind.
function needsRecheck(fact: SpecEvidence) {
  const result = observationResult(fact)
  if (result !== 'unverified') return result === 'failed'
  return /^(?:(?:测试|验收|核对|实测|复验)?未通过|(?:测试|实测|复验)失败)(?:$|[ ·，。:：])/.test(fact.observation) ||
    /^(?:原件标注 · )?(?:独立反例|反例|counterexample)$/i.test(fact.kind ?? '')
}

export function proofIndex(view: SpecReader, version = view.version) {
  const facts = new Map(view.evidence.map(f => [f.id, f]))
  const key = (project: string, record: string) => JSON.stringify([project, record])
  const index = new Map<string, SpecEvidence | null>()
  const byClause = new Map<string, SpecEvidence[]>()
  for (const fact of view.evidence) {
    if (fact.version !== version) continue
    const origin = projectRecord(fact)
    if (origin) {
      const id = key(origin.project, origin.record)
      index.set(id, index.has(id) ? null : fact)
    }
    if (fact.stages.includes('verification')) for (const clause of fact.clauses) {
      const rows = byClause.get(clause) ?? []
      rows.push(fact)
      byClause.set(clause, rows)
    }
  }
  function locate(project: string, file: string, item: Check) {
    const fact = index.get(key(project, item.recordId))
    const origin = fact && projectRecord(fact)
    if (fact && origin?.single && origin.file === file && origin.digest === item.sha256 &&
        fact.clauses.length === 1 && fact.clauses[0] === item.clause) return fact
  }
  function trace(fact: SpecEvidence, clause: string, now: string) {
    const time = timeOf(fact.at)
    if (!Number.isFinite(time) || time > Date.parse(now)) return
    const chain = new Map<string, string>()
    const visiting = new Set<string>()
    // A shared ancestor is valid. A cycle, future reference or missing link
    // cannot substantiate a later recheck, including when timestamps tie.
    function visit(row: SpecEvidence, until: number): boolean {
      const at = timeOf(row.at)
      if (!Number.isFinite(at) || at > until || visiting.has(row.id)) return false
      if (chain.has(row.id)) return true
      const origin = projectRecord(row)
      if (!origin || row.version !== version || index.get(key(origin.project, origin.record)) !== row ||
          (row.related?.length ?? 0) !== origin.references || visiting.size + chain.size >= 500) return false
      visiting.add(row.id)
      for (const id of row.related ?? []) {
        const target = facts.get(id)
        if (!target || !visit(target, at)) return false
      }
      visiting.delete(row.id)
      chain.set(row.id, origin.digest)
      return true
    }
    if (!visit(fact, time)) return
    const previous: { fact: string; at: string }[] = []
    for (const other of byClause.get(clause) ?? []) {
      if (other === fact) continue
      const at = timeOf(other.at)
      if (!Number.isFinite(at) || at >= time) return
      if (!needsRecheck(other)) continue
      if (!chain.has(other.id)) return
      previous.push({ fact: other.id, at: other.at! })
    }
    return { previous, chain: [...chain] }
  }
  return { locate, trace }
}
