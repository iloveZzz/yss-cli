import { createLibrary, createParser, defineComponent, mergeStatements } from '@openuidev/lang-core'
import { UNSAFE_OPENUI_TEXT_REGEX } from '../../protocol/openui/core.js'
import type { OpenUiSceneDefinition, OpenUiValidationOutcome } from './scene-contract.js'

/**
 * Shared OpenUI Lang syntax, fence, statement, anchored-prose, and suggestion validator.
 * Exclusively owns `@openuidev/lang-core` on the backend side (kept out of `protocol/*`).
 */

export function stripOuterOpenUiFence(raw: string): { ok: true; text: string } | { ok: false; error: string } {
  const trimmed = raw.trim()
  if (!trimmed) return { ok: false, error: '输出为空。' }
  const firstFence = trimmed.indexOf('```')
  if (firstFence === -1) return { ok: true, text: trimmed }
  const match = /^```(?:openui(?:-lang)?|text|txt)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/.exec(trimmed)
  if (!match) {
    return { ok: false, error: '输出包含代码围栏之外的自由文本或未闭合围栏，请仅输出 OpenUI Lang 赋值语句。' }
  }
  return { ok: true, text: match[1]!.trim() }
}

export function checkOnlyOpenUiStatements(text: string, partial: boolean): string | null {
  const lines = text.split(/\r?\n/)
  const effective = partial && !text.endsWith('\n') ? lines.slice(0, -1) : lines
  let depth = 0
  let inString: '"' | "'" | null = null
  let escaped = false
  let statementLines = 0
  for (const rawLine of effective) {
    const line = rawLine.trim()
    if (!line) continue
    if (depth === 0) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*\s*=/.test(line)) {
        return `发现非 OpenUI 赋值语句（自由文本）：“${line.slice(0, 48)}”。请仅输出受控组件赋值语句。`
      }
      statementLines += 1
    }
    for (const ch of line) {
      if (inString) {
        if (escaped) escaped = false
        else if (ch === '\\') escaped = true
        else if (ch === inString) inString = null
        continue
      }
      if (ch === '"' || ch === "'") inString = ch
      else if (ch === '(' || ch === '[' || ch === '{') depth += 1
      else if (ch === ')' || ch === ']' || ch === '}') depth = Math.max(0, depth - 1)
    }
  }
  if (!partial && statementLines === 0) return '缺少有效的 OpenUI Lang 赋值语句。'
  return null
}

const SECRET_LIKE_REGEX = /(?:sk-[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{16,}|glpat-[A-Za-z0-9_-]{12,}|Bearer\s+[A-Za-z0-9._-]{16,}|(?:password|secret|token|apikey|api_key)\s*[:=]\s*\S+)/i

export function filterPlainSuggestions(
  items: unknown,
  options: {
    readonly maxItems: number
    readonly maxLength: number
    readonly allow?: (text: string) => boolean
  },
): string[] {
  if (!Array.isArray(items)) return []
  const clean: string[] = []
  const seen = new Set<string>()
  for (const raw of items) {
    if (typeof raw !== 'string') continue
    const text = raw.replace(/\s+/g, ' ').trim()
    if (!text || text.length > options.maxLength) continue
    if (UNSAFE_OPENUI_TEXT_REGEX.test(text) || SECRET_LIKE_REGEX.test(text)) continue
    if (options.allow && !options.allow(text)) continue
    if (seen.has(text)) continue
    seen.add(text)
    clean.push(text)
    if (clean.length >= options.maxItems) break
  }
  return clean
}

export function validateAnchoredBriefText(
  rawText: unknown,
  rawAnchors: unknown,
  resolveAnchor: (ref: string) => string | undefined,
  options: { readonly maxLength?: number; readonly maxAnchors?: number } = {},
): { ok: true; text: string; anchors: string[] } | { ok: false; error: string } {
  const maxLength = options.maxLength ?? 80
  const maxAnchors = options.maxAnchors ?? 4
  if (typeof rawText !== 'string') return { ok: false, error: '诊断归因文本必须为字符串。' }
  const text = rawText.replace(/\s+/g, ' ').trim()
  if (!text) return { ok: false, error: '诊断归因文本不能为空。' }
  if (text.length > maxLength) return { ok: false, error: `诊断归因文本超过长度上限（${maxLength} 字）。` }
  if (UNSAFE_OPENUI_TEXT_REGEX.test(text) || SECRET_LIKE_REGEX.test(text)) {
    return { ok: false, error: '诊断归因文本包含禁止的链接、标记或敏感凭据片段。' }
  }
  if (!Array.isArray(rawAnchors) || rawAnchors.length === 0) {
    return { ok: false, error: '每条诊断归因必须至少绑定 1 个已核验步骤锚点。' }
  }
  const anchors: string[] = []
  for (const entry of rawAnchors) {
    if (typeof entry !== 'string') return { ok: false, error: '步骤锚点必须为字符串引用。' }
    const resolved = resolveAnchor(entry.trim())
    if (!resolved) return { ok: false, error: `步骤锚点 "${entry}" 不在当前轮可核验步骤白名单中。` }
    if (!anchors.includes(resolved)) anchors.push(resolved)
  }
  if (!anchors.length) return { ok: false, error: '缺少有效步骤锚点。' }
  return { ok: true, text, anchors: anchors.slice(0, maxAnchors) }
}

export function createSceneValidator<TFacts, TPlan extends { openui?: string }>(
  scene: OpenUiSceneDefinition<TFacts, TPlan>,
) {
  const library = createLibrary({
    root: scene.rootComponent,
    components: scene.components.map(spec => defineComponent({
      name: spec.name,
      description: spec.description,
      props: spec.props as never,
      component: () => null,
    })),
  })
  const parser = createParser(library.toJSONSchema(), library.root)

  return function validate(
    rawText: string,
    facts: TFacts,
    question: string,
    previous: TPlan | undefined,
    partial: boolean,
  ): OpenUiValidationOutcome<TPlan> {
    const stripped = stripOuterOpenUiFence(rawText)
    if (!stripped.ok) return { ok: false, errors: [stripped.error] }
    const proseError = checkOnlyOpenUiStatements(stripped.text, partial)
    if (proseError) return { ok: false, errors: [proseError] }

    const programText = !partial && previous?.openui
      ? mergeStatements(previous.openui, stripped.text)
      : stripped.text

    const parsed = parser.parse(programText)
    const errors: string[] = []
    if (!partial) {
      for (const err of parsed.meta.errors) {
        errors.push(`${err.component || err.code}: ${err.message}`)
      }
      if (parsed.meta.incomplete) errors.push('OpenUI Lang 语句未闭合或不完整。')
      if (parsed.meta.unresolved.length) errors.push(`存在未定义引用：${parsed.meta.unresolved.join(', ')}`)
      if (parsed.meta.orphaned.length) errors.push(`存在未被 root 引用的孤立语句：${parsed.meta.orphaned.join(', ')}`)
    }
    if (!parsed.root || parsed.root.typeName !== scene.rootComponent) {
      errors.push(`根节点必须是 ${scene.rootComponent}([...])。`)
      return { ok: false, errors }
    }
    if (errors.length && !partial) return { ok: false, errors }
    return scene.validateRoot(parsed.root, facts, question, previous, partial)
  }
}
