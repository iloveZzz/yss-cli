interface RawLine {
  lineNumber: number // 1-based
  raw: string
  trimmed: string
}

export function stripFencesAndComments(source: string): RawLine[] {
  const out: RawLine[] = []
  let fence: { marker: string, size: number } | undefined
  let inComment = false
  const lines = source.split(/\r?\n/)

  for (let i = 0; i < lines.length; i++) {
    let line = lines[i]!
    if (inComment) {
      const end = line.indexOf('-->')
      if (end < 0) continue
      inComment = false
      line = line.slice(end + 3)
    }
    const trimmedStart = line.trimStart()
    const fenceMatch = /^(?:`{3,}|~{3,})/.exec(trimmedStart)?.[0]
    if (fenceMatch) {
      if (fence) {
        if (fenceMatch[0] === fence.marker && fenceMatch.length >= fence.size && !trimmedStart.slice(fenceMatch.length).trim()) {
          fence = undefined
        }
      } else {
        fence = { marker: fenceMatch[0]!, size: fenceMatch.length }
      }
      continue
    }
    if (fence) continue

    // Multiple comments can open and close on one line, with the last one
    // still hiding an entire block of example clauses on subsequent lines.
    if (line.includes('<!--')) {
      const visible: string[] = []
      let cursor = 0
      let start: number
      while ((start = line.indexOf('<!--', cursor)) >= 0) {
        visible.push(line.slice(cursor, start))
        const end = line.indexOf('-->', start + 4)
        if (end < 0) {
          inComment = true
          break
        }
        cursor = end + 3
      }
      if (!inComment) visible.push(line.slice(cursor))
      line = visible.join('')
    }
    out.push({ lineNumber: i + 1, raw: line, trimmed: line.trim() })
  }
  return out
}
