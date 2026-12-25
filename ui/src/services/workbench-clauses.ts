import { apiRequest } from './workbench'

export interface GlobalClausesQuery {
  dimension: 'fr' | 'ac'
  q: string
  projectIds: string[]
  specIds: string[]
  activity: 'active' | 'all'
  includePureTeam: boolean
  offset: number
  limit: number
}

export interface GlobalClause {
  key: string
  kind: 'fr' | 'ac'
  specId: string | null
  teamSpecId?: string | null
  projectId: string | null
  projectName: string
  specTitle: string
  specVersion?: string
  id: string
  title: string
  summary: string
  headers?: string[]
  cells?: string[]
  line?: number | null
}

export interface GlobalClausesResponse {
  dimension: 'fr' | 'ac'
  total: number
  offset: number
  limit: number
  hasMore: boolean
  items: GlobalClause[]
  notices?: string[]
  readAt: string
}

export function queryGlobalClauses(query: GlobalClausesQuery, signal: AbortSignal) {
  return apiRequest<GlobalClausesResponse>('/api/clauses/query', {
    method: 'POST', body: query, signal, trackIntent: false
  })
}
