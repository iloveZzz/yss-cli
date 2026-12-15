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
    const trimmedStart = line.trimStart()
    if (inComment) {
      const end = line.indexOf('-->')
      if (end < 0) continue
      inComment = false
      line = line.slice(end + 3)
    }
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

    const commentStart = line.indexOf('<!--')
    if (commentStart >= 0) {
      const commentEnd = line.indexOf('-->', commentStart + 4)
      if (commentEnd < 0) {
        inComment = true
        line = line.slice(0, commentStart)
      } else {
        line = line.slice(0, commentStart) + line.slice(commentEnd + 3)
      }
    }
    out.push({ lineNumber: i + 1, raw: line, trimmed: line.trim() })
  }
  return out
}
