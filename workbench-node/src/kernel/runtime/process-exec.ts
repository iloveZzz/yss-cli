import { execFile } from 'node:child_process'
import { accessSync, constants, statSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { delimiter, isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'

export const run = promisify(execFile)

export type Tool = 'git' | 'gh' | 'glab' | 'yss'
export type CommandResult = { code: number, stdout: string, stderr: string }

export function toolPath(tool: Tool) {
  const path = (process.env.PATH ?? '').split(delimiter).filter(isAbsolute)
  if (tool === 'yss' && process.platform !== 'win32') path.push(join(homedir(), '.local', 'bin'))
  if (process.platform === 'darwin') path.push('/opt/homebrew/bin', '/usr/local/bin', '/usr/bin')
  if (process.platform === 'linux') path.push('/usr/local/bin', '/usr/bin')
  const name = process.platform === 'win32' ? tool + '.exe' : tool
  return path.map(directory => join(directory, name)).find(candidate => {
    try {
      accessSync(candidate, constants.X_OK)
      return statSync(candidate).isFile()
    } catch { return false }
  })
}

export function commandEnv() {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^(?:GIT_|GH_DEBUG$|GLAB_DEBUG(?:_HTTP)?$)/i.test(key)))
  return {
    ...env,
    GIT_OPTIONAL_LOCKS: '0',
    GIT_TERMINAL_PROMPT: '0',
    GH_PROMPT_DISABLED: '1',
    GH_NO_UPDATE_NOTIFIER: '1',
    GLAB_NO_PROMPT: '1',
    GLAB_CHECK_UPDATE: 'false',
    GLAB_SEND_TELEMETRY: 'false',
    NO_COLOR: '1',
  } as NodeJS.ProcessEnv
}

export async function command(executable: string, args: string[], signal: AbortSignal, {
  cwd = tmpdir(), timeout = 5000, env = commandEnv(),
} = {}): Promise<CommandResult> {
  signal.throwIfAborted()
  try {
    const result = await run(executable, args, {
      cwd, env, signal, timeout, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8', windowsHide: true,
    })
    return { code: 0, ...result }
  } catch (cause) {
    signal.throwIfAborted()
    const failure = cause as { code?: unknown, stdout?: string, stderr?: string }
    return {
      code: typeof failure.code === 'number' ? failure.code : -1,
      stdout: failure.stdout ?? '',
      stderr: failure.stderr ?? '',
    }
  }
}
