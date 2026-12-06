import { execFile, type ChildProcess } from 'node:child_process'
import { access, realpath, stat } from 'node:fs/promises'
import { constants } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { draftBlockReason, isLocalDraftId, specForDraft } from './draft-policy.js'
import { installModelReview, type ReviewHost } from './model-review.js'

export const name = 'yss-workbench'
export const inject = ['connection', 'agents', 'llm', 'tools', 'sessions', 'sessionController']

const run = promisify(execFile)
const route = '/api/yss.workbench'
const editRoute = '/api/yss.workbench.edit'
const editControlRoute = '/api/yss.workbench.edit-control'
const reviewRoute = '/api/yss.workbench.review'
const recoveryRoute = '/api/yss.workbench.recovery'
const specIdPattern = /^[a-f0-9]{32}$/
const limit = 50
const digestPattern = /^[a-f0-9]{64}$/
const editIdPattern = /^dsh-edit-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
const localEditEnabled = () => process.env.YSS_DSH_LOCAL_EDIT === '1'
const modelReviewEnabled = () => process.env.YSS_DSH_MODEL_REVIEW === '1'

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
  const candidates = configured ? [configured] : [
    packaged,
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
  throw new WorkbenchUnavailable('找不到 YSS 本机组件。请安装试点包要求的 yss CLI，再重新打开 DSH。')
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

async function query<T>(args: string[], signal?: AbortSignal, input?: string, onStart?: (process: ChildProcess) => void): Promise<T> {
  const custom = process.env.YSS_DSH_DATA_DIR
  if (custom && !isAbsolute(custom)) throw new WorkbenchUnavailable('YSS 数据目录必须是本机绝对路径。')
  if (custom) {
    const directory = await stat(custom).catch(() => undefined)
    if (!directory?.isDirectory()) throw new WorkbenchUnavailable('无法打开已配置的 YSS 数据目录。请核对旧工作台中的原目录。')
  }
  const params = custom ? ['workbench', '--data-dir', custom] : ['workbench']
  const command = await executable()
  const child = run(command, [...params, ...args, '--json'], {
    cwd: homedir(), encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, timeout: 20000, signal,
  })
  onStart?.(child.child)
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
    const definitive = envelope.error.context?.transaction !== 'committed'
      && ['INVALID_INPUT', 'UNSAFE_PATH', 'CONCURRENT_CHANGE', 'CONFLICT', 'LOCKED'].includes(envelope.error.code)
    throw new InvalidEdit(envelope.error.message, definitive ? 409 : 503)
  }
  if (envelope?.status !== 'ok' || !envelope.result) throw new WorkbenchUnavailable('YSS 返回了不兼容的工作台数据。')
  return envelope.result
}

function json(payload: unknown, status = 200) {
  return Response.json(payload, { status, headers: { 'Cache-Control': 'no-store' } })
}

async function revealLegacyDesktop(): Promise<Response> {
  if (process.platform !== 'darwin') return json({ message: '请从系统应用列表打开原 YSS 工作台。' }, 409)
  try {
    const app = '/Applications/YSS 工作台.app'
    await access(app, constants.R_OK)
    await run('/usr/bin/open', ['-R', app], { timeout: 5000 })
    return json({ message: '已在访达定位原 YSS 工作台。' })
  } catch {
    return json({ message: '公共应用目录中找不到原工作台。请打开之前保留的安装位置。' }, 404)
  }
}

async function handle(request: Request): Promise<Response> {
  const params = new URL(request.url).searchParams
  const op = params.get('op')
  const needsSpec = op === 'detail' || op === 'source' || op === 'runs' || op === 'checkout'
  const id = params.get('spec')
  const project = params.get('project')
  const runId = params.get('run')
  const sessionId = params.get('session')
  const keyword = params.get('q')?.trim() ?? ''
  if ((!needsSpec && op !== 'list' && op !== 'capabilities' && op !== 'projects' && op !== 'recovery')
    || (needsSpec && !specIdPattern.test(id ?? '')) || (project !== null && !specIdPattern.test(project)) || keyword.length > 120) {
    return json({ message: '查询参数无效。' }, 400)
  }
  try {
    if (op === 'capabilities') return json({ localEdit: localEditEnabled(), modelReview: modelReviewEnabled() })
    if (op === 'projects') return json(await query(['project-list'], request.signal))
    if (op === 'recovery') return json(await query(['recovery-inventory'], request.signal))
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

interface EditInput extends SessionInput {
  op: 'editPreview' | 'editApply'
  path: string
  replacement: string
  requestId?: string
  authorization?: string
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

async function readEditInput(request: Request): Promise<EditInput> {
  const input = await readPayload(request) as Partial<EditInput> | null
  if (!input || (input.op !== 'editPreview' && input.op !== 'editApply')
    || !validSessionInput(input)
    || typeof input.path !== 'string' || input.path.length === 0 || input.path.length > 1024
    || typeof input.replacement !== 'string' || Buffer.byteLength(input.replacement) > 16 * 1024
    || (input.op === 'editApply' && (typeof input.authorization !== 'string' || !digestPattern.test(input.authorization)
      || typeof input.requestId !== 'string' || !editIdPattern.test(input.requestId)))) {
    throw new InvalidEdit('编辑范围或本轮授权无效。')
  }
  return input as EditInput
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

interface RunningEdit extends SessionInput { process?: ChildProcess }

async function edit(ctx: Context, running: Map<string, RunningEdit>, request: Request): Promise<Response> {
  if (!localEditEnabled()) return json({ message: '当前 DSH 插件仅查阅。' }, 403)
  try {
    const input = await readEditInput(request)
    await checkSession(ctx, input, request.signal)
    const args = ['spec-edit', '--spec-id', input.specId, '--dsh-session-id', input.sessionId, '--path=' + input.path]
    if (input.op === 'editPreview') {
      const preview = await query<{ checkoutDigest: string, specDigest: string }>([...args, '--dry-run'], request.signal, input.replacement)
      if (preview.checkoutDigest !== input.checkoutDigest || preview.specDigest !== input.specDigest) {
        throw new InvalidEdit('预览期间检出或采用版本已变化。', 409)
      }
      return json(preview)
    }
    const id = input.requestId!
    if (running.has(id)) throw new InvalidEdit('原轮仍在办理，请核对结果。', 503)
    const active: RunningEdit = {
      sessionId: input.sessionId, specId: input.specId, specDigest: input.specDigest, checkoutDigest: input.checkoutDigest,
    }
    running.set(id, active)
    // Acceptance and commit belong to the local Rust process, independently of the window.
    args.push('--request-id', id, '--authorization', input.authorization!)
    try {
      return json(await query(args, undefined, input.replacement, process => {
        active.process = process
      }))
    } finally {
      running.delete(id)
    }
  } catch (error) {
    if (error instanceof InvalidEdit) return json({ message: error.message }, error.status)
    return json({ message: '暂时无法核实办理结果。请从原 Spec 查看本轮回执。' }, 503)
  }
}

async function controlEdit(running: Map<string, RunningEdit>, request: Request): Promise<Response> {
  if (!localEditEnabled()) return json({ message: '当前 DSH 插件仅查阅。' }, 403)
  try {
    const input = await readPayload(request) as (Partial<SessionInput> & { op?: unknown, requestId?: unknown }) | null
    if (!input || !validSessionInput(input) || typeof input.requestId !== 'string' || !editIdPattern.test(input.requestId)) {
      throw new InvalidEdit('原轮身份无效。')
    }
    const active = running.get(input.requestId)
    if (input.op === 'stop') {
      if (!active?.process || active.sessionId !== input.sessionId || active.specDigest !== input.specDigest
        || active.checkoutDigest !== input.checkoutDigest || process.platform !== 'darwin') {
        throw new InvalidEdit('此宿主没有可停止的原轮，请核对回执。', 409)
      }
      if (!active.process.kill('SIGINT')) throw new InvalidEdit('停止结果待核对。', 409)
      return json({ stopRequested: true })
    }
    if (input.op !== 'resolve') throw new InvalidEdit('核对操作无效。')
    if (active) throw new InvalidEdit('原轮仍在办理，请稍后核对。', 503)
    const args = ['spec-edit-resolve', '--spec-id', input.specId, '--dsh-session-id', input.sessionId, '--request-id', input.requestId]
    return json(await query(args, request.signal))
  } catch (error) {
    if (error instanceof InvalidEdit) return json({ message: error.message }, error.status)
    return json({ message: '暂时无法核实原轮，请保持该轮并再次核对。' }, 503)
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

async function review(ctx: Context, send: ReturnType<typeof installModelReview>, request: Request) {
  if (!modelReviewEnabled()) return json({ message: '当前 DSH 插件仅查阅。' }, 403)
  try {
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

export function apply(ctx: Context) {
  const sendReview = installModelReview(ctx)
  const running = new Map<string, RunningEdit>()
  ctx.effect(() => ctx.tools.guard(({ agent }) =>
    isLocalDraftId(agent?.id) ? draftBlockReason : undefined), 'YSS 本地草稿工具限制')

  ctx.effect(() => ctx.connection.fetch.register({
    path: route, methods: ['GET'], requestBody: 'buffered', fetch: handle,
  }), 'YSS 工作台查询')
  ctx.effect(() => ctx.connection.fetch.register({
    path: editRoute, methods: ['POST'], requestBody: 'buffered', fetch: request => edit(ctx, running, request),
  }), 'YSS 本地编辑')
  ctx.effect(() => ctx.connection.fetch.register({
    path: editControlRoute, methods: ['POST'], requestBody: 'buffered', fetch: request => controlEdit(running, request),
  }), 'YSS 编辑恢复核对')
  ctx.effect(() => ctx.connection.fetch.register({
    path: reviewRoute, methods: ['POST'], requestBody: 'buffered', fetch: request => review(ctx, sendReview, request),
  }), 'YSS 原生只读核对')
  ctx.effect(() => ctx.connection.fetch.register({
    path: recoveryRoute, methods: ['POST'], requestBody: 'buffered', fetch: revealLegacyDesktop,
  }), 'YSS 旧工作台恢复入口')
}
