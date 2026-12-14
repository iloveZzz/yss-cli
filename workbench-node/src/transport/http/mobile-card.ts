import { createHash } from 'node:crypto'
export function mobileCardIdentity(bot: Record<string, unknown>, card: unknown, question: unknown) {
  const candidates = [bot.writeApproval, bot.guiApproval, card, question] as (
    Record<string, unknown> | undefined
  )[]
  const current = candidates.find((c) => c?.id && (!c.status || c.status === 'pending'))
  if (!current) return {}
  const requestId = String(current.id)
  const cardVersion = createHash('sha256')
    .update(
      JSON.stringify([
        requestId,
        current.updatedAt,
        current.revision,
        current.targetWindowTitle,
        current.prompt,
        current.text,
        current.options,
        current.head,
        current.path,
        current.directories,
        current.kind,
        current.skillRevision,
      ]),
    )
    .digest('hex')
    .slice(0, 32)
  return { requestId, cardVersion, matterId: typeof bot.matterId === 'string' ? bot.matterId : undefined }
}
