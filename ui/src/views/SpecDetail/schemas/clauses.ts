import { clauseCells, resolveDocumentLink } from '@/domains/markdown'
import {
  Archive, BookText, CalendarDays, ContactRound, FileInput, FilePenLine, FolderKey, Inbox,
  ListChecks, PhoneCall, ScanSearch, Settings2, UsersRound, Waypoints,
} from '@lucide/vue'
import type { Clause } from '@/services/spec-reader'

export function label(row: Clause) {
  const title = row.title.replace(row.id, '').replace(/^[\s:：、]+/, '')
  return title || row.cells?.find(cell => cell.trim() && !cell.includes(row.id)) || row.id
}

// Decorative hints only. Neither the title nor the icon establishes a relationship.
export function topic(row: Clause) {
  if (!row.id.startsWith('FR-')) return ListChecks
  const name = row.title
  if (/归档|存档/.test(name)) return Archive
  if (/权限|授权|撤权/.test(name)) return FolderKey
  if (/查找|重复|查重|疑似/.test(name)) return ScanSearch
  if (/导入/.test(name)) return FileInput
  if (/接收/.test(name)) return Inbox
  if (/配置|设置/.test(name)) return Settings2
  if (/转移|成员/.test(name)) return UsersRound
  if (/修订|编辑|纠正/.test(name)) return FilePenLine
  if (/时间|历史/.test(name)) return CalendarDays
  if (/交接|关联/.test(name)) return Waypoints
  if (/跟进|提醒/.test(name)) return PhoneCall
  if (/联系人/.test(name)) return ContactRound
  return BookText
}

export function fields(row: Clause) {
  const { headers, cells } = row
  if (!headers || !cells || headers.length !== cells.length) return []
  return headers.map((key, index) => ({ key, value: cells[index]!, index })).filter(({ value, index }) => {
    if (!value.trim()) return false
    if (index > 0) {
      if (/^(对应需求|关联需求|需求编号|覆盖|FR)$/.test(headers[index]!) && row.frRefs?.length) {
        const rest = value.replace(/FR(?:-[A-Z0-9]+)+/g, id => row.frRefs!.includes(id) ? '' : id)
        if (!rest.replace(/[、，,；;\s\x60]/g, '')) return false
      }
      return true
    }
    const compact = (s: string) => s.replace(/[ \x60*：:]/g, '')
    return ![compact(row.id), compact(row.id + label(row))].includes(compact(value))
  })
}

// A detached AC row may have no usable headers. Keep the original column
// numbers, escaped pipes and trailing prose instead of guessing field names.
export function acceptanceFields(row: Clause) {
  if (row.cells && row.headers?.length === row.cells.length) return fields(row)
  const [first = '', ...rest] = row.summary.split('\n')
  const cells = row.cells ?? clauseCells(first)
  if (!cells) return []
  const headers = row.headers?.length === cells.length ? row.headers : cells.map((_, index) => `第 ${index + 1} 列`)
  const columns = fields({ ...row, headers, cells })
    .filter(({ value }) => !row.frRefs?.includes(value.replace(/[`*]/g, '').trim()))
  const tail = rest.join('\n').trim()
  if (tail) columns.push({ key: '续文', value: tail, index: cells.length })
  return columns
}

// Only move a column made entirely of local document citations. A mixed
// paragraph, unsupported target or invalid path stays in the original field.
export function sourceLinks(source: string | undefined, text: string) {
  if (!source || !text.trimStart().startsWith('[')) return []
  const expression = /\[([^\]\n]+)\]\(([^()\s]+)\)/g
  if (text.replace(expression, '').replace(/[\s、，,；;]/g, '')) return []
  try {
    const links = [...text.matchAll(expression)].map(([, title = '', href = '']) =>
      ({ ...resolveDocumentLink(source, href), title }))
    return links.every(link => /\.(md|markdown)$/i.test(link.path)) ? links : []
  } catch { return [] }
}

// Two alternative starting states, an explicit intermediate state and the
// same final operation in both sentences. Never infer a transition by ID.
export function transitions(text: string) {
  const parts = text.split(/[，。；]/).map(s => s.trim()).filter(Boolean)
  const sequence = parts.at(-1)?.match(/^([\p{Script=Han}]{1,10})或([\p{Script=Han}]{1,10})可先([\p{Script=Han}]{2,16})再([\p{Script=Han}]{1,10})$/u)
  const condition = parts.at(-2)?.match(/^仅([\p{Script=Han}]{1,10})可由([\p{Script=Han}]{2,24})$/u)
  if (!sequence || !condition) return
  const [, left = '', right = '', step = '', end = ''] = sequence
  const [, middle = '', performer = ''] = condition
  if (!step.endsWith(middle) || !performer.endsWith(end) || new Set([left, right, middle, end]).size !== 4) return
  const verb = step.slice(0, -middle.length)
  const role = performer.slice(0, -end.length)
  const precondition = parts.slice(0, -2).find(s => s.endsWith(step))
  if (!precondition || !verb || !role || /不|禁止|不得|无需/.test(verb + role + precondition)) return
  const start = parts.slice(0, -2).find(s => s.includes(left) && s.includes(right))
  if (!start) return
  return {
    nodes: [left, right, middle, end],
    labels: [verb, role],
    quotes: [start, start, parts.at(-2), parts.at(-1)],
    precondition,
  }
}
