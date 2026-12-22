import {
  type StoredTriageBinding,
  type StoredTriageItem
} from '../../domain/triage-guardrails.js'

export interface TriageRefreshResult {
  binding: StoredTriageBinding
  items: StoredTriageItem[]
  newItemIds: string[]
  supersededItemIds: string[]
  staledItemIds: string[]
  headSha: string | null
  headChanged: boolean
  error: { code: string, message: string } | null
}
