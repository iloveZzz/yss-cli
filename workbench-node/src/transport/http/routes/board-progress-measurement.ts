import type { Request } from 'express'
import { saveMeasurement } from '../../../contexts/spec-governance/index.js'
import { conflict, inaccessible } from '../../../contexts/team-forge/index.js'
import type { ManualMeasurement } from '../../../protocol/board-progress.js'
import { interactiveWorkspaceAccess } from '../project-access.js'
import { authorize, load, now } from './acceptance-board-source.js'
import { readableProjects } from './spec-reader.js'
import { previewFacts, type Services, type Session } from './board-progress-model.js'
import { reviewSpace, reviewState } from './board-progress-review.js'

type Key = Pick<Session, 'identity' | 'spec' | 'version'>

// Resolve the destination from an existing, visible failed measurement.
// Never accept a caller-selected path, a detached AC or an uploaded digest.
export async function recordMeasurement(ctx: Services, req: Request, key: Key, allowed: Set<string>,
  source: string, input: ManualMeasurement) {
  const access = interactiveWorkspaceAccess(ctx, req)
  if (!access) inaccessible()
  const { identity } = key
  const inspect = async (projects: Set<string>) => {
    const space = await reviewSpace(ctx, key, source, projects, previewFacts(ctx,source))
    const read = () => {
      if (identity !== authorize(ctx, req)) inaccessible()
      return reviewState(ctx, key, projects, load(ctx, identity), space, true)
    }
    const plan = read().captures.get(input.clause)
    if (!plan || plan.token !== input.token || !projects.has(plan.project))
      conflict('任务、实测或受测版本已变化。请重新检查后按当前版本复验。')
    return {plan, read}
  }
  const original = await inspect(allowed)
  await access(original.plan.project, 'write')
  const { plan, read } = await inspect(await readableProjects(ctx, req))
  if (plan.project !== original.plan.project || plan.root !== original.plan.root) inaccessible()
  saveMeasurement(plan, input, now(), record => {
    const state = read()
    if (input.result === 'failed') return state.rechecks.get(input.clause)?.checks.some(c =>
      c.clause === input.clause && c.record === record && !!c.failure) === true
    const preview = state.previews.get(input.clause)
    const current = state.rows.get(input.clause)
    return preview?.state === 'current' && preview.source?.record === record ||
      current?.row.record === record && !current.row.issue && !current.row.reviewedAt
  })
  return [input.clause]
}
