import type { SkillInteraction } from '../../../protocol/bot-skill-interaction.js'
import type { ContextExcerpt, PageLedger, ResultBatch, VisibleRead } from './context-page.js'
import type { HomeFileScope } from './workspace-files.js'

type RetrievalAudit = { toolCallId?: string; retrievalKey?: string }

export interface DshFileReadEvent {
  path: string
  digest: string
  bytes: number
}

export interface DshFileWriteEvent {
  path: string
  beforeDigest: string | null
  afterDigest: string
  bytesWritten: number
  mode: 'edit' | 'write'
  resource?: {before: Buffer|null;after:Buffer}
  beforeBytes?: Buffer | null
  afterBytes?: Buffer
}

export interface StructuredInputField {
  id: string
  label: string
  type: 'text' | 'textarea' | 'select' | 'date'
  required?: boolean
  placeholder?: string
  options?: string[]
  defaultValue?: string
}

export interface StructuredInputRequest {
  interaction?: SkillInteraction
  cardType: 'choice' | 'form' | 'draft' | 'confirm'
  title: string
  reason: string
  multiSelect?: boolean
  options?: Array<{ label: string, description?: string }>
  fields?: StructuredInputField[]
  draftLabel?: string
  draftContent?: string
  confirmPreview?: string
  confirmActions?: string[]
}

export interface McpToolDef { name: string; description: string; inputSchema: Record<string, unknown> }
export interface TextToolPack {
  definitions: ReadonlyArray<McpToolDef>
  invoke: (name: string, args: Record<string, unknown>, signal?: AbortSignal) => Promise<{ text: string; isError?: boolean; errorCode?: string }>
}
export interface EditServerOptions {
  controlledHost?: 'delivery' | 'mandate'
  host?: 'pi' | 'dsh' | 'mcode' | 'opencode'
  root: string
  readOnly?: boolean
  allowFileTools?: boolean
  allowSearchFiles?: boolean
  homeFile?: HomeFileScope
  allowedPath?: (relPath: string) => boolean
  mayDescend?: (relativeDir: string) => boolean
  canReadPath?: (relPath: string) => boolean
  canWritePath?: (relPath: string) => boolean
  verifyToolResult?: () => void
  verifyToolAccess?: (name: string) => Promise<void>
  skipUnchangedWrites?: boolean
  // Optional Bot receipts. A comparison is not a write event.
  onFileCompared?: (path: string, digest: string) => void
  onWriteRejected?: (path: string, reason: string) => void
  textToolErrorCodes?: boolean
  beforeWrite?: (target: { path: string; currentDigest: string | null; action: 'edit' | 'write'; proposedText?: () => string; documentSummary?: string; preview?: () => string | undefined }, signal: AbortSignal) => Promise<void>
  onFileRead?: (event: DshFileReadEvent) => Promise<void> | void
  onFileWritten: (event: DshFileWriteEvent) => Promise<void> | void
  onFileWriteFailed?: (event: { path: string, reason: string, uncertain?: boolean }) => Promise<void> | void
  onBoundaryViolation?: (event: { kind: 'read' | 'write', path: string, reason: string }) => Promise<void> | void
  onAskQuestion?: (input: { prompt: string, reason: string, options: string[] }, signal: AbortSignal) => Promise<string>
  onAskStructuredInput?: (input: StructuredInputRequest, signal: AbortSignal) => Promise<string>
  onUpdatePlan?: (steps: Array<{ title: string, status: 'pending' | 'inProgress' | 'completed' }>) => Promise<void> | void
  workspaceFilesOnly?: boolean
  onHomeWorkspace?: (args: Record<string, unknown>, signal: AbortSignal, toolCallId?: string) => Promise<{
    text: string, memberContext?: string, isError?: boolean, errorCode?: string
  }>
  onRunVerifier?: (input: { verifierId: string, target?: string }) => Promise<{ text: string, isError?: boolean }>
  onInspectBotSetup?: (input: { scope?: 'overview' | 'assistant' | 'channel', id?: string, name?: string }) => Promise<{ text: string, isError?: boolean }>
  onProposeBotSetup?: (input: Record<string, unknown>) => Promise<{ text: string, isError?: boolean }>
  /** FR-04.2: Strictly read-only retrieval tools — denials NEVER trigger Mandate onBoundaryViolation! */
  onSearchMemoryAndHistory?: (input: { query: string, scope?: string, since?: string, cursor?: string }, signal?:AbortSignal, budget?:number, audit?: RetrievalAudit) => Promise<{ text: string, isError?: boolean, errorCode?: string }>
  onReadProjectWiki?: (input: { action: 'list' | 'search' | 'read', target?: 'project' | 'home', path?: string, query?: string }, audit?: RetrievalAudit) => Promise<{ text: string, isError?: boolean, errorCode?: string }>
  onReadSkill?: (input: { skillId: string, reference?: string }, audit?: RetrievalAudit) => Promise<{ text: string, isError?: boolean, errorCode?: string }>
  /** Governed Word (.docx) document analysis & template/generation tools available across all Bot sessions. */
  onReadWordDocument?: (input: { path: string, maxChars?: number, includeHeadersFooters?: boolean, includeComments?: boolean }) => Promise<{ text: string, isError?: boolean, errorCode?: string }>
  workspaceWordOnly?: boolean
  onWriteWordDocument?: (
    input: {
      outputPath: string
      outputTarget?: 'staging' | 'workspace'
      templatePath?: string
      replacementsJson?: string
      contentMarkdown?: string
      appendMarkdown?: string
      title?: string
    },
    signal?: AbortSignal,
  ) => Promise<{ text: string, isError?: boolean, errorCode?: string, workspaceWrite?: { path: string, bytes: Buffer } }>
  /** FR-08.2 / CM-Q10: Explicit authorization predicate for CONTEXT.md / docs/project-facts.md writes (default false). */
  allowRepoFactWrite?: (relPath: string) => boolean
  onContextExcerpt?: (event: ContextExcerpt) => void
  onContextReduction?: (stats: { changed:number; removed:number; used:number; size:number }) => void
  onContextControl?: (input: Record<string, unknown>) => Promise<Record<string, unknown>>
  onWriteOutcome?: (id: string, receipt: Pick<DshFileWriteEvent,'path'|'mode'|'beforeDigest'|'afterDigest'> & { unchanged?:true }) => void
  onToolStart?: (name: string, args: Record<string, unknown>, toolCallId?: string) => void
  onToolEnd?: (name: string, isError: boolean, toolCallId?: string, resultDigest?: string) => void
  contextTools?: {
    definitions: Array<Record<string, unknown>>
    invoke: (name: string, args: Record<string, unknown>, toolCallId?: string, budget?: number) => Promise<{ content: Array<{ type: 'text'; text: string }>; isError?: boolean }>
  }
  repeatReadLimit?: () => number
  isReadVisible?: (input: VisibleRead) => boolean
  offloadText?: (input: { tool: string; text: string; toolCallId?: string }) => string | undefined
  resultBatch?: ResultBatch
  pageLedger?: PageLedger
  pageScope?: string
  searchVersions?: ReadonlyMap<string, string>
  /** Live context watermark provider for mid-turn context explosion alerts. */
  getContextWatermark?: () => {
    used: number | null
    size: number | null
    ratio: number | null
    warningLevel: 'none' | 'normal' | 'warn75' | 'warn90' | 'unknown'
  } | null
  /** Governed read-only OCR tools (FR-07): safe under readOnly sandbox, zero shell interpolation. */
  gitTools?: TextToolPack
  ocrTools?: TextToolPack
  /** Governed Cua GUI control tool proxy (FR-02.1): unified across Pi (including sandboxed) and DSH. */
  cuaTools?: {
    definitions: ReadonlyArray<McpToolDef>
    invoke: (name: string, args: Record<string, unknown>, signal?: AbortSignal, toolCallId?: string) => Promise<{
      content: Array<{ type: 'text' | 'image'; text?: string; data?: string; mimeType?: string }>
      isError?: boolean; errorCode?: string
    }>
  }
  /** Multi-Bot delegation tools (Stage 1 Spec FR-01–FR-08): unified across Pi and DSH. */
  subagentTools?: TextToolPack
  channelHomeTools?: TextToolPack
  delegationTools?: TextToolPack
}
