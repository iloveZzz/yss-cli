export const MAX_SKILL_INDEX_BYTES = 2 * 1024

/** Format lightweight skill pointer index block for prompt injection (FR-02.2, zero context dependencies). */
export function formatSkillPointerIndexBlock(
  skills: ReadonlyArray<{ readonly id: string, readonly name: string, readonly description: string, readonly source: string }>,
  maxBytes = MAX_SKILL_INDEX_BYTES,
): string | null {
  if (!skills.length) return null
  const lines: string[] = [
    '# 启用技能索引（按需读取）',
    '以下为本会话已启用且经核验的技能指针索引；任务匹配时请调用 `read_skill`（或 `mcp__yss__read_skill`）传入 `skillId` 按需读取技能正文，并严守本轮权限边界：',
  ]
  let bytes = Buffer.byteLength(lines.join('\n'), 'utf8')
  let omitted = 0
  for (const s of skills) {
    const desc = s.description ? ` — ${s.description}` : ''
    const line = `- \`${s.id}\` · **${s.name}**（${s.source}）${desc}`
    const lineBytes = Buffer.byteLength(line, 'utf8') + 1
    if (bytes + lineBytes > maxBytes && lines.length > 2) {
      omitted += 1
      continue
    }
    lines.push(line)
    bytes += lineBytes
  }
  if (omitted > 0) {
    lines.push(`- （其余 ${omitted} 项技能因预算上限已省略，仍可按需检索）`)
  }
  return lines.join('\n')
}
