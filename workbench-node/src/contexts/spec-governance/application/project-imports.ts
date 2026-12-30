import { lstatSync } from 'node:fs'
import { posix } from 'node:path'
import { isBuiltin } from 'node:module'
import { parse } from '@babel/parser'
import { baseParse, NodeTypes } from '@vue/compiler-core'
import { projectJava, type JavaScope } from './project-java.js'
import { sha256 } from '../../../protocol.js'
import { syntaxCache } from './project-syntax.js'
import { projectModules } from './project-modules.js'
import { projectFile } from '../../../kernel/app-paths.js'

// Compare the runtime edges of declared modules. Never load a project's
// compiler, plugins or configuration, or hash a newly found file as a test input.
type Pattern = { sources: string[]; interpolatedSuffix?: string }
type Edges = { names: Set<string>; uncertain: boolean; patterns?: Pattern[] }
const syntax = syntaxCache<Edges>()
const scripts = /\.(?:[cm]?[jt]sx?|vue)$/i
const roots = /^(?:src|tests?)\//
const extensions = ['.js', '.mjs', '.ts', '.mts', '.jsx', '.tsx', '.cjs', '.cts', '.json', '.vue']
type Token = Record<string, unknown>
function token(value: unknown): Token | undefined {
  return value && typeof value === 'object' && typeof (value as Token).type === 'string' ? value as Token : undefined
}

function edges(file: string, code: string): Edges {
  const names = new Set<string>()
  let uncertain = false
  const patterns: Pattern[] = []
  const direct = new Set<Token>()
  function dynamic(source: unknown, depth = 0) {
    const arg = token(source)
    if (arg?.type === 'ConditionalExpression' && depth < 5) {
      dynamic(arg.consequent, depth + 1)
      dynamic(arg.alternate, depth + 1)
      return
    }
    if (arg?.type === 'TemplateLiteral' && Array.isArray(arg.quasis) && arg.quasis.length === 2) {
      const [start, end] = arg.quasis.map(q => q.value.cooked)
      if (typeof start === 'string' && start.endsWith('/') && typeof end === 'string' && /^\.[\w.-]+$/.test(end) &&
          !start.includes('*')) {
        // An interpolated value may include a slash. esbuild emits a
        // recursive glob, unlike an explicit single-directory Vite glob.
        patterns.push({ sources: [start + '**/*' + end], interpolatedSuffix: end })
        return
      }
    }
    add(source)
  }
  function add(node: unknown, asset = false) {
    const arg = token(node)
    const literal = arg?.type === 'TemplateLiteral' && Array.isArray(arg.quasis) && arg.quasis.length === 1
      ? arg.quasis[0].value.cooked : arg?.type === 'StringLiteral' ? arg.value : undefined
    if (typeof literal !== 'string' || !literal) uncertain = true
    else names.add(asset && !literal.startsWith('/') && !literal.startsWith('.') ? './' + literal : literal)
  }
  const tree = parse(code, {
    sourceType: 'unambiguous', createImportExpressions: true, attachComment: false,
    plugins: [...(/\.([cm]?ts|tsx)$/i.test(file) ? ['typescript' as const] : []),
      ...(/\.[jt]sx$/i.test(file) ? ['jsx' as const] : [])],
  })
  const stack: unknown[] = [tree.program]
  let budget = 100_000
  while (stack.length) {
    if (--budget < 0 || names.size > 256 || patterns.length > 128) return { names, uncertain: true }
    const item = token(stack.pop())
    if (!item) continue
    switch (item.type) {
      case 'ImportDeclaration':
      case 'ExportNamedDeclaration':
      case 'ExportAllDeclaration': {
        const types = Array.isArray(item.specifiers) && item.specifiers.length &&
          item.specifiers.every(s => s.importKind === 'type' || s.exportKind === 'type')
        if (item.source && item.importKind !== 'type' && item.exportKind !== 'type' && !types) add(item.source)
        break
      }
      case 'TSImportEqualsDeclaration':
        if (item.importKind === 'type') continue
        break
      case 'TSExternalModuleReference': add(item.expression); break
      case 'ImportExpression': {
        const start = item.start, end = token(item.source)?.start
        if (typeof start === 'number' && typeof end === 'number' &&
            /@vite-ignore|webpackIgnore\s*:\s*true/.test(code.slice(start, end))) uncertain = true
        else dynamic(item.source)
        break
      }
      case 'NewExpression': {
        if (token(item.callee)?.name !== 'URL' || !Array.isArray(item.arguments)) break
        const base = token(item.arguments[1])
        if (base?.type === 'MemberExpression' && token(base.object)?.type === 'MetaProperty') add(item.arguments[0], true)
        break
      }
      case 'VariableDeclarator':
      case 'AssignmentExpression': {
        const value = token(item.init ?? item.right)
        if (value?.type === 'MetaProperty' || value?.type === 'Identifier' && value.name === 'require') uncertain = true
        break
      }
      case 'MemberExpression':
      case 'OptionalMemberExpression': {
        if (direct.has(item)) break
        const key = token(item.property)
        const method = item.computed ? key?.value : key?.name
        const owner = token(item.object)
        if (owner?.type === 'MetaProperty' && (typeof method !== 'string' || method.startsWith('glob')) ||
            owner?.type === 'Identifier' && (owner.name === 'require' && (method === 'context' || method === 'resolve') ||
              owner.name === 'module' && method === 'require')) uncertain = true
        break
      }
      case 'CallExpression':
      case 'OptionalCallExpression': {
        const callee = token(item.callee)
        if (!callee || !Array.isArray(item.arguments)) break
        if (callee.type === 'Identifier' && callee.name === 'require') add(item.arguments[0])
        if (callee.type !== 'MemberExpression' && callee.type !== 'OptionalMemberExpression') break
        const owner = token(callee.object)
        const key = token(callee.property)
        const method = callee.computed ? key?.value : key?.name
        if (owner?.type === 'MetaProperty') {
          direct.add(callee)
          const argument = token(item.arguments[0])
          const list = argument?.type === 'ArrayExpression' && Array.isArray(argument.elements) ? argument.elements : [argument]
          const options = token(item.arguments[1])
          if (method !== 'glob' || item.arguments.length > 2 || !list.length || list.length > 32 ||
              !list.every(v => token(v)?.type === 'StringLiteral') ||
              item.arguments.length === 2 && (options?.type !== 'ObjectExpression' || !Array.isArray(options.properties) ||
                options.properties.some(p => p.computed || !['eager', 'import', 'query'].includes(p.key?.name ?? p.key?.value))))
            uncertain = true
          else patterns.push({ sources: list.map(v => v.value) })
        }
        if (owner?.type === 'Identifier' && (owner.name === 'module' && method === 'require' ||
            owner.name === 'require' && method === 'resolve')) {
          direct.add(callee)
          if (item.arguments.length !== 1) uncertain = true
          else add(item.arguments[0])
        }
        break
      }
    }
    for (const child of Object.values(item)) {
      if (Array.isArray(child)) stack.push(...child)
      else if (token(child)) stack.push(child)
    }
  }
  return { names, patterns, uncertain }
}

function moduleEdges(file: string, bytes: Buffer): Edges {
  const code = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  if (!/\.vue$/i.test(file)) return edges(file, code)
  const names = new Set<string>()
  const patterns: Pattern[] = []
  const component = baseParse(code, { parseMode: 'sfc' })
  for (const node of component.children) {
    if (node.type !== NodeTypes.ELEMENT) continue
    const attributes = new Map(node.props.flatMap(p => p.type === NodeTypes.ATTRIBUTE ? [[p.name, p.value?.content]] : []))
    const source = attributes.get('src')
    if (source) names.add(source)
    if (node.tag !== 'script') continue
    const lang = attributes.get('lang') ?? 'js'
    if (!/^[jt]sx?$/.test(lang) || !node.innerLoc && !source) return { names, uncertain: true }
    const block = edges(file + '.' + lang, node.innerLoc?.source ?? '')
    if (block.uncertain) return block
    for (const name of block.names) names.add(name)
    patterns.push(...block.patterns ?? [])
  }
  return { names, patterns, uncertain: false }
}


function pathAliases(bytes: Buffer) {
  const config = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)).compilerOptions
  const entries = Object.entries(config?.paths ?? {})
  if (entries.length > 128) throw new RangeError()
  return (name: string) => {
    const matches = entries.filter(([pattern]) => pattern === name || pattern.endsWith('*') && name.startsWith(pattern.slice(0, -1)))
    if (!matches.length) return
    const [pattern, paths] = matches[0]
    if (matches.length !== 1 || !Array.isArray(paths) || paths.length !== 1 || typeof paths[0] !== 'string') return null
    const target = paths[0]
    const base = config?.baseUrl ?? '.'
    if (typeof base !== 'string' || target.startsWith('/') || target.includes('*') !== pattern.endsWith('*')) return null
    return posix.join(base, target.replace('*', () => name.slice(pattern.length - 1)))
  }
}

// One bounded cache per project and per request. A module covered by a sibling
// AC still has to appear among the current AC's own or shared measured inputs.
export function projectImports(root: string, safe: (path: string) => boolean) {
  const java = projectJava()
  const modules = projectModules(root, safe)
  const parsed = new Map<string, Edges>()
  const resolved = new Map<string, string | undefined>()
  let aliases: ReturnType<typeof pathAliases> | undefined
  let bytesLeft = 6 * 1024 * 1024
  let probesLeft = 4096
  function inspect(path: string, bytes: Buffer) {
    java.inspect(path, bytes)
    if (path === 'tsconfig.json') {
      try { aliases = pathAliases(bytes) } catch { /* Ignore unsupported configurations. */ }
      return
    }
    if (parsed.has(path) || !scripts.test(path)) return
    try {
      if (bytes.length <= 1024 * 1024 && bytesLeft >= bytes.length) {
        bytesLeft -= bytes.length
        parsed.set(path, syntax(path + ':' + sha256(bytes), bytes.length, () => moduleEdges(path, bytes)))
        return
      }
    } catch { /* Unsupported syntax must not silently narrow the measured scope. */ }
    parsed.set(path, { names: new Set(), uncertain: true })
  }
  function lookup(base: string) {
    if (resolved.has(base)) return resolved.get(base)
    if (!safe(base)) return
    resolved.set(base, undefined)
    const possible = [base]
    if (/\.[cm]?js$/i.test(base)) possible.push(base.replace(/js$/i, 'ts'))
    else if (!extensions.some(ext => base.endsWith(ext))) {
      for (const ext of extensions) possible.push(base + ext, base + '/index' + ext)
    }
    let match: string | undefined
    for (const path of possible) {
      if (--probesLeft < 0 || path.length > 256) return
      try {
        const stat = lstatSync(projectFile(root, path))
        if (stat.isDirectory() && path === base) continue
        if (!stat.isFile() || match || !safe(path)) return
        match = path
      } catch (err) {
        if (!['ENOENT', 'ENOTDIR'].includes((err as NodeJS.ErrnoException).code ?? '')) return
      }
    }
    resolved.set(base, match)
    return match
  }
  function issue(files: { path: string }[], tests: Set<string> = new Set(), scope?: JavaScope) {
    const inputs = new Set(files.map(f => f.path))
    const unresolved = java.issue(inputs, scope)
    if (unresolved) return unresolved
    const resolve = inputs.has('tsconfig.json') ? aliases : undefined
    const reachable = new Set([...inputs].filter(path => tests.has(path) ||
      /(?:^|\/)(?:src|tests?)\//.test(path) || /\.(?:test|spec)\./.test(path)))
    for (const path of reachable) {
      const entry = parsed.get(path)
      if (!entry) continue
      if (entry.uncertain) return '无法确定运行时依赖，请核对构建或测试记录 · ' + path
      for (const { sources, interpolatedSuffix } of entry.patterns ?? []) {
        try {
          // The conventional Vite @/ root is ambiguous when a measured
          // paths mapping redirects the glob to a different directory.
          for (const raw of sources) {
            const name = raw.replace(/^!/, '')
            if (!name.startsWith('@/')) continue
            const alias = resolve?.(name)
            if (alias !== undefined && alias !== 'src/' + name.slice(2)) throw new RangeError()
          }
          for (const dependency of modules.globs(path, sources, interpolatedSuffix)) {
            if (!inputs.has(dependency)) return '漏列动态模块 · ' + path + ' → ' + dependency + '。请核对实测时的构建范围。'
            reachable.add(dependency)
          }
        } catch { return '动态模块范围无法确定，请核对实际加载记录 · ' + path }
      }
      for (const name of entry.names) {
        const local = name.startsWith('./') || name.startsWith('../')
        let mapped = local ? undefined : resolve?.(name)
        const unknown = '模块引用无法定位，请核对工程配置 · ' + path
        if (mapped === null) return unknown
        if (!mapped && !local && !name.startsWith('@/') && !name.startsWith('/src/') && !roots.test(name)) {
          const pkg = /^([a-zA-Z0-9_][\w.-]*|@[\w.-]+\/[\w.-]+)(?:\/|$)/.exec(name)?.[1]
          if (isBuiltin(name)) continue
          if (!pkg) return unknown
          const workspace = modules.workspace(name, pkg, inputs, path)
          if (workspace.issue) return workspace.issue
          if (!workspace.target) continue
          mapped = workspace.target
        }
        const base = mapped ?? (local ? posix.join(posix.dirname(path), name) :
          name.startsWith('@/') ? 'src/' + name.slice(2) : name.replace(/^\//, ''))
        const dependency = lookup(base.replace(/\/$/, ''))
        if (!dependency) return '本地引用缺失或无法唯一定位，请核对 · ' + path
        reachable.add(dependency)
        if (!inputs.has(dependency)) return '漏列运行依赖 · ' + path + ' → ' + dependency + '。请核对实测时的文件。'
      }
    }
  }
  return { inspect, issue }
}
