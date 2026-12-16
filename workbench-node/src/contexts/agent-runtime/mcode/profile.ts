import { createHash } from 'node:crypto'
import { accessSync, constants, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import yaml from 'js-yaml'
import { WorkbenchError } from '../../../protocol.js'
import { object } from '../shared/acp-stdio.js'

export { object }
export const digest = (x: unknown) => createHash('sha256').update(JSON.stringify(x)).digest('hex')
export const unavailable = (message: string) => new WorkbenchError('NOT_READY', message, 503)
export const changed = () => new WorkbenchError('CONCURRENT_CHANGE', 'MiniMax Code 的接收服务、账号或模型已变化。已暂停发送，请重新核对原配置。', 409)

export function executable() {
  const candidates = process.env.YSS_MCODE_EXECUTABLE ? [process.env.YSS_MCODE_EXECUTABLE] : [
    join(homedir(), '.minimax-code/bin/mcode'),
    ...(process.env.PATH ?? '').split(':').filter(isAbsolute).map(p => join(p, 'mcode')),
  ]
  for (const p of candidates) {
    if (!isAbsolute(p)) continue
    try { accessSync(p, constants.X_OK); return realpathSync(p) } catch { /* next */ }
  }
  return null
}

// Only this projection reaches the ACP process. Never merge an arbitrary user YAML
// into the executable profile (it may contain hooks, plugins or project MCPs).
const policy = {
  permissionMode: 'default', offline: true, dataContribution: { enabled: false }, promptSuggestion: { enabled: false },
  agents: { default: { persona: { enabled: false }, tools: [], builtinTools: [], skills: [],
    features: { mavis: false, delegation: false, webSearch: false } } },
  memory: { enabled: false, proactive: false, v2_enabled: false, v2: { writeEnabled: false, recallEnabled: false } },
  skills: { external: { enabled: false } }, skillEvolve: { enabled: false }, askUser: { enabled: false },
  beta: Object.fromEntries([
    'autoMemory', 'skillEvolve', 'skillEvolveBuiltinMr', 'skillProposal', 'browserBridge', 'filePanelBrowser',
    'filePanelBrowserMultiTab', 'browserUseTooling', 'browserAgentCursor', 'desktopPlanMode', 'peek', 'keepAlive',
    'promptOverride', 'asr', 'taskHistoryProjectGrouping', 'threadGoal', 'mcodeTools', 'codexOAuth', 'ptc',
    'ptcScripts', 'ptcStore', 'pluginMarketplaces', 'modelAccess', 'advisor', 'reviewStatus', 'compactionModel',
  ].map(k => [k, false])),
}
export function privateDir(path: string) {
  mkdirSync(path, { recursive: true, mode: 0o700 })
  if (!lstatSync(path).isDirectory()) throw unavailable('MiniMax Code 专用配置目录不安全。')
  return realpathSync(path)
}

function read(path: string) {
  if (!existsSync(path)) return ''
  const st = lstatSync(path)
  if (!st.isFile() || st.size > 2_000_000) throw unavailable('MiniMax Code 专用配置文件异常。')
  return readFileSync(path, 'utf8')
}

export type Source = {
  provider: string
  native: string
  label: string
  config: Record<string, unknown>
  models?: Map<string, boolean | undefined>
  oauthDir?: string
  regions?: Record<string, string>
}
function source(name: string, native: string, label: string, config: Source['config'], identity: unknown): Source {
  return { provider: name.slice(0, 42) + '@' + digest([native, identity]).slice(0, 20), native, label, config }
}

// OAuth credentials are bound by mcode to the absolute profile path. Keep that
// login separate from the key-only configuration. Never copy auth.json or tokens.
function account(dir: string): Source | null {
  const auth = join(dir, 'auth')
  if (!existsSync(auth)) return null
  const stateFiles = readdirSync(auth, { recursive: true, encoding: 'utf8' })
    .filter(p => p.endsWith('/auth-state.json'))
  const logins = []
  for (const path of stateFiles) {
    const state = object(JSON.parse(read(join(auth, path))))
    if (!['authenticated', 'refreshing'].includes(String(state.status))) continue
    const json = object(JSON.parse(read(join(auth, path.replace(/auth-state.json$/, 'auth.json')))))
    for (const record of Object.values(object(json.records))) {
      const { loginEpoch, subject, accountId } = object(record)
      if (loginEpoch || subject || accountId) logins.push([path, loginEpoch, subject, accountId])
    }
  }
  if (logins.length !== 1) return null
  const pref = read(join(dir, 'preferences/mcode-region.json'))
  return { ...source('MiniMax-OAuth', 'minimax', 'MiniMax 官方账号', {}, [logins, pref]), oauthDir: dir }
}

// A local model list is not an authorization to load the user's mcode profile.
// Accept only loopback gateways with no secret. Magpie uses a fixed public
// client marker and the mcode user agent, never its upstream provider keys.
function localGatewayOptions(name: string, entry: Record<string, unknown>, url: URL) {
  if (!['127.0.0.1', '[::1]'].includes(url.hostname) || !/^\/(?:v1\/?)?$/.test(url.pathname) ||
      !['anthropic-messages', 'openai-completions', 'openai-responses', 'google-generative-ai'].includes(String(entry.api))) return null
  const { authMode, apiKey, headers } = object(entry.options)
  const magpie = name.toLowerCase() === 'magpie'
  if (Object.entries(object(headers)).some(([key, value]) =>
    !magpie || key.toLowerCase() !== 'user-agent' || value !== 'minimax-code')) return null
  if (authMode === 'none' && !apiKey) return { baseURL: url.href, authMode: 'none' }
  if (magpie && authMode === 'api-key' && apiKey === 'magpie') {
    return { baseURL: url.href, authMode: 'api-key', apiKey: 'magpie', headers: { 'User-Agent': 'minimax-code' } }
  }
  return null
}

function modelSettings(item: Record<string, unknown>, image: boolean | undefined) {
  const thinking = object(item.thinking)
  const effortOptions = Array.isArray(thinking.effortOptions)
    ? thinking.effortOptions.filter((x): x is string => typeof x === 'string' && /^[a-z_-]{1,20}$/.test(x)) : []
  const limit = Object.fromEntries(Object.entries(object(item.limit)).filter(([key, value]) =>
    (key === 'context' || key === 'output') && typeof value === 'number' && Number.isSafeInteger(value) && value > 0))
  return {
    capabilities: { support_image: image === true }, reasoning: item.reasoning === true,
    ...(object(item.compat).allowEmptySignature === true ? { compat: { allowEmptySignature: true } } : {}),
    ...(Object.keys(limit).length ? { limit } : {}),
    ...(effortOptions.length ? { thinking: {
      effortOptions,
      ...(typeof thinking.defaultEffort === 'string' && effortOptions.includes(thinking.defaultEffort)
        ? { defaultEffort: thinking.defaultEffort } : {}),
    } } : {}),
  }
}

function customSource(name: string, raw: unknown, local: boolean): Source | null {
  const entry = object(raw)
  const { apiKey, baseURL, authMode } = object(entry.options)
  if (entry.enabled === false || !/^[\p{L}\d._ -]{1,80}$/u.test(name) || typeof baseURL !== 'string' ||
      typeof entry.api !== 'string' || !/^[a-z0-9_-]+$/i.test(entry.api)) return null
  let url: URL
  try { url = new URL(baseURL) } catch { return null }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) return null
  const options = local ? localGatewayOptions(name, entry, url)
    : { baseURL, apiKey, authMode: authMode === 'none' ? 'none' : 'api-key' }
  if (!options || (options.authMode !== 'none' && (typeof apiKey !== 'string' || !apiKey.trim()))) return null
  const models = new Map<string, boolean | undefined>()
  const selected: Record<string, unknown> = Object.create(null)
  for (const [id, value] of Object.entries(object(entry.models))) {
    const item = object(value)
    // Keep the wire ID intact. Magpie encodes upstream path separators as "~".
    if (!/^[\w.~-][\w./:@+~-]{0,127}$/.test(id) || item.enabled === false) continue
    const image = object(item.capabilities).support_image
    const vision = typeof image === 'boolean' ? image : undefined
    models.set(id, vision)
    selected[id] = modelSettings(item, vision)
  }
  if (!models.size) return null
  const provider = { name, enabled: true, kind: 'custom', api: entry.api, options, models: selected }
  const config = { custom_provider: { [name]: provider } }
  const identity = local ? ['local-gateway', options, entry.api] : [options, entry.api]
  const label = name.toLowerCase() === 'magpie' ? 'Magpie' : name
  return { ...source(name, 'custom_provider:' + name, label + ' · ' + url.host, config, identity), models }
}

export function sources(dataDir: string): Source[] {
  const dir = privateDir(join(dataDir, 'minimax-code'))
  const out: Source[] = []
  let raw: Record<string, unknown> = {}
  let configError = false
  try {
    raw = object(yaml.load(read(join(dir, 'config.yaml'))))
  } catch {
    // The OAuth profile is independent of the API-key configuration.
    configError = true
  }
  const key = object(raw.minimax_api).apiKey
  if (typeof key === 'string' && key.trim()) {
    try {
      const pref = read(join(dir, 'preferences/mcode-region.json'))
      const regionFile = pref ? object(JSON.parse(pref)) : {}
      const regions: Record<string, string> = {}
      if (pref) {
        if (regionFile.version !== 1 || !regionFile.regions || typeof regionFile.regions !== 'object' || Array.isArray(regionFile.regions)) {
          throw unavailable('官方服务区域配置无效。')
        }
        for (const [env, value] of Object.entries(object(regionFile.regions))) {
          if (!['dev', 'test', 'staging', 'prod'].includes(env)) continue
          if (value !== 'cn' && value !== 'en') throw unavailable('官方服务区域不可核对。')
          regions[env] = value
        }
      }
      out.push({ ...source('MiniMax-API', 'minimax', 'MiniMax 官方密钥',
        { minimax_api: { apiKey: key }, minimaxModelSource: 'minimax_api_key' }, [key, regions, Intl.DateTimeFormat().resolvedOptions().timeZone]),
        regions })
    } catch {
      // A damaged regional preference must not redirect an official request
      // to a default endpoint or disable unrelated custom endpoints.
      configError = true
    }
  }
  const configured = object(raw.custom_provider)
  for (const [name, entry] of Object.entries(configured)) {
    const provider = customSource(name, entry, false)
    if (provider) out.push(provider)
  }
  // A dedicated entry (even disabled) always wins over a local alias.
  const reserved = new Set(Object.keys(configured).map(name => name.toLowerCase()))
  try {
    const local = object(yaml.load(read(join(homedir(), '.minimax/config.yaml'))))
    for (const [name, entry] of Object.entries(object(local.custom_provider))) {
      if (reserved.has(name.toLowerCase())) continue
      const provider = customSource(name, entry, true)
      if (provider) out.push(provider)
    }
  } catch { configError = true }
  try {
    const login = account(join(dir, 'oauth'))
    if (login) out.push(login)
  } catch { configError = true }
  if (!out.length && configError) throw unavailable('MiniMax Code 专用配置无法读取，请核对配置文件和服务区域。')
  return out
}

export function validateTarget(dataDir: string, target: { provider: string, id: string } | null | undefined) {
  if (!target) throw unavailable('请先为 MiniMax Code 明确选择服务商和模型。')
  try {
    const item = sources(dataDir).find(s => s.provider === target.provider)
    if (item && (!item.models || item.models.has(target.id))) return item
  } catch { /* never expose raw YAML diagnostics */ }
  throw changed()
}

export function prepareProfile(path: string, selected: Source | undefined, model?: string, analysis = false) {
  if (analysis && selected?.oauthDir) throw unavailable('独立分析不能复用登录目录。')
  const dir = privateDir(selected?.oauthDir ?? path)
  const file = join(dir, 'config.yaml')
  const settings = { ...policy, ...selected?.config, ...(model ? { defaultModel: model } : {}) }
  if (selected?.regions) {
    const preferences = privateDir(join(dir, 'preferences'))
    const region = join(preferences, 'mcode-region.json')
    if (existsSync(region) && !lstatSync(region).isFile()) throw unavailable('运行区域配置路径不安全。')
    writeFileSync(region, JSON.stringify({ version: 1, regions: selected.regions }), { mode: 0o600 })
  }
  if (selected?.oauthDir) {
    const raw = object(yaml.load(read(file)))
    // Login may materialize the factory defaults. Never load an executable extension.
    const allowed = new Set([...Object.keys(policy), 'logLevel', 'defaultModel', 'minimaxModelSource',
      'skipWindowsHardSafetyChecks', 'skipParentDeathGuard'])
    // 0.8.8 creates empty plugin directories and agents/.builtin on first start.
    const extensions = ['plugins', 'skills', 'hooks', 'agents'].some(k => {
      const path = join(dir, k)
      return existsSync(path) && (!lstatSync(path).isDirectory() || readdirSync(path).some(name =>
        k !== 'agents' || name !== '.builtin' || !lstatSync(join(path, name)).isDirectory()))
    })
    if (extensions || Object.keys(raw).some(k => !allowed.has(k)) ||
        ['mcp.json', '.mcp.json'].some(k => existsSync(join(dir, k)))) {
      throw unavailable('专用账号目录包含额外配置或插件，无法隔离。请使用干净的 YSS 专用登录目录。')
    }
  }
  if (existsSync(file) && !lstatSync(file).isFile()) throw unavailable('运行配置路径不安全。')
  const rules = join(dir, 'permission.json')
  if (existsSync(rules) && !lstatSync(rules).isFile()) throw unavailable('运行权限路径不安全。')
  // 0.8.8 appends task tools even to tools: [] and exposes deferred tools via
  // tool_search / mcp_invoke. Deny those entry points in the native rule store.
  writeFileSync(rules, JSON.stringify({
    allow: analysis ? [] : ['mcp__yss__*'],
    deny: ['tool_search', 'mcp_invoke', 'task_stop', 'task_output', 'task_query', 'task', 'task_append',
      'run_code', 'bash', 'read', 'write', 'edit', 'glob', 'grep', 'web_fetch', 'web_search', 'skill'],
  }), { mode: 0o600 })
  writeFileSync(file, JSON.stringify(settings), { mode: 0o600 })
  return dir
}

// 0.8.8 discovers HTTP MCP lazily on session/prompt. Check the actual effective
// files after ACP initialization, without sending a user prompt to probe a model.
export function controlledProfileReady(dir: string) {
  const config = object(JSON.parse(read(join(dir, 'config.yaml'))))
  const permissions = object(JSON.parse(read(join(dir, 'permission.json'))))
  const agent = object(object(config.agents).default)
  const none = (value: unknown) => Array.isArray(value) && value.length === 0
  const denied = new Set(Array.isArray(permissions.deny) ? permissions.deny : [])
  return config.permissionMode === 'default' && object(config.beta).ptc === false &&
    none(agent.tools) && none(agent.builtinTools) && none(agent.skills) && object(agent.features).delegation === false &&
    Array.isArray(permissions.allow) && permissions.allow.length === 1 && permissions.allow[0] === 'mcp__yss__*' &&
    ['task','task_query','task_output','task_stop','task_append','tool_search','mcp_invoke','run_code','bash','read',
      'write','edit','glob','grep','web_fetch','web_search','skill'].every(tool => denied.has(tool))
}
