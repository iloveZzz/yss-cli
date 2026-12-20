export type PathRole = 'spec' | 'backend' | 'frontend'
export type PathOrigin = 'shared' | 'separate' | 'manual'
export type PathTarget = {
  role: PathRole
  root: string
} & (
  | { kind: 'new'; fillMode: PathOrigin; generation: 'resources' | 'ddd7' | 'ddd' | 'mvc' | 'vue' }
  | { kind: 'reuse' }
)
export type PathCheckScope =
  | { source: 'setup'; setupSessionId: string; scenarioId: 'channel-rnd-delivery' }
  | { source: 'channel'; channelId: string; conversationId: string }

export type PathCheckRequest = PathCheckScope & {
  phase: 'parent' | 'targets'
  projectKey: string
  sharedParent: string
  targets: PathTarget[]
  includeParentInfo?: boolean
}
export type PathIssueCode = 'PARENT_GIT' | 'NAME_MISMATCH' | 'MISSING_PARENT' | 'UNSAFE_PATH' | 'OCCUPIED' | 'OVERLAP'
  | 'TRACKED' | 'SUBMODULE' | 'INTO_EMPTY_NESTED' | 'INVALID_REUSE' | 'UNAVAILABLE' | 'GIT_STATE'
export interface PathIssue {
  code: PathIssueCode
  roles: PathRole[]
  ancestor?: string
  parentInfo?: { marker: string; head: 'commit' | 'unborn' | 'unknown' }
}
export interface PathCheckResult {
  version: 1
  state: 'ready' | 'blocked' | 'incomplete'
  issues: PathIssue[]
  alternatives: { parent: string; changes: PathRole[] }[]
}
