import { useMandates } from './mandates'
import { overview, catalog, row, rows, str, busyRound, errorText, decisionOf, type Row } from './mobile-data'
import { useDispatch } from './dispatch'
import { useDeliveries } from './delivery'
import { computed, reactive, ref } from 'vue'
import { defineStore } from 'pinia'
import {
  executeE2eePairing,
  MobileHostTunnelClient,
  parsePairingUri,
  type MobileHostConnectionState,
  type MobileRouteMode,
  type PairedHostProfile,
} from '@yss/mobile-e2ee'
import {
  currentDevicePlatform,
  performBiometricVerification,
  secureStorageGet,
  secureStorageSet,
  subscribeAppLifecycle,
} from '@/native/capacitor-bridge'

const HOSTS_STORAGE_KEY = 'paired_hosts_v1'
const DRAFTS_STORAGE_KEY = 'device_drafts_v1'
const L2_WINDOW_MS = 10 * 60 * 1000 // MOB-14: fixed 10 minutes per host, NO sliding extension

export interface HostRuntimeView {
  profile: PairedHostProfile
  state: MobileHostConnectionState
  route: MobileRouteMode | null
  lastSeenAt: string | null
  supportsDispatch: boolean
  platform: string
  stalled: boolean
  synced: boolean
  syncing: boolean
  syncError: string
  projects: Row[]
  authority: number
  statusMessage: string
  expectedFingerprint?: string
  actualFingerprint?: string
  l2WindowExpiresAt: number | null // ms timestamp
  overviewItems: OverviewItemView[]
  botsCatalog: {
    assistants: Array<Record<string, unknown>>
    channels: Array<Record<string, unknown>>
    conversations: Array<Record<string, unknown>>
    version: number
  } | null
  l1Drafts: Array<Record<string, unknown>>
  deliveries: Array<Record<string, unknown>>
  specs: Array<Record<string, unknown>>
  recentAudit: Array<Record<string, unknown>>
}

export interface OverviewItemView {
  id: string
  hostId: string
  hostLabel: string
  section: 'pending' | 'running' | 'recent'
  title: string
  subtitle: string
  botName: string
  project: string
  botId: string
  inputId: string
  roundRequest: string
  conversationId?: string
  jobId?: string
  deliveryId?: string
  mandateId?: string
  statusBadge: string
  updatedAt: string
}

export interface ActiveCockpitState {
  hostId: string
  conversationId: string
  conversation: Record<string, unknown> | null
  rounds: Array<Record<string, unknown>>
  streamEvents: Array<{ seq: number; kind: string; payload: Record<string, unknown>; createdAt: string }>
  projection: Record<string, unknown> | null
  projectionMaskedReason: string | null
  delegations: Array<Record<string, unknown>>
  queuedNotes: Array<Record<string, unknown>>
  loading: boolean
  activeJobId: string | null
  degradedSteerHint: { queuedNoteId: string; text: string } | null
  unconsumedSteerBanner: string | null
  partialInterruptBanner: string | null
  oppositeDecisionBanner: string | null
  reconcilingRequestId: string | null
}

export const useMobileHubStore = defineStore('mobile-hub', () => {
  const hosts = reactive<Record<string, HostRuntimeView>>({})
  const clients = new Map<string, MobileHostTunnelClient>()
  const drafts = reactive<Record<string, string>>({})
  const offlineDraftNotice = reactive<Record<string, boolean>>({})

  const activeTab = ref<'inbox' | 'bots' | 'cockpit' | 'hosts'>('inbox')
  const selectedHostFilter = ref<string>('all')
  const clientOffline = ref(!navigator.onLine)
  const appLocked = ref(false)
  const privacyBlurred = ref(false)
  const revokedBanner = ref<string | null>(null)
  const globalError = ref<string | null>(null)
  const globalToast = ref<string | null>(null)
  const pendingDeepLinkPlaceholder = ref<{ hostId: string; hostLabel: string; message: string } | null>(null)
  const ready = ref(false),
    storageOK = ref(false)
  const search = ref('')
  const previousTarget = ref<{ id: string; conv: string; item?: OverviewItemView }>()
  function resumeConversation() {
    const last = previousTarget.value
    if (last && hosts[last.id]) return openConversation(last.id, last.conv, last.item)
    activeTab.value = 'cockpit'
  }
  const origin = ref<'inbox' | 'bots'>('inbox')
  const selected = ref<OverviewItemView>()
  const engineering = ref(false)
  const inFlight = reactive(new Set<string>())
  const uncertain = reactive(new Set<string>())
  const filteredHosts = computed(() =>
    hostList.value.filter(
      (h) => selectedHostFilter.value === 'all' || selectedHostFilter.value === h.profile.hostId,
    ),
  )
  let epoch = 0,
    securityEpoch = 0,
    maskEpoch = 0
  const refreshVersions = new Map<string, number>()
  const pendingRefresh = new Set<string>()
  const current = (id: string, conv: string) =>
    activeTab.value === 'cockpit' && cockpit.hostId === id && cockpit.conversationId === conv
  const available = (id: string) =>
    !!storageOK.value &&
    !clientOffline.value &&
    !appLocked.value &&
    hosts[id]?.state === 'online' &&
    !hosts[id].stalled
  const online = (id: string, conv: string) => available(id) && current(id, conv)
  const failed = (message: string) => {
    globalError.value = message
  }
  const outbox = useDispatch({
    clients,
    connected: online,
    verify: requireSingleUseL3,
    error: failed,
    interrupted: (id, conv, intent) => {
      const newer = getDraft(id, conv)
      if (intent.draft !== newer) setDraft(id, conv, [intent.draft, newer].filter(Boolean).join('\n'))
      if (current(id, conv)) {
        cockpit.degradedSteerHint = null
        cockpit.partialInterruptBanner = '原轮次已停止，新任务未启动。请核对保留的指令。'
        void reload()
      }
    },
    accepted: (id, conv, intent, data) => {
      if (!intent.body.withdrawQueuedNoteId && getDraft(id, conv) === intent.draft) setDraft(id, conv, '')
      delete offlineDraftNotice[draftKey(id, conv)]
      if (current(id, conv)) {
        cockpit.degradedSteerHint = null
        if (data.degradedToQueue && str(data.queuedNoteId))
          cockpit.degradedSteerHint = { queuedNoteId: str(data.queuedNoteId), text: intent.draft }
        showToast(str(data.message, '主机已受理。'))
        void reload()
      }
      void refreshHostData(id)
    },
  })
  const mandates = useMandates({
    hosts,
    clients,
    available,
    refresh: refreshHostData,
    verify: requireSingleUseL3,
    unlock: ensureL2Window,
  })
  const delivery = useDeliveries({
    hosts,
    clients,
    available,
    verify: requireSingleUseL3,
    refresh: refreshHostData,
    error: failed,
  })

  const nowTick = ref(Date.now())

  function blankCockpit(): ActiveCockpitState {
    return {
      hostId: '',
      conversationId: '',
      conversation: null,
      rounds: [],
      streamEvents: [],
      projection: null,
      projectionMaskedReason: null,
      delegations: [],
      queuedNotes: [],
      loading: false,
      activeJobId: null,
      degradedSteerHint: null,
      unconsumedSteerBanner: null,
      partialInterruptBanner: null,
      oppositeDecisionBanner: null,
      reconcilingRequestId: null,
    }
  }
  const cockpit = reactive(blankCockpit())
  const pending = computed(() => aggregatedInbox.value.filter((v) => v.section === 'pending'))
  const nextItem = computed(() =>
    origin.value === 'inbox' &&
    selected.value &&
    (selectedHostFilter.value === 'all' || selectedHostFilter.value === cockpit.hostId)
      ? pending.value.find(
          (v) => (v.id !== selected.value?.id || v.hostId !== cockpit.hostId) && available(v.hostId),
        )
      : undefined,
  )
  const targetRound = computed(() => {
    const item = selected.value
    if (!item?.jobId && !item?.roundRequest && !item?.inputId)
      return cockpit.rounds.find((r) => r.id === cockpit.activeJobId)
    return cockpit.rounds.find((r) => {
      const b = row(r.bot)
      return (
        (!item.jobId || r.id === item.jobId) &&
        (!item.roundRequest || b.requestId === item.roundRequest || r.requestId === item.roundRequest) &&
        (!item.inputId ||
          [row(b.writeApproval).id, row(b.guiApproval).id, row(b.question).id, row(r.input).id].includes(
            item.inputId,
          ))
      )
    })
  })
  const decision = computed(() => decisionOf(targetRound.value, selected.value?.inputId))
  const question = computed(() => {
    const input = row(row(targetRound.value?.bot).question),
      expected = selected.value?.inputId
    return expected && expected !== input.id ? ({} as Row) : input
  })

  let lifecycleCleanup: (() => void) | null = null
  let clockTimer: ReturnType<typeof setInterval> | null = null

  const hostList = computed(() => Object.values(hosts))

  /** FR-01.3 / AC-02: Disambiguate same-name hosts by appending `· <4-char shortFingerprint>`. */
  function hostDisplayLabel(hostId: string): string {
    const h = hosts[hostId]
    if (!h) return hostId
    const alias = h.profile.hostAlias
    const duplicates = hostList.value.filter((item) => item.profile.hostAlias === alias).length > 1
    return duplicates ? `${alias} · ${h.profile.shortFingerprint}` : alias
  }

  /** Cross-host aggregated inbox deduplicated per host (FR-03.1 / AC-02). */
  const aggregatedInbox = computed<OverviewItemView[]>(() => {
    const out: OverviewItemView[] = []
    for (const h of hostList.value) {
      if (selectedHostFilter.value !== 'all' && selectedHostFilter.value !== h.profile.hostId) continue
      const seen = new Set<string>()
      for (const item of h.overviewItems) {
        const key = `${h.profile.hostId}:${item.id}`
        if (seen.has(key)) continue
        seen.add(key)
        out.push({ ...item, hostLabel: hostDisplayLabel(h.profile.hostId) })
      }
    }
    return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  })

  const totalPendingCount = computed(() =>
    hostList.value.reduce((acc, h) => acc + h.overviewItems.filter((i) => i.section === 'pending').length, 0),
  )

  function l2RemainingSeconds(hostId: string): number {
    const exp = hosts[hostId]?.l2WindowExpiresAt
    if (!exp) return 0
    return Math.min(
      L2_WINDOW_MS / 1000,
      Math.max(0, Math.ceil((exp - Math.max(Date.now(), nowTick.value)) / 1000)),
    )
  }
  function l2Countdown(hostId: string) {
    const seconds = l2RemainingSeconds(hostId)
    return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
  }

  function clearAllL2Windows() {
    for (const h of Object.values(hosts)) {
      h.l2WindowExpiresAt = null
    }
  }

  function lockHostL2Window(hostId: string) {
    if (hosts[hostId]) {
      securityEpoch++
      hosts[hostId].l2WindowExpiresAt = null
      showToast('已立即上锁本主机 L2 生物识别提权窗。')
    }
  }

  function showToast(msg: string) {
    globalToast.value = msg
    setTimeout(() => {
      if (globalToast.value === msg) globalToast.value = null
    }, 3500)
  }

  function draftKey(hostId: string, conversationId: string): string {
    return `${hostId}:${conversationId}`
  }

  function getDraft(hostId: string, conversationId: string): string {
    return drafts[draftKey(hostId, conversationId)] ?? ''
  }

  function setDraft(hostId: string, conversationId: string, text: string) {
    const key = draftKey(hostId, conversationId)
    drafts[key] = text
    void saveDrafts()
  }

  // A job completion and a host notice may carry the same refund. Commit its
  // identity and draft together before acknowledging it on either route.
  const refunded = new Set<string>()
  async function returnSteers(host: string, conv: string, items: readonly { steerId: string; text: string }[]) {
    const client = clients.get(host)
    if (!client || !items.length) return
    const fresh = items.filter((item) => {
      const id = host + ':' + item.steerId
      if (!item.steerId || refunded.has(id)) return false
      refunded.add(id)
      return true
    })
    if (fresh.length)
      prependUnconsumedSteersToDraft(
        host,
        conv,
        fresh.map((i) => i.text),
      )
    if (!(await saveDrafts()) || clients.get(host) !== client) return
    try {
      await client.request({
        method: 'POST',
        path: '/api/mobile/self/unconsumed-steers/ack',
        body: { steerIds: items.map((i) => i.steerId) },
      })
    } catch {
      /* An unacknowledged item is reconciled on the next host notice. */
    }
  }

  /** FR-04.4 / E-05 / AC-07: Non-overwriting prepend of unconsumed steers into local draft! */
  function prependUnconsumedSteersToDraft(hostId: string, conversationId: string, texts: string[]) {
    if (texts.length === 0) return
    const existing = getDraft(hostId, conversationId)
    const prefix = texts.join('\n')
    const merged = existing.trim() ? `${prefix}\n${existing}` : prefix
    drafts[draftKey(hostId, conversationId)] = merged
    if (cockpit.hostId === hostId && cockpit.conversationId === conversationId) {
      cockpit.unconsumedSteerBanner =
        '上一轮已结束/中止，未送达的引导指令已前置退回输入框（原有草稿未覆盖），可修改后重新发送。'
    }
  }

  let hostSave = Promise.resolve()
  async function persistHosts() {
    const profiles = JSON.stringify(Object.values(hosts).map((h) => h.profile))
    hostSave = hostSave.catch(() => {}).then(() => secureStorageSet(HOSTS_STORAGE_KEY, profiles))
    try {
      await hostSave
    } catch {
      storageOK.value = false
      failed('未能安全保存配对信息，请在目标主机核对设备状态。')
    }
  }

  let draftSave = Promise.resolve(true)
  function saveDrafts() {
    const body = JSON.stringify({ format: 2, drafts, refunded: [...refunded] })
    draftSave = draftSave
      .then(() => secureStorageSet(DRAFTS_STORAGE_KEY, body))
      .then(() => true)
      .catch(() => {
        failed('草稿安全存储失败，请保留输入。')
        return false
      })
    return draftSave
  }

  function lockApp() {
    securityEpoch++
    clearAllL2Windows()
    cockpit.projection = null
    maskEpoch++
    delivery.invalidate()
    mandates.close()
    if (hostList.value.length) privacyBlurred.value = appLocked.value = true
  }

  async function unlockAppLock() {
    if (inFlight.has('unlock')) return false
    inFlight.add('unlock')
    const stamp = securityEpoch
    try {
      const result = await performBiometricVerification({
        title: '解锁 YSS Bot',
        subtitle: '核验身份后查看主机和会话',
        allowDevicePasscode: true,
      })
      if (!result.verified || stamp !== securityEpoch) {
        failed(result.reason || '未解锁，请重新核验。')
        return false
      }
      privacyBlurred.value = appLocked.value = false
      globalError.value = null
      for (const h of hostList.value) void refreshHostData(h.profile.hostId)
      if (activeTab.value === 'cockpit') void reload()
      followDeepLink()
      return true
    } finally {
      inFlight.delete('unlock')
    }
  }

  // Retrying verification only dismisses its own previous message. Keep
  // unrelated transport errors and other hosts' warnings visible.
  let verificationFailure: { host: string; message: string } | undefined
  function verificationFailed(host: string, message: string) {
    verificationFailure = { host, message }
    failed(message)
  }
  function retryVerification(host: string) {
    if (verificationFailure?.host !== host) return
    if (globalError.value === verificationFailure.message) globalError.value = null
    verificationFailure = undefined
  }

  async function ensureL2Window(id: string, summary: string) {
    retryVerification(id)
    const h = hosts[id],
      stamp = securityEpoch,
      authority = h.authority
    if (h.l2WindowExpiresAt && h.l2WindowExpiresAt > Date.now()) return true
    const result = await performBiometricVerification({
      title: summary,
      subtitle: hostDisplayLabel(id) + ' · 本机核验有效 10 分钟',
      allowDevicePasscode: true,
    })
    if (
      !result.verified ||
      stamp !== securityEpoch ||
      !available(id) ||
      h !== hosts[id] ||
      authority !== h.authority
    ) {
      verificationFailed(id, result.reason || '未完成核验，待办仍保留。')
      return false
    }
    if (!h.l2WindowExpiresAt || h.l2WindowExpiresAt <= Date.now())
      h.l2WindowExpiresAt = Date.now() + L2_WINDOW_MS
    return true
  }

  async function requireSingleUseL3(id: string, summary: string, details: string[]) {
    retryVerification(id)
    const h = hosts[id],
      stamp = securityEpoch
    if (!available(id) || !h.profile.highPrivilege) {
      failed('请先在目标主机授予这台设备 L3 权限。')
      return null
    }
    const authority = h.authority
    const result = await performBiometricVerification({
      title: summary,
      subtitle: [hostDisplayLabel(id), ...details].join(' · ').slice(0, 140),
      allowDevicePasscode: false,
    })
    if (
      !result.verified ||
      !result.attestationId ||
      stamp !== securityEpoch ||
      !available(id) ||
      h !== hosts[id] ||
      authority !== h.authority ||
      !h.profile.highPrivilege
    ) {
      verificationFailed(id, result.reason || '未完成本次生物识别，请重新核对。')
      return null
    }
    return result.attestationId
  }

  function attachHostClient(profile: PairedHostProfile) {
    const existing = clients.get(profile.hostId)
    if (existing) existing.disconnect()

    hosts[profile.hostId] = {
      profile,
      state: clientOffline.value ? 'client_offline' : 'connecting',
      route: null,
      lastSeenAt: null,
      supportsDispatch: false,
      platform: '',
      stalled: false,
      synced: false,
      syncing: false,
      syncError: '',
      projects: [],
      authority: 0,
      statusMessage: '',
      l2WindowExpiresAt: null,
      overviewItems: [],
      botsCatalog: null,
      l1Drafts: [],
      deliveries: [],
      specs: [],
      recentAudit: [],
    }

    const client = new MobileHostTunnelClient(profile, {
      onStateChange: (nextState, detail) => {
        const entry = hosts[profile.hostId]
        if (!entry || clients.get(profile.hostId) !== client) return
        const prevState = entry.state
        if (nextState !== 'online') {
          entry.l2WindowExpiresAt = null
          entry.authority++
          entry.syncing = false
          refreshVersions.delete(profile.hostId)
        }
        entry.state = nextState
        entry.route = detail?.route ?? null
        entry.statusMessage = detail?.reason ?? ''
        entry.expectedFingerprint = detail?.expectedFingerprint
        entry.actualFingerprint = detail?.actualFingerprint
        if (nextState === 'online') {
          entry.lastSeenAt = new Date().toISOString()
          entry.profile = client.getProfile()
          void persistHosts()
          void refreshHostData(profile.hostId)
          void client.subscribeChanges()
          if (cockpit.hostId === profile.hostId) void reload()
          // MOB-10 / AC-15: After reconnecting from host_offline, notify user to manually review drafts (NEVER auto-replay!)
          if (prevState !== 'online') {
            for (const key of Object.keys(drafts)) {
              if (key.startsWith(`${profile.hostId}:`) && drafts[key]?.trim()) {
                offlineDraftNotice[key] = true
              }
            }
          }
        } else if (nextState === 'host_revoked') {
          // FR-02.3 / E-03 / AC-04: Host-isolated revocation — wipe ONLY this host, NEVER lock out other online hosts!
          handleHostIsolatedRevocation(profile.hostId, detail?.reason ?? '连接已被主机端吊销')
        }
      },
      onChangesEvent: () => {
        if (clients.get(profile.hostId) !== client) return
        void refreshHostData(profile.hostId)
        if (cockpit.hostId === profile.hostId) void reload()
      },
      onJobEvent: (jobId, event) => {
        if (
          cockpit.hostId === profile.hostId &&
          cockpit.activeJobId === jobId &&
          clients.get(profile.hostId) === client
        ) {
          if (!cockpit.streamEvents.some((e) => e.seq === event.seq)) {
            cockpit.streamEvents.push(event)
            if (['inputRequested', 'botWriteApproval', 'botGuiApproval'].includes(event.kind)) void reload()
          }
        }
      },
      onJobEnd: (jobId, _status, unconsumedSteers) => {
        if (clients.get(profile.hostId) !== client) return
        if (cockpit.hostId === profile.hostId && cockpit.activeJobId === jobId && unconsumedSteers) {
          void returnSteers(
            profile.hostId,
            cockpit.conversationId,
            unconsumedSteers.filter((s) => s.deviceId === profile.deviceId),
          )
        }
        if (cockpit.hostId === profile.hostId && cockpit.activeJobId === jobId) {
          void reload()
        }
        void refreshHostData(profile.hostId)
      },
      onHostNotice: (notice) => {
        const entry = hosts[profile.hostId]
        if (!entry || clients.get(profile.hostId) !== client) return
        if (notice.type === 'l3_grant_changed') {
          entry.l2WindowExpiresAt = null
          entry.authority++
          if (delivery.state.host === profile.hostId) delivery.invalidate()
          if (mandates.state.target?.host === profile.hostId) mandates.close()
          entry.profile = { ...entry.profile, highPrivilege: notice.highPrivilege }
          void persistHosts()
          showToast(
            notice.highPrivilege
              ? `主机「${hostDisplayLabel(profile.hostId)}」已为本机开启 L3 桌面高权。`
              : `主机「${hostDisplayLabel(profile.hostId)}」已关闭本机 L3 桌面高权（L0–L2 连接保持在线）。`,
          )
        } else if (notice.type === 'human_handoff_mask') {
          if (cockpit.hostId === profile.hostId && cockpit.conversationId === notice.conversationId) {
            // FR-07.2 / E-11 / AC-13: Instantly destroy rendered frame on human_handoff!
            maskEpoch++
            cockpit.projection = null
            cockpit.projectionMaskedReason = notice.reason
          }
        } else if (notice.type === 'unconsumed_steer') {
          void returnSteers(profile.hostId, notice.conversationId, notice.items)
        }
      },
    })

    clients.set(profile.hostId, client)
    if (!clientOffline.value) {
      void client.connect()
    }
  }

  function handleHostIsolatedRevocation(hostId: string, reason: string) {
    if (!hosts[hostId]) return
    const label = hostDisplayLabel(hostId)
    const client = clients.get(hostId)
    clients.delete(hostId)
    client?.disconnect()
    delete hosts[hostId]
    // Purge only this host's drafts/notices
    for (const k of Object.keys(drafts)) {
      if (k.startsWith(`${hostId}:`)) delete drafts[k]
    }
    for (const key of Object.keys(offlineDraftNotice))
      if (key.startsWith(hostId + ':')) delete offlineDraftNotice[key]
    for (const key of uncertain) if (key.startsWith(hostId + ':')) uncertain.delete(key)
    for (const id of refunded) if (id.startsWith(hostId + ':')) refunded.delete(id)
    void saveDrafts()
    void outbox.purge(hostId)
    delivery.purge(hostId)
    if (mandates.state.target?.host === hostId) mandates.close()
    if (pendingDeepLinkPlaceholder.value?.hostId === hostId) cancelLink()
    void persistHosts()
    if (reason) revokedBanner.value = '主机「' + label + '」已撤销配对，请重新配对。'
    if (previousTarget.value?.id === hostId) previousTarget.value = undefined
    if (cockpit.hostId === hostId) leaveCockpit()
    if (!hostList.value.length) activeTab.value = 'hosts'
    if (selectedHostFilter.value === hostId) selectedHostFilter.value = 'all'
  }

  async function refreshHostData(hostId: string) {
    const client = clients.get(hostId),
      entry = hosts[hostId]
    if (!client || !entry || entry.state !== 'online' || appLocked.value) return
    if (entry.syncing) {
      pendingRefresh.add(hostId)
      return
    }
    const turn = (refreshVersions.get(hostId) ?? 0) + 1,
      authority = entry.authority
    refreshVersions.set(hostId, turn)
    entry.syncing = true
    const get = async (path: string) => {
      try {
        const r = await client.request<Row>({ method: 'GET', path })
        if (r.status === 200) return r.body
      } catch {}
      return undefined
    }
    const [inbox, bots, self, l1, list, snap] = await Promise.all(
      [
        '/api/bots/overview',
        '/api/bots',
        '/api/mobile/self/status',
        '/api/l1-drafts',
        '/api/bots/deliveries',
        '/api/workbench/catalog',
      ].map(get),
    )
    if (
      entry !== hosts[hostId] ||
      entry.state !== 'online' ||
      refreshVersions.get(hostId) !== turn ||
      authority !== entry.authority
    ) {
      if (
        entry === hosts[hostId] &&
        entry.state === 'online' &&
        authority !== entry.authority &&
        !refreshVersions.has(hostId)
      )
        void refreshHostData(hostId)
      else if (
        entry === hosts[hostId] &&
        authority !== entry.authority &&
        turn === refreshVersions.get(hostId)
      ) {
        entry.syncing = false
        void refreshHostData(hostId)
      }
      return
    }
    entry.syncing = false
    entry.synced = Array.isArray(inbox?.items)
    if (entry.synced) entry.overviewItems = overview(hostId, rows(inbox?.items))
    if (bots) entry.botsCatalog = catalog(bots)
    const device = row(self?.device)
    entry.supportsDispatch = row(self?.mobileCapabilities).deliveryPreview === 1
    entry.stalled = !self
    entry.syncError =
      !inbox || !Array.isArray(inbox.items)
        ? '待办未同步'
        : !entry.botsCatalog || !bots
          ? '助手目录未同步'
          : !self
            ? '主机状态未同步'
            : !list
              ? '交付记录未同步'
              : ''
    if (self && typeof device.highPrivilege === 'boolean') {
      if (device.highPrivilege !== entry.profile.highPrivilege) {
        entry.authority++
        entry.l2WindowExpiresAt = null
        if (delivery.state.host === hostId) delivery.invalidate()
        if (mandates.state.target?.host === hostId) mandates.close()
      }
      entry.profile = {
        ...entry.profile,
        highPrivilege: device.highPrivilege,
        canDeliver: self.canDeliver === true,
        hostAlias: str(self.hostAlias, entry.profile.hostAlias),
      }
      entry.platform = str(self.platform)
      entry.recentAudit = rows(self.recentAudit)
      entry.lastSeenAt = new Date().toISOString()
    }
    if (l1) entry.l1Drafts = rows(l1.items)
    if (list) entry.deliveries = rows(list.items ?? list.deliveries ?? list)
    if (snap) entry.specs = rows(snap.specs)
    if (bots || snap) entry.projects = rows(bots?.projects ?? snap?.projects)
    if (pendingRefresh.delete(hostId)) void refreshHostData(hostId)
    followDeepLink()
  }
  async function pairHostWithUri(pairingUri: string, deviceName: string, relayToken?: string) {
    globalError.value = null
    if (!storageOK.value || appLocked.value) throw new Error('安全存储不可用，请先解锁。')
    const qr = parsePairingUri(pairingUri)
    const { profile } = await executeE2eePairing({
      qr,
      deviceName: deviceName.trim() || 'YSS 移动设备',
      devicePlatform: currentDevicePlatform(),
      ...(relayToken?.trim() ? { relayToken: relayToken.trim() } : {}),
    })
    attachHostClient(profile)
    await persistHosts()
    showToast(`已安全配对主机「${profile.hostAlias}」（默认关闭 L3 桌面高权）。`)
    return profile
  }

  async function voluntaryUnpairHost(hostId: string) {
    const client = clients.get(hostId)
    const entry = hosts[hostId]
    if (!entry) return
    const label = hostDisplayLabel(hostId)
    let onlineUnpaired = false
    if (client && entry.state === 'online') {
      try {
        const result = await client.request({ method: 'POST', path: '/api/mobile/self/unpair', body: {} })
        if (result.status >= 400) throw new Error()
        onlineUnpaired = true
      } catch {
        if (hosts[hostId]) failed('未确认主机已解除配对，请刷新后重试。')
        return
      }
    }
    if (entry !== hosts[hostId]) return
    handleHostIsolatedRevocation(hostId, '')
    showToast(
      onlineUnpaired
        ? `已解绑主机「${label}」并释放主机端配额。`
        : `主机「${label}」当前离线，已清除本机缓存与私钥，主机端剩余配额请回本机清理。`,
    )
  }

  function resetConversation() {
    epoch++
    if (cockpit.activeJobId) void clients.get(cockpit.hostId)?.unsubscribeJob(cockpit.activeJobId)
    Object.assign(cockpit, blankCockpit())
    selected.value = undefined
  }
  function leaveCockpit() {
    resetConversation()
    activeTab.value = origin.value
  }
  async function openItem(item: OverviewItemView) {
    if (!hosts[item.hostId]) return
    cancelLink()
    if (item.deliveryId) {
      if (activeTab.value === 'cockpit') resetConversation()
      engineering.value = true
      activeTab.value = 'bots'
      if (item.mandateId && item.section === 'pending') {
        await mandates.open({
          host: item.hostId,
          id: item.mandateId,
          kind: 'mandate',
          deliveryId: item.deliveryId,
        })
      } else await delivery.open(item.hostId, item.deliveryId, item.roundRequest)
    } else if (item.conversationId) {
      await openConversation(item.hostId, item.conversationId, item)
    } else failed('此事项缺少定位信息，请回到工作台核对。')
  }
  async function openConversation(id: string, conv: string, item?: OverviewItemView) {
    if (!hosts[id] || appLocked.value) return
    cancelLink()
    if (activeTab.value !== 'cockpit') origin.value = activeTab.value === 'bots' ? 'bots' : 'inbox'
    resetConversation()
    selected.value = item
    previousTarget.value = { id, conv, item }
    globalError.value = null
    cockpit.hostId = id
    cockpit.conversationId = conv
    activeTab.value = 'cockpit'
    await reload()
  }
  async function reload() {
    const { hostId: id, conversationId: conv } = cockpit
    const client = clients.get(id)
    if (!client || !current(id, conv) || appLocked.value || hosts[id]?.state !== 'online') return
    const turn = ++epoch,
      mask = maskEpoch
    const valid = () => turn === epoch && clients.get(id) === client && online(id, conv)
    const path = '/api/bots/' + encodeURIComponent(conv)
    const read = async (url: string) => {
      try {
        const result = await client.request<Row>({ method: 'GET', path: url })
        if (result.status === 200) return result.body
      } catch {}
      return undefined
    }
    cockpit.loading = !cockpit.conversation
    const data = await read(path)
    if (turn === epoch) cockpit.loading = false
    if (!valid()) return
    if (!data || row(data.conversation).id !== conv || !Array.isArray(data.rounds)) {
      failed('原会话暂时无法核对，请刷新或返回收件箱。')
      return
    }
    cockpit.conversation = row(data.conversation)
    cockpit.rounds = rows(data.rounds)
    const nextJobId = str([...cockpit.rounds].reverse().find(busyRound)?.id) || null
    if (nextJobId !== cockpit.activeJobId) {
      if (cockpit.activeJobId) void client.unsubscribeJob(cockpit.activeJobId)
      cockpit.activeJobId = nextJobId
      cockpit.streamEvents = []
      if (nextJobId) void client.subscribeJob(nextJobId)
    }
    for (const r of cockpit.rounds) {
      const bot = row(r.bot)
      for (const a of [row(bot.writeApproval), row(bot.guiApproval)]) {
        if (a.id && a.status !== 'pending') uncertain.delete(id + ':' + a.id)
      }
    }
    void Promise.all([
      read(path + '/embedded-browser/projection'),
      read('/api/bots/delegations/conversations/' + encodeURIComponent(conv)),
      read('/api/bots/queued-notes'),
    ]).then(([projection, delegations, queued]) => {
      if (!valid()) return
      if (mask === maskEpoch) {
        const masked = projection?.isExternalRedacted || (decision.value.handoff && decision.value.active)
        cockpit.projection = masked ? null : (projection ?? null)
        cockpit.projectionMaskedReason = masked
          ? str(projection?.displayHostOnly, '人工接管中，画面已隐藏')
          : null
      }
      cockpit.delegations = rows(delegations?.items ?? delegations)
      cockpit.queuedNotes = rows(queued?.items).filter(
        (n) => n.targetKind === 'conversation' && n.targetId === conv,
      )
    })
    return true
  }

  async function createNewConversation(id: string, ownerId: string) {
    const client = clients.get(id),
      entry = hosts[id],
      key = 'new:' + id
    if (!client || !available(id) || !entry.botsCatalog || inFlight.has(key)) return
    const filter = selectedHostFilter.value
    const permitted = () =>
      clients.get(id) === client &&
      available(id) &&
      activeTab.value === 'bots' &&
      !engineering.value &&
      selectedHostFilter.value === filter
    inFlight.add(key)
    try {
      const res = await client.request<Row>({
        method: 'POST',
        path: '/api/bots',
        body: { action: 'newConversation', ownerId, version: entry.botsCatalog.version },
      })
      if (!permitted()) return
      if (res.status >= 400 || !str(res.body?.selectedId)) {
        failed(errorText(res.body, '请刷新会话目录，核对新会话。'))
        return
      }
      void refreshHostData(id)
      await openConversation(id, str(res.body.selectedId))
    } catch {
      if (permitted()) failed('请刷新列表核对新会话，避免重复创建。')
    } finally {
      inFlight.delete(key)
    }
  }
  async function changeQueue(action: 'edit' | 'withdraw' | 'send', notes: Row[], text: string) {
    const { hostId: id, conversationId: conv } = cockpit,
      client = clients.get(id)
    const key = 'queue:' + id + ':' + conv
    if (!client || !online(id, conv) || inFlight.has(key) || !notes.length)
      return '请先恢复连接并核对排队内容。'
    if (
      notes.some(
        (n) =>
          !n.id || !n.revision || !cockpit.queuedNotes.some((v) => v.id === n.id && v.revision === n.revision),
      )
    )
      return '内容已更新，请取消后重新核对。'
    const sending = action === 'send',
      editing = action === 'edit'
    if (
      sending &&
      (cockpit.activeJobId || !cockpit.conversation?.runtime || notes.some((n) => n.status !== 'readyToSend'))
    )
      return '请先刷新会话。'
    if (editing && (!text.trim() || text.trim().length > 2000)) return '每条排队指令需为 1～2000 字。'
    const first = notes[0]
    const path = sending
      ? '/api/bots/conversations/' + encodeURIComponent(conv) + '/queued-notes/send'
      : '/api/bots/queued-notes/' + encodeURIComponent(str(first.id)) + (editing ? '' : '/withdraw')
    const body = sending
      ? { expectedNotes: notes.map((n) => ({ id: n.id, revision: n.revision })) }
      : { expectedRevision: first.revision, ...(editing ? { content: text.trim() } : {}) }
    inFlight.add(key)
    try {
      const res = await client.request<Row>({
        method: editing ? 'PATCH' : 'POST',
        path,
        body,
        verifyLevel: 'L1',
      })
      if (!online(id, conv) || client !== clients.get(id)) return '请刷新原会话。'
      if (res.status >= 400) return errorText(res.body, '主机未确认，请刷新核对。')
      if (sending ? !row(res.body.job).id : res.body.id !== first.id) return '返回目标不一致，请刷新核对。'
      if (cockpit.degradedSteerHint?.queuedNoteId === first.id) cockpit.degradedSteerHint = null
      if (!sending)
        cockpit.queuedNotes = cockpit.queuedNotes.flatMap((n) =>
          n.id !== first.id ? [n] : editing ? [res.body] : [],
        )
      else cockpit.queuedNotes = cockpit.queuedNotes.filter((n) => !notes.some((v) => v.id === n.id))
      return ''
    } catch {
      return '尚未确认，请刷新排队记录。'
    } finally {
      inFlight.delete(key)
      if (current(id, conv)) void reload()
    }
  }

  function submitDraft(
    mode?: 'steer' | 'queue' | 'interrupt',
    withdrawQueuedNoteId?: string,
    confirmAbortWaiting = false,
    recipient = '',
  ) {
    const { hostId: id, conversationId: conv, conversation: c, activeJobId: job } = cockpit
    const draft = withdrawQueuedNoteId ? (cockpit.degradedSteerHint?.text ?? '') : getDraft(id, conv)
    if (!online(id, conv) || !c || (!draft.trim() && !withdrawQueuedNoteId) || !!mode !== !!job) return
    if (job) {
      const active = cockpit.rounds.find((r) => r.id === job)
      if (!active || (decisionOf(active).handoff && decisionOf(active).active)) return
      if (mode === 'steer' && active.status === 'waitingInput') {
        failed('请先办理原卡，或选择排队。')
        return
      }
      if (mode === 'interrupt' && !confirmAbortWaiting) return
      if (mode === 'queue' && (draft.trim().length > 2000 || cockpit.queuedNotes.length >= 5)) {
        failed('最多排队 5 条，每条不超过 2000 字。')
        return
      }
    }
    const body: Row = job
      ? {
          mode,
          text: draft.trim(),
          ...(withdrawQueuedNoteId ? { withdrawQueuedNoteId } : {}),
          ...(confirmAbortWaiting ? { confirmAbortWaiting: true } : {}),
        }
      : {
          prompt: draft.trim(),
          assistantId: recipient || str(c.assistantId, str(c.ownerId)),
          version: Number(c.version ?? 0),
          draftVersion: Number(row(c.draft).version ?? 0),
          grantId: row(c.grant).id ?? null,
        }
    const permission = str(row(c.mobilePermissions)[recipient || str(c.ownerId)], str(c.permission))
    if (!job && !permission) {
      failed('主机未提供有效权限，请先更新工作台。')
      return
    }
    const effective = row(cockpit.rounds.find((r) => r.id === job)?.bot).accessMode
    return outbox.submit(id, conv, 'new', {
      body,
      job: job ?? undefined,
      draft,
      fullAccess: [permission, c.permission, effective].includes('fullAccess'),
    })
  }
  async function resolveJobInput(allow: boolean) {
    const { hostId: id, conversationId: conv, activeJobId: job } = cockpit
    const { a, isGui, handoff, scopeOK } = decision.value
    const client = clients.get(id),
      requestId = str(a.id),
      key = id + ':' + requestId
    const valid = () =>
      online(id, conv) &&
      clients.get(id) === client &&
      targetRound.value?.id === job &&
      job === cockpit.activeJobId &&
      decision.value.a.id === requestId &&
      decision.value.a.status === 'pending'
    if (!job || !client || !requestId || !valid() || inFlight.has(key) || uncertain.has(key)) return
    if (allow && (handoff || (!isGui && !scopeOK))) {
      failed('无法在手机上批准该操作，请回到目标主机查看。')
      return
    }
    const authority = hosts[id].authority,
      stamp = securityEpoch,
      evidence = JSON.stringify(a)
    inFlight.add(key)
    try {
      const level = !allow ? (isGui ? 'L0' : 'L1') : isGui ? 'L3' : 'L2'
      const att = level === 'L3' ? await requireSingleUseL3(id, '核验桌面控制', [str(a.summary)]) : undefined
      if (att === null || (level === 'L2' && !(await ensureL2Window(id, '核验本轮写入')))) return
      if (allow && !(await reload())) return
      if (
        !valid() ||
        authority !== hosts[id]?.authority ||
        stamp !== securityEpoch ||
        evidence !== JSON.stringify(decision.value.a) ||
        (level === 'L2' && Number(hosts[id].l2WindowExpiresAt) <= Date.now())
      ) {
        if (current(id, conv)) {
          if (
            decision.value.a.id === requestId &&
            decision.value.a.answer &&
            decision.value.a.answer !== (allow ? 'allow' : 'deny')
          )
            cockpit.oppositeDecisionBanner = '本次操作未生效，其他端已先办理。'
          else failed('目标或权限已变化，请核对原卡。')
        }
        return
      }
      uncertain.add(key)
      const res = await client.request<Row>({
        method: 'POST',
        path: '/api/jobs/' + job + '/input',
        body: { requestId, value: allow ? 'allow' : 'deny' },
        verifyLevel: level,
        verifyMethod:
          level === 'L0' || level === 'L1'
            ? 'none'
            : level === 'L2'
              ? 'biometric_l2_window'
              : 'biometric_l3_single',
        verifyAttestationId: att,
      })
      if (res.status >= 400) {
        if (res.status < 500 && res.status !== 408) uncertain.delete(key)
        if (current(id, conv)) {
          const msg = errorText(res.body, '主机未接受决定。')
          if (
            row(row(res.body).error).context &&
            row(row(row(res.body).error).context).oppositeDecision === 'true'
          )
            cockpit.oppositeDecisionBanner = msg
          else failed(msg)
        }
      }
    } catch {
      if (current(id, conv)) failed('决定待核对，请刷新原卡，勿重复办理。')
    } finally {
      inFlight.delete(key)
      if (current(id, conv) && job === cockpit.activeJobId) void reload()
      void refreshHostData(id)
    }
  }

  async function answerQuestion(value: string) {
    const { hostId: id, conversationId: conv, activeJobId: job } = cockpit
    const r = targetRound.value,
      requestId = str(question.value.id)
    const key = id + ':' + requestId
    if (
      !online(id, conv) ||
      !job ||
      r?.id !== job ||
      !requestId ||
      !value.trim() ||
      inFlight.has(key) ||
      uncertain.has(key)
    )
      return
    inFlight.add(key)
    uncertain.add(key)
    try {
      const response = await clients.get(id)!.request<Row>({
        method: 'POST',
        path: '/api/jobs/' + job + '/input',
        body: { requestId, value },
        verifyLevel: 'L1',
      })
      if (response.status >= 400) {
        if (response.status < 500 && response.status !== 408) uncertain.delete(key)
        if (current(id, conv)) failed(errorText(response.body, '主机未确认答复。'))
      }
    } catch {
      if (current(id, conv)) failed('答复状态待核对，请刷新原卡。')
    } finally {
      inFlight.delete(key)
      if (current(id, conv)) void reload()
      void refreshHostData(id)
    }
  }
  async function cancelAction(path: string) {
    const { hostId: id, conversationId: conv } = cockpit
    const client = clients.get(id)
    if (!client || hosts[id]?.state !== 'online' || appLocked.value || inFlight.has(path)) return
    inFlight.add(path)
    try {
      const res = await client.request<Row>({ method: 'POST', path, body: {}, verifyLevel: 'L0' })
      if (!current(id, conv)) return
      if (res.status >= 400) failed(errorText(res.body, '主机未接受停止请求。'))
      else {
        showToast('已提交停止请求，请核对执行状态。')
        void reload()
      }
    } catch {
      if (current(id, conv)) failed('未确认停止，请刷新或回到主机处理。')
    } finally {
      inFlight.delete(path)
    }
  }
  function emergencyStopJob() {
    if (cockpit.activeJobId) return cancelAction('/api/jobs/' + cockpit.activeJobId + '/cancel')
  }
  function cancelDelegation(delegationId?: string) {
    return cancelAction(
      '/api/bots/delegations/' +
        (delegationId
          ? encodeURIComponent(delegationId) + '/cancel'
          : 'conversations/' + encodeURIComponent(cockpit.conversationId) + '/cancel-all'),
    )
  }
  let link: URLSearchParams | undefined
  function cancelLink() {
    link = undefined
    pendingDeepLinkPlaceholder.value = null
  }
  function followDeepLink() {
    const params = link
    if (!params || appLocked.value) return
    const id = params.get('hostId') ?? '',
      host = hosts[id]
    if (!host || !available(id) || !host.synced || host.syncing) return
    const keys = ['conversationId', 'jobId', 'deliveryId'] as const
    const item = host.overviewItems.find(
      (i) =>
        keys.every((k) => !params.has(k) || i[k] === params.get(k)) &&
        (!params.has('itemId') || i.id === params.get('itemId')) &&
        (!params.has('requestId') || [i.inputId, i.roundRequest].includes(params.get('requestId')!)),
    )
    cancelLink()
    if (item) void openItem(item)
    else if (
      params.has('conversationId') &&
      !['jobId', 'deliveryId', 'itemId', 'requestId'].some((k) => params.has(k)) &&
      host.botsCatalog?.conversations.some((c) => c.id === params.get('conversationId'))
    )
      void openConversation(id, params.get('conversationId')!)
    else failed('待办已变化，请在对应主机核对最新状态。')
  }
  function handleDeepLink(url: string) {
    try {
      // Older Android WebViews parse the authority of custom schemes as an opaque path.
      const match = /^yssbot:\/\/open\/?\?([^#]+)$/i.exec(url)
      if (!match) return
      const params = new URLSearchParams(match[1])
      const id = params.get('hostId')
      const keys = ['conversationId', 'deliveryId', 'itemId', 'jobId']
      if (!id || !Object.prototype.hasOwnProperty.call(hosts, id) || !keys.some((k) => params.get(k))) return
      if (['hostId', 'requestId', ...keys].some((k) => params.getAll(k).length > 1)) return
      if (cockpit.hostId) leaveCockpit()
      delivery.close()
      mandates.close()
      activeTab.value = 'inbox'
      link = params
      pendingDeepLinkPlaceholder.value = {
        hostId: id,
        hostLabel: hostDisplayLabel(id),
        message: '等待目标主机同步原卡',
      }
      followDeepLink()
    } catch {}
  }
  async function bootstrap() {
    try {
      const profiles = JSON.parse((await secureStorageGet(HOSTS_STORAGE_KEY)) ?? '[]') as PairedHostProfile[]
      const legacy = localStorage.getItem(DRAFTS_STORAGE_KEY)
      const stored = await secureStorageGet(DRAFTS_STORAGE_KEY)
      const saved = JSON.parse(stored ?? legacy ?? '{}')
      Object.assign(drafts, saved.format === 2 ? saved.drafts : saved)
      if (saved.format === 2) for (const key of saved.refunded) refunded.add(key)
      if (legacy) {
        if (!(await saveDrafts())) throw new Error('未保存原草稿')
        localStorage.removeItem(DRAFTS_STORAGE_KEY)
      }
      await outbox.restore()
      await delivery.restore()
      storageOK.value = true
      appLocked.value = profiles.length > 0
      if (!profiles.length) activeTab.value = 'hosts'
      for (const profile of profiles) attachHostClient(profile)
    } catch (e) {
      failed(e instanceof Error ? e.message : '无法读取设备安全存储。')
    } finally {
      ready.value = true
    }
    clockTimer = setInterval(() => {
      nowTick.value = Date.now()
      for (const h of Object.values(hosts)) {
        if (h.l2WindowExpiresAt && h.l2WindowExpiresAt <= nowTick.value) {
          h.l2WindowExpiresAt = null
        }
      }
    }, 1000)

    lifecycleCleanup = subscribeAppLifecycle({
      onBackground: lockApp,
      onNetworkChange: (online) => {
        clientOffline.value = !online
        for (const client of clients.values()) {
          client.setClientOffline(!online)
        }
      },
      onDeepLink: handleDeepLink,
    })
  }

  function dispose() {
    lifecycleCleanup?.()
    if (clockTimer) clearInterval(clockTimer)
    for (const client of clients.values()) client.disconnect()
    clients.clear()
  }

  return {
    hosts,
    reconnect: (id: string) =>
      hosts[id]?.state === 'online' ? refreshHostData(id) : clients.get(id)?.connect(),
    search,
    resumeConversation,
    answerQuestion,
    ready,
    storageOK,
    origin,
    engineering,
    selected,
    filteredHosts,
    pending,
    nextItem,
    decision,
    question,
    targetRound,
    available,
    inFlight,
    uncertain,
    outbox,
    delivery,
    lockApp,
    submitDraft,
    changeQueue,
    openItem,
    leaveCockpit,
    reload,
    cancelLink,
    hostList,
    activeTab,
    selectedHostFilter,
    clientOffline,
    appLocked,
    privacyBlurred,
    revokedBanner,
    globalError,
    globalToast,
    pendingDeepLinkPlaceholder,
    cockpit,
    offlineDraftNotice,
    aggregatedInbox,
    totalPendingCount,
    hostDisplayLabel,
    l2RemainingSeconds,
    l2Countdown,
    lockHostL2Window,
    getDraft,
    setDraft,
    unlockAppLock,
    pairHostWithUri,
    voluntaryUnpairHost,
    refreshHostData,
    openConversation,
    createNewConversation,
    resolveJobInput,
    emergencyStopJob,
    cancelDelegation,
    mandates,
    bootstrap,
    dispose,
  }
})
