import { spawn } from 'node:child_process'
import { lstatSync, statSync } from 'node:fs'
import { dirname, isAbsolute } from 'node:path'
import { z } from 'zod'
import { toolPath } from '../runtime/process-exec.js'
import { terminalJobStatus } from './history.js'
import { engineeringNeedsReview } from './engineering-outcome.js'
import { inside, missing } from '../app-paths.js'
import { digest, identifier, opaqueId, sha256, WorkbenchError } from '../../protocol.js'
import { newId, type ModelRow, type WorkbenchStore } from '../../store.js'
import type { UnifiedQueueService } from '../../contexts/delivery-autonomy/index.js'

const workerFlag = '--workbench-engineering-worker'
const workerCommand = 'workbench.engineering-worker'
const maxWorkerBytes = 8 * 1024 * 1024
const previewKind = 'engineeringPreview'
const executeRequest = z.strictObject({ previewId: opaqueId, requestId: identifier })
const previewRecord = z.object({
  id: opaqueId,
  fingerprint: digest,
  bundleDigest: digest,
  request: z.object({ operation: z.string(), root: z.string() }).passthrough(),
  createdAt: z.string(),
  report: z.record(z.string(), z.unknown()),
  context: z.record(z.string(), z.unknown()),
}).passthrough()
type Preview = z.infer<typeof previewRecord>
const executionResult = z.object({ recoveryRequired: z.boolean(), report: z.record(z.string(), z.unknown()) })
const recoveryPlan = z.discriminatedUnion('status', [
  z.object({ status: z.literal('would-rollback'), id: opaqueId, operations: z.int().nonnegative(), dryRun: z.literal(true) }),
  z.object({ status: z.literal('unchanged'), id: z.null(), operations: z.literal(0), dryRun: z.literal(true) }),
])

function confirmedRecovery(preview: Preview, result: ModelRow) {
  const plan = recoveryPlan.parse(preview.report)
  if (result.dryRun !== false || plan.id !== result.id || plan.operations !== result.operations) return false
  return plan.status === 'would-rollback'
    ? result.status === 'rolled-back' && result.cleanup === 'complete'
    : result.status === 'unchanged' && (result.cleanup === 'unchanged' || result.cleanup === 'complete')
}

const envelopeFields = { format: z.literal('yss.output'), formatVersion: z.literal(1), command: z.literal(workerCommand) }
const envelope = z.discriminatedUnion('status', [
  z.object({ ...envelopeFields, status: z.literal('ok'), result: z.record(z.string(), z.unknown()) }),
  z.object({ ...envelopeFields, status: z.literal('error'), error: z.object({
    code: z.string(), message: z.string(), context: z.record(z.string(), z.string()).optional(),
  }) }),
])
const conflictCodes = new Set(['CONFLICT', 'CONCURRENT_CHANGE', 'LOCKED', 'RECOVERY_REQUIRED', 'VERSION_CONFLICT'])

function executable() {
  const path = process.env.YSS_WORKBENCH_ENGINEERING_CLI ?? toolPath('yss')
  if (!path || !isAbsolute(path)) {
    throw new WorkbenchError('ENGINEERING_CLI_UNAVAILABLE', '工程维护需要本机 YSS CLI。请安装后重试。', 503)
  }
  return path
}

type ProgressSample = { phase: string; done: number; total: number }
type ProgressStep = ProgressSample & { elapsedMs: number }

// Only take the worker's short counter records. Never log or persist other stderr.
export function workerProgress(onSample: (sample: ProgressSample) => void) {
  let pending = ''
  let discard = false
  return (chunk: Buffer) => {
    const lines = chunk.toString('utf8').split('\n')
    for (const [index, line] of lines.entries()) {
      if (pending.length + line.length > 96) discard = true
      if (!discard) pending += line
      if (index === lines.length - 1) break
      const match = !discard && /^yss-progress\/1 (prepare|write|verify|cleanup|rollback) (\d{1,9}) (\d{1,9})\r?$/.exec(pending)
      pending = ''
      discard = false
      if (match && +match[2] <= +match[3]) onSample({ phase: match[1], done: +match[2], total: +match[3] })
    }
  }
}

function runWorker(binary: string, request: ModelRow, signal: AbortSignal, progress?: (step: ProgressSample) => void): Promise<ModelRow> {
  signal.throwIfAborted()
  const input = Buffer.from(JSON.stringify(request) + '\n')
  if (input.length > maxWorkerBytes) {
    throw new WorkbenchError('INVALID_INPUT', '工程操作输入超过大小限制。', 413)
  }
  return new Promise((resolve, reject) => {
    const child = spawn(binary, [workerFlag], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    if (progress) child.stderr.on('data', workerProgress(progress))
    else child.stderr.resume()
    const chunks: Buffer[] = []
    let length = 0
    let launchError = false
    let stopTimer: NodeJS.Timeout | undefined
    const stop = () => {
      // EOF asks the CLI to cancel through its transaction-aware cancellation path.
      child.stdin.end()
      stopTimer ??= setTimeout(() => child.kill('SIGKILL'), 3500).unref()
    }
    signal.addEventListener('abort', stop, { once: true })
    child.stdin.on('error', () => {})
    child.on('error', () => { launchError = child.pid === undefined })
    child.stdout.on('data', (chunk: Buffer) => {
      length += chunk.length
      if (length <= maxWorkerBytes) chunks.push(chunk)
      else stop()
    })
    child.once('close', (code) => {
      clearTimeout(stopTimer)
      signal.removeEventListener('abort', stop)
      if (launchError) {
        return reject(new WorkbenchError('ENGINEERING_CLI_UNAVAILABLE', '无法启动本机 YSS CLI，请核对安装后重试。', 503))
      }
      let output: unknown
      if (length <= maxWorkerBytes) {
        try { output = JSON.parse(Buffer.concat(chunks, length).toString('utf8')) } catch { /* handled below */ }
      }
      const parsed = envelope.safeParse(output)
      if (parsed.success && parsed.data.status === 'error') {
        const fault = parsed.data.error
        return reject(new WorkbenchError(fault.code, fault.message, conflictCodes.has(fault.code) ? 409 : 400, fault.context))
      }
      if (code === 0 && parsed.success && parsed.data.status === 'ok') return resolve(parsed.data.result)
      if (code === 2 && !parsed.success && !signal.aborted) {
        return reject(new WorkbenchError('ENGINEERING_CLI_INCOMPATIBLE', '本机 YSS CLI 尚不支持工程维护接口，请升级到兼容版本后重试。', 503))
      }
      return reject(new WorkbenchError('ENGINEERING_RESULT_UNKNOWN', '无法核对工程操作结果，请查看目标目录的实际状态。', 503))
    })
    child.stdin.write(input)
  })
}

function mutatesProject(preview: Preview) {
  return preview.request.operation !== 'doctor' && preview.request.operation !== 'skillsList'
}

function existingLockRoot(root: string) {
  try {
    lstatSync(root)
    return root
  } catch (error) {
    if (!missing(error)) throw error
    // A new project reserves its existing parent until publication ends.
    return dirname(root)
  }
}

export interface CliBundleSkillSummary {
  readonly name: string
  readonly description: string
  readonly manualOnly: boolean
  readonly hasExample: boolean
}

export interface CliBundleProfileEntry {
  readonly resources?: Record<string, { references: Record<string,string>; assets: Record<string,string>; missing: string[]; support?: Record<string, string | null> }>
  readonly id: string
  readonly defaultSkills: readonly string[]
  readonly optionalSkills: readonly string[]
  readonly retiredSkills: Readonly<Record<string, { readonly replacements: readonly string[]; readonly reason: string }>>
  readonly skills: Readonly<Record<string, string>>
}

export interface CliBundleCatalogSnapshot {
  readonly bundleDigest: string
  readonly processVersion: string
  readonly profileCatalog: Readonly<Record<string, CliBundleProfileEntry>>
  readonly skillCatalog: Readonly<Record<string, CliBundleSkillSummary>>
}

export interface CliBundleSkillPayload {
  readonly id: string
  readonly profile: string
  readonly skill: string
  readonly name: string
  readonly description: string
  readonly manualOnly: boolean
  readonly hasExample: boolean
  readonly fingerprint: string
  readonly reference?: string | null
  readonly resources?: { references: Record<string,string>; assets: Record<string,string>; missing: string[]; support?: Record<string, string | null> }
  readonly contentDigest: string
  readonly content: string
  readonly bundleDigest: string
}

export class EngineeringService {
  // Only independent maintenance can issue a new recovery preview. A saved
  // legacy preview (including a Home setup preview) is never an authorization.
  private readonly recoverySession = newId()
  private recoveryConfirmation(preview: Preview) {
    return sha256(JSON.stringify([this.recoverySession, preview]))
  }
  private readonly running = new Map<string, { controller: AbortController, done: Promise<void> }>()
  private readonly accepting = new Map<string, { previewId: string, result: Promise<ModelRow> }>()
  private readonly bundleSkillCache = new Map<string, CliBundleSkillPayload>()
  private cliIdentity = ''
  private currentBinary() {
    const binary = executable()
    const stat = statSync(binary)
    const identity = [binary, stat.ino, stat.size, stat.mtimeMs].join(':')
    if (this.cliIdentity !== identity) {
      this.bundleSkillCache.clear()
      this.cachedBundleCatalog = null
      this.cliIdentity = identity
    }
  }
  private cachedBundleCatalog: CliBundleCatalogSnapshot | null = null
  private inflightCatalogWarm: Promise<CliBundleCatalogSnapshot | null> | null = null
  private closing = false

  constructor(
    private readonly store: WorkbenchStore,
    private readonly queue: UnifiedQueueService,
    private readonly onJobChanged: (jobId: string) => void,
  ) {}

  async catalog(signal: AbortSignal) {
    this.currentBinary()
    const started = this.cliIdentity
    const res = await this.read({ action: 'catalog' }, signal)
    this.currentBinary()
    if (started !== this.cliIdentity) throw new WorkbenchError('CONCURRENT_CHANGE','CLI 已升级，请重新读取技能清单。',409)
    const snap = this.extractBundleCatalogSnapshot(res)
    if (snap) this.cachedBundleCatalog = snap
    return res
  }

  cachedCatalogSync(): CliBundleCatalogSnapshot | null {
    if (this.cachedBundleCatalog) try { this.currentBinary() } catch { return null }
    return this.cachedBundleCatalog
  }

  async ensureBundleCatalog(signal?: AbortSignal): Promise<CliBundleCatalogSnapshot | null> {
    try { this.currentBinary() } catch { this.cachedBundleCatalog = null; this.bundleSkillCache.clear(); return null }
    if (this.cachedBundleCatalog) return this.cachedBundleCatalog
    if (this.inflightCatalogWarm) return this.inflightCatalogWarm
    this.inflightCatalogWarm = this.catalog(signal ?? AbortSignal.timeout(15_000))
      .then(() => this.cachedBundleCatalog)
      .catch(() => this.cachedBundleCatalog)
      .finally(() => {
        this.inflightCatalogWarm = null
      })
    return this.inflightCatalogWarm
  }

  async readBundleSkill(
    input: { profile: string; skill: string; reference?: string },
    signal?: AbortSignal,
  ): Promise<CliBundleSkillPayload | null> {
    const cleanProfile = input.profile.trim().toLowerCase()
    const cleanSkill = input.skill.trim()
    if (!cleanProfile || !cleanSkill) return null
    await this.ensureBundleCatalog(signal)
    const digestKey = this.cachedBundleCatalog?.bundleDigest
    if (!digestKey) return null
    const cacheKey = `${digestKey}:${cleanProfile}:${cleanSkill}:${input.reference ?? ''}`
    const cached = this.bundleSkillCache.get(cacheKey)
    if (cached) return cached
    const payload = await this.read(
      {
        action: 'readBundleSkill',
        profile: cleanProfile,
        skill: cleanSkill,
        ...(input.reference ? { reference: input.reference } : {}),
      },
      signal ?? AbortSignal.timeout(15_000),
    ) as unknown as CliBundleSkillPayload
    if (payload?.bundleDigest !== digestKey || this.cachedCatalogSync()?.bundleDigest !== digestKey) {
      this.cachedBundleCatalog = null
      this.bundleSkillCache.clear()
      return null
    }
    if (payload.profile !== cleanProfile || payload.skill !== cleanSkill ||
      (payload.resources && (payload.reference ?? '') !== (input.reference ?? ''))) return null
    if (payload && typeof payload.content === 'string' && typeof payload.fingerprint === 'string') {
      const boundDigestKey = `${payload.bundleDigest || digestKey}:${cleanProfile}:${cleanSkill}:${input.reference ?? ''}`
      this.bundleSkillCache.set(boundDigestKey, payload)
      return payload
    }
    return null
  }

  private extractBundleCatalogSnapshot(res: ModelRow): CliBundleCatalogSnapshot | null {
    const profileCatalog = res.profileCatalog
    const skillCatalog = res.skillCatalog
    const bundleDigest = typeof res.bundleDigest === 'string' ? res.bundleDigest : ''
    const processVersion = typeof res.processVersion === 'string' ? res.processVersion : ''
    if (!profileCatalog || typeof profileCatalog !== 'object' || Array.isArray(profileCatalog)) return null
    if (!skillCatalog || typeof skillCatalog !== 'object' || Array.isArray(skillCatalog)) return null
    return {
      bundleDigest,
      processVersion,
      profileCatalog: profileCatalog as CliBundleCatalogSnapshot['profileCatalog'],
      skillCatalog: skillCatalog as CliBundleCatalogSnapshot['skillCatalog'],
    }
  }

  async inspect(root: string, signal: AbortSignal) {
    const started = new Set(this.running.keys())
    const result = await this.read({ action: 'inspect', root }, signal)
    const latestJobId = this.store.latestEngineeringJobId(String(result.root ?? root))
    // A receipt read during publication may already be stale when the worker returns.
    const inspectAfterJob = !!latestJobId && (started.has(latestJobId) || this.running.has(latestJobId))
    return { ...result, latestJobId, inspectAfterJob }
  }

  async preview(request: unknown, signal: AbortSignal, assertActive: () => void) {
    const result = await this.read({ action: 'preview', request, dataDir: this.store.directory }, signal)
    const preview = previewRecord.parse(result)
    signal.throwIfAborted()
    assertActive()
    if (preview.request.operation === 'recover') {
      if ((request as ModelRow)?.operation !== 'recover' || !recoveryPlan.safeParse(preview.report).success)
        throw new WorkbenchError('CONFLICT', '无法核对恢复预览，请检查本机 CLI 和工程事务。', 409)
      this.store.saveExtension(previewKind, preview.id, { ...preview, recoveryConfirmation: this.recoveryConfirmation(preview) })
    } else this.store.saveExtension(previewKind, preview.id, preview)
    return preview
  }

  private read(input: ModelRow, signal: AbortSignal) {
    return runWorker(executable(), input, AbortSignal.any([signal, AbortSignal.timeout(60_000)]))
  }

  start(body: unknown, signal: AbortSignal, assertActive: () => void, source: 'maintenance' | 'preparation' = 'maintenance') {
    const { previewId, requestId } = executeRequest.parse(body)
    const pending = this.accepting.get(requestId)
    if (pending) {
      if (pending.previewId !== previewId) throw new WorkbenchError('CONFLICT', '执行请求 ID 已用于其他预览。', 409)
      return pending.result
    }
    const result = this.admit(previewId, requestId, signal, assertActive, source)
      .finally(() => this.accepting.delete(requestId))
    this.accepting.set(requestId, { previewId, result })
    return result
  }

  private async admit(previewId: string, requestId: string, signal: AbortSignal, assertActive: () => void,
    source: 'maintenance' | 'preparation') {
    const previous = this.store.jobByRequest(requestId)
    if (previous?.kind === 'engineering' && (previous.engineeringPreviewId === previewId ||
        (previous.engineeringPreviewId === undefined && String(previous.title).endsWith(` · ${previewId}`)))) {
      return previous
    }
    this.assertUnusedRequest(requestId)
    const saved = this.store.extensionById(previewKind, previewId)
    if (!saved) throw new WorkbenchError('NOT_FOUND', '工程预览不存在，请重新预览。', 404)
    const { recoveryConfirmation, ...record } = saved
    const preview = previewRecord.parse(record)
    const { operation } = preview.request
    if (preview.id !== previewId || (operation === 'recover' &&
        (source !== 'maintenance' || recoveryConfirmation !== this.recoveryConfirmation(preview) ||
          !recoveryPlan.safeParse(preview.report).success))) {
      throw new WorkbenchError('CONFLICT', '预览已失效，请在「工程维护」中重新预览并确认当前事务。', 409)
    }
    // Use the actual checked-out directory for in-place scaffold jobs.
    const root = preview.request.intoEmpty===true && operation.startsWith('scaffold') && typeof preview.report.root==='string'
      ? preview.report.root : preview.request.root
    const binary = executable()
    const release = mutatesProject(preview) ? await this.queue.claimImmediateWrite(existingLockRoot(root)) : undefined
    try {
      signal.throwIfAborted()
      assertActive()
      if (this.closing) throw new WorkbenchError('UNAVAILABLE', '工作台正在停止。', 503)
      this.assertUnusedRequest(requestId)
      const jobs = release ? this.store.extensionRows('job') : []
      if (jobs.some(job => job.kind === 'engineering' && job.engineeringPreviewId === previewId &&
          (operation === 'recover' || engineeringNeedsReview(job)))) {
        throw new WorkbenchError('CONFLICT', '该预览已受理，请核对原作业。新的操作需要重新预览。', 409)
      }
      if (jobs.some(job => !terminalJobStatus(String(job.status)) &&
          Array.isArray(job.roots) && job.roots.some(path => typeof path === 'string' && isAbsolute(path) &&
            (inside(path, root) || inside(root, path))))) {
        throw new WorkbenchError('LOCKED', '该工程存在活动作业，请结算后重试。', 409)
      }
      const now = new Date().toISOString()
      const job = {
        id: newId(), kind: 'engineering', title: `${operation} · ${previewId}`, status: 'running',
        engineeringPreviewId: previewId, requestId, roots: [root],
        createdAt: now, updatedAt: now, result: null, error: null,
      }
      this.saveJob(job, 'status', { status: job.status, previewId })
      const controller = new AbortController()
      const done = this.run(job, binary, preview, controller.signal).catch(() => {
        // Keep the persisted job for startup recovery when settlement cannot be saved.
        process.stderr.write('无法保存工程维护作业的结算记录。\n')
      }).finally(() => {
        this.running.delete(job.id)
        release?.()
      })
      this.running.set(job.id, { controller, done })
      return job
    } catch (error) {
      release?.()
      throw error
    }
  }

  private assertUnusedRequest(requestId: string) {
    if (this.store.jobByRequest(requestId) || this.store.mutationReceipt(requestId) ||
        this.store.hasExtension('jobRequest', requestId) || this.store.hasExtension('deletedJobRequest', requestId) ||
        this.queue.findByRequestId(requestId)) {
      throw new WorkbenchError('CONFLICT', '执行请求 ID 已被其他工作台操作使用。', 409)
    }
  }

  private saveJob(job: ModelRow, kind: string, payload: ModelRow) {
    const id = opaqueId.parse(job.id)
    this.store.commitEffects({
      records: [{ kind: 'job', id, payload: job }],
      events: [{ jobId: id, kind, payload, createdAt: String(job.updatedAt) }],
    })
    this.onJobChanged(id)
  }

  private async run(job: ModelRow, binary: string, preview: Preview, signal: AbortSignal) {
    let outcome: ModelRow
    const steps: ProgressStep[] = []
    let started = performance.now()
    let saved = 0
    function observe(sample: ProgressSample) {
      const now = performance.now()
      const last = steps.at(-1)
      if (last) last.elapsedMs = Math.round(now - started)
      const changed = sample.phase !== last?.phase
      if (changed) {
        if (steps.length >= 5) return false
        if (last) started = now
        steps.push({ ...sample, elapsedMs: 0 })
      } else {
        Object.assign(last, sample)
      }
      if (!changed && now - saved < 1250) return false
      saved = now
      return true
    }
    try {
      const result = executionResult.parse(await runWorker(binary, {
        action: 'execute', dataDir: this.store.directory, preview,
        ...(preview.request.operation === 'recover' ? { requireBoundRecovery: true } : {}),
      }, signal, sample => {
        if (!observe(sample) || signal.aborted) return
        try {
          this.saveJob({ ...job, engineeringProgress: steps, updatedAt: new Date().toISOString() }, 'progress', sample)
        } catch {
          // Losing an intermediate observation must never cancel a transaction.
        }
      }))
      const mismatch = preview.request.operation === 'recover' && !confirmedRecovery(preview, result.report)
      const review = result.recoveryRequired || mismatch || engineeringNeedsReview({ result: result.report })
      outcome = {
        status: review ? 'recoveryRequired' : 'completed', result: result.report,
        error: mismatch ? { code: 'RECOVERY_REQUIRED', message: '事务恢复结果或清理状态未能核实，请检查原作业和工程目录。' } : null,
      }
    } catch (error) {
      const cause = error instanceof WorkbenchError ? error
        : new WorkbenchError('ENGINEERING_RESULT_UNKNOWN', '工程操作中断，请核对目标目录后再继续。')
      let status = 'failed'
      if (cause.code === 'CANCELLED') status = 'canceled'
      if (cause.code === 'RECOVERY_REQUIRED' || (mutatesProject(preview) && engineeringNeedsReview({ error: cause }))) {
        status = 'recoveryRequired'
      }
      const message = preview.request.operation === 'recover' && cause.code === 'INVALID_INPUT'
        ? cause.message + '。请核对本机 YSS CLI 是否支持指定事务恢复，升级后重新预览。'
        : cause.message
      outcome = { status, result: null, error: { code: cause.code, message, context: cause.context } }
    }
    const last = steps.at(-1)
    if (last) last.elapsedMs = Math.round(performance.now() - started)
    this.saveJob({ ...job, ...outcome, ...(last ? { engineeringProgress: steps } : {}), updatedAt: new Date().toISOString() }, 'finished', outcome)
  }

  cancel(id: string) {
    const run = this.running.get(id)
    if (!run) return null
    const job = this.store.extensionById('job', id)
    if (!job || terminalJobStatus(String(job.status)) || run.controller.signal.aborted) return job
    const stopping = { ...job, status: 'stopping', updatedAt: new Date().toISOString() }
    this.saveJob(stopping, 'status', { status: 'stopping' })
    run.controller.abort()
    return stopping
  }

  startupReconcile() {
    for (const job of this.store.extensionRows('job')) {
      if (job.kind !== 'engineering' || terminalJobStatus(String(job.status))) continue
      const error = { code: 'RECOVERY_REQUIRED', message: '工作台重启，原工程作业结果待核对。请先检查目标及未完成事务。' }
      const status = 'recoveryRequired'
      this.saveJob({ ...job, status, error, updatedAt: new Date().toISOString() }, 'finished', { status, error })
    }
  }

  async close() {
    this.closing = true
    const running = [...this.running.values()]
    for (const run of running) run.controller.abort()
    await Promise.all(running.map(run => run.done))
  }
}
