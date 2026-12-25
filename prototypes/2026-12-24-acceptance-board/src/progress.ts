import type { Pilot } from './pilot'
import { observations, type AC, type Task } from './model'
import { lead, phase, progress, type Action } from './team'
export const scopeStates = ['有在办', '本版未关联', '工作已结束', '本期移出']
const types: Record<string, string> = {
  配置: '配置与派发',
  授权: '配置与派发',
  复审: '审阅',
  候选审阅: '审阅',
  业务澄清: '决策与答复',
  业务验收: '业务验收',
  验收退回: '业务验收',
  个人提醒: '个人提醒',
}
export function category(a: Action) {
  return types[a.kind] || '执行异常'
}
const verbs: Record<string, string> = {
  配置: '去配置',
  授权: '核对授权',
  复审: '去复审',
  候选审阅: '去审阅',
  业务澄清: '去答复',
  业务验收: '去验收',
  验收退回: '补充材料',
  执行异常: '选接手人',
  修复确认: '确认修复',
  回执核对: '补回执',
}
export function verb(a: Action) {
  return a.done ? '查看记录' : verbs[a.kind] || '去核实'
}
export function summary(a: AC, links: Task[], p: Pilot) {
  if (a.excluded) return '已裁剪或延后，仅供查阅'
  if (!links.length) return observations[a.id] ? '有原文线索，待关联工作' : ''
  if (['AC-MUI-19', 'AC-MUI-33'].includes(a.id)) {
    return {
      vacant: '首测失败 · 林舟待配置审查 Bot',
      ready: '首测失败 · 林舟待授权派发',
      running: '首测失败 · 等待独立审查',
      findings: '首测失败 · #51 修复中',
      fixed: 'M2 待独立复审',
      reviewed: '顾言待复测 M2',
      done: {
        none: '复测通过 · 未送验',
        pending: '复测通过 · 待苏晴验收',
        returned: '验收退回 · 待林舟补充',
        accepted: '补建分支已确认',
      }[p.sign],
    }[p.step]
  }
  if (links.some((t) => t.id === 28)) return p.reviewed ? '候选已审阅 · 未写回' : '候选未写回 · 待林舟审阅'
  const open = links.filter((t) => phase(t) !== 4)
  const next =
    open.find((t) => phase(t) === 3) ||
    open.find((t) => t.id === 32) ||
    open.find((t) => t.parent) ||
    open.at(-1)
  if (next?.id === 21 && p.incident === 'review') return '两次执行异常 · 林舟待核实'
  if (next?.id === 32 && !p.request.receipt && p.request.open && p.request.permitted)
    return '等待' + (p.request.assignee === 'tester' ? '顾言' : '苏晴') + '确认复测顺序'
  return next ? lead(next) + ' · ' + progress(next) : '工作已结束，查看验收依据'
}
