import type { MatterStatus } from './bot-matter.js'

/** Only the private topic receives this projection. Never attach it to a channel or a model prompt. */
export interface DirectRequest {
  kind: 'directRequest'
  id: string
  createdAt: string
  updatedAt: string
  prompt: string
  pending: boolean
  localOnly?: boolean
  cancelled?: boolean
  link?: {
    conversationId: string
    matterId: string
    status: MatterStatus
    pendingAuthorization: boolean
    paused: boolean
    delivered: boolean
    revoked: boolean
  }
}

export interface DirectTarget {
  conversationId: string
  name: string
  project?: string
  spec?: { id: string; title: string; version: string; checks: number }
  issue?: string
  recipients: { id: string; name: string; host: boolean }[]
  fingerprint: string
}
