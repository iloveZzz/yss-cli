const MAX_STDERR_LINES = 100
const MAX_STDERR_BYTES = 64 * 1024

/** Bounded tail ring buffer retaining at most 100 lines / 64 KiB of subprocess stderr. */
export class StderrRingBuffer {
  private lines: string[] = []
  private partial = ''
  private totalBytes = 0

  append(chunk: string | Buffer): void {
    const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8')
    const parts = (this.partial + text).split('\n')
    this.partial = parts.pop() ?? ''
    for (const raw of parts) {
      const line = raw.replace(/\r$/, '')
      const bytes = Buffer.byteLength(line, 'utf8') + 1
      this.lines.push(line)
      this.totalBytes += bytes
      while (this.lines.length > MAX_STDERR_LINES || this.totalBytes > MAX_STDERR_BYTES) {
        const dropped = this.lines.shift()
        if (dropped === undefined) break
        this.totalBytes -= Buffer.byteLength(dropped, 'utf8') + 1
      }
    }
  }

  snapshot(): string {
    const all = this.partial ? [...this.lines, this.partial] : this.lines
    return all.join('\n').trim()
  }
}
