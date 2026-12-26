import { WorkbenchError } from '../../../../protocol.js'
import type {
  GuiHostingMode,
  GuiLeaseHolderSummary,
  GuiPermissionGrantRequest,
  GuiPermissionGrantResultDto,
  GuiPermissionResetRequest,
  GuiPermissionResetResultDto,
  GuiPermissionRevealResultDto,
  GuiRunningAppDto,
  GuiRuntimeStatusDto,
} from '../../../../protocol/contracts/gui-control.js'
import type { SelfIdentityContext } from '../../domain/gui-control-policy.js'
import {
  CuaDriverClient,
  MIN_CUA_DRIVER_VERSION,
} from '../../infrastructure/cua-client.js'
import {
  listIsolatedProfiles,
  readCuaWorkbenchConfig,
  readDefaultGuiHostingMode,
  readEmbeddedHostRuntimeDescriptor,
  writeCuaWorkbenchConfig,
  type EmbeddedCuaHostDescriptor,
} from '../../infrastructure/cua-config.js'

export interface GuiPermissionManagerDeps {
  readonly dataDir: string
  readonly client: CuaDriverClient
  readonly platform: NodeJS.Platform
  readonly env: NodeJS.ProcessEnv
  readonly hasCustomEmbeddedDescriptor: boolean
  readonly onRequestEmbeddedRestart?: () => Promise<Partial<EmbeddedCuaHostDescriptor>>
  readonly getActiveRoundCount: () => number
  readonly getActiveLeases: () => GuiLeaseHolderSummary[]
  readonly getSelfIdentityContext: () => SelfIdentityContext
}

function assertPermissionOwner(status: GuiRuntimeStatusDto, expectedAppPath?: string) {
  if (expectedAppPath && expectedAppPath !== status.permissionOwnerAppPath) {
    throw new WorkbenchError('PERMISSION_OWNER_CHANGED', '授权应用已变化，请重新检查后再操作。', 409)
  }
}

export class GuiPermissionManager {
  private lastProbeStatus: GuiRuntimeStatusDto | null = null
  private lastDriverKernelEnforcesManifest = false
  private probeRevision = 0
  private pendingRestart?: { generation: number; hostPid?: number }

  constructor(private readonly deps: GuiPermissionManagerDeps) {}

  invalidateStatus(): void {
    this.probeRevision++
    this.lastProbeStatus = null
    this.lastDriverKernelEnforcesManifest = false
  }

  getLastDriverKernelEnforcesManifest(): boolean {
    return this.lastDriverKernelEnforcesManifest
  }

  syncEmbeddedDescriptorFromHost(): void {
    if (this.deps.hasCustomEmbeddedDescriptor) return
    const latest = readEmbeddedHostRuntimeDescriptor(this.deps.dataDir, this.deps.env)
    this.deps.client.updateEmbeddedDescriptor(latest)
  }

  buildStatusDto(
    probe: Awaited<ReturnType<CuaDriverClient['probe']>>,
    preferredMode: GuiHostingMode,
    opts: { redactPaths?: boolean } = {},
  ): GuiRuntimeStatusDto {
    const embedded = this.deps.client.getEmbeddedDescriptor()
    const activeRoundCount = this.deps.getActiveRoundCount()
    const canSwitchMode = activeRoundCount === 0
    const modeLockReason = canSwitchMode
      ? undefined
      : `当前有 ${activeRoundCount} 个在途或待审批的 G1–G3 轮次，已锁定承载模式切换与嵌入式热重启。`
    const dto: GuiRuntimeStatusDto = {
      capability: 'gui-control-v1',
      platform: this.deps.platform,
      isDesktopHost: embedded.isDesktopHost,
      embeddedAvailable: embedded.available,
      preferredMode,
      activeMode: probe.activeMode,
      installed: probe.installed,
      version: probe.version,
      minRequiredVersion: MIN_CUA_DRIVER_VERSION,
      versionCompatible: probe.versionCompatible,
      daemonRunning: probe.daemonRunning,
      daemonGeneration: probe.daemonGeneration,
      attribution: probe.attribution,
      permissionOwnerLabel: probe.permissionOwnerLabel,
      permissionOwnerBundleId: probe.permissionOwnerBundleId,
      permissionOwnerAppPath: opts.redactPaths ? undefined : probe.permissionOwnerAppPath,
      isAdhocSigned: probe.isAdhocSigned,
      adhocSignatureWarning: probe.adhocSignatureWarning,
      permissions: probe.permissions,
      ready: probe.ready,
      issues: probe.issues,
      canSwitchMode,
      modeLockReason,
      activeLeases: this.deps.getActiveLeases(),
      isolatedProfiles: listIsolatedProfiles(this.deps.dataDir),
      handoffTimeoutMinutes: readCuaWorkbenchConfig(this.deps.dataDir, preferredMode).handoffTimeoutMinutes,
      checkedAt: new Date().toISOString(),
      binaryPath: opts.redactPaths ? undefined : probe.binaryPath,
      socketPath: opts.redactPaths ? undefined : probe.socketPath,
    }
    return dto
  }

  getCachedStatusSummary(opts: { redactPaths?: boolean } = {}) {
    const rawLeases = this.deps.getActiveLeases()
    const activeLeases = opts.redactPaths
      ? rawLeases.map(lease => ({
          leaseKind: lease.leaseKind,
          holderType: lease.holderType,
          assistantName: lease.assistantName,
          waitingApproval: lease.waitingApproval,
          waitingReason: lease.waitingReason,
          handoffExpiresAt: lease.handoffExpiresAt,
          acquiredAt: lease.acquiredAt,
        }))
      : rawLeases
    const cached = this.lastProbeStatus
    return {
      probed: Boolean(cached),
      installed: cached?.installed ?? false,
      ready: cached?.ready ?? true,
      permissions: cached?.permissions ?? null,
      issues: (cached?.issues ?? []).map(issue => ({
        code: issue.code,
        severity: issue.severity,
        message: opts.redactPaths ? '桌面控制权限或组件待核对。' : issue.message,
      })),
      activeLeases,
    }
  }

  async getStatus(opts: { refresh?: boolean; redactPaths?: boolean; forPermissionAction?: boolean } = {}): Promise<GuiRuntimeStatusDto> {
    this.syncEmbeddedDescriptorFromHost()
    const defaultMode = readDefaultGuiHostingMode(this.deps.env)
    const config = readCuaWorkbenchConfig(this.deps.dataDir, defaultMode)
    const activeRoundCount = this.deps.getActiveRoundCount()
    const host = this.deps.client.getEmbeddedDescriptor()
    if (!opts.refresh && !opts.forPermissionAction && this.lastProbeStatus && this.lastProbeStatus.preferredMode === config.preferredMode &&
        this.lastProbeStatus.embeddedAvailable === host.available &&
        (this.lastProbeStatus.activeMode !== 'embedded' || this.lastProbeStatus.daemonGeneration === host.generation)) {
      const cached: GuiRuntimeStatusDto = {
        ...this.lastProbeStatus,
        preferredMode: config.preferredMode,
        canSwitchMode: activeRoundCount === 0,
        modeLockReason:
          activeRoundCount > 0
            ? `当前有 ${activeRoundCount} 个在途或待审批的 G1–G3 轮次，已锁定承载模式切换与嵌入式热重启。`
            : undefined,
        activeLeases: this.deps.getActiveLeases(),
        isolatedProfiles: listIsolatedProfiles(this.deps.dataDir),
        handoffTimeoutMinutes: config.handoffTimeoutMinutes,
        permissionOwnerAppPath: opts.redactPaths ? undefined : this.lastProbeStatus.permissionOwnerAppPath,
        binaryPath: opts.redactPaths ? undefined : this.lastProbeStatus.binaryPath,
        socketPath: opts.redactPaths ? undefined : this.lastProbeStatus.socketPath,
      }
      return cached
    }
    const revision = ++this.probeRevision
    const probe = await this.deps.client.probe(config.preferredMode)
    if (opts.forPermissionAction && revision !== this.probeRevision) {
      throw new WorkbenchError('PERMISSION_STATE_CHANGED', '已有更新的权限检查，本次操作已取消。请核对最新状态。', 409)
    }
    this.syncEmbeddedDescriptorFromHost()
    const latest = this.deps.client.getEmbeddedDescriptor()
    if ((probe.activeMode === 'standalone' && probe.daemonGeneration !== this.deps.client.getActiveGeneration('standalone')) ||
        readCuaWorkbenchConfig(this.deps.dataDir, defaultMode).preferredMode !== config.preferredMode ||
        (config.preferredMode === 'embedded' && (host.available !== latest.available ||
          host.hostPid !== latest.hostPid || host.generation !== latest.generation ||
          host.socketPath !== latest.socketPath || host.expectedBundleId !== latest.expectedBundleId ||
          host.binaryPath !== latest.binaryPath))) {
      throw new WorkbenchError('PERMISSION_OWNER_CHANGED', '检查期间承载模式或嵌入式服务已切换，请重新检查。', 409)
    }
    const full = this.buildStatusDto(probe, config.preferredMode, { redactPaths: false })
    if (probe.activeMode === 'embedded' && probe.attribution === 'host') {
      const { accessibility, screenRecording } = probe.permissions
      if (revision === this.probeRevision && (accessibility === 'denied' || screenRecording === 'denied')) {
        this.pendingRestart = { generation: probe.daemonGeneration, hostPid: latest.hostPid }
      }
      if (this.pendingRestart?.generation === probe.daemonGeneration && this.pendingRestart.hostPid === latest.hostPid &&
          accessibility === 'granted' && screenRecording === 'granted') {
        full.ready = false
        full.issues = [...full.issues, {
          code: 'EMBEDDED_RESTART_REQUIRED',
          severity: 'error',
          message: '两项权限已开启，请重启嵌入式服务使授权生效。',
        }]
      }
    }
    // Focus events and the floating guide can check in parallel during a restart.
    if (revision === this.probeRevision) {
      this.lastDriverKernelEnforcesManifest = probe.driverKernelEnforcesManifest
      this.lastProbeStatus = full
    }
    if (opts.redactPaths) {
      return { ...full, permissionOwnerAppPath: undefined, binaryPath: undefined, socketPath: undefined }
    }
    return full
  }

  async setPreferredMode(preferredMode: GuiHostingMode): Promise<GuiRuntimeStatusDto> {
    const activeRoundCount = this.deps.getActiveRoundCount()
    if (activeRoundCount > 0) {
      throw new WorkbenchError(
        'GUI_MODE_LOCKED',
        `当前有 ${activeRoundCount} 个在途或待审批的 G1–G3 轮次，已锁定承载模式切换，请待轮次结束或停止后再切换。`,
        409,
      )
    }
    this.syncEmbeddedDescriptorFromHost()
    const embedded = this.deps.client.getEmbeddedDescriptor()
    if (preferredMode === 'embedded' && !embedded.isDesktopHost) {
      throw new WorkbenchError(
        'EMBEDDED_DESKTOP_ONLY',
        '桌面嵌入模式仅在 Electron 桌面端可用；纯浏览器模式请使用本机独立模式。',
        400,
      )
    }
    if (preferredMode === 'embedded' && !embedded.available) {
      throw new WorkbenchError('EMBEDDED_UNAVAILABLE', '当前桌面包未包含嵌入式驱动，请使用本机独立模式。', 400)
    }
    const defaultMode = readDefaultGuiHostingMode(this.deps.env)
    const current = readCuaWorkbenchConfig(this.deps.dataDir, defaultMode)
    writeCuaWorkbenchConfig(this.deps.dataDir, { ...current, preferredMode })
    return await this.getStatus({ refresh: true })
  }

  async setHandoffTimeoutMinutes(timeoutMinutes: number): Promise<GuiRuntimeStatusDto> {
    const defaultMode = readDefaultGuiHostingMode(this.deps.env)
    const current = readCuaWorkbenchConfig(this.deps.dataDir, defaultMode)
    writeCuaWorkbenchConfig(this.deps.dataDir, { ...current, handoffTimeoutMinutes: timeoutMinutes })
    return await this.getStatus({ refresh: false })
  }

  async restartEmbeddedDaemon(): Promise<GuiRuntimeStatusDto> {
    const activeRoundCount = this.deps.getActiveRoundCount()
    if (activeRoundCount > 0) {
      throw new WorkbenchError(
        'GUI_RESTART_LOCKED',
        `当前有 ${activeRoundCount} 个在途或待审批的 G1–G3 轮次，禁止在途热重启嵌入式守护进程。`,
        409,
      )
    }
    this.syncEmbeddedDescriptorFromHost()
    const embedded = this.deps.client.getEmbeddedDescriptor()
    if (!embedded.isDesktopHost || !embedded.available) {
      throw new WorkbenchError(
        'EMBEDDED_UNAVAILABLE',
        '当前未处于 Electron 桌面嵌入式承载环境，无法执行嵌入式守护进程热重启（独立模式绝不擅自重启用户共享守护进程）。',
        400,
      )
    }
    if (this.deps.onRequestEmbeddedRestart) {
      const updated = await this.deps.onRequestEmbeddedRestart()
      this.deps.client.updateEmbeddedDescriptor(updated)
    } else if (this.deps.hasCustomEmbeddedDescriptor) {
      this.deps.client.updateEmbeddedDescriptor({ generation: embedded.generation + 1 })
    }
    return await this.getStatus({ refresh: true })
  }

  async requestPermissionGrant(input: GuiPermissionGrantRequest): Promise<GuiPermissionGrantResultDto> {
    const status = await this.getStatus({ forPermissionAction: true })
    const owner = status.permissionOwnerLabel
    const permissionLabel = input.permission === 'screen_recording' ? '屏幕录制' : '辅助功能'

    if (this.deps.platform !== 'darwin') {
      return {
        ok: false,
        permission: input.permission,
        platform: this.deps.platform,
        activeMode: status.activeMode,
        permissionOwnerLabel: owner,
        actionTaken: 'unsupported_platform',
        message: '系统级 TCC 授权面板仅适用于 macOS 宿主机。',
        status,
      }
    }

    assertPermissionOwner(status, input.expectedAppPath)
    if (!status.permissionOwnerBundleId || !status.permissionOwnerAppPath || !status.versionCompatible) {
      throw new WorkbenchError('PERMISSION_OWNER_UNVERIFIED', '未能核实可授权的应用，请先重新检查桌面控制驱动。', 409)
    }
    const currentState = input.permission === 'screen_recording'
      ? status.permissions.screenRecording : status.permissions.accessibility
    if (currentState === 'granted' && !input.openOnlySettings) {
      return {
        ok: true,
        permission: input.permission,
        platform: this.deps.platform,
        activeMode: status.activeMode,
        permissionOwnerLabel: owner,
        actionTaken: 'already_granted',
        message: `「${owner}」已获得${permissionLabel}权限，无需重复授权。`,
        status,
      }
    }
    if (currentState === 'unknown' || (currentState === 'denied' && input.permission === 'accessibility' &&
        status.permissions.screenRecording !== 'granted')) {
      throw new WorkbenchError('PERMISSION_STATE_CHANGED', '请先确认屏幕录制状态，再继续授权。', 409)
    }
    if (input.launchGuide && !input.openOnlySettings) {
      if (status.activeMode !== 'standalone') {
        throw new WorkbenchError('PERMISSION_OWNER_CHANGED', '当前未使用本机独立模式，请重新检查。', 409)
      }
      const guide = this.deps.client.launchStandalonePermissionGuide(status.permissionOwnerAppPath)
      if (!guide.ok) {
        throw new WorkbenchError('PERMISSION_GUIDE_FAILED', guide.error ?? '无法启动 CuaDriver 授权引导。', 400)
      }
      // The native driver guide controls its own pane order.
      return {
        ok: true,
        permission: input.permission,
        platform: this.deps.platform,
        activeMode: status.activeMode,
        permissionOwnerLabel: owner,
        actionTaken: 'launched_driver_guide',
        guideRunning: true,
        message: `「${owner}」授权引导已启动。请按引导完成确认，切回工作台后会自动检查。`,
        status,
      }
    }

    const opened = await this.deps.client.openMacSystemSettingsPane(input.permission)
    if (!opened.ok) {
      throw new WorkbenchError('PERMISSION_OPEN_FAILED', `无法打开 macOS 系统设置：${opened.error ?? '未知错误'}`, 500)
    }

    return {
      ok: true,
      permission: input.permission,
      platform: this.deps.platform,
      activeMode: status.activeMode,
      permissionOwnerLabel: owner,
      actionTaken: currentState === 'granted' ? 'already_granted' : 'opened_system_settings',
      systemSettingsUrl: opened.url,
      guideRunning: this.deps.client.isStandalonePermissionGuideRunning(),
      message:
        currentState === 'granted'
          ? `「${permissionLabel}」已授予给 ${owner}，已为您打开系统设置页供核对。`
          : `已打开 macOS「系统设置 → 隐私与安全性 → ${permissionLabel}」。请开启「${owner}」开关，切回工作台后将自动重新检查。`,
      status,
    }
  }

  async revealPermissionOwnerInFinder(expectedAppPath?: string): Promise<GuiPermissionRevealResultDto> {
    const status = await this.getStatus({ forPermissionAction: true })
    assertPermissionOwner(status, expectedAppPath)
    const owner = status.permissionOwnerLabel
    const appPath = status.permissionOwnerAppPath
    if (!appPath) {
      throw new WorkbenchError(
        'PERMISSION_APP_NOT_FOUND',
        status.activeMode === 'embedded'
          ? '当前未运行在打包后的 .app 应用包中（开发态无法定位 .app 供拖入）。'
          : '未在本机找到 CuaDriver.app，请先安装驱动后再试。',
        404,
      )
    }
    const res = await this.deps.client.revealMacAppInFinder(appPath)
    if (!res.ok) {
      throw new WorkbenchError('PERMISSION_REVEAL_FAILED', res.error ?? '无法在访达中显示应用包。', 500)
    }
    return {
      ok: true,
      appPath,
      permissionOwnerLabel: owner,
      message: `已在访达中选中「${owner}」（${appPath}），您可以直接将它拖入系统设置列表中。`,
    }
  }

  async resetPermissionOwnerTcc(input: GuiPermissionResetRequest): Promise<GuiPermissionResetResultDto> {
    const status = await this.getStatus({ forPermissionAction: true })
    assertPermissionOwner(status, input.expectedAppPath)
    const owner = status.permissionOwnerLabel
    const bundleId = status.permissionOwnerBundleId
    if (!bundleId || !status.permissionOwnerAppPath || input.bundleId !== bundleId) {
      throw new WorkbenchError('PERMISSION_OWNER_CHANGED', '授权应用已变化或无法核实，未清理任何权限。请重新检查。', 409)
    }
    // The OS may have applied the grant while the confirmation was visible.
    const { screenRecording, accessibility } = status.permissions
    if (!input.confirm || !status.canSwitchMode || !status.versionCompatible || !status.daemonRunning ||
        (input.permission !== 'accessibility' && screenRecording !== 'denied') ||
        (input.permission !== 'screen_recording' && accessibility !== 'denied')) {
      throw new WorkbenchError('PERMISSION_RESET_UNSAFE', '当前权限已生效、状态不确定或有任务进行中，未清理任何记录。请重新检查。', 409)
    }
    const res = await this.deps.client.resetMacTccForBundle(input.permission, bundleId)
    if (!res.ok) {
      throw new WorkbenchError(
        'PERMISSION_RESET_FAILED',
        `清理「${owner}」（${bundleId}）的旧授权记录失败：${res.error ?? '未知错误'}`,
        500,
      )
    }
    const refreshed = await this.getStatus({ refresh: true })
    return {
      ok: true,
      permission: input.permission,
      bundleId,
      permissionOwnerLabel: owner,
      resetServices: res.resetServices,
      message: `已清理「${owner}」（${bundleId}）的旧授权记录（${res.resetServices.join('、')}），请将应用重新拖入系统设置列表完成授权。`,
      status: refreshed,
    }
  }

  async listRunningApps(): Promise<{ available: boolean; apps: GuiRunningAppDto[]; error?: string }> {
    const status = await this.getStatus({ refresh: !this.lastProbeStatus })
    if (status.activeMode === 'unavailable' || !status.daemonRunning) {
      return {
        available: false,
        apps: [],
        error: 'cua-driver 守护进程未就绪，请手工输入应用标识（如 Bundle ID）或待驱动就绪后再读取。',
      }
    }
    return await this.deps.client.listRunningApps(status.activeMode, this.deps.getSelfIdentityContext())
  }
}
