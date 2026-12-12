import type { Express, Request } from 'express'
import { z } from 'zod'
import { opaqueId, WorkbenchError } from '../../../protocol.js'
import {
  guiHandoffTimeoutPatchSchema,
  guiHostingModePatchSchema,
  guiPermissionGrantRequestSchema,
  guiPermissionResetRequestSchema,
} from '../../../protocol/contracts/gui-control.js'
import {
  embeddedBrowserHostRegistrationSchema,
  embeddedBrowserHostUnregisterSchema,
} from '../../../protocol/contracts/embedded-browser.js'
import type { GuiRoutesContext } from '../context.js'

function isDshReadOnly(request: Request, ctx: GuiRoutesContext): boolean {
  const view = ctx.sessionView(request.get('authorization'))
  return Boolean(view?.kind === 'dsh' && view.readOnly)
}

function isLocalOrOwner(request: Request, ctx: GuiRoutesContext): boolean {
  const view = ctx.sessionView(request.get('authorization'))
  return view?.kind === 'owner' || view?.kind === 'local'
}

export function registerGuiControlRoutes(app: Express, ctx: GuiRoutesContext): void {
  app.get('/api/runtime/cua', ctx.localRead(async (request) => {
    const refresh = request.query.refresh === '1'
    const readonly = isDshReadOnly(request, ctx)
    if (refresh && readonly) {
      throw new WorkbenchError('FORBIDDEN', 'DSH 只读会话禁止发起 cua-driver 重新诊断，仅可查看脱敏缓存状态。', 403)
    }
    if (refresh && ctx.health.snapshot().status === 'stalled') {
      throw new WorkbenchError('CONFLICT', '工作台处于停滞态（stalled），禁止发起重新诊断。', 409)
    }
    return await ctx.guiControl.getStatus({ refresh, redactPaths: readonly })
  }))

  app.post('/api/runtime/cua/mode', ctx.localRead(async (request) => {
    if (!isLocalOrOwner(request, ctx)) {
      throw new WorkbenchError('FORBIDDEN', '切换桌面控制承载模式仅限本机桌面（owner）或本机浏览器（local）。', 403)
    }
    const parsed = guiHostingModePatchSchema.safeParse(request.body)
    if (!parsed.success) {
      throw new WorkbenchError('INVALID_INPUT', '承载模式参数无效（仅支持 standalone 或 embedded）。', 400)
    }
    return await ctx.guiControl.setPreferredMode(parsed.data.preferredMode)
  }))

  app.post('/api/runtime/cua/restart', ctx.localRead(async (request) => {
    const view = ctx.sessionView(request.get('authorization'))
    if (view?.kind !== 'owner') {
      throw new WorkbenchError('FORBIDDEN', '热重启嵌入式 cua-driver 仅限本机桌面端（owner）操作。', 403)
    }
    if (ctx.health.snapshot().status === 'stalled') {
      throw new WorkbenchError('CONFLICT', '工作台处于停滞态（stalled），禁止热重启嵌入式服务。', 409)
    }
    return await ctx.guiControl.restartEmbeddedDaemon()
  }))

  app.post('/api/runtime/cua/permissions/grant', ctx.localRead(async (request) => {
    if (!isLocalOrOwner(request, ctx)) {
      throw new WorkbenchError('FORBIDDEN', '打开系统权限设置或发起授权引导仅限本机桌面（owner）或本机浏览器（local）。', 403)
    }
    if (ctx.health.snapshot().status === 'stalled') {
      throw new WorkbenchError('CONFLICT', '工作台处于停滞态（stalled），暂不支持发起权限授权引导。', 409)
    }
    const parsed = guiPermissionGrantRequestSchema.safeParse(request.body)
    if (!parsed.success) {
      throw new WorkbenchError('INVALID_INPUT', '权限参数无效（仅支持 accessibility 或 screen_recording）。', 400)
    }
    return await ctx.guiControl.requestPermissionGrant(parsed.data)
  }))

  app.post('/api/runtime/cua/permissions/reveal-app', ctx.localRead(async (request) => {
    if (!isLocalOrOwner(request, ctx)) {
      throw new WorkbenchError('FORBIDDEN', '在访达中定位应用仅限本机桌面（owner）或本机浏览器（local）。', 403)
    }
    if (ctx.health.snapshot().status === 'stalled') {
      throw new WorkbenchError('CONFLICT', '工作台处于停滞态（stalled），暂不支持执行本机定位操作。', 409)
    }
    return await ctx.guiControl.revealPermissionOwnerInFinder()
  }))

  app.post('/api/runtime/cua/permissions/reset', ctx.localRead(async (request) => {
    if (!isLocalOrOwner(request, ctx)) {
      throw new WorkbenchError('FORBIDDEN', '清理应用旧授权记录仅限本机桌面（owner）或本机浏览器（local）。', 403)
    }
    if (ctx.health.snapshot().status === 'stalled') {
      throw new WorkbenchError('CONFLICT', '工作台处于停滞态（stalled），暂不支持重置系统权限缓存。', 409)
    }
    const parsed = guiPermissionResetRequestSchema.safeParse(request.body)
    if (!parsed.success) {
      throw new WorkbenchError('INVALID_INPUT', '重置权限参数无效（须明确传 confirm: true 与合法权限项）。', 400)
    }
    return await ctx.guiControl.resetPermissionOwnerTcc(parsed.data)
  }))

  app.post('/api/runtime/cua/handoff-timeout', ctx.localRead(async (request) => {
    if (!isLocalOrOwner(request, ctx)) {
      throw new WorkbenchError('FORBIDDEN', '修改默认人工接管等待上限仅限本机桌面（owner）或本机浏览器（local）。', 403)
    }
    if (ctx.health.snapshot().status === 'stalled') {
      throw new WorkbenchError('CONFLICT', '工作台处于停滞态（stalled），禁止修改桌面控制配置。', 409)
    }
    const parsed = guiHandoffTimeoutPatchSchema.safeParse(request.body)
    if (!parsed.success) {
      throw new WorkbenchError('INVALID_INPUT', '接管等待上限必须为 3–30 分钟之间的整数。', 400)
    }
    return await ctx.guiControl.setHandoffTimeoutMinutes(parsed.data.timeoutMinutes)
  }))

  app.post('/api/bots/:id/rounds/:job/gui-focus', ctx.localRead(async (request) => {
    if (!isLocalOrOwner(request, ctx)) {
      throw new WorkbenchError('FORBIDDEN', '聚焦本机受控浏览器窗口仅限本机桌面（owner）或本机浏览器（local）。', 403)
    }
    if (ctx.health.snapshot().status === 'stalled') {
      throw new WorkbenchError('CONFLICT', '工作台处于停滞态（stalled），禁止聚焦受控浏览器。', 409)
    }
    const convId = opaqueId.parse(request.params.id)
    const jobId = opaqueId.parse(request.params.job)
    ctx.botRounds.evidence(convId, jobId)
    return await ctx.guiControl.focusActiveRoundBrowser(jobId)
  }))

  app.post('/api/bots/:id/rounds/:job/gui-origin-allow', ctx.localRead(async (request) => {
    if (!isLocalOrOwner(request, ctx)) {
      throw new WorkbenchError('FORBIDDEN', '快捷写入 Origin 白名单仅限本机桌面（owner）或本机浏览器（local）。', 403)
    }
    if (ctx.health.snapshot().status === 'stalled') {
      throw new WorkbenchError('CONFLICT', '工作台处于停滞态（stalled），禁止修改白名单配置。', 409)
    }
    const convId = opaqueId.parse(request.params.id)
    const jobId = opaqueId.parse(request.params.job)
    return await ctx.botRounds.allowBlockedOrigin(convId, jobId, request.body)
  }))

  app.post('/api/desktop/embedded-browser/register', (request, response) => {
    const view = ctx.sessionView(request.get('authorization'))
    if (view?.kind !== 'owner') {
      throw new WorkbenchError('FORBIDDEN', '内置浏览器宿主注册仅限本机桌面端（owner）。', 403)
    }
    const parsed = embeddedBrowserHostRegistrationSchema.safeParse(request.body)
    if (!parsed.success) {
      throw new WorkbenchError('INVALID_INPUT', '内置浏览器宿主注册参数无效。', 400)
    }
    response.json(ctx.guiControl.registerEmbeddedBrowserHost(parsed.data))
  })

  app.post('/api/desktop/embedded-browser/unregister', (request, response) => {
    const view = ctx.sessionView(request.get('authorization'))
    if (view?.kind !== 'owner') {
      throw new WorkbenchError('FORBIDDEN', '内置浏览器宿主注销仅限本机桌面端（owner）。', 403)
    }
    const parsed = embeddedBrowserHostUnregisterSchema.safeParse(request.body)
    if (!parsed.success) {
      throw new WorkbenchError('INVALID_INPUT', '内置浏览器宿主注销参数无效。', 400)
    }
    response.json(ctx.guiControl.unregisterEmbeddedBrowserHost(parsed.data))
  })

  app.post('/api/bots/:id/rounds/:job/gui-pause-handoff', ctx.localRead(async (request) => {
    const view = ctx.sessionView(request.get('authorization'))
    if (view?.kind !== 'owner') {
      throw new WorkbenchError('FORBIDDEN', '主动暂停并接管内置浏览器仅限本机桌面端（owner）。', 403)
    }
    if (ctx.health.snapshot().status === 'stalled') {
      throw new WorkbenchError('CONFLICT', '工作台处于停滞态（stalled），禁止发起人工接管。', 409)
    }
    const convId = opaqueId.parse(request.params.id)
    const jobId = opaqueId.parse(request.params.job)
    const body = request.body && typeof request.body === 'object' ? (request.body as Record<string, unknown>) : {}
    const action = body.action === 'cancel' ? 'cancel' : 'pause'
    ctx.botRounds.evidence(convId, jobId)
    return await ctx.guiControl.requestUserPauseHandoff(jobId, action)
  }))

  app.post('/api/bots/:id/embedded-browser/origin-allow', (request, response) => {
    const view = ctx.sessionView(request.get('authorization'))
    const allowedL3Mobile = view?.kind === 'mobile' && view.highPrivilege
    if (view?.kind !== 'owner' && !allowedL3Mobile) {
      throw new WorkbenchError('FORBIDDEN', '内置浏览器添加 Origin 白名单仅限本机桌面端（owner）或已授信 L3 高权移动设备（助手上限内）。', 403)
    }
    if (ctx.health.snapshot().status === 'stalled') {
      throw new WorkbenchError('CONFLICT', '工作台处于停滞态（stalled），禁止修改白名单配置。', 409)
    }
    const convId = opaqueId.parse(request.params.id)
    response.json(ctx.botRounds.allowIdleEmbeddedOrigin(convId, request.body))
  })

  app.get('/api/bots/:id/embedded-browser/projection', (request, response) => {
    const view = ctx.sessionView(request.get('authorization'))
    const viewKind: 'owner' | 'local' | 'dsh_writable' | 'dsh_readonly' =
      view?.kind === 'owner'
        ? 'owner'
        : view?.kind === 'local'
          ? 'local'
          : view?.kind === 'mobile'
            ? 'dsh_writable'
            : view?.kind === 'dsh' && view.readOnly
              ? 'dsh_readonly'
              : 'dsh_writable'
    const convId = opaqueId.parse(request.params.id)
    response.json(ctx.botRounds.embeddedBrowserProjection(convId, viewKind))
  })

  app.post('/api/runtime/cua/profiles/:profileKey/clear', async (request, response, next) => {
    try {
      if (!isLocalOrOwner(request, ctx)) {
        throw new WorkbenchError('FORBIDDEN', '清空隔离浏览器 Profile 仅限本机桌面或本机浏览器。', 403)
      }
      if (ctx.health.snapshot().status === 'stalled') {
        throw new WorkbenchError('CONFLICT', '工作台处于停滞态（stalled），禁止清空隔离浏览器 Profile。', 409)
      }
      const profileKey = z.string().trim().min(1).max(240).parse(request.params.profileKey)
      const cleared = await ctx.guiControl.clearIsolatedProfile(profileKey)
      response.json({ ok: true, cleared, profileKey })
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/runtime/cua/running-apps', ctx.localRead(async (request) => {
    if (isDshReadOnly(request, ctx)) {
      throw new WorkbenchError('FORBIDDEN', 'DSH 只读会话禁止枚举宿主机运行中应用。', 403)
    }
    return await ctx.guiControl.listRunningApps()
  }))

  app.get('/api/storage/gui-media/stats', (_request, response) => {
    response.json(ctx.guiControl.getMediaStats())
  })

  app.post('/api/storage/gui-media/purge', (request, response) => {
    if (!isLocalOrOwner(request, ctx)) {
      throw new WorkbenchError('FORBIDDEN', '清理桌面控制媒体目录仅限本机管理员。', 403)
    }
    response.json(ctx.guiControl.purgeAllMedia())
  })

  app.get('/api/bots/:id/rounds/:job/gui-media', (request, response) => {
    if (isDshReadOnly(request, ctx)) {
      throw new WorkbenchError('FORBIDDEN', 'DSH 只读会话严禁获取桌面控制原始截图、点击落点或轨迹视频媒体文件。', 403)
    }
    const convId = opaqueId.parse(request.params.id)
    const jobId = opaqueId.parse(request.params.job)
    const file = typeof request.query.file === 'string' ? request.query.file.trim() : ''
    if (!file) {
      throw new WorkbenchError('INVALID_INPUT', '缺少媒体文件相对路径参数 file。', 400)
    }
    // Verify job belongs to conversation
    ctx.botRounds.evidence(convId, jobId)
    const asset = ctx.guiControl.mediaStore.readMediaFile(jobId, file)
    if (!asset) {
      throw new WorkbenchError('NOT_FOUND', '找不到对应的桌面控制媒体文件。', 404)
    }
    response.set({
      'Content-Type': asset.contentType,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    })
    response.send(asset.buffer)
  })
}
