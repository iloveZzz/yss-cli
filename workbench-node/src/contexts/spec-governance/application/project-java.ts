import { sha256 } from '../../../protocol.js'
import { syntaxCache } from './project-syntax.js'
import { javaUnit, type Unit } from './project-java-source.js'
import { mapperXml, mappingIssue, type Mapping } from './project-mybatis.js'

const syntax = syntaxCache<Unit | Mapping[]>()

function resolve(from: Unit, name: string, classes: Map<string, Unit>) {
  if (name.includes('.') || !from.wildcards.length) return name
  const candidates = from.wildcards.map(prefix => prefix + name).filter(key => classes.has(key))
  return candidates.length === 1 ? candidates[0] : name
}

// Start from the callers. For a shared service, follow the invoked method,
// including its overloads, local helpers and initializers, not unrelated APIs.
function callsIssue(classes: Map<string, Unit>, sql: Set<string>, { handler, libraries, bindings }: JavaScope = {}) {
  const incoming = new Set<string>()
  const implementations = new Map<string, Unit[]>()
  for (const unit of classes.values()) {
    for (const call of unit.calls) {
      const target = resolve(unit, call.target, classes)
      if (target && target !== unit.name) incoming.add(target)
    }
    if (!unit.abstract) for (const parent of unit.parents) {
      const key = resolve(unit, parent, classes)
      implementations.set(key, [...implementations.get(key) ?? [], unit])
    }
  }
  for (const [name, units] of implementations)
    if (incoming.has(name)) for (const u of units) incoming.add(u.name)
  const bound = new Set<string>()
  for (const { type, implementations: names } of bindings ?? []) {
    const owner = classes.get(type)
    const units = owner?.abstract ? implementations.get(type) ?? [] : owner ? [owner] : []
    if (bound.has(type) || !units.length || units.length !== names.length || !units.every(u => names.includes(u.name)))
      return 'Java 运行装配和实测实现不一致 · ' + type
    bound.add(type)
  }
  const seen = new Map<Unit, Set<string>>()
  const todo: [Unit, string][] = []
  function visit(unit: Unit, method = '*') {
    const used = seen.get(unit) ?? new Set<string>()
    if (used.has('*') || used.has(method)) return
    used.add(method)
    seen.set(unit, used)
    todo.push([unit, method])
  }
  if (handler) {
    const entry = [...classes.values()].find(u => u.path === handler.path)
    if (!entry?.methods.has(handler.method) || entry.abstract ||
        handler.route && entry.routes.get(handler.method) !== handler.route) return 'Java 实际入口与受测方法不一致。'
    visit(entry, handler.method)
  }
  for (const unit of classes.values()) if (!incoming.has(unit.name) && unit.path !== handler?.path) visit(unit)
  let budget = 500_000
  for (;;) {
    while (todo.length) {
      const [from, entry] = todo.pop()!
      if (from.mapper) {
        if (entry === '*') {
          for (const [id, xml] of from.mapped) if (xml) sql.add(from.name + '.' + id)
        } else if (from.mapped.get(entry) ?? !from.base) sql.add(from.name + '.' + entry)
      }
      for (const call of from.calls) {
        if (--budget < 0) return 'Java 调用范围过大，请核对实际加载记录。'
        if (entry !== '*' && call.from && call.from !== entry) continue
        const { method } = call
        const target = resolve(from, call.target, classes)
        if (call.multiple && !bound.has(target) || !target && method === '*')
          return '无法确定 Java 调用的实际实现 · ' + from.path + ' → ' + (target || entry)
        if (!target) { sql.add(method); continue }
        const unit = classes.get(target)
        // Member records share their declaring source. Their nested calls are
        // unscoped in that file, not calls to every method of the outer port.
        if (!unit) {
          const split = target.lastIndexOf('.')
          const parents = split >= 0 ? [target.slice(0, split)] : from.parents.map(p => resolve(from, p, classes))
          const records = parents.map(p => classes.get(p)).filter(u => u?.records.has(target.slice(split + 1)))
          if (records.length === 1 && records[0]) {
            visit(records[0], '<member>')
            continue
          }
        }
        if (!unit && libraries?.has(target) && from.path.startsWith(libraries.get(target)! + 'src/main/java/')) continue
        if (!unit) return '漏列 Java 调用 · ' + from.path + ' → ' + target + '.' + method
        visit(unit, unit.mapper || unit.methods.has(method) ? method : '*')
        if (unit.abstract && !unit.mapper && unit !== from) {
          const matches = implementations.get(target) ?? []
          if (matches.length !== 1 && !bound.has(target) || method !== '*' && unit.mapped.get(method) !== false &&
              matches.some(u => !u.methods.has(method))) return 'Java 实现缺失或无法唯一定位 · ' + target + '.' + method
          for (const match of matches) visit(match, method)
        }
      }
    }
    // A cycle or a separately stamped entry must not disappear from coverage.
    const orphan = [...classes.values()].find(unit => !seen.has(unit))
    if (!orphan) break
    visit(orphan)
  }
}

export type JavaScope = {
  database?: string
  handler?: { path: string; method: string; route?: string }
  libraries?: Map<string, string>
  bindings?: { type: string; implementations: string[] }[]
}

// Only the original stamps of this AC count. Never let a sibling supply
// an omitted service implementation, mapper interface or XML fragment.
export function projectJava() {
  const parsed = new Map<string, Unit | Mapping[] | null>()
  let left = 4 * 1024 * 1024
  function inspect(path: string, bytes: Buffer) {
    if (parsed.has(path) || !/\.(?:java|xml)$/i.test(path)) return
    parsed.set(path, null)
    try {
      if (bytes.length > 512 * 1024 || bytes.length > left) return
      left -= bytes.length
      parsed.set(path, syntax(path + ':' + sha256(bytes), bytes.length, () => {
        const source = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
        return path.endsWith('.java') ? javaUnit(path, source) : mapperXml(path, source)
      }))
    } catch { /* Partial syntax or dynamic lookup cannot establish the graph. */ }
  }
  function issue(files: Set<string>, scope?: JavaScope) {
    const classes = new Map<string, Unit>()
    const xml: Mapping[] = []
    const sql = new Set<string>()
    for (const path of files) {
      const unit = parsed.get(path)
      if (unit === null) return '无法确定 Java 调用或 MyBatis 映射，请核对构建与加载记录 · ' + path
      if (!unit) continue
      if (Array.isArray(unit)) xml.push(...unit)
      else if (classes.has(unit.name)) return 'Java 类型有多个来源，请核对实际加载版本 · ' + unit.name
      else classes.set(unit.name, unit)
    }
    return callsIssue(classes, sql, scope) ?? mappingIssue(xml, sql, scope?.database)
  }
  return { inspect, issue }
}
