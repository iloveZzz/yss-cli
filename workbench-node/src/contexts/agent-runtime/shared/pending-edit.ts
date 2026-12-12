// Compare exact lines, including terminators. A complete changed hunk is
// required. Oversized or non-text changes remain reviewable on the host.
export function pendingEdit(before: Buffer | null, after: Buffer): string | undefined {
  if (before?.includes(0) || after.includes(0)) return
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  const lines = (bytes: Buffer | null): string[] => bytes ? decoder.decode(bytes).match(/[^\n]*\n|[^\n]+$/g) ?? [] : []
  try {
    const prev = lines(before), next = lines(after)
    let left = 0, a = prev.length, b = next.length
    while (left < a && left < b && prev[left] === next[left]) left++
    while (a > left && b > left && prev[a-1] === next[b-1]) { a--; b-- }
    if (left === a && left === b) return before ? '内容未改变' : '新增空文件'
    const start = Math.max(0, left - 2), end = Math.min(2, prev.length - a)
    const mark = (sign: string, list: string[]) => list.map(s => sign + (s.endsWith('\n') ? s : s+'\n\\ No newline at end of file\n')).join('')
    const diff = '@@ -'+(start+Number(a>0))+','+(a+end-start)+' +'+(start+Number(b>0))+','+(b+end-start)+' @@\n'
      + mark(' ',prev.slice(start,left)) + mark('-',prev.slice(left,a)) + mark('+',next.slice(left,b)) + mark(' ',prev.slice(a,a+end))
    return Buffer.byteLength(diff) <= 96*1024 ? diff : undefined
  } catch { return }
}
