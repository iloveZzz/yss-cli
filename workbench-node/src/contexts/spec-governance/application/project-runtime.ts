import { z } from 'zod'
import { digest, identifier, sha256 } from '../../../protocol.js'
import { projectFile, readLocal } from '../../../kernel/app-paths.js'
import { projectImports } from './project-imports.js'
import { hasLibrary } from './project-xml.js'
import { openApiReview } from './project-openapi.js'

const path = z.string().min(1).max(256)
const stamp = z.object({ path, sha256: digest }).strict()
const common = { entry: identifier, head: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/) }
const className = path.regex(/^[\w$]+(?:\.[\w$]+)+$/)
const build = z.object({
  ...common, format: z.literal('yss-build/1'), branch: path, contract: stamp,
  libraries: z.array(z.object({
    pom: path.regex(/(?:^|\/)pom\.xml$/), group: identifier, artifact: identifier,
    type: className, sha256: digest,
  }).strict()).max(32).optional(),
  files: z.array(stamp.extend({ output: digest.optional() })).min(1).max(256),
}).strict()
const route = z.object({ method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD']),
  path: path.regex(/^\/[\w{}./-]*$/) }).strict()
const observation = z.object({ run: identifier, request: route })
const runtime = observation.extend({
  ...common, format: z.literal('yss-runtime/1'), build: digest, contract: digest, loaded: z.array(stamp).min(1).max(256),
  databaseId: z.string().regex(/^[\w-]{1,64}$/).optional(),
  handler: z.object({ path, method: identifier }).strict().optional(),
  bindings: z.array(z.object({ type: className, implementations: z.array(className).min(1).max(64) }).strict()).max(32).optional(),
}).strict()
type Stamp = z.infer<typeof stamp>
export type Endpoint = Stamp & { entry: string; head: string; branch: string; root: string; bytes: Buffer; repository?: string; recent?: Set<string> }
export type Originals = { docs: Map<string, unknown>; readings: { path: string; pointer: string }[] }
export type Runtime = { operation: string; compared: boolean; endpoints: number; outputs: number; implementations?: number }
type Result = { issue?: string; changed?: string; digest?: string; runtime?: Runtime }
const distinct = (files: Stamp[]) => new Set(files.map(f => f.path.normalize('NFC').toLowerCase())).size === files.length

// A partial set or an unsupported revision must not downgrade to older evidence.
export function runtimeArtifact(path: string, doc: unknown) {
  const format = (doc as { format?: unknown })?.format
  return /\.yss-(?:build|runtime)\.json$/i.test(path) || typeof format === 'string' && /^yss-(?:build|runtime)\//i.test(format)
}

function workspace(root: string, safe: (path: string) => boolean) {
  const cache = new Map<string, { bytes: Buffer; digest: string }>()
  const imports = projectImports(root, safe)
  let left = 16 * 1024 * 1024
  function read(path: string) {
    if (cache.has(path)) return cache.get(path)
    if (!safe(path) || cache.size >= 256 || left <= 0) return
    const bytes = readLocal(projectFile(root, path), Math.min(left, 2 * 1024 * 1024))
    left -= bytes.length
    if (!bytes.length) return
    imports.inspect(path, bytes)
    const input = { bytes, digest: sha256(bytes) }
    cache.set(path, input)
    return input
  }
  return { read, imports }
}

// Bind original build inputs to the artifacts read by each running process.
// This is consistency checking, not attestation. Never execute a project or use
// a path supplied by an observation as the root of a checkout.
export function runtimeReview(safe: (path: string) => boolean) {
  const workspaces = new Map<string, ReturnType<typeof workspace>>()
  const openApi = openApiReview()
  return (endpoints: Endpoint[], inputs: Stamp[], evidence: Stamp[], { docs, readings }: Originals): Result => {
    const builds = new Map<string, { digest: string; record: z.infer<typeof build> }>()
    const runs = new Map<string, z.infer<typeof runtime>>()
    const invalid = { issue: '构建、运行记录或业务读回不完整，请核对同次联调的各端原件。' }
    for (const item of evidence) {
      const doc = docs.get(item.path)
      if (!runtimeArtifact(item.path, doc)) continue
      const b = build.safeParse(doc)
      if (b.success && !/\.yss-runtime\.json$/i.test(item.path) && !builds.has(b.data.entry))
        builds.set(b.data.entry, { digest: item.sha256, record: b.data })
      else {
        const r = runtime.safeParse(doc)
        if (!r.success || /\.yss-build\.json$/i.test(item.path) || runs.has(r.data.entry)) return invalid
        runs.set(r.data.entry, r.data)
      }
    }
    const rootRun = runs.get(endpoints[0].entry)
    if (!rootRun || builds.size !== endpoints.length || runs.size !== endpoints.length || !readings.length) return invalid
    const { run, request } = rootRun
    function matches(value: z.infer<typeof observation>) {
      return run === value.run && request.method === value.request.method && request.path === value.request.path
    }
    for (const { path, pointer } of readings) {
      const doc = docs.get(path)
      const read = observation.safeParse(doc)
      if (runtimeArtifact(path, doc) || /^\/(?:run|request)(?:\/|$)/.test(pointer) ||
          !read.success || !matches(read.data)) return invalid
    }
    // Run metadata, request echoes and transport status arrays do not
    // establish a business result. An entity's own status is still useful.
    const metadata = /^\/(?:status|statusCode|success|ok|passed|elapsed|httpStatus|duration|at|timestamp|receivedAt|port|payloads?|headers?)(?:\/|$)/i
    if (readings.every(r => metadata.test(r.pointer)))
      return { issue: '仅核到请求信息或 HTTP 状态，请补充本条对应的业务结果。' }
    let outputs = 0, implementations = 0
    for (const [index, endpoint] of endpoints.entries()) {
      const { root, entry, sha256: contract, head, branch } = endpoint
      const b = builds.get(entry), r = runs.get(entry)
      if (!b || !r || !matches(r)) return invalid
      const { record: compiled } = b
      const changed = { changed: entry, issue: entry + ' 的构建、运行版本或契约不符，请补验该接口。' }
      if (compiled.head !== head || compiled.branch !== branch || compiled.contract.path !== endpoint.path ||
          compiled.contract.sha256 !== contract ||
          r.head !== head || r.build !== b.digest || r.contract !== contract) return changed
      const libraries = new Map<string, string>()
      const produced = compiled.files.filter(f => f.output)
      for (const lib of compiled.libraries ?? []) {
        if (!lib.type.startsWith(lib.group + '.') || libraries.has(lib.type) || !compiled.files.some(f => f.path === lib.pom))
          return invalid
        libraries.set(lib.type, lib.pom.slice(0, -'pom.xml'.length))
        produced.push({ path: lib.type.replaceAll('.', '/') + '.class', output: lib.sha256, sha256: lib.sha256 })
      }
      if (!distinct(compiled.files) || !distinct(produced) || !distinct(r.loaded) || produced.length !== r.loaded.length ||
          !produced.every(f => r.loaded.some(v => v.path === f.path && v.sha256 === f.output)) ||
          !produced.some(f => /\.(?:java|[cm]?[tj]sx?|vue)$/i.test(f.path) && !/(?:^|\/)(?:tests?|__tests__|__mocks__)\/|\.(?:test|spec|mock)\.[^/]+$/i.test(f.path)) ||
          compiled.files.some(f => /\.(?:java|xml)$/i.test(f.path) && !f.output && !/(?:^|\/)pom\.xml$/.test(f.path)))
        return { changed: entry, issue: entry + ' 运行时加载的内容与构建产物不一致，请复核。' }
      if (index === 0 && (compiled.files.length !== inputs.length ||
          inputs.some(f => !compiled.files.some(g => f.path === g.path && f.sha256 === g.sha256)))) return invalid
      const project = workspaces.get(root) ?? workspace(root, safe)
      workspaces.set(root, project)
      try {
        for (const f of compiled.files) {
          const input = project.read(f.path)
          if (!input) return invalid
          if (input.digest !== f.sha256) return { changed: entry, issue: entry + ' 构建输入已变 · ' + f.path }
        }
        for (const lib of compiled.libraries ?? []) {
          const pom = project.read(lib.pom)
          if (!pom || !hasLibrary(pom.bytes, lib.group, lib.artifact)) return invalid
        }
      } catch { return { issue: entry + ' 的构建输入暂不可核实。' } }
      if (!r.handler && produced.some(f => /\.java$/i.test(f.path)))
        return { issue: entry + ' 缺少 Java 实际入口，请核对同次请求命中的控制器和方法。' }
      const handler = r.handler && { ...r.handler, route: r.request.method + ' ' + r.request.path }
      const issue = project.imports.issue(compiled.files, new Set(produced.map(f => f.path)), {
        database: r.databaseId, handler, libraries, bindings: r.bindings,
      })
      if (issue) return { issue: entry + ' · ' + issue }
      outputs += produced.length
      implementations += new Set(r.bindings?.flatMap(b => b.implementations)).size
    }
    try {
      const result = openApi(endpoints, request, path => inputs.some(i => i.path === path)
        ? workspaces.get(endpoints[0].root)?.read(path)?.bytes : undefined)
      return { digest: result.digest, runtime: { operation: result.operation, compared: result.compared,
        endpoints: endpoints.length, outputs, implementations: implementations || undefined } }
    } catch { return { issue: '接口、契约内容或生成来源无法核对，请复核两端的原始契约和实测请求。' } }
  }
}
