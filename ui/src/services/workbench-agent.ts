import { apiRequest, type SpecView, type SourceDocument, type Stage } from './workbench'
import type { AgentHost, DshRuntimeStatus, JsonObject, PiCommandExecution, PiModel, PiRuntimeStatus } from './workbench-platform'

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
  id: string
  specId: string
  jobId: string
  host: AgentHost | 'codex'
  handoff?: AgentHandoff | null
  workspaceMode?: AgentWorkspaceMode
  snapshotError?: string
  readOnly?: boolean | null
  commandExecution?: PiCommandExecution
  projectAccess?: AgentProjectAccess[]
  hostSettings?: JsonObject
  updatedAt: string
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
export interface AgentModelOption extends PiModel {
  levels?: string[]
  displayName?: string
  custom?: boolean
}

export const getPiModels = (signal?: AbortSignal, host: AgentHost = 'pi', refresh = false) => {
  const query = new URLSearchParams()
  if (host !== 'pi') query.set('host', host)
  if (refresh) query.set('refresh', '1')
  const suffix = query.toString()
  return apiRequest<{ models: AgentModelOption[]; message?: string; configDir?: string; version?: string }>(`/api/agent/models${suffix ? `?${suffix}` : ''}`, { signal })
}

type RuntimeModel = { selectedModel?: PiModel }

function runtimeQuery({ selectedModel }: RuntimeModel, host: AgentHost, refresh = false) {
  const query = new URLSearchParams()
  if (host !== 'pi') query.set('host', host)
  if (refresh) query.set('refresh', '1')
  if (selectedModel) {
    query.set('selectedProvider', selectedModel.provider)
    query.set('selectedModel', selectedModel.id)
  }
  const params = query.toString()
  return params ? '?' + params : ''
}

export const getOpenCodeRuntime = (target: RuntimeModel, signal?: AbortSignal, refresh = false) =>
  apiRequest<import('./workbench-bots').BotRuntimeStatus>('/api/agent/runtime' + runtimeQuery(target, 'opencode', refresh), { signal })

export const getMiniMaxCodeRuntime = (target: RuntimeModel, signal?: AbortSignal, refresh = false) =>
  apiRequest<import('./workbench-bots').BotRuntimeStatus>('/api/agent/runtime' + runtimeQuery(target, 'mcode', refresh), { signal })

export const getPiRuntime = (target: RuntimeModel, signal?: AbortSignal, refresh = false) =>
  apiRequest<PiRuntimeStatus>('/api/agent/runtime' + runtimeQuery(target, 'pi', refresh), { signal })

export const getDshRuntime = (target: RuntimeModel, signal?: AbortSignal, refresh = false) =>
  apiRequest<DshRuntimeStatus>('/api/agent/runtime' + runtimeQuery(target, 'dsh', refresh), { signal })

export const getAgentRun = (id: string, signal?: AbortSignal) =>
  apiRequest<AgentRun>(`/api/agent/${encodeURIComponent(id)}`, { signal })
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
