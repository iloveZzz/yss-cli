import { reusableCases } from './board-progress-case-library.js'
import { scanManagedContent } from '../../../kernel/security/sanitize.js'
import { acceptanceMethod } from '../../../protocol/acceptance-criteria.js'
import { EvidenceReferences } from '../../../protocol/evidence-references.js'
import { observationResult, previewableSelf, reviewedBySelf, type Work } from '../../../protocol/acceptance-board.js'
import type { EvidencePreview, ProjectCheck, ProjectRecheck, ProjectReview, ReviewChoice } from '../../../protocol/board-progress.js'
import { assignmentObstacle, boardObstacle, measurementComparisons, conflict, inspectDelivery, openPriorClauses, ownedBoardTask } from '../../../contexts/team-forge/index.js'
import {
  ReviewReferences, checkMeasurement, contractReview, deliveryFiles, dependencyPartition, getRoot, hasProjectProof, localReader, measurementWorkspace, observationIssue,
  projectProof, proofFiles, proofIndex, referencePin, retainInputs, manualScope, peerWorkspaceIssue,
  type MeasurementPlan, type MeasurementOrigin, type ReviewCheckout as Checkout,
  type ReviewOrigin as Origin, type ReviewPin as Pin,
} from '../../../contexts/spec-governance/index.js'
import { planScenarios, verificationSources } from '../../../contexts/execution-sandbox/index.js'
import { load, localContext, now, save, type Context } from './acceptance-board-source.js'
import { previewEvidence } from './board-progress-preview.js'
import type { ReviewSpace, ReviewReceipt } from './board-progress-review-model.js'
export type { ReviewSpace, ReviewReceipt } from './board-progress-review-model.js'
import { confirmedTrial, inspectTrials, planTrial, type TrialPlan } from './board-progress-trial-plan.js'
import { hash, type Board, type PreviewFacts, type Session } from './board-progress-model.js'

type Reference = Origin & { scope: string }
type Key = Pick<Session, 'identity' | 'spec' | 'version'>
type Home = ReviewSpace['home']
type Candidate = { group: ProjectReview; row: ProjectCheck; basis: string; operation: string; last?: ReviewReceipt; joint?: ReviewReceipt['joint']; comparison?: string; git?: MeasurementOrigin; reference?: Reference }
type ReviewState = {
  previews: Map<string, EvidencePreview>; groups: ProjectReview[]; rows: Map<string, Candidate>
  issues: Map<string, string>; holds: Map<string, string>; rechecks: Map<string, ProjectRecheck>
  captures: Map<string, MeasurementPlan>
  trials: Map<string, TrialPlan>
}

function matches(t: Work, key: Pick<Key, 'spec' | 'version'>, preview = false) {
  return t.scope?.spec === key.spec && t.scope.version === key.version && !t.hidden &&
    !t.personal && t.executor === 'human' && (reviewedBySelf(t) || preview && previewableSelf(t))
}

export async function reviewSpace(ctx: Context, key: Key, source: string,
  allowed: Set<string>, preview?: PreviewFacts): Promise<ReviewSpace | undefined> {
  const board = load(ctx, key.identity)
  if (!allowed.has(source) || (!preview && !board.tasks.some(t => matches(t,key)))) return
  const reader=localReader(ctx.workbench,key.spec,allowed)
  if (reader?.version!==key.version || reader.projectId!==source) return
  let home: Home
  try { home = await (preview ? preview.home() : ctx.specGovernance.channelHomeBindings(source)) } catch { return }
  // Reuse the read-only preview within one response, never across a decision.
  const pins = new Map<string, Pin>()
  const checkouts = new Map<string, Checkout>()
  const history = board.reviews?.filter(r => r.spec === key.spec).reverse() ?? []
  const projects = (home?.projects.map(p => p.projectId) ?? [source]).filter(id => allowed.has(id))
  const discover = !reader.issues?.length && !reader.notices.length && reader.mentionCoverage==='complete' &&
    reader.acs.length>0 && reader.acs.length<=500 && !ctx.deliveryRepo.teamIdsForProject(source).length
  const localProjects=discover?projects.filter(id=>!ctx.deliveryRepo.teamIdsForProject(id).length &&
    !home?.projects.find(m=>m.projectId===id)?.readOnly):[]
  const peers: (() => Promise<void>)[] = []
  let exported = false
  for (let i = 0; i < projects.length; i += 4) {
    await Promise.all(projects.slice(i, i + 4).map(async id => {
      try {
        const c = await (preview ? preview.checkout(id) : ctx.botsAdmin.checkout(id))
        const bound = home?.projects.find(p => p.projectId === id)
        if (c.projectId !== id || (bound && bound.root !== c.path)) return
        pins.set(id, { entry: bound?.entryId ?? '本工程', head: c.head,
          digest: hash([id, bound?.pin, c.repositoryKey, c.worktreeKey, c.managedIdentity, c.path, c.branch, c.head]) })
        const checkout: Checkout = { root: c.path, branch: c.branch, repository: bound?.repository, key: hash([id, bound?.pin, c.repositoryKey, c.worktreeKey, c.path, c.branch]) }
        checkouts.set(id, checkout)
        const bases = new Set<string>()
        for (const receipt of history) {
          if (id === source && receipt.reference?.key === checkout.key) bases.add(receipt.reference.pin.head)
          if (receipt.git?.peer?.key === checkout.key) {
            bases.add(receipt.git.peer.pin.head)
            bases.add(receipt.git.peer.checked)
          }
          if (id === receipt.project && receipt.git?.key === checkout.key) {
            bases.add(receipt.git.pin.head)
            bases.add(receipt.git.checked)
          }
        }
        bases.delete(c.head)
        // The first offer and the decision must see the same working tree too.
        const inspect = async () => {
          checkout.inventory = await verificationSources.reviewChanges(c.path, c.head, c.branch, bases, id !== source && !!bound?.repository)
        }
        const proof = hasProjectProof(c.path)
        if (proof) exported = true
        if (bases.size || proof || localProjects.includes(id)) await inspect()
        else if (id !== source) peers.push(inspect)
      } catch { /* An unverifiable checkout cannot support a receipt. */ }
    }))
  }
  // An API peer may have no export of its own. Inspect it at most once.
  if (exported) for (let i = 0; i < peers.length; i += 4)
    await Promise.allSettled(peers.slice(i, i + 4).map(read => read()))
  const space: ReviewSpace = { source, home, pins, checkouts, snapshots: new Map() }
  const tasks = new Set(board.tasks.filter(t => matches(t,key,!!preview)).map(t=>t.id))
  const previous=board.localTrials?.filter(r=>tasks.has(r.task)).flatMap(r=>r.projects)??[]
  await inspectTrials(space,[...localProjects,...previous])
  if (discover) {
    const available=localProjects.flatMap(project=>{
      const tree=space.snapshots.get(project), checkout=checkouts.get(project)
      return tree && checkout?.root ? [{project,key:checkout.key,catalog:tree.catalog,root:checkout.root,files:tree.files,stamp:tree.stamp}] : []
    })
    const recipes=reusableCases(board,key)
    space.scenarios=await planScenarios(reader,available.length===localProjects.length?available:[],recipes)
  }
  return space
}

// Only a direct decision from the immediately preceding assignment can be
// presented again. Never bridge a missing edition, a withdrawal or an
// inherited decision. This lookup itself grants no authority.
function priorMeasurements(board: Board, key: Key, local: ReturnType<typeof localContext>,
  tasks: Map<string, Work>, comparable: (id: string, receipt: ReviewReceipt) => boolean) {
  const prior = new Map<string, { task: Work; receipt: ReviewReceipt }>()
  const previous = new Map<string, Work>()
  for (const task of board.tasks) {
    if (task.scope?.spec !== key.spec || task.scope.version === key.version) continue
    for (const id of task.scope.clauses)
      if (tasks.has(id) && task.number > (previous.get(id)?.number ?? -1)) previous.set(id, task)
  }
  const last = new Map(board.reviews?.filter(r => r.spec === key.spec && r.version !== key.version).map(r => [r.clause, r]))
  for (const [id, task] of previous) {
    const target = tasks.get(id)!
    const receipt = last.get(id)
    if (receipt?.decision !== 'use' ||
        receipt.task !== task.id || task.number >= target.number || task.scope?.version !== receipt.version ||
        task.scope.primary !== target.scope?.primary || !matches(task, receipt) ||
        !ownedBoardTask(local, task) || task.manualActor !== local.actor || task.delivery?.length || task.attempts.length ||
        assignmentObstacle(local, board, task) || board.progress?.some(b => b.spec === key.spec &&
          b.version === receipt.version && b.runs.some(r => r.clause === id))) continue
    if (comparable(id, receipt)) prior.set(id, { task, receipt })
  }
  return prior
}

// This projection never contributes a Bot proof, a signature or a run. The
// decision is local to this identity, this edition and the original assignment.
export function reviewState(ctx: Context, key: Key, allowed: Set<string>, board: Board, space?: ReviewSpace, preview = false): ReviewState {
  const groups: ProjectReview[] = []
  const rows = new Map<string, Candidate>()
  const issues = new Map<string, string>()
  const holds = new Map<string, string>()
  const previews = new Map<string, EvidencePreview>()
  const affected = new Map<string, string>()
  const rechecks = new Map<string, ProjectRecheck>()
  const captures = new Map<string, MeasurementPlan>()
  const trials = new Map<string, TrialPlan>()
  const trialCandidates = new Map<ProjectCheck, TrialPlan>()
  const result = { groups, rows, issues, holds, previews, rechecks, captures, trials }
  if (!space || !allowed.has(space.source)) return result
  const { source, home } = space
  const local = localContext(ctx, allowed)
  const reader = local.reader(key.spec)
  if (reader?.version !== key.version || reader.projectId !== source || reader.issues?.length) return result
  const tasks = new Map<string, Work>()
  const active = new Set(board.progress?.find(b => b.spec === key.spec && b.version === key.version)?.runs.map(r => r.clause))
  const ongoing = openPriorClauses(local, board, key.spec, key.version)
  for (const task of board.tasks) {
    if (!matches(task, key, preview) || !ownedBoardTask(local, task) || task.manualActor !== local.actor ||
        task.delivery?.length || task.attempts.length || !task.projects.includes(source)) continue
    try {
      if (boardObstacle(local, board, task)) continue
      for (const clause of task.scope!.clauses) {
        if (active.has(clause) || ongoing.has(clause)) continue
        const plan = inspectDelivery(local, board, { spec: key.spec, version: key.version, clause })
        if (previewableSelf(task) ? plan.action !== 'resume' || plan.task !== task.id : plan.action !== 'create') continue
        if ((tasks.get(clause)?.number ?? -1) < task.number) tasks.set(clause, task)
      }
    } catch { /* Ineligible work never supplies the authority for a review. */ }
  }
  if (!tasks.size) return result
  const pendingTasks = new Set([...tasks.values()].filter(previewableSelf).map(t => t.id))
  const projects = new Set([source, ...(home?.projects.map(p => p.projectId) ?? [])])
  const links = new EvidenceReferences()
  const incomplete = new Set<string>()
  const references = new ReviewReferences()
  const view = localReader(ctx.workbench, key.spec, allowed, true, links, false, references)
  if (view.version !== reader.version || view.projectId !== source) return result
  const scoped = references.select(view)
  const specPin = space.pins.get(source)
  const comparisons = measurementComparisons(view, scoped.versions)
  // Old receipts continue to require their exact whole-document comparison.
  const legacy = scoped.versions.size && board.reviews?.some(r => r.spec === key.spec && r.comparison && !r.reference)
    ? measurementComparisons(view) : comparisons
  const sourceCheckout = space.checkouts.get(source)
  const allReferences = view.evidence.filter(f => f.kind === '引用文档').map(f => [f.source, f.version])
  const paths = new Set([view.sourcePath!, ...allReferences.map(ref => ref[0]!)])
  const incompleteRefs = view.mentionCoverage !== 'complete' || !!view.notices.length
  const missing = [...references.unavailable].find(verificationSources.safePath)
  const missingReference = missing ? '无法读取引用「' + missing + '」，请先恢复资料。' : '引用或原始依据未完整读取，请先核对资料。'
  function comparisonFor(id: string, receipt?: ReviewReceipt, whole = false) {
    const pin = whole || incompleteRefs ? specPin : referencePin(specPin, sourceCheckout, paths, receipt?.reference)
    const digest = (whole ? legacy : comparisons).get(id)
    return digest && pin ? hash([digest, pin]) : hash([key.spec, key.version, view.sourcePath, pin,
      view.mentionCoverage, view.notices, whole ? allReferences : scoped.versions.get(id) ?? allReferences])
  }
  const agrees = (id: string, receipt: ReviewReceipt) =>
    receipt.comparison === comparisonFor(id, receipt, !receipt.reference)
  // The original dependency declaration can still be verified even after
  // a new observation or an edited AC has superseded its result.
  const declarations = new Map<string, ReviewReceipt>()
  const prior = priorMeasurements(board, key, local, tasks, (id, r) => {
    if (!specPin || !comparisons.has(id)) return false
    // An inherited decision is never a source for another reuse. Still tell the
    // owner when a known, non-portable build has moved since that decision.
    if (!r.comparison) {
      const pin = space.pins.get(r.project)
      if (preview && pin && r.git && !r.git.partition && !r.git.working &&
          r.git.key === space.checkouts.get(r.project)?.key && pin.head !== r.git.checked)
        affected.set(id, pin.entry + ' 提交已变，上次核对未覆盖当前版本。请补验本条。')
      return false
    }
    declarations.set(id, r)
    if (agrees(id, r)) return true
    // An unverified checkout or a changed reference is not evidence of a test failure.
    if (r.reference && referencePin(specPin, sourceCheckout, paths, r.reference)?.digest === r.reference.pin.digest) {
      if (r.reference.scope !== hash(scoped.versions.get(id) ?? allReferences))
        issues.set(id, '相关引用已变，请先核对适用规则。')
      else affected.set(id, '验收条件、对应需求或共同约束已变，请按本版补验。')
    }
    return false
  })
  const versions = new Set([...declarations.values()].map(r => r.version))
  view.evidence.push(...reader.evidence)
  const manifests: { project: string; file: string; name: string; root: string; proof: NonNullable<ReturnType<typeof projectProof>> }[] = []
  for (const project of projects) {
    if (!allowed.has(project)) continue
    const p = ctx.workbench.store.find('projects', project)
    if (!p?.active || (p.disposition ?? 'registered') !== 'registered') {
      incomplete.add(project)
      continue
    }
    const bound = home?.projects.find(x => x.projectId === project)
    if (bound && p.rootPath !== bound.root) return result
    const complete = deliveryFiles(view, p, links, (file, body) => {
      const proof = projectProof(body, view, versions)
      if (proof && verificationSources.safePath(file)) manifests.push({ project, file, name: String(p.name), root: getRoot(p), proof })
    }, versions)
    if (!complete) incomplete.add(project)
  }
  links.resolve()
  // Own-edition observations (including conflicts or failures) always win.
  // A partial inventory cannot rule out a more recent counterexample.
  if (incomplete.size || projects.size !== space.pins.size) {
    for (const id of prior.keys()) issues.set(id, '参与工程或原件未读全，请核实后再比较上版。')
    prior.clear()
    declarations.clear()
  }
  for (const fact of view.evidence) {
    if (fact.version !== key.version || !fact.stages.includes('verification')) continue
    for (const id of fact.clauses) {
      prior.delete(id)
      // A current observation supersedes the old plan even without a manifest.
      // Ask for the original before suggesting another run.
      if (pendingTasks.has(tasks.get(id)?.id ?? '')) {
        affected.delete(id)
        issues.set(id, '本版已有记录，请核实原件、最新结果与反例。')
      }
    }
  }
  const indexes = new Map<string, ReturnType<typeof proofIndex>>()
  const clauses = new Map(view.acs.map(c => [c.id, c]))
  const receipts = new Map(board.reviews?.filter(r => r.spec === key.spec && r.version === key.version).map(r => [r.clause, r]))
  const checked = new Map<string, ReturnType<typeof proofFiles>>()
  const verify = contractReview(verificationSources.safePath)
  const sources = new Map([...space.pins].map(([id, pin]) => [pin, { pin, checkout: space.checkouts.get(id) }]))
  const ambiguous = new Set<string>()
  const coveredTasks = new Set<string>()
  const latest = new Map<string, ProjectCheck>()
  const differences = new Map<ProjectCheck, Pick<ProjectRecheck, 'changed' | 'unavailable' | 'source'> & { project: string }>()
  const failures = new Map<ProjectCheck, string>()
  const requirements = new Map<ProjectCheck, string[]>()
  const manual = new Map<ProjectCheck, MeasurementPlan>()
  const bindings = new Map<ProjectCheck, string>()
  const historical = new Map<string, Set<string>>()
  const partitions = new Map(manifests.map(({ proof }) => [proof, dependencyPartition(proof)]))
  const retained = new Map<string, ReturnType<typeof retainInputs>>()
  for (const { project, proof } of manifests) {
    if (proof.version === key.version) continue
    const checkout = space.checkouts.get(project)
    const head = space.pins.get(project)?.head
    if (!checkout || !head) continue
    retained.set(project, retainInputs(retained.get(project), partitions.get(proof)!, declarations,
      project, proof.version, checkout, head))
  }
  const workspaces = new Map<string, ReturnType<typeof measurementWorkspace>>()
  for (const { project, file, name, root, proof } of manifests) {
    const original = proof.version !== key.version
    if (original && !prior.size) continue
    const index = indexes.get(proof.version) ?? proofIndex(view, proof.version)
    indexes.set(proof.version, index)
    const files = checked.get(project) ?? proofFiles(root, verificationSources.safePath)
    checked.set(project, files)
    if (!workspaces.has(project))
      workspaces.set(project, measurementWorkspace(space.checkouts.get(project), retained.get(project), root, verificationSources.safePath))
    if (!proof.files.every(f => verificationSources.safePath(f.path))) continue
    const author = space.pins.get(project)
    const checkout = space.checkouts.get(project)
    const partition = partitions.get(proof)!
    const accepted = new Map<string, string>()
    for (const r of board.reviews ?? []) {
      if (r.spec !== key.spec || r.version !== proof.version || r.project !== project) continue
      if (r.git?.partition === partition.digest && r.decision === 'use') accepted.set(r.clause, r.git.pin.digest)
      else accepted.delete(r.clause)
    }
    const byTask = new Map<string, ProjectReview>()
    // A conflicting check in the same export must not disappear just because
    // its digest is unreadable. Later, separate exports can still resolve it.
    const declared = new Set<string>()
    const repeated = new Set<string>()
    for (const op of proof.operations) for (const item of op.checks) {
      if (declared.has(item.clause)) repeated.add(item.clause)
      declared.add(item.clause)
    }
    for (const op of proof.operations) {
      if (!op.artifacts.every(f => verificationSources.safePath(f.path) && f.path.startsWith('proofs/'))) continue
      if (op.files?.some(f => !verificationSources.safePath(f.path))) continue
      let partial = incomplete.has(project)
      const peers = (op.peers ?? []).flatMap(entry => {
        const id = home?.projects.find(p => p.entryId === entry)?.projectId
        if (id && incomplete.has(id)) partial = true
        const pin = id && id !== project && allowed.has(id) && space.pins.get(id)
        return pin ? [pin] : []
      })
      const pins = author ? [author, ...peers] : []
      const pairing = { verify, sources: pins.map(pin => sources.get(pin)!) }
      const pinned = !!author && peers.length === (op.peers?.length ?? 0)
      for (const item of op.checks) {
        const clause = item.clause
        const task = tasks.get(clause)
        const ac = clauses.get(clause)
        if (!task || !ac) continue
        const outputs = [...op.artifacts, ...item.artifacts ?? []]
        const artifacts = historical.get(clause) ?? new Set<string>()
        for (const f of outputs) artifacts.add(f.sha256)
        historical.set(clause, artifacts)
        const from = original ? prior.get(clause) : undefined
        if (original && (!from || from.receipt.version !== proof.version || from.receipt.project !== project)) continue
        coveredTasks.add(task.id)
        if (repeated.has(clause)) {
          issues.set(clause, '同一清单包含本条的多份依据，请核对后保留唯一实测。')
          continue
        }
        if (item.files?.some(f => !verificationSources.safePath(f.path)) ||
            item.artifacts?.some(f => !verificationSources.safePath(f.path) || !f.path.startsWith('proofs/'))) {
          issues.set(clause, '本条来源无法核对，请检查工程内的受测文件和实测原件。')
          continue
        }
        const fact = index.locate(project, file, item)
        if (!fact) { issues.set(clause, '原记录、编号或摘要不一致。'); continue }
        const trace = index.trace(fact, clause, local.now)
        // Recompute the original basis, including the source task revision,
        // pins, counterexamples and declared files. Never restamp the fact.
        const last = receipts.get(clause)
        const current = last?.fact === fact.id && last.project === project ? last.git : undefined
        const origin = from?.receipt.git?.peer
        const carry = origin && {
          origin, last: current?.peer,
          siblings: [...declarations.values()].flatMap(r => r.task === from.task.id && r.project === project &&
            r.git?.peer && r.git.pin.digest === author?.digest ? [r.git.peer] : []),
        }
        const material = files(proof.files, op, item, { ...pairing, carry })
        if (material.changedPeer && material.issue) affected.set(clause, material.issue)
        if (material.differences?.changed.length && !material.differences.unavailable.length)
          affected.set(clause, material.issue)
        const method = acceptanceMethod(ac)
        const measured = method.kind === 'measured' && op.scope === '本地交互' && !op.peers?.length &&
          !!material.scopedCases && [...proof.files, ...op.files ?? [], ...item.files ?? []].some(f => f.path.startsWith('src/'))
        const git = author && checkout && checkMeasurement(author, checkout, partition, item, measured,
          workspaces.get(project), accepted, from?.receipt.git ?? current, current)
        if (material.peer && git?.stamp) git.stamp = { ...git.stamp, peer: material.peer }
        const measuredPins = git?.original ? [git.original] : origin && material.peer ? [author, origin.pin] : pins
        const basisOf = (work: Work) => hash([key.identity, key.spec, work.scope!.version, source, home?.id, measuredPins, project, root, file,
          work.id, work.revision, work.scope!.basis, proof.files, op.id, op.scope, op.environment, op.target, op.artifacts,
          item, trace?.chain, ...op.files ? [op.files] : []])
        if (from && (from.receipt.fact !== fact.id || from.receipt.operation !== op.id || !trace ||
            from.receipt.basis !== basisOf(from.task))) {
          issues.set(clause, material.issue ?? git?.issue ?? '上版任务、工程或原件依据已变，请核对后补验。')
          continue
        }
        let issue: string | undefined
        if (from && !measured && !material.verified?.runtime)
          issue = material.issue ?? '上版材料缺少可比对的用例或实际运行记录，请复核本版。'
        else if (!material.issue && last?.git?.peer && !material.peer)
          issue = '上次已核对部署，当前记录缺少对应的部署依据。'
        else if (!pinned) issue = '参与实测的工程或版本无法核对。'
        else if (partial) issue = '参与工程的实测记录未读全，请先核对文件数量和可读性。'
        else if (incompleteRefs) issue = missingReference
        else issue = material.issue ?? git?.issue ?? observationIssue(ac, fact, item, op) ??
          (!trace ? '需核对引用、反例和最新实测。' : undefined)
        const group: ProjectReview = byTask.get(task.id) ?? {
          task: task.id, number: task.number, revision: '', project, source: name + ' · .yss/spec-evidence/' + file,
          files: proof.files, operations: [],
        }
        byTask.set(task.id, group)
        let operation = group.operations.find(o => o.id === op.id)
        if (!operation) {
          operation = { id: op.id, scope: op.scope, environment: op.environment, files: op.files,
            revisions: pins.map(({ entry, head }) => ({ entry, head })), artifacts: op.artifacts, checks: [] }
          group.operations.push(operation)
        }
        const basis = from ? hash([basisOf(task), from.receipt.basis, from.receipt.request, from.receipt.at,
          ...material.peer ? [pins, material.peer.current] : []]) : basisOf(task)
        const comparison = from ? undefined : comparisonFor(clause)
        const reference = specPin && sourceCheckout && { pin: specPin, key: sourceCheckout.key,
          scope: hash(scoped.versions.get(clause) ?? allReferences) }
        const changed = last?.basis !== basis || !!issue || !!git?.confirm || !!git?.otherChanges && !current?.working ||
          (!from && (!!last.comparison || method.kind === 'both' && last.decision === 'use') && !agrees(clause, last))
        const reviewedAt = !changed && last.decision === 'use' ? last.at : undefined
        const row: ProjectCheck = {
          otherChanges: git?.otherChanges,
          references: scoped.labels.get(clause),
          referenceChanged: changed && !!last?.reference && reference?.scope !== last.reference.scope || undefined,
          commits: git?.original && author && { original: git.original.head, current: author.head },
          reusedFrom: from && { number: from.task.number, version: proof.version, at: from.receipt.at },
          experience: method.kind === 'both' ? { role: method.role,
            notes: reviewedAt ? last?.notes?.map(({ at, observation }) => ({ at, observation })) : undefined } : undefined,
          clause, record: item.recordId, digest: item.sha256, fact: fact.id, at: fact.at ?? '',
          previous: trace?.previous ?? [], points: item.points, issue,
          deployment: issue ? undefined : material.deployment,
          files: item.files, artifacts: item.artifacts, verified: issue ? undefined : material.verified,
          needsRetest: (!issue && last?.basis === basis && last.decision === 'recheck') || undefined,
          priorReview: last?.task === task.id && last.project === project ?
            { at: last.at, decision: last.decision, changed } : undefined,
          reviewedAt,
        }
        const simple = !issue && !row.otherChanges && !row.experience && !row.previous.length
        const runtime = row.verified?.runtime
        if (simple && !row.reviewedAt && !row.needsRetest && !last && (measured && git?.stamp?.partition || runtime))
          row.selectableTogether = true
        // Retain just enough to distinguish a shared correction from two
        // different changes to observations. A new timestamp or filename alone
        // is not a correction. No backfill of receipts lacking this information.
        const joint = simple && !from && runtime && !item.artifacts?.length && trace?.chain.length === 1 ? {
          scope: hash([task.revision, home?.id, pins, op.environment, op.target, runtime.operation, row.verified?.contract]),
          shared: hash([proof.files, op.files, op.artifacts]),
          item: hash([fact.actor, fact.scenario, fact.action, fact.observation, fact.limits, item.files, item.points,
            item.readings?.map(r => [r.path.split('/').at(-1), r.pointer, r.value])]),
        } : undefined
        operation.checks.push(row)
        const failed = !original && trace && pinned && !partial && !incompleteRefs &&
          observationResult(fact) === 'failed' && fact.kind === '原件标注 · 本人复验'
        const priorTrial = board.localTrials?.findLast(r=>r.task===task.id && r.clause===clause)
        if (!issue && !original && priorTrial?.original===fact.id) {
          // Returning to the original checkout cannot erase a later finding.
          // Keep the new round until a different, verified source supersedes it.
          differences.set(row,{project,source:group.source,changed:[],unavailable:[]})
          row.issue=issue='本轮复验已接续原记录。'
        } else if (material.differences && issue === material.issue) {
          differences.set(row, { project, source: group.source, ...material.differences })
          // Changing the inputs after a failure is not proof of a fix.
          if (failed) failures.set(row, fact.observation)
        } else if (failed && !material.issue && !git?.issue) {
          differences.set(row, { project, source: group.source, changed: [], unavailable: [] })
          failures.set(row, fact.observation)
          row.issue = issue = '上次复验未通过，请修复后重新实测。'
        }
        if (trace && differences.has(row)) {
          const inputs = material.currentFiles ?? (!material.issue ? [...proof.files,...op.files ?? [],...item.files ?? []] : undefined)
          const peerIssue = op.peers?.length && inputs ? peerWorkspaceIssue(pairing.sources, inputs) : undefined
          const gaps = [material.dependencyIssue, peerIssue].filter((value): value is string => !!value)
          if (gaps.length) requirements.set(row, gaps)
          const token = hash([basis, comparison, home?.revision, inputs, pins, gaps])
          bindings.set(row, token)
          const scope = manualScope(ac, op.scope, outputs, op.target)
          if (scope && inputs && !original && !home?.projects.find(p => p.projectId === project)?.readOnly && !item.readings && !item.points &&
              !last?.git?.peer && !task.needsAcceptance && !task.signoffs && trace.chain.length < 499 &&
              (!material.simple || material.simple())) {
            const other = (op.peers ?? []).map(entry => home?.projects.find(p => p.entryId === entry)?.projectId)
            if (pinned && !partial && !incompleteRefs && !op.target && other.every((id):id is string=>!!id)) {
              const origin = hash([key.identity,key.spec,key.version,comparison,home?.revision,root,file,op.id,op.scope,outputs,item,trace.chain])
              const candidate = planTrial(ctx, space, board, task, ac, project, other, inputs, origin, scope,fact.id)
              if (candidate) trialCandidates.set(row,candidate)
            }
            if (!gaps.length) manual.set(row, { project, root, ac, specId:key.spec, version:key.version, previous:item.recordId,
              scope, target:op.target, peers:op.peers, token, inputs, artifacts:[] })
          }
        }
        if (trace) latest.set(clause, row)
        if (issue) { issues.set(clause, issue); continue }
        if (rows.has(clause)) ambiguous.add(clause)
        rows.set(clause, { row, basis, joint, operation: op.id, group, last, comparison, git: git?.stamp, reference })
      }
    }
    groups.push(...byTask.values())
  }
  // trace requires a unique latest observation and a complete chain of
  // counterexamples. Older sources stay in the Playbook, not as extra work.
  // Keep conflicts on the same fact visible, even if two manifests claim it.
  for (const group of groups) {
    for (const op of group.operations)
      op.checks = op.checks.filter(row => !latest.has(row.clause) || latest.get(row.clause)?.fact === row.fact)
    group.operations = group.operations.filter(op => op.checks.length)
  }
  result.groups = groups.filter(group => group.operations.length && !pendingTasks.has(group.task))
  for (const [clause, row] of latest)
    if (row.issue && !rows.has(clause)) issues.set(clause, row.issue)
  for (const id of ambiguous) {
    rows.delete(id)
    issues.set(id, '多份清单指向同一验收条件，请先核对原件。')
  }
  // Never mix a correction with a first review or an unrelated correction.
  // Every row must independently have a current, complete result.
  const repairs = new Map<string, ProjectCheck[]>()
  for (const { row, joint, group, last, comparison, operation } of rows.values()) {
    if (!joint || !last?.joint || last.decision !== 'use' || !row.priorReview?.changed || row.referenceChanged ||
        last.comparison !== comparison || last.joint.scope !== joint.scope ||
        last.joint.item !== joint.item || last.joint.shared === joint.shared) continue
    const id = hash(['repair', group.task, group.project, group.source, operation, last.request, last.operation,
      joint.scope, last.joint.shared, joint.shared])
    const batch = repairs.get(id) ?? []
    batch.push(row)
    repairs.set(id, batch)
  }
  for (const [id, batch] of repairs)
    if (batch.length > 1) for (const row of batch) row.repairGroup = id

  for (const group of result.groups) {
    const states = group.operations.flatMap(op => op.checks.map(row => {
      if (ambiguous.has(row.clause)) {
        row.issue = issues.get(row.clause)
        row.selectableTogether = undefined
        row.reviewedAt = undefined
        if (row.priorReview) row.priorReview.changed = true
      }
      const match = rows.get(row.clause)
      return [match?.basis, match?.last?.request, match?.comparison, match?.git]
    }))
    group.revision = hash([group, states, board.preparations?.find(p => p.spec === key.spec && p.version === key.version)?.revision])
  }
  // A single intent can cover several files, but never several assignments.
  // Binding all participating revisions prevents quietly accepting a reduced set.
  const combinable = new Map<string, ProjectReview[]>()
  for (const group of result.groups) {
    if (!group.operations.some(op => op.checks.some(row => row.selectableTogether))) continue
    const list = combinable.get(group.task) ?? []
    list.push(group)
    combinable.set(group.task, list)
  }
  for (const [task, list] of combinable) if (list.length > 1) {
    const combined = hash(['review', task, list.map(group => group.revision).sort()])
    for (const group of list) group.combined = combined
  }
  // Group only the current, attributable failure. An older file mismatch
  // must never send a newer, valid measurement back through verification.
  const shared = new Map<string, ProjectRecheck>()
  const measuredIds=new Set(view.evidence.filter(f=>f.version===key.version && f.stages.includes('verification')).flatMap(f=>f.clauses))
  for (const [id, task] of tasks) {
    const row = latest.get(id)
    const scenario=space.scenarios?.get(id)
    const receipt=receipts.get(id)
    const ac=clauses.get(id)
    // A first measurement has no predecessor. Do not invent a file change,
    // proof or review. Existing conflicts and withdrawn decisions take priority.
    if (!row && ac && scenario?.project && scenario.recipe && !measuredIds.has(id) && !incompleteRefs &&
        !incomplete.size && !ambiguous.has(id) && !rows.has(id) && !issues.has(id) && !prior.has(id) &&
        (!receipt || receipt.task===task.id && (receipt.decision==='use' || receipt.decision==='withdraw') &&
          board.localTrials?.some(r=>r.task===task.id && r.clause===id && r.id===receipt.fact)) &&
        task.creator==='local' && task.owner==='local') {
      const origin=hash(['generated',key.spec,key.version,id,comparisonFor(id),home?.revision,scenario.recipe.signature])
      const entries=scenario.binding?[scenario.binding.program.file]:[...new Set(scenario.scripts?.map(c=>c.file))]
      const trial=planTrial(ctx,space,board,task,ac,scenario.project,scenario.peers??[],
        entries.map(path=>({path})),origin,scenario.service?'真实服务':'本地交互',origin)
      if (trial) {
        const confirmed=confirmedTrial(trial,undefined,receipt)
        if (confirmed) {
          rows.set(id,confirmed)
          result.groups.push(confirmed.group)
          continue
        }
        trials.set(id,trial)
        const groupId=hash(['generated',task.id,scenario.project])
        const entry:ProjectRecheck=shared.get(groupId)??{task:task.id,revision:task.revision,token:'',
          source:'按规格生成',changed:[],unavailable:[],checks:[]}
        entry.checks.push({clause:id,record:origin,trial:trial.view})
        shared.set(groupId,entry)
        rechecks.set(id,entry)
      }
    }
    const delta = row && differences.get(row)
    if (row && delta && !rows.has(id) && !ambiguous.has(id) && !incompleteRefs) {
      const trial = trialCandidates.get(row)
      const confirmed = trial && confirmedTrial(trial,row,receipts.get(id))
      if (confirmed) {
        rows.set(id,confirmed)
        issues.delete(id)
        result.groups.push(confirmed.group)
        continue
      }
      if (trial) trials.set(id,trial)
      // A second round creates one new record per AC. Keep showing one
      // change even when those records live in separate files.
      const { project, source, changed, unavailable } = delta
      const key = JSON.stringify([task.id, project, [...changed].sort(), [...unavailable].sort()])
      const entry = shared.get(key) ?? { task: task.id, revision: task.revision, token: '', source, changed, unavailable, checks: [] }
      const plan = manual.get(row)
      if (plan) {
        plan.artifacts = [...historical.get(id) ?? []]
        captures.set(id, plan)
      }
      entry.checks.push({ clause: id, record: row.record, source: source === entry.source ? undefined : source,
        failure:failures.get(row), requirements:requirements.get(row), trial:trial?.view,
        capture:plan && { token:plan.token, project:plan.project, scope:plan.scope, target:plan.target } })
      shared.set(key, entry)
      rechecks.set(id, entry)
      if (delta.unavailable.length) affected.delete(id)
      else affected.set(id, row.issue!)
    } else if (row && !delta && !rows.has(id)) affected.delete(id)
    if (pendingTasks.has(task.id)) {
      if (ac) previews.set(id, previewEvidence(task, ac, {
        candidate: rows.get(id), issue: issues.get(id),
        changed: ambiguous.has(id) ? undefined : affected.get(id),
        missing: incompleteRefs ? missingReference : undefined,
      }))
      rows.delete(id)
      issues.delete(id)
      continue
    }
    // Re-running the same check cannot repair unreadable references. A
    // temporary hold never completes work or consumes its prior receipt.
    if (incompleteRefs && (coveredTasks.has(task.id) || receipts.has(id) ||
        board.reviews?.some(r => r.spec === key.spec && r.clause === id))) holds.set(id, missingReference)
    if (rows.has(id) || issues.has(id)) continue
    if (receipts.get(id)?.decision === 'use') issues.set(id, '原采信依据待核实，请复查当前工程与实测原件。')
    else if (affected.has(id)) issues.set(id, affected.get(id)!)
    else if (coveredTasks.has(task.id)) issues.set(id, '本条缺少可复核的实测，请补齐原件或单独补验。')
  }
  for (const entry of shared.values())
    entry.token = hash([key.spec, key.version, entry, entry.checks.map(c => bindings.get(latest.get(c.clause)!))])
  if (board.localTrials?.length) {
    for (const group of result.groups) {
      for (const op of group.operations) op.checks = op.checks.filter(row =>
        !rows.get(row.clause)?.row.localTrial || !!row.localTrial)
      group.operations = group.operations.filter(op=>op.checks.length)
    }
    result.groups = result.groups.filter(group=>group.operations.length)
  }
  return result
}

export function decideReview(ctx: Context, key: Key, board: Board, state: ReviewState, choice: ReviewChoice,
  consume: (clauses: string[]) => void) {
  if (choice.decision === 'feedback') {
    const item = state.rows.get(choice.clauses[0])
    const receipt = item?.last
    if (choice.clauses.length !== 1 || !item?.row.experience || !item.row.reviewedAt || !receipt ||
        receipt.decision !== 'use' || receipt.basis !== item.basis) conflict('请先核对本版实测与体验范围。')
    const request = hash([choice.revision, choice.clauses[0], choice.observation])
    if (receipt.notes?.some(n => n.request === request)) return choice.clauses
    if (item.group.revision !== choice.revision) conflict('原件或体验意见已变，请刷新核对。')
    // A refresh changes the group revision, even if the same feedback is resent.
    if (receipt.notes?.at(-1)?.observation === choice.observation) return choice.clauses
    if (!scanManagedContent('体验记录', choice.observation).clean) conflict('请移除体验意见中的敏感信息。')
    receipt.notes ??= []
    receipt.notes.push({ request, at: now(), observation: choice.observation })
    save(ctx, board)
    return choice.clauses
  }
  const request = hash([choice.revision, choice.decision, [...choice.clauses].sort()])
  const selected = choice.clauses.map(clause => state.rows.get(clause))
  if (selected.every(item => item?.last?.request === request && item.row.priorReview?.changed === false)) return choice.clauses
  const at = now()
  const combined = choice.decision === 'use' && new Set(selected.map(item => item?.group)).size > 1 &&
    selected.every(item => item?.row.selectableTogether && item.group.combined === choice.revision &&
      item.group.task === selected[0]?.group.task)
  const repair = selected[0]?.row.repairGroup
  const corrected = repair && selected.every(item => item?.row.repairGroup === repair && item.group === selected[0]?.group)
  if (new Set(choice.clauses).size !== choice.clauses.length) conflict('所选验收条件有重复，请刷新后核对。')
  const additions = selected.map(item => {
    if (!item || (choice.decision === 'use' && selected.length > 1 && !corrected && !item.row.selectableTogether) ||
        (!combined && item.group.revision !== choice.revision) || !!item.row.reviewedAt !== (choice.decision === 'withdraw') ||
        (choice.decision === 'recheck' && item.row.needsRetest))
      conflict('原件、任务或采信状态已变化，请刷新后核对。')
    return { spec: key.spec, version: key.version, task: item.group.task, clause: item.row.clause,
      project: item.group.project, operation: item.operation, basis: item.basis, fact: item.row.fact,
      git: item.git, reference: item.reference, joint: choice.decision === 'use' ? item.joint : undefined,
      at, request, decision: choice.decision, comparison: choice.decision === 'use' ? item.comparison : undefined }
  })
  if (choice.decision === 'use') consume(choice.clauses)
  board.reviews ??= []
  board.reviews.push(...additions)
  save(ctx, board)
  return choice.clauses
}
