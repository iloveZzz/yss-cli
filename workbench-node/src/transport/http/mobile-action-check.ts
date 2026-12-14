import { createHash } from 'node:crypto'
import type { Request } from 'express'
import { z } from 'zod'
import type { ActionEvidence } from '../../kernel/mobile/mobile-action-proofs.js'
import { WorkbenchError } from '../../protocol.js'
import { authorizationScope } from './mobile-assistants.js'
import type { ServerContext } from './context.js'

type Row = Record<string, unknown>
const row = (v: unknown): Row => v && typeof v === 'object' ? v as Row : {}
const hash = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex')
const id = z.string().regex(/^[a-f0-9]{32}$/)
const challengeSchema = z.object({
  path: z.string().max(120),
  operationId: id,
  requestId: id,
  assistantId: z.string().min(1).max(128).optional(),
  bodyDigest: z.string().regex(/^[a-f0-9]{64}$/),
}).strict()
const keySchema = z.object({
  nonce: z.string().regex(/^[a-f0-9]{64}$/),
  keyId: z.string().length(44),
  publicKey: z.string().length(88),
  attestation: z.string().min(64).max(32_768),
}).strict()

const checks = new WeakMap<Request, () => void>()
export function executionCheck(request: Request) { return checks.get(request) }
const reject = (detail: string): never => { throw new WorkbenchError('FORBIDDEN', detail, 403) }

function mobileDevice(ctx: ServerContext, request: Request) {
  const view = ctx.sessionView(request.get('authorization'))
  if (view?.kind !== 'mobile') return reject('仅限已配对移动设备。')
  return view.deviceId
}

export function desktopPresent(ctx: ServerContext) {
  return ctx.guiControl.isEmbeddedBrowserAvailable()
}

function actionEvidence(ctx: ServerContext, deviceId: string, input: z.infer<typeof challengeSchema>) {
  const { path, requestId, operationId, bodyDigest } = input
  const foreground = path.match(/^\/jobs\/([a-f0-9]{32})\/input$/)
  const round = path.match(/^\/bots\/([a-f0-9]{32})\/rounds(?:\/([a-f0-9]{32})\/guide)?$/)
  const jobId = foreground?.[1] ?? round?.[2]
  if (!foreground && !round) return reject('此动作不可在手机核验。')
  const bot = jobId ? row(ctx.jobLedger.readJob(jobId, true).bot) : {}
  const convId = round?.[1] ?? String(bot.conversationId)
  if (jobId && bot.conversationId !== convId) return reject('无法定位原轮，请在桌面核对。')
  const { conversation: conv, rounds } = ctx.bots.conversation(convId)
  const job = jobId ? rounds.find(r => r.id === jobId) : undefined
  const recipient = String(jobId ? bot.assistantId : input.assistantId ?? conv.ownerId)
  const inherited = ctx.bots.mobilePermissions(conv)[recipient]
  if (conv.archived || conv.delegationIsolated || !inherited || (jobId && !job))
    return reject('原会话、助手或权限已变化，请在桌面原卡核对。')

  const scope = authorizationScope(ctx, conv, deviceId)
  const binding = { path, requestId, operationId, bodyDigest, scope }
  if (foreground) {
    if (!desktopPresent(ctx)) return reject('工作台桌面未连接，请在主机打开工作台。')
    const card = row(bot.guiApproval)
    if (card.kind !== 'single_foreground' || card.id !== requestId || card.assistantId !== recipient ||
        ![card.assistantName, card.targetAppId, card.targetAppName, card.targetWindowTitle, card.targetWindowId,
          card.toolName, card.actionDigest].every(v => typeof v === 'string' && !!v.trim()))
      return reject('无法核实已授权应用、原助手、目标窗口或本次操作，请升级主机并核对原卡。')
    const { status, answer, resolvedBy, resolvedAt, ...target } = card
    const evidence: ActionEvidence = {
      ...binding, action: 'approve_gui_single_foreground',
      target: hash([convId, bot.matterId, target]),
      summary: [card.assistantName, card.targetAppName, '「' + card.targetWindowTitle + '」', '仅本次切前台', card.toolName].join(' · '),
    }
    return { evidence, card, job }
  }
  if (operationId !== requestId || (conv.permission !== 'fullAccess' && inherited !== 'fullAccess' && bot.accessMode !== 'fullAccess'))
    return reject('当前会话不属于完全访问接手范围。')
  const evidence: ActionEvidence = {
    ...binding, action: 'takeover_full_access_session',
    target: hash([convId, conv.version, recipient, bot.matterId, bot.accessMode, jobId]),
    summary: '接手已获完全访问的原会话 · ' + String(conv.title || convId) + ' · ' + recipient,
  }
  return { evidence, card: undefined, job }
}

export function issueActionChallenge(ctx: ServerContext, request: Request) {
  const deviceId = mobileDevice(ctx, request)
  const input = challengeSchema.parse(request.body)
  const { evidence, card, job } = actionEvidence(ctx, deviceId, input)
  if (card && (card.status !== 'pending' || job?.status !== 'waitingInput'))
    return reject('原卡已处理或失效，请刷新记录。')
  return { ...ctx.mobileControl.actionProofs.issue(deviceId, evidence), ...(card ? { card } : {}) }
}

export function enrollActionKey(ctx: ServerContext, request: Request) {
  return ctx.mobileControl.actionProofs.enroll(mobileDevice(ctx, request), keySchema.parse(request.body))
}

export function registerScopeCheck(ctx: ServerContext, request: Request, deviceId: string, convId: string, scope: string) {
  const validate = () => {
    const live = ctx.mobileControl.findDevice(deviceId)
    if (!live || live.status !== 'active' || !live.highPrivilege || ctx.mobileControl.actionProofs.reason(live) ||
        ctx.isClosing() || ctx.health.snapshot().status === 'stalled' ||
        authorizationScope(ctx, ctx.bots.conversation(convId).conversation, deviceId) !== scope)
      reject('执行前目标主机、原授权或设备授信已变化。')
  }
  checks.set(request, validate)
  return validate
}

export function verifyMobileAction(ctx: ServerContext, request: Request, deviceId: string, action: string, proof: string) {
  const body = row(request.body)
  const input = challengeSchema.parse({
    path: request.path, operationId: request.get('x-yss-mobile-request-id'), requestId: body.requestId,
    assistantId: body.assistantId, bodyDigest: hash(body),
  })
  const { evidence, card, job } = actionEvidence(ctx, deviceId, input)
  if (action !== evidence.action ||
      (card && (card.status !== 'pending' || job?.status !== 'waitingInput' ||
        body.value !== 'allow' || body.targetWindowTitle !== card.targetWindowTitle)))
    return reject('原操作或窗口已失效。')
  const recheck = ctx.mobileControl.actionProofs.consume(deviceId, proof, evidence)
  const convId = card ? String(row(job?.bot).conversationId) : input.path.split('/')[2]!
  const checkScope = registerScopeCheck(ctx, request, deviceId, convId, evidence.scope)
  let executed = false
  checks.set(request, () => {
    recheck()
    checkScope()
    if (card) {
      const live = actionEvidence(ctx, deviceId, input)
      if (live.evidence.target !== evidence.target || live.card?.status !== 'checking' || live.card.answer !== 'allow')
        reject('设备、应用、窗口、授权或操作已变化，本笔批准失效。')
    }
    executed = true
  })
  // Idempotent receipt lookups return a result without entering the executor.
  return () => executed
}
