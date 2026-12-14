import { DatabaseSync } from 'node:sqlite'
import { sha256 } from '../../../../protocol.js'
import { assertNoMemorySecrets } from '../../domain/bot-memory-security.js'
import type { BotSearchHit } from './types.js'

export type SearchDocument = Omit<BotSearchHit, 'snippet'> & {
  body: string
  aliases?: string[]
  terms?: string[]
  pathPrefixes?: string[]
  revision?: string | number | null
  verifiedAt?: string
  memoryId?: string
  confirmedForDesktop?: boolean
  decision?: boolean
  localFact?: boolean
  card?: boolean
  matterId?: string | null
  projectLog?: boolean
  blockedForModel?: boolean
  repoPath?: string
}

export type SearchEntry = SearchDocument & {
  rowId: number
  normalized: string
  fingerprint: string
  updatedMs: number
  verifiedMs: number
}

// unicode61 keeps English identifiers whole. Separate Han characters so even
// one-character queries use the index, and quote runs as contiguous phrases.
function tokens(value: string): string {
  return value.normalize('NFKC').toLowerCase()
    .replace(/([#!])([0-9]+)/gu, (_, mark, digits) => ' ' + (mark === '!' ? 'mr' : 'issue') + digits + ' ')
    .replace(/\p{Script=Han}/gu, ' $& ')
}

function pathKey(path: string): string {
  return 'dir' + Buffer.from(path, 'utf8').toString('hex')
}
function cleanPath(path: string): string {
  return path.trim().normalize('NFKC').toLowerCase().replaceAll('\\', '/').replace(/\/+/g, '/').replace(/^(?:\.\/|\/)+|\/+$/g, '')
}

const shortCommit = /^(?=[a-f0-9]*[a-f])[a-f0-9]{7,39}$/

function expression(term: string): string {
  const phrase = '"' + tokens(term).replaceAll('"', '""') + '"'
  if (shortCommit.test(term)) return phrase + '*'
  if (!/[\\/]/u.test(term)) return phrase
  const path = cleanPath(term)
  const parts = path.split('/')
  if (parts.includes('..') || parts.includes('.')) return phrase
  // Encoded complete path segments avoid "payment" matching "payments".
  // Only configured pathPrefixes may match a query for a child file.
  const prefixes: string[] = []
  let ancestor = ''
  for (const part of parts.slice(0, -1)) {
    ancestor = ancestor ? ancestor + '/' + part : part
    if (ancestor.length > 200) break
    prefixes.push('prefixes:' + pathKey(ancestor))
  }
  return ['(' + phrase, ...prefixes].join(' OR ') + ')'
}

// FTS ignores punctuation. Check actual separators in directory names and
// continuous Chinese substrings, e.g. "src/payment" vs "src/payment-api".
function exactMatches(terms: string[]) {
  const checks: Array<(doc: SearchEntry) => boolean> = []
  for (const term of terms) {
    if (/[\\/]/u.test(term)) {
      const path = cleanPath(term)
      const escaped = path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const segment = new RegExp('(?:^|[^\\p{L}\\p{N}._-])' + escaped + '(?![\\p{L}\\p{N}._-])', 'u')
      checks.push(doc => segment.test(doc.normalized) || !!doc.pathPrefixes?.some(p => path.startsWith(cleanPath(p) + '/')))
    } else if (/^\p{Script=Han}{2,}$/u.test(term)) {
      checks.push(doc => doc.normalized.includes(term))
    } else if (shortCommit.test(term)) {
      const hash = new RegExp('\\b' + term + '[a-f0-9]{0,57}\\b')
      checks.push(doc => hash.test(doc.normalized))
    }
  }
  return (doc: SearchEntry) => checks.every(test => test(doc))
}

export function queryTerms(q: string): string[] {
  const text = q.trim().normalize('NFKC').toLowerCase().replace(/\b(?:mr|merge request)\s*!(\d+)\b/g, '!$1')
    .replace(/\b(?:pr|pull request)\s*#(\d+)\b/g, '#$1')
  return [...new Set(text.split(/[\s\0,、;]+/u).filter(t => /[\p{L}\p{N}_]/u.test(t)))]
}

export function toHit(doc: SearchEntry, terms: string[], length: number): BotSearchHit {
  const { id, type, title, projectId, assistantId, channelId, conversationId, deliveryId, specId, roundId, updatedAt } = doc
  const text = doc.body.replace(/\s+/g, ' ').trim()
  const lower = text.toLowerCase()
  let start = 0
  for (const term of terms) {
    const pos = lower.indexOf(term)
    if (pos < 0) continue
    start = Math.max(0, pos - 50)
    break
  }
  if (start && /[\uDC00-\uDFFF]/u.test(text[start]!)) start--
  const excerpt = text.slice(start, start + length).replace(/[\uD800-\uDBFF]$/u, '')
  const snippet = (start ? '…' : '') + excerpt + (start + excerpt.length < text.length ? '…' : '')
  return { id, type, title, snippet, sourceVersion: doc.fingerprint, active: !doc.blockedForModel,
    referenceable: !doc.blockedForModel && (doc.decision === true || ['project_fact', 'delivery_summary', 'conversation_round'].includes(type)), projectId, assistantId, channelId, conversationId, deliveryId, specId, roundId, updatedAt }
}

/** A disposable projection. No search content or schema changes reach the authoritative database. */
export class LocalSearchIndex {
  private readonly db?: DatabaseSync
  private rowId = 0
  private readonly entries = new Map<string, SearchEntry>()
  private readonly groups = new Map<string, Set<string>>()
  private readonly insert
  private readonly remove
  private readonly match

  constructor(direct = false) {
    if (direct) return
    this.db = new DatabaseSync(':memory:')
    this.db.exec(`CREATE VIRTUAL TABLE search USING fts5(
      id UNINDEXED, title, body, keywords, prefixes, tokenize="unicode61 remove_diacritics 0 tokenchars '_'"
    )`)
    this.insert = this.db.prepare('INSERT INTO search(id, title, body, keywords, prefixes) VALUES (?, ?, ?, ?, ?)')
    this.remove = this.db.prepare('DELETE FROM search WHERE rowid = ?')
    this.match = this.db.prepare('SELECT id, bm25(search, 0, 4, 1, 3, 3) AS score FROM search WHERE search MATCH ?')
  }

  close() { this.db?.close() }

  get(id: string) { return this.entries.get(id) }

  memoryRows() {
    return [...this.entries.values()].filter(row => row.memoryBaseline)
  }

  approvedMemory(projectId: string) {
    return [...this.entries.values()].filter(doc => doc.projectId === projectId &&
      doc.confirmedForDesktop && !doc.repoPath && !doc.blockedForModel &&
      ((doc.type === 'project_fact' && doc.id.startsWith('fact:')) ||
       (doc.type === 'personal_memory' && !!doc.memoryId && !!doc.assistantId)))
  }

  /** Diff one source row, including deletions from array-valued options and fact documents. */
  replace(group: string, docs: SearchDocument[]) {
    const old = this.groups.get(group)
    const next = new Set<string>()
    for (const doc of docs) {
      if (!doc.body.trim()) continue
      const previous = this.entries.get(doc.id)
      const fingerprint = sha256(JSON.stringify(doc))
      if (previous?.fingerprint === fingerprint) {
        next.add(doc.id)
        continue
      }
      const paths = doc.pathPrefixes?.map(cleanPath).filter(Boolean) ?? []
      const keys = [...(doc.terms ?? []), ...paths, doc.projectId, doc.specId, doc.deliveryId, doc.roundId].filter(Boolean).join('\n')
      try {
        assertNoMemorySecrets('search-index', [doc.title, doc.body, keys, doc.id, doc.updatedAt].join('\n'))
      } catch { continue }
      if (previous) this.remove?.run(previous.rowId)
      const result = this.insert?.run(doc.id, tokens(doc.title), tokens(doc.body), tokens(keys), paths.map(pathKey).join(' '))
      const updatedMs = Date.parse(doc.updatedAt) || 0
      this.entries.set(doc.id, {
        ...doc, fingerprint, rowId: result ? Number(result.lastInsertRowid) : ++this.rowId, updatedMs,
        normalized: [doc.title, doc.body, keys].join('\n').normalize('NFKC').toLowerCase().replaceAll('\\', '/'),
        verifiedMs: Date.parse(doc.verifiedAt ?? '') || updatedMs,
      })
      next.add(doc.id)
    }
    for (const id of old ?? []) {
      if (next.has(id)) continue
      const doc = this.entries.get(id)
      if (doc) this.remove?.run(doc.rowId)
      this.entries.delete(id)
    }
    if (next.size) this.groups.set(group, next)
    else this.groups.delete(group)
  }

  /** No candidate cap. Check visibility before counting, sorting or returning a page. */
  ranked(terms: string[], allow: (doc: SearchEntry) => boolean) {
    const results: { doc: SearchEntry, score: number }[] = []
    if (terms.length) {
      const exact = exactMatches(terms)
      if (!this.match) {
        // Recreated from authoritative rows. Never trust a partially refreshed FTS projection.
        for (const doc of this.entries.values()) {
          if (!allow(doc) || !exact(doc)) continue
          if (terms.every(term => doc.normalized.includes(term) ||
            doc.pathPrefixes?.some(path => cleanPath(term).startsWith(cleanPath(path) + '/'))))
            results.push({ doc, score: 0 })
        }
      } else for (const row of this.match.iterate(terms.map(expression).join(' AND '))) {
        const doc = this.entries.get(String(row.id))
        if (doc && allow(doc) && exact(doc)) results.push({ doc, score: Number(row.score) })
      }
    } else {
      for (const doc of this.entries.values()) if (allow(doc)) results.push({ doc, score: 0 })
    }
    return results.sort((a, b) => a.score - b.score || b.doc.verifiedMs - a.doc.verifiedMs ||
      (a.doc.id < b.doc.id ? -1 : a.doc.id > b.doc.id ? 1 : 0))
  }
}
