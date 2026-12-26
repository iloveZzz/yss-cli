import type { HomeProgress, ProjectEntry, Progress } from './project-progress.js'
export type { HomeProgress, ProjectEntry, Progress } from './project-progress.js'
import { generationRequest } from './project-generation.js'
export { generationRequest,productFields } from './project-generation.js'
import { applyMaterials, planMaterials } from './project-materials.js'
import { cacheHome } from './home-local.js'
import { dirname, resolve } from 'node:path'
import { mkdirSync } from 'node:fs'
import { z } from 'zod'
import { inside } from '../../../../kernel/paths.js'
import { terminalJobStatus } from '../../../../kernel/storage/history.js'
import { engineeringNeedsReview } from '../../../../kernel/storage/engineering-outcome.js'
import { digest, sha256 } from '../../../../protocol.js'
import type { ModelRow } from '../../../../store.js'
import {
  projectRecoveryNotice,
  type PreparationEntry,
  type PreparationInput,
  type PreparationTarget,
} from '../../../../protocol/contracts/bot-project-preparation.js'
import {
  trackedProjectPath, checkoutIdentity, verifyScaffold,
  commitGeneratedFiles,
  initializeGeneratedGit,
  inspectChannelParent,
  inspectChannelProject,
  inspectEmptyBaseline,
  inspectProjectGit,
} from '../../../execution-sandbox/index.js'
import type { SpecGovernanceRepository } from '../../../spec-governance/index.js'
import type { LocalBotsAdminContext } from './admin-types-and-options.js'
import {
  PathConflict, directoryPin,
  directoryState,
  generatedSnapshot,
  installedProfile,
  prepareSpecDirectories,
  receipts,
  rejectHome,
  safeProjectPath,
  verifyAttachment,
} from './channel-home-files.js'
import { cleanRollback, installationState, type ProjectEngine } from './project-inspection.js'

export type Access = (projectId: string | undefined, mode: 'write' | 'read') => Promise<void>
export interface Services {
  engineering: ProjectEngine
  governance: SpecGovernanceRepository
  claim: (root: string) => Promise<() => void>
  active: () => void
}
export function projectStage(row: ProjectEntry): NonNullable<PreparationEntry['stage']> {
  if (row.done) return 'ready'
  if (row.previewId && !row.jobCompleted) return row.operation.startsWith('scaffold') ? 'scaffold' : 'resources'
  return row.installSkills && !row.skillsDone ? 'skills' : 'git'
}

type Preview = Awaited<ReturnType<ProjectEngine['preview']>>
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

// Shared by scenario creation and attaching a Home to a saved channel. The caller
// owns the session/seat checks and persistence of each step.
export class ProjectOperations {
  constructor(private ctx: LocalBotsAdminContext) {}

  async authorize(root: string, access: Access, checkId?: string) {
    const existing = this.ctx.workbench.catalog().projects.find((p) => p.rootPath === root)
    if (checkId && existing?.id !== checkId) rejectHome('登记工程已变化，请重新核对。')
    if (existing && (!existing.active || (existing.disposition ?? 'registered') !== 'registered'))
      rejectHome('工程处于停用、归档或移除状态，请先在「本机设置 → 工程登记」中核对。')
    const id = existing ? String(existing.id) : undefined
    await access(id, 'write')
    return id
  }

  async verifyChannelParent(row: ProjectEntry, access: Access) {
    if(row.sharedRoot){
      await this.authorize(row.sharedRoot,access)
      if(await trackedProjectPath(row.rootPath,row.sharedRoot)!==row.subpath)rejectHome('子工程位置已变化。')
    }
    const parent = row.channelParent
    if (!parent) return
    const path = dirname(row.rootPath)
    await this.authorize(path, access, parent.projectId)
    safeProjectPath(row.rootPath, this.ctx.store.directory, parent.gitRoot)
    if (directoryPin(path) !== row.parent || (await inspectChannelParent(row.rootPath)).digest !== parent.digest)
      rejectHome('频道登记工程或 Git 状态已变化，请重新预览。')
  }

  // Preview and read-only path checks share the same server-resolved channel exception.
  async location(raw: string, access: Access, channelProject?: { projectId: string; rootPath: string },
    inspect = inspectChannelProject, parentOnly = false, reuse=false, allowMissingProduct=false) {
    if(reuse){
      try {
        const root=safeProjectPath(raw,this.ctx.store.directory)
        return {root,pin:directoryPin(root),channelParent:undefined}
      } catch(error) {
        if(!(error instanceof PathConflict) || error.reason!=='PARENT_GIT' || !error.ancestor || error.marker!=='.git')throw error
        const root=resolve(raw)
        const top=safeProjectPath(error.ancestor,this.ctx.store.directory)
        await this.authorize(top,access)
        await this.authorize(root,access)
        const subpath=await trackedProjectPath(root,top)
        return {root,pin:directoryPin(root),channelParent:undefined,sharedRoot:top,subpath}
      }
    }
    let channelParent: ProjectEntry['channelParent']
    if (channelProject && dirname(resolve(raw)) === channelProject.rootPath) {
      const { projectId, rootPath } = channelProject
      await this.authorize(rootPath, access, projectId)
      const project = await inspect(rootPath)
      const parent = parentOnly
        ? { gitRoot: project.gitRoot, digest: project.digest }
        : await inspectChannelParent(resolve(raw), project)
      channelParent = { projectId, ...parent }
    }
    const root = safeProjectPath(raw, this.ctx.store.directory, channelParent?.gitRoot, allowMissingProduct)
    return { root, channelParent, pin: parentOnly ? '' : directoryPin(root) }
  }

  async planHome(input:PreparationInput, services:Services, access:Access, signal:AbortSignal,
    channelProject?:{projectId:string;rootPath:string}) {
    const entries=await this.plan(input,services,access,signal,channelProject)
    const map=services.governance.channelMapPreview(homeTargets(entries),input.name,true)
    const previousHome=entries[0]!.entryId
    for(const target of map.targets){
      entries.find(e=>e.role===target.role)!.entryId=target.entryId
      input.targets.find(e=>e.role===target.role)!.entryId=target.entryId
    }
    // New child READMEs must use the existing Home ID resolved from verified bindings.
    if(previousHome!==entries[0]!.entryId){
      for(const [index,row] of entries.entries()){
        if(!row.operation.startsWith('scaffold'))continue
        const [fresh]=await this.plan(input,services,access,signal,channelProject,row.role)
        if(!fresh || fresh.rootPath!==row.rootPath || fresh.pin!==row.pin || fresh.parent!==row.parent)
          rejectHome('核对上游时目录已变化，请重新预览。')
        entries[index]=fresh
      }
    }
    for(const row of entries)planMaterials(row,input.name,entries[0]!.entryId,map.sourcePath,!!input.fillMissing,input)
    return {entries,map}
  }

  async plan(input: PreparationInput, services: Services, access: Access, signal: AbortSignal,
    channelProject?: { projectId: string; rootPath: string }, onlyRole?:string) {
    const entries: ProjectEntry[] = []
    const engine = services.engineering
    if (input.scenarioId === 'channel-rnd-delivery' && input.targets[0]?.role==='spec' && input.targets[0].kind === 'new' &&
        !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(input.projectKey??''))
      rejectHome('新建标识以小写字母开头，使用英文小写字母、数字和单个短横线。')
    if (['.', '..'].includes(input.name) || input.targets.some(t=>['.','..'].includes(t.entryId)))
      rejectHome('请填写有效的产品名和地图标识。')
    for (const target of input.targets) {
      if (onlyRole && target.role!==onlyRole)continue
      const { role, entryId, kind: mode } = target
      const { root, channelParent, pin, sharedRoot, subpath } = await this.location(target.root, access, channelProject,undefined,false,mode==='reuse', input.layout === 'product' && target.fillMode === 'shared')
      target.root = root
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
      if (probe && probe.parentRoot !== sharedRoot && (mode !== 'new' || probe.parentRoot !== channelParent?.gitRoot))
        rejectHome('请选择独立 Git 工程，复用目录需要自己的 Git 仓库。')
      if (probe?.repositoryKey && entries.some((e) => e.repositoryKey === probe.repositoryKey && (!sharedRoot || sharedRoot!==e.sharedRoot)))
        rejectHome('请选择不同仓库的独立检出。')
      if (target.commit && mode !== 'new') rejectHome('仅可提交本次新建工程的生成文件。')
      const row: ProjectEntry = {
        role,
        entryId,
        mode,
        rootPath: root,
        pin,
        parent: directoryPin(dirname(root)),
        ...(input.layout === 'product' ? { productLayout: true } : {}),
        channelParent,
        projectId,
        count: 0,
        bundleDigest: '',
        initialState: state.digest,
        rolledBack,
        initialGit: probe?.digest,
        repositoryKey: probe?.repositoryKey, sharedRoot, subpath,
        operation: mode === 'git' ? 'git' : 'reuse',
        commit: target.commit,
        originalHead: probe?.head?.slice(0, 10),
      }
      if (!row.parent && row.productLayout) row.pendingParentPin = directoryPin(dirname(dirname(root)))
      if (mode === 'reuse') {
        if (probe?.status !== 'ready') rejectHome('复用需要已提交的独立 Git 检出。' + (probe?.reason ?? '目录不存在。'))
        const identity=await checkoutIdentity(root,sharedRoot).catch(()=>undefined)
        row.localOnly=identity?.localOnly
        if(identity && 'remoteName' in identity && identity.remoteName==='origin')row.remoteUrl=identity.remoteUrl
        row.git = probe.digest
        row.originalCount = state.count
        const installed = await installationState(root, engine, signal)
        if (installed === 'recovery' || installed === 'invalid')
          rejectHome('工程收据异常或有未完成事务，请先在工程维护中核对。')
        const origin=receipts(root).scaffold?.value.architecture
        if(origin)row.initial=String(origin)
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
      const pending = row.pendingParentPin ? { pendingProduct: true } : {}
      const preview = await engine.preview({ ...request, ...pending }, signal, services.active)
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
          { ...pending, operation: pin ? 'attach' : 'init', root, profile: role, installation: 'skills' },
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

  // A missing product has no directory identity to bind a CLI execution to.
  // Only create it after confirmation. Replace preview IDs only after comparing both manifests.
  async prepareProduct(task: HomeProgress & {input: PreparationInput}, services: Services, access: Access,
    signal: AbortSignal, guard: () => void, save: () => void) {
    const pending = task.entries.filter(e => e.pendingParentPin)
    if (!pending.length) return
    const product = dirname(pending[0].rootPath)
    const parent = dirname(product)
    const release = await services.claim(parent)
    try {
      guard()
      signal.throwIfAborted()
      if (pending.some(e => dirname(e.rootPath) !== product || e.pendingParentPin !== directoryPin(parent)))
        rejectHome('产品存放位置已变化，请重新预览。')
      safeProjectPath(product, this.ctx.store.directory)
      if (!pending[0].parent) {
        if (directoryPin(product)) rejectHome('产品目录已出现，请重新预览。')
        mkdirSync(product)
        const created = directoryPin(product)
        if (!created || directoryPin(parent) !== pending[0].pendingParentPin) rejectHome('产品目录已变化。')
        // Persist the exclusive mkdir before any cancellable worker preview.
        for (const row of pending) row.parent = created
        save()
      }
      const pin = directoryPin(product)
      if (!pin || pending.some(row => row.parent !== pin)) rejectHome('产品目录已替换，请重新预览。')
      const refreshed: ProjectEntry[] = []
      for (const row of pending) {
        const [fresh] = await this.plan(task.input, services, access, signal, undefined, row.role)
        guard()
        if (!fresh || fresh.parent !== pin || fresh.pin || fresh.rootPath !== row.rootPath ||
          fresh.projectId !== row.projectId || fresh.operation !== row.operation ||
          fresh.bundleDigest !== row.bundleDigest || !fresh.expectedFiles ||
          JSON.stringify([fresh.expectedFiles, fresh.skillFiles]) !== JSON.stringify([row.expectedFiles, row.skillFiles]))
          rejectHome('创建目录后工程内容或预览已变化，请重新预览。')
        refreshed.push(fresh)
      }
      if (directoryPin(product) !== pin) rejectHome('产品目录已替换，请重新预览。')
      for (const [i,row] of pending.entries()) {
        row.parent = pin
        row.previewId = refreshed[i].previewId
        delete row.pendingParentPin
      }
      save()
    } finally { release() }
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

  // The original worker did not attest which transaction it created. Neither
  // the current journal nor a saved rollback preview proves that association.
  private unverified(task: Progress) {
    if (task.recoveryPending || task.recovery || ['recoveryPreview', 'recovering'].includes(task.status)) return true
    for (const row of task.entries) {
      const generated = row.operation !== 'git' && row.operation !== 'reuse'
      if (generated && (!row.previewId || (row.done && !row.jobCompleted))) return true
      // Older retries could discard skillJobId after an unrelated rollback.
      // Look up only this entry's previous attempts, including the original one.
      const attempts = row.retry ?? 0
      if (!Number.isSafeInteger(attempts) || attempts < 0) return true
      for (let attempt = 0; attempt < attempts; attempt++) {
        const prior = this.ctx.store.jobByRequest(this.requestId(task, row, true, attempt)) ??
          this.ctx.store.jobByRequest(this.requestId(task, row, false, attempt))
        if (prior?.kind !== 'engineering' || engineeringNeedsReview(prior) ||
            (prior.status !== 'failed' && prior.status !== 'canceled')) return true
      }
      for (const skills of [false, true]) {
        const id = skills ? row.skillJobId : row.jobId
        const preview = skills ? row.skillPreviewId : row.previewId
        const completed = skills ? row.skillsDone : row.jobCompleted
        if (completed && !id) return true
        if (!id && !preview && !(skills && row.installSkills && row.jobCompleted)) continue
        // A crash can leave the admission in the ledger before its id was saved.
        const job = id ? this.ctx.jobLedger.findJob(id) : this.ctx.store.jobByRequest(this.requestId(task, row, skills))
        if (!job && !id) continue
        if (!job || !this.matchesJob(task, row, skills, job) || (completed && job.status !== 'completed')) return true
      }
    }
    return false
  }

  private matchesJob(task: Progress, row: ProjectEntry, skills: boolean, job: ModelRow) {
    const id = skills ? row.skillJobId : row.jobId
    const preview = skills ? row.skillPreviewId : row.previewId
    if (!preview || job.kind !== 'engineering' || (id && job.id !== id) ||
        job.engineeringPreviewId !== preview || engineeringNeedsReview(job)) return false
    if (job.requestId !== this.requestId(task, row, skills)) {
      // A subsequent retry of skills increments the shared attempt number.
      const prefix = task.id + '.' + row.role
      const prior = job.requestId === prefix ? 0 : Number(String(job.requestId).slice(prefix.length + 1))
      if (skills || !row.jobCompleted || !Number.isSafeInteger(prior) || prior < 0 || prior >= (row.retry ?? 0) ||
          job.requestId !== prefix + (prior ? '.' + prior : '')) return false
    }
    if (job.status !== 'completed') return ['running', 'stopping', 'failed', 'canceled'].includes(String(job.status))
    const result = job.result as ModelRow | null
    if (job.error || result?.root !== row.rootPath || result.dryRun !== false) return false
    const tx = result.transaction as ModelRow | null
    if (tx != null && (tx.status !== 'committed' || tx.cleanup !== 'complete' || tx.dryRun !== false)) return false
    return !skills && row.operation.startsWith('scaffold')
      ? result.status === 'generated'
      : result.status === 'applied' || result.status === 'unchanged'
  }

  private hold(task: Progress, save?: () => void) {
    const changed = task.status !== 'blocked' || !task.recoveryPending
    task.recoveryPending = true
    task.status = 'blocked'
    task.error = projectRecoveryNotice
    if (changed && save) {
      task.revision++
      save()
    }
  }

  holdUnverified(task: Progress, save?: () => void) {
    if (!this.unverified(task)) return false
    this.hold(task, save)
    return true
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
    if (this.holdUnverified(task)) return true
    const id = row.skillJobId ?? row.jobId
    const job = id ? this.ctx.jobLedger.findJob(id) : undefined
    if (!job || (job.status !== 'failed' && job.status !== 'canceled')) return false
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
    const [fresh] = await this.plan(task.input, services, access, signal, undefined, target.role)
    if (!fresh || fresh.projectId !== row.projectId || fresh.repositoryKey !== row.repositoryKey)
      rejectHome('原登记或检出已变化，请重新选择。')
    if(row.mode==='reuse')Object.assign(fresh,{materials:row.materials, additions:row.additions,current:row.current})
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

  private requestId(task: Progress, row: ProjectEntry, skills: boolean, attempt = row.retry) {
    return task.id + '.' + row.role + (skills ? '.skills' : '') + (attempt ? '.' + attempt : '')
  }

  private async execute(task: Progress, row: ProjectEntry, services: Services, signal: AbortSignal, skills: boolean) {
    const previewId = skills ? row.skillPreviewId! : row.previewId!
    const field = skills ? 'skillJobId' : 'jobId'
    if (!row[field]) {
      const job = await services.engineering.start(
        { previewId, requestId: this.requestId(task, row, skills) },
        signal,
        services.active,
        'preparation',
      )
      row[field] = String(job.id)
    }
    const job = this.ctx.jobLedger.findJob(row[field]!)
    if (!job || !this.matchesJob(task, row, skills, job)) {
      this.hold(task)
      return false
    }
    if (!terminalJobStatus(String(job.status))) return false
    if (job.status !== 'completed') {
      task.status = 'blocked'
      task.error = String((job.error as { message?: string } | null)?.message ?? '工程操作中断，请核对原目录。')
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
    if (this.holdUnverified(task)) return
    const root = row.rootPath
    const authorize = async () => {
      const id = await this.authorize(root, access, row.projectId)
      if (id !== row.projectId) rejectHome('工程登记已变化，请重新核对。')
      services.governance.assertProjectPreparation(root)
      if (row.channelParent || row.sharedRoot) await this.verifyChannelParent(row, access)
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
      if(row.mode==='reuse' && row.materials?.length) {
        if(observed.digest!==row.git || observed.repositoryKey!==row.repositoryKey)rejectHome('复用工程身份已变化。')
        applyMaterials(row,guard)
      }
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
        observed.parentRoot !== row.sharedRoot ||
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

  async validate(row:ProjectEntry, mode:'build'|'start',services:Services,access:Access,guard:()=>void,signal:AbortSignal) {
    if(row.mode!=='new'||!row.expectedFiles||!row.operation.startsWith('scaffold'))rejectHome('请重新预览，当前 CLI 无法核验待构建的源码。')
    const release=await services.claim(row.rootPath)
    try {
      await this.authorize(row.rootPath,access,row.projectId)
      const snapshot=generatedSnapshot(row)
      const sourceFiles:Record<string,string>={}
      for(const file of Object.keys(receipts(row.rootPath).scaffold?.value.files??{})){
        if(!Object.hasOwn(row.expectedFiles,file))rejectHome('应用来源与预览不一致。')
        sourceFiles[file]=row.expectedFiles[file]
      }
      const check=()=>{
        services.active()
        guard()
        if(!snapshot.valid())rejectHome('工程内容已变更，构建结果已过期。')
      }
      row.validation=await verifyScaffold(row.rootPath,sourceFiles,row.role==='frontend',mode==='start',check,signal)
      if(row.validation.status!=='passed')rejectHome(row.validation.message)
    } finally {release()}
  }

  async cache(task:HomeProgress & {mapFile?:string}, name:string, services:Services, access:Access, guard:()=>void) {
    const spec=task.entries[0]!
    const release=await services.claim(spec.rootPath)
    try {
      for (const row of task.entries) await this.authorize(row.rootPath,access,row.projectId)
      await cacheHome(task,()=>{
        guard()
        services.active()
        if(services.governance.channelMapPreview(homeTargets(task.entries),name).digest!==task.mapDigest)
          rejectHome('地图或登记已变更，请重新预览。')
      })
    } finally {release()}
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
    if (!map.create)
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
      if (task.directories.length) prepareSpecDirectories(spec.rootPath, task.directories)
      if (map.bindingResult && !map.create) {
        for (const row of task.entries) {
          if (map.bindingResult.bindings.find(b=>b.entryId===row.entryId)?.projectId !== row.projectId)
            rejectHome('已登记工程与本次检出不符。')
        }
      }
      const bound = await services.governance.adoptChannelMap(entries, name, task.mapDigest)
      spec.map = { path: map.sourcePath, digest: sha256(map.source) }
      this.acceptBindings(task, bound)
      task.mapDigest = services.governance.channelMapPreview(entries, name).digest
    } finally {
      release()
    }
  }
}

export function homeTargets(rows: ProjectEntry[]) {
  return rows.map(({ role, entryId, rootPath, mode, localOnly, subpath, remoteUrl, productLayout, operation, installSkills }) => ({
    productLayout, profile: mode === 'new' && (!operation.startsWith('scaffold') || !!installSkills),
    localOnly: mode === 'new' || localOnly, subpath, remoteUrl,
    role: z.enum(['spec', 'backend', 'frontend']).parse(role),
    entryId,
    rootPath,
  }))
}
