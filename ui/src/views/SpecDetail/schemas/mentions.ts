import type { Evidence, Reader, SourceMention } from '@/services/spec-reader'
import { groupOf, titleOf, type Question } from './playbook'

const labels = { observation: '观察原文', reference: '正文提及', navigation: '页面索引', expected: '操作与预期' }

export function mentionKind(row: SourceMention, clause: string) {
  if (row.excluded?.includes(clause)) return '明确排除'
  return labels[row.kind]
}

export function forQuestion(row: SourceMention, question?: Question) {
  if (question === 'prototype') return row.interaction
  if (question === 'agreement') return /约定|依据|决[策定]|确认/.test(row.heading)
  if (question === 'basis') return row.kind === 'reference'
  if (question === 'tests') return row.kind === 'observation' || row.kind === 'expected' || !!row.excluded?.length
  return true
}

export function mentionTitle(row: SourceMention) {
  return row.scenario?.split('。')[0] || row.heading || row.excerpt.slice(0, 45)
}

const order = { observation: 0, expected: 1, reference: 2, navigation: 3 }
export function locations(doc: Reader, clause: string) {
  return (doc.mentions ?? []).filter(m => !clause || m.clauses.includes(clause))
    .sort((a,b) => order[a.kind] - order[b.kind])
}

// This projection is local to the directory. Never add mentions to the evidence array.
export function directoryEntry(row: SourceMention, clause: string): Evidence {
  const excluded = !!row.excluded?.includes(clause)
  return {
    id: row.id, title: excluded ? clause + ' 未覆盖' : mentionTitle(row), kind: '原文线索', stages: [], clauses: row.clauses,
    environment: row.environment, observation: excluded ? '原文明确排除此条款，请核对原句中的适用范围。' : row.excerpt,
    action: mentionKind(row, clause),
    source: [row.sourceRef, row.heading, '第 ' + row.lineStart + ' 行'].filter(Boolean).join(' · '),
    limits: row.excluded?.length ? '未覆盖 ' + row.excluded.join('、') : '仅供核对原句，未计作实测。',
  }
}

export function environmentOf(row: Evidence) {
  const env = row.environment?.trim() || ''
  if (groupOf(row) === '原型样例') return '原型演示'
  if (/模拟|原型|虚构|mock/i.test([env,row.kind,row.limits].join(' '))) return '模拟'
  if (/真实环境|真机|生产环境|真实设备/.test(env) && !/非|未|待|不|无|没有|尚缺|计划/.test(env)) return '真实环境'
  return env || '环境未注明'
}

// A prompt describing an error is not a failed run. Only compare explicit
// outcomes of a named scenario, never loose keywords in unrelated excerpts.
function outcome(observation: string) {
  const value = observation.replace(/[`*_]/g, '').trim()
  const status = value.match(/^(?:(?:测试|实测|验证|复验|结果|保存|提交|执行|操作|登录|创建|新增|更新|删除)[：:\s]*)*(未通过|失败|不符合预期|通过|成功|符合预期|已修复|已恢复)(?:$|[\s，。,、:：·（(！!])/)
  if (!status) return
  return /^(未通过|失败|不符合预期)$/.test(status[1]!) ? 'failed' : 'passed'
}

type Entry = { item: Evidence; title: string; label: string }

export function scenarioSummary(doc: Reader, id: string) {
  const primary: Entry[] = []
  const repeats: Entry[] = []
  const seen = new Set<string>()
  const results = new Map<string, { failed?: Entry; passed?: Entry }>()
  let pair: Entry[] | undefined
  let real = false
  function add(entry: Entry, scenario?: string, action?: string) {
    const key = JSON.stringify([scenario, action])
    if ((scenario || action) && seen.has(key)) repeats.push(entry)
    else primary.push(entry)
    seen.add(key)
    const topic = scenario || action
    if (!topic || pair) return
    const status = outcome(entry.item.observation)
    if (!status) return
    const group = results.get(topic) ?? {}
    group[status] ??= entry
    results.set(topic, group)
    if (group.failed && group.passed) pair = [group.failed, group.passed]
  }
  for (const item of doc.evidence) {
    if (!item.clauses.includes(id)) continue
    const group = groupOf(item)
    if (group !== '实测记录' && !(group === '原型样例' && item.action && !/静态|图片/.test(item.kind ?? ''))) continue
    const label = environmentOf(item)
    if (group === '实测记录' && label === '真实环境' && item.action?.trim() && item.version?.trim()) real = true
    add({ item, title: titleOf(item), label }, item.scenario, item.action)
  }
  const all = locations(doc,id)
  for (const row of all) {
    if (row.kind !== 'observation' || row.excluded?.includes(id)) continue
    add({ item: directoryEntry(row,id), title: mentionTitle(row), label: row.environment || '环境未注明' }, row.scenario)
  }
  if (!primary.length) {
    for (const row of all.filter(m => m.kind !== 'navigation').slice(0,2)) {
      const item = directoryEntry(row,id)
      primary.push({ item, title: titleOf(item), label: mentionKind(row,id) })
    }
  }
  return { different: !!pair, items: pair ?? [...primary, ...repeats].slice(0, 2), real }
}
