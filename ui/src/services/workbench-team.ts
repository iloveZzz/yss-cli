import { apiRequest, stages } from '@/services/workbench'

export type TeamRole = 'view' | 'manage' | 'report' | 'accept' | 'admin' | 'origin' | 'decide'
export type TeamSource = { kind: 'file'; repository: string; path: string } |
  { kind: 'issue'; repository: string; number: number }
export type TeamProject = { id: string; title: string; repositories: string[]; permissions: TeamRole[] }
export type TeamSpec = { id: string; projectId: string; title: string; source: TeamSource }
export type OldRound = {
  kind: 'local' | 'git' | 'issue'; id: string; targetVersion: string; state: 'active' | 'ended' | 'unknown';
  coverage: 'all' | 'selected' | 'unknown'; items: string[]; steps: string[]; reference: string;
  url?: string; originProjectId?: string; originalRestricted?: boolean
}
export type AcceptanceMode = 'objective' | 'experience' | 'mixed' | 'unknown'
export type TeamCoverage = { kind: 'spec' | 'commission'; source: string; specDigest: string; required: string[]; problems?: string[] }
export type TeamClause = {
  id: string; rule: string; conditionDigest?:string; line?: number; frRefs?: string[]; group?: string; groupTitle?: string
  mode?: AcceptanceMode; manual?: boolean; evidenceKind?: 'actual' | 'integration' | 'environment'
  uncertain?: boolean; dependsOn?: string[]
}
export type TeamTask = { kind: 'decision' | 'adopt' | 'review' | 'blocked' | 'close'; id: string; title: string; source?: string; item?: string }
export type TeamGoal = {
  coverage?: TeamCoverage
  scope: string; candidate: string; specDigest: string; autoClose: boolean;
  target: { kind: 'pending' | 'specHandoff' | 'localAcceptance' | 'merge' | 'environment'; reference?: string };
  steps: { id: string; repository: string; title: string; stage: string; assignee?: string; required: boolean; dependsOn?: string[] }[];
  items: { id: string; step: string; rule: string; required: boolean; manual: boolean; originalRequired: boolean;
    conditionDigest?:string; mode?: AcceptanceMode; uncertain?: boolean; dependsOn?: string[]; frRefs?: string[]; paths?: string[]
    evidenceKind: 'actual' | 'integration' | 'environment'; environment?: string }[];
  exclusions: { id: string; reason: string; source: string }[]
}
type Entry = { id: string; actor: string; at: string; delegatedBy?: string }
export type ManagedArtifactRef = {
  digest?: string
  kind: 'patch' | 'verifierLog' | 'ciLog'
  name: string
  byteLength: number
  restricted?: boolean
}
export type DeliveryArtifact = {
  repository: string
  baselineHead: string
  losslessTreeOid: string
  frozenDigest: string
  files: { path: string; kind: 'added' | 'modified' | 'removed' | 'renamed'; previousPath?: string; beforeMode?: number; afterMode?: number }[]
  patchArtifact?: ManagedArtifactRef
  logArtifacts: ManagedArtifactRef[]
  externalLinks: { kind: string; label?: string; originalUrl?: string; originalRestricted?: boolean }[]
  artifactsRestricted?: boolean
}
export type HandoffOrigin = {
  roundId: string; step: string; reportId: string; originalActor: string; patchDigest: string
}
export type Evidence = {
  item: string; kind: 'actual' | 'integration' | 'environment' | 'simulation' | 'ci'; check: string;
  environment?: string; observation: string; result: 'pass' | 'fail'; reference: string; originalUrl?: string; originProjectId?: string;
  managedArtifacts?: string[]; resolves?: string[]
}
export type DeliveredVersion = { repository: string; version: string }
export type EvidenceBasis = DeliveredVersion & { inputs: DeliveredVersion[]; component?: string; environment?: string }
export type Report = {
  items?: string[]; basis?: EvidenceBasis
  kind: 'report'; operationId: string; projectId: string; roundId: string; goalVersion: string; step: string;
  candidate: string; state: 'doing' | 'done' | 'blocked'; summary: string; next?: string;
  evidence?: Evidence[]; bindingId?: string; historicalObservation?: boolean;
  deliveryArtifact?: DeliveryArtifact; handoffOrigin?: HandoffOrigin;
  endpoint?: { kind: string; reference: string; observation: string; source: string; originalUrl?: string; originProjectId?: string }
}
type Decision = Entry & { input: { item: string; decision: 'accept' | 'return'; goalVersion: string; reason: string; source: string }; evidence: string[] }
type Outcome = Entry & { method?: 'automatic' | 'authorized'; kind: 'closed' | 'cancelled' | 'corrected' | 'restored'; reason: string; source?: string; endpointReport?: string }
export type TeamImpact = {
  independent: { step: string; source: string; reason: string; items?: string[] }[]
}
export type TeamHold = Entry & {
  declaration?: boolean; items?: string[]; goal?: TeamGoal
  steps: string[]; reason: string; source: string; resolution?: Entry & { reason: string; source: string }
}
export type TeamAcceptance = { passed: number; total: number; pending?: number; toSign?: string[] }
export type RoundSummary = {
  tasks?: TeamTask[]; active?: boolean; closedAt?: string; specDigest?: string
  id: string; revision: number; goalVersion: string; status: string; acceptance: TeamAcceptance;
  blockers: string[]; stages: { stage: string; completed: number; total: number }[]
}
export type TeamRound = {
  id: string; active: boolean; revision: number; acceptancePolicy?: 'evidence'; basisPolicy?: 'delivery';
  goal: Entry & { version: string; value: TeamGoal };
  versions: (Entry & { version: string; reason: string; value: TeamGoal })[];
  outcomes: Outcome[]; holds?: TeamHold[];
  reports: (Entry & { attribution: string; invalidated?: boolean; input: Report & { endpoint?: { originalRestricted?: boolean } } })[];
  decisions: Decision[];
  bindings: (Entry & { step: string; source: string })[];
  invalidations: (Entry & { reason: string; source: string; reportId: string })[];
  conflicts: (Entry & { state: string; observed: OldRound; verified?: OldRound; reason?: string; source?: string })[];
  progress: {
    tasks?: TeamTask[]; gaps?: string[]
    deliveries?: (DeliveredVersion & { reportId: string })[]
    status: string; canClose: boolean; blockers: string[]; acceptance: TeamAcceptance;
    endpointReport?: string; stages: RoundSummary['stages']; steps: (TeamGoal['steps'][number] & { state: string; next?: string; independentFrom?: string[] })[];
    items: (TeamGoal['items'][number] & { state: string; passed: boolean; gaps?: string[]; independentFrom?: string[]; returnedHasNewEvidence?: boolean; itemVersion: string; decision?: Decision;
      evidence: (Omit<Evidence, 'item'> & { reportId: string; originalRestricted?: boolean })[] })[]
  }
}
export type TeamItem = TeamRound['progress']['items'][number]
export function waitingForSignoff(item: TeamItem) {
  return !item.passed && !item.uncertain && item.mode !== 'unknown' && (item.state === 'awaitingAcceptance' ||
    (item.state === 'returned' && item.returnedHasNewEvidence === true))
}
export function canSignItem(detail: TeamDetail, item: TeamItem) {
  const round = detail.round
  return !!round?.active && detail.permissions.includes('accept') &&
    (!detail.acceptanceScope || detail.acceptanceScope.includes(item.id)) &&
    (!round.progress.acceptance.toSign || round.progress.acceptance.toSign.includes(item.id)) &&
    waitingForSignoff(item)
}
export type TeamRoundSummary = {
  title: string; specId: string; id: string; number?: number; label: string; active: boolean; revision: number
  version: string; online: boolean; canAdopt: boolean; readAt: string; scope: string; pending: number; exclusions: TeamGoal['exclusions']
  acceptance: TeamAcceptance; steps: TeamRound['progress']['steps']; holds: TeamHold[]
  tasks?: TeamTask[]; waitingForOthers?: boolean; canManage?: boolean; review: string[]; toSign: string[]; returned: string[]; blockers: string[]
}
export type TeamDetail = {
  spec: TeamSpec; round: TeamRound | null; permissions: TeamRole[];
  acceptanceScope?: string[]; legacy?: OldRound[];
  history: { id: string; active: boolean; revision: number; goal: string; openedAt: string; outcome?: Outcome }[]
}
export type TeamLocation = { state: 'found' | 'unopened' | 'ambiguous'; permissions: TeamRole[]; legacy?: OldRound[];
  spec?: TeamSpec; candidates?: TeamSpec[] }
type Read<T> = { freshness: 'online' | 'cached'; readAt: string; value: T; accountId?: string; delegatedBy?: string | null }
export type LocalTeam = {
  configured: boolean; delegatedBy?: string | null; accountId?: string; projects?: TeamProject[]; projectId?: string; freshness?: Read<unknown>['freshness']; readAt?: string;
  value?: TeamLocation;
  local?: { source: TeamSource; title: string; specDigest?: string; sourceDigest?: string; candidate: string;
    dirty: boolean; sourceProblem?: string; equivalentSpecDigests?: string[];
    scope?: string; coverage?: TeamCoverage; clauseProblems?: string[]; ambiguousItems?: string[]
    active: boolean; oldCandidates: OldRound[]; clauses: TeamClause[] };
}
export type PendingReport = {
  action: Report; savedAt: string; state: 'saved' | 'unknown' | 'review' | 'accepted';
  message?: string; canSubmit?: boolean; receipt?: TeamReceipt
}
export type TeamReceipt = { gaps?: string[]; operationId: string; actor: string; recordId: string; revision?: number; roundId?: string; specId?: string }

export const teamId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, '0')).join('')
const api = <T>(path: string, body?: unknown, signal?: AbortSignal) =>
  apiRequest<T>('/api/team' + path, { body, signal, trackIntent: false })
const params = (values: Record<string, string>) => '?' + new URLSearchParams(values)
export const teamConfig = (signal?: AbortSignal) => api<{ configured: boolean }>('/config', undefined, signal)
export const teamProjects = (signal?: AbortSignal) => api<Read<{ items: TeamProject[]; accountId: string }>>('/projects', undefined, signal)
export const teamList = (q: string, project?: string, signal?: AbortSignal) =>
  api<Read<{ total: number; items: (TeamSpec & { round: RoundSummary | null })[] }>>('/specs' + params(project ? { q, project } : { q }), undefined, signal)
export const localTeam = (specId: string, project?: string, signal?: AbortSignal) =>
  api<LocalTeam>('/local/' + encodeURIComponent(specId) + (project ? params({ project }) : ''), undefined, signal)
export const teamDetail = (specId: string, round?: string, signal?: AbortSignal) =>
  api<Read<TeamDetail>>('/specs/' + encodeURIComponent(specId) + (round ? params({ round }) : ''), undefined, signal)
export const teamAction = (body: object, localSpecId?: string) =>
  api<TeamReceipt>(localSpecId ? '/local/' + encodeURIComponent(localSpecId) + '/open' : '/actions', body)
export const teamLegacy = (body: object) => api<TeamReceipt>('/legacy', body)
export const teamPending = (spec: string, project: string, signal?: AbortSignal) =>
  api<PendingReport[]>('/pending' + params({ spec, project }), undefined, signal)
export const saveTeamReport = (spec: string, action: Report) => api<PendingReport>('/report/save', { spec, action })
export const submitTeamReport = (spec: string, project: string, operation: string) =>
  api<PendingReport>('/report/submit', { spec, project, operation })
export type TeamSecretFinding = { artifactName: string; line: number; rule: string; preview: string }
export type TeamManagedArtifactPreview = {
  kind: 'patch' | 'verifierLog' | 'ciLog'; id: string; name: string; digest: string | null; byteLength: number
  limitBytes: number; oversize: boolean; losslessAvailable?: boolean; findings: TeamSecretFinding[]
  relativizedReplacements?: number; previewText?: string; included: boolean; evidenceId?: string; itemId?: string
}
export type TeamReportDraftPreview = {
  deliveryId: string; frozenId: string; projectId: string; teamSpecId: string; roundId: string; goalVersion: string
  stepId: string; bindingId: string | null; repository: string; baselineHead: string; losslessTreeOid: string | null
  frozenDigest: string; worktreeDrifted: boolean; autoReviewWarning: string | null
  patch: TeamManagedArtifactPreview; logs: TeamManagedArtifactPreview[]
  items: { itemId: string; outcome: 'pass' | 'fail' | 'missing'; evidenceKind: string; originalRequired: boolean
    missingOriginalWarning: boolean; managedArtifacts: string[]; originalUrl?: string; resolves: string[]; check: string; observation: string }[]
  canSubmitWithSelectedArtifacts: boolean; blockingReasons: string[]
}
export const teamArtifactText = (project: string, digest: string, signal?: AbortSignal) =>
  api<{ digest: string; kind: string; byteLength: number; text: string }>(`/projects/${encodeURIComponent(project)}/artifacts/${encodeURIComponent(digest)}?format=json`, undefined, signal)
export const teamAbandonPending = (spec: string, project: string, operation: string) =>
  api<{ abandoned: boolean; operationId: string }>('/report/abandon', { spec, project, operation })
export const teamConvertHistorical = (spec: string, project: string, operation: string) =>
  api<{ originalOperationId: string; historicalOperationId: string; pending: PendingReport }>('/report/historical', { spec, project, operation })
export const teamPreviewDeliveryDraft = (deliveryId: string, frozenId: string, body?: { includePatch?: boolean; excludedLogIds?: string[] }) =>
  api<TeamReportDraftPreview>(`/deliveries/${encodeURIComponent(deliveryId)}/frozen/${encodeURIComponent(frozenId)}/draft`, body ?? {})
export const teamSubmitDeliveryDraft = (deliveryId: string, frozenId: string, body: object) =>
  api<{ operationId: string; pending: PendingReport; preview: TeamReportDraftPreview }>(`/deliveries/${encodeURIComponent(deliveryId)}/frozen/${encodeURIComponent(frozenId)}/submit`, body)
export const teamRebindDeliveryGoal = (deliveryId: string) =>
  api<{ binding: unknown }>(`/deliveries/${encodeURIComponent(deliveryId)}/rebind`, {})
export const teamExitDeliveryReadOnly = (deliveryId: string) =>
  api<{ binding: unknown }>(`/deliveries/${encodeURIComponent(deliveryId)}/exit-readonly`, {})
export const teamDraftFromReturn = (localSpecId: string, body: { teamSpecId: string; roundId: string; stepId: string; reportId?: string }) =>
  api<{ readOnlyStart: true; specId: string; teamBinding: Record<string, string>; returnedOrigin: Record<string, unknown>; suggestedDraft: { goal: string; deliverable: string; items: string[]; implementProjectId: string | null; assistantId: string | null; paths: string[] } }>(`/local/${encodeURIComponent(localSpecId)}/return-draft`, body)
export const teamInitHandoff = (body: object) =>
  api<{ deliveryId: string; bindingId: string; handoffOrigin: HandoffOrigin }>('/handoff', body)
export const teamReceipt = (project: string, operation: string) =>
  api<TeamReceipt | null>('/receipts/' + encodeURIComponent(project) + '/' + encodeURIComponent(operation))
export const teamStatus: Record<string, string> = {
  todo: '待办', doing: '进行中', blocked: '阻塞', done: '已完成', cancelled: '已取消',
  passed: '已通过', awaitingAcceptance: '待签收', returned: '已退回', failed: '未通过',
  partial: '部分暂停', proofPending: '验收方式待核对', uncertain: '验收方式待核对', impactPending: '影响待核对', review: '待复核', missing: '缺少适用凭证', ownershipPending: '归属待核对',
}
export const teamStageName = (stage: string) => stages[stage as keyof typeof stages] ?? stage
export const teamStages = Object.entries(stages).filter(([id]) => id !== 'unmarked')
export const teamTargets: Record<TeamGoal['target']['kind'], string> = {
  pending: '待明确', specHandoff: '规格交接', localAcceptance: '本地验收', merge: '合并指定分支', environment: '指定环境验收',
}


export function nextTeamAction(team: TeamRoundSummary): { label: string; item?: string; task?: string } {
  if (!team.online) return { label: '核对最近团队结果' }
  if (team.tasks?.length) return { label: team.tasks[0]!.title, item: team.tasks[0]!.item, task: team.tasks[0]!.id }
  if (team.review.length) return { label: team.review[0] + ' 证据待复核', item: team.review[0] }
  if (!team.active) return { label: team.label === '已完成' ? '查看本轮结案依据' : '查看原轮记录' }
  if (team.holds.some(hold => hold.goal) && team.canManage) return { label: '核对并纳入本轮变化' }
  if (team.holds.some(hold => !hold.goal) && team.canAdopt) return { label: '决定本轮变化' }
  if (team.toSign.length) return { label: team.toSign.length + ' 项待你签收', item: team.toSign[0] }
  if (team.holds.length) return { label: team.holds[0]?.goal ? '等待管理员纳入' : '等待负责人决定' }
  if (team.returned.length) return { label: '按原操作复验', item: team.returned[0] }
  if (team.pending || team.waitingForOthers) return { label: '等待获准验收人签收' }
  return { label: team.blockers.length ? '核对本轮条件' : '查看交付终点' }
}

export function evidenceBasis(input: EvidenceBasis, repository: string): EvidenceBasis {
  return {
    repository, version: input.version, inputs: input.inputs,
    component: input.component || undefined, environment: input.environment || undefined,
  }
}
