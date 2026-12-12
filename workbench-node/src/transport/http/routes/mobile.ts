import type { Express } from 'express'
import { WorkbenchError } from '../../../protocol.js'
import {
  mobileDeviceGrantSchema,
  mobileDeviceRevokeSchema,
  mobileHostConfigPatchSchema,
  mobilePairingGenerateSchema,
  mobileSelfPushRegisterSchema,
  mobileUnconsumedSteersAckSchema,
} from '../../../protocol/contracts/mobile.js'
import type { ServerContext } from '../context.js'
import { isMobileView } from '../mobile-auth-policy.js'
import type { MobilePushDispatcher } from '../../mobile/mobile-push-dispatcher.js'

/**
 * Registers host-local admin routes (`/api/mobile/admin/*`, strictly `owner` only)
 * and authenticated mobile self-service routes (`/api/mobile/self/*`).
 */
export function registerMobileRoutes(
  app: Express,
  ctx: ServerContext,
  pushDispatcher: MobilePushDispatcher,
): void {
  const requireOwner = (authorization: string | undefined) => {
    const view = ctx.sessionView(authorization)
    if (view?.kind !== 'owner') {
      throw new WorkbenchError(
        'FORBIDDEN',
        '移动设备配对、L3 授信开关、吊销设备及远程中继配置仅限目标主机本机高权管理面（桌面端或无头主机本机终端）操作。',
        403,
      )
    }
  }

  // === Host-Local Admin Routes (`owner` ONLY) ===
  app.get('/api/mobile/admin/status', ctx.localRead(async (request) => {
    requireOwner(request.get('authorization'))
    return ctx.mobileControl.getAdminStatus()
  }))

  app.post('/api/mobile/admin/config', ctx.localRead(async (request) => {
    requireOwner(request.get('authorization'))
    const parsed = mobileHostConfigPatchSchema.safeParse(request.body)
    if (!parsed.success) {
      throw new WorkbenchError('INVALID_INPUT', parsed.error.issues[0]?.message ?? '移动端主机配置参数无效。', 400)
    }
    await ctx.mobileControl.updateHostConfig(parsed.data)
    return ctx.mobileControl.getAdminStatus()
  }))

  app.post('/api/mobile/admin/pairing-code', ctx.localRead(async (request) => {
    requireOwner(request.get('authorization'))
    const parsed = mobilePairingGenerateSchema.safeParse(request.body ?? {})
    if (!parsed.success) {
      throw new WorkbenchError('INVALID_INPUT', '配对码有效期须为 30–120 秒整数。', 400)
    }
    return ctx.mobileControl.generatePairingCode(parsed.data.ttlSeconds)
  }))

  app.post('/api/mobile/admin/devices/:deviceId/grant', (request, response) => {
    requireOwner(request.get('authorization'))
    const parsed = mobileDeviceGrantSchema.safeParse(request.body)
    if (!parsed.success) {
      throw new WorkbenchError('INVALID_INPUT', '请明确传 highPrivilege 布尔值。', 400)
    }
    const updated = ctx.mobileControl.setDeviceHighPrivilege(request.params.deviceId, parsed.data.highPrivilege)
    response.json({
      ok: true,
      deviceId: updated.deviceId,
      highPrivilege: updated.highPrivilege,
    })
  })

  app.post('/api/mobile/admin/devices/:deviceId/revoke', (request, response) => {
    requireOwner(request.get('authorization'))
    const parsed = mobileDeviceRevokeSchema.safeParse(request.body ?? {})
    if (!parsed.success) {
      throw new WorkbenchError('INVALID_INPUT', '吊销参数无效。', 400)
    }
    const out = ctx.mobileControl.revokeDevice(request.params.deviceId, {
      stopInFlightRounds: parsed.data.stopInFlightRounds === true,
      reason: parsed.data.reason,
    })
    response.json({
      ok: true,
      deviceId: out.device.deviceId,
      status: out.device.status,
      stoppedInFlightRounds: out.stoppedInFlightRounds,
      inFlightJobIds: out.inFlightJobIds,
    })
  })

  app.get('/api/mobile/admin/audit', (request, response) => {
    requireOwner(request.get('authorization'))
    const deviceId = typeof request.query.deviceId === 'string' && request.query.deviceId.trim()
      ? request.query.deviceId.trim()
      : undefined
    const limit = typeof request.query.limit === 'string' ? Number(request.query.limit) : 100
    response.json({ items: ctx.mobileControl.listAudit(deviceId, Number.isFinite(limit) ? limit : 100) })
  })

  app.post('/api/mobile/admin/push-test', ctx.localRead(async (request) => {
    requireOwner(request.get('authorization'))
    const pendingCount = ctx.allPendingJobs().total
    return pushDispatcher.dispatchEvent({ category: 'waitingInput', pendingCount })
  }))

  // === Mobile Self-Service Routes (`mobile` ONLY, strictly scoped to own `deviceId`) ===
  app.get('/api/mobile/self/status', ctx.localRead(async (request) => {
    const view = ctx.sessionView(request.get('authorization'))
    if (!isMobileView(view)) {
      throw new WorkbenchError('FORBIDDEN', '该接口仅限已配对移动设备查询自身状态。', 403)
    }
    const cfg = await ctx.mobileControl.ensureHostConfig()
    const dev = ctx.mobileControl.findDevice(view.deviceId)
    if (!dev || dev.status !== 'active') {
      throw new WorkbenchError('SESSION_EXPIRED', '当前移动设备连接已失效或已被吊销。', 401)
    }
    return {
      hostId: cfg.hostId,
      hostAlias: cfg.hostAlias,
      hostFingerprint: cfg.hostFingerprint,
      shortFingerprint: cfg.shortFingerprint,
      hostMode: ctx.mobileControl.getHostMode(),
      platform: ctx.capabilities.platform,
      arch: ctx.capabilities.arch,
      canDeliver: ctx.capabilities.canDeliver(),
      mobileCapabilities: { roundEvidence: 1, deliveryPreview: 1 },
      device: {
        deviceId: dev.deviceId,
        deviceName: dev.deviceName,
        devicePlatform: dev.devicePlatform,
        highPrivilege: dev.highPrivilege,
        pairedAt: dev.pairedAt,
        lastActiveAt: dev.lastActiveAt,
        pushChannel: dev.pushChannel,
        hasPushToken: Boolean(dev.pushToken),
        pushCategories: dev.pushCategories,
      },
      pendingUnconsumedSteers: ctx.mobileControl.listUnconsumedSteerReceipts(dev.deviceId),
      recentAudit: ctx.mobileControl.listAudit(dev.deviceId, 30),
    }
  }))

  app.post('/api/mobile/self/push-token', (request, response) => {
    const view = ctx.sessionView(request.get('authorization'))
    if (!isMobileView(view)) {
      throw new WorkbenchError('FORBIDDEN', '仅限已配对移动设备更新自身推送令牌。', 403)
    }
    const parsed = mobileSelfPushRegisterSchema.safeParse(request.body)
    if (!parsed.success) {
      throw new WorkbenchError('INVALID_INPUT', '推送订阅参数无效。', 400)
    }
    const updated = ctx.mobileControl.updateDevicePushRegistration(view.deviceId, parsed.data)
    response.json({
      ok: true,
      pushChannel: updated.pushChannel,
      hasPushToken: Boolean(updated.pushToken),
      pushCategories: updated.pushCategories,
    })
  })

  app.post('/api/mobile/self/unconsumed-steers/ack', (request, response) => {
    const view = ctx.sessionView(request.get('authorization'))
    if (!isMobileView(view)) {
      throw new WorkbenchError('FORBIDDEN', '仅限已配对移动设备确认未消费引导回执。', 403)
    }
    const parsed = mobileUnconsumedSteersAckSchema.safeParse(request.body)
    if (!parsed.success) {
      throw new WorkbenchError('INVALID_INPUT', '回执确认参数无效。', 400)
    }
    ctx.mobileControl.ackUnconsumedSteerReceipts(view.deviceId, parsed.data.steerIds)
    response.json({ ok: true })
  })

  app.post('/api/mobile/self/unpair', (request, response) => {
    const view = ctx.sessionView(request.get('authorization'))
    if (!isMobileView(view)) {
      throw new WorkbenchError('FORBIDDEN', '仅限已配对移动设备主动解绑当前主机。', 403)
    }
    response.json(ctx.mobileControl.voluntaryUnpair(view.deviceId))
  })
}
