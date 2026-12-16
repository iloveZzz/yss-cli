import { WorkbenchError } from '../../../../protocol.js'

// A planning estimate only. Never mix it into measured usage or billing.
export function assertFitsTurn(input: {
  prompt: string
  window?: number | null
  byteLimit?: number
  used?: number | null
  images: number
}) {
  const bytes = Buffer.byteLength(input.prompt)
  const estimated = Math.ceil((input.prompt.length + bytes) / 4) + input.images * 1600
  const size = input.window
  const room =
    size && size > 0 ? Math.floor(size * 0.95) - Math.min(8192, Math.floor(size / 5)) - (input.used ?? 0) : null
  if ((input.byteLimit && bytes > input.byteLimit) || (room !== null && estimated > room)) {
    throw new WorkbenchError(
      'INVALID_INPUT',
      '本轮文字、引用和附件预计超过当前模型可用空间，尚未发送。请拆分输入、缩小引用范围或整理交接。未发送的草稿与附件已保留。',
      400,
    )
  }
  return { estimatedInput: estimated, estimatedRoom: room }
}

export function fitTurn<T extends { fullPrompt: string, sessionResumed: boolean, reduced?: boolean,
  sessionRec: { contextUsage?: { used: number | null } | null } | null }>(
  build: (reduceHistory: boolean) => T, limits: Omit<Parameters<typeof assertFitsTurn>[0], 'prompt' | 'used'>,
) {
  let assembled = build(false)
  const check = () => assertFitsTurn({ ...limits, prompt: assembled.fullPrompt,
    used: assembled.sessionResumed ? assembled.sessionRec?.contextUsage?.used : null })
  try {
    return { assembled, plan: check() }
  } catch (error) {
    if (!(error instanceof WorkbenchError) || assembled.reduced) throw error
    // Retry only local planning. No new job, model request, or replay of a tool.
    assembled = build(true)
    return { assembled, plan: check() }
  }
}
