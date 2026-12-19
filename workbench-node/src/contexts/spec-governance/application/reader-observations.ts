import MarkdownIt from 'markdown-it'
import { sha256 } from '../../../protocol.js'
import type { EvidenceStage, SpecReader } from '../../../protocol/spec-reader.js'
import { splitTableRow } from '../domain/spec-clauses-parser.js'

const stages = new Map<string, EvidenceStage>([
  ['调研', 'research'], ['分析', 'analysis'], ['规格', 'spec'], ['原型', 'prototype'],
  ['交接', 'handoff'], ['实施', 'implementation'], ['验证', 'verification'], ['交付', 'delivery'],
])

// Parse blocks only. Recognising HTML here keeps commented examples out of the
// reader. No document HTML is rendered or fetched.
const markdown = new MarkdownIt({ html: true })
const example = /(?:示例|样例|范例)(?:$|[：:（ (·]|数据|格式|记录|说明)|(?:填写|记录|格式|空白)模板$|^examples?\b/i

export function readObservations(view: SpecReader, text: string, path: string): string[] {
  const blocks: string[] = []
  if (!/实测结果|实际观察|yss-evidence/.test(text)) return blocks
  const lines = text.split(/\r?\n/)
  const tokens = markdown.parse(text, {})
  let exampleLevel = 0
  let caption = false
  for (const [index, token] of tokens.entries()) {
    if (token.level !== 0 || !token.map) continue
    if (token.type === 'heading_open') {
      const level = Number(token.tag.slice(1))
      if (level <= exampleLevel) exampleLevel = 0
      if (!exampleLevel && example.test(tokens[index + 1]?.content.trim() ?? '')) exampleLevel = level
      caption = false
      continue
    }
    if (token.type === 'paragraph_open') {
      caption = example.test(tokens[index + 1]?.content.trim() ?? '')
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
    if (observationIndex < 0 || new Set(headers).size !== headers.length) continue
    for (let i = start + 2; i < end; i++) {
      const line = lines[i]!.trim()
      if (line.includes('<!--') || line.includes('-->')) continue
      const cells = splitTableRow(line)
      if (!cells || cells.length !== headers.length) continue
      const field = (key: string) => cells[headers.indexOf(key)]?.trim() || undefined
      if (field('Spec ID') && field('Spec ID') !== view.specId) continue
      if (field('规格路径') && field('规格路径') !== view.sourcePath) continue
      if (path !== view.sourcePath && !field('Spec ID') && !field('规格路径')) continue
      const stage = stages.get(field('阶段') ?? (headers[observationIndex] === '实测结果' ? '验证' : ''))
      const observation = cells[observationIndex]!
      if (!stage || !observation || /^(?:[-—]|未开始|待验|未验证|已完成|进行中|待定|待确认)$/.test(observation)) continue
      const labels = field('条款') ?? field('AC') ?? field('验收编号') ?? ''
      const clauses = labels.split(/[、，,\s]+/).map(s => s.replaceAll('\x60', '')).filter(Boolean)
      if (clauses.some(c => !/^(FR|AC)(-[A-Z0-9]+)+$/.test(c)) || (!clauses.length && !field('场景'))) continue
      const source = path + ' · 第 ' + (i + 1) + ' 行'
      view.evidence.push({
        id: 'row:' + sha256(JSON.stringify([path, heading, line])), stages: [stage],
        kind: '原文记载', source, observation, clauses, version: field('版本'), environment: field('环境'),
        action: field('操作') ?? field('场景'), actor: field('提供者'), at: field('时间'), limits: field('限制'),
        original: heading + '\n' + line,
      })
    }
  }
  return blocks
}
