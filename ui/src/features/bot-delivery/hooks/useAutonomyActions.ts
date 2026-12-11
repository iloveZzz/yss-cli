import type { BotHandoffSections } from '@/services/workbench-bots'
import type { MandateStatus, StoredTriageItem } from '@/services/workbench-autonomy'

export const MANDATE_STATUS_LABELS: Readonly<Record<MandateStatus, string>> = {
  queued: '排队等待',
  running: '有界自驱中',
  suspended: '挂起待处置',
  paused: '重启已暂停',
  revoking: '撤权封闭中',
  revoking_paused: '撤权中断待核实',
  frozen: '已冻结',
  auto_review: '自动只读核对中',
  ready_accept: '待人工验收',
  superseded: '已被新修订替代',
  manual_handoff: '已回归手工',
  terminated: '已终结',
}

export const TRIAGE_VERDICT_LABELS: Readonly<Record<StoredTriageItem['verdict'], string>> = {
  in_spec: 'Spec 内缺陷（可导草稿）',
  out_of_spec: '超范围 / 需修 Spec',
  insufficient_info: '信息不足待核实',
}

export const HANDOFF_FIELD_DEFS: ReadonlyArray<{ key: keyof BotHandoffSections; label: string; hint: string }> = [
  { key: 'goalAndStage', label: '任务目标与当前阶段', hint: '明确交接终点与当前进展' },
  { key: 'confirmedDecisions', label: '已确认的业务决策与口径', hint: '新修订须直接沿用的共识' },
  { key: 'filesAndState', label: '涉及文件路径与当前状态', hint: '候选工作树、修改与验证现状' },
  { key: 'excludedAttempts', label: '已尝试并排除的方案及原因', hint: '避免新修订重复踩坑' },
  { key: 'pendingConstraints', label: '必须保留的未决约束与红线', hint: '路径白名单与验证境界' },
  { key: 'nextSteps', label: '推荐的下一步动作', hint: '干净续跑首轮即可执行' },
]

export function splitLines(text: string): string[] {
  return text.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
}

export function toggleList(list: string[], id: string): void {
  const idx = list.indexOf(id)
  if (idx >= 0) list.splice(idx, 1)
  else list.push(id)
}

export async function computeRepoDigest(platform: string, origin: string, slug: string): Promise<string> {
  const key = `${platform}:${origin.replace(/\/+$/, '')}:${platform === 'github' ? slug.toLowerCase() : slug}`
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key))
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('')
}

export function renderHandoffMarkdown(sections: BotHandoffSections): string | null {
  const parts = HANDOFF_FIELD_DEFS
    .map(def => {
      const value = sections[def.key].trim()
      return value ? `# ${def.label}\n${value}` : ''
    })
    .filter(Boolean)
  return parts.length > 0 ? parts.join('\n\n') : null
}

export function useAutonomyActions() {
  return {
    statusLabels: MANDATE_STATUS_LABELS,
    verdictLabels: TRIAGE_VERDICT_LABELS,
    handoffFieldDefs: HANDOFF_FIELD_DEFS,
    splitLines,
    toggleList,
    computeRepoDigest,
    renderHandoffMarkdown,
  }
}
