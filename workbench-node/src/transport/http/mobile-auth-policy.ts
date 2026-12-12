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
  /^\/(mobile\/admin(?:\/.*)?|dsh-view\/.*|local-view\/.*|desktop\/.*|backups|restore-preview|restore|spec-edit|spec-review|dsh-proposal|bot-cli(?:\/.*)?|storage\/(maintain|gui-media\/purge|chat-media\/purge)|jobs\/recovery-required|jobs\/[A-Za-z0-9_.:-]+\/resolve-recovery|runtime\/cua\/(mode|restart|handoff-timeout|permissions\/.*|profiles\/.*)|runtime\/pi\/(check-updates|install|update|rollback|source|network|wizard|jobs\/[0-9a-f]{32}\/cancel|extensions\/.*)|bots\/creations\/.*|bots\/delegations\/[0-9a-f]{32}\/reconcile-unverifiable|bots\/[0-9a-f]{32}\/rounds\/[0-9a-f]{32}\/(gui-focus|gui-origin-allow|gui-pause-handoff)|bots\/deliveries\/[0-9a-f]{32}\/acceptance-requests|projects\/[A-Za-z0-9_.:-]+\/verifiers|queue\/settings|commands|register)$/

function readVerifyHeaders(request: Request) {
  const level = (request.get('x-yss-mobile-verify-level') ?? '').trim().toUpperCase()
  const method = (request.get('x-yss-mobile-verify-method') ?? 'none').trim()
  const attestationId = (request.get('x-yss-mobile-verify-attestation') ?? '').trim()
  return { level, method, attestationId }
}

/** Enforces L2 per-host fixed 10m biometric window (or single-use L3) on L2 actions. */
export function assertMobileL2(ctx: ServerContext, request: Request, view: MobileSessionView, action: string): void {
  const { method } = readVerifyHeaders(request)
  if (method !== 'biometric_l2_window' && method !== 'biometric_l3_single') {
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
 * 3. Consumes unique `attestationId` once so L3 verification cannot be replayed.
 */
export function assertMobileL3(ctx: ServerContext, request: Request, view: MobileSessionView, action: string): void {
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

  const { method, attestationId } = readVerifyHeaders(request)
  if (method !== 'biometric_l3_single') {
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

  if (!ctx.mobileControl.consumeSingleUseL3Attestation(view.deviceId, attestationId)) {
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
}

/**
 * Fast path+method pre-JSON gate invoked from `apiAuthGateMiddleware` for `mobile` sessions.
 */
export function checkMobilePathAccess(ctx: ServerContext, request: Request, view: MobileSessionView): void {
  const readOnly = request.method === 'GET' || request.method === 'HEAD'
  // Always allow mobile self-service endpoints
  if (request.path.startsWith('/mobile/self/')) return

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
    // Assistant-level configuration (directory whitelists, assistant Origin ceilings, GUI ceiling, delegation ceiling) stays desktop-only!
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
      throw new WorkbenchError('FORBIDDEN', '修改助手目录白名单、助手级 Origin 上限与核心角色配置仅限本机桌面端办理。', 403)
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
      // 1. New Spec engineering delivery (FR-06.1 / MOB-18 / AC-12): platform darwin/arm64 + L3 single biometric!
      if (request.method === 'POST' && /^\/bots\/deliveries\/create\/[A-Za-z0-9_.:-]+$/.test(request.path)) {
        if (!ctx.capabilities.canDeliver()) {
          throw new WorkbenchError(
            'FORBIDDEN',
            '目标主机平台不支持受控 Spec 工程交付（当前基线要求 macOS ARM64），请切换至受支持主机。',
            403,
            { code: 'DELIVERY_PLATFORM_UNSUPPORTED', canDeliver: 'false' },
          )
        }
        assertMobileL3(ctx, request, view, 'create_spec_delivery')
        return next()
      }

      const delivery = request.path.match(/^\/bots\/deliveries\/([0-9a-f]{32})(?:\/requests\/([0-9a-f]{32})\/send)?$/)
      if (request.method === 'POST' && delivery && (delivery[2] || body.action === 'workspace' || body.action === 'prepare')) {
        if (!ctx.capabilities.canDeliver() || !view.highPrivilege) {
          throw new WorkbenchError('FORBIDDEN', '交付需要受支持的主机和 L3 授信。', 403)
        }
        if (delivery[2]) {
          if (!body.previewDigest || typeof body.edit !== 'boolean') {
            throw new WorkbenchError('INVALID_INPUT', '请先核对本次派发预览。')
          }
          assertMobileL3(ctx, request, view, 'dispatch_spec_delivery')
        } else if (body.action === 'workspace') {
          assertMobileL3(ctx, request, view, 'prepare_isolated_workspace')
        }
        return next()
      }

      // 2. Promote L1-Draft to immutable Mandate (FR-06.2 / MOB-18 / AC-12): L3 single biometric!
      if (request.method === 'POST' && /^\/l1-drafts\/[0-9a-f]{32}\/convert$/.test(request.path)) {
        assertMobileL3(ctx, request, view, 'convert_l1_draft_to_mandate')
        return next()
      }

      // 3. Issue Mandate / Coordinator Mandate / Revision (FR-06.2 / MOB-18): L3 single biometric!
      if (
        request.method === 'POST' &&
        (/^\/bots\/deliveries\/[0-9a-f]{32}\/mandates$/.test(request.path) ||
          request.path === '/coordinator-mandates' ||
          /^\/coordinator-mandates\/[0-9a-f]{32}\/revisions$/.test(request.path))
      ) {
        assertMobileL3(ctx, request, view, 'issue_or_upgrade_mandate')
        return next()
      }

      // 4. Mandate suspension resolution: pure business resume -> L2; scope/budget widening -> L3!
      if (request.method === 'POST' && /^\/mandates\/[0-9a-f]{32}\/resolve$/.test(request.path)) {
        const isUpgrade =
          body.action === 'revise_and_resume' ||
          body.action === 'upgrade' ||
          body.upgrade === true ||
          Array.isArray(body.addWritePaths) ||
          Array.isArray(body.allowPaths) ||
          typeof body.addBudget === 'number' ||
          typeof body.maxSubturns === 'number'
        if (isUpgrade) {
          assertMobileL3(ctx, request, view, 'mandate_upgrade_scope_or_budget')
        } else {
          assertMobileL2(ctx, request, view, 'mandate_resolve_business')
        }
        return next()
      }

      // 5. Idle-state exact Origin allow (FR-05 / MOB-05a): L3 single biometric AND forbid widening assistant ceiling!
      if (request.method === 'POST' && /^\/bots\/[0-9a-f]{32}\/embedded-browser\/origin-allow$/.test(request.path)) {
        if (body.widenAssistantCeiling === true || body.widenAssistant === true || body.confirmWidenAssistant === true) {
          throw new WorkbenchError(
            'FORBIDDEN',
            '扩充助手级 Origin 白名单上限属于元安全配置，严禁移动端办理，请回目标主机桌面端配置。',
            403,
            { reason: 'ASSISTANT_CEILING_LOCAL_ONLY' },
          )
        }
        assertMobileL3(ctx, request, view, 'idle_embedded_origin_allow')
        return next()
      }

      // 6. POST /api/bots commands: block desktop-only creation/deletion/archiving; enforce L3 on fullAccess & GUI upward switches!
      if (request.method === 'POST' && request.path === '/bots') {
        const action = String(body.action ?? '')
        const forbiddenBotActions = new Set([
          'createAssistant',
          'createChannel',
          'archiveAssistant',
          'archiveChannel',
          'deleteAssistant',
          'deleteChannel',
          'deleteArchivedConversation',
          'updateAssistant',
          'updateChannel',
        ])
        if (forbiddenBotActions.has(action)) {
          throw new WorkbenchError('FORBIDDEN', '新建、编辑核心角色模板或删除 Bot 与频道请前往桌面工作台办理。', 403)
        }
        if (action === 'setRunSettings') {
          const wantsFullAccess = body.permission === 'fullAccess'
          const gui = body.guiControl && typeof body.guiControl === 'object' ? (body.guiControl as Record<string, unknown>) : null
          const guiLevel = typeof gui?.level === 'string' ? gui.level : ''
          const wantsHighGui = guiLevel === 'G2' || guiLevel === 'G3' || gui?.browserProfileMode === 'attach_chrome'
          if (wantsFullAccess || wantsHighGui) {
            assertMobileL3(ctx, request, view, wantsFullAccess ? 'switch_session_full_access' : 'upgrade_session_gui_level')
            const convId = typeof body.conversationId === 'string' ? body.conversationId : ''
            if (wantsFullAccess && /^[0-9a-f]{32}$/.test(convId)) {
              ctx.mobileControl.markFullAccessSessionVerified(view.deviceId, convId)
            }
          }
        }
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

        if (guiApproval && guiApproval.id === reqId) {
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
          if (val === 'allow') {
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
        const convId = roundMatch[1]!
        const convView = ctx.bots.conversation(convId)
        const conv = convView.conversation as Record<string, unknown>
        const recipient = String(body.assistantId ?? conv.ownerId)
        const inherited = ctx.bots.mobilePermissions(conv)[recipient]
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
          if (!ctx.mobileControl.isFullAccessSessionVerified(view.deviceId, convId)) {
            assertMobileL3(ctx, request, view, 'takeover_full_access_session')
            ctx.mobileControl.markFullAccessSessionVerified(view.deviceId, convId)
          } else {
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

      return next()
    } catch (err) {
      return next(err)
    }
  }
}
