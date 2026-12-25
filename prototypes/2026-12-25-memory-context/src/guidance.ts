// Offline demonstration of the local selection rules. No host, saved history or model calls.
import {
  topicMatches,
  contrastReason,
  missingScope,
} from '../../../workbench-node/src/kernel/runtime/memory-chinese'
import { always, type Row } from './demo'

const encoder = new TextEncoder()
export function terms(value: string) {
  return [
    ...new Set(
      value
        .split(/[,，]/)
        .map((x) => x.trim())
        .filter(Boolean),
    ),
  ]
}

export function capacity(rows: Row[], project: string) {
  const saved = rows.filter((x) => x.kind === '个人记忆' && !['已停用', '已替代', '待确认'].includes(x.state))
  const pinned = saved.filter((x) => x.use === always && (x.scope === '助手通用' || x.project === project))
  const lines = pinned.reduce((n, r) => n + r.body.trim().split(/\r?\n/).length, 0)
  const bytes = pinned.reduce((n, r) => n + encoder.encode(r.body.trim()).length, 0)
  return {
    count: saved.length,
    pinned,
    lines,
    bytes,
    warning: lines >= 160 || bytes >= 24576 * 0.8,
    exceeded: lines > 200 || bytes > 24576 || saved.length > 64,
  }
}

export function validate(rows: Row[], row: Row) {
  if ([...row.body.trim()].length > 500 || row.body.trim().split(/\r?\n/).length > 4)
    return '个人记忆最多 500 字、4 行。原文已保留，请精简。'
  if (row.topic.length > 64) return '专题最多 64 个字符。'
  const aliases = terms(row.aliases),
    paths = terms(row.paths)
  if (
    aliases.length > 16 ||
    paths.length > 16 ||
    aliases.some((x) => x.length > 64) ||
    paths.some((x) => x.length > 200)
  )
    return '别名、路径各限 16 项，单个别名最多 64 字符，路径最多 200 字符。'
  if (row.use !== always && !row.topic.trim() && !aliases.length && !paths.length)
    return '请填写专题、别名或路径，便于在需要时找到这条记忆。'
  const active = rows.filter(
    (x) =>
      x.id !== row.id &&
      x.id !== row.old &&
      x.kind === '个人记忆' &&
      x.who === row.who &&
      !['已停用', '已替代', '待确认'].includes(x.state),
  )
  if (
    active.some(
      (x) =>
        x.scope === row.scope &&
        (row.scope === '助手通用' || x.project === row.project) &&
        x.body.trim() === row.body.trim(),
    )
  )
    return '此范围已有相同内容，请核对原记忆。'
  const next = [...active, { ...row, state: '有效' }]
  if ([...new Set(next.map((x) => x.project))].some((project) => capacity(next, project).exceeded))
    return '保存后将超过记忆名额或常驻容量，请先归档或改为相关时使用。'
  return ''
}

export type Result = { row: Row; group: '常驻' | '匹配' | '未选'; why: string }
function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function match(r: Row, q: string) {
  if (r.topic && r.topic !== '默认' && topicMatches(q, r.topic)) return '专题「' + r.topic + '」'
  const alias = terms(r.aliases).find((x) => x.length >= 2 && topicMatches(q, x))
  if (alias) return '别名「' + alias + '」'
  // Same token boundaries as the workbench matcher, including Windows separators.
  const path = terms(r.paths)
    .map((x) => x.normalize('NFKC').replace(/^\/+|\/+$/g, ''))
    .find(
      (prefix) =>
        prefix.length >= 2 &&
        new RegExp(
          '(?:^|[/\\s\\x60"\'‘“(（:：])' +
            escapeRegExp(prefix.replace(/\\/g, '/')) +
            '(?=$|[/\\s\\x60"\'’”）)、，。,:：])',
          'iu',
        ).test(q.replace(/\\/g, '/')),
    )
  return path ? '路径「' + path + '」' : ''
}
export function preview(rows: Row[], input: string, mode: string, read: boolean, skip: number[]) {
  const messages: Result[] = []
  const prompt = input.trim().normalize('NFKC').toLowerCase()
  const hits: { row: Row; why: string }[] = []
  const seen = new Set<string>()
  let bytes = 0,
    count = 0
  for (const row of rows) {
    if (row.kind === '个人记忆' && !read) continue
    const omit = (why: string) => messages.push({ row, group: '未选', why })
    if (row.state === '待确认' || row.state === '待复核') {
      omit(row.state + '，核对前暂停')
      continue
    }
    if (row.state !== '有效') continue

    if (skip.includes(row.id)) {
      omit('已从下一轮排除')
      continue
    }
    if (row.kind === '工作经验') {
      omit('需主动检索并核验适用环境')
      continue
    }
    if (row.use === always) {
      messages.push({ row, group: '常驻', why: row.scope + ' · 始终使用' })
      continue
    }
    if (mode === '精简') {
      omit(row.kind === '个人记忆' ? '精简模式不带动态记忆' : '精简模式仅主动查询')
      continue
    }
    const why = match(row, prompt)
    if (!why) {
      omit('未匹配专题、别名或路径')
      continue
    }
    hits.push({ row, why })
  }
  // Demo rows have no replacement, decision or verification-date priorities.
  hits.sort(
    (a, b) =>
      Number(a.why.startsWith('别名')) - Number(b.why.startsWith('别名')) ||
      String(a.row.id).localeCompare(String(b.row.id)),
  )
  for (const { row, why } of hits) {
    const omit = (why: string) => messages.push({ row, group: '未选', why })
    if (row.body.split(/[，。；;\n]/u).some((c) => contrastReason(input, c) || missingScope(input, c))) {
      omit('适用条件不符或不完整')
      continue
    }
    const key = row.body.trim().normalize('NFKC').replace(/\s+/g, ' ')
    const size = encoder.encode('1. [' + row.topic + '] ' + row.body + '\n').length
    if (seen.has(key)) {
      omit('内容重复')
      continue
    }
    if (count >= 8 || bytes + size > 12288) {
      omit(count >= 8 ? '达到 8 条上限' : '超出 12 KiB 专题容量')
      continue
    }
    messages.push({ row, group: '匹配', why })
    count++
    seen.add(key)
    bytes += size
  }
  return { messages, bytes, count }
}
