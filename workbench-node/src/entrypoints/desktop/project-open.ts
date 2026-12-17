import { execFile } from 'node:child_process'
import { existsSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { dialog, shell, type BrowserWindow } from 'electron'

// NSOpenPanel can shorten the system-owned /private/tmp and /private/var
// prefixes. Expand only those aliases, leaving any nested symlink for the
// normal checkout and directory identity checks to reject.
function selectedDirectory(path: string) {
  if (process.platform !== 'darwin') return path
  const prefix = /^\/(?:tmp|var)(?=\/|$)/.exec(path)?.[0]
  if (!prefix) return path
  try {
    return realpathSync(prefix) === '/private' + prefix ? '/private' + path : path
  } catch {
    return path
  }
}

export function registerProjectDirectoryPicker(
  parent: BrowserWindow,
  isAuthorizedFrame: (frame: Electron.WebFrameMain | null) => boolean,
) {
  let pending = false
  parent.webContents.ipc.handle('yss:desktop-choose-project-directory', async (event, suggested: unknown) => {
    const frame = event.senderFrame
    if (pending || !isAuthorizedFrame(frame)) return null
    pending = true
    try {
      // A location hint for the local dialog only. Do not probe network shares
      // or expose a filesystem existence check to the renderer.
      const defaultPath = typeof suggested === 'string' && suggested.length <= 4096 &&
        !/[\u0000-\u001f]/.test(suggested) && isAbsolute(suggested) &&
        (process.platform === 'win32' ? /^[a-z]:[\\/]/i.test(suggested) : !suggested.startsWith('//'))
        ? suggested : undefined
      const result = await dialog.showOpenDialog(parent, {
        ...(defaultPath && { defaultPath }),
        title: '选择项目文件夹',
        buttonLabel: '选择文件夹',
        properties: ['openDirectory'],
      })
      if (parent.isDestroyed() || !isAuthorizedFrame(frame) || result.canceled) return null
      return result.filePaths.length === 1 ? selectedDirectory(result.filePaths[0]!) : null
    } finally {
      pending = false
    }
  })
}

export type DesktopOpenAppKind = 'file-manager' | 'editor' | 'terminal'

export interface DesktopOpenApp {
  id: string
  label: string
  kind: DesktopOpenAppKind
}

interface MacAppCandidate {
  id: string
  label: string
  kind: DesktopOpenAppKind
  appNames: readonly string[]
  alwaysAvailable?: boolean
}

const MAC_APP_CANDIDATES: readonly MacAppCandidate[] = [
  { id: 'finder', label: '在访达中打开', kind: 'file-manager', appNames: ['Finder.app'], alwaysAvailable: true },
  { id: 'cursor', label: '在 Cursor 中打开', kind: 'editor', appNames: ['Cursor.app'] },
  { id: 'vscode', label: '在 VS Code 中打开', kind: 'editor', appNames: ['Visual Studio Code.app', 'Visual Studio Code - Insiders.app'] },
  { id: 'antigravity', label: '在 Antigravity 中打开', kind: 'editor', appNames: ['Antigravity.app'] },
  { id: 'zed', label: '在 Zed 中打开', kind: 'editor', appNames: ['Zed.app'] },
  { id: 'trae', label: '在 Trae 中打开', kind: 'editor', appNames: ['Trae.app', 'Trae CN.app'] },
  { id: 'iterm', label: '在 iTerm 中打开', kind: 'terminal', appNames: ['iTerm.app'] },
  { id: 'ghostty', label: '在 Ghostty 中打开', kind: 'terminal', appNames: ['Ghostty.app'] },
  { id: 'warp', label: '在 Warp 中打开', kind: 'terminal', appNames: ['Warp.app'] },
  { id: 'terminal', label: '在终端中打开', kind: 'terminal', appNames: ['Terminal.app'], alwaysAvailable: true },
]

function macAppSearchRoots(): string[] {
  const roots = ['/Applications', '/System/Applications', '/System/Applications/Utilities']
  const homeApps = join(homedir(), 'Applications')
  if (homeApps) roots.push(homeApps)
  return roots
}

function resolveMacAppBundle(appNames: readonly string[]): string | undefined {
  for (const root of macAppSearchRoots()) {
    for (const bundle of appNames) {
      const full = join(root, bundle)
      if (existsSync(full)) return full
    }
  }
  return undefined
}

interface WinAppCandidate {
  id: string
  label: string
  kind: DesktopOpenAppKind
  resolveExecutable: () => string | undefined
}

function winAppCandidates(): WinAppCandidate[] {
  const localAppData = process.env.LOCALAPPDATA ?? ''
  const programFiles = process.env.ProgramFiles ?? ''
  const firstExisting = (paths: string[]) => paths.find(p => p && existsSync(p))
  return [
    {
      id: 'cursor',
      label: '在 Cursor 中打开',
      kind: 'editor',
      resolveExecutable: () => firstExisting([
        join(localAppData, 'Programs', 'cursor', 'Cursor.exe'),
        join(programFiles, 'Cursor', 'Cursor.exe'),
      ]),
    },
    {
      id: 'vscode',
      label: '在 VS Code 中打开',
      kind: 'editor',
      resolveExecutable: () => firstExisting([
        join(localAppData, 'Programs', 'Microsoft VS Code', 'Code.exe'),
        join(programFiles, 'Microsoft VS Code', 'Code.exe'),
      ]),
    },
    {
      id: 'wt',
      label: '在终端中打开',
      kind: 'terminal',
      resolveExecutable: () => firstExisting([
        join(localAppData, 'Microsoft', 'WindowsApps', 'wt.exe'),
      ]),
    },
  ]
}

export function detectInstalledProjectApps(): DesktopOpenApp[] {
  if (process.platform === 'darwin') {
    const found: DesktopOpenApp[] = []
    for (const item of MAC_APP_CANDIDATES) {
      if (item.alwaysAvailable || resolveMacAppBundle(item.appNames)) {
        found.push({ id: item.id, label: item.label, kind: item.kind })
      }
    }
    return found
  }
  if (process.platform === 'win32') {
    const found: DesktopOpenApp[] = [{ id: 'explorer', label: '在资源管理器中打开', kind: 'file-manager' }]
    for (const item of winAppCandidates()) {
      if (item.resolveExecutable()) {
        found.push({ id: item.id, label: item.label, kind: item.kind })
      }
    }
    return found
  }
  return [{ id: 'files', label: '在文件管理器中打开', kind: 'file-manager' }]
}

function validateDirectory(rawDir: unknown): string | undefined {
  if (typeof rawDir !== 'string') return undefined
  const trimmed = rawDir.trim()
  if (!trimmed || trimmed.length > 4096 || /[\0\r\n]/.test(trimmed) || !isAbsolute(trimmed)) {
    return undefined
  }
  try {
    return statSync(trimmed).isDirectory() ? trimmed : undefined
  } catch {
    return undefined
  }
}

function runDetached(file: string, args: string[]): Promise<{ ok: boolean; error?: string }> {
  return new Promise(resolve => {
    execFile(file, args, { windowsHide: true }, error => {
      if (error) {
        resolve({ ok: false, error: error.message || '无法启动目标应用。' })
        return
      }
      resolve({ ok: true })
    })
  })
}

export async function openDirectoryInApp(appId: unknown, rawDir: unknown): Promise<{ ok: boolean; error?: string }> {
  if (typeof appId !== 'string' || !appId.trim()) {
    return { ok: false, error: '未指定打开方式。' }
  }
  const directory = validateDirectory(rawDir)
  if (!directory) {
    return { ok: false, error: '工程目录不存在或不是有效的本机绝对目录。' }
  }
  if (appId === 'finder' || appId === 'explorer' || appId === 'files') {
    const err = await shell.openPath(directory)
    return err ? { ok: false, error: err } : { ok: true }
  }
  if (process.platform === 'darwin') {
    const candidate = MAC_APP_CANDIDATES.find(item => item.id === appId)
    if (!candidate) return { ok: false, error: '不支持的打开应用。' }
    const bundle = resolveMacAppBundle(candidate.appNames)
    const targetApp = bundle ?? (candidate.alwaysAvailable ? candidate.appNames[0] : undefined)
    if (!targetApp) return { ok: false, error: '本机未检测到该应用。' }
    return runDetached('/usr/bin/open', ['-a', targetApp, directory])
  }
  if (process.platform === 'win32') {
    const candidate = winAppCandidates().find(item => item.id === appId)
    const executable = candidate?.resolveExecutable()
    if (!candidate || !executable) return { ok: false, error: '本机未检测到该应用。' }
    const args = candidate.id === 'wt' ? ['-d', directory] : [directory]
    return runDetached(executable, args)
  }
  return { ok: false, error: '当前系统不支持该打开方式。' }
}
