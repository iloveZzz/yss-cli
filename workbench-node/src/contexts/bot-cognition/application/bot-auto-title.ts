import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { getDefaultAgentRuntimeRegistry, type AgentHostKind } from '../../agent-runtime/index.js'
import { scanStructuredSecrets } from '../../../kernel/runtime/memory-security.js'
import { newId, type ModelRow, type WorkbenchStore } from '../../../store.js'
import { BOT_CONVERSATION_KIND } from '../domain/setup-schema.js'
import { BotDirectoryRepository } from '../infrastructure/bot-cognition-repositories.js'

export const DEFAULT_SOLO_CONVERSATION_TITLE = '新话题'
const AUTO_TITLE_TIMEOUT_MS = 18_000
const MAX_TITLE_CJK_CHARS = 22
const MAX_TITLE_LATIN_CHARS = 48

const PLACEHOLDER_TITLES = new Set([
  DEFAULT_SOLO_CONVERSATION_TITLE,
  '新会话',
  '未命名话题',
  '未命名会话',
  '未命名对话',
  'new chat',
  'new topic',
  'untitled',
  'untitled chat',
])

const CJK_RE = /[\u3400-\u9FFF\uF900-\uFAFF]/

export function shouldAutoTitleConversation(
  conv: ModelRow | null | undefined,
  isChannel: boolean,
): boolean {
  if (isChannel || !conv) return false
  if (conv.archived === true) return false
  if (conv.handoffSource) return false
  if (conv.titleSource === 'manual') return false
  if (conv.titleSource === 'branch') return true
  return conv.title === DEFAULT_SOLO_CONVERSATION_TITLE || conv.title === '新会话'
}

function truncateCleanTitle(text: string): string {
  const hasCjk = CJK_RE.test(text)
  const limit = hasCjk ? MAX_TITLE_CJK_CHARS : MAX_TITLE_LATIN_CHARS
  if (text.length <= limit) return text
  const sliced = text.slice(0, limit)
  if (hasCjk) {
    const breakIdx = Math.max(sliced.lastIndexOf('，'), sliced.lastIndexOf(','), sliced.lastIndexOf('、'))
    if (breakIdx >= 8) {
      return sliced.slice(0, breakIdx).replace(/[。．.！!？?；;：:，,、]+$/g, '').trim()
    }
  } else {
    const lastSpace = sliced.lastIndexOf(' ')
    if (lastSpace >= 12) return sliced.slice(0, lastSpace).replace(/[.,!?;:]+$/g, '').trim()
  }
  return sliced.replace(/[。．.！!？?；;：:，,、]+$/g, '').trim()
}

export function sanitizeConversationTitle(raw: string): string | null {
  const firstLine = raw
    .split(/\r?\n/)
    .map(line => line.trim())
    .find(Boolean)
  if (!firstLine) return null

  let cleaned = firstLine
    .replace(/^#+\s*/, '')
    .replace(/^[-*•]\s+/, '')
    .replace(/^(?:标题|会话标题|题目|title)\s*[:：]\s*/i, '')
    .replace(/^["'“”‘’「」『』《》`]+/, '')
    .replace(/["'“”‘’「」『』《》`]+$/, '')
    .replace(/[。．.！!？?；;：:，,]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()

  if (!cleaned) return null
  if (PLACEHOLDER_TITLES.has(cleaned.toLowerCase())) return null
  if (!scanStructuredSecrets('bot-auto-title', cleaned).clean) return null

  cleaned = truncateCleanTitle(cleaned)
  if (!cleaned || PLACEHOLDER_TITLES.has(cleaned.toLowerCase())) return null
  return cleaned
}

export function deriveFallbackConversationTitle(
  prompt: string,
  selectedSkillNames: readonly string[],
): string | null {
  const stripped = prompt
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/(?:\/Users\/|\/home\/|\/tmp\/|\/var\/|\/private\/|[A-Za-z]:\\)\S+/g, ' ')
    .replace(/(?:^|\s)\/[a-zA-Z0-9_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  const firstClause = stripped
    .split(/[\r\n。！？!?;；?？]/)[0]
    ?.replace(/^(?:请帮我|帮我|请问|请|麻烦|能不能|能否|我想|我要|帮忙|麻烦帮我|需要)\s*/, '')
    .trim() ?? ''

  const fromPrompt = sanitizeConversationTitle(firstClause)
  if (fromPrompt) return fromPrompt

  const primarySkill = selectedSkillNames.find(name => name.trim().length > 0)?.trim()
  if (primarySkill) {
    return sanitizeConversationTitle(`使用 ${primarySkill}`)
  }
  return null
}

function buildAutoTitlePrompt(prompt: string, selectedSkillNames: readonly string[]): string {
  const safePrompt = prompt.trim().slice(0, 1200)
  const skillsLine = selectedSkillNames.length
    ? `用户本轮指定技能：${selectedSkillNames.slice(0, 4).join('、')}\n`
    : ''
  return [
    '你是一个话题标题生成器。请根据下方用户的首条任务消息，提炼一个简洁、自然的话题标题。',
    '规则：',
    '1. 仅输出标题正文一行，不要输出任何解释、前缀、引号、书名号、序号或句末标点；',
    '2. 跟随用户输入语言：中文控制在 8–18 个字，英文控制在 3–7 个词；',
    '3. 准确概括核心意图或主题，不要包含文件路径、URL、Token、密钥或任何敏感信息；',
    '4. 不要使用「新话题」「新会话」「未命名话题」等泛化占位词。',
    skillsLine,
    '<user_message>',
    safePrompt || '（用户仅指定了技能）',
    '</user_message>',
  ].filter(Boolean).join('\n')
}

export interface AutoTitleScheduleInput {
  readonly conversationId: string
  readonly host: AgentHostKind
  readonly model: { readonly provider: string, readonly id: string } | null
  readonly prompt: string
  readonly selectedSkillNames: readonly string[]
  readonly isChannel: boolean
}

export class BotAutoTitleService {
  private readonly directoryRepo: BotDirectoryRepository
  private readonly inFlight = new Map<string, AbortController>()
  private closing = false

  constructor(
    private readonly store: WorkbenchStore,
    private readonly onChanged?: () => void,
  ) {
    this.directoryRepo = new BotDirectoryRepository(store)
  }

  close(): void {
    this.closing = true
    for (const controller of this.inFlight.values()) {
      controller.abort()
    }
    this.inFlight.clear()
  }

  schedule(input: AutoTitleScheduleInput): void {
    if (this.closing) return
    if (this.inFlight.has(input.conversationId) || getDefaultAgentRuntimeRegistry().get(input.host)?.ordinaryOnly) return

    const conv = this.directoryRepo.find(BOT_CONVERSATION_KIND, input.conversationId)
    if (!shouldAutoTitleConversation(conv, input.isChannel)) return

    const controller = new AbortController()
    this.inFlight.set(input.conversationId, controller)
    void this.generateAndApply(input, controller).catch(() => {
      // Background auto-title must never disturb or crash active rounds.
    })
  }

  private async generateAndApply(
    input: AutoTitleScheduleInput,
    controller: AbortController,
  ): Promise<void> {
    const runId = newId()
    const privateCwd = join(this.store.directory, 'tmp', 'bot-auto-title', runId)
    const timer = setTimeout(() => controller.abort(), AUTO_TITLE_TIMEOUT_MS)

    let generatedTitle: string | null = null
    try {
      const promptHasSecret = !scanStructuredSecrets('auto-title-input', input.prompt).clean
      if (!promptHasSecret && !controller.signal.aborted && !this.closing) {
        mkdirSync(privateCwd, { recursive: true, mode: 0o700 })
        const result = await getDefaultAgentRuntimeRegistry().runTurn(input.host, {
          dataDir: this.store.directory,
          runId,
          privateCwd,
          sessionsDir: join(privateCwd, 'sessions'),
          prompt: buildAutoTitlePrompt(input.prompt, input.selectedSkillNames),
          model: input.model,
          thinkingLevel: 'off',
          readOnly: true,
          sandboxMode: 'off',
          extensionPolicy: 'none',
          hasProjectCheckout: false,
          signal: controller.signal,
        })
        generatedTitle = sanitizeConversationTitle(result.text || '')
      }
    } catch {
      // Fall back cleanly to local heuristic below.
    } finally {
      clearTimeout(timer)
      this.inFlight.delete(input.conversationId)
      try {
        rmSync(privateCwd, { recursive: true, force: true })
      } catch {
        // Ignore cleanup errors for temporary title directory.
      }
    }

    if (this.closing) return

    const finalTitle = generatedTitle ?? deriveFallbackConversationTitle(input.prompt, input.selectedSkillNames)
    if (!finalTitle) return

    // Re-check latest persisted conversation right before writing so a concurrent manual rename/archive/delete always wins.
    const latest = this.directoryRepo.find(BOT_CONVERSATION_KIND, input.conversationId)
    if (!shouldAutoTitleConversation(latest, input.isChannel) || !latest) return

    // Preserve `latest.version` so background naming never causes spurious CONCURRENT_CHANGE while user types/sends.
    this.directoryRepo.save(BOT_CONVERSATION_KIND, input.conversationId, {
      ...latest,
      title: finalTitle,
      titleSource: 'auto',
    })
    this.onChanged?.()
  }
}
