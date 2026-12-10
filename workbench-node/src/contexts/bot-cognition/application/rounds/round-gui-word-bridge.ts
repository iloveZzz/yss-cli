import { existsSync, lstatSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { EditServerOptions } from '../../../agent-runtime/index.js'
import {
  inspectWordDocument,
  sanitizeWordOutputName,
  writeWordDocument,
} from '../../../capability-tools/index.js'
import {
  isPathInsideSensitiveHomeDir,
  type GuiApprovalDecision,
  type GuiApprovalRequestPayload,
  type GuiRoundBroker,
} from '../../../execution-sandbox/index.js'
import { encodeDshRecord } from '../../../../kernel/storage/history.js'
import { readJob } from '../../../../kernel/storage/local-activities.js'
import { WorkbenchError } from '../../../../protocol.js'
import { newId, type ModelRow } from '../../../../store.js'
import { asArray, asObject } from '../local-bot-prompt.js'
import {
  BOT_CATALOG_KIND,
  BOT_CONVERSATION_KIND,
  type ExecuteRoundParams,
  type RoundRuntimeContext,
} from './round-types.js'

export async function createRoundGuiBroker(
  ctx: RoundRuntimeContext,
  params: ExecuteRoundParams,
): Promise<GuiRoundBroker | undefined> {
  if (!params.guiPolicy || params.guiPolicy.level === 'G0' || !ctx.guiControl) {
    return undefined
  }

  const { jobId, convId, assistantId, controller, waiters } = params
  const effectiveWorkspaceRoots: string[] = []
  if (params.checkoutRoot && params.folderScope?.mode !== 'blocked') {
    if (params.folderScope?.mode === 'selected') {
      for (const dir of Object.keys(params.folderScope.directories)) {
        effectiveWorkspaceRoots.push(join(params.checkoutRoot, dir))
      }
    } else {
      effectiveWorkspaceRoots.push(params.checkoutRoot)
    }
  }
  if (params.home?.maps?.length) {
    for (const map of params.home.maps) {
      for (const member of map.members) {
        if (member.reason) continue
        for (const choice of member.choices) {
          if (
            choice.active === true &&
            choice.disposition !== 'archived' &&
            choice.disposition !== 'excluded' &&
            choice.root &&
            existsSync(choice.root)
          ) {
            effectiveWorkspaceRoots.push(choice.root)
          }
        }
      }
    }
  }

  const requestGuiApproval = async (req: GuiApprovalRequestPayload): Promise<GuiApprovalDecision> => {
    if (controller.signal.aborted || ctx.isClosing()) {
      return { decision: 'invalidated', reason: '轮次已停止或服务正在退出。' }
    }
    const requestId = newId()
    const now = new Date().toISOString()
    const approvalRecord = {
      id: requestId,
      kind: req.kind,
      toolName: req.toolName,
      reason: req.reason,
      summary: req.summary,
      assistantId,
      assistantName: req.assistantName ?? params.assistantName,
      targetAppName: req.targetAppName,
      targetAppId: req.targetAppId,
      targetWindowTitle: req.targetWindowTitle,
      targetWindowId: req.targetWindowId,
      targetUrl: req.targetUrl,
      files: req.files,
      status: 'pending',
    }
    const row = readJob(ctx.store, jobId, true)
    ctx.store.commitEffects({
      records: [
        {
          kind: 'job',
          id: jobId,
          payload: encodeDshRecord('job', {
            ...row,
            status: 'waitingInput',
            updatedAt: now,
            bot: { ...asObject(row.bot), guiApproval: approvalRecord },
          }),
        },
      ],
      events: [
        {
          jobId,
          kind: 'inputRequested',
          createdAt: now,
          payload: {
            requestId,
            request: { protocolMethod: 'bot/requestGuiApproval', params: approvalRecord },
          },
        },
        {
          jobId,
          kind: 'botGuiApproval',
          createdAt: now,
          payload: {
            requestId,
            kind: req.kind,
            status: 'waiting',
            title: req.kind === 'cross_boundary_upload' ? '等待确认跨边界文件上传' : '等待单次切前台审批',
            detail: req.summary,
          },
        },
      ],
    })
    if (params.delegation?.delegationId) {
      ctx.getDelegation()?.onChildRoundWaitingInput(
        params.delegation.delegationId,
        req.kind === 'cross_boundary_upload' ? 'guiUpload' : 'guiForeground',
        req.summary || (req.kind === 'cross_boundary_upload' ? '等待确认跨边界文件上传' : '等待单次切前台审批'),
      )
    }
    ctx.onChanged?.()

    try {
      const answer = await new Promise<unknown>((resolveWait, rejectWait) => {
        const cleanupWait = () => {
          controller.signal.removeEventListener('abort', onAbort)
          waiters.delete(requestId)
        }
        const onAbort = () => {
          cleanupWait()
          rejectWait(new WorkbenchError('CANCELED', '审批等待已取消。', 409))
        }
        waiters.set(requestId, {
          resolve: val => { cleanupWait(); resolveWait(val) },
          reject: err => { cleanupWait(); rejectWait(err) },
        })
        controller.signal.addEventListener('abort', onAbort, { once: true })
      })
      const approved = answer === 'allow'
      const settledNow = new Date().toISOString()
      const curRow = readJob(ctx.store, jobId, true)
      ctx.store.commitEffects({
        records: [
          {
            kind: 'job',
            id: jobId,
            payload: encodeDshRecord('job', {
              ...curRow,
              updatedAt: settledNow,
              bot: {
                ...asObject(curRow.bot),
                guiApproval: {
                  ...approvalRecord,
                  status: approved ? 'approved' : 'denied',
                  answer,
                },
              },
            }),
          },
        ],
        events: [
          {
            jobId,
            kind: 'botGuiApproval',
            createdAt: settledNow,
            payload: {
              requestId,
              kind: req.kind,
              status: approved ? 'approved' : 'denied',
              title: req.kind === 'cross_boundary_upload' ? '等待确认跨边界文件上传' : '等待单次切前台审批',
              detail: approved ? '已批准单次执行' : req.kind === 'cross_boundary_upload' ? '已拒绝上传' : '已拒绝（保持后台）',
            },
          },
        ],
      })
      ctx.onChanged?.()
      return approved
        ? { decision: 'approved' }
        : { decision: 'denied', reason: req.kind === 'cross_boundary_upload' ? '已拒绝上传' : '已拒绝（保持后台）' }
    } catch {
      return { decision: 'invalidated', reason: '轮次已停止、断开或服务退出，原审批已失效。' }
    }
  }

  return ctx.guiControl.createRoundBroker({
    jobId,
    conversationId: convId,
    conversationTitle: params.convTitle,
    channelId: params.channelId ?? undefined,
    assistantId,
    assistantName: params.assistantName,
    scopeId: params.boundProjectId ?? 'solo',
    policy: params.guiPolicy,
    hasBoundValidProject: Boolean(params.hasValidCheckout),
    effectiveWorkspaceRoots,
    isWorkspaceStillValid: () => {
      if (controller.signal.aborted || ctx.isClosing()) return false
      if (ctx.contextSync?.isConversationInvalidated(convId)) return false
      const liveConv = ctx.directoryRepo.find(BOT_CONVERSATION_KIND, convId)
      if (!liveConv || liveConv.archived === true) return false
      return true
    },
    reverifyBeforeExecute: () => {
      if (controller.signal.aborted || ctx.isClosing()) {
        return { ok: false, reason: '轮次已停止或工作台服务正在退出。' }
      }
      if (ctx.contextSync?.isConversationInvalidated(convId)) {
        return { ok: false, reason: '原会话已触发 Category B 敏感撤回失效。' }
      }
      const catalogLive = ctx.directoryRepo.find(BOT_CATALOG_KIND, 'main')
      const botLive = asArray(catalogLive?.assistants).find(a => a.id === assistantId && a.archived !== true)
      const convLive = ctx.directoryRepo.find(BOT_CONVERSATION_KIND, convId)
      if (!botLive || !convLive || convLive.archived === true) {
        return { ok: false, reason: '助手或会话已归档或不存在。' }
      }
      if (params.channelId) {
        const chLive = asArray(catalogLive?.channels).find(c => c.id === params.channelId && c.archived !== true)
        const members = asObject(chLive?.settings).memberIds
        if (!chLive || !Array.isArray(members) || !members.includes(assistantId)) {
          return { ok: false, reason: '频道已归档或助手已移出频道成员。' }
        }
      }
      return { ok: true }
    },
    requestApproval: requestGuiApproval,
    traceHooks: {
      onPolicyDenied: (ev) => {
        ctx.store.commitEffects({
          events: [
            {
              jobId,
              kind: 'botGuiPolicyDenied',
              payload: ev,
              createdAt: new Date().toISOString(),
            },
          ],
        })
        ctx.onChanged?.()
      },
      onEvidence: (item) => {
        ctx.store.commitEffects({
          events: [
            {
              jobId,
              kind: 'botGuiEvidence',
              payload: item as unknown as ModelRow,
              createdAt: item.createdAt,
            },
          ],
        })
        ctx.onChanged?.()
      },
    },
  })
}

export function createWordDocumentBridge(input: {
  params: ExecuteRoundParams
  privateCwd: string
  hasCheckout: boolean
  allowedDirs: string[]
  scopeBlocked: boolean
  guiBroker?: GuiRoundBroker
  ensureWriteApproval: (target: { path: string; action: 'write' | 'edit' }, signal: AbortSignal) => Promise<void>
  verifyWriteScope: () => Promise<void>
}): Pick<EditServerOptions, 'onReadWordDocument' | 'onWriteWordDocument'> {
  const { params, privateCwd, hasCheckout, allowedDirs, scopeBlocked, guiBroker, ensureWriteApproval, verifyWriteScope } = input
  const wordStagingDir = guiBroker?.stagingDir ?? join(privateCwd, 'word-staging')
  const wordStagedFiles = new Set<string>()

  const realOrResolve = (p: string): string => {
    const abs = resolve(p)
    try {
      if (existsSync(abs)) return realpathSync(abs)
    } catch {
      // fallback to lexical resolve
    }
    return abs
  }
  const isInsideDir = (targetPath: string, dirPath: string): boolean => {
    const normTarget = realOrResolve(targetPath)
    const normDir = realOrResolve(dirPath)
    return normTarget === normDir || normTarget.startsWith(`${normDir}${sep}`)
  }
  const wordWorkspaceRoots = hasCheckout && params.checkoutRoot && !scopeBlocked
    ? (allowedDirs.length > 0
        ? allowedDirs.map(dir => resolve(params.checkoutRoot!, dir))
        : [resolve(params.checkoutRoot)])
    : []

  const resolveSafeWordReadPath = (
    rawPath: string,
  ): { ok: true; resolvedPath: string } | { ok: false; reason: string } => {
    const trimmed = String(rawPath ?? '').trim()
    if (!trimmed) return { ok: false, reason: 'Word 文档路径不能为空。' }
    const candidatePath = isAbsolute(trimmed)
      ? trimmed
      : params.checkoutRoot && hasCheckout
        ? resolve(params.checkoutRoot, trimmed)
        : resolve(wordStagingDir, trimmed)
    if (!existsSync(candidatePath)) {
      return { ok: false, reason: `Word 文件不存在：${trimmed}` }
    }
    const lst = lstatSync(candidatePath)
    if (lst.isSymbolicLink() || !lst.isFile()) {
      return { ok: false, reason: `禁止读取符号链接或非常规文件：${basename(candidatePath)}` }
    }
    const real = realOrResolve(candidatePath)
    if (isPathInsideSensitiveHomeDir(real, homedir())) {
      return { ok: false, reason: `禁止读取宿主机敏感目录下的文件：${basename(real)}` }
    }
    const inDownloads = Boolean(guiBroker && isInsideDir(real, guiBroker.downloadsDir))
    const inStaging = wordStagedFiles.has(real) && isInsideDir(real, wordStagingDir)
    const inWorkspace = wordWorkspaceRoots.some(root => isInsideDir(real, root))
    if (!inDownloads && !inStaging && !inWorkspace) {
      return {
        ok: false,
        reason: `仅允许读取有效工作区、本轮下载目录或本轮暂存目录内的 Word 文档，已拒绝越界路径：${basename(real)}`,
      }
    }
    return { ok: true, resolvedPath: real }
  }

  return {
    onReadWordDocument: async (docInput) => {
      const safe = resolveSafeWordReadPath(docInput.path)
      if (!safe.ok) return { text: safe.reason, isError: true, errorCode: 'unsafe_path' }
      try {
        const inspected = inspectWordDocument(safe.resolvedPath, {
          maxChars: docInput.maxChars,
          includeHeadersFooters: docInput.includeHeadersFooters,
          includeComments: docInput.includeComments,
        })
        return { text: inspected.summaryText }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        return { text: `读取 Word 文档失败：${msg}`, isError: true, errorCode: 'word_read_failed' }
      }
    },
    onWriteWordDocument: async (docInput, signal) => {
      let resolvedTemplatePath: string | undefined
      if (docInput.templatePath) {
        const safeTpl = resolveSafeWordReadPath(docInput.templatePath)
        if (!safeTpl.ok) return { text: safeTpl.reason, isError: true, errorCode: 'unsafe_path' }
        resolvedTemplatePath = safeTpl.resolvedPath
      }
      let replacements: Record<string, string> | undefined
      if (docInput.replacementsJson) {
        try {
          const parsed = JSON.parse(docInput.replacementsJson)
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            return { text: 'replacements_json 必须是 JSON 对象（键值对字符串映射）。', isError: true, errorCode: 'invalid_input' }
          }
          replacements = {}
          for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
            if (k.length > 0) replacements[k] = String(v ?? '')
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          return { text: `replacements_json 不是合法 JSON：${msg}`, isError: true, errorCode: 'invalid_input' }
        }
      }

      const targetMode: 'staging' | 'workspace' =
        docInput.outputTarget ?? (hasCheckout && params.accessMode !== 'readOnly' && !guiBroker ? 'workspace' : 'staging')

      if (targetMode === 'workspace') {
        if (!hasCheckout || !params.checkoutRoot || scopeBlocked) {
          return { text: '当前会话未绑定有效工程工作区，无法写入工作区；请改用 output_target: "staging" 写入本轮暂存目录。', isError: true, errorCode: 'no_checkout' }
        }
        if (params.accessMode === 'readOnly') {
          return { text: '当前会话处于只读权限，禁止向工程工作区写入 Word 文档；若仅用于浏览器上传测试，请使用 output_target: "staging"。', isError: true, errorCode: 'read_only' }
        }
        const rawRel = docInput.outputPath.replace(/\\/g, '/').replace(/^\/+/, '').trim()
        const normalizedRel = rawRel.toLowerCase().endsWith('.docx') ? rawRel : `${rawRel}.docx`
        if (!normalizedRel || normalizedRel.includes('..') || normalizedRel.startsWith('.git/') || normalizedRel === '.git') {
          return { text: `工作区输出路径不安全：${docInput.outputPath}`, isError: true, errorCode: 'unsafe_path' }
        }
        if (allowedDirs.length > 0 && !allowedDirs.some(dir => normalizedRel === dir || normalizedRel.startsWith(`${dir}/`))) {
          return { text: `输出路径不在本轮允许写入的目录范围内：${normalizedRel}`, isError: true, errorCode: 'unsafe_path' }
        }
        const absOut = resolve(params.checkoutRoot, normalizedRel)
        const relCheck = relative(resolve(params.checkoutRoot), absOut)
        if (relCheck.startsWith('..') || isAbsolute(relCheck)) {
          return { text: `输出路径越界工作区：${docInput.outputPath}`, isError: true, errorCode: 'unsafe_path' }
        }
        if (existsSync(absOut) && lstatSync(absOut).isSymbolicLink()) {
          return { text: `禁止覆盖符号链接目标：${normalizedRel}`, isError: true, errorCode: 'unsafe_path' }
        }
        if (params.accessMode === 'requestEdit') {
          const effSignal = signal ?? params.controller.signal
          await ensureWriteApproval({ path: normalizedRel, action: 'write' }, effSignal)
          effSignal.throwIfAborted()
        }
        await verifyWriteScope()
        try {
          const result = writeWordDocument({
            outputPath: absOut,
            templatePath: resolvedTemplatePath,
            replacements,
            contentMarkdown: docInput.contentMarkdown,
            appendMarkdown: docInput.appendMarkdown,
            title: docInput.title,
          })
          return {
            text: `已写入工作区 Word 文档：${normalizedRel}（${result.bytes} bytes，占位符替换 ${result.replacedCount} 处，新增 ${result.appendedParagraphs} 段 / ${result.appendedTables} 表）。`,
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          return { text: `生成 Word 文档失败：${msg}`, isError: true, errorCode: 'word_write_failed' }
        }
      }

      // Staging output: isolated temporary directory, auto-cleaned on round exit, zero git pollution
      const safeFileName = sanitizeWordOutputName(docInput.outputPath)
      const stagedOut = join(wordStagingDir, safeFileName)
      try {
        const result = writeWordDocument({
          outputPath: stagedOut,
          templatePath: resolvedTemplatePath,
          replacements,
          contentMarkdown: docInput.contentMarkdown,
          appendMarkdown: docInput.appendMarkdown,
          title: docInput.title,
        })
        const realOut = realOrResolve(result.outputPath)
        wordStagedFiles.add(realOut)
        guiBroker?.registerStagedFile(realOut)
        const lines = [
          `已生成本轮受控暂存 Word 文档（docx，${result.bytes} bytes，占位符替换 ${result.replacedCount} 处，新增 ${result.appendedParagraphs} 段 / ${result.appendedTables} 表）。`,
          `文件路径：${realOut}`,
          guiBroker
            ? `下一步可直接调用 cua_browser_set_input_files({ ref: "<file-input-ref>", files: [${JSON.stringify(realOut)}] }) 执行上传（轮次结束后暂存文件自动清理，不污染工程工作区）。`
            : '该文件位于本轮隔离暂存目录，轮次结束后自动清理；如需保存到工程目录，请指定 output_target: "workspace" 与相对路径。',
        ]
        return { text: lines.join('\n') }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        return { text: `生成 Word 文档失败：${msg}`, isError: true, errorCode: 'word_write_failed' }
      }
    },
  }
}
