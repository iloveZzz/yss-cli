import type { Express, Request } from 'express'
import { z } from 'zod'
import { WorkbenchError, sha256 } from '../../../protocol.js'
import { candidatePrompt, type BoardGrant, repairCount, attemptFinished, attemptHalted, repairPrompt, reviewConflict, boardPrompt, type BoardCommand, type BoardSnapshot } from '../../../protocol/acceptance-board.js'
import { parseSecurityConstraintObject } from '../../../protocol/wire.js'
import { scanStructuredSecrets } from '../../../contexts/bot-cognition/index.js'
import {
  applyBoard,
  boardCommand,
  conflict,
  id,
  inaccessible,
  visibleBoard,
  resolveGitRepoIdentity,
} from '../../../contexts/team-forge/index.js'
import { readableProjects } from './spec-reader.js'

import {
  type Context,
  now,
  text,
  authorize,
  load,
  save,
  channels,
  original,
  localContext,
  refreshLocal,
  mapProjects,
  question,
  personalPlans,
  acceptedDispatch,
} from './acceptance-board-source.js'

export function registerAcceptanceBoard(app: Express, ctx: Context) {
  const team = ctx.teamBridge.team
  ctx.botDelegation.trees.canWriteBoardCandidate = async candidate => {
    const identity = team.memoryIdentity()
    const board = load(ctx, identity)
    const job = candidate.parentJobId
    const origin = board.origins?.find(o => o.job === job)
    const channel = candidate.parentChannelId
    const project = candidate.targetProjectId
    const snapshot = origin && await team.board(origin.team)
    if (origin && (!snapshot || !snapshot.members.some(m => m.id === snapshot.actor && m.roles.includes('manage')) ||
        origin.channel !== channel || origin.project !== project ||
        !load(ctx, identity).rules.some(r => r.sync && r.team === origin.team && r.channel === channel && r.projects.includes(project)))) return false
    const tasks = snapshot?.tasks ?? board.tasks
    const task = tasks.find(t => t.attempts.at(-1)?.job === job)
    const attempt = task?.attempts.at(-1)
    return identity === team.memoryIdentity() && !!task && (!origin || task.id === origin.task) &&
      task.channel === channel && !task.hidden && !task.blocked && task.stage === '待确认' &&
      task.creator === (snapshot?.actor ?? 'local') && task.executor === candidate.callerAssistantId &&
      !!project && task.projects.includes(origin?.repo ?? project) && attempt?.status === 'completed' &&
      !reviewConflict(tasks,task,candidate.calleeAssistantId) && !!attempt.repairClause &&
      candidate.boardRun?.key === sha256(JSON.stringify([identity, origin?.team ?? '', task.id, attempt.repairClause]))
  }
  app.get(
    '/api/acceptance-board/archive',
    ctx.localRead(async (req) => {
      authorize(ctx, req)
      return team.boardArchive(id.parse(req.query.team), id.parse(req.query.spec), id.parse(req.query.version))
    }),
  )
  // Resolve the source before reading a different board. Never send local plans, reminders or titles.
  app.get('/api/acceptance-board/related',ctx.localRead(async req=>{
    const identity = authorize(ctx,req)
    const specId = id.parse(req.query.spec)
    const selected = req.query.team ? id.parse(req.query.team) : ''
    const version = id.parse(req.query.version)
    const tasks: BoardSnapshot['tasks'] = []
    const result = { tasks, partial:false, identity:sha256(identity+':'+selected) }
    if (!team.configured()) return result
    const allowed = await readableProjects(ctx,req)
    const local = localContext(ctx,allowed)
    const catalog = ctx.workbench.catalog()
    const account = (await team.projects()).value
    if (account.delegatedBy || identity!==authorize(ctx,req)) inaccessible()
    const current = selected ? (await team.detail(specId)).value : undefined
    if (current && (current.spec.projectId !== selected || current.reader.specId !== specId ||
        current.reader.projectId !== selected || current.reader.version !== version)) inaccessible()
    if (current && current.spec.source.kind !== 'file') return result
    const target = current?.spec.source.kind === 'file' ? current.spec.source : undefined
    const source = selected ? undefined : local.reader(specId)
    if (!selected && (!source?.sourcePath || source.version !== version)) return result
    const seen = new Set<string>()
    const collect = (rows: BoardSnapshot['tasks'], origin:string, title:string, spec:string, path:string, displayPath:string) => {
      for (const w of rows) {
        const scope = w.scope
        if (w.hidden || w.unsynced || !scope?.clauses.length || scope.version!==version ||
            scope.spec!==spec || scope.path!==path) continue
        const key = 'linked:'+sha256(JSON.stringify([origin,w.id]))
        if (seen.has(key)) continue
        seen.add(key)
        // Details and permissions are always re-read on the owning board.
        tasks.push({id:key,originLink:{team:origin,task:w.id,title},number:w.number,revision:w.revision,
          scope:{...scope,spec:specId,path:displayPath},stage:w.stage,next:w.next,title:w.title,result:w.result,
          projects:w.projects,personal:w.personal,reminderDone:false,shared:w.shared,blocked:w.blocked,
          channel:'',owner:'',creator:'',executor:'',created:'',responsibility:'',product:'',parent:'',
          needsAcceptance:w.needsAcceptance,attempts:[],decisions:[],proofs:[],links:[],log:[],canDispatch:false})
      }
    }
    // Resolve only local documents that can actually contribute work.
    const localTasks = selected ? visibleBoard(local,load(ctx,identity)) : []
    const specs = new Set(localTasks.filter(w=>w.scope?.version===version).map(w=>w.scope?.spec))
    let repository = target?.repository
    let path = target?.path
    for (const s of catalog.specs) {
      if (!s.active || !allowed.has(String(s.projectId)) || (selected ? !specs.has(String(s.id)) : s.id!==specId)) continue
      try {
        const doc = local.reader(String(s.id))
        if (!doc?.sourcePath || doc.version!==version) continue
        const git = await resolveGitRepoIdentity(String(ctx.workbench.project(String(s.projectId)).rootPath))
        if (!git) { result.partial=true; continue }
        const relative = git.prefix ? git.prefix+'/'+doc.sourcePath : doc.sourcePath
        if (!selected) {
          repository=git.repo
          path=relative
        } else if (repository===git.repo && path===relative) {
          collect(localTasks,'','本机',doc.specId,doc.sourcePath,current?.reader.sourcePath ?? relative)
        }
      } catch { result.partial=true }
    }
    for (const group of account.items) {
      if (!repository || !path || group.id===selected || !group.repositories.includes(repository)) continue
      if (identity!==authorize(ctx,req)) inaccessible()
      try {
        // Match locally. Do not send a private file path as a search query.
        const listing = await team.list('',group.id)
        const entry = listing.value.items.find(s=>s.projectId===group.id && s.source.kind==='file' &&
          s.source.repository===repository && s.source.path===path)
        if (!entry) continue
        const {spec,reader} = (await team.detail(entry.id)).value
        if (spec.source.kind!=='file' || spec.source.repository!==repository || spec.source.path!==path ||
            spec.projectId!==group.id || reader.projectId!==group.id || reader.specId!==spec.id ||
            reader.version!==version) continue
        const snapshot = await team.board(group.id)
        if (identity!==authorize(ctx,req) || snapshot.actor!==account.accountId) inaccessible()
        if (!snapshot.specs.some(row=>row.id===spec.id)) continue
        await personalPlans(ctx,identity,group.id,snapshot)
        collect(snapshot.tasks,group.id,group.title,spec.id,reader.sourcePath ?? path,
          current?.reader.sourcePath ?? source?.sourcePath ?? path)
      } catch { result.partial=true }
    }
    if (identity!==authorize(ctx,req)) inaccessible()
    return result
  }))
  const route = (write: boolean) =>
    ctx.localRead(async (req) => {
      const identity = authorize(ctx, req)
      const selected = req.query.team ? id.parse(req.query.team) : ''
      const allowed = await readableProjects(ctx, req)
      const catalog = ctx.workbench.catalog()
      const projects = catalog.projects
        .filter((p) => p.active && allowed.has(String(p.id)))
        .map((p) => ({ id: String(p.id), name: String(p.name) }))
      const active = new Set(projects.map((p) => p.id))
      const local = localContext(ctx, active)
      let teams: BoardSnapshot['teams'] = []
      let notice = ''
      if (team.configured()) {
        try {
          const account = (await team.projects()).value
          if (account.delegatedBy) inaccessible()
          teams = account.items.map(({ id, title }) => ({ id, title }))
        } catch (cause) {
          if (cause instanceof WorkbenchError && cause.status === 401 && selected) inaccessible()
          if (selected || !(cause instanceof WorkbenchError && [401, 503].includes(cause.status))) throw cause
          notice = '团队暂时不可用，仅显示本机工作'
        }
      }
      if (selected && !teams.some((t) => t.id === selected)) inaccessible()
      if (identity !== authorize(ctx, req)) inaccessible()
      const input = write
        ? parseSecurityConstraintObject(
            {
              identity: id,
              command: boardCommand.optional(),
              settings: z
                .object({ channel: id, sync: z.boolean(), team: z.string(), projects: z.array(id), defaultBot: z.string() })
                .optional(),
            },
            req.body,
            '看板操作',
          )
        : undefined
      if (input && input.identity !== sha256(identity + ':' + selected)) conflict('当前账号或团队已变化。')
      if (ctx.bots.catalog().catalog.channels.some((c) => !c.archived)) await ctx.botMatters.capabilities.prepare()
      if (identity !== authorize(ctx, req)) inaccessible()
      const board = load(ctx, identity)
      const list = channels(ctx, board, active)
      // Resolve local Git identities only when the intake form needs a channel, never on polling.
      if (!write && selected && req.query.intake !== undefined) {
        const channelId = id.parse(req.query.intake)
        const channel = list.find((c) => c.id === channelId && c.sync && c.team === selected)
        if (!channel) inaccessible()
        const snapshot = await team.board(selected)
        const repos = await mapProjects(ctx, channel.projects, active)
        if (identity !== authorize(ctx, req)) inaccessible()
        const mapping = channel.projects
          .map((project, index) => ({ project, repo: repos[index] }))
          .filter(({ repo }) => snapshot.projects.some((p) => p.id === repo))
        return { identity: sha256(identity + ':' + selected), mapping }
      }
      if (input?.settings) {
        const s = input.settings
        const channel = list.find((c) => c.id === s.channel)
        if (
          !channel ||
          !s.projects.every((p) => active.has(p)) ||
          (s.defaultBot && !channel.members.some((m) => m.id === s.defaultBot && m.available))
        )
          inaccessible()
        let actor: string | undefined
        if (s.sync) {
          if (!s.projects.length || !teams.some((t) => t.id === s.team)) conflict('请指定团队和允许共享的工程。')
          const teamBoard = await team.board(s.team)
          actor = teamBoard.actor
          const sources = await mapProjects(ctx, s.projects, active)
          if (
            !teamBoard.members.find((m) => m.id === teamBoard.actor)?.roles.includes('manage') ||
            !sources.every((repo) => teamBoard.projects.some((p) => p.id === repo))
          )
            inaccessible()
        }
        const latest = load(ctx, identity)
        for (const entry of latest.pending) {
          const a = entry.cmd.action
          const origin = latest.origins?.find(o => o.task === entry.cmd.key)
          if (a.kind === 'create' && a.channel === s.channel &&
              (!s.sync || s.team !== entry.team || !origin || !s.projects.includes(origin.project))) entry.revoked = true
        }
        latest.rules = [...latest.rules.filter((r) => r.channel !== s.channel), { ...s, actor, since: now() }]
        save(ctx, latest)
        return { saved: true }
      }
      const cmd = input?.command
      const action = cmd?.action
      if (action?.kind === 'attempt' || action?.kind === 'receive' || action?.kind === 'adopt') inaccessible()
      const personal =
        action?.kind === 'create'
          ? action.personal
          : !selected ? board.tasks.some(t=>t.id===cmd?.task && t.personal) : board.plans?.some((p) => p.team === selected && p.state.tasks.some((t) => t.id === cmd?.task))
      // Private reminders are attached to an authorised task without writing to the team.
      const privateReminder = action?.kind === 'remind' && !personal
      function reminders(tasks: BoardSnapshot['tasks'], actor:string) {
        const latest = load(ctx,identity)
        const rows = latest.reminders ??= []
        const index = new Map(rows.filter(r => r.team === selected && r.actor === actor).map(r => [r.task,r]))
        if (cmd && action?.kind === 'remind' && privateReminder) {
          const t = tasks.find(w => w.id === cmd.task && !w.hidden && !w.personal && !w.unsynced)
          if (!t) inaccessible()
          const previous = index.get(t.id)
          if (previous?.request !== cmd.key) {
            if (t.stage === '已结束' || previous?.request !== action.previous || cmd.revision !== t.revision) conflict('工作已变化，请刷新后设置提醒。')
            const row = { team:selected, actor, task:t.id, done:action.done, request:cmd.key, revision:t.revision }
            if (previous) Object.assign(previous,row)
            else rows.push(row)
            index.set(t.id,row)
            save(ctx,latest)
          }
        }
        for (const t of tasks) {
          const r = index.get(t.id)
          if (r && !t.personal && !t.hidden && !t.unsynced) {
            t.hasReminder = true
            t.reminderRequest = r.request
            t.reminderDone = r.done || t.stage === '已结束' || (r.revision ?? 0) < (t.lastEndedRevision ?? 0)
          }
        }
      }
      if (selected && !personal && action && !scanStructuredSecrets('board-command', JSON.stringify(action)).clean)
        conflict('共享摘要可能包含敏感信息，请删减后重试。')
      if (action?.kind === 'attachBot') {
        if (selected || personal) inaccessible()
        const task = board.tasks.find(t => t.id === cmd?.task)
        const channel = list.find(c => c.id === action.channel && c.conversation === action.conversation)
        const member = channel?.members.find(m => m.id === action.executor)
        if (!task || !ctx.bots.isChannelOwner(action.channel) || !member?.available || member.deliveryTag !== action.tag || !task.projects.includes(member.project) ||
            (task.responsibility === '独立审查' && !member.skills.includes('code-review')))
          conflict('频道、助手、工程或委派权限已变化，请重新核对。')
      }
      if (action?.kind === 'create' && action.initialBot) {
        const c = list.find((c) => c.id === action.channel)
        const m = c?.members.find((m) => m.id === action.initialBot)
        if (
          !m?.available ||
          !c ||
          (action.dispatchTarget && (action.dispatchTarget.conversation !== c.conversation || action.dispatchTarget.tag !== m.deliveryTag)) ||
          !m.project ||
          (action.responsibility === '独立审查' && !m.skills.includes('code-review')) ||
          !action.projects.includes(selected ? (await mapProjects(ctx, [m.project], active))[0] : m.project)
        ) {
          conflict('默认助手或工程权限已变化，请重新核对。')
        }
      }
      if (action?.kind === 'create' && action.channel) {
        const channel = list.find((c) => c.id === action.channel)
        if (!channel) inaccessible()
        if (selected) {
          if (!channel.sync || channel.team !== selected) inaccessible()
          const mapped = await mapProjects(ctx, channel.projects, active)
          if (action.projects.some((p) => !mapped.includes(p))) conflict('所选工程不在频道同步范围。')
        }
      }
      if (identity !== authorize(ctx, req)) inaccessible()
      if (selected) {
        if (action?.kind === 'assign' && action.executor !== 'human') {
          const current = await team.board(selected)
          const t = current.tasks.find((t) => t.id === cmd?.task)
          const m = list
            .find((c) => c.id === t?.channel && c.sync && c.team === selected)
            ?.members.find((m) => m.id === action.executor)
          if (
            !t ||
            !m?.available ||
            !t.projects.includes((await mapProjects(ctx, [m.project], active))[0]) ||
            (t.responsibility === '独立审查' && !m.skills.includes('code-review'))
          )
            conflict('当前助手的技能、委派或工程范围不适用。')
        }
        if (action?.kind === 'ask' && action.job) {
          const t = (await team.board(selected)).tasks.find((t) => t.id === cmd?.task)
          if (!t || !board.origins?.some((o) => o.team === selected && o.task === t.id && o.job === action.job)) inaccessible()
          const q = question(ctx, t, action.job)
          if (q.id !== action.input || q.question !== action.question || JSON.stringify(q.options) !== JSON.stringify(action.options))
            inaccessible()
        }
        if (identity !== authorize(ctx, req)) inaccessible()
        if (cmd && action?.kind==='create' && !personal &&
            board.plans?.some(p=>p.team===selected && p.state.tasks.some(t=>t.id===cmd.key))) inaccessible()
        const snapshot = await team.board(selected, personal || privateReminder ? undefined : cmd)
        await personalPlans(ctx, identity, selected, snapshot, personal ? cmd : undefined)
        if (identity !== authorize(ctx, req)) inaccessible()
        if (!personal && cmd && cmd.action.kind === 'ask' && !cmd.action.job) {
          const latest = load(ctx, identity)
          if (!latest.owned?.some((o) => o.team === selected && o.task === snapshot.task)) {
            ;(latest.owned ??= []).push({ team: selected, task: snapshot.task! })
            save(ctx, latest)
          }
        }
        const repos = new Map<string, string>()
        for (const t of snapshot.tasks) {
          if (t.dispatchRequest && t.creator===snapshot.actor && !t.blocked && !t.remoteOrigin &&
              !board.origins?.some(o=>o.team===selected && o.task===t.id)) {
            const received = acceptedDispatch(ctx,t,selected)
            const channel = list.find(c=>c.id===t.channel && c.sync && c.team===selected)
            const project = received && received.projects[0]
            if (received && project && active.has(project) && channel?.projects.includes(project)) {
              const [repo] = await mapProjects(ctx,[project],active).catch(()=>[''])
              if (identity!==authorize(ctx,req)) inaccessible()
              const latest = load(ctx,identity)
              if (t.projects.includes(repo) && !latest.origins?.some(o=>o.job===received.job)) {
                ;(latest.origins ??= []).push({team:selected,task:t.id,job:received.job,channel:t.channel,
                  conversation:received.conversation,project,repo})
                save(ctx,latest)
              }
            }
          }
          if (t.canDispatch && t.stage === '待开始') {
            const channel = list.find(c => c.id === t.channel && c.sync && c.team === selected)
            const bot = channel?.members.find(m => m.id === t.executor && m.available)
            if (bot && !repos.has(bot.project)) {
              const [repo] = await mapProjects(ctx, [bot.project], active).catch(() => [''])
              repos.set(bot.project,repo)
            }
            t.canDispatch = !!bot && !t.remoteOrigin && !!channel?.projects.includes(bot.project) &&
              t.projects.includes(repos.get(bot.project) || '') &&
              (t.responsibility !== '独立审查' || bot.skills.includes('code-review'))
          }
          const waiting = t.attempts.find((a) => a.status === 'waitingInput')
          if (
            waiting &&
            t.creator === snapshot.actor &&
            board.origins?.some((o) => o.job === waiting.job && o.task === t.id && o.team === selected)
          ) {
            try {
              const q = question(ctx, t, waiting.job)
              if (scanStructuredSecrets('board-question', JSON.stringify(q)).clean)
                t.question = { job: waiting.job, input: q.id, question: q.question, options: q.options }
            } catch {
              /* Only a live business question can be forwarded. */
            }
          }
          for (const attempt of t.attempts) {
            const origin = board.origins?.find((o) => o.team === selected && o.task === t.id && o.job === attempt.job)
            if (!origin || t.remoteOrigin || attempt.conversation !== origin.conversation) {
              attempt.conversation = ''
              continue
            }
            try {
              const { attempt: source } = original(ctx, origin.conversation, origin.job, origin.channel, 'history')
              if (!active.has(origin.project) || source.bot !== attempt.bot || !source.projects.includes(origin.project) ||
                origin.channel !== t.channel || !attempt.projects.includes(origin.repo) || !list.some(c => c.id === t.channel)) inaccessible()
              if (source.repairRounds !== undefined) attempt.candidate = ctx.botDelegation.boardRuns.summary(attempt.job)
              attempt.conversation = origin.conversation
            } catch {
              attempt.cleared = true
              attempt.conversation = ''
            }
          }
        }
        reminders(snapshot.tasks,snapshot.actor)
        return { ...snapshot, ...(privateReminder ? {task:cmd?.task} : {}), identity: sha256(identity + ':' + selected), teams, channels: list, localProjects: projects }
      }
      refreshLocal(ctx, board, local)
      if (action?.kind === 'ask' && action.job) {
        const task = board.tasks.find((t) => t.id === cmd?.task)
        if (!task) inaccessible()
        const q = question(ctx, task, action.job)
        if (q.id !== action.input || q.question !== action.question || JSON.stringify(q.options) !== JSON.stringify(action.options))
          inaccessible()
      }
      if (action?.kind === 'assign' && action.executor !== 'human') {
        const task = board.tasks.find((t) => t.id === cmd?.task)
        const candidate = list.find((c) => c.id === task?.channel)?.members.find((m) => m.id === action.executor)
        if (
          !task ||
          !candidate?.available ||
          !task.projects.includes(candidate.project) ||
          (task.responsibility === '独立审查' && !candidate.skills.includes('code-review'))
        )
          conflict('助手或工程权限已变化。')
      }
      const task = privateReminder ? cmd?.task : cmd && applyBoard(local, board, cmd)
      if (cmd && !privateReminder) save(ctx, board)
      const tasks = visibleBoard(local, board).filter((t) => !t.scope || !!local.reader(t.scope.spec))
      reminders(tasks,'local')
      for (const task of tasks) for (const attempt of task.attempts) {
        if (attempt.repairRounds !== undefined && attempt.conversation)
          attempt.candidate = ctx.botDelegation.boardRuns.summary(attempt.job)
      }
      for (const t of tasks) if (t.canDispatch && t.stage === '待开始') {
        const bot = list.find(c => c.id === t.channel)?.members.find(m => m.id === t.executor && m.available)
        t.canDispatch = !!bot && t.projects.includes(bot.project) &&
          (t.responsibility !== '独立审查' || bot.skills.includes('code-review'))
      }
      for (const pending of board.pending) {
        const a = pending.cmd.action
        const origin = board.origins?.find((o) => o.team === pending.team && o.task === pending.cmd.key)
        if (!origin || a.kind !== 'create' || !active.has(origin.project) || !list.some((c) => c.id === origin.channel)) continue
        try {
          const { attempt } = original(ctx, origin.conversation, origin.job, origin.channel)
          tasks.push({
            id: origin.task,
            number: 0,
            title: a.title,
            product: a.product,
            owner: 'local',
            creator: 'local',
            revision: 0,
            personal: false,
            reminderDone: false,
            projects: [origin.project],
            parent: '',
            responsibility: a.responsibility,
            created: attempt.at,
            channel: origin.channel,
            stage: attempt.status === 'waitingInput' ? '等待中' : ['running', 'queued'].includes(attempt.status) ? '进行中' : '待确认',
            next: pending.revoked ? '共享授权已撤销，不再自动补发' : '尚未同步，需核对原轮次和共享权限',
            executor: attempt.bot,
            needsAcceptance: false,
            attempts: [attempt],
            decisions: [],
            proofs: [],
            links: [],
            log: [],
            unsynced: true,
          })
        } catch {
          /* Never reconstruct a cleared conversation from a pending summary. */
        }
      }
      return {
        task,
        actor: 'local',
        identity: sha256(identity + ':'),
        teams,
        projects,
        localProjects: projects,
        notice,
        channels: list,
        tasks,
        members: [{ id: 'local', roles: ['view', 'manage', 'report', 'decide'] }],
        specs: catalog.specs
          .filter((s) => s.active && active.has(String(s.projectId)))
          .map((s) => ({ id: s.id, title: s.title, project: s.projectId })),
      }
    })
  app.get('/api/acceptance-board', route(false))
  app.post('/api/acceptance-board', route(true))
  return registerBoardOrigin(ctx)
}

// Only the originating workbench holds the link between a team request and a live waiter.
// Never turn a team response into a command, write approval or GUI approval.
function registerBoardOrigin(ctx: Context) {
  const team = ctx.teamBridge.team
  let syncing = false
  const reservations = new Set<string>()
  const reconcile = async () => {
    if (syncing || ctx.isClosing()) return
    syncing = true
    try {
      const identity = team.memoryIdentity()
      const board = load(ctx, identity)
      if (!board.origins?.length && !board.pending.length && !board.owned?.length) return
      for (const entry of board.pending) {
        if (identity !== team.memoryIdentity() || ctx.isClosing()) return
        try {
          const a = entry.cmd.action
          if (a.kind !== 'create' || entry.revoked) continue
          const rule = board.rules.find((r) => r.sync && r.team === entry.team && r.channel === a.channel)
          const origin = board.origins?.find((o) => o.task === entry.cmd.key)
          if (!rule || !origin || !rule.projects.includes(origin.project)) continue
          try {
            original(ctx, origin.conversation, origin.job, origin.channel)
          } catch {
            continue
          }
          const repo = await resolveGitRepoIdentity(String(ctx.workbench.project(origin.project).rootPath))
          if (repo?.repo !== origin.repo || identity !== team.memoryIdentity()) continue
          const directory = await team.projects()
          if (directory.freshness !== 'online') continue
          const access = directory.value
          if (
            !access.items.some((p) => p.id === entry.team && p.permissions.includes('manage') && p.repositories.includes(origin.repo))
          ) {
            if (identity !== team.memoryIdentity()) return
            const latest = load(ctx, identity)
            const item = latest.pending.find(p => p.cmd.key === entry.cmd.key)
            if (item) {
              item.revoked = true
              save(ctx, latest)
            }
            continue
          }
          const current = load(ctx, identity).rules.find((r) => r.channel === a.channel)
          if (identity !== team.memoryIdentity() || !current?.sync || current.team !== entry.team || current.since !== rule.since)
            continue
          await team.board(entry.team, entry.cmd)
          const latest = load(ctx, identity)
          latest.pending = latest.pending.filter((p) => p.cmd.key !== entry.cmd.key)
          save(ctx, latest)
        } catch {
          // Keep this outbox entry for a later retry without stalling other teams.
          continue
        }
      }
      const groups = new Set([...(board.origins ?? []).filter((o) => !o.settled), ...(board.owned ?? [])].map((o) => o.team))
      for (const group of groups) {
        if (!board.rules.some((r) => r.sync && r.team === group)) continue
        if (!group || ctx.isClosing() || identity !== team.memoryIdentity()) continue
        let snapshot: BoardSnapshot
        try {
          snapshot = await team.board(group)
        } catch {
          continue
        }
        if (identity !== team.memoryIdentity()) return
        for (const owner of board.owned?.filter((o) => o.team === group) ?? []) {
          const t = snapshot.tasks.find((t) => t.id === owner.task && t.creator === snapshot.actor && !t.blocked && !t.hidden)
          const pending = t?.decisions.filter((d) => !d.job && !d.review && !d.receivedAt && !d.invalid)
          if (t && !pending?.length) {
            const latest = load(ctx, identity)
            latest.owned = latest.owned?.filter((o) => o.team !== group || o.task !== owner.task)
            save(ctx, latest)
            continue
          }
          const d = pending?.find((d) => d.answer)
          if (
            !t ||
            !d ||
            identity !== team.memoryIdentity() ||
            !board.rules.some((r) => r.team === group && r.sync && r.channel === t.channel)
          )
            continue
          try {
            snapshot = await team.board(group, {
              task: t.id,
              key: sha256(d.id + ':' + d.revision + ':' + t.id),
              revision: t.revision,
              action: { kind: 'receive', id: d.id, decision: d.revision },
            })
          } catch {
            // A concurrent change to one question must not block other receipts.
            continue
          }
        }
        for (const origin of board.origins?.filter((o) => o.team === group) ?? []) {
          const { conversation, job, channel } = origin
          const rule = load(ctx, identity).rules.find((r) => r.sync && r.channel === channel && r.team === group)
          const task = snapshot.tasks.find((t) => t.id === origin.task)
          if (
            !task ||
            task.hidden ||
            task.creator !== snapshot.actor ||
            !rule?.projects.includes(origin.project) ||
            !snapshot.members.find((m) => m.id === snapshot.actor)?.roles.includes('manage')
          )
            continue
          try {
            const prev = task.attempts.find((a) => a.job === job)
            if (prev && attemptFinished(prev.status)) {
              if (!origin.settled) {
                const latest = load(ctx, identity)
                const record = latest.origins?.find((r) => r.job === job && r.team === group && r.task === task.id)
                if (record) {
                  record.settled = true
                  save(ctx, latest)
                }
              }
              continue
            }
            const { attempt } = original(ctx, conversation, job, channel)
            const settling = task.blocked || task.stage === '已结束'
            if (settling && (!prev || !attemptHalted(attempt.status))) continue
            if (!attempt.projects.includes(origin.project)) continue
            attempt.projects = [origin.repo]
            if (identity !== team.memoryIdentity()) return
            if (!task.executor && !prev) {
              snapshot = await team.board(group, {
                task: task.id,
                key: sha256(job + 'owner'),
                revision: task.revision,
                action: { kind: 'assign', executor: attempt.bot, reason: '原频道已明确交办' },
              })
              continue
            }
            for (const d of task.decisions) {
              if (
                settling ||
                !d.answer ||
                d.invalid ||
                d.receivedAt ||
                d.review ||
                d.job !== job ||
                (d.expires && Date.parse(d.expires) <= Date.now())
              )
                continue
              if (d.job) {
                const receipt = ctx.bots.mobileQuestionReceipt(job)
                if (receipt && receipt.id === d.input && (receipt.answer !== d.answer || receipt.by !== '团队成员 ' + d.to)) continue
                if (!receipt || receipt.id !== d.input) {
                  if (attempt.status !== 'waitingInput') continue
                  const q = question(ctx, task, job)
                  const capability = ctx.botMatters.context(conversation).capability?.(attempt.bot)
                  if (
                    !load(ctx, identity).rules.some(
                      (r) => r.channel === channel && r.sync && r.team === group && r.projects.includes(origin.project),
                    ) ||
                    !capability?.tools.receive ||
                    !capability.hostCanAssign ||
                    capability.blocked ||
                    capability.projectId !== origin.project ||
                    q.id !== d.input ||
                    q.question !== d.question ||
                    JSON.stringify(q.options) !== JSON.stringify(d.options) ||
                    !q.options.includes(d.answer) ||
                    !snapshot.members.find((m) => m.id === d.to)?.roles.includes('decide')
                  )
                    continue
                  ctx.botRounds.answerInput(job, { requestId: q.id, value: d.answer }, false, false, '团队成员 ' + d.to)
                }
              }
              snapshot = await team.board(group, {
                task: task.id,
                key: sha256(d.id + ':' + d.revision + ':' + task.id),
                revision: task.revision,
                action: { kind: 'receive', id: d.id, decision: d.revision },
              })
              break
            }
            if (prev?.status !== attempt.status && prev?.status !== 'interrupted')
              snapshot = await team.board(group, {
                task: task.id,
                revision: snapshot.tasks.find((t) => t.id === task.id)!.revision,
                key: sha256(job + ':' + task.revision + ':' + attempt.status),
                action: { kind: 'attempt', attempt },
              })
          } catch {
            /* Keep the original binding. Never start another job on uncertain delivery. */
          }
        }
      }
    } finally {
      syncing = false
    }
  }
  const tick = () => {
    void reconcile().catch(() => {})
  }
  const timer = setInterval(tick, 6000)
  timer.unref()
  async function prepare(req: Request) {
    const prompt = text(req.body?.prompt).trim()
    const repair = /^【持续研发 ([\w.:-]+) ([\w.:-]+) (\d+) ([\w.:-]+)】/.exec(prompt)
    if (!repair && prompt.startsWith('【持续研发')) conflict('持续研发标记已变化，请重新准备。')
    const pilot = /^【隔离研发 ([\w.:-]+) ([\w.:-]+) (\d+) ([\w.:-]+)】/.exec(prompt)
    if (!pilot && prompt.startsWith('【隔离研发')) conflict('隔离研发范围已变化，请重新准备。')
    let bind: ((job: string) => void) | undefined
    const tag = pilot ?? repair ?? /^【只读交办 ([a-zA-Z0-9_.:-]+) ([a-zA-Z0-9_.:-]+) (\d+)】/.exec(prompt)
    const direct = /^(?:请)?(?:交办|交付任务)[：:]\s*([^\n]{1,240})\n(?:成果|交接)[：:]\s*([^\n]{1,240})$/.exec(prompt)
    if (!tag && /^【(?:只读交办|隔离研发|持续研发)/.test(prompt)) conflict('交办标记已改变，请重新准备草稿。')
    if (!tag && !direct) return
    const identity = authorize(ctx, req)
    const conversation = String(req.params.id)
    const actor = text(req.body.assistantId)
    const channel = String(ctx.bots.conversation(conversation).conversation.ownerId)
    if (!ctx.bots.isChannelOwner(channel)) {
      if (tag) inaccessible()
      return
    }
    const initial = load(ctx, identity)
    const rule = initial.rules.find((r) => r.channel === channel && r.sync)
    const group = tag ? (tag[1] === 'local' ? '' : tag[1]) : (rule?.team ?? '')
    await ctx.botMatters.capabilities.prepare()
    const cap = ctx.botMatters.context(conversation).capability?.(actor)
    const project = cap?.projectId
    if (
      !tag &&
      (!direct ||
        !text(req.body.requestId) ||
        !scanStructuredSecrets('board-summary', prompt).clean ||
        !rule ||
        !project ||
        !rule.projects.includes(project) ||
        /(?:AC|FR)-|规格|\bspec\b|旧版/i.test(prompt))
    )
      return
    if (!tag && (!cap?.tools.receive || !cap.hostCanAssign || cap.busy || cap.blocked || cap.folderScope === 'blocked')) return
    if (
      !project ||
      !cap?.tools.receive ||
      !cap.hostCanAssign ||
      cap.busy ||
      cap.blocked ||
      cap.folderScope === 'blocked' ||
      (group && (!rule?.projects.includes(project) || rule.team !== group))
    )
      conflict('频道执行权限或工程绑定已变化。')
    const allowed = await readableProjects(ctx, req)
    if (!allowed.has(project)) inaccessible()
    const repo = group ? (await mapProjects(ctx, [project], allowed))[0] : project
    const local = localContext(ctx, allowed)
    const taskId = tag?.[2] ?? sha256(channel + ':' + text(req.body.requestId))
    const reservation = group + ':' + taskId
    if (tag) {
      const snapshot = group ? await team.board(group) : undefined
      if (snapshot && !snapshot.members.find((m) => m.id === snapshot.actor)?.roles.includes('manage')) inaccessible()
      const task = (snapshot?.tasks ?? visibleBoard(local, load(ctx, identity))).find((t) => t.id === taskId)
      if (pilot && task) {
        let raw: unknown
        try { raw = JSON.parse(prompt.split('\n').at(-1) || '{}') }
        catch { conflict('请重新准备隔离研发草稿。') }
        const grant: BoardGrant = parseSecurityConstraintObject(
          { member: id, verifier: id, config: id, files: z.array(z.string()).max(20) }, raw, '隔离研发授权')
        const current = ctx.botMatters.context(conversation)
        const member = current.capability?.(grant.member)
        const refs = req.body.composerReferences
        if (current.hostId !== actor || !member?.tools.canRequestWrite || member.projectId !== project ||
            grant.member === actor || !Array.isArray(refs) || refs.length !== 1 || refs[0]?.kind !== 'skill' ||
            refs[0].name !== 'yss-spec-autopilot' || req.body.grantId || req.body.retryRoundId ||
            req.body.approveChannelWrites?.length !== 1 || req.body.approveChannelWrites[0] !== grant.member ||
            req.body.recipientIds?.length !== 2 || !req.body.recipientIds.includes(actor) ||
            !req.body.recipientIds.includes(grant.member) || prompt !== candidatePrompt(group,task,pilot[4],grant) ||
            reviewConflict(snapshot?.tasks ?? load(ctx,identity).tasks,task,grant.member))
          conflict('请绑定同工程协调人与执行者，附加持续研发技能，核对文件和验证器后确认候选授权。')
        bind = job => ctx.botDelegation.boardRuns.bind(job, {
          ...grant, project, key: sha256(JSON.stringify([identity,group,task.id,pilot[4]])),
          used: repairCount(task,pilot[4]),
          current: async () => {
            if (identity !== team.memoryIdentity()) return false
            const board = load(ctx,identity)
            if (group && !board.rules.some(r=>r.team===group && r.channel===channel && r.sync && r.since === rule?.since && r.projects.includes(project))) return false
            const live = group ? await team.board(group) : undefined
            const tasks = live?.tasks ?? visibleBoard(local,board)
            const t = tasks.find(w => w.id === taskId)
            if (!t || t.hidden || t.blocked || t.creator !== (live?.actor ?? 'local') || t.channel !== channel ||
                !t.projects.includes(repo) || t.executor !== actor || t.scope?.version !== task.scope?.version ||
                t.scope?.spec !== task.scope?.spec || !t.scope?.clauses.includes(pilot[4]) ||
                reviewConflict(tasks,t,grant.member) || (live && !live.members.some(m=>m.id === live.actor && m.roles.includes('manage')))) return false
            return t.stage === '待开始' && t.revision === task.revision ||
              t.stage === '进行中' && t.attempts.at(-1)?.job === job && t.attempts.at(-1)?.status === 'running'
          },
        })
      }
      if (repair) {
        const refs = req.body.composerReferences
        if (!Array.isArray(refs) || refs.length !== 1 || refs[0]?.kind !== 'skill' || refs[0].name !== 'yss-spec-autopilot' ||
            typeof req.body.draftVersion !== 'number' || req.body.grantId ||
            (req.body.turnPolicy && req.body.turnPolicy.action !== 'edit'))
          conflict('请核实本轮权限并仅附加当前可用的 yss-spec-autopilot 技能。')
      }
      if (
        !task ||
        (task.completion && !pilot) ||
        (task.dispatchRequest && (task.dispatchRequest !== req.body.requestId || task.dispatchTarget?.conversation !== conversation ||
          task.dispatchTarget.tag !== cap.deliveryTag || pilot || repair)) ||
        task.remoteOrigin || task.canDispatch === false || reviewConflict(snapshot?.tasks ?? load(ctx,identity).tasks,task,actor) ||
        task.creator !== (snapshot?.actor ?? 'local') ||
        !channels(ctx, load(ctx, identity), allowed).some((c) => c.id === channel && c.conversation === conversation) ||
        task.channel !== channel ||
        task.executor !== actor ||
        task.revision !== Number(tag[3]) ||
        task.stage !== '待开始' ||
        task.hidden ||
        task.blocked ||
        !task.projects.includes(repo) ||
        (task.responsibility === '独立审查' && !cap.skills.includes('code-review')) ||
        (!pilot && prompt !== (repair ? repairPrompt(group, task, repair[4]) : boardPrompt(group, task))) ||
        (req.body.channelProject && req.body.channelProject !== project) ||
        (!repair && !pilot && req.body.composerReferences?.length) ||
        req.body.images?.length ||
        (group &&
          !load(ctx, identity).rules.some(
            (r) => r.sync && r.channel === channel && r.team === group && r.projects.includes(project),
          )) ||
        (!pilot && (req.body.approveChannelWrites?.length ||
          req.body.recipientIds?.length !== 1 || req.body.recipientIds[0] !== actor)) ||
        load(ctx, identity).origins?.some(
          (o) => o.team === group && o.task === taskId && !task.attempts.some((a) => a.job === o.job),
        ) ||
        reservations.has(reservation)
      )
        conflict('目标、权限、执行者或版本已变化，请回到任务核对。')
      reservations.add(reservation)
    }
    if (identity !== authorize(ctx, req)) {
      reservations.delete(reservation)
      inaccessible()
    }
    return {
      preview: !!tag && !repair && !pilot,
      repair: !!repair,
      release: () => reservations.delete(reservation),
      record: (job: string) => {
        try {
          const board = load(ctx, identity)
          if (board.origins?.some((o) => o.job === job)) return
          const { attempt } = original(ctx, conversation, job, channel)
          if (attempt.bot !== actor || !attempt.projects.includes(project)) return
          if (group) {
            ;(board.origins ??= []).push({ team: group, task: taskId, job, channel, conversation, project, repo })
            if (!tag && direct) {
              // No private chat or tool content in the outbox. These two explicit fields are the shared summary.
              const owner = rule?.actor
              if (!owner) return
              const cmd: BoardCommand = {
                key: taskId,
                task: '',
                revision: 0,
                action: {
                  kind: 'create',
                  channel,
                  title: direct[1],
                  product: direct[2],
                  owner,
                  projects: [repo],
                  spec: '',
                  version: '',
                  primary: '',
                  clauses: [],
                  parent: '',
                  personal: false,
                  responsibility: '工程维护',
                  needsAcceptance: false,
                },
              }
              board.pending.push({ team: group, cmd })
            }
          } else {
            const task = board.tasks.find((t) => t.id === taskId)
            if (!task) return
            applyBoard(local, board, { key: sha256(job), task: taskId, revision: task.revision, action: { kind: 'attempt', attempt } })
          }
          save(ctx, board)
          bind?.(job)
          tick()
        } catch {
          console.warn('原轮次已受理，看板关联待核实。')
        }
      },
    }
  }
  return { prepare, close: () => clearInterval(timer) }
}
