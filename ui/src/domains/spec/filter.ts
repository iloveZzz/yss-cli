import type { LocationQuery, LocationQueryRaw } from 'vue-router'
import { defaultWorkQuery, type WorkQuery, type SavedView } from '@/services/workbench-model'

// Decode bookmarks and saved views from an allowlist. Prior workflow filters
// must not affect the results or be written back with a new view.
export function encodeWorkQuery(query: WorkQuery, viewId?: string): LocationQueryRaw {
  return {
    q: query.q || undefined,
    project: query.projectIds.length ? query.projectIds : undefined,
    spec: query.specIds.length ? query.specIds : undefined,
    activity: query.activity,
    sourceProblems: query.sourceProblemsOnly ? 'true' : undefined,
    sort: query.sort,
    viewId
  }
}

export function decodeWorkQuery(raw: LocationQuery): { query: WorkQuery; viewId?: string } {
  function values(key: string) {
    const value = raw[key]
    return (Array.isArray(value) ? value : [value]).filter(
      (entry): entry is string => typeof entry === 'string' && !!entry
    )
  }
  const activity = values('activity')[0]
  return {
    query: {
      ...defaultWorkQuery(),
      q: values('q')[0] ?? '',
      projectIds: values('project'),
      specIds: values('spec'),
      activity: activity === 'all' || activity === 'inactive' ? activity : 'active',
      sourceProblemsOnly: values('sourceProblems')[0] === 'true',
      sort: values('sort')[0] === 'titleAsc' ? 'titleAsc' : 'updatedDesc'
    },
    viewId: values('viewId')[0]
  }
}

export function savedSpecQuery({ query }: SavedView): WorkQuery {
  const { q, projectIds, specIds, activity, sourceProblemsOnly, sort } = query
  return decodeWorkQuery({
    q, project: projectIds, spec: specIds, activity,
    sourceProblems: sourceProblemsOnly ? 'true' : null, sort
  }).query
}
