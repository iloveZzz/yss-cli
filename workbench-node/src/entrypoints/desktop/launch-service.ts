import { statSync } from 'node:fs'
import { missing } from '../../kernel/app-paths.js'
import { spawn, type ChildProcess } from 'node:child_process'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { app } from 'electron'
import { probeDesktop } from './connection-check.js'
import { WorkbenchError, type SessionInfo } from '../../protocol.js'
import { shouldInheritDevStdio } from './dev-mode.js'
import type { Selection } from './desktop-selection.js'

export async function launchService(
  { directory: dataDir, initialize, databaseId }: Selection,
  { runtime, assets }: { runtime: string, assets: string },
  cuaEnv: NodeJS.ProcessEnv, check: (session: SessionInfo) => SessionInfo, manager?: string,
): Promise<{ session: SessionInfo, child?: ChildProcess }> {
  const environment: NodeJS.ProcessEnv = {
    ...process.env,
    ...cuaEnv,
  }
  // Only the service's verified extension selection may supply executable assets.
  delete environment.YSS_CLAUDE_MEM_RUNTIME
  if (app.isPackaged && process.platform === 'darwin' && process.arch === 'arm64') {
    environment.YSS_CUA_EMBEDDED_DISABLED = '1'
    for (const name of ['BINARY', 'SOCKET', 'AVAILABLE']) delete environment[`YSS_CUA_EMBEDDED_${name}`]
  }
  delete environment.NODE_OPTIONS
  delete environment.NODE_PATH
  delete environment.ELECTRON_RUN_AS_NODE
  if (manager) environment.YSS_WORKBENCH_DESKTOP_MANAGER = manager
  const args = [
    join(app.getAppPath(), 'dist', 'cli.js'), 'serve', '--data-dir', dataDir, '--assets', assets, '--source-kind', 'desktop', '--parent-stream',
  ]
  if (initialize) args.push('--initialize')
  if (databaseId) args.push('--expect-database', databaseId)
  const child = spawn(runtime, args, { detached: !!manager, stdio: ['pipe', 'pipe', shouldInheritDevStdio(app.isPackaged) ? 'inherit' : 'ignore'], windowsHide: true, env: environment })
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
      const found = await probeDesktop(dataDir, 'ready', { deadline, databaseId })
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

export async function openService(
  { directory, initialize, databaseId }: Selection,
  verify: (directory: string) => Promise<SessionInfo | null>,
  resources: () => { runtime: string, assets: string },
  prepareEmbeddedHost: (directory: string) => NodeJS.ProcessEnv,
  manager?: string,
): Promise<{ session: SessionInfo, child?: ChildProcess }> {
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
  const current = await verify(dataDir)
  if (current) return { session: check(current) }
  const { runtime, assets } = resources()
  return launchService({ directory, initialize, databaseId }, { runtime, assets },
    prepareEmbeddedHost(dataDir), check, manager)
}
