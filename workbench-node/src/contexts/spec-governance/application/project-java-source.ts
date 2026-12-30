import { createRequire } from 'node:module'
import type { CstNode } from 'java-parser'

const load = createRequire(import.meta.url)
const serviceLayer = /(?:Service|UseCases?|Port|Gateway|Store|Repository|Mapper|Dao|DAO|Facade|Client|Adapter)(?:Impl)?$/
// Static business rules can delegate to another service even when no
// service property appears on the caller. A value like getDataScope is not a type.
const policy = /(?:^|\.)\p{Lu}[\p{L}\p{N}_$]*(?:Policy|Scope|Projection|Rules)$/u
const tracked = (name: string) => serviceLayer.test(name) || policy.test(name)
const platform = /^(?:java|javax|jakarta|org\.springframework|org\.apache\.ibatis|com\.baomidou|tools\.jackson|com\.fasterxml\.jackson|org\.mapstruct)\./
const session = /(?:^|\.)(?:SqlSession|SqlSessionTemplate)$/
const identifier = /^[\p{L}_$][\p{L}\p{N}_$]*$/u
type Call = { from: string; target: string; method: string; multiple?: boolean }
type Deferred = { target: string; multiple: boolean }

// A typed provider delegates to its value. A registry or collection can
// dispatch at runtime, so every implementation in the binding must be read.
function deferred(parts: string[], injected: boolean, resolve: (type: string) => string): Deferred | undefined {
  const start = parts.indexOf('<')
  if (start < 1) return
  const wrapper = parts[start - 1]
  const single = /^(?:Provider|ObjectProvider|ObjectFactory)$/.test(wrapper)
  if (!single && !/^(?:Map|List|Set|Collection|Optional)$/.test(wrapper)) return
  const types = parts.slice(start + 1, -1)
  const items = types.filter((t, i) => tracked(t) && types[i + 1] !== '.')
  if (!items.length && !(single && injected)) return
  const value = types.slice(wrapper === 'Map' ? types.indexOf(',') + 1 : 0).join('')
  const plain = /^[\w$.]+$/.test(value) && items.length <= 1
  return { target: plain ? resolve(value) : '', multiple: !single }
}
export type Unit = {
  name: string; path: string; calls: Call[]; parents: string[]; wildcards: string[]; methods: Set<string>; records: Set<string>
  routes: Map<string, string>; abstract: boolean; mapper: boolean; base: boolean; mapped: Map<string, boolean>
}

// Only literal, single Spring mappings can narrow a class to a handler.
function mapping(parts: string[]) {
  if (parts.length === 2) return ''
  const pos = ['path', 'value'].includes(parts[3]) && parts[4] === '=' ? 5 : 3
  if (/^"\/[\w{}./-]*"$/.test(parts[pos]) && [')', ','].includes(parts[pos + 1])) return parts[pos].slice(1, -1)
}

// Use the Java grammar for types, declarations and methods. Never run javac,
// annotation processors, Spring or project code when reading evidence.
export function javaUnit(path: string, code: string): Unit {
  const { lexAndParse } = load('java-parser') as typeof import('java-parser')
  const { tokens, cst } = lexAndParse(code)
  if (tokens.length > 32_000) throw new RangeError()
  const words = tokens.map(t => t.image)
  let depth = 0
  const levels = words.map(t => {
    const before = depth
    if (t === '{') depth++
    if (t === '}') depth--
    return before
  })
  const starts = new Map(tokens.map((t, i) => [t.startOffset, i]))
  const ends = new Map(tokens.map((t, i) => [t.endOffset, i + 1]))
  function wordsOf(n: CstNode) {
    return words.slice(starts.get(n.location.startOffset), ends.get(n.location.endOffset))
  }
  const nested = new Set<string>()
  const records = new Set<string>()
  const imports = new Map<string, string>()
  const statics = new Map<string, string>()
  type Binding = { from: number; until: number; target?: string; alias?: string; field?: boolean; deferred?: Deferred }
  const variables = new Map<string, Binding[]>()
  function binding(id: string, at: number, field = false, hops = 0): Binding | undefined {
    if (hops > 12) throw new RangeError()
    const item = variables.get(id)?.find(b => b.from <= at && at < b.until && (!field || b.from < 0))
    if (!item?.alias) return item
    return binding(item.alias, item.from - 1, item.field, hops + 1)
  }
  const wildcards: string[] = []
  const belongs = new Array<string>(words.length)
  const declarations = new Set<number>()
  const methods = new Set<string>()
  const parents: string[] = []
  const inherited: Call[] = []
  const mapped = new Map<string, boolean>()
  const routes = new Map<string, string>()
  let component = false, mappingGenerator = false, sqlMapper = false, mapStar = false, sqlStar = false
  let prefix: string | undefined = ''
  const simple = path.split('/').pop()!.slice(0, -5)
  let pkg = '', isAbstract = false, base = false, isInterface = false, declared = false
  function resolve(name: string) {
    if (name.includes('.')) {
      const [owner] = name.split('.')
      if (/^\p{Lu}/u.test(owner) && policy.test(name))
        return (imports.get(owner) ?? pkg + owner) + name.slice(owner.length)
      return name
    }
    if (nested.has(name)) return pkg + simple
    if (imports.has(name)) return imports.get(name)!
    if (wildcards.length) return name
    return pkg + name
  }
  const stack = [{ node: cst, limit: words.length }]
  let left = 240_000
  while (stack.length) {
    if (--left < 0) throw new RangeError()
    const { node, limit } = stack.pop()!
    const until = /^(block|.*[Mm]ethodDeclaration|constructorDeclaration|.*[Ff]orStatement|lambdaExpression)$/.test(node.name)
      ? ends.get(node.location.endOffset)! : limit
    const children = Object.values(node.children).flat().filter(c => 'children' in c) as CstNode[]
    for (let i = children.length - 1; i >= 0; i--) stack.push({ node: children[i], limit: until })
    const level = levels[starts.get(node.location.startOffset)!]
    switch (node.name) {
      case 'packageDeclaration': {
        const value = wordsOf(node)
        pkg = value.slice(value.indexOf('package') + 1, -1).join('') + '.'
        break
      }
      case 'importDeclaration': {
        const value = wordsOf(node)
        const key = value.at(-2)!
        const isStatic = value[1] === 'static'
        const name = value.slice(isStatic ? 2 : 1, isStatic ? -3 : -1).join('')
        if (isStatic && tracked(name) && !platform.test(name)) {
          if (key === '*') inherited.push({ from: '', target: name, method: '*' })
          else {
            if (statics.has(key)) throw new RangeError()
            statics.set(key, name)
          }
        } else if (!isStatic && key !== '*') imports.set(key, name)
        else if (!isStatic && name === 'org.mapstruct.*') mapStar = true
        else if (!isStatic && name === 'org.apache.ibatis.annotations.*') sqlStar = true
        else if (!isStatic && !platform.test(name)) wildcards.push(name.slice(0, -1))
        break
      }
      case 'normalInterfaceDeclaration':
      case 'normalClassDeclaration':
      case 'recordDeclaration':
      case 'enumDeclaration':
        if (level === 1) {
          nested.add(wordsOf(node)[1])
          if (node.name === 'recordDeclaration') records.add(wordsOf(node)[1])
        }
        if (!level && wordsOf(node)[1] === simple) {
          declared = true
          isInterface = node.name === 'normalInterfaceDeclaration'
        }
        break
      case 'interfaceDeclaration':
      case 'classDeclaration':
        if (level) break
        for (const child of children) if (child.name === 'interfaceModifier' || child.name === 'classModifier') {
          const parts = wordsOf(child)
          if (parts[0] !== '@') continue
          const annotation = parts.slice(1, parts.includes('(') ? parts.indexOf('(') : undefined).join('')
          if (annotation === 'org.mapstruct.Mapper') mappingGenerator = true
          if (annotation === 'org.apache.ibatis.annotations.Mapper') sqlMapper = true
          if (annotation !== 'Mapper') continue
          if (!imports.has('Mapper') && mapStar && sqlStar) throw new RangeError()
          mappingGenerator = imports.get('Mapper') === 'org.mapstruct.Mapper' || !imports.has('Mapper') && mapStar
          sqlMapper = imports.get('Mapper') === 'org.apache.ibatis.annotations.Mapper' || !imports.has('Mapper') && sqlStar
        }
        for (const child of children) if (child.name === 'classModifier') {
          const parts = wordsOf(child)
          if (parts[1] === 'RequestMapping') prefix = mapping(parts)
          if (parts[0] === '@' && parts.some(t => /^(?:Service|Component|Repository|RestController|Controller)$/.test(t)))
            component = true
        }
        if (children.some(c => c.name === 'classModifier' && wordsOf(c)[0] === 'abstract')) isAbstract = true
        break
      case 'classImplements':
      case 'classExtends':
      case 'interfaceExtends': {
        if (level) break
        let depth = 0, name = ''
        for (const word of [...wordsOf(node).slice(1), ',']) {
          if (word === '<') depth++
          else if (word === '>') depth--
          else if (!depth && word === ',') {
            if (['BaseMapper', 'BasePlusRepository'].includes(name)) base = true
            else {
              const target = resolve(name)
              parents.push(target)
              if (node.name === 'classExtends' && tracked(target) && !platform.test(target))
                inherited.push({ from: '', target, method: '<super>' })
            }
            name = ''
          } else if (!depth) name += word
        }
        break
      }
      case 'methodDeclaration':
      case 'interfaceMethodDeclaration': {
        const declarator = (node.children.methodHeader[0] as CstNode).children.methodDeclarator[0] as CstNode
        const name = wordsOf(declarator)[0]
        const start = starts.get(node.location.startOffset)!
        const at = starts.get(declarator.location.startOffset)!
        declarations.add(at)
        if (level !== 1) break
        // java-parser also represents a member record as a method returning "record".
        if (words[at - 1] === 'record') {
          nested.add(name)
          records.add(name)
          break
        }
        if (methods.has(name)) routes.delete(name)
        else if (prefix !== undefined) for (const child of children) if (child.name === 'methodModifier') {
          const parts = wordsOf(child)
          const verb = /^(Get|Post|Put|Patch|Delete|Head)Mapping$/.exec(parts[1])?.[1]
          const path = verb && mapping(parts)
          if (verb && path !== undefined) routes.set(name, verb.toUpperCase() + ' ' + prefix + path)
        }
        methods.add(name)
        // Inline classes and lambdas execute within the containing method.
        if (!belongs[start]) belongs.fill(name, start, ends.get(node.location.endOffset))
        if (node.name !== 'interfaceMethodDeclaration') break
        const parts = wordsOf(node)
        if (parts.some((t, i) => t === '@' && /^(?:ResultMap|Results|One|Many|Lang|(?:Select|Insert|Update|Delete)Provider)$/.test(parts[i + 1]) ||
            t.startsWith('"') && /<include\s/i.test(t))) throw new RangeError()
        const xml = parts.at(-1) === ';' && !parts.some((t, i) =>
          t === '@' && ['Select', 'Insert', 'Update', 'Delete'].includes(parts[i + 1]))
        if (mapped.has(name) && simple.endsWith('Mapper')) throw new RangeError()
        mapped.set(name, xml)
        break
      }
      case 'lambdaParameters':
      case 'conciseLambdaParameter': {
        if (node.children.Identifier) {
          const id = wordsOf(node)[0]
          const list = variables.get(id) ?? []
          list.unshift({ from: starts.get(node.location.startOffset)!, until })
          variables.set(id, list)
        }
        break
      }
      case 'regularLambdaParameter':
      case 'fieldDeclaration':
      case 'variableParaRegularParameter':
      case 'localVariableDeclaration':
      case 'recordComponent': {
        const type = children.find(n => ['unannType', 'localVariableType', 'lambdaParameterType'].includes(n.name))
        if (!type) break
        const parts = wordsOf(type)
        const value = parts.join('').split('<')[0]
        const names = children.find(n => n.name === 'variableDeclaratorList')
        const modifiers = children.filter(c => c.name === 'fieldModifier').flatMap(wordsOf)
        const injected = level === 1 && !modifiers.includes('static') && !modifiers.includes('Value') &&
          (modifiers.some(t => /^(?:Autowired|Inject|Resource)$/.test(t)) ||
            component && modifiers.includes('final') && !!names && !wordsOf(names).includes('=')) &&
          /^(?:[\w$]+\.)*\p{Lu}[\p{L}\p{N}_$]*$/u.test(value) &&
          !/^(?:String|Long|Integer|Short|Byte|Double|Float|Boolean|Character|Object|Class)$/.test(value)
        const ids = names ? names.children.variableDeclarator.map(n => wordsOf(n as CstNode)[0]) : [wordsOf(node).at(-1)!]
        for (const id of ids) {
          const field = node.name === 'fieldDeclaration' || node.name === 'recordComponent'
          const item: Binding = { from: field ? -1 : starts.get(node.location.startOffset)!, until }
          item.deferred = deferred(parts, injected, resolve)
          if (value === 'var') {
            const expr = wordsOf(node)
            const from = expr.indexOf('=') + 1
            if (expr[from] === 'new' && tracked(expr[from + 1])) item.target = resolve(expr[from + 1])
            else if (expr[from] === 'this' && expr[from + 1] === '.' && expr.length === from + 3) {
              item.alias = expr[from + 2]
              item.field = true
            } else if (identifier.test(expr[from]) && expr.length === from + 1) item.alias = expr[from]
          } else if (injected || tracked(value) || session.test(value)) item.target = resolve(value)
          const list = variables.get(id) ?? []
          if (list.length >= 256) throw new RangeError()
          if (field) list.push(item)
          else list.unshift(item)
          variables.set(id, list)
        }
        break
      }
    }
  }
  if (!declared && !/\/(?:package|module)-info\.java$/.test(path)) throw new RangeError()

  const calls: Call[] = [...inherited]
  const name = pkg + simple
  for (let i = 0; i < words.length; i++) {
    const receiver = words[i], op = words[i + 1], method = words[i + 2]
    const from = belongs[i] ?? ''
    if (declarations.has(i)) continue
    if (op === '(' && methods.has(receiver) && (words[i - 1] !== '.' || ['this', simple].includes(words[i - 2])))
      calls.push({ from, target: name, method: receiver })
    if (receiver === 'getBean' && op === '(' || receiver === 'Class' && method === 'forName') throw new RangeError()
    if (op === '(' && /^get\p{Lu}/u.test(receiver) && serviceLayer.test(receiver)) throw new RangeError()
    if (op === '(' && tracked(receiver) && words[i - 1] === 'new') {
      const target = resolve(receiver)
      if (!platform.test(target) && target !== name) calls.push({ from, target, method: '<init>' })
    }
    if (op === '(' && statics.has(receiver)) calls.push({ from, target: statics.get(receiver)!, method: receiver })
    if (op !== '::' && (op !== '.' || words[i + 3] !== '(') || !identifier.test(method)) continue
    if (words[i - 1] === 'new' && op === '.' && /^\p{Lu}/u.test(method)) continue
    let target: string | undefined
    const variable = binding(receiver, i, words[i - 1] === '.' && words[i - 2] === 'this')
    if (variable?.deferred) {
      const { target, multiple } = variable.deferred
      const chained = !multiple && /^(?:get|getObject|getIfAvailable|getIfUnique)$/.test(method) &&
        words[i + 4] === ')' && words[i + 5] === '.' && words[i + 7] === '('
      calls.push({ from, target, multiple, method: chained ? words[i + 6] : '*' })
      continue
    }
    if (receiver === 'this' || receiver === simple) target = name
    else if (variable) target = variable.target
    else if (tracked(receiver)) {
      if (!/^\p{Lu}/u.test(receiver)) throw new RangeError()
      let at = i
      while (at >= 2 && words[at - 1] === '.' && identifier.test(words[at - 2])) at -= 2
      target = resolve(words.slice(at, i + 1).join(''))
    }
    // A field can reference a member type declared later in this file.
    if (target && nested.has(target.startsWith(pkg) ? target.slice(pkg.length) : target)) target = name
    if (target && session.test(target) && /^(?:select\w*|insert|update|delete)$/.test(method)) {
      const text = words[i + 4]
      if (!/^"[\w$.]+"$/.test(text) || ![')', ','].includes(words[i + 5])) throw new RangeError()
      calls.push({ from, target: '', method: text.slice(1, -1) })
      continue
    }
    if (target && !platform.test(target)) calls.push({ from, target, method })
  }
  const mapper = isInterface && !mappingGenerator && (simple.endsWith('Mapper') || sqlMapper)
  if (wildcards.length) wildcards.unshift(pkg)
  return { path, name, calls, parents, wildcards, methods, records, abstract: (isAbstract || isInterface) && !mappingGenerator,
    mapper, base, mapped, routes }
}
