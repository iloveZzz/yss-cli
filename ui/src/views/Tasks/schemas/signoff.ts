import { branchKey, type Signoff } from '@/services/acceptance-board'
export function scopeIssue(items: Signoff[], clauses: string[]) {
  if (!items.length) return '请添加必须签收的场景'
  if (items.some((i) => !i.branch.trim() || !i.clauses.length)) return '请填写每个场景并选择对应验收条件'
  if (items.some((i) => i.clauses.some((id) => !clauses.includes(id)))) return '请重新核实签收范围'
  return new Set(items.map(branchKey)).size === items.length ? '' : '签收场景与条款重复'
}
