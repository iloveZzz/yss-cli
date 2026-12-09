import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)

/** Minimal safe git invocation helper for kernel/spec-governance read-only observation. */
export async function gitBytes(root: string, args: string[], signal: AbortSignal): Promise<Buffer> {
  signal.throwIfAborted()
  const { stdout } = await run('git', ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '-C', root, ...args], {
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' },
    signal,
    timeout: 5000,
    maxBuffer: 16 * 1024 * 1024,
    encoding: 'buffer',
    windowsHide: true,
  })
  return stdout
}
