import { realpath } from 'node:fs/promises'
import { draftBlockReason, isLocalDraftId, specForDraft } from './draft-policy.js'
import { installModelReview, type ReviewHost } from './model-review.js'
import { callNodeWorkbench, NodeClientError, requireWorkbenchCapability, workbenchAccess } from './node-client.js'

export const name = 'yss-workbench'
export const inject = ['connection', 'agents', 'llm', 'tools', 'sessions', 'sessionController', 'workspaceRegistry']

const route = '/api/yss.workbench'
const reviewRoute = '/api/yss.workbench.review'
const viewRoute = '/api/yss.workbench.view'
const proposalRoute = '/api/yss.workbench.proposal'
const specIdPattern = /^[a-f0-9]{32}$/
const limit = 50
const digestPattern = /^[a-f0-9]{64}$/
const editIdPattern = /^dsh-edit-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
// Environment flags can further restrict the local desktop's per-instance grant.
const modelReviewEnabled = () => process.env.YSS_DSH_MODEL_REVIEW !== '0'
const proposalEnabled = () => process.env.YSS_DSH_LOCAL_EDIT !== '0' && modelReviewEnabled()

interface Context extends ReviewHost {
  workspaceRegistry: {
    resolveBySession(id: string): { id: string, defaultEnvironmentId: string } | undefined
    environments: { mainDirectory(environmentId: string): string }
  }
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

interface SpecReader {
  specId: string
  title: string
  projectId?: string
  projectName?: string
  sourcePath?: string
}

interface SpecList {
  total: number
  items: { specId: string, title: string, projectId: string, projectName: string }[]
}

async function query<T>(args: string[], signal?: AbortSignal, input?: string): Promise<T> {
  try {
    return await callNodeWorkbench<T>(args, signal, input)
  } catch (error) {
    if (!(error instanceof NodeClientError)) throw error
    if (input !== undefined) {
      const conflict = ['INVALID_INPUT', 'UNSAFE_PATH', 'CONCURRENT_CHANGE', 'CONFLICT', 'LOCKED'].includes(error.code)
      throw new InvalidEdit(error.message, conflict ? 409 : error.status)
    }
    throw new WorkbenchUnavailable(error.message)
  }
}

function json(payload: unknown, status = 200) {
  return Response.json(payload, { status, headers: { 'Cache-Control': 'no-store' } })
}

function viewConnection(ctx: Context) {
  async function call(input: object, signal?: AbortSignal) {
    return query<{ url?: string, bridge?: string, specId?: string | null }>(
      ['dsh-view', '--input', '-'], signal, JSON.stringify(input),
    )
  }

  async function fetch(request: Request): Promise<Response> {
    try {
      const input = await readPayload(request) as {
        action?: unknown, specId?: unknown, jobId?: unknown, notificationId?: unknown, bridge?: unknown,
        specDigest?: unknown, checkoutDigest?: unknown, sessionId?: unknown, workspaceId?: unknown, environmentId?: unknown,
      } | null
      if ((input?.action === 'take' || input?.action === 'close')
        && typeof input.bridge === 'string' && specIdPattern.test(input.bridge)) {
        return json(await call({ action: input.action, bridge: input.bridge }, request.signal))
      }
      if (input?.action === 'draftLinks') {
        const { specId, specDigest, checkoutDigest, sessionId, workspaceId, environmentId } = input
        if (!bindingId(workspaceId) || !bindingId(environmentId)
          || typeof specId !== 'string' || !specIdPattern.test(specId)
          || typeof specDigest !== 'string' || !digestPattern.test(specDigest)
          || typeof checkoutDigest !== 'string' || !digestPattern.test(checkoutDigest)) {
          return json({ message: '草稿关联参数无效。' }, 400)
        }
        if (sessionId !== undefined) {
          if (typeof sessionId !== 'string' || specForDraft(sessionId) !== specId) {
            return json({ message: '草稿会话与 Spec 不匹配。' }, 400)
          }
          await checkSession(ctx, { specId, specDigest, checkoutDigest, sessionId, workspaceId, environmentId }, request.signal, { registering: true })
        }
        return json(await call({ action: 'draftLinks', specId, specDigest, checkoutDigest, sessionId, workspaceId, environmentId }, request.signal))
      }
      if (input?.action !== 'grant' || input.specId !== undefined
        && (typeof input.specId !== 'string' || !specIdPattern.test(input.specId))
        || input.jobId !== undefined && (typeof input.jobId !== 'string' || !specIdPattern.test(input.jobId)
          || input.specId !== undefined || typeof input.notificationId !== 'string' || !specIdPattern.test(input.notificationId))) {
        return json({ message: '工作台连接参数无效。' }, 400)
      }
      const grant = {
        action: 'grant', specId: input.specId, jobId: input.jobId, notificationId: input.notificationId,
        // A read-only plugin must never widen the service's platform policy.
        ...(!proposalEnabled() ? { readOnly: true } : {}),
      }
      return json(await call(grant, request.signal))
    } catch (error) {
      if (error instanceof InvalidEdit) return json({ message: error.message }, error.status)
      const message = error instanceof WorkbenchUnavailable ? error.message :
        '无法连接兼容的 YSS 工作台服务。若旧服务仍在运行，请在原工作台处理在途工作后退出，再重试。'
      return json({ message }, 503)
    }
  }

  return { fetch }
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
  if ((!needsSpec && op !== 'list' && op !== 'capabilities' && op !== 'projects' && op !== 'notices')
    || (needsSpec && !specIdPattern.test(id ?? '')) || (project !== null && !specIdPattern.test(project)) || keyword.length > 120) {
    return json({ message: '查询参数无效。' }, 400)
  }
  try {
    if (op === 'capabilities') {
      const enabled = await workbenchAccess(request.signal)
      return json({ proposal: enabled && proposalEnabled(), modelReview: enabled && modelReviewEnabled() })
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
      const spec = await query<SpecReader>(['spec-reader', '--spec-id', id], request.signal)
      if (spec.specId !== id) return json({ message: '无法核对所选规格。' }, 404)
      return json({ id, title: spec.title, projectId: spec.projectId, projectName: spec.projectName, sourcePath: spec.sourcePath })
    }
    const queryArgs = ['query', '--entity', 'spec']
    if (keyword) queryArgs.push(`--q=${keyword}`)
    if (project) queryArgs.push('--project', project)
    const specs = await query<SpecList>(queryArgs, request.signal)
    return json({
      total: specs.total,
      items: specs.items.slice(0, limit).map(item => ({
        id: item.specId, title: item.title, projectName: item.projectName, projectId: item.projectId,
      })),
    })
  } catch (error) {
    if (error instanceof InvalidEdit) return json({ message: error.message }, error.status)
    const message = error instanceof WorkbenchUnavailable || error instanceof NodeClientError ? error.message : '无法连接 YSS 工作台。请启动 YSS Desktop 并核对数据目录。'
    return json({ message }, 503)
  }
}

function bindingId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 250 && !value.includes('\0')
}

interface SessionInput {
  workspaceId: string
  environmentId: string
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
  return bindingId(input.workspaceId) && bindingId(input.environmentId)
    && typeof input.sessionId === 'string' && typeof input.specId === 'string'
    && specIdPattern.test(input.specId) && specForDraft(input.sessionId) === input.specId
    && typeof input.specDigest === 'string' && digestPattern.test(input.specDigest)
    && typeof input.checkoutDigest === 'string' && digestPattern.test(input.checkoutDigest)
}

type CheckedProject = { checkoutDigest: string, specDigest: string, projectRoot: string }
async function checkSession(ctx: Context, input: SessionInput, signal?: AbortSignal,
  { recovery, registering }: { recovery?: CheckedProject, registering?: true } = {}) {
  const session = ctx.sessions.get(input.sessionId)
  if (!session?.header.cwd || session.header.parentSession || session.header.isSeeded) {
    throw new InvalidEdit('请从当前原生草稿核对本轮操作。', 409)
  }
  const current = recovery ?? await query<CheckedProject>(
    ['spec-checkout', '--spec-id', input.specId], signal,
  )
  // A valid DSH id alone is insufficient. Require the durable YSS association
  // before starting a new model request or confirming a proposed edit.
  if (!registering && !recovery) {
    const { specId, specDigest, checkoutDigest, workspaceId, environmentId } = input
    const links = await query<{ sessionIds: string[] }>(['dsh-view', '--input', '-'], signal,
      JSON.stringify({ action: 'draftLinks', specId, specDigest, checkoutDigest, workspaceId, environmentId }))
    if (!links.sessionIds.includes(input.sessionId))
      throw new InvalidEdit('该会话与 YSS 登记的工作区不一致，请从规格页重新打开草稿。', 409)
  }
  const workspace = ctx.workspaceRegistry.resolveBySession(input.sessionId)
  if (!workspace || workspace.id !== input.workspaceId || workspace.defaultEnvironmentId !== input.environmentId ||
    await realpath(ctx.workspaceRegistry.environments.mainDirectory(workspace.defaultEnvironmentId)) !== current.projectRoot)
    throw new InvalidEdit('DSH 工作区或环境已经变化，请从原工程重新核对草稿。', 409)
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
    await requireWorkbenchCapability('dsh-review', request.signal)
    const complete = async (id: string, signal?: AbortSignal) => {
      await query([
        'spec-review', '--spec-id', input.specId, '--dsh-session-id', input.sessionId, '--request-id', id,
        '--spec-digest', input.specDigest, '--checkout-digest', input.checkoutDigest,
      ], signal)
    }
    return json(await send(input.sessionId, content, async signal => {
      await requireWorkbenchCapability('dsh-review', signal)
      await checkSession(ctx, input, signal)
    }, complete, request.signal))
  } catch (error) {
    if (error instanceof InvalidEdit) return json({ message: error.message }, error.status)
    if (error instanceof WorkbenchUnavailable || error instanceof NodeClientError) return json({ message: error.message }, 503)
    return json({ message: '暂时无法确认原生会话是否已受理，请核对原会话。' }, 503)
  }
}

function patchesFromModel(answer: string | undefined) {
  const text = answer?.trim() ?? ''
  const body = /^\x60\x60\x60(?:json)?\s*\n([\s\S]*?)\n\x60\x60\x60$/i.exec(text)?.[1] ?? text
  const value = JSON.parse(body) as { patches?: unknown } | null
  if (!value || Object.keys(value).length !== 1 || !Array.isArray(value.patches) || !value.patches.length ||
      Buffer.byteLength(body)>104*1024 || value.patches.some(p=>!p || typeof p.path!=='string' || !p.before ||
        typeof p.before!=='string' || typeof p.after!=='string' || p.after.includes('\0'))) {
    throw new Error('模型回复没有可核对的局部修改建议。')
  }
  return value.patches
}

async function proposal(ctx: Context, send: ReturnType<typeof installModelReview>, request: Request) {
  if (!proposalEnabled()) return json({ message: '当前 DSH 工作台仅查阅。' }, 403)
  try {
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
    const original = action === 'apply' || action === 'preview'
      ? await call<{ status: string, recovery?: CheckedProject }>({ action: 'status' }, request.signal)
      : undefined
    await checkSession(ctx, input, request.signal, { recovery: original?.status === 'applying' ? original.recovery : undefined })
    if (action === 'preview') return json(await call({ action }, request.signal))
    if (action === 'apply' && typeof input.authorization === 'string' && digestPattern.test(input.authorization)) {
      return json(await call({ action, authorization: input.authorization }))
    }
    if (typeof input.path !== 'string' || !input.path || input.path.length > 1024) {
      throw new InvalidEdit('请指定登记工程中要修改的文本文件。')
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
      await requireWorkbenchCapability('dsh-proposal', signal)
      await checkSession(ctx, input, signal)
      const target = await call<{ baseline: string }>({ action: 'target', path }, signal)
      if (target.baseline !== baseline) throw new Error('目标文件已变化，请重新核对发送范围。')
    }
    const content = [
      { type: 'text' as const, text: '仅根据本轮提供的文件和指令提出修改。返回 JSON {"patches":[{"path":"文件路径","before":"唯一原片段","after":"新片段"}]}。路径不含选行后缀。可含多项，不得重叠或更改未选择的片段。保留无关内容。' },
      { type: 'text' as const, text: '本轮指令\n' + input.instruction },
      { type: 'text' as const, text: '选入文件 ' + path + '\n' + started.before },
    ]
    await send(input.sessionId, content, validate, async (_id, _signal, answer) => {
      await call({ action: 'complete', patches: patchesFromModel(answer) })
    }, request.signal, { id: input.requestId, failed })
    return json(started.round)
  } catch (error) {
    if (error instanceof InvalidEdit) return json({ message: error.message }, error.status)
    if (error instanceof WorkbenchUnavailable || error instanceof NodeClientError) return json({ message: error.message }, 503)
    return json({ message: '暂时无法确认原轮状态，请从原生会话核对。' }, 503)
  }
}

export function apply(ctx: Context) {
  const sendReview = installModelReview(ctx)
  const view = viewConnection(ctx)
  ctx.effect(() => ctx.connection.fetch.register({
    path: viewRoute, methods: ['POST'], requestBody: 'buffered', fetch: view.fetch,
  }), 'YSS 原工作台页面连接')
  ctx.effect(() => ctx.connection.fetch.register({
    path: proposalRoute, methods: ['POST'], requestBody: 'buffered', fetch: request => proposal(ctx, sendReview, request),
  }), 'YSS 原生修改建议')
  ctx.effect(() => ctx.tools.guard(({ agent }) =>
    isLocalDraftId(agent?.id) ? draftBlockReason : undefined), 'YSS 本地草稿工具限制')

  ctx.effect(() => ctx.connection.fetch.register({
    path: route, methods: ['GET'], requestBody: 'buffered', fetch: request => handle(request),
  }), 'YSS 工作台查询')
  ctx.effect(() => ctx.connection.fetch.register({
    path: reviewRoute, methods: ['POST'], requestBody: 'buffered', fetch: request => review(ctx, sendReview, request),
  }), 'YSS 原生只读核对')
}
