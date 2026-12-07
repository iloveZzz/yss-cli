import type { Express, Request } from 'express'
import { z } from 'zod'
import { localIssueMatch } from '../../../local-issue-lifecycle.js'
import { identifier } from '../../../protocol.js'
import { issueSources, mergeRequestSources, saveMergeRequestSources } from '../../../repository-sources.js'
import type { ServerContext } from '../context.js'

const wikiScope = (request: Request) => ({
  kind: z.enum(['projects', 'homes']).parse(request.params.scope) === 'projects' ? 'project' as const : 'home' as const,
  id: identifier.parse(request.params.id),
})

export function registerWikiAndForgeRoutes(app: Express, ctx: ServerContext): void {
  app.get('/api/merge-requests/sources', ctx.localRead((_request, signal) => mergeRequestSources(ctx.store, signal)))
  app.put('/api/merge-requests/sources', ctx.localRead(async (request, signal) => {
    const revision = ctx.store.revision()
    const sources = await saveMergeRequestSources(ctx.store, request.body, signal)
    if (ctx.store.revision() !== revision) ctx.bus.emit('directory')
    return sources
  }))
  app.post('/api/merge-requests/page', ctx.localRead((request, signal) => ctx.forgeReads.mergePage(request.body, signal)))
  app.post('/api/merge-requests/detail', ctx.localRead((request, signal) => ctx.forgeReads.mergeDetail(request.body, signal)))

  app.get('/api/issues/sources', ctx.localRead((_request, signal) => issueSources(ctx.store, signal)))
  app.post('/api/issues/page', ctx.localRead((request, signal) => ctx.forgeReads.issuesPage(request.body, signal)))
  app.post('/api/issues/detail', ctx.localRead((request, signal) => ctx.forgeReads.issueDetail(request.body, signal)))
  app.post('/api/issues/lifecycle', ctx.localRead((request, signal) =>
    localIssueMatch(ctx.store, ctx.forgeReads, request.body, signal)))

  app.get('/api/external', (_request, response) => response.json(ctx.external.list()))
  app.get('/api/external/remotes/:id', ctx.localRead((request, signal) =>
    ctx.external.remotes(identifier.parse(request.params.id), signal)))
  app.post('/api/external', (request, response) => {
    const revision = ctx.store.revision()
    const link = ctx.external.add(request.body)
    if (revision !== ctx.store.revision()) ctx.bus.emit('directory')
    response.json(link)
  })
  app.post('/api/external/refresh', ctx.localRead(async (request, signal) => {
    const revision = ctx.store.revision()
    const job = await ctx.external.refresh(request.body, signal)
    if (revision !== ctx.store.revision()) ctx.bus.emit('directory')
    return job
  }))
  app.delete('/api/external/:id', (request, response) => {
    if (ctx.repositories.external.deleteExternalLink(request.params.id)) ctx.bus.emit('directory')
    response.json({ deleted: true })
  })

  app.get('/api/wiki/libraries', ctx.localRead((_request, signal) => ctx.wiki.libraries(signal)))
  app.get('/api/wiki/reader-layout', (_request, response) => {
    response.json(ctx.repositories.preferences.getWikiReaderLayout())
  })
  app.put('/api/wiki/reader-layout', (request, response) => {
    const { layout, changed } = ctx.repositories.preferences.saveWikiReaderLayout(request.body)
    if (changed) {
      // Emit scoped preference event so unrelated UI tweaks do not wake job event streams (FR-05).
      ctx.bus.emit('preference')
    }
    response.json(layout)
  })

  const wikiPath = '/api/:scope(homes|projects)/:id/wiki'
  app.post(wikiPath + '/catalog', ctx.localRead((request, signal) => ctx.wiki.catalog(wikiScope(request), request.body, signal)))
  app.post(wikiPath + '/open', ctx.localRead((request, signal) => ctx.wiki.open(wikiScope(request), request.body, signal)))
  app.post(wikiPath + '/original', ctx.localRead((request, signal) => ctx.wiki.original(wikiScope(request), request.body, signal)))
}
