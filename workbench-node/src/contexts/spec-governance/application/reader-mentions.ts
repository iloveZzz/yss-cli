import { sha256 } from '../../../protocol.js'
import { unobserved, excludedClauses, type SourceMention, type SpecReader } from '../../../protocol/spec-reader.js'
import { splitTableRow } from '../domain/spec-clauses-parser.js'

export const example = /(?:示例|样例|范例)(?:$|[：:（ (·]|数据|格式|记录|说明)|(?:填写|记录|格式|空白)模板$|^examples?\b/i
const code = /(?<![A-Za-z0-9_-])(?:AC|FR)(?:-[A-Z0-9]+)+(?![A-Za-z0-9_-])/g
const ownerField = /^(?:(?:spec|规格)\s*id|规格路径)$/i
const metadata = /^\s*(?:[-*]\s+)?(?:\*\*)?((?:spec|规格)\s*id|规格路径)(?:\*\*)?\s*[：:]\s*(.*)$/i
const budgets = new WeakMap<SpecReader, number>()

function plain(value: string) {
  return value.replace(/!?\[([^\]\n]*)\]\([^\n)]*\)/g, '$1').replace(/https?:\/\/\S+/g, '')
    .replace(/[`*]/g, '').replace(/\s+/g, ' ').trim()
}

function owner(key: string, value: string, doc: SpecReader) {
  return value.replace(/[`*]/g, '').trim() === (key === '规格路径' ? doc.sourcePath : doc.specId)
}

export function tableOwnership(doc: SpecReader, headers: string[], cells: string[]) {
  let declared = false
  for (const [i, header] of headers.entries()) {
    const key = header.replace(/[`*]/g, '').trim()
    const value = cells[i]?.trim()
    if (!ownerField.test(key) || !value) continue
    if (!owner(key, value, doc)) return 'foreign'
    declared = true
  }
  return declared ? 'own' : 'unspecified'
}

// In a shared report an unowned row must not inherit the preceding row's owner.
// A document-wide declaration is sufficient only for clues and only when unique.
type Block = { type: string; level: number; tag: string; info: string; content: string; map: [number, number] | null }
function soleOwner(lines: string[], doc: SpecReader, blocks: Block[]) {
  let declared = false
  let exampleLevel = 0
  for (const [index, block] of blocks.entries()) {
    if (!block.map) continue
    const [start, end] = block.map
    if (block.level === 0 && block.type === 'heading_open') {
      const level = Number(block.tag.slice(1))
      if (level <= exampleLevel) exampleLevel = 0
      if (!exampleLevel && example.test(blocks[index + 1]?.content.trim() ?? '')) exampleLevel = level
    }
    if (exampleLevel) continue
    if (block.type === 'paragraph_open') {
      for (let i = start; i < end; i++) {
        const declaration = metadata.exec(lines[i]!)
        if (!declaration) continue
        if (!owner(declaration[1], declaration[2].trim().replace(/^["'](.*)["']$/, '$1'), doc)) return false
        if (i < 20 && block.level === 0 && i === start) declared = true
      }
    }
    if (block.type === 'fence' && block.info.trim() === 'yss-evidence') {
      // Structured records can contradict the report header, but never grant
      // ownership to adjacent prose. Unreadable declarations fail closed.
      try {
        const data: unknown = JSON.parse(block.content)
        for (const row of Array.isArray(data) ? data : [data]) {
          if (row?.specId != null && row.specId !== doc.specId ||
            row?.sourcePath != null && row.sourcePath !== doc.sourcePath) return false
        }
      } catch { return false }
    }
    if (block.type !== 'table_open') continue
    const headers = splitTableRow(lines[start]!) ?? []
    for (let i = start + 2; i < end; i++) {
      const cells = splitTableRow(lines[i]!)
      if (cells && tableOwnership(doc, headers, cells) === 'foreign') return false
    }
  }
  return declared
}

export function mentionCollector(doc: SpecReader, path: string, text: string, lines: string[], blocks: Block[]) {
  if (!doc.mentions) return
  const main = path === doc.sourcePath
  const interaction = doc.inline?.some(item => item.kind === 'interaction' && item.path === path) ?? false
  if (!main && !interaction && (/(?:^|[-/])spec\.md$/i.test(path) ||
      !/报告|复验|核验|实测|实际观察|观察结果|测试记录/.test(text))) return
  const general = main || interaction || soleOwner(lines, doc, blocks)
  const clauses = [...doc.frs, ...doc.acs]
  const known = new Set(clauses.map(c => c.id))
  const definitions = new Set(main ? clauses.map(c => c.line) : [])
  const version = main && doc.version || sha256(text)
  const simulated = interaction && /(?:虚构数据|模拟回执|模拟数据|原型模拟)/.test(text)
  return (start: number, end: number, heading: string, body: string, headers: string[] = [], cells: string[] = [],
    direct: string[] = [], owned = false) => {
    const mentions = doc.mentions!
    if (definitions.has(start + 1) || !/(?:AC|FR)-/.test(body) || /<!--|-->/.test(body)) return
    if (!general && !owned) return
    const content = plain(body)
    const ids = new Set<string>()
    const omitted = new Set<string>()
    const excluded = excludedClauses(content)
    for (const match of content.matchAll(code)) {
      const id = match[0]
      if (!known.has(id)) continue
      if (excluded.has(id)) omitted.add(id)
      else if (direct.includes(id)) continue
      ids.add(id)
    }
    if (!ids.size) return
    const column = (pattern: RegExp) => plain(cells[headers.findIndex(h => pattern.test(h))] ?? '')
    const observation = column(/^(?:修正后实测|实际观察|观察结果|实测结果|重放与实见|复验结果|本次结果|实测与限制)$/)
    const navigation = /页面索引|全页面复验入口|页面目录/.test(heading) || /^(?:页面|页面入口|入口与路径)$/.test(headers[0] ?? '')
    const kind = navigation ? 'navigation' : observation && !unobserved(observation) ? 'observation'
      : headers.some(h => /预期|期望/.test(h)) || unobserved(observation || content) ? 'expected' : 'reference'
    const action = (column(/^场景$/) || column(/^(?:操作|依据与重放|重放与实见|操作和预期)$/))
      .replace(/(?:用\s*)?\?scenario=\S+\s*/g, '').replace(code, '').replace(/^[、，·。\s|]+/, '').trim()
    const excerpt = (observation || column(/^(?:操作与预期|操作和预期)$/) || content).replace(/\?scenario=\S+\s*/g, '').trim().slice(0, kind === 'observation' ? 300 : 120)
    const original = lines.slice(start, end).join('\n').trim()
    const row: SourceMention = {
      id: 'mention:' + sha256(JSON.stringify([doc.specId, path, version, start, end])),
      clauses: [...ids], excluded: omitted.size ? [...omitted] : undefined, sourceRef: path, sourceVersion: version,
      lineStart: start + 1, lineEnd: end, heading: heading.slice(0, 140), kind, interaction,
      scenario: action.split('。')[0].slice(0, 80) || undefined, excerpt,
      environment: column(/^环境$/).slice(0, 80) || (simulated ? '原型模拟' : undefined),
      anchorDigest: sha256(original), anchorLength: original.length,
    }
    // Bound additive payload independently from the existing reader fields.
    const total = (budgets.get(doc) ?? 0) + Buffer.byteLength(JSON.stringify(row)) + 1
    if (total > 1024 * 1024 || mentions.length >= 1000) {
      if (doc.mentionCoverage !== 'partial') doc.notices.push('原文线索较多，仅展示部分位置，请在原件中继续查找。')
      doc.mentionCoverage = 'partial'
      return
    }
    budgets.set(doc, total)
    mentions.push(row)
  }
}
