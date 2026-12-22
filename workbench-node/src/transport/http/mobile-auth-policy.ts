import { mobileCardIdentity } from './mobile-card.js'
import { registerScopeCheck, verifyMobileAction } from './mobile-action-check.js'
import { authorizationScope } from './mobile-assistants.js'
import { pendingPatch } from '../../contexts/bot-cognition/index.js'
import type { Request, RequestHandler } from 'express'
import { WorkbenchError } from '../../protocol.js'
import type { ServerContext, SessionView } from './context.js'

export type MobileSessionView = Extract<SessionView, { kind: 'mobile' }>

export function isMobileView(view: SessionView | undefined): view is MobileSessionView {
  return view?.kind === 'mobile'
}

/**
 * Meta-security, OS physical, and desktop-exclusive paths strictly forbidden for ALL mobile devices
 * (including L3-granted primary phones) — FR-02 / FR-05 / §2.2 / AC-17.
 */
const MOBILE_HARD_FORBIDDEN_PATH =
  /^\/(mobile\/admin(?:\/.*)?|dsh-view\/.*|local-view\/.*|desktop\/.*|backups|restore-preview|restore|spec-edit|spec-review|dsh-proposal|bot-cli(?:\/.*)?|storage\/(maintain|gui-media\/purge|chat-media\/purge)|jobs\/recovery-required|jobs\/[A-Za-z0-9_.:-]+\/(?:resolve-recovery|dismiss-recovery-reminder)|runtime\/cua\/(mode|restart|handoff-timeout|permissions\/.*|profiles\/.*)|runtime\/pi\/(check-updates|install|update|rollback|source|network|wizard|jobs\/[0-9a-f]{32}\/cancel|extensions\/.*)|bots\/creations\/.*|bots\/delegations\/[0-9a-f]{32}\/reconcile-unverifiable|bots\/[0-9a-f]{32}\/rounds\/[0-9a-f]{32}\/(gui-focus|gui-pause-handoff)|bots\/deliveries\/[0-9a-f]{32}\/acceptance-requests|projects\/[A-Za-z0-9_.:-]+\/verifiers|queue\/settings|commands|register)$/

function readVerifyHeaders(request: Request) {
  const level = (request.get('x-yss-mobile-verify-level') ?? '').trim().toUpperCase()
  const method = (request.get('x-yss-mobile-verify-method') ?? 'none').trim()
  const attestationId = (request.get('x-yss-mobile-verify-attestation') ?? '').trim()
  return { level, method, attestationId }
}

/** Keep the per-host L2 window separate from one-shot L3 proofs. */
export function assertMobileL2(ctx: ServerContext, request: Request, view: MobileSessionView, action: string): void {
  const { level, method } = readVerifyHeaders(request)
  if (level !== 'L2' || method !== 'biometric_l2_window') {
    ctx.mobileControl.recordAudit({
      deviceId: view.deviceId,
      deviceName: view.deviceName,
      level: 'L2',
      action,
      path: request.path,
      verifyMethod: method || 'none',
      outcome: 'denied',
      detail: 'missing_l2_biometric_window',
    })
    throw new WorkbenchError(
      'FORBIDDEN',
      '此操作属于 L2 受控审批，请先在移动端完成生物识别验证开启本主机 10 分钟提权窗后提交。',
      403,
      { requiredLevel: 'L2', reason: 'L2_BIOMETRIC_REQUIRED' },
    )
  }
  ctx.mobileControl.recordAudit({
    deviceId: view.deviceId,
    deviceName: view.deviceName,
    level: 'L2',
    action,
    path: request.path,
    verifyMethod: method,
    outcome: 'allowed',
  })
}

/**
 * Enforces L3 desktop high-privilege authorization:
 * 1. Live re-check that THIS device currently has `highPrivilege === true` on THIS host (M-01 / E-08);
 * 2. Requires independent single-use biometric verification (`biometric_l3_single`) — NEVER reuses L2 window (MOB-14);
 * 3. Verify and consume the host challenge and the pinned biometric key signature once.
 */
export function assertMobileL3(ctx: ServerContext, request: Request, view: MobileSessionView, action: string) {
  // Live re-check against SQLite right before execution (M-01 / E-08)
  const live = ctx.mobileControl.findDevice(view.deviceId)
  if (!live || live.status !== 'active' || live.highPrivilege !== true) {
    ctx.mobileControl.recordAudit({
      deviceId: view.deviceId,
      deviceName: view.deviceName,
      level: 'L3',
      action,
      path: request.path,
      verifyMethod: 'denied_no_l3_grant',
      outcome: 'denied',
      detail: 'host_l3_grant_off',
    })
    throw new WorkbenchError(
      'FORBIDDEN',
      '此操作需要目标主机为本移动设备开启「桌面高权（L3）」授信，请在目标主机本机设置或终端启用后重试。',
      403,
      { requiredLevel: 'L3', reason: 'L3_GRANT_REQUIRED', keepTunnelAlive: 'true' },
    )
  }

  const { level, method, attestationId } = readVerifyHeaders(request)
  if (level !== 'L3' || method !== 'biometric_l3_single') {
    ctx.mobileControl.recordAudit({
      deviceId: view.deviceId,
      deviceName: view.deviceName,
      level: 'L3',
      action,
      path: request.path,
      verifyMethod: method || 'none',
      outcome: 'denied',
      detail: 'l2_window_cannot_satisfy_l3',
    })
    throw new WorkbenchError(
      'FORBIDDEN',
      'L3 高权操作每次均须执行独立的单次生物识别核验，不可复用 L2 提权窗或设备密码。',
      403,
      { requiredLevel: 'L3', reason: 'L3_SINGLE_BIOMETRIC_REQUIRED' },
    )
  }

  let enteredExecutor: () => boolean
  try {
    enteredExecutor = verifyMobileAction(ctx, request, view.deviceId, action, attestationId)
  } catch (err) {
    ctx.mobileControl.recordAudit({
      deviceId: view.deviceId,
      deviceName: view.deviceName,
      level: 'L3',
      action,
      path: request.path,
      verifyMethod: method,
      outcome: 'denied',
      detail: 'invalid_or_replayed_l3_attestation',
    })
    if (err instanceof WorkbenchError) throw err
    throw new WorkbenchError(
      'FORBIDDEN',
      'L3 单次生物识别核验凭据无效或已使用，请重新刷脸/指纹确认。',
      403,
      { requiredLevel: 'L3', reason: 'L3_ATTESTATION_INVALID' },
    )
  }

  ctx.mobileControl.recordAudit({
    deviceId: view.deviceId,
    deviceName: view.deviceName,
    level: 'L3',
    action,
    path: request.path,
    verifyMethod: method,
    outcome: 'allowed',
  })
  return enteredExecutor
}

/**
 * Fast path+method pre-JSON gate invoked from `apiAuthGateMiddleware` for `mobile` sessions.
 */
export function checkMobilePathAccess(ctx: ServerContext, request: Request, view: MobileSessionView): void {
  const readOnly = request.method === 'GET' || request.method === 'HEAD'
  // Always allow mobile self-service endpoints
  if (request.path.startsWith('/mobile/self/')) return

  if (readOnly && !(
    /^\/bots(?:\/(?:overview|mobile-matters|queued-notes))?$/.test(request.path) ||
    /^\/bots\/[0-9a-f]{32}(?:\/(?:embedded-browser\/projection|rounds\/[0-9a-f]{32}\/mobile-result))?$/.test(request.path) ||
    /^\/bots\/delegations\/conversations\/[0-9a-f]{32}$/.test(request.path) ||
    /^\/bots\/deliveries(?:\/(?:source\/[^/]+|[0-9a-f]{32}(?:\/requests\/[0-9a-f]{32})?))?$/.test(request.path) ||
    /^\/(?:l1-drafts(?:\/[0-9a-f]{32})?|mandates\/[0-9a-f]{32}|workbench\/catalog)$/.test(request.path)
  )) throw new WorkbenchError('FORBIDDEN','手机不可直接读取桌面原始记录。',403)

  // A known identifier must not bypass the active-only mobile history filter.
  const deliveryId = request.path.match(/^\/bots\/deliveries\/([0-9a-f]{32})(?:\/|$)/)?.[1]
  const mandateId = request.path.match(/^\/mandates\/([0-9a-f]{32})(?:\/|$)/)?.[1]
  if (deliveryId) ctx.delivery.getTaskRecord(deliveryId)
  if (mandateId) ctx.delivery.getTaskRecord(ctx.mandates.getMandate(mandateId).mandate.deliveryId)

  // Hard-block meta-security & desktop-only paths on write (and admin read)
  if (request.path.startsWith('/mobile/admin')) {
    ctx.mobileControl.recordAudit({
      deviceId: view.deviceId,
      deviceName: view.deviceName,
      level: 'ADMIN',
      action: 'blocked_meta_admin',
      path: request.path,
      verifyMethod: 'blocked',
      outcome: 'denied',
    })
    throw new WorkbenchError('FORBIDDEN', '新增配对、L3 授信开关与吊销其他设备仅限目标主机本机高权管理面操作。', 403)
  }

  if (!readOnly) {
    if (MOBILE_HARD_FORBIDDEN_PATH.test(request.path)) {
      ctx.mobileControl.recordAudit({
        deviceId: view.deviceId,
        deviceName: view.deviceName,
        level: 'L3',
        action: 'blocked_desktop_only_path',
        path: request.path,
        verifyMethod: 'blocked',
        outcome: 'denied',
      })
      throw new WorkbenchError(
        'FORBIDDEN',
        '该操作属于元安全配置或桌面专属业务（如新建/删除 Bot、扩充白名单上限、原 Spec 正式验收签收、系统级权限），请回目标主机桌面端办理。',
        403,
      )
    }
    // Assistant-level configuration (directory whitelists, assistant site restrictions, GUI ceiling, delegation ceiling) stays desktop-only!
    if (/^\/bots\/assistants\/[A-Za-z0-9_.:-]+\/configuration$/.test(request.path)) {
      ctx.mobileControl.recordAudit({
        deviceId: view.deviceId,
        deviceName: view.deviceName,
        level: 'L3',
        action: 'blocked_assistant_configuration',
        path: request.path,
        verifyMethod: 'blocked',
        outcome: 'denied',
      })
      throw new WorkbenchError('FORBIDDEN', '修改助手目录白名单、助手网站黑名单与核心角色配置仅限本机桌面端办理。', 403)
    }
  }
}

/**
 * Body-aware L2/L3 enforcement middleware running AFTER `express.json()` and `stalledWriteGateMiddleware`.
 * Enforces FR-05, FR-06, MOB-05a, MOB-14, MOB-16, MOB-18 with zero route duplication.
 */
export function mobileActionPolicyMiddleware(ctx: ServerContext): RequestHandler {
  return (request, _response, next) => {
    const view = ctx.sessionView(request.get('authorization'))
    if (!isMobileView(view)) return next()

    ctx.mobileControl.touchDeviceActivity(view.deviceId)
    const readOnly = request.method === 'GET' || request.method === 'HEAD'
    if (readOnly || request.path.startsWith('/mobile/self/')) return next()

    const body = request.body && typeof request.body === 'object' ? (request.body as Record<string, unknown>) : {}

    try {
      const desktopOnly = (): never => {
        throw new WorkbenchError('FORBIDDEN', '手机只能在现有授权内办理。请在桌面原话题核对。', 403)
      }
      const path = request.path
      const post = request.method === 'POST'
      const device = ctx.mobileControl.findDevice(view.deviceId)
      if (device?.status !== 'active') return desktopOnly()
      if (post && /^\/bots\/deliveries\/create\/[0-9a-f]{32}$/.test(path)) {
        if (!ctx.capabilities.canDeliver() || body.copiedFrom) return desktopOnly()
        return next() // The delivery service checks identity and rejects new work.
      }
      const delivery = path.match(/^\/bots\/deliveries\/[0-9a-f]{32}(?:\/requests\/[0-9a-f]{32}\/(send|reconcile))?$/)
      if (post && delivery) {
        if (!ctx.capabilities.canDeliver()) return desktopOnly()
        if (delivery[1] === 'reconcile') return next()
        if (delivery[1] === 'send') {
          if (!body.previewDigest || body.edit !== false) return desktopOnly()
        } else if (body.action !== 'prepare' || (body.input as Record<string, unknown>)?.edit !== false) return desktopOnly()
        return next()
      }
      if (post && /^\/mandates\/[0-9a-f]{32}\/resolve$/.test(path)) {
        if (body.action !== 'answer_question' || typeof body.answer !== 'string' || !body.answer.trim() ||
            Object.keys(body).some(k => !['action', 'requestId', 'version', 'answer'].includes(k))) return desktopOnly()
        assertMobileL2(ctx, request, view, 'mandate_resolve_business')
        return next()
      }
      if (post && path === '/bots') {
        if (body.action === 'newConversation') return next()
        if (body.action !== 'setRunSettings' || body.guiControl !== undefined || typeof body.id !== 'string') return desktopOnly()
        const current = ctx.bots.conversation(body.id).conversation
        const currentProject = (current.checkout as Record<string, unknown>)?.projectId ?? null
        const rank=['readOnly','requestEdit','fullAccess']
        if(current.archived || current.delegationIsolated || body.sandboxMode!==undefined ||
          rank.indexOf(String(body.permission))>rank.indexOf(String(ctx.bots.runPermission(current))) ||
          Object.keys(body).some(k=>!['action','id','version','permission','runtime','projectId','checkout'].includes(k)))return desktopOnly()
        if (currentProject !== (body.projectId ?? null) || !['readOnly', 'requestEdit'].includes(String(body.permission))) return desktopOnly()
        return next()
      }

      // 7. POST /api/jobs/:id/input: classify waiting input (question=L1, writeApproval=L2, guiApproval=L3, human_handoff allow=FORBIDDEN!)
      if (request.method === 'POST' && /^\/jobs\/[0-9a-f]{32}\/input$/.test(request.path)) {
        const jobId = request.path.split('/')[2]!
        const job = ctx.jobLedger.readJob(jobId, true)
        const bot = job.bot && typeof job.bot === 'object' ? (job.bot as Record<string, unknown>) : {}
        const reqId = typeof body.requestId === 'string' ? body.requestId : ''
        const val = body.value
        const writeApproval = bot.writeApproval && typeof bot.writeApproval === 'object' ? (bot.writeApproval as Record<string, unknown>) : null
        const guiApproval = bot.guiApproval && typeof bot.guiApproval === 'object' ? (bot.guiApproval as Record<string, unknown>) : null

        if (body.cardVersion !== undefined) {
          const identity = mobileCardIdentity(bot, undefined, ctx.bots.mobileQuestion(jobId))
          if (job.status !== 'waitingInput' || identity.requestId !== reqId || identity.cardVersion !== body.cardVersion)
            throw new WorkbenchError('CONFLICT', '原卡已变化，请核对本次答复和原回执。', 409)
        }
        if (guiApproval && guiApproval.id === reqId) {
          if (val !== 'deny' && (val !== 'allow' || guiApproval.kind !== 'single_foreground' ||
              !guiApproval.targetWindowTitle || guiApproval.targetWindowTitle !== body.targetWindowTitle)) return desktopOnly()
          const approvalKind = String(guiApproval.kind ?? '')
          const isHandoff = approvalKind === 'human_browser_handoff' || approvalKind === 'human_handoff' || approvalKind === 'browser_handoff' || guiApproval.handoff === true
          if (isHandoff) {
            if (val === 'allow') {
              throw new WorkbenchError(
                'FORBIDDEN',
                '桌面人工接管完成后须回到本机桌面端点击「我已完成，继续执行」，移动端仅可观摩脱敏占位或执行放弃接管。',
                403,
                { reason: 'HANDOFF_CONTINUE_DESKTOP_ONLY' },
              )
            }
            // Abandoning handoff (`deny`) is L0!
            ctx.mobileControl.recordAudit({
              deviceId: view.deviceId,
              deviceName: view.deviceName,
              level: 'L0',
              action: 'abandon_human_handoff',
              path: request.path,
              verifyMethod: 'none',
              outcome: 'allowed',
            })
            return next()
          }
          if (val === 'allow') {
            assertMobileL3(ctx, request, view, `approve_gui_${approvalKind || 'control'}`)
          } else {
            ctx.mobileControl.recordAudit({
              deviceId: view.deviceId,
              deviceName: view.deviceName,
              level: 'L0',
              action: `deny_gui_${approvalKind || 'control'}`,
              path: request.path,
              verifyMethod: 'none',
              outcome: 'allowed',
            })
          }
          return next()
        }

        if (writeApproval && writeApproval.id === reqId) {
          if (val !== 'allow' && val !== 'deny') return desktopOnly()
          if (val === 'allow') {
            if (writeApproval.scoped || writeApproval.skillRevision || !writeApproval.head || !writeApproval.project || !writeApproval.path ||
                !Array.isArray(writeApproval.directories) || !writeApproval.directories.length) return desktopOnly()
            if (writeApproval.status === 'pending' && !pendingPatch(jobId, reqId)) {
              throw new WorkbenchError('CONFLICT', '缺少完整写入差异，请在主机上核对。', 409)
            }
            assertMobileL2(ctx, request, view, 'approve_round_write')
          } else {
            ctx.mobileControl.recordAudit({
              deviceId: view.deviceId,
              deviceName: view.deviceName,
              level: 'L1',
              action: 'deny_round_write',
              path: request.path,
              verifyMethod: 'none',
              outcome: 'allowed',
            })
          }
          return next()
        }

        // Unknown and structured inputs must not fall through to the generic job endpoint.
        const question = ctx.bots.mobileQuestion(jobId)
        if (!question || !reqId || question.id!==reqId || job.status!=='waitingInput' ||
            typeof val!=='string' || !val.trim() || val.length>4000) return desktopOnly()
        // Regular business question -> L1
        ctx.mobileControl.recordAudit({
          deviceId: view.deviceId,
          deviceName: view.deviceName,
          level: 'L1',
          action: 'answer_bot_question',
          path: request.path,
          verifyMethod: 'app_lock',
          outcome: 'allowed',
        })
        return next()
      }

      // 8. POST /api/bots/:id/rounds or /guide: enforce MOB-16 fullAccess gate!
      const roundMatch = request.path.match(/^\/bots\/([0-9a-f]{32})\/rounds(?:\/[0-9a-f]{32}\/guide)?$/)
      if (request.method === 'POST' && roundMatch) {
        if(request.path.endsWith('/guide')&&request.query.receipt==='1')return next()
        const convId = roundMatch[1]!
        const convView = ctx.bots.conversation(convId)
        const conv = convView.conversation as Record<string, unknown>
        const recipient = String(body.assistantId ?? conv.ownerId)
        const inherited = ctx.bots.mobilePermissions(conv)[recipient]
        if (!request.path.endsWith('/guide') && (!inherited ||
            Object.keys(body).some(k=>!['version','assistantId','requestId','prompt','grantId','draftVersion','mobileImage','mobileUpload','matterId','confirmedMatterVersion'].includes(k)))) return desktopOnly()
        const active = convView.rounds.find(row => row.id === request.path.split('/')[4])
        const jobAccess = (active?.bot as Record<string, unknown> | undefined)?.accessMode
        if (conv.permission === 'fullAccess' || inherited === 'fullAccess' || jobAccess === 'fullAccess') {
          const live = ctx.mobileControl.findDevice(view.deviceId)
          if (!live || live.status !== 'active' || !live.highPrivilege) {
            ctx.mobileControl.recordAudit({
              deviceId: view.deviceId,
              deviceName: view.deviceName,
              level: 'L3',
              action: 'blocked_full_access_dispatch',
              path: request.path,
              verifyMethod: 'denied_no_l3_grant',
              outcome: 'denied',
              detail: `conv=${convId}`,
            })
            throw new WorkbenchError(
              'FORBIDDEN',
              '当前会话生效权限为「直接执行（fullAccess）」，未获 L3 高权授信的移动设备禁止向该会话发单或引导；请降档为「先询问」或在目标主机本机开启 L3 授信。',
              403,
              { requiredLevel: 'L3', reason: 'FULL_ACCESS_REQUIRES_L3_GRANT', keepTunnelAlive: 'true' },
            )
          }
          // First takeover of a fullAccess session requires 1 single-use L3 biometric verification (MOB-16)
          const scope=authorizationScope(ctx,conv,view.deviceId)
          if (!ctx.mobileControl.isFullAccessSessionVerified(view.deviceId, scope)) {
            const enteredExecutor = assertMobileL3(ctx, request, view, 'takeover_full_access_session')
            const json=_response.json.bind(_response)
            _response.json=result=>{
              _response.json=json
              if(enteredExecutor() && _response.statusCode<300 && (result?.id || result?.ok===true) && request.query.receipt!=='1'){
                const latest=ctx.bots.conversation(convId).conversation
                if(authorizationScope(ctx,latest,view.deviceId)===scope)
                  ctx.mobileControl.markFullAccessSessionVerified(view.deviceId,scope)
              }
              return json(result)
            }
          } else {
            registerScopeCheck(ctx, request, view.deviceId, convId, scope)
            ctx.mobileControl.recordAudit({
              deviceId: view.deviceId,
              deviceName: view.deviceName,
              level: 'L1',
              action: 'continue_full_access_session',
              path: request.path,
              verifyMethod: 'l3_session_previously_verified',
              outcome: 'allowed',
              detail: `conv=${convId}`,
            })
          }
        }
        return next()
      }

      // New desktop operations are never implicitly available to a paired device.
      if (post && (/^\/bots\/delegations\/conversations\/[0-9a-f]{32}\/stop$/.test(path) ||
          /^\/bots\/[0-9a-f]{32}\/receipt\/[0-9a-f]{32}$/.test(path) ||
          /^\/bots\/queued-notes\/[0-9a-f]{32}\/withdraw$/.test(path) ||
          /^\/jobs\/[0-9a-f]{32}\/cancel$/.test(path) ||
          /^\/bots\/mobile-clarifications\/[0-9a-f]{32}$/.test(path))) return next()
      if (request.method === 'PATCH' && /^\/bots\/queued-notes\/[0-9a-f]{32}$/.test(path)) return next()
      if (post && /^\/bots\/conversations\/[0-9a-f]{32}\/queued-notes\/send$/.test(path)) {
        const conv = ctx.bots.conversation(path.split('/')[3]!).conversation
        if (conv.permission === 'fullAccess' || Object.values(ctx.bots.mobilePermissions(conv)).includes('fullAccess')) {
          const scope = authorizationScope(ctx,conv,view.deviceId)
          if (!device.highPrivilege || !ctx.mobileControl.isFullAccessSessionVerified(view.deviceId, scope)) return desktopOnly()
          registerScopeCheck(ctx, request, view.deviceId, String(conv.id), scope)
        }
        return next()
      }
      return desktopOnly()
    } catch (err) {
      return next(err)
    }
  }
}
