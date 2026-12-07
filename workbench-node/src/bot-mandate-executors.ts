import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { dshSessionAvailable, runDshAcpPrompt, startEditServer } from './dsh-acp.js'
import { findLatestPiSessionFile, runPiRpcPrompt } from './pi-runtime.js'
import { WorkbenchError } from './protocol.js'
import { newId } from './store.js'
import {
  pathCoveredBy,
  type AutoReviewExecutionContext,
  type SubTurnExecutionContext,
  type SubTurnExecutionResult,
} from './bot-mandate-types.js'

  export async function executeDefaultMandateSubTurn(dataDir: string, ctx: SubTurnExecutionContext): Promise<SubTurnExecutionResult> {
    const privateCwd = join(dataDir, 'tmp', 'mandate-cwd', `${ctx.mandate.id}-r${ctx.roundNo}`)
    rmSync(privateCwd, { recursive: true, force: true })
    mkdirSync(privateCwd, { recursive: true, mode: 0o700 })
    try {
      if (ctx.mandate.implement.runtimeHost === 'pi') {
        const existingSessionFile =
          ctx.sessionId !== null ? findLatestPiSessionFile(ctx.sessionsDir) : null
        const res = await runPiRpcPrompt({
          dataDir: dataDir,
          runId: newId(),
          privateCwd,
          sessionsDir: ctx.sessionsDir,
          sessionFile: existingSessionFile,
          prompt: ctx.prompt,
          model: ctx.mandate.implement.model,
          thinkingLevel: ctx.mandate.implement.thinkingLevel,
          readOnly: false,
          editServer: ctx.editServer,
          signal: ctx.signal,
          onProcessSpawned: ctx.onProcessSpawned,
          onProcessExited: ctx.onProcessExited,
        })
        return {
          sessionId: res.sessionId,
          text: res.text,
          stopReason: res.stopReason,
          tokensUsed: res.tokensUsed ?? null,
        }
      }
      const canResume =
        ctx.sessionId !== null && dshSessionAvailable(ctx.sessionsDir, ctx.sessionId)
      const res = await runDshAcpPrompt({
        dataDir: dataDir,
        runId: newId(),
        privateCwd,
        sessionsDir: ctx.sessionsDir,
        prompt: ctx.prompt,
        sessionId: canResume ? ctx.sessionId : null,
        model: ctx.mandate.implement.model,
        thinkingLevel: ctx.mandate.implement.thinkingLevel,
        readOnly: false,
        delivery: true,
        editServer: ctx.editServer,
        signal: ctx.signal,
        onProcessSpawned: ctx.onProcessSpawned,
        onProcessExited: ctx.onProcessExited,
      })
      return {
        sessionId: res.sessionId,
        text: res.text,
        stopReason: res.stopReason,
        tokensUsed: res.tokensUsed ?? null,
      }
    } finally {
      rmSync(privateCwd, { recursive: true, force: true })
    }
  }

  export async function executeDefaultMandateAutoReview(dataDir: string, ctx: AutoReviewExecutionContext): Promise<{ report: string }> {
    const cfg = ctx.mandate.autoReview
    const editServer = await startEditServer({
      root: ctx.reviewRoot,
      readOnly: true,
      canReadPath: rel => pathCoveredBy(rel, cfg.paths ?? []),
      onFileWritten: () => {
        throw new WorkbenchError('FORBIDDEN', '只读核对模式禁止写入文件。', 403)
      },
    })
    const privateCwd = join(dataDir, 'tmp', 'mandate-review-cwd', ctx.mandate.id)
    rmSync(privateCwd, { recursive: true, force: true })
    mkdirSync(privateCwd, { recursive: true, mode: 0o700 })
    try {
      editServer.arm()
      const toolHint = cfg.runtimeHost === 'pi'
        ? '- 你处于严格只读模式，仅允许使用 `list_files` / `read` 读取目标核对仓允许范围内的文件，禁止修改任何文件。'
        : '- 你处于严格只读模式，仅允许使用 `mcp__yss__list_files` / `mcp__yss__read` 读取目标核对仓允许范围内的文件，禁止修改任何文件。'
      const prompt = [
        `# 预批准只读跨仓核对（Mandate v${ctx.mandate.revisionNo}）`,
        `- 冻结版本：${ctx.frozen.version.id}（digest=${ctx.frozen.version.digest.slice(0, 12)}）`,
        cfg.question ? `- 核对问题：${cfg.question}` : '',
        toolHint,
        '',
        '## 已冻结实现差异',
        '```diff',
        (ctx.frozen.diffText ?? '').slice(0, 48 * 1024),
        '```',
      ].filter(Boolean).join('\n')
      if (cfg.runtimeHost === 'pi') {
        const res = await runPiRpcPrompt({
          dataDir: dataDir,
          runId: newId(),
          privateCwd,
          prompt,
          model: cfg.model ?? null,
          thinkingLevel: cfg.thinkingLevel ?? null,
          readOnly: true,
          editServer,
          signal: ctx.signal,
        })
        return { report: res.text }
      }
      const res = await runDshAcpPrompt({
        dataDir: dataDir,
        runId: newId(),
        privateCwd,
        prompt,
        model: cfg.model ?? null,
        thinkingLevel: cfg.thinkingLevel ?? null,
        readOnly: true,
        delivery: true,
        editServer,
        signal: ctx.signal,
      })
      return { report: res.text }
    } finally {
      editServer.disarm()
      await editServer.close()
      rmSync(privateCwd, { recursive: true, force: true })
    }
  }

