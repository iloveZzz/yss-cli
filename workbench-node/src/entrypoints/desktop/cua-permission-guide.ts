import { existsSync } from 'node:fs'
import { basename, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  BrowserWindow,
  ipcMain,
  app,
  nativeImage,
  type NativeImage,
  screen,
  shell,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  type Rectangle,
} from 'electron'
import { z } from 'zod'
import { trackPanelMotion } from './panel-motion.js'

export type GuidePermissionStep = 'screen_recording' | 'accessibility'

export interface GuideCuaStatusSnapshot {
  activeMode: 'standalone' | 'embedded' | 'unavailable'
  versionCompatible: boolean
  daemonGeneration: number
  daemonRunning: boolean
  canSwitchMode: boolean
  issues: Array<{ code: string; severity: string; message: string }>
  permissionOwnerLabel: string
  permissionOwnerBundleId?: string
  permissionOwnerAppPath?: string
  permissions: {
    accessibility: 'granted' | 'denied' | 'unknown'
    screenRecording: 'granted' | 'denied' | 'unknown'
  }
  ready: boolean
}

const guideActions = z.discriminatedUnion('action', [
  z.object({ action: z.literal('open_settings') }).strict(),
  z.object({ action: z.literal('reveal_in_finder') }).strict(),
  z.object({
    action: z.literal('reset_tcc'),
    permission: z.enum(['screen_recording', 'accessibility']),
    bundleId: z.string().min(1).max(128),
  }).strict(),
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
  const width = Math.min(372, work.width - 32)
  const height = Math.min(410, work.height - 48)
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
  isPackaged: boolean
  fetchStatus: () => Promise<GuideCuaStatusSnapshot>
  onEmbeddedHotRestart: (generation: number, stillOpen: () => boolean) => Promise<void>
  onRevealApp: (expectedAppPath: string) => Promise<{ ok: boolean; message?: string }>
  onResetTcc: (permission: GuidePermissionStep, bundleId: string, expectedAppPath: string) => Promise<{ ok: boolean; message?: string }>
  onRelaunch: () => void
  onStatusChanged: () => void
}) {
  const htmlPath = join(opts.assets, 'cua-permission-guide.html')
  const pageUrl = pathToFileURL(htmlPath).href
  const allowedResources = new Set([
    pageUrl,
    ...['cua-permission-guide.css', 'cua-permission-guide.js'].map(name =>
      pathToFileURL(join(opts.assets, name)).href,
    ),
  ])

  let guideWin: BrowserWindow | undefined
  let readyPromise: Promise<void> | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let session = 0
  let checking = false
  let acting = false
  let activeStep: GuidePermissionStep | 'done' = 'screen_recording'
  let snapshot: GuideCuaStatusSnapshot | undefined
  let openedStep: GuidePermissionStep | undefined
  let owner: { path: string; bundleId: string; mode: string } | undefined
  let expectedAppPath: string | undefined
  let ownerIcon: NativeImage | undefined
  let probeError = ''
  let actionError = ''
  let restarting = false
  let pendingGeneration: number | undefined
  let restartFailure = ''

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

  function buildViewState() {
    const mode = snapshot?.activeMode ?? 'unavailable'
    const path = snapshot?.permissionOwnerAppPath
    const verified = !!(path && path === owner?.path && snapshot?.permissionOwnerBundleId === owner.bundleId &&
      snapshot.versionCompatible && mode !== 'unavailable' && existsSync(path))
    const appPath = verified ? path : undefined
    const pending = snapshot?.permissions.screenRecording === 'unknown' ||
      (snapshot?.permissions.screenRecording === 'granted' && snapshot.permissions.accessibility === 'unknown')
    const blocked = !verified || restarting || !!probeError || pending
    return {
      activeStep,
      mode,
      ownerLabel: verified ? snapshot?.permissionOwnerLabel : undefined,
      bundleId: verified ? snapshot?.permissionOwnerBundleId : undefined,
      appPath,
      appFileName: appPath && basename(appPath),
      icon: verified ? ownerIcon?.toDataURL() : undefined,
      canNativeDrag: !blocked && !!ownerIcon && (mode !== 'embedded' || opts.isPackaged),
      canRelaunch: !blocked && mode === 'embedded' && snapshot?.canSwitchMode && opts.isPackaged,
      canReset: !blocked && snapshot?.canSwitchMode && snapshot.daemonRunning,
      permissions: snapshot?.permissions,
      ready: snapshot?.ready ?? false,
      blocked,
      checking: checking || acting,
      restarting,
      error: probeError || actionError || (pending && '应用尚未返回权限状态，正在自动复查。') ||
        ((!verified || activeStep === 'done') &&
        snapshot?.issues.find(issue => issue.severity === 'error')?.message) || undefined,
    }
  }

  function pushState() {
    if (!guideWin || guideWin.isDestroyed()) return
    guideWin.webContents.send('yss:cua-guide-update', buildViewState())
  }

  function stopPolling() {
    session++
    clearTimeout(timer)
    checking = acting = false
    snapshot = undefined
    owner = undefined
    expectedAppPath = undefined
    ownerIcon = undefined
    openedStep = undefined
    restarting = false
    pendingGeneration = undefined
    restartFailure = ''
    probeError = actionError = ''
  }

  async function openSettingsPane(step: GuidePermissionStep) {
    const run = session
    openedStep = step
    actionError = ''
    try {
      await shell.openExternal(PRIVACY_URLS[step])
    } catch {
      if (run === session) actionError = '无法打开系统设置，请在「隐私与安全性」中手动打开对应列表。'
    }
  }

  async function pollOnce() {
    if (checking || acting || !guideWin?.isVisible()) return
    const run = session
    let ownerChanged = false
    clearTimeout(timer)
    checking = true
    pushState()
    try {
      const next = await opts.fetchStatus()
      if (run !== session) return
      const path = next.permissionOwnerAppPath
      if (path && ((expectedAppPath && path !== expectedAppPath) || (owner &&
          (path !== owner.path || next.permissionOwnerBundleId !== owner.bundleId || next.activeMode !== owner.mode)))) {
        snapshot = undefined
        ownerChanged = true
        probeError = '授权应用已切换，请关闭引导并从工作台重新打开。'
        opts.onStatusChanged()
        return
      }
      if (path && next.permissionOwnerBundleId && !owner) {
        const icon = await nativeImage.createThumbnailFromPath(path, { width: 128, height: 128 })
          .catch(() => app.getFileIcon(path, { size: 'normal' }))
          .catch(() => undefined)
        if (run !== session) return
        owner = { path, bundleId: next.permissionOwnerBundleId, mode: next.activeMode }
        ownerIcon = icon && !icon.isEmpty() ? icon : undefined
      }
      const previous = snapshot
      snapshot = next
      probeError = ''
      const sr = next.permissions.screenRecording
      const ax = next.permissions.accessibility
      const changed = previous?.permissions.screenRecording !== sr || previous?.permissions.accessibility !== ax ||
        previous?.permissionOwnerAppPath !== path || previous?.ready !== next.ready ||
        previous?.daemonGeneration !== next.daemonGeneration

      // Never advance on a failed probe or while the responsible app is restarting.
      if (!buildViewState().blocked) {
        if (pendingGeneration !== next.daemonGeneration) {
          pendingGeneration = undefined
          restartFailure = ''
        }
        if (next.activeMode === 'embedded' && (sr === 'denied' || ax === 'denied' ||
            next.issues.some(issue => issue.code === 'EMBEDDED_RESTART_REQUIRED'))) {
          pendingGeneration = next.daemonGeneration
        }
        activeStep = sr !== 'granted' ? 'screen_recording' : ax !== 'granted' ? 'accessibility' : 'done'
        if (activeStep === 'done') {
          actionError = ''
          if (next.activeMode === 'embedded' && pendingGeneration !== undefined) {
            if (!next.canSwitchMode) {
              probeError = '权限已开启，等待桌面控制任务结束后重启嵌入式服务。'
            } else if (restartFailure) {
              probeError = restartFailure
            } else {
              restarting = true
              pushState()
              try {
                await opts.onEmbeddedHotRestart(pendingGeneration, () => run === session)
                if (run !== session) return
                // Only a new generation can confirm the restart. Avoid a restart loop.
                restartFailure = '尚未检测到新的嵌入式服务，请重新检查。'
                snapshot = undefined
              } catch (error) {
                if (run !== session) return
                restartFailure = error instanceof Error ? error.message : '重启失败，请重新检查。'
                probeError = restartFailure
              }
            }
          } else if (!next.ready) {
            probeError = next.issues.find(issue => issue.severity === 'error')?.message || '权限已开启，正在等待驱动就绪。'
          }
        } else if (activeStep !== openedStep) {
          await openSettingsPane(activeStep)
        }
      }
      if (changed && run === session && !restarting) opts.onStatusChanged()
    } catch (err) {
      if (run === session) {
        probeError = err instanceof Error ? err.message : String(err)
        snapshot = undefined
      }
    } finally {
      if (run === session) {
        checking = restarting = false
        pushState()
        if (!ownerChanged && guideWin?.isVisible()) {
          timer = activeStep === 'done' && snapshot?.ready && !probeError
            ? setTimeout(hide, 2400)
            : setTimeout(() => void pollOnce(), 1500)
          timer.unref()
        }
      }
    }
  }

  function hide() {
    stopPolling()
    if (guideWin && !guideWin.isDestroyed()) guideWin.hide()
  }

  function destroy() {
    stopPolling()
    if (guideWin && !guideWin.isDestroyed()) guideWin.destroy()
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
    trackPanelMotion(created)
    readyPromise = created.loadFile(htmlPath)
    return created
  }

  ipcMain.handle('yss:cua-guide-state', event => {
    authorized(event)
    return buildViewState()
  })

  ipcMain.on('yss:cua-guide-height', (event, height: unknown) => {
    if (!guideWin || typeof height !== 'number' || !Number.isFinite(height)) return
    try { authorized(event) } catch { return }
    const bounds = guideWin.getBounds()
    const work = screen.getDisplayMatching(bounds).workArea
    const next = Math.min(work.height - 32, Math.max(160, Math.ceil(height)))
    if (bounds.height === next) return
    const y = Math.min(bounds.y, work.y + work.height - next - 16)
    guideWin.setBounds({ ...bounds, y, height: next })
  })

  ipcMain.on('yss:cua-guide-start-drag', event => {
    try { authorized(event) } catch { return }
    const state = buildViewState()
    if (!state.canNativeDrag || !state.appPath || !ownerIcon || activeStep === 'done') return
    event.sender.startDrag({ file: state.appPath, icon: ownerIcon.resize({ width: 48, height: 48 }) })
  })

  ipcMain.handle('yss:cua-guide-action', async (event, rawInput) => {
    authorized(event)
    const cmd = guideActions.parse(rawInput)
    if (cmd.action === 'dismiss') return hide()
    if (acting) return
    if (cmd.action === 'refresh') {
      if (!checking) restartFailure = ''
      return pollOnce()
    }
    const state = buildViewState()
    if (state.blocked || !state.appPath || activeStep === 'done') return
    const run = session
    actionError = ''
    if (cmd.action === 'relaunch' && state.canRelaunch) {
      hide()
      return opts.onRelaunch()
    }
    if (checking) return
    acting = true
    clearTimeout(timer)
    pushState()
    try {
      if (cmd.action === 'open_settings') {
        await openSettingsPane(activeStep)
      } else if (cmd.action === 'reveal_in_finder') {
        const res = await opts.onRevealApp(state.appPath)
        if (run === session && !res.ok) actionError = res.message ?? '无法在访达中定位应用。'
      } else if (cmd.action === 'reset_tcc' && state.canReset && cmd.bundleId === state.bundleId && cmd.permission === activeStep) {
        const res = await opts.onResetTcc(cmd.permission, cmd.bundleId, state.appPath)
        if (run !== session) return
        if (res.ok) openedStep = undefined
        else actionError = res.message ?? '清理旧授权记录失败。'
      }
    } finally {
      if (run === session) {
        acting = false
        await pollOnce()
      }
    }
  })

  async function open(initialStep: GuidePermissionStep, appPath?: string) {
    stopPolling()
    const run = session
    activeStep = initialStep
    expectedAppPath = appPath
    const created = guideWin && !guideWin.isDestroyed() ? guideWin : createWindow()
    await readyPromise
    if (created.isDestroyed() || run !== session) return
    created.setBounds(guideWindowBounds())
    pushState()
    created.show()
    created.focus()
    void pollOnce()
  }

  return {
    open,
    hide,
    destroy,
  }
}
