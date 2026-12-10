import { apiRequest } from './workbench'
import type {
  TraceDiagnosisFacts,
  TraceDiagnosisRun,
} from '../../../workbench-node/src/protocol/openui/bot-trace-diagnosis'

export * from '../../../workbench-node/src/protocol/openui/bot-trace-diagnosis'

export function traceDiagnosisRequestId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('')
}

export function traceDiagnosisApi(conversationId: string, jobId: string) {
  const base = `/api/bots/${encodeURIComponent(conversationId)}/rounds/${encodeURIComponent(jobId)}/trace/diagnosis`
  return {
    facts: (signal: AbortSignal) => apiRequest<TraceDiagnosisFacts>(base, { signal }),
    submit: (
      body: { id: string; basisKey: string; question: string; previous?: string },
      signal: AbortSignal,
    ) => apiRequest<{ accepted: true }>(base + '/requests', { body, signal, trackIntent: false }),
    run: (id: string, signal: AbortSignal) => apiRequest<TraceDiagnosisRun>(base + '/requests/' + encodeURIComponent(id), { signal }),
    streamUrl: (id: string) => base + '/requests/' + encodeURIComponent(id) + '/stream',
  }
}
