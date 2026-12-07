import { apiRequest, stages } from '@/services/workbench'

export type TeamRole = 'view' | 'manage' | 'report' | 'accept' | 'admin' | 'origin'
export type TeamSource = { kind: 'file'; repository: string; path: string } |
  { kind: 'issue'; repository: string; number: number }
export type TeamProject = { id: string; title: string; repositories: string[]; permissions: TeamRole[] }
export type TeamSpec = { id: string; projectId: string; title: string; source: TeamSource }
export type OldRound = {
  kind: 'local' | 'git' | 'issue'; id: string; targetVersion: string; state: 'active' | 'ended' | 'unknown';
  coverage: 'all' | 'selected' | 'unknown'; items: string[]; steps: string[]; reference: string;
  url?: string; originProjectId?: string; originalRestricted?: boolean
}
export type TeamGoal = {
  scope: string; candidate: string; specDigest: string; autoClose: boolean;
  target: { kind: 'pending' | 'specHandoff' | 'localAcceptance' | 'merge' | 'environment'; reference?: string };
  steps: { id: string; repository: string; title: string; stage: string; assignee?: string; required: boolean }[];
  items: { id: string; step: string; rule: string; required: boolean; manual: boolean; originalRequired: boolean;
    evidenceKind: 'actual' | 'integration' | 'environment' }[];
  exclusions: { id: string; reason: string; source: string }[]
}
type Entry = { id: string; actor: string; at: string; delegatedBy?: string }
export type Evidence = {
  item: string; kind: 'actual' | 'integration' | 'environment' | 'simulation' | 'ci'; check: string;
  observation: string; result: 'pass' | 'fail'; reference: string; originalUrl?: string; originProjectId?: string;
  resolves?: string[]
}
export type Report = {
  kind: 'report'; operationId: string; projectId: string; roundId: string; goalVersion: string; step: string;
  candidate: string; state: 'doing' | 'done' | 'blocked'; summary: string; next?: string;
  evidence?: Evidence[]; bindingId?: string; historicalObservation?: boolean;
  endpoint?: { kind: string; reference: string; observation: string; source: string; originalUrl?: string; originProjectId?: string }
}
type Decision = Entry & { input: { decision: 'accept' | 'return'; goalVersion: string; reason: string; source: string }; evidence: string[] }
type Outcome = Entry & { kind: 'closed' | 'cancelled' | 'corrected' | 'restored'; reason: string; source?: string; endpointReport?: string }
export type RoundSummary = {
  id: string; revision: number; goalVersion: string; status: string; acceptance: { passed: number; total: number };
  blockers: string[]; stages: { stage: string; completed: number; total: number }[]
}
export type TeamRound = {
  id: string; active: boolean; revision: number;
  goal: Entry & { version: string; value: TeamGoal };
  versions: (Entry & { version: string; reason: string; value: TeamGoal })[];
  outcomes: Outcome[];
  reports: (Entry & { attribution: string; input: Report & { endpoint?: { originalRestricted?: boolean } } })[];
  decisions: Decision[];
  bindings: (Entry & { step: string; source: string })[];
  invalidations: (Entry & { reason: string; source: string; reportId: string })[];
  conflicts: (Entry & { state: string; observed: OldRound; verified?: OldRound; reason?: string; source?: string })[];
  progress: {
    status: string; canClose: boolean; blockers: string[]; acceptance: { passed: number; total: number };
    endpointReport?: string; stages: RoundSummary['stages']; steps: (TeamGoal['steps'][number] & { state: string; next?: string })[];
    items: (TeamGoal['items'][number] & { state: string; passed: boolean; itemVersion: string; decision?: Decision;
      evidence: (Omit<Evidence, 'item'> & { reportId: string; originalRestricted?: boolean })[] })[]
  }
}
export type TeamDetail = {
  spec: TeamSpec; round: TeamRound | null; permissions: TeamRole[];
  acceptanceScope?: string[]; legacy?: OldRound[];
  history: { id: string; active: boolean; revision: number; goal: string; openedAt: string; outcome?: Outcome }[]
}
export type TeamLocation = { state: 'found' | 'unopened' | 'ambiguous'; permissions: TeamRole[]; legacy?: OldRound[];
  spec?: TeamSpec; candidates?: TeamSpec[] }
type Read<T> = { freshness: 'online' | 'cached'; readAt: string; value: T; accountId?: string }
export type LocalTeam = {
  configured: boolean; accountId?: string; projects?: TeamProject[]; projectId?: string; freshness?: Read<unknown>['freshness']; readAt?: string;
  value?: TeamLocation;
  local?: { source: TeamSource; title: string; specDigest?: string; sourceDigest?: string; candidate: string;
    dirty: boolean; sourceProblem?: string; equivalentSpecDigests?: string[];
    active: boolean; oldCandidates: OldRound[]; clauses: { id: string; rule: string }[] };
}
export type PendingReport = {
  action: Report; savedAt: string; state: 'saved' | 'unknown' | 'review' | 'accepted';
  message?: string; canSubmit?: boolean;
}
export type TeamReceipt = { operationId: string; actor: string; recordId: string; revision?: number; roundId?: string; specId?: string }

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
export const teamReceipt = (project: string, operation: string) =>
  api<TeamReceipt | null>('/receipts/' + encodeURIComponent(project) + '/' + encodeURIComponent(operation))
export const teamStatus: Record<string, string> = {
  todo: '待办', doing: '进行中', blocked: '阻塞', done: '已完成', cancelled: '已取消',
  passed: '已通过', awaitingAcceptance: '待签收', returned: '已退回', failed: '未通过',
  review: '待复核', missing: '缺少适用凭证', ownershipPending: '归属待核对',
}
export const teamStageName = (stage: string) => stages[stage as keyof typeof stages] ?? stage
export const teamStages = Object.entries(stages).filter(([id]) => id !== 'unmarked')
export const teamTargets: Record<TeamGoal['target']['kind'], string> = {
  pending: '待明确', specHandoff: '规格交接', localAcceptance: '本地验收', merge: '合并指定分支', environment: '指定环境验收',
}

