import type { DatabaseSync } from 'node:sqlite'
import { WorkbenchError } from '../../protocol.js'

type ModelRow = Record<string, unknown>

function row(value: unknown): ModelRow {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as ModelRow : {}
}

function pruneViews(db: DatabaseSync, views: ModelRow[], projectId: string, specIds: Set<string>) {
  for (const view of views) {
    const query = row(view.query)
    let changed = false, remove = false
    for (const key of ['projectIds', 'specIds']) {
      const ids = query[key]
      if (!Array.isArray(ids)) continue
      const kept = ids.filter(id => key === 'projectIds' ? id !== projectId : !specIds.has(id))
      if (kept.length === ids.length) continue
      changed = true
      // An empty selection means "all". Never widen a saved view on deletion.
      if (!kept.length) remove = true
      query[key] = kept
    }
    if (remove) db.prepare('DELETE FROM saved_views WHERE id=?').run(String(view.id))
    else if (changed) db.prepare('UPDATE saved_views SET payload=? WHERE id=?').run(JSON.stringify(view), String(view.id))
  }
}

// The store owns the transaction and publishes the project and Spec deletions after commit.
export function deleteProjectCore(db: DatabaseSync, views: ModelRow[], projectId: string, specIds: Set<string>) {
  const requests = new Set<string>()
  // Retire old request IDs without retaining deleted content or allowing a stale replay to recreate it.
  for (const receipt of db.prepare(`SELECT id FROM node_receipts WHERE json_extract(result,'$.deletionPending') IS NULL AND
    (json_extract(result,'$.projectId')=? OR json_extract(result,'$.specId') IN (SELECT id FROM specs WHERE project_id=?))`)
    .all(projectId, projectId)) {
    db.prepare('DELETE FROM node_receipts WHERE id=?').run(receipt.id)
    requests.add(String(receipt.id))
  }
  pruneViews(db, views, projectId, specIds)
  db.prepare(`DELETE FROM history WHERE json_extract(payload,'$.projectId')=? OR
    json_extract(payload,'$.specId') IN (SELECT id FROM specs WHERE project_id=?)`).run(projectId, projectId)
  if (db.prepare('DELETE FROM projects WHERE id=?').run(projectId).changes !== 1)
    throw new WorkbenchError('CONCURRENT_CHANGE', '工程登记已变化，请刷新。', 409)
  return requests
}


// The caller holds the writer lock and verifies that all retained observations round trip.
export function retireWorkflowRows(db: DatabaseSync, specId: string) {
  let changes = 0
  const retire = ['currentLifecycleGoal', 'lifecycleGoal', 'lifecycleGoalRound', 'lifecycleGoalCancellation',
    'lifecycleGoalReopen', 'lifecycleAcceptedCandidate', 'lifecycleDecisionBasis', 'lifecycleReportDetails',
    'progressEvidence', 'progressDecision', 'automaticProgressDecision', 'progressOverride', 'historicalProgressReport',
    'personalSpecProgressAnalysis', 'issueLifecycleBinding', 'lifecycleSyncBinding', 'externalLink',
    'issueLifecycleAdopted', 'lifecycleSyncProjection', 'personalSpecPortfolioAnalysis']
  const scope = "COALESCE(json_extract(payload,'$.specId'),json_extract(payload,'$.goal.specId'),json_extract(payload,'$.report.specId'),json_extract(payload,'$.confirmation.specId'),json_extract(payload,'$.value.specId'))"
  const remove = db.prepare('DELETE FROM workbench_records WHERE kind=? AND ' + scope + '=?')
  for (const kind of retire) changes += Number(remove.run(kind, specId).changes)
  for (const kind of ['currentLifecycleGoal', 'personalSpecProgressAnalysis', 'lifecycleSyncBinding'])
    changes += Number(db.prepare('DELETE FROM workbench_records WHERE kind=? AND id=?').run(kind, specId).changes)
  for (const table of ['stage_records', 'question_responses', 'tasks'])
    changes += Number(db.prepare('DELETE FROM ' + table + ' WHERE spec_id=?').run(specId).changes)
  changes += Number(db.prepare("DELETE FROM history WHERE json_extract(payload,'$.specId')=?").run(specId).changes)
  // A saved search can still narrow by text or by explicit project/spec identity.
  // Do not modify a view for a different record or turn an arbitrary query into an unrestricted one.
  const clean = db.prepare('UPDATE saved_views SET payload=? WHERE id=?')
  for (const saved of db.prepare("SELECT id, payload FROM saved_views WHERE json_extract(payload,'$.query.entity')='spec'").all()) {
    const view = JSON.parse(String(saved.payload))
    const query = view.query
    if (Array.isArray(query.specIds) && query.specIds.length && !query.specIds.includes(specId)) continue
    let changed = false
    for (const field of ['progressBasis', 'stages', 'statuses', 'includeClosed', 'pendingOnly', 'lifecycleStage']) {
      if (field in query) { delete query[field]; changed = true }
    }
    if (changed) changes += Number(clean.run(JSON.stringify(view), String(saved.id)).changes)
  }
  return changes
}
