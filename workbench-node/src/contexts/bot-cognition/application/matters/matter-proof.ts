import { materialVersion } from './matter-materials.js'
import { createHash } from 'node:crypto'
import { open, realpath } from 'node:fs/promises'
import { constants } from 'node:fs'
import { join } from 'node:path'
import type { ChannelMatter, MatterCommand, MatterEvidence } from '../../../../protocol/contracts/bot-matter.js'
import { sha256, WorkbenchError } from '../../../../protocol.js'
import { channelWork } from '../../../../protocol/contracts/bot-channel-capabilities.js'
import { stepState } from '../../../../protocol/contracts/bot-channel-plan.js'
import type { MatterContext } from './matter-selection.js'
import { pendingScope, validScope } from './matter-state.js'

type FileRef = { projectId: string; path: string }
type Checkout = { path: string; head?: string | null }
export type Observation = { previous: string; head: string | null }
export type ProofResult = { unavailable: string[]; changed?: string }

export function original(source: string): FileRef {
  const i = source.indexOf(':')
  return { projectId: i > 0 ? source.slice(0, i) : '', path: source.slice(i + 1) }
}

// One inspection per project and referenced artifact per decision. Never read a client-supplied absolute path.
export class ProofReader {
  private roots = new Map<string, Promise<Checkout | null>>()
  private hashes = new Map<string, Promise<string | null>>()

  constructor(private checkout: (id: string) => Promise<Checkout>, private allowed: (ref: FileRef) => boolean) {}

  root(id: string) {
    if (!this.roots.has(id)) this.roots.set(id, this.checkout(id).catch(() => null))
    return this.roots.get(id)!
  }

  private async read(ref: FileRef) {
    if (!validScope(ref.path) || ref.path.endsWith('/') || ref.path.split('/').some(p => /^\.git$/i.test(p)) ||
        !this.allowed(ref)) return null
    const checkout = await this.root(ref.projectId)
    if (!checkout) return null
    const path = join(await realpath(checkout.path), ref.path)
    if (await realpath(path) !== path) return null
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const stat = await file.stat()
      if (!stat.isFile() || stat.size > 128 * 1024 * 1024) return null
      const hash = createHash('sha256')
      for await (const buffer of file.createReadStream({ autoClose: false })) hash.update(buffer)
      const after = await file.stat()
      return after.ctimeMs === stat.ctimeMs && after.size === stat.size ? hash.digest('hex') : null
    } finally {
      await file.close()
    }
  }

  async capture(files: FileRef[]) {
    const result: Record<string, string> = {}
    for (const ref of files) {
      const key = ref.projectId + ':' + ref.path
      if (!this.hashes.has(key)) this.hashes.set(key, this.read(ref).catch(() => null))
      const value = await this.hashes.get(key)
      if (value) result[key] = value
    }
    return result
  }

  async captureEvidence(current: ChannelMatter, cmd: Extract<MatterCommand, { action: 'evidence' | 'confirmSource' }>,
    context: MatterContext, files: FileRef[]) {
    const forbidden = (message: string): never => { throw new WorkbenchError('FORBIDDEN', message, 403) }
    const pins = await this.capture(files)
    if (files.some(f => !pins[f.projectId + ':' + f.path])) forbidden('相关原件暂不可读，请核对工程、相对路径和读取权限。')
    if (cmd.action === 'confirmSource' && context.readDigests?.get(cmd.source) !== pins[cmd.source])
      forbidden('请先在本轮读取契约或制品的当前原件。')
    for (const [key, digest] of Object.entries(pins)) {
      const read = context.readDigests?.get(key)
      if (read && read !== digest) forbidden('文件在读取后已变化，请重新读取并实测。')
    }
    if (cmd.action === 'evidence') {
      const adopted = new Set(cmd.dependsOn.length ? cmd.dependsOn : Object.keys(cmd.versions))
      for (const key of adopted) for (const parent of current.versionDependencies[key] ?? []) adopted.add(parent)
      for (const name of [...adopted].filter(n => context.projectIds?.includes(n))) {
        if (!files.some(f => f.projectId === name)) forbidden('请为工程 ' + name + ' 指定实际采用的文件或制品。')
        if ((await this.root(name))?.head !== cmd.versions[name]) forbidden('实际检出与取证版本不一致，请先核对版本。')
      }
    }
    return pins
  }

  async inspect(m: ChannelMatter, e: MatterEvidence, pins: Record<string, Record<string, string>>,
    projects: Set<string>, observed: Map<string, Observation>, invalid: Set<string>) {
    const result: ProofResult = { unavailable: [] }
    if (!e.dependsOn.length) result.unavailable.push('缺少原取证依赖，请补充实测')
    for (const name of e.dependsOn) {
      if (name === 'materials' && !e.projectId && !e.files?.length && e.versions[name] === materialVersion(m)) continue
      if (!m.projectId) { result.unavailable.push(name); continue }
      if (projects.has(name)) {
        const root = await this.root(name)
        observed.set(name, { previous: e.versions[name]!, head: root?.head ?? null })
        const files = e.files?.filter(f => f.projectId === name) ?? []
        if (!root?.head || !files.length) result.unavailable.push(name)
        const current = await this.capture(files)
        for (const f of files) {
          const key = name + ':' + f.path
          if (!current[key] || !pins[e.id]?.[key]) result.unavailable.push(key)
          else if (current[key] !== pins[e.id]?.[key]) result.changed = key
        }
      } else {
        const label = m.verifiedLabels?.findLast(v => v.name === name && v.value === e.versions[name] && v.checkIds.includes(e.checkId))
        if (!label) { result.unavailable.push(name); continue }
        const key = 'label:' + label.at + ':' + name
        const value = (await this.capture([original(label.source)]))[label.source]
        if (!value || value !== pins[key]?.[label.source]) {
          result.unavailable.push(name)
          if (value) invalid.add(key)
        }
      }
    }
    return result
  }
}

// Each transition is keyed by its settled predecessor. A failed test may
// trigger a scoped correction; missing proof can only trigger a read.
export function repairChecks(m: ChannelMatter) {
  if (m.readOnly || m.deferred || m.takenOver || m.writeHolds?.length || m.sourceChange ||
      m.proposedGoal || m.deliveryAmbiguous || m.budget.blockReason || pendingScope(m) ||
      m.plan?.confirmation === 'required' || m.deliveries.length ||
      !m.scopes.some(s => s.status === 'approved' && s.assistantId === m.hostId && s.projectId === m.projectId)) return []
  const start = m.rounds.findLast(r => !r.automatic && ['coordinate', 'continue'].includes(r.intent ?? ''))?.startedAt ?? m.createdAt
  return m.checks.filter(c => {
    if (c.status !== 'failed' || c.stepKey) return false
    const e = m.evidence.find(p => p.id === c.evidenceId)
    if (!e || !e.measured || e.passed || e.independent || e.stale || e.unavailable?.length || !e.toolEventIds?.length ||
        e.projectId !== m.projectId || e.assistantId !== m.hostId || e.at < start) return false
    const failures = m.evidence.filter(p => p.checkId === c.id && p.at >= start).slice(-2)
    return failures.length < 2 || failures.some(p => p.passed || p.actual !== e.actual || p.environment !== e.environment)
  })
}

export function evidenceRequest(m: ChannelMatter) {
  const last = m.rounds.at(-1)
  if (m.deferred || m.takenOver || m.proposedGoal || !last || last.status !== 'completed' || last.automation || last.delegationId ||
      !['coordinate', 'continue', 'receipt', 'collectEvidence'].includes(last.intent ?? '') ||
      ['completed','stopping','terminated'].includes(m.status) || (!m.home && channelWork(m.goal).home) || m.sourceChange || m.writeHolds?.length || m.deliveryAmbiguous ||
      m.deliveries.length || m.budget.blockReason || m.unavailableMemberIds.length ||
      m.plan?.confirmation === 'required' || pendingScope(m) ||
      m.rounds.some(r => r.pendingPaths?.length) || m.receipts.some(r => r.status !== 'processed') ||
      m.tasks.some(t => t.batchId && !m.receipts.some(r => r.batchId === t.batchId)) ||
      m.plan?.steps.some(s => s.independent || s.projectChanged || s.write && stepState(m, s) !== '已核实' && s.assistantId !== m.hostId)) return
  const repair = repairChecks(m)
  if (repair.length && !last.requestId?.startsWith('repair_')) {
    const requestId = 'repair_' + sha256(last.jobId)
    if (m.rounds.some(r => r.requestId === requestId)) return
    return { assistantId: m.hostId, requestId,
      prompt: '按原目标仅修复以下本轮实测失败项：' + repair.map(c => c.id).join('、') +
        '。先 inspect，按原许可和原工程范围用 implement 修复，再实测受影响项并登记结果。不能修改验收条件、代签或扩大权限。无法继续时用 block 记录原因。' }
  }
  if (last.intent === 'collectEvidence') return
  const gaps = m.checks.filter(c => {
    const proof = m.evidence.find(e => e.id === c.evidenceId)
    return !c.stepKey && !proof?.independent && (c.status === 'pending' || c.status === 'returned' ||
      c.status === 'stale' || c.status === 'passed' && !proof?.toolEventIds?.length || (c.status === 'failed' && proof?.jobId !== last.jobId) || !!proof?.unavailable?.length)
  })
  if (m.checks.length && !gaps.length) return
  const key = 'proof_' + sha256(last.jobId)
  if (m.rounds.some(r => r.requestId === key)) return
  const prompt = '自动核验本次推进的实际成果。' + (gaps.length
    ? '仅补测以下检查项，保留其他结果。' + gaps.map(c => c.id).join('、')
    : '依据本事项已明确的目标建立可验证的验收条件并逐项实测。')
  return { assistantId: m.hostId, requestId: key, prompt }
}

/** Collect the current evidence first. Publication of the result remains version-guarded by the caller. */
export async function inspectMatterProof(m: ChannelMatter, projectIds: string[], reader: ProofReader,
    pins: Parameters<ProofReader['inspect']>[2], inspectCombination: () => Promise<unknown>,
    writtenHead: (id: string, attempt: number, digest: string) => Promise<string | null>) {
  const projects = new Set(!m.projectId ? [] : [m.projectId, ...projectIds, ...m.rounds.map(r => r.projectId ?? ''),
    ...m.tasks.map(t => t.projectId ?? ''), ...m.evidence.flatMap(e => e.files?.map(f => f.projectId) ?? [])])
  const observed = new Map<string, Observation>()
  const results = new Map<string, ProofResult>()
  const invalid = new Set<string>()
  let combination: ProofResult | undefined
  for (const e of m.evidence) {
    if (e.stale || !m.checks.some(c => c.evidenceId === e.id)) continue
    if (e.combination) {
      combination ??= await inspectCombination().then(() => ({ unavailable:[] }),
        () => ({ unavailable:['本次组合的候选、实测凭据或读取范围无法核对'] }))
      results.set(e.id,combination)
    } else results.set(e.id, await reader.inspect(m, e, pins, projects, observed, invalid))
  }
  const written = new Map<string, string | null>()
  for (const task of m.tasks) {
    if (task.candidate !== 'written' || !task.validation?.verified) continue
    const head = await writtenHead(task.id, task.attempt, task.validation.digest).catch(() => null)
    written.set(task.id + '/' + task.attempt, head)
  }
  return { observed, results, invalid, written }
}
