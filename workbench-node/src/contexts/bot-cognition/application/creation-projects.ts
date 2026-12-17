import { z } from 'zod'
import { getRoot, inside } from '../../../kernel/paths.js'
import { digest, identifier, sha256, WorkbenchError } from '../../../protocol.js'
import type { ProjectReadiness } from '../../../protocol/contracts/bot-project-readiness.js'
import { inspectProjectGit, initializeProjectGit, projectIdentityMatches } from '../../execution-sandbox/index.js'
import type { Workbench } from '../../spec-governance/index.js'
import type { PrepareProjects, SetupOperation } from '../domain/setup-schema.js'

type Access = (id: string, mode: 'read' | 'write') => Promise<void>
type Probe = Awaited<ReturnType<typeof inspectProjectGit>>
type Item = { root: string, probe: Probe, item: ProjectReadiness }
const confirmationList = z.array(z.strictObject({ projectId: identifier, digest, independent: z.boolean() })).max(256)
const projectList = z.array(identifier).max(256)

function fail(message: string, projectId?: string): never {
  throw new WorkbenchError('PROJECT_CHANGED', message, 409, { projectId: projectId ?? '', recovery: 'recheck' })
}

/** Only interactive creation routes can supply write access. A proposal never carries that capability. */
export class CreationProjects {
  private readonly pending = new Map<string, Promise<unknown>>()

  constructor(private readonly workbench: Workbench, private readonly claim?: (key: string) => () => void) {}

  // A racing retry must read the first request's persistent receipt, with its own payload and rights.
  async serial<T>(key: string, run: () => Promise<T>): Promise<T> {
    const previous = this.pending.get(key)
    const task = (previous ?? Promise.resolve()).then(run, run)
    this.pending.set(key, task)
    try { return await task } finally { if (this.pending.get(key) === task) this.pending.delete(key) }
  }

  private root(id: string) {
    const project = this.workbench.project(id)
    if (project.active !== true) fail('所选工程已停用，请重新选择。', id)
    const root = getRoot(project)
    if (inside(this.workbench.store.directory, root) || inside(root, this.workbench.store.directory))
      fail('工作台数据目录与工程目录不能重叠。', id)
    return root
  }

  private async scan(input: unknown, access: Access, preview: boolean) {
    const items: ProjectReadiness[] = []
    const entries: Item[] = []
    const roots = new Map<string, Probe>()
    for (const id of new Set(projectList.parse(input))) {
      await access(id, 'read')
      let name = id
      try {
        name = String(this.workbench.project(id).name ?? id)
        const root = this.root(id)
        const probe = roots.get(root) ?? await inspectProjectGit(root)
        roots.set(root, probe)
        if (this.root(id) !== root) fail('所选目录已变化，请重新检查。', id)
        const { parentRoot } = probe
        const nested = parentRoot && probe.canInitialize
        const status = nested ? 'manual_required' as const : probe.status
        const reason = nested ? '当前目录属于父仓，请先在父仓完成首次提交或选择独立工程。' : probe.reason
        const canInitialize = !nested && probe.canInitialize
        if (canInitialize) await access(id, 'write')
        const item = { projectId: id, name, path: root, parentRoot, status, reason, canInitialize,
          digest: sha256(JSON.stringify([id, probe.digest])) }
        items.push(item)
        entries.push({ root, probe, item })
      } catch (error) {
        const reason = error instanceof WorkbenchError ? error.message : '无法读写工程目录，请核对目录及权限。'
        if (!preview) this.report(id, error, reason)
        const detail = error instanceof WorkbenchError && typeof error.context?.detail === 'string' ? error.context.detail : undefined
        const missing = (error as NodeJS.ErrnoException)?.code === 'ENOENT'
        items.push({ projectId: id, name, ...(missing ? {directory:'missing' as const} : {}), status: 'unavailable', canInitialize: false, reason, detail, digest: '' })
      }
    }
    return { entries, items }
  }

  private report(projectId: string, cause: unknown, fallback: string): never {
    const error = cause instanceof WorkbenchError ? cause : new WorkbenchError('PROJECT_UNAVAILABLE', fallback, 409)
    throw new WorkbenchError(error.code, error.message, error.status, { projectId, ...error.context, recovery: 'recheck' })
  }

  async preview(ids: unknown, access: Access) {
    return (await this.scan(ids, access, true)).items
  }

  // Keep refreshable confirmations outside the stable proposal/manual creation fingerprint.
  request(body: unknown, access: Access) {
    const { projectConfirmations, ...content } = z.record(z.string(), z.unknown()).parse(body ?? {})
    const confirmations = confirmationList.optional().parse(projectConfirmations)
    const prepareProjects: PrepareProjects = async (ids, guard, checkout) => {
      const checkouts = new Map<string, Record<string, unknown>>()
      if (!ids.length && !confirmations?.length) return checkouts
      const { entries } = await this.scan(ids, access, false)
      const byId = new Map(confirmations?.map(c => [c.projectId, c]))
      if (confirmations && (confirmations.length !== byId.size || entries.length !== byId.size))
        fail('确认的工程范围已变化，请重新检查。')
      const targets = new Map<string, Item>()
      for (const entry of entries) {
        const { item, root } = entry
        const confirmation = byId.get(item.projectId)
        if (!item.canInitialize && item.status !== 'ready') fail(item.reason, item.projectId)
        if (item.canInitialize && !confirmation) fail('请先核对工程，选择「初始化并创建」或「初始化并应用」。', item.projectId)
        if (confirmations && (!confirmation || confirmation.digest !== item.digest ||
            confirmation.independent !== (item.status === 'needs_independent_repo')))
          fail('工程或独立仓库确认已变化，请重新检查。', item.projectId)
        if (item.canInitialize) targets.set(root, entry)
      }
      const releases = new Map<string, () => void>()
      const claim = (key: string) => {
        if (!this.claim) fail('当前入口无法申请工程写锁。')
        if (!releases.has(key)) releases.set(key, this.claim(key))
      }
      const expected = new Map(entries.map(e => [e.root, e.probe]))
      const current = () => {
        guard()
        for (const { item, root } of entries) {
          try {
            if (this.root(item.projectId) !== root || !projectIdentityMatches(root, expected.get(root)!))
              fail('工程目录或仓库已变更，请重新核对。', item.projectId)
          } catch (cause) {
            this.report(item.projectId, cause, '无法确认工程目录或仓库，请重新检查。')
          }
        }
      }
      let projectId = ''
      try {
        current()
        const sorted = [...targets.keys()].sort()
        for (const root of sorted) {
          const { probe, item } = targets.get(root)!
          projectId = item.projectId
          claim(probe.directoryKey)
          if (probe.status === 'needs_initial_commit' && probe.repositoryKey) claim(probe.repositoryKey)
        }
        for (const root of sorted) {
          const { item, probe } = targets.get(root)!
          projectId = item.projectId
          const authorize = async () => {
            for (const e of entries) if (e.root === root) await access(e.item.projectId, 'write')
          }
          expected.set(root, await initializeProjectGit(root, probe, { claim, guard: current, authorize }))
        }
        for (const e of entries) {
          projectId = e.item.projectId
          await access(projectId, targets.has(e.root) ? 'write' : 'read')
          const pin = await checkout(projectId)
          const verified = expected.get(e.root)!
          if (pin.path !== e.root || pin.head !== verified.head || pin.repositoryKey !== verified.repositoryKey ||
              pin.worktreeKey !== verified.worktreeKey ||
              (await inspectProjectGit(e.root)).digest !== verified.digest)
            fail('工程已变化，请重新检查后继续。', projectId)
          checkouts.set(projectId, pin)
        }
        current()
        return checkouts
      } catch (error) {
        this.report(projectId, error, '工程初始化未完成，请重新检查后继续。')
      } finally {
        for (const release of [...releases.values()].reverse()) release()
      }
    }
    // A replay reads the receipt with today's access, never reinitializes or revalidates old confirmations.
    const checkReplay = async (operations: readonly SetupOperation[]) => {
      const ids = new Set<string>()
      for (const op of operations) {
        if (op.kind === 'create_assistant' && op.projectBindingId) ids.add(op.projectBindingId)
        if (op.kind === 'create_channel') {
          if (op.mainProjectId) ids.add(op.mainProjectId)
          for (const id of Object.values(op.memberProjects ?? {})) ids.add(id)
        }
      }
      for (const id of ids) await access(id, 'read')
    }
    return { content, prepareProjects, checkReplay }
  }
}
