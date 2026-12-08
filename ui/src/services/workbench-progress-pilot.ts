import { apiRequest } from './workbench'
import type { PilotFacts, PilotMode, PilotResult, PilotRoute, PilotRun, PilotSource } from '../../../workbench-node/src/protocol/progress-pilot'

export * from '../../../workbench-node/src/protocol/progress-pilot-openui'
export type * from '../../../workbench-node/src/protocol/progress-pilot'

const api = '/api/progress-pilot'
export type PilotInput = { id: string; basisKey: string; mode: PilotMode; question: string; previous?: string }
export const pilotRequestId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('')
export const readPilotCapability = (signal?: AbortSignal) => apiRequest<{ enabled: boolean }>(api, { signal })
export function progressPilotApi(source: PilotSource, specId: string) {
  const path = api + '/' + source + '/' + encodeURIComponent(specId)
  return {
    facts: (signal: AbortSignal) => apiRequest<PilotFacts>(path, { signal }),
    submit: (body: PilotInput, signal: AbortSignal) => apiRequest<{ accepted: true }>(path + '/requests', { body, signal, trackIntent: false }),
    run: (id: string, signal: AbortSignal) => apiRequest<PilotRun>(path + '/requests/' + encodeURIComponent(id), { signal }),
    history: (signal: AbortSignal) => apiRequest<{ items: PilotResult[] }>(path + '/history', { signal }),
    open: (link: string, basisKey: string, result: string | undefined, signal: AbortSignal) => apiRequest<PilotRoute>(
      path + '/open?' + new URLSearchParams({ link, basisKey, ...(result && { result }) }), { signal })
  }
}
