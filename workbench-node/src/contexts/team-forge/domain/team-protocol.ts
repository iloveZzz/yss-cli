import { z } from 'zod'
import { sha256, WorkbenchError } from '../../../protocol.js'
import { lifecycleStages } from '../../../protocol.js'

export const id = z.string().min(1).max(100).regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/)
// A migration may discard only unequivocal workflow-only messages.
export const progressMarker = /^(?:该?步骤)?(?:已?完成(?:步骤)?|进行中|已?开始|已?阻塞|done|doing|blocked|completed)[。.!！]?$/i
const note = z.string().trim().min(1).max(4000)
export const digest = z.string().regex(/^[a-f0-9]{64}$/)
export const candidate = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/)
export const roles = z.enum(['view', 'manage', 'report', 'accept', 'admin', 'origin', 'decide'])
export type Role = z.infer<typeof roles>
const repo = z.string().min(3).max(512).regex(/^[a-z0-9.-]+(?::[0-9]+)?\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+$/)
  .refine(value => !value.split('/').some(part => ['.', '..'].includes(part)))
const path = z.string().min(1).max(1024).refine(value =>
  !/[\u0000-\u001f\u007f\\]/.test(value) && value.split('/').every(part => part && !['.', '..'].includes(part)))
const reference = z.string().max(1600).transform(value => value.trim()).refine(value => {
  const url = URL.parse(value)
  return !!url && ['https:', 'http:'].includes(url.protocol) &&
    !url.username && !url.password && !url.search && !url.hash
})
const httpOriginalOrigin = z.string().max(256).refine(value => {
  const url = URL.parse(value)
  return url?.protocol === 'http:' && url.origin === value
}, 'HTTP 原件来源须填写完整源地址。')
export const source = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('file'), repository: repo, path }).strict(),
  z.object({ kind: z.literal('issue'), repository: repo, number: z.int().positive() }).strict(),
])
export const locator = z.object({ projectId: id, source, title: note.optional(), specDigest: digest.optional(), sourceDigest: digest.optional() }).strict()
export type Locator = z.infer<typeof locator>

export const grant = z.object({
  accountId: id, roles: z.array(roles).max(7),
  acceptance: z.array(id).max(200).optional(),
}).strict().refine(input => input.roles.length === 0 || input.roles.includes('view'), '项目角色须包含查看权限。')
export type Grant = z.infer<typeof grant>
// The server operator explicitly identifies each readable file. No repository scan,
// path supplied by an HTTP caller or document-controlled redirect is permitted.
const root = z.string().min(1).max(2048)
const specSource = z.object({
  id, title: note, source, root: root.optional(),
  versions: z.array(z.object({ version: id, path, sha256: digest.optional() }).strict()
    .refine(row => row.sha256 || digest.safeParse(row.version).success)).max(500).default([]),
}).strict()
const evidenceSource = z.object({
  specId: id, originProjectId: id, repository: repo, root, path,
  readers: z.array(id).max(1000).optional(),
  actor: id.optional(),
}).strict()

export const configuration = z.object({
  accounts: z.array(z.object({ id, tokenHash: digest, delegatedBy: id.optional() }).strict()).min(1).max(1000),
  projects: z.array(z.object({
    id, title: note, repositories: z.array(repo).min(1).max(200), grants: z.array(grant).max(1000),
    specSources: z.array(specSource).max(5000).default([]),
    evidenceSources: z.array(evidenceSource).max(5000).default([]),
    retireSpecRecords: z.boolean().default(false),
    httpOriginalOrigins: z.array(httpOriginalOrigin).max(32).default([]),
  }).strict()).min(1).max(200),
}).strict()
export type Configuration = z.infer<typeof configuration>
export type Account = Configuration['accounts'][number]

const terminal = z.enum(['pending', 'specHandoff', 'localAcceptance', 'merge', 'environment'])
const itemScope = z.array(id).min(1).max(200).refine(rows => new Set(rows).size === rows.length, '条目不能重复。')
const coverage = z.object({
  kind: z.enum(['spec', 'commission']), source: note, specDigest: digest,
  required: z.array(id).max(200), problems: z.array(note).max(200).optional(),
}).strict()
const itemPath = path.refine(value => {
  const range = /#L([1-9]\d*)-L([1-9]\d*)$/.exec(value)
  return !value.includes('#L') || !!range && range.index > 0 && value.indexOf('#L') === range.index &&
    Number.isSafeInteger(+range[2]) && +range[1] <= +range[2]
}, '条目路径应为相对路径或带起止行的相对路径。')
export const goalSchema = z.object({
  scope: note, specDigest: digest, candidate, coverage: coverage.optional(),
  target: z.object({ kind: terminal, reference: note.optional() }).strict(),
  steps: z.array(z.object({
    id, stage: z.enum(lifecycleStages), repository: repo, title: note, assignee: id.optional(),
    required: z.boolean().default(true), dependsOn: z.array(id).max(79).optional(),
  }).strict()).min(1).max(80),
  items: z.array(z.object({
    id, step: id, rule: note, conditionDigest: digest.optional(), required: z.boolean().default(true), manual: z.boolean().default(true),
    mode: z.enum(['objective', 'experience', 'mixed', 'unknown']).optional(), uncertain: z.boolean().optional(),
    frRefs: z.array(id).max(200).optional(), paths: z.array(itemPath).max(200).optional(),
    dependsOn: z.array(id).max(199).optional(),
    originalRequired: z.boolean().default(false),
    evidenceKind: z.enum(['actual', 'integration', 'environment']).default('actual'), environment: note.optional(),
  }).strict()).max(200),
  exclusions: z.array(z.object({ id, reason: note, source: note }).strict()).max(200).default([]),
  autoClose: z.boolean().default(true),
}).strict().superRefine((goal, ctx) => {
  const stepIds = new Set(goal.steps.map(step => step.id))
  const itemIds = new Set(goal.items.map(item => item.id))
  if (stepIds.size !== goal.steps.length || itemIds.size !== goal.items.length ||
    goal.items.some(item => !stepIds.has(item.step)) ||
    new Set(goal.exclusions.map(item => item.id)).size !== goal.exclusions.length ||
    goal.exclusions.some(item => !itemIds.has(item.id))) {
    ctx.addIssue({ code: 'custom', message: '步骤、验收项和排除项需要唯一编号和有效归属。' })
  }
  if (['merge', 'environment'].includes(goal.target.kind) && !goal.target.reference) {
    ctx.addIssue({ code: 'custom', message: '请明确目标分支或指定环境。' })
  }
  const dependencies = new Map(goal.steps.map(step => [step.id, step.dependsOn ?? []]))
  const checked = new Set<string>()
  const visiting = new Set<string>()
  function validStep(key: string): boolean {
    if (checked.has(key)) return true
    const parents = dependencies.get(key)
    if (!parents || visiting.has(key) || new Set(parents).size !== parents.length) return false
    visiting.add(key)
    if (!parents.every(validStep)) return false
    visiting.delete(key)
    checked.add(key)
    return true
  }
  if (!goal.steps.every(step => validStep(step.id))) {
    ctx.addIssue({ code: 'custom', message: '步骤依赖必须指向已采用的上游步骤，不能重复或循环依赖。' })
  }
  const active = goal.items.filter(item => !goal.exclusions.some(row => row.id === item.id))
  dependencies.clear()
  checked.clear()
  visiting.clear()
  for (const item of active) {
    const parents = goal.steps.find(step => step.id === item.step)?.dependsOn ?? []
    if (new Set(item.dependsOn).size !== (item.dependsOn?.length ?? 0)) {
      ctx.addIssue({ code: 'custom', message: '条目依赖不能重复。' })
    }
    dependencies.set(item.id, [...new Set([...(item.dependsOn ?? []),
      ...active.filter(row => parents.includes(row.step)).map(row => row.id)])])
  }
  if (!active.every(item => validStep(item.id))) {
    ctx.addIssue({ code: 'custom', message: '条目依赖必须指向本轮适用的条目，不能重复或循环依赖。' })
  }
  if (goal.items.some(row => (row.mode === 'mixed' || row.mode === 'experience') && !row.manual ||
    row.mode === 'objective' && row.manual)) {
    ctx.addIssue({ code: 'custom', message: '验收方式与人工签收约定不一致。' })
  }
})
export type Goal = z.infer<typeof goalSchema>

export const oldRoundSchema = z.object({
  kind: z.enum(['local', 'git', 'issue']), id,
  state: z.enum(['active', 'ended', 'unknown']), targetVersion: id,
  coverage: z.enum(['all', 'selected', 'unknown']),
  items: z.array(id).max(200).default([]), steps: z.array(id).max(80).default([]),
  reference: note, url: reference.optional(), originProjectId: id.optional(),
}).strict().refine(row => row.coverage !== 'selected' || row.items.length + row.steps.length > 0, '部分覆盖需要可核对的条目或步骤。')
export type OldRound = z.infer<typeof oldRoundSchema>

export const managedArtifactKind = z.enum(['patch', 'verifierLog', 'ciLog'])
export type ManagedArtifactKind = z.infer<typeof managedArtifactKind>

export const managedArtifactRef = z.object({
  digest,
  kind: managedArtifactKind,
  name: z.string().trim().min(1).max(256),
  byteLength: z.int().nonnegative(),
}).strict()
export type ManagedArtifactRef = z.infer<typeof managedArtifactRef>

export const deliveryArtifactFile = z.object({
  path,
  kind: z.enum(['added', 'modified', 'removed', 'renamed']),
  previousPath: path.optional(),
  beforeMode: z.int().nonnegative().optional(),
  afterMode: z.int().nonnegative().optional(),
}).strict()

export const deliveryExternalLink = z.object({
  kind: z.enum(['mr', 'pr', 'ci', 'other']).default('other'),
  label: note.optional(),
  originalUrl: reference,
  originProjectId: id.optional(),
}).strict()

export const deliveryArtifactSchema = z.object({
  repository: repo,
  baselineHead: z.string().regex(/^[a-f0-9]{40}$/),
  losslessTreeOid: candidate,
  frozenDigest: digest,
  files: z.array(deliveryArtifactFile).max(500),
  patchArtifact: managedArtifactRef.optional(),
  logArtifacts: z.array(managedArtifactRef).max(30).default([]),
  externalLinks: z.array(deliveryExternalLink).max(16).default([]),
}).strict()
export type DeliveryArtifact = z.infer<typeof deliveryArtifactSchema>

// candidate identifies the round's planned baseline. The actually tested delivery may
// change many times without a goal amendment. An absent input list is not an empty list.
const deliveredVersion = z.object({ repository: repo, version: candidate }).strict()
export const evidenceBasis = deliveredVersion.extend({
  inputs: z.array(deliveredVersion).max(199), component: digest.optional(), environment: note.optional(),
}).strict().refine(value => new Set([value.repository, ...value.inputs.map(row => row.repository)]).size ===
  value.inputs.length + 1, '交付版本和输入必须按仓库唯一标明。')
export type EvidenceBasis = z.infer<typeof evidenceBasis>

export const handoffOriginSchema = z.object({
  roundId: id,
  step: id,
  reportId: id,
  originalActor: id,
  patchDigest: digest,
}).strict()
export type HandoffOrigin = z.infer<typeof handoffOriginSchema>

const evidence = z.object({
  kind: z.enum(['actual', 'integration', 'environment', 'simulation', 'ci']),
  check: note, observation: note, result: z.enum(['pass', 'fail']),
  environment: note.optional(),
  reference: note, originalUrl: reference.optional(), originProjectId: id.optional(),
  managedArtifacts: z.array(digest).max(16).default([]),
  resolves: z.array(id).max(30).default([]),
}).strict()
export const itemEvidence = evidence.extend({ item: id })
const impact = z.object({
  independent: z.array(z.object({
    step: id, items: z.array(id).min(1).max(200).optional(), source: note, reason: note,
  }).strict()).max(80),
}).strict()
export const endpointEvidence = z.object({
  kind: terminal.exclude(['pending']), reference: note, observation: note,
  source: note, originalUrl: reference.optional(), originProjectId: id.optional(),
}).strict()
const round = { roundId: id, goalVersion: id }
const current = { ...round, revision: z.int().positive() }
const base = { operationId: id, projectId: id }
const action = z.discriminatedUnion('kind', [
  z.object({ ...base, kind: z.literal('grant'), grant }).strict(),
  z.object({ ...base, kind: z.literal('open'), source, title: note, goal: goalSchema, sourceDigest: digest.optional(),
    distinctSource: note.optional(), legacy: z.array(oldRoundSchema).max(30).default([]) }).strict(),
  z.object({ ...base, ...current, kind: z.literal('alias'), source, specDigest: digest, sourceDigest: digest.optional(), reference: note }).strict(),
  z.object({ ...base, ...current, kind: z.literal('goal'), goal: goalSchema, reason: note,
    impact: impact.optional(), resolveHolds: z.array(id).max(80).optional() }).strict(),
  z.object({ ...base, ...current, kind: z.literal('hold'), reason: note, source: note,
    steps: z.array(id).max(80), items: itemScope.optional() }).strict(),
  z.object({ ...base, ...current, kind: z.literal('declareChange'), reason: note, source: note,
    steps: z.array(id).max(80), items: itemScope.optional(), goal: goalSchema.optional(), supersedes: itemScope.optional() }).strict(),
  z.object({ ...base, ...current, kind: z.literal('resolveHold'), holdId: id, reason: note, source: note }).strict(),
  z.object({ ...base, ...round, kind: z.literal('bindWork'), step: id, candidate, source: note, items: itemScope.optional() }).strict(),
  z.object({ ...base, ...round, kind: z.literal('report'), step: id, candidate,
    items: itemScope.optional(), basis: evidenceBasis.optional(),
    state: z.enum(['doing', 'done', 'blocked']), summary: note, next: note.optional(), bindingId: id.optional(),
    historicalObservation: z.boolean().default(false),
    evidence: z.array(itemEvidence).max(30).default([]),
    endpoint: endpointEvidence.optional(),
    deliveryArtifact: deliveryArtifactSchema.optional(),
    handoffOrigin: handoffOriginSchema.optional(),
  }).strict(),
  z.object({ ...base, ...round, kind: z.literal('decision'), item: id, itemVersion: digest,
    decision: z.enum(['accept', 'return']), reason: note, source: note,
    checkedOriginals: z.array(id).max(30).default([]) }).strict(),
  z.object({ ...base, ...current, kind: z.literal('legacy'), legacy: oldRoundSchema }).strict(),
  z.object({ ...base, ...current, kind: z.literal('resolveLegacy'), legacy: oldRoundSchema,
    resolution: z.enum(['redirect', 'resume']), reason: note, source: note }).strict(),
  z.object({ ...base, ...current, kind: z.enum(['cancel', 'close', 'restore']), reason: note, source: note }).strict(),
  z.object({ ...base, ...current, kind: z.literal('invalidate'), reportId: id, item: id.optional(),
    reason: note, source: note, wrongResult: z.boolean().optional() }).strict(),
  z.object({ ...base, ...current, kind: z.literal('reverify'), candidate, evidence: itemEvidence, basis: evidenceBasis.optional() }).strict(),
])
export const parseAction = (value: unknown): TeamAction => action.parse(value)
export type TeamAction = z.infer<typeof action>
export type ReportInput = Extract<TeamAction, { kind: 'report' }>
export type DecisionInput = Extract<TeamAction, { kind: 'decision' }>
export type LegacyInput = Extract<TeamAction, { kind: 'resolveLegacy' }>

export function sourceKey(value: Locator['source']): string {
  return JSON.stringify(value.kind === 'file'
    ? [value.repository, value.kind, value.path]
    : [value.repository, value.kind, value.number])
}

// Object property order is independent of transport and client JSON serialization.
export function fingerprint(value: unknown): string {
  function canonical(node: unknown): unknown {
    if (Array.isArray(node)) return node.map(canonical)
    if (node && typeof node === 'object') {
      return Object.fromEntries(Object.entries(node).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
        .map(([key, child]) => [key, canonical(child)]))
    }
    return node
  }
  return sha256(JSON.stringify(canonical(value)))
}

export function conflict(message: string, context: Record<string, string> = {}): never {
  throw new WorkbenchError('CONFLICT', message, 409, context)
}

export function inaccessible(): never {
  throw new WorkbenchError('NOT_FOUND', '无法查看该团队来源，请核对当前账号及项目授权。', 404)
}


export function retiredTeamWorkflow(): never {
  throw new WorkbenchError('NOT_IMPLEMENTED', '团队规格进度与轮次操作已停用。请在原工程或验收渠道记录实际结果。', 410)
}

export const jobCheck = z.object({ projectId: id, specId: id, proof: digest }).strict()

// An existing Bot job presents its original immutable task coordinates. The
// retained proof reveals neither the old workflow nor a reusable credential.
export function jobProof(input: {
  projectId: string, specId: string, roundId: string, bindingId: string, accountId: string,
  goalVersion: string, candidate: string, repository: string, step: string,
  specDigest: string, items: readonly string[],
}) {
  return fingerprint({ ...input, items: [...input.items].sort() })
}
