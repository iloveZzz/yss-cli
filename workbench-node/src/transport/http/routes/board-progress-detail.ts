import type { Express } from 'express'
import type { ProgressConfig, ProgressView } from '../../../protocol/board-progress.js'
import { digest } from '../../../protocol.js'
import { conflict, id, inaccessible } from '../../../contexts/team-forge/index.js'
import { interactiveWorkspaceAccess } from '../project-access.js'
import { readableProjects } from './spec-reader.js'
import { authorize, load, localContext } from './acceptance-board-source.js'
import { attemptFinished } from '../../../protocol/acceptance-board.js'
import { reconcile } from './board-progress-recovery.js'
import { archivedInspection, modelRenewal, priorGap, type HomeSnapshot } from './board-progress-renewal.js'
import { attached, currentTarget, verificationScope, projectRun, type State, hash, progressMessage as message, scopeRows, type Services, type Session, type Book, type PreviewFacts } from './board-progress-model.js'
import { homeVersion } from './board-progress-home-tests.js'
import { bind } from './board-progress-config.js'
import { visible } from './board-progress-preferences.js'
import { inputs, previewChanges } from './board-progress-verification.js'
import { original as originalTrial, trialImage } from './board-progress-observations.js'

export function registerProgressDetails(app:Express,ctx:Services,path:string) {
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
