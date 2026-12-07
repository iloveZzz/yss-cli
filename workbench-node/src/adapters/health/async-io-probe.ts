import { stat } from 'node:fs/promises'

export type RuntimeHealthStatus = 'healthy' | 'stalled' | 'unverifiable'

export interface RuntimeHealthSnapshot {
  readonly status: RuntimeHealthStatus
  readonly checkedAt: string | null
  readonly lastHealthyAt: string | null
  readonly stalledSince: string | null
  readonly message: string | null
  readonly inFlight: boolean
}

export interface AsyncIoProbeOptions {
  readonly targetPath?: string
  readonly timeoutMs?: number
  readonly cacheTtlMs?: number
  readonly intervalMs?: number
  readonly statFn?: (targetPath: string) => Promise<unknown>
  readonly onTransition?: (next: RuntimeHealthStatus, previous: RuntimeHealthStatus, snapshot: RuntimeHealthSnapshot) => void
  readonly log?: (event: 'async-io-stalled' | 'async-io-recovered' | 'async-io-unverifiable', snapshot: RuntimeHealthSnapshot) => void
}

const DEFAULT_TIMEOUT_MS = 5_000
const DEFAULT_CACHE_TTL_MS = 30_000
const DEFAULT_INTERVAL_MS = 30_000

const UNVERIFIABLE_ERRNOS = new Set(['EACCES', 'EPERM', 'EROFS'])

/**
 * Single-flight asynchronous I/O progress probe modeled after Orca's DaemonAsyncIoProbe.
 * Detects libuv/filesystem completion stalls even when HTTP/timers remain responsive.
 *
 * Invariants (FR-03, FR-04):
 * - Never stacks concurrent stat operations: callers share one in-flight probe.
 * - `stalled` and `unverifiable` never imply process death and never auto-restart the daemon.
 * - Recovery from `stalled` requires the wedged probe to finish AND a subsequent fresh probe
 *   to succeed within the deadline (prevents a late-arriving stalled probe from falsely marking healthy).
 */
export class AsyncIoHealthProbe {
  private readonly targetPath: string
  private readonly timeoutMs: number
  private readonly cacheTtlMs: number
  private readonly intervalMs: number
  private readonly statFn: (targetPath: string) => Promise<unknown>
  private readonly onTransition?: AsyncIoProbeOptions['onTransition']
  private readonly log?: AsyncIoProbeOptions['log']

  private status: RuntimeHealthStatus = 'healthy'
  private checkedAt: string | null = null
  private lastHealthyAt: string | null = null
  private stalledSince: string | null = null
  private message: string | null = null
  private lastHealthyMonotonic = 0
  private requiresFreshRecoveryProbe = false
  private stopped = false

  private inFlightRaw?: Promise<void>
  private inFlightTimed?: Promise<RuntimeHealthSnapshot>
  private timer?: NodeJS.Timeout

  constructor(options: AsyncIoProbeOptions = {}) {
    this.targetPath = options.targetPath ?? process.execPath
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
    this.cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS
    this.intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS
    this.statFn = options.statFn ?? (target => stat(target))
    this.onTransition = options.onTransition
    this.log = options.log
  }

  /** Starts periodic background probing asynchronously without blocking server startup readiness. */
  start(): void {
    if (this.stopped || this.timer) return
    queueMicrotask(() => {
      if (!this.stopped) void this.check(true)
    })
    this.timer = setInterval(() => {
      if (!this.stopped) void this.check(false)
    }, this.intervalMs).unref()
  }

  stop(): void {
    this.stopped = true
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = undefined
    }
  }

  snapshot(): RuntimeHealthSnapshot {
    return {
      status: this.status,
      checkedAt: this.checkedAt,
      lastHealthyAt: this.lastHealthyAt,
      stalledSince: this.stalledSince,
      message: this.message,
      inFlight: this.inFlightRaw !== undefined,
    }
  }

  async check(force = false): Promise<RuntimeHealthSnapshot> {
    if (this.stopped) return this.snapshot()

    // Reuse cached healthy result while fresh.
    if (
      !force &&
      this.status === 'healthy' &&
      this.lastHealthyMonotonic > 0 &&
      performance.now() - this.lastHealthyMonotonic < this.cacheTtlMs
    ) {
      return this.snapshot()
    }

    // Single-flight: if an active timed check is already running, share it.
    if (this.inFlightTimed) return this.inFlightTimed

    // If a previously timed-out raw stat is still stuck, do NOT enqueue another I/O request.
    if (this.inFlightRaw) {
      return this.snapshot()
    }

    this.inFlightTimed = this.executeProbe().finally(() => {
      this.inFlightTimed = undefined
    })
    return this.inFlightTimed
  }

  private async executeProbe(): Promise<RuntimeHealthSnapshot> {
    let settled = false
    let timedOut = false
    let timer: NodeJS.Timeout | undefined

    const rawOutcome = (async (): Promise<'completed' | 'unverifiable'> => {
      try {
        await this.statFn(this.targetPath)
        return 'completed'
      } catch (error) {
        const code = (error as NodeJS.ErrnoException | undefined)?.code
        // Ordinary filesystem errnos (e.g. ENOENT) still prove libuv async completion works.
        // Permission or non-errno probe failures cannot prove progress -> unverifiable.
        if (typeof code === 'string' && !UNVERIFIABLE_ERRNOS.has(code)) {
          return 'completed'
        }
        return 'unverifiable'
      }
    })()

    const trackedRaw = rawOutcome
      .then((outcome) => {
        if (timedOut && !this.stopped) {
          // The stalled operation eventually returned. Keep status stalled until a fresh probe succeeds.
          this.checkedAt = new Date().toISOString()
          this.requiresFreshRecoveryProbe = true
          if (outcome === 'unverifiable') {
            this.transition('unverifiable', '本机服务异步 I/O 状态暂无法核验，请检查文件访问权限。')
          }
        }
      })
      .finally(() => {
        if (this.inFlightRaw === trackedRaw) {
          this.inFlightRaw = undefined
        }
      })
    this.inFlightRaw = trackedRaw

    try {
      const result = await Promise.race([
        rawOutcome.then((outcome) => {
          settled = true
          return outcome
        }),
        new Promise<'stalled'>((resolve) => {
          timer = setTimeout(() => {
            if (!settled) {
              timedOut = true
              resolve('stalled')
            }
          }, this.timeoutMs)
        }),
      ])

      if (this.stopped) return this.snapshot()
      const nowIso = new Date().toISOString()
      this.checkedAt = nowIso

      if (result === 'stalled') {
        this.requiresFreshRecoveryProbe = true
        if (!this.stalledSince) this.stalledSince = nowIso
        this.transition(
          'stalled',
          '本机服务异步 I/O 停滞。已阻断新写入与新派发，请先核对在途作业后再手动重启工作台服务。',
        )
        return this.snapshot()
      }

      if (result === 'unverifiable') {
        this.transition('unverifiable', '本机服务异步 I/O 状态暂无法核验，请核对本机权限与运行环境。')
        return this.snapshot()
      }

      // Fresh probe completed within deadline!
      this.requiresFreshRecoveryProbe = false
      this.stalledSince = null
      this.lastHealthyAt = nowIso
      this.lastHealthyMonotonic = performance.now()
      this.transition('healthy', null)
      return this.snapshot()
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  /** Exposed for diagnostics/tests to observe whether a fresh recovery probe is still required. */
  needsFreshRecovery(): boolean {
    return this.requiresFreshRecoveryProbe
  }

  private transition(next: RuntimeHealthStatus, message: string | null): void {
    const previous = this.status
    this.status = next
    this.message = message
    if (previous === next) return
    const snap = this.snapshot()
    if (next === 'stalled') this.log?.('async-io-stalled', snap)
    else if (next === 'unverifiable') this.log?.('async-io-unverifiable', snap)
    else if (previous === 'stalled') this.log?.('async-io-recovered', snap)
    this.onTransition?.(next, previous, snap)
  }
}
