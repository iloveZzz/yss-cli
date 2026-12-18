import { BrowserWindow, dialog, ipcMain, screen, type IpcMainInvokeEvent, type Rectangle } from 'electron'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { z } from 'zod'
import { menuBarScope, type MenuBarBucket, type MenuBarScope } from '../../protocol/menu-bar.js'
import { trackPanelMotion } from './panel-motion.js'

export function menuBarSpecDestination(scope: MenuBarScope, bucket: MenuBarBucket) {
  if (bucket.count === 0) throw new Error('这个范围目前没有 Spec，请刷新概览。')
  if (bucket.count === 1 && bucket.specId) {
    const path = '/specs/' + bucket.specId
    if (bucket.round) {
      const query = new URLSearchParams({ tab: 'lifecycle', team: '1', round: bucket.round })
      if (bucket.item) query.set('item', bucket.item)
      if (bucket.task) query.set('task', bucket.task)
      return path + '?' + query
    }
    if (bucket.questionId && bucket.category) {
      return path + '?' + new URLSearchParams({ tab: 'content', category: bucket.category, questionId: bucket.questionId })
    }
    if (scope === 'pendingConfirmation') return path + '?tab=content&category=ready'
    if (scope === 'pendingVerification') return path + '?tab=lifecycle'
    if (scope === 'pendingHandling') return path
    return path + '?tab=lifecycle&stage=' + scope
  }
  const path = '/specs?scope=all&'
  if (scope === 'pendingConfirmation') return path + 'reminder=ready&showClosed=true'
  if (scope === 'pendingVerification') return path + 'reminder=overdue&reminder=research&reminder=writeback&showClosed=true'
  if (scope === 'pendingHandling') return path + 'reminder=decision&reminder=signoff&showClosed=true'
  return path + 'stage=' + scope
}

const actions = z.discriminatedUnion('action', [
  z.object({ action: z.literal('specOverview'), scope: menuBarScope }).strict(),
  z.object({ action: z.enum(['workbench', 'workbenchHome', 'bots', 'settings', 'exit', 'dismiss']) }).strict(),
])
export type MenuBarAction = z.infer<typeof actions>

function panelBounds(anchor?: Rectangle): Rectangle {
  const center = anchor && anchor.width && anchor.height
    ? { x: Math.round(anchor.x + anchor.width / 2), y: Math.round(anchor.y + anchor.height / 2) }
    : undefined
  const display = screen.getDisplayNearestPoint(center ?? screen.getCursorScreenPoint())
  const work = display.workArea
  const margin = 8
  const width = Math.max(1, Math.min(392, work.width - 2 * margin))
  const height = Math.max(1, Math.min(496, work.height - 2 * margin))
  const clamp = (value: number, min: number, max: number) => Math.round(Math.max(min, Math.min(value, max)))
  const screenBounds = display.bounds
  if (!anchor || !center || center.x < screenBounds.x || center.x >= screenBounds.x + screenBounds.width ||
      center.y < screenBounds.y || center.y >= screenBounds.y + screenBounds.height) {
    return { width, height, x: Math.round(work.x + (work.width - width) / 2), y: Math.round(work.y + (work.height - height) / 2) }
  }
  const below = anchor.y + anchor.height + 5
  const above = anchor.y - height - 5
  const y = below + height <= work.y + work.height || above < work.y ? below : above
  return { width, height,
    x: clamp(center.x - width / 2, work.x + margin, work.x + work.width - width - margin),
    y: clamp(y, work.y + margin, work.y + work.height - height - margin) }
}

export function createMenuBarPanel(assets: string, preload: string, snapshot: (fresh: boolean) => Promise<unknown>,
  action: (input: MenuBarAction) => Promise<void>) {
  const file = join(assets, 'menu-bar.html')
  const page = pathToFileURL(file).href
  const resources = new Set([page, ...['menu-bar.js', 'menu-bar.css'].map(name => pathToFileURL(join(assets, name)).href)])
  let panel: BrowserWindow | undefined
  let ready: Promise<void> | undefined
  let requested = false
  let presentation = 0

  function authorized(event: IpcMainInvokeEvent) {
    if (!panel || panel.isDestroyed() || event.sender !== panel.webContents ||
        event.senderFrame !== panel.webContents.mainFrame || event.senderFrame.url !== page) {
      throw new Error('菜单栏面板不可用。')
    }
  }
  ipcMain.handle('yss:menu-bar-snapshot', (event, fresh) => {
    authorized(event)
    return snapshot(z.boolean().parse(fresh))
  })
  ipcMain.handle('yss:menu-bar-action', (event, input) => {
    authorized(event)
    const command = actions.parse(input)
    if (command.action === 'dismiss') hide()
    else return action(command)
  })

  function hide() {
    presentation++
    requested = false
    if (panel && !panel.isDestroyed()) panel.hide()
  }

  function createWindow() {
    const created = new BrowserWindow({
      title: 'YSS 工作台菜单栏', width: 392, height: 496,
      frame: false, resizable: false, maximizable: false, minimizable: false, fullscreenable: false,
      skipTaskbar: true, alwaysOnTop: true, transparent: true, hasShadow: true,
      type: process.platform === 'darwin' ? 'panel' : undefined,
      show: false, paintWhenInitiallyHidden: false,
      webPreferences: { preload, partition: 'yss-menu-bar', sandbox: true, contextIsolation: true, nodeIntegration: false },
    })
    if (process.platform === 'darwin') created.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
    created.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    created.webContents.on('will-navigate', event => event.preventDefault())
    created.webContents.on('will-attach-webview', event => event.preventDefault())
    created.webContents.session.setPermissionRequestHandler((_contents, _permission, respond) => respond(false))
    created.webContents.session.setPermissionCheckHandler(() => false)
    created.webContents.session.webRequest.onBeforeRequest((request, respond) => {
      respond({ cancel: !resources.has(request.url) })
    })
    created.on('blur', () => {
      const observed = presentation
      // Give the native tray click a chance to toggle before dismissing its unfocused panel.
      setTimeout(() => {
        if (observed === presentation && !created.isDestroyed() && !created.isFocused()) hide()
      }, 130).unref()
    })
    created.on('closed', () => {
      if (panel === created) {
        panel = undefined
        ready = undefined
        hide()
      }
    })
    panel = created
    trackPanelMotion(created)
    ready = created.loadFile(file)
    return created
  }

  function show(anchor?: Rectangle) {
    requested = true
    const observed = ++presentation
    const created = panel && !panel.isDestroyed() ? panel : createWindow()
    void ready?.then(() => {
      if (presentation !== observed || !requested || created.isDestroyed()) return
      created.setBounds(panelBounds(anchor))
      created.show()
      created.focus()
    }).catch(() => {
      if (presentation !== observed || created.isDestroyed()) return
      created.destroy()
      dialog.showErrorBox('无法打开菜单栏概览', '请重新打开工作台后重试。')
    })
  }

  return { show, hide, isOpen: () => requested, toggle: (anchor?: Rectangle) => requested ? hide() : show(anchor) }
}
