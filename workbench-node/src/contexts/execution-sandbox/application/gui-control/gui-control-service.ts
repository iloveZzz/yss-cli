import { shutdownVitePreviews } from '../../infrastructure/vite-preview.js'
import { WorkbenchError } from '../../../../protocol.js'
import type {
  EffectiveGuiControlPolicy,
  GuiHostingMode,
  GuiLeaseHolderSummary,
  GuiMediaStatsDto,
  GuiPermissionGrantRequest,
  GuiPermissionGrantResultDto,
  GuiPermissionResetRequest,
  GuiPermissionResetResultDto,
  GuiPermissionRevealResultDto,
  GuiRunningAppDto,
  GuiRuntimeStatusDto,
} from '../../../../protocol/contracts/gui-control.js'
import type {
  EmbeddedBrowserHostRegistration,
  EmbeddedBrowserHostUnregister,
} from '../../../../protocol/contracts/embedded-browser.js'
import type { SelfIdentityContext } from '../../domain/gui-control-policy.js'
import {
  canUseEmbeddedBrowserWithoutCuaDriver,
  shouldRouteBrowserToEmbedded,
} from '../../domain/gui-handoff-policy.js'
import { CuaDriverClient } from '../../infrastructure/cua-client.js'
import { findCompatibleStandaloneDriver } from '../../infrastructure/cua-standalone.js'
import { EmbeddedBrowserBridge } from '../../infrastructure/embedded-browser-bridge.js'
import {
  buildIsolatedProfileKey,
  clearIsolatedProfileWithInfo,
  clearIsolatedProfilesForAssistant,
  listAssistantDriverProfileNames,
  readCuaWorkbenchConfig,
  readDefaultGuiHostingMode,
  readEmbeddedHostRuntimeDescriptor,
  registerIsolatedProfileUsage,
  resolveIsolatedProfilePartition,
  type EmbeddedCuaHostDescriptor,
} from '../../infrastructure/cua-config.js'
import {
  startEphemeralPrototypePreviewServer,
  type EphemeralPrototypePreviewServer,
} from '../../infrastructure/gui-prototype-preview.js'
import { GuiMediaStore } from '../../../capability-tools/index.js'
import { GuiPermissionManager } from './gui-permission-manager.js'
import { deferredBrowser } from './deferred-browser.js'
import { createGuiRoundBroker } from './gui-round-broker.js'
import type {
  ActiveGuiRoundRecord,
  GuiRoundBroker,
  GuiRoundBrokerParams,
} from './gui-types.js'

export function detectCompatibleStandaloneDriver(env: NodeJS.ProcessEnv = process.env) {
  return findCompatibleStandaloneDriver(env)
}

export class GuiControlService {
  readonly dataDir: string
  readonly mediaStore: GuiMediaStore
  private readonly client: CuaDriverClient
  private readonly embeddedBridge: EmbeddedBrowserBridge
  private readonly permissions: GuiPermissionManager
  private selfWorkbenchPort: number | null

  private nativeDesktopLease: GuiLeaseHolderSummary | null = null
  private attachChromeLease: GuiLeaseHolderSummary | null = null
  private recorderLease: GuiLeaseHolderSummary | null = null
  private readonly isolatedNamedLeases = new Map<string, GuiLeaseHolderSummary>()
  private readonly released = new Set<(key: string) => void>()
  private releaseProfile(jobId: string, key: string) {
    if (this.isolatedNamedLeases.get(key)?.jobId !== jobId) return
    this.isolatedNamedLeases.delete(key)
    for (const signal of [...this.released]) signal(key)
  }

  private pendingStarts = 0
  private readonly activeRounds = new Map<string, ActiveGuiRoundRecord>()

  constructor(opts: {
    dataDir: string
    selfWorkbenchPort?: number | null
    embeddedDescriptor?: EmbeddedCuaHostDescriptor
    platform?: NodeJS.Platform
    env?: NodeJS.ProcessEnv
    onRequestEmbeddedRestart?: () => Promise<Partial<EmbeddedCuaHostDescriptor>>
    mediaStore?: GuiMediaStore
  }) {
    this.dataDir = opts.dataDir
    this.selfWorkbenchPort = opts.selfWorkbenchPort ?? null
    const platform = opts.platform ?? process.platform
    const env = opts.env ?? process.env
    const hasCustomEmbeddedDescriptor = Boolean(opts.embeddedDescriptor)
    this.mediaStore = opts.mediaStore ?? new GuiMediaStore(opts.dataDir)
    this.embeddedBridge = new EmbeddedBrowserBridge(opts.dataDir)
    this.client = new CuaDriverClient({
      hasActiveSession: () => this.hasCuaSession(),
      embeddedDescriptor: opts.embeddedDescriptor ?? readEmbeddedHostRuntimeDescriptor(opts.dataDir, env),
      env,
      platform,
    })
    this.permissions = new GuiPermissionManager({
      dataDir: this.dataDir,
      client: this.client,
      platform,
      env,
      hasCustomEmbeddedDescriptor,
      onRequestEmbeddedRestart: opts.onRequestEmbeddedRestart,
      getActiveRoundCount: () => this.activeRounds.size,
      getActiveLeases: () => this.getActiveLeases(),
      getSelfIdentityContext: () => this.getSelfIdentityContext(),
    })
  }

  setSelfWorkbenchPort(port: number | null): void {
    this.selfWorkbenchPort = port
  }

  updateEmbeddedDescriptor(next: Partial<EmbeddedCuaHostDescriptor>): void {
    this.client.updateEmbeddedDescriptor(next)
  }

  getSelfIdentityContext(): SelfIdentityContext {
    const pids = [process.pid]
    const hostPid = this.client.getEmbeddedDescriptor().hostPid
    if (hostPid && !pids.includes(hostPid)) pids.push(hostPid)
    const ebPid = this.embeddedBridge.getDesktopPid()
    if (ebPid && !pids.includes(ebPid)) pids.push(ebPid)
    return {
      selfPids: pids,
      selfWorkbenchPort: this.selfWorkbenchPort,
    }
  }

  registerEmbeddedBrowserHost(input: EmbeddedBrowserHostRegistration): { ok: true; active: boolean } {
    return this.embeddedBridge.register(input)
  }

  unregisterEmbeddedBrowserHost(input: EmbeddedBrowserHostUnregister): { ok: true; removed: boolean } {
    return this.embeddedBridge.unregister(input)
  }

  isEmbeddedBrowserAvailable(): boolean {
    return this.embeddedBridge.isAvailable()
  }

  canBypassCuaDriverForPolicy(policy: EffectiveGuiControlPolicy): boolean {
    return canUseEmbeddedBrowserWithoutCuaDriver(policy, this.embeddedBridge.isAvailable())
  }

  resolveEmbeddedPartition(assistantId: string, scopeId: string, profileName = 'default'): {
    profileKey: string
    driverProfileName: string
    generation: number
  } {
    return resolveIsolatedProfilePartition(this.dataDir, assistantId, scopeId, profileName)
  }

  async requestUserPauseHandoff(
    jobId: string,
    action: 'pause' | 'cancel' = 'pause',
  ): Promise<{ ok: boolean; message: string; state: 'paused_immediately' | 'pause_pending_atomic_step' | 'resumed' }> {
    const round = this.activeRounds.get(jobId)
    if (!round?.requestUserPauseHandoff) {
      return { ok: false, message: '当前轮次没有支持主动接管的内置浏览器会话。', state: 'paused_immediately' }
    }
    return await round.requestUserPauseHandoff(action)
  }

  private hasCuaSession(): boolean {
    return this.activeRounds.size > 0 || this.getActiveLeases().length > 0 || this.client.isStandalonePermissionGuideRunning()
  }

  isCuaDriverBusy(): boolean {
    return this.pendingStarts > 0 || this.hasCuaSession()
  }

  setManagedCuaDriver(binary?: string): void {
    if (binary === this.client.getManagedDriver()) return
    if (this.isCuaDriverBusy())
      throw new WorkbenchError('GUI_MODE_LOCKED', '桌面控制正在使用中，请待轮次和授权引导结束后再切换驱动。', 409)
    this.client.setManagedDriver(binary)
    this.permissions.invalidateStatus()
  }

  getActiveGuiRoundCount(): number {
    return this.activeRounds.size
  }

  getActiveLeases(): GuiLeaseHolderSummary[] {
    const out: GuiLeaseHolderSummary[] = []
    if (this.nativeDesktopLease) out.push({ ...this.nativeDesktopLease })
    if (this.attachChromeLease) out.push({ ...this.attachChromeLease })
    if (this.recorderLease) out.push({ ...this.recorderLease })
    for (const lease of this.isolatedNamedLeases.values()) {
      out.push({ ...lease })
    }
    return out
  }

  getHandoffTimeoutMinutes(): number {
    return readCuaWorkbenchConfig(this.dataDir, readDefaultGuiHostingMode()).handoffTimeoutMinutes
  }

  async setHandoffTimeoutMinutes(timeoutMinutes: number): Promise<GuiRuntimeStatusDto> {
    return await this.permissions.setHandoffTimeoutMinutes(timeoutMinutes)
  }

  async focusActiveRoundBrowser(jobId: string): Promise<{ ok: boolean; message: string }> {
    const round = this.activeRounds.get(jobId)
    if (!round || !round.focusBrowser) {
      return { ok: false, message: '当前轮次没有活跃的受控浏览器窗口可供聚焦。' }
    }
    return await round.focusBrowser()
  }

  getCachedStatusSummary(opts: { redactPaths?: boolean } = {}) {
    return this.permissions.getCachedStatusSummary(opts)
  }

  async getStatus(opts: { refresh?: boolean; redactPaths?: boolean } = {}): Promise<GuiRuntimeStatusDto> {
    const st = await this.permissions.getStatus(opts)
    return {
      ...st,
      embeddedBrowserAvailable: this.embeddedBridge.isAvailable(),
    }
  }

  async setPreferredMode(preferredMode: GuiHostingMode): Promise<GuiRuntimeStatusDto> {
    return await this.permissions.setPreferredMode(preferredMode)
  }

  async restartEmbeddedDaemon(): Promise<GuiRuntimeStatusDto> {
    return await this.permissions.restartEmbeddedDaemon()
  }

  async requestPermissionGrant(input: GuiPermissionGrantRequest): Promise<GuiPermissionGrantResultDto> {
    return await this.permissions.requestPermissionGrant(input)
  }

  async revealPermissionOwnerInFinder(expectedAppPath?: string): Promise<GuiPermissionRevealResultDto> {
    return await this.permissions.revealPermissionOwnerInFinder(expectedAppPath)
  }

  async resetPermissionOwnerTcc(input: GuiPermissionResetRequest): Promise<GuiPermissionResetResultDto> {
    return await this.permissions.resetPermissionOwnerTcc(input)
  }

  async listRunningApps(): Promise<{ available: boolean; apps: GuiRunningAppDto[]; error?: string }> {
    return await this.permissions.listRunningApps()
  }

  async clearIsolatedProfile(profileKey: string): Promise<boolean> {
    const activeLease = this.isolatedNamedLeases.get(profileKey)
    if (activeLease) {
      throw new WorkbenchError(
        'GUI_PROFILE_IN_USE',
        this.formatLeaseBusyMessage(activeLease, `隔离浏览器 Profile（${profileKey}）`),
        409,
      )
    }
    const res = clearIsolatedProfileWithInfo(this.dataDir, profileKey)
    if (res.previousDriverProfileName && this.embeddedBridge.isAvailable()) {
      await this.embeddedBridge
        .callRpc(
          'clear_partition',
          {
            partitionKey: res.previousDriverProfileName,
            nextPartitionKey: res.nextDriverProfileName,
          },
          { timeoutMs: 4_000 },
        )
        .catch(() => undefined)
    }
    return res.cleared
  }

  cleanupAssistantResources(assistantId: string): { clearedProfiles: number; removedMediaRounds: number } {
    const partitionKeys = listAssistantDriverProfileNames(this.dataDir, assistantId)
    const clearedProfiles = clearIsolatedProfilesForAssistant(this.dataDir, assistantId)
    const removedMediaRounds = this.mediaStore.deleteByOwner({ assistantId })
    if (this.embeddedBridge.isAvailable()) {
      void this.embeddedBridge.callRpc('cleanup_assistant', { assistantId, partitionKeys }).catch(() => undefined)
    }
    return { clearedProfiles, removedMediaRounds }
  }

  getMediaStats(): GuiMediaStatsDto {
    return this.mediaStore.getStats()
  }

  purgeAllMedia(): { removedRounds: number; freedBytes: number } {
    if (this.activeRounds.size > 0) {
      throw new WorkbenchError(
        'GUI_MEDIA_LOCKED',
        '当前存在在途 GUI 轮次，请先停止或等待轮次结束后再清理媒体目录。',
        409,
      )
    }
    return this.mediaStore.purgeAll()
  }

  private formatLeaseBusyMessage(lease: GuiLeaseHolderSummary, requestedLabel: string): string {
    if (lease.holderType === 'external_client') {
      return `${requestedLabel}已被本机外部客户端占用（为防误停或覆盖，工作台拒绝抢占）。`
    }
    const parts = [
      lease.conversationTitle ? `会话「${lease.conversationTitle}」` : lease.jobId ? `轮次 ${lease.jobId}` : '其他轮次',
      lease.assistantName ? `助手「${lease.assistantName}」` : '',
      lease.waitingApproval
        ? (lease.waitingReason === 'handoff' ? '（等待人工接管）' : '（等待审批）')
        : '（执行中）',
    ].filter(Boolean)
    return `${requestedLabel}正被 ${parts.join(' ')} 占用，已立即返回冲突（零静默抢占）。`
  }

  private acquireNativeDesktopLease(
    params: GuiRoundBrokerParams,
  ): { ok: true } | { ok: false; message: string; holder: GuiLeaseHolderSummary } {
    if (this.nativeDesktopLease && this.nativeDesktopLease.jobId !== params.jobId) {
      return {
        ok: false,
        holder: this.nativeDesktopLease,
        message: this.formatLeaseBusyMessage(this.nativeDesktopLease, '原生桌面控制租约'),
      }
    }
    if (this.recorderLease && this.recorderLease.recordVideo && this.recorderLease.jobId !== params.jobId) {
      return {
        ok: false,
        holder: this.recorderLease,
        message: this.formatLeaseBusyMessage(this.recorderLease, '屏幕视频录制互斥的原生桌面控制租约'),
      }
    }
    this.nativeDesktopLease = {
      leaseKind: 'native_desktop',
      holderType: 'workbench_round',
      jobId: params.jobId,
      conversationId: params.conversationId,
      conversationTitle: params.conversationTitle,
      assistantId: params.assistantId,
      assistantName: params.assistantName,
      waitingApproval: false,
      acquiredAt: new Date().toISOString(),
    }
    return { ok: true }
  }

  private async acquireRecorderLease(
    mode: GuiHostingMode,
    params: GuiRoundBrokerParams,
    recordVideo: boolean,
  ): Promise<{ ok: true } | { ok: false; message: string; holder: GuiLeaseHolderSummary }> {
    if (this.recorderLease && this.recorderLease.jobId !== params.jobId) {
      return {
        ok: false,
        holder: this.recorderLease,
        message: this.formatLeaseBusyMessage(this.recorderLease, '全局轨迹录制器租约'),
      }
    }
    if (recordVideo && this.nativeDesktopLease && this.nativeDesktopLease.jobId !== params.jobId) {
      return {
        ok: false,
        holder: this.nativeDesktopLease,
        message: this.formatLeaseBusyMessage(this.nativeDesktopLease, '屏幕视频录制互斥的原生桌面控制租约'),
      }
    }
    // Check live driver recording state before starting to avoid clobbering external standalone recordings (FR-07.1 / AC-11)
    const externalState = await this.client.getRecordingState(mode)
    if (externalState.active) {
      const externalHolder: GuiLeaseHolderSummary = {
        leaseKind: 'recorder',
        holderType: 'external_client',
        recordVideo: externalState.recordVideo,
        acquiredAt: new Date().toISOString(),
      }
      return {
        ok: false,
        holder: externalHolder,
        message: this.formatLeaseBusyMessage(externalHolder, '全局轨迹录制器'),
      }
    }
    this.recorderLease = {
      leaseKind: 'recorder',
      holderType: 'workbench_round',
      jobId: params.jobId,
      conversationId: params.conversationId,
      conversationTitle: params.conversationTitle,
      assistantId: params.assistantId,
      assistantName: params.assistantName,
      recordVideo,
      acquiredAt: new Date().toISOString(),
    }
    return { ok: true }
  }

  namedProfileInUse(assistantId: string, scopeId: string, name?: string) {
    return this.isolatedNamedLeases.has(buildIsolatedProfileKey(assistantId, scopeId, name || 'default'))
  }

  async createRoundBroker(params: GuiRoundBrokerParams): Promise<GuiRoundBroker> {
    const policy = params.policy
    if (policy.level === 'G2' && !policy.allowedNativeApps.length && !policy.recordVideo &&
        policy.browserProfileMode !== 'attach_chrome') {
      const key = buildIsolatedProfileKey(params.assistantId, params.scopeId, policy.browserProfileName || 'default')
      return deferredBrowser(params, this.mediaStore, p => this.bindRoundBroker(p),
        () => this.isolatedNamedLeases.get(key), callback => {
          const release = (released: string) => { if (released === key) callback() }
          this.released.add(release)
          return () => this.released.delete(release)
        })
    }
    return this.bindRoundBroker(params)
  }

  private async bindRoundBroker(params: GuiRoundBrokerParams): Promise<GuiRoundBroker> {
    this.pendingStarts++
    try { return await this.startRoundBroker(params) }
    finally { this.pendingStarts-- }
  }

  private async startRoundBroker(params: GuiRoundBrokerParams): Promise<GuiRoundBroker> {
    if (params.policy.level === 'G0') {
      throw new WorkbenchError('GUI_DISABLED', 'G0 档位不创建 GUI 控制代理。', 400)
    }

    const embeddedAvailable = this.embeddedBridge.isAvailable()
    const useEmbeddedBrowser = shouldRouteBrowserToEmbedded(params.policy, embeddedAvailable)
    const skipCuaDriver = canUseEmbeddedBrowserWithoutCuaDriver(params.policy, embeddedAvailable)

    let activeMode: GuiHostingMode = 'standalone'
    let boundGeneration = 0
    if (!skipCuaDriver) {
      const status = await this.getStatus({ refresh: true })
      if (!status.ready || status.activeMode === 'unavailable') {
        const firstIssue = status.issues.find(i => i.severity === 'error')?.message ?? 'cua-driver 尚未就绪'
        throw new WorkbenchError(
          'GUI_RUNTIME_NOT_READY',
          `桌面控制尚未就绪，无法派发 ${params.policy.level} 轮次：${firstIssue}`,
          409,
        )
      }
      activeMode = status.activeMode
      boundGeneration = status.daemonGeneration
    }

    // Acquire leases upfront with fail-fast structured conflict reporting
    let acquiredNative = false
    let acquiredAttachChrome = false
    let acquiredRecorder = false
    let acquiredProfileKey: string | undefined
    let acquiredDriverProfileName: string | undefined
    let ephemeralPreview: EphemeralPrototypePreviewServer | undefined

    const releaseAcquiredOnInitFailure = async () => {
      if (ephemeralPreview) {
        await ephemeralPreview.close().catch(() => undefined)
      }
      if (acquiredProfileKey) this.releaseProfile(params.jobId, acquiredProfileKey)
      if (acquiredAttachChrome && this.attachChromeLease?.jobId === params.jobId) this.attachChromeLease = null
      if (acquiredRecorder && this.recorderLease?.jobId === params.jobId) this.recorderLease = null
      if (acquiredNative && this.nativeDesktopLease?.jobId === params.jobId) this.nativeDesktopLease = null
    }

    try {
      if (params.policy.level === 'G3') {
        const res = this.acquireNativeDesktopLease(params)
        if (!res.ok) {
          throw new WorkbenchError('GUI_LEASE_CONFLICT', res.message, 409, {
            leaseKind: res.holder.leaseKind,
            holderType: res.holder.holderType,
          })
        }
        acquiredNative = true
      }

      if (
        (params.policy.level === 'G2' || params.policy.level === 'G3') &&
        params.policy.browserProfileMode === 'attach_chrome'
      ) {
        if (this.attachChromeLease && this.attachChromeLease.jobId !== params.jobId) {
          throw new WorkbenchError(
            'GUI_LEASE_CONFLICT',
            this.formatLeaseBusyMessage(this.attachChromeLease, '本机 Chrome 附着独占租约'),
            409,
            { leaseKind: 'attach_chrome', holderType: this.attachChromeLease.holderType },
          )
        }
        this.attachChromeLease = {
          leaseKind: 'attach_chrome',
          holderType: 'workbench_round',
          jobId: params.jobId,
          conversationId: params.conversationId,
          conversationTitle: params.conversationTitle,
          assistantId: params.assistantId,
          assistantName: params.assistantName,
          waitingApproval: false,
          acquiredAt: new Date().toISOString(),
        }
        acquiredAttachChrome = true
      }

      if (
        (params.policy.level === 'G2' || params.policy.level === 'G3') &&
        params.policy.browserProfileMode === 'isolated_named'
      ) {
        const profileName = params.policy.browserProfileName || 'default'
        const profileKey = buildIsolatedProfileKey(params.assistantId, params.scopeId, profileName)
        const existing = this.isolatedNamedLeases.get(profileKey)
        if (existing && existing.jobId !== params.jobId) {
          throw new WorkbenchError(
            'GUI_LEASE_CONFLICT',
            this.formatLeaseBusyMessage(existing, `隔离浏览器 Profile（${profileName}）`),
            409,
            { leaseKind: 'isolated_named', profileKey },
          )
        }
        const registered = registerIsolatedProfileUsage(this.dataDir, params.assistantId, params.scopeId, profileName)
        acquiredProfileKey = registered.profileKey
        acquiredDriverProfileName = registered.driverProfileName
        this.isolatedNamedLeases.set(profileKey, {
          leaseKind: 'isolated_named',
          holderType: 'workbench_round',
          jobId: params.jobId,
          conversationId: params.conversationId,
          conversationTitle: params.conversationTitle,
          assistantId: params.assistantId,
          assistantName: params.assistantName,
          profileKey,
          acquiredAt: new Date().toISOString(),
        })
      }

      if (params.policy.recordTrace && !skipCuaDriver) {
        const recRes = await this.acquireRecorderLease(activeMode, params, params.policy.recordVideo)
        if (!recRes.ok) {
          throw new WorkbenchError('GUI_LEASE_CONFLICT', recRes.message, 409, {
            leaseKind: recRes.holder.leaseKind,
            holderType: recRes.holder.holderType,
          })
        }
        acquiredRecorder = true
      }

      if (
        (params.policy.level === 'G2' || params.policy.level === 'G3') &&
        params.policy.allowProjectPrototypePreview &&
        params.hasBoundValidProject &&
        params.effectiveWorkspaceRoots.length > 0
      ) {
        ephemeralPreview = await startEphemeralPrototypePreviewServer({
          allowedRoots: params.effectiveWorkspaceRoots,
          isStillValid: params.isWorkspaceStillValid,
          selfWorkbenchPort: this.selfWorkbenchPort,
        })
      }

      const roundDirs = this.mediaStore.ensureRoundDir({
        jobId: params.jobId,
        conversationId: params.conversationId,
        channelId: params.channelId,
        assistantId: params.assistantId,
      })

      const effectivePolicy: EffectiveGuiControlPolicy = {
        ...params.policy,
        ephemeralPreviewOrigin: ephemeralPreview?.origin,
      }

      return await createGuiRoundBroker({
        dataDir: this.dataDir,
        mediaStore: this.mediaStore,
        client: this.client,
        embeddedBridge: this.embeddedBridge,
        useEmbeddedBrowser,
        skipCuaDriver,
        params,
        activeMode,
        boundGeneration,
        effectivePolicy,
        roundDir: roundDirs.roundDir,
        downloadsDir: roundDirs.downloadsDir,
        acquiredNative,
        acquiredProfileKey,
        acquiredDriverProfileName,
        ephemeralPreview,
        getSelfWorkbenchPort: () => this.selfWorkbenchPort,
        getSelfIdentityContext: () => this.getSelfIdentityContext(),
        getDriverKernelEnforcesManifest: () => this.permissions.getLastDriverKernelEnforcesManifest(),
        leases: {
          acquireNativeDesktopLease: p => this.acquireNativeDesktopLease(p),
          setNativeLeaseWaitingApproval: (jobId, waiting) => {
            if (this.nativeDesktopLease?.jobId === jobId) {
              this.nativeDesktopLease.waitingApproval = waiting
              this.nativeDesktopLease.waitingReason = waiting ? 'approval' : undefined
              if (!waiting) this.nativeDesktopLease.handoffExpiresAt = undefined
            }
          },
          setRoundLeaseWaitingState: (jobId, waiting, reason, expiresAt) => {
            const apply = (lease: GuiLeaseHolderSummary | null | undefined) => {
              if (!lease || lease.jobId !== jobId) return
              lease.waitingApproval = waiting
              lease.waitingReason = waiting ? reason : undefined
              lease.handoffExpiresAt = waiting ? expiresAt : undefined
            }
            apply(this.nativeDesktopLease)
            apply(this.attachChromeLease)
            for (const lease of this.isolatedNamedLeases.values()) apply(lease)
          },
          releaseNativeLeaseIfOwned: jobId => {
            if (this.nativeDesktopLease?.jobId === jobId) {
              this.nativeDesktopLease = null
            }
          },
          releaseRecorderLeaseIfOwned: jobId => {
            if (this.recorderLease?.jobId === jobId) {
              this.recorderLease = null
            }
          },
          tryReacquireRecorderLease: async (mode, p, recordVideo) => {
            const r = await this.acquireRecorderLease(mode, p, recordVideo)
            return r.ok ? { ok: true } : { ok: false, message: r.message }
          },
          getHandoffTimeoutMinutes: () => this.getHandoffTimeoutMinutes(),
          releaseRoundLeases: (jobId, profileKey) => {
            if (profileKey) this.releaseProfile(jobId, profileKey)
            if (this.attachChromeLease?.jobId === jobId) {
              this.attachChromeLease = null
            }
            if (this.recorderLease?.jobId === jobId) {
              this.recorderLease = null
            }
            if (this.nativeDesktopLease?.jobId === jobId) {
              this.nativeDesktopLease = null
            }
          },
          registerActiveRound: record => {
            this.activeRounds.set(record.jobId, record)
          },
          deleteActiveRound: jobId => {
            this.activeRounds.delete(jobId)
          },
        },
      })
    } catch (err) {
      await releaseAcquiredOnInitFailure()
      throw err
    }
  }

  /**
   * Orderly shutdown cleanup (FR-01.3 / FR-07.3):
   * Cleans up all active workbench GUI rounds, ephemeral preview servers, workbench-owned recordings,
   * isolated browser sessions, and leases. NEVER stops external standalone `cua-driver` daemon or external recordings.
   */
  async shutdownAllActiveRounds(opts?: { crashed?: boolean }): Promise<void> {
    this.released.clear()
    const cleanups = [...this.activeRounds.values()].map(r => r.cleanup(opts))
    await Promise.allSettled(cleanups)
    shutdownVitePreviews()
    this.activeRounds.clear()
    this.nativeDesktopLease = null
    this.attachChromeLease = null
    this.recorderLease = null
    this.isolatedNamedLeases.clear()
    this.client.closeProxies()
  }
}
