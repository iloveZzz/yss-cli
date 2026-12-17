import { z } from 'zod'
import { getDefaultAgentRuntimeRegistry } from '../../agent-runtime/index.js'
import {
  roundInputSchema,
  type DeliveryScope,
  type ResolvedTarget,
  type StoredDeliveryTask,
  type StoredFrozenSnapshot,
} from './bot-delivery-types.js'
import { formatSkillPointerIndexBlock as formatSkillPointerIndex } from '../../../kernel/runtime/skill-pointer-format.js'

export function buildRoundPrompt(options: {
  task: StoredDeliveryTask
  scope: DeliveryScope
  target: ResolvedTarget
  input: z.infer<typeof roundInputSchema>
  specMarkdown: string
  frozenId: string | null
  frozenSnapshot?: StoredFrozenSnapshot | null
  /** GAP-03: Local project shared facts (resident + topic-recalled, strictly isolated by target.projectId). */
  projectFacts?: Array<{ topic: string, text: string }>
  /** FR-08: Fenced Git repo project facts (`CONTEXT.md` + `docs/project-facts.md`, read-only). */
  repoFactsBlock?: string | null
  /** FR-05.2: Fenced 48h project-layer Recent Work brief. */
  recentWorkBrief?: string | null
  /** FR-02.2: Enabled skills lightweight pointer index (read on demand via `read_skill`). */
  skillIndex?: Array<{ id: string, name: string, description: string, source: string }>
}): string {
  const { task, scope, target, input, specMarkdown, frozenId, frozenSnapshot } = options
  const lines: string[] = [
    `# Bot 工程交付轮次（${input.role === 'review' ? '只读独立核对' : input.edit ? '隔离实现' : '只读探索核对'}）`,
    `- Spec：${task.source.title} (${task.source.specId}, version=${task.source.version})`,
    `- 交付目标：${scope.draft.goal}`,
    `- 预期产物：${scope.draft.deliverable}`,
    `- 目标工程：${target.projectId}（基线提交：${target.checkout.expectedHead}）`,
    target.paths.length
      ? `- 允许路径范围：\n${target.paths.map(p => `  - ${p}`).join('\n')}`
      : '- 允许路径范围：当前工程全部非受保护文件',
    '',
    '## 选定验收条目（AC-*）',
    ...scope.items.map(item => `- ${item.id} [${item.mandatory ? '必验' : '可选'}${item.independentReview ? ' / 需独立核对' : ''}]: ${item.text}`),
  ]

  if (target.instruction.trim()) {
    lines.push('', '## 助手角色指令', target.instruction.trim())
  }
  if (options.projectFacts?.length) {
    lines.push(
      '',
      '## 项目只读共享事实（本机确认 · 仅适用当前工程）',
      ...options.projectFacts.map((f, idx) => `${idx + 1}. [${f.topic}] ${f.text}`),
    )
  }
  if (options.repoFactsBlock) {
    lines.push('', '## 随仓受控工程事实（只读）', options.repoFactsBlock)
  }
  if (options.recentWorkBrief) {
    lines.push('', '## 本工程 48h 近期交付工作简报（仅作背景参考）', options.recentWorkBrief)
  }
  const skillIndexText = options.skillIndex?.length ? formatSkillPointerIndex(options.skillIndex) : null
  if (skillIndexText) {
    lines.push('', skillIndexText)
  }
  lines.push(
    '',
    '## 受控只读检索工具',
    getDefaultAgentRuntimeRegistry().formatToolHint(target.runtimeHost ?? 'dsh', 'delivery_search_readonly'),
  )
  if (input.role === 'review') {
    lines.push(
      '',
      '## 只读核对要求',
      `- 待核对冻结版本：${frozenId ?? '当前候选版本'}${frozenSnapshot ? `（digest=${frozenSnapshot.version.digest.slice(0, 12)}）` : ''}`,
      scope.draft.reviewQuestion ? `- 核对重点问题：${scope.draft.reviewQuestion}` : '',
      '- 你只能使用 `mcp__yss__list_files` / `mcp__yss__read` 读取目标核对工程允许范围内的文件，不得改写工作区。请给出明确结论与逐条依据。',
    )
    if (frozenSnapshot) {
      lines.push(
        '',
        '## 实现仓已冻结候选差异摘要',
        ...frozenSnapshot.changes.map(c => `- ${c.path} (before=${c.before ? c.before.slice(0, 8) : 'added'}, after=${c.after ? c.after.slice(0, 12) : 'removed'})`),
      )
      if (typeof frozenSnapshot.diffText === 'string' && frozenSnapshot.diffText.trim()) {
        lines.push('', '```diff', frozenSnapshot.diffText.slice(0, 48 * 1024), '```')
      }
    }
  } else {
    lines.push(
      '',
      '## 隔离实现约束',
      getDefaultAgentRuntimeRegistry().formatToolHint(
        target.runtimeHost ?? 'dsh',
        input.edit ? 'delivery_writable' : 'delivery_readonly',
      ),
    )
  }
  if (input.inspect?.length) {
    lines.push(
      '', '## 本轮验收清单', '仅处理以下编号：' + input.inspect.join('、'),
      input.edit ? '根据实际问题完成获准的修改，列出变更、重放方式和仍需验证的事项。'
        : '仅核对现有实现和可查依据，不改动文件。若需要操作环境，请给出具体缺失条件。',
      '每项分别输出一行 YSS_CHECK 后跟 JSON。示例：',
      'YSS_CHECK {"item":"' + input.inspect[0] + '","result":"needsTest","observation":"实现位置、核对结果和下一步实测操作"}',
      'result 仅使用 issue（疑似问题）、needsTest（待实测）、experience（待体验）、blocked（缺少条件）。',
      '代码分析、已有描述和测试命令退出成功均不可直接判为验收通过，实测由工作台另行核对。',
    )
  }
  if (input.note.trim()) {
    lines.push('', '## 本轮操作者指令', input.note.trim())
  }
  if (input.materials.length) {
    lines.push('', '## 附带材料', ...input.materials.map(m => `- ${m}`))
  }
  if (specMarkdown.trim()) {
    lines.push('', '## Spec 正文参考', specMarkdown.slice(0, 32 * 1024))
  }
  return lines.filter(Boolean).join('\n')
}

