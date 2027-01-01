import type { Express } from 'express'
import { sha256 } from '../../../protocol.js'
import { isPrivatePlan, type BoardRound, type BoardSnapshot } from '../../../protocol/acceptance-board.js'
import { id, inaccessible, visibleBoard, resolveGitRepoIdentity } from '../../../contexts/team-forge/index.js'
import { pastInspection } from './board-progress-bots.js'
import { attached } from './board-progress-model.js'
import { readableProjects } from './spec-reader.js'
import { type Context, authorize, channelEntries, load, localContext, original, personalPlans } from './acceptance-board-source.js'

// A shared receipt is a reference to an earlier inspection, never another source.
function inspections(board: ReturnType<typeof load>, job: string) {
  return (board.progress ?? []).flatMap(book => book.runs.flatMap(run =>
    run.jobs.filter(entry => entry.job === job && !entry.sharedFrom).map(entry => ({ book, run, entry }))))
}

export function registerBoardLinks(app: Express, ctx: Context) {
  const team = ctx.teamBridge.team
  // Look up only the original source. Reading a Bot detail must not run the
  // board's dispatch recovery, receipt processing, or local evidence writes.
  app.get('/api/acceptance-board/round', ctx.localRead(async (req) => {
    const identity = authorize(ctx, req)
    const conversation = id.parse(req.query.conversation)
    const job = id.parse(req.query.job)
    const bot = id.parse(req.query.bot)
    const channel = id.parse(req.query.channel)
    const empty = { round: null }
    const board = load(ctx, identity)
    const origins = (board.origins ?? []).filter(o => o.job === job)
    const localMatches = board.tasks.filter(t => t.attempts.some(a => a.job === job))
    const initial = inspections(board, job)
    if (origins.length + localMatches.length + initial.length !== 1) return empty
    const origin = origins[0]
    if (origin && (origin.conversation !== conversation || origin.channel !== channel)) return empty
    const selected = origin?.team ?? ''
    let snapshot: BoardSnapshot | undefined
    if (origin) {
      if (!selected || !team.configured()) return empty
      const directory = await team.projects()
      const account = directory.value
      if (directory.freshness !== 'online' || account.delegatedBy || !account.items.some(t => t.id === selected)) return empty
      snapshot = await team.board(selected)
    }
    const allowed = await readableProjects(ctx, req)
    if (authorize(ctx, req) !== identity) inaccessible()
    const current = load(ctx, identity)
    const active = new Set(ctx.workbench.catalog().projects.filter(p => p.active && allowed.has(String(p.id))).map(p => String(p.id)))
    const links = current.origins?.filter(o => o.job === job) ?? []
    const checks = inspections(current, job)
    if (initial.length !== checks.length || links.length + checks.length + current.tasks.filter(t => t.attempts.some(a => a.job === job)).length !== 1 ||
        links.length !== origins.length || !channelEntries(ctx, current, active, { channel }).length) return empty
    const check = checks[0]
    if (check) {
      const { book, run, entry } = check
      const delivery = attached(current, run)
      if (initial[0].run.id !== run.id || initial[0].run.task !== run.task ||
          book.spec !== run.spec || book.version !== run.version || entry.conversation !== conversation ||
          entry.channel !== channel || entry.bot !== bot || !delivery || delivery.partial ||
          delivery.channel !== channel || delivery.bot !== bot || !run.projects.includes(entry.project) ||
          !run.projects.every(p => active.has(p)) || entry.homeProjects?.some(p => !active.has(p) || !run.projects.includes(p))) return empty
    }
    const inspection = check && pastInspection(ctx, check.entry)
    if (check && !inspection) return empty
    const live = inspection?.attempt ?? original(ctx, conversation, job, channel, 'history').attempt
    if (live.bot !== bot || !live.projects.length || !live.projects.every(p => active.has(p))) return empty
    const local = localContext(ctx, active)
    const tasks = snapshot?.tasks ?? visibleBoard(local, current)
    const found = tasks.filter(t => check ? t.id === check.run.task : t.attempts.some(a => a.job === job))
    if (found.length !== 1) return empty
    const t = found[0]
    if (t.channel !== channel || t.remoteOrigin || t.hidden || t.unsynced || isPrivatePlan(t)) return empty
    if (origin) {
      const latest = links
      if (latest.length !== 1 || latest[0].team !== selected || latest[0].task !== t.id ||
          latest[0].conversation !== conversation || latest[0].channel !== channel ||
          latest[0].project !== origin.project || latest[0].repo !== origin.repo ||
          origin.task !== t.id || !live.projects.includes(origin.project) || !t.projects.includes(origin.repo)) return empty
    } else if ((t.scope && !local.reader(t.scope.spec)) || !live.projects.every(p => t.projects.includes(p))) return empty
    if (check && (t.originLink || t.executor !== bot || t.scope?.spec !== check.run.spec ||
        t.scope.version !== check.run.version || !t.scope.clauses.includes(check.run.clause) ||
        local.reader(check.run.spec)?.version !== check.run.version ||
        !check.run.projects.every(p => t.projects.includes(p)) ||
        t.delivery?.filter(d => d.run === check.run.id && d.clause === check.run.clause && d.version === check.run.version &&
          !d.partial && d.channel === channel && d.bot === bot).length !== 1)) return empty
    const attempts = check ? [live] : t.attempts.filter(a => a.job === job)
    if (attempts.length !== 1) return empty
    const a = attempts[0]
    if (a.cleared || a.conversation !== conversation || a.bot !== bot || (origin && !a.projects.includes(origin.repo))) return empty
    const round: BoardRound = {
      identity: sha256(identity + ':' + selected),
      team: selected,
      task: { id: t.id, number: t.number, title: t.title, stage: t.stage, result: t.result,
        blocked: t.blocked, next: t.next, owner: t.owner },
      attempt: { job, conversation, bot, at: a.at, permission: a.permission, skills: a.skills },
      ordinal: check ? check.run.jobs.indexOf(check.entry) + 1 : t.attempts.indexOf(a) + 1,
      verification: check && inspection && { run: check.run.id, clause: check.run.clause,
        stage: check.entry.stage, structured: inspection.structured },
      edition: t.scope && { version: t.scope.version, clauses: t.scope.clauses },
      observations: t.proofs.filter(p => p.job === job).map(({ id, at, kind, scenario, result }) =>
        ({ id, at, kind, scenario, result })),
      decisions: t.decisions.filter(d => d.job === job && d.input && !d.review)
        .map(({ id, revision, input, at, expires, answeredAt, receivedAt, invalid, reuseAfterExit }) =>
          ({ id, revision, input, at, expires, answeredAt, receivedAt, invalid, reuseAfterExit })),
    }
    return { round }
  }))
  app.get(
    '/api/acceptance-board/archive',
    ctx.localRead(async (req) => {
      authorize(ctx, req)
      return team.boardArchive(id.parse(req.query.team), id.parse(req.query.spec), id.parse(req.query.version))
    })
  )
  // Resolve the source before reading a different board. Never send local plans, reminders or titles.
  app.get(
    '/api/acceptance-board/related',
    ctx.localRead(async (req) => {
      const identity = authorize(ctx, req)
      const specId = id.parse(req.query.spec)
      const selected = req.query.team ? id.parse(req.query.team) : ''
      const version = id.parse(req.query.version)
      const tasks: BoardSnapshot['tasks'] = []
      const result = { tasks, partial: false, identity: sha256(identity + ':' + selected) }
      if (!team.configured()) return result
      const allowed = await readableProjects(ctx, req)
      const local = localContext(ctx, allowed)
      const catalog = ctx.workbench.catalog()
      const account = (await team.projects()).value
      if (account.delegatedBy || identity !== authorize(ctx, req)) inaccessible()
      const current = selected ? (await team.detail(specId)).value : undefined
      if (
        current &&
        (current.spec.projectId !== selected ||
          current.reader.specId !== specId ||
          current.reader.projectId !== selected ||
          current.reader.version !== version)
      )
        inaccessible()
      if (current && current.spec.source.kind !== 'file') return result
      const target = current?.spec.source.kind === 'file' ? current.spec.source : undefined
      const source = selected ? undefined : local.reader(specId)
      if (!selected && (!source?.sourcePath || source.version !== version)) return result
      const seen = new Set<string>()
      const collect = (
        rows: BoardSnapshot['tasks'],
        origin: string,
        title: string,
        spec: string,
        path: string,
        displayPath: string
      ) => {
        for (const w of rows) {
          const scope = w.scope
          if (
            isPrivatePlan(w) ||
            w.hidden ||
            w.unsynced ||
            !scope?.clauses.length ||
            scope.version !== version ||
            scope.spec !== spec ||
            scope.path !== path
          )
            continue
          const key = 'linked:' + sha256(JSON.stringify([origin, w.id]))
          if (seen.has(key)) continue
          seen.add(key)
          // Details and permissions are always re-read on the owning board.
          tasks.push({
            id: key,
            originLink: { team: origin, task: w.id, title },
            number: w.number,
            revision: w.revision,
            scope: { ...scope, spec: specId, path: displayPath },
            stage: w.stage,
            next: w.next,
            title: w.title,
            result: w.result,
            projects: w.projects,
            personal: w.personal,
            reminderDone: false,
            shared: w.shared,
            blocked: w.blocked,
            channel: '',
            owner: '',
            creator: '',
            executor: '',
            created: '',
            responsibility: w.responsibility,
            product: '',
            parent: '',
            needsAcceptance: w.needsAcceptance,
            attempts: [],
            decisions: [],
            proofs: [],
            links: [],
            log: [],
            canDispatch: false,
          })
        }
      }
      // Resolve only local documents that can actually contribute work.
      const localTasks = selected ? visibleBoard(local, load(ctx, identity)) : []
      const specs = new Set(localTasks.filter((w) => w.scope?.version === version).map((w) => w.scope?.spec))
      let repository = target?.repository
      let path = target?.path
      for (const s of catalog.specs) {
        if (!s.active || !allowed.has(String(s.projectId)) || (selected ? !specs.has(String(s.id)) : s.id !== specId))
          continue
        try {
          const doc = local.reader(String(s.id))
          if (!doc?.sourcePath || doc.version !== version) continue
          const git = await resolveGitRepoIdentity(String(ctx.workbench.project(String(s.projectId)).rootPath))
          if (!git) {
            result.partial = true
            continue
          }
          const relative = git.prefix ? git.prefix + '/' + doc.sourcePath : doc.sourcePath
          if (!selected) {
            repository = git.repo
            path = relative
          } else if (repository === git.repo && path === relative) {
            collect(localTasks, '', '本机', doc.specId, doc.sourcePath, current?.reader.sourcePath ?? relative)
          }
        } catch {
          result.partial = true
        }
      }
      for (const group of account.items) {
        if (!repository || !path || group.id === selected || !group.repositories.includes(repository)) continue
        if (identity !== authorize(ctx, req)) inaccessible()
        try {
          // Match locally. Do not send a private file path as a search query.
          const listing = await team.list('', group.id)
          const entry = listing.value.items.find(
            (s) =>
              s.projectId === group.id &&
              s.source.kind === 'file' &&
              s.source.repository === repository &&
              s.source.path === path
          )
          if (!entry) continue
          const { spec, reader } = (await team.detail(entry.id)).value
          if (
            spec.source.kind !== 'file' ||
            spec.source.repository !== repository ||
            spec.source.path !== path ||
            spec.projectId !== group.id ||
            reader.projectId !== group.id ||
            reader.specId !== spec.id ||
            reader.version !== version
          )
            continue
          const snapshot = await team.board(group.id)
          if (identity !== authorize(ctx, req) || snapshot.actor !== account.accountId) inaccessible()
          if (!snapshot.specs.some((row) => row.id === spec.id)) continue
          await personalPlans(ctx, identity, group.id, snapshot)
          collect(
            snapshot.tasks,
            group.id,
            group.title,
            spec.id,
            reader.sourcePath ?? path,
            current?.reader.sourcePath ?? source?.sourcePath ?? path
          )
        } catch {
          result.partial = true
        }
      }
      if (identity !== authorize(ctx, req)) inaccessible()
      return result
    })
  )
}
