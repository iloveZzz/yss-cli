import type { BrowserWindow, MenuItemConstructorOptions } from 'electron'
import { WorkbenchError } from '../../protocol.js'

const LOOPBACK_HTTP_ORIGIN = /^http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})$/

function readFlagOption(argv: readonly string[], name: string): { present: boolean; value: string | undefined } {
  const prefix = `${name}=`
  for (let idx = 0; idx < argv.length; idx += 1) {
    const arg = argv[idx]
    if (arg === name) {
      const next = argv[idx + 1]
      return { present: true, value: next !== undefined && !next.startsWith('--') ? next : undefined }
    }
    if (arg.startsWith(prefix)) {
      return { present: true, value: arg.slice(prefix.length) }
    }
  }
  return { present: false, value: undefined }
}

export function resolveDevUiOrigin(
  isPackaged: boolean,
  argv: readonly string[] = process.argv,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  if (isPackaged) return undefined
  const flag = readFlagOption(argv, '--ui-origin')
  if (flag.present && !flag.value?.trim()) {
    throw new WorkbenchError('INVALID_INPUT', '请为 --ui-origin 提供本机回环地址（http://127.0.0.1:<端口>）。')
  }
  const raw = (flag.present ? flag.value : env.YSS_WORKBENCH_DEV_UI_ORIGIN)?.trim()
  if (!raw) return undefined
  const match = LOOPBACK_HTTP_ORIGIN.exec(raw)
  const port = match ? Number(match[1]) : NaN
  if (!match || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new WorkbenchError('INVALID_INPUT', '开发模式 UI 源仅允许本机回环地址（http://127.0.0.1:<端口>）。')
  }
  return raw
}

export function isDevToolsEnabled(
  isPackaged: boolean,
  argv: readonly string[] = process.argv,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return !isPackaged && (argv.includes('--devtools') || env.YSS_WORKBENCH_DEVTOOLS === '1')
}

export function shouldInheritDevStdio(
  isPackaged: boolean,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return !isPackaged && env.YSS_WORKBENCH_DEV_STDIO === '1'
}

export function applyDevUiOrigin(link: string, uiOrigin: string | undefined): string {
  if (!uiOrigin) return link
  const parsed = new URL(link)
  return `${uiOrigin}${parsed.pathname}${parsed.search}${parsed.hash}`
}

export function createDevMenu(
  isPackaged: boolean,
  getWindow: () => BrowserWindow | undefined,
  onReconnect?: () => void,
): MenuItemConstructorOptions[] {
  if (isPackaged) return []
  return [{
    label: '开发',
    submenu: [
      {
        label: '切换 DevTools',
        accelerator: 'CmdOrCtrl+Alt+I',
        click: () => {
          const win = getWindow()
          if (win && !win.isDestroyed()) win.webContents.toggleDevTools()
        },
      },
      {
        label: '重新加载页面',
        accelerator: 'CmdOrCtrl+R',
        click: () => {
          const win = getWindow()
          if (win && !win.isDestroyed()) win.webContents.reload()
        },
      },
      {
        label: '强制重新加载',
        accelerator: 'CmdOrCtrl+Shift+R',
        click: () => {
          const win = getWindow()
          if (win && !win.isDestroyed()) win.webContents.reloadIgnoringCache()
        },
      },
      ...(onReconnect
        ? [{ type: 'separator' as const }, {
            label: '重新连接工作台服务',
            accelerator: 'CmdOrCtrl+Shift+L',
            click: onReconnect,
          }]
        : []),
    ],
  }]
}
