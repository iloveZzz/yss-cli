import { draftBlockReason, isLocalDraftId, newLocalDraftId, specForDraft } from './draft-policy.js'

export interface Checkout {
  specId: string
  specDigest: string
  sourceDigest: string
  referenceOnly: boolean
  projectId: string
  projectRoot: string
  sourcePath: string
  checkoutDigest: string
  checkout: { branch: string | null, head: string }
}

export interface WorkspaceBinding { workspaceId: string, environmentId: string }
export type DraftLinkStore = (checkout: Checkout, signal: AbortSignal, binding: WorkspaceBinding, sessionId?: string) => Promise<string[]>

export interface SpecSelection {
  sourceDigest?: string
  id: string
  title: string
  projectName: string
  projectId?: string
}

interface SessionCatalog {
  phase: string
  ids: readonly string[]
  byId: Record<string, { archived?: boolean, blank?: boolean }>
}

interface Workspace {
  workspaceId: string
  title: string
  defaultEnvironmentId: string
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
    list: {
      getSnapshot(): { phase: string, items: readonly Workspace[], archivedSessionIds: readonly string[] }
      subscribe(listener: () => void): () => void
    }
    environments: {
      getSnapshot(): readonly { environmentId: string, resources: readonly { kind: string, path: string }[] }[]
      subscribe(listener: () => void): () => void
    }
  }
  uiSession: {
    adapter: { current: { getSnapshot(): { key?: string }, subscribe(listener: () => void): () => void } }
  }
  conversation: {
    input: {
      for(ctx: unknown): { state: { getSnapshot(): { attachmentIds: readonly string[], draft: string, phase: string } } }
      requestDraftInitialization(binding: unknown, options: { prompt: string, whenDraftExists: 'keep' }): 'applied' | 'preserved' | 'blocked'
    }
    blocks: {
      storeFor(id: string): { getSnapshot(): { reason: string } | undefined }
      set(id: string, block: { reason: string } | undefined): void
    }
  }
  uiWorkspace: { openSession(id: string): void }
  layout: { selectPanel(id: string | null): void }
}

export function currentWorkspacePath(ctx: DraftContext): string | undefined {
  const id = ctx.uiSession.adapter.current.getSnapshot().key
  if (!id) return undefined
  return ctx.workspaces.list.getSnapshot().items.find(workspace => workspace.sessionIds.includes(id))?.path
}

// Workspace identity is independent of its path. Secondary resources are
// never used to match or expand YSS project access.
export function projectWorkspaces(ctx: DraftContext, root?: string) {
  const workspaces = ctx.workspaces.list.getSnapshot()
  if (!root || workspaces.phase !== 'ready') return []
  const environments = ctx.workspaces.environments.getSnapshot()
  return workspaces.items.filter(item => {
    const main = environments.find(env => env.environmentId === item.defaultEnvironmentId)?.resources[0]
    return item.path === root && main?.kind === 'dir' && main.path === root
  })
}

export function isCurrentLink(ctx: DraftContext, link: Link) {
  const sessions = ctx.sessions.list.getSnapshot()
  const session = sessions.byId[link.sessionId]
  return sessions.phase === 'ready' && !!session && !session.archived &&
    !ctx.workspaces.list.getSnapshot().archivedSessionIds.includes(link.sessionId) &&
    projectWorkspaces(ctx, link.projectRoot).some(w => w.workspaceId === link.workspaceId &&
      w.defaultEnvironmentId === link.environmentId && w.sessionIds.includes(link.sessionId))
}

export interface Link {
  sessionId: string
  checkoutDigest: string
  specDigest?: string
  referenceOnly?: boolean
  projectRoot?: string
  spec: SpecSelection
  workspaceId: string
  environmentId?: string
  prepared: boolean
}

const storageKey = 'yss.workbench.draft-links.v1'
const draftLinksChanged = 'yss.workbench.draft-links.changed'

export function draftLinksSnapshot(): string | null {
  try { return localStorage.getItem(storageKey) } catch { return null }
}

export function subscribeDraftLinks(listener: () => void): () => void {
  window.addEventListener(draftLinksChanged, listener)
  window.addEventListener('storage', listener)
  return () => {
    window.removeEventListener(draftLinksChanged, listener)
    window.removeEventListener('storage', listener)
  }
}

export function pendingProposalKey(sessionId: string): string {
  return 'yss.workbench.pending-proposal.' + sessionId
}

export function pendingProposal(sessionId: string) {
  try { return localStorage.getItem(pendingProposalKey(sessionId)) } catch { return null }
}

export function setPendingProposal(sessionId: string, id: string | null) {
  if (id) localStorage.setItem(pendingProposalKey(sessionId), id)
  else localStorage.removeItem(pendingProposalKey(sessionId))
  window.dispatchEvent(new Event(draftLinksChanged))
}

function links(): Link[] {
  const saved = localStorage.getItem(storageKey)
  if (saved === null) return []
  const parsed: unknown = JSON.parse(saved)
  if (!Array.isArray(parsed) || parsed.some(link =>
    !link || !isLocalDraftId(link.sessionId) || typeof link.checkoutDigest !== 'string'
    || (link.specDigest !== undefined && typeof link.specDigest !== 'string')
    || (link.environmentId !== undefined && typeof link.environmentId !== 'string')
    || typeof link.workspaceId !== 'string' || typeof link.prepared !== 'boolean' || typeof link.spec?.id !== 'string'
    || typeof link.spec.title !== 'string' || typeof link.spec.projectName !== 'string',
  )) throw new Error('草稿关联无法读取。可继续从 YSS 工作台查阅原记录。')
  return parsed
}

function save(link: Link) {
  const current = links().filter(item => item.sessionId !== link.sessionId)
  localStorage.setItem(storageKey, JSON.stringify([...current, link]))
  window.dispatchEvent(new Event(draftLinksChanged))
}

export function linkedDraft(sessionId: string): Link | undefined {
  try {
    return links().find(link => link.sessionId === sessionId && link.prepared)
  } catch {
    return undefined
  }
}

export function restoreDraftLink(ctx: DraftContext, sessionId: string, spec: SpecSelection, checkout: Checkout,
  pendingProposalId?: string) {
  if (specForDraft(sessionId) !== spec.id || checkout.specId !== spec.id) return
  const workspaces = ctx.workspaces.list.getSnapshot()
  const sessions = ctx.sessions.list.getSnapshot()
  if (workspaces.phase !== 'ready' || sessions.phase !== 'ready' || !sessions.byId[sessionId]
    || sessions.byId[sessionId].archived || workspaces.archivedSessionIds.includes(sessionId)) return
  const matching = projectWorkspaces(ctx, checkout.projectRoot).filter(workspace => workspace.sessionIds.includes(sessionId))
  if (matching.length !== 1) return
  const prior = linkedDraft(sessionId)
  if (prior && (prior.workspaceId !== matching[0].workspaceId ||
    prior.environmentId && prior.environmentId !== matching[0].defaultEnvironmentId)) return

  if (pendingProposalId && !localStorage.getItem(pendingProposalKey(sessionId))) {
    setPendingProposal(sessionId, pendingProposalId)
  }
  save({ sessionId, spec, referenceOnly: checkout.referenceOnly, checkoutDigest: checkout.checkoutDigest, specDigest: checkout.specDigest,
    projectRoot: checkout.projectRoot, workspaceId: matching[0].workspaceId,
    environmentId: matching[0].defaultEnvironmentId, prepared: true })
}

export async function readCheckout(specId: string, signal: AbortSignal): Promise<Checkout> {
  const params = new URLSearchParams({ op: 'checkout', spec: specId })
  const response = await fetch('api/yss.workbench?' + params, { signal })
  if (!response.ok) throw new Error('无法核对规格版本与本机检出。请在工作台核对后重试。')
  return response.json()
}

function requireSameCheckout(preview: Checkout, current: Checkout) {
  if (current.specId !== preview.specId || current.sourceDigest !== preview.sourceDigest || current.specDigest !== preview.specDigest
    || current.checkoutDigest !== preview.checkoutDigest || current.projectRoot !== preview.projectRoot) {
    throw new Error('Spec 版本或本机检出已变化，请刷新并重新核对。')
  }
}

function draftReference(checkout: Checkout): string[] {
  return [
    'YSS Spec 本地草稿',
    '规格 ' + checkout.sourcePath,
    (checkout.referenceOnly ? '稿本快照 ' : '采用版本 ') + checkout.specDigest,
    '工程 ' + checkout.projectRoot,
    '当时检出 ' + (checkout.checkout.branch ?? '分离 HEAD') + ' ' + checkout.checkout.head,
  ]
}

async function matchingUnsentDrafts(ctx: DraftContext, sessionIds: string[], checkout: Checkout, signal: AbortSignal) {
  const expected = draftReference(checkout)
  const matches: string[] = []
  for (const id of sessionIds) {
    signal.throwIfAborted()
    const sameDraft = await ctx.sessions.using(id, { source: 'workspaceOperation' }, () => {
      const binding = ctx.sessions.binding(id)
      if (!binding) return false
      const input = ctx.conversation.input.for(binding.ctx).state.getSnapshot()
      const lines = input.draft.split(/\r?\n/).filter(line => line.trim())
      return input.phase === 'plain' && expected.every((line, index) => lines[index] === line)
    })
    if (!sameDraft) continue
    const params = new URLSearchParams({ op: 'runs', spec: checkout.specId, session: id })
    const response = await fetch('api/yss.workbench?' + params, { signal })
    if (!response.ok) throw new Error('无法核对旧草稿的执行记录，请在原会话重试。')
    const history: { total: number } = await response.json()
    if (history.total === 0) matches.push(id)
  }
  return matches
}

export async function openDraft(ctx: DraftContext, spec: SpecSelection, preview: Checkout, signal: AbortSignal,
  durableLinks?: DraftLinkStore, selection?: WorkspaceBinding) {
  const current = await readCheckout(spec.id, signal)
  requireSameCheckout(preview, current)
  if (spec.sourceDigest && current.sourceDigest !== spec.sourceDigest)
    throw new Error('规格正文已变化，请返回工作台刷新后重新核对。')

  const workspaces = ctx.workspaces.list.getSnapshot()
  const catalog = ctx.sessions.list.getSnapshot()
  if (workspaces.phase !== 'ready' || catalog.phase !== 'ready') {
    throw new Error('DSH 工作区和会话还在加载，请稍后重试。')
  }
  const matching = projectWorkspaces(ctx, current.projectRoot)
  const workspace = selection
    ? matching.find(w => w.workspaceId === selection.workspaceId && w.defaultEnvironmentId === selection.environmentId)
    : matching.length === 1 ? matching[0] : undefined
  if (!workspace) throw new Error(matching.length ? '请重新选择该工程的 DSH 工作区。' : '请先在 DSH 打开该 Spec 登记的工程目录。')
  const binding = { workspaceId: workspace.workspaceId, environmentId: workspace.defaultEnvironmentId }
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
    && (!entry.environmentId || entry.environmentId === binding.environmentId)
    && !workspaces.archivedSessionIds.includes(entry.sessionId))
  if (!link && durableLinks) {
    const ids = await durableLinks(current, signal, binding)
    signal.throwIfAborted()
    const available = workspace.sessionIds.filter(id => specForDraft(id) === spec.id
      && catalog.byId[id] && !catalog.byId[id].archived && !workspaces.archivedSessionIds.includes(id))
    const currentLinks = available.filter(id => ids.includes(id))
    const live = currentLinks.length ? currentLinks : await matchingUnsentDrafts(ctx,
      available.filter(id => catalog.byId[id].blank === true), current, signal)
    signal.throwIfAborted()
    const active = ctx.uiSession.adapter.current.getSnapshot().key
    if (active && live.includes(active)) live.splice(0, live.length, active)
    if (live.length > 1) throw new Error('当前检出有多个原生草稿，请先在 DSH 选定原会话。')
    if (live.length === 1) {
      link = { sessionId: live[0], checkoutDigest: current.checkoutDigest, specDigest: current.specDigest,
        projectRoot: current.projectRoot, spec, ...binding, prepared: true }
      save(link)
    }
  }
  if (link) {
    if (catalog.byId[link.sessionId] === undefined || !workspace.sessionIds.includes(link.sessionId)) {
      throw new Error('原草稿会话当前无法定位。请在 DSH 核对该会话后重试。')
    }
  } else {
    link = {
      sessionId: newLocalDraftId(spec.id), checkoutDigest: current.checkoutDigest,
      specDigest: current.specDigest, projectRoot: current.projectRoot,
      spec, ...binding, prepared: false,
    }
    save(link)
    const result = await ctx.sessions.create({ sessionId: link.sessionId, workspaceId: workspace.workspaceId })
    if (result !== link.sessionId) throw new Error('DSH 返回了不同的会话，草稿未写入。')
  }

  const draft = { ...link, ...binding, referenceOnly: current.referenceOnly }
  signal.throwIfAborted()
  ctx.conversation.blocks.set(draft.sessionId, { reason: draftBlockReason })
  await ctx.sessions.using(draft.sessionId, { source: 'workspaceOperation' }, async reference => {
    requireSameCheckout(current, await readCheckout(spec.id, signal))
    const latest = ctx.workspaces.list.getSnapshot()
    const target = projectWorkspaces(ctx, current.projectRoot).find(item => item.workspaceId === binding.workspaceId &&
      item.defaultEnvironmentId === binding.environmentId)
    if (target?.path !== current.projectRoot || !target.sessionIds.includes(draft.sessionId)
      || latest.archivedSessionIds.includes(draft.sessionId)) {
      throw new Error('DSH 工作区或会话已变化，请重新核对。')
    }
    if (hasUnheldAttachment(target)) {
      throw new Error('原会话新增了尚未处理的附件。请先返回原会话。')
    }
    signal.throwIfAborted()
    if (!draft.prepared) {
      const prompt = draftReference(current).join('\n')
      const result = ctx.conversation.input.requestDraftInitialization(reference.binding, {
        prompt, whenDraftExists: 'keep',
      })
      if (result === 'blocked') throw new Error('会话草稿暂不可写入。请核对原会话后重试。')
    }
    if (durableLinks) await durableLinks(current, signal, binding, draft.sessionId)
    if (!isCurrentLink(ctx, draft)) throw new Error('原生会话或环境有变化，请重新核对。')
    save({ ...draft, prepared: true })
    signal.throwIfAborted()
    ctx.uiWorkspace.openSession(draft.sessionId)
  })
}
