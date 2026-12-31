import type { BrowserWindow, WebFrameMain } from 'electron'
import type { SessionInfo } from '../../protocol.js'
import { registerExperienceWindow } from './experience-window.js'
import { registerExtensionIpc } from './extension-ipc.js'
import type { ManagedConnection } from './service-manager.js'

// The local tools share a single main-frame and connection check. Recheck
// the selection after reconnecting, including when the window is closing.
export function registerLocalSessionIpc(
  window: BrowserWindow,
  allowed: (frame: WebFrameMain | null) => boolean,
  selected: () => ManagedConnection | null | undefined,
  reconnect: (connection: ManagedConnection) => Promise<SessionInfo>,
) {
  const authorize = async (frame: WebFrameMain | null) => {
    const connection = selected()
    if (!connection || connection.service?.mode === 'stopped' || !allowed(frame))
      throw new Error('请从本机工作台窗口操作。')
    const session = await reconnect(connection)
    if (!allowed(frame) || connection !== selected() || selected()?.service?.mode === 'stopped')
      throw new Error('工作台连接变化，请重新核对。')
    return session
  }
  registerExtensionIpc(window, authorize)
  registerExperienceWindow(window, authorize)
}
