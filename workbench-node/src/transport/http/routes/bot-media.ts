import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import express, { type Express, type Request } from 'express'
import {
  inspectBitmapBuffer,
  validateWorkspaceSvgBuffer,
} from '../../../contexts/bot-cognition/index.js'
import { opaqueId, WorkbenchError } from '../../../protocol.js'
import {
  BOT_MAX_INLINE_WORKSPACE_IMAGE_BYTES,
  BOT_MAX_USER_IMAGE_BYTES,
  chatMediaPurgeRequestSchema,
  userImageMediaIdSchema,
} from '../../../protocol/contracts/bot-media.js'
import type { BotsRoutesContext } from '../context.js'

const PROTECTED_SEGMENTS_LOWER = new Set([
  '.git',
  '.env',
  '.ssh',
  '.aws',
  '.gnupg',
  '.kube',
  '.npmrc',
  '.netrc',
  'keychains',
  'node_modules',
])

const PROTECTED_EXTENSIONS_LOWER = new Set([
  '.pem',
  '.key',
  '.p12',
  '.pfx',
  '.jks',
  '.keystore',
  '.kdbx',
])

function isDshReadOnly(request: Request, ctx: BotsRoutesContext): boolean {
  const view = ctx.sessionView(request.get('authorization'))
  return Boolean(view?.kind === 'dsh' && view.readOnly)
}

function isLocalOrOwner(request: Request, ctx: BotsRoutesContext): boolean {
  const view = ctx.sessionView(request.get('authorization'))
  return view?.kind === 'owner' || view?.kind === 'local'
}

function isOwner(request: Request, ctx: BotsRoutesContext): boolean {
  return ctx.sessionView(request.get('authorization'))?.kind === 'owner'
}

function hasDelegatedActorHeader(request: Request): boolean {
  const raw = request.get('x-yss-delegated-by')
  return typeof raw === 'string' && raw.trim().length > 0
}

/**
 * Normalizes a workspace relative path safely:
 * - Single-pass URL decode (supports Chinese & %20 spaces)
 * - Strips harmless #fragment, rejects query strings, null bytes, control chars, backslashes, double-encoded traversal
 * - Enforces case-insensitive protected segment & credential extension blacklist
 */
function normalizeControlledRelativeImagePath(rawPath: string): string {
  const withoutHash = rawPath.split('#')[0] ?? ''
  if (withoutHash.includes('?')) {
    throw new WorkbenchError('UNSAFE_PATH', '工作区图片路径不允许附带查询参数。', 400)
  }
  let decoded: string
  try {
    decoded = decodeURIComponent(withoutHash)
  } catch {
    throw new WorkbenchError('UNSAFE_PATH', '工作区图片路径编码无效。', 400)
  }
  if (/[\u0000-\u001f\u007f\\]/.test(decoded)) {
    throw new WorkbenchError('UNSAFE_PATH', '工作区图片路径包含非法字符。', 400)
  }
  // Reject double-encoded traversal attempts like %2e%2e or %2f
  if (/%2e|%2f|%5c/i.test(decoded)) {
    throw new WorkbenchError('UNSAFE_PATH', '工作区图片路径包含疑似二次编码穿越字符，已拦截。', 400)
  }
  const trimmed = decoded.trim().replace(/^\.\//, '')
  if (!trimmed || trimmed.startsWith('/') || /^[a-zA-Z]:/.test(trimmed)) {
    throw new WorkbenchError('UNSAFE_PATH', '仅允许使用绑定工作区内的相对路径。', 400)
  }
  const parts = trimmed.split('/').filter(Boolean)
  if (parts.length === 0) {
    throw new WorkbenchError('UNSAFE_PATH', '图片路径为空。', 400)
  }
  for (const part of parts) {
    if (part === '.' || part === '..') {
      throw new WorkbenchError('UNSAFE_PATH', '禁止使用越界相对路径（..）。', 400)
    }
    const lower = part.toLowerCase()
    if (
      PROTECTED_SEGMENTS_LOWER.has(lower)
      || lower.startsWith('.env.')
      || lower.endsWith('.env')
    ) {
      throw new WorkbenchError('FORBIDDEN', '目标命中工作台受保护目录或敏感文件黑名单，已拦截。', 403)
    }
  }
  const leafLower = parts[parts.length - 1]!.toLowerCase()
  for (const ext of PROTECTED_EXTENSIONS_LOWER) {
    if (leafLower.endsWith(ext)) {
      throw new WorkbenchError('FORBIDDEN', '目标命中敏感凭据文件扩展名黑名单，已拦截。', 403)
    }
  }
  return parts.join('/')
}

/**
 * Verifies every path segment under `realRoot` is free of symlinks and resolves inside `realRoot`.
 */
function resolveSafeFileInRoot(rootPath: string, relPath: string, dataDir: string): string {
  const realRoot = realpathSync(rootPath)
  const realDataDir = existsSync(dataDir) ? realpathSync(dataDir) : resolve(dataDir)
  const parts = relPath.split('/')
  let current = realRoot
  for (let i = 0; i < parts.length; i += 1) {
    const next = join(current, parts[i]!)
    if (!existsSync(next)) {
      throw new WorkbenchError('NOT_FOUND', '工作区图片不存在或已移动。', 404)
    }
    const st = lstatSync(next)
    if (st.isSymbolicLink()) {
      throw new WorkbenchError('FORBIDDEN', '禁止通过符号链接读取工作区图片。', 403)
    }
    if (i < parts.length - 1 && !st.isDirectory()) {
      throw new WorkbenchError('NOT_FOUND', '图片父路径不是目录。', 404)
    }
    if (i === parts.length - 1 && !st.isFile()) {
      throw new WorkbenchError('FORBIDDEN', '目标不是常规图片文件。', 403)
    }
    current = realpathSync(next)
    if (current !== realRoot && !current.startsWith(`${realRoot}${sep}`)) {
      throw new WorkbenchError('FORBIDDEN', '图片路径越出工作区边界。', 403)
    }
    if (current === realDataDir || current.startsWith(`${realDataDir}${sep}`)) {
      throw new WorkbenchError('FORBIDDEN', '禁止通过工作区图片通道读取工作台数据目录。', 403)
    }
  }
  return current
}

const rawImageUploadMiddleware = express.raw({
  type: ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'application/octet-stream'],
  limit: '11mb',
})

export function registerBotMediaRoutes(app: Express, ctx: BotsRoutesContext): void {
  // 1. Binary draft image upload (FR-02.1 / FR-02.2)
  app.post('/api/bots/:id([0-9a-f]{32})/media/upload', rawImageUploadMiddleware, (request, response, next) => {
    if (isDshReadOnly(request, ctx) || hasDelegatedActorHeader(request)) {
      return next(new WorkbenchError('FORBIDDEN', '当前会话视图禁止上传对话图片。', 403))
    }
    const releaseUpload = ctx.chatMedia.beginUpload()
    try {
      const convId = opaqueId.parse(request.params.id)
      const ownerMeta = ctx.bots.assertDraftUploadEligible(convId)
      const buf = Buffer.isBuffer(request.body) ? request.body : null
      if (!buf || buf.length === 0) {
        throw new WorkbenchError('INVALID_INPUT', '请以二进制方式上传合法的位图文件（PNG、JPEG、WebP 或 GIF）。', 400)
      }
      if (buf.length > BOT_MAX_USER_IMAGE_BYTES) {
        throw new WorkbenchError('INVALID_INPUT', '单张上传图片不能超过 10 MiB。', 413)
      }
      const rawNameHeader = request.get('x-yss-filename')
      let decodedName: string | undefined
      if (rawNameHeader) {
        try {
          decodedName = decodeURIComponent(rawNameHeader)
        } catch {
          decodedName = rawNameHeader
        }
      }
      const attachment = ctx.chatMedia.uploadDraftImage({
        ...ownerMeta,
        name: decodedName,
        buffer: buf,
      })
      response.status(201).json(attachment)
    } catch (error) {
      next(error)
    } finally {
      releaseUpload()
    }
  })

  // 2. Immediate draft image removal + quota release (FR-02.3)
  app.delete('/api/bots/:id([0-9a-f]{32})/media/draft/:mediaId', (request, response, next) => {
    if (isDshReadOnly(request, ctx) || hasDelegatedActorHeader(request)) {
      return next(new WorkbenchError('FORBIDDEN', '当前会话视图禁止删除草稿图片。', 403))
    }
    try {
      const convId = opaqueId.parse(request.params.id)
      const mediaId = userImageMediaIdSchema.parse(request.params.mediaId)
      ctx.bots.assertDraftUploadEligible(convId)
      const result = ctx.chatMedia.removeDraftImage(convId, mediaId)
      response.json({ ok: true, ...result })
    } catch (error) {
      next(error)
    }
  })

  // 3. Authenticated user uploaded image read (supports surviving branch lineage) (FR-02.3 / FR-06.3)
  app.get('/api/bots/:id([0-9a-f]{32})/media/:mediaId', (request, response, next) => {
    if (isDshReadOnly(request, ctx) || hasDelegatedActorHeader(request)) {
      return next(new WorkbenchError('FORBIDDEN', 'DSH 只读或受托视图禁止读取对话原始图片。', 403))
    }
    try {
      const convId = opaqueId.parse(request.params.id)
      const mediaId = userImageMediaIdSchema.parse(request.params.mediaId)
      const lineageSources = ctx.bots.branchLineageSourceIds(convId)
      const loaded = ctx.chatMedia.readImage(mediaId, {
        conversationId: convId,
        allowedSourceConversationIds: lineageSources,
      })
      if (!loaded.ok) {
        if (loaded.reason === 'purged') {
          throw new WorkbenchError('MEDIA_PURGED', '原图已从本机存储维护清理。', 410)
        }
        if (loaded.reason === 'forbidden') {
          throw new WorkbenchError('FORBIDDEN', '无权访问该对话图片。', 403)
        }
        throw new WorkbenchError('NOT_FOUND', '找不到对应的对话图片（原会话可能已删除）。', 404)
      }
      response.set({
        'Content-Type': loaded.mimeType,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'X-Yss-Media-Name': encodeURIComponent(loaded.name),
      })
      response.send(loaded.buffer)
    } catch (error) {
      next(error)
    }
  })

  // 4. Per-round orthogonal logical media reference (`yss-media://<mediaId>`) (FR-03.1.2 / AC-06)
  app.get('/api/bots/:id([0-9a-f]{32})/rounds/:job([0-9a-f]{32})/logical-media/:mediaId', (request, response, next) => {
    if (isDshReadOnly(request, ctx) || hasDelegatedActorHeader(request)) {
      return next(new WorkbenchError('FORBIDDEN', 'DSH 只读或受托视图严禁获取本轮逻辑媒体原始文件。', 403))
    }
    try {
      const convId = opaqueId.parse(request.params.id)
      const jobId = opaqueId.parse(request.params.job)
      const mediaId = String(request.params.mediaId ?? '').trim()
      if (!/^[a-zA-Z0-9_-]{4,96}$/.test(mediaId)) {
        throw new WorkbenchError('INVALID_INPUT', '逻辑媒体标识格式无效。', 400)
      }
      // Strictly enforce job belongs to conversation
      ctx.botRounds.evidence(convId, jobId)
      const resolved = ctx.guiControl.mediaStore.resolveLogicalMedia(jobId, mediaId)
      if (!resolved) {
        throw new WorkbenchError('NOT_FOUND', '本轮媒体索引中不存在该逻辑标识（禁止跨轮次或跨会话引用）。', 404)
      }
      const asset = ctx.guiControl.mediaStore.readMediaFile(jobId, resolved.relativeFile)
      if (!asset) {
        throw new WorkbenchError('NOT_FOUND', '媒体原文件已不存在或已被清理。', 404)
      }
      // Enforce real bitmap header + anti-decompression-bomb check (blocks spoofed .png & isolated-download .svg!)
      const inspected = inspectBitmapBuffer(asset.buffer, { label: `本轮媒体「${resolved.fileName}」` })
      const downloadMode = request.query.download === '1'
      if (!downloadMode && inspected.bytes > BOT_MAX_INLINE_WORKSPACE_IMAGE_BYTES) {
        throw new WorkbenchError(
          'INLINE_PREVIEW_TOO_LARGE',
          '该隔离下载图片超过 16 MiB 内联预览上限，请点击下载查看原图。',
          413,
        )
      }
      response.set({
        'Content-Type': inspected.mimeType,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        ...(downloadMode ? { 'Content-Disposition': `attachment; filename="${resolved.fileName.replace(/"/g, '')}"` } : {}),
      })
      response.send(asset.buffer)
    } catch (error) {
      next(error)
    }
  })

  // 5. Controlled bound workspace image read (single-repo relative path, Home root relative path, or `home-member://<repoKey>/<relPath>`) (FR-03.1.1 / AC-05)
  app.get('/api/bots/:id([0-9a-f]{32})/workspace-image', async (request, response, next) => {
    if (isDshReadOnly(request, ctx) || hasDelegatedActorHeader(request)) {
      return next(new WorkbenchError('FORBIDDEN', 'DSH 只读或受托视图禁止读取工作区原始图片。', 403))
    }
    try {
      const convId = opaqueId.parse(request.params.id)
      const rawTarget = typeof request.query.path === 'string' ? request.query.path.trim() : ''
      if (!rawTarget) {
        throw new WorkbenchError('INVALID_INPUT', '缺少工作区图片路径参数 path。', 400)
      }
      const scope = ctx.bots.workspaceImageScope(convId)
      if (scope.forbiddenByPermission) {
        throw new WorkbenchError('FORBIDDEN', '当前会话处于「禁止访问工程文件」模式，拒绝读取工作区图片。', 403)
      }

      let targetRoot: string | null = null
      let relPath = ''
      let allowedDirs: readonly string[] = []

      if (rawTarget.startsWith('home-member://')) {
        if (!isOwner(request, ctx)) {
          throw new WorkbenchError('FORBIDDEN', '访问 Home 多仓成员图片仅限本机桌面入口（owner）。', 403)
        }
        const homeRoots = await ctx.botRounds.homeWorkspaceImageRoots(convId)
        if (!homeRoots || !Array.isArray(homeRoots.members)) {
          throw new WorkbenchError('FORBIDDEN', '当前会话未挂载有效的 Home 多仓工作区。', 403)
        }
        const rest = rawTarget.slice('home-member://'.length).replace(/^\/+/, '')
        // Longest complete segment prefix exact match against mounted available members (supports `/` in repo keys like `product/web`)
        const candidates = homeRoots.members
          .filter(m => m && typeof m.key === 'string' && m.key.length > 0)
          .sort((a, b) => b.key.length - a.key.length)
        const matched = candidates.find(m => rest.startsWith(`${m.key}/`))
        if (!matched) {
          throw new WorkbenchError('NOT_FOUND', '未在当前 Home 地图中找到对应的成员工程标识。', 404)
        }
        if (matched.status !== 'available' && matched.status !== 'readonly') {
          throw new WorkbenchError('FORBIDDEN', `成员仓「${matched.key}」当前状态不可读取（可能未选定唯一工作树、已归档或已失权）。`, 403)
        }
        if (!matched.path) {
          throw new WorkbenchError('FORBIDDEN', `成员仓「${matched.key}」缺少可用本地工作树路径。`, 403)
        }
        targetRoot = matched.path
        allowedDirs = matched.allowedDirs
        relPath = normalizeControlledRelativeImagePath(rest.slice(matched.key.length + 1))
      } else {
        relPath = normalizeControlledRelativeImagePath(rawTarget)
        if (scope.projectRoot) {
          if (scope.folderScope?.mode === 'blocked' || scope.folderScope?.reason) {
            throw new WorkbenchError('FORBIDDEN', '当前工程目录权限受限，禁止读取工作区图片。', 403)
          }
          targetRoot = scope.projectRoot
          if (scope.folderScope?.mode === 'selected') {
            allowedDirs = Object.keys(scope.folderScope.directories)
          }
        } else if (isOwner(request, ctx)) {
          const homeRoots = await ctx.botRounds.homeWorkspaceImageRoots(convId)
          if (homeRoots?.root) {
            targetRoot = homeRoots.root
          }
        }
      }

      if (!targetRoot) {
        throw new WorkbenchError('FORBIDDEN', '当前会话未绑定有效项目工作区，拒绝加载相对路径图片。', 403)
      }
      if (allowedDirs.length > 0) {
        const inFolderScope = allowedDirs.some(dir => relPath === dir || relPath.startsWith(`${dir}/`))
        if (!inFolderScope) {
          throw new WorkbenchError('FORBIDDEN', '图片路径超出当前会话受限目录范围（folderScope）。', 403)
        }
      }

      const absFile = resolveSafeFileInRoot(targetRoot, relPath, ctx.dataDir)
      const st = lstatSync(absFile)
      if (st.size > BOT_MAX_INLINE_WORKSPACE_IMAGE_BYTES) {
        throw new WorkbenchError('INVALID_INPUT', '工作区图片体积超过 16 MiB 单图内联读取上限。', 413)
      }
      const buffer = readFileSync(absFile)
      const lowerRel = relPath.toLowerCase()
      if (lowerRel.endsWith('.svg')) {
        validateWorkspaceSvgBuffer(buffer, BOT_MAX_INLINE_WORKSPACE_IMAGE_BYTES)
        response.set({
          'Content-Type': 'image/svg+xml; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy': "sandbox; default-src 'none'; img-src 'none'; style-src 'unsafe-inline'",
        })
        response.send(buffer)
        return
      }
      const inspected = inspectBitmapBuffer(buffer, {
        maxBytes: BOT_MAX_INLINE_WORKSPACE_IMAGE_BYTES,
        label: `工作区图片「${relPath}」`,
      })
      response.set({
        'Content-Type': inspected.mimeType,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      })
      response.send(buffer)
    } catch (error) {
      next(error)
    }
  })

  // 6. Storage maintenance: Chat media stats & 2-tier purge with full concurrency lock (FR-06.2 / AC-11)
  app.get('/api/storage/chat-media/stats', (_request, response) => {
    const busy = ctx.botRounds.hasAnyInFlightBotActivity()
    const stats = ctx.chatMedia.stats({
      activeDraftMediaIds: ctx.bots.activeDraftMediaIds(),
      archivedConversationIds: ctx.bots.archivedConversationIds(),
      locked: busy.busy || ctx.health.snapshot().status === 'stalled',
      lockReason: ctx.health.snapshot().status === 'stalled'
        ? '工作台处于停滞态（stalled），禁止清理媒体缓存。'
        : busy.reason,
    })
    response.json(stats)
  })

  app.post('/api/storage/chat-media/purge', (request, response, next) => {
    if (!isLocalOrOwner(request, ctx)) {
      return next(new WorkbenchError('FORBIDDEN', '清理对话上传图片媒体仅限本机桌面或本机浏览器管理员。', 403))
    }
    if (ctx.health.snapshot().status === 'stalled') {
      return next(new WorkbenchError('SERVICE_STALLED', '工作台处于停滞态（stalled），禁止清理媒体缓存。', 503))
    }
    const busy = ctx.botRounds.hasAnyInFlightBotActivity()
    if (busy.busy) {
      return next(new WorkbenchError('CHAT_MEDIA_LOCKED', busy.reason ?? '存在在途 Bot 轮次或上传请求，暂不可清理。', 409))
    }
    const parsed = chatMediaPurgeRequestSchema.safeParse(request.body)
    if (!parsed.success) {
      return next(new WorkbenchError('INVALID_INPUT', '清理模式参数无效（仅支持 orphans / archived_history / all_history）。', 400))
    }
    if ((parsed.data.mode === 'archived_history' || parsed.data.mode === 'all_history') && parsed.data.confirm !== true) {
      return next(new WorkbenchError('INVALID_INPUT', '清理历史聊天上传图片原图必须显式二次确认（confirm: true）。', 400))
    }
    const result = ctx.chatMedia.purge(parsed.data.mode, {
      activeDraftMediaIds: ctx.bots.activeDraftMediaIds(),
      archivedConversationIds: ctx.bots.archivedConversationIds(),
    })
    response.json(result)
  })
}
