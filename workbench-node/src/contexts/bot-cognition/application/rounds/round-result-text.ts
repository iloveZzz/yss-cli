import type { WorkbenchStore } from '../../../../store.js'
import { asObject } from '../local-bot-prompt.js'

/** Read full agent reply text for a round (up to 2 MB, never truncated at 4000 chars) for canvas snapshot extraction. */
export function readFullRoundAgentText(store: WorkbenchStore, jobId: string): string {
  const MAX_ROUND_TEXT_CHARS = 2 * 1024 * 1024
  let cursor = 0
  const completedParts: string[] = []
  let streamingId: unknown
  let streaming = ''
  let totalChars = 0

  for (;;) {
    const page = store.jobEvents(jobId, cursor)
    for (const evt of page.items) {
      if (evt.kind === 'item/agentMessage/delta') {
        const payload = asObject(evt.payload)
        if (typeof payload.delta !== 'string') continue
        if (streamingId !== payload.itemId) streaming = ''
        streamingId = payload.itemId
        if (totalChars + streaming.length < MAX_ROUND_TEXT_CHARS) {
          streaming += payload.delta.slice(0, Math.max(0, MAX_ROUND_TEXT_CHARS - totalChars - streaming.length))
        }
      } else if (evt.kind === 'item/completed') {
        const payload = asObject(evt.payload)
        const item = asObject(payload.item)
        if (item.type === 'agentMessage' && typeof item.text === 'string' && item.text.trim()) {
          const remaining = Math.max(0, MAX_ROUND_TEXT_CHARS - totalChars)
          if (remaining > 0) {
            const chunk = item.text.slice(0, remaining)
            completedParts.push(chunk)
            totalChars += chunk.length
          }
          streaming = ''
          streamingId = undefined
        }
      }
    }
    if (!page.hasMore || page.items.length === 0) break
    cursor = page.nextAfter
  }

  if (streaming.trim()) completedParts.push(streaming)
  return completedParts.join('\n\n')
}
