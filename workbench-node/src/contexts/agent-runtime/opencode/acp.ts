import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { connectStdio, object } from '../shared/acp-stdio.js'
import { changed, unavailable, type Target } from './profile.js'

// The 2.5.1 ACP client spawns the same binary as a private loopback server.
// Never grant access to the checkout, the user's home, or an inherited profile.
function policy(exe: string, root: string) {
  if (/[\x00-\x1f"\\]/.test(exe)) throw unavailable('OpenCode 安装路径不受支持。')
  return `(version 1)
    (allow default)
    (deny file-read* file-write*)
    (allow file-read* (literal "${exe}") (literal "/") (literal "/private") (literal "/private/tmp")
      (subpath "/System") (subpath "/usr/lib") (subpath "/usr/share") (subpath "/usr/standalone")
      (subpath "/Library/Apple") (subpath "/private/var/db/timezone") (literal "/dev/null") (literal "/dev/urandom") (literal "/dev/random"))
    (allow file-write* (literal "/dev/null"))
    (allow file-read* file-write* (subpath "${root}"))
    (deny network-outbound)
    (allow network-outbound (remote ip "localhost:*"))
    (deny process-exec)
    (allow process-exec (literal "${exe}"))`
}
function projection(target: Target, baseURL: string) {
  const { id, levels, vision, contextWindow } = target.model
  return {
    ysslocal: {
      name: 'YSS', package: '@opencode/ai/providers/openai-compatible', env: ['YSS_RELAY_TOKEN'],
      settings: { baseURL },
      models: { [id]: {
        name: id,
        capabilities: {
          tools: true, input: vision === 'supported' ? ['text', 'image/jpeg', 'image/png', 'image/webp'] : ['text'],
          reasoning: levels?.length ? { supported: true, effort: levels } : { supported: false },
        },
        ...(contextWindow ? { limit: { context: contextWindow } } : {}),
      } },
    },
  }
}
export function connect(exe: string, signal?: AbortSignal, route?: { target: Target, baseURL: string, token: string }, tools = false) {
  const root = mkdtempSync('/private/tmp/yss-opencode-')
  try {
    const dir = (name: string) => {
      const path = join(root, name)
      mkdirSync(path, { mode: 0o700 })
      return path
    }
    const cwd = dir('empty')
    writeFileSync(join(cwd, 'opencode.json'), JSON.stringify({
      update: 'disable', share: 'disabled', snapshots: false, compaction: { auto: false, background: false },
      agents: { title: { disabled: true } },
      permissions: [
        { action: '*', resource: '*', effect: 'deny' },
        ...(tools ? [{ action: 'yss_*', resource: '*', effect: 'allow' }] : []),
      ],
      ...(route ? { providers: projection(route.target, route.baseURL) } : {}),
    }), { mode: 0o600 })
    const conn = connectStdio('OpenCode', '/usr/bin/sandbox-exec', ['-p', policy(exe, root), exe, 'acp'], cwd, {
      HOME: dir('home'), TMPDIR: dir('tmp'), XDG_DATA_HOME: dir('data'), XDG_STATE_HOME: dir('state'),
      XDG_CACHE_HOME: dir('cache'), XDG_CONFIG_HOME: dir('config'), LANG: 'en_US.UTF-8',
      PATH: '/usr/bin:/bin:/usr/sbin:/sbin', DO_NOT_TRACK: '1',
      OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_MODELS_FETCH: '1', OPENCODE_DISABLE_DEFAULT_PLUGINS: '1',
      ...(route ? { OPENCODE_DISABLE_FREE_MODELS: '1', YSS_RELAY_TOKEN: route.token } : {}),
    }, signal, tools ? undefined : '检测或测试时不能使用工具。')
    async function initialize(watchChildren = false) {
      const init = await conn.rpc('initialize', { protocolVersion: 1, clientInfo: { name: 'yss', version: '1' }, clientCapabilities:
        watchChildren ? { _meta: { 'opencode/child-session-updates': true } } : {} })
      const info = object(init.agentInfo)
      const caps = object(init.agentCapabilities)
      if (info.name !== 'OpenCode' || info.version !== '2.5.1' || init.protocolVersion !== 1 ||
          object(caps.mcpCapabilities).http !== true || !object(caps.sessionCapabilities).close) {
        throw unavailable('当前 OpenCode 版本或受控工具能力不兼容，请安装已验证的 2.5.1。')
      }
      return { version: info.version, images: object(caps.promptCapabilities).image === true,
        steer: object(object(init._meta).steering).supported === true }
    }
    async function close() {
      try { await conn.close() } finally { rmSync(root, { recursive: true, force: true }) }
    }
    return { ...conn, initialize, close }
  } catch (error) {
    rmSync(root, { recursive: true, force: true })
    throw error
  }
}

type Row = Record<string, unknown>
export function option(row: Row, id: string) {
  const config = Array.isArray(row.configOptions) ? row.configOptions.map(object).find(x => x.id === id) : null
  const options = config?.options
  return { current: config?.currentValue, values: Array.isArray(options) ? options.map(o => object(o).value) : [] }
}
export async function select(conn: ReturnType<typeof connect>, session: Row, target: Target, level?: string | null) {
  const native = 'ysslocal/' + target.model.id
  const sessionId = session.sessionId
  const models = option(session, 'model').values
  if (typeof sessionId !== 'string' || !/^ses_[a-zA-Z0-9_-]+$/.test(sessionId) ||
      models.length !== 1 || models[0] !== native) throw changed()
  let selected = await conn.rpc('session/set_config_option', { sessionId, configId: 'model', value: native })
  if (level) {
    if (!target.model.levels?.includes(level) || !option(selected, 'effort').values.includes(level)) throw changed()
    selected = await conn.rpc('session/set_config_option', { sessionId, configId: 'effort', value: level })
    if (option(selected, 'effort').current !== level) throw changed()
  }
  if (option(selected, 'model').current !== native || option(selected, 'mode').current !== 'build') throw changed()
  return sessionId
}
