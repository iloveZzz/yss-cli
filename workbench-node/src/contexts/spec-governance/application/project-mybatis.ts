import { qualified, xmlRoot } from './project-xml.js'

type Reference = { id: string; kind: string }
export type Mapping = { id: string; kind: string; links: Reference[]; database?: string }
const statement = /^(?:select|update|insert|delete)$/
const standard = /<!DOCTYPE\s+mapper\s+PUBLIC\s+["']-\/\/mybatis.org\/\/DTD Mapper 3\.0\/\/EN["']\s+["']https?:\/\/mybatis\.org\/dtd\/mybatis-3-mapper\.dtd["']\s*>/

// Read only the XML supplied for this AC. Strip the well-known declaration;
// do not resolve DTDs, entities, substitution variables or resources by name.
export function mapperXml(path: string, source: string): Mapping[] {
  if (!/(?:^|\/)(?:mappers?|mybatis)\//i.test(path) && !/mapper\.xml$/i.test(path) && !/<mapper(?:\s|>)/.test(source)) return []
  const root = xmlRoot(source.replace(standard, ''))
  const namespace = root.getAttribute('namespace') ?? ''
  if (root.tagName !== 'mapper' || !qualified.test(namespace)) throw new RangeError()
  const items: Mapping[] = []
  for (let node = root.firstChild; node; node = node.nextSibling) {
    if (node.nodeType !== 1) continue
    const el = node as Element
    const key = el.getAttribute('id') ?? ''
    if (el.tagName === 'cache') continue
    const database = el.hasAttribute('databaseId') ? el.getAttribute('databaseId')! : undefined
    if (!qualified.test(key) || key.includes('.') || database !== undefined && !/^[\w-]{1,64}$/.test(database))
      throw new RangeError()
    const row: Mapping = { id: namespace + '.' + key, kind: el.tagName, links: [], database }
    const stack = [el]
    while (stack.length) {
      const part = stack.pop()!
      function link(attr: string, kind: string) {
        for (const key of (part.getAttribute(attr) ?? '').split(',')) {
          const id = key.trim()
          if (!qualified.test(id)) throw new RangeError()
          row.links.push({ id: id.includes('.') ? id : namespace + '.' + id, kind })
        }
      }
      if (part.tagName === 'include') link('refid', 'sql')
      if (part.hasAttribute('extends')) link('extends', 'resultMap')
      if (part.hasAttribute('resultMap')) link('resultMap', 'resultMap')
      if (part.hasAttribute('select')) link('select', 'select')
      if (part.hasAttribute('parameterMap')) link('parameterMap', 'parameterMap')
      for (let child = part.firstChild; child; child = child.nextSibling)
        if (child.nodeType === 1) stack.push(child as Element)
    }
    items.push(row)
  }
  return items
}

export function mappingIssue(rows: Mapping[], calls: Set<string>, database?: string) {
  // MyBatis keeps statements, reusable fragments and result maps in
  // separate registries. A query can legitimately share its result map's id.
  const keyOf = (kind: string, id: string) => (statement.test(kind) ? 'statement' : kind) + ':' + id
  const index = new Map<string, Mapping>()
  const keys = new Set<string>()
  for (const row of rows) {
    if (row.database && !database) return '无法确定 MyBatis 数据库方言，请核对实际加载记录。'
    const name = keyOf(row.kind, row.id)
    const key = [row.database, name].join('/')
    if (keys.has(key)) return 'MyBatis 映射重名，请核对实际加载的 SQL。'
    keys.add(key)
    if (row.database ? row.database === database : !index.has(name)) index.set(name, row)
  }
  for (const id of calls) if (!index.has(keyOf('statement', id)))
    return '漏列 MyBatis 语句或命名空间不符 · ' + id
  const done = new Set<string>()
  const active = new Set<string>()
  function check(row: Mapping): string | undefined {
    const key = keyOf(row.kind, row.id)
    if (done.has(key)) return
    if (active.has(key) || active.size >= 64) return 'MyBatis 映射引用循环或过深 · ' + row.id
    active.add(key)
    for (const { id, kind } of row.links) {
      const next = index.get(keyOf(kind, id))
      if (next?.kind !== kind) return '漏列 MyBatis ' + kind + ' 引用或类型不符 · ' + row.id + ' → ' + id
      const issue = check(next)
      if (issue) return issue
    }
    active.delete(key)
    done.add(key)
  }
  for (const row of index.values()) {
    const issue = check(row)
    if (issue) return issue
  }
}
