import { teamCatalog } from './team-catalog.js'
import { isUtf8 } from 'node:buffer'
import { command } from '../infrastructure/forge.js'
import { teamRepositoryIdentity } from '../infrastructure/repository-sources.js'
import {
  getRoot, acceptedClauses,
  materialDigest,
  type CapturedFile,
  type SpecGovernanceRepository,
  type Workbench,
} from '../../spec-governance/index.js'
import { sha256, WorkbenchError } from '../../../protocol.js'
import { id, type OldRound } from '../domain/team-protocol.js'

export interface ActiveDeliveryCandidate {
  readonly id: string
  readonly status: string
  readonly sourceVersion: string
  readonly goal: string
  readonly items: readonly string[]
}

export interface LocalIdentitySources {
  readonly specGovernance?: Pick<SpecGovernanceRepository, 'readLegacyLifecycleSnapshot' | 'localIssueRound'>
  readonly listActiveDeliveries?: (specId: string) => readonly ActiveDeliveryCandidate[]
}

const oldKey = (value: unknown) => typeof value === 'string' && id.safeParse(value).success ? value : 'unverified'

async function equivalentCheckoutDigests(root: string, scope: string, files: CapturedFile[], signal: AbortSignal) {
  const result = await command('git', ['-C', root, '--literal-pathspecs', 'ls-files', '--eol', '-z', '--',
    ...files.map(file => file.path)], signal)
  if (result.code !== 0) return []
  const lineEndings = new Map<string, string>()
  for (const row of result.stdout.split('\0')) {
    const tab = row.indexOf('\t')
    if (tab < 0) continue
    const entry = /^i\/lf\s+w\/(lf|crlf)\s+attr\/(?:text(?:=auto)?)?\s*$/.exec(row.slice(0, tab))
    if (entry) lineEndings.set(row.slice(tab + 1), entry[1])
  }
  // Compare the two normal text checkouts without replacing the recorded material digest.
  return ['lf', 'crlf'].map(ending => materialDigest(scope, files.map(file => {
    const current = lineEndings.get(file.path)
    if (!current || current === ending || file.bytes.includes(0) || !isUtf8(file.bytes)) return file
    const lf = file.bytes.toString('utf8').replaceAll('\r\n', '\n')
    return { path: file.path, sha256: sha256(ending === 'lf' ? lf : lf.replaceAll('\n', '\r\n')) }
  })))
}

function oldCandidates(workbench: Workbench, specId: string, sources?: LocalIdentitySources): OldRound[] {
  const rows: OldRound[] = []
  const legacy = sources?.specGovernance?.readLegacyLifecycleSnapshot(specId)
  const version = legacy?.goalVersion
  const issue = sources?.specGovernance?.localIssueRound(specId, {}) ?? { bound: false, adoptedLocally: false, rounds: [], summary: null }
  if (issue.bound || issue.adoptedLocally || issue.rounds.length) {
    const row = issue.summary as Record<string, unknown> | null
    rows.push({
      kind: 'issue', id: oldKey(row?.round), targetVersion: oldKey(version), state: 'unknown', coverage: 'unknown',
      items: [], steps: [], reference: '本机留存的主工单轮次。请在原工单入口核对远端、采用版及覆盖范围。',
    })
  }
  const sync = legacy?.syncBinding ?? null
  if (sync && !issue.bound) rows.push({
    kind: 'git', id: oldKey(sync.identity ?? sync.stableSpecId ?? specId), targetVersion: oldKey(version),
    state: 'unknown', coverage: 'unknown', items: [], steps: [],
    reference: '原 Git 分支同步绑定。请从原入口读取最新共享版本并核对覆盖。',
  })
  if (version && !issue.bound && !sync && !legacy?.cancelled) {
    rows.push({
      kind: 'local', id: oldKey(legacy?.localRoundId ?? version), targetVersion: oldKey(version), state: 'unknown',
      coverage: 'unknown', items: [], steps: [], reference: '现存本机轮次。请在原本机生命周期入口核对终态及实际覆盖。',
    })
  }
  for (const task of sources?.listActiveDeliveries?.(specId) ?? []) {
    const validItems = task.items.filter(item => id.safeParse(item).success)
    rows.push({
      kind: 'local',
      id: oldKey('bot-' + task.id),
      targetVersion: oldKey(task.sourceVersion),
      state: 'active',
      coverage: validItems.length > 0 ? 'selected' : 'all',
      items: validItems,
      steps: [],
      reference: `本机活跃 Bot 工程交付任务（${task.goal.slice(0, 120)} · 状态 ${task.status}）。请在开轮前核对归属或处置。`,
    })
  }
  return rows
}

export async function localIdentity(
  workbench: Workbench,
  specId: string,
  signal: AbortSignal,
  sources?: LocalIdentitySources,
) {
  const spec = workbench.spec(specId)
  const project = workbench.project(String(spec.projectId))
  const root = getRoot(project)
  const run = async (...args: string[]) => {
    const output = await command('git', ['-C', root, ...args], signal)
    if (output.code !== 0) throw new WorkbenchError('RECOVERY_REQUIRED', '无法核对登记工程的 Git 来源或检出。', 409)
    return output.stdout
  }
  const [top, head, remotes, status] = await Promise.all([
    run('rev-parse', '--show-prefix'), run('rev-parse', '--verify', 'HEAD'),
    run('remote', 'get-url', '--all', 'origin'), run('status', '--porcelain', '--untracked-files=normal'),
  ])
  const repositories = [...new Set(remotes.trim().split('\n').map(teamRepositoryIdentity))]
  if (repositories.length !== 1 || !repositories[0]) {
    throw new WorkbenchError('RECOVERY_REQUIRED', '登记工程的 Git 来源不能唯一核实，请核对 origin。', 409)
  }
  const path = top.replace(/\r?\n$/,'') + String(spec.sourcePath)
  const dirty = !!status.trim()
  let specDigest: string | undefined
  let sourceDigest: string | undefined
  let sourceProblem: string | undefined
  let equivalentSpecDigests: string[] | undefined
  let catalog = teamCatalog('', '', path, '')
  try {
    const partial = workbench.store && acceptedClauses(workbench,spec)
    if (partial) {
      specDigest = partial.digest
      sourceDigest = partial.sourceDigest
      catalog = teamCatalog(partial.text,partial.scope,path,partial.digest,partial)
    } else {
      const captured = workbench.captureVersion(spec, root)
      const primary = captured.files.find(file => file.path === spec.sourcePath)
      if (!primary || !isUtf8(primary.bytes)) throw new Error('主文不可读')
      if (workbench.store && workbench.adoptedVersion(spec,root) !== captured.digest &&
          workbench.adoptedVersion(spec,root) !== captured.normalizedDigest) throw new Error('当前文件尚未采用')
      specDigest = captured.digest
      sourceDigest = sha256(primary.bytes)
      catalog = teamCatalog(primary.bytes.toString('utf8'),captured.scope,path,captured.digest)
      if (!dirty) {
        const digests = await equivalentCheckoutDigests(root, captured.scope, captured.files, signal)
        equivalentSpecDigests = digests.filter(digest => digest !== specDigest)
      }
    }
  } catch {
    sourceProblem = '当前设备无法核实已采用材料，请核对来源和未纳入的差异。'
  }
  return {
    source: { kind: 'file' as const, repository: repositories[0], path }, title: String(spec.title), specDigest, sourceDigest,
    ...catalog, candidate: head.trim(), dirty, sourceProblem, equivalentSpecDigests,
    active: spec.active === true && project.active === true, oldCandidates: oldCandidates(workbench, specId, sources),
  }
}

