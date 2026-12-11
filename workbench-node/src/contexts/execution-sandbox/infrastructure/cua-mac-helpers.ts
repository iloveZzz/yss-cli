import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

/**
 * Brings the round's controlled browser window (either attached Google Chrome or isolated Chromium PID)
 * to the foreground on macOS when explicitly requested by a local/owner user clicking the handoff button.
 */
export async function focusMacBrowserWindow(opts: {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  pid?: number
  isChrome?: boolean
}): Promise<{ ok: boolean; message: string }> {
  const platform = opts.platform ?? process.platform
  if (platform !== 'darwin') {
    return { ok: false, message: '当前平台暂不支持自动置顶浏览器窗口，请手动切换至受控浏览器完成登录。' }
  }
  const env = opts.env ?? process.env
  try {
    if (opts.isChrome) {
      await execFileAsync('/usr/bin/osascript', ['-e', 'tell application "Google Chrome" to activate'], {
        timeout: 4000,
        env,
      })
      return { ok: true, message: '已将 Google Chrome 窗口提至前台。' }
    }
    if (typeof opts.pid === 'number' && Number.isInteger(opts.pid) && opts.pid > 1) {
      const script = `tell application "System Events" to set frontmost of first process whose unix id is ${opts.pid} to true`
      await execFileAsync('/usr/bin/osascript', ['-e', script], { timeout: 4000, env })
      return { ok: true, message: '已将受控隔离浏览器窗口提至前台。' }
    }
    return { ok: false, message: '尚未绑定受控浏览器窗口句柄，请手动切换至受控浏览器窗口。' }
  } catch (err) {
    return {
      ok: false,
      message: `无法自动聚焦浏览器窗口（${err instanceof Error ? err.message : String(err)}），请手动切到受控浏览器完成登录。`,
    }
  }
}
