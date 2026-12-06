import { draftBlockReason, isLocalDraftId, newLocalDraftId } from './draft-policy.js'

export interface Checkout {
  specId: string
  specDigest: string
  projectId: string
  projectRoot: string
  sourcePath: string
  checkoutDigest: string
  checkout: { branch: string | null, head: string }
}

export interface SpecSelection {
  id: string
  title: string
  projectName: string
  projectId?: string
  status: string | null
  nextAction: string
}

interface SessionCatalog {
  phase: string
  byId: Record<string, { archived?: boolean }>
}

interface Workspace {
  workspaceId: string
  path: string
  sessionIds: readonly string[]
}

export interface DraftContext {
  sessions: {
    list: { getSnapshot(): SessionCatalog }
    create(options: { sessionId: string, workspaceId: string }): Promise<string>
    binding(id: string): { ctx: unknown } | undefined
    retainInfo?(id: string): { getSnapshot(): { retainedBy: { draft?: number } } }
    using<T>(
      id: string,
      options: { source: 'workspaceOperation' },
      operation: (reference: { binding: unknown }) => T | Promise<T>,
    ): Promise<T>
  }
  workspaces: {
    list: { getSnapshot(): { phase: string, items: readonly Workspace[], archivedSessionIds: readonly string[] } }
  }
  uiSession: {
    adapter: { current: { getSnapshot(): { key?: string }, subscribe(listener: () => void): () => void } }
  }
  conversation: {
    input: {
      for(ctx: unknown): { state: { getSnapshot(): { attachmentIds: readonly string[] } } }
      requestDraftInitialization(binding: unknown, options: { prompt: string, whenDraftExists: 'keep' }): 'applied' | 'preserved' | 'blocked'
    }
    blocks: {
      storeFor(id: string): { getSnapshot(): { reason: string } | undefined }
      set(id: string, block: { reason: string } | undefined): void
    }
  }
  uiWorkspace: { openSession(id: string): void }
  layout: { selectPanel(id: string): void }
}

export function currentWorkspacePath(ctx: DraftContext): string | undefined {
  const id = ctx.uiSession.adapter.current.getSnapshot().key
  if (!id) return undefined
  return ctx.workspaces.list.getSnapshot().items.find(workspace => workspace.sessionIds.includes(id))?.path
}

export interface Link {
  sessionId: string
  checkoutDigest: string
  specDigest?: string
  projectRoot?: string
  spec: SpecSelection
  workspaceId: string
  prepared: boolean
}

const storageKey = 'yss.workbench.draft-links.v1'

function links(): Link[] {
  const saved = localStorage.getItem(storageKey)
  if (saved === null) return []
  const parsed: unknown = JSON.parse(saved)
  if (!Array.isArray(parsed) || parsed.some(link =>
    !link || !isLocalDraftId(link.sessionId) || typeof link.checkoutDigest !== 'string'
    || (link.specDigest !== undefined && typeof link.specDigest !== 'string')
    || typeof link.workspaceId !== 'string' || typeof link.prepared !== 'boolean' || typeof link.spec?.id !== 'string'
    || typeof link.spec.title !== 'string' || typeof link.spec.projectName !== 'string',
  )) throw new Error('草稿关联无法读取。可继续从 YSS 工作台查阅原记录。')
  return parsed
}

function save(link: Link) {
  const current = links().filter(item => item.sessionId !== link.sessionId)
  localStorage.setItem(storageKey, JSON.stringify([...current, link]))
}

export function linkedDraft(sessionId: string): Link | undefined {
  try {
    return links().find(link => link.sessionId === sessionId && link.prepared)
  } catch {
    return undefined
  }
}

export async function readCheckout(specId: string, signal: AbortSignal): Promise<Checkout> {
  const params = new URLSearchParams({ op: 'checkout', spec: specId })
  const response = await fetch('api/yss.workbench?' + params, { signal })
  if (!response.ok) throw new Error('无法核对已采用版本与本机检出。请在工作台核对后重试。')
  return response.json()
}

function requireSameCheckout(preview: Checkout, current: Checkout) {
  if (current.specId !== preview.specId || current.specDigest !== preview.specDigest
    || current.checkoutDigest !== preview.checkoutDigest || current.projectRoot !== preview.projectRoot) {
    throw new Error('Spec 版本或本机检出已变化，请刷新并重新核对。')
  }
}

export async function openDraft(ctx: DraftContext, spec: SpecSelection, preview: Checkout, signal: AbortSignal) {
  const current = await readCheckout(spec.id, signal)
  requireSameCheckout(preview, current)

  const workspaces = ctx.workspaces.list.getSnapshot()
  const catalog = ctx.sessions.list.getSnapshot()
  if (workspaces.phase !== 'ready' || catalog.phase !== 'ready') {
    throw new Error('DSH 工作区和会话还在加载，请稍后重试。')
  }
  const matching = workspaces.items.filter(workspace => workspace.path === current.projectRoot)
  if (matching.length !== 1) throw new Error('请先在 DSH 打开该 Spec 登记的工程目录。')
  const [workspace] = matching
  // The selected DSH version holds a retained scope for drafts with browser-owned
  // attachments. Require that hold before navigating away from such a draft.
  const hasUnheldAttachment = (target: Workspace) => target.sessionIds.some(sessionId => {
    const binding = ctx.sessions.binding(sessionId)
    return binding !== undefined && ctx.conversation.input.for(binding.ctx).state.getSnapshot().attachmentIds.length > 0
      && (ctx.sessions.retainInfo?.(sessionId).getSnapshot().retainedBy.draft ?? 0) === 0
  })
  if (hasUnheldAttachment(workspace)) {
    throw new Error('原会话有仅在当前窗口保存的附件。请先返回原会话处理，YSS 已保留原稿。')
  }

  let link = links().find(entry => entry.spec.id === spec.id && entry.specDigest === current.specDigest
    && entry.checkoutDigest === current.checkoutDigest && entry.workspaceId === workspace.workspaceId
    && !workspaces.archivedSessionIds.includes(entry.sessionId))
  if (link) {
    if (catalog.byId[link.sessionId] === undefined || !workspace.sessionIds.includes(link.sessionId)) {
      throw new Error('原草稿会话当前无法定位。请在 DSH 核对该会话后重试。')
    }
  } else {
    link = {
      sessionId: newLocalDraftId(spec.id), checkoutDigest: current.checkoutDigest,
      specDigest: current.specDigest, projectRoot: current.projectRoot,
      spec, workspaceId: workspace.workspaceId, prepared: false,
    }
    save(link)
    const result = await ctx.sessions.create({ sessionId: link.sessionId, workspaceId: workspace.workspaceId })
    if (result !== link.sessionId) throw new Error('DSH 返回了不同的会话，草稿未写入。')
  }

  const draft = link
  signal.throwIfAborted()
  ctx.conversation.blocks.set(draft.sessionId, { reason: draftBlockReason })
  await ctx.sessions.using(draft.sessionId, { source: 'workspaceOperation' }, async reference => {
    requireSameCheckout(current, await readCheckout(spec.id, signal))
    const latest = ctx.workspaces.list.getSnapshot()
    const target = latest.items.find(item => item.workspaceId === workspace.workspaceId)
    if (target?.path !== current.projectRoot || latest.archivedSessionIds.includes(draft.sessionId)) {
      throw new Error('DSH 工作区或会话已变化，请重新核对。')
    }
    if (hasUnheldAttachment(target)) {
      throw new Error('原会话新增了尚未处理的附件。请先返回原会话。')
    }
    signal.throwIfAborted()
    if (!draft.prepared) {
      const prompt = [
        'YSS Spec 本地草稿',
        '规格 ' + current.sourcePath,
        '采用版本 ' + current.specDigest,
        '工程 ' + current.projectRoot,
        '当时检出 ' + (current.checkout.branch ?? '分离 HEAD') + ' ' + current.checkout.head,
      ].join('\n')
      const result = ctx.conversation.input.requestDraftInitialization(reference.binding, {
        prompt, whenDraftExists: 'keep',
      })
      if (result === 'blocked') throw new Error('会话草稿暂不可写入。请核对原会话后重试。')
      save({ ...draft, prepared: true })
    }
    ctx.uiWorkspace.openSession(draft.sessionId)
  })
}
