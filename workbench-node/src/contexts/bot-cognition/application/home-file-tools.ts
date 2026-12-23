import { z } from 'zod'
import { identifier, WorkbenchError } from '../../../protocol.js'
import type { ModelRow } from '../../../store.js'
import { HOME_ACTIONS, searchWorkspaceFiles, type EditServerOptions } from '../../agent-runtime/index.js'

const argsSchema = z.object({
  action: z.enum(HOME_ACTIONS),
  project: z.string().trim().min(1).max(128).optional(),
  path: z.string().max(4096).optional(),
  oldText: z.string().max(524288).optional(),
  newText: z.string().max(524288).optional(),
  content: z.string().max(524288).optional(),
  argv: z.array(z.string().max(4096).refine(value => !value.includes('\0'))).min(1).max(64).optional(),
  background: z.boolean().optional(),
  specId: identifier.optional(),
  limit: z.number().int().min(1).max(524288).optional(),
  maxChars: z.number().int().min(1).max(524288).optional(),
  verify: z.boolean().optional(),
  offset: z.number().int().min(0).max(524288).optional(),
  digest: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  inventory: z.boolean().optional(),
  query: z.string().max(256).optional(),
}).strict()

export function parseHomeInput(raw: Record<string, unknown>) {
  const args = argsSchema.parse(raw)
  if (args.limit !== undefined && args.action !== 'read')
    throw new WorkbenchError('INVALID_INPUT', 'limit 仅用于 read，表示本次最多读取的行数。', 400)
  if ((args.maxChars !== undefined || args.verify !== undefined) && args.action !== 'read')
    throw new WorkbenchError('INVALID_INPUT', 'maxChars 和 verify 仅用于 read。', 400)
  if (args.inventory !== undefined && args.action !== 'list')
    throw new WorkbenchError('INVALID_INPUT', '仅 list 可按清单核对规格。', 400)
  if ((args.action !== 'read' && args.digest !== undefined) ||
      (args.action !== 'read' && args.offset !== undefined && (args.action !== 'spec_list' || args.offset > 20000)))
    throw new WorkbenchError('INVALID_INPUT', '仅 read 续读允许文件版本和区间，规格列表偏移最多 20000。', 400)
  if (args.action === 'search' && (!args.query?.trim() || /[\r\n\0]/.test(args.query)))
    throw new WorkbenchError('INVALID_INPUT', 'search 需要非空的单行 query（最多 256 字符）。列目录请用 list。', 400)
  return args
}

export async function searchHomeFiles(input: {
  root: string; path?: string; query: string; signal: AbortSignal
  project: string; checkout: string; toolCallId?: string
  batch?: EditServerOptions['resultBatch']
  allowed: (path: string) => boolean
  mayDescend: (path: string) => boolean
  recheck: () => Promise<void>
  emit: (kind: string, payload: ModelRow) => void
}) {
  const { root, path, query, allowed, mayDescend, signal, batch, recheck, emit, toolCallId, project, checkout } = input
  const hits = new Map<string, string>()
  let slot: ReturnType<NonNullable<NonNullable<typeof batch>['reserve']>> | undefined
  const allocate = (requested: number) => {
    slot = batch?.reserve?.(requested)
    return slot ? slot.limit : batch?.(requested) ?? requested
  }
  try {
    const text = await searchWorkspaceFiles(root, path, query, allowed, mayDescend, signal, hits,
      allocate)
    await recheck()
    slot?.settle(JSON.stringify(text).length - 2)
    return { text, hits }
  } catch (error) {
    slot?.cancel()
    if (error instanceof WorkbenchError && error.code === 'BUDGET_EXHAUSTED' && (!batch?.exhausted || batch.exhausted()))
      emit('botContextExcerpt', { kind: 'budget_exhausted', tool: 'search', toolCallId, project, checkout, start: 0, end: 0, total: 0 })
    throw error
  }
}

/** A nested read has paid for the page itself. Debit only the extra JSON wrapper and escaping. */
export function memberSelection(batch: EditServerOptions['resultBatch'], payload: ModelRow) {
  const text = JSON.stringify(payload)
  const rules = typeof payload.rules === 'string' ? payload.rules : undefined
  batch?.protect?.(JSON.stringify(text).length - (rules ? JSON.stringify(rules).length : 2), !!rules)
  return text
}
