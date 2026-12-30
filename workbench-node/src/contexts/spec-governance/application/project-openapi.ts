import { createHash } from 'node:crypto'
import { syntaxCache } from './project-syntax.js'
import { isDeepStrictEqual } from 'node:util'
import yaml from 'js-yaml'
import { sha256 } from '../../../protocol.js'
import { remoteKey } from './home-remote.js'

type Fields = Record<string, unknown>
type Contract = { path: string; sha256: string; head: string; repository?: string; recent?: Set<string>; bytes: Buffer }
export type RequestRoute = { method: string; path: string }
// Preserve the source token, including 64-bit limits and decimal precision.
// Floating-point conversion would equate adjacent long values.
class Numeric {
  constructor(readonly source: string) {}
  toString() { return this.source }
}
function exact(value: unknown) {
  if (typeof value !== 'string' || !/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(value)) throw new RangeError()
  return new Numeric(value)
}
const schema = yaml.JSON_SCHEMA.extend({
  implicit: (['int', 'float'] as const).map(kind => new yaml.Type('tag:yaml.org,2002:' + kind, {
    kind: 'scalar', resolve: yaml.types[kind].resolve, construct: exact,
  })),
})

function object(v: unknown): v is Fields {
  return !!v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Numeric)
}

function parsed(bytes: Buffer, json: boolean) {
  const raw = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  // Reject duplicate keys even for JSON. No external resolution or custom tags.
  const value = yaml.load(raw, { schema })
  if (!object(value)) throw new RangeError()
  if (json) {
    const decoded = JSON.parse(raw, (_key, v: unknown, context?: { source?: string }) =>
      typeof v === 'number' ? exact(context?.source) : v)
    if (!isDeepStrictEqual(value, decoded)) throw new RangeError()
  }
  return value
}

function openapi({ bytes, path }: Contract) {
  const doc = parsed(bytes, /\.json$/i.test(path))
  if (typeof doc.openapi !== 'string' || !/^3\.\d+\.\d+$/.test(doc.openapi) ||
      !object(doc.info) || typeof doc.info.version !== 'string' || !object(doc.paths)) throw new RangeError()
  const active = new Set<object>()
  const hash = createHash('sha256')
  let remaining = 6 * 1024 * 1024
  function append(part: string) {
    remaining -= part.length
    if (remaining < 0) throw new RangeError()
    hash.update(part)
  }
  let left = 150_000
  function visit(value: unknown, depth: number) {
    if (--left < 0 || depth > 64 || typeof value === 'number') throw new RangeError()
    if (!value || typeof value !== 'object' || value instanceof Numeric) {
      append(value instanceof Numeric ? value.source : JSON.stringify(value))
      return
    }
    if (active.has(value)) throw new RangeError()
    active.add(value)
    if (object(value) && Object.hasOwn(value, '$ref')) {
      const ref = value.$ref
      if (typeof ref !== 'string' || !/^#(?:\/[\w.~-]+){1,32}$/.test(ref) || /~(?![01])/.test(ref)) throw new RangeError()
      let item: unknown = doc
      for (const key of ref.slice(2).split('/')) {
        const part = key.replaceAll('~1', '/').replaceAll('~0', '~')
        if (!object(item) || !Object.hasOwn(item, part)) throw new RangeError()
        item = item[part]
      }
      if (!object(item)) throw new RangeError()
    }
    if (Object.hasOwn(value, '$dynamicRef') || Object.hasOwn(value, '$id')) throw new RangeError()
    if (Array.isArray(value)) {
      append('[')
      for (const item of value) { visit(item, depth + 1); append(',') }
      append(']')
    } else {
      append('{')
      for (const key of Object.keys(value).sort()) {
        append(JSON.stringify(key) + ':')
        visit((value as Fields)[key], depth + 1)
        append(',')
      }
      append('}')
    }
    active.delete(value)
  }
  visit(doc, 0)
  const paths = new Map<string, string>()
  const names = new Set<string>()
  for (const [path, entry] of Object.entries(doc.paths)) {
    if (!object(entry)) throw new RangeError()
    for (const [verb, operation] of Object.entries(entry)) {
      if (!/^(?:get|post|put|patch|delete|head|options|trace)$/.test(verb) || !object(operation)) continue
      const id = operation.operationId
      if (typeof id !== 'string') continue
      if (names.has(id)) throw new RangeError()
      names.add(id)
      if (/^[\w.-]{1,128}$/.test(id)) paths.set(verb.toUpperCase() + ' ' + path, id)
    }
  }
  return { canonical: hash.digest('hex'), openapi: doc.openapi, paths, version: doc.info.version }
}

const syntax = syntaxCache<ReturnType<typeof openapi>>()

// Only the documented YAML source → JSON snapshot pair is comparable when
// bytes differ. The source record itself must be an original measured input.
export function openApiReview() {
  function read(contract: Contract) {
    const id = contract.sha256 + ':' + /\.json$/i.test(contract.path)
    return syntax(id, contract.bytes.length, () => openapi(contract))
  }
  return (contracts: Contract[], route: RequestRoute, input: (path: string) => Buffer | undefined) => {
    const same = contracts.every(c => c.sha256 === contracts[0].sha256)
    const [client, service] = contracts
    const primary = read(service)
    const operation = primary.paths.get(route.method + ' ' + route.path)
    if (!operation || contracts.some(c => read(c).canonical !== primary.canonical)) throw new RangeError()
    if (!same) {
      if (contracts.length !== 2 || !/\.json$/i.test(client.path) || !/\.ya?ml$/i.test(service.path)) throw new RangeError()
      const raw = input(client.path.replace(/\.json$/i, '.source.json'))
      if (!raw || raw.length > 256 * 1024) throw new RangeError()
      const link = parsed(raw, true)
      const key = typeof link.sourceRepository === 'string' && remoteKey(link.sourceRepository)
      if (!key || sha256(key) !== service.repository || link.sourcePath !== service.path ||
          link.sourceSha256 !== service.sha256 || link.snapshotSha256 !== client.sha256 ||
          link.openapi !== primary.openapi || link.version !== primary.version ||
          typeof link.sourceCommit !== 'string' || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(link.sourceCommit) ||
          !['worktree', 'commit', 'clean'].some(s => link.sourceState === s) ||
          link.sourceCommit !== service.head &&
            (link.sourceState !== 'worktree' || !service.recent?.has(link.sourceCommit))) throw new RangeError()
    }
    return { operation, compared: !same, digest: service.sha256 }
  }
}
