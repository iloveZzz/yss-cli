import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, resolve, sep } from 'node:path'
import {
  evaluateUploadBatchPolicy,
  isPathInsideSensitiveHomeDir,
  type UploadCandidateMetadata,
} from '../../domain/gui-control-policy.js'
import type { CuaToolCallResult } from '../../infrastructure/cua-client.js'
import {
  inspectSpreadsheetFile,
  writeSpreadsheetFixture,
} from '../../../capability-tools/index.js'
import type { FileToctouSnapshot, GuiRoundContext } from './gui-types.js'

function sha256File(path: string): string {
  const hash = createHash('sha256')
  hash.update(readFileSync(path))
  return hash.digest('hex')
}

export function captureToctouSnapshot(requestedPath: string, resolvedPath: string): FileToctouSnapshot | null {
  try {
    const lst = lstatSync(requestedPath)
    if (lst.isSymbolicLink() || !lst.isFile()) return null
    const rst = lstatSync(resolvedPath)
    if (rst.isSymbolicLink() || !rst.isFile()) return null
    return {
      requestedPath,
      resolvedPath,
      dev: rst.dev,
      ino: rst.ino,
      size: rst.size,
      mtimeMs: rst.mtimeMs,
      sha256: sha256File(resolvedPath),
    }
  } catch {
    return null
  }
}

export function verifyToctouSnapshot(snap: FileToctouSnapshot): { ok: true } | { ok: false; reason: string } {
  try {
    const lst = lstatSync(snap.requestedPath)
    if (lst.isSymbolicLink() || !lst.isFile()) {
      return { ok: false, reason: `文件 ${basename(snap.requestedPath)} 已被替换为符号链接或非常规文件（TOCTOU 拦截）。` }
    }
    const real = realpathSync(snap.requestedPath)
    if (real !== snap.resolvedPath) {
      return { ok: false, reason: `文件 ${basename(snap.requestedPath)} 真实路径已发生变化（TOCTOU 拦截）。` }
    }
    const rst = lstatSync(real)
    if (
      rst.isSymbolicLink() ||
      !rst.isFile() ||
      rst.dev !== snap.dev ||
      rst.ino !== snap.ino ||
      rst.size !== snap.size ||
      rst.mtimeMs !== snap.mtimeMs
    ) {
      return { ok: false, reason: `文件 ${basename(snap.requestedPath)} 元数据在审批等待期间已变化（TOCTOU 拦截）。` }
    }
    const currentHash = sha256File(real)
    if (currentHash !== snap.sha256) {
      return { ok: false, reason: `文件 ${basename(snap.requestedPath)} 内容摘要在审批等待期间已变化（TOCTOU 拦截）。` }
    }
    return { ok: true }
  } catch {
    return { ok: false, reason: `文件 ${basename(snap.requestedPath)} 已不存在或不可读（TOCTOU 拦截）。` }
  }
}

export function realpathOrResolve(p: string): string {
  const abs = resolve(p)
  try {
    if (existsSync(abs)) return realpathSync(abs)
  } catch {
    // fallback to lexical resolve
  }
  return abs
}

export function isPathInsideDir(targetPath: string, rootDir: string): boolean {
  const normTarget = realpathOrResolve(targetPath)
  const normRoot = realpathOrResolve(rootDir)
  return normTarget === normRoot || normTarget.startsWith(`${normRoot}${sep}`)
}

export function resolveSafeSpreadsheetReadPath(
  ctx: GuiRoundContext,
  rawPath: string,
): { ok: true; resolvedPath: string } | { ok: false; reason: string } {
  const trimmed = String(rawPath ?? '').trim()
  if (!trimmed || !existsSync(trimmed)) {
    return { ok: false, reason: `表格文件不存在：${trimmed || '(空路径)'}` }
  }
  const lst = lstatSync(trimmed)
  if (lst.isSymbolicLink() || !lst.isFile()) {
    return { ok: false, reason: `禁止读取符号链接或非常规文件：${basename(trimmed)}` }
  }
  let resolvedPath = resolve(trimmed)
  try {
    resolvedPath = realpathSync(trimmed)
  } catch {
    // keep resolved
  }
  if (isPathInsideSensitiveHomeDir(resolvedPath, homedir())) {
    return { ok: false, reason: `禁止读取宿主机敏感目录下的文件：${basename(resolvedPath)}` }
  }
  const inDownloads = isPathInsideDir(resolvedPath, ctx.downloadsDir)
  const inStaging = ctx.roundStagingFiles.has(resolvedPath) && isPathInsideDir(resolvedPath, ctx.roundStagingDir)
  const inWorkspace = ctx.params.effectiveWorkspaceRoots.some(root => isPathInsideDir(resolvedPath, root))
  if (!inDownloads && !inStaging && !inWorkspace) {
    return {
      ok: false,
      reason: `仅允许读取本轮下载目录、本轮暂存目录或有效工作区内的表格文件，已拒绝越界路径：${basename(resolvedPath)}`,
    }
  }
  return { ok: true, resolvedPath }
}

export function inspectUploadFiles(
  ctx: GuiRoundContext,
  rawPaths: readonly string[],
): {
  candidates: UploadCandidateMetadata[]
  snapshots: FileToctouSnapshot[]
} {
  const home = homedir()
  const candidates: UploadCandidateMetadata[] = []
  const snapshots: FileToctouSnapshot[] = []
  for (const reqPath of rawPaths) {
    const trimmed = String(reqPath ?? '').trim()
    const fileName = basename(trimmed) || trimmed
    if (!trimmed || !existsSync(trimmed)) {
      candidates.push({
        requestedPath: trimmed,
        resolvedPath: trimmed,
        fileName,
        bytes: 0,
        exists: false,
        isSymlink: false,
        isDirectory: false,
        isRegularFile: false,
        inEffectiveWorkspace: false,
        inRoundStagingDir: false,
        insideDataDir: false,
        insideSensitiveHomeDir: false,
      })
      continue
    }
    const lst = lstatSync(trimmed)
    const isSymlink = lst.isSymbolicLink()
    let resolvedPath = resolve(trimmed)
    if (!isSymlink) {
      try {
        resolvedPath = realpathSync(trimmed)
      } catch {
        // keep resolved
      }
    }
    const inEffectiveWorkspace = ctx.params.effectiveWorkspaceRoots.some(root =>
      isPathInsideDir(resolvedPath, root),
    )
    const inRoundStagingDir =
      !isSymlink && ctx.roundStagingFiles.has(resolvedPath) && isPathInsideDir(resolvedPath, ctx.roundStagingDir)
    const insideDataDir = isPathInsideDir(resolvedPath, ctx.dataDir)
    const insideSensitiveHomeDir = isPathInsideSensitiveHomeDir(resolvedPath, home)
    candidates.push({
      requestedPath: trimmed,
      resolvedPath,
      fileName: basename(resolvedPath) || fileName,
      bytes: lst.isFile() ? lst.size : 0,
      exists: true,
      isSymlink,
      isDirectory: lst.isDirectory(),
      isRegularFile: lst.isFile() && !isSymlink,
      inEffectiveWorkspace,
      inRoundStagingDir,
      insideDataDir,
      insideSensitiveHomeDir,
    })
    if (!isSymlink && lst.isFile()) {
      const snap = captureToctouSnapshot(trimmed, resolvedPath)
      if (snap) snapshots.push(snap)
    }
  }
  return { candidates, snapshots }
}

export function handleSpreadsheetInspect(
  ctx: GuiRoundContext,
  toolName: string,
  args: Record<string, unknown>,
): CuaToolCallResult {
  if (ctx.effectivePolicy.level === 'G1') {
    ctx.emitPolicyDenied(toolName, 'LEVEL_INSUFFICIENT', 'G1 档位未开启受控表格工具。', args)
    return {
      ok: false,
      isError: true,
      content: [{ type: 'text', text: '策略拒访：G1 档位未开启受控表格工具。' }],
      rawText: '策略拒访：G1 档位未开启受控表格工具。',
      errorCode: 'LEVEL_INSUFFICIENT',
    }
  }
  const rawPath = typeof args.path === 'string' ? args.path : ''
  const safe = resolveSafeSpreadsheetReadPath(ctx, rawPath)
  if (!safe.ok) {
    ctx.emitPolicyDenied(toolName, 'UPLOAD_PROTECTED_OR_INVALID_FILE', safe.reason, args)
    return {
      ok: false,
      isError: true,
      content: [{ type: 'text', text: `策略拒访：${safe.reason}` }],
      rawText: safe.reason,
      errorCode: 'UPLOAD_PROTECTED_OR_INVALID_FILE',
    }
  }
  try {
    const inspected = inspectSpreadsheetFile(safe.resolvedPath, {
      sheetName: typeof args.sheet_name === 'string' && args.sheet_name.trim() ? args.sheet_name.trim() : undefined,
      maxRows: typeof args.max_rows === 'number' && Number.isFinite(args.max_rows) ? args.max_rows : undefined,
    })
    return {
      ok: true,
      content: [{ type: 'text', text: inspected.summaryText }],
      rawText: inspected.summaryText,
      structured: {
        filePath: inspected.filePath,
        format: inspected.format,
        sheets: inspected.sheets,
        activeSheet: inspected.activeSheet,
        totalNonEmptyRows: inspected.totalNonEmptyRows,
      },
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return {
      ok: false,
      isError: true,
      content: [{ type: 'text', text: `读取表格失败：${msg}` }],
      rawText: msg,
      errorCode: 'SPREADSHEET_READ_FAILED',
    }
  }
}

export function handleSpreadsheetWrite(
  ctx: GuiRoundContext,
  toolName: string,
  args: Record<string, unknown>,
): CuaToolCallResult {
  if (ctx.effectivePolicy.level === 'G1') {
    ctx.emitPolicyDenied(toolName, 'LEVEL_INSUFFICIENT', 'G1 档位未开启受控表格写入工具。', args)
    return {
      ok: false,
      isError: true,
      content: [{ type: 'text', text: '策略拒访：G1 档位未开启受控表格写入工具。' }],
      rawText: '策略拒访：G1 档位未开启受控表格写入工具。',
      errorCode: 'LEVEL_INSUFFICIENT',
    }
  }
  let resolvedTemplatePath: string | undefined
  if (typeof args.template_path === 'string' && args.template_path.trim()) {
    const safe = resolveSafeSpreadsheetReadPath(ctx, args.template_path)
    if (!safe.ok) {
      ctx.emitPolicyDenied(toolName, 'UPLOAD_PROTECTED_OR_INVALID_FILE', safe.reason, args)
      return {
        ok: false,
        isError: true,
        content: [{ type: 'text', text: `策略拒访：${safe.reason}` }],
        rawText: safe.reason,
        errorCode: 'UPLOAD_PROTECTED_OR_INVALID_FILE',
      }
    }
    resolvedTemplatePath = safe.resolvedPath
  }
  try {
    const result = writeSpreadsheetFixture({
      outputDir: ctx.roundStagingDir,
      outputName: typeof args.output_name === 'string' ? args.output_name : 'fixture.xlsx',
      templatePath: resolvedTemplatePath,
      sheetName: typeof args.sheet_name === 'string' && args.sheet_name.trim() ? args.sheet_name.trim() : undefined,
      headers: Array.isArray(args.headers) ? args.headers.map(h => String(h ?? '')) : undefined,
      rowsCsv: typeof args.rows_csv === 'string' ? args.rows_csv : undefined,
      startRow: typeof args.start_row === 'number' && Number.isFinite(args.start_row) ? Math.round(args.start_row) : undefined,
      mode: args.mode === 'replace_rows' ? 'replace_rows' : 'append',
    })
    let realOut = resolve(result.outputPath)
    try {
      realOut = realpathSync(result.outputPath)
    } catch {
      // keep resolved
    }
    ctx.roundStagingFiles.add(realOut)
    const text = [
      `已生成受控暂存表格（${result.format}，${result.bytes} bytes，工作表 "${result.activeSheet}"，写入 ${result.writtenRows} 行：Row ${result.firstWrittenRow}–${result.lastWrittenRow}）。`,
      `文件路径：${realOut}`,
      `下一步可直接调用 cua_browser_set_input_files({ ref: "<file-input-ref>", files: [${JSON.stringify(realOut)}] }) 执行上传（轮次结束后暂存文件自动清理，不污染工程工作区）。`,
    ].join('\n')
    return {
      ok: true,
      content: [{ type: 'text', text }],
      rawText: text,
      structured: {
        outputPath: realOut,
        format: result.format,
        activeSheet: result.activeSheet,
        writtenRows: result.writtenRows,
        firstWrittenRow: result.firstWrittenRow,
        lastWrittenRow: result.lastWrittenRow,
        bytes: result.bytes,
      },
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return {
      ok: false,
      isError: true,
      content: [{ type: 'text', text: `生成表格失败：${msg}` }],
      rawText: msg,
      errorCode: 'SPREADSHEET_WRITE_FAILED',
    }
  }
}

export async function runUploadApprovalGate(
  ctx: GuiRoundContext,
  toolName: string,
  args: Record<string, unknown>,
): Promise<CuaToolCallResult | null> {
  const rawFiles = Array.isArray(args.files) ? args.files.map(f => String(f)) : []
  const { candidates, snapshots } = inspectUploadFiles(ctx, rawFiles)
  const uploadDecision = evaluateUploadBatchPolicy(candidates, ctx.currentBrowserUrl, {
    hasBoundValidProject: ctx.params.hasBoundValidProject,
  })
  if (uploadDecision.decision === 'hard_deny') {
    ctx.emitPolicyDenied(toolName, uploadDecision.redlineCode, uploadDecision.reason, args)
    return {
      ok: false,
      isError: true,
      content: [{ type: 'text', text: `策略拒访 [${uploadDecision.redlineCode}]：${uploadDecision.reason}` }],
      rawText: `策略拒访 [${uploadDecision.redlineCode}]：${uploadDecision.reason}`,
      errorCode: uploadDecision.redlineCode,
    }
  }
  if (uploadDecision.decision !== 'require_approval') {
    return null
  }

  ctx.activeRecord.waitingApproval = true
  ctx.leases.setNativeLeaseWaitingApproval(ctx.params.jobId, true)
  const embeddedConvId = ctx.params.conversationId ?? ctx.params.jobId
  if (ctx.useEmbeddedBrowser && ctx.embeddedBridge?.isAvailable()) {
    await ctx.embeddedBridge
      .callRpc('set_control_state', { conversationId: embeddedConvId, jobId: ctx.params.jobId, tabId: ctx.activeBrowserTabId, state: 'bot_driving', waitingInput: true })
      .catch(() => undefined)
  }
  ctx.params.traceHooks?.onApprovalState?.({
    kind: 'cross_boundary_upload',
    state: 'waiting',
    label: '等待确认跨边界文件上传',
    detail: uploadDecision.reason,
  })
  const approval = await ctx.params.requestApproval({
    kind: 'cross_boundary_upload',
    toolName,
    reason: uploadDecision.reason,
    summary: `准备上传 ${candidates.length} 个本地文件至 ${ctx.currentBrowserUrl ?? '隔离浏览器页面'}`,
    assistantName: ctx.params.assistantName,
    targetUrl: ctx.currentBrowserUrl,
    files: candidates.map(c => ({
      path: c.resolvedPath,
      fileName: c.fileName,
      bytes: c.bytes,
    })),
  })
  ctx.activeRecord.waitingApproval = false
  ctx.leases.setNativeLeaseWaitingApproval(ctx.params.jobId, false)
  if (ctx.useEmbeddedBrowser && ctx.embeddedBridge?.isAvailable()) {
    await ctx.embeddedBridge
      .callRpc('set_control_state', { conversationId: embeddedConvId, jobId: ctx.params.jobId, tabId: ctx.activeBrowserTabId, state: 'bot_driving', waitingInput: false })
      .catch(() => undefined)
  }

  if (approval.decision === 'denied') {
    ctx.params.traceHooks?.onApprovalState?.({
      kind: 'cross_boundary_upload',
      state: 'denied',
      label: '已拒绝上传',
      detail: approval.reason ?? '用户拒绝了本次跨边界文件上传。',
    })
    return {
      ok: false,
      isError: false,
      content: [{ type: 'text', text: '已拒绝上传：操作者拒绝了本次跨边界本地文件上传，请勿静默重试。' }],
      rawText: '已拒绝上传',
      errorCode: 'USER_DENIED_UPLOAD',
    }
  }
  if (approval.decision === 'invalidated') {
    ctx.params.traceHooks?.onApprovalState?.({
      kind: 'cross_boundary_upload',
      state: 'invalidated',
      label: '已失效',
      detail: approval.reason ?? '审批已失效，保持零上传。',
    })
    return {
      ok: false,
      isError: true,
      content: [{ type: 'text', text: `原批准已失效（零上传）：${approval.reason ?? '上下文条件已变化'}` }],
      rawText: `原批准已失效：${approval.reason ?? '上下文条件已变化'}`,
      errorCode: 'APPROVAL_INVALIDATED',
    }
  }

  // Pre-execution re-verify (TOCTOU + round/archive/Category B + daemon generation + TTL)
  const recheck = ctx.params.reverifyBeforeExecute()
  if (
    ctx.revoked ||
    !recheck.ok ||
    ctx.sessionExpired ||
    (!ctx.skipCuaDriver && ctx.client.getActiveGeneration(ctx.activeMode) !== ctx.boundGeneration)
  ) {
    const invalidReason = !recheck.ok
      ? recheck.reason
      : ctx.sessionExpired
        ? '驱动会话空闲超时已回收'
        : '守护进程代次变更或轮次已停止'
    ctx.params.traceHooks?.onApprovalState?.({
      kind: 'cross_boundary_upload',
      state: 'invalidated',
      label: '已失效',
      detail: invalidReason,
    })
    return {
      ok: false,
      isError: true,
      content: [{ type: 'text', text: `原批准已失效（零上传）：${invalidReason}` }],
      rawText: `原批准已失效：${invalidReason}`,
      errorCode: 'APPROVAL_INVALIDATED',
    }
  }
  for (const snap of snapshots) {
    const toctou = verifyToctouSnapshot(snap)
    if (!toctou.ok) {
      ctx.params.traceHooks?.onApprovalState?.({
        kind: 'cross_boundary_upload',
        state: 'invalidated',
        label: '已失效',
        detail: toctou.reason,
      })
      return {
        ok: false,
        isError: true,
        content: [{ type: 'text', text: `原批准已失效（零上传）：${toctou.reason}` }],
        rawText: `原批准已失效：${toctou.reason}`,
        errorCode: 'APPROVAL_INVALIDATED_TOCTOU',
      }
    }
  }
  ctx.params.traceHooks?.onApprovalState?.({
    kind: 'cross_boundary_upload',
    state: 'approved',
    label: '已批准上传',
    detail: `已通过 TOCTOU 复核，执行单次上传 ${candidates.length} 个文件。`,
  })
  return null
}
