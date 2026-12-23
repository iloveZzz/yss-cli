/** Public projection only. Source material, control credentials and scope keys stay in the workbench. */
export interface BotContextReading {
  used: number
  size: number | null
  reportedAt: string
  call: number | null
}
export interface BotContextStatusSnapshot {
  jobId: string
  assistantId: string
  attemptId: number
  revision: number
  policyVersion?: string
  phase: 'running' | 'organizing' | 'recovering' | 'blocked' | 'completed' | 'failed' | 'canceled' | 'interrupted'
  host: string
  model: { provider: string, id: string } | null
  currentUsage: BotContextReading | null
  lastMeasuredUsage: BotContextReading | null
  recoveryCount: number
  reason?: string
  stats: {
    retries?: number
    projectionMs?: number
    summaryCalls?: number
    requestWaitMs?: number
    executed?: number
    failed?: number
    calls: number
    tools: number
    stalled: number
    readChars: number
    repeatChars: number
    reused: number
    deduplicated: number
    restored: number
    projections: number
    removedChars: number
    compactions: number
  }
  compression: {
    owner: 'yss' | 'host' | 'billion-context' | 'unknown'
    state: 'unknown' | 'observed' | 'pending' | 'verified' | 'ineffective'
    before?: number
    after?: number
  }
  capabilities: {
    engine?: 'billion-context'
    compressionTools?: boolean
    retrievalTool?: boolean
    batch: 'model' | 'turn' | 'unknown'
    requestHold: boolean
    exitVerified: boolean
    freshSession: boolean
    visibility: boolean
  }
  updatedAt: string
}
