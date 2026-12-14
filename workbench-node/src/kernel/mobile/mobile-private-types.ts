export type Notice = {
  handle: string
  url: string
  expires: number
  test: boolean
  event: string
  accepted?: boolean
}
export type PushState = {
  permission?: 'allowed' | 'denied' | 'unknown'
  registration?: 'registered' | 'failed' | 'unknown'
  observedAt?: string
  gateway?: string
  apple?: string
  at?: string
  openedAt?: string
  test?: string
  notices?: Notice[]
  service?: string
  binding?: string
  tokenDigest?: string
  invalidToken?: string
  legacyLinks?: boolean
  focused?: boolean
  environment?: string
}
export type Follow = {
  conversationId: string
  jobId: string
  matterId: string
  baseline: string
  since: string
}
export type PersonalMark = {
  id: string
  conversationId: string
  jobId: string
  matterId: string
  projectId: string
  version: string
  position: string
  note: string
  createdAt: string
  openedAt?: string
  checkedAt?: string
}
export type MobilePrivate = { push?: PushState; follows?: Follow[]; marks?: PersonalMark[] }
