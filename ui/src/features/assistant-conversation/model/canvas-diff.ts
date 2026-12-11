export interface CanvasDiffLine {
  kind: 'same' | 'added' | 'removed'
  oldLine: number | null
  newLine: number | null
  text: string
}

export interface CanvasDiffResult {
  lines: CanvasDiffLine[]
  addedCount: number
  removedCount: number
  unchangedCount: number
  truncated: boolean
}

const MAX_DIFF_LINES_PER_SIDE = 1200

/**
 * Pure deterministic line-by-line LCS diff for Bot canvas HTML versions (FR-06.3 / AC-09 / AC-12).
 * Uses shared prefix/suffix trimming plus bounded DP matrix so large documents never stall the UI.
 */
export function computeCanvasLineDiff(beforeText: string, afterText: string): CanvasDiffResult {
  const rawA = beforeText.replace(/\r\n?/g, '\n').split('\n')
  const rawB = afterText.replace(/\r\n?/g, '\n').split('\n')

  const truncated = rawA.length > MAX_DIFF_LINES_PER_SIDE || rawB.length > MAX_DIFF_LINES_PER_SIDE
  const a = truncated ? rawA.slice(0, MAX_DIFF_LINES_PER_SIDE) : rawA
  const b = truncated ? rawB.slice(0, MAX_DIFF_LINES_PER_SIDE) : rawB

  let prefix = 0
  const minLen = Math.min(a.length, b.length)
  while (prefix < minLen && a[prefix] === b[prefix]) prefix += 1

  let suffix = 0
  while (
    suffix < (a.length - prefix)
    && suffix < (b.length - prefix)
    && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix += 1
  }

  const midA = a.slice(prefix, a.length - suffix)
  const midB = b.slice(prefix, b.length - suffix)

  const lines: CanvasDiffLine[] = []
  let addedCount = 0
  let removedCount = 0
  let unchangedCount = 0

  for (let i = 0; i < prefix; i += 1) {
    lines.push({ kind: 'same', oldLine: i + 1, newLine: i + 1, text: a[i] })
    unchangedCount += 1
  }

  const n = midA.length
  const m = midB.length
  if (n > 0 && m > 0 && (n * m) <= 400_000) {
    const dp = new Uint32Array((n + 1) * (m + 1))
    const stride = m + 1
    for (let i = n - 1; i >= 0; i -= 1) {
      for (let j = m - 1; j >= 0; j -= 1) {
        if (midA[i] === midB[j]) {
          dp[i * stride + j] = dp[(i + 1) * stride + (j + 1)] + 1
        } else {
          const down = dp[(i + 1) * stride + j]
          const right = dp[i * stride + (j + 1)]
          dp[i * stride + j] = down >= right ? down : right
        }
      }
    }
    let i = 0
    let j = 0
    while (i < n && j < m) {
      if (midA[i] === midB[j]) {
        lines.push({ kind: 'same', oldLine: prefix + i + 1, newLine: prefix + j + 1, text: midA[i] })
        unchangedCount += 1
        i += 1
        j += 1
      } else if (dp[(i + 1) * stride + j] >= dp[i * stride + (j + 1)]) {
        lines.push({ kind: 'removed', oldLine: prefix + i + 1, newLine: null, text: midA[i] })
        removedCount += 1
        i += 1
      } else {
        lines.push({ kind: 'added', oldLine: null, newLine: prefix + j + 1, text: midB[j] })
        addedCount += 1
        j += 1
      }
    }
    while (i < n) {
      lines.push({ kind: 'removed', oldLine: prefix + i + 1, newLine: null, text: midA[i] })
      removedCount += 1
      i += 1
    }
    while (j < m) {
      lines.push({ kind: 'added', oldLine: null, newLine: prefix + j + 1, text: midB[j] })
      addedCount += 1
      j += 1
    }
  } else {
    for (let i = 0; i < n; i += 1) {
      lines.push({ kind: 'removed', oldLine: prefix + i + 1, newLine: null, text: midA[i] })
      removedCount += 1
    }
    for (let j = 0; j < m; j += 1) {
      lines.push({ kind: 'added', oldLine: null, newLine: prefix + j + 1, text: midB[j] })
      addedCount += 1
    }
  }

  for (let k = 0; k < suffix; k += 1) {
    const oldIdx = a.length - suffix + k
    const newIdx = b.length - suffix + k
    lines.push({ kind: 'same', oldLine: oldIdx + 1, newLine: newIdx + 1, text: a[oldIdx] })
    unchangedCount += 1
  }

  return { lines, addedCount, removedCount, unchangedCount, truncated }
}
