import {
  apiRequest,
  sessionHeaders,
  ApiError,
  expired,
  type Action,
  type AgentRequest,
  type ChangeEvent,
  type ContentView,
  type QuestionView,
  type QueryResult,
  type WorkQuery
} from './workbench'
import type { AgentHost, ExecutableAgentHost } from '@yss/protocol'
import type { AgentContinuationSource, AgentProjectAccess, ReviewExcerpt } from './workbench-agent'

export type { AgentHost, ExecutableAgentHost }
export const defaultAgentHost: ExecutableAgentHost = 'pi'
export const executableAgentHosts: readonly ExecutableAgentHost[] = ['pi', 'dsh', 'mcode', 'opencode']
export const isControlledBotHost = (host: unknown): host is 'mcode' | 'opencode' => host === 'mcode' || host === 'opencode'
export const isExecutableAgentHost = (host: unknown): host is ExecutableAgentHost => host === 'pi' || host === 'dsh' || isControlledBotHost(host)
export const agentHostLabels: Record<AgentHost | 'codex', string> = {
  pi: 'Pi', grok: 'Grok Build', dsh: 'DeepSeek Harness', mcode: 'MiniMax Code', opencode: 'OpenCode', codex: 'Codex'
}
export const isWorkspaceAgent = (host: unknown): host is AgentHost => host === 'grok' || isExecutableAgentHost(host)
export function agentPhaseLabel(phase: PiPhase, host: AgentHost) {
  if (phase === 'checkRuntime') return '正在检查 ' + agentHostLabels[host] + ' 和模型'
  if (phase === 'promptAccepted') return agentHostLabels[host] + ' 已接收请求'
  return piPhaseLabels[phase]
}
export function agentRoundHost(job: JobRecord, fallback: AgentHost | 'codex' = 'pi') {
  return job.agentHost ?? fallback
}

export type JsonObject = Record<string, unknown>
export type PiCommandExecution = 'host' | 'sandbox'
export const piPhaseLabels = {
  verifyScope: '正在核对规格与工程',
  checkRuntime: '正在检查 Pi 和模型',
  prepareWorkspace: '正在准备工作区',
  promptAccepted: 'Pi 已接收请求',
  finalizeArtifacts: '正在整理本轮成果'
} as const
export type PiPhase = keyof typeof piPhaseLabels
export const piCommandExecutionLabels: Record<PiCommandExecution, string> = {
  host: '本机终端命令', sandbox: '隔离离线命令'
}
export const piCommandPermissionLabels: Record<PiCommandExecution, string> = {
  host: '在本机运行命令', sandbox: '在隔离环境中运行离线命令'
}
export type LocalProjectTaskAction = 'test' | 'build'
export interface LocalProjectCheckout {
  rootPath: string
  head: string
  branch: string | null
}
export interface LocalProjectTask {
  runId: string
  sourceJobId: string
  projectId: string
  directory: string
  action: LocalProjectTaskAction
  expectedCheckout?: LocalProjectCheckout
}
export interface JobRecord {
  id: string
  agentRunId?: string
  agentSpecId?: string
  agentStartedAt?: string
  agentHost?: AgentHost | 'codex' | null
  agentSelection?: { provider?: string; model?: string; thinkingLevel?: PiThinkingLevel } | null
  agentDispatchUncertain?: boolean | null
  agentHandoffSource?: AgentContinuationSource | null
  handoffSubmitted?: string | null
  piPhase?: PiPhase
  piPhaseAt?: string
  commandExecution?: PiCommandExecution
  kind: string
  title: string
  status: string
  requestId: string
  roots: string[]
  createdAt: string
  updatedAt: string
  result: unknown | null
  error: { code: string; message: string; path?: string | null; context?: JsonObject } | null
  localProjectTask?: LocalProjectTask
}
export type LocalProjectTaskJob = JobRecord & {
  localProjectTask: LocalProjectTask
  result: {
    exitCode: number | null
    terminationSignal?: CommandTerminationSignal
    artifactPaths: string[]
    nodeVersion?: string
    pnpmVersion?: string
  } | null
}
export interface JobEvent {
  id: number
  jobId: string
  kind: string
  payload: unknown
  createdAt: string
}
export interface DraftRecord<T = JsonObject> {
  id: string
  editorSessionId: string
  targetType: string
  targetId: string
  baseToken: string
  base: T
  payload: T
  revision: number
  updatedAt: string
}
export interface EditableTarget<T = JsonObject> {
  token: string
  values: T
  question?: QuestionView
}
export interface PageResult<T> {
  total: number
  items: T[]
}
export interface PiModel {
  displayName?: string
  provider: string
  id: string
  input?: Array<'text' | 'image'>
  vision?: 'supported' | 'text_only' | 'unknown'
  contextWindow?: number | null
  inputLimits?: {
    maxRequestBytes?: number
    images?: {
      maxPerMessage?: number
      minEdge?: number
      maxAspectRatio?: number
      maxBytesPerImage?: number
      maxPixels?: number
    }
  }
}
export type PiThinkingLevel = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'
export const piThinkingLabels: Record<PiThinkingLevel, string> = {
  off: '关闭', minimal: '最低', low: '低', medium: '中', high: '高', xhigh: '超高', max: '最高'
}
export interface RuntimeCapability {
  state: 'available' | 'blocked' | 'unsupported'
  reason: string | null
  reasonCode?: string | null
  isolation: 'piTools' | 'offline' | 'none'
}
export interface PiRuntimeStatus {
  identity?: string | null
  available: boolean
  capabilities?: {
    pi: RuntimeCapability
    sandbox: RuntimeCapability
    hostCommands: RuntimeCapability
  }
  hostCommandsSupported?: boolean
  hostCommandsReady?: boolean
  hostCommandsMessage?: string | null
  sandboxReady: boolean
  sandboxMessage?: string | null
  version: string | null
  versionCompatible?: boolean
  source?: 'env' | 'external' | 'managed' | 'none'
  executable: string | null
  nodeExecutable?: string | null
  configDir: string | null
  model: PiModel | null
  thinkingLevels?: PiThinkingLevel[]
  thinkingLevel?: PiThinkingLevel | null
  contextWindow?: number | null
  credentialsReady: boolean | null
  supportsUserImages?: boolean
  userImagesBlockedReason?: string | null
  issue: string | null
  message: string | null
}

export interface DshRuntimeStatus {
  host: 'dsh'
  available: boolean
  identity?: string | null
  model?: PiModel | null
  thinkingLevel?: PiThinkingLevel | null
  thinkingLevels?: PiThinkingLevel[] | null
  issue?: string | null
  supportsUserImages?: boolean
  message?: string | null
  executable?: string | null
  version?: string | null
}

export function runtimeIdentityLabel(identity?: string | null) {
  return identity && /^[0-9a-f]{64}$/iu.test(identity) ? '配置标识 ' + identity.slice(0, 8) : ''
}

export const piCapabilityLabels: Record<RuntimeCapability['state'], string> = {
  available: '可用', blocked: '暂不可用', unsupported: '平台不支持'
}

export function piRuntimeAvailable(runtime: PiRuntimeStatus) {
  return runtime.capabilities ? runtime.capabilities.pi.state === 'available' : runtime.available
}

export function piCommandCapability(runtime: PiRuntimeStatus, execution: PiCommandExecution): RuntimeCapability {
  if (execution === 'sandbox') return runtime.capabilities?.sandbox ?? {
    state: runtime.sandboxReady ? 'available' : 'blocked',
    reason: runtime.sandboxMessage ?? null,
    isolation: 'offline'
  }
  return runtime.capabilities?.hostCommands ?? {
    state: runtime.hostCommandsReady ? 'available' : runtime.hostCommandsSupported ? 'blocked' : 'unsupported',
    reason: runtime.hostCommandsMessage ?? null,
    isolation: 'none'
  }
}
export interface SystemInfo {
  channelCapabilities?: { host: string; name: string; capabilities: null | {
    coordinate: boolean; delegate: boolean; receiveDelegation: boolean; receiveSummary: boolean
    reportMatter: boolean; managedWorkspaceWrite: boolean
  } }[]
  version: {
    version: string
    target: string
    bundleDigest: string
    source: { commit: string | null; state: string; snapshot: string | null; builtAt?: string }
  }
  dataDir: string
  executable: string
  storage: { schemaVersion: number; blobBytes: number; recordBytes: number; eventBytes: number }
  databaseBytes: number
  tools: { name: string; available: boolean; path?: string; version?: string; message?: string }[]
  pi: PiRuntimeStatus
}
export interface ArtifactFile {
  path: string
  sha256: string
  size: number
  kind: string
  mime: string
}
export interface ArtifactChange {
  path: string
  status: 'added' | 'removed' | 'modified'
  before: ArtifactFile | null
  after: ArtifactFile | null
  binary?: boolean
  beforeText?: string
  afterText?: string
  degradedMessage?: string
  lines?: { kind: 'context' | 'remove' | 'add'; text: string }[]
}
export interface ConfirmationSnapshot {
  id: string
  specId: string
  scope: string
  artifactDigest: string
  createdAt: string
  actor?: string
  _source?: 'local' | 'ledger' | 'both'
  baselineAvailable?: boolean
  verifiedByLedger?: boolean
}
export type ComparisonBasis = 'candidate' | 'latest'
export interface ConfirmationDiff {
  baselineAvailable: boolean
  verifiedByLedger?: boolean
  currentMatchesConfirmed?: boolean
  baseConfirmationId: string
  baseDigest?: string
  currentDigest?: string
  basis?: ComparisonBasis
  files: ArtifactChange[]
  manifest?: ArtifactFile[]
  message?: string
}
export interface ConfirmationArtifacts {
  baselineAvailable: boolean
  verifiedByLedger?: boolean
  ledgerManifest?: ArtifactFile[] | null
  message?: string | null
  snapshot: {
    confirmationId: string
    specId: string
    artifactDigest: string
    capturedAt: string
    files: ArtifactFile[]
  } | null
}

export const requestId = () => crypto.randomUUID()
export const objectValue = (value: unknown): JsonObject =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as JsonObject) : {}
export const readableValue = (value: unknown): string =>
  typeof value === 'string' ? value : (JSON.stringify(value, null, 2) ?? '')
export const terminalJob = (status: string) =>
  [
    'completed',
    'succeeded',
    'failed',
    'canceled',
    'cancelled',
    'stopped',
    'interrupted',
    'recoveryRequired'
  ].includes(status)
export const jobStatusLabels: Record<string, string> = {
  queued: '排队中',
  preparing: '准备中',
  running: '运行中',
  waitingInput: '等待输入',
  waitingApproval: '等待授权',
  completed: '已完成',
  succeeded: '已完成',
  failed: '失败',
  canceled: '已停止',
  cancelled: '已停止',
  interrupted: '已中断',
  recoveryRequired: '需要恢复'
}
export interface RequestRecord {
  requestId: string
  kind?: string
  status?: string
  jobId?: string
  result?: unknown
  createdAt?: string
  updatedAt?: string
}
export const getRequests = () => apiRequest<{ total?: number; items: RequestRecord[] }>('/api/requests')
export const getReceipt = (id: string, signal?: AbortSignal) =>
  apiRequest<{ found: boolean; result?: unknown }>(`/api/receipts/${encodeURIComponent(id)}`, { signal })
export interface CommandTerminationSignal {
  number: number
  name?: string
}
export interface CommandDiagnostic {
  code: string
  message: string
  hint: string
}
export type AssistantCitation = {
  number: number
  marker: string
} & ({
  kind: 'excerpt' | 'file'
  projectId: string
  path: string
  startLine: number
  endLine: number
  snippet: string
  digest: string
  snippetTruncated?: boolean
} | {
  kind: 'command'
  activityId: number
  command: string
  exitCode?: number | null
})
export type CitationCurrentVersion =
  | { status: 'unavailable' }
  | { status: 'unlocated'; digest: string }
  | { status: 'current'; digest: string; startLine: number; endLine: number; snippet: string }

export interface JobActivity {
  id: number
  updatedEventId: number
  createdAt: string
  kind: 'message' | 'user' | 'info' | 'command' | 'files' | 'tool' | 'question' | 'status' | 'error' | 'reasoning' | 'progress'
  text: string
  /** UTF-16 offsets where the same message resumed after tool activity. */
  toolBreaks?: number[]
  status: string
  citations?: AssistantCitation[]
  exitCode: number | null
  terminationSignal?: CommandTerminationSignal
  commandDiagnostics?: CommandDiagnostic[]
  commandExecution?: PiCommandExecution
  output?: string
  itemId?: string
  operation?: string
  toolSource?: 'workbench' | 'builtin' | 'extension'
  path?: string
  projectId?: string
  error?: string
  errorCode?: string
  displayPath?: string
  hint?: string
  durationMs?: number
  question?: JobQuestion
}
export interface PiRoundSettings {
  model: PiModel
  thinkingLevel?: PiThinkingLevel | null
  readOnly?: boolean | null
  commandExecution?: PiCommandExecution
  contextWindow?: number | null
}
export interface PiContextUsage {
  usedTokens: number | null
  contextWindow: number
}
export interface PiUsageTally {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  total: number
  cost: number
}
export interface PiUsage {
  turn?: PiUsageTally
  session: PiUsageTally
}
export interface PiPlanStep {
  title: string
  status: 'pending' | 'inProgress' | 'completed'
}
export interface JobQuestion {
  requestId: string
  questionId: string
  reason: string
  options: string[]
  answer: string | null
  responseId: string | null
  error: string | null
}
export interface PiRoundSummary {
  failedCount: number
  recentFailures: {
    id: number
    kind: 'command' | 'tool' | 'files'
    text: string
    exitCode?: number | null
    diagnostic?: string | null
  }[]
  finishedAt?: string
}
export interface GrokConfiguration {
  host: 'grok' | 'dsh'
  provider: string
  model: string
  version: string
  thinkingLevel: PiThinkingLevel | null
  readOnly: boolean
}

export interface ActivityPage {
  grokConfiguration?: GrokConfiguration | null
  items: JobActivity[]
  total: number
  hasOlder: boolean
  cursor: number
  terminal: boolean
  finalizationPending?: boolean
  runId: string | null
  host: AgentHost | 'codex' | null
  latestMessage: string | null
  pendingInputs: JobEvent[]
  piSettings?: PiRoundSettings | null
  piContext?: PiContextUsage | null
  piUsage?: PiUsage | null
  piPlan?: PiPlanStep[] | null
  piRoundSummary?: PiRoundSummary
  piPhase?: PiPhase | null
  piPhaseAt?: string | null
  projectAccess?: AgentProjectAccess[] | null
  commandExecution?: PiCommandExecution | null
}
export function roundPermission(
  job: JobRecord,
  host: AgentHost | 'codex' | null | undefined,
  access?: AgentProjectAccess[] | null,
  readOnly?: boolean | null,
  direct = true
) {
  if (!host || !isWorkspaceAgent(host)) return ''
  if (job.status === 'preparing' && !job.agentStartedAt) return direct ? '运行权限待核对' : ''
  const stoppedBeforeStart = terminalJob(job.status) && !job.agentStartedAt &&
    !job.agentDispatchUncertain && !['completed', 'succeeded'].includes(job.status)
  if (stoppedBeforeStart) {
    if (job.error?.context?.editAuthorizationRequested === 'true' || access?.some(row => row.mode !== 'read') || readOnly === false)
      return '编辑授权未生效'
    return '运行权限待核对'
  }
  const effectiveRead = access?.length ? access.every(row => row.mode === 'read') : readOnly
  if (effectiveRead === true) return host === 'pi' && direct ? '只读原工程' : '只读分析'
  if (effectiveRead === false && direct) return '编辑原工程'
  return direct ? '运行权限待核对' : ''
}

export interface ConversationPage {
  grokConfiguration?: GrokConfiguration | null
  host?: ActivityPage['host']
  items: JobActivity[]
  hasOlder: boolean
  cursor: number
  terminal: boolean
  prompt: string | null
  previousJobId: string | null
  allowCommands?: boolean
  commandExecution?: PiCommandExecution | null
  citations?: ReviewExcerpt[]
}
export function getJobActivities(id: string, before?: number, signal?: AbortSignal) {
  const query = before === undefined ? '' : `?before=${before}`
  return apiRequest<ActivityPage>(`/api/jobs/${encodeURIComponent(id)}/activities${query}`, { signal })
}
export function getJobConversation(id: string, before?: number, signal?: AbortSignal) {
  const query = new URLSearchParams({ view: 'conversation' })
  if (before !== undefined) query.set('before', String(before))
  return apiRequest<ConversationPage>(`/api/jobs/${encodeURIComponent(id)}/activities?${query}`, { signal })
}
export function getActivityDetail(id: string, activityId: number, signal: AbortSignal) {
  return apiRequest<JobActivity>(`/api/jobs/${encodeURIComponent(id)}/activities/${activityId}`, { signal })
}
export function getCitationCurrentVersion(id: string, completedEventId: number, number: number, signal: AbortSignal) {
  return apiRequest<CitationCurrentVersion>(`/api/jobs/${encodeURIComponent(id)}/citations/${completedEventId}/${number}`, { signal })
}

export const getJobs = (signal?: AbortSignal) => apiRequest<JobRecord[]>('/api/jobs', { signal })
export const getJob = (id: string, signal?: AbortSignal) =>
  apiRequest<JobRecord>(`/api/jobs/${encodeURIComponent(id)}`, { signal })
export const cancelJob = (id: string) =>
  apiRequest<JobRecord>(`/api/jobs/${encodeURIComponent(id)}/cancel`, { body: {} })
export const answerJob = (id: string, requestedId: string, value: unknown, options?: { retryUncertain: false; persistInBrowser?: boolean }) =>
  apiRequest<JobRecord>(`/api/jobs/${encodeURIComponent(id)}/input`, {
    ...options,
    body: { requestId: requestedId, value }
  })
export const restartWorkbench = (toolRoot?: string) =>
  apiRequest<{ restarting: boolean; message: string }>('/api/restart', {
    body: { toolRoot: toolRoot || undefined }
  })
export const getSystem = (signal?: AbortSignal, force = false) =>
  apiRequest<SystemInfo>(force ? '/api/system?refresh=1' : '/api/system', { signal })
export type StoragePreviewRequest = { action: 'reclaim' } | { action: 'archive'; before: string }
export interface StoragePreview {
  previewDigest: string
  databaseBytes: number
  freePageBytes: number
  jobs: number
  events: number
  eventBytes: number
  blobs: number
  blobBytes: number
}
export type StorageMaintenanceRequest = (
  { action: 'reclaim' } | { action: 'archive'; before: string; archivePath: string }
) & { previewDigest: string; compact: boolean; requestId: string }
export const storageMaintenancePath = '/api/storage/maintain'
export const previewStorage = (body: StoragePreviewRequest, signal: AbortSignal) =>
  apiRequest<StoragePreview>('/api/storage/preview', { body, signal })
export const maintainStorage = (body: StorageMaintenanceRequest) =>
  apiRequest<JobRecord>(storageMaintenancePath, { body, retryUncertain: false, persistInBrowser: true })
export const createBackup = (targetPath: string) =>
  apiRequest<JobRecord>('/api/backups', { body: { targetPath, requestId: requestId() } })
export interface BackupMapping {
  projectId: string
  rootPath: string
  verified: boolean
}
export interface BackupPreview {
  archiveDigest: string
  createdAt: string
  sourcePlatform: string | null
  sourceVersion: string | null
  specCount: number
  confirmationCount: number
  lifecycleCounts: { goals: number; reports: number; decisions: number }
  projects: {
    id: string
    name: string
    sourceRoot: string
    suggestedRoot: string | null
    repository: { identity: string; subpath: string } | null
    commit: string | null
    specPaths: string[]
  }[]
  checked: {
    digest: string
    projects: { projectId: string; rootPath: string; commit: string | null; versionDiffers: boolean }[]
  } | null
}
type RestoreCheck = { archiveDigest: string; targetPath: string; mappings: BackupMapping[] }
export const previewBackup = (archivePath: string, check?: RestoreCheck, signal?: AbortSignal) =>
  apiRequest<BackupPreview>('/api/restore-preview', { body: { archivePath, ...check }, signal })
export const restoreBackup = (archivePath: string, check: RestoreCheck, checkedDigest: string) =>
  apiRequest<JobRecord>('/api/restore', {
    body: { archivePath, ...check, checkedDigest, requestId: requestId() },
    persistInBrowser: true
  })
export const getTarget = <T>(action: Action) =>
  apiRequest<EditableTarget<T>>('/api/targets', { body: { action } })
export const getSpecContent = (id: string) =>
  apiRequest<ContentView>(`/api/specs/${encodeURIComponent(id)}/content`)
export const getAgentRequest = (id: string) =>
  apiRequest<AgentRequest>(`/api/specs/${encodeURIComponent(id)}/request`)
export const listDrafts = <T>(targetType: string, targetId: string) =>
  apiRequest<DraftRecord<T>[]>(`/api/drafts?${new URLSearchParams({ targetType, targetId })}`)
export const putDraft = <T>(
  id: string,
  value: Omit<DraftRecord<T>, 'id' | 'revision' | 'updatedAt'>,
  expectedRevision: number
) =>
  apiRequest<DraftRecord<T>>(`/api/drafts/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: { ...value, expectedRevision }
  })
export const removeDraft = (id: string, expectedRevision: number) =>
  apiRequest<{ deleted: boolean }>(`/api/drafts/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    body: { expectedRevision }
  })
export const queryPage = (query: WorkQuery, offset: number, limit: number, signal?: AbortSignal) =>
  apiRequest<QueryResult>('/api/work-items', { body: { query, offset, limit }, signal })
export type HistoryCategory = 'confirmation' | 'question' | 'lifecycle' | 'spec' | 'visit'
export type HistoryCategoryFilter = 'all' | HistoryCategory
export interface HistoryCounts {
  all: number
  confirmation: number
  question: number
  lifecycle: number
  spec: number
  visit: number
}
export interface HistoryPageResult extends PageResult<ChangeEvent> {
  counts?: HistoryCounts
}
export interface HistoryQueryOptions {
  category?: HistoryCategoryFilter
  includeVisits?: boolean
  excludeTaskEvents?: boolean
  q?: string
}
export const getHistory = (
  specId: string,
  offset: number,
  limit: number,
  signal?: AbortSignal,
  options?: HistoryQueryOptions
) => {
  const params = new URLSearchParams({ specId, offset: String(offset), limit: String(limit) })
  if (options?.category && options.category !== 'all') params.set('category', options.category)
  if (options?.includeVisits !== undefined) params.set('includeVisits', options.includeVisits ? '1' : '0')
  if (options?.excludeTaskEvents) params.set('excludeTaskEvents', '1')
  if (options?.q?.trim()) params.set('q', options.q.trim())
  return apiRequest<HistoryPageResult>(`/api/history?${params}`, { signal })
}
export const getConfirmations = (specId: string) =>
  apiRequest<ConfirmationSnapshot[]>(`/api/specs/${encodeURIComponent(specId)}/confirmations`)
export const getConfirmationDiff = (
  specId: string,
  baseConfirmationId: string,
  path?: string,
  basis: ComparisonBasis = 'candidate'
) =>
  apiRequest<ConfirmationDiff>(`/api/specs/${encodeURIComponent(specId)}/diff`, {
    body: { baseConfirmationId, path, basis }
  })
export const getConfirmationArtifacts = (id: string) =>
  apiRequest<ConfirmationArtifacts>(`/api/confirmations/${encodeURIComponent(id)}/artifacts`)
export const captureConfirmationSnapshot = (id: string) =>
  apiRequest<unknown>(`/api/confirmations/${encodeURIComponent(id)}/snapshot`, { body: {} })
export const prepareHistoricalPreview = (id: string, target: string, signal?: AbortSignal) =>
  apiRequest<{ url: string; message: string }>(
    `/api/confirmations/${encodeURIComponent(id)}/preview`,
    {
      body: { target },
      signal
    }
  )
export async function historicalFile(
  id: string,
  path: string,
  signal?: AbortSignal
): Promise<Blob> {
  return readBlobFile(
    `/api/confirmations/${encodeURIComponent(id)}/file?${new URLSearchParams({ path })}`,
    '历史文件读取失败',
    signal
  )
}
export function currentSpecFile(
  specId: string,
  path: string,
  sha256: string,
  signal?: AbortSignal,
  basis: ComparisonBasis = 'candidate'
): Promise<Blob> {
  return readBlobFile(
    `/api/specs/${encodeURIComponent(specId)}/file?${new URLSearchParams({ path, sha256, basis })}`,
    '当前文件读取失败',
    signal
  )
}
async function readBlobFile(path: string, label: string, signal?: AbortSignal): Promise<Blob> {
  const response = await fetch(path, { headers: sessionHeaders(), signal })
  if (!response.ok) {
    if (response.status === 401) expired.value = true
    const payload: unknown = await response.json()
    const detail = objectValue(objectValue(payload).error)
    throw new ApiError(String(detail.message ?? `${label} (${response.status})`), response.status)
  }
  return response.blob()
}

export interface SourceState {
  runtimeHealth?: { status?: string }
  externalVersion?: string
  progressVersions?: import('./workbench-progress').ProjectVersion[]
  inputVersions?: string
  revision: number
  sourceVersions: Record<string, string>
  readBasis?: import('./workbench-read').ProjectionState['readBasis']
  projectionVersion?: string | null
  activeGoalSpecIds?: string[] | null
  projectionRevision?: number | null
  projectionObservationId?: number | null
  failedObservationId?: number | null
  verification?: import('./workbench-read').Verification
  verificationError?: string | null
  activityVersions?: Record<string, string>
  specVersions?: Record<string, string>
  specSyncSequence?: number
  specProjectVersions?: Record<string, number>
  agentSessionVersions?: Record<string, string>
  agentQueueVersions?: Record<string, string>
  jobsVersion?: string
  changeSequence?: number
  readAt: string
}
export const getSourceState = (signal?: AbortSignal) =>
  apiRequest<SourceState>('/api/source-state?compact=1', { signal })
export function streamJob(
  id: string,
  after: number,
  signal: AbortSignal,
  receive: (event: JobEvent) => void
): Promise<void> {
  return readNdjson<JobEvent>(
    `/api/jobs/${encodeURIComponent(id)}/events?${new URLSearchParams({ after: String(after) })}`,
    signal,
    (event) => {
      if (Number.isSafeInteger(event.id) && event.jobId === id) receive(event)
    }
  )
}
export async function readNdjson<T>(
  path: string,
  signal: AbortSignal,
  receive: (event: T) => void
): Promise<void> {
  const response = await fetch(path, { headers: sessionHeaders(), signal })
  if (!response.ok) {
    if (response.status === 401) expired.value = true
    throw new ApiError(`读取更新流失败 (${response.status})`, response.status)
  }
  if (!response.body) throw new Error('浏览器未提供更新流，请刷新页面。')
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let pending = ''
  function consume() {
    const lines = pending.split('\n')
    pending = lines.pop() ?? ''
    for (const line of lines) {
      if (line.trim()) receive(JSON.parse(line) as T)
    }
    if (pending.length > 2 * 1024 * 1024) throw new Error('单条更新内容过大，请刷新页面。')
  }
  try {
    while (!signal.aborted) {
      const { done, value } = await reader.read()
      if (done) break
      pending += decoder.decode(value, { stream: true })
      consume()
    }
    pending += decoder.decode()
    if (pending.trim()) {
      pending += '\n'
      consume()
    }
  } finally {
    reader.releaseLock()
  }
}
