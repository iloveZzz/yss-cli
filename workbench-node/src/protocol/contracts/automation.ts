/** 仅在服务端组装。调用方不得从 HTTP 反序列化许可或回调。 */
export type AutomationAction = 'read' | 'verify' | 'candidateWrite'
export interface AutomationPermit {
  runId: string
  grantId: string
  scopeDigest: string
  expiresAt: string
  requestId: string
  actions: AutomationAction[]
  requiredVerifierIds: string[]
  verifierTimeoutMs: number
  signal?: AbortSignal
  stageRound?(key: string, records: { kind: string, id: string, payload: Record<string, unknown> }[]): void
  assertActive(): void
  consumeRound(key: string, inTransaction?: boolean): void
}
export interface AutomationOutcome {
  state: 'running' | 'completed' | 'blocked' | 'unknown'
  message: string
  refId?: string
}
export interface AutomationInspection {
  scopeDigest: string
  summary: string
  eligible: boolean
  reason?: string
  executorId?: string
}
export interface MatterAutomationPort {
  inspectAutomation(id: string, requiredVerifierIds?: string[], inFlight?: boolean): AutomationInspection
  evaluateContinuation(id: string, permit: AutomationPermit): Promise<AutomationOutcome>
  inspectContinuation(id: string, requestId: string): AutomationOutcome
  revokeAutomation(id: string, grantId: string): Promise<void>
}
