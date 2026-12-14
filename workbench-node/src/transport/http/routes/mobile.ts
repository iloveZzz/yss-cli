import { quote, saveMark, desktopMarks, desktopMark } from '../mobile-marks.js'
import { changeFollow, followList } from '../mobile-follow.js'
import { diagnosis, digest, serviceOf, modeOf } from '../../../kernel/mobile/mobile-private.js'
import { desktopPresent, enrollActionKey, issueActionChallenge } from '../mobile-action-check.js'
import { readOperation } from '../mobile-operations.js'
import type { Express } from 'express'
import { WorkbenchError } from '../../../protocol.js'
import {
  mobileDeviceGrantSchema,
  mobileDeviceRevokeSchema,
  mobileHostConfigPatchSchema,
  mobilePairingDecisionSchema,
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

  app.use('/api/mobile/admin', (_request, response, next) => {
    response.set('Cache-Control', 'no-store')
    next()
  })

  // === Host-Local Admin Routes (`owner` ONLY) ===
  app.get(
    '/api/mobile/admin/status',
    ctx.localRead(async (request) => {
      requireOwner(request.get('authorization'))
      return ctx.mobileControl.getAdminStatus()
    }),
  )

  app.post(
    '/api/mobile/admin/config',
    ctx.localRead(async (request) => {
      requireOwner(request.get('authorization'))
      const parsed = mobileHostConfigPatchSchema.safeParse(request.body)
      if (!parsed.success) {
        throw new WorkbenchError(
          'INVALID_INPUT',
          parsed.error.issues[0]?.message ?? '移动端主机配置参数无效。',
          400,
        )
      }
      await ctx.mobileControl.updateHostConfig(parsed.data)
      return ctx.mobileControl.getAdminStatus()
    }),
  )

  app.post(
    '/api/mobile/admin/pairing-code',
    ctx.localRead(async (request) => {
      requireOwner(request.get('authorization'))
      const parsed = mobilePairingGenerateSchema.safeParse(request.body ?? {})
      if (!parsed.success) {
        throw new WorkbenchError('INVALID_INPUT', '配对码有效期须为 30–120 秒整数。', 400)
      }
      return ctx.mobileControl.generatePairingCode(parsed.data.ttlSeconds, parsed.data.repairDeviceId)
    }),
  )

  app.get('/api/mobile/admin/pairing-status', (request, response) => {
    requireOwner(request.get('authorization'))
    response.set('Cache-Control', 'no-store').json({ activePairingCode: ctx.mobileControl.pairing.status() })
  })

  app.post(
    '/api/mobile/admin/pairing-decision',
    ctx.localRead(async (request) => {
      requireOwner(request.get('authorization'))
      const parsed = mobilePairingDecisionSchema.safeParse(request.body)
      if (!parsed.success) throw new WorkbenchError('INVALID_INPUT', '请检查当前设备码申请。', 400)
      await ctx.mobileControl.pairing.decide(parsed.data)
      return { ok: true }
    }),
  )

  app.post('/api/mobile/admin/devices/:deviceId/grant', (request, response) => {
    requireOwner(request.get('authorization'))
    const parsed = mobileDeviceGrantSchema.safeParse(request.body)
    if (!parsed.success) {
      throw new WorkbenchError('INVALID_INPUT', '请明确传 highPrivilege 布尔值。', 400)
    }
    const updated = ctx.mobileControl.setDeviceHighPrivilege(
      request.params.deviceId,
      parsed.data.highPrivilege,
    )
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
    const deviceId =
      typeof request.query.deviceId === 'string' && request.query.deviceId.trim()
        ? request.query.deviceId.trim()
        : undefined
    const limit = typeof request.query.limit === 'string' ? Number(request.query.limit) : 100
    response.json({ items: ctx.mobileControl.listAudit(deviceId, Number.isFinite(limit) ? limit : 100) })
  })

  app.post(
    '/api/mobile/admin/push-test',
    ctx.localRead(async (request) => {
      requireOwner(request.get('authorization'))
      return pushDispatcher.dispatchEvent({
        category: 'waitingInput',
        pendingCount: 0,
        testDevice: String(request.body?.deviceId ?? ''),
      })
    }),
  )

  function device(auth: string | undefined) {
    const view = ctx.sessionView(auth)
    if (!isMobileView(view)) throw new WorkbenchError('FORBIDDEN', '仅限已配对的手机。', 403)
    const dev = ctx.mobileControl.findDevice(view.deviceId)
    if (dev?.status !== 'active') throw new WorkbenchError('SESSION_EXPIRED', '设备已撤权。', 401)
    return dev
  }
  app.post(
    '/api/mobile/self/notice',
    ctx.localRead(async (req) => {
      const cfg = await ctx.mobileControl.ensureHostConfig()
      const dev = device(req.get('authorization'))
      const state = ctx.mobileControl.privateFor(dev.deviceId).push
      const n = state?.notices?.find((v) => v.handle === req.body?.handle && v.expires > Date.now())
      if (
        !n ||
        !state ||
        !diagnosis(cfg, dev, state).bound ||
        (n.test && (n.handle !== state.test || !n.accepted))
      )
        throw new WorkbenchError('NOT_FOUND', '提醒已失效，请核对通知设置。', 404)
      if (!n.test) return { url: n.url }
      if (!state.openedAt)
        ctx.mobileControl.updatePrivate(dev.deviceId, {
          push: { ...state, openedAt: new Date().toISOString() },
        })
      return { test: true }
    }),
  )

  app.get(
    '/api/mobile/admin/marks',
    ctx.localRead(async (req) => {
      requireOwner(req.get('authorization'))
      return { marks: desktopMarks(ctx) }
    }),
  )
  app.post(
    '/api/mobile/admin/marks',
    ctx.localRead(async (req) => {
      requireOwner(req.get('authorization'))
      return desktopMark(ctx, req.body)
    }),
  )
  app.post(
    '/api/mobile/self/quote',
    ctx.localRead(async (req) => {
      device(req.get('authorization'))
      return quote(ctx, req.body)
    }),
  )
  app.post(
    '/api/mobile/self/marks',
    ctx.localRead(async (req) => {
      return saveMark(ctx, device(req.get('authorization')).deviceId, req.body)
    }),
  )
  app.get(
    '/api/mobile/self/marks',
    ctx.localRead(async (req) => {
      const d = device(req.get('authorization'))
      return { marks: ctx.mobileControl.privateFor(d.deviceId).marks ?? [] }
    }),
  )
  app.post(
    '/api/mobile/self/follow',
    ctx.localRead(async (req) => ({
      follows: changeFollow(ctx, device(req.get('authorization')).deviceId, req.body),
    })),
  )
  const upload = '/api/mobile/self/uploads'
  const transfer = upload + '/:key([a-f0-9]{32})'
  app.post(upload, (req, res) => {
    const dev = device(req.get('authorization'))
    res.json(
      ctx.mobileControl.uploads.start(dev.deviceId, req.body, (conv, recipient) => {
        const { conversation } = ctx.bots.conversation(conv)
        return (
          !conversation.delegationIsolated &&
          !conversation.archived &&
          !!ctx.bots.mobilePermissions(conversation)[recipient]
        )
      }),
    )
  })
  app.get(transfer, (req, res) =>
    res.json(ctx.mobileControl.uploads.status(device(req.get('authorization')).deviceId, req.params.key)),
  )
  app.post(transfer, (req, res) =>
    res.json(
      ctx.mobileControl.uploads.put(device(req.get('authorization')).deviceId, req.params.key, req.body),
    ),
  )
  app.delete(transfer, (req, res) =>
    res.json(ctx.mobileControl.uploads.cancel(device(req.get('authorization')).deviceId, req.params.key)),
  )

  // === Mobile Self-Service Routes (`mobile` ONLY, strictly scoped to own `deviceId`) ===
  app.post('/api/mobile/self/action-challenge', (request, response) => {
    response.set('Cache-Control', 'no-store').json(issueActionChallenge(ctx, request))
  })
  app.post('/api/mobile/self/action-key', (request, response) => {
    response.set('Cache-Control', 'no-store').json(enrollActionKey(ctx, request))
  })
  app.get(
    '/api/mobile/self/operations/:id([0-9a-f]{32})',
    ctx.localRead(async (req) => readOperation(ctx, req)),
  )
  app.get(
    '/api/mobile/self/status',
    ctx.localRead(async (request) => {
      const view = ctx.sessionView(request.get('authorization'))
      if (!isMobileView(view)) {
        throw new WorkbenchError('FORBIDDEN', '该接口仅限已配对移动设备查询自身状态。', 403)
      }
      const cfg = await ctx.mobileControl.ensureHostConfig()
      const dev = ctx.mobileControl.findDevice(view.deviceId)
      if (!dev || dev.status !== 'active') {
        throw new WorkbenchError('SESSION_EXPIRED', '当前移动设备连接已失效或已被吊销。', 401)
      }
      const repair = request.get('x-yss-repair-code')
      if (repair) ctx.mobileControl.pairing.repair(dev.deviceId, repair)
      return {
        hostId: cfg.hostId,
        hostAlias: cfg.hostAlias,
        deviceId: dev.deviceId,
        ...ctx.mobileControl.getRouteDetails(cfg, dev.deviceId),
        hostFingerprint: cfg.hostFingerprint,
        shortFingerprint: cfg.shortFingerprint,
        hostMode: ctx.mobileControl.getHostMode(),
        platform: ctx.capabilities.platform,
        arch: ctx.capabilities.arch,
        canDeliver: ctx.capabilities.canDeliver(),
        stalled: ctx.health.snapshot().status === 'stalled',
        follows: followList(ctx, dev.deviceId),
        mobileCapabilities: {
          versionedInput: 1,
          personal: 1,
          imageSegments: 1,
          pushDiagnostics: 1,
          receiptLookup: 1,
          actionProof: ctx.mobileControl.actionProofs.reason(dev) ? 0 : 1,
          actionProofReason: ctx.mobileControl.actionProofs.reason(dev),
          desktopPresent: desktopPresent(ctx),
          assistantFeatures: 1,
          desktopLocator: 1,
          verifiedScope: 1,
          operations: 1,
          stopResults: 1,
          originalCard: 1,
          matterGuide: 1,
          mobileResult: 1,
          roundEvidence: 1,
          deliveryPreview: 1,
          collaboration: 1,
          stopScope: 1,
          matters: 1,
          clarification: 1,
          screenshot: 1,
        },
        device: {
          deviceId: dev.deviceId,
          deviceName: dev.deviceName,
          devicePlatform: dev.devicePlatform,
          highPrivilege: dev.highPrivilege,
          pairedAt: dev.pairedAt,
          lastActiveAt: dev.lastActiveAt,
          pushChannel: dev.pushChannel,
          hasPushToken: diagnosis(cfg, dev, ctx.mobileControl.privateFor(dev.deviceId).push).bound,
          diagnostic: diagnosis(cfg, dev, ctx.mobileControl.privateFor(dev.deviceId).push),
          pushCategories: dev.pushCategories,
        },
        pendingUnconsumedSteers: ctx.mobileControl.listUnconsumedSteerReceipts(dev.deviceId),
        recentAudit: ctx.mobileControl.listAudit(dev.deviceId, 30),
      }
    }),
  )

  app.post(
    '/api/mobile/self/push-state',
    ctx.localRead(async (req) => {
      const dev = device(req.get('authorization'))
      const { permission, registration } = req.body ?? {}
      if (
        !['allowed', 'unknown', 'denied'].includes(permission) ||
        !['registered', 'failed', 'unknown'].includes(registration)
      )
        throw new WorkbenchError('INVALID_INPUT', '设备状态无效。', 400)
      const cfg = await ctx.mobileControl.ensureHostConfig()
      const current = ctx.mobileControl.privateFor(dev.deviceId).push
      const push = { ...current, permission, registration, observedAt: new Date().toISOString() }
      ctx.mobileControl.updatePrivate(dev.deviceId, { push })
      return diagnosis(cfg, dev, push)
    }),
  )
  app.post(
    '/api/mobile/self/push-challenge',
    ctx.localRead(async (req) => {
      const dev = device(req.get('authorization'))
      return ctx.mobileControl.pilot.issue(dev.deviceId, req.body?.service)
    }),
  )
  const registering = new Set<string>()
  app.post(
    '/api/mobile/self/push-token',
    ctx.localRead(async (request) => {
      const control = ctx.mobileControl
      const cfg = await control.ensureHostConfig()
      const dev = device(request.get('authorization')),
        id = dev.deviceId
      const parsed = mobileSelfPushRegisterSchema.safeParse(request.body)
      if (!parsed.success) throw new WorkbenchError('INVALID_INPUT', '推送订阅参数无效。', 400)
      const input = parsed.data,
        current = control.privateFor(id).push
      const mode = modeOf(cfg.pushBridge),
        service = serviceOf(cfg.pushBridge)
      const active = input.pushChannel !== 'none'
      if (registering.has(id)) throw new WorkbenchError('CONFLICT', '正在核对设备注册。', 409)
      if (active && current?.invalidToken === digest(input.pushToken))
        throw new WorkbenchError('INVALID_INPUT', '该令牌已经失效，请等待系统更新后再订阅。', 409)
      if (
        active &&
        (!input.pushToken ||
          input.permission === 'denied' ||
          (input.pushChannel === 'apns' &&
            (!diagnosis(cfg, dev, current).configured ||
              (input.service !== service &&
                !(
                  mode === 'self' &&
                  !input.service &&
                  (!current?.service || (current.legacyLinks && current.service === service))
                )))))
      )
        throw new WorkbenchError('INVALID_INPUT', '通知服务已变化，请重新确认。', 400)
      // A cold launch may surface a pending notification at the same time as
      // iOS repeats the token callback. Keep the original handles and test receipt.
      if (
        active &&
        current?.service === service &&
        current.tokenDigest === digest(input.pushToken) &&
        dev.pushChannel === input.pushChannel &&
        diagnosis(cfg, dev, current).bound &&
        !input.categories &&
        !!current.legacyLinks === !input.service
      ) {
        const push = {
          ...current,
          permission: input.permission ?? current.permission,
          registration: input.registration ?? current.registration,
          observedAt: new Date().toISOString(),
        }
        control.updatePrivate(id, { push })
        return {
          ok: true,
          hasPushToken: true,
          pushChannel: dev.pushChannel,
          pushCategories: dev.pushCategories,
          diagnostic: diagnosis(cfg, dev, push),
        }
      }
      registering.add(id)
      try {
        const official = active && input.pushChannel === 'apns' && mode === 'official'
        const binding = official
          ? await control.pilot.bind(id, input.pushToken, input.signature || '', input.generation || '')
          : undefined
        const state = control.privateFor(id).push
        if (
          state?.binding !== current?.binding ||
          serviceOf((await control.ensureHostConfig()).pushBridge) !== service
        ) {
          control.pilot.retire(binding?.generation)
          throw new WorkbenchError('CONFLICT', '订阅已变化，请刷新。', 409)
        }
        control.pilot.retire(current?.binding)
        const d = control.updateDevicePushRegistration(id, {
          ...input,
          pushToken: official ? '' : input.pushToken,
        })
        const push = {
          permission: input.permission,
          registration: input.registration,
          observedAt: new Date().toISOString(),
          service,
          legacyLinks: active && !input.service,
          focused: current?.focused ?? (!!input.service && !dev.pushToken),
          binding: binding?.generation,
          environment: binding?.mode,
          tokenDigest: active ? digest(input.pushToken) : undefined,
        }
        control.updatePrivate(id, { push })
        return {
          ok: true,
          hasPushToken: active,
          pushChannel: d.pushChannel,
          pushCategories: d.pushCategories,
          diagnostic: diagnosis(cfg, d, push),
        }
      } catch (e) {
        if (control.findDevice(id)?.status === 'active') {
          control.updatePrivate(id, {
            push: {
              ...control.privateFor(id).push,
              gateway: '绑定失败，请检查网关或试点凭据',
              at: new Date().toISOString(),
            },
          })
        }
        throw e
      } finally {
        registering.delete(id)
      }
    }),
  )
  app.post(
    '/api/mobile/self/preferences',
    ctx.localRead(async (req) => {
      const dev = device(req.get('authorization'))
      const parsed = mobileSelfPushRegisterSchema.safeParse({
        pushChannel: 'none',
        pushToken: '',
        categories: req.body?.categories,
      })
      if (!parsed.success || !parsed.data.categories)
        throw new WorkbenchError('INVALID_INPUT', '类别无效。', 400)
      const d = ctx.mobileControl.updateDevicePushRegistration(dev.deviceId, {
        pushChannel: dev.pushChannel,
        pushToken: dev.pushToken,
        categories: parsed.data.categories,
      })
      return { categories: d.pushCategories }
    }),
  )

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
