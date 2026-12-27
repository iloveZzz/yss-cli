import { startEditServer, type PageLedger } from '../../../agent-runtime/index.js'
import { WorkbenchError } from '../../../../protocol.js'
import type { BotHomeService } from '../home-workspace.js'
import type { RoundRuntimeContext } from './round-types.js'

export type ChannelFileHooks = Pick<Parameters<BotHomeService['round']>[0], 'checkWrite' | 'fileWritten' | 'emit'>
type FileScope = {
  entryId: string
  projectId: string
  root: string
  token: string
  permits: (file: string) => boolean
  writable: boolean
}

// Use the same atomic bridge, read-before-write ledger and durable receipts
// as a personal Home. Never change the channel's assigned checkout or Git scope.
export async function channelHomeFile(ctx: RoundRuntimeContext, hooks: ChannelFileHooks,
  scope: FileScope, pageLedger: PageLedger, action: 'read' | 'write' | 'edit',
  input: Record<string, unknown>, verify: (write?: boolean) => Promise<void>, signal: AbortSignal) {
  const { root, projectId, entryId, token, permits, writable } = scope
  const key = (path: string) => entryId + '@' + token.slice(0, 16) + '/' + path
  const evidence = { project: entryId, projectId, checkout: root }
  let claim: { release(): void } | undefined
  const bridge = await startEditServer({
    root, readOnly: !writable, allowedPath: permits, skipUnchangedWrites: true,
    pageScope: token, pageLedger,
    homeFile: action === 'read' ? { project: entryId, mayDescend: permits } : undefined,
    onContextExcerpt: event => hooks.emit('botContextExcerpt', { ...event, project: entryId,
      ...(event.path ? { path: key(event.path) } : {}) }),
    onFileRead: async event => {
      await verify()
      hooks.emit('agentFileRead', { ...evidence, ...event, receiptPath: key(event.path) })
    },
    beforeWrite: async event => {
      const check = () => hooks.checkWrite(key(event.path), event.currentDigest, root, event.path)
      check()
      if (!ctx.projectWriteClaimAcquirer) throw new WorkbenchError('NOT_READY', '工程写入占用服务不可用。', 503)
      claim = await ctx.projectWriteClaimAcquirer(root, '频道 Home · ' + entryId)
      await verify(true)
      check()
      signal.throwIfAborted()
    },
    onFileWritten: event => hooks.fileWritten(key(event.path), event, evidence, verify),
    onFileWriteFailed: event => hooks.emit('agentFileWriteFailed', { ...evidence, ...event, receiptPath: key(event.path) }),
  })
  try {
    bridge.arm()
    const response = await bridge.invoke!(action, input, signal)
    return {text: response.content[0]?.text ?? '', isError: response.isError, errorCode: response.structuredContent?.errorCode}
  } finally {
    claim?.release()
    await bridge.close()
  }
}
