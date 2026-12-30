import { lstatSync } from 'node:fs'
import { projectFile } from '../../../kernel/app-paths.js'
import MarkdownIt from 'markdown-it'
import { posix } from 'node:path'
import type { ReaderResource, SpecReader } from '../../../protocol/spec-reader.js'
import { specMetadata } from '../infrastructure/workbench.js'
import { builtPrototypePath, resolvePrototypeEntry } from './prototype-files.js'

const markdown = new MarkdownIt({ html: true })

// Only a direct Markdown link in a clause or an explicit declaration scopes a
// registered target. A URL in a code sample, caption or a separate FR does not.
export type DocumentLink = { path: string; fragment?: string; label?: string; line?: number }
export function documentLinks(source: string, text: string) {
  const result: DocumentLink[] = []
  let row: number | undefined
  for (const block of markdown.parse(text, {})) {
    if (block.type === 'tr_open') row = block.map?.[0]
    if (block.type === 'tr_close') row = undefined
    const children = block.children ?? []
    for (const [i, token] of children.entries()) {
      const href = token.type === 'link_open' && token.attrGet('href')
      if (typeof href !== 'string' || !href) continue
      try {
        const [file, ...parts] = href.split('#')
        const path = decodeURIComponent(file)
        if (!path || path.endsWith('/') || path.startsWith('/') || /[:\\]/.test(path)) continue
        const link: DocumentLink = { path: posix.join(posix.dirname(source), path) }
        result.push(link)
        if (parts.length) link.fragment = parts.join('#')
        if (children[i + 1]?.type === 'text' && children[i + 2]?.type === 'link_close') link.label = children[i + 1].content
        const start = row ?? block.map?.[0]
        if (start !== undefined) link.line = start + 1
      } catch { /* A broken link cannot scope another resource. */ }
    }
  }
  return result
}

export function linkedPaths(source: string, text: string) {
  return new Set(documentLinks(source, text).map(link => link.path))
}

export function readerResources(view: SpecReader, root: string, meta: ReturnType<typeof specMetadata>) {
  const items = new Map<string, ReaderResource>()
  const clauses = [...view.frs, ...view.acs]
  const links = new Map(clauses.filter(c => c.summary.includes(']('))
    .map(c => [c.id, linkedPaths(view.sourcePath!, c.summary)]))
  for (const row of meta?.resources ?? []) {
    if (row.targetType !== 'local' || !row.target) continue
    const target = row.target
    if (target.startsWith('/') || /[:\\]/.test(target) || target.split('/').some(p => !p || p.startsWith('.'))) continue
    const image = row.usage === 'reference' && /\.(?:png|jpe?g|webp|gif|avif|bmp)$/i.test(target)
    const scoped = clauses.filter(c => row.clauses?.includes(c.id) || links.get(c.id)?.has(target)).map(c => c.id)
    const type = /\.(?:webm|mp4|mov)$/i.test(target) ? '录屏' : /\.(?:png|jpe?g|webp|gif|avif|bmp)$/i.test(target)
      ? '图片' : /\.(?:csv|xlsx?)$/i.test(target) ? '数据表' : ''
    if (type && !(image && row.kind === 'prototype')) {
      try {
        const file = lstatSync(projectFile(root, target))
        if (!file.isFile() || file.nlink !== 1) throw new Error()
        const attachments = view.attachments ??= []
        const previous = attachments.find(item => item.path === target)
        if (previous) previous.clauses = [...new Set([...previous.clauses, ...scoped])]
        else attachments.push({ path: target, label: row.label || posix.basename(target), type, clauses: scoped, version: row.version })
      } catch { view.notices.push('无法读取引用 · ' + target) }
      continue
    }
    if (!['prototype', 'interaction'].includes(row.kind)) continue
    const kind = row.kind === 'interaction' ? 'interaction' : 'prototype'
    if (kind === 'interaction' ? !/\.(md|markdown)$/i.test(target) : !image && !/\.html?$/i.test(target)) continue
    let key = target
    if (kind === 'prototype' && row.usage !== 'reference' && builtPrototypePath(target)) {
      try { key = resolvePrototypeEntry(root, target).path } catch { /* Keep the declared entry for retry. */ }
    }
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
