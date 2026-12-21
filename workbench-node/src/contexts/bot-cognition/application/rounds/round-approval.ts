import { parseSkillApplication } from '../../../../protocol/bot-skill-interaction.js'
import { currentSkillDraft } from './apply-skill-draft.js'
import { retainPatch } from './write-preview.js'
import { encodeDshRecord } from '../../../../kernel/storage/history.js'
import { readJob } from '../../../../kernel/storage/local-activities.js'
import { isRepoFactFile } from '../../../../kernel/paths.js'
import { WorkbenchError } from '../../../../protocol.js'
import { newId } from '../../../../store.js'
import { asObject } from '../local-bot-prompt.js'
import type { ExecuteRoundParams, RoundRuntimeContext } from './round-types.js'

export function roundApproval(
  ctx: RoundRuntimeContext,
  params: ExecuteRoundParams,
  verifyWriteScope: (path?: string, committing?: boolean, pushing?:boolean) => Promise<void>,
  onDisconnect: () => void,
  onDenied: () => void,
) {
  const { jobId, assistantId, controller, waiters } = params
  const applying = parseSkillApplication(params.rawPrompt)
  let writeApproval: Promise<void> | undefined
  let approvalClaim: { release: () => void } | undefined
  const claimProject = async () => {
    if (!params.home && !params.delegation?.holdsProjectWriteLock && !approvalClaim && !params.writeClaim) {
      if (!ctx.projectWriteClaimAcquirer) throw new WorkbenchError('NOT_READY', '工程写入占用服务不可用。', 503)
      approvalClaim = await ctx.projectWriteClaimAcquirer(String(params.checkoutSnapshot!.path), 'Bot · 本轮写入')
    }
  }
  const requestWriteApproval = async (
    target: {
      path: string
      action: 'write' | 'edit' | 'commit'
      commitMessage?: string
      pushTarget?: string
      mixed?: string[]
      documentSummary?: string
      preview?: () => string | undefined
    },
    signal: AbortSignal,
  ) => {
    await verifyWriteScope(target.action === 'commit' ? undefined : target.path, target.action === 'commit', !!target.pushTarget)
    signal.throwIfAborted()
    if (params.playbookAutomatic && !applying && target.action !== 'commit') {
      params.playbookBlocked = '当前写入需要额外授权，已保留原实测。'
      throw new WorkbenchError('FORBIDDEN', params.playbookBlocked, 403)
    }
    if (waiters.size) throw new WorkbenchError('CONFLICT', '已有待确认的操作，请等待答复。', 409)
    const checkout = params.checkoutSnapshot!
    const scope = params.folderScope!
    const requestId = newId()
    const patch = target.preview?.() ?? (params.perFileApproval && !applying && target.action === 'write' &&
      !isRepoFactFile(target.path) ? target.documentSummary : undefined)
    const scoped = params.perFileApproval || target.action === 'commit' || isRepoFactFile(target.path)
    if ((scoped || applying) && !patch)
      throw new WorkbenchError('CONFLICT', '差异过大或内容不可读，未写入。请拆分材料后重新核对。', 409)
    const releasePreview = retainPatch(jobId, requestId, patch)
    const approval = {
      id: requestId,
      assistantId,
      project: checkout.name,
      branch: checkout.branch,
      head: checkout.head,
      checkoutPath: params.delegation?.treeRoot ?? checkout.path,
      path: target.path,
      action: target.action,
      ...(scoped ? { scoped: true, pushTarget:target.pushTarget, commitMessage: target.commitMessage, mixed: target.mixed } : {}),
      ...(applying ? { skillRevision: currentSkillDraft(ctx, params, applying).version } : {}),
      directories: scoped ? [target.path] : scope.mode === 'selected' ? Object.keys(scope.directories) : ['.'],
    }
    const record = (status: string, message?: string) => {
      const row = readJob(ctx.store, jobId, true)
      const now = new Date().toISOString()
      ctx.store.commitEffects({
        records: [
          {
            kind: 'job',
            id: jobId,
            payload: encodeDshRecord('job', {
              ...row,
              ...(status === 'pending' ? { status: 'waitingInput' } : {}),
              updatedAt: now,
              bot: {
                ...asObject(row.bot),
                ...(status === 'approved' ? { edit: true } : {}),
                writeApproval: {
                  ...(status === 'pending' ? {} : asObject(asObject(row.bot).writeApproval)),
                  ...approval,
                  status,
                  ...(message ? { message } : {}),
                },
              },
            }),
          },
        ],
        events: [
          {
            jobId,
            kind: status === 'pending' ? 'inputRequested' : 'botWriteApproval',
            createdAt: now,
            payload:
              status === 'pending'
                ? { requestId, request: { protocolMethod: 'bot/requestWrite', params: approval } }
                : { requestId, status, message },
          },
        ],
      })
      if (status === 'pending' && params.delegation?.delegationId) {
        ctx
          .getDelegation()
          ?.onChildRoundWaitingInput(
            params.delegation.delegationId,
            'writeApproval',
            `等待确认写入文件：${target.path}`,
            jobId,
          )
      }
      ctx.onChanged?.()
    }
    try {
      const answer = await new Promise<unknown>((resolve, reject) => {
        const cleanup = () => {
          controller.signal.removeEventListener('abort', abort)
          signal.removeEventListener('abort', disconnect)
          waiters.delete(requestId)
        }
        const abort = () => {
          cleanup()
          reject(new WorkbenchError('CANCELED', '写入确认已取消。', 409))
        }
        const disconnect = () => {
          onDisconnect()
          controller.abort()
        }
        waiters.set(requestId, {
          resolve: (value) => {
            cleanup()
            resolve(value)
          },
          reject: (cause) => {
            cleanup()
            reject(cause)
          },
        })
        controller.signal.addEventListener('abort', abort, { once: true })
        signal.addEventListener('abort', disconnect, { once: true })
        try {
          record('pending')
        } catch (cause) {
          cleanup()
          reject(cause)
        }
      })
      if (answer !== 'allow') {
        record('denied')
        if (target.action !== 'commit') onDenied()
        throw new WorkbenchError(
          'FORBIDDEN',
          target.pushTarget ? '未同意推送，保留本地提交。' : target.action === 'commit' ? '未同意提交，已保留文件。' : '用户选择继续只读。',
          403,
        )
      }
      await verifyWriteScope(target.action === 'commit' ? undefined : target.path, target.action === 'commit', !!target.pushTarget)
      await claimProject()
      await verifyWriteScope(target.action === 'commit' ? undefined : target.path, target.action === 'commit', !!target.pushTarget)
      signal.throwIfAborted()
      record('approved')
    } catch (cause) {
      if (asObject(asObject(readJob(ctx.store, jobId, true).bot).writeApproval).status !== 'denied') {
        record('invalidated', cause instanceof Error ? cause.message : '写入确认已失效。')
      }
      throw cause
    } finally {
      releasePreview()
    }
  }

  const ensureWriteApproval = async (
    target: { path: string; action: 'write' | 'edit'; documentSummary?: string; preview?: () => string | undefined },
    signal: AbortSignal,
    preapprovedFile = false,
  ) => {
    if (isRepoFactFile(target.path)) return requestWriteApproval(target, signal)
    // A scoped file grant must never populate the turn-wide approval cache.
    if (preapprovedFile && !writeApproval && !waiters.size) {
      signal.throwIfAborted()
      await verifyWriteScope(target.path)
      await claimProject()
      signal.throwIfAborted()
      await verifyWriteScope(target.path)
      return
    }
    if (params.perFileApproval) return requestWriteApproval(target, signal)
    writeApproval ??= requestWriteApproval(target, signal)
    await writeApproval
  }

  return {
    claimProject,
    requestWriteApproval,
    ensureWriteApproval,
    get claim() {
      return approvalClaim
    },
    release() {
      approvalClaim?.release()
      approvalClaim = undefined
    },
  }
}
