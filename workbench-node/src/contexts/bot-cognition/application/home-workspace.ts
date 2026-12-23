import { writableAccess } from './task-access.js'
import { discoverAssistantSkillsWithContent } from './admin/skill-discovery-service.js'
import { lstatSync } from 'node:fs'
import { basename, join } from 'node:path'
import { z } from 'zod'
import { asObject } from './local-bot-prompt.js'
import { resolveHomeMember, attachSiblings, boundHomeRoot, rootForRemovedMember, folderIdentity, localProjectMap, mountedRoots, overlapsProtectedRoot, projectChoice, resolveChoice, siblingAt, siblingCandidates,
  type WorkspaceMap, type WorkspaceChoice, type ScopeAccess } from './related-folders.js'
import { type SubagentScope, HOME_FILE_ACTIONS, homeActionHint, homeInputHint, startEditServer, type EditServerOptions, type PageLedger, type DshFileWriteEvent } from '../../agent-runtime/index.js'
import { computeBotFolderScope, parseBotAssistantOptions } from './admin/local-bots-admin.js'
import { homeCommandAvailable, pinProjectCheckout, runHomeCommand } from '../../execution-sandbox/index.js'
import { localReader, syncConventionalProjectSpecs, type BotHomeMap, type BotHomeMember, type SpecGovernanceRepository, type SpecReadModel, type Workbench } from '../../spec-governance/index.js'
import { conversationPermission, limitBotPermission } from '../../../protocol/contracts/bot-access.js'
import { missing, readLocal } from '../../../kernel/paths.js'
import { memberSelection, parseHomeInput, searchHomeFiles } from './home-file-tools.js'
import { sha256, WorkbenchError } from '../../../protocol.js'
import { newId, type ModelRow } from '../../../store.js'
import { BotHomeWorkspaceRepository } from '../infrastructure/home-workspace-repository.js'

type Choice = WorkspaceChoice
type Ask = (input: { prompt: string, reason: string, options: string[] }, signal: AbortSignal) => Promise<string>
type Claim = (root: string, title: string) => Promise<{ release: () => void }> | { release: () => void }

type RoundOptions = Pick<EditServerOptions, 'getContextWatermark' | 'resultBatch' | 'isReadVisible' | 'offloadText'> & {
  conversation: ModelRow
  assistantId: string
  maps: WorkspaceMap[]
  access?: ScopeAccess
  fileOnly?: boolean
  liveAccess: () => import('../../../protocol/contracts/bot-access.js').BotPermission
  accessMode: import('../../../protocol/contracts/bot-access.js').BotPermission
  allowFact: (root:string,path:string)=>boolean
  approveFact: (event:{path:string;action:'write'|'edit';preview?:()=>string|undefined},signal:AbortSignal)=>Promise<void>
  checkWrite: (key: string, digest: string | null, root:string, path:string) => void
  fileWritten: (key: string, event: DshFileWriteEvent, evidence: ModelRow, verify: () => Promise<void>) => void
  sandboxMode?: 'off' | 'required'
  ask: Ask
  claim?: Claim
  signal: AbortSignal
  emit: (kind: string, payload: ModelRow) => void
}

export class BotHomeService {
  private readonly repository: BotHomeWorkspaceRepository
  // References represent a server-observed ceiling. Losing one never grants access.
  private readonly scopes = new Map<string, {
    anchor: string; version: string; permission: RoundOptions['accessMode']; maps: WorkspaceMap[]; homeUnavailable: boolean
  }>()

  private scopeAnchor(conv: ModelRow, full: boolean) {
    const checkout = asObject(conv.checkout)
    const rule = parseBotAssistantOptions(this.repository.assistantOptions(String(conv.ownerId))).folders[String(checkout.projectId)]
    const bound = rule && { ...rule, siblings: undefined }
    return sha256(JSON.stringify([conv.id, conv.ownerId, checkout, full, bound,
      checkout.path ? folderIdentity(String(checkout.path)) : null]))
  }

  rememberScope(conv: ModelRow, full: boolean, workspace: Awaited<ReturnType<BotHomeService['workspace']>>) {
    if (!asObject(conv.checkout).path) return undefined
    const anchor = this.scopeAnchor(conv, full)
    const { permission, scopeVersion: version } = workspace.preview
    const ref = sha256(JSON.stringify([anchor, version]))
    this.scopes.delete(ref)
    this.scopes.set(ref, { anchor, permission, version, maps: structuredClone(workspace.maps), homeUnavailable: workspace.preview.homeUnavailable })
    if (this.scopes.size > 256) this.scopes.delete(this.scopes.keys().next().value!)
    return ref
  }

  intersectScope(conv: ModelRow, full: boolean, ref: string, version: string,
    workspace: Awaited<ReturnType<BotHomeService['workspace']>>) {
    const anchor = this.scopeAnchor(conv, full)
    // After a restart only an identical, freshly computed scope is recoverable.
    if (workspace.preview.scopeVersion === version && sha256(JSON.stringify([anchor, version])) === ref) return
    const original = this.scopes.get(ref)
    if (!original || original.version !== version || original.anchor !== anchor)
      throw new WorkbenchError('CONCURRENT_CHANGE', '原目录范围已失效或绑定工程已改变，请重新核对。', 409, {reason:'scopeExpired'})
    const { preview, maps } = workspace
    preview.permission = limitBotPermission(preview.permission, original.permission)
    const allowedMaps = maps.filter(map => {
      const oldMap = original.maps.find(m => m.id === map.id && m.root === map.root && m.localOnly === map.localOnly)
      if (!oldMap) return false
      map.members = map.members.filter(member => {
        const old = oldMap.members.find(m => m.key === member.key && m.extra === member.extra)
        if (!old || old.reason || member.reason) return false
        member.choices = member.choices.filter(choice => {
          const prior = old.choices.find(c => !c.denied && c.identity && c.identity === choice.identity &&
            c.projectId === choice.projectId && c.root === choice.root && c.source === choice.source)
          if (!prior || choice.denied) return false
          choice.viewOnly ||= prior.viewOnly || old.readOnly
          if (prior.allowedDirectories) {
            const next = choice.allowedDirectories
            choice.allowedDirectories = next ? [...new Set(prior.allowedDirectories.flatMap(a =>
              next.flatMap(b => a === b || a.startsWith(b + '/') ? [a] : b.startsWith(a + '/') ? [b] : [])))] : prior.allowedDirectories
            if (!choice.allowedDirectories.length) return false
          }
          return true
        })
        return !!member.choices.length
      })
      return map.members.some(m => m.choices.some(c => c.source === 'project'))
    })
    if (preview.homeUnavailable !== original.homeUnavailable)
      throw new WorkbenchError('CONCURRENT_CHANGE', 'Home 可用范围已变化。', 409, { reason: 'homeAvailability' })
    if (original.maps.some(m => !m.localOnly) && !allowedMaps.length)
      throw new WorkbenchError('CONCURRENT_CHANGE','原 Home 或目标检出已失效，请重新核对。',409,{reason:'checkoutChanged'})
    maps.splice(0, maps.length, ...allowedMaps)
    // Restricted maps must not be bypassed by terminal, extensions or unfiltered Spec lookups.
    workspace.fileOnly = true
    preview.scopeVersion = sha256(JSON.stringify([version, preview.scopeVersion, ref]))
  }

  private readonly services = new Map<string, { cancel: AbortController, done: Promise<unknown> }>()

  async close() {
    const services = [...this.services.values()]
    for (const service of services) service.cancel.abort()
    await Promise.allSettled(services.map(service => service.done))
  }

  constructor(
    private readonly workbench: Workbench,
    private readonly specReads: SpecReadModel,
    private readonly specGovernance: Pick<SpecGovernanceRepository, 'recordedHomes' | 'discoverBotHomeMaps' | 'verifyBotHomeMember' | 'assertProjectPreparation'>,
  ) {
    this.repository = new BotHomeWorkspaceRepository(workbench.store)
  }

  private get store() { return this.workbench.store }

  async discover(conversation: ModelRow, preferredHome?: string) {
    const checkout = conversation.checkout as { path?: string } | null
    if (conversation.archived || conversation.handoffSource || conversation.handoffSummary) return []
    const pinned = this.repository.selection(String(conversation.id))
    const imported = preferredHome ? this.specGovernance.recordedHomes().find(home => home.id === preferredHome) : undefined
    const unavailable = conversation.unavailableProject as { id?: string } | null
    const priorProject = unavailable?.id ? this.store.find('projects', unavailable.id) : null
    const priorRoot = typeof priorProject?.rootPath === 'string' ? priorProject.rootPath : undefined
    const anchor = typeof pinned?.root === 'string' ? pinned.root : checkout?.path ?? priorRoot ?? imported?.root
    if (!anchor) return []
    const preferred = imported && sha256(JSON.stringify([imported.root, imported.sourcePath])).slice(0, 32)
    const retained = typeof pinned?.homeId === 'string' ? pinned.homeId : undefined
    const maps = await this.specGovernance.discoverBotHomeMaps(anchor, retained, retained ? checkout?.path ?? priorRoot : undefined).catch(() => [])
    if (retained && !maps.length) {
      throw new WorkbenchError('CONFLICT', '当前会话的 Home 检出不可用，请核对地图或工程。', 409, { reason: 'pinnedHomeUnavailable' })
    }
    const match = !retained && preferred && maps.find(map => map.id === preferred)
    return match ? [match] : maps
  }

  async verifyOwnHomeId(map: WorkspaceMap, access: ScopeAccess, projectId: string, root: string) {
    const member = boundHomeRoot(map, projectId, root)
    if (!member) return
    await access(projectId, 'read')
    await this.specGovernance.verifyBotHomeMember(map, member, root)
    return map.id
  }

  private restoreId(map: BotHomeMap, member: BotHomeMember, choice: Choice) {
    return sha256(JSON.stringify([map.id, member.fingerprint, choice.root, choice.projectId, choice.updatedAt]))
  }

  private restored(map: BotHomeMap, member: BotHomeMember, choice: Choice) {
    return this.repository.restored(this.restoreId(map, member, choice))
  }

  async folderSettings(id: string, pid: string, access: ScopeAccess) {
    const anchor = String(this.workbench.project(pid).rootPath)
    const options = parseBotAssistantOptions(this.repository.assistantOptions(id))
    // Show the proposed related mode even when the saved setting currently blocks this project.
    options.folders = { ...options.folders }
    delete options.folders[pid]
    const maps: WorkspaceMap[] = (await this.specGovernance.discoverBotHomeMaps(anchor, undefined))
      .filter(map => map.members.some(member => member.choices.some(choice => choice.root === anchor)))
    const existing = mountedRoots(maps)
    const projects = this.store.rows('projects')
    const canManage = await access(pid, 'write').then(() => true, () => false)
    const permission = canManage ? options.permission : 'readOnly'
    const candidates = await Promise.all(siblingCandidates(anchor).map(async ({ id, name, root }) => {
      const choice = projectChoice(root, projects)
      const scope = await resolveChoice(choice, 'manual', options, access)
      const linked = existing.has(root)
      if (!linked && overlapsProtectedRoot(root, this.store.directory, projects, existing))
        choice.denied = '与受保护的目录重叠'
      return { id, name, root, linked, reason: choice.denied,
        scope: scope.mode, permission: choice.viewOnly ? 'readOnly' as const : permission }
    }))
    const conversation = { ownerId: id, permission, checkout: { path: anchor, projectId: pid } }
    return { candidates, canManage, ...await this.preview(conversation, maps, access, false, options) }
  }

  async workspace(conversation: ModelRow, preferred: string | undefined, access: ScopeAccess, full: boolean) {
    const checkout = asObject(conversation.checkout)
    const pid = String(checkout.projectId ?? asObject(conversation.unavailableProject).id ?? '')
    const options = parseBotAssistantOptions(this.repository.assistantOptions(String(conversation.ownerId)))
    const rule = options.folders[pid]
    const related = !rule || (!rule.review && rule.mode === 'related')
    const legacy = full && rule?.mode === 'default' && !rule.review
    const anchor = typeof checkout.path === 'string' ? checkout.path : ''
    const maps: WorkspaceMap[] = []
    let homeUnavailable = false
    if (pid && !conversation.archived && !conversation.handoffSource && !conversation.handoffSummary && (related || legacy)) {
      await access(pid, 'read')
      const project = this.store.find('projects', pid)
      if (!project || project.disposition === 'archived' || (anchor && project.rootPath !== anchor))
        throw new WorkbenchError('CONCURRENT_CHANGE', '绑定工程目录已变化或已归档，请先核对。', 409)
      const discovered = await this.discover(conversation, preferred).catch(error => {
        // A broken pinned map cannot grant sibling access. Keep the pin for recovery,
        // and use only the independently registered checkout through the file tools.
        if (!(error instanceof WorkbenchError) || error.context?.reason !== 'pinnedHomeUnavailable' ||
            !anchor || !checkout.projectId || project.active !== true || (project.disposition ?? 'registered') !== 'registered') throw error
        const pinned = this.repository.selection(String(conversation.id))
        if (this.specGovernance.recordedHomes().some(home => home.scenarioMapDigest && home.root === pinned?.root)) throw error
        const local = localProjectMap(anchor, [project])
        if (pinned?.root !== anchor) local.members[0]!.readOnly = true
        try { this.specGovernance.assertProjectPreparation(anchor) }
        catch (cause) {
          if (!(cause instanceof WorkbenchError) || cause.code !== 'FORBIDDEN') throw cause
          local.members[0]!.readOnly = true
        }
        homeUnavailable = true
        return [local]
      })
      for (const map of discovered) {
        if (map.members.some(m => m.choices.some(c => c.root === project.rootPath && c.projectId === pid))) maps.push(map)
      }
      if (!homeUnavailable && related && anchor && project.disposition !== 'removed')
        attachSiblings(maps, anchor, rule?.siblings ?? [], this.store.rows('projects'), this.store.directory)
    } else if (!pid && full) {
      // Desktop Pi can also start directly from a selected or pinned Home, without an assistant binding.
      maps.push(...await this.discover(conversation, preferred))
    }
    const preview = await this.preview(conversation, maps, access, full, options, homeUnavailable)
    return { maps, preview: { ...preview, homeUnavailable }, fileOnly: !full || !!maps[0]?.localOnly }
  }

  private async preview(conversation: ModelRow, maps: WorkspaceMap[], access: ScopeAccess, full: boolean,
    options = parseBotAssistantOptions(this.repository.assistantOptions(String(conversation.ownerId))), homeUnavailable = false) {
    const snapshot = conversation.id && !homeUnavailable ? this.repository.selection(String(conversation.id)) : null
    const projectId = asObject(conversation.checkout).projectId
    const boundReadOnly = (homeUnavailable && !!maps[0]?.members[0]?.readOnly) ||
      (typeof projectId === 'string' && await access(projectId, 'write').then(() => false, () => true))
    const permission = boundReadOnly ? 'readOnly' : conversationPermission(conversation.permission, options.permission)
    const lastProject = typeof snapshot?.lastProject === 'string' ? snapshot.lastProject : null
    const worktrees = asObject(snapshot?.worktrees)
    const lastCheckout = lastProject ? worktrees[lastProject] ?? null : null
    const anchor = asObject(conversation.checkout)
    const sandboxMode = conversation.sandboxMode === 'required' ? 'required' : 'off'
    const homes = await Promise.all(maps.map(async map => {
      // Resolve the whole map first. A member may finish before the root's access check.
      const resolved = await Promise.all(map.members.map(async member => {
        const choices = await Promise.all(member.choices.map(async choice => {
          const source = choice.root === anchor.path ? 'project' : member.extra ?? 'home'
          const folder = await resolveChoice(choice, source, options, access)
          if (boundReadOnly || map.members.some(other => other.readOnly && other.choices.some(c => c.root === choice.root)))
            choice.viewOnly = true
          return { choice, source, folder }
        }))
        return { member, choices }
      }))
      const members = resolved.map(({ member, choices }) => {
        const selected = worktrees[member.key]
        const multiple = choices.filter(({ choice }) => !choice.denied).length > 1
        return { key: member.key, description: member.description, readOnly: member.readOnly, reason: member.reason,
          // Only the settings preview needs the label. Keep existing conversation scope digests stable.
          repositoryName: conversation.id ? undefined : member.repositoryName,
          choices: choices.map(({ choice, source, folder }) => ({
            root: choice.root, source, active: choice.active, projectId: choice.projectId, disposition: choice.disposition,
            updatedAt: choice.updatedAt, identity: choice.identity, denied: choice.denied, restored: this.restored(map, member, choice),
            ...(rootForRemovedMember(map, member, choice, anchor) ? { viaHomeRoot: true } : {}),
            scope: choice.denied ? 'blocked' as const : folder.mode, directories: Object.keys(folder.directories),
            permission: choice.viewOnly ? 'readOnly' as const : permission, pending: selected ? choice.root !== selected : multiple,
          })) }
      })
      return { id: map.id, name: map.name, localOnly: !!map.localOnly, members }
    }))
    const specQueries = full && maps.some(map => !map.localOnly)
    const terminal = specQueries && permission === 'fullAccess' && homeCommandAvailable(sandboxMode) &&
      homes.some(home => home.members.some(member => member.choices.some(choice =>
        choice.source !== 'manual' && choice.scope === 'default' && choice.permission === 'fullAccess' && !choice.pending)))
    const scopeVersion = sha256(JSON.stringify([anchor.projectId, options.folders[String(anchor.projectId)], permission,
      homes.map((home, i) => maps[i].productLayout ? { ...home,
        members: home.members.map(({ description, ...scope }) => scope) } : home), maps.map(m => m.members.map(member => member.fingerprint))]))
    return { lastProject, lastCheckout, homeCount: maps.length, terminal, specQueries, permission, homes, scopeVersion }
  }

  round(options: RoundOptions) {
    const { conversation, maps, emit, ask } = options
    const bound = asObject(conversation.checkout)
    const boundId = String(bound.projectId ?? asObject(conversation.unavailableProject).id ?? '')
    const originalRule = parseBotAssistantOptions(this.repository.assistantOptions(options.assistantId)).folders[boundId]
    const boundIdentity = bound.path && options.access
      ? maps.flatMap(map => map.members).flatMap(member => member.choices).find(choice => choice.root === bound.path)?.identity
        ?? folderIdentity(String(bound.path)) : undefined
    const convId = String(conversation.id)
    let verifyBound: (()=>Promise<void>) | undefined
    const selectedReads = new Map<string, SubagentScope>()
    const pathSelections = new Map<string, string>()
    const priorSelection = this.repository.selection(convId)
    const contextRead = new Map<string, string>()
    const rulesVersions = new Map<string, string | null>()
    const pages = new Map<string, PageLedger>()
    const searches = new Map<string, Map<string, string>>()
    const selectedForCommand = new Set<string>()
    const mode = { filesOnly: options.fileOnly, readOnly: options.accessMode === 'readOnly' }
    const writesApproved = new Map<string, boolean>()
    const declinedMembers = new Set<string>()
    let selectedMap = maps.length === 1 ? maps[0] : undefined
    let queue: Promise<unknown> = Promise.resolve()

    const askChoice = async (prompt: string, reason: string, choices: string[], signal: AbortSignal) => {
      const answer = await ask({ prompt, reason, options: choices }, signal)
      signal.throwIfAborted()
      if (!choices.includes(answer)) throw new WorkbenchError('INVALID_INPUT', '请从列出的选项中选择。', 400)
      return answer
    }

    const current = () => {
      const live = this.repository.conversation(convId)
      const actor = this.repository.assistant(options.assistantId)
      if (!live || live.archived || live.ownerId !== options.assistantId || !actor || actor.archived) {
        throw new WorkbenchError('FORBIDDEN', '当前助手会话已不可用。', 403)
      }
      const settings = parseBotAssistantOptions(this.repository.assistantOptions(options.assistantId))
      const liveRule = settings.folders[boundId]
      const boundProject = boundId ? this.store.find('projects', boundId) : null
      const stillRelated = (!originalRule || originalRule.mode === 'related') && (!liveRule || liveRule.mode === 'related' && !liveRule.review)
      if ((!stillRelated && JSON.stringify(liveRule) !== JSON.stringify(originalRule)) ||
          asObject(live.checkout).projectId !== bound.projectId ||
          (boundIdentity && (folderIdentity(String(bound.path)) !== boundIdentity ||
            !boundProject || boundProject.rootPath !== bound.path || boundProject.disposition === 'archived' ||
            (boundProject.disposition === 'removed' && maps.some(map => map.localOnly))))) {
        throw new WorkbenchError('CONCURRENT_CHANGE', '绑定工程或助手目录范围已变化，请重新核对。', 409)
      }
      return { settings, boundProject, permission: options.liveAccess() }
    }

    const ensureMap = async (signal: AbortSignal) => {
      if (!selectedMap) {
        const labels = maps.map((map, index) => (index + 1) + '. ' + map.name + ' · ' + map.root)
        const chosen = await askChoice('选择本次会话的 Home', '当前工程属于多个 Home，选择后将继续原任务。', labels, signal)
        selectedMap = maps[labels.indexOf(chosen)]
      }
      current()
      if (!selectedMap.localOnly && this.repository.selection(convId)?.homeId !== selectedMap.id) {
        this.repository.saveSelection(convId, { homeId: selectedMap.id, root: selectedMap.root })
      }
      return selectedMap
    }

    const specScope = async (map: WorkspaceMap, signal: AbortSignal) => {
      const verified = await Promise.all(map.members.flatMap(member => member.choices.map(async choice => {
        if (member.extra || choice.denied || !choice.projectId) return null
        try {
          await options.access?.(choice.projectId, 'read')
          await this.specGovernance.verifyBotHomeMember(map, member, choice.root)
          return choice
        } catch { return null }
      })))
      signal.throwIfAborted()
      const { settings } = current()
      const projects = this.store.rows('projects')
      return [...new Set(verified.flatMap(choice => {
        if (!choice?.projectId || !projects.some(p => p.id === choice.projectId && p.active === true
          && (p.disposition ?? 'registered') === 'registered' && p.rootPath === choice.root)) return []
        const folder = computeBotFolderScope(settings, choice.projectId, choice.root)
        if (folder.reason || folder.mode === 'blocked') return []
        return [choice.projectId]
      }))]
    }

    const run = async (raw: Record<string, unknown>, connection: AbortSignal, refreshRoot?:string, toolCallId?: string) => {
      const args = parseHomeInput(raw)
      const signal = AbortSignal.any([connection, options.signal])
      signal.throwIfAborted()
      current()
      if (options.fileOnly && !HOME_FILE_ACTIONS.some(action => action === args.action))
        throw new WorkbenchError('FORBIDDEN', '当前入口仅允许文件操作。' + homeActionHint(mode), 403)
      if (boundId) await options.access?.(boundId, 'read')
      const map = await ensureMap(signal)
      if (map.members.some(item => item.key === args.project && item.extra) && ['run', 'stop', 'spec_list', 'spec_request'].includes(args.action))
        throw new WorkbenchError('FORBIDDEN', '手动关联范围仅支持文件操作。', 403)
      if (args.action === 'spec_list' || args.action === 'spec_request') {
        let refreshError = false
        if (args.action === 'spec_list') {
          try { await this.specReads.syncTeam(true, signal) } catch { refreshError = true }
        }
        signal.throwIfAborted()
        const projectIds = await specScope(map, signal)
        const readAt = new Date().toISOString()
        if (args.action === 'spec_request') {
          if (!args.specId) throw new WorkbenchError('INVALID_INPUT', '请选择本 Home 中的 Spec。', 400)
          const spec = this.workbench.spec(args.specId)
          if (!projectIds.includes(String(spec.projectId)) || spec.active !== true) {
            throw new WorkbenchError('FORBIDDEN', '该 Spec 不在当前 Home 的可用范围内。', 403)
          }
          const detail = localReader(this.workbench, args.specId, new Set(projectIds))
          return { text: JSON.stringify({ ...detail, openHref: '#/specs/' + args.specId, source: '有权查阅的规格原文与证据', queriedAt: readAt }, null, 2) }
        }
        if (!projectIds.length) return { text: JSON.stringify({ readAt, home: map.name, total: 0, items: [], source: '工作台，有权查看的启用工程为空' }) }
        // Home queries may discover new files, but must not rewrite existing names or paths.
        const scans = await Promise.allSettled(projectIds.map(pid =>
          syncConventionalProjectSpecs(this.workbench, pid, signal, { discoveryOnly: true })))
        signal.throwIfAborted()
        const result = this.specReads.workItems({
          query: { entity: 'spec', q: args.query?.trim() ?? '', projectIds,
            specIds: [], activity: 'active', sourceProblemsOnly: false,
            sort: 'updatedDesc' },
          offset: args.offset ?? 0, limit: 30,
        })
        return { text: JSON.stringify({
          home: map.name, source: '工作台规格来源', readAt: result.readAt, total: result.total, coverage: result.coverage,
          nextOffset: (args.offset ?? 0) + result.items.length < result.total ? (args.offset ?? 0) + result.items.length : null,
          ...(refreshError ? { warning: '团队来源刷新失败，以下为工作台可读依据。' } : {}),
          ...(scans.some(scan => scan.status === 'rejected' || scan.value.warnings.length)
            ? { discoveryWarning: '部分规格来源待核对，请在工作台刷新。' } : {}),
          items: result.items.map(row => ({
            id: row.specId, title: row.title, project: row.projectName, openHref: '#/specs/' + row.specId,
            sourcePath: row.sourcePath, sourceProblem: row.sourceProblem,
          })),
        }, null, 2) }
      }

      const serviceKey = JSON.stringify([convId, map.id, args.project])
      if (args.action === 'stop') {
        const service = this.services.get(serviceKey)
        if (!service) throw new WorkbenchError('NOT_FOUND', '该会话在此成员仓没有运行中的本地服务。', 404)
        service.cancel.abort()
        return { text: JSON.stringify(await service.done) }
      }
      const member = resolveHomeMember(map, args.project, args.action)
      if (declinedMembers.has(member.key)) throw new WorkbenchError('CANCELED', '本轮已暂缓选择或恢复该工程，可继续处理其他成员。', 409)
      if (args.action === 'run' && args.background && this.services.has(serviceKey)) {
        throw new WorkbenchError('CONFLICT', '该成员已有运行中的本地服务。', 409)
      }
      const candidates = member.choices.filter(candidate => candidate.disposition !== 'archived' && !candidate.denied)
      if (!candidates.length) throw new WorkbenchError('NOT_READY', member.reason ?? member.choices[0]?.denied ?? '该工程已归档。', 503)
      const selection = this.repository.selection(convId)
      const selections = selection?.worktrees as Record<string, string> | undefined
      const savedChoice = pathSelections.get(member.key) ?? selections?.[member.key]
      let choice = candidates.find(candidate => candidate.root === savedChoice)
      if (!choice && !savedChoice && candidates.length === 1) choice = candidates[0]
      if (refreshRoot && (choice?.root!==refreshRoot || choice.disposition==='removed')) {
        throw new WorkbenchError('CONCURRENT_CHANGE','原工程检出或登记状态已变化。',409)
      }
      if (!choice) {
        const chosen = await askChoice('选择 ' + member.key + ' 的执行检出', savedChoice
          ? '原工作树已不可用。确认新的检出后将继续原任务。' : '多个工作树与地图匹配。请选择后继续原任务。',
        [...candidates.map(item => item.root), '暂不切换检出'], signal)
        if (chosen === '暂不切换检出') {
          declinedMembers.add(member.key)
          throw new WorkbenchError('CANCELED', '已保留原检出，可继续处理其他成员。', 409)
        }
        choice = candidates.find(item => item.root === chosen)!
      }
      const target = choice
      if (target.denied) throw new WorkbenchError('FORBIDDEN', target.denied, 403)
      const homeRoot = options.access && rootForRemovedMember(map, member, target, bound)
      const identity = target.identity ?? folderIdentity(target.root)
      const fileKey = (path: string) => member.key + '@' + identity.slice(0, 16) + '/' + path
      const checkIdentity = () => {
        if (folderIdentity(target.root) !== identity ||
            (member.extra === 'manual' && siblingAt(String(bound.path), member.description).id !== member.fingerprint))
          throw new WorkbenchError('CONCURRENT_CHANGE', '目录已替换，请重新选择。', 409)
      }
      const scope = () => {
        checkIdentity()
        const { settings, permission, boundProject } = current()
        if (homeRoot && (boundProject?.active !== true || (boundProject.disposition ?? 'registered') !== 'registered'))
          throw new WorkbenchError('CONCURRENT_CHANGE', 'Home 主仓登记已变化，请重新核对。', 409)
        const live = this.store.rows('projects').find(project => project.rootPath === target.root)
        if ((target.projectId !== live?.id || (member.extra && live?.disposition === 'removed')) || live?.disposition === 'archived' ||
          live?.disposition === 'removed' && (target.disposition !== 'removed' || target.updatedAt !== live.updatedAt)) {
          throw new WorkbenchError('FORBIDDEN', '工程登记身份已变化或工程已归档。', 403)
        }
        if (member.extra === 'manual' && (boundProject?.disposition === 'removed' ||
            !settings.folders[boundId]?.siblings?.some(item => item.id === member.fingerprint))) {
          throw new WorkbenchError('FORBIDDEN', '同级文件夹授权已撤销。', 403)
        }
        const folder = computeBotFolderScope(settings, String(live?.id ?? ''), target.root)
        if (folder.reason || folder.mode === 'blocked') throw new WorkbenchError('FORBIDDEN', folder.reason ?? '该成员已被排除。', 403)
        const needsRestore = live?.disposition === 'removed' && !homeRoot && !this.restored(map, member, target)
        return { needsRestore, folder, permission }
      }

      const authorize = async (writing = false) => {
        signal.throwIfAborted()
        if (boundId) await options.access?.(boundId, writing ? 'write' : 'read')
        await options.access?.(target.projectId, writing ? 'write' : 'read')
        if (homeRoot) await this.specGovernance.verifyBotHomeMember(map, homeRoot, map.root)
        if (!member.extra) await this.specGovernance.verifyBotHomeMember(map, member, target.root)
        if (member.extra === 'manual') {
          const liveMaps = await this.specGovernance.discoverBotHomeMaps(String(bound.path), undefined)
          if (overlapsProtectedRoot(target.root, this.store.directory, this.store.rows('projects'), mountedRoots(liveMaps)))
            throw new WorkbenchError('CONCURRENT_CHANGE', '目录已被工程或 Home 覆盖，请重新核对。', 409)
        }
        const state = scope()
        if (state.needsRestore) {
          throw new WorkbenchError('FORBIDDEN', '已移除的工程须在此 Home 恢复。', 403)
        }
        signal.throwIfAborted()
        return state
      }
      await options.access?.(target.projectId, 'read')
      const state = scope()
      if (state.needsRestore) {
        const confirm = '恢复到此 Home'
        const answer = await askChoice('将 ' + member.key + ' 恢复到 ' + map.name + '？', '该工程在全局已移除。恢复成功后只在此 Home 可用，保留全局移除状态。', [confirm, '暂不恢复'], signal)
        if (answer !== confirm) {
          declinedMembers.add(member.key)
          throw new WorkbenchError('CANCELED', '未恢复该工程，原任务可继续处理其他成员。', 409)
        }
        await this.specGovernance.verifyBotHomeMember(map, member, target.root)
        scope()
        signal.throwIfAborted()
        this.repository.restore(this.restoreId(map, member, target), {
          homeId: map.id, member: member.key, root: target.root, projectId: target.projectId ?? null,
        })
        emit('homeProjectRestored', { home: map.name, project: member.key, checkout: target.root })
      }

      await authorize()
      const plainDirectory = member.extra === 'manual' && !lstatSync(join(target.root, '.git'), { throwIfNoEntry: false })
      const checkout = plainDirectory ? null : await pinProjectCheckout(target.projectId ?? member.key, target.root)
      signal.throwIfAborted()
      const { folder, permission } = scope()
      pathSelections.set(member.key, target.root)
      const last = this.repository.selection(convId)
      const worktrees = last?.worktrees as Record<string, string> | undefined
      if (!map.localOnly && !member.extra && (last?.homeId !== map.id || last.lastProject !== member.key || worktrees?.[member.key] !== target.root)) {
        this.repository.saveSelection(convId, {
          homeId: map.id, root: map.root, lastProject: member.key, worktrees: { ...worktrees, [member.key]: target.root },
        })
      }
      const evidence = { home: map.name, project: member.key, projectId: target.projectId ?? null,
        checkout: target.root, identity, branch: checkout?.expectedBranch, head: checkout?.expectedHead }
      const effectiveSandboxMode = options.sandboxMode === 'required' ? 'required' : 'off'
      const canEdit = !target.viewOnly && !member.readOnly && permission !== 'readOnly'
      const canRun = !options.fileOnly && !member.extra && canEdit && permission === 'fullAccess' &&
        !target.allowedDirectories && folder.mode === 'default' && homeCommandAvailable(effectiveSandboxMode)
      const within = (dirs: string[], rel: string) => dirs.some(dir => rel === dir || rel.startsWith(dir + '/'))
      const allowed = (rel: string) => (!target.allowedDirectories || within(target.allowedDirectories, rel)) &&
        (folder.mode !== 'selected' || within(Object.keys(folder.directories), rel))
      const intersects = (dirs: string[], rel: string) => within(dirs, rel) || dirs.some(dir => dir.startsWith(rel + '/'))
      const mayDescend = (rel: string) => (!target.allowedDirectories || intersects(target.allowedDirectories, rel)) &&
        (folder.mode !== 'selected' || intersects(Object.keys(folder.directories), rel))
      const recheck = async (writing = false) => {
        const fresh = await authorize(writing)
        if (writing && fresh.permission === 'readOnly' || JSON.stringify(fresh.folder) !== JSON.stringify(folder)) {
          throw new WorkbenchError('FORBIDDEN', '成员权限已变化，请重新核对再继续。', 403)
        }
        if (!checkout) return
        const observed = await pinProjectCheckout(target.projectId ?? member.key, target.root)
        const gitDir = checkout.gitBaseline.gitDirIdentity
        const currentGitDir = observed.gitBaseline.gitDirIdentity
        if (observed.gitRoot !== checkout.gitRoot || observed.expectedHead !== checkout.expectedHead ||
          observed.expectedBranch !== checkout.expectedBranch || gitDir.volume !== currentGitDir.volume ||
          gitDir.index !== currentGitDir.index) {
          throw new WorkbenchError('CONCURRENT_CHANGE', '工程 Git 检出已变化，请重新选择成员后继续。', 409)
        }
        signal.throwIfAborted()
      }
      const acquire = () => {
        if (!options.claim) throw new WorkbenchError('NOT_READY', '工程写入占用服务不可用。', 503)
        return options.claim(target.root, 'Home · ' + member.key)
      }
      const checkoutKey = JSON.stringify([identity, checkout?.expectedHead, checkout?.expectedBranch])
      const ledgerKey = JSON.stringify([map.id, member.key, target.projectId, target.root, checkoutKey, folder, target.allowedDirectories])
      function rulesDigest() {
        if (!allowed('AGENTS.md')) return null
        try { return sha256(readLocal(join(target.root, 'AGENTS.md'), 524288)) }
        catch (error) { if (missing(error)) return null; throw error }
      }
      function verifyRules() {
        const digest = rulesVersions.get(ledgerKey)
        const progress = pages.get(ledgerKey)?.get('AGENTS.md')
        if (digest !== undefined && rulesDigest() === digest &&
            (digest === null || progress && progress.digest === digest && progress.through === progress.total)) return
        contextRead.delete(target.root)
        selectedForCommand.delete(target.root)
        selectedReads.delete(member.key)
        throw new WorkbenchError('CONCURRENT_CHANGE', '成员规则已变化，请重新 select 并核对完整 AGENTS.md。', 409)
      }
      if (target.root===bound.path && target.projectId===boundId) verifyBound=async()=>{
        const live=await authorize(true)
        verifyRules()
        if (live.permission==='readOnly' || target.viewOnly || member.readOnly)
          throw new WorkbenchError('FORBIDDEN','当前 Home 成员已不可写。',403)
      }
      const fileTool = async (action: string, input: Record<string, unknown>) => {
        let release: (() => void) | undefined
        const pageLedger = pages.get(ledgerKey) ?? new Map()
        pages.set(ledgerKey, pageLedger)
        const bridge = await startEditServer({
          homeFile: action === 'list_files' || action === 'read'
            ? { project: member.key, mayDescend, lineLimit: input === args ? args.limit : undefined } : undefined,
          isReadVisible: options.isReadVisible && (input => options.isReadVisible!({ ...input, path: fileKey(input.path), project: member.key })),
          pageLedger, pageScope: ledgerKey, resultBatch: options.resultBatch, getContextWatermark: options.getContextWatermark,
          searchVersions: searches.get(ledgerKey),
          verifyToolAccess: action === 'list_files' && input.inventory === true ? async () => recheck() : undefined,
          onContextExcerpt: event => emit('botContextExcerpt', { ...event, project: member.key, checkout: identity,
            ...(event.path ? { path: fileKey(event.path) } : {}) }),
          root: target.root, readOnly: !canEdit, allowedPath: allowed,
          allowRepoFactWrite: path => target.projectId === boundId && options.allowFact(target.root,path),
          skipUnchangedWrites: true,
          beforeWrite: async event => {
            // The file bridge has validated the relative path, edit and protected objects at this point.
            options.checkWrite(fileKey(event.path), event.currentDigest,target.root,event.path)
            const currentMode = writableAccess(options.liveAccess())
            if (currentMode === 'requestEdit' && options.allowFact(target.root,event.path)) {
              await options.approveFact(event,signal)
            } else if (currentMode === 'requestEdit') {
              if (!writesApproved.has(target.root)) {
                await recheck(true)
                const answer = await askChoice('允许本轮在 ' + basename(target.root) + ' 写入？',
                  '首个写入目标为 ' + target.root + '/' + event.path + '，批准仅对本轮此工程的授权范围有效。',
                  ['允许本轮写入', '拒绝此工程写入'], signal)
                writesApproved.set(target.root, answer === '允许本轮写入')
              }
              if (!writesApproved.get(target.root)) throw new WorkbenchError('FORBIDDEN', '本轮未获该工程的写入批准。', 403)
            }
            const claim = await acquire()
            release = () => claim.release()
            await recheck(true)
            if (writableAccess(options.liveAccess()) === 'requestEdit' && currentMode === 'fullAccess') {
              await options.approveFact(event, signal)
              await recheck(true)
            }
            options.checkWrite(fileKey(event.path), event.currentDigest,target.root,event.path)
            verifyRules()
          },
          onFileRead: async event => {
            await recheck()
            emit('agentFileRead', { ...evidence, ...event, receiptPath: fileKey(event.path) })
          },
          onFileWritten: event => options.fileWritten(fileKey(event.path), event, evidence, recheck),
          onFileWriteFailed: event => emit('agentFileWriteFailed', { ...evidence, ...event, receiptPath: fileKey(event.path) }),
        })
        try {
          bridge.arm()
          return await bridge.invoke!(action, input, signal, toolCallId)
        } finally {
          release?.()
          await bridge.close()
        }
      }

      if (contextRead.has(target.root) && contextRead.get(target.root) !== ledgerKey) {
        contextRead.delete(target.root)
        selectedForCommand.delete(target.root)
        writesApproved.delete(target.root)
      }
      const selectMember = async () => {
        const rules = allowed('AGENTS.md') && lstatSync(join(target.root, 'AGENTS.md'), { throwIfNoEntry: false })
          ? await fileTool('read', { path: 'AGENTS.md' }) : null
        if (rules?.structuredContent?.errorCode === 'budget_exhausted')
          throw new WorkbenchError('BUDGET_EXHAUSTED', '规则尚未读完，请整理上下文后从原位置继续。', 409)
        if (rules?.isError) throw new WorkbenchError('CONFLICT', '无法核对当前工程的 AGENTS.md，请检查文件后重新 select。', 409)
        const skills = !member.extra && target.projectId ? discoverAssistantSkillsWithContent(this.workbench,current().settings,
          target.projectId,target.root,'custom',folder,false,allowed)
          .filter(s=>s.projectId === target.projectId && s.enabled && s.available).map(s=>s.relPath) : []
        await recheck()
        const progress = pages.get(ledgerKey)?.get('AGENTS.md')
        const digest = rulesDigest()
        if ((rules && (!progress || progress.digest !== digest)) || (!rules && digest !== null))
          throw new WorkbenchError('CONCURRENT_CHANGE', '成员规则已变化，请重新 select。', 409)
        if (rules && progress && progress.through < progress.total) {
          contextRead.delete(target.root)
          selectedForCommand.delete(target.root)
          return memberSelection(options.resultBatch, { ...evidence, terminal: false, write: false, rules: rules.content[0]?.text,
            next: '规则未读完，请用 read 续读 AGENTS.md 到末尾，再 select 核对当前检出。' })
        }
        emit('homeProjectSelected', { ...evidence, terminal: canRun })
        rulesVersions.set(ledgerKey, digest)
        contextRead.set(target.root, ledgerKey)
        return memberSelection(options.resultBatch, { ...evidence, terminal: canRun, write: canEdit, skills,
          rules: rules?.content[0]?.text ?? null })
      }
      if (args.action === 'select') {
        selectedReads.delete(member.key)
        const text = await selectMember()
        if (!refreshRoot && contextRead.get(target.root) === ledgerKey) {
          const grant: SubagentScope = {
            root: target.root, allowedPath: allowed,
            verify: async () => {
              await recheck()
              verifyRules()
              if (selectedReads.get(member.key) !== grant || pathSelections.get(member.key) !== target.root)
                throw new WorkbenchError('CONCURRENT_CHANGE', '当前成员检出已变化。', 409)
            },
          }
          selectedReads.set(member.key, grant)
        }
        if (!refreshRoot && contextRead.has(target.root)) selectedForCommand.add(target.root)
        return { text }
      }
      const isWrite = args.action === 'write' || args.action === 'edit'
      if (isWrite && !canEdit) throw new WorkbenchError('FORBIDDEN', '该成员或会话为只读。', 403)
      const canRefresh = priorSelection?.homeId === map.id && asObject(priorSelection.worktrees)[member.key] === target.root
      if ((isWrite && !contextRead.has(target.root)) || (args.action === 'run' && !selectedForCommand.has(target.root))) {
        throw new WorkbenchError('CONFLICT', '本轮须先调用 ' + JSON.stringify({ action: 'select', project: member.key }) +
          ' 核对当前规则和检出。' + (isWrite ? '请再用 read 读取目标原文后编辑。' : ''), 409)
      }
      if (isWrite || args.action === 'run') verifyRules()
      if (args.action === 'run' && (!canRun || !args.argv)) {
        throw new WorkbenchError('FORBIDDEN', '请提供命令参数，并核对成员、权限与宿主终端能力。', 403)
      }
      const claim = args.action === 'run' ? await acquire() : null
      let transferClaim = false
      try {
        if (args.action === 'run') {
          const argv = args.argv!
          await recheck(true)
          verifyRules()
          const commandId = newId()
          emit('homeCommandStarted', { ...evidence, commandId, argv, background: args.background === true })
          const cancel = new AbortController()
          const commandSignal = args.background ? AbortSignal.any([signal, cancel.signal]) : signal
          let markStarted: () => void
          const started = new Promise<void>(resolve => { markStarted = resolve })
          const execution = runHomeCommand(target.root, argv, commandSignal, () => recheck(true), {
            onStarted: markStarted!,
            sandboxMode: effectiveSandboxMode,
            ...(args.background ? { timeoutMs: 30 * 60 * 1000 } : {}),
          }).then(result => {
            emit('homeCommandFinished', { ...evidence, commandId, argv, ...result })
            return { ...evidence, commandId, argv, ...result }
          }, (error: unknown) => {
            const reason = error instanceof WorkbenchError ? error.message : '命令启动或执行失败。'
            emit('homeCommandFinished', { ...evidence, commandId, argv, code: null, reason })
            return { ...evidence, commandId, argv, code: null, reason }
          })
          if (args.background) {
            transferClaim = true
            const done = execution.finally(() => {
              this.services.delete(serviceKey)
              claim?.release()
            })
            this.services.set(serviceKey, { cancel, done })
            const result = await Promise.race([done, started.then(async () => {
              await new Promise(resolve => setTimeout(resolve, 350))
              return { ...evidence, commandId, argv, status: 'running' as const }
            })])
            return { text: JSON.stringify(result, null, 2), isError: 'code' in result && result.code !== 0 }
          }
          const result = await execution
          return { text: JSON.stringify(result, null, 2), isError: result.code !== 0 }
        }
        await recheck()
        let result: { text: string, isError?: boolean, errorCode?: string }
        if (args.action === 'search') {
          const { text, hits } = await searchHomeFiles({
            root: target.root, path: args.path, query: args.query!, allowed, mayDescend, signal,
            batch: options.resultBatch, recheck, emit, toolCallId, project: member.key, checkout: identity,
          })
          searches.set(ledgerKey, hits)
          result = { text }
        } else {
          const response = await fileTool(args.action === 'list' ? 'list_files' : args.action,
            args.action === 'list' ? { dir: args.path, inventory: args.inventory } : args)
          if (!isWrite) await recheck()
          result = { text: response.content[0]?.text ?? '', isError: response.isError, errorCode: response.structuredContent?.errorCode }
        }
        // Refresh only the same authorized worktree. Terminal selection stays explicit.
        if (!result.isError && !isWrite && canEdit && !contextRead.has(target.root) && canRefresh) {
          const rules = await selectMember().catch(error => {
            if (error instanceof WorkbenchError && error.code === 'BUDGET_EXHAUSTED') return error.message
            throw error
          })
          const status = contextRead.has(target.root) ? '本轮已重新核对该工程的规则和检出。' : '工程规则尚未读完，不可执行写入。'
          return { ...result, memberContext: status + '\n' + rules }
        }
        return result
      } finally {
        if (!transferClaim) claim?.release()
      }
    }

    const invoke = (raw: Record<string, unknown>, signal: AbortSignal, toolCallId?: string) => {
      const next = queue.then(() => run(raw, signal, undefined, toolCallId)).catch((error: unknown) => ({
        text: error instanceof z.ZodError ? homeInputHint(error.issues[0]?.path[0]?.toString(), mode) :
          error instanceof WorkbenchError ? error.message : 'Home 操作失败，请核对检出或命令结果。',
        isError: true, errorCode: error instanceof z.ZodError ? 'invalid_input' : error instanceof WorkbenchError ? error.code.toLowerCase() : 'home_operation_failed',
      }))
      queue = next
      return next
    }
    return Object.assign(invoke, {
      selectedRead: (project: string) => selectedReads.get(project),
      async verifyBound() { await verifyBound?.() },
      async refreshBound() {
        if (!selectedMap || !priorSelection || priorSelection.homeId!==selectedMap.id || !bound.path) return
        const member = selectedMap.members.find(m=>!m.extra && asObject(priorSelection.worktrees)[m.key]===bound.path &&
          m.choices.some(c=>c.projectId===boundId && c.root===bound.path && !c.denied && c.disposition!=='removed'))
        if (!member) return
        const result=await run({action:'select',project:member.key},options.signal,String(bound.path))
        return result.text
      },
    })
  }
}
