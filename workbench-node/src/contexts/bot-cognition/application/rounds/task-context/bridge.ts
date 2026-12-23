import type { GuiRoundBroker } from '../../../../execution-sandbox/index.js'
import { createResultBatch } from '../../../../agent-runtime/index.js'
import type { ContextUsageSnapshot } from '../../bot-context-sync.js'
import type { ModelRow } from '../../../../../store.js'
import { WorkbenchError } from '../../../../../protocol.js'
import type { TaskState } from './task-state.js'
import type { ExecuteRoundParams, RoundRuntimeContext } from '../round-types.js'

type Verification = {
  assistant?: ModelRow, channel?: ModelRow, memberIds: unknown, conversation: ModelRow | null
}

export type BridgeInput = {
  task?: TaskState
  ctx: RoundRuntimeContext
  params: ExecuteRoundParams
  privateCwd: string
  readSkillsInTurn: Set<string>
  guiBroker?: GuiRoundBroker
  onContextReduction: (stats: { changed:number; removed:number; used:number; size:number }) => void
  getContextWatermark: () => ContextUsageSnapshot | null
}

export function contextBridge(input: BridgeInput, verifyRecipient: () => Verification, liveAccess: () => string, verifyScope: (writing:boolean) => Promise<void>,
  hasCheckout: boolean, scopeBlocked: boolean, boundBlocked: boolean, allowedDirs: string[]) {
  const { ctx, params, getContextWatermark } = input
  const { jobId, assistantId } = params
  const task = input.task
  const control = task?.enabled ? task : undefined
  const verifyAudience = () => {
    const { assistant, channel, memberIds, conversation } = verifyRecipient()
    if (!assistant || !conversation || conversation.archived || (params.channelId &&
        (!channel || !Array.isArray(memberIds) || !memberIds.includes(assistantId))) ||
        liveAccess() !== params.accessMode)
      throw new WorkbenchError('CONCURRENT_CHANGE', '任务接收人或授权已变化，已停止自动恢复。', 409)
  }
  const verifyRecovery = async () => {
    verifyAudience()
    if (scopeBlocked || boundBlocked) throw new WorkbenchError('FORBIDDEN', '当前目录已受限，已停止自动恢复。', 403)
    if (hasCheckout) await verifyScope(false)
  }
  const resultBatch = createResultBatch(() => control?.budgetUsage ?? getContextWatermark(), control?.exhausted)
  const hooks = {
    allowSearchFiles: !scopeBlocked && !boundBlocked && !params.automatedMatter && !params.channelMaterials,
    mayDescend: (path:string) => !scopeBlocked && !boundBlocked && (!allowedDirs.length ||
      allowedDirs.some(dir => dir === path || dir.startsWith(path + '/') || path.startsWith(dir + '/'))),
    onContextControl: control ? async (raw:ModelRow) => {
      verifyAudience()
      const result = await control.control(raw,input.onContextReduction)
      return { ...result, stateRevision: control.status.revision }
    } : undefined,
    contextTools: control?.tools,
    offloadText: control?.offload,
    repeatReadLimit: control ? () => {
      if (!control.status.capabilities.requestHold || process.env.YSS_CONTEXT_PROGRESS === '0') return 800
      const stalled = control.status.stats.stalled
      return stalled >= 5 ? 96 : stalled >= 3 ? 256 : 800
    } : undefined,
    isReadVisible: control?.isVisible,
    onWriteOutcome: control?.writeOutcome,
    onToolStart: control?.toolStart,
    onToolEnd: control?.toolEnd,
    onContextReduction: input.onContextReduction,
    onContextExcerpt: (payload:ModelRow) => {
      task?.excerpt(payload)
      ctx.store.commitEffects({ events: [{ jobId, kind: 'botContextExcerpt', payload, createdAt: new Date().toISOString() }] })
    },
  }
  return { resultBatch, verifyRecovery, hooks }
}
