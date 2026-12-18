import { basename, dirname, resolve } from 'node:path'
import { mkdirSync } from 'node:fs'
import { z } from 'zod'
import { inside } from '../../../../kernel/paths.js'
import { terminalJobStatus } from '../../../../kernel/storage/history.js'
import { digest, sha256 } from '../../../../protocol.js'
import type {
  PreparationEntry,
  PreparationInput,
  PreparationTarget,
} from '../../../../protocol/contracts/bot-project-preparation.js'
import {
  commitGeneratedFiles,
  initializeGeneratedGit,
  inspectChannelParent,
  inspectEmptyBaseline,
  inspectProjectGit,
} from '../../../execution-sandbox/index.js'
import type { SpecGovernanceRepository } from '../../../spec-governance/index.js'
import type { LocalBotsAdminContext } from './admin-types-and-options.js'
import {
  directoryPin,
  directoryState,
  generatedSnapshot,
  installedProfile,
  prepareSpecDirectories,
  receipts,
  rejectHome,
  safeProjectPath,
  verifyAttachment,
  type GeneratedSnapshot,
} from './channel-home-files.js'
import { cleanRollback, installationState, type ProjectEngine } from './project-inspection.js'

export type Access = (projectId: string | undefined, mode: 'write' | 'read') => Promise<void>
export interface Services {
  engineering: ProjectEngine
  governance: SpecGovernanceRepository
  claim: (root: string) => Promise<() => void>
  active: () => void
}
export type ProjectEntry = PreparationEntry &
  GeneratedSnapshot & {
    mode: PreparationTarget['kind']
    parent: string
    channelParent?: { projectId: string; gitRoot: string; digest: string }
    initialState?: string
    initialGit?: string
    previewId?: string
    git?: string
    repositoryKey?: string
    originalCount?: number
    jobCompleted?: boolean
    claimed?: boolean
    rolledBack?: boolean
    commit?: boolean
    pendingCommit?: string
    baseline?: string
    skillPreviewId?: string
    skillJobId?: string
    skillsDone?: boolean
    plannedSkills?: string
    skillFiles?: Record<string, string>
    retry?: number
  }

export function projectStage(row: ProjectEntry): NonNullable<PreparationEntry['stage']> {
  if (row.done) return 'ready'
  if (row.previewId && !row.jobCompleted) return row.operation.startsWith('scaffold') ? 'scaffold' : 'resources'
  return row.installSkills && !row.skillsDone ? 'skills' : 'git'
}

export type HomeProgress = {
  entries: ProjectEntry[]
  mapDigest: string
  directories: string[]
  homeId?: string
  bindingIntent?: { contentDigest: string; create: boolean }
}
export interface Progress {
  id: string
  revision: number
  status: string
  entries: ProjectEntry[]
  error?: string
  recovery?: { role: string; previewId?: string; transactionId?: string; operations?: number; jobId?: string }
}
type Preview = Awaited<ReturnType<ProjectEngine['preview']>>
const recipeSchema = z.object({
  defaultRecipeId: z.string(),
  platforms: z.array(
    z.object({
      id: z.string(),
      springBootVersion: z.string(),
      javaVersion: z.number(),
      recipes: z.array(
        z.object({
          id: z.string(),
          parent: z.object({ group_id: z.string(), artifact_id: z.string(), version: z.string() }),
          bom: z.object({ version: z.string() }),
        }),
      ),
    }),
  ),
})

export function changes(preview: Preview, root: string) {
  const { report } = preview
  const count = Array.isArray(report.changes) ? report.changes.length : Number(report.files)
  if (!Number.isSafeInteger(count) || count < 0 || report.root !== root) rejectHome('CLI 预览目标或预计写入数量不符。')
  const hashes = z.record(z.string(), digest).optional().parse(report.generatedFiles)
  const paths = hashes
    ? Object.keys(hashes)
    : Array.isArray(report.changes)
      ? report.changes.map((r) => String(r.path))
      : []
  return { count, hashes, paths }
}

export async function generationRequest(
  input: PreparationInput,
  target: PreparationTarget,
  root: string,
  engine: ProjectEngine,
  signal: AbortSignal,
) {
  const { role, kind } = target
  if (kind === 'reuse') return { operation: 'attach' as const, root, profile: role, installation: 'skills' }
  if ((role === 'backend' && input.backend && input.backend !== 'none') || (role === 'frontend' && input.frontendVue)) {
    const catalog = (await engine.catalog(signal)).scaffold as Record<string, unknown>
    const intoEmpty = !!directoryPin(root)
    if (intoEmpty && !catalog?.intoEmpty)
      rejectHome('当前 CLI 不支持原地生成。请升级、改用不存在的新目录或仅安装工程资源。')
    const output = { root: dirname(root), ...(intoEmpty ? { intoEmpty } : {}) }
    if (role === 'frontend') return { ...output, operation: 'scaffoldFrontend' as const, projectName: basename(root) }
    const { platforms, defaultRecipeId } = recipeSchema.parse(catalog)
    const recipe = platforms
      .flatMap((p) => p.recipes.map((r) => ({ p, r })))
      .find((v) => v.r.id === (input.recipeId || defaultRecipeId))
    if (!recipe) rejectHome('Java 配方已变化，请重新选择。')
    const { p, r } = recipe
    return {
      ...output,
      operation: input.backend === 'ddd' ? ('scaffoldDdd' as const) : ('scaffoldMvc' as const),
      backend: {
        projectName: basename(root),
        basePackage: input.basePackage,
        groupId: input.groupId,
        projectVersion: '1.0.0-SNAPSHOT',
        platformProfile: p.id,
        springBootVersion: p.springBootVersion,
        javaVersion: p.javaVersion,
        parentGroupId: r.parent.group_id,
        parentArtifactId: r.parent.artifact_id,
        parentVersion: r.parent.version,
        yssComponentsVersion: r.bom.version,
      },
    }
  }
  const state = directoryState(root)
  return {
    operation:
      state.hasGit || state.directory === 'metadata' || state.directory === 'populated'
        ? ('attach' as const)
        : ('init' as const),
    root,
    profile: role,
    installation: 'project',
  }
}

// Shared by scenario creation and attaching a Home to a saved channel. The caller
// owns the session/seat checks and persistence of each step.
export class ProjectOperations {
  constructor(private ctx: LocalBotsAdminContext) {}

  async authorize(root: string, access: Access, checkId?: string) {
    const existing = this.ctx.workbench.catalog().projects.find((p) => p.rootPath === root)
    if (checkId && existing?.id !== checkId) rejectHome('登记工程已变化，请重新核对。')
    if (existing && (!existing.active || (existing.disposition ?? 'registered') !== 'registered'))
      rejectHome('工程处于停用、归档或移除状态，请先在工程管理中核对。')
    const id = existing ? String(existing.id) : undefined
    await access(id, 'write')
    return id
  }

  async verifyChannelParent(row: ProjectEntry, access: Access) {
    const parent = row.channelParent
    if (!parent) return
    const path = dirname(row.rootPath)
    await this.authorize(path, access, parent.projectId)
    safeProjectPath(row.rootPath, this.ctx.store.directory, parent.gitRoot)
    if (directoryPin(path) !== row.parent || (await inspectChannelParent(row.rootPath)).digest !== parent.digest)
      rejectHome('频道登记工程或 Git 状态已变化，请重新预览。')
  }

  async plan(input: PreparationInput, services: Services, access: Access, signal: AbortSignal,
    channelProject?: { projectId: string; rootPath: string }) {
    const entries: ProjectEntry[] = []
    const engine = services.engineering
    for (const target of input.targets) {
      const { role, entryId, kind: mode } = target
      // Only the server-resolved channel project can host direct child checkouts.
      let channelParent: ProjectEntry['channelParent']
      if (channelProject && dirname(resolve(target.root)) === channelProject.rootPath) {
        const { projectId, rootPath } = channelProject
        await this.authorize(rootPath, access, projectId)
        channelParent = { projectId, ...await inspectChannelParent(resolve(target.root)) }
      }
      const root = safeProjectPath(target.root, this.ctx.store.directory, channelParent?.gitRoot)
      target.root = root
      const pin = directoryPin(root)
      if (
        entries.some(
          (e) =>
            inside(root, e.rootPath) || inside(e.rootPath, root) || e.entryId === entryId || (pin && e.pin === pin),
        )
      )
        rejectHome('工程目录不能重复或相互嵌套，地图标识需唯一。')
      services.governance.assertProjectPreparation(root)
      const projectId = await this.authorize(root, access)
      const state = directoryState(root)
      const rolledBack =
        mode === 'new' && state.directory === 'populated' && (await cleanRollback(root, engine, signal))
      const probe = pin ? await inspectProjectGit(root, true, rolledBack ? () => true : undefined, channelParent?.gitRoot) : undefined
      if (probe?.parentRoot && (mode !== 'new' || probe.parentRoot !== channelParent?.gitRoot))
        rejectHome('请选择独立 Git 工程，复用目录需要自己的 Git 仓库。')
      if (probe?.repositoryKey && entries.some((e) => e.repositoryKey === probe.repositoryKey))
        rejectHome('请选择不同仓库的独立检出。')
      if (target.commit && mode !== 'new') rejectHome('仅可提交本次新建工程的生成文件。')
      const row: ProjectEntry = {
        role,
        entryId,
        mode,
        rootPath: root,
        pin,
        parent: directoryPin(dirname(root)),
        channelParent,
        projectId,
        count: 0,
        bundleDigest: '',
        initialState: state.digest,
        rolledBack,
        initialGit: probe?.digest,
        repositoryKey: probe?.repositoryKey,
        operation: mode === 'git' ? 'git' : 'reuse',
        commit: target.commit,
        originalHead: probe?.head?.slice(0, 10),
      }
      if (mode === 'reuse') {
        if (probe?.status !== 'ready') rejectHome('复用需要已提交的独立 Git 检出。' + (probe?.reason ?? '目录不存在。'))
        row.git = probe.digest
        row.originalCount = state.count
        const installed = await installationState(root, engine, signal)
        if (installed === 'recovery' || installed === 'invalid')
          rejectHome('工程收据异常或有未完成事务，请先在工程维护中核对。')
        row.receipt = installedProfile(root, role)
        if (!target.installSkills || installed === 'installed') {
          entries.push(row)
          continue
        }
      } else {
        if (state.directory === 'populated' && !rolledBack)
          rejectHome('目录已有内容，不能生成工程。请选择复用或更换目标。')
        if (probe && !probe.canInitialize && !(probe.status === 'ready' && (await inspectEmptyBaseline(root))))
          rejectHome(probe.status === 'ready' ? '仓库存在历史、暂存内容、远程或特殊配置，请在本机核对。' : probe.reason)
        if (mode === 'git') {
          entries.push(row)
          continue
        }
      }
      const request = await generationRequest(input, target, root, engine, signal)
      const preview = await engine.preview(request, signal, services.active)
      const change = changes(preview, root)
      row.operation = request.operation
      row.count = change.count
      row.files = change.paths
      row.expectedFiles = change.hashes
      row.previewId = preview.id
      row.bundleDigest = preview.bundleDigest
      if (row.commit && !row.expectedFiles) rejectHome('当前 CLI 无法核验文件摘要，请升级或取消提交。')
      if (request.operation.startsWith('scaffold') && target.installSkills !== false) {
        row.installSkills = true
        // An empty-root preview gives a safe upper bound. Re-plan against the
        // published tree before running attach, including user-owned overlaps.
        const skills = await engine.preview(
          { operation: pin ? 'attach' : 'init', root, profile: role, installation: 'skills' },
          signal,
          services.active,
        )
        const planned = changes(skills, root)
        if (skills.bundleDigest !== row.bundleDigest) rejectHome('CLI 已变化，请重新预览。')
        row.skillCount = planned.count
        row.files = [...new Set([...change.paths, ...planned.paths])]
        row.skillFiles = planned.hashes
      }
      entries.push(row)
    }
    return entries
  }

  async unchanged(row: ProjectEntry) {
    const root = row.rootPath
    if (
      directoryPin(root) !== row.pin ||
      directoryPin(dirname(root)) !== row.parent ||
      (row.initialState !== undefined && directoryState(root).digest !== row.initialState) ||
      (row.initialGit &&
        (await inspectProjectGit(root, true, row.rolledBack ? () => true : undefined, row.channelParent?.gitRoot)).digest !== row.initialGit)
    )
      rejectHome('预览后目录内容或 Git 身份发生变化，请重新检查。')
  }

  // A failed worker request is final. A retry needs a fresh CLI preview and
  // its own request ID, while preserving all successful projects and stages.
  async retry(
    task: Progress & { input: PreparationInput },
    row: ProjectEntry,
    services: Services,
    access: Access,
    signal: AbortSignal,
  ) {
    const id = row.skillJobId ?? row.jobId
    const job = id ? this.ctx.jobLedger.findJob(id) : undefined
    if (!job || !terminalJobStatus(String(job.status)) || job.status === 'completed') return false
    if (directoryPin(row.rootPath) !== row.pin || directoryPin(dirname(row.rootPath)) !== row.parent)
      rejectHome('原目录已变化，请重新选择。')
    if (row.skillJobId) {
      generatedSnapshot({ ...row, skillCount: 0 })
      delete row.skillJobId
      delete row.skillPreviewId
      row.retry = (row.retry ?? 0) + 1
      row.plannedSkills = 'recheck'
      return false
    }
    const target = task.input.targets.find((t) => t.role === row.role)!
    const [fresh] = await this.plan({ ...task.input, targets: [target] }, services, access, signal)
    if (!fresh || fresh.projectId !== row.projectId || fresh.repositoryKey !== row.repositoryKey)
      rejectHome('原登记或检出已变化，请重新选择。')
    fresh.retry = (row.retry ?? 0) + 1
    task.entries[task.entries.indexOf(row)] = fresh
    task.status = 'preview'
    delete task.error
    return true
  }

  inProgress(row: ProjectEntry) {
    const id = row.jobCompleted ? row.skillJobId : row.jobId
    const job = id && this.ctx.jobLedger.findJob(id)
    return !!job && !terminalJobStatus(String(job.status))
  }

  private requestId(task: Progress, row: ProjectEntry, skills: boolean) {
    return task.id + '.' + row.role + (skills ? '.skills' : '') + (row.retry ? '.' + row.retry : '')
  }

  private async execute(task: Progress, row: ProjectEntry, services: Services, signal: AbortSignal, skills: boolean) {
    const previewId = skills ? row.skillPreviewId! : row.previewId!
    const field = skills ? 'skillJobId' : 'jobId'
    if (!row[field]) {
      const job = await services.engineering.start(
        { previewId, requestId: this.requestId(task, row, skills) },
        signal,
        services.active,
      )
      row[field] = String(job.id)
    }
    const job = this.ctx.jobLedger.findJob(row[field]!)
    if (!job || job.engineeringPreviewId !== previewId) rejectHome('找不到对应的工程操作，请重新核对。')
    if (!terminalJobStatus(String(job.status))) return false
    if (job.status !== 'completed') {
      task.status = 'blocked'
      task.error = String((job.error as { message?: string } | null)?.message ?? '工程操作中断，请核对原目录。')
      if (job.status === 'recoveryRequired') {
        const state = await installationState(row.rootPath, services.engineering, signal)
        if (state === 'recovery') task.recovery = { role: row.role }
        else if (state !== 'invalid' && row.mode === 'new' && row.expectedFiles) {
          // A restart can interrupt settlement after the CLI has published its
          // final receipt. Only accept a byte-for-byte match to the preview.
          const result = receipts(row.rootPath)
          if (result.pin && (!skills || (result.project && row.skillFiles))) {
            generatedSnapshot({
              ...row,
              receipt: result.pin,
              pin: directoryPin(row.rootPath),
              expectedFiles: skills ? { ...row.expectedFiles, ...row.skillFiles } : row.expectedFiles,
            })
            task.status = 'running'
            delete task.error
            return true
          }
        }
      }
      return false
    }
    return true
  }

  async step(
    task: Progress,
    row: ProjectEntry,
    services: Services,
    access: Access,
    signal: AbortSignal,
    check: () => void,
    save: () => void,
  ) {
    const root = row.rootPath
    const authorize = async () => {
      const id = await this.authorize(root, access, row.projectId)
      if (id !== row.projectId) rejectHome('工程登记已变化，请重新核对。')
      services.governance.assertProjectPreparation(root)
      if (row.channelParent) await this.verifyChannelParent(row, access)
      else safeProjectPath(root, this.ctx.store.directory)
    }
    const guard = () => {
      services.active()
      check()
      if (directoryPin(dirname(root)) !== row.parent || (row.pin && directoryPin(root) !== row.pin))
        rejectHome('工程目录已变化，请重新预览。')
    }
    await authorize()
    guard()
    // Recover an admission that reached the job ledger just before a process restart.
    const skills = !!row.jobCompleted
    const field = skills ? 'skillJobId' : 'jobId'
    if (!row[field]) {
      const previous = this.ctx.store.jobByRequest(this.requestId(task, row, skills))
      if (
        previous?.kind === 'engineering' &&
        previous.engineeringPreviewId === (skills ? row.skillPreviewId : row.previewId)
      )
        row[field] = String(previous.id)
    }
    if (row.mode === 'git' && row.pin && !row.claimed) await this.unchanged(row)
    if (row.previewId && !row.jobCompleted) {
      if (!row.jobId) await this.unchanged(row)
      guard()
      if (!(await this.execute(task, row, services, signal, false))) return
      guard()
      row.pin = directoryPin(root)
      row.receipt = installedProfile(root, row.role)
      if (!row.pin || !row.receipt) rejectHome('生成结果缺失，请核对原目录。')
      if (row.mode === 'reuse') verifyAttachment(row)
      row.jobCompleted = true
      return
    }
    if (row.mode === 'new' && row.jobCompleted && (!row.skillJobId || row.skillsDone)) {
      const current = await inspectProjectGit(root, true, () => true, row.channelParent?.gitRoot)
      if (
        (current.parentRoot && current.parentRoot !== row.channelParent?.gitRoot) ||
        current.repositoryKey !== row.repositoryKey ||
        (row.initialGit && row.initialGit !== current.digest && !row.claimed)
      )
        rejectHome('生成期间 Git 身份、分支或配置已变化，请重新核对。')
    }
    if (row.installSkills && !row.skillsDone) {
      if (!row.skillJobId) {
        generatedSnapshot({ ...row, skillCount: 0 })
        if (!row.skillPreviewId) {
          const preview = await services.engineering.preview(
            { operation: 'attach', root, profile: row.role, installation: 'skills' },
            signal,
            services.active,
          )
          const next = changes(preview, root)
          if (preview.bundleDigest !== row.bundleDigest) rejectHome('生成期间 CLI 版本变化，请重新核对。')
          const extra =
            next.count > (row.skillCount ?? 0) ||
            next.paths.some((f) => !row.files?.includes(f)) ||
            (!!next.hashes && Object.entries(next.hashes).some(([k, v]) => row.skillFiles?.[k] !== v))
          row.skillFiles = next.hashes
          row.skillCount = next.count
          row.skillPreviewId = preview.id
          if (extra || row.plannedSkills === 'recheck') {
            delete row.plannedSkills
            row.files = [...new Set([...(row.files ?? []), ...next.paths])]
            task.status = 'confirmSkills'
            return
          }
        }
      }
      guard()
      if (!row.skillJobId) save()
      if (!(await this.execute(task, row, services, signal, true))) return
      guard()
      row.receipt = installedProfile(root, row.role)
      if (row.expectedFiles && row.skillFiles) Object.assign(row.expectedFiles, row.skillFiles)
      else delete row.expectedFiles
      delete row.skillFiles
      row.skillsDone = true
      return
    }
    const release = await services.claim(row.pin ? root : dirname(root))
    try {
      await authorize()
      guard()
      if (row.mode === 'git' && !row.pin) {
        mkdirSync(root)
        row.pin = directoryPin(root)
        row.initialState = directoryState(root).digest
        save()
      }
      if (row.receipt !== undefined && row.receipt !== installedProfile(root, row.role)) rejectHome('工程收据已变化。')
      let observed = await inspectProjectGit(root, true, undefined, row.channelParent?.gitRoot)
      const generated = row.mode === 'new' ? generatedSnapshot(row) : undefined
      if (row.mode !== 'reuse' && observed.status !== 'ready') {
        await initializeGeneratedGit(
          root,
          {
            claim: (key) => {
              guard()
              row.repositoryKey = key
              row.claimed = true
              save()
            },
            guard,
            authorize,
          },
          generated?.valid ?? (() => directoryState(root).directory !== 'populated'),
          row.repositoryKey,
          row.channelParent?.gitRoot,
        )
        observed = await inspectProjectGit(root, true)
      }
      if (
        !row.repositoryKey ||
        row.repositoryKey !== observed.repositoryKey ||
        observed.status !== 'ready' ||
        observed.parentRoot ||
        (row.git && row.git !== observed.digest)
      )
        rejectHome('Git 身份已变化，请重新预览。')
      if (row.mode !== 'reuse' && !(await inspectEmptyBaseline(root))) rejectHome('Git 基线不是独立空仓。')
      guard()
      row.git = observed.digest
      row.baseline = observed.head
      row.receipt ??= ''
      row.uncommitted = !!generated
      row.done = true
    } finally {
      release()
    }
  }

  async publish(row: ProjectEntry, services: Services, access: Access, check: () => void, save: () => void) {
    const root = row.rootPath
    const release = await services.claim(root)
    try {
      const authorize = async () => {
        await this.authorize(root, access, row.projectId)
        services.governance.assertProjectPreparation(root)
      }
      await authorize()
      const before = await inspectProjectGit(root, true)
      if (before.repositoryKey !== row.repositoryKey || before.status !== 'ready') rejectHome('Git 仓库身份已变化。')
      const { expected, valid } = generatedSnapshot(row)
      const guard = () => {
        services.active()
        check()
        if (!valid()) rejectHome('生成文件已变化，无法提交。')
      }
      guard()
      // A process can be interrupted between changing the Git ref and saving the receipt.
      if (!row.pendingCommit || before.head !== row.pendingCommit) {
        if (!row.baseline || before.digest !== row.git || before.head !== row.baseline)
          rejectHome('提交前的 Git 基线已变化。')
        await commitGeneratedFiles(root, row.baseline, expected, guard, authorize, (sha) => {
          row.pendingCommit = sha
          save()
        })
      }
      const after = await inspectProjectGit(root, true)
      if (!after.head || after.head !== row.pendingCommit || after.repositoryKey !== row.repositoryKey)
        rejectHome('提交结果不符，请检查 Git 状态。')
      row.commitSha = after.head
      row.git = after.digest
      row.uncommitted = false
      delete row.pendingCommit
    } finally {
      release()
    }
  }

  private acceptBindings(
    task: HomeProgress,
    bound: { id: string; bindings: { entryId: string; rootPath: string; projectId?: string | null }[] },
  ) {
    for (const row of task.entries) {
      const id = bound.bindings.find((b) => b.entryId === row.entryId && b.rootPath === row.rootPath)?.projectId
      if (!id || (row.projectId && row.projectId !== id)) rejectHome('工程登记结果与预览不一致。')
      row.projectId = id
    }
    task.homeId = bound.id
    delete task.bindingIntent
  }

  // If power was lost between exclusive map creation, binding and saving this
  // record, accept only the exact reviewed map and the original checkouts.
  resumeHome(task: HomeProgress, name: string, governance: SpecGovernanceRepository) {
    if (!task.bindingIntent || task.homeId) return
    const map = governance.channelMapPreview(homeTargets(task.entries), name)
    const spec = task.entries[0]!
    if (map.contentDigest !== task.bindingIntent.contentDigest || (map.create && !task.bindingIntent.create))
      rejectHome('仓库地图与原确认内容不一致，请重新预览。')
    if (task.bindingIntent.create && !map.create && spec.mode === 'new')
      spec.map = { path: map.sourcePath, digest: sha256(map.source) }
    if (map.bindingResult && map.digest !== task.mapDigest) {
      this.acceptBindings(task, map.bindingResult)
      task.mapDigest = map.digest
    }
  }

  async bindHome(task: HomeProgress, name: string, services: Services, guard: () => void, save: () => void) {
    const spec = task.entries[0]
    if (spec?.role !== 'spec') rejectHome('产品 Home 需要规格工程。')
    const entries = homeTargets(task.entries)
    const release = await services.claim(spec.rootPath)
    try {
      services.active()
      guard()
      const map = services.governance.channelMapPreview(entries, name)
      if (map.digest !== task.mapDigest) rejectHome('Home 地图或绑定已变化。')
      task.bindingIntent ??= { contentDigest: map.contentDigest, create: map.create }
      if (spec.mode === 'new') spec.directories = task.directories
      save()
      prepareSpecDirectories(spec.rootPath, task.directories)
      const bound = await services.governance.adoptChannelMap(entries, name, task.mapDigest)
      if (map.create && spec.mode === 'new') spec.map = { path: map.sourcePath, digest: sha256(map.source) }
      this.acceptBindings(task, bound)
      task.mapDigest = services.governance.channelMapPreview(entries, name).digest
    } finally {
      release()
    }
  }
  // Recovery is a separate reviewed action. Its request cannot provide a path,
  // journal or command; the same CLI revalidates its dry-run before rollback.
  async recover(task: Progress, previewOnly: boolean, services: Services, signal: AbortSignal) {
    const recovery = task.recovery
    const row = task.entries.find((e) => e.role === recovery?.role)
    if (
      !recovery ||
      !row ||
      !(row.skillJobId || row.jobId) ||
      this.ctx.jobLedger.findJob((row.skillJobId || row.jobId)!)?.status !== 'recoveryRequired' ||
      directoryPin(row.rootPath) !== row.pin ||
      directoryPin(dirname(row.rootPath)) !== row.parent ||
      (row.git && (await inspectProjectGit(row.rootPath, true)).digest !== row.git)
    )
      rejectHome('原工程或作业已变化，请在工程维护中核对。')
    if (previewOnly) {
      if (task.status !== 'blocked') return
      const preview = await services.engineering.preview(
        { operation: 'recover', root: row.rootPath },
        signal,
        services.active,
      )
      const result = preview.report
      if (
        result.status !== 'would-rollback' ||
        typeof result.id !== 'string' ||
        !Number.isSafeInteger(result.operations)
      )
        rejectHome('没有可回滚的未完成事务，请重新预览工程或在工程维护中检查。')
      recovery.previewId = preview.id
      recovery.transactionId = result.id
      recovery.operations = Number(result.operations)
      task.status = 'recoveryPreview'
    } else {
      if (!recovery.previewId || !['recoveryPreview', 'recovering'].includes(task.status))
        rejectHome('请先预览事务恢复。')
      const previous = recovery.jobId
      if (!recovery.jobId) {
        const job = await services.engineering.start(
          { previewId: recovery.previewId, requestId: task.id + '.recover.' + recovery.previewId },
          signal,
          services.active,
        )
        recovery.jobId = String(job.id)
      }
      const job = this.ctx.jobLedger.findJob(recovery.jobId)
      if (!job || job.engineeringPreviewId !== recovery.previewId) rejectHome('未找到本次恢复操作，请检查工程维护。')
      if (!terminalJobStatus(String(job.status))) {
        if (previous) return
        task.status = 'recovering'
      } else {
        task.error =
          job.status === 'completed'
            ? '未完成事务已恢复。请重新预览受阻工程，已完成的工程会保留。'
            : String((job.error as { message?: string } | undefined)?.message ?? '事务仍需核对，请到工程维护查看。')
        task.status = 'blocked'
        if (job.status === 'completed' && row.skillJobId) {
          delete row.skillJobId
          delete row.skillPreviewId
          row.retry = (row.retry ?? 0) + 1
          task.error = '未完成的技能事务已恢复。核对后可继续安装，本次生成的源码将保留。'
        }
        delete task.recovery
      }
    }
    task.revision++
    return
  }
}

export function homeTargets(rows: ProjectEntry[]) {
  return rows.map(({ role, entryId, rootPath }) => ({
    role: z.enum(['spec', 'backend', 'frontend']).parse(role),
    entryId,
    rootPath,
  }))
}
