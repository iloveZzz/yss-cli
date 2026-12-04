import { ApiError, apiRequest, type SpecView, type SourceDocument, type SpecRecord, type Stage } from './workbench'
import { requestId, terminalJob, type AgentHost, type GrokRuntimeStatus, type JobRecord, type JsonObject, type LocalProjectCheckout, type LocalProjectTaskAction,
  type LocalProjectTaskJob, type PiCommandExecution, type PiModel, type PiRuntimeStatus, type PiThinkingLevel } from './workbench-platform'
import type { Verification } from './workbench-read'
export type AgentWorkspaceMode = 'direct' | 'isolated'
export type ProjectAccessMode = 'read' | 'edit' | 'execute'
export interface AgentProjectAccess {
  projectId: string
  mode: ProjectAccessMode
  expectedHead: string
  expectedRootPath?: string
  expectedBranch?: string | null
}
export interface AgentContinuationSource {
  runId: string
  jobId: string
}
export interface AgentHandoff {
  source: AgentContinuationSource
  digest: string
  context: string
}
export interface AgentHandoffPreview extends AgentHandoff {
  sourceTitle: string
  sourceHost: AgentHost
  targetHost: AgentHost
}
export interface AgentAction {
  available: boolean
  reason: string | null
  reasonCode?: string | null
}
export interface AgentRoundActions {
  viewHistory: AgentAction
  continueSameSpec: AgentAction
}
export interface NativeForkPreview {
  state: 'available' | 'blocked' | 'unsupported'
  reasonCode?: string
  message?: string
  digest?: string
  model?: PiModel
  projectIds?: string[]
}
export interface AgentContinuation extends AgentContinuationSource {
  prompt: string
  projectIds: string[]
  workspaces: { projectIds: string[]; branch: string | null; head: string }[]
  summary?: AgentContinuationSummary
  summaryDigest?: string
  nativeFork?: NativeForkPreview
}
export type AgentContinuationPreview = Omit<AgentContinuation, 'prompt'> & { originalPrompt?: string }
interface AgentContinuationSummary {
  status: string
  errorCode?: string | null
  goalVersion?: string | null
  specDigest?: string | null
  lifecycleStage?: Stage | null
  projects: { projectId: string; branch?: string | null; head?: string | null; frozenPaths?: string[] | null }[]
  ciJob?: { projectId: string; jobId: number; sha: string; status?: string | null } | null
  localTasks: { projectId: string; jobId: string; action: string; status: string; exitCode?: number | null }[]
  responseIds: string[]
  gaps: string[]
}
export interface AgentContinuationDraftInput extends AgentContinuationSource {
  expectedContinuationDigest: string
  expectedModel: PiModel
  projectIds: string[]
  notes: string
}
export interface AgentContinuationDraftPreview {
  input: { systemPrompt: string; prompt: string }
  previewDigest: string
}
export type AgentCiMode = 'reproduce' | 'compare'
export interface AgentCiJob {
  projectId: string
  linkId: string
  jobId: number
  mode: AgentCiMode
  expectedSha: string
}
export interface AgentCiEvidence extends AgentCiJob {
  sha: string
  name?: string
  url?: string
  traceStatus?: string
  localHead?: string
  localBranch?: string | null
}
export interface AgentCiPreview {
  projectId: string
  linkId: string
  jobId: number
  sha: string
  pipelineId: number
  name: string
  status: string
  url: string
}

export interface FileDescriptor {
  sha256: string
  size: number
  mode: number
}
export interface AgentFile {
  projectId: string
  gitRoot: string
  path: string
  workspacePath: string
  initial: FileDescriptor | null
  baseline: FileDescriptor | null
  result: FileDescriptor | null
  current: FileDescriptor | null
  conflict: boolean
  pending: boolean
  accepted: boolean
  contentMatches: boolean
  binary: boolean
  initialText?: string
  resultText?: string
  currentText?: string
  reviewedBefore?: string | null
  reviewedBeforeDescriptor?: FileDescriptor | null
  reviewedBeforeKnown?: boolean
  acceptedReviewToken?: string | null
}
export interface AgentDiff {
  runId: string
  jobId: string
  historical: boolean
  workspaceMode?: AgentWorkspaceMode
  reviewToken: string
  gitBaselines: Record<string, GitBaseline>
  files: AgentFile[]
}
export type AgentFileSummary = Omit<AgentFile, 'binary' | 'initialText' | 'resultText' | 'currentText' | 'reviewedBefore'>
export type AgentDiffSummary = Omit<AgentDiff, 'files'> & { files: AgentFileSummary[]; bindingRevision?: number }
export interface AgentRoundFileChange {
  projectId: string
  path: string
  kind: 'added' | 'removed' | 'modified'
  lineChanges: { additions: number; deletions: number } | null
  source?: 'agent' | 'unknown' | 'isolated' | 'accepted'
  canReview?: boolean
}
export interface AgentDiffHunk {
  side: 'initial' | 'current'
  oldStart: number
  newStart: number
  oldLines: string[]
  newLines: string[]
}
export interface AgentDiffFile extends AgentFile {
  hunks: AgentDiffHunk[]
  hunksTruncated: boolean
}
export interface GitBaseline {
  head: string
  branch: string | null
  indexDigest: string
  gitDir: string
  gitDirIdentity: { volume: number; index: number }
  commonDir: string
  commonDirIdentity: { volume: number; index: number }
}
export interface AgentBinding {
  projectIds: string[]
  previousRoot: string
  root: string
  rootIdentity: { volume: number; index: number }
  projectPrefixes: Record<string, string>
  gitBaseline: GitBaseline
}
export interface AgentBindingPreview {
  runId: string
  previewToken: string
  bindings: AgentBinding[]
}
export interface AgentBindingResult {
  runId: string
  status: 'rebound'
  bindings: AgentBinding[]
  rebindId: string
}
export interface AgentRun {
  lifecycleStage?: Stage | null
  goalVersion?: string | null
  specDigest?: string | null
  id: string
  specId: string
  prompt: string
  projectIds: string[]
  status: string
  jobId: string
  host: AgentHost | 'codex'
  handoff?: AgentHandoff | null
  workspaceMode?: AgentWorkspaceMode
  snapshotError?: string
  readOnly?: boolean | null
  commandExecution?: PiCommandExecution
  projectAccess?: AgentProjectAccess[]
  canEditQueuedProjects?: boolean
  continuationSource?: AgentContinuationSource
  nativeForkSource?: AgentContinuationSource
  ciJob?: AgentCiEvidence
  canResume: boolean
  resumeIssue?: string
  resumeReason?: string
  actions?: { resumeNative: AgentAction }
  recoveryJobId?: string
  recoveryRunId?: string
  rebindings?: { id: string; createdAt: string; previousAppliedFiles: { projectId: string; path: string; acceptedAt: string }[] }[]
  threadId?: string
  turnId?: string
  hostSettings?: JsonObject
  workspaces: unknown[]
  answers: unknown[]
  appliedFiles: unknown[]
  createdAt: string
  updatedAt: string
}
export function canRecoverGrokPreparation(run?: AgentRun, job?: JobRecord): run is AgentRun {
  return !!run && !!job && run.jobId === job.id && run.resumeReason === 'grokSessionNotStarted' &&
    terminalJob(job.status) && job.status !== 'completed' && !job.agentStartedAt &&
    !job.agentDispatchUncertain && !run.handoff && !run.continuationSource && !run.nativeForkSource && !!run.prompt.trim()
}
export interface AgentGoalExpectation {
  version: string | null
  canceled: boolean
}
export interface AgentStart {
  sharedLifecycle?: boolean
  localAcceptanceSpecDigest?: string
  host?: AgentHost
  expectedRuntimeIdentity?: string
  handoff?: AgentHandoff & { confirmation?: string }
  lifecycleStage?: Stage
  expectedGoalVersion?: string
  goalExpectation?: AgentGoalExpectation
  specId: string
  prompt: string
  projectIds?: string[]
  projectAccess?: AgentProjectAccess[]
  expectedRepositoryKeys?: Record<string, string | null>
  grokEditGrant?: { checkout: string; useDefault: boolean }
  dshEditGrant?: { checkout: string; useDefault: boolean }
  continuationSource?: AgentContinuationSource
  expectedContinuationDigest?: string
  nativeForkSource?: AgentContinuationSource & { expectedForkDigest: string }
  ciJob?: AgentCiJob
  resumeRunId?: string
  expectedJobId?: string
  citations?: ReviewCitation[]
  selectedModel?: PiModel
  thinkingLevel?: PiThinkingLevel
  readOnly?: boolean
  expectedModel?: PiModel
  allowCommands?: boolean
  commandExecution?: PiCommandExecution
  hostExecutionConfirmed?: boolean
}
export interface RunActivity {
  runId: string
  jobId: string
  stage: Stage
  goalVersion: string
  specDigest: string
  status: string
  projectIds: string[]
  readOnly: boolean | null
  resultAvailable: boolean
  acceptance: {
    projectId: string
    status: 'writing' | 'accepted' | 'noWrite' | 'failed' | 'needsVerification'
  }[]
}

export function loadSpecRunActivities(
  specId: string, goalVersion: string, specDigest: string, signal?: AbortSignal
) {
  const scope = new URLSearchParams({ goalVersion, specDigest })
  return apiRequest<{ items: RunActivity[] }>(`/api/specs/${encodeURIComponent(specId)}/activity?${scope}`, { signal })
}
export interface ReviewCitation {
  reviewToken: string
  projectId: string
  path: string
  side: 'initial' | 'result'
  startLine: number
  endLine: number
  note: string
}
export interface ReviewExcerpt extends ReviewCitation {
  jobId: string
  snippet: string
  runId?: string
  bindingRevision?: number
}
export interface PiQueueEntry {
  id: string
  prompt: string
  citations: ReviewCitation[]
  readOnly: boolean
  goalVersion?: string | null
  dispatching: boolean
  jobId?: string | null
}
export interface PiQueue {
  runId: string
  version: number
  pausedReason: string | null
  lastJobId: string
  items: PiQueueEntry[]
}
export interface PiQueueDraft {
  version: number
  clientId?: string
  prompt: string
  citations?: ReviewCitation[]
  readOnly: boolean
  expectedGoalVersion?: string
}
const queuePath = (run: string) => `/api/agent/${encodeURIComponent(run)}/queue`
export const getPiQueueReceipt = (run: string, body: PiQueueDraft) =>
  apiRequest<{ found: boolean; matches: boolean | null }>(`${queuePath(run)}/receipt`, { body })
export const getPiQueue = (run: string, signal?: AbortSignal) =>
  apiRequest<PiQueue>(queuePath(run), { signal })
export const putPiQueueItem = (run: string, body: PiQueueDraft, itemId?: string) =>
  itemId
    ? apiRequest<PiQueue>(`${queuePath(run)}/${encodeURIComponent(itemId)}`, { method: 'PATCH', body })
    : apiRequest<PiQueue>(queuePath(run), { body })
export const removePiQueueItem = (run: string, itemId: string, version: number) =>
  apiRequest<PiQueue>(`${queuePath(run)}/${encodeURIComponent(itemId)}`, { method: 'DELETE', body: { version } })
export const resumePiQueue = (run: string, version: number, confirmDirectEdit = false) =>
  apiRequest<PiQueue>(`${queuePath(run)}/resume`, { body: { version, confirmDirectEdit } })
export interface AgentAttention {
  kind: 'recovery' | 'question' | 'answerFailed' | 'interrupted' | 'failed' | 'review'
  activityId?: number
  status?: string
}
export interface AgentSummary {
  host?: AgentHost | 'codex' | null
  id: string
  jobId: string
  title: string
  status: string
  updatedAt: string
  attention: AgentAttention[]
  workspaceMode?: AgentWorkspaceMode
  snapshotError?: string
  pendingFiles: number | null
  hasSnapshot: boolean
  hasAcceptance: boolean
  deleteIssue?: string | null
  reviewError?: string
  reviewTargets: [string, string][]
}
export interface AgentProject {
  id: string
  name: string
  rootPath: string
  active: boolean
}
export interface AgentProjectCandidate extends AgentProject {
  status: 'ready' | 'inactive' | 'unavailable'
  branch: string | null
  head: string | null
  repositoryKey?: string | null
  repositoryGroupKey?: string | null
  readOnly?: boolean
  homeIdentityMismatch?: boolean
}
export interface AgentHomeEntry {
  id: string
  projectId: string | null
  projectIds: string[]
  status: 'ready' | 'inactive' | 'unbound' | 'unavailable' | 'mismatch' | 'stale'
  name?: string
  rootPath?: string
}
export interface AgentProjects {
  projects: AgentProjectCandidate[]
  grokEditDefault?: boolean
  grokEditCheckout?: string | null
  homes: { id: string; root: string; name?: string | null; sourcePath: string; stale: boolean; sourceUnavailable?: boolean; entries: AgentHomeEntry[] }[]
}
export interface AgentWorkspace {
  spec: SpecRecord
  sourceError: string | null
  projects: AgentProject[]
  sessions: AgentSummary[]
}
export interface AgentSessionPage extends AgentWorkspace {
  verification: Verification
  verificationError: string | null
  goalExpectation?: AgentGoalExpectation | null
  stageBinding: { goalVersion: string; specDigest: string; stages: Stage[]; primaryStage: Stage | null } | null
  total: number
  attentionTotal: number
  version: string
  nextCursor: string | null
  selectedSession?: AgentSummary | null
}
export type AcceptanceDisposition = 'applied' | 'noWrite' | 'rolledBack' | 'recoveryRequired'
  | 'committedPendingCleanup' | 'unverified' | 'verified' | 'writing'
export interface AcceptanceReport {
  projectId: string
  jobId?: string
  root: string
  disposition: AcceptanceDisposition
  status?: string
  transaction?: { id?: string; operations: number }
  error?: { message: string }
  verificationError?: string
  observed?: { path: string; matchesResult: boolean; matchesBefore: boolean }[]
}
export interface AgentAcceptance {
  jobId?: string
  attemptId?: string | null
  notReceived?: boolean
  projects: AcceptanceReport[]
  refreshError?: { message: string } | null
}
type PiRunTarget = Pick<AgentStart, 'resumeRunId' | 'selectedModel'>
export const piModelKey = (model: PiModel) => JSON.stringify([model.provider, model.id])

export interface AgentModelOption extends PiModel {
  displayName?: string
  custom?: boolean
}

export const getPiModels = (signal?: AbortSignal, host: AgentHost = 'pi', refresh = false) =>
  apiRequest<{ models: AgentModelOption[]; message?: string }>(host === 'pi' ? '/api/agent/models'
    : '/api/agent/models?host=' + host + (refresh ? '&refresh=1' : ''), { signal })

function runtimeQuery({ resumeRunId, selectedModel }: PiRunTarget, host: AgentHost, refresh = false) {
  const query = new URLSearchParams()
  if (host !== 'pi') query.set('host', host)
  if (refresh) query.set('refresh', '1')
  if (resumeRunId) query.set('resumeRunId', resumeRunId)
  if (selectedModel) {
    query.set('selectedProvider', selectedModel.provider)
    query.set('selectedModel', selectedModel.id)
  }
  const params = query.toString()
  return params ? '?' + params : ''
}

interface AgentRuntimeAction {
  state: 'available' | 'requiresCheck' | 'notApplicable'
  reason: string | null
}

interface AgentRuntimeActions {
  projectScope: 'workspace' | 'primaryProject'
  nativeResume: AgentRuntimeAction
  nativeFork: AgentRuntimeAction
  sandboxCommands: AgentRuntimeAction
  hostCommands: AgentRuntimeAction
  readProject: AgentRuntimeAction
  editProject: AgentRuntimeAction
}

export type AgentRuntimeView<T> = T & { actions?: AgentRuntimeActions }

export const getPiRuntime = (target: PiRunTarget, signal?: AbortSignal) =>
  apiRequest<AgentRuntimeView<PiRuntimeStatus>>('/api/agent/runtime' + runtimeQuery(target, 'pi'), { signal })

export const getGrokRuntime = (target: PiRunTarget, signal?: AbortSignal, refresh = false) =>
  apiRequest<AgentRuntimeView<GrokRuntimeStatus>>('/api/agent/runtime' + runtimeQuery(target, 'grok', refresh), { signal })

export const getDshRuntime = (target: PiRunTarget, signal?: AbortSignal, refresh = false) =>
  apiRequest<AgentRuntimeView<import('./workbench-platform').DshRuntimeStatus>>('/api/agent/runtime' + runtimeQuery(target, 'dsh', refresh), { signal })

type HandoffConfirmationInput = AgentHandoff & Pick<AgentStart, 'thinkingLevel' | 'expectedRepositoryKeys' | 'commandExecution'> & {
  host: AgentHost
  expectedRuntimeIdentity: string
  expectedModel: PiModel
  projectAccess: AgentProjectAccess[]
}
export function confirmAgentHandoff(specId: string, body: HandoffConfirmationInput, signal?: AbortSignal) {
  return apiRequest<{ confirmation: string }>(`/api/specs/${encodeURIComponent(specId)}/agent-handoff`, { body, signal })
}

export function getAgentHandoff(specId: string, { runId, jobId }: AgentContinuationSource, host: AgentHost, signal?: AbortSignal) {
  const query = new URLSearchParams({ runId, jobId, host })
  return apiRequest<AgentHandoffPreview>(`/api/specs/${encodeURIComponent(specId)}/agent-handoff?${query}`, { signal })
}

export const testPiConnection = (expectedModel: PiModel, target: PiRunTarget, signal?: AbortSignal) =>
  apiRequest<{ connected: boolean }>('/api/agent/test-model', {
    body: { expectedModel, ...target },
    signal
  })
export const startAgent = (value: AgentStart, id: string = requestId()) =>
  apiRequest<JobRecord>('/api/agent/start', { body: { ...value, requestId: id } })
export const admitAgent = (value: AgentStart, id: string = requestId()) =>
  apiRequest<JobRecord>('/api/agent/start?admission=async', {
    body: { ...value, requestId: id },
    trackIntent: false
  })
export const getAgentProjects = (specId: string, signal?: AbortSignal) =>
  apiRequest<AgentProjects>(`/api/specs/${encodeURIComponent(specId)}/agent-projects`, { signal })
export const setGrokEditDefault = (specId: string, body: { checkout: string; enabled: boolean }) =>
  apiRequest<{ enabled: boolean }>(`/api/specs/${encodeURIComponent(specId)}/agent-projects/grok-edit-default`, { body })
export function getAgentContinuation(specId: string, source: AgentContinuationSource, signal?: AbortSignal) {
  const query = new URLSearchParams({ runId: source.runId, jobId: source.jobId })
  return apiRequest<AgentContinuation>(`/api/specs/${encodeURIComponent(specId)}/agent-continuation?${query}`, { signal })
}
function continuationDraftPath(specId: string) {
  return `/api/specs/${encodeURIComponent(specId)}/agent-continuation/draft`
}
export const previewAgentContinuationDraft = (specId: string, input: AgentContinuationDraftInput, signal: AbortSignal) =>
  apiRequest<AgentContinuationDraftPreview>(continuationDraftPath(specId), { body: { ...input, previewOnly: true }, signal })
export const generateAgentContinuationDraft = (
  specId: string, input: AgentContinuationDraftInput, expectedPreviewDigest: string, signal: AbortSignal
) => apiRequest<{ draft: string }>(continuationDraftPath(specId), {
  body: { ...input, expectedPreviewDigest }, signal, retryUncertain: false
})
export const previewAgentCiJob = (
  specId: string, body: { projectId: string; linkId: string; jobRef: string }, signal?: AbortSignal
) => apiRequest<AgentCiPreview>(`/api/specs/${encodeURIComponent(specId)}/agent-ci-job/preview`, { body, signal })
export const getAgentRun = (id: string, signal?: AbortSignal) =>
  apiRequest<AgentRun>(`/api/agent/${encodeURIComponent(id)}`, { signal })
export const getAgentWorkspace = (specId: string, signal?: AbortSignal) =>
  apiRequest<AgentWorkspace>(`/api/specs/${encodeURIComponent(specId)}/agent-sessions`, { signal })
type SessionFilters = { search: string; attention: boolean; runId?: string }

function getAgentSessionPage(
  specId: string,
  filters: SessionFilters,
  signal: AbortSignal,
  cursor?: string,
  limit?: number
) {
  const query = new URLSearchParams({ compact: '1' })
  if (filters.search) query.set('q', filters.search)
  if (filters.attention) query.set('attention', '1')
  if (filters.runId) query.set('runId', filters.runId)
  if (cursor) query.set('cursor', cursor)
  if (limit) query.set('limit', String(limit))
  return apiRequest<AgentSessionPage>(`/api/specs/${encodeURIComponent(specId)}/agent-sessions?${query}`, { signal })
}

export async function readAgentSessionPage(
  specId: string,
  filters: SessionFilters,
  visibleCount: number,
  signal: AbortSignal,
  previous?: AgentSessionPage
) {
  async function read(cursor?: string, limit?: number) {
    signal.throwIfAborted()
    const page = await getAgentSessionPage(specId, filters, signal, cursor, limit)
    if (page.spec.id !== specId) throw new Error('会话列表与规格不一致')
    return page
  }

  function combine(first: AgentSessionPage, next: AgentSessionPage) {
    if (first.version !== next.version) throw new ApiError('会话列表已更新', 409)
    const seen = new Set(first.sessions.map((session) => session.id))
    return { ...next, sessions: [...first.sessions, ...next.sessions.filter((session) => !seen.has(session.id))] }
  }

  const cursor = previous?.nextCursor
  if (cursor) {
    try {
      return { page: combine(previous, await read(cursor)), restarted: false }
    } catch (cause) {
      if (signal.aborted || !(cause instanceof ApiError) || cause.status !== 409) throw cause
    }
  }

  const count = Math.max(visibleCount, 20)
  let page = await read(undefined, count > 20 ? Math.min(count, 100) : undefined)
  while (page.nextCursor && page.sessions.length < visibleCount) {
    const next = await read(page.nextCursor, Math.min(visibleCount - page.sessions.length, 100))
    if (next.nextCursor === page.nextCursor) throw new Error('会话分页未前进，请重试')
    page = combine(page, next)
  }
  return { page, restarted: !!cursor }
}

export const getAgentRounds = (id: string, signal?: AbortSignal) =>
  apiRequest<{ rounds: JobRecord[]; snapshotJobIds?: string[]; roundCiJobs?: Record<string, AgentCiEvidence>; roundActions?: Record<string, AgentRoundActions>; roundPreviews?: Record<string, string> }>(
    `/api/agent/${encodeURIComponent(id)}/rounds`, { signal }
  )
export interface LocalProjectTaskInput {
  projectId: string
  directory: string
  action: LocalProjectTaskAction
  expectedJobId: string
  expectedCheckout?: LocalProjectCheckout
  requestId: string
}
export const agentLocalTasksPath = (id: string) => `/api/agent/${encodeURIComponent(id)}/local-tasks`
export const getAgentLocalTasks = (id: string, signal?: AbortSignal) =>
  apiRequest<{ items: LocalProjectTaskJob[] }>(agentLocalTasksPath(id), { signal })
export const startAgentLocalTask = (id: string, body: LocalProjectTaskInput) =>
  apiRequest<LocalProjectTaskJob>(agentLocalTasksPath(id), { body, retryUncertain: false, persistInBrowser: true })
export const deleteAgentSession = (id: string, expectedJobId: string) =>
  apiRequest<{ deleted: boolean; runId: string }>(`/api/agent/${encodeURIComponent(id)}`, {
    method: 'DELETE', body: { expectedJobId }
  })
export const getAgentDiff = (id: string, jobId?: string, signal?: AbortSignal) =>
  apiRequest<AgentDiff>(`/api/agent/${encodeURIComponent(id)}/diff${jobId ? `?jobId=${encodeURIComponent(jobId)}` : ''}`, { signal })
export function getAgentDiffSummary(id: string, jobId: string, signal?: AbortSignal) {
  const query = new URLSearchParams({ compact: '1', jobId })
  return apiRequest<AgentDiffSummary>(`/api/agent/${encodeURIComponent(id)}/diff?${query}`, { signal })
}
export interface AgentRoundFileOutcome {
  jobId: string
  files: AgentRoundFileChange[]
  basis?: 'pending' | 'frozen'
  reason?: string | null
  writeFailures?: { path?: string | null; reason?: string | null }[]
}
export function getAgentRoundFileChanges(id: string, jobId: string, signal?: AbortSignal) {
  const query = new URLSearchParams({ jobId })
  return apiRequest<AgentRoundFileOutcome>(
    `/api/agent/${encodeURIComponent(id)}/diff/changes?${query}`, { signal }
  )
}
export function getAgentDiffFile(
  id: string, jobId: string, reviewToken: string, file: Pick<AgentFileSummary, 'projectId' | 'path'>,
  full: boolean, signal?: AbortSignal
) {
  const query = new URLSearchParams({ jobId, reviewToken, projectId: file.projectId, path: file.path })
  if (full) query.set('full', '1')
  return apiRequest<AgentDiffFile>(`/api/agent/${encodeURIComponent(id)}/diff/file?${query}`, { signal })
}
export const getAgentAcceptance = (id: string, attemptId?: string, signal?: AbortSignal) =>
  apiRequest<AgentAcceptance | null>(
    `/api/agent/${encodeURIComponent(id)}/acceptance${attemptId ? `?attemptId=${encodeURIComponent(attemptId)}` : ''}`,
    { signal }
  )
export const verifyAgentAcceptance = (id: string, jobId: string, attemptId?: string) =>
  apiRequest<AgentAcceptance | null>(`/api/agent/${encodeURIComponent(id)}/verify-acceptance`, { body: { jobId, attemptId } })
export const getAgentBindingPreview = (id: string) =>
  apiRequest<AgentBindingPreview>(`/api/agent/${encodeURIComponent(id)}/rebind-preview`)
export const rebindAgent = (id: string, previewToken: string) =>
  apiRequest<AgentBindingResult>(`/api/agent/${encodeURIComponent(id)}/rebind`, {
    body: { previewToken }
  })
export const acceptAgentFiles = (id: string, reviewToken: string, files: AgentFileSummary[], jobId?: string, attemptId?: string) =>
  apiRequest<AgentAcceptance>(`/api/agent/${encodeURIComponent(id)}/accept`, {
    body: {
      reviewToken,
      jobId,
      attemptId,
      files: files.map((file) => ({
        projectId: file.projectId,
        path: file.path,
        expectedCurrent: file.current,
        expectedResult: file.result,
        // Callers collect explicit confirmation before passing a conflicting file.
        approveConflict: file.conflict
      }))
    }
  })

const roundQuery = (jobId?: string) => jobId ? `?jobId=${encodeURIComponent(jobId)}` : ''
export const getAgentSpecView = (runId: string, specId: string, jobId?: string) =>
  apiRequest<SpecView>(
    `/api/agent/${encodeURIComponent(runId)}/specs/${encodeURIComponent(specId)}/view${roundQuery(jobId)}`
  )
export const loadAgentSource = (runId: string, specId: string, signal?: AbortSignal, jobId?: string) =>
  apiRequest<SourceDocument>(
    `/api/agent/${encodeURIComponent(runId)}/specs/${encodeURIComponent(specId)}/source${roundQuery(jobId)}`,
    { signal }
  )
export const loadAgentDocument = (
  runId: string,
  specId: string,
  path: string,
  signal?: AbortSignal,
  jobId?: string
) =>
  apiRequest<SourceDocument>(`/api/agent/${encodeURIComponent(runId)}/document${roundQuery(jobId)}`, {
    body: { specId, path },
    signal
  })
export const prepareAgentPreview = (
  runId: string,
  specId: string,
  target: string,
  signal?: AbortSignal,
  jobId?: string
) =>
  apiRequest<{ url: string; message: string }>(`/api/agent/${encodeURIComponent(runId)}/preview${roundQuery(jobId)}`, {
    body: { specId, target },
    signal
  })
