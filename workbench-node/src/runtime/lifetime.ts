export interface CleanupStepState {
  readonly failed: boolean
  readonly timedOutSteps: readonly string[]
}

export type CleanupFn = (state: CleanupStepState) => void | Promise<void>

export interface CleanupStepOptions {
  /** Bounded deadline for this step; defaults to lifetime default (5000 ms). */
  timeoutMs?: number
  /**
   * Called when this cleanup step exceeds its bounded timeout (e.g. a managed
   * writer subprocess fails to exit in time). Throwing here marks closure
   * accounting failed so callers exit non-zero instead of reporting a clean stop.
   */
  onTimeout?: () => void | Promise<void>
}

interface RegisteredCleanup {
  readonly name: string
  readonly fn: CleanupFn
  readonly timeoutMs: number
  readonly onTimeout?: () => void | Promise<void>
}

export interface LifetimeStopResult {
  readonly ok: boolean
  readonly errors: readonly unknown[]
  readonly timedOutSteps: readonly string[]
  readonly accountingFailed: boolean
}

const DEFAULT_CLEANUP_TIMEOUT_MS = 5_000

/**
 * Deterministic LIFO service teardown fence modeled after Orca's BackendServiceLifetime.
 * Ensures partial startup failures and shutdown paths release resources in reverse activation
 * order with bounded per-step timeouts and mandatory timeout accounting before releasing locks.
 */
export class ServiceLifetime {
  private readonly steps: RegisteredCleanup[] = []
  private stopping?: Promise<LifetimeStopResult>

  constructor(private readonly defaultTimeoutMs = DEFAULT_CLEANUP_TIMEOUT_MS) {}

  get isStopping(): boolean {
    return this.stopping !== undefined
  }

  add(name: string, fn: CleanupFn, options: CleanupStepOptions = {}): void {
    if (this.stopping) {
      throw new Error(`ServiceLifetime is already stopping; cannot register cleanup "${name}".`)
    }
    this.steps.push({
      name,
      fn,
      timeoutMs: options.timeoutMs ?? this.defaultTimeoutMs,
      onTimeout: options.onTimeout,
    })
  }

  stop(): Promise<LifetimeStopResult> {
    this.stopping ??= this.runStop()
    return this.stopping
  }

  private async runStop(): Promise<LifetimeStopResult> {
    const errors: unknown[] = []
    const timedOutSteps: string[] = []
    let accountingFailed = false

    for (const step of this.steps.splice(0).reverse()) {
      const state: CleanupStepState = {
        failed: errors.length > 0 || timedOutSteps.length > 0,
        timedOutSteps: [...timedOutSteps],
      }
      let timer: NodeJS.Timeout | undefined
      let timedOut = false
      try {
        await Promise.race([
          Promise.resolve().then(() => step.fn(state)),
          new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => {
              timedOut = true
              reject(new Error(`Cleanup step "${step.name}" timed out after ${step.timeoutMs}ms.`))
            }, step.timeoutMs)
          }),
        ])
      } catch (error) {
        errors.push(error)
        if (timedOut) {
          timedOutSteps.push(step.name)
          if (step.onTimeout) {
            try {
              await step.onTimeout()
            } catch (accountingError) {
              accountingFailed = true
              errors.push(accountingError)
            }
          }
        }
      } finally {
        if (timer) clearTimeout(timer)
      }
    }

    return {
      ok: errors.length === 0 && timedOutSteps.length === 0 && !accountingFailed,
      errors,
      timedOutSteps,
      accountingFailed,
    }
  }
}
