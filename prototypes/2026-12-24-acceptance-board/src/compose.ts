import { byId, digest } from './model'
import { presets } from './team'

export const templates = {
  check: {
    label: '核对材料',
    goal: '核对已有验证材料，找出仍缺少依据的验收分支。',
    output: '逐条列出已有证据、未覆盖分支和待确认的问题。',
  },
  verify: {
    label: '只读复验',
    goal: '复验所选条款，对照原有结果记录差异。',
    output: '逐条记录前提、预期、实际结果及可回查的证据。',
  },
  compare: {
    label: '对比差异',
    goal: '对比本版条款与已有实现说明，核对行为差异。',
    output: '列出差异、影响范围、引用位置和建议复核项。',
  },
  custom: { label: '自定义', goal: '', output: '' },
}
export type Purpose = keyof typeof templates
export function freshDraft() {
  return { preview: true, purpose: 'check' as Purpose, variants: structuredClone(templates) }
}
export type Draft = ReturnType<typeof freshDraft>
export function freshIntake(selected: string[], draft?: Draft) {
  const purpose = draft?.purpose || 'verify'
  const item = draft?.variants[purpose] || templates[purpose]
  return {
    goal: selected.length ? item.goal : presets[0],
    output: selected.length ? item.output : '',
    purpose,
    project: '',
    lead: '林舟',
    deferBot: false,
    duty: selected.length ? '联调验证' : '工程核对',
    endpoint: '工程交付',
    branch: '',
    review: false,
    direct: false,
    primary: '',
    draftSource: draft ? draftText(draft, selected) : '',
  }
}
export type IntakeForm = ReturnType<typeof freshIntake>
export const draftKey = (ids: string[]) => digest + '|' + [...ids].sort().join(',')
export const specPath = 'pd-spec · docs/spec/2026-12-21-mobile-mvp/2026-12-21-mobile-mvp-spec.md'
export function reference(ids: string[]) {
  return [
    specPath,
    '正文版本 ' + digest + '，如版本不一致请先核对。',
    ...ids.map((id) => {
      const a = byId(id)
      return id + ' · ' + a.title + '（第 ' + a.line + ' 行） · ' + a.fr.join('、')
    }),
  ].join('\n')
}
export function draftText(draft: Draft, ids: string[]) {
  const item = draft.variants[draft.purpose]
  return [
    '【' + item.label + '】',
    item.goal.trim(),
    '预期成果：' + item.output.trim(),
    '',
    reference(ids),
    '',
    '仅用于沟通，请先确认可读范围。未授权派发、写入或业务签收。',
  ].join('\n')
}
export function unsafeIntent(text: string) {
  return /(?:^|[，。；、\s]|请|并|直接|立即|然后|同时|帮我|需要)(?:实现|修复|开发|提交|发布|推送|部署|写入|修改(?:代码|文件)|自动(?:执行|签收)|确认验收通过)/.test(
    text,
  )
}
