import { createHash } from 'node:crypto'
import { accessSync, constants, lstatSync, mkdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { z } from 'zod'
import { WorkbenchError } from '../../../protocol.js'
import type { AgentModelSpec, AgentTurnRequest } from '../types.js'

export const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
export const unavailable = (message: string) => new WorkbenchError('NOT_READY', message, 503)
export const changed = () => new WorkbenchError('CONCURRENT_CHANGE', 'OpenCode 接收服务、授权、模型或档位已变化，请核对原配置。未改投其他目标。', 409)
export const supported = () => process.platform === 'darwin' && process.arch === 'arm64'
export const configDirectory = (dataDir: string) => join(dataDir, 'opencode')
export function executable() {
  const candidates = process.env.YSS_OPENCODE_EXECUTABLE ? [process.env.YSS_OPENCODE_EXECUTABLE] : [
    join(homedir(), '.opencode/bin/opencode'), '/opt/homebrew/bin/opencode', '/usr/local/bin/opencode',
    ...(process.env.PATH ?? '').split(':').filter(isAbsolute).map(dir => join(dir, 'opencode')),
  ]
  for (const candidate of candidates) {
    if (!isAbsolute(candidate)) continue
    try {
      accessSync(candidate, constants.X_OK)
      if (statSync(candidate).isFile()) return realpathSync(candidate)
    } catch { /* try the next installation */ }
  }
  return null
}

const official = 'https://opencode.ai/inference/openai/v1'
const name = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,27}$/)
const modelSchema = z.object({
  id: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:/@~-]{0,127}$/),
  image: z.boolean().optional(),
  imageLimits: z.object({
    maxPerMessage: z.number().int().positive().optional(),
    minEdge: z.number().int().positive().optional(),
    maxAspectRatio: z.number().finite().min(1).optional(),
  }).strict().optional(),
  levels: z.array(z.enum(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])).max(7).default([]),
  contextWindow: z.number().int().min(1024).max(10000000).optional(),
}).strict()
const configSchema = z.object({
  free: z.boolean().default(true),
  providers: z.array(z.object({
    name, baseURL: z.string().max(512).optional(),
    apiKey: z.string().regex(/^[!-~]{1,4096}$/).optional(),
    discoverMagpie: z.boolean().optional(),
    models: z.array(modelSchema).min(1).max(256),
  }).strict()).max(32).default([]),
}).strict()

type ProviderConfig = z.infer<typeof configSchema>['providers'][number]
type DiscoveredModels = z.infer<typeof modelSchema>[]
const discovered = new Map<string, { binding: string; models: DiscoveredModels }>()
const discoveryPending = new Map<string, Promise<DiscoveredModels>>()

// Only catalog entries with a known chat-completions route in the supported
// release. Intersect with the isolated, unsigned ACP catalog on every probe.
const freeModels: z.input<typeof modelSchema>[] = [
  { id: 'big-pickle', image: false, contextWindow: 200000 },
  { id: 'mimo-v2.6-flash-free', image: true, contextWindow: 200000 },
  { id: 'nemotron-3.5-super-vl-free', image: true, contextWindow: 1048576, levels: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh'] },
]
export interface Target {
  readonly model: AgentModelSpec
  readonly free: boolean
  readonly url: string
  readonly key?: string
}
function endpoint(base: string) {
  const url = new URL(base)
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (url.username || url.password || url.search || url.hash ||
      (url.protocol !== 'https:' && !(local && url.protocol === 'http:'))) {
    throw unavailable('服务地址须为 HTTPS 或本机回环 HTTP，不能包含凭据、参数或片段。')
  }
  return url.href.replace(/\/+$/, '') + '/chat/completions'
}
function readConfig(dataDir: string) {
  const dir = configDirectory(dataDir)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const folder = lstatSync(dir)
  if (!folder.isDirectory() || folder.uid !== process.getuid?.() || (folder.mode & 0o022)) throw unavailable('请确认 OpenCode 配置目录归本人所有且其他用户不可写。')
  const path = join(dir, 'providers.json')
  const st = lstatSync(path, { throwIfNoEntry: false })
  if (!st) return configSchema.parse({})
  if (!st.isFile() || st.nlink !== 1 || st.uid !== folder.uid || (st.mode & 0o077) || st.size > 512 * 1024)
    throw unavailable('请使用仅本人可读写的 providers.json 普通文件（权限 600）。')
  return configSchema.parse(JSON.parse(readFileSync(path, 'utf8')))
}

function discoveryBinding(dataDir: string, src: ProviderConfig) {
  if (!src.discoverMagpie) return null
  let url: URL
  try { url = new URL(src.baseURL ?? '') } catch { throw unavailable('Magpie 模型发现需要本机回环服务地址。') }
  if (src.name.toLowerCase() !== 'magpie' || url.protocol !== 'http:' ||
      !['127.0.0.1', '[::1]'].includes(url.hostname) || !/^\/v1\/?$/.test(url.pathname) ||
      url.username || url.password || url.search || url.hash || src.apiKey !== 'magpie') {
    throw unavailable('Magpie 模型发现仅支持本机回环服务和固定客户端标识。')
  }
  return { url: url.href.replace(/\/+$/, '') + '/models', binding: digest([dataDir, src.name, url.href, src.apiKey]) }
}

async function readMagpieModels(url: string): Promise<DiscoveredModels> {
  const response = await fetch(url, {
    headers: { authorization: 'Bearer magpie', 'user-agent': 'opencode' },
    redirect: 'error', signal: AbortSignal.timeout(4000),
  })
  if (!response.ok || !response.body) throw unavailable('无法读取 Magpie 模型目录。')
  const reader = response.body.getReader()
  const chunks: Buffer[] = []
  let size = 0
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.length
      if (size > 2 * 1024 * 1024) throw unavailable('Magpie 模型目录过大。')
      chunks.push(Buffer.from(value))
    }
  } finally { await reader.cancel().catch(() => {}) }
  const body: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  const rows = body && typeof body === 'object' && 'data' in body ? body.data : null
  if (!Array.isArray(rows)) throw unavailable('Magpie 模型目录格式无效。')
  const ids = new Set<string>()
  for (const row of rows) {
    const id = row && typeof row === 'object' && 'id' in row ? row.id : null
    const parsed = modelSchema.safeParse({ id })
    if (!parsed.success) throw unavailable('Magpie 模型目录包含不受支持的模型标识。')
    ids.add(parsed.data.id)
    if (ids.size > 256) throw unavailable('Magpie 模型数量超过当前支持范围。')
  }
  return [...ids].map(id => modelSchema.parse({ id }))
}

// Discovery is opt-in and uses only the explicitly configured local Magpie
// gateway. It never loads OpenCode profiles or the gateway's upstream keys.
export async function refreshModelCatalog(dataDir: string, signal?: AbortSignal) {
  signal?.throwIfAborted()
  const config = readConfig(dataDir)
  let warning: string | null = null
  for (const src of config.providers) {
    const binding = discoveryBinding(dataDir, src)
    if (!binding) continue
    const cacheKey = dataDir + '\0' + src.name
    let pending = discoveryPending.get(binding.binding)
    if (!pending) {
      pending = readMagpieModels(binding.url)
      discoveryPending.set(binding.binding, pending)
      void pending.finally(() => {
        if (discoveryPending.get(binding.binding) === pending) discoveryPending.delete(binding.binding)
      }).catch(() => {})
    }
    let cancel: (() => void) | undefined
    try {
      const models = await (signal ? Promise.race([pending, new Promise<never>((_, reject) => {
        cancel = () => reject(signal.reason)
        signal.addEventListener('abort', cancel, { once: true })
        if (signal.aborted) cancel()
      })]) : pending)
      signal?.throwIfAborted()
      const total = new Set([...src.models.map(item => item.id), ...models.map(item => item.id)])
      if (total.size > 256) throw unavailable('Magpie 模型数量超过当前支持范围。')
      discovered.set(cacheKey, { binding: binding.binding, models })
    } catch {
      signal?.throwIfAborted()
      warning = '暂时无法刷新 Magpie 模型目录，已保留可核对的原选项。'
    } finally { if (cancel) signal?.removeEventListener('abort', cancel) }
  }
  return warning
}

export function catalog(dataDir: string) {
  try {
    const config = readConfig(dataDir)
    const targets: Target[] = []
    const names = new Set<string>()
    const unauthorized = new Set<string>()
    const providers = [...config.providers]
    if (providers.some(src => src.name === 'OpenCode-Free')) throw unavailable('OpenCode-Free 是免登录服务的保留名称，请更换别名。')
    if (config.free) providers.unshift({ name: 'OpenCode-Free', models: freeModels.map(model => modelSchema.parse(model)) })
    for (const src of providers) {
      if (names.has(src.name)) throw unavailable('OpenCode 服务标识重复，请为每个账号使用不同标识。')
      names.add(src.name)
      const free = src.name === 'OpenCode-Free' && config.free
      const url = endpoint(src.baseURL ?? official)
      const key = free ? 'public' : src.apiKey
      if (!src.baseURL && !key) { unauthorized.add(src.name); continue }
      const label = free ? '免登录' : src.baseURL ? '自配' : '已授权'
      const ids = new Set<string>()
      const binding = discoveryBinding(dataDir, src)
      const cached = discovered.get(dataDir + '\0' + src.name)
      const configuredIds = new Set(src.models.map(item => item.id))
      const models = [...src.models, ...(binding && cached?.binding === binding.binding
        ? cached.models.filter(item => !configuredIds.has(item.id)) : [])]
      for (const item of models) {
        if (ids.has(item.id) || new Set(item.levels).size !== item.levels.length) throw unavailable('请移除 OpenCode 配置中重复的模型或档位。')
        ids.add(item.id)
        if (item.imageLimits && !item.image) throw unavailable('仅支持图片的模型可配置 imageLimits，请核对专用配置。')
        // Keep the original identity tag when the user-facing authorization wording changes.
        const fingerprint = digest([src.name, label, url, key, item]).slice(0, 24)
        const provider = src.name + '@' + fingerprint
        const model: AgentModelSpec = {
          provider, id: item.id, custom: !!src.baseURL,
          displayName: [src.name, label === '已授权' ? '专用密钥' : label, new URL(url).host, fingerprint.slice(0, 6), item.id].join(' · '),
          ...(item.imageLimits ? { inputLimits: { images: item.imageLimits } } : {}),
          levels: item.levels, reasoning: !!item.levels.length, contextWindow: item.contextWindow,
          input: item.image ? ['text', 'image'] : ['text'],
          vision: item.image === true ? 'supported' : item.image === false ? 'text_only' : 'unknown',
        }
        targets.push({ free, url, key, model })
      }
    }
    return { targets, unauthorized }
  } catch (e) {
    if (e instanceof WorkbenchError) throw e
    throw unavailable('无法读取 OpenCode 专用目录，请检查 providers.json 的格式和文件权限后重新检测。')
  }
}
export function validateTarget(dataDir: string, model: AgentTurnRequest['model']) {
  if (!supported() || !model) throw unavailable('请在 Apple 芯片 Mac 上明确选择 OpenCode 服务和模型。')
  const { targets, unauthorized } = catalog(dataDir)
  if (unauthorized.has(model.provider.split('@')[0])) throw new WorkbenchError('AUTH_FAILED', '请为该服务在 YSS 专用配置中补充授权。', 503)
  const target = targets.find(t => t.model.provider === model.provider && t.model.id === model.id)
  if (!target) throw changed()
  return target
}
