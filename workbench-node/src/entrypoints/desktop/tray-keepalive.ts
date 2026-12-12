import { BrowserWindow, dialog } from 'electron'
import { publishPrivateFile } from '../../kernel/app-paths.js'

/**
 * MOB-17 / FR-01.1: Desktop Hide-to-Tray Keepalive Helper.
 *
 * Explicitly revises embedded-browser FR-01.3 / AC-11:
 * Clicking the main window close button hides the window to the system tray instead of
 * destroying it, keeping the hidden Electron window, embedded controlled browser views,
 * and all in-flight Bot rounds alive for mobile/remote control.
 * Only explicit "彻底退出工作台" (`requestQuit`), data-dir switch, or process crash stops active rounds.
 */
export function handleMainWindowCloseToTray(options: {
  readonly event: Electron.Event
  readonly window: BrowserWindow
  readonly quitting: boolean
  readonly windowFilePath: string
}): boolean {
  try {
    const geometry = {
      ...options.window.getNormalBounds(),
      maximized: options.window.isMaximized(),
    }
    publishPrivateFile(options.windowFilePath, JSON.stringify(geometry))
  } catch {
    // Window geometry persistence is best-effort.
  }
  if (!options.quitting) {
    options.event.preventDefault()
    options.window.hide()
    return true
  }
  return false
}

export async function confirmExplicitDesktopQuit(options: {
  readonly hasActiveEmbeddedRounds: boolean
  readonly ownsBackendChild: boolean
}): Promise<boolean> {
  const baseDetail = options.ownsBackendChild
    ? '由桌面启动的本机服务及移动端远程连接也会停止。'
    : '其他入口（如无头 daemon）启动的工作台服务将继续在后台运行。'
  const result = await dialog.showMessageBox({
    type: options.hasActiveEmbeddedRounds ? 'warning' : 'question',
    title: '彻底退出 YSS 工作台',
    message: options.hasActiveEmbeddedRounds
      ? '当前仍有 Bot 正在操控内置浏览器或等待人工接管，确认彻底退出？'
      : '确认彻底退出 YSS 工作台？',
    detail: options.hasActiveEmbeddedRounds
      ? `彻底退出将立即中止在途内置浏览器轮次并释放锁。${baseDetail}`
      : `若仅想关闭界面保持后台与移动端远程控制，请直接点击窗口关闭按钮隐藏至托盘。${baseDetail}`,
    buttons: ['取消', options.hasActiveEmbeddedRounds ? '中止并彻底退出' : '彻底退出'],
    defaultId: 0,
    cancelId: 0,
  })
  return result.response === 1
}
