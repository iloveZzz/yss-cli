import { z } from 'zod'
import { WorkbenchError } from '../../../../protocol.js'
import { DELEGATION_RECEIPT_DECISIONS } from '../../../../protocol/contracts/bot-delegation.js'
import { getDefaultAgentRuntimeRegistry, startEditServer } from '../../../agent-runtime/index.js'
import type { ExecuteRoundParams, RoundRuntimeContext } from './round-types.js'

const tool = 'report_channel_matter'
const decision = z.strictObject({
  action: z.literal('receipt'), delegationId: z.string().min(1),
  decision: z.enum(DELEGATION_RECEIPT_DECISIONS), reason: z.string().trim().min(1).max(1200),
})

/** Avoid constructing the normal bridge at all. Even its read tools can resolve private history. */
export async function transferBridge(
  ctx: RoundRuntimeContext, params: ExecuteRoundParams, privateCwd: string,
) {
  const { jobId, assistantId, receiptTransfer, host } = params
  const delegation = ctx.getDelegation()
  if (!delegation || !receiptTransfer || receiptTransfer.recipientId !== assistantId || !params.receivingSummary ||
      !params.matterManualSummary || !params.matterId || !params.channelMaterials || params.delegation ||
      params.checkoutRoot || params.boundProjectId || params.home || params.workingDir || params.accessMode !== 'readOnly' ||
      params.extensionPolicy !== 'none' || params.nativeResumed || params.priorDshSessionId || params.priorPiSessionFile ||
      params.selectedSkills.length || params.enabledSkills.length || params.userImages?.length || params.prompt !== params.rawPrompt) {
    throw new WorkbenchError('FORBIDDEN', '回执转交仅限本次已确认的材料。', 403)
  }
  function verifyRecipient() {
    if (params.controller.signal.aborted || ctx.isClosing()) throw new WorkbenchError('CANCELED', '本轮已停止。', 409)
    delegation!.verifyTransfer(jobId, assistantId, receiptTransfer!.digest)
    getDefaultAgentRuntimeRegistry().get(host)?.validateTarget?.(ctx.store.directory, params.model)
  }
  verifyRecipient()
  const editServer = await startEditServer({
    root: privateCwd, host, readOnly: true, allowFileTools: false,
    onFileWritten: () => { throw new WorkbenchError('FORBIDDEN', '回执接收轮禁止写入。', 403) },
    verifyToolAccess: async () => verifyRecipient(), verifyToolResult: verifyRecipient,
    delegationTools: {
      definitions: [{ name: tool, description: '仅登记本批一项回执的决定和理由。', inputSchema: z.toJSONSchema(decision) }],
      async invoke(name, args, signal) {
        if (name !== tool || signal?.aborted) return { isError: true, text: '本轮仅能登记回执。' }
        verifyRecipient()
        const input = decision.safeParse(args)
        if (!input.success) return { isError: true, text: '请提供本批分工编号、处理决定和理由。' }
        const { delegationId, decision: value, reason } = input.data
        delegation.processReceipt(jobId, delegationId, value, reason)
        return { text: '本项回执决定已登记。' }
      },
    },
  })
  return {
    editServer, verifyRecipient, prompt: params.rawPrompt,
    wasQuestionDisconnected: () => false, releaseApprovalClaim: () => {},
    checkWrites: async () => ({ recorded: 0, verified: 0, changed: 0, uncertain: 0 }),
  }
}
