import { execFile } from 'node:child_process'
import { accessSync, constants, statSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { delimiter, isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import { sha256 } from '../../../protocol.js'

export type Platform = 'github' | 'gitlab'
export type Repository = { id: string, platform: Platform, origin: string, slug: string, url: string }

export const publicOrigin = { github: 'https://github.com', gitlab: 'https://gitlab.com' }
const tools = { github: 'gh', gitlab: 'glab' } as const
const hostKeys = {
  github: ['GH_HOST'],
  gitlab: ['GITLAB_HOST', 'GITLAB_URI', 'GL_HOST', 'GITLAB_URL', 'GLAB_HOST', 'CI_SERVER_URL'],
}
const tokenKeys = {
  github: ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN'],
  gitlab: ['GITLAB_TOKEN', 'GITLAB_ACCESS_TOKEN', 'OAUTH_TOKEN', 'GLAB_TOKEN', 'GLAB_IS_OAUTH2', 'CI_JOB_TOKEN'],
}
const run = promisify(execFile)
type Tool = 'git' | 'gh' | 'glab' | 'yss'
type CommandResult = { code: number, stdout: string, stderr: string }

export function toolPath(tool: Tool) {
  const path = (process.env.PATH ?? '').split(delimiter).filter(isAbsolute)
  if (tool === 'yss' && process.platform !== 'win32') path.push(join(homedir(), '.local', 'bin'))
  if (process.platform === 'darwin') path.push('/opt/homebrew/bin', '/usr/local/bin', '/usr/bin')
  if (process.platform === 'linux') path.push('/usr/local/bin', '/usr/bin')
  const name = process.platform === 'win32' ? tool + '.exe' : tool
  return path.map(directory => join(directory, name)).find(candidate => {
    try {
      accessSync(candidate, constants.X_OK)
      return statSync(candidate).isFile()
    } catch { return false }
  })
}

function commandEnv() {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^(?:GIT_|GH_DEBUG$|GLAB_DEBUG(?:_HTTP)?$)/i.test(key)))
  return { ...env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GH_PROMPT_DISABLED: '1',
    GH_NO_UPDATE_NOTIFIER: '1', GLAB_NO_PROMPT: '1', GLAB_CHECK_UPDATE: 'false',
    GLAB_SEND_TELEMETRY: 'false', NO_COLOR: '1' } as NodeJS.ProcessEnv
}

export async function command(executable: string, args: string[], signal: AbortSignal, {
  cwd = tmpdir(), timeout = 5000, env = commandEnv(),
} = {}): Promise<CommandResult> {
  signal.throwIfAborted()
  try {
    const result = await run(executable, args, { cwd, env, signal, timeout, maxBuffer: 8 * 1024 * 1024,
      encoding: 'utf8', windowsHide: true })
    return { code: 0, ...result }
  } catch (cause) {
    signal.throwIfAborted()
    const failure = cause as { code?: unknown, stdout?: string, stderr?: string }
    return { code: typeof failure.code === 'number' ? failure.code : -1,
      stdout: failure.stdout ?? '', stderr: failure.stderr ?? '' }
  }
}

export async function gitBytes(root: string, args: string[], signal: AbortSignal): Promise<Buffer> {
  const git = toolPath('git')
  if (!git) throw new Error('找不到 Git。')
  signal.throwIfAborted()
  const { stdout } = await run(git, ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '-C', root, ...args], {
    env: commandEnv(), signal, timeout: 5000, maxBuffer: 16 * 1024 * 1024, encoding: 'buffer', windowsHide: true,
  })
  return stdout
}

export function origin(value: string, scheme = 'https:') {
  if (!value || value.length > 2048 || /[\s\p{Cc}%\\?#]/u.test(value)) return
  const address = value.includes('://') ? value : scheme + '//' + value
  if ((address.split('://')[1] ?? '').split('/').slice(1).some(Boolean)) return
  try {
    const url = new URL(address)
    if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && url.pathname === '/')
      return url.origin
  } catch { /* Invalid platform instance. */ }
}

function tokenOrigin(platform: Platform) {
  const configured = hostKeys[platform].map(key => process.env[key]).find(value => value?.trim())
  return configured ? origin(configured.trim()) : publicOrigin[platform]
}

export function configuredTokenOrigin(platform: Platform) {
  if (tokenKeys[platform].some(key => key !== 'GLAB_IS_OAUTH2' && process.env[key])) return tokenOrigin(platform)
}

export async function setting(platform: Platform, host: string, key: string, signal: AbortSignal) {
  const executable = toolPath(tools[platform])
  if (!executable) return ''
  const env = commandEnv()
  for (const name of ['GITLAB_API_HOST', 'GLAB_API_PROTOCOL', 'API_PROTOCOL', 'USER']) delete env[name]
  const result = await command(executable, ['config', 'get', key, '--host=' + host], signal, { env })
  return result.code === 0 ? result.stdout.trim() : ''
}

export async function gitlabInstance(host: string, signal: AbortSignal) {
  const [protocol, authority] = await Promise.all([
    setting('gitlab', host, 'api_protocol', signal), setting('gitlab', host, 'api_host', signal),
  ])
  if (protocol && protocol !== 'https' && protocol !== 'http') return
  const api = origin(authority || host, protocol ? protocol + ':' : 'https:')
  if (!api) return
  const web = new URL(api)
  web.hostname = host
  return { web: web.origin, api }
}

export type ReadProblem = { code: string, message: string, scope?: 'source' | 'item' }
export class ForgeReadError extends Error {
  constructor(readonly problem: ReadProblem, readonly status?: number) { super(problem.message) }
}

export function problem(code: string, message: string, status?: number) {
  return new ForgeReadError({ code, message }, status)
}

export const malformed = () => problem('invalidResponse', '仓库平台返回的信息无法核对。')

function httpParts(stdout: string) {
  let body = stdout
  const headers = new Headers()
  const match = /^HTTP\/[\d.]+[ \t]+(\d{3})[^\r\n]*\r?\n/.exec(stdout)
  if (!match) return { headers, body, status: undefined }
  const split = /\r?\n\r?\n/.exec(stdout)
  if (!split) throw malformed()
  for (const line of stdout.slice(match[0].length, split.index).split(/\r?\n/)) {
    const colon = line.indexOf(':')
    if (colon > 0) headers.append(line.slice(0, colon), line.slice(colon + 1).trim())
  }
  body = stdout.slice(split.index + split[0].length)
  return { headers, body, status: Number(match[1]) }
}

function requestError(status: number | undefined, headers: Headers, diagnostics: string) {
  if (status === 429 || (status === 403 && headers.get('x-ratelimit-remaining') === '0') ||
      /rate limit|too many requests/i.test(diagnostics)) return problem('rateLimit', '平台查询遇到限流，请稍后重试。', status)
  if (status === 401 || /not logged in|gh auth login|glab auth login|no authentication/i.test(diagnostics))
    return problem('authentication', '本机平台登录未生效，请核对 gh 或 glab 的连接。', status)
  if (status === 403 || status === 404) return problem('permission', '无法访问该仓库或该条记录，请核对仓库权限。', status)
  if (status === 422 || status === 410) return problem('unavailable', '平台无法完成此查询，请核对来源或条件。', status)
  return problem('network', '无法完成平台读取，请核对连接后重试。', status)
}

export async function connectForge(repo: Repository, signal: AbortSignal) {
  const { hostname, port, protocol } = new URL(repo.origin)
  const platform = repo.platform
  const executable = toolPath(tools[platform])
  if (!executable) throw problem('missingTool', '本机缺少 ' + tools[platform] + '，请核对平台连接。')
  const binary = executable
  const selectedTokenOrigin = configuredTokenOrigin(platform)
  let endpoint = repo.origin
  if (platform === 'gitlab' && repo.origin !== publicOrigin.gitlab) {
    const instance = await gitlabInstance(hostname, signal)
    if (instance?.web === repo.origin) {
      endpoint = instance.api
      if (endpoint !== repo.origin && !await setting(platform, hostname, 'user', signal))
        throw problem('authentication', '本机 GitLab 的 API 实例映射无法核对。')
    } else if (port || protocol !== 'https:' || (instance && selectedTokenOrigin !== repo.origin)) {
      throw problem('authentication', '本机 GitLab 连接与仓库实例不一致。')
    }
  } else if (repo.origin !== publicOrigin[platform] && (port || protocol !== 'https:')) {
    const configured = origin(await setting(platform, hostname, 'api_host', signal))
    if (protocol !== 'https:' || (configured !== repo.origin && selectedTokenOrigin !== repo.origin))
      throw problem('authentication', '本机平台连接与仓库实例不一致。')
  }
  const env = commandEnv()
  if (selectedTokenOrigin !== repo.origin || endpoint !== repo.origin) {
    for (const key of tokenKeys[platform]) delete env[key]
  }
  for (const key of [...hostKeys[platform], 'GITLAB_API_HOST', 'GLAB_API_PROTOCOL', 'API_PROTOCOL']) delete env[key]
  const api = platform === 'github'
    ? (repo.origin === publicOrigin.github ? 'https://api.github.com' : endpoint + '/api/v3')
    : endpoint + '/api/v4'

  async function get(path: string, params: Record<string, string | number> = {}) {
    const values = new URLSearchParams()
    for (const [key, value] of Object.entries(params)) values.set(key, String(value))
    const result = await command(binary, ['api', '--hostname=' + hostname, '--method', 'GET', '--include',
      api + '/' + path + (values.size ? '?' + values.toString() : '')], signal, { env, timeout: 15000 })
    const { status, headers, body } = httpParts(result.stdout)
    if (result.code !== 0 || (status !== undefined && (status < 200 || status >= 300))) {
      const reported = /(?:HTTP[ /]|status(?: code)?[: ]+)([45]\d\d)\b/i.exec(result.stderr)
      throw requestError(status ?? (reported ? Number(reported[1]) : undefined), headers, result.stderr + '\n' + body)
    }
    try {
      return { headers, data: status === 204 ? null : JSON.parse(body) as unknown }
    } catch { throw malformed() }
  }

  async function getText(path: string, params: Record<string, string | number> = {}, maxChars = 256 * 1024) {
    const values = new URLSearchParams()
    for (const [key, value] of Object.entries(params)) values.set(key, String(value))
    const result = await command(binary, ['api', '--hostname=' + hostname, '--method', 'GET', '--include',
      api + '/' + path + (values.size ? '?' + values.toString() : '')], signal, { env, timeout: 15000 })
    const { status, headers, body } = httpParts(result.stdout)
    if (result.code !== 0 || (status !== undefined && (status < 200 || status >= 300))) {
      const reported = /(?:HTTP[ /]|status(?: code)?[: ]+)([45]\d\d)\b/i.exec(result.stderr)
      throw requestError(status ?? (reported ? Number(reported[1]) : undefined), headers, result.stderr + '\n' + body)
    }
    const textBody = status === 204 ? '' : body
    return {
      headers,
      text: textBody.length > maxChars ? textBody.slice(textBody.length - maxChars) : textBody,
      truncated: textBody.length > maxChars,
    }
  }

  async function identity() {
    const account = record((await get('user')).data)
    if (!Number.isSafeInteger(account.id) || Number(account.id) <= 0)
      throw problem('authentication', '无法核对当前平台登录身份。')
    return sha256([platform, repo.origin, account.id, api].join('\0'))
  }

  return { get, getText, identity }
}

export type Forge = Awaited<ReturnType<typeof connectForge>>

export function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw malformed()
  return value as Record<string, unknown>
}

export function records(value: unknown) {
  if (!Array.isArray(value)) throw malformed()
  return value.map(record)
}

export const forgeText = (value: unknown) => typeof value === 'string' ? value : null

export function nextPage(headers: Headers, page: number) {
  const links = headers.get('link')
  const next = links?.split(/,\s*(?=<)/).flatMap(link => {
    if (!/;\s*rel="?next"?(?:;|\s*$)/i.test(link)) return []
    const target = /<([^>]+)>/.exec(link)?.[1]
    try { return [target ? new URL(target).searchParams.get('page') : null] } catch { return [null] }
  }) ?? []
  const numbered = headers.get('x-next-page')
  if (numbered) next.push(numbered)
  if (!next.length) return null
  if (!next.every(value => value && /^\d+$/.test(value) && Number(value) === page + 1)) throw malformed()
  return page + 1
}
