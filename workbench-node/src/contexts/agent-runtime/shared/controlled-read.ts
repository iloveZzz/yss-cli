import { lstatSync } from 'node:fs'
import { z } from 'zod'
import { readLocal, normalizeRelativePath } from '../../../kernel/paths.js'
import { sha256, WorkbenchError } from '../../../protocol.js'
import { filePage, mergePage, textCost, type PageLedger } from './context-page.js'
import { mcpToolResult, type deliveryFor } from './context-delivery.js'
import { homePathHint, locationId, searchWorkspaceFiles, resolveWorkspaceTarget, MAX_EDIT_FILE_BYTES, type FileLocation } from './workspace-files.js'
import type { EditServerOptions } from './edit-server-options.js'

export function createFileReader(options: EditServerOptions, realRoot: string, allowRead: (path: string) => boolean, token: string) {
  const paged: PageLedger = options.pageLedger ?? new Map()
  // A Home member may create a fresh bridge for every operation. Only its explicitly scoped
  // ledger survives that boundary. An unrelated checkout cannot inherit a previous read.
  const scope = sha256(JSON.stringify([realRoot, options.pageScope ?? token]))
  function progressOf(path: string) {
    const progress = paged.get(path)
    return progress?.scope === scope ? progress : undefined
  }
  const locations = new Map<string, FileLocation>()
  const searchFileTools = options.allowFileTools !== false && options.allowSearchFiles !== false && !!options.onContextExcerpt && !options.homeFile
  const versions = new Map<string, string>()
  const writtenPreviews = new Map<string, string>()

  async function search(args: Record<string, unknown>, delivery: ReturnType<typeof deliveryFor>, questionSignal?: AbortSignal) {
    const name = 'search_files'
    if (!searchFileTools) return mcpToolResult('当前未启用工程搜索。', true, 'tool_unavailable')
    const parsed = z.object({ query: z.string().min(1).max(256), dir: z.string().max(4096).optional() }).strict().safeParse(args)
    if (!parsed.success) return mcpToolResult('请传入 query 和可选的相对目录。', true, 'invalid_input')
    const hits = new Map<string, string>()
    const refs = new Map<string, FileLocation>()
    try {
      const text = await searchWorkspaceFiles(realRoot, parsed.data.dir, parsed.data.query, allowRead,
        options.mayDescend ?? (() => true), questionSignal ?? new AbortController().signal, hits, delivery.reserve, refs)
      await options.verifyToolAccess?.(name)
      if ([...hits.keys()].some(path => !allowRead(path))) {
        delivery.cancel()
        return mcpToolResult('可读范围已变化，未返回搜索结果。', true, 'unsafe_path')
      }
      delivery.onDelivery(() => {
        versions.clear()
        for (const [path, digest] of hits) versions.set(path, digest)
        for (const [ref, hit] of refs) locations.set(ref, hit)
      })
      return mcpToolResult(text)
    } catch (error) {
      if (error instanceof WorkbenchError && error.code === 'BUDGET_EXHAUSTED') return delivery.defer()
      if (error instanceof WorkbenchError) {
        if (error.code === 'UNSAFE_PATH')
          await options.onBoundaryViolation?.({ kind: 'read', path: String(args.dir ?? ''), reason: error.message })
        return mcpToolResult(error.message, true, error.code.toLowerCase())
      }
      throw error
    }
  }

  async function read(args: Record<string, unknown>, delivery: ReturnType<typeof deliveryFor>) {
    let location: FileLocation | undefined
    if (args.locationRef !== undefined) {
      if (!searchFileTools || typeof args.locationRef !== 'string' || args.offset !== undefined || args.digest !== undefined)
        return mcpToolResult('locationRef 只用于当前工程定位，不与 offset、digest 同用。', true, 'invalid_input')
      location = locations.get(args.locationRef)
      if (!location) return mcpToolResult('定位已失效，请在当前范围内重新查找。', true, 'invalid_input')
    }
    let relPath: string
    try {
      relPath = normalizeRelativePath(args.path === undefined ? location?.path : args.path)
      if (location && location.path !== relPath)
        return mcpToolResult('目标与定位不符，请重新查找。', true, 'invalid_input')
    } catch (error) {
      if (error instanceof WorkbenchError && error.code === 'UNSAFE_PATH') {
        await options.onBoundaryViolation?.({ kind: 'read', path: String(args.path ?? ''), reason: error.message })
        return mcpToolResult(error.message, true, 'unsafe_path')
      }
      throw error
    }

    if (!allowRead(relPath)) {
      const reason = `路径不在本轮允许读取范围内：${relPath}`
      await options.onBoundaryViolation?.({ kind: 'read', path: relPath, reason })
      return mcpToolResult(reason, true, 'path_outside_scope')
    }
    let absPath: string
    try {
      absPath = resolveWorkspaceTarget(realRoot, relPath).absPath
    } catch (error) {
      if (error instanceof WorkbenchError && error.code === 'UNSAFE_PATH') {
        if (options.homeFile) homePathHint(realRoot, relPath, allowRead, options.homeFile, 'read')
        await options.onBoundaryViolation?.({ kind: 'read', path: relPath, reason: error.message })
        return mcpToolResult(error.message, true, 'unsafe_path')
      }
      throw error
    }
    const st = lstatSync(absPath, { throwIfNoEntry: !options.homeFile })
    if (!st && options.homeFile) homePathHint(realRoot, relPath, allowRead, options.homeFile, 'read')
    if (!st?.isFile()) return mcpToolResult(`路径不是可读取文件：${relPath}`, true, 'invalid_input')
    if (st.size > MAX_EDIT_FILE_BYTES) return mcpToolResult(`文件过大（超过 512 KiB）：${relPath}`, true)
    const bytes = readLocal(absPath, MAX_EDIT_FILE_BYTES)
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    const digest = sha256(bytes)
    const previous = progressOf(relPath)
    if (previous && previous.digest !== digest) {
      paged.delete(relPath)
      writtenPreviews.delete(relPath)
      delivery.emit({ tool: 'read', kind: 'changed', path: relPath, digest, previousDigest: previous.digest,
        total: text.length, start: 0, end: 0 })
    }
    const input = location ? { ...args, offset: location.offset, digest: location.digest } : args
    const ref = searchFileTools ? locationId() : undefined
    const requested = typeof args.maxChars === 'number' && Number.isSafeInteger(args.maxChars) && args.maxChars > 0
      ? Math.min(text.length, args.maxChars) : text.length
    const page = options.onContextExcerpt ? filePage(text, relPath, digest, input,
      delivery.reserve(requested + textCost(JSON.stringify(relPath)) + 320), {
        previous, ref, jump: !!location, lineLimit: options.homeFile?.lineLimit,
        project: options.homeFile?.project, isVisible: options.isReadVisible, repeatLimit: options.repeatReadLimit?.(),
      }) : { text }
    const event = page.event
    if (page.error) {
      if (page.error === 'budget_exhausted') return delivery.defer(event)
      delivery.cancel()
      if (event && event.previousDigest !== previous?.digest) delivery.emit(event)
      return mcpToolResult(page.text, true, page.error)
    }
    if (event?.kind !== 'location' && options.onFileRead)
      delivery.beforeDelivery(() => options.onFileRead!({ path: relPath, digest, bytes: bytes.length }))
    if (options.onContextExcerpt || options.onAskStructuredInput) {
      delivery.onDelivery(() => {
        if (!allowRead(relPath)) throw new WorkbenchError('FORBIDDEN', '可读范围已变化。', 403)
        const latest = readLocal(resolveWorkspaceTarget(realRoot, relPath).absPath, MAX_EDIT_FILE_BYTES)
        if (!bytes.equals(latest)) throw new WorkbenchError('CONCURRENT_CHANGE', '文件在交付前发生变化，请重新读取。', 409)
        const start = event?.start ?? 0
        const end = event?.end ?? text.length
        if (event?.kind === 'location') delivery.emit(event)
        else {
          const { progress, newChars, repeatedChars } = mergePage(progressOf(relPath), digest, text.length, start, end)
          if (event) delivery.emit({ ...event, newChars, repeatedChars, through: progress.through,
            complete: progress.through === progress.total })
          paged.set(relPath, { ...progress, scope })
        }
        if (ref) locations.set(ref, { path: relPath, digest, offset: start })
      })
    }
    return mcpToolResult(page.text)
  }

  return { progressOf, searchFileTools, versions, writtenPreviews, paged, search, read }
}
