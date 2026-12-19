import MarkdownIt from 'markdown-it'
import { posix } from 'node:path'
import type { ReaderResource, SpecReader } from '../../../protocol/spec-reader.js'
import { specMetadata } from '../infrastructure/workbench.js'
import { builtPrototypePath, resolvePrototypeEntry } from './prototype-files.js'

const markdown = new MarkdownIt({ html: true })

// Only a direct Markdown link in a clause or an explicit declaration scopes a
// registered target. A URL in a code sample, caption or a separate FR does not.
function linkedPaths(source: string, text: string) {
  const result = new Set<string>()
  for (const block of markdown.parse(text, {})) {
    for (const token of block.children ?? []) {
      const href = token.type === 'link_open' && token.attrGet('href')
      if (typeof href !== 'string' || !href) continue
      try {
        const path = decodeURIComponent(href.split('#')[0]!)
        if (path && !path.startsWith('/') && !/[:\\]/.test(path))
          result.add(posix.join(posix.dirname(source), path))
      } catch { /* A broken link cannot scope another resource. */ }
    }
  }
  return result
}

export function readerResources(view: SpecReader, root: string, meta: ReturnType<typeof specMetadata>) {
  const items = new Map<string, ReaderResource>()
  const clauses = [...view.frs, ...view.acs]
  const links = new Map(clauses.filter(c => c.summary.includes(']('))
    .map(c => [c.id, linkedPaths(view.sourcePath!, c.summary)]))
  for (const row of meta?.resources ?? []) {
    if (row.targetType !== 'local' || !row.target || !['prototype', 'interaction'].includes(row.kind)) continue
    const target = row.target
    if (target.startsWith('/') || /[:\\]/.test(target) || target.split('/').some(p => !p || p.startsWith('.'))) continue
    const image = row.usage === 'reference' && /\.(?:png|jpe?g|webp|gif|avif|bmp)$/i.test(target)
    const kind = row.kind === 'interaction' ? 'interaction' : 'prototype'
    if (kind === 'interaction' ? !/\.(md|markdown)$/i.test(target) : !image && !/\.html?$/i.test(target)) continue
    let key = target
    if (kind === 'prototype' && row.usage !== 'reference' && builtPrototypePath(target)) {
      try { key = resolvePrototypeEntry(root, target).path } catch { /* Keep the declared entry for retry. */ }
    }
    const scoped = clauses.filter(c => row.clauses?.includes(c.id) || links.get(c.id)?.has(target)).map(c => c.id)
    const prior = items.get(key)
    if (prior) {
      prior.clauses = [...new Set([...(prior.clauses ?? []), ...scoped])]
      continue
    }
    items.set(key, { path: target, kind, label: row.label.trim() || posix.basename(target),
      clauses: scoped, reference: row.usage === 'reference', image, version: row.version })
  }
  if (items.size) view.inline = [...items.values()]
}
