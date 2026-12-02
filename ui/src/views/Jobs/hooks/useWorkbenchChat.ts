import { useChat } from '@ai-sdk/vue'
import type { ChatTransport, UIMessage, UIMessageChunk } from 'ai'
import { objectValue, streamJob, type JobEvent } from '@/services/workbench-platform'

type WorkbenchEvent = { event: JobEvent; textPart?: number; incremental?: boolean }
type WorkbenchMessage = UIMessage<unknown, { workbenchEvent: WorkbenchEvent }>

interface Subscription {
  id: string
  after: number
  signal: AbortSignal
  receive: (event: JobEvent, text?: string, incremental?: boolean) => void
}

// An SDK stream only attaches to a job that Rust has already accepted. Replaying
// a stream can never send a prompt, answer a question or change a job's state.
export function useWorkbenchChat() {
  let subscription: Subscription | undefined
  let segment = 0
  const transport: ChatTransport<WorkbenchMessage> = {
    async sendMessages() {
      throw new Error('请通过工作台提交作业')
    },
    async reconnectToStream({ abortSignal }) {
      const active = subscription
      if (!active || active.signal.aborted || abortSignal?.aborted) return null
      const connection = new AbortController()
      let settled = false
      let abort: (() => void) | undefined
      function release() {
        if (abort) {
          active?.signal.removeEventListener('abort', abort)
          abortSignal?.removeEventListener('abort', abort)
        }
        connection.abort()
      }
      let cursor = active.after
      let nextPart = 0
      const liveText = new Map<string, number>()
      return new ReadableStream<UIMessageChunk>({
        start(controller) {
          const close = () => {
            if (settled) return
            settled = true
            controller.close()
            release()
          }
          abort = close
          active.signal.addEventListener('abort', abort, { once: true })
          abortSignal?.addEventListener('abort', abort, { once: true })
          // Job cursors are replayed by Workbench. Give each connection its own
          // SDK message so a cached disconnect state cannot shift text parts.
          controller.enqueue({ type: 'start', messageId: `${active.id}:${++segment}` })
          void streamJob(active.id, active.after, connection.signal, (event) => {
            if (connection.signal.aborted || event.id <= cursor) return
            cursor = event.id
            const payload = objectValue(event.payload)
            const item = objectValue(payload.item)
            const incremental = event.kind === 'item/agentMessage/delta'
            const completion = event.kind === 'item/completed' && item.type === 'agentMessage'
            const itemId = incremental ? payload.itemId : item.id
            const text = incremental ? payload.delta : item.text
            let textPart: number | undefined
            if (typeof itemId === 'string' && typeof text === 'string' && (incremental || completion)) {
              let part = incremental ? liveText.get(itemId) : undefined
              if (part === undefined) {
                part = nextPart++
                if (incremental) liveText.set(itemId, part)
                controller.enqueue({ type: 'text-start', id: String(part) })
              }
              controller.enqueue({ type: 'text-delta', id: String(part), delta: text })
              if (completion) {
                controller.enqueue({ type: 'text-end', id: String(part) })
                const previous = liveText.get(itemId)
                if (previous !== undefined) controller.enqueue({ type: 'text-end', id: String(previous) })
                liveText.delete(itemId)
              }
              textPart = part
            }
            controller.enqueue({ type: 'data-workbenchEvent', data: { event, textPart, incremental }, transient: true })
          }).then(() => {
            if (!connection.signal.aborted) close()
          }).catch((error: unknown) => {
            if (connection.signal.aborted || settled) return
            settled = true
            controller.error(error)
          }).finally(release)
        },
        cancel() {
          settled = true
          release()
        }
      })
    }
  }
  const chat = useChat<WorkbenchMessage>({
    transport,
    onData(part) {
      const active = subscription
      if (!active || active.signal.aborted || part.type !== 'data-workbenchEvent' || part.data.event.jobId !== active.id) return
      const { event, textPart, incremental } = part.data
      const text = textPart === undefined ? undefined : chat.messages.value.at(-1)?.parts[textPart]
      active.receive(event, text?.type === 'text' ? text.text : undefined, incremental)
    }
  })
  let pending: Promise<void> | undefined
  return async (id: string, after: number, signal: AbortSignal, receive: Subscription['receive']) => {
    // A previous view may still be unwinding after its abort. Do not replace the
    // subscription until the SDK has finished consuming that reader.
    if (pending) await pending.catch(() => {})
    if (signal.aborted) return
    chat.messages.value = []
    chat.clearError()
    const active = { id, after, signal, receive }
    subscription = active
    const task = chat.resumeStream()
    pending = task
    try {
      await task
      if (!signal.aborted && chat.error.value) throw chat.error.value
    } finally {
      if (pending === task) pending = undefined
      if (subscription === active) subscription = undefined
    }
  }
}
