import { randomUUID } from 'node:crypto'
import { draftBlockReason, isLocalDraftId } from './draft-policy.js'

interface TextPart {
  type: 'text'
  text: string
}

interface Step {
  agent: { id: string }
  messages: readonly { content: readonly { type: string, text?: string }[] }[]
  signal: AbortSignal
}

interface ModelRequest {
  provider: string
  model: string
  reasoningEffort?: string
  maxTokens?: number
  signal?: AbortSignal
  sessionId?: string
  purpose?: string
}

interface Chunk {
  type: string
  text?: string
  blockType?: string
  block?: { type: string }
  reason?: { kind: string }
}

export interface ReviewHost {
  on(event: 'agent/pre-step', listener: (step: Step, next: () => Promise<unknown>) => Promise<unknown>, options?: { prepend: boolean }): () => void
  on(event: 'llm/stream', listener: (request: ModelRequest, next: () => AsyncIterable<Chunk>) => AsyncIterable<Chunk>, options?: { prepend: boolean }): () => void
  sessionController: {
    prompt(input: { sessionId: string, requestId: string, mode: 'queue', content: readonly TextPart[] }, signal: AbortSignal): Promise<{ accepted: true }>
  }
  llm: {
    stream(input: ModelRequest & { messages: readonly { role: 'user', content: readonly TextPart[] }[] }): AsyncIterable<Chunk>
  }
}

interface Review {
  marker: string
  content: readonly TextPart[]
  validate: (signal?: AbortSignal) => Promise<void>
  complete: (id: string, signal?: AbortSignal, text?: string) => Promise<void>
  proposal?: ProposalRound
  id: string
  expiresAt: number
  admitted: boolean
}

interface ProposalRound {
  id: string
  failed(): Promise<void>
}

export function installModelReview(ctx: ReviewHost) {
  const approvals = new Map<string, Review>()

  ctx.on('agent/pre-step', async ({ agent, messages, signal }, next) => {
    if (!isLocalDraftId(agent.id)) return next()
    const approval = approvals.get(agent.id)
    const content = messages.length === 1 ? messages[0].content : []
    if (!approval || approval.admitted || approval.expiresAt <= Date.now()
      || content.length !== 1 || content[0].type !== 'text' || content[0].text !== approval.marker) {
      return { kind: 'reject' }
    }
    await approval.validate(signal)
    approval.admitted = true
    try {
      return await next()
    } catch (error) {
      approvals.delete(agent.id)
      await approval.proposal?.failed().catch(() => {})
      throw error
    }
  }, { prepend: true })

  ctx.on('llm/stream', (request, next) => {
    const sessionId = request.sessionId
    if (!sessionId || !isLocalDraftId(sessionId)) return next()
    const approval = approvals.get(sessionId)
    if (request.purpose !== undefined || !approval?.admitted || approval.expiresAt <= Date.now()) {
      throw new Error(draftBlockReason)
    }
    approvals.delete(sessionId)
    return modelStream(request, approval)
  }, { prepend: true })

  async function* modelStream(request: ModelRequest, approval: Review): AsyncIterable<Chunk> {
    let proposed = ''
    let proposedBytes = 0
    let finished = false
    try {
      await approval.validate(request.signal)
      if (!['deepseek-official', 'deepseek-account'].includes(request.provider) || !request.model?.trim())
        throw new Error('请在 DSH 中选择 DeepSeek 官方模型或账号模型后重试。')
      const { provider, model, reasoningEffort, maxTokens, signal } = request
      // The adapter receives only the explicitly reviewed input. Omitting the original
      // session identity also prevents the DeepSeek session-log contributor from finding it.
      const stream = ctx.llm.stream({
        provider, model, reasoningEffort, maxTokens, signal,
        messages: [{ role: 'user', content: approval.content }],
      })
      for await (const chunk of stream) {
        if (chunk.type === 'tool-call-delta' || chunk.blockType === 'tool-call' || chunk.block?.type === 'tool-call'
          || (chunk.type === 'finish' && chunk.reason?.kind === 'tool-calls')) {
          throw new Error('该 YSS 模型请求不执行工具。')
        }
        if (approval.proposal && chunk.type === 'text-delta' && typeof chunk.text === 'string') {
          proposedBytes += Buffer.byteLength(chunk.text)
          if (proposedBytes > 104 * 1024) throw new Error('模型建议超过可核对的文本范围。')
          proposed += chunk.text
        }
        if (chunk.type === 'finish' && chunk.reason?.kind === 'stop') {
          await approval.complete(approval.id, signal, approval.proposal ? proposed : undefined)
          finished = true
        }
        yield chunk
      }
    } finally {
      if (!finished) await approval.proposal?.failed().catch(() => {})
    }
  }

  return async function send(
    sessionId: string, content: readonly TextPart[], validate: Review['validate'],
    complete: Review['complete'], signal: AbortSignal, proposal?: ProposalRound,
  ) {
    const existing = approvals.get(sessionId)
    if (existing && existing.expiresAt > Date.now()) {
      throw new Error('该会话已有一轮待核对。')
    }
    const requestId = proposal ? proposal.id.slice('dsh-edit-'.length) : randomUUID()
    const approval: Review = {
      marker: (proposal ? 'YSS 修改建议 ' : 'YSS 只读核对 ') + requestId, content, validate, complete,
      id: proposal?.id ?? 'dsh-review-' + requestId, proposal,
      expiresAt: Date.now() + 30_000, admitted: false,
    }
    approvals.set(sessionId, approval)
    const timer = setTimeout(() => {
      if (approvals.get(sessionId) === approval) approvals.delete(sessionId)
    }, 30_000)
    timer.unref()
    try {
      return await ctx.sessionController.prompt({
        sessionId, requestId, mode: 'queue', content: [{ type: 'text', text: approval.marker }],
      }, signal)
    } catch (error) {
      if (approvals.get(sessionId) === approval) approvals.delete(sessionId)
      throw error
    }
  }
}
