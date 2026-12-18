import type { BrowserWindow, WebFrameMain } from 'electron'

// The tray and permission guide have separate sessions. Only mirror the
// workbench's resolved motion preference, including when a panel is reopened.
let reduced = false
const panels = new Set<BrowserWindow>()

function sync(panel: BrowserWindow) {
  if (!panel.isDestroyed() && !panel.webContents.isDestroyed()) {
    panel.webContents.send('yss:panel-reduced-motion', reduced)
  }
}

export function trackPanelMotion(panel: BrowserWindow) {
  panels.add(panel)
  panel.webContents.on('dom-ready', () => sync(panel))
  panel.once('closed', () => panels.delete(panel))
}

export function bindPanelMotionSource(source: BrowserWindow, isWorkbenchFrame: (frame: WebFrameMain | null) => boolean) {
  source.webContents.ipc.on('yss:workbench-reduced-motion', (event, value: unknown) => {
    if (!isWorkbenchFrame(event.senderFrame) || typeof value !== 'boolean' || reduced === value) return
    reduced = value
    panels.forEach(sync)
  })
}
