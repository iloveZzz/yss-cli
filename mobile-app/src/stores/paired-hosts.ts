import { reactive } from 'vue'
import {
  executeE2eePairing,
  HostFingerprintMismatchError,
  MobileHostTunnelClient,
  PairingRejectedError,
  RelayUnavailableError,
  repairHostProfile,
  type MobileHostConnectionState,
  type MobileRouteMode,
  type PairedHostProfile,
  type TunnelClientCallbacks,
  type X25519IdentityKeyPair,
} from '@yss/mobile-e2ee'
import { currentDevicePlatform, secureStorageGet, secureStorageSet } from '@/native/capacitor-bridge'
import {
  hasCredentials,
  observeConnection,
  observedProfile,
  readHostStatus,
  restoreHost,
  reviewInvitation,
  staleHistory,
  type LocalHost,
  type NetworkKind,
} from './host-connectivity'
import type { HostRuntimeView } from './mobile-hub'
import type { Row } from './mobile-data'

const storageKey = 'paired_hosts_v1'
const saveFailure = '未能安全保存主机资料，请核对本机存储和桌面设备列表。'
type StateHandler = NonNullable<TunnelClientCallbacks['onStateChange']>
type Options = {
  hosts: Record<string, HostRuntimeView>
  clients: Map<string, MobileHostTunnelClient>
  callbacks: (
    profile: PairedHostProfile,
    client: () => MobileHostTunnelClient,
  ) => Omit<TunnelClientCallbacks, 'onStateChange'>
  active: () => boolean
  offline: () => boolean
  invalidate: (entry: HostRuntimeView) => void
  revoked: (hostId: string, reason: string) => void
  refresh: (id: string, status: Row) => Promise<void>
  failed: (message: string) => void
  toast: (message: string) => void
  clearToast: () => void
  clearFailure: (message: string) => void
}

export function usePairedHosts(options: Options) {
  const { hosts, clients } = options
  const busy = reactive(new Set<string>())
  const staged = new Map<string, PairedHostProfile>()
  const reading = new Map<string, Promise<void>>()
  const retryAfter = new Map<string, number>()
  const pendingRefresh = new Set<string>()
  const attempts = new Map<string, number>()
  const endpoints = new WeakMap<MobileHostTunnelClient, string>()
  let network: NetworkKind = 'unknown'
  let networkVersion = 0
  let wake: ReturnType<typeof setTimeout> | undefined
  let save = Promise.resolve()
  let disposed = false
  const active = () => !disposed && options.active() && !options.offline()

  // Persist one host list, including pre-exchange identities. No second store can
  // become detached from its credential or be replayed as a new invitation.
  function persistHosts(update?: {
    entry: HostRuntimeView
    patch: Partial<HostRuntimeView>
    valid: () => boolean
  }) {
    const write = save
      .catch(() => {})
      .then(async () => {
        if (update && !update.valid()) return false
        const data: LocalHost[] = Object.values(hosts).map((entry) => {
          const h = entry === update?.entry ? { ...entry, ...update.patch } : entry
          return { ...h.profile, history: h.history }
        })
        for (const profile of staged.values()) data.push({ ...profile, history: { pairingPending: true } })
        await secureStorageSet(storageKey, JSON.stringify(data))
        options.clearFailure(saveFailure)
        if (update) {
          if (!update.valid()) {
            // A lock, network change or revocation won while storage was writing.
            // Re-publish the unchanged live records before any later update.
            void persistHosts()
            return false
          }
          Object.assign(update.entry, update.patch)
        }
        return true
      })
    save = write.then(
      () => {},
      () => {},
    )
    return write.catch(() => {
      options.failed(saveFailure)
      return false
    })
  }

  function suspend(h: HostRuntimeView, state: MobileHostConnectionState, reason = '') {
    reading.delete(h.profile.hostId)
    pendingRefresh.delete(h.profile.hostId)
    retryAfter.delete(h.profile.hostId)
    options.invalidate(h)
    h.capabilities = undefined
    h.stalled = false
    h.synced = h.syncing = false
    h.syncError = ''
    h.statusMessage = reason
    h.state = state
    h.route = null
    h.relayVerified = false
    h.l2WindowExpiresAt = null
    h.authority++
  }

  function block(h: HostRuntimeView, actual: string) {
    options.clearToast()
    clients.get(h.profile.hostId)?.disconnect()
    suspend(h, 'fingerprint_mismatch', '主机指纹已改变，请回可信桌面核实。')
    h.expectedFingerprint = h.profile.hostFingerprint
    h.actualFingerprint = actual
    h.history = { ...staleHistory(h.history), blockedFingerprint: actual || '未知' }
    void persistHosts()
  }

  function createClient(profile: PairedHostProfile, probe?: StateHandler) {
    const id = profile.hostId
    const client: MobileHostTunnelClient = new MobileHostTunnelClient(profile, {
      ...options.callbacks(profile, () => client),
      onStateChange(state, detail) {
        if (clients.get(id) !== client) {
          probe?.(state, detail)
          return
        }
        const h = hosts[id]
        if (!h || h.history.blockedFingerprint) return
        if (state === 'host_revoked') {
          options.revoked(id, '原设备已撤销')
          return
        }
        if (state === 'fingerprint_mismatch') return block(h, detail?.actualFingerprint ?? '未知')
        if (state === 'online') {
          const current = client.getProfile()
          endpoints.set(client, (detail?.route === 'relay' ? current.relayUrl : current.directUrl) ?? '')
          suspend(h, 'connecting', '正在核实原设备和权限…')
          void verify(h, client, true)
          return
        }
        if (state === 'host_offline' || state === 'reconnecting') {
          const history = staleHistory(h.history)
          if (h.history !== history) {
            h.history = history
            void persistHosts()
          }
        }
        suspend(h, state, detail?.reason)
      },
    })
    return client
  }

  function verify(h: HostRuntimeView, client: MobileHostTunnelClient, resume: boolean) {
    const id = h.profile.hostId
    const current = reading.get(id)
    if (current) {
      pendingRefresh.add(id)
      return current
    }
    const authority = h.authority,
      version = networkVersion
    const valid = () =>
      active() &&
      clients.get(id) === client &&
      hosts[id] === h &&
      authority === h.authority &&
      !h.history.blockedFingerprint &&
      version === networkVersion &&
      client.getState() === 'online'
    const task = (async () => {
      const status = await readHostStatus(client)
      const route = client.getActiveRoute()
      if (!valid() || !route) return
      const profile = observedProfile(h.profile, status)
      const connecting = !!h.history.pairingPending
      const patch = observeConnection(h, profile, status, route, network, endpoints.get(client))
      if (connecting) {
        if (!(await persistHosts({ entry: h, patch, valid }))) {
          if (valid()) {
            h.statusMessage = '配对待核实。凭据保存未完成，请核对存储后重试。'
            client.disconnect()
            h.state = 'host_offline'
          }
          return
        }
      } else {
        if (h.profile.highPrivilege !== profile.highPrivilege) {
          options.invalidate(h)
          h.l2WindowExpiresAt = null
          h.authority++
        }
        Object.assign(h, patch)
        void persistHosts()
      }
      client.updateProfile(profile)
      h.state = 'online'
      h.route = route
      h.statusMessage = ''
      h.stalled = status.stalled === true
      h.capabilities = (status.mobileCapabilities ?? {}) as Row
      if (connecting) options.toast(profile.highPrivilege ? '已连接 · 已获 L3' : '已连接 · 普通权限')
      if (resume) void client.subscribeChanges().catch(() => {})
      await options.refresh(id, status)
    })()
      .catch((e) => {
        if (!valid()) return
        if (e instanceof HostFingerprintMismatchError) return block(h, e.actualFingerprint)
        suspend(h, 'host_offline', '未读回主机状态。请确认 Mac 已唤醒、服务已启动，或切换至获准的网络。')
        client.disconnect()
        retryAfter.set(id, Date.now() + 5000)
      })
      .finally(() => {
        if (reading.get(id) === task) {
          reading.delete(id)
          if (pendingRefresh.delete(id)) void refresh(id)
        }
      })
    reading.set(id, task)
    return task
  }

  function attach(saved: LocalHost) {
    const id = saved.hostId
    hosts[id] = restoreHost(saved)
    const h = hosts[id]
    if (h.history.blockedFingerprint || !hasCredentials(h)) return
    clients.set(id, createClient(h.profile))
    if (options.offline()) h.state = 'client_offline'
  }

  async function restore() {
    const profiles: LocalHost[] = JSON.parse((await secureStorageGet(storageKey)) ?? '[]')
    for (const saved of profiles) attach(saved)
    if (profiles.some((item) => item.relayToken)) await persistHosts()
    return profiles.length
  }

  async function reconnect(id: string, preferred?: MobileRouteMode) {
    const h = hosts[id],
      client = clients.get(id)
    if (!active() || !client || !h || h.history.blockedFingerprint || busy.has(id)) return
    attempts.set(id, networkVersion)
    const before = h.authority
    await client.connect(preferred)
    if (clients.get(id) !== client || !active()) return
    if (preferred === 'relay' && client.getActiveRoute() !== 'relay' && !h.history.blockedFingerprint) {
      h.relayVerified = false
      h.history = staleHistory(h.history)
      void persistHosts()
      options.failed('中继验证未通过。已保留原配对，请检查中继或网络策略。')
    }
    if (before === h.authority && client.getState() === 'online') await verify(h, client, !h.capabilities)
    else await reading.get(id)
  }

  function refresh(id: string) {
    const client = clients.get(id),
      h = hosts[id]
    if (!active() || !h || !client || client.getState() !== 'online') return
    return verify(h, client, !h.capabilities)
  }

  async function review(uri: string, repairId?: string) {
    const h = repairId ? hosts[repairId] : undefined
    if (repairId && (!h || h.history.blockedFingerprint || h.history.pairingPending))
      throw Error('无法核实原设备，请回可信桌面检查设备登记。')
    try {
      const qr = await reviewInvitation(uri, h)
      if (!h && hosts[qr.hostId]) {
        const known = hosts[qr.hostId]
        if (known.profile.hostFingerprint !== qr.hostFingerprint) block(known, qr.hostFingerprint)
        throw Error(
          known.history.pairingPending
            ? '配对待核实，请查询原登记。'
            : '这台主机已登记，请从原设备核对或修复。',
        )
      }
      return qr
    } catch (err) {
      if (h && hosts[h.profile.hostId] === h && err instanceof HostFingerprintMismatchError) {
        block(h, err.actualFingerprint)
        throw Error('指纹异常，已停止连接。请回可信桌面核实身份。')
      }
      throw err
    }
  }

  async function pairHostWithUri(
    uri: string,
    deviceName: string,
    repairId?: string,
    deviceKeyPair?: X25519IdentityKeyPair,
  ) {
    const qr = await review(uri, repairId)
    const id = qr.hostId
    if (!active() || busy.has(id)) throw Error('请解锁并检查手机网络，等待当前核对完成。')
    busy.add(id)
    const version = networkVersion
    try {
      if (repairId) {
        const h = hosts[id]
        const candidate = await repairHostProfile(h.profile, qr)
        let mismatch = '',
          revoked = false
        const probe = createClient(candidate, (state, detail) => {
          if (state === 'fingerprint_mismatch') mismatch = detail?.actualFingerprint || '未知'
          if (state === 'host_revoked') revoked = true
        })
        const valid = () =>
          hosts[id] === h &&
          active() &&
          networkVersion === version &&
          !h.history.blockedFingerprint &&
          !revoked &&
          !mismatch &&
          probe.getState() === 'online'
        try {
          await probe.connect()
          if (!valid()) throw Error()
          const status = await readHostStatus(probe, qr.code)
          const route = probe.getActiveRoute()
          if (!valid() || !route) throw Error()
          const profile = observedProfile(candidate, status)
          const endpoint = route === 'relay' ? candidate.relayUrl : candidate.directUrl
          endpoints.set(probe, endpoint ?? '')
          const patch = observeConnection(h, profile, status, route, network, endpoint)
          if (!(await persistHosts({ entry: h, patch, valid }))) throw Error()
          clients.get(id)?.disconnect()
          clients.set(id, probe)
          suspend(h, 'connecting')
          h.relayVerified = patch.relayVerified
          probe.updateProfile(profile)
          h.state = 'online'
          h.route = route
          h.capabilities = (status.mobileCapabilities ?? {}) as Row
          h.stalled = status.stalled === true
          void probe.subscribeChanges().catch(() => {})
          options.toast('修复完成，已保留原资料')
          void options.refresh(id, status)
          return id
        } catch (e) {
          if (hosts[id] === h) {
            if (revoked) options.revoked(id, '原设备已撤销')
            else if (mismatch || e instanceof HostFingerprintMismatchError)
              block(h, e instanceof HostFingerprintMismatchError ? e.actualFingerprint : mismatch)
          }
          throw Error(
            revoked
              ? '原设备已撤销。'
              : h.history.blockedFingerprint
                ? '指纹异常，请回可信桌面核实。'
                : '未能核实原设备和新路径。已保留原资料，请核对网络、授权及修复码。',
          )
        } finally {
          if (clients.get(id) !== probe) probe.disconnect()
        }
      }

      let selected: MobileRouteMode | undefined
      try {
        const result = await executeE2eePairing({
          qr,
          deviceKeyPair,
          deviceName: deviceName.trim() || '我的手机',
          devicePlatform: currentDevicePlatform(),
          async beforeExchange(profile) {
            if (!active() || hosts[id] || networkVersion !== version) throw Error('连接已变化，请重新核实。')
            staged.set(id, profile)
            if (!(await persistHosts()) || !active() || version !== networkVersion) {
              staged.delete(id)
              await persistHosts()
              throw Error('未能安全保存，尚未提交配对。')
            }
          },
        })
        selected = result.route
        staged.set(id, result.profile)
      } catch (error) {
        if (!staged.has(id) || error instanceof PairingRejectedError) {
          if (staged.delete(id)) await persistHosts()
          if (error instanceof PairingRejectedError || error instanceof RelayUnavailableError) throw error
          throw Error('配对未提交。请核对网络、邀请时限和本机安全存储。')
        }
        if (error instanceof HostFingerprintMismatchError) {
          const profile = staged.get(id)!
          staged.delete(id)
          attach({ ...profile, history: { pairingPending: true } })
          block(hosts[id], error.actualFingerprint)
          throw Error('主机指纹异常。已停止连接，请回可信桌面核实。')
        }
      }
      const profile = staged.get(id)!
      staged.delete(id)
      attach({ ...profile, history: { pairingPending: true } })
      if (active()) {
        const client = clients.get(id)!
        await client.connect(selected)
        await reading.get(id)
      }
      return id
    } finally {
      busy.delete(id)
    }
  }

  function pause() {
    networkVersion++
    clearTimeout(wake)
    for (const [id, client] of clients) {
      client.disconnect()
      if (!hosts[id].history.blockedFingerprint) suspend(hosts[id], 'host_offline')
    }
  }

  function changed(online: boolean, kind: NetworkKind) {
    networkVersion++
    network = kind
    clearTimeout(wake)
    if (!options.active()) return
    if (!online) {
      for (const [id, client] of clients)
        if (!hosts[id].history.blockedFingerprint) client.setClientOffline(true)
    } else {
      const pending = [...clients]
      wake = setTimeout(() => {
        for (const [id, original] of pending)
          if (original === clients.get(id) && attempts.get(id) !== networkVersion) void reconnect(id)
      }, 300)
    }
  }

  function tick(seconds: number) {
    if (!active()) return
    for (const [id, client] of clients) {
      const h = hosts[id]
      if (busy.has(id) || reading.has(id) || h.history.blockedFingerprint) continue
      const retry = retryAfter.get(id)
      if (retry) {
        if (Date.now() >= retry) {
          retryAfter.delete(id)
          void reconnect(id)
        }
      } else if (client.getState() === 'online' && (h.state !== 'online' || seconds % 30 === 0))
        void refresh(id)
    }
  }

  return {
    busy,
    review,
    pairHostWithUri,
    persistHosts,
    refresh,
    reconnect,
    restore,
    changed,
    pause,
    tick,
    dispose() {
      disposed = true
      pause()
    },
  }
}
