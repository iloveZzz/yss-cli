import { z } from 'zod'
import {
  roundInputSchema,
  type DeliveryScope,
  type ResolvedTarget,
  type StoredDeliveryTask,
  type StoredFrozenSnapshot,
} from './bot-delivery-types.js'

export function buildRoundPrompt(options: {
  task: StoredDeliveryTask
  scope: DeliveryScope
  target: ResolvedTarget
  input: z.infer<typeof roundInputSchema>
  specMarkdown: string
  frozenId: string | null
  frozenSnapshot?: StoredFrozenSnapshot | null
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
      input.edit
        ? (target.runtimeHost === 'pi'
            ? '- 工作区已启用隔离模式，所有文件读写必须通过 `list_files` / `read` / `edit` / `write` 工具完成。'
            : '- 工作区已启用隔离模式，所有文件读写必须通过 `mcp__yss__list_files` / `mcp__yss__read` / `mcp__yss__edit` / `mcp__yss__write` MCP 工具完成。')
        : (target.runtimeHost === 'pi'
            ? '- 本轮为只读模式，仅允许使用 `list_files` / `read` 读取文件，禁止修改工作区。'
            : '- 本轮为只读模式，仅允许使用 `mcp__yss__list_files` / `mcp__yss__read` 读取文件，禁止修改工作区。'),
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

