import type {
  EmbeddedBrowserHostRegistration,
  EmbeddedBrowserHostUnregister,
  EmbeddedBrowserRpcMethod,
  EmbeddedBrowserRpcResponse,
} from '../../../protocol/contracts/embedded-browser.js'

const HOST_HEARTBEAT_TTL_MS = 45_000

interface RegisteredHost {
  endpointUrl: string
  token: string
  instanceId: string
  dataDir: string
  desktopPid: number
  lastHeartbeatAt: number
}

export class EmbeddedBrowserBridge {
  private host: RegisteredHost | null = null
  private sweepTimer: ReturnType<typeof setInterval> | null = null
  private readonly disconnectListeners = new Set<(reason: string) => void>()

  constructor(private readonly expectedDataDir: string) {}

  private ensureSweepTimer(): void {
    if (this.sweepTimer) return
    this.sweepTimer = setInterval(() => {
      if (!this.host) {
        this.stopSweepTimer()
        return
      }
      if (Date.now() - this.host.lastHeartbeatAt > HOST_HEARTBEAT_TTL_MS) {
        this.host = null
        this.stopSweepTimer()
        this.notifyDisconnected('桌面内置浏览器宿主心跳超时，已判定离线。')
      }
    }, 15_000)
    this.sweepTimer.unref?.()
  }

  private stopSweepTimer(): void {
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer)
      this.sweepTimer = null
    }
  }

  register(input: EmbeddedBrowserHostRegistration): { ok: true; active: boolean } {
    const prev = this.host
    if (prev && prev.instanceId !== input.instanceId) {
      this.notifyDisconnected('工作台桌面端已切换至新的实例或数据目录。')
    }
    this.host = {
      endpointUrl: input.endpointUrl,
      token: input.token,
      instanceId: input.instanceId,
      dataDir: input.dataDir,
      desktopPid: input.desktopPid,
      lastHeartbeatAt: Date.now(),
    }
    this.ensureSweepTimer()
    return { ok: true, active: this.isAvailable() }
  }

  unregister(input: EmbeddedBrowserHostUnregister): { ok: true; removed: boolean } {
    if (!this.host) return { ok: true, removed: false }
    if (this.host.token !== input.token && this.host.instanceId !== input.instanceId) {
      return { ok: true, removed: false }
    }
    this.host = null
    this.stopSweepTimer()
    this.notifyDisconnected('桌面内置浏览器宿主已断开或关闭。')
    return { ok: true, removed: true }
  }

  isAvailable(): boolean {
    if (!this.host) return false
    if (Date.now() - this.host.lastHeartbeatAt > HOST_HEARTBEAT_TTL_MS) {
      this.host = null
      this.stopSweepTimer()
      this.notifyDisconnected('桌面内置浏览器宿主心跳超时，已判定离线。')
      return false
    }
    return true
  }

  getDesktopPid(): number | undefined {
    return this.isAvailable() ? this.host?.desktopPid : undefined
  }

  onDisconnected(listener: (reason: string) => void): () => void {
    this.disconnectListeners.add(listener)
    return () => {
      this.disconnectListeners.delete(listener)
    }
  }

  private notifyDisconnected(reason: string): void {
    for (const listener of [...this.disconnectListeners]) {
      try {
        listener(reason)
      } catch {
        // ignore listener errors
      }
    }
  }

  async callRpc(
    method: EmbeddedBrowserRpcMethod,
    params: Record<string, unknown>,
    opts: { timeoutMs?: number } = {},
  ): Promise<EmbeddedBrowserRpcResponse> {
    if (!this.isAvailable() || !this.host) {
      return {
        ok: false,
        errorCode: 'EMBEDDED_BROWSER_HOST_OFFLINE',
        error: '桌面内置浏览器宿主当前不在线。',
      }
    }
    const { endpointUrl, token } = this.host
    const timeoutMs = opts.timeoutMs ?? 25_000
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const response = await fetch(endpointUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ method, params }),
        signal: controller.signal,
      })
      if (!response.ok) {
        return {
          ok: false,
          errorCode: `HTTP_${response.status}`,
          error: `内置浏览器宿主 RPC 返回状态 ${response.status}。`,
        }
      }
      const parsed = (await response.json()) as EmbeddedBrowserRpcResponse
      if (this.host && this.host.token === token) {
        this.host.lastHeartbeatAt = Date.now()
      }
      return parsed
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      const isAbort = err instanceof Error && err.name === 'AbortError'
      if (!isAbort && this.host && this.host.token === token) {
        this.host = null
        this.notifyDisconnected(`桌面内置浏览器宿主连接中断：${msg}`)
      }
      return {
        ok: false,
        errorCode: isAbort ? 'EMBEDDED_BROWSER_TIMEOUT' : 'EMBEDDED_BROWSER_HOST_LOST',
        error: isAbort
          ? `内置浏览器操作超时（${Math.round(timeoutMs / 1000)} 秒）。`
          : `桌面内置浏览器宿主连接已断开：${msg}`,
      }
    } finally {
      clearTimeout(timer)
    }
  }

  getExpectedDataDir(): string {
    return this.expectedDataDir
  }
}
