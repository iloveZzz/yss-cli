import type { Express, Request } from 'express'
import type { ProgressConfig, ProgressRequest, ProgressView } from '../../../protocol/board-progress.js'
import { digest, sha256 } from '../../../protocol.js'
import { conflict, id, inaccessible } from '../../../contexts/team-forge/index.js'
import { interactiveWorkspaceAccess } from '../project-access.js'
import { readableProjects } from './spec-reader.js'
import { authorize, load, localContext } from './acceptance-board-source.js'
import { attemptFinished } from '../../../protocol/acceptance-board.js'
import { reconcile } from './board-progress-recovery.js'
import { archivedInspection, modelRenewal, priorGap, reviewActions, type HomeSnapshot } from './board-progress-renewal.js'
import { active, attached, currentTarget, previewFacts, verificationScope, projectRun, type State, hash, progressMessage as message, scopeRows, type Services, type Session, type Book, type PreviewFacts } from './board-progress-model.js'
import { homeVersion } from './board-progress-home-tests.js'
import { bind, progressRequest } from './board-progress-config.js'
import { setup, visible } from './board-progress-preferences.js'
import { inputs, previewChanges, unresolved, unresolvedCheck } from './board-progress-verification.js'
import { original as originalTrial, trialImage } from './board-progress-observations.js'
import { runId, validPass } from './board-progress-runner.js'
import { reviewSpace } from './board-progress-review.js'
import { preparationView } from './board-progress-preparation.js'

type Key = Pick<Session, 'spec' | 'version' | 'identity'>
type Controls = {
  grants: ReadonlyMap<string, string>
  pending: ReadonlyMap<string, unknown>
  running: ReadonlyMap<string, unknown>
  reserved: (task: string) => boolean
  submit: (req: Request, key: Key, allowed: Set<string>, command: ProgressRequest, source: string,
    skipped: string[], retained: string[]) => Promise<string[]>
}

export function registerProgressDetails(app: Express, ctx: Services, path: string, controls: Controls) {
  const { grants, pending, running, reserved, submit } = controls
  const find = (board: { progress?: Book[] }, key: Key) =>
    board.progress?.find(book => book.spec === key.spec && book.version === key.version)
  const route = (write: boolean) =>
    ctx.localRead(async (req): Promise<ProgressView> => {
      const identity = authorize(ctx, req)
      const command = write ? progressRequest(req.body) : undefined
      const spec = command?.spec ?? id.parse(req.query.spec)
      const version = command?.version ?? digest.parse(req.query.version)
      const key = { identity, spec, version }
      if (req.query.team || (command && command.identity !== sha256(identity + ':'))) inaccessible()
      let allowed = await readableProjects(ctx, req)
      const view = localContext(ctx, allowed).reader(spec)
      if (!view?.projectId || view.version !== version) conflict('本机规格版本已变化，请刷新后核对。')
      if (ctx.bots.catalog().catalog.channels.some((c) => !c.archived)) await ctx.botMatters.capabilities.prepare()
      if (identity !== authorize(ctx, req)) inaccessible()
      const skipped: string[] = []
      const retained: string[] = []
      const accepted = command ? await submit(req, key, allowed, command, view.projectId, skipped, retained) : undefined
      if (command?.action === 'associate' || command?.action === 'review' || command?.action === 'measure' || command?.action === 'trial')
        allowed = await readableProjects(ctx, req)
      const access = interactiveWorkspaceAccess(ctx, req)
      if (!access) inaccessible()
      const response: ProgressView = {
        options: [],
        authorized: false,
        authorizedClauses: [],
        accepted,
        retained: retained.length ? retained : undefined,
        skipped: skipped.length ? skipped : undefined,
        runs: [],
      }
      const preview = previewFacts(ctx, view.projectId)
      await setup({ ...key, ctx, allowed, source: view.projectId, access }, response, preview)
      if (identity !== authorize(ctx, req)) inaccessible()
      const space = await reviewSpace(ctx, key, view.projectId, allowed, preview)
      if (identity !== authorize(ctx, req)) inaccessible()
      const book = find(load(ctx, identity), key)
      if (!book) return Object.assign(response, preparationView(ctx, key, allowed, space))

      const {verified,digests,replacements,snapshots}=await verifyBindings({ctx,...key,allowed,source:view.projectId,access},book,pending,response,preview)
      if (identity !== authorize(ctx, req)) inaccessible()
      const board = load(ctx, identity)
      const latest = find(board, key)
      if (!latest || latest.binding !== book.binding) conflict('工程配置有变化，请刷新。')
      // Shared only inside this synchronous projection. Every original
      // receipt is checked separately and submit always resolves afresh.
      const comparisons = new Map<string, ReturnType<typeof ctx.botMatters.capabilities.compareDeliveryModel>>()
      response.runs = latest.runs
        .filter((r) => r.projects.every((p) => allowed.has(p)) && (!r.config || visible(r.config, allowed)))
        .map((r) => {
          const session = verified.get(r.binding)
          const current = digests.get(hash(r))
          const run = projectStatus(ctx,r,session,replacements.get(r.binding),current,pending.has(r.id),running.has(r.id))
          if (!pending.has(r.id) && unresolved(ctx, r, session?.binding)) {
            if (r.phase !== 'paused' && r.phase !== 'stopped') run.phase = 'blocked'
            run.reason = unresolvedCheck
            run.blocker = 'receipt'
            return run
          }
          const unchanged = !r.waitingFor || (r.step === 'current' && r.waitingFor === current)
          if (session && unchanged && grants.get(r.id) === r.binding && attached(board, r))
            response.authorizedClauses!.push(r.clause)
          const task = attached(board, r) && board.tasks.find(t => t.id === r.task)
          const idle = task && !reserved(task.id) && !pending.has(r.id) && !running.has(r.id)
          const home = idle ? replacements.get(r.binding) ?? session : undefined
          const input = current && home ? snapshots.get(home) : undefined
          const review = reviewActions(r, run, task, home, input, comparisons,latest.runs,view)
          if (run.blocker === 'access') return review
          if (active(r) && !pending.has(r.id)) {
            run.phase = 'blocked'
            run.blocker = 'interrupted'
            run.reason = '执行已中断，请核对原作业并恢复授权。已写回的工程不重复写入。'
          } else if (r.phase === 'passed' && (!session || !current || !validPass(board, session, r, current, view))) {
            run.phase = 'blocked'
            run.blocker = run.blocker==='changed' || (session && current && r.validated !== current) ? 'changed' : 'receipt'
            run.reason = '受测版本、任务或验收依据有变化，需要重新复验。'
          }
          return run
        })
      response.authorized = !!response.config && view.acs.length > 0 &&
        view.acs.every(c => response.authorizedClauses!.includes(c.id) &&
          hash(verified.get(grants.get(runId(key, c.id))!)?.config ?? null) === hash(response.config))
      return Object.assign(response, preparationView(ctx, key, allowed, space))
    })
  registerObservations(app, ctx, path)
  app.get(path, route(false))
  app.post(path, route(true))
}

function registerObservations(app: Express, ctx: Services, path: string) {
  app.get(path + '/observation',ctx.localRead(async req=>{
    const identity=authorize(ctx,req)
    const spec=id.parse(req.query.spec), version=digest.parse(req.query.version)
    const runId=digest.parse(req.query.run), receipt=digest.parse(req.query.receipt)
    const checkId=req.query.check===undefined ? undefined : digest.parse(req.query.check)
    const offset=Number(req.query.offset ?? 0)
    const allowed=await readableProjects(ctx,req)
    const access=interactiveWorkspaceAccess(ctx,req)
    const view=localContext(ctx,allowed).reader(spec)
    if (!access || req.query.team || !view?.projectId || view.version!==version ||
        !Number.isSafeInteger(offset) || offset<0) inaccessible()
    const run=load(ctx,identity).progress?.find(b=>b.spec===spec && b.version===version)?.runs.find(r=>r.id===runId)
    if (!run?.config?.automatic || !visible(run.config,allowed) || !run.projects.every(p=>allowed.has(p))) inaccessible()
    await ctx.botMatters.capabilities.prepare()
    const binding=await bind({ctx,identity,spec,version,source:view.projectId,allowed,access,config:run.config})
    const session={ctx,identity,spec,version,source:view.projectId,allowed,access,config:run.config,binding}
    if (identity!==authorize(ctx,req) || localContext(ctx,allowed).reader(spec)?.version!==version) inaccessible()
    if (hash(binding)!==run.binding && (!run.homeScope || run.homeScope!==verificationScope(session))) {
      // Recheck the exact original receipt. Never grant execution on a read.
      const digest=run.phase==='passed' || run.blocker==='evidence' ? (await homeVersion(session)).digest : undefined
      const board=load(ctx,identity)
      const current=board.progress?.find(b=>b.spec===spec && b.version===version)?.runs.find(r=>r.id===runId)
      const task=board.tasks.find(t=>t.id===run.task)
      if (identity!==authorize(ctx,req) || localContext(ctx,allowed).reader(spec)?.version!==version ||
          !current || hash(current)!==hash(run) || !task || task.hidden || !attached(board,run) ||
          !(modelRenewal(run,session,task) || digest && archivedInspection(run,session,digest,receipt))) inaccessible()
    }
    const result=originalTrial(ctx,identity,run,receipt)
    if (!result) inaccessible()
    const readback=result.readback
    let rows=result.cases
    if (checkId) {
      // Resolve only a citation already present on this run and this receipt.
      // A check from a different execution must never point at a similar name.
      const check=run.evidence.find(ev=>ev.receipt===checkId)?.check
      if (!check?.caseKey || check.source!==receipt) inaccessible()
      rows=rows.filter(c=>hash([check.project,result.runner,c.path,c.name]).slice(0,16)===check.caseKey &&
        c.assertions?.some(a=>a.id===check.assertion && a.line===check.line))
      if (rows.length!==1) inaccessible()
    }
    if (offset>rows.length) inaccessible()
    if (req.query.image!==undefined) {
      const image=digest.parse(req.query.image)
      if (offset || !readback?.screenshots.some(s=>s.digest===image)) inaccessible()
      const data=trialImage(ctx,identity,receipt,image)
      if (!data) inaccessible()
      return {receipt,image,data}
    }
    const cases=[...rows].sort((a,b)=>Number(a.passed)-Number(b.passed)).slice(offset,offset+30)
    return {receipt,at:result.start,digest:result.digest,runner:result.runner,code:result.code,cases,readback,
      skipped:'skipped' in result ? result.skipped : undefined,
      total:rows.length,next:offset+cases.length<rows.length?offset+cases.length:undefined}
  }))
  app.get(path + '/changes', ctx.localRead(async req => {
    const identity = authorize(ctx, req)
    const access = interactiveWorkspaceAccess(ctx, req)
    if (!access || req.query.team) inaccessible()
    const spec = id.parse(req.query.spec)
    const version = digest.parse(req.query.version)
    const project = id.parse(req.query.project)
    const allowed = await readableProjects(ctx, req)
    const view = localContext(ctx, allowed).reader(spec)
    if (!view?.projectId || view.version !== version || !allowed.has(project) || typeof req.query.clauses !== 'string')
      conflict('请核对规格版本、工程和条款。')
    const clauses = scopeRows(view, { kind: 'selected', clauses: req.query.clauses.split(',').map(c => id.parse(c)) })
    const source = view.projectId
    await access(source, 'read')
    await access(project, 'read')
    const preview = await previewChanges({ ctx, allowed, access, source, version }, project, view, clauses.map(c => c.id))
    if (identity !== authorize(ctx, req) || localContext(ctx, allowed).reader(spec)?.version !== version) inaccessible()
    return preview
  }))
}

export async function verifyBindings(context:Omit<Session,'binding'|'config'>,book:Book,
  pending:ReadonlyMap<string,unknown>,response:ProgressView,preview:PreviewFacts) {
  const {allowed}=context
  // The last saved preference is not the grant for the entire edition.
  // Validate each distinct binding once; one repair must not invalidate
  // another AC's independent inspection-only receipt or extend its scope.
  const bindings = new Map<string, ProgressConfig>()
  if (book.runs.some(r => !r.config && r.binding === book.binding) && visible(book.config, allowed))
    bindings.set(book.binding, book.config)
  for (const run of book.runs) {
    if (run.projects.every((p) => allowed.has(p)) && run.config && visible(run.config, allowed))
      bindings.set(run.binding, run.config)
  }
  const verified = new Map<string, Session>()
  const replacements = new Map<string, Session>()
  const digests = new Map<string, string>()
  const snapshots = new Map<Session, HomeSnapshot>()
  // Several historical signatures may refer to the same current setup.
  // Reuse that lookup only while rendering this response.
  const resolved = new Map<string, Session>()
  for (const [signature, config] of bindings) {
    try {
      const draft = {...context,config}
      const key = hash(config)
      const session = resolved.get(key) ?? { ...draft, binding: await bind(draft,preview) }
      resolved.set(key, session)
      const replaced = hash(session.binding) !== signature
      if (replaced) {
        if (!config.automatic || !config.verificationOnly) continue
        replacements.set(signature,session)
      } else verified.set(signature, session)
      let clean: string | undefined
      for (const r of book.runs) {
        if (r.binding !== signature || !r.projects.every(p => allowed.has(p))) continue
        const gap = !pending.has(r.id) && priorGap(r)
        const interrupted=replaced && r.homeScope && r.blocker==='access' && r.needsDecision &&
          r.phase==='blocked' && !pending.has(r.id) && (!r.evidence.length || r.projects.length>1)
        if (replaced && !gap && !interrupted && !(r.homeScope && (r.phase==='passed' || r.blocker==='evidence'))) continue
        if (!gap && !interrupted &&
            !(r.phase === 'passed' || (r.step === 'current' && !pending.has(r.id) && (r.waitingFor ||
              (r.config?.automatic && r.checkedInput && (r.phase==='failed' || r.phase==='blocked' && r.blocker==='evidence')))))) continue
        const own = config.targets.length
        try {
          if (session.binding.home) {
            const snapshot = snapshots.get(session) ?? await homeVersion(session,preview)
            snapshots.set(session, snapshot)
            digests.set(hash(r), snapshot.digest)
          } else digests.set(hash(r), own ? (await inputs(session, undefined, r)).digest : (clean ??= (await inputs(session)).digest))
        } catch (err) {
          response.notice ??= message(err)
        }
      }
    } catch (err) {
      response.notice ??= message(err)
    }
  }
  return {verified,digests,replacements,snapshots}
}

// A refresh only reconciles observed jobs and inputs. It never adopts a
// replacement scope, writes back the projection or starts an assignment.
export function projectStatus(ctx:Services,r:State,session:Session|undefined,latestHome:Session|undefined,
  current:string|undefined,pending:boolean,running:boolean) {
  const run = projectRun(r)
  const paused = r.phase === 'paused' || r.phase === 'stopped'
  if (paused) run.exiting = running || r.jobs.some(j => !attemptFinished(j.status))
  if (!session && !pending && r.config?.automatic && r.phase!=='stopped') {
    run.currentTarget=latestHome && currentTarget(r,latestHome)
    if (!run.currentTarget && !(r.homeScope && latestHome && r.homeScope===verificationScope(latestHome))) {
      if (run.reason) run.priorReason = run.reason
      run.blocker='access'
      run.reason='原频道、分支或工程范围无法核实，已保留原记录。'
      run.needsDecision=true
      if (r.phase==='passed') run.phase='blocked'
    } else if (r.phase==='passed' || r.checkedInput && (r.phase==='failed' || r.phase==='blocked' && r.blocker==='evidence')) {
      run.phase='blocked'
      run.blocker='changed'
      run.reason='受测版本有更新，原证据保留在执行记录。'
    }
  }
  if (!pending && r.jobs.some((j) => !attemptFinished(j.status))) {
    try {
      const copy = structuredClone(r)
      reconcile(ctx, copy)
      run.jobs = projectRun(copy).jobs.filter(j=>j.job)
      // An empty job id after successful reconciliation means the
      // channel explicitly returned an unreserved request.
      if (paused && !running && run.jobs.every((j) => !j.job || attemptFinished(j.status))) {
        run.exiting = false
        run.reason = '已核实原作业退出，保留原改动和记录。'
      }
    } catch {
      if (paused) {
        run.exiting = true
        run.exitUnknown = true
        run.reason = '已停止派发，原作业退出待核实。'
      }
    }
  }
  if (session && current && r.checkedInput && !pending && r.config?.verificationOnly &&
      !r.needsDecision && (r.phase==='failed' || r.phase==='blocked' && r.blocker==='evidence') && r.checkedInput!==current) {
    run.phase='blocked'
    run.blocker='changed'
    run.reason='受测输入已更新，已保留上次检查结果。'
  }
  return run
}
