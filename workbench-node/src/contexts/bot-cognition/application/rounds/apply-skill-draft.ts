import { recordedJob } from '../../../../kernel/storage/history.js'
import { asObject } from '../local-bot-prompt.js'
import { WorkbenchError } from '../../../../protocol.js'
import { skillDestinations, skillInteractionSchema, type parseSkillApplication } from '../../../../protocol/bot-skill-interaction.js'
import { newId } from '../../../../store.js'
import type { EditServerHandle } from '../../../agent-runtime/index.js'
import type { ExecuteRoundParams, RoundRuntimeContext } from './round-types.js'

type Application = NonNullable<ReturnType<typeof parseSkillApplication>>

// The editor re-reads the original bytes after each approval. Re-check the
// source too, so an edit to the decisions cannot silently rebase a pending write.
export function currentSkillDraft(ctx: RoundRuntimeContext, params: ExecuteRoundParams, request: Application) {
  const cards = ctx.structuredInputs?.listForConversation(params.convId) ?? []
  const latest = cards.filter(c => c.matterId === params.matterId && c.interaction &&
    !['expired', 'cancelled'].includes(c.status)).at(-1)
  if (latest?.id !== request.cardId || latest.status !== 'answered' ||
      !latest.interaction || latest.interaction.purpose === 'clarify' || latest.interaction.conflicts?.length ||
      !skillInteractionSchema.safeParse(latest.interaction).success) {
    throw new WorkbenchError('CONFLICT', '当前事项没有这一版有效草稿，或已有新答复、未决冲突。请回到原话题核对。', 409)
  }
  if (params.isChannel) {
    const record = ctx.jobLedger.findJob(latest.jobId)
    const original = asObject(record && recordedJob(record).bot)
    const checkout = asObject(original.checkout)
    if (!params.channelTarget?.assigned || original.conversationId !== params.convId ||
        original.assistantId !== params.assistantId || checkout.projectId !== request.projectId ||
        checkout.identity !== params.checkoutSnapshot?.identity || original.consultation || original.delegation) {
      throw new WorkbenchError('CONFLICT', '请由原助手在原工程和检出中应用这版话题草稿。', 409)
    }
  }
  return { version: latest.revision, pack: latest.interaction }
}

export function resolveSkillTarget(ctx: RoundRuntimeContext, params: ExecuteRoundParams, request: Application) {
  const source = skillDestinations(request.target, '规格与验收')[0]!.path
  const target = ctx.workbench.resolveSpecBySource(params.checkoutRoot!, source)
  if (request.projectId !== params.checkoutSnapshot?.projectId || target.projectId !== request.projectId ||
      !target.projectActive || target.sourcePath !== source || (target.found && !target.specActive) ||
      (!target.found && request.scope === '原型与说明')) {
    throw new WorkbenchError('CONFLICT', '主规格或工程已变化。请核对原目录及大小写，单独应用附件须先登记主规格。', 409)
  }
  return target
}

// An explicit application request runs inside an ordinary, permission-scoped
// round. No model, shell or external tools see the draft or synthesize its bytes.
export async function applySkillDraft(ctx: RoundRuntimeContext, params: ExecuteRoundParams, request: Application, editor: EditServerHandle) {
  if (!params.checkoutRoot || !params.checkoutSnapshot || params.accessMode === 'readOnly' ||
      params.delegation || params.matterExpert || params.fromQueuedNote || params.fromExternalRequest ||
      params.home || params.userImages?.length || !editor.invoke || !editor.allowFileTools) {
    throw new WorkbenchError('FORBIDDEN', '仅能在绑定唯一工程且有权写入的原话题单独申请应用。话题草稿已保留。', 403)
  }
  const { version, pack } = currentSkillDraft(ctx, params, request)
  const files = skillDestinations(request.target, request.scope)
  if (files.some(f => !pack[f.part])) throw new WorkbenchError('INVALID_INPUT', '所选版本缺少对应材料。')
  const destination = resolveSkillTarget(ctx, params, request)
  const receipts: string[] = []
  let registration = request.scope === '原型与说明' ? '仅应用附件，主规格登记保持不变。' : '尚未登记主规格。'
  let specId: string | undefined
  editor.arm()
  try {
    for (const { path, part } of files) {
      params.controller.signal.throwIfAborted()
      const result = await editor.invoke('write', { path, content: pack[part] }, params.controller.signal)
      const message = result.content[0]?.text
      if (result.isError || !message) throw new WorkbenchError('CONFLICT', message || '未取得文件回执，请先核实。', 409)
      receipts.push(message)
      if (part === 'spec') {
        // Registration is a separate receipt. Retrying an interrupted application
        // reuses unchanged files and only retries the outstanding registration.
        try {
          const current = resolveSkillTarget(ctx, params, request)
          if (current.found && !params.diffs.has(path)) {
            specId = current.specId
          } else {
            const record = ctx.workbench.register({ root: params.checkoutRoot, source: destination.sourcePath, requestId: newId() })
            if (!record.registered || typeof record.specId !== 'string') throw new Error('未取得登记回执。')
            specId = record.specId
          }
          registration = '已核实主规格登记 ' + specId + '。'
        } catch (cause) {
          registration = '规格已保存，登记未核实。可重新申请同一版本，内容一致的文件不会重写。'
          throw new WorkbenchError('CONFLICT', registration + (cause instanceof Error ? cause.message : ''), 409)
        }
      }
    }
  } finally {
    editor.disarm()
    const text = [
      '工作台文件回执 · 第 ' + version + ' 版 · ' + request.scope + ' · ' + params.checkoutSnapshot.name,
      ...receipts.map(m => '- ' + m),
      ...files.slice(receipts.length).map(f => '- 尚未确认写入 ' + f.path),
      '',
      registration + '话题内容确认状态未变。未代填工作台问题答复。',
    ].join('\n')
    ctx.store.commitEffects({
      events: [{ jobId: params.jobId, kind: 'item/completed', createdAt: new Date().toISOString(),
        payload: { item: { id: newId(), type: 'agentMessage', phase: 'final_answer', text } } }],
    })
    ctx.onChanged?.()
  }
  return { skillDraftId: request.cardId, specId, version, paths: files.map(f => f.path) }
}
