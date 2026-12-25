import { BookOpen, Boxes, FileImage, FileText, FlaskConical, MessageSquareQuote, MessagesSquare, MonitorPlay, Quote, RotateCw } from '@lucide/vue'
import { matchesReaderText, unobserved } from '@yss/protocol/spec-reader'
import type { Evidence, ReaderResource } from '@/services/spec-reader'
import research from '../components/art/research.svg?inline'
import analysis from '../components/art/analysis.svg?inline'
import spec from '../components/art/spec.svg?inline'
import prototype from '../components/art/prototype.svg?inline'
import verify from '../components/art/verify.svg?inline'
import note from '../components/art/note.svg?inline'
import deliver from '../components/art/deliver.svg?inline'
import code from '../components/art/code.svg?inline'
import handoff from '../components/art/handoff.svg?inline'

export const groups = {
  来源与样本: research, 条款原文: spec, 业务决定: analysis, 原型样例: prototype,
  实测记录: verify, 报告原文: spec, 体验意见: note, 版本记录: deliver, 原文线索: research,
}
export type Group = keyof typeof groups
export const categories = Object.keys(groups) as Group[]
export const questions = {
  basis: { label: '查依据', hint: '这个说法从哪里来？', icon: research, groups: ['来源与样本'] },
  agreement: { label: '核对约定', hint: '谁认可了哪些条款？', icon: spec, groups: ['条款原文', '业务决定'] },
  prototype: { label: '看原型', hint: '去哪里试用原型？', icon: prototype, groups: ['原型样例'] },
  tests: { label: '查实测', hint: '当时的结果如何？', icon: verify, groups: ['实测记录', '报告原文', '体验意见'] },
} satisfies Record<string, {label: string; hint: string; icon: string; groups: Group[]}>
export type Question = keyof typeof questions
export const keys = Object.keys(questions) as Question[]

export function groupOf(item: Evidence): Group {
  const kind = item.kind?.replace(/^原件标注 · /, '') ?? ''
  const stages = item.stages
  if (item.id.startsWith('mention:') && item.kind === '原文线索') return '原文线索'
  if (item.kind === '报告原文') return '报告原文'
  if (/^(原签收意见|本机验收回执|验收人意见|体验意见|acceptance)$/.test(kind)) return '体验意见'
  if (/^(原答复|业务决定|条款决定|整稿决定|原决定|decision)$/.test(kind)) return '业务决定'
  if (/^(建议|分析建议|反馈|访谈|反例|普通意见)$/.test(kind)) return '来源与样本'
  if (/^(提交|改动|发送凭据|接收回执|发布记录|部署|交付回执)$/.test(kind)) return '版本记录'
  if (stages.includes('prototype') || /^(静态参考图|交互演示|原型|模拟演示)$/.test(kind)) return '原型样例'
  if (stages.includes('verification')) {
    return unobserved(item.observation) ? '报告原文' : '实测记录'
  }
  if (stages.includes('spec')) return '条款原文'
  if (stages.some(key => ['delivery', 'implementation', 'handoff'].includes(key))) return '版本记录'
  return '来源与样本'
}

const symbols = {
  来源与样本: Quote, 条款原文: BookOpen, 业务决定: MessagesSquare, 原型样例: MonitorPlay,
  实测记录: FlaskConical, 报告原文: FileText, 体验意见: MessageSquareQuote, 版本记录: Boxes, 原文线索: Quote,
}
export function kindOf(item: Evidence) {
  return item.kind?.replace(/^原件标注 · /, '') || groupOf(item)
}
export function symbolFor(item: Evidence) {
  const kind = kindOf(item)
  if (/^(静态参考图|图片)$/.test(kind)) return FileImage
  if (/^(模拟|模拟测试|CI)$/.test(kind)) return FileText
  if (kind === '复验') return RotateCw
  return symbols[groupOf(item)]
}

export function artFor(item: Evidence) {
  const group = groupOf(item)
  if (group === '版本记录') {
    if (item.stages.includes('implementation')) return code
    if (item.stages.includes('handoff')) return handoff
  }
  return groups[group]
}
export function shortVersion(value?: string) {
  return value?.replace(/\b[a-f0-9]{32,64}\b/gi, hash => hash.slice(0, 10)) || '未注明版本'
}
export function titleOf(item: Evidence) {
  if (item.scenario) return item.scenario
  if (item.title) return item.title
  if (item.action && item.action.length < 72) return item.action
  const first = shortVersion(item.observation.split(/[。\n]/)[0]).trim()
  return first.length > 46 ? first.slice(0, 46) + '…' : first || item.kind || groupOf(item)
}
export function match(item: Evidence, keyword: string) {
  return !keyword || matchesReaderText([item.title, item.scenario, item.kind, item.source, item.action, item.observation, item.version,
    item.at, item.actor, item.target, item.environment, item.limits, ...item.clauses, groupOf(item)]
    .join(' '), keyword)
}
export function forClause(links: ReaderResource[] | undefined, id: string) {
  return links?.filter(link => !id || link.clauses?.includes(id)) ?? []
}
