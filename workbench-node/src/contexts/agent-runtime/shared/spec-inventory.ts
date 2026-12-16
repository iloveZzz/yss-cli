import { setImmediate } from 'node:timers/promises'
import { sha256 } from '../../../protocol.js'
import { workspaceSampler, type listAllowedFiles } from './workspace-files.js'

export type InventoryRow = {
  path: string
  digest?: string
  supplement?: boolean
  status: 'done' | 'todo' | 'gap' | 'waiting'
  reason: string
  line?: number
}

// Only explicit whole-document decisions qualify. A ready header, an answer to
// one question or approval of an earlier version alone proves no current sign-off.
function evidence(text: string): Pick<InventoryRow, 'status' | 'reason' | 'line'> {
  let old: number | undefined
  let confirmed: number | undefined
  let revision: number | undefined
  let pending: number | undefined
  let fence: string | undefined
  let comment = false
  let metadataStart: number | undefined
  let metadataSeen = false
  let exampleDepth = 0
  const scope = /整稿|全文|成稿|整份规格|整份\s*Spec|当前稿|当前版本|本版|本稿|修订稿/i
  const approval = /(?:已(?:经|获|通过)?(?:用户|业务方|本版|当前|整稿|最终|终审|内容|签字|审阅|\s|[：:|]){0,10}(?:批准|确认|签收|通过)|(?:用户|业务方)(?:整稿|最终|终审|已|\s){0,5}(?:确认|签收|批准)|(?:整稿|终审|签收|确认)(?:确认)?通过|明确记录整稿确认|有(?:当前稿|本版)?整稿确认记录)/
  const hypothetical = /[？?]|是否|如果|若|假设|例如|示例|样例|当(?!前).{1,40}时|需要|应当|需[先经]?整稿|原则上|确认后|确认前|确认时|确认方可|签收后|批准后|不能|不表示|不代表|不等于|不得|禁止|不允许|不可|不应|当作|视为|不算|误判/
  const lines = text.split(/\r\n?|\n/)
  for (const [i, value] of lines.entries()) {
    const marker = metadataStart !== undefined ? undefined : value.match(/^\s*(`{3,}|~{3,})/)?.[1]
    if (fence) {
      if (marker?.startsWith(fence)) fence = undefined
      continue
    }
    if (comment) { if (value.includes('-->')) comment = false; continue }
    if (marker) { fence = marker; continue }
    // Only the designated metadata block supplies status. Ignore ordinary
    // comments and never interpret scope, examples or question text as consent.
    if (metadataStart === undefined && /^\s*<!--\s*yss-spec\s*(?:$|\{)/.test(value)) metadataStart = i
    if (metadataStart !== undefined) {
      if (!value.includes('-->')) continue
      const line = metadataStart + 1
      const block = lines.slice(metadataStart, i + 1).join('\n').replace(/^\s*<!--\s*yss-spec\s*/, '').split('-->')[0]!
      metadataStart = undefined
      if (metadataSeen) return { status: 'gap', reason: '存在多份规格元数据，需核对版本', line }
      metadataSeen = true
      try {
        const meta = JSON.parse(block)
        if (!meta || typeof meta !== 'object' || Array.isArray(meta) ||
            (meta.contentStatus !== undefined && !['draft', 'ready'].includes(meta.contentStatus)) ||
            (meta.questions !== undefined && !Array.isArray(meta.questions)))
          return { status: 'gap', reason: '规格元数据不可核实', line }
        if (meta.contentStatus === 'draft') return { status: 'todo', reason: '当前稿为草稿', line }
        if (meta.questions?.some((q: { blocking?: boolean; status?: string }) => q?.blocking === true && q.status === 'open'))
          return { status: 'todo', reason: '仍有阻塞问题未解决', line }
      } catch {
        return { status: 'gap', reason: '规格元数据无法解析', line }
      }
      continue
    }
    if (value.includes('<!--')) { comment = !value.includes('-->', value.indexOf('<!--')); continue }
    // AC fixtures often mention several contradictory approval states.
    // Keep the exclusion local to that heading, even for nested scenarios.
    const heading = value.match(/^\s*(#{1,6})\s+(.+)/)
    if (heading) {
      const depth = heading[1]!.length
      if (depth <= exampleDepth) exampleDepth = 0
      if (!exampleDepth && /业务验收|验收(?:标准|场景|用例|条件|样例)|测试(?:场景|用例|数据)|子场景|示例|^AC[-\s]/i.test(heading[2]!))
        exampleDepth = depth
      continue
    }
    const line = value.replace(/[*_`]/g, '').trim()
    if (exampleDepth || /^(?:>|\|?\s*(?:AC|FR|NFR)[-\s]+[\w-]*\d)/i.test(line)) continue
    const number = i + 1
    if (/^(?:contentStatus\s*:\s*["']?draft\b|(?:当前状态|当前版本|本版|本稿|修订稿)\s*[：:]?\s*(?:仍为|是)?草稿)/i.test(line))
      return { status: 'todo', reason: '当前稿为草稿', line: number }
    for (const sentence of line.split(/[。；;]/)) {
      if (hypothetical.test(sentence)) continue
      // A single line can document both an old approval and a pending revision.
      for (const clause of sentence.split(/[，,](?=\s*(?:当前|本版|本稿|修订|后续|新版|第\s*\d+\s*版))/)) {
        const previous = /旧版|旧稿|原版|初版|上一版|历史版/.test(clause)
        if (previous) {
          if ((approval.test(clause) || /(?:^|[：:|，,])\s*(?:仅见|仅有|只有)?(?:旧版|旧稿|原版|初版|上一版|历史版)(?:整稿)?(?:批准|确认|签收)/.test(clause)) &&
              !/未|待|撤回|作废|过期|失效/.test(clause)) old = number
          continue
        }
        if (/(?:^|[：:|，,]|\d{4}-\d\d-\d\d)\s*(?:[-+]\s*)?(?:修订稿|本次修订|后续修订|新版|第\s*\d+\s*版)|(?:已|又|另有|存在|发生|进行了)(?:后续修订|新版本)/.test(clause)) {
          if (confirmed) old = confirmed
          confirmed = undefined
          revision = number
        }
        if ((scope.test(clause) || /就绪|稿件状态|文稿状态|规格状态|当前状态|确认表|ready|^\s*(?:\|\s*)?待/i.test(clause)) &&
            /待.{0,12}(?:确认|签收|终审)|未(?:经|获|完成)?(?:确认|签收|终审)|有未完成项/.test(clause)) {
          pending = number
          continue
        }
        if (/缺|尚|未|待|仅|无.{0,8}确认|为空|空白|撤回|撤销|作废|过期|失效/.test(clause)) {
          if (/第\s*1\s*版.{0,8}批准/.test(clause)) old = number
          if (/撤回|撤销|作废|过期|失效/.test(clause)) confirmed = undefined
          continue
        }
        if (scope.test(clause) && approval.test(clause)) confirmed = number
      }
    }
  }
  if (metadataStart !== undefined) return { status: 'gap', reason: '规格元数据未闭合', line: metadataStart + 1 }
  if (pending) return { status: 'todo', reason: '仍有未完成项', line: pending }
  if (confirmed) return { status: 'done', reason: '有本版整稿确认记录', line: confirmed }
  return { status: 'gap', reason: old ? '仅见旧版批准，缺本版依据' : '缺明确的本版确认依据', line: old ?? revision }
}

export async function specInventory(root: string, listing: ReturnType<typeof listAllowedFiles>,
  allowRead: (path: string) => boolean, signal?: AbortSignal, previous?: ReadonlyMap<string, string>) {
  const sample = workspaceSampler(root, allowRead)
  const rows: InventoryRow[] = []
  const paths = listing.files.filter(path => /(?:^|\/)(?:[^/]*-spec|spec|scope)\.md$/i.test(path))
  for (const [index, path] of paths.entries()) {
    if (index % 8 === 0) await setImmediate()
    signal?.throwIfAborted()
    const result = sample(path)
    if (result) rows.push({ path, digest: sha256(result.bytes), ...evidence(result.text) })
    else rows.push({ path, status: 'waiting', reason: result === null ? '无法读取同版原件' : '需缩小目录补查' })
  }
  if (previous && paths.some(path => previous.has(path))) {
    for (const row of rows) {
      if (row.digest && previous.get(row.path) !== row.digest) row.supplement = true
    }
  }
  return { rows, truncated: listing.truncated || listing.skipped > 0 }
}

// Bound by complete records. Never silently omit a path or slice JSON in the middle.
export function inventoryOutput(data: Awaited<ReturnType<typeof specInventory>>, allocate: (requested: number) => number) {
  const { rows, truncated } = data
  const lines = rows.map(r => JSON.stringify([r.path, r.digest, r.line, r.status, r.supplement ? '补查 · ' + r.reason : r.reason]))
  const header = '仅核对可见 *-spec.md、spec.md 和 scope.md 文件记录，非工作台签收，非全文读取。路径、版本、行、状态、依据如下。'
  const limit = allocate(lines.reduce((n, line) => n + line.length + 1, header.length + 120))
  let text = header
  let shown = 0
  for (const line of lines) {
    if (text.length + line.length + 120 > limit) break
    text += '\n' + line
    shown++
  }
  text += '\n已列 ' + shown + '/' + rows.length + ' 份可见材料。'
  if (truncated || shown < rows.length) text += '清单未完整返回，仅报告可见范围。请缩小目录继续核对。'
  return { text, shown }
}
