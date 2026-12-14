import { originalCardIssue, proofIssue, signAction } from './action-proof'
import { usePairedHosts } from './paired-hosts'
import type { ConnectionHistory, NetworkKind } from './host-connectivity'
import { useStopControl } from './stop-control'
import { useDraftStorage } from './draft-storage'
import { OperationNotSent, useOperations } from './operation-receipts'
import { resolveNotification, unavailableNotice, type NotificationReceipt } from './notification-target'
import { watch } from 'vue'
import { useMandates } from './mandates'
import { overview, catalog, row, rows, str, busyRound, errorText, decisionOf, type Row } from './mobile-data'
import { useDispatch } from './dispatch'
import { useDeliveries } from './delivery'
import { computed, reactive, ref } from 'vue'
import { defineStore } from 'pinia'
import {
  randomHex,
  pushBindingProof,
  MobileHostTunnelClient,
  type TunnelClientCallbacks,
  type MobileHostConnectionState,
  type MobileRouteMode,
  type PairedHostProfile,
} from '@yss/mobile-e2ee'
import {
  registerPush,
  currentDevicePlatform,
  performBiometricVerification,
  secureStorageGet,
  secureStorageDelete,
  subscribeAppLifecycle,
} from '@/native/capacitor-bridge'

const DRAFTS_STORAGE_KEY = 'device_drafts_v1'
const L2_WINDOW_MS = 10 * 60 * 1000 // MOB-14: fixed 10 minutes per host, NO sliding extension

export interface HostRuntimeView {
  profile: PairedHostProfile
  history: ConnectionHistory
  serviceEpoch?: string
  relayVerified?: boolean
  relayOnline?: boolean
  state: MobileHostConnectionState
  route: MobileRouteMode | null
  lastSeenAt: string | null
  marks?: Row[]
  follows?: Row[]
  lastSync?:string
  pushCategories?: Row
  diagnostic?: Row
  pushBound?: boolean
  matters?: Row[]
  capabilities?: Row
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
  resultVersion?: string
  noticeMatter?: string
  cardVersion?: string
  mandateVersion?: string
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
  draftId?: string
  coordinator?: boolean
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

  const activeTab = ref<'inbox' | 'bots' | 'tasks' | 'cockpit' | 'hosts'>('inbox')
  const selectedHostFilter = ref<string>('all')
  const clientOffline = ref(!navigator.onLine)
  const networkPath = ref<{ kind: NetworkKind }>({ kind: 'unknown' })
  const appLocked = ref(false)
  const privacyBlurred = ref(false)
  const revokedBanner = ref<string | null>(null)
  const globalError = ref<string | null>(null)
  const globalToast = ref<string | null>(null)
  const pendingDeepLinkPlaceholder = ref<{ hostId: string; hostLabel: string; message: string } | null>(null)
  const ready = ref(false),
    storageOK = ref(false)
  const search = ref('')
  const recent = reactive<Record<string, string>>({})
  const previousTarget = computed(() => {
    const id = selectedHostFilter.value === 'all' ? recent.all : selectedHostFilter.value
    const conv = recent[id]
    return conv && hosts[id]?.botsCatalog?.conversations.some((c) => c.id === conv && !c.archived)
      ? { id, conv }
      : undefined
  })
  const matterId = ref('')
  const activeMatter = computed(() =>
    hosts[cockpit.hostId]?.matters?.find(
      (x) => x.id === matterId.value && x.conversationId === cockpit.conversationId,
    ),
  )
  const taskFilter = ref(0)
  const composerKey = computed(
    () => cockpit.conversationId + (matterId.value ? ':matter:' + matterId.value : ''),
  )

  function resumeConversation() {
    const last = previousTarget.value
    if (last && hosts[last.id]) {
      const matter = recent[last.id + ':matter']
      return openConversation(
        last.id,
        last.conv,
        undefined,
        hosts[last.id].matters?.some((m) => m.conversationId === last.conv && m.id === matter) ? matter : '',
      )
    }
  }
  const origin = ref<'inbox' | 'bots' | 'tasks' | 'hosts'>('inbox')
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
  const pairing = ref<{ repairId?: string }>()
  const current = (id: string, conv: string) =>
    activeTab.value === 'cockpit' && cockpit.hostId === id && cockpit.conversationId === conv
  const available = (id: string) =>
    !!storageOK.value &&
    !clientOffline.value &&
    !appLocked.value &&
    hosts[id]?.state === 'online' &&
    !hosts[id].stalled &&
    !!hosts[id].capabilities
  const online = (id: string, conv: string) => available(id) && current(id, conv)
  const failed = (message: string) => {
    globalError.value = message
  }
  const outbox = useDispatch({
    clients,
    connected: online,
    securityEpoch: () => securityEpoch,
    available,
    segmented: (id) => hosts[id]?.capabilities?.imageSegments === 1,
    lookupSupported: (id) => hosts[id]?.capabilities?.receiptLookup === 1,
    canRetry: async (id, conv, intent) => {
      if (!online(id, conv) || !intent.deviceId || intent.deviceId !== hosts[id].profile.deviceId) return false
      await refreshHostData(id)
      if (!online(id, conv) || !(await reload()) || !online(id, conv)) return false
      const c = cockpit.conversation
      const body = intent.body
      const job = intent.path.endsWith('/guide') ? intent.path.split('/').at(-2) : null
      const permission = str(row(c?.mobilePermissions)[str(body.assistantId, str(c?.ownerId))], str(c?.permission))
      const fullAccess = [permission, c?.permission, row(targetRound.value?.bot).accessMode].includes('fullAccess')
      if (!permission || !c || intent.draftKey !== composerKey.value || cockpit.activeJobId !== job ||
        (!job && (body.version !== Number(c.version ?? 0) || body.draftVersion !== Number(row(c.draft).version ?? 0))) ||
        (body.matterId && activeMatter.value?.version !== body.confirmedMatterVersion) ||
        (fullAccess && (proofIssue(hosts[id]) || (!intent.fullAccess && c.verified !== true)))) {
        failed('原会话、授权或版本已变化，请回到原主机核对。新稿已保留。')
        return false
      }
      return true
    },
    verify: requireSingleUseL3,
    error: failed,
    interrupted: (id, conv, intent) => {
      const draftId = intent.draftKey ?? conv
      const newer = getDraft(id, draftId)
      if (intent.draft !== newer) setDraft(id, draftId, [intent.draft, newer].filter(Boolean).join('\n'))
      if (current(id, conv)) {
        cockpit.degradedSteerHint = null
        cockpit.partialInterruptBanner = '原轮次已停止，新任务未启动。请核对保留的指令。'
        void reload()
      }
    },
    accepted: (id, conv, intent, data) => {
      const draftId = intent.draftKey ?? conv
      if (!intent.body.withdrawQueuedNoteId && getDraft(id, draftId) === intent.draft)
        setDraft(id, draftId, '')
      if (
        intent.body.mobileImage &&
        getDraft(id, draftId + ':images') === JSON.stringify(intent.body.mobileImage)
      )
        setDraft(id, draftId + ':images', '')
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
  const operations = useOperations(
    clients,
    (id) => available(id) && hosts[id].capabilities?.operations === 1,
    (op) => {
      if (op.outcome || ['unsent', 'rejected', 'changed'].includes(op.state)) uncertain.delete(op.key)
      if (cockpit.hostId === op.host && cockpit.conversationId === op.conv &&
        globalError.value === '答复状态待核对，请刷新原卡。' &&
        (op.outcome || ['rejected', 'changed', 'accepted'].includes(op.state))) globalError.value = null
      const key = draftKey(op.host, op.conv)
      for (const item of op.items)
        if (['failed', 'stopped', 'ended'].includes(str(item.state)))
          stopReceipts[key] = (stopReceipts[key] ?? []).filter((i) => i !== item.id)
      void saveDrafts()
    },
    () => securityEpoch,
  )
  const mandates = useMandates({
    submit: operations.submit,
    hosts,
    clients,
    available,
    refresh: refreshHostData,
    unlock: ensureL2Window,
  })
  const delivery = useDeliveries({
    hosts,
    clients,
    available,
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
          [
            row(b.writeApproval).id,
            row(b.guiApproval).id,
            row(b.question).id,
            row(r.mobileCard).id,
            row(r.questionReceipt).id,
            row(r.input).id,
          ].includes(item.inputId))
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

  let activeHost = ''
  function selectAuthority(id?: string) {
    if (!id || activeHost === id) return
    clearAllL2Windows()
    activeHost = id
  }
  watch(() => delivery.state.host, selectAuthority, { flush: 'sync' })
  watch(() => mandates.state.target?.host, selectAuthority, { flush: 'sync' })
  function clearAllL2Windows() {
    securityEpoch++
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

  const draftStorage = useDraftStorage(drafts, failed)
  function setDraft(hostId: string, conversationId: string, text: string) {
    const key = draftKey(hostId, conversationId)
    if (drafts[key] === text) return
    drafts[key] = text
    draftStorage.change(key, saveDrafts)
  }

  // A job completion and a host notice may carry the same refund. Commit its
  // identity and draft together before acknowledging it on either route.
  const refunded = new Set<string>()
  async function returnSteers(
    host: string,
    conv: string,
    job: string,
    items: readonly { steerId: string; text: string }[],
  ) {
    const client = clients.get(host)
    if (!client || !items.length) return
    let source =
      cockpit.hostId === host && cockpit.conversationId === conv
        ? cockpit.rounds.find((r) => r.id === job)
        : undefined
    if (!source) {
      try {
        const response = await client.request<Row>({
          method: 'GET',
          path: '/api/bots/' + encodeURIComponent(conv),
        })
        source = rows(response.body.rounds).find((r) => r.id === job)
      } catch {
        return
      }
    }
    if (!source || clients.get(host) !== client) return
    const originalMatter = str(row(source.bot).matterId)
    if (originalMatter) conv += ':matter:' + originalMatter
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
    draftStorage.mark(draftKey(hostId, conversationId))
    if (cockpit.hostId === hostId && cockpit.conversationId === conversationId) {
      cockpit.unconsumedSteerBanner =
        '上一轮已结束/中止，未送达的引导指令已前置退回输入框（原有草稿未覆盖），可修改后重新发送。'
    }
  }

  function saveDrafts() {
    const body = JSON.stringify({
      format: 2,
      recent,
      stopReceipts,
      uncertain: [...uncertain],
      refunded: [...refunded],
    })
    return draftStorage.flush(body)
  }

  function lockApp() {
    void saveDrafts()
    stopping.value = undefined
    securityEpoch++
    clearAllL2Windows()
    cockpit.projection = null
    maskEpoch++
    delivery.invalidate()
    mandates.close()
    if (hostList.value.length || pairing.value) privacyBlurred.value = appLocked.value = true
    pairing.value = undefined
    globalToast.value = null
    connections.pause()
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
      for (const h of hostList.value) void connections.reconnect(h.profile.hostId)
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
    selectAuthority(id)
    retryVerification(id)
    const h = hosts[id],
      stamp = securityEpoch,
      authority = h.authority
    if (h.l2WindowExpiresAt && h.l2WindowExpiresAt > Date.now()) return true
    const result = await performBiometricVerification({
      title: summary,
      subtitle: hostDisplayLabel(id) + ' · 本机核验有效 10 分钟',
      allowDevicePasscode: false,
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

  const originalCardReason = computed(() => {
    const r = targetRound.value
    const requestId = str(question.value.id, str(row(r?.mobileCard).id))
    return originalCardIssue(hosts[cockpit.hostId], r, requestId)
  })

  async function requireSingleUseL3(id: string, path: string, operationId: string, body: Row, card?: Row) {
    selectAuthority(id)
    retryVerification(id)
    const h = hosts[id], stamp = securityEpoch, client = clients.get(id), conv = cockpit.conversationId
    const issue = proofIssue(h, card)
    if (!client || !online(id, conv) || issue) {
      verificationFailed(id, issue || '请先恢复目标主机连接。')
      return null
    }
    const authority = h.authority
    const valid = () => stamp === securityEpoch && online(id, conv) && clients.get(id) === client &&
      h === hosts[id] && authority === h.authority && !proofIssue(h, card) &&
      (!card || JSON.stringify(decision.value.a) === JSON.stringify(card))
    try {
      return await signAction(client, path, operationId, body, card, valid)
    } catch (error) {
      if (current(id, conv)) verificationFailed(id, error instanceof Error ? error.message : '未完成本次生物识别。')
      return null
    }
  }

  const connections = usePairedHosts({
    hosts, clients, callbacks: hostCallbacks,
    active: () => storageOK.value && !appLocked.value,
    offline: () => clientOffline.value,
    revoked: handleHostIsolatedRevocation,
    refresh: syncHostData,
    failed,
    toast: showToast,
    clearToast: () => { globalToast.value = null },
    clearFailure: (message) => {
      if (globalError.value === message) globalError.value = null
    },
    invalidate(entry) {
      const id = entry.profile.hostId
      refreshVersions.delete(id)
      if (activeHost === id || cockpit.hostId === id) securityEpoch++
      if (cockpit.hostId === id) {
        epoch++
        maskEpoch++
        cockpit.projection = null
        cockpit.loading = false
      }
      if (delivery.state.host === id) delivery.invalidate()
      if (mandates.state.target?.host === id) mandates.close()
    },
  })
  const { persistHosts, pairHostWithUri, reconnect } = connections
  function hostCallbacks(profile: PairedHostProfile, client: () => MobileHostTunnelClient): TunnelClientCallbacks {
    const selected = () => clients.get(profile.hostId) === client() && !appLocked.value &&
      hosts[profile.hostId]?.state === 'online'
    return {
      onChangesEvent: () => {
        if (!selected()) return
        void refreshHostData(profile.hostId)
      },
      onJobEvent: (jobId, event) => {
        if (
          cockpit.hostId === profile.hostId &&
          cockpit.activeJobId === jobId &&
          selected()
        ) {
          if (!cockpit.streamEvents.some((e) => e.seq === event.seq)) {
            cockpit.streamEvents.push(event)
            if (['inputRequested', 'botWriteApproval', 'botGuiApproval'].includes(event.kind)) void reload()
          }
        }
      },
      onJobEnd: (jobId, _status, unconsumedSteers) => {
        if (!selected()) return
        if (cockpit.hostId === profile.hostId && cockpit.activeJobId === jobId && unconsumedSteers) {
          void returnSteers(
            profile.hostId,
            cockpit.conversationId,
            jobId,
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
        if (!entry || !selected()) return
        if (notice.type === 'l3_grant_changed') {
          entry.l2WindowExpiresAt = null
          securityEpoch++
          entry.authority++
          if (delivery.state.host === profile.hostId) delivery.invalidate()
          if (mandates.state.target?.host === profile.hostId) mandates.close()
          entry.profile = { ...entry.profile, highPrivilege: notice.highPrivilege }
          entry.syncing = false
          void persistHosts()
          void refreshHostData(profile.hostId)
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
          void returnSteers(profile.hostId, notice.conversationId, notice.jobId, notice.items)
        }
      },
    }
  }

  function handleHostIsolatedRevocation(hostId: string, reason: string) {
    if (!hosts[hostId]) return
    const label = hostDisplayLabel(hostId)
    if (pairing.value?.repairId === hostId) pairing.value = undefined
    const client = clients.get(hostId)
    reported.delete(hostId)
    pushService.delete(hostId)
    pushOpt.delete(hostId)
    pushBound.delete(hostId)
    clients.delete(hostId)
    client?.disconnect()
    delete hosts[hostId]
    for (const k of Object.keys(stopReceipts)) if (k.startsWith(hostId + ':')) delete stopReceipts[k]
    // Purge only this host's drafts/notices
    for (const k of Object.keys(drafts)) {
      if (k.startsWith(`${hostId}:`)) {
        delete drafts[k]
        draftStorage.mark(k)
      }
    }
    for (const key of Object.keys(offlineDraftNotice))
      if (key.startsWith(hostId + ':')) delete offlineDraftNotice[key]
    if (recent.all === hostId) delete recent.all
    delete recent[hostId]
    delete recent[hostId + ':matter']
    if (link?.get('hostId') === hostId) cancelLink()
    if (diagnosticHost.value===hostId) diagnosticHost.value=''
    if (notificationHistory.value?.hostId === hostId) notificationHistory.value = null
    for (const key of uncertain) if (key.startsWith(hostId + ':')) uncertain.delete(key)
    for (const id of refunded) if (id.startsWith(hostId + ':')) refunded.delete(id)
    void saveDrafts()
    operations.purge(hostId)
    void outbox.purge(hostId)
    delivery.purge(hostId)
    if (mandates.state.target?.host === hostId) mandates.close()
    if (pendingDeepLinkPlaceholder.value?.hostId === hostId) cancelLink()
    void persistHosts()
    if (reason) revokedBanner.value = '主机「' + label + '」已撤销配对，请重新配对。'
    if (cockpit.hostId === hostId) leaveCockpit()
    if (!hostList.value.length) activeTab.value = 'hosts'
    if (selectedHostFilter.value === hostId) selectedHostFilter.value = 'all'
  }

  async function refreshHostData(hostId: string) {
    await connections.refresh(hostId)
  }

  async function syncHostData(hostId: string, self: Row) {
    const client = clients.get(hostId),
      entry = hosts[hostId]
    if (!client || !entry || entry.state !== 'online' || appLocked.value) return
    if(link?.get('hostId')===hostId) void followDeepLink()
    if (!entry.synced) {
      for (const key of Object.keys(drafts))
        if (key.startsWith(hostId + ':') && drafts[key]?.trim()) offlineDraftNotice[key] = true
      if (cockpit.hostId === hostId && cockpit.activeJobId)
        void client.subscribeJob(cockpit.activeJobId, cockpit.streamEvents.at(-1)?.seq ?? 0).catch(() => {})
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
    const [inbox, bots, l1, list, snap, matters, marks] = await Promise.all(
      [
        '/api/bots/overview',
        '/api/bots',
        '/api/l1-drafts',
        '/api/bots/deliveries',
        '/api/workbench/catalog',
        '/api/bots/mobile-matters',
        ...(entry.capabilities?.personal===1?['/api/mobile/self/marks']:[]),
      ].map(get),
    )
    if (entry !== hosts[hostId] || clients.get(hostId) !== client || appLocked.value ||
      entry.state !== 'online' || refreshVersions.get(hostId) !== turn || authority !== entry.authority)
      return
    entry.syncing = false
    entry.synced = Array.isArray(inbox?.items)
    if (entry.synced) {
      entry.lastSync=new Date().toISOString()
      entry.history.lastSync=entry.lastSync
      void persistHosts()
      entry.follows=rows(self.follows)
      if(marks) entry.marks=rows(marks.marks)
    }
    if (entry.synced) entry.overviewItems = overview(hostId, rows(inbox?.items))
    if (bots) entry.botsCatalog = catalog(bots)
    const device = row(self?.device)
    if (currentDevicePlatform() === 'ios') {
      entry.pushCategories=row(device.pushCategories)
      entry.diagnostic = row(device.diagnostic)
      const service=str(entry.diagnostic.service)
      if(pushService.has(hostId)&&pushService.get(hostId)!==service) {
        pushOpt.delete(hostId); pushBound.delete(hostId)
      }
      pushService.set(hostId,service)
      const wasBound = entry.pushBound
      entry.pushBound = device.hasPushToken === true && device.pushChannel === 'apns'
      if (wasBound && !entry.pushBound && pushBound.get(hostId)===pushToken) pushOpt.delete(hostId)
      if (entry.pushBound && !pushOpt.has(hostId)) pushOpt.set(hostId, true)
      void syncPush(hostId)
      void reportPushState(hostId)
    }
    entry.supportsDispatch = entry.capabilities?.deliveryPreview === 1
    entry.matters =
      entry.capabilities?.matters === 1 && Array.isArray(matters?.items) ? rows(matters.items) : undefined
    entry.syncError =
      !inbox || !Array.isArray(inbox.items)
        ? '待办未同步'
        : !entry.botsCatalog || !bots
          ? '助手目录未同步'
          : !list
            ? '交付记录未同步'
            : ''
    entry.platform = str(self.platform)
    entry.recentAudit = rows(self.recentAudit)
    if (l1) entry.l1Drafts = rows(l1.items)
    if (list) entry.deliveries = rows(list.items ?? list.deliveries ?? list)
    if (snap) entry.specs = rows(snap.specs)
    if (bots || snap) entry.projects = rows(bots?.projects ?? snap?.projects)
    void operations.check(hostId)
    void outbox.check(hostId)
    const pending = rows(self.pendingUnconsumedSteers)
    for (const job of new Set(pending.map((v) => str(v.jobId)).filter(Boolean))) {
      const notes = pending.filter((v) => v.jobId === job)
      const conv = str(notes[0]?.conversationId)
      if (conv)
        void returnSteers(
          hostId,
          conv,
          job,
          notes.map((n) => ({ steerId: str(n.steerId), text: str(n.text) })),
        )
    }
    if (cockpit.hostId === hostId) void reload()
    followDeepLink()
  }
  function localMarks(id: string): Row[] {
    const h = hosts[id]
    if (!h) return []
    const prefix = id + ':personal:' + h.profile.deviceId + ':'
    return Object.entries(drafts)
      .filter(([key, v]) => key.startsWith(prefix) && v)
      .map(([, v]) => row(JSON.parse(v)))
  }
  function markKey(id: string, request: string) {
    return 'personal:' + hosts[id].profile.deviceId + ':' + request
  }
  async function editMark(id: string, mark: Row, remove = false) {
    if (!hosts[id] || appLocked.value) return
    const key = markKey(id, str(mark.id))
    setDraft(id, key, remove ? '' : JSON.stringify(mark))
    if (await saveDrafts()) showToast(remove ? '已移除本机草稿' : '仅存本机，联网后请确认同步。')
  }
  async function syncMark(id: string, mark: Row) {
    const client = clients.get(id),
      stamp = securityEpoch,
      key = 'mark:' + mark.id
    if (!available(id) || !client || inFlight.has(key)) return
    const existing = localMarks(id).find((m) => m.id === mark.id)
    if (!existing || JSON.stringify(existing) !== JSON.stringify(mark))
      return failed('本机稿已变化，请重新核对。')
    inFlight.add(key)
    const { preview, title, ...body } = mark
    try {
      const r = await client.request<Row>({ method: 'POST', path: '/api/mobile/self/marks', body })
      if (client !== clients.get(id) || stamp !== securityEpoch || !available(id)) return
      if (r.status !== 200 || r.body.id !== mark.id)
        return failed(errorText(r.body, '同步未确认，原稿仍在本机。'))
      if (getDraft(id, markKey(id, str(mark.id))) === JSON.stringify(mark))
        setDraft(id, markKey(id, str(mark.id)), '')
      await saveDrafts()
      showToast('已同步到原 Mac，尚未核对。')
      void refreshHostData(id)
    } catch {
      failed('同步未确认，请核对原标记。')
    } finally {
      inFlight.delete(key)
    }
  }
  function selection(jobId: string, version: string, position: string) {
    return {
      conversationId: cockpit.conversationId,
      jobId,
      matterId: matterId.value,
      projectId: str(cockpit.conversation?.projectId),
      version,
      position,
    }
  }
  async function keepEvidence(
    target: ReturnType<typeof selection>,
    preview: string,
    note: string,
    sync: boolean,
  ) {
    const id = cockpit.hostId
    if (!current(id, target.conversationId) || appLocked.value || target.matterId !== matterId.value) return
    const mark = { ...target, id: randomHex(16), note, title: str(cockpit.conversation?.title), preview }
    setDraft(id, markKey(id, mark.id), JSON.stringify(mark))
    if (!(await saveDrafts())) return
    if (sync && available(id)) await syncMark(id, mark)
    else showToast('仅存本机，联网后请确认同步。')
  }
  async function quoteEvidence(target: ReturnType<typeof selection>) {
    const id = cockpit.hostId,
      client = clients.get(id),
      stamp = securityEpoch,
      scope = composerKey.value
    if (!client || !online(id, target.conversationId) || target.matterId !== matterId.value) return
    const r = await client
      .request<Row>({ method: 'POST', path: '/api/mobile/self/quote', body: target })
      .catch(() => null)
    if (
      client !== clients.get(id) ||
      stamp !== securityEpoch ||
      scope !== composerKey.value ||
      !online(id, target.conversationId)
    )
      return
    if (r?.status !== 200 || !str(r.body.text))
      return failed(errorText(r?.body, '原版无法核实，未追加引用。'))
    const text =
      '〔' + r.body.label + ' · 原轮 ' + target.jobId.slice(-8) + ' · ' + target.version + '〕 ' + r.body.text
    setDraft(id, scope, [getDraft(id, scope), text].filter(Boolean).join('\n'))
    if (await saveDrafts()) showToast('已追加到原话题草稿，未发送。')
  }
  const seenKey = (h: HostRuntimeView, f: Row) =>
    'seen:' + h.profile.deviceId + ':' + str(f.matterId, str(f.jobId)) + ':' + str(f.since)
  function changed(h: HostRuntimeView, f: Row) {
    return !!f.revision && f.revision !== (getDraft(h.profile.hostId, seenKey(h, f)) || f.baseline)
  }
  // A background refresh may replace the followed revision while the same
  // detail is still mounted. Only consume what this navigation actually opened.
  let viewedRevision = ''
  function pinViewedRevision(id: string, conv: string, item?: OverviewItemView) {
    const f = hosts[id]?.follows?.find(f=>f.conversationId===conv && (matterId.value
      ? f.matterId===matterId.value : !!item?.jobId && f.jobId===item.jobId))
    viewedRevision = str(f?.revision)
  }
  function markViewed(h: HostRuntimeView, f: Row) {
    if (
      !available(h.profile.hostId) ||
      !current(h.profile.hostId, str(f.conversationId)) ||
      !h.follows?.includes(f) || !viewedRevision || f.revision !== viewedRevision ||
      (!!f.jobId && !!selected.value?.resultVersion && f.version!==selected.value.resultVersion)
    )
      return
    const version = f.matterId
      ? activeMatter.value?.version
      : cockpit.rounds.find((r) => r.id === f.jobId)?.updatedAt
    if (String(version) === f.version && (!f.matterId || f.matterId === matterId.value))
      setDraft(h.profile.hostId, seenKey(h, f), str(f.revision))
  }
  async function follow(
    id: string,
    conversationId: string,
    jobId: string,
    matterId: string,
    enabled: boolean,
  ) {
    const h = hosts[id],
      client = clients.get(id),
      key = 'follow:' + id
    if (!available(id) || !client || inFlight.has(key)) return
    inFlight.add(key)
    try {
      const r = await client.request<Row>({
        method: 'POST',
        path: '/api/mobile/self/follow',
        body: { conversationId, jobId: matterId ? '' : jobId, matterId, enabled },
      })
      if (client !== clients.get(id) || !available(id)) return
      if (r.status !== 200) return failed(errorText(r.body, '无法确认关注，请重新核对。'))
      h.follows = rows(r.body.follows)
      showToast(enabled ? '已在本机关注' : '已取消本机关注')
      void refreshHostData(id)
    } catch {
      failed('关注状态待同步，请刷新。')
    } finally {
      inFlight.delete(key)
    }
  }
  function openFollow(id: string, f: Row) {
    if (f.matterId && !f.jobId) return openConversation(id, str(f.conversationId), undefined, str(f.matterId))
    const terminal = ['completed', 'succeeded', 'failed', 'interrupted', 'canceled'].includes(str(f.status))
    return openConversation(
      id,
      str(f.conversationId),
      {
        hostId: id,
        hostLabel: hostDisplayLabel(id),
        conversationId: str(f.conversationId),
        jobId: str(f.jobId),
        id: str(f.jobId),
        title: str(f.title),
        subtitle: '',
        botName: '',
        project: '',
        botId: '',
        inputId: '',
        roundRequest: '',
        statusBadge: '',
        section: terminal ? 'recent' : 'running',
        updatedAt: str(f.updatedAt),
        resultVersion: terminal ? str(f.version) : undefined,
        noticeMatter: str(f.matterId),
      },
      str(f.matterId),
    )
  }

  const pushService = new Map<string, string>()
  async function setPushCategory(id: string, category: string, enabled: boolean) {
    const h = hosts[id],
      client = clients.get(id)
    if (!available(id) || !client || !h.pushBound) return
    const r = await client
      .request<Row>({
        method: 'POST',
        path: '/api/mobile/self/preferences',
        body: { categories: { [category]: enabled } },
      })
      .catch(() => null)
    if (client !== clients.get(id)) return
    if (r?.status === 200) h.pushCategories = row(r.body.categories)
    else failed('类别未保存，请重新核对。')
  }
  const pushOpt = new Map<string, boolean>()
  const pushBound = new Map<string, string>()
  let pushToken = ''
  const reported = new Map<string, string>()
  async function reportPushState(id: string) {
    const h = hosts[id],
      client = clients.get(id)
    if (!client || !available(id) || h?.capabilities?.pushDiagnostics !== 1 || !pushToken) return
    const permission = pushToken === 'denied' ? 'denied' : pushToken === 'unknown' ? 'unknown' : 'allowed'
    const registration =
      pushToken === 'failed' ? 'failed' : permission === 'allowed' ? 'registered' : 'unknown'
    const key = h.profile.deviceId + permission + registration
    if (reported.get(id) === key) return
    const r = await client
      .request<Row>({
        method: 'POST',
        path: '/api/mobile/self/push-state',
        body: { permission, registration },
      })
      .catch(() => null)
    if (client === clients.get(id) && available(id) && r?.status === 200) {
      reported.set(id, key)
      if (!inFlight.has('push:' + id)) h.diagnostic = r.body
    }
  }
  async function syncPush(id: string) {
    const client = clients.get(id),
      key = 'push:' + id,
      entry = hosts[id]
    if (!client || entry?.state !== 'online' || appLocked.value || inFlight.has(key) || !pushOpt.has(id))
      return
    if (pushToken === 'unknown' && pushOpt.get(id)) return
    const service = pushService.get(id),
      stamp = securityEpoch
    const valid = () =>
      client === clients.get(id) &&
      stamp === securityEpoch &&
      available(id) &&
      service === pushService.get(id)
    const token = pushOpt.get(id) && pushToken !== 'denied' && pushToken !== 'failed' ? pushToken : ''
    if ((pushOpt.get(id) && !pushToken) || (pushBound.get(id) === token && entry.pushBound === !!token))
      return
    inFlight.add(key)
    try {
      let proof = {}
      if (token && entry.diagnostic?.mode === 'official') {
        const c = await client.request<{
          generation: string
          mode: string
          challenge: string
          ephemeral: string
        }>({ method: 'POST', path: '/api/mobile/self/push-challenge', body: { service } })
        if (!valid() || c.status !== 200) throw Error()
        proof = {
          generation: c.body.generation,
          signature: await pushBindingProof(client.getProfile().devicePrivKey, id, token, c.body),
        }
        if (!valid()) return
      }
      const r = await client.request<Row>({
        method: 'POST',
        path: '/api/mobile/self/push-token',
        body: {
          pushChannel: token ? 'apns' : 'none',
          pushToken: token,
          ...(service
            ? {
                service,
                ...proof,
                permission: pushToken === 'denied' ? 'denied' : pushToken ? 'allowed' : 'unknown',
                registration: pushToken === 'failed' ? 'failed' : token ? 'registered' : 'unknown',
              }
            : {}),
        },
      })
      if (!valid()) return
      if (r.status !== 200 || r.body?.ok !== true || r.body.hasPushToken !== !!token) throw new Error()
      entry.diagnostic = row(r.body.diagnostic)
      pushBound.set(id, token)
      entry.pushBound = !!token
      if (!token) pushOpt.delete(id)
    } catch {
      if (valid()) {
        if (!entry.pushBound && token) pushOpt.delete(id)
        failed('通知绑定未确认，请检查主机通道和设备令牌后重试。')
      }
    } finally {
      inFlight.delete(key)
      if (token && token !== pushToken && clients.get(id) === client) void syncPush(id)
    }
  }
  async function togglePush(id: string) {
    const entry = hosts[id]
    if (!available(id) || !entry || currentDevicePlatform() !== 'ios') return
    if (entry.pushBound) {
      pushOpt.set(id, false)
      await syncPush(id)
      return
    }
    try {
      if (entry.diagnostic?.configured === false) return failed('请先在 Mac 选择并配置通知通道。')
      const service = pushService.get(id)
      if (!(await registerPush(true)).allowed) {
        pushToken = 'denied'
        pushOpt.set(id, false)
        pushBound.delete(id)
        await syncPush(id)
        return failed('通知未获授权，仍可在前台同步。')
      }
      if (service !== pushService.get(id)) return
      if (hosts[id] !== entry) return
      pushOpt.set(id, true)
      if (pushToken === 'denied' || pushToken === 'failed' || pushToken === 'unknown') pushToken = ''
      if (!pushToken) showToast('正在等待 Apple 注册通知令牌。')
      await syncPush(id)
    } catch {
      failed('无法注册通知，仍可在前台同步。')
    }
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
    void saveDrafts()
    stopping.value = undefined
    epoch++
    if (cockpit.activeJobId) void clients.get(cockpit.hostId)?.unsubscribeJob(cockpit.activeJobId)
    viewedRevision=''
    Object.assign(cockpit, blankCockpit())
    selected.value = undefined
    matterId.value = ''
  }
  function leaveCockpit() {
    resetConversation()
    activeTab.value = origin.value
  }
  async function openItem(item: OverviewItemView) {
    if (!hosts[item.hostId]) return
    selectAuthority(item.hostId)
    cancelLink()
    if (item.coordinator) {
      globalError.value =
        hostDisplayLabel(item.hostId) + ' · ' + item.title + ' · 请在桌面原交付中办理协调授权。'
      return
    }
    if (item.deliveryId || item.draftId) {
      if (activeTab.value === 'cockpit') resetConversation()
      engineering.value = true
      activeTab.value = 'bots'
      if (item.draftId) {
        await mandates.open({
          host: item.hostId,
          id: item.draftId,
          kind: 'draft',
          deliveryId: item.deliveryId ?? '',
        })
      } else if (item.deliveryId && item.mandateId && item.section === 'pending') {
        await mandates.open({
          host: item.hostId,
          id: item.mandateId,
          kind: 'mandate',
          version: item.mandateVersion,
          deliveryId: item.deliveryId,
        })
      } else if (item.deliveryId) await delivery.open(item.hostId, item.deliveryId, item.roundRequest)
    } else if (item.conversationId) {
      await openConversation(item.hostId, item.conversationId, item)
    } else failed('此事项缺少定位信息，请回到工作台核对。')
  }
  async function openConversation(id: string, conv: string, item?: OverviewItemView, matter = '') {
    if (!hosts[id] || appLocked.value) return
    selectAuthority(id)
    cancelLink()
    for (const h of hostList.value) if (h.profile.hostId !== id) h.l2WindowExpiresAt = null
    if (activeTab.value !== 'cockpit') origin.value = activeTab.value
    resetConversation()
    selected.value = item
    recent[id] = conv
    recent.all = id
    matterId.value =
      matter ||
      str(
        hosts[id].matters?.find(
          (m) =>
            m.conversationId === conv && item?.jobId && rows(m.rounds).some((r) => r.jobId === item.jobId),
        )?.id,
      )
    pinViewedRevision(id,conv,item)
    recent[id + ':matter'] = matterId.value
    void saveDrafts()
    globalError.value = null
    cockpit.hostId = id
    cockpit.conversationId = conv
    activeTab.value = 'cockpit'
    await reload()
  }
  async function readResult(job: string, offset = 0) {
    const { hostId: id, conversationId: conv } = cockpit
    const client = clients.get(id),
      stamp = securityEpoch
    if (!client || !online(id, conv) || !cockpit.rounds.some((r) => r.id === job))
      throw new Error('请重连原主机。')
    const res = await client.request<Row>({
      method: 'GET',
      path:
        '/api/bots/' +
        encodeURIComponent(conv) +
        '/rounds/' +
        encodeURIComponent(job) +
        '/mobile-result?offset=' +
        offset,
    })
    if (
      client !== clients.get(id) ||
      !online(id, conv) ||
      stamp !== securityEpoch ||
      res.status !== 200 ||
      res.body.offset !== offset
    )
      throw new Error('未能核实原轮结果，请刷新或回到桌面。')
    return res.body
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
    operations.observeRounds(id, conv, cockpit.rounds)
    const original = selected.value
    if (
      original?.noticeMatter !== undefined &&
      !cockpit.rounds.some(
        (r) =>
          r.id === original.jobId &&
          str(row(r.bot).matterId) === original.noticeMatter &&
          (original.resultVersion === undefined || !busyRound(r)),
      )
    ) {
      leaveCockpit()
      return failed('原轮或事项已变化，请从原主机核对。')
    }
    if (original?.cardVersion) {
      const identity = row(cockpit.rounds.find((r) => r.id === original.jobId)?.cardIdentity)
      if (identity.cardVersion !== original.cardVersion || identity.requestId !== original.inputId) {
        const params = new URLSearchParams({
          hostId: id,
          conversationId: conv,
          jobId: original.jobId || '',
          category: 'waitingInput',
          requestId: original.inputId,
          cardVersion: original.cardVersion,
          matterId: original.noticeMatter || '',
        })
        leaveCockpit()
        handleDeepLink('yssbot://open?' + params.toString())
        return
      }
    }
    void operations.check(id)
    const candidates = cockpit.rounds.filter(busyRound)
    const pinned =
      selected.value?.jobId ||
      (matterId.value
        ? rows(activeMatter.value?.rounds).find((r) => candidates.some((t) => t.id === r.jobId))?.jobId
        : '')
    const nextJobId =
      str(
        (pinned
          ? candidates.find((r) => r.id === pinned)
          : !matterId.value && candidates.length === 1
            ? candidates[0]
            : undefined
        )?.id,
      ) || null
    if (nextJobId !== cockpit.activeJobId) {
      if (cockpit.activeJobId) void client.unsubscribeJob(cockpit.activeJobId)
      cockpit.activeJobId = nextJobId
      cockpit.streamEvents = []
      if (nextJobId) void client.subscribeJob(nextJobId)
    }
    for (const r of cockpit.rounds) {
      const bot = row(r.bot)
      for (const record of [...rows(r.cardHistory), row(r.questionReceipt), row(r.mobileCard),
        row(bot.writeApproval), row(bot.guiApproval)]) {
        const state = str(record.state, str(record.status, record.answer ? 'answered' : ''))
        if (record.id && state && !['checking', 'pending'].includes(state)) uncertain.delete(id + ':' + record.id)
      }
    }
    void saveDrafts()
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
        (n) => n.targetKind === 'conversation' && n.targetId === conv && str(n.matterId) === matterId.value,
      )
    })
    return true
  }

  async function features(id: string, assistant: string, conv = ''): Promise<Row> {
    const client = clients.get(id)
    if (!client || !assistant || !available(id) || hosts[id].capabilities?.assistantFeatures !== 1) return {}
    try {
      const result = await client.request<Row>({
        method: 'GET',
        path:
          '/api/mobile/self/assistants/' +
          encodeURIComponent(assistant) +
          (conv ? '?conversation=' + encodeURIComponent(conv) : ''),
      })
      if (clients.get(id) === client && result.status === 200 && result.body.id === assistant)
        return result.body
    } catch {
      /* no capability can be assumed */
    }
    return {}
  }
  async function updateSettings(permission: string, model?: Row) {
    const { hostId: id, conversationId: conv, conversation } = cockpit
    const client = clients.get(id)
    if (!client || !online(id, conv) || !conversation || conversation.archived || cockpit.activeJobId)
      return false
    try {
      const reply = await client.request<Row>({
        method: 'POST',
        path: '/api/bots',
        body: {
          action: 'setRunSettings',
          id: conv,
          version: conversation.version,
          projectId: conversation.projectId ?? null,
          permission,
          ...(model ? { runtime: { model: { provider: model.provider, id: model.id } } } : {}),
        },
      })
      if (!online(id, conv)) return false
      if (reply.status >= 400) throw Error(errorText(reply.body, '设置已变化，请刷新核对。'))
      await reload()
      showToast('设置已保存，未启动任务。')
      return true
    } catch (e) {
      if (current(id, conv)) failed(e instanceof Error ? e.message : '请核对设置。')
      return false
    }
  }
  async function createNewConversation(
    id: string,
    ownerId: string,
    projectId?: string,
    previousId?: string | null,
    version?: number,
    permission = 'requestEdit',
  ) {
    selectAuthority(id)
    const client = clients.get(id),
      entry = hosts[id],
      key = 'new:' + id
    if (!client || !available(id) || !entry.botsCatalog || inFlight.has(key)) return
    if (entry.capabilities?.collaboration !== 1) return failed('请升级工作台后再新建话题。')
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
        body: {
          action: 'newConversation',
          permission,
          ownerId,
          projectId,
          previousId,
          version: version ?? entry.botsCatalog.version,
        },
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
          !n.id ||
          !n.revision ||
          !cockpit.queuedNotes.some((v) => v.id === n.id && v.revision === n.revision),
      )
    )
      return '内容已更新，请取消后重新核对。'
    const sending = action === 'send',
      editing = action === 'edit'
    if (
      sending &&
      (cockpit.activeJobId ||
        (!cockpit.conversation?.runtime &&
          (!matterId.value ||
            !notes[0].expectedRuntime ||
            !activeMatter.value?.version ||
            hosts[id]?.capabilities?.matterGuide !== 1 ||
            notes.some((n) => n.assistantId !== notes[0].assistantId))) ||
        notes.some((n) => n.status !== 'readyToSend'))
    )
      return '请先刷新会话。'
    if (editing && (!text.trim() || text.trim().length > 2000)) return '每条排队指令需为 1～2000 字。'
    const first = notes[0]
    const path = sending
      ? '/api/bots/conversations/' + encodeURIComponent(conv) + '/queued-notes/send'
      : '/api/bots/queued-notes/' + encodeURIComponent(str(first.id)) + (editing ? '' : '/withdraw')
    const scope = first.matterId ? { matterId: first.matterId, assistantId: first.assistantId } : {}
    const body = sending
      ? {
          ...scope,
          expectedRuntime: first.expectedRuntime,
          confirmedMatterVersion: activeMatter.value?.version,
          expectedNotes: notes.map((n) => ({ id: n.id, revision: n.revision })),
        }
      : { ...scope, expectedRevision: first.revision, ...(editing ? { content: text.trim() } : {}) }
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

  async function submitDraft(
    mode?: 'steer' | 'queue' | 'interrupt',
    withdrawQueuedNoteId?: string,
    confirmAbortWaiting = false,
    recipient = '',
  ) {
    const { hostId: id, conversationId: conv, conversation: c, activeJobId: job } = cockpit
    const draft = withdrawQueuedNoteId
      ? (cockpit.degradedSteerHint?.text ?? '')
      : getDraft(id, composerKey.value)
    if (
      !job &&
      matterId.value &&
      (!activeMatter.value?.version ||
        ['completed', 'terminated', 'stopping'].includes(str(activeMatter.value.status)))
    )
      return failed('请先核对事项状态，未发送草稿。')
    const raw = getDraft(id, composerKey.value + ':images')
    const mobileImage = raw ? row(JSON.parse(raw)) : undefined
    if (
      mobileImage &&
      (job ||
        hosts[id]?.capabilities?.screenshot !== 1 ||
        mobileImage.recipient !== (recipient || c?.ownerId))
    )
      return failed('图片仅可发送给已核对的原助手，请重新核对后发送。')
    if (
      !online(id, conv) ||
      !c ||
      (!draft.trim() && !withdrawQueuedNoteId && !mobileImage) ||
      !!mode !== !!job
    )
      return
    if (job) {
      const active = cockpit.rounds.find((r) => r.id === job)
      if (!active || (decisionOf(active).handoff && decisionOf(active).active)) return
      if (
        str(row(active.bot).matterId) !== matterId.value ||
        (matterId.value &&
          (!activeMatter.value?.version ||
            hosts[id].capabilities?.matterGuide !== 1 ||
            !row(active.bot).assistantId))
      )
        return failed('无法核实原事项、助手和版本，请刷新或升级工作台。')
      if (mode === 'steer' && active.status === 'waitingInput') {
        failed('请先办理原卡，或选择排队。')
        return
      }
      if (mode === 'interrupt' && !confirmAbortWaiting) return
      if (
        mode === 'queue' &&
        (draft.trim().length > 2000 ||
          cockpit.queuedNotes.filter((n) => !n.assistantId || n.assistantId === row(active.bot).assistantId)
            .length >= 5)
      ) {
        failed('最多排队 5 条，每条不超过 2000 字。')
        return
      }
    }
    const body: Row = job
      ? {
          mode,
          ...(matterId.value
            ? {
                matterId: matterId.value,
                confirmedMatterVersion: activeMatter.value?.version,
                assistantId: row(targetRound.value?.bot).assistantId,
              }
            : {}),
          text: draft.trim(),
          ...(withdrawQueuedNoteId ? { withdrawQueuedNoteId } : {}),
          ...(confirmAbortWaiting ? { confirmAbortWaiting: true } : {}),
        }
      : {
          prompt: draft.trim(),
          ...(mobileImage ? { mobileImage } : {}),
          ...(matterId.value
            ? { matterId: matterId.value, confirmedMatterVersion: activeMatter.value?.version }
            : {}),
          assistantId: recipient || str(c.assistantId, str(c.ownerId)),
          version: Number(c.version ?? 0),
          draftVersion: Number(row(c.draft).version ?? 0),
          grantId: null,
        }
    const permission = str(row(c.mobilePermissions)[recipient || str(c.ownerId)], str(c.permission))
    if (!job && !permission) {
      failed('主机未提供有效权限，请先更新工作台。')
      return
    }
    const effective = row(cockpit.rounds.find((r) => r.id === job)?.bot).accessMode
    const needsTrust = [permission, c.permission, effective].includes('fullAccess')
    if (needsTrust && proofIssue(hosts[id])) return failed(proofIssue(hosts[id]))
    const source = composerKey.value
    if (
      !(await saveDrafts()) ||
      !online(id, conv) ||
      source !== composerKey.value ||
      cockpit.activeJobId !== job
    )
      return
    return outbox.submit(id, conv, 'new', {
      body,
      job: job ?? undefined,
      draft,
      draftKey: composerKey.value,
      fullAccess: needsTrust && c.verified !== true,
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
    const issue = originalCardIssue(hosts[id], targetRound.value, requestId)
    if (issue) return failed(issue)
    if (
      allow &&
      (hosts[id].capabilities?.collaboration !== 1 ||
        handoff ||
        (isGui ? a.kind !== 'single_foreground' || !str(a.targetWindowTitle) : !scopeOK || !!a.skillRevision))
    ) {
      failed('无法在手机上批准该操作，请回到目标主机查看。')
      return
    }
    const authority = hosts[id].authority,
      stamp = securityEpoch,
      evidence = JSON.stringify(a)
    inFlight.add(key)
    try {
      const level = !allow ? (isGui ? 'L0' : 'L1') : isGui ? 'L3' : 'L2'
      const path = '/api/jobs/' + job + '/input'
      const body = {
        requestId,
        value: allow ? 'allow' : 'deny',
        ...(hosts[id].capabilities?.versionedInput === 1 ? {cardVersion:row(targetRound.value?.cardIdentity).cardVersion} : {}),
        ...(isGui && allow ? { targetWindowTitle: a.targetWindowTitle } : {}),
      }
      const operationId = operations.requestId(id, key)
      const att = level === 'L3' ? await requireSingleUseL3(id, path, operationId, body, a) : undefined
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
      if (!(await saveDrafts()) || !valid() || stamp !== securityEpoch) {
        uncertain.delete(key)
        void saveDrafts()
        return
      }
      const res = await operations.submit(id, conv, key, {
        method: 'POST',
        path,
        requestId: operationId,
        body,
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

  async function retryAnswer(key: string) {
    const { hostId: id, conversationId: conv } = cockpit
    const op = operations.latest(id, key)
    if (!op || op.conv !== conv || op.state !== 'rejected' || op.outcome ||
      !online(id, conv) || inFlight.has(key) || !op.cardVersion) return
    await refreshHostData(id)
    if (!online(id, conv) || !(await reload()) || !online(id, conv)) return
    const round = targetRound.value
    const structured = op.path.includes('/mobile-clarifications/')
    const card = structured ? row(round?.mobileCard) : undefined
    const inputId = str(card?.id ?? question.value.id)
    if (op !== operations.latest(id, key) || op.state !== 'rejected' || op.outcome ||
      round?.status !== 'waitingInput' || op.deviceId !== hosts[id]?.profile.deviceId ||
      originalCardReason.value || key !== id + ':' + inputId ||
      op.cardVersion !== row(round.cardIdentity).cardVersion ||
      (structured ? op.body.jobId !== round.id || card?.updatedAt !== op.body.updatedAt :
        op.path !== '/api/jobs/' + round.id + '/input' || op.body.requestId !== inputId))
      return failed('原卡、版本或设备权限已变化。请核对原结果和保留的新稿。')
    await answerQuestion(op.body.value, card, op.id)
  }

  async function answerQuestion(value: unknown, card?: Row, retryId?: string) {
    if (originalCardReason.value) return failed(originalCardReason.value)
    const { hostId: id, conversationId: conv, activeJobId: job } = cockpit
    const r = targetRound.value,
      requestId = str(card?.id ?? question.value.id)
    const key = id + ':' + requestId
    const prior = operations.latest(id, key)
    if (prior && !prior.outcome && prior.state === 'rejected' && prior.id !== retryId)
      return failed('请核对原内容后按原编号重试，新稿已保留。')
    const cardVersion = str(row(r?.cardIdentity).cardVersion)
    const authority = hosts[id]?.authority
    const snapshot = JSON.parse(JSON.stringify(value ?? null))
    if (
      !online(id, conv) ||
      !job ||
      r?.id !== job ||
      !requestId ||
      (card
        ? card.state !== 'pending' ||
          card.id !== row(r.mobileCard).id ||
          card.updatedAt !== row(r.mobileCard).updatedAt
        : typeof value !== 'string' || !value.trim()) ||
      inFlight.has(key) ||
      uncertain.has(key)
    )
      return
    inFlight.add(key)
    uncertain.add(key)
    try {
      if (!(await saveDrafts()) || !online(id, conv) || targetRound.value?.id !== job ||
        authority !== hosts[id]?.authority || cardVersion !== row(targetRound.value?.cardIdentity).cardVersion ||
        originalCardReason.value) {
        uncertain.delete(key)
        void saveDrafts()
        return
      }
      const response = await operations.submit(id, conv, key, {
        method: 'POST',
        path: card
          ? '/api/bots/mobile-clarifications/' + encodeURIComponent(requestId)
          : '/api/jobs/' + job + '/input',
        body: card
          ? { conversationId: conv, jobId: job, updatedAt: card.updatedAt, value: snapshot }
          : { requestId, value: snapshot, ...(hosts[id].capabilities?.versionedInput === 1 ? {cardVersion} : {}) },
        verifyLevel: 'L1',
      }, [], cardVersion)
      if (response.status >= 400) {
        if (current(id, conv)) failed(errorText(response.body, '主机未确认答复。'))
      }
    } catch (error) {
      if (current(id, conv))
        failed(error instanceof OperationNotSent ? error.message : '答复状态待核对，请刷新原卡。')
    } finally {
      inFlight.delete(key)
      if (current(id, conv)) void reload()
      void refreshHostData(id)
    }
  }
  const { stopping, stopReceipts, emergencyStopJob, stopScope } = useStopControl({
    clients,
    hosts,
    cockpit,
    targetRound,
    inFlight,
    appLocked,
    operations,
    current,
    failed,
    showToast,
    getEpoch: () => securityEpoch,
    draftKey,
    reload,
    saveDrafts,
    refreshHostData,
  })
  const diagnosticHost = ref('')
  let resolving = 0
  async function handleNotification(url: string) {
    const match = /^yssbot:\/\/open\?notice=([0-9a-f]{32})&hint=([0-9a-f]{24})$/.exec(url)
    if (!match) return handleDeepLink(url)
    cancelLink()
    const generation = resolving
    for (const h of hostList.value) {
      const { hostId, hostFingerprint, deviceId } = h.profile
      const hash = await crypto.subtle.digest(
        'SHA-256',
        new TextEncoder().encode(hostFingerprint + ':' + deviceId + ':' + match[1]),
      )
      if (generation !== resolving || hosts[hostId] !== h) return
      if (
        Array.from(new Uint8Array(hash).slice(0, 12), (v) => v.toString(16).padStart(2, '0')).join('') !==
        match[2]
      )
        continue
      selectAuthority(hostId)
      notificationHistory.value = null
      link = new URLSearchParams({ hostId, notice: match[1] })
      pendingDeepLinkPlaceholder.value = {
        hostId,
        hostLabel: hostDisplayLabel(hostId),
        message: '等待原主机核对提醒',
      }
      await followDeepLink()
      return
    }
  }
  let link: URLSearchParams | undefined
  function cancelLink() {
    resolving++
    link = undefined
    pendingDeepLinkPlaceholder.value = null
  }
  const notificationHistory = ref<NotificationReceipt | null>(null)
  let checkingLink: URLSearchParams | undefined
  async function followDeepLink() {
    const params = link
    if (!params || appLocked.value || params === checkingLink) return
    const id = params.get('hostId') ?? '',
      host = hosts[id],
      client = clients.get(id)
    if (!client || !host || !available(id)) return
    if (
      !params.has('jobId') &&
      !params.has('notice') &&
      !params.has('mandateId') &&
      (!host.synced || host.syncing)
    )
      return
    const stamp = securityEpoch,
      authority = host.authority
    const valid = () =>
      link === params &&
      stamp === securityEpoch &&
      !appLocked.value &&
      host === hosts[id] &&
      authority === host.authority &&
      clients.get(id) === client &&
      available(id)
    function historyPage(receipt: NotificationReceipt) {
      cancelLink()
      if (cockpit.hostId) leaveCockpit()
      activeTab.value = 'inbox'
      notificationHistory.value = receipt
    }
    if (params.has('notice')) {
      checkingLink = params
      const r = await client
        .request<Row>({
          method: 'POST',
          path: '/api/mobile/self/notice',
          body: { handle: params.get('notice') },
        })
        .catch(() => null)
      if (checkingLink === params) checkingLink = undefined
      if (!valid() || !r) return
      if (r.status === 200 && r.body.test === true) {
        cancelLink()
        notificationHistory.value = null
        if (cockpit.hostId) leaveCockpit()
        mandates.close()
        delivery.close()
        diagnosticHost.value = id
        activeTab.value = 'hosts'
        void refreshHostData(id)
      } else if (
        r.status === 200 &&
        str(r.body.url) &&
        new URL(str(r.body.url)).searchParams.get('hostId') === id
      )
        handleDeepLink(str(r.body.url))
      else historyPage(unavailableNotice(id, '提醒已过期、订阅已变化或目标不可用。'))
      return
    }
    const keys = ['conversationId', 'jobId', 'deliveryId', 'mandateId'] as const
    const matches = host.overviewItems.filter(
      (i) =>
        keys.every((k) => !params.has(k) || i[k] === params.get(k)) &&
        (!params.has('itemId') || i.id === params.get('itemId')),
    )
    const item = matches.length === 1 ? matches[0] : undefined
    if (params.has('mandateId')) {
      const target = params.get('mandateId')!
      checkingLink = params
      const reply = await client
        .request<Row>({ method: 'GET', path: '/api/mandates/' + encodeURIComponent(target) })
        .catch(() => null)
      if (checkingLink === params) checkingLink = undefined
      if (!valid() || !reply) return
      const mandate = row(reply?.body?.mandate)
      if (
        !str(mandate.deliveryId) ||
        (params.has('deliveryId') && mandate.deliveryId !== params.get('deliveryId')) ||
        mandate.status !== 'suspended' ||
        mandate.id !== target ||
        !params.has('cardVersion') ||
        String(mandate.version) !== params.get('cardVersion')
      ) {
        historyPage(
          mandate.id === target && mandate.status !== 'suspended'
            ? {
                hostId: id,
                status: str(mandate.status),
                title: '原授权记录',
                summary: str(mandate.reason, '请在原交付记录核对后续处理。'),
                at: str(mandate.updatedAt),
              }
            : unavailableNotice(id, '原挂起卡已变化或版本不明，请从交付记录核对。'),
        )
        return
      }
      cancelLink()
      const existing = mandates.state.target
      if (
        existing?.host === id &&
        existing.id === target &&
        existing.version === params.get('cardVersion') &&
        mandates.state.verified
      )
        return
      if (activeTab.value === 'cockpit') resetConversation()
      engineering.value = true
      activeTab.value = 'bots'
      await mandates.open({
        host: id,
        id: target,
        kind: 'mandate',
        version: params.get('cardVersion')!,
        deliveryId: str(mandate.deliveryId),
      })
      return
    }
    if (params.has('jobId') || params.has('conversationId')) {
      checkingLink = params
      const history = await resolveNotification(client, params).catch(() => undefined)
      if (checkingLink === params) checkingLink = undefined
      if (!valid() || history === undefined) return
      if (history && !history.result) return historyPage(history)
      const conv = params.get('conversationId')!,
        job = params.get('jobId')!
      const inputId = params.get('requestId') || ''
      const result = history?.result
      const target: OverviewItemView = {
        hostId: id,
        hostLabel: hostDisplayLabel(id),
        id: inputId || job,
        inputId,
        conversationId: conv,
        jobId: job,
        title: history?.title || item?.title || '原问题',
        subtitle: '',
        project: '',
        botId: '',
        botName: '',
        roundRequest: '',
        updatedAt: '',
        statusBadge: '',
        section: result ? 'recent' : 'pending',
        cardVersion: params.get('cardVersion') || undefined,
        noticeMatter: result?.matter ?? params.get('matterId') ?? '',
        resultVersion: result?.version,
      }
      cancelLink()
      if (
        current(id, conv) &&
        targetRound.value?.id === job &&
        (result
          ? selected.value?.resultVersion !== undefined
          : row(targetRound.value.cardIdentity).requestId === inputId)
      ) {
        pinViewedRevision(id,conv,target)
        selected.value = target
        await reload()
      } else await openConversation(id, conv, target, target.noticeMatter)
      return
    }
    cancelLink()
    if (item) void openItem(item)
    else failed('待办已变化，请在对应主机核对最新状态。')
  }
  function handleDeepLink(url: string) {
    try {
      // Older Android WebViews parse the authority of custom schemes as an opaque path.
      const match = /^yssbot:\/\/open\/?\?([^#]+)$/i.exec(url)
      if (!match) return
      const params = new URLSearchParams(match[1])
      const id = params.get('hostId')
      const keys = ['conversationId', 'deliveryId', 'itemId', 'jobId', 'mandateId']
      if (!id || !Object.prototype.hasOwnProperty.call(hosts, id) || !keys.some((k) => params.get(k))) return
      if (
        ['category', 'resultVersion', 'hostId', 'matterId', 'cardVersion', 'requestId', ...keys].some(
          (k) => params.getAll(k).length > 1,
        )
      )
        return
      if (
        params.has('category') &&
        !['waitingInput', 'suspended', 'finished', 'interrupted'].includes(params.get('category')!)
      )
        return
      if (
        params.has('mandateId') &&
        (params.has('jobId') ||
          params.has('conversationId') ||
          (params.has('category') && params.get('category') !== 'suspended'))
      )
        return
      cancelLink()
      selectAuthority(id)
      notificationHistory.value = null
      delivery.close()
      const existing = mandates.state.target
      if (
        !existing ||
        existing.host !== id ||
        existing.id !== params.get('mandateId') ||
        existing.version !== params.get('cardVersion')
      )
        mandates.close()
      if (!cockpit.hostId) activeTab.value = 'inbox'
      link = params
      pendingDeepLinkPlaceholder.value = {
        hostId: id,
        hostLabel: hostDisplayLabel(id),
        message: '等待目标主机核对原通知',
      }
      followDeepLink()
    } catch {}
  }
  async function bootstrap() {
    try {
      const profileCount = await connections.restore()
      const legacy = localStorage.getItem(DRAFTS_STORAGE_KEY)
      const stored = await secureStorageGet(DRAFTS_STORAGE_KEY)
      const restored = await draftStorage.restore()
      const saved = restored ?? JSON.parse(stored ?? legacy ?? '{}')
      if (!restored) {
        Object.assign(drafts, saved.format === 2 ? saved.drafts : saved)
        Object.keys(drafts).forEach(draftStorage.mark)
      }
      if (saved.format === 2) {
        Object.assign(recent, saved.recent ?? {})
        for (const [key, ids] of Object.entries(saved.stopReceipts ?? {})) {
          if (Array.isArray(ids) && ids.every((x) => typeof x === 'string')) stopReceipts[key] = ids
        }
        for (const key of saved.uncertain ?? []) uncertain.add(key)
      }
      if (saved.format === 2) for (const key of saved.refunded ?? []) refunded.add(key)
      if (legacy || stored) {
        if (!(await saveDrafts())) throw new Error('未保存原草稿')
        if (stored) await secureStorageDelete(DRAFTS_STORAGE_KEY)
        localStorage.removeItem(DRAFTS_STORAGE_KEY)
      }
      await operations.restore()
      await outbox.restore()
      await delivery.restore()
      storageOK.value = true
      appLocked.value = profileCount > 0
      if (!hostList.value.some((h) => !h.history.pairingPending)) activeTab.value = 'hosts'
    } catch (e) {
      failed(e instanceof Error ? e.message : '无法读取设备安全存储。')
    } finally {
      ready.value = true
    }
    clockTimer = setInterval(() => {
      nowTick.value = Date.now()
      connections.tick(Math.floor(nowTick.value / 1000))
      if (!appLocked.value && Math.floor(nowTick.value / 1000) % 5 === 0)
        for (const host of hostList.value) {
          void operations.check(host.profile.hostId)
          void outbox.check(host.profile.hostId)
        }
      for (const h of Object.values(hosts)) {
        if (h.l2WindowExpiresAt && h.l2WindowExpiresAt <= nowTick.value) {
          h.l2WindowExpiresAt = null
        }
      }
    }, 1000)

    lifecycleCleanup = subscribeAppLifecycle({
      onBackground: lockApp,
      onNetworkChange: (online, kind) => {
        networkPath.value = { kind }
        clientOffline.value = !online
        connections.changed(online, kind)
      },
      onPush: (token) => {
        pushToken = token || 'failed'
        if (!token && pushOpt.size) failed('没有取得通知令牌，请核对设备推送权限和签名。')
        for(const id of Object.keys(hosts))void reportPushState(id)
        for (const id of pushOpt.keys()) void syncPush(id)
      },
      onForegroundPush:()=>{for(const id of Object.keys(hosts))if(available(id))void refreshHostData(id)},
      onNotification: handleNotification,
      onDeepLink: handleDeepLink,
    })
  }

  function dispose() {
    lifecycleCleanup?.()
    if (clockTimer) clearInterval(clockTimer)
    connections.dispose()
    clients.clear()
  }

  return {
    hosts,
    reconnect,
    pairing,
    reviewPairing: connections.review,
    connecting: connections.busy,
    search,
    composerKey,
    readResult,
    resumeConversation,
    previousTarget,
    activeMatter,
    matterId,
    taskFilter,
    answerQuestion,
    retryAnswer,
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
    originalCardReason,
    available,
    inFlight,
    operations,
    notificationHistory,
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
    networkPath,
    nowTick,
    appLocked,
    privacyBlurred,
    revokedBanner,
    globalError,
    globalToast,
    diagnosticHost,
    pendingDeepLinkPlaceholder,
    cockpit,
    offlineDraftNotice,
    aggregatedInbox,
    totalPendingCount,
    hostDisplayLabel,
    l2RemainingSeconds,
    l2Countdown,
    clearAllL2Windows,
    lockHostL2Window,
    getDraft,
    setDraft,
    unlockAppLock,
    localMarks,editMark,syncMark,selection,keepEvidence,quoteEvidence,
    follow,changed,openFollow,markViewed,
    setPushCategory,
    togglePush,
    pairHostWithUri,
    voluntaryUnpairHost,
    refreshHostData,
    openConversation,
    features,
    updateSettings,
    selectAuthority,
    historyDrafts: (host: string, conv: string) =>
      Object.entries(drafts)
        .filter(
          ([k, v]) =>
            !!v &&
            (k === host + ':' + conv || k.startsWith(host + ':' + conv + ':')) &&
            !k.endsWith(':images'),
        )
        .map(([key, value]) => ({ key, value })),
    createNewConversation,
    resolveJobInput,
    emergencyStopJob,
    stopScope,
    stopping,
    stopReceipts,
    mandates,
    bootstrap,
    dispose,
  }
})
