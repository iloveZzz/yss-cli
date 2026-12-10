import { existsSync } from 'node:fs'
import { basename, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  BrowserWindow,
  ipcMain,
  nativeImage,
  screen,
  shell,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  type Rectangle,
} from 'electron'
import { z } from 'zod'

export type GuidePermissionStep = 'screen_recording' | 'accessibility'

export interface GuideCuaStatusSnapshot {
  activeMode: 'standalone' | 'embedded' | 'unavailable'
  installed: boolean
  daemonRunning: boolean
  permissionOwnerLabel: string
  permissionOwnerBundleId?: string
  permissionOwnerAppPath?: string
  isAdhocSigned: boolean
  permissions: {
    accessibility: 'granted' | 'denied' | 'unknown'
    screenRecording: 'granted' | 'denied' | 'unknown'
  }
  ready: boolean
}

export interface CuaPermissionGuideViewState {
  visible: boolean
  activeStep: GuidePermissionStep | 'done'
  stepIndex: number
  totalSteps: number
  mode: 'standalone' | 'embedded' | 'unavailable'
  ownerLabel: string
  bundleId: string
  appPath?: string
  appFileName: string
  canNativeDrag: boolean
  dragUnavailableReason?: string
  isAdhocSigned: boolean
  screenRecordingGranted: boolean
  accessibilityGranted: boolean
  allGranted: boolean
  checking: boolean
  notice?: string
  error?: string
}

const guideActions = z.discriminatedUnion('action', [
  z.object({ action: z.literal('open_settings'), permission: z.enum(['screen_recording', 'accessibility']) }).strict(),
  z.object({ action: z.literal('select_step'), permission: z.enum(['screen_recording', 'accessibility']) }).strict(),
  z.object({ action: z.literal('reveal_in_finder') }).strict(),
  z.object({ action: z.literal('reset_tcc'), permission: z.enum(['screen_recording', 'accessibility', 'all']) }).strict(),
  z.object({ action: z.literal('relaunch') }).strict(),
  z.object({ action: z.literal('refresh') }).strict(),
  z.object({ action: z.literal('dismiss') }).strict(),
])

const PRIVACY_URLS: Record<GuidePermissionStep, string> = {
  screen_recording: 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
  accessibility: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
}

function guideWindowBounds(): Rectangle {
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
  const work = display.workArea
  const width = Math.min(392, Math.max(320, work.width - 32))
  const height = Math.min(548, Math.max(440, work.height - 48))
  // Dock neatly along the right side of the primary work area so macOS System Settings
  // (which typically opens near center/left) sits right beside it without covering the drag card.
  const marginRight = 24
  const x = Math.round(work.x + work.width - width - marginRight)
  const y = Math.round(work.y + Math.max(24, (work.height - height) / 2))
  return { x, y, width, height }
}

export function createCuaPermissionGuide(opts: {
  assets: string
  preload: string
  iconPath: string
  isPackaged: boolean
  fetchStatus: () => Promise<GuideCuaStatusSnapshot>
  onEmbeddedHotRestart: () => Promise<void>
  onRevealApp: () => Promise<{ ok: boolean; message?: string }>
  onResetTcc: (permission: 'screen_recording' | 'accessibility' | 'all') => Promise<{ ok: boolean; message?: string }>
  onRelaunch: () => void
  onStatusChanged: () => void
}) {
  const htmlPath = join(opts.assets, 'cua-permission-guide.html')
  const pageUrl = pathToFileURL(htmlPath).href
  const allowedResources = new Set([
    pageUrl,
    ...['cua-permission-guide.css', 'cua-permission-guide.js', '64x64.png'].map(name =>
      pathToFileURL(join(opts.assets, name)).href,
    ),
  ])

  let guideWin: BrowserWindow | undefined
  let readyPromise: Promise<void> | undefined
  let pollTimer: ReturnType<typeof setInterval> | undefined
  let autoCloseTimer: ReturnType<typeof setTimeout> | undefined
  let polling = false
  let activeStep: GuidePermissionStep | 'done' = 'screen_recording'
  let latestSnapshot: GuideCuaStatusSnapshot | null = null
  let noticeText = ''
  let errorText = ''
  let hotRestartedForAccessibility = false

  function authorized(event: IpcMainInvokeEvent | IpcMainEvent) {
    if (
      !guideWin ||
      guideWin.isDestroyed() ||
      event.sender !== guideWin.webContents ||
      event.senderFrame !== guideWin.webContents.mainFrame ||
      event.senderFrame.url !== pageUrl
    ) {
      throw new Error('权限引导浮窗不可用。')
    }
  }

  function buildViewState(): CuaPermissionGuideViewState {
    const snap = latestSnapshot
    const mode = snap?.activeMode ?? 'standalone'
    const ownerLabel = snap?.permissionOwnerLabel || (mode === 'embedded' ? 'YSS Workbench' : 'CuaDriver')
    const bundleId =
      snap?.permissionOwnerBundleId ||
      (mode === 'embedded' ? 'com.ysstech.yss-workbench.electron-candidate' : 'com.trycua.driver')
    const appPath = snap?.permissionOwnerAppPath
    const appExists = Boolean(appPath && appPath.endsWith('.app') && existsSync(appPath))
    const canNativeDrag = process.platform === 'darwin' && appExists && (mode !== 'embedded' || opts.isPackaged)

    let dragUnavailableReason: string | undefined
    if (!canNativeDrag) {
      if (process.platform !== 'darwin') {
        dragUnavailableReason = '拖拽系统权限仅适用于 macOS。'
      } else if (mode === 'embedded' && !opts.isPackaged) {
        dragUnavailableReason = '当前处于非打包开发态（未运行在 .app 应用包内），请打包后体验直接拖入，或改用本机独立模式。'
      } else if (mode === 'standalone' && !appExists) {
        dragUnavailableReason = '未检测到本机 /Applications/CuaDriver.app，请先安装 CuaDriver 后再授权。'
      } else {
        dragUnavailableReason = '暂无法定位应用包路径，请点击「在访达中显示」手动拖入。'
      }
    }

    const screenRecordingGranted = snap?.permissions.screenRecording === 'granted'
    const accessibilityGranted = snap?.permissions.accessibility === 'granted'
    const allGranted = screenRecordingGranted && accessibilityGranted
    const totalSteps = 2
    const stepIndex =
      activeStep === 'done'
        ? 2
        : activeStep === 'screen_recording'
          ? 1
          : 2

    return {
      visible: Boolean(guideWin && !guideWin.isDestroyed() && guideWin.isVisible()),
      activeStep,
      stepIndex,
      totalSteps,
      mode,
      ownerLabel,
      bundleId,
      appPath: appExists ? appPath : undefined,
      appFileName: appExists && appPath ? basename(appPath) : mode === 'embedded' ? 'yss-workbench.app' : 'CuaDriver.app',
      canNativeDrag,
      dragUnavailableReason,
      isAdhocSigned: snap?.isAdhocSigned ?? true,
      screenRecordingGranted,
      accessibilityGranted,
      allGranted,
      checking: polling,
      notice: noticeText || undefined,
      error: errorText || undefined,
    }
  }

  function pushState() {
    if (!guideWin || guideWin.isDestroyed()) return
    guideWin.webContents.send('yss:cua-guide-update', buildViewState())
  }

  function stopPolling() {
    if (pollTimer) {
      clearInterval(pollTimer)
      pollTimer = undefined
    }
    if (autoCloseTimer) {
      clearTimeout(autoCloseTimer)
      autoCloseTimer = undefined
    }
  }

  async function openSettingsPane(step: GuidePermissionStep) {
    if (process.platform !== 'darwin') return
    await shell.openExternal(PRIVACY_URLS[step]).catch(() => {})
  }

  async function pollOnce(optsPoll: { autoAdvance?: boolean } = {}) {
    if (polling) return
    polling = true
    pushState()
    try {
      const prevAx = latestSnapshot?.permissions.accessibility === 'granted'
      const prevSr = latestSnapshot?.permissions.screenRecording === 'granted'
      const snap = await opts.fetchStatus()
      latestSnapshot = snap
      errorText = ''

      const nowAx = snap.permissions.accessibility === 'granted'
      const nowSr = snap.permissions.screenRecording === 'granted'

      if (nowAx !== prevAx || nowSr !== prevSr) {
        opts.onStatusChanged()
      }

      // In embedded mode, when Accessibility flips to granted, hot-restart embedded cua-driver once so it inherits cleanly.
      if (snap.activeMode === 'embedded' && nowAx && !prevAx && !hotRestartedForAccessibility) {
        hotRestartedForAccessibility = true
        await opts.onEmbeddedHotRestart().catch(() => {})
      }

      if (nowAx && nowSr) {
        if (activeStep !== 'done') {
          activeStep = 'done'
          noticeText = `「屏幕录制」与「辅助功能」均已授予给 ${snap.permissionOwnerLabel}！`
          opts.onStatusChanged()
          stopPolling()
          autoCloseTimer = setTimeout(() => {
            hide()
          }, 2600)
          autoCloseTimer.unref()
        }
      } else if (optsPoll.autoAdvance) {
        if (activeStep === 'screen_recording' && nowSr && !nowAx) {
          activeStep = 'accessibility'
          noticeText = '「屏幕录制」已生效，已自动切换至第 2 步「辅助功能」并打开系统设置。'
          void openSettingsPane('accessibility')
        } else if (activeStep === 'accessibility' && nowAx && !nowSr) {
          activeStep = 'screen_recording'
          noticeText = '「辅助功能」已生效，已自动切换至「屏幕录制」并打开系统设置。'
          void openSettingsPane('screen_recording')
        }
      }
    } catch (err) {
      errorText = err instanceof Error ? err.message : String(err)
    } finally {
      polling = false
      pushState()
    }
  }

  function startPolling() {
    stopPolling()
    pollTimer = setInterval(() => {
      if (!guideWin || guideWin.isDestroyed() || !guideWin.isVisible()) {
        stopPolling()
        return
      }
      void pollOnce({ autoAdvance: true })
    }, 1500)
    pollTimer.unref()
  }

  function hide() {
    stopPolling()
    if (guideWin && !guideWin.isDestroyed()) {
      guideWin.hide()
    }
  }

  function destroy() {
    stopPolling()
    if (guideWin && !guideWin.isDestroyed()) {
      guideWin.destroy()
      guideWin = undefined
      readyPromise = undefined
    }
  }

  function createWindow(): BrowserWindow {
    const created = new BrowserWindow({
      title: '系统权限授权引导',
      ...guideWindowBounds(),
      frame: false,
      resizable: false,
      maximizable: false,
      minimizable: false,
      fullscreenable: false,
      alwaysOnTop: true,
      hasShadow: true,
      show: false,
      backgroundColor: '#ffffff',
      vibrancy: process.platform === 'darwin' ? 'under-window' : undefined,
      webPreferences: {
        preload: opts.preload,
        partition: 'yss-cua-guide',
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
    })
    if (process.platform === 'darwin') {
      created.setAlwaysOnTop(true, 'floating')
      created.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
    }
    created.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    created.webContents.on('will-navigate', event => event.preventDefault())
    created.webContents.on('will-attach-webview', event => event.preventDefault())
    created.webContents.session.setPermissionRequestHandler((_contents, _permission, respond) => respond(false))
    created.webContents.session.setPermissionCheckHandler(() => false)
    created.webContents.session.webRequest.onBeforeRequest((request, respond) => {
      respond({ cancel: !allowedResources.has(request.url) })
    })
    created.on('closed', () => {
      if (guideWin === created) {
        stopPolling()
        guideWin = undefined
        readyPromise = undefined
      }
    })
    guideWin = created
    readyPromise = created.loadFile(htmlPath)
    return created
  }

  ipcMain.handle('yss:cua-guide-state', event => {
    authorized(event)
    return buildViewState()
  })

  ipcMain.on('yss:cua-guide-start-drag', event => {
    try {
      authorized(event)
    } catch {
      return
    }
    const state = buildViewState()
    if (!state.canNativeDrag || !state.appPath) return
    let dragIcon = nativeImage.createFromPath(join(opts.assets, '64x64.png'))
    if (dragIcon.isEmpty()) dragIcon = nativeImage.createFromPath(opts.iconPath)
    if (!dragIcon.isEmpty()) dragIcon = dragIcon.resize({ width: 48, height: 48 })
    event.sender.startDrag({
      file: state.appPath,
      icon: dragIcon,
    })
  })

  ipcMain.handle('yss:cua-guide-action', async (event, rawInput) => {
    authorized(event)
    const cmd = guideActions.parse(rawInput)
    errorText = ''
    if (cmd.action === 'dismiss') {
      hide()
      return { ok: true }
    }
    if (cmd.action === 'open_settings') {
      await openSettingsPane(cmd.permission)
      noticeText = `已为您切至 macOS「${cmd.permission === 'screen_recording' ? '屏幕录制' : '辅助功能'}」设置页，请将下方应用拖入列表。`
      pushState()
      return { ok: true }
    }
    if (cmd.action === 'select_step') {
      activeStep = cmd.permission
      noticeText = ''
      await openSettingsPane(cmd.permission)
      pushState()
      return { ok: true }
    }
    if (cmd.action === 'reveal_in_finder') {
      const res = await opts.onRevealApp()
      if (res.ok) noticeText = res.message ?? '已在访达中选中应用包，可直接拖入系统设置。'
      else errorText = res.message ?? '无法在访达中定位应用包。'
      pushState()
      return res
    }
    if (cmd.action === 'reset_tcc') {
      const res = await opts.onResetTcc(cmd.permission)
      if (res.ok) {
        noticeText = res.message ?? '已清理本应用旧授权记录，请重新将应用拖入系统设置列表。'
        const targetStep: GuidePermissionStep =
          cmd.permission === 'accessibility' ? 'accessibility' : 'screen_recording'
        activeStep = targetStep
        await openSettingsPane(targetStep)
        await pollOnce({ autoAdvance: false })
      } else {
        errorText = res.message ?? '清理旧授权记录失败。'
        pushState()
      }
      return res
    }
    if (cmd.action === 'relaunch') {
      hide()
      opts.onRelaunch()
      return { ok: true }
    }
    if (cmd.action === 'refresh') {
      await pollOnce({ autoAdvance: true })
      return { ok: true, state: buildViewState() }
    }
    return { ok: false }
  })

  async function open(initialStep: GuidePermissionStep) {
    activeStep = initialStep
    noticeText = ''
    errorText = ''
    hotRestartedForAccessibility = false

    const created = guideWin && !guideWin.isDestroyed() ? guideWin : createWindow()
    await readyPromise
    if (created.isDestroyed()) return

    created.setBounds(guideWindowBounds())
    created.show()
    created.focus()

    await openSettingsPane(initialStep)
    await pollOnce({ autoAdvance: false })
    if (!buildViewState().allGranted) {
      startPolling()
    }
  }

  return {
    open,
    hide,
    destroy,
  }
}
