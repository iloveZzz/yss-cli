import type { PreferredZeroToolRuntime } from '../handoff/handoff-runtime.js'
import { getDefaultAgentRuntimeRegistry, type MemoryAnalysisPurpose } from '../../../agent-runtime/index.js'
import { WorkbenchError } from '../../../../protocol.js'
import { assertNoMemorySecrets } from '../../infrastructure/bot-memory-facts.js'
import { DEFAULT_EVOLUTION_TIMEOUT_MS, type MemoryEvolutionCallbacks } from './types.js'

const restrictions = {
  UNSUPPORTED_SCOPE: 'MiniMax Code 仅可分析普通单聊和个人记忆。请手动维护，未转交其他模型。',
  LOGIN_PROFILE: '该账号的登录目录无法独立隔离。可手动维护记忆，未调用其他模型。',
  MODEL_REQUIRED: '请先明确选择可用的宿主、服务商及模型。未调用其他模型。',
  TOOL_REQUEST: '记忆分析检测到工具或权限请求，已丢弃结果。',
}

export function requireAnalysisHost(runtime: PreferredZeroToolRuntime | null, purpose: MemoryAnalysisPurpose, personal: boolean) {
  const port = runtime && getDefaultAgentRuntimeRegistry().get(runtime.host)
  if (!port || (port.requiresExplicitModel && !runtime?.model))
    throw new WorkbenchError('NOT_READY', restrictions.MODEL_REQUIRED, 503)
  if (!port.ordinaryOnly) return
  if (!personal || !port.supportsMemoryAnalysis?.(purpose))
    throw new WorkbenchError('NOT_READY', restrictions.UNSUPPORTED_SCOPE, 503)
  if (runtime?.model?.provider.startsWith('MiniMax-OAuth@'))
    throw new WorkbenchError('NOT_READY', restrictions.LOGIN_PROFILE, 503)
}

export function analysisDetails(raw: PreferredZeroToolRuntime) {
  return { host: raw.host, provider: raw.model?.provider.split('@')[0] ?? '', model: raw.model?.id ?? '' }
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

  failureCode(error: unknown) {
    if (this.signal.reason === 'timeout' || Date.now() >= this.deadline) return 'TIMEOUT'
    if (this.signal.aborted) return 'CANCELED'
    if (!(error instanceof WorkbenchError)) return 'ANALYSIS_FAILED'
    return Object.entries(restrictions).find(([, message]) => message === error.message)?.[0] ?? error.code
  }

  failure(error?: unknown): string {
    if (Date.now() >= this.deadline || this.signal.reason === 'timeout') return '分析超时，结果已丢弃。'
    if (this.signal.aborted) return '分析已停止，结果已丢弃。'
    const code = this.failureCode(error)
    const known = Object.entries(restrictions).find(([key]) => key === code)
    if (known) return known[1]
    if (code === 'CONCURRENT_CHANGE') return '模型、来源或权限已变化，结果已丢弃。请重新核对。'
    if (code === 'NOT_READY') return '当前模型无法执行隔离分析，可手动维护记忆。'
    if (code === 'INVALID_INPUT') return '模型结果不符合提炼或体检格式，未采纳。'
    // Provider errors can contain raw prompts or keys. Never persist them.
    return '分析未完成，结果已丢弃。请核对来源、权限与模型状态后重试。'
  }

  close() {
    clearTimeout(this.timer)
  }
}
