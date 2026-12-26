import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { sha256, WorkbenchError } from '../../protocol.js'
import { catalog, compare, component, driverPath, extract, invalid, readTrust, receive, verifyFiles,
  type Component, type Manifest } from './packages.js'
import { ExtensionRepository, type Candidate, type Release } from './repository.js'

export type Action = 'install' | 'update' | 'rollback' | 'uninstall' | 'cancel'
type Job = {
  id: string, component: Component, received: number, total: number, message?: string,
  phase: 'downloading' | 'verifying' | 'installing' | 'done' | 'failed' | 'cancelled'
}
type Hooks = {
  external: () => Promise<{ version: string } | undefined>
  busy: () => boolean
  memory: (directory?: string) => Promise<void>
  driver: (binary?: string) => void
}
type Upload = AsyncIterable<Uint8Array>

function message(cause: unknown) {
  if (cause instanceof WorkbenchError) return cause.message
  if (cause instanceof SyntaxError || (cause instanceof Error && cause.name === 'ZodError')) return '扩展清单格式不正确。'
  if ((cause as NodeJS.ErrnoException)?.code === 'ENOSPC') return '磁盘空间不足，请释放空间后重试。'
  return '扩展操作失败，请检查文件、来源和组件兼容性后重试。'
}

export class DesktopExtensions {
  private readonly repo: ExtensionRepository
  private readonly problems = new Map<Component, string>()
  private remote: Manifest[] = []
  private job?: Job
  private active?: Promise<void>
  private cancel?: AbortController
  private closing = false

  constructor(directory: string, databaseId: string, version: string, private readonly hooks: Hooks) {
    this.repo = new ExtensionRepository(sha256(JSON.stringify([directory, databaseId])), readTrust(version))
  }

  async restore() {
    let entries: Release[]
    try {
      await this.repo.recover()
      entries = this.repo.read()
    } catch {
      console.warn('无法读取共享扩展安装记录，基础功能仍可用。')
      return
    }
    for (const item of entries.filter(r => r.current.includes(this.repo.workspace))) {
      try {
        await verifyFiles(this.repo.path(item), this.repo.manifest(item), AbortSignal.timeout(60000), false)
        await this.apply(item.id, item)
      } catch (err) { this.problems.set(item.id, message(err)) }
    }
  }

  async close() {
    this.closing = true
    this.cancel?.abort()
    await this.active
  }

  private async refresh() {
    try { this.remote = await catalog(this.repo.trust) }
    catch (err) {
      this.remote = []
      throw invalid(err instanceof WorkbenchError ? err.message : '无法读取在线扩展目录，可改用本地包。')
    }
  }

  async overview(refresh = false) {
    if (refresh) await this.refresh()
    const { trust, workspace } = this.repo
    const entries = this.repo.read()
    const external = await this.hooks.external()
    const items = component.options.map(id => {
      const current = entries.find(r => r.id === id && r.current.includes(workspace))
      const previous = entries.find(r => r.id === id && r.previous.includes(workspace))
      const shared = !current ? this.repo.newest(entries, id) : undefined
      const refs = current ?? shared
      const otherWorkspaces = new Set([...(refs?.current ?? []), ...(refs?.previous ?? [])].filter(w => w !== workspace)).size
      if (id === 'cua-driver' && external && !current)
        return { id, source: 'external', version: external.version, otherWorkspaces }
      const found = this.remote.find(m => m.id === id && (!current || compare(m.version, current.version) > 0))
      const issue = this.problems.get(id)
      return {
        id, source: issue ? 'broken' : current ? 'managed' : 'missing',
        version: current?.version, previousVersion: previous?.version, installedBytes: current?.bytes,
        availableVersion: found?.version, downloadBytes: found?.size, sharedVersion: shared?.version, otherWorkspaces,
        issue: issue ?? (id === 'cua-driver' && external
          ? '优先使用外部驱动 v' + external.version + '。此处仅管理 YSS 安装的副本。' : undefined),
      }
    })
    return { supported: true, trusted: !!trust.key, online: !!trust.url, items, job: this.job }
  }

  async change(id: Component, action: Action, jobId?: string, file?: Upload, expectedVersion?: string) {
    if (action === 'cancel') {
      if (!this.job || this.job.id !== jobId || this.job.component !== id || this.job.phase !== 'downloading')
        throw invalid('下载状态已变化，请刷新。')
      this.cancel?.abort()
      await this.active
      return this.overview()
    }
    if (this.closing || this.active) throw invalid('工作台正在退出或有其他扩展任务，请稍后重试。')
    if (action !== 'uninstall' && !this.repo.trust.key) throw invalid('此版本未配置扩展验签公钥。')
    const job: Job = { id: randomBytes(16).toString('hex'), component: id,
      phase: 'verifying', received: 0, total: 0 }
    this.job = job
    const controller = new AbortController()
    this.cancel = controller
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10 * 60 * 1000)])
    // Keep the request stream alive through upload. Verification/activation and online
    // transfers run independently of the settings view and can be polled after navigation.
    let uploaded!: () => void
    const upload = new Promise<void>(resolve => { uploaded = resolve })
    this.active = this.perform(job, action, signal, file, uploaded, expectedVersion).then(() => {
      job.phase = 'done'
      job.message = action === 'uninstall' ? '已解除此工作台的组件关联。'
        : id === 'cua-driver' ? '驱动已安装，请检查系统权限。' : '本地增强检索组件已就绪。'
    }).catch(cause => {
      job.phase = controller.signal.aborted ? 'cancelled' : 'failed'
      job.message = job.phase === 'cancelled' ? '下载已取消。' : message(cause)
    }).finally(() => {
      uploaded()
      this.active = undefined
      this.cancel = undefined
    })
    if (file) await upload
    return this.overview()
  }

  private async apply(id: Component, item?: Release) {
    const directory = item && this.repo.path(item)
    if (id === 'claude-mem') await this.hooks.memory(directory)
    else this.hooks.driver(directory && driverPath(directory))
  }

  private async perform(job: Job, action: Action, signal: AbortSignal, file: Upload | undefined, received: () => void, expectedVersion?: string) {
    const id = job.component
    const entries = this.repo.read()
    let source: Manifest | Upload | undefined = file
    if (!file && (action === 'update' || (action === 'install' && (this.problems.has(id) || !this.repo.newest(entries, id))))) {
      job.phase = 'downloading'
      if (!this.remote.length) await this.refresh()
      signal.throwIfAborted()
      source = this.remote.find(m => m.id === id)
      if (!source) throw invalid('未找到兼容的在线版本。')
      if (expectedVersion && source.version !== expectedVersion) throw invalid('在线版本已变化，请重新确认。')
      job.total = source.size
    }
    let stage: ReturnType<ExtensionRepository['stage']> | undefined
    try {
      let candidate: Candidate | undefined
      if (source) {
        stage = this.repo.stage()
        const archive = join(stage.path, 'download.tgz')
        const dir = join(stage.path, 'content')
        const data = await receive(archive, id, this.repo.trust, source, signal, (count, total) => {
          job.received = count
          job.total = total
        })
        job.phase = 'verifying'
        received()
        await extract(archive, dir, signal)
        const bytes = await verifyFiles(dir, data.manifest, signal, true)
        candidate = { ...data, bytes, dir }
      }
      await this.repo.exclusive(signal, async (items, check) => {
        const { workspace } = this.repo
        const old = items.find(r => r.id === id && r.current.includes(workspace))
        if (id === 'cua-driver') {
          if (this.hooks.busy()) throw invalid('桌面控制正在使用，结束后再切换驱动。')
          if (!old && await this.hooks.external()) throw invalid('已有兼容的外部驱动，请刷新组件状态。')
        }
        let next: Release | undefined
        if (action === 'uninstall') {
          if (!old) throw invalid('当前工作台未关联此组件。')
        } else if (action === 'rollback') {
          next = items.find(r => r.id === id && r.previous.includes(workspace))
          if (!next) throw invalid('没有可回滚的版本。')
        } else if (candidate) {
          const m = candidate.manifest
          if (old && compare(m.version, old.version) < 0) throw invalid('请选择更新的版本或使用回滚。')
          next = items.find(r => r.id === id && r.version === m.version)
          if (next && this.repo.manifest(next).treeSha256 !== m.treeSha256)
            throw invalid('此版本已有不同内容，请使用新的版本号。')
        } else {
          next = this.repo.newest(items, id)
          if (!next) throw invalid('本机版本已变化，请刷新。')
        }
        const targetVersion = action === 'uninstall' ? old?.version : next?.version ?? candidate?.manifest.version
        if (expectedVersion && expectedVersion !== targetVersion) throw invalid('组件版本已变化，请刷新后重试。')
        if (next) {
          const meta = this.repo.manifest(next)
          try {
            await verifyFiles(this.repo.path(next), meta, signal, !candidate)
          } catch (error) {
            if (next === old) this.problems.set(id, '已安装的组件无法核验，请重新导入签名包修复。')
            if (!candidate || signal.aborted) throw error
            check()
            next = await this.repo.add(items, candidate, next)
          }
        }
        signal.throwIfAborted()
        check()
        job.phase = 'installing'
        if (!next && candidate) next = await this.repo.add(items, candidate)
        if (next && old && next !== old && action !== 'rollback' && compare(next.version, old.version) < 0)
          throw invalid('当前版本已更新，请刷新。')
        // Repairing the same version must keep the existing rollback pin.
        // Never promote a damaged release over the last working backup.
        let fallback = old
        if (old && next && next.version !== old.version) {
          if (!this.problems.has(id)) {
            try { await verifyFiles(this.repo.path(old), this.repo.manifest(old), signal, false) }
            catch { this.problems.set(id, '当前版本损坏，请重新导入签名包。') }
          }
          if (this.problems.has(id)) fallback = items.find(r => r.id === id && r.previous.includes(workspace))
        }
        signal.throwIfAborted()
        try {
          await this.apply(id, next)
          check()
          if (next?.version !== old?.version) this.repo.bind(items, id, next, fallback)
          this.problems.delete(id)
        } catch (error) {
          await this.apply(id, this.problems.has(id) ? undefined : old)
          throw error
        }
        await this.repo.collect(items, id, signal, check)
      })
    } finally {
      if (stage) await stage.dispose().catch(() => {})
    }
  }
}
