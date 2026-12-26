import type { Express } from 'express'
import { sha256 } from '../../../protocol.js'
import { isPrivatePlan, type BoardSnapshot } from '../../../protocol/acceptance-board.js'
import { id, inaccessible, visibleBoard, resolveGitRepoIdentity } from '../../../contexts/team-forge/index.js'
import { readableProjects } from './spec-reader.js'
import { type Context, authorize, load, localContext, personalPlans } from './acceptance-board-source.js'

export function registerBoardLinks(app: Express, ctx: Context) {
  const team = ctx.teamBridge.team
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
