import { excerptOutput, reserveResult, textCost, type ContextExcerpt, type ResultBatch } from './context-page.js'
import type { EditServerOptions } from './edit-server-options.js'

export function mcpToolResult(text: string, isError = false, errorCode?: string): {
  content: Array<{ type: 'text' | 'image'; text?: string; data?: string; mimeType?: string }>
  isError?: boolean
  structuredContent?: { errorCode: string }
} {
  return {
    content: [{ type: 'text', text }],
    ...(isError ? { isError: true } : {}),
    ...(errorCode ? { structuredContent: { errorCode } } : {}),
  }
}

// A reservation is not proof that a result was delivered. The caller runs finish after authorization,
// cancellation and version checks, or cancel on any unsuccessful dispatch.
export function deliveryFor(options: EditServerOptions, allocate: ResultBatch, tool: string, toolCallId?: string) {
  let slot: ReturnType<typeof reserveResult> | undefined
  let prepare: (() => void | Promise<void>) | undefined
  let publish: (() => void) | undefined
  const emit = (event: ContextExcerpt) => options.onContextExcerpt?.({ ...event, toolCallId })
  const cancel = () => { slot?.cancel(); slot = undefined; prepare = undefined; publish = undefined }
  const defer = (event?: ContextExcerpt) => {
    cancel()
    if (!allocate.exhausted || allocate.exhausted())
      emit(event ?? { tool, kind: 'budget_exhausted', total: 0, start: 0, end: 0 })
    return mcpToolResult('上下文预算不足，结果未交付，原游标不变。请先整理或暂停，不要原样重试。', true, 'budget_exhausted')
  }
  return {
    emit, cancel, defer,
    reserve(requested: number) {
      slot ??= reserveResult(allocate, requested)
      return slot.limit
    },
    beforeDelivery(effect: () => void | Promise<void>) { prepare = effect },
    prepare: () => prepare?.(),
    onDelivery(effect: () => void) { publish = effect },
    finish(result: ReturnType<typeof mcpToolResult>, alreadyCharged: boolean) {
      const cost = result.content.reduce((n, block) => n + textCost(block.text ?? ''), 0)
      if (slot && !result.isError && cost > slot.limit) return defer()
      publish?.()
      if (slot && cost <= slot.limit) slot.settle(cost)
      else if (!alreadyCharged && options.onContextExcerpt) {
        slot?.cancel()
        allocate.protect?.(cost)
      }
      return result
    },
  }
}

export function limitOutput(options: EditServerOptions, result: ReturnType<typeof mcpToolResult>, tool: string, delivery: ReturnType<typeof deliveryFor>,
  toolCallId?: string) {
  const original = result.content[0]?.text
  if (!original || result.content.length !== 1) return result
  const cost = textCost(original)
  const limit = delivery.reserve(cost)
  if (cost <= limit) return result
  const sideEffect = tool === 'run' || tool === 'run_verifier'
  let receipt: Record<string, unknown> | undefined
  let value = original
  if (sideEffect) {
    try {
      const parsed = JSON.parse(original)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        // Never discard the execution receipt (command id, final code, status, signal or reason).
        if (typeof parsed.output !== 'string') { delivery.cancel(); return result }
        value = parsed.output
        delete parsed.output
        receipt = parsed
      }
    } catch { /* Plain verifier output is diagnostic text. */ }
  }
  const ref = !options.onHomeWorkspace && !options.homeFile && options.contextTools?.definitions.some(d => d.name === 'retrieve')
    ? options.offloadText?.({ tool, text: original, toolCallId }) : undefined
  const prefix = ref ? '[取回原文 retrieve(ref=' + JSON.stringify(ref) + ')]\n' : ''
  const render = (output: string) => receipt
    ? JSON.stringify({ ...receipt, output, ...(ref ? { retrieve: { ref } } : {}) })
    : prefix + output
  let chars = Math.min(value.length, limit - textCost(render('')) - 84)
  while (chars >= 32) {
    const text = render(excerptOutput(value, chars))
    const excess = textCost(text) - limit
    if (excess <= 0) {
      delivery.onDelivery(() => delivery.emit({ tool, kind: 'excerpt', total: value.length, start: 0, end: chars, ref }))
      result.content[0].text = text
      return result
    }
    chars -= Math.max(excess, 32)
  }
  if (!sideEffect) return delivery.defer()
  delivery.cancel()
  result.content[0].text = render('执行已结束，诊断输出因预算不足暂缓。请核实回执，禁止重跑。')
  return result
}
