import { boardPrompt, candidatePrompt, attemptFinished, attemptHalted, isAdoptionProduct, observationResult, localProofSource } from '../../../protocol/acceptance-board.js'
import { isBotAvatar } from '../../../protocol/bot-avatar.js'
import type { Request } from 'express'
import { sha256 } from '../../../protocol.js'
import type {
  BoardCommand,
  BoardChannel,
  BoardSnapshot,
  BoardState,
  Proof,
  Work,
  Attempt,
} from '../../../protocol/acceptance-board.js'
import type { SpecReader, SpecEvidence } from '../../../protocol/spec-reader.js'
import { localReader } from '../../../contexts/spec-governance/index.js'
import {
  applyBoard,
  conflict,
  inaccessible,
  visibleBoard,
  type BoardContext,
  resolveGitRepoIdentity,
} from '../../../contexts/team-forge/index.js'
import type { BotsRoutesContext, SpecRoutesContext, TeamRoutesContext } from '../context.js'
import { restrictedBotView } from './bot-projection.js'

export type Context = BotsRoutesContext & SpecRoutesContext & TeamRoutesContext
type ChannelRule = {
  actor?: string
  channel: string
  team: string
  projects: string[]
  defaultBot: string
  sync: boolean
  since: string
}
type Origin = {
  settled?: boolean
  team: string
  task: string
  conversation: string
  job: string
  channel: string
  project: string
  repo: string
}
type LocalBoard = BoardState & {
  localTrials?: import('./board-progress-review-model.js').TrialRecord[]
  verifiedCases?: Record<string,NonNullable<import('../../../contexts/execution-sandbox/index.js').ScenarioRecipe['program']>>
  reviews?: import('./board-progress-review-model.js').ReviewReceipt[]
  preparations?: (import("../../../protocol/board-progress.js").Preparation & {spec: string; version: string})[]
  productDefaults?: import("./board-progress-preferences.js").ProductPreference[]
  progress?: import("./board-progress-model.js").Book[]
  reminders?: { team:string; actor:string; task:string; done:boolean; request:string; revision?:number }[]
  plans?: { team: string; state: BoardState }[]
  id: string
  rules: ChannelRule[]
  origins?: Origin[]
  owned?: { team: string; task: string }[]
  pending: { team: string; cmd: BoardCommand; revoked?: boolean }[]
}
type Row = Record<string, unknown>
// A single local request may cover many ACs. Only include complete, visible
// groups. Reading counters neither reopens a task nor reissues a grant.
export function precheckBatches(ctx:Context,board:LocalBoard,tasks:Work[],active:Set<string>) {
  const visible=new Set(tasks.filter(t=>!t.hidden && !t.personal && !t.shared).map(t=>t.id))
  const runs=(board.progress ?? []).flatMap(b=>b.runs).filter(r=>r.firstCheck && r.batch && r.issued &&
    visible.has(r.task) && r.projects.every(p=>active.has(p)))
  const groups=new Map<string,typeof runs>()
  for (const run of runs) {
    const group=groups.get(run.batch!) ?? []
    group.push(run)
    groups.set(run.batch!,group)
  }
  const batches:NonNullable<BoardSnapshot['prechecks']>=[]
  for (const [batch,group] of groups) {
    const issued=group[0].issued!
    if (!group.every(r=>r.firstCheck!.size===group.length && r.issued===issued)) continue
    // A finished request already recorded the authoritative start flag. Only
    // look up in-flight or older records, once per original job.
    const starts=new Map<string,boolean|undefined>()
    for (const r of group) for (const j of r.jobs) {
      if (j.sharedFrom || starts.has(j.job)) continue
      const job=j.assistantStarted===undefined && j.job ? ctx.jobLedger.findJob(j.job) : undefined
      starts.set(j.job,j.assistantStarted ?? (job ? !!job.agentStartedAt : undefined))
    }
    const checks=group.map(r=>r.firstCheck!)
    const count=(outcome:string)=>checks.filter(f=>f.outcome===outcome).length
    const pending=checks.filter(f=>!f.at).length, incomplete=count('incomplete')
    const resumed=new Set(group.flatMap(r=>r.events?.filter(e=>e.action==='resume').map(e=>e.batch) ?? []))
    const end=checks.reduce((at,f)=>f.at && f.at>at ? f.at : at,issued)
    batches.push({batch,issued,clauses:group.length,passed:count('passed'),failed:count('failed'),
      experience:count('experience'),incomplete,pending,
      elapsedMs:pending || incomplete ? undefined : Date.parse(end)-Date.parse(issued),
      assistants:[...starts.values()].includes(undefined) ? undefined : [...starts.values()].filter(Boolean).length,
      extra:checks.reduce((n,f)=>n+f.extra,resumed.size)})
  }
  return batches.sort((a,b)=>a.issued.localeCompare(b.issued))
}
const fields = (v: unknown): Row => (v && typeof v === 'object' ? (v as Row) : {})
export const text = (v: unknown) => (typeof v === 'string' ? v : '')
const rows = (v: unknown) => (Array.isArray(v) ? v.map(fields) : [])
export const now = () => new Date().toISOString()
export function authorize(ctx: Context, req: Request) {
  const session = ctx.sessionView(req.get('authorization'))
  if (
    restrictedBotView(req) ||
    !session ||
    !['local', 'owner'].includes(session.kind) ||
    session.readOnly ||
    session.jobId ||
    session.specId ||
    req.get('x-yss-allowed-projects') !== undefined ||
    req.get('x-yss-delegated-by') !== undefined ||
    req.get('x-yss-project-role') === 'view'
  )
    inaccessible()
  ctx.assertActive()
  return ctx.teamBridge.team.memoryIdentity()
}
export function load(ctx: Context, identity: string): LocalBoard {
  return (
    (ctx.teamForgeRepo.findForWrite('acceptanceBoard', identity) as LocalBoard) ?? {
      id: identity,
      rules: [],
      tasks: [],
      receipts: [],
      pending: [],
    }
  )
}
export function save(ctx: Context, board: LocalBoard) {
  if (board.id !== ctx.teamBridge.team.memoryIdentity()) inaccessible()
  ctx.teamForgeRepo.save('acceptanceBoard', board.id, board)
}
export function channels(ctx: Context, board: LocalBoard, allowed: Set<string>) {
  return channelEntries(ctx, board, allowed).map(entry => entry.channel)
}

// Keep capability details local to this synchronous selection. Only the
// public channel projection may leave the server.
export function channelEntries(ctx: Context, board: LocalBoard, allowed: Set<string>,
  focus?: { channel?: string; reviewer?: string; verificationOnly?: boolean }) {
  const { catalog, conversations } = ctx.bots.catalog()
  return catalog.channels.flatMap(c => {
    if (focus?.channel && focus.channel !== c.id) return []
    const settings = fields(c.settings)
    const conv = conversations.find((t) => t.id === c.currentId && t.ownerId === c.id && !t.archived)
    if (!conv || c.archived) return []
    const rule = board.rules.find((r) => r.channel === c.id)
    const current = ctx.botMatters.context(String(conv.id), true)
    const capabilities = new Map<string, ReturnType<NonNullable<typeof current.capability>>>()
    const members = current.memberIds.flatMap((bot) => {
      if (focus?.verificationOnly && focus.reviewer && focus.reviewer !== bot) return []
      const a = catalog.assistants.find((a) => a.id === bot && !a.archived)
      if (!a) return []
      const cap = current.capability?.(bot)
      if (cap?.projectId && !allowed.has(cap.projectId)) return []
      capabilities.set(bot, cap)
      const avatar = fields(a.settings).avatar
      const blocked =
        cap?.blocked ||
        (!cap?.hostCanAssign || !cap.tools.receive
          ? '频道委派受限'
          : !cap.projectId || cap.folderScope === 'blocked'
            ? '工程不可访问'
            : cap.busy
              ? '正在执行其他工作'
              : '')
      return [
        {
          id: bot,
          name: text(fields(a.settings).name),
          avatar: isBotAvatar(avatar) ? { shape: avatar.shape, color: avatar.color } : undefined,
          duty: cap?.duty || cap?.role || '',
          project: cap?.projectId ?? '',
          skills: cap?.skills ?? [],
          runtime: cap?.host ?? '',
          deliveryTag: cap?.deliveryTag,
          available: !blocked,
          blocked,
        },
      ]
    })
    const channel: BoardChannel = {
      id: String(c.id),
      name: text(settings.name),
      coordinator: current.hostId,
      conversation: String(conv.id),
      members,
      projects: rule?.projects.filter((p) => allowed.has(p)) ?? [],
      team: rule?.team ?? '',
      sync: rule?.sync ?? false,
      defaultBot: rule?.defaultBot ?? '',
    }
    return [{ channel, projectId: current.projectId, capabilities }]
  })
}
export function original(ctx: Context, conversation: string, job: string, channel: string, mode: 'live' | 'history' = 'live') {
  const view = ctx.bots.conversation(conversation)
  if (view.conversation.ownerId !== channel || (mode === 'live' && view.conversation.archived) || !ctx.bots.isChannelOwner(channel)) inaccessible()
  const row = view.rounds.find((r) => r.id === job)
  if (!row || row.deleted || row.revoked || row.withdrawn || row.invalidated) inaccessible()
  const bot = fields(row.bot)
  const skills = fields(fields(bot.effectiveSettings).skillEvidence)
  const attempt: Attempt = {
    conversation,
    job,
    at: String(row.createdAt),
    bot: text(bot.assistantId),
    actor: text(bot.assistantName),
    projects: row.projectId ? [String(row.projectId)] : [],
    status: String(row.status),
    repairClause: /^【(?:隔离研发|持续研发) [\w.:-]+ [\w.:-]+ \d+ ([\w.:-]+)】/.exec(text(bot.prompt).trim())?.[1],
    permission: text(bot.accessMode) || '未知',
    delegation: text(fields(bot.delegation).delegationId) || undefined,
    skills: rows(skills.sources).map(
      (s) =>
        (Array.isArray(skills.references) && skills.references.includes(s.id) ? '已选用' : '已发现') +
        ' · ' +
        s.name +
        ' · ' +
        text(s.version).slice(0, 12),
    ),
  }
  if (text(bot.prompt).startsWith('【隔离研发 ')) {
    const summary = ctx.botDelegation.boardRuns.summary(job)
    attempt.repairRounds = summary?.rounds ?? 0
    if (summary) attempt.delegation = summary.id
    if (attempt.status === 'completed' && !summary?.passed) attempt.status = 'failed'
  }
  return { attempt, prompt: text(bot.prompt) }
}
export function localContext(ctx: Context, allowed: Set<string>): BoardContext {
  const cache = new Map<string, SpecReader>()
  const reader = (spec: string) => {
    if (cache.has(spec)) return cache.get(spec)
    const row = ctx.workbench.catalog().specs.find((s) => s.id === spec && s.active && allowed.has(String(s.projectId)))
    if (!row) return
    const view = localReader(ctx.workbench, spec, allowed, false)
    view.evidence.push(...ctx.botRounds.observations(view, allowed))
    cache.set(spec, view)
    return view
  }
  return {
    actor: 'local',
    now: now(),
    shared: false,
    reader,
    can: (actor, p, role) => actor === 'local' && allowed.has(p) && role !== 'accept',
    verify: (p, t) =>
      !!t.scope &&
      p.version === t.scope.version &&
      p.clauses.every((c) => t.scope!.clauses.includes(c)) &&
      !!reader(t.scope.spec)?.evidence.some(
        (f) =>
          f.id === p.id &&
          f.version === p.version &&
          f.scenario === p.scenario &&
          f.environment === p.environment &&
          p.combination === p.environment &&
          f.observation === p.observation &&
          f.at === p.at &&
          f.kind === p.kind &&
          f.actor === p.actor &&
          f.action === p.action &&
          (f.limits ?? '') === p.limits &&
          localProofSource(f.source, p.job) &&
          p.clauses.every((c) => f.clauses.includes(c)) &&
          p.result === observationResult(f),
      ),
  }
}
function observed(f: SpecEvidence, job: string, t: Work): Proof | undefined {
  if (
    f.source !== 'Bot 作业 ' + job ||
    !t.scope ||
    f.version !== t.scope.version ||
    !f.environment ||
    !f.action ||
    !f.scenario ||
    !f.actor ||
    !f.at ||
    !f.kind
  )
    return
  const clauses = f.clauses.filter((c) => t.scope!.clauses.includes(c))
  if (!clauses.length) return
  return {
    job,
    id: f.id,
    clauses,
    version: f.version,
    scenario: f.scenario,
    actor: f.actor,
    at: f.at,
    kind: f.kind,
    combination: f.environment,
    environment: f.environment,
    action: f.action,
    limits: f.limits ?? '',
    observation: f.observation,
    result: observationResult(f),
  }
}
// Recover a lost acknowledgement only from the original, authenticated channel.
export function acceptedDispatch(ctx:Context, t:Work, group:string) {
  const target = t.dispatchTarget
  if (!target || !t.dispatchRequest || t.stage!=='待开始' || t.attempts.length || t.hidden || t.remoteOrigin) return
  try {
    const receipt = ctx.bots.receipt(target.conversation, t.dispatchRequest, false)
    if (receipt.state!=='accepted' || !receipt.job?.id) return
    const {attempt,prompt} = original(ctx,target.conversation,String(receipt.job.id),t.channel,'history')
    if (attempt.bot===t.executor && prompt===boardPrompt(group,t) && attempt.projects.length===1) return attempt
  } catch { /* Unknown is not a reason to issue another request. */ }
}

function verifiedResult(ctx:Context, board:LocalBoard, local:BoardContext, t:Work, attempt:Attempt, prompt:string) {
  const clause = attempt.repairClause
  const scope = t.scope
  if (!t.completion || !scope || !clause || attempt.repairRounds===undefined || t.needsAcceptance || t.stage!=='待确认' ||
      t.attempts.at(-1)?.job!==attempt.job || t.attempts.at(-1)?.status!=='completed' || t.executor!==attempt.bot || attempt.status!=='completed' ||
      scope.clauses.length!==1 || scope.clauses[0]!==clause || local.reader(scope.spec)?.version!==scope.version ||
      t.hidden || t.decisions.some(d=>!d.invalid && !d.receivedAt) ||
      board.tasks.some(w=>w.parent===t.id && w.stage!=='已结束')) return
  try {
    const rev = Number(/^【隔离研发 local [\w.:-]+ (\d+) /.exec(prompt)?.[1])
    if (!Number.isInteger(rev) || rev>=t.revision) return
    const grant = JSON.parse(prompt.split('\n').at(-1)!)
    const initial = {...t,revision:rev,attempts:t.attempts.slice(0,-1)}
    if (candidatePrompt('',initial,clause,grant)!==prompt) return
    const key = sha256(JSON.stringify([board.id,'',t.id,clause]))
    const receipt = ctx.botDelegation.boardRuns.verified(attempt.job,key,attempt.projects[0],grant.member,
      grant.verifier,grant.config,t.completion==='writeback')
    if (!receipt) return
    const reason = (t.completion==='writeback' ? '已核验并写回' : '候选核验通过') + ' · ' + receipt.digest
    applyBoard({...local,verifiedJob:attempt.job},board,{key:sha256('verified:'+attempt.job+':'+receipt.digest),task:t.id,revision:t.revision,
      action:{kind:'stage',stage:'已结束',result:'成功',reason}})
    return true
  } catch { /* Leave the task open for manual verification if provenance cannot be read. */ }
}

export function refreshLocal(ctx: Context, board: LocalBoard, local: BoardContext) {
  let changed = false
  for (const task of visibleBoard(local, board)) {
    const t = board.tasks.find((t) => t.id === task.id)!
    const recovered = !task.blocked && acceptedDispatch(ctx,t,'')
    if (recovered && t.projects.includes(recovered.projects[0])) {
      applyBoard(local,board,{key:sha256(recovered.job),task:t.id,revision:t.revision,action:{kind:'attempt',attempt:recovered}})
      changed = true
    }
    for (const prev of t.attempts) {
      if (prev.status === 'verifiedExit') continue
      let live
      try {
        live = original(ctx, prev.conversation, prev.job, t.channel, 'history')
        if (live.attempt.bot !== prev.bot || !live.attempt.projects.length || !live.attempt.projects.every(id => t.projects.includes(id))) inaccessible()
        if (prev.cleared) {
          delete prev.cleared
          changed = true
        }
      } catch {
        if (!prev.cleared) {
          prev.cleared = true
          changed = true
        }
        continue
      }
      const { attempt, prompt } = live
      if (
        attempt.status !== prev.status &&
        prev.status !== 'interrupted' && !attemptFinished(prev.status) &&
        ((!task.blocked && t.stage !== '已结束') || attemptHalted(attempt.status))
      ) {
        applyBoard(local, board, {
          task: t.id,
          key: sha256([t.id, attempt.job, attempt.status, t.revision].join(':')),
          revision: t.revision,
          action: { kind: 'attempt', attempt },
        })
        changed = true
      }
      if (!task.blocked && verifiedResult(ctx,board,local,t,attempt,prompt)) changed = true
      if (!t.scope || !['completed', 'failed'].includes(attempt.status)) continue
      for (const f of local.reader(t.scope.spec)?.evidence ?? []) {
        const p = observed(f, attempt.job, t)
        if (!p || t.proofs.some((row) => row.id === p.id)) continue
        applyBoard(local, board, {
          task: t.id,
          key: sha256(t.id + p.id),
          revision: t.revision,
          action: { kind: 'evidence', proof: p },
        })
        changed = true
        if (task.blocked || attempt.status !== 'completed' || !isAdoptionProduct(p)) continue
        // Only a structured reference or a standalone citation is unambiguous.
        const citations = new Set(f.related ?? [])
        for (const line of prompt.split(/\r?\n/)) {
          const match = /^引用\s+([a-f0-9]{64})$/.exec(line.trim())
          if (match) citations.add(match[1])
        }
        if (!citations.size) continue
        for (const finding of board.tasks
          .filter((w) => w.scope?.spec === t.scope?.spec && w.scope?.version === t.scope?.version)
          .flatMap((w) => w.proofs.filter((f) => local.verify(f, w)))) {
          if (!citations.has(finding.id) || finding.job === attempt.job)
            continue
          applyBoard(local, board, {
            task: t.id,
            key: sha256(t.id + p.id + finding.id),
            revision: t.revision,
            action: { kind: 'adopt', finding: finding.id, job: attempt.job, product: p.id },
          })
        }
      }
    }
  }
  if (changed) save(ctx, board)
}

export async function mapProjects(ctx: Context, ids: string[], allowed: Set<string>) {
  return Promise.all(
    ids.map(async (id) => {
      if (!allowed.has(id)) inaccessible()
      const source = await resolveGitRepoIdentity(String(ctx.workbench.project(id).rootPath))
      if (!source) conflict('无法核实执行工程的团队仓库身份。')
      return source.repo
    }),
  )
}
export function question(ctx: Context, t: Work, job: string) {
  const attempt = t.attempts.find((a) => a.job === job)
  if (!attempt || attempt.cleared) inaccessible()
  const live = original(ctx, attempt.conversation, job, t.channel).attempt
  const q = ctx.bots.mobileQuestion(job)
  if (live.status !== 'waitingInput' || !q || typeof q.id !== 'string' || q.options.length < 2) conflict('没有可转问的业务问题。')
  return { id: q.id, question: q.text, options: q.options as string[] }
}

export function checkLocalCommand(ctx:Context, board:LocalBoard, list:BoardChannel[], cmd:BoardCommand) {
  const {action} = cmd
  if (action.kind === 'ask' && action.job) {
    const task = board.tasks.find((t) => t.id === cmd.task)
    if (!task) inaccessible()
    const q = question(ctx, task, action.job)
    if (q.id !== action.input || q.question !== action.question || JSON.stringify(q.options) !== JSON.stringify(action.options))
      inaccessible()
  }
  if (action.kind === 'assign' && action.executor !== 'human') {
    const task = board.tasks.find((t) => t.id === cmd.task)
    const candidate = list.find((c) => c.id === task?.channel)?.members.find((m) => m.id === action.executor)
    if (
      !task ||
      !candidate?.available ||
      !task.projects.includes(candidate.project) ||
      (task.responsibility === '独立审查' && !candidate.skills.includes('code-review'))
    )
      conflict('助手或工程权限已变化。')
  }
}

// Team clauses are authoritative. Personal trees live only on the signed-in device.
// No personal title, reminder or command is sent to the team service.
export async function personalPlans(ctx: Context, identity: string, group: string, snapshot: BoardSnapshot, cmd?: BoardCommand) {
  const team = ctx.teamBridge.team
  const plans = load(ctx, identity).plans?.find((p) => p.team === group)?.state
  if (!plans && !cmd) return
  const available = (t: Work) =>
    !snapshot.tasks.some(w=>w.id===t.id) && t.owner === snapshot.actor &&
    t.projects.every((p) => snapshot.projects.some((r) => r.id === p)) &&
    (!t.scope || snapshot.specs.some((s) => s.id === t.scope!.spec))
  if (cmd) {
    const a = cmd.action
    if (!snapshot.members.some(m => m.id === snapshot.actor && m.roles.includes('manage'))) inaccessible()
    const prior = plans?.tasks.find((t) => t.id === cmd.task)
    if (a.kind === 'create' && snapshot.tasks.some(t=>t.id===cmd.key)) inaccessible()
    if (a.kind === 'create' ? !a.personal : !prior || !available(prior)) inaccessible()
    const spec = a.kind === 'create' ? a.spec : prior?.scope?.spec
    const version = a.kind === 'create' ? a.version : prior?.scope?.version
    let current: SpecReader | undefined, archive: SpecReader | undefined
    if (spec && a.kind !== 'remind') {
      if (!snapshot.specs.some((s) => s.id === spec)) inaccessible()
      const target = (await team.detail(spec)).value
      if (target.spec.projectId !== group) inaccessible()
      current = target.reader
      if (version && version !== current.version) archive = await team.boardArchive(group, spec, version)
    }
    if (identity !== team.memoryIdentity()) inaccessible()
    const latest = load(ctx, identity)
    let scope = latest.plans?.find((p) => p.team === group)
    if (!scope) {
      scope = { team: group, state: { tasks: [], receipts: [] } }
      ;(latest.plans ??= []).push(scope)
    }
    const local: BoardContext = {
      actor: snapshot.actor,
      shared: false,
      now: now(),
      reader: (id, v) => (id !== spec ? undefined : v && v !== current?.version ? archive : current),
      can: (actor, p, role) =>
        actor === snapshot.actor && ['view', 'manage'].includes(role) && snapshot.projects.some((r) => r.id === p),
      verify: () => false,
    }
    const id = applyBoard(local, scope.state, cmd)
    save(ctx, latest)
    const result = snapshot as BoardSnapshot & { task?: string }
    result.task = id
  }
  const state = load(ctx, identity).plans?.find((p) => p.team === group)?.state
  if (state) snapshot.tasks.push(...state.tasks.filter(available).map((t) => ({ ...t, shared: false })))
}
