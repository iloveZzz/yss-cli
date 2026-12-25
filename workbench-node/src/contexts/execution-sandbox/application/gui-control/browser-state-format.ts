const INTERESTING_STATES = new Set([
  'disabled',
  'checked',
  'selected',
  'expanded',
  'invalid',
  'required',
  'focused',
  'readonly',
  'pressed',
  'busy',
])

function formatCompactStateFlags(raw: unknown): string {
  if (!raw || typeof raw !== 'object') return ''
  const flags: string[] = []
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (v === true && INTERESTING_STATES.has(k)) flags.push(k)
  }
  return flags.length ? ` [${flags.join(',')}]` : ''
}

function cleanInlineText(raw: unknown, maxLen = 140): string {
  if (typeof raw !== 'string') return ''
  const collapsed = raw.replace(/\s+/g, ' ').trim()
  if (!collapsed) return ''
  return collapsed.length > maxLen ? `${collapsed.slice(0, maxLen)}…` : collapsed
}

/**
 * Formats a `cua-driver` `semantic_v2` (or bind-mode) `structuredContent` into a high-density,
 * 10x-15x smaller text representation while preserving every actionable `ref`, role, name, value,
 * state flag, dialog prompt, and key visible text.
 */
export function formatCompactBrowserState(structured: Record<string, unknown>, maxChars = 8_000): string {
  const lines: string[] = []
  const page = (structured.page && typeof structured.page === 'object' ? structured.page : {}) as Record<string, unknown>
  const pageTitle = cleanInlineText(page.title ?? structured.title, 100)
  const pageUrl = cleanInlineText(page.url ?? structured.url ?? structured.active_url, 200)
  const snapshotId = typeof structured.snapshot === 'string' ? structured.snapshot : ''
  const targetId = typeof structured.target_id === 'string' ? structured.target_id : ''
  const tabId = typeof structured.tab_id === 'string' ? structured.tab_id : ''

  const headerParts: string[] = []
  if (pageTitle || pageUrl) headerParts.push(`Page: ${pageTitle || '(untitled)'}${pageUrl ? ` (${pageUrl})` : ''}`)
  if (snapshotId) headerParts.push(`snapshot=${snapshotId}`)
  if (targetId) headerParts.push(`target=${targetId}`)
  if (tabId) headerParts.push(`tab=${tabId}`)
  if (headerParts.length) lines.push(headerParts.join(' | '))

  if (Array.isArray(structured.tabs) && structured.tabs.length > 0) {
    lines.push(`Tabs (${structured.tabs.length}):`)
    for (const rawTab of structured.tabs.slice(0, 12)) {
      if (!rawTab || typeof rawTab !== 'object') continue
      const t = rawTab as Record<string, unknown>
      const tid = String(t.tab_id ?? t.id ?? '')
      const tTitle = cleanInlineText(t.title, 70)
      const tUrl = cleanInlineText(t.url, 120)
      const mark = t.active ? '*' : ' '
      lines.push(` ${mark}[${tid}] ${tTitle || '(untitled)'}${tUrl ? ` (${tUrl})` : ''}`)
    }
  }

  if (structured.dialog && typeof structured.dialog === 'object') {
    const d = structured.dialog as Record<string, unknown>
    lines.push(
      `Dialog: type=${String(d.type ?? 'unknown')} id=${String(d.dialog_id ?? '')} msg=${JSON.stringify(cleanInlineText(d.message, 240))}`,
    )
  }

  const rawActionRefs = Array.isArray(structured.refs)
    ? structured.refs
    : Array.isArray(structured.action_refs)
      ? structured.action_refs
      : Array.isArray(structured.actions)
        ? structured.actions
        : []
  const seenActionNames = new Set<string>()
  if (rawActionRefs.length > 0) {
    lines.push(`Actions (${rawActionRefs.length}):`)
    for (const rawItem of rawActionRefs) {
      if (!rawItem || typeof rawItem !== 'object') continue
      const item = rawItem as Record<string, unknown>
      const ref = typeof item.ref === 'string' ? item.ref : ''
      const role = cleanInlineText(item.role, 32) || 'el'
      const name = cleanInlineText(item.name ?? item.label ?? item.text, 90)
      const val = cleanInlineText(item.value, 60)
      const flags = formatCompactStateFlags(item.states)
      if (name) seenActionNames.add(name)
      const parts = [ref ? `[${ref}]` : '-', role]
      if (name) parts.push(`"${name}"`)
      if (val && val !== name) parts.push(`val="${val}"`)
      lines.push(`  ${parts.join(' ')}${flags}`)
    }
  }

  const rawContentRefs = Array.isArray(structured.content_refs) ? structured.content_refs : []
  if (rawContentRefs.length > 0) {
    const contentLines: string[] = []
    const seenText = new Set<string>()
    for (const rawItem of rawContentRefs) {
      if (!rawItem || typeof rawItem !== 'object') continue
      const item = rawItem as Record<string, unknown>
      const role = cleanInlineText(item.role, 28)
      if (role === 'rootwebarea' || role === 'generic' || role === 'form' || role === 'group') {
        const textOnly = cleanInlineText(item.name ?? item.value, 140)
        if (!textOnly) continue
      }
      const name = cleanInlineText(item.name ?? item.text, 140)
      const val = cleanInlineText(item.value, 100)
      const text = name || val
      if (!text) continue
      if (seenActionNames.has(text) && role !== 'heading' && role !== 'dialog' && role !== 'alert') continue
      const dedupeKey = `${role}:${text}`
      if (seenText.has(dedupeKey)) continue
      seenText.add(dedupeKey)
      const ref = typeof item.ref === 'string' ? `[${item.ref}] ` : ''
      const rolePrefix = role && role !== 'statictext' && role !== 'labeltext' ? `${role}: ` : ''
      contentLines.push(`  ${ref}${rolePrefix}${text}`)
    }
    if (contentLines.length > 0) {
      lines.push(`Content (${contentLines.length}):`)
      lines.push(...contentLines)
    }
  }

  if (typeof structured.continuation === 'string' && structured.continuation) {
    lines.push(`continuation=${structured.continuation} (可传 query 或 scope_ref 缩小范围)`)
  }
  if (structured.degraded === true) {
    lines.push('degraded=true')
  }

  const joined = lines.join('\n').trim()
  if (joined.length <= maxChars) return joined
  return `${joined.slice(0, maxChars)}\n... (compact browser state truncated at ${maxChars} chars; pass query or scope_ref to narrow)`
}
