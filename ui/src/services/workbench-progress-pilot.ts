import { apiRequest } from './workbench'
import type {
  PilotCapability,
  PilotFacts,
  PilotMode,
  PilotResult,
  PilotRoute,
  PilotRun,
  PilotSource,
} from '../../../workbench-node/src/protocol/progress-pilot'

export * from '../../../workbench-node/src/protocol/openui/spec-progress'
export type * from '../../../workbench-node/src/protocol/progress-pilot'

const api = '/api/progress-pilot'
export type PilotInput = { id: string; basisKey: string; mode: PilotMode; question: string; previous?: string }
export type PilotLocalActionResult = {
  executed: boolean
  actionType: 'resume_delivery' | 'open_delivery'
  message: string
  queueItemId?: string
  route?: PilotRoute
}

export const pilotRequestId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('')
export const readPilotCapability = (signal?: AbortSignal) => apiRequest<PilotCapability>(api, { signal })

export function progressPilotApi(source: PilotSource, specId: string) {
  const path = api + '/' + source + '/' + encodeURIComponent(specId)
  return {
    facts: (signal: AbortSignal) => apiRequest<PilotFacts>(path, { signal }),
    submit: (body: PilotInput, signal: AbortSignal) => apiRequest<{ accepted: true }>(path + '/requests', { body, signal, trackIntent: false }),
    run: (id: string, signal: AbortSignal) => apiRequest<PilotRun>(path + '/requests/' + encodeURIComponent(id), { signal }),
    streamUrl: (id: string) => path + '/requests/' + encodeURIComponent(id) + '/stream',
    history: (signal: AbortSignal) => apiRequest<{ items: PilotResult[] }>(path + '/history', { signal }),
    open: (link: string, basisKey: string, result: string | undefined, signal: AbortSignal) => apiRequest<PilotRoute>(
      path + '/open?' + new URLSearchParams({ link, basisKey, ...(result && { result }) }), { signal }),
    executeAction: (
      body: { basisKey: string; linkId: string; actionType: 'resume_delivery' | 'open_delivery'; confirmed?: boolean },
      signal: AbortSignal,
    ) => apiRequest<PilotLocalActionResult>(path + '/actions', { body, signal }),
  }
}
