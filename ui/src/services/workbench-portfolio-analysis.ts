import { apiRequest } from './workbench'
import type { PortfolioFacts, PortfolioResult, PortfolioRun } from '../../../workbench-node/src/protocol/openui/spec-portfolio'

export * from '../../../workbench-node/src/protocol/openui/spec-portfolio'

const base = '/api/specs/portfolio-analysis'

export function portfolioRequestId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('')
}

export function portfolioAnalysisApi() {
  return {
    facts: (
      params: { projectId?: string; sourceFilter?: 'all' | 'local' | 'team'; includeInactive?: boolean },
      signal: AbortSignal,
    ) => {
      const qs = new URLSearchParams()
      if (params.projectId) qs.set('projectId', params.projectId)
      if (params.sourceFilter && params.sourceFilter !== 'all') qs.set('sourceFilter', params.sourceFilter)
      if (params.includeInactive) qs.set('includeInactive', '1')
      const suffix = qs.toString() ? '?' + qs.toString() : ''
      return apiRequest<PortfolioFacts>(base + suffix, { signal })
    },
    submit: (
      body: {
        id: string
        basisKey: string
        question: string
        projectId?: string
        sourceFilter?: 'all' | 'local' | 'team'
        includeInactive?: boolean
        previous?: string
      },
      signal: AbortSignal,
    ) => apiRequest<{ accepted: true }>(base + '/requests', { body, signal, trackIntent: false }),
    run: (id: string, signal: AbortSignal) => apiRequest<PortfolioRun>(base + '/requests/' + encodeURIComponent(id), { signal }),
    streamUrl: (id: string) => base + '/requests/' + encodeURIComponent(id) + '/stream',
    history: (signal: AbortSignal) => apiRequest<{ items: PortfolioResult[] }>(base + '/history', { signal }),
  }
}
