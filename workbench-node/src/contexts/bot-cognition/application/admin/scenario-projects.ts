import { runtimeInputSchema } from '../../domain/setup-schema.js'
import { basename, dirname, join, resolve } from 'node:path'
import { z } from 'zod'
import { identifier, opaqueId, WorkbenchError } from '../../../../protocol.js'
import { newId, type ModelRow } from '../../../../store.js'
import { findSetupScenarioPreset } from '../../../../protocol/contracts/bot-setup-scenarios.js'
import type { ProjectPreparation } from '../../../../protocol/contracts/bot-project-preparation.js'
import type { LocalBotsAdminContext } from './admin-types-and-options.js'
import type { SpecGovernanceRepository } from '../../../spec-governance/index.js'
import { inspectProjectGit } from '../../../execution-sandbox/index.js'
import { directoryPin, generatedSnapshot, installedProfile, rejectHome, specDirectories } from './channel-home-files.js'
import { productFields, ProjectOperations, homeTargets, projectStage, type ProjectEntry, type Services, type Access } from './project-operations.js'
import { checkProjectPaths, type CheckOptions } from './project-path-check.js'
import { describeProjects } from './project-inspection.js'

const group = 'channel-rnd-delivery'
const order = ['spec', 'backend', 'frontend']
const recordKind = 'botProjectPreparation'
const selection = z.strictObject({ setupSessionId: opaqueId, scenarioId: identifier })
const target = z.strictObject({
  role: z.enum(['spec', 'backend', 'frontend', 'test', 'review', 'maintain', 'deploy']),
  root: z.string().trim().min(1).max(4096),
  entryId: z
    .string()
    .trim()
    .min(1)
    .max(128)
    .regex(/^[\p{L}\p{N}_.-]+$/u),
  kind: z.enum(['new', 'reuse', 'git']),
  installSkills: z.boolean().optional(),
  commit: z.boolean().optional(),
  fillMode: z.enum(['shared', 'manual']).optional(),
})
const request = selection.extend({
  name: z
    .string()
    .trim()
    .min(1)
    .max(96)
    .regex(/^[\p{L}\p{N} _.-]+$/u),
  sharedParent: z.string().trim().max(4096).optional(),
  targets: z.array(target).min(1).max(3),
  ...productFields,
  backend: z.enum(['none', 'ddd7', 'ddd', 'mvc']).optional(),
  frontendVue: z.boolean().optional(),
  basePackage: z.string().trim().max(150).optional(),
  groupId: z.string().trim().max(150).optional(),
  recipeId: z.string().trim().max(150).optional(),
})
// Store only displayable choices. A saved proposal never grants project, runtime or write authority.
const choices = z.strictObject({ commits:z.array(z.string()).max(3),verify:z.enum(['build','start']).optional() }).optional()
const proposal = z.strictObject({
  choices,
  id: opaqueId,
  revision: z.int().nonnegative(),
  config: z
    .strictObject({
      customName: z.string().trim().max(128).optional(),
      runtime: runtimeInputSchema.optional(),
      memberOverrides: z.record(identifier, z.string().trim().max(128)).optional(),
      memberRuntimes: z.record(identifier, runtimeInputSchema).optional(),
      channelAccess: z.enum(['readOnly','requestEdit','fullAccess']).optional(),
      memberPermissions: z.record(identifier, z.enum(['readOnly', 'requestEdit', 'fullAccess'])).optional(),
      coordinatorRole: identifier.optional(),
      defaultRole: identifier.optional(),
      starterCaseId: identifier.optional(),
    })
    .refine((config) => JSON.stringify(config).length <= 16384),
})
const advance = z.strictObject({ id: opaqueId, revision: z.int().nonnegative(), confirm: z.literal(true),
  choices,
  usePrepared:z.literal(true).optional() })
type Task = Omit<ProjectPreparation, 'entries' | 'recovery'> & {
  entries: ProjectEntry[]
  mapDigest: string
  directories: string[]
  updatedAt?: string
  recovery?: { role: string; previewId?: string; transactionId?: string; operations?: number; jobId?: string }
}
function response(task: Task): ProjectPreparation {
  const showFiles = task.status === 'preview' || task.status === 'confirmSkills'
  const { id, revision, status, input, proposal, createdAt, homeId, mapFile, createMap, directories, error } =
    task
  return {
    id,
    revision,
    status,
    input,
    proposal,
    createdAt,
    homeId,
    localState: task.localState,
    mapFile,
    createMap,
    directories,
    error,
    recoveryPending: task.recoveryPending,
    entries: task.entries.map((row) => ({
      stage: projectStage(row),
      validation: row.validation,
      current: row.current, initial: row.initial, additions: row.additions,
      role: row.role,
      entryId: row.entryId,
      rootPath: row.rootPath,
      projectId: row.projectId,
      operation: row.operation,
      count: row.count,
      skillCount: row.skillCount,
      files: showFiles ? row.files : undefined,
      jobId: row.skillJobId ?? row.jobId,
      done: row.done,
      originalHead: row.originalHead,
      commitSha: row.commitSha,
      installSkills: row.installSkills,
      uncommitted: row.uncommitted,
    })),
  }
}

export class ScenarioProjects {
  private readonly active = new Set<string>()
  private readonly projects: ProjectOperations
  readonly describe = describeProjects
  constructor(private ctx: LocalBotsAdminContext) {
    this.projects = new ProjectOperations(ctx)
  }

  checkPaths(input: unknown, options: CheckOptions) {
    return checkProjectPaths(this.ctx, this.projects, input, options)
  }

  private save(task: Task) {
    task.updatedAt = new Date().toISOString()
    this.ctx.directoryRepo.save(recordKind, task.id, task)
  }

  private load(id: string, session: string) {
    const task = this.ctx.directoryRepo.findForWrite(recordKind, opaqueId.parse(id)) as Task | null
    if (!task || task.input.setupSessionId !== session) rejectHome('搭建会话已变化，请核对原工程准备记录。')
    return task
  }

  private async preview(raw: unknown, services: Services, access: Access, signal: AbortSignal, session: string) {
    const input: ProjectPreparation['input'] = request.parse(raw)
    const scenario = findSetupScenarioPreset(input.scenarioId)
    if (!scenario || input.setupSessionId !== session) rejectHome('场景或搭建会话已变化。')
    const channel = input.scenarioId === group
    const roles = input.targets.map((t) => t.role)
    if (
      channel
        ? !roles.includes('spec') || roles.some((r) => !order.includes(r)) || new Set(roles).size !== roles.length
        : scenario.kind !== 'assistant' ||
          roles.length !== 1 ||
          roles[0] !== scenario.cliProfile ||
          (scenario.id === 'spec-reviewer' && input.targets[0].kind === 'new')
    )
      rejectHome('工程类型与所选场景不匹配。')
    input.targets.sort((a, b) => order.indexOf(a.role) - order.indexOf(b.role))
    if (channel && input.targets[0].kind === 'new') {
      input.layout = 'product'
      for (const target of input.targets) {
        const expected = input.projectKey + '-' + target.role
        if (target.kind === 'new') {
          if (basename(target.root) !== expected) rejectHome('工程目录名应为 ' + expected + '，请核对目标位置。')
          if (target.fillMode === 'shared' && (!input.sharedParent ||
            resolve(target.root) !== join(input.sharedParent, input.projectKey!, expected)))
            rejectHome('产品目录与工程位置不一致，请刷新后重新预览。')
        }
        target.entryId = expected
      }
    }
    const {entries,map}=channel ? await this.projects.planHome(input,services,access,signal)
      : {entries:await this.projects.plan(input,services,access,signal),map:undefined}
    const task: Task = {
      id: newId(),
      revision: 0,
      status: 'preview',
      createdAt: new Date().toISOString(),
      input,
      entries,
      localState: channel && input.localBinding ? 'pending' : undefined,
      mapFile: map?.sourcePath,
      createMap: map?.create,
      mapDigest: map?.digest ?? '',
      directories: channel && (entries[0].mode==='new' || input.fillMissing) ? specDirectories(entries[0].rootPath, input.layout === 'product') : [],
    }
    services.active()
    if (signal.aborted) signal.throwIfAborted()
    this.save(task)
    return response(task)
  }

  async command(
    action: string,
    raw: unknown,
    services: Services,
    access: Access,
    signal: AbortSignal,
    current: () => string,
  ) {
    const session = current()
    if (action === 'preview') return this.preview(raw, services, access, signal, session)
    if (action === 'latest') {
      const input = selection.parse(raw)
      if (session !== input.setupSessionId) rejectHome('搭建会话已变化。')
      const records = (this.ctx.directoryRepo.list(recordKind) as Task[])
        .filter((t) => t.input.setupSessionId === session && t.input.scenarioId === input.scenarioId)
        .sort((a, b) => (b.updatedAt ?? b.createdAt).localeCompare(a.updatedAt ?? a.createdAt))
      // An exploratory preview must not hide the last explicit save or running operation.
      const task = records.find((t) => t.status !== 'preview' || t.proposal) ?? records[0]
      if (!task) return null
      if (
        task?.status === 'completed' &&
        this.ctx.directoryRepo
          .list('botSetupProposal')
          .some((p) => (p.scenarioRequest as ModelRow | undefined)?.preparationId === task.id && p.status === 'applied')
      ) {
        const newer = records[0]
        if (!newer || newer === task) return null
        for (const row of newer.entries) await this.projects.authorize(row.rootPath, access, row.projectId)
        this.projects.holdUnverified(newer)
        return response(newer)
      }
      for (const row of task.entries) await this.projects.authorize(row.rootPath, access, row.projectId)
      this.projects.holdUnverified(task)
      return response(task)
    }
    const command = action === 'proposal' ? proposal.parse(raw) : advance.parse(raw)
    const task = this.load(command.id, session)
    if (this.active.has(session)) throw new WorkbenchError('LOCKED', '该会话正在准备工程，请稍后继续。', 409)
    this.active.add(session)
    const guard = () => {
      services.active()
      if (current() !== session) rejectHome('搭建会话已变化，请重新核对。')
    }
    try {
      for (const row of task.entries) await this.projects.authorize(row.rootPath, access, row.projectId)
      guard()
      const currentRevision = task.revision === command.revision && task.status !== 'completed'
      if (this.projects.holdUnverified(task, currentRevision ? () => this.save(task) : undefined) || !currentRevision)
        return response(task)
      if (action === 'preview-recovery') rejectHome('请在「工程维护」中单独预览并确认当前事务。')
      if(command.choices) {
        if(task.status!=='preview') rejectHome('仅预览时可更改提交和验证范围。')
        const {commits,verify}=command.choices
        if(commits.some(role=>!task.entries.some(e=>e.role===role && e.mode==='new' && e.expectedFiles && !e.done)))rejectHome('此工程不允许提交。')
        for(const e of task.entries)if(!e.done && e.mode==='new'){
          e.commit=commits.includes(e.role)
          task.input.targets.find(t=>t.role===e.role)!.commit=e.commit
        }
        task.input.verify=verify
      }
      if(task.status==='preview' && task.input.verify && task.entries.some(e=>e.operation.startsWith('scaffold')&&!e.expectedFiles))
        rejectHome('缺少可核验的源码清单，请重新预览。')
      if ('config' in command) {
        if (task.status !== 'preview') rejectHome('已开始执行的工程准备不能改为提案。')
        task.proposal = command.config
        task.revision++
        this.save(task)
        return response(task)
      }
      const row = task.entries.find((e) => !e.done)
      if (task.status === 'preview') {
        for (const e of task.entries) if (!e.done) await this.projects.unchanged(e)
        this.assertMap(task, services.governance)
        await this.projects.prepareProduct(task, services, access, signal, guard, () => this.save(task))
      }
      if (row && task.status === 'blocked' && (await this.projects.retry(task, row, services, access, signal))) {
        guard()
        task.revision++
        this.save(task)
        return response(task)
      }
      if (row && task.status === 'running' && this.projects.inProgress(row)) return response(task)
      task.revision++
      task.status = 'running'
      delete task.error
      try {
        if (row) {
          this.save(task)
          await this.projects.step(task, row, services, access, signal, guard, () => this.save(task))
        } else await this.finish(task, services, access, guard, signal, command.usePrepared)
      } catch (cause) {
        if (cause instanceof WorkbenchError && cause.status === 403) throw cause
        task.status = 'blocked'
        task.error =
          cause instanceof WorkbenchError ? cause.message : '工程准备中断，请检查目录和工作台作业，已生成的文件会保留。'
      }
      this.save(task)
      return response(task)
    } finally {
      this.active.delete(session)
    }
  }

  private assertMap(task: Task, governance: SpecGovernanceRepository) {
    if (
      task.input.scenarioId === group &&
      governance.channelMapPreview(homeTargets(task.entries), task.input.name).digest !== task.mapDigest
    )
      rejectHome('仓库地图或本机绑定已变化，请重新预览。')
  }

  private async verify(task: Task, governance: SpecGovernanceRepository, access: Access) {
    const completedProduct = task.status === 'completed' && task.input.layout === 'product'
    const seen = new Set<string>()
    for (const row of task.entries) {
      const root = row.rootPath
      await this.projects.authorize(root, access, row.projectId)
      await this.projects.verifyChannelParent(row,access)
      governance.assertProjectPreparation(root)
      if (
        !row.done ||
        directoryPin(root) !== row.pin ||
        directoryPin(dirname(root)) !== row.parent ||
        installedProfile(root, row.role) !== row.receipt
      )
        rejectHome('工程目录或收据已变化。')
      const git = await inspectProjectGit(root, true)
      const identity=JSON.stringify([git.repositoryKey,row.subpath])
      if (
        git.status !== 'ready' ||
        git.parentRoot!==row.sharedRoot ||
        !git.repositoryKey ||
        seen.has(identity) ||
        git.repositoryKey !== row.repositoryKey ||
        (!completedProduct && git.digest !== row.git && (!row.pendingCommit || row.pendingCommit !== git.head))
      )
        rejectHome('Git 基线或身份已变化，请重新核对。')
      seen.add(identity)
      if (!completedProduct && row.mode === 'new') generatedSnapshot(row)
    }
    if (!completedProduct) this.assertMap(task, governance)
    if (task.homeId) {
      const spec = task.entries[0]
      const maps = await governance.discoverBotHomeMaps(spec.rootPath, undefined)
      const map = maps.find((m) => m.root === spec.rootPath && m.sourcePath === task.mapFile)
      if (completedProduct && (!map?.productLayout || map.members.length !== task.entries.length))
        rejectHome('Home 工程、检出或权限已变化，请核对地图与本机绑定。')
      for (const row of task.entries) {
        const member = map?.members.find((m) => m.key === row.entryId)
        if (
          !map ||
          !member ||
          member.readOnly ||
          !member.choices.some((c) => c.active && c.projectId === row.projectId && c.root === row.rootPath)
        )
          rejectHome('Home 成员绑定与本次准备不一致。')
        await governance.verifyBotHomeMember(map, member, row.rootPath)
      }
    }
  }

  private async finish(task: Task, services: Services, access: Access, guard: () => void,signal:AbortSignal,usePrepared?:boolean) {
    this.projects.resumeHome(task, task.input.name, services.governance)
    await this.verify(task, services.governance, access)
    guard()
    if (task.input.scenarioId === group && !task.homeId) {
      await this.projects.bindHome(task, task.input.name, services, guard, () => this.save(task))
      return
    }
    const first = task.entries[0]
    if (!first.projectId) {
      const workbench = this.ctx.workbench
      if (!(await this.projects.authorize(first.rootPath, access)))
        workbench.command({
          expectedRevision: workbench.catalog().revision,
          requestId: task.id + '.register',
          action: { kind: 'addProject', rootPath: first.rootPath, name: task.input.name },
        })
      first.projectId = await this.projects.authorize(first.rootPath, access)
      if (!first.projectId) rejectHome('工程登记尚未完成。')
      this.save(task)
    }
    if (task.localState === 'pending') return this.projects.cache(task,task.input.name,services,access,guard)
    const next = task.entries.find((e) => e.commit && !e.commitSha)
    if (next) return this.projects.publish(next, services, access, guard, () => this.save(task))
    const check=task.entries.find(e=>e.operation.startsWith('scaffold') && e.validation?.status!=='passed')
    if(task.input.verify && check){
      if(!usePrepared || !check.validation) return this.projects.validate(check,task.input.verify,services,access,guard,signal)
      task.error='基础工程已准备，所选验证仍有待办。'
    }
    guard()
    task.status = 'completed'
  }

  async verifyBinding(
    id: string,
    session: string,
    governance: SpecGovernanceRepository,
    access: Access,
    selection?: { scenarioId: string; input: ModelRow },
  ) {
    const task = this.load(id, session)
    if (this.projects.holdUnverified(task)) rejectHome(task.error!)
    if (task.status !== 'completed') rejectHome('请先完成所选工程的准备。')
    if (selection) {
      const { input, scenarioId } = selection
      if (
        task.input.scenarioId !== scenarioId ||
        input.projectId !== task.entries[0].projectId ||
        session !== input.setupSessionId
      )
        rejectHome('工程选择或场景已变化，请重新核对。')
      if (scenarioId === group) {
        const seats = (input.memberProjects ?? {}) as ModelRow
        const missing = new Set(Array.isArray(input.unassignedRoles) ? input.unassignedRoles : [])
        for (const role of ['backend', 'frontend']) {
          const pid = task.entries.find((e) => e.role === role)?.projectId
          if (seats[role + '-engineer'] !== pid || missing.has(role + '-engineer') !== !pid)
            rejectHome('成员工程与已确认的 Home 不一致。')
        }
        for (const [role, pid] of Object.entries(seats))
          if (!['backend-engineer', 'frontend-engineer'].includes(role) && pid !== input.projectId)
            rejectHome('成员工程分配已变化。')
      }
    }
    await this.verify(task, governance, access)
    return task.entries.map((e) => e.projectId!)
  }
}
