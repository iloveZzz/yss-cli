import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { access, realpath, stat } from 'node:fs/promises'
import { constants } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { setTimeout as wait } from 'node:timers/promises'
import { draftBlockReason, isLocalDraftId, specForDraft } from './draft-policy.js'
import { installModelReview, type ReviewHost } from './model-review.js'
import { callNodeWorkbench, invalidateNodeSession, NodeClientError } from './node-client.js'

export const name = 'yss-workbench'
export const inject = ['connection', 'agents', 'llm', 'tools', 'sessions', 'sessionController']

const run = promisify(execFile)
const route = '/api/yss.workbench'
const reviewRoute = '/api/yss.workbench.review'
const viewRoute = '/api/yss.workbench.view'
const proposalRoute = '/api/yss.workbench.proposal'
const specIdPattern = /^[a-f0-9]{32}$/
const limit = 50
const digestPattern = /^[a-f0-9]{64}$/
const editIdPattern = /^dsh-edit-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
declare const YSS_DSH_FOR_INSTALLATION: boolean
const { resourcesPath } = process as NodeJS.Process & { resourcesPath?: string }
const shippedWorkbench = typeof YSS_DSH_FOR_INSTALLATION !== 'undefined' && YSS_DSH_FOR_INSTALLATION
  && process.platform === 'darwin' && process.arch === 'arm64'
  && Boolean(resourcesPath && fileURLToPath(import.meta.url).startsWith(join(resourcesPath, 'app.asar') + sep))

function workbenchCapability(override: string | undefined): boolean {
  return override === undefined ? shippedWorkbench : override === '1'
}

const modelReviewEnabled = () => workbenchCapability(process.env.YSS_DSH_MODEL_REVIEW)
const proposalEnabled = () => workbenchCapability(process.env.YSS_DSH_LOCAL_EDIT) && modelReviewEnabled()

interface Context extends ReviewHost {
  tools: { guard(guard: (execution: { agent?: { id: string } }) => string | undefined): () => void }
  sessions: { get(id: string): { header: { cwd?: string, parentSession?: string, isSeeded: boolean } } | undefined }
  connection: {
    fetch: {
      register(route: {
        path: string
        methods: readonly ('GET' | 'POST')[]
        requestBody: 'buffered' | 'streaming'
        fetch: (request: Request) => Promise<Response>
      }): () => Promise<void>
    }
  }
  effect(setup: () => (() => void | Promise<void>), name: string): unknown
}

class WorkbenchUnavailable extends Error {}

class InvalidEdit extends Error {
  constructor(message: string, readonly status = 400) { super(message) }
}

async function executable(): Promise<string> {
  const configured = process.env.YSS_DSH_CLI
  const binary = process.platform === 'win32' ? 'yss.exe' : 'yss'
  const packaged = fileURLToPath(new URL(`../bin/${process.platform}-${process.arch}/${binary}`, import.meta.url))
  // Electron's detached spawn needs the unpacked executable on disk.
  const packagedExecutable = process.versions.electron
    ? packaged.replace(`${sep}app.asar${sep}`, `${sep}app.asar.unpacked${sep}`)
    : packaged
  const candidates = configured ? [configured] : [
    packagedExecutable,
    join(homedir(), '.local', 'bin', binary),
    '/opt/homebrew/bin/yss',
    '/usr/local/bin/yss',
  ]
  for (const candidate of candidates) {
    if (!isAbsolute(candidate)) continue
    try {
      await access(candidate, constants.X_OK)
      return candidate
    } catch {
      // Try the next known installation location.
    }
  }
  throw new WorkbenchUnavailable('找不到 YSS 本机组件。请核对安装包内的组件，再重新打开 DSH。')
}

interface SpecStatus {
  specId: string
  title: string
  projectRoot: string
  projectId: string
  sourcePath: string
  sourceHealth: string
  sourceMessage: string | null
  content: {
    status: string
    scope: string
    confirmedVersion?: { artifactDigest: string }
    artifactDigest?: string
  }
  progress: { nextAction: string, blocker: string }
}

interface SpecList {
  total: number
  items: { specId: string, title: string, projectId: string, projectName: string, contentStatus: string | null, nextAction: string }[]
}

async function workbenchArgs() {
  const custom = process.env.YSS_DSH_DATA_DIR
  if (custom && !isAbsolute(custom)) throw new WorkbenchUnavailable('YSS 数据目录必须是本机绝对路径。')
  if (custom) {
    const directory = await stat(custom).catch(() => undefined)
    if (!directory?.isDirectory()) throw new WorkbenchUnavailable('无法打开已配置的 YSS 数据目录。请核对旧工作台中的原目录。')
  }
  return custom ? ['workbench', '--data-dir', custom] : ['workbench']
}

async function nodeInvocation(args: string[], serve = false) {
  const configured = process.env.YSS_DSH_NODE_RUNTIME_ROOT
  if (!configured) return
  const dataDir = process.env.YSS_DSH_DATA_DIR
  if (!isAbsolute(configured) || (dataDir !== undefined && !isAbsolute(dataDir))) {
    throw new WorkbenchUnavailable('Node.js 工作台组件和自选数据目录均须使用本机绝对路径。')
  }
  if (dataDir !== undefined) {
    const data = await stat(dataDir).catch(() => undefined)
    if (!data?.isDirectory()) throw new WorkbenchUnavailable('无法找到指定的工作台数据目录。')
  }
  const root = await realpath(configured)
  async function checked(name: string) {
    const path = await realpath(join(root, name))
    const location = relative(root, path)
    if (!location || location === '..' || location.startsWith('..' + sep) || isAbsolute(location)) {
      throw new WorkbenchUnavailable('候选工作台组件不在指定目录内。')
    }
    return path
  }
  const program = await checked(join('runtime', process.platform === 'win32' ? 'node.exe' : 'node'))
  const entry = await checked('dist/cli.js')
  let invocation = args
  if (serve) {
    const assets = await checked('runtime/ui/index.html')
    invocation = ['serve', '--port', '0', '--parent-stream', '--assets', join(assets, '..')]
    if (dataDir === undefined) invocation.push('--initialize')
  } else if (args[0] === 'dsh-view') {
    invocation = ['dsh-view']
  } else if (args[0] === 'query') {
    invocation = ['list-specs']
    const q = args.find(value => value.startsWith('--q='))
    const project = args.indexOf('--project')
    if (q) invocation.push(q)
    if (project >= 0) invocation.push('--project', args[project + 1])
  }
  const environment = { ...process.env }
  delete environment.NODE_OPTIONS
  delete environment.NODE_PATH
  delete environment.ELECTRON_RUN_AS_NODE
  const selection = dataDir === undefined ? [] : ['--data-dir', dataDir]
  return { program, args: [entry, ...invocation, ...selection], env: environment }
}

async function query<T>(args: string[], signal?: AbortSignal, input?: string): Promise<T> {
  if (process.env.YSS_DSH_NODE_RUNTIME_ROOT) {
    try {
      return await callNodeWorkbench<T>(args, signal, input)
    } catch (error) {
      if (error instanceof NodeClientError) {
        const definitive = ['INVALID_INPUT', 'UNSAFE_PATH', 'CONCURRENT_CHANGE', 'CONFLICT', 'LOCKED'].includes(error.code)
        if (input !== undefined || definitive) {
          throw new InvalidEdit(error.message, definitive ? 409 : error.status)
        }
        throw new WorkbenchUnavailable(error.message)
      }
      throw error
    }
  }
  const processArgs = { program: await executable(), args: [...await workbenchArgs(), ...args, '--json'], env: process.env }
  const child = run(processArgs.program, processArgs.args, {
    cwd: homedir(), encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, timeout: 20000, signal, env: processArgs.env,
  })
  if (input !== undefined) {
    child.child.stdin?.on('error', () => { /* exit result carries the rejection */ })
    child.child.stdin?.end(input, 'utf8')
  }
  const stdout = await child.then(result => result.stdout, (error: { stdout?: string }) => {
    if (input !== undefined && error.stdout) return error.stdout
    throw error
  })
  const envelope = JSON.parse(stdout)
  if (input !== undefined && envelope?.status === 'error' && typeof envelope.error?.message === 'string') {
    const { message, code, context } = envelope.error
    if (args[0] === 'dsh-view' && code === 'INVALID_INPUT' && context?.httpStatus === '404' && message === '接口不存在') {
      throw new WorkbenchUnavailable('原数据目录仍由缺少 DSH 接口的旧版 YSS 服务管理。请处理在途作业并退出旧服务后重试。若旧服务自动重启，请先停用对应的启动任务。')
    }
    const definitive = context?.transaction !== 'committed'
      && ['INVALID_INPUT', 'UNSAFE_PATH', 'CONCURRENT_CHANGE', 'CONFLICT', 'LOCKED'].includes(code)
    throw new InvalidEdit(message, definitive ? 409 : 503)
  }
  if (envelope?.status !== 'ok' || !envelope.result) throw new WorkbenchUnavailable('YSS 返回了不兼容的工作台数据。')
  return envelope.result
}

function json(payload: unknown, status = 200) {
  return Response.json(payload, { status, headers: { 'Cache-Control': 'no-store' } })
}

function viewConnection(ctx: Context) {
  let owned: ChildProcess | undefined
  let starting: Promise<void> | undefined
  let disposed = false

  async function call(input: object, signal?: AbortSignal) {
    return query<{ url?: string, bridge?: string, specId?: string | null, inactive?: boolean }>(
      ['dsh-view', '--input', '-'], signal, JSON.stringify(input),
    )
  }

  async function start() {
    if (disposed) throw new WorkbenchUnavailable('YSS 插件已停用。')
    const candidate = await nodeInvocation([], true)
    const processArgs = candidate ?? {
      program: await executable(), args: [...await workbenchArgs(), '--port', '0', '--no-open'], env: process.env,
    }
    if (disposed) throw new WorkbenchUnavailable('YSS 插件已停用。')
    const deadline = Date.now() + 15000
    let attempts = 0
    let retryAfter = 0
    while (!disposed && Date.now() < deadline) {
      if (!(await call({ action: 'take', bridge: '' })).inactive) return
      if (!owned && attempts < 4 && Date.now() >= retryAfter) {
        const child = spawn(processArgs.program, processArgs.args, {
          cwd: homedir(), detached: true, stdio: candidate ? ['pipe', 'ignore', 'ignore'] : 'ignore',
          windowsHide: true, env: processArgs.env,
        })
        owned = child
        attempts += 1
        retryAfter = Date.now() + 1000 * attempts
        const clear = () => {
          if (owned === child) {
            owned = undefined
            invalidateNodeSession()
          }
        }
        child.once('error', clear)
        child.once('exit', clear)
        child.unref()
      }
      await wait(180)
    }
    throw new WorkbenchUnavailable('未能启动 YSS 本机工作台服务。请核对原数据目录和服务状态。')
  }

  async function fetch(request: Request): Promise<Response> {
    try {
      const input = await readPayload(request) as {
        action?: unknown, specId?: unknown, jobId?: unknown, notificationId?: unknown, bridge?: unknown,
        specDigest?: unknown, checkoutDigest?: unknown, sessionId?: unknown,
      } | null
      if ((input?.action === 'take' || input?.action === 'close')
        && typeof input.bridge === 'string' && specIdPattern.test(input.bridge)) {
        return json(await call({ action: input.action, bridge: input.bridge }, request.signal))
      }
      if (input?.action === 'draftLinks') {
        const { specId, specDigest, checkoutDigest, sessionId } = input
        if (typeof specId !== 'string' || !specIdPattern.test(specId)
          || typeof specDigest !== 'string' || !digestPattern.test(specDigest)
          || typeof checkoutDigest !== 'string' || !digestPattern.test(checkoutDigest)) {
          return json({ message: '草稿关联参数无效。' }, 400)
        }
        if (sessionId !== undefined) {
          if (typeof sessionId !== 'string' || specForDraft(sessionId) !== specId) {
            return json({ message: '草稿会话与 Spec 不匹配。' }, 400)
          }
          await checkSession(ctx, { specId, specDigest, checkoutDigest, sessionId }, request.signal)
        }
        return json(await call({ action: 'draftLinks', specId, specDigest, checkoutDigest, sessionId }, request.signal))
      }
      if (input?.action !== 'grant' || input.specId !== undefined
        && (typeof input.specId !== 'string' || !specIdPattern.test(input.specId))
        || input.jobId !== undefined && (typeof input.jobId !== 'string' || !specIdPattern.test(input.jobId)
          || input.specId !== undefined || typeof input.notificationId !== 'string' || !specIdPattern.test(input.notificationId))) {
        return json({ message: '工作台连接参数无效。' }, 400)
      }
      const grant = { action: 'grant', specId: input.specId, jobId: input.jobId, notificationId: input.notificationId }
      const current = await call(grant, request.signal)
      if (!current.inactive) return json(current)
      await ensure()
      return json(await call(grant, request.signal))
    } catch (error) {
      if (error instanceof InvalidEdit) return json({ message: error.message }, error.status)
      const message = error instanceof WorkbenchUnavailable ? error.message :
        '无法连接兼容的 YSS 工作台服务。若旧服务仍在运行，请在原工作台处理在途工作后退出，再重试。'
      return json({ message }, 503)
    }
  }

  function ensure() {
    starting ??= start().finally(() => { starting = undefined })
    return starting
  }

  function dispose() {
    disposed = true
    owned?.stdin?.end()
    invalidateNodeSession()
  }

  return { fetch, dispose, ensure }
}

async function handle(request: Request, ensure: () => Promise<void>): Promise<Response> {
  const params = new URL(request.url).searchParams
  const op = params.get('op')
  const needsSpec = op === 'detail' || op === 'source' || op === 'runs' || op === 'checkout'
  const id = params.get('spec')
  const project = params.get('project')
  const runId = params.get('run')
  const sessionId = params.get('session')
  const keyword = params.get('q')?.trim() ?? ''
  if ((!needsSpec && op !== 'list' && op !== 'capabilities' && op !== 'projects' && op !== 'notices')
    || (needsSpec && !specIdPattern.test(id ?? '')) || (project !== null && !specIdPattern.test(project)) || keyword.length > 120) {
    return json({ message: '查询参数无效。' }, 400)
  }
  try {
    if (op === 'capabilities') return json({ proposal: proposalEnabled(), modelReview: modelReviewEnabled() })
    if (process.env.YSS_DSH_NODE_RUNTIME_ROOT && ['projects', 'list', 'source', 'detail', 'runs', 'checkout'].some(item => item === op)) {
      await ensure()
    }
    if (op === 'projects') return json(await query(['project-list'], request.signal))
    if (op === 'notices') {
      const cursor = params.get('after')
      const notificationId = params.get('notification')
      const after = cursor === null ? undefined : Number(cursor)
      if (cursor !== null && (!/^\d+$/.test(cursor) || !Number.isSafeInteger(after))
        || notificationId !== null && !specIdPattern.test(notificationId)) {
        return json({ message: '作业通知游标无效。' }, 400)
      }
      return json(await query(['dsh-view', '--input', '-'], request.signal,
        JSON.stringify({ action: 'notices', after, notificationId })))
    }
    if (op === 'checkout' && id) {
      return json(await query(['spec-checkout', '--spec-id', id], request.signal))
    }
    if (op === 'runs' && id) {
      const args = ['spec-runs', '--spec-id', id]
      if (runId !== null) {
        if (!editIdPattern.test(runId)) return json({ message: '轮次标识无效。' }, 400)
        args.push('--request-id', runId)
      }
      if (sessionId !== null) {
        if (specForDraft(sessionId) !== id) return json({ message: '会话与 Spec 不匹配。' }, 400)
        args.push('--dsh-session-id', sessionId)
      }
      return json(await query(args, request.signal))
    }
    if (op === 'source' && id) {
      const source = await query<{ text: string, digest: string }>(['spec-source', '--spec-id', id], request.signal)
      return json({ text: source.text, digest: source.digest })
    }
    if (op === 'detail' && id) {
      const spec = await query<SpecStatus>(['spec-status', '--spec-id', id], request.signal)
      return json({
        id: spec.specId, title: spec.title, projectRoot: spec.projectRoot, projectId: spec.projectId,
        sourcePath: spec.sourcePath, sourceHealth: spec.sourceHealth, sourceMessage: spec.sourceMessage,
        status: spec.content.status, scope: spec.content.scope,
        adoptedDigest: spec.content.confirmedVersion?.artifactDigest,
        currentDigest: spec.content.artifactDigest,
        nextAction: spec.progress.nextAction, blocker: spec.progress.blocker,
      })
    }
    const queryArgs = ['query', '--entity', 'spec', '--progress-basis', 'effective', '--include-closed']
    if (keyword) queryArgs.push(`--q=${keyword}`)
    if (project) queryArgs.push('--project', project)
    const specs = await query<SpecList>(queryArgs, request.signal)
    return json({
      total: specs.total,
      items: specs.items.slice(0, limit).map(item => ({
        id: item.specId, title: item.title, projectName: item.projectName, projectId: item.projectId,
        status: item.contentStatus, nextAction: item.nextAction,
      })),
    })
  } catch (error) {
    if (error instanceof InvalidEdit) return json({ message: error.message }, error.status)
    const message = error instanceof WorkbenchUnavailable ? error.message : '无法连接 YSS 工作台。请核对 yss CLI 版本、数据目录和原工作台连接。'
    return json({ message }, 503)
  }
}

interface SessionInput {
  sessionId: string
  specId: string
  specDigest: string
  checkoutDigest: string
}

async function readPayload(request: Request): Promise<unknown> {
  if (request.headers.get('Content-Type')?.split(';')[0] !== 'application/json' || !request.body) {
    throw new InvalidEdit('编辑请求格式无效。')
  }
  const reader = request.body.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let body = ''
  let bytes = 0
  while (true) {
    const { value, done } = await reader.read()
    if (done) break
    bytes += value.byteLength
    if (bytes > 104 * 1024) {
      await reader.cancel()
      throw new InvalidEdit('编辑请求超过大小限制。', 413)
    }
    body += decoder.decode(value, { stream: true })
  }
  try {
    return JSON.parse(body + decoder.decode())
  } catch {
    throw new InvalidEdit('编辑请求格式无效。')
  }
}

function validSessionInput<T extends Partial<SessionInput>>(input: T): input is T & SessionInput {
  return typeof input.sessionId === 'string' && typeof input.specId === 'string'
    && specIdPattern.test(input.specId) && specForDraft(input.sessionId) === input.specId
    && typeof input.specDigest === 'string' && digestPattern.test(input.specDigest)
    && typeof input.checkoutDigest === 'string' && digestPattern.test(input.checkoutDigest)
}

async function checkSession(ctx: Context, input: SessionInput, signal?: AbortSignal) {
  const session = ctx.sessions.get(input.sessionId)
  if (!session?.header.cwd || session.header.parentSession || session.header.isSeeded) {
    throw new InvalidEdit('请从当前原生草稿核对本轮操作。', 409)
  }
  const current = await query<{ checkoutDigest: string, specDigest: string, projectRoot: string }>(
    ['spec-checkout', '--spec-id', input.specId], signal,
  )
  if (current.checkoutDigest !== input.checkoutDigest || current.specDigest !== input.specDigest
    || await realpath(session.header.cwd) !== current.projectRoot) {
    throw new InvalidEdit('当前会话目录、检出或本轮授权已经变化，请返回关联 Spec 重新核对。', 409)
  }
}

interface ReviewMaterial { name: string, text: string }

function isReviewMaterial(value: unknown): value is ReviewMaterial {
  if (!value || typeof value !== 'object') return false
  const item = value as Partial<ReviewMaterial>
  return typeof item.name === 'string' && item.name.length <= 160 && !/[\r\n\x00/\\]/.test(item.name)
    && /\.(md|txt)$/i.test(item.name) && typeof item.text === 'string' && !item.text.includes('\0')
    && Buffer.byteLength(item.text) <= 16 * 1024
}

async function review(ctx: Context, send: ReturnType<typeof installModelReview>, ensure: () => Promise<void>, request: Request) {
  if (!modelReviewEnabled()) return json({ message: '当前 DSH 插件仅查阅。' }, 403)
  try {
    if (process.env.YSS_DSH_NODE_RUNTIME_ROOT) await ensure()
    const input = await readPayload(request) as (Partial<SessionInput> & { instruction?: unknown, materials?: unknown }) | null
    if (!input || !validSessionInput(input) || typeof input.instruction !== 'string'
      || !input.instruction.trim() || input.instruction.includes('\0') || Buffer.byteLength(input.instruction) > 8 * 1024
      || !Array.isArray(input.materials) || input.materials.length > 4 || !input.materials.every(isReviewMaterial)) {
      throw new InvalidEdit('请核对本轮指令与选入的文本附件。')
    }
    const bytes = input.materials.reduce((total: number, material: ReviewMaterial) => total + Buffer.byteLength(material.text), 0)
    if (bytes > 16 * 1024) throw new InvalidEdit('选入的文本附件超过本轮大小限制。', 413)
    const content = [
      { type: 'text' as const, text: input.instruction },
      ...input.materials.map((material: ReviewMaterial) => ({
        type: 'text' as const, text: '选入附件 ' + material.name + '\n' + material.text,
      })),
    ]
    await checkSession(ctx, input, request.signal)
    const complete = async (id: string, signal?: AbortSignal) => {
      await query([
        'spec-review', '--spec-id', input.specId, '--dsh-session-id', input.sessionId, '--request-id', id,
        '--spec-digest', input.specDigest, '--checkout-digest', input.checkoutDigest,
      ], signal)
    }
    return json(await send(input.sessionId, content, signal => checkSession(ctx, input, signal), complete, request.signal))
  } catch (error) {
    if (error instanceof InvalidEdit) return json({ message: error.message }, error.status)
    return json({ message: '暂时无法确认原生会话是否已受理，请核对原会话。' }, 503)
  }
}

function replacementFromModel(answer: string | undefined): string {
  const text = answer?.trim() ?? ''
  const body = /^\x60\x60\x60(?:json)?\s*\n([\s\S]*?)\n\x60\x60\x60$/i.exec(text)?.[1] ?? text
  const value = JSON.parse(body) as { replacement?: unknown } | null
  if (!value || Object.keys(value).length !== 1 || typeof value.replacement !== 'string'
    || value.replacement.includes('\0') || Buffer.byteLength(value.replacement) > 16 * 1024) {
    throw new Error('模型回复没有可核对的单文件修改建议。')
  }
  return value.replacement
}

async function proposal(ctx: Context, send: ReturnType<typeof installModelReview>, ensure: () => Promise<void>, request: Request) {
  if (!proposalEnabled()) return json({ message: '当前 DSH 工作台仅查阅。' }, 403)
  try {
    if (process.env.YSS_DSH_NODE_RUNTIME_ROOT) await ensure()
    const input = await readPayload(request) as (Partial<SessionInput> & {
      action?: unknown, requestId?: unknown, path?: unknown, baseline?: unknown,
      authorization?: unknown, instruction?: unknown,
    }) | null
    if (!input || !validSessionInput(input) || typeof input.requestId !== 'string'
      || !editIdPattern.test(input.requestId)) {
      throw new InvalidEdit('请核对原生会话和轮次。')
    }
    const basis = {
      specId: input.specId, sessionId: input.sessionId, requestId: input.requestId,
      specDigest: input.specDigest, checkoutDigest: input.checkoutDigest,
    }
    const call = <T = unknown,>(operation: object, signal?: AbortSignal) =>
      query<T>(['dsh-proposal', '--input', '-'], signal, JSON.stringify({ basis, operation }))
    const { action } = input
    if (action === 'status' || action === 'cancel') return json(await call({ action }, request.signal))
    await checkSession(ctx, input, request.signal)
    if (action === 'preview') return json(await call({ action }, request.signal))
    if (action === 'apply' && typeof input.authorization === 'string' && digestPattern.test(input.authorization)) {
      return json(await call({ action, authorization: input.authorization }))
    }
    if (typeof input.path !== 'string' || !input.path || input.path.length > 1024) {
      throw new InvalidEdit('请指定一个登记工程中的文本文件。')
    }
    const path = input.path
    if (action === 'target') return json(await call({ action, path }, request.signal))
    if (action !== 'start' || typeof input.baseline !== 'string' || !digestPattern.test(input.baseline)
      || typeof input.instruction !== 'string' || !input.instruction.trim()
      || input.instruction.includes('\0') || Buffer.byteLength(input.instruction) > 8 * 1024) {
      throw new InvalidEdit('请核对本轮文件与指令。')
    }
    const baseline = input.baseline
    const started = await call<{ dispatch: boolean, before: string, round: unknown }>(
      { action: 'start', path, baseline }, request.signal,
    )
    if (!started.dispatch) return json(started.round)
    const failed = async () => { await call({ action: 'failed' }) }
    const validate = async (signal?: AbortSignal) => {
      await checkSession(ctx, input, signal)
      const target = await call<{ baseline: string }>({ action: 'target', path }, signal)
      if (target.baseline !== baseline) throw new Error('目标文件已变化，请重新核对发送范围。')
    }
    const content = [
      { type: 'text' as const, text: '仅根据本轮提供的文件和指令提出修改。返回单个 JSON 对象，唯一字段 replacement 为该文件完整的新内容。请保留与指令无关的内容。' },
      { type: 'text' as const, text: '本轮指令\n' + input.instruction },
      { type: 'text' as const, text: '选入文件 ' + path + '\n' + started.before },
    ]
    await send(input.sessionId, content, validate, async (_id, _signal, answer) => {
      await call({ action: 'complete', replacement: replacementFromModel(answer) })
    }, request.signal, { id: input.requestId, failed })
    return json(started.round)
  } catch (error) {
    if (error instanceof InvalidEdit) return json({ message: error.message }, error.status)
    return json({ message: '暂时无法确认原轮状态，请从原生会话核对。' }, 503)
  }
}

export function apply(ctx: Context) {
  const sendReview = installModelReview(ctx)
  const view = viewConnection(ctx)
  ctx.effect(() => view.dispose, 'YSS 本机工作台服务')
  ctx.effect(() => ctx.connection.fetch.register({
    path: viewRoute, methods: ['POST'], requestBody: 'buffered', fetch: view.fetch,
  }), 'YSS 原工作台页面连接')
  ctx.effect(() => ctx.connection.fetch.register({
    path: proposalRoute, methods: ['POST'], requestBody: 'buffered', fetch: request => proposal(ctx, sendReview, view.ensure, request),
  }), 'YSS 原生修改建议')
  ctx.effect(() => ctx.tools.guard(({ agent }) =>
    isLocalDraftId(agent?.id) ? draftBlockReason : undefined), 'YSS 本地草稿工具限制')

  ctx.effect(() => ctx.connection.fetch.register({
    path: route, methods: ['GET'], requestBody: 'buffered', fetch: request => handle(request, view.ensure),
  }), 'YSS 工作台查询')
  ctx.effect(() => ctx.connection.fetch.register({
    path: reviewRoute, methods: ['POST'], requestBody: 'buffered', fetch: request => review(ctx, sendReview, view.ensure, request),
  }), 'YSS 原生只读核对')
}
