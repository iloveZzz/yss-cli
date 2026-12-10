import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { startEditServer } from '../../agent-runtime/index.js'
import { computeBotFolderScope, parseBotAssistantOptions } from './admin/local-bots-admin.js'
import { homeCommandAvailable, pinProjectCheckout, runHomeCommand } from '../../execution-sandbox/index.js'
import { syncConventionalProjectSpecs, type BotHomeMap, type BotHomeMember, type SpecGovernanceRepository, type SpecReadModel, type Workbench } from '../../spec-governance/index.js'
import { limitBotPermission } from '../../../protocol/contracts/bot-access.js'
import { identifier, sha256, WorkbenchError } from '../../../protocol.js'
import { newId, type ModelRow } from '../../../store.js'
import { BotHomeWorkspaceRepository } from '../infrastructure/home-workspace-repository.js'

type Choice = BotHomeMember['choices'][number]
type Ask = (input: { prompt: string, reason: string, options: string[] }, signal: AbortSignal) => Promise<string>
type Claim = (root: string, title: string) => Promise<{ release: () => void }> | { release: () => void }

const argsSchema = z.object({
  action: z.enum(['select', 'list', 'read', 'edit', 'write', 'run', 'stop', 'spec_list', 'spec_request']),
  project: z.string().trim().min(1).max(128).optional(),
  path: z.string().max(4096).optional(),
  oldText: z.string().max(524288).optional(),
  newText: z.string().max(524288).optional(),
  content: z.string().max(524288).optional(),
  argv: z.array(z.string().max(4096).refine(value => !value.includes('\0'))).min(1).max(64).optional(),
  background: z.boolean().optional(),
  specId: identifier.optional(),
  offset: z.number().int().min(0).max(20000).optional(),
  query: z.string().trim().max(256).optional(),
}).strict()

type RoundOptions = {
  conversation: ModelRow
  assistantId: string
  maps: BotHomeMap[]
  sandboxMode?: 'off' | 'required'
  ask: Ask
  claim?: Claim
  signal: AbortSignal
  emit: (kind: string, payload: ModelRow) => void
}

export class BotHomeService {
  private readonly repository: BotHomeWorkspaceRepository
  private readonly services = new Map<string, { cancel: AbortController, done: Promise<unknown> }>()

  async close() {
    const services = [...this.services.values()]
    for (const service of services) service.cancel.abort()
    await Promise.allSettled(services.map(service => service.done))
  }

  constructor(
    private readonly workbench: Workbench,
    private readonly specReads: SpecReadModel,
    private readonly specGovernance: Pick<SpecGovernanceRepository, 'recordedHomes' | 'discoverBotHomeMaps' | 'verifyBotHomeMember'>,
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
      throw new WorkbenchError('CONFLICT', '当前会话的 Home 检出不可用，请核对地图或工程。', 409)
    }
    const match = !retained && preferred && maps.find(map => map.id === preferred)
    return match ? [match] : maps
  }

  private restoreId(map: BotHomeMap, member: BotHomeMember, choice: Choice) {
    return sha256(JSON.stringify([map.id, member.fingerprint, choice.root, choice.projectId, choice.updatedAt]))
  }

  private restored(map: BotHomeMap, member: BotHomeMember, choice: Choice) {
    return this.repository.restored(this.restoreId(map, member, choice))
  }

  preview(conversation: ModelRow, maps: BotHomeMap[]) {
    const snapshot = this.repository.selection(String(conversation.id))
    const options = parseBotAssistantOptions(this.repository.assistantOptions(String(conversation.ownerId)))
    const permission = limitBotPermission(conversation.permission, options.permission)
    const lastProject = typeof snapshot?.lastProject === 'string' ? snapshot.lastProject : null
    const lastCheckout = lastProject ? (snapshot?.worktrees as Record<string, string> | undefined)?.[lastProject] ?? null : null
    const sandboxMode = conversation.sandboxMode === 'required' ? 'required' : 'off'
    return {
      lastProject, lastCheckout,
      homeCount: maps.length,
      terminal: permission === 'fullAccess' && homeCommandAvailable(sandboxMode),
      permission,
      homes: maps.map(map => ({ id: map.id, name: map.name, members: map.members.map(member => ({
        key: member.key, description: member.description, readOnly: member.readOnly, reason: member.reason,
        choices: member.choices.map(choice => {
          const folder = computeBotFolderScope(options, choice.projectId ?? '', choice.root)
          return { ...choice, restored: this.restored(map, member, choice), scope: folder.reason ? 'blocked' as const : folder.mode }
        }),
      })) })),
    }
  }

  round(options: RoundOptions) {
    const { conversation, maps, emit, ask } = options
    const convId = String(conversation.id)
    const pathSelections = new Map<string, string>()
    const contextRead = new Set<string>()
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
      return { settings, permission: limitBotPermission(live.permission, settings.permission) }
    }

    const ensureMap = async (signal: AbortSignal) => {
      if (!selectedMap) {
        const labels = maps.map((map, index) => (index + 1) + '. ' + map.name + ' · ' + map.root)
        const chosen = await askChoice('选择本次会话的 Home', '当前工程属于多个 Home，选择后将继续原任务。', labels, signal)
        selectedMap = maps[labels.indexOf(chosen)]
      }
      current()
      if (this.repository.selection(convId)?.homeId !== selectedMap.id) {
        this.repository.saveSelection(convId, { homeId: selectedMap.id, root: selectedMap.root })
      }
      return selectedMap
    }

    const specScope = async (map: BotHomeMap, signal: AbortSignal) => {
      const verified = await Promise.all(map.members.flatMap(member => member.choices.map(async choice => {
        if (!choice.projectId) return null
        try {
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

    const run = async (raw: Record<string, unknown>, connection: AbortSignal) => {
      const args = argsSchema.parse(raw)
      const signal = AbortSignal.any([connection, options.signal])
      signal.throwIfAborted()
      current()
      const map = await ensureMap(signal)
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
          const detail = this.workbench.requestMaterial(args.specId)
          return { text: JSON.stringify({ ...detail, openHref: '#/specs/' + args.specId, source: '工作台当前续办材料', queriedAt: readAt }, null, 2) }
        }
        if (!projectIds.length) return { text: JSON.stringify({ readAt, home: map.name, total: 0, items: [], source: '工作台，有权查看的启用工程为空' }) }
        await Promise.all(projectIds.map(pid => syncConventionalProjectSpecs(this.workbench, pid, signal, { force: true })))
        signal.throwIfAborted()
        const result = this.specReads.workItems({
          query: { entity: 'spec', progressBasis: 'effective', q: args.query ?? '', projectIds,
            specIds: [], stages: [], statuses: [], activity: 'active', includeClosed: false, sourceProblemsOnly: false,
            sort: 'updatedDesc' },
          offset: args.offset ?? 0, limit: 30,
        })
        return { text: JSON.stringify({
          home: map.name, source: '工作台有效进度', readAt: result.readAt, total: result.total, coverage: result.coverage,
          nextOffset: (args.offset ?? 0) + result.items.length < result.total ? (args.offset ?? 0) + result.items.length : null,
          ...(refreshError ? { warning: '团队进度刷新失败，以下为工作台可读依据。' } : {}),
          items: result.items.map(row => ({
            id: row.specId, title: row.title, project: row.projectName, personalStatus: row.status, openHref: '#/specs/' + row.specId,
            contentStatus: row.contentStatus, effectiveProgress: row.progress, goalState: row.goalState, sourceProblem: row.sourceProblem,
            verificationReason: row.verificationReason, needsReconfirmation: row.needsReconfirmation,
            nextAction: row.nextAction,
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
      const member = map.members.find(candidate => candidate.key === args.project)
      if (!member) {
        const availableKeys = map.members.map(candidate => candidate.key).join('、')
        throw new WorkbenchError(
          'INVALID_INPUT',
          availableKeys
            ? `请传 project 参数指定当前 Home 地图中的成员标识（可用成员：${availableKeys}）。`
            : '请使用当前 Home 地图中的成员标识。',
          400,
        )
      }
      if (declinedMembers.has(member.key)) throw new WorkbenchError('CANCELED', '本轮已暂缓选择或恢复该工程，可继续处理其他成员。', 409)
      if (args.action === 'run' && args.background && this.services.has(serviceKey)) {
        throw new WorkbenchError('CONFLICT', '该成员已有运行中的本地服务。', 409)
      }
      const candidates = member.choices.filter(candidate => candidate.disposition !== 'archived')
      if (!candidates.length) throw new WorkbenchError('NOT_READY', member.reason ?? '该工程已归档。', 503)
      const selection = this.repository.selection(convId)
      const selections = selection?.worktrees as Record<string, string> | undefined
      const savedChoice = pathSelections.get(member.key) ?? selections?.[member.key]
      let choice = candidates.find(candidate => candidate.root === savedChoice)
      if (!choice && !savedChoice && candidates.length === 1) choice = candidates[0]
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
      const scope = () => {
        const live = this.store.rows('projects').find(project => project.rootPath === target.root)
        if ((target.projectId !== undefined && target.projectId !== live?.id) || live?.disposition === 'archived' ||
          live?.disposition === 'removed' && (target.disposition !== 'removed' || target.updatedAt !== live.updatedAt)) {
          throw new WorkbenchError('FORBIDDEN', '工程登记身份已变化或工程已归档。', 403)
        }
        const { settings, permission } = current()
        const folder = computeBotFolderScope(settings, String(live?.id ?? ''), target.root)
        if (folder.reason || folder.mode === 'blocked') throw new WorkbenchError('FORBIDDEN', folder.reason ?? '该成员已被排除。', 403)
        return { live, folder, permission }
      }

      const authorize = async () => {
        signal.throwIfAborted()
        await this.specGovernance.verifyBotHomeMember(map, member, target.root)
        const state = scope()
        if (state.live?.disposition === 'removed' && !this.restored(map, member, target)) {
          throw new WorkbenchError('FORBIDDEN', '已移除的工程须在此 Home 恢复。', 403)
        }
        signal.throwIfAborted()
        return state
      }
      const state = scope()
      if (state.live?.disposition === 'removed' && !this.restored(map, member, target)) {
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
      const checkout = await pinProjectCheckout(target.projectId ?? member.key, target.root)
      signal.throwIfAborted()
      const { folder, permission } = scope()
      pathSelections.set(member.key, target.root)
      const last = this.repository.selection(convId)
      const worktrees = last?.worktrees as Record<string, string> | undefined
      if (last?.homeId !== map.id || last.lastProject !== member.key || worktrees?.[member.key] !== target.root) {
        this.repository.saveSelection(convId, {
          homeId: map.id, root: map.root, lastProject: member.key, worktrees: { ...worktrees, [member.key]: target.root },
        })
      }
      const evidence = { home: map.name, project: member.key, projectId: target.projectId ?? null,
        checkout: target.root, branch: checkout.expectedBranch, head: checkout.expectedHead }
      const effectiveSandboxMode = options.sandboxMode === 'required' ? 'required' : 'off'
      const canEdit = !member.readOnly && permission !== 'readOnly'
      const canRun = !member.readOnly && permission === 'fullAccess' && folder.mode === 'default' && homeCommandAvailable(effectiveSandboxMode)
      const allowed = (rel: string) => folder.mode !== 'selected' || Object.keys(folder.directories)
        .some(dir => rel === dir || rel.startsWith(dir + '/'))
      const recheck = async () => {
        const fresh = await authorize()
        if (fresh.permission !== permission || JSON.stringify(fresh.folder) !== JSON.stringify(folder)) {
          throw new WorkbenchError('FORBIDDEN', '成员权限已变化，请重新核对再继续。', 403)
        }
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
      const fileTool = async (action: string, input: Record<string, unknown>) => {
        const bridge = await startEditServer({
          root: target.root, readOnly: !canEdit, allowedPath: allowed,
          beforeWrite: recheck,
          onFileRead: event => emit('agentFileRead', { ...evidence, ...event }),
          onFileWritten: event => emit('agentFileWritten', {
            ...evidence, path: event.path, beforeDigest: event.beforeDigest, afterDigest: event.afterDigest,
            bytesWritten: event.bytesWritten, mode: event.mode,
          }),
          onFileWriteFailed: event => emit('agentFileWriteFailed', { ...evidence, ...event }),
        })
        try {
          bridge.arm()
          return await bridge.invoke!(action, input, signal)
        } finally { await bridge.close() }
      }

      if (args.action === 'select') {
        contextRead.add(target.root)
        emit('homeProjectSelected', { ...evidence, terminal: canRun })
        const rules = allowed('AGENTS.md') ? await fileTool('read', { path: 'AGENTS.md' }).catch(() => null) : null
        let skills: string[] = []
        try {
          skills = readdirSync(join(target.root, '.agents', 'skills'), { withFileTypes: true })
            .filter(entry => entry.isDirectory() && allowed('.agents/skills/' + entry.name + '/SKILL.md'))
            .slice(0, 80).map(entry => '.agents/skills/' + entry.name + '/SKILL.md')
        } catch { /* Some repositories have no project skills. */ }
        return { text: JSON.stringify({ ...evidence, terminal: canRun, write: canEdit, skills,
          rules: rules?.content[0]?.text?.slice(0, 24000) ?? null }, null, 2) }
      }
      const isWrite = args.action === 'write' || args.action === 'edit'
      if ((isWrite || args.action === 'run') && !contextRead.has(target.root)) {
        throw new WorkbenchError('CONFLICT', '请先用 select 读取该成员仓的规则和检出，再执行命令或编辑。', 409)
      }
      if (isWrite && !canEdit) throw new WorkbenchError('FORBIDDEN', '该成员或会话为只读。', 403)
      if (args.action === 'run' && (!canRun || !args.argv)) {
        throw new WorkbenchError('FORBIDDEN', '请提供命令参数，并核对成员、权限与宿主终端能力。', 403)
      }
      if (isWrite && permission === 'requestEdit') {
        if (!writesApproved.has(target.root)) {
          const answer = await askChoice('允许本轮在 ' + member.key + ' 写入？',
            '首个写入目标为 ' + args.path + '，批准后本轮在该检出的已授权目录内可继续写入。',
            ['允许本轮写入', '继续只读'], signal)
          writesApproved.set(target.root, answer === '允许本轮写入')
        }
        if (!writesApproved.get(target.root)) throw new WorkbenchError('FORBIDDEN', '本轮未获该成员仓的写入批准。', 403)
      }
      const needsClaim = isWrite || args.action === 'run'
      if (needsClaim && !options.claim) throw new WorkbenchError('NOT_READY', '工程写入占用服务不可用。', 503)
      const claim = needsClaim ? await options.claim!(target.root, 'Home · ' + member.key) : null
      let transferClaim = false
      try {
        if (args.action === 'run') {
          const argv = args.argv!
          await recheck()
          const commandId = newId()
          emit('homeCommandStarted', { ...evidence, commandId, argv, background: args.background === true })
          const cancel = new AbortController()
          const commandSignal = args.background ? AbortSignal.any([signal, cancel.signal]) : signal
          let markStarted: () => void
          const started = new Promise<void>(resolve => { markStarted = resolve })
          const execution = runHomeCommand(target.root, argv, commandSignal, recheck, {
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
        const result = await fileTool(args.action === 'list' ? 'list_files' : args.action,
          args.action === 'list' ? { dir: args.path } : args)
        return { text: result.content[0]?.text ?? '', isError: result.isError, errorCode: result.structuredContent?.errorCode }
      } finally {
        if (!transferClaim) claim?.release()
      }
    }

    return (raw: Record<string, unknown>, signal: AbortSignal) => {
      const next = queue.then(() => run(raw, signal)).catch((error: unknown) => ({
        text: error instanceof z.ZodError ? 'Home 工具参数无效。' :
          error instanceof WorkbenchError ? error.message : 'Home 操作失败，请核对检出或命令结果。',
        isError: true, errorCode: error instanceof WorkbenchError ? error.code.toLowerCase() : 'home_operation_failed',
      }))
      queue = next
      return next
    }
  }
}
