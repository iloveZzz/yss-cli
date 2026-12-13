import { spawn, type ChildProcess } from 'node:child_process'
import { statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { app, BrowserWindow, desktopCapturer, dialog, Menu, nativeImage, screen, shell, systemPreferences, Tray, type MenuItemConstructorOptions } from 'electron'
import { z } from 'zod'
import { browserLink, call, connect } from './client.js'
import { localPath, rememberedSelection, type Selection } from './entrypoints/desktop/desktop-selection.js'
import { applyDevUiOrigin, createDevMenu, isDevToolsEnabled, resolveDevUiOrigin, shouldInheritDevStdio } from './entrypoints/desktop/dev-mode.js'
import { CuaEmbeddedHost, inspectMacDesktopSigning, readSavedCuaPreferredMode } from './entrypoints/desktop/cua-embedded-host.js'
import { createCuaPermissionGuide, type GuideCuaStatusSnapshot, type GuidePermissionStep } from './entrypoints/desktop/cua-permission-guide.js'
import { createMenuBarPanel, type MenuBarAction } from './entrypoints/desktop/menu-bar.js'
import { confirmExplicitDesktopQuit, handleMainWindowCloseToTray } from './entrypoints/desktop/tray-keepalive.js'
import { detectInstalledProjectApps, openDirectoryInApp, registerProjectDirectoryPicker } from './entrypoints/desktop/project-open.js'
import { createDesktopEmbeddedBrowserHost, parseSessionPort, registerEmbeddedBrowserWindowIpc } from './entrypoints/desktop/embedded-browser/desktop-ipc.js'
import { missing, publishPrivateFile, readLocal } from './kernel/app-paths.js'
import { type SessionInfo, WorkbenchError } from './protocol.js'
import { menuBarOverviewResponse, type MenuBarScope } from './protocol/menu-bar.js'

function argument(name: string): string | undefined {
  const position = process.argv.indexOf(name)
  return position < 0 ? undefined : process.argv[position + 1]
}

function platformCheck() {
  if (process.platform !== 'darwin') return
  const [major, minor] = process.getSystemVersion().split('.').map(Number)
  if (major < 13 || (major === 13 && minor < 5)) {
    throw new WorkbenchError('UNSUPPORTED_PLATFORM', '新版工作台需要 macOS 13.5 或以上。请用可兼容的旧版保留数据及迁移备份。')
  }
}

function resources() {
  const application = app.getAppPath()
  const node = process.platform === 'win32' ? 'node.exe' : 'node'
  if (app.isPackaged) {
    return {
      assets: join(process.resourcesPath, 'workbench-ui'),
      runtime: join(process.resourcesPath, 'node-runtime', node),
      icon: join(process.resourcesPath, 'workbench-icon.png'),
      menuBar: join(process.resourcesPath, 'workbench-menu-bar'),
      cuaGuide: join(process.resourcesPath, 'workbench-cua-guide'),
    }
  }
  const desktopAssets = join(application, 'src', 'entrypoints', 'desktop', 'assets')
  return {
    assets: join(dirname(application), 'ui', 'dist'),
    runtime: localPath(process.env.YSS_ELECTRON_NODE ?? process.env.npm_node_execpath ?? ''),
    icon: join(desktopAssets, '32x32.png'),
    menuBar: desktopAssets,
    cuaGuide: desktopAssets,
  }
}

type Connection = { session: SessionInfo, child?: ChildProcess }
let embeddedCuaHost: CuaEmbeddedHost | null = null
const embeddedBrowserHost = createDesktopEmbeddedBrowserHost(() => window)

function resolveBundledCuaBinary(): string | undefined {
  const binName = process.platform === 'win32' ? 'cua-driver.exe' : 'cua-driver'
  if (app.isPackaged) {
    return join(process.resourcesPath, 'cua-driver', binName)
  }
  return process.env.YSS_CUA_EMBEDDED_BINARY?.trim() || undefined
}

async function launch({ directory, initialize, databaseId }: Selection): Promise<Connection> {
  if (!initialize) {
    try {
      if (!statSync(directory).isDirectory()) throw new WorkbenchError('UNSAFE_PATH', '所选工作台位置不是目录。')
    } catch (error) {
      if (!missing(error)) throw error
      throw new WorkbenchError('RECOVERY_REQUIRED', '找不到所选数据目录。请恢复原目录或在菜单中重新选择。')
    }
  }
  const dataDir = directory
  function check(session: SessionInfo) {
    if (databaseId && session.databaseId !== databaseId) {
      throw new WorkbenchError('RECOVERY_REQUIRED', '所选位置已不是原工作台。请恢复原数据目录后重试。')
    }
    return session
  }
  const current = await connect(dataDir)
  if (current) return { session: check(current) }
  const { runtime, assets } = resources()
  if (!embeddedCuaHost) {
    const signing = inspectMacDesktopSigning(process.execPath, app.isPackaged, process.env)
    embeddedCuaHost = new CuaEmbeddedHost({
      binaryPath: resolveBundledCuaBinary(),
      expectedBundleId: signing.bundleId,
      isAdhocSigned: signing.isAdhocSigned,
    })
  }
  if (embeddedCuaHost.available) {
    const effectiveMode = readSavedCuaPreferredMode(dataDir) ?? embeddedCuaHost.defaultMode
    if (effectiveMode === 'embedded') {
      embeddedCuaHost.ensureStarted(dataDir)
    }
  }
  const environment = {
    ...process.env,
    ...embeddedCuaHost.buildWorkbenchEnv(),
  }
  delete environment.NODE_OPTIONS
  delete environment.NODE_PATH
  delete environment.ELECTRON_RUN_AS_NODE
  const args = [
    join(app.getAppPath(), 'dist', 'cli.js'), 'serve', '--data-dir', dataDir, '--assets', assets, '--source-kind', 'desktop', '--parent-stream',
  ]
  if (initialize) args.push('--initialize')
  if (databaseId) args.push('--expect-database', databaseId)
  const child = spawn(runtime, args, { stdio: ['pipe', 'pipe', shouldInheritDevStdio(app.isPackaged) ? 'inherit' : 'ignore'], windowsHide: true, env: environment })
  let failure: Error | undefined
  let output = ''
  let pendingLine = ''
  let closed = false
  let readySignalResolve: (() => void) | undefined
  let readyEventSeen = false
  let exitSignalResolve: (() => void) | undefined
  const readySignal = new Promise<void>(resolve => { readySignalResolve = resolve })
  const exitSignal = new Promise<void>(resolve => { exitSignalResolve = resolve })

  child.on('error', error => {
    failure = error
    exitSignalResolve?.()
  })
  child.stdin?.on('error', () => {})
  child.once('close', () => {
    closed = true
    exitSignalResolve?.()
  })
  child.stdout?.setEncoding('utf8').on('data', part => {
    if (output.length < 8192) output += part
    pendingLine += part
    const lines = pendingLine.split('\n')
    pendingLine = lines.pop() ?? ''
    for (const rawLine of lines) {
      const trimmed = rawLine.trim()
      if (!trimmed.startsWith('{')) continue
      try {
        const envelope = JSON.parse(trimmed) as { command?: unknown, status?: unknown }
        if (envelope.command === 'workbench.serve' && envelope.status === 'ok') {
          readyEventSeen = true
          readySignalResolve?.()
        }
      } catch {
        // Ignore non-JSON or noisy stdout lines without breaking launch readiness (FR-09).
      }
    }
  })

  const parseChildFailure = (): { locked: boolean, message?: string } => {
    const lines = output.trim().split('\n').reverse()
    for (const line of lines) {
      const trimmed = line.trim()
      if (!trimmed.startsWith('{')) continue
      try {
        const parsed = JSON.parse(trimmed) as { error?: { code?: unknown, message?: unknown } }
        if (parsed.error?.code === 'LOCKED') return { locked: true }
        if (typeof parsed.error?.message === 'string') return { locked: false, message: parsed.error.message }
      } catch {
        // Keep scanning for a structured error envelope.
      }
    }
    return { locked: false }
  }

  try {
    // Event-driven readiness wait (FR-09): immediately verify via HMAC challenge once
    // `workbench.serve` emits its ready envelope, instead of fixed-interval blind polling.
    const deadline = performance.now() + 7_500
    await Promise.race([readySignal, exitSignal, wait(7_500)])
    while (performance.now() < deadline) {
      if (failure) throw failure
      const found = await connect(dataDir)
      const session = found && check(found)
      if (session) {
        if (child.pid === session.pid) return { session, child }
        child.stdin?.end()
        return { session }
      }
      if (closed) {
        const parsed = parseChildFailure()
        // Concurrent launcher holds the OS lock and may still be publishing its session file.
        if (!parsed.locked) {
          throw new Error(parsed.message ?? '随包服务已退出，请核对安装和数据目录。')
        }
      } else if (!readyEventSeen) {
        await Promise.race([readySignal, exitSignal, wait(150)])
        continue
      }
      await wait(75)
    }
    throw new Error('未能核对随包服务是否就绪。')
  } catch (error) {
    child.stdin?.end()
    if (!closed) child.kill()
    throw error
  }
}

function settingsFile() {
  return join(app.getPath('userData'), 'workbench.json')
}

function initialDirectory(): Selection {
  const requested = argument('--data-dir')
  if (requested === undefined && process.argv.includes('--data-dir')) {
    throw new WorkbenchError('INVALID_INPUT', '请选择本机绝对数据目录。')
  }
  if (requested !== undefined) {
    return { directory: localPath(requested), initialize: process.argv.includes('--initialize-data-dir') }
  }
  return rememberedSelection(settingsFile())
}

let current: Connection | undefined
let window: BrowserWindow | undefined
let tray: Tray | undefined
let menuBar: ReturnType<typeof createMenuBarPanel> | undefined
let cuaGuide: ReturnType<typeof createCuaPermissionGuide> | undefined
let pendingRelaunchRoute: string | undefined = argument('--open-route') === '/settings?section=cua' ? '/settings?section=cua' : undefined
let connecting = false
let quitting = false
let quitPrompt = false
let hiddenAtLogin = process.argv.includes('--hidden-at-login')

const boundsSchema = z.object({
  x: z.int(), y: z.int(), width: z.int().min(600), height: z.int().min(400), maximized: z.boolean(),
}).strict()

function windowFile() {
  return join(app.getPath('userData'), 'workbench-window.json')
}

function rememberedBounds() {
  try {
    const bounds = boundsSchema.parse(JSON.parse(readLocal(windowFile(), 4096).toString('utf8')))
    const display = screen.getDisplayMatching(bounds).workArea
    const width = Math.min(bounds.width, display.width)
    const height = Math.min(bounds.height, display.height)
    return {
      x: Math.max(display.x, Math.min(bounds.x, display.x + display.width - width)),
      y: Math.max(display.y, Math.min(bounds.y, display.y + display.height - height)),
      width, height, maximized: bounds.maximized,
    }
  } catch {
    return { width: 1200, height: 800, maximized: false }
  }
}

async function showWindow(session: SessionInfo, route?: string) {
  const uiOrigin = resolveDevUiOrigin(app.isPackaged)
  const expectedOrigin = uiOrigin ?? session.origin
  if (route && window && !window.isDestroyed()) {
    const existing = window
    const loaded = new URL(existing.webContents.getURL() || 'about:blank')
    if (loaded.origin === expectedOrigin && loaded.hash.startsWith('#/')) {
      existing.webContents.send('yss:desktop-spec-navigation', route)
      existing.show()
      existing.focus()
      return
    }
  }
  const link = applyDevUiOrigin(await browserLink(session, route), uiOrigin)
  if (current?.session.instanceId !== session.instanceId || quitting) {
    throw new WorkbenchError('RECOVERY_REQUIRED', '工作台连接已变化，请刷新概览。', 409)
  }
  if (window && !window.isDestroyed()) {
    await window.loadURL(link)
    window.show()
    window.focus()
    return
  }
  const { maximized, ...bounds } = rememberedBounds()
  const isMac = process.platform === 'darwin'
  const isWin = process.platform === 'win32'
  const created = new BrowserWindow({
    ...bounds,
    minWidth: 600,
    minHeight: 400,
    show: false,
    backgroundColor: '#f5f5f6',
    ...(isMac ? {
      titleBarStyle: 'hiddenInset' as const,
      trafficLightPosition: { x: 14, y: 13 },
    } : isWin ? {
      titleBarStyle: 'hidden' as const,
      titleBarOverlay: {
        color: '#eef0f4',
        symbolColor: '#25272b',
        height: 40,
      },
    } : {}),
    webPreferences: {
      sandbox: true, contextIsolation: true, nodeIntegration: false,
      preload: join(app.getAppPath(), 'dist', 'workbench-navigation-preload.cjs'),
    },
  })
  window = created
  const ownOrigin = () => uiOrigin ?? current?.session.origin ?? session.origin
  const readWindowState = () => ({
    platform: process.platform,
    focused: created.isFocused(),
    fullScreen: created.isFullScreen(),
    maximized: created.isMaximized(),
    alwaysOnTop: created.isAlwaysOnTop(),
  })
  const emitWindowState = () => {
    if (created.isDestroyed()) return
    created.webContents.send('yss:desktop-window-state', readWindowState())
  }
  created.on('focus', emitWindowState)
  created.on('blur', emitWindowState)
  created.on('enter-full-screen', emitWindowState)
  created.on('leave-full-screen', emitWindowState)
  created.on('maximize', emitWindowState)
  created.on('unmaximize', emitWindowState)
  created.on('always-on-top-changed', emitWindowState)
  const isAuthorizedFrame = (frame: Electron.WebFrameMain | null) =>
    Boolean(frame && frame === created.webContents.mainFrame && URL.parse(frame.url)?.origin === ownOrigin())
  created.webContents.ipc.handle('yss:desktop-window-get-state', (event) => {
    if (!isAuthorizedFrame(event.senderFrame)) return null
    return readWindowState()
  })
  created.webContents.ipc.handle('yss:desktop-window-set-always-on-top', (event, value: unknown) => {
    if (!isAuthorizedFrame(event.senderFrame)) return null
    const next = Boolean(value)
    created.setAlwaysOnTop(next, isMac ? 'floating' : 'normal')
    const state = readWindowState()
    emitWindowState()
    return state
  })
  created.webContents.ipc.handle('yss:desktop-window-titlebar-dblclick', (event) => {
    if (!isAuthorizedFrame(event.senderFrame)) return { ok: false }
    if (isMac) {
      const action = systemPreferences.getUserDefault('AppleActionOnDoubleClick', 'string')
      if (action === 'Minimize') {
        created.minimize()
        return { ok: true }
      }
      if (action === 'None') return { ok: true }
    }
    if (created.isMaximized()) created.unmaximize()
    else created.maximize()
    return { ok: true }
  })
  registerProjectDirectoryPicker(created, isAuthorizedFrame)
  created.webContents.ipc.handle('yss:desktop-project-apps', (event) => {
    if (!isAuthorizedFrame(event.senderFrame)) return []
    return detectInstalledProjectApps()
  })
  created.webContents.ipc.handle('yss:desktop-open-project-directory', async (event, payload: unknown) => {
    if (!isAuthorizedFrame(event.senderFrame)) {
      return { ok: false, error: '非法来源请求。' }
    }
    const input = payload && typeof payload === 'object' ? payload as { appId?: unknown; directory?: unknown } : {}
    return openDirectoryInApp(input.appId, input.directory)
  })
  created.webContents.ipc.on('yss:desktop-open-external-link', (event, target: unknown) => {
    const frame = event.senderFrame
    if (!frame || frame !== created.webContents.mainFrame || URL.parse(frame.url)?.origin !== ownOrigin()) return
    const url = typeof target === 'string' && URL.parse(target)
    if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
        url.origin === ownOrigin()) return
    void shell.openExternal(url.href).catch(() => {
      dialog.showErrorBox('无法打开外部浏览器', '请核对系统默认浏览器设置后重试。')
    })
  })
  created.webContents.ipc.handle('yss:desktop-request-mac-permission', async (event, permission: unknown) => {
    const frame = event.senderFrame
    if (!frame || frame !== created.webContents.mainFrame || URL.parse(frame.url)?.origin !== ownOrigin()) {
      return { ok: false, error: '非法来源请求。' }
    }
    if (process.platform !== 'darwin') {
      return { ok: false, error: '仅 macOS 支持系统权限引导。' }
    }
    if (permission !== 'accessibility' && permission !== 'screen_recording') {
      return { ok: false, error: '无效的权限项。' }
    }
    const systemSettingsUrl =
      permission === 'accessibility'
        ? 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility'
        : 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture'
    try {
      let accessibilityTrusted: boolean | undefined
      if (permission === 'accessibility') {
        accessibilityTrusted = systemPreferences.isTrustedAccessibilityClient(true)
      } else {
        // Trigger a lightweight screen capture probe so macOS registers this Electron app in Screen Recording TCC list.
        await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1, height: 1 } }).catch(() => {})
      }
      await shell.openExternal(systemSettingsUrl)
      return { ok: true, systemSettingsUrl, accessibilityTrusted }
    } catch (err) {
      return { ok: false, systemSettingsUrl, error: err instanceof Error ? err.message : String(err) }
    }
  })
  created.webContents.ipc.handle('yss:desktop-cua-embedded-control', async (event, action: unknown) => {
    const frame = event.senderFrame
    if (!frame || frame !== created.webContents.mainFrame || URL.parse(frame.url)?.origin !== ownOrigin()) {
      return { ok: false, error: '非法来源请求。' }
    }
    const activeDataDir = current?.session.dataDir
    if (!embeddedCuaHost || !embeddedCuaHost.available || !activeDataDir) {
      return { ok: false, error: '当前桌面端未包含随包嵌入式 cua-driver。' }
    }
    if (action === 'ensure_started') {
      return { ok: true, state: embeddedCuaHost.ensureStarted(activeDataDir) }
    }
    if (action === 'restart') {
      return { ok: true, state: embeddedCuaHost.restart(activeDataDir) }
    }
    if (action === 'stop') {
      embeddedCuaHost.stop()
      return { ok: true, state: embeddedCuaHost.getState() }
    }
    return { ok: false, error: '未知的嵌入式驱动控制动作。' }
  })
  created.webContents.ipc.handle('yss:desktop-open-cua-permission-guide', async (event, permission: unknown) => {
    const frame = event.senderFrame
    if (!frame || frame !== created.webContents.mainFrame || URL.parse(frame.url)?.origin !== ownOrigin()) {
      return { ok: false, error: '非法来源请求。' }
    }
    if (process.platform !== 'darwin') {
      return { ok: false, error: '拖拽授权引导仅适用于 macOS。' }
    }
    const step: GuidePermissionStep = permission === 'accessibility' ? 'accessibility' : 'screen_recording'
    if (!cuaGuide) {
      return { ok: false, error: '权限引导窗口尚未就绪。' }
    }
    await cuaGuide.open(step)
    return { ok: true }
  })
  registerEmbeddedBrowserWindowIpc(created, embeddedBrowserHost.manager, isAuthorizedFrame)
  embeddedBrowserHost.manager.attachHostWindow(created, parseSessionPort(session))
  void embeddedBrowserHost.rpc.bindSession(session)
  created.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  created.webContents.on('will-navigate', (event, target) => {
    if (new URL(target).origin !== ownOrigin()) event.preventDefault()
  })
  created.webContents.on('will-redirect', (event) => {
    if (event.isMainFrame && new URL(event.url).origin !== ownOrigin()) event.preventDefault()
  })
  created.webContents.session.setPermissionRequestHandler((_contents, _permission, respond) => respond(false))
  created.webContents.session.setPermissionCheckHandler(() => false)
  created.on('close', (event) => {
    handleMainWindowCloseToTray({ event, window: created, quitting, windowFilePath: windowFile() })
  })
  created.on('closed', () => {
    if (window === created) {
      window = undefined
      embeddedBrowserHost.manager.attachHostWindow(null, parseSessionPort(current?.session))
      void embeddedBrowserHost.rpc.unbindCurrentSession()
    }
  })
  await created.loadURL(link)
  if (pendingRelaunchRoute) {
    const targetRoute = pendingRelaunchRoute
    pendingRelaunchRoute = undefined
    created.webContents.send('yss:desktop-spec-navigation', targetRoute)
  }
  if (maximized) created.maximize()
  created.show()
  if (isDevToolsEnabled(app.isPackaged)) created.webContents.openDevTools({ mode: 'detach' })
}

async function switchDirectory(selection: Selection) {
  if (connecting || quitting) return
  connecting = true
  let next: Connection | undefined
  const before = current
  try {
    next = await launch(selection)
    if (quitting) {
      next.child?.stdin?.end()
      return
    }
    if (before?.session.instanceId === next.session.instanceId && before.child) next.child = before.child
    if (before && before.session.instanceId !== next.session.instanceId) {
      await embeddedBrowserHost.rpc.unbindCurrentSession()
      embeddedBrowserHost.manager.resetForInstanceSwitch(parseSessionPort(next.session))
    }
    current = next
    void embeddedBrowserHost.rpc.bindSession(next.session)
    if (!hiddenAtLogin) {
      if (before?.session.instanceId === next.session.instanceId && window && !window.isDestroyed()) {
        window.show()
        window.focus()
      } else {
        await showWindow(next.session)
      }
    }
    publishPrivateFile(settingsFile(), JSON.stringify({ dataDir: next.session.dataDir, databaseId: next.session.databaseId }))
    if (next.session.instanceId !== before?.session.instanceId) before?.child?.stdin?.end()
  } catch (error) {
    if (next?.session.instanceId !== before?.session.instanceId) next?.child?.stdin?.end()
    current = before
    if (before) {
      embeddedBrowserHost.manager.attachHostWindow(window && !window.isDestroyed() ? window : null, parseSessionPort(before.session))
      void embeddedBrowserHost.rpc.bindSession(before.session)
      if (window && !window.isDestroyed()) await showWindow(before.session).catch(() => {})
    }
    dialog.showErrorBox('无法打开 YSS 工作台', error instanceof Error ? error.message : '请核对安装和数据目录。')
  } finally {
    connecting = false
  }
}

async function choose() {
  const result = await dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] })
  if (!result.canceled && result.filePaths.length === 1) {
    hiddenAtLogin = false
    await switchDirectory({ directory: localPath(result.filePaths[0]) })
  }
}

function openCurrent() {
  hiddenAtLogin = false
  if (current) void switchDirectory({ directory: current.session.dataDir, databaseId: current.session.databaseId })
  else void choose()
}

async function reconnectSelected(selected: Connection): Promise<SessionInfo> {
  const session = await connect(selected.session.dataDir)
  if (selected !== current || session?.databaseId !== selected.session.databaseId ||
      session.instanceId !== selected.session.instanceId) {
    throw new WorkbenchError('NOT_READY', '请从菜单重新打开工作台并核对连接。', 409)
  }
  return session
}

async function diagnose(settings = false) {
  const selected = current
  let detail = '请从菜单选择工作台数据目录。'
  if (selected) {
    try {
      const session = await reconnectSelected(selected)
      const source = session.pid === selected.child?.pid ? '桌面随包服务' : '其他入口启动的本机服务'
      detail = [`数据目录  ${session.dataDir}`, `工作台版本  ${session.version}`,
        `服务来源  ${source}`, `实例  ${session.instanceId}`].join('\n')
    } catch {
      detail = `无法核对当前服务。\n${selected.session.dataDir}`
    }
  }
  const title = settings ? '桌面设置' : '工作台连接'
  const choice = await dialog.showMessageBox({ title, message: title, detail,
    buttons: settings ? ['关闭', '选择数据目录…'] : ['关闭'], cancelId: 0 })
  if (settings && choice.response === 1) await choose()
}

async function openBrowser() {
  const selected = current
  if (!selected) throw new WorkbenchError('NOT_READY', '请先连接工作台。')
  const link = applyDevUiOrigin(await browserLink(await reconnectSelected(selected)), resolveDevUiOrigin(app.isPackaged))
  if (selected === current) await shell.openExternal(link)
}

async function requestQuit() {
  if (quitPrompt || quitting) return
  quitPrompt = true
  const selected = current
  try {
    const confirmed = await confirmExplicitDesktopQuit({
      hasActiveEmbeddedRounds: embeddedBrowserHost.manager.hasActiveControlledRounds(),
      ownsBackendChild: Boolean(selected?.child),
    })
    if (confirmed) {
      if (current !== selected || connecting) {
        dialog.showErrorBox('工作台连接已变化', '请核对当前连接后重试。')
      } else {
        app.quit()
      }
    }
  } finally {
    quitPrompt = false
  }
}

async function menuBarSnapshot(fresh: boolean) {
  const selected = current
  if (!selected || connecting || quitting) {
    return { connection: 'disconnected', message: connecting ? '正在核对工作台连接。' : '可在桌面设置中选择工作台数据目录。' }
  }
  try {
    const session = await reconnectSelected(selected)
    const payload = await call(session, '/api/desktop/overview' + (fresh ? '?fresh=1' : ''), undefined, 2500)
    if (current !== selected || connecting || quitting) throw new Error()
    const { specs, projects, mergeRequests, runtimeHealth } = menuBarOverviewResponse.parse(payload)
    const buckets = Object.fromEntries(Object.entries(specs.buckets).map(([scope, { count }]) => [scope, { count }]))
    const healthMessage = runtimeHealth?.status === 'stalled'
      ? (runtimeHealth.message ?? '本机服务异步 I/O 停滞，请核对在途作业后手动重启。')
      : runtimeHealth?.status === 'unverifiable'
        ? (runtimeHealth.message ?? '本机服务异步 I/O 状态暂无法核验。')
        : undefined
    return {
      specs: { verification: specs.verification, buckets },
      projects,
      mergeRequests,
      serviceVersion: session.version,
      connection: selected.child?.pid === session.pid ? 'owned' : 'external',
      ...(runtimeHealth ? { runtimeHealth } : {}),
      ...(healthMessage ? { message: healthMessage } : {}),
    }
  } catch (error) {
    if (error instanceof WorkbenchError && error.status === 501 && current === selected && !connecting) {
      return { connection: selected.child?.pid === selected.session.pid ? 'owned' : 'external',
        serviceVersion: selected.session.version, message: '当前服务版本暂无菜单栏概览。' }
    }
    return { connection: 'disconnected', message: '暂时无法核对服务，请刷新或打开桌面设置。' }
  }
}

function specDestination(scope: MenuBarScope, bucket: { count: number, specId?: string }) {
  if (bucket.count === 0) throw new Error('这个范围目前没有 Spec，请刷新概览。')
  if (bucket.count === 1 && bucket.specId) {
    const path = '/specs/' + bucket.specId
    if (scope === 'pendingConfirmation') return path + '?tab=content&category=ready'
    if (scope === 'pendingVerification') return path + '?tab=lifecycle'
    if (scope === 'pendingHandling') return path
    return path + '?tab=lifecycle&stage=' + scope
  }
  const path = '/specs?scope=all&'
  if (scope === 'pendingConfirmation') return path + 'reminder=ready&showClosed=true'
  if (scope === 'pendingVerification') return path + 'attention=unverified&attention=needsReview&attention=awaitingConfirmation&showClosed=true'
  if (scope === 'pendingHandling') return path + 'status=todo'
  return path + 'stage=' + scope
}

async function menuBarAction(input: MenuBarAction) {
  if (input.action === 'specOverview') {
    const selected = current
    if (!selected || connecting || quitting) throw new Error('请先核对工作台连接。')
    const session = await reconnectSelected(selected)
    const result = menuBarOverviewResponse.parse(await call(session, '/api/desktop/overview?fresh=1', undefined, 2500))
    if (current !== selected || connecting || quitting) throw new Error('工作台连接已变化，请刷新概览。')
    await showWindow(session, specDestination(input.scope, result.specs.buckets[input.scope]))
    menuBar?.hide()
    hiddenAtLogin = false
    return
  }
  menuBar?.hide()
  if (input.action === 'workbench') openCurrent()
  if (input.action === 'settings') await diagnose(true)
  if (input.action === 'exit') await requestQuit()
}

function nativeControls() {
  const { menuBar: panelAssets, cuaGuide: cuaGuideAssets, icon: appIcon } = resources()
  menuBar = createMenuBarPanel(panelAssets, join(app.getAppPath(), 'dist', 'menu-bar-preload.cjs'), menuBarSnapshot, menuBarAction)
  cuaGuide = createCuaPermissionGuide({
    assets: cuaGuideAssets,
    preload: join(app.getAppPath(), 'dist', 'entrypoints', 'desktop', 'cua-permission-guide-preload.cjs'),
    iconPath: appIcon,
    isPackaged: app.isPackaged,
    fetchStatus: async () => {
      const selected = current
      if (!selected) throw new Error('工作台服务未连接。')
      return (await call(selected.session, '/api/runtime/cua?refresh=1', undefined, 8000)) as GuideCuaStatusSnapshot
    },
    onEmbeddedHotRestart: async () => {
      const activeDataDir = current?.session.dataDir
      if (!activeDataDir || !embeddedCuaHost?.available) return
      embeddedCuaHost.restart(activeDataDir)
      if (current) {
        await call(current.session, '/api/runtime/cua/restart', {}, 8000).catch(() => {})
      }
    },
    onRevealApp: async () => {
      const selected = current
      if (!selected) return { ok: false, message: '工作台服务未连接。' }
      try {
        return (await call(selected.session, '/api/runtime/cua/permissions/reveal-app', {}, 6000)) as { ok: boolean; message?: string }
      } catch (err) {
        return { ok: false, message: err instanceof Error ? err.message : String(err) }
      }
    },
    onResetTcc: async permission => {
      const selected = current
      if (!selected) return { ok: false, message: '工作台服务未连接。' }
      try {
        return (await call(selected.session, '/api/runtime/cua/permissions/reset', { permission, confirm: true }, 10_000)) as { ok: boolean; message?: string }
      } catch (err) {
        return { ok: false, message: err instanceof Error ? err.message : String(err) }
      }
    },
    onRelaunch: () => {
      const nextArgs = process.argv.slice(1).filter((arg, idx, list) => arg !== '--open-route' && list[idx - 1] !== '--open-route')
      nextArgs.push('--open-route', '/settings?section=cua')
      quitting = true
      cuaGuide?.destroy()
      current?.child?.stdin?.end()
      embeddedCuaHost?.stop()
      app.relaunch({ args: nextArgs })
      app.exit(0)
    },
    onStatusChanged: () => {
      if (window && !window.isDestroyed()) {
        window.webContents.send('yss:desktop-cua-status-changed')
      }
    },
  })
  const show: MenuItemConstructorOptions = { label: '打开工作台', click: openCurrent }
  const pick: MenuItemConstructorOptions = { label: '选择数据目录…', click: () => { void choose() } }
  const info: MenuItemConstructorOptions = { label: '连接信息…', click: () => { void diagnose() } }
  const browser: MenuItemConstructorOptions = {
    label: '在浏览器中打开',
    click: () => { void openBrowser().catch(() => dialog.showErrorBox('无法打开浏览器', '请先核对工作台连接。')) },
  }
  const quit: MenuItemConstructorOptions = { label: '退出…', accelerator: 'CmdOrCtrl+Q', click: () => { void requestQuit() } }
  const overview: MenuItemConstructorOptions = { label: '菜单栏概览', click: () => menuBar?.show(tray?.getBounds()) }
  const settings: MenuItemConstructorOptions = { label: '桌面设置', click: () => { void diagnose(true) } }
  const login: MenuItemConstructorOptions[] = app.isPackaged && !profile && (process.platform === 'darwin' || process.platform === 'win32')
    ? [{
        label: '登录时启动', type: 'checkbox',
        checked: app.getLoginItemSettings({ args: ['--hidden-at-login'] }).openAtLogin,
        click: item => {
          try { app.setLoginItemSettings({ openAtLogin: item.checked, args: ['--hidden-at-login'] }) }
          catch { item.checked = !item.checked }
        },
      }]
    : []
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'YSS 工作台', submenu: [show, pick, info, browser, ...login, { type: 'separator' }, quit] },
    { role: 'editMenu' },
    ...createDevMenu(app.isPackaged, () => window, openCurrent),
    { role: 'windowMenu', label: '窗口', submenu: [{ role: 'minimize' }, { role: 'zoom' }, { type: 'separator' }, overview] },
  ]))
  const asTemplate = process.platform === 'darwin'
  const icon = nativeImage.createFromPath(asTemplate ? join(panelAssets, 'menuBarTemplate.png') : appIcon)
  if (!icon.isEmpty()) {
    if (asTemplate) icon.setTemplateImage(true)
    tray = new Tray(asTemplate ? icon : icon.resize({ width: 20, height: 20 }))
    if (asTemplate) tray.setIgnoreDoubleClickEvents(true)
    tray.setToolTip('YSS 工作台')
    const menu = Menu.buildFromTemplate([show, settings, { type: 'separator' }, quit])
    if (process.platform === 'darwin' || process.platform === 'win32') {
      tray.on('click', (_event, bounds) => menuBar?.toggle(bounds))
      tray.on('right-click', () => {
        menuBar?.hide()
        tray?.popUpContextMenu(menu)
      })
    } else {
      tray.setContextMenu(menu)
    }
  }
}

const profile = argument('--user-data-dir')
if (profile) app.setPath('userData', localPath(profile))

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', openCurrent)
  app.on('window-all-closed', () => {})
  app.on('activate', () => { if (current && !connecting && !quitPrompt && !menuBar?.isOpen()) openCurrent() })
  let cleanupDone = false
  app.on('before-quit', (event) => {
    quitting = true
    if (!cleanupDone) {
      event.preventDefault()
      cleanupDone = true
      const finish = () => {
        embeddedBrowserHost.manager.dispose()
        cuaGuide?.destroy()
        current?.child?.stdin?.end()
        embeddedCuaHost?.stop()
        app.exit(0)
      }
      void Promise.race([embeddedBrowserHost.rpc.stop().catch(() => undefined), wait(2000)]).finally(finish)
    }
  })
  void app.whenReady().then(async () => {
    platformCheck()
    nativeControls()
    try {
      await switchDirectory(initialDirectory())
    } catch (error) {
      dialog.showErrorBox('无法打开 YSS 工作台', error instanceof Error ? error.message : '请核对原工作台目录。')
    }
  }).catch(error => {
    dialog.showErrorBox('无法打开 YSS 工作台', error instanceof Error ? error.message : '请核对系统版本。')
    app.quit()
  })
}
