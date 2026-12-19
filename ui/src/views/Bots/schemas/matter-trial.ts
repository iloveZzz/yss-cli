import type { IsolationArtifacts } from '@/services/workbench-matters'

type Candidate = IsolationArtifacts['candidates'][number]

function body(text: string, sign: '-' | '+') {
  if (!text) return { range: '0,0', lines: '' }
  const ended = text.endsWith('\n')
  const lines = (ended ? text.slice(0, -1) : text).split('\n')
  const content = lines.map(line => sign + line + '\n').join('')
  return { range: '1,' + lines.length, lines: content + (ended ? '' : '\\ No newline at end of file\n') }
}

// Build a text patch for a disposable copy of this exact baseline. Never run
// project code or apply anything to a checkout from the receipt.
export function trialPatch(candidate: Candidate) {
  if (candidate.sourceKind !== 'matter') return ''
  const parts: string[] = []
  for (const { path, before, after } of candidate.files) {
    if (!path || /[\\\r\n\t\0]/.test(path) || /^[A-Za-z]:/.test(path) ||
        path.split('/').some(segment => ['', '.', '..', '.git'].includes(segment.toLowerCase())) ||
        before?.text.includes('\0') || after?.text.includes('\0')) return ''
    const a = JSON.stringify('a/' + path)
    const b = JSON.stringify('b/' + path)
    const from = before?.executable ? '100755' : '100644'
    const to = after?.executable ? '100755' : '100644'
    if (before && after && before.text === after.text && from === to) continue
    parts.push('diff --git ' + a + ' ' + b + '\n')
    if (!before) parts.push('new file mode ' + to + '\n')
    else if (!after) parts.push('deleted file mode ' + from + '\n')
    else if (from !== to) parts.push('old mode ' + from + '\nnew mode ' + to + '\n')
    if ((before?.text ?? '') === (after?.text ?? '')) continue
    const old = body(before?.text ?? '', '-')
    const next = body(after?.text ?? '', '+')
    parts.push('--- ' + (before ? a : '/dev/null') + '\n+++ ' + (after ? b : '/dev/null') +
      '\n@@ -' + old.range + ' +' + next.range + ' @@\n' + old.lines + next.lines)
  }
  return parts.join('')
}
