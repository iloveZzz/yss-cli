import { isUtf8 } from 'node:buffer'
import { relative, sep } from 'node:path'
import { asDeliveryTask, DELIVERY_TASK_KIND } from '../contexts/delivery-autonomy/index.js'
import { command } from '../contexts/team-forge/index.js'
import { materialDigest, type CapturedFile } from '../contexts/spec-governance/index.js'
import { localIssueRound } from '../contexts/spec-governance/index.js'
import { sha256, WorkbenchError } from '../protocol.js'
import { teamRepositoryIdentity } from '../contexts/team-forge/index.js'
import { getRoot, type Workbench } from '../contexts/spec-governance/index.js'
import { id, type OldRound } from './protocol.js'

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

function oldCandidates(workbench: Workbench, specId: string): OldRound[] {
  const { store } = workbench
  const rows: OldRound[] = []
  const current = store.extensionById('currentLifecycleGoal', specId)
  const unsorted = store.extensionRows('lifecycleGoal', '$.goal.specId', specId)
  const version = current?.goalVersion ?? unsorted.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0]?.goalVersion
  const issue = localIssueRound(workbench, specId, {})
  if (issue.bound || issue.adoptedLocally || issue.rounds.length) {
    const row = issue.summary as Record<string, unknown> | null
    rows.push({
      kind: 'issue', id: oldKey(row?.round), targetVersion: oldKey(version), state: 'unknown', coverage: 'unknown',
      items: [], steps: [], reference: '本机留存的主工单轮次。请在原工单入口核对远端、采用版及覆盖范围。',
    })
  }
  const sync = store.extensionById('lifecycleSyncBinding', specId) ??
    store.extensionRows('lifecycleSyncBinding', '$.specId', specId)[0]
  if (sync && !issue.bound) rows.push({
    kind: 'git', id: oldKey(sync.identity ?? sync.stableSpecId ?? specId), targetVersion: oldKey(version),
    state: 'unknown', coverage: 'unknown', items: [], steps: [],
    reference: '原 Git 分支同步绑定。请从原入口读取最新共享版本并核对覆盖。',
  })
  if (version && !issue.bound && !sync) {
    const cancelled = store.extensionRows('lifecycleGoalCancellation', '$.specId', specId)
      .some(row => row.goalVersion === version)
    const round = store.extensionRows('lifecycleGoalRound', '$.specId', specId).find(row => row.goalVersion === version)
    if (!cancelled) rows.push({
      kind: 'local', id: oldKey(round?.roundId ?? version), targetVersion: oldKey(version), state: 'unknown',
      coverage: 'unknown', items: [], steps: [], reference: '现存本机轮次。请在原本机生命周期入口核对终态及实际覆盖。',
    })
  }
  const deliveries = store.extensionRows(DELIVERY_TASK_KIND)
    .map(asDeliveryTask)
    .filter((task): task is NonNullable<typeof task> => task !== null && task.source.specId === specId)
  for (const task of deliveries) {
    if (task.teamBinding?.mode === 'localOnly') continue
    if (task.teamBinding?.bindingState === 'ended') continue
    if (task.status === 'canceled' || task.status === 'passed') continue
    const scope = task.scopes.at(-1)
    if (!scope) continue
    const validItems = scope.draft.items.filter(item => id.safeParse(item).success)
    rows.push({
      kind: 'local',
      id: oldKey('bot-' + task.id),
      targetVersion: oldKey(task.source.version),
      state: 'active',
      coverage: validItems.length > 0 ? 'selected' : 'all',
      items: validItems,
      steps: [],
      reference: `本机活跃 Bot 工程交付任务（${scope.draft.goal.slice(0, 120)} · 状态 ${task.status}）。请在开轮前核对归属或处置。`,
    })
  }
  return rows
}

export async function localIdentity(workbench: Workbench, specId: string, signal: AbortSignal) {
  const spec = workbench.spec(specId)
  const project = workbench.project(String(spec.projectId))
  const root = getRoot(project)
  const run = async (...args: string[]) => {
    const output = await command('git', ['-C', root, ...args], signal)
    if (output.code !== 0) throw new WorkbenchError('RECOVERY_REQUIRED', '无法核对登记工程的 Git 来源或检出。', 409)
    return output.stdout
  }
  const [top, head, remotes, status] = await Promise.all([
    run('rev-parse', '--show-toplevel'), run('rev-parse', '--verify', 'HEAD'),
    run('remote', 'get-url', '--all', 'origin'), run('status', '--porcelain', '--untracked-files=normal'),
  ])
  const repositories = [...new Set(remotes.trim().split('\n').map(teamRepositoryIdentity))]
  if (repositories.length !== 1 || !repositories[0]) {
    throw new WorkbenchError('RECOVERY_REQUIRED', '登记工程的 Git 来源不能唯一核实，请核对 origin。', 409)
  }
  const path = relative(top.trim(), root).split(sep).filter(Boolean).concat(String(spec.sourcePath)).join('/')
  const dirty = !!status.trim()
  let specDigest: string | undefined
  let sourceDigest: string | undefined
  let sourceProblem: string | undefined
  let equivalentSpecDigests: string[] | undefined
  let clauses: { id: string, rule: string }[] = []
  try {
    const captured = workbench.captureVersion(spec, root)
    specDigest = captured.digest
    const primary = captured.files.find(file => file.path === spec.sourcePath)
    sourceDigest = primary ? sha256(primary.bytes) : undefined
    const text = primary?.bytes.toString('utf8') ?? ''
    const acceptance = new Map<string, string>()
    for (const line of text.split('\n')) {
      const match = /^\s*\|\s*(?:\*\*)?(AC-[A-Za-z0-9-]+)[^|]*\|([^|]+)\|([^|]+)\|/i.exec(line)
      if (match && !acceptance.has(match[1])) acceptance.set(match[1], match[2].trim() + ' · ' + match[3].trim())
    }
    clauses = Array.from(acceptance, ([id, rule]) => ({ id, rule }))
    if (!dirty) {
      const digests = await equivalentCheckoutDigests(root, captured.scope, captured.files, signal)
      equivalentSpecDigests = digests.filter(digest => digest !== specDigest)
    }
  } catch {
    sourceProblem = '当前设备无法完整核对规格材料。'
  }
  return {
    source: { kind: 'file' as const, repository: repositories[0], path }, title: String(spec.title), specDigest, sourceDigest,
    clauses, candidate: head.trim(), dirty, sourceProblem, equivalentSpecDigests,
    active: spec.active === true && project.active === true, oldCandidates: oldCandidates(workbench, specId),
  }
}

