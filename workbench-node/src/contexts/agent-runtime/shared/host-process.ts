import type { ChildProcess } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { WorkbenchError } from '../../../protocol.js'

/** Track only the detached group created for this invocation. The stdio leader
 * can exit before its server, with or without inherited pipes still open. */
export function hostProcess(child: ChildProcess, label: string) {
  const pid = child.pid
  let closed = false
  let gone = !pid
  let closing: Promise<void> | undefined
  child.once('close', () => { closed = true })

  function signal(sig: NodeJS.Signals | 0) {
    if (gone || !pid) return
    if (process.platform === 'win32') {
      if (sig && !closed) child.kill(sig)
      gone = closed
      return
    }
    try { process.kill(-pid, sig) } catch (error) {
      // Never signal this numeric group again once its disappearance was observed.
      if ((error as NodeJS.ErrnoException).code === 'ESRCH') gone = true
    }
  }
  child.once('exit', () => signal(0))

  async function reap(graceMs: number, termMs: number) {
    const start = performance.now()
    let term = false
    let force = false
    for (;;) {
      signal(0)
      if (closed && gone) return
      const elapsed = performance.now() - start
      if (!term && elapsed >= graceMs) { term = true; signal('SIGTERM') }
      if (!force && elapsed >= graceMs + termMs) { force = true; signal('SIGKILL') }
      if (elapsed >= 3000) {
        child.stdout?.destroy()
        child.stderr?.destroy()
        child.stdin?.destroy()
        throw new WorkbenchError('CONFLICT', label + ' 进程组退出状态待核对。', 409, { nativeExit: 'unverified' })
      }
      await delay(25)
    }
  }
  return {
    terminate: () => signal('SIGTERM'),
    close(graceMs = 0, termMs = 1200) { return closing ??= reap(graceMs, termMs) },
  }
}
