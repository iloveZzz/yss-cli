import { getDefaultAgentRuntimeRegistry } from '../../../agent-runtime/index.js'
import { WorkbenchError } from '../../../../protocol.js'
import { assertNoMemorySecrets } from '../../infrastructure/bot-memory-facts.js'
import { DEFAULT_EVOLUTION_TIMEOUT_MS, type MemoryEvolutionCallbacks } from './types.js'

const ordinaryOnlyNotice = '当前宿主仅支持普通对话，不能隔离执行记忆提炼或体检。未向其他模型发送材料，可在助手设置中手动维护记忆。'

export function requireAnalysisHost(host?: string) {
  if (host && getDefaultAgentRuntimeRegistry().get(host)?.ordinaryOnly)
    throw new WorkbenchError('NOT_READY', ordinaryOnlyNotice, 503)
}

// Inspect every string, including metadata the model schema might otherwise strip.
export function cleanMaterial(value: unknown): boolean {
  if (typeof value === 'string') {
    if (value.includes('〔敏感材料已排除〕') || /[a-z]+:\/\/[^\s/@:]+:[^\s/@]+@/i.test(value)) return false
    try { assertNoMemorySecrets('memory-evolution', value) } catch { return false }
  } else if (value && typeof value === 'object') {
    return Object.values(value).every(cleanMaterial)
  }
  return true
}

// A host may disregard AbortSignal. Do not keep the lock or await it past the deadline.
// Also test elapsed time at commit: timers cannot fire in a synchronous SQLite transaction.
export class EvolutionGuard {
  readonly controller = new AbortController()
  readonly signal = this.controller.signal
  private readonly deadline = Date.now() + DEFAULT_EVOLUTION_TIMEOUT_MS
  private readonly timer = setTimeout(() => this.controller.abort('timeout'), DEFAULT_EVOLUTION_TIMEOUT_MS)

  constructor(private readonly callbacks: () => MemoryEvolutionCallbacks) {
    this.timer.unref()
  }

  check() {
    if (Date.now() >= this.deadline || this.signal.reason === 'timeout') {
      this.controller.abort()
      throw new WorkbenchError('TIMEOUT', '分析超时，结果已丢弃。', 408)
    }
    if (this.signal.aborted) throw new WorkbenchError('CONFLICT', '分析已停止，结果已丢弃。', 409)
    if (this.callbacks().isStalled?.()) throw new WorkbenchError('SERVICE_STALLED', '工作台已停滞，结果已丢弃。', 503)
  }

  async wait<T>(work: () => Promise<T>): Promise<T> {
    this.check()
    let stop!: () => void
    const stopped = new Promise<never>((_, reject) => {
      stop = () => reject(this.signal.reason === 'timeout'
        ? new WorkbenchError('TIMEOUT', '分析超时，结果已丢弃。', 408)
        : new WorkbenchError('CONFLICT', '分析已终止。', 409))
      this.signal.addEventListener('abort', stop, { once: true })
    })
    try {
      const value = await Promise.race([stopped, work()])
      this.check()
      return value
    } finally {
      this.signal.removeEventListener('abort', stop)
    }
  }

  failure(error?: unknown): string {
    if (Date.now() >= this.deadline || this.signal.reason === 'timeout') return '分析超时，结果已丢弃。'
    if (this.signal.aborted) return '分析已停止，结果已丢弃。'
    if (error instanceof WorkbenchError && error.message === ordinaryOnlyNotice) return ordinaryOnlyNotice
    // Provider errors can contain raw prompts or keys. Never persist them.
    return '分析未完成，结果已丢弃。请核对来源、权限与模型状态后重试。'
  }

  close() {
    clearTimeout(this.timer)
  }
}
