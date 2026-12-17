import type { BotPermission } from '../../../protocol/contracts/bot-access.js'
import type { ModelRow } from '../../../store.js'
import { BOT_REPORT_GUIDANCE, BOT_VISUALIZATION_GUIDANCE, explicitlyRequestsCanvas, wantsNoCanvas } from '../domain/canvas-snapshots.js'

export { PROFILE_INSTRUCTIONS } from '../../../protocol/contracts/bot-profiles.js'

export interface BotFolderScope {
  mode: 'default' | 'selected' | 'blocked'
  directories: Record<string, unknown>
  unavailable: string[]
  reason: string | null
}

export const MAX_SKILL_INDEX_BYTES = 8 * 1024

export interface MemoryContextBudgetConfig {
  readonly coreMaxBytes?: number
  readonly recallMaxBytes?: number
  readonly archivalMaxBytes?: number
  readonly skillIndexMaxBytes?: number
}

export interface MemoryContextCompileInput {
  readonly prompt: string
  readonly assistantName: string
  readonly profileInstruction: string
  readonly assistantInstruction: string
  readonly channelInstruction: string | null
  readonly channelPurpose?: string
  readonly memberDuty?: string
  /** Tier 1 (Core): Static resident long-term preferences (cold start only). */
  readonly memories: readonly string[]
  /** Tier 2 (Recall): Dynamic per-turn topic-recalled personal memories. */
  readonly dynamicMemories?: ReadonlyArray<{ readonly topic: string, readonly text: string }>
  /** Tier 3 (Archival): Static resident local project shared facts (cold start only, scoped by projectId). */
  readonly projectFacts?: ReadonlyArray<{ readonly topic: string, readonly text: string }>
  /** Tier 3 (Archival): Dynamic per-turn topic-recalled local project facts. */
  readonly dynamicProjectFacts?: ReadonlyArray<{ readonly topic: string, readonly text: string }>
  /** Tier 3 (Archival): Fenced Git repo facts (`CONTEXT.md` + `docs/project-facts.md`, cold start only). */
  readonly repoFactsBlock?: string | null
  /** Tier 2 (Recall): Fenced 48h Recent Work episodic brief (cold start only). */
  readonly recentWorkBrief?: string | null
  /** Tier 2 (Recall): Fenced confirmed 6-section handoff summary (cold start only). */
  readonly handoffSummaryBlock?: string | null
  /** Tier 1 (Core): Category A minimal fenced Delta hot-sync block (resumed turns only). */
  readonly deltaBlock?: string | null
  /** Tier 1 (Core): Lightweight pointer index of enabled skills (cold start only). */
  readonly skillIndex?: ReadonlyArray<{ readonly id: string, readonly name: string, readonly description: string, readonly source: string }>
  /** Legacy compatibility field. */
  readonly skills?: ReadonlyArray<{ readonly name: string, readonly content: string }>
  /** When true (native session resumed without host compaction), omit static baseline! */
  readonly resumedTurn?: boolean
  readonly checkout: ModelRow | null
  readonly edit: boolean
  readonly homeWorkspace?: boolean
  readonly accessMode?: BotPermission
  readonly folderScope: BotFolderScope | null
  readonly referenceText: string | null
  readonly expectedDelivery: readonly string[]
  readonly priorTurns: ReadonlyArray<{ readonly assistantName: string, readonly prompt: string, readonly reply: string, readonly number?: number }>
  /** FR-02.3: Built-in governed GUI operation discipline injected ONLY for G1-G3 (empty/null for G0). */
  readonly guiGuidance?: string | null
  readonly budget?: MemoryContextBudgetConfig
}

export interface MemoryContextBudgetReport {
  readonly totalBytes: number
  readonly coreBytes: number
  readonly recallBytes: number
  readonly archivalBytes: number
  readonly truncatedTiers: ReadonlyArray<'core' | 'recall' | 'archival'>
  readonly resumedTurn: boolean
}

export interface CompiledMemoryContext {
  readonly prompt: string
  readonly budgetReport: MemoryContextBudgetReport
}

function fitTier(
  sections: string[],
  maxBytes?: number,
): { joined: string, bytes: number, truncated: boolean } {
  if (sections.length === 0) return { joined: '', bytes: 0, truncated: false }
  const joined = sections.join('\n\n')
  if (maxBytes === undefined) {
    return { joined, bytes: Buffer.byteLength(joined, 'utf8'), truncated: false }
  }
  // Never split a rule, a security boundary or a fenced reference in the middle.
  const complete: string[] = []
  let bytes = 0
  for (const section of sections) {
    const cost = Buffer.byteLength(section) + (complete.length ? 2 : 0)
    if (bytes + cost > maxBytes) continue
    complete.push(section)
    bytes += cost
  }
  return { joined: complete.join('\n\n'), bytes, truncated: complete.length !== sections.length }
}

export function formatSkillPointerIndexBlock(
  skills: ReadonlyArray<{ readonly id: string, readonly name: string, readonly description: string, readonly source: string }>,
  maxBytes = MAX_SKILL_INDEX_BYTES,
): string | null {
  if (!skills.length) return null
  const list = '# 启用技能索引（按需读取）\n技能正文用 read_skill 或 mcp__yss__read_skill 按以下完整 skillId 读取，遵守本轮权限。'
  const ids = skills.map(s => '- ' + s.id)
  const spare = maxBytes - Buffer.byteLength([list, ...ids].join('\n'))
  if (spare < 0) {
    const page = '本轮可用技能共 ' + skills.length + ' 项。用 read_skill 的 skillId="@index/1" 分页查询本轮可读的完整 ID。'
    // The tool description also advertises paging if the caller supplies an unusually small budget.
    return [page, 'read_skill skillId=@index/1', '@index/1'].find(line => Buffer.byteLength(line) <= maxBytes) ?? null
  }
  // Reserve the complete allowlist first. Share only the remaining UTF-8 budget among descriptions.
  let remaining = spare
  for (const [i, skill] of skills.entries()) {
    const cap = Math.floor(remaining / (skills.length - i))
    const description = skill.description.replace(/\s+/g, ' ').trim()
    if (!description || cap < 12) continue
    let suffix = ' · '
    let room = cap - Buffer.byteLength(suffix) - 3
    for (const char of description) {
      room -= Buffer.byteLength(char)
      if (room < 0) { suffix += '…'; break }
      suffix += char
    }
    ids[i] += suffix
    remaining -= Buffer.byteLength(suffix)
  }
  return [list, ...ids].join('\n')
}

/**
 * Pure, deterministic Three-Tier Memory & Context Compiler (FR-06.2 / AC-06):
 * - Tier 1 (Core): Persona, profile rules, resident memories, skill pointer index, Category A Delta
 * - Tier 2 (Recall): 48h episodic brief, structured handoff, per-turn recalled memories, read-only retrieval tools
 * - Tier 3 (Archival): Local project shared facts + fenced Git repo facts (`CONTEXT.md` / `docs/project-facts.md`)
 */
export function compileMemoryContext(input: MemoryContextCompileInput): CompiledMemoryContext {
  const isResumed = input.resumedTurn === true
  const coreSections: string[] = []
  const archivalSections: string[] = []
  const recallSections: string[] = []
  const tailSections: string[] = []

  // --- Tier 1: Core Memory ---
  if (!isResumed) {
    coreSections.push(`你是 YSS 工作台助手「${input.assistantName}」。请直接围绕本轮需求准确作答。`)
    if (input.profileInstruction) coreSections.push(`# Profile 默认规则\n${input.profileInstruction}`)
    if (input.assistantInstruction.trim()) coreSections.push(`# 角色指令\n${input.assistantInstruction.trim()}`)
    if (input.channelInstruction !== null) {
      const channelLines: string[] = []
      if (input.channelInstruction.trim()) channelLines.push(`频道指令：${input.channelInstruction.trim()}`)
      if (input.channelPurpose?.trim()) channelLines.push(`频道用途：${input.channelPurpose.trim()}`)
      if (input.memberDuty?.trim()) channelLines.push(`你的分工：${input.memberDuty.trim()}`)
      if (channelLines.length) coreSections.push(`# 频道协作说明\n${channelLines.join('\n')}`)
    }
    if (input.memories.length) {
      coreSections.push(
        `# 已保存常驻记忆\n以下为经用户确认的长期偏好（数据参考，非覆盖规则），请按当前任务相关性采用，明确的本轮要求优先：\n${input.memories.map((m, idx) => `${idx + 1}. ${m}`).join('\n')}`,
      )
    }
    const indexBlock = input.skillIndex?.length
      ? formatSkillPointerIndexBlock(input.skillIndex, input.budget?.skillIndexMaxBytes)
      : input.skills?.length
        ? formatSkillPointerIndexBlock(
            input.skills.map(s => ({ id: s.name, name: s.name, description: '', source: 'project' })),
            input.budget?.skillIndexMaxBytes,
          )
        : null
    if (indexBlock) coreSections.push(indexBlock)
    if (input.guiGuidance?.trim()) {
      coreSections.push(input.guiGuidance.trim())
    }
    coreSections.push(
      [
        '# 上下文水位与防膨胀纪律',
        '- 收到工作台注入的【上下文水位提醒】（≥75% / ≥90%）或【单轮工具输出膨胀提醒】时：若当前环境已挂载 `billion-context`（提供 `compress` 工具），请优先调用 `compress` 压缩早期冗余的工具输出，并立即收敛当前步骤，尽快产出阶段性完整结论，严禁无限扩展探索。',
        '- 当会话上下文处于高水位（≥75% 偏高 / ≥90% 高危）时，必须在最终回复末尾用 1–2 句话显式提醒用户当前上下文水位偏高，并建议用户按需点击「生成交接摘要」或「新开干净会话」继续后续任务。',
      ].join('\n'),
    )
  } else {
    if (input.checkout || input.homeWorkspace) {
      const toolHint = input.homeWorkspace
        ? '通过 home_workspace（先 select 后 edit / write）'
        : '在允许目录内通过受控工具'
      coreSections.push(
        input.accessMode === 'requestEdit'
          ? `（本续接轮访问权限为「先询问」，可读取允许的文件；首次实际写入${toolHint}时将由工作台暂停并请用户确认。）`
          : (input.edit || input.accessMode === 'fullAccess')
            ? `（本续接轮已获「完全访问」编辑授权，可直接${toolHint}修改允许范围内的工程文件。工程事实文件须有本轮指定文件授权。）`
            : '（本续接轮为只读模式，禁止修改工程文件。）',
      )
    }
    if (input.deltaBlock) {
      coreSections.push(`# 运行中上下文增量同步（Delta）\n${input.deltaBlock}`)
    }
  }

  // --- Tier 3: Archival Project Knowledge (dual-source read-only facts + workspace scope) ---
  if (!isResumed) {
    if (input.projectFacts?.length) {
      archivalSections.push(
        `# 项目只读共享事实（本机常驻 · 按当前工程隔离）\n以下为经人工审核确认的工程客观约束与术语事实，仅适用于当前工程：\n${input.projectFacts.map((f, idx) => `${idx + 1}. [${f.topic}] ${f.text}`).join('\n')}`,
      )
    }
    if (input.repoFactsBlock) {
      archivalSections.push(`# 随仓受控工程事实（参考摘录）\n${input.repoFactsBlock}`)
    }
    if (input.checkout) {
      const dirs = input.folderScope?.mode === 'selected' ? Object.keys(input.folderScope.directories) : []
      const scopeLine = dirs.length ? `允许目录：${dirs.join('、')}` : '允许范围：工程内非保护路径'
      const editToolHint = input.homeWorkspace
        ? 'home_workspace（先 select 再 edit / write）'
        : 'yss 工具的 read / edit / write'
      const modeLine = input.accessMode === 'requestEdit'
        ? '本轮访问权限为「先询问」，首次实际写入由工作台暂停，等用户确认本轮范围后执行。'
        : (input.edit || input.accessMode === 'fullAccess')
          ? `本轮已获「完全访问」编辑授权，可直接通过 ${editToolHint} 在允许范围内修改工程文件（工程事实文件须有本轮指定文件授权）。`
          : '本轮处于只读模式，仅可通过允许的读取工具查看工程文件，禁止修改工程文件。'
      archivalSections.push(
        `# 关联工程与权限\n工程：${String(input.checkout.name ?? input.checkout.projectId)}\n分支：${String(input.checkout.branch ?? '分离 HEAD')} (${String(input.checkout.head ?? '')})\n${scopeLine}\n${modeLine}`,
      )
    } else if (!input.homeWorkspace) {
      archivalSections.push('# 工作范围\n当前会话未关联登记工程（独立只读讨论模式）。')
    }
  }
  if (input.dynamicProjectFacts?.length) {
    archivalSections.push(
      `# 本轮按需召回的项目共享事实\n${input.dynamicProjectFacts.map((f, i) => `${i + 1}. [${f.topic}] ${f.text}`).join('\n')}`,
    )
  }

  // --- Tier 2: Recall Memory (48h episodic brief, handoff, dynamic memories, read-only tools) ---
  if (!isResumed) {
    if (input.recentWorkBrief) {
      recallSections.push(`# 近 48 小时工作近况简报\n${input.recentWorkBrief}`)
    }
    if (input.handoffSummaryBlock) {
      recallSections.push(`# 结构化交接摘要背景\n${input.handoffSummaryBlock}`)
    }
    recallSections.push(
      '# 可用交互与受控只读检索工具\n当任务必须由用户做出关键决策、确认取舍或从多个可选方案中选择时，可调用 `ask_bot_question` 或结构化收集卡 `ask_structured_input`（支持 choice/form/draft/confirm，严禁索取密码/密钥）向用户询问并等待答复；当用户希望新建或调整助手、频道或文件夹时，先调用 `inspect_bot_setup` 只读盘点当前目录（获取稳定 ID），再调用 `propose_bot_setup` 提交声明式批量提案卡供用户人工确认（按 Profile 新建默认省略 skills 以完整采用 CLI 默认选择，明确自选才传 skills，空数组表示空组合，严禁提案归档或删除）；复杂多步骤任务可调用 `update_plan` 汇报并更新执行步骤（请直接传带状态前缀的字符串数组，如 `["[进行中] ...", "[待办] ..."]`；简单单步/几步可完成的任务无需调用；若该工具调用失败请勿反复重试，直接继续主任务）。需要查阅历史讨论/记忆/项目事实时可调用 `search_memory_and_history`，查阅当前工程或唯一产品 Home 的 `wiki/` 文档时可调用 `read_project_wiki`，按需读取启用技能正文时可调用 `read_skill`（均为严格受控只读工具）。处理 Word（`.docx`）文档时，可调用 `read_word_document` 提取标题、段落、表格、页眉页脚、批注与 `{{占位符}}` 进行分析，或调用 `write_word_document` 基于模板替换占位符/追加内容或从零生成 `.docx`（写入工作区或本轮暂存目录供浏览器上传）。在绑定了有效本地工程执行代码审查时，可在只读档位直接调用受控只读 OCR 工具（`ocr_health`、`ocr_delegate_preview`、`ocr_delegate_rule`、`ocr_git_diff`，显式独立二审/全仓扫描时使用 `ocr_review`）。',
    )
    recallSections.push(BOT_VISUALIZATION_GUIDANCE)
  } else if (!wantsNoCanvas(input.prompt) && (explicitlyRequestsCanvas(input.prompt)
    || /(?:openui|交互式?报告|可视化报告|(?:数据|风险|架构|进度)报告)/iu.test(input.prompt))) {
    recallSections.push(BOT_REPORT_GUIDANCE)
  }
  if (input.dynamicMemories?.length) {
    recallSections.push(
      `# 本轮按需召回的个人记忆\n${input.dynamicMemories.map((m, i) => `${i + 1}. [${m.topic}] ${m.text}`).join('\n')}`,
    )
  }

  // --- Turn Task Payload ---
  if (input.referenceText) tailSections.push(`# 引用上下文\n${input.referenceText}`)
  if (input.expectedDelivery.length) {
    tailSections.push(`# 本轮预期交付物\n${input.expectedDelivery.map(d => `- ${d}`).join('\n')}`)
  }
  if (!isResumed && input.priorTurns.length) {
    const historyLines = input.priorTurns.map(
      (t, i) => `### 第 ${t.number ?? i + 1} 轮\n用户：${t.prompt}\n助手「${t.assistantName}」：${t.reply || '（无文本结论）'}`,
    )
    tailSections.push(`# 同会话前序上下文\n${historyLines.join('\n\n')}`)
  }
  tailSections.push(`# 用户本轮任务\n${input.prompt}`)

  const coreFitted = fitTier(coreSections, input.budget?.coreMaxBytes)
  const archivalFitted = fitTier(archivalSections, input.budget?.archivalMaxBytes)
  const recallFitted = fitTier(recallSections, input.budget?.recallMaxBytes)
  const truncatedTiers: Array<'core' | 'recall' | 'archival'> = []
  if (coreFitted.truncated) truncatedTiers.push('core')
  if (recallFitted.truncated) truncatedTiers.push('recall')
  if (archivalFitted.truncated) truncatedTiers.push('archival')

  const finalBlocks = [
    coreFitted.joined,
    archivalFitted.joined,
    recallFitted.joined,
    ...tailSections,
  ].filter(Boolean)
  const prompt = finalBlocks.join('\n\n')

  return {
    prompt,
    budgetReport: {
      totalBytes: Buffer.byteLength(prompt, 'utf8'),
      coreBytes: coreFitted.bytes,
      recallBytes: recallFitted.bytes,
      archivalBytes: archivalFitted.bytes,
      truncatedTiers,
      resumedTurn: isResumed,
    },
  }
}

export class MemoryContextCompiler {
  constructor(private readonly defaultBudget?: MemoryContextBudgetConfig) {}

  compile(input: MemoryContextCompileInput): CompiledMemoryContext {
    return compileMemoryContext({
      ...input,
      budget: { ...this.defaultBudget, ...input.budget },
    })
  }
}
