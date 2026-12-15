import { WorkbenchError } from '../../../protocol.js'
import { assertNoMemorySecrets } from '../infrastructure/bot-memory-facts.js'
import type { SetupOperation } from '../domain/setup-schema.js'

export function scanOperationSecrets(op: SetupOperation, idx: number): void {
  const fields: Array<[string, string | undefined]> = []
  if (op.kind === 'create_assistant' || op.kind === 'update_assistant') {
    fields.push(['name', op.name], ['title', op.title], ['instruction', op.instruction])
    if (op.kind === 'create_assistant') {
      op.suggestedPrompts?.forEach((p, i) => fields.push([`suggestedPrompts[${i}]`, p]))
      op.suggestedCases?.forEach((c, i) => fields.push([`suggestedCases[${i}].title`, c.title], [`suggestedCases[${i}].prompt`, c.prompt], [`suggestedCases[${i}].expectedOutcome`, c.expectedOutcome]))
    }
  } else if (op.kind === 'create_channel' || op.kind === 'update_channel') {
    fields.push(['name', op.name], ['title', op.title], ['purpose', op.purpose], ['expectedDelivery', op.expectedDelivery], ['instruction', op.instruction])
    if (op.kind === 'create_channel') {
      op.suggestedPrompts?.forEach((p, i) => fields.push([`suggestedPrompts[${i}]`, p]))
      op.suggestedCases?.forEach((c, i) => fields.push([`suggestedCases[${i}].title`, c.title], [`suggestedCases[${i}].prompt`, c.prompt], [`suggestedCases[${i}].expectedOutcome`, c.expectedOutcome]))
    }
    if (op.memberDuties) {
      for (const [k, v] of Object.entries(op.memberDuties)) fields.push([`memberDuties.${k}`, v])
    }
  } else if (op.kind === 'create_folder') {
    fields.push(['name', op.name])
  }
  for (const [fieldName, value] of fields) {
    if (!value) continue
    try {
      assertNoMemorySecrets(`setup-proposal-op-${idx + 1}-${fieldName}`, value)
    } catch (err) {
      const msg = err instanceof Error ? err.message : '检测到敏感凭据'
      throw new WorkbenchError('FORBIDDEN', `子操作 #${idx + 1}（${fieldName}）触发敏感凭据拦截：${msg}`, 403)
    }
  }
}
