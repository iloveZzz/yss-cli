import MarkdownIt from 'markdown-it'
import { example, mentionCollector, tableOwnership } from './reader-mentions.js'
import { sha256 } from '../../../protocol.js'
import { clauseId, excludedClauses, unobserved, type EvidenceStage, type SpecReader } from '../../../protocol/spec-reader.js'
import { splitTableRow } from '../domain/spec-clauses-parser.js'

const stages = new Map<string, EvidenceStage>([
  ['调研', 'research'], ['分析', 'analysis'], ['规格', 'spec'], ['原型', 'prototype'],
  ['交接', 'handoff'], ['实施', 'implementation'], ['验证', 'verification'], ['交付', 'delivery'],
])

// Parse blocks only. Recognising HTML here keeps commented examples out of the
// reader. No document HTML is rendered or fetched.
const markdown = new MarkdownIt({ html: true })

// A quotation is searchable by its original heading and line, but cannot certify
// a decision or a test. Only purpose-specific columns may establish a scope.
function quotation(view: SpecReader, path: string, heading: string, start: number, original: string,
  columns: string[] = [], cells: string[] = [], owned = false) {
  if (!original.trim() || original.includes('<!--') || original.includes('-->')) return
  const main = path === view.sourcePath
  if (!main && /(?:^|[-/])spec\.md$/i.test(path)) return
  const writeback = columns.some(c => /^(?:实测与限制|观察与边界|本次结果)$/.test(c))
  const report = writeback || /核验结果|核验记录|实测记录|实测结果|复验记录|交互稳定性复验/.test(heading)
    || columns.some(c => /^(?:观察结果|调整前观察|.*验收与实测)$/.test(c))
  const decision = main && (/决定|决策|确认边界/.test(heading) || /^\*\*[^*]{1,80}决定/.test(original))
  const basis = main && (/依据|采用版本|材料来源|调研来源|原始反馈|来源与|参考资料/.test(heading) ||
    /^(来源|依据|材料)$/.test(columns[0] ?? ''))
  if (!report && !decision && !basis) return
  if (!writeback && !report && !decision && /^(?:AC-|FR-|AV-AC)/.test(cells[0] ?? '') && !columns.includes('适用条款')) return
  if (/^(?:FR-|AC-|AV-AC)/.test(heading) || columns.some(c => /^(对应需求|验收编号|实测结果|实际观察)$/.test(c))) return
  const field = (key: string) => cells[columns.indexOf(key)]?.trim()
  const labels = (field('适用条款') ?? field('条款') ?? (writeback ? cells[0] : '') ?? '').replaceAll('`', '').split(/[、，,\s]+/).filter(Boolean)
  const omitted = excludedClauses(original)
  const clauses = (main || owned) && labels.every(id => clauseId.test(id))
    ? labels.filter(id => !omitted.has(id)) : []
  const kind = report ? '报告原文' : decision ? '正文记载' : '引用材料'
  const source = path + ' · ' + (heading ? heading + ' · ' : '') + '第 ' + (start + 1) + ' 行'
  const observation = cells.length ? cells.map((cell, i) => columns[i] + ' · ' + cell).join('\n') : original
  const title = (cells[0] || original.split('\n')[0] || heading).replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*`]/g, '')
  view.evidence.push({
    id: 'quote:' + sha256(JSON.stringify([path, main ? view.version : undefined, start, original])), kind, source, clauses, original,
    stages: [report ? 'verification' : decision ? 'spec' : 'research'], title: title.slice(0, 56),
    observation, version: main ? view.version : undefined,
    limits: report ? '仅可回看原文。请核实归属、实见与模拟条件，未计作实测。'
      : decision ? '仅为正文记载。决定人、时间、适用版本与认可范围须按原始答复分别核实。'
        : '按原文核对采用范围，引用不代表认可或实测。',
  })
}

export function readObservations(view: SpecReader, text: string, path: string): string[] {
  const blocks: string[] = []
  if (path !== view.sourcePath && !view.inline?.some(item => item.path === path && item.kind === 'interaction')
    && !/实测|实际观察|观察结果|复验|核验|报告|测试记录|yss-evidence/.test(text)) return blocks
  let section = ''
  let missingOwner = 0
  const lines = text.split(/\r?\n/)
  const tokens = markdown.parse(text, {})
  const mention = mentionCollector(view, path, text, lines, tokens)
  let exampleLevel = 0
  let caption = false
  for (const [index, token] of tokens.entries()) {
    if (!token.map) continue
    if (token.level !== 0) {
      if (!exampleLevel && !caption && token.type === 'paragraph_open') {
        const body = tokens[index + 1]?.content.trim() ?? ''
        if (!example.test(body)) mention?.(token.map[0], token.map[1], section, body)
      }
      continue
    }
    if (token.type === 'heading_open') {
      const level = Number(token.tag.slice(1))
      if (level <= exampleLevel) exampleLevel = 0
      section = tokens[index + 1]?.content.trim() ?? ''
      if (!exampleLevel && example.test(section)) exampleLevel = level
      caption = false
      continue
    }
    if (token.type === 'paragraph_open') {
      const body = tokens[index + 1]?.content.trim() ?? ''
      caption = example.test(body)
      if (!caption && !exampleLevel) {
        quotation(view, path, section, token.map[0], body)
        mention?.(token.map[0], token.map[1], section, body)
      }
      continue
    }
    if (exampleLevel || caption) { caption = false; continue }
    const [start, end] = token.map
    if (token.type === 'fence' && token.info.trim() === 'yss-evidence') {
      const closing = lines[end - 1]?.trim() ?? ''
      if (closing.startsWith(token.markup) && /^[\x60~]+$/.test(closing)) blocks.push(token.content)
      continue
    }
    if (token.type !== 'table_open') continue
    const heading = lines[start]!.trim()
    const headers = splitTableRow(heading) ?? []
    const observationIndex = headers.findIndex(h => h === '实测结果' || h === '实际观察')
    if (!headers.length || new Set(headers).size !== headers.length) continue
    for (let i = start + 2; i < end; i++) {
      const line = lines[i]!.trim()
      if (line.includes('<!--') || line.includes('-->')) continue
      const cells = splitTableRow(line)
      if (!cells || cells.length !== headers.length) continue
      const ownership = tableOwnership(view, headers, cells)
      if (ownership === 'foreign') continue
      const owned = ownership === 'own'
      const clue = (direct?: string[]) => mention?.(i, i + 1, section, line, headers, cells, direct, owned)
      if (observationIndex < 0) {
        const before = view.evidence.length
        quotation(view, path, section, i, heading + '\n' + line, headers, cells, owned)
        clue(view.evidence[before]?.clauses)
        continue
      }
      const field = (key: string) => cells[headers.indexOf(key)]?.trim() || undefined
      const stage = stages.get(field('阶段') ?? (headers[observationIndex] === '实测结果' ? '验证' : ''))
      const observation = cells[observationIndex]!
      if (!stage || !observation || unobserved(observation)) { clue(); continue }
      const labels = field('条款') ?? field('AC') ?? field('验收编号') ?? ''
      const omitted = excludedClauses(line)
      const clauses = labels.split(/[、，,\s]+/).map(s => s.replaceAll('\x60', '')).filter(id => id && !omitted.has(id))
      if (clauses.some(c => !clauseId.test(c)) || (!clauses.length && !field('场景'))) { clue(); continue }
      // Ordinary review tables also use “实际观察”. Only report missing ownership
      // when the row would otherwise qualify as direct evidence.
      if (path !== view.sourcePath && !owned) {
        clue()
        if (!/(?:^|[-/])spec\.md$/i.test(path)) missingOwner ||= i + 1
        continue
      }
      clue(clauses)
      const source = path + ' · 第 ' + (i + 1) + ' 行'
      view.evidence.push({
        id: 'row:' + sha256(JSON.stringify([path, heading, line])), stages: [stage],
        kind: '原文记载', source, observation, clauses, version: field('版本'), environment: field('环境'),
        action: field('操作'), scenario: field('场景'), actor: field('提供者'), at: field('时间'), limits: field('限制'),
        original: heading + '\n' + line,
      })
    }
  }
  if (missingOwner) view.notices.push(path + ' · 第 ' + missingOwner + ' 行等记录缺少规格归属，不计作直接证据。')
  return blocks
}
