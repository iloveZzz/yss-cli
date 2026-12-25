import { ForgeReadError, malformed, nextPage, problem, record, records, type Forge } from './forge.js'

type Data = Record<string, unknown>
type Reason = 'assigned' | 'review' | 'changes'
type Decision = { reasons: Reason[]; uncertain?: boolean }

function userId(value: unknown) {
  const id = record(value).id
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0) throw malformed()
  return id
}

export function assignedIssue(row: Data, viewer: number): Decision {
  const people = Array.isArray(row.assignees) ? row.assignees : row.assignee ? [row.assignee] : null
  if (!people) return { reasons: [], uncertain: row.assignee !== null }
  return { reasons: people.some(person => userId(person) === viewer) ? ['assigned'] : [] }
}

async function history(client: Forge, path: string) {
  const rows: Data[] = []
  for (let page = 1; page <= 5; page++) {
    const result = await client.get(path, { page, per_page: 50 })
    rows.push(...records(result.data))
    if (nextPage(result.headers, page) === null) return rows
  }
  throw problem('limit', '评审历史超出读取范围。')
}

function timestamp(value: unknown) {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) throw malformed()
  return Date.parse(value)
}

// An outstanding decision belongs to a reviewer, not to the head commit.
// Re-requesting A cannot clear a change requested by B.
async function needsChanges(client: Forge, base: string, number: number) {
  const decisions = new Map<number, number>()
  for (const row of await history(client, base + '/pulls/' + number + '/reviews')) {
    if (row.state === 'COMMENTED' || row.state === 'PENDING' || row.state === 'DISMISSED') continue
    const reviewer = userId(row.user)
    if (row.state === 'APPROVED') decisions.delete(reviewer)
    else if (row.state === 'CHANGES_REQUESTED') decisions.set(reviewer, timestamp(row.submitted_at))
    else throw malformed()
  }
  if (!decisions.size) return false
  for (const event of await history(client, base + '/issues/' + number + '/timeline')) {
    if (event.event !== 'review_requested' || !event.requested_reviewer) continue
    const reviewer = userId(event.requested_reviewer)
    const at = decisions.get(reviewer)
    if (at !== undefined && timestamp(event.created_at) > at) decisions.delete(reviewer)
  }
  return decisions.size > 0
}

export async function personalReview(client: Forge, github: boolean, base: string, number: number,
  row: Data, viewer: number): Promise<Decision> {
  const reasons: Reason[] = []
  try {
    const mine = userId(github ? row.user : row.author) === viewer
    if (github) {
      if (mine) {
        if (await needsChanges(client, base, number)) reasons.push('changes')
      } else if (records(row.requested_reviewers).some(person => userId(person) === viewer)) reasons.push('review')
      return { reasons }
    }
    if (!mine && Array.isArray(row.reviewers) && !row.reviewers.some(person => userId(person) === viewer))
      return { reasons }
    // GitLab exposes the current per-reviewer state separately from its approval quorum.
    const result = await client.get(base + '/merge_requests/' + number + '/reviewers', { per_page: 100 })
    let uncertain = nextPage(result.headers, 1) !== null
    let found = false
    for (const review of records(result.data)) {
      const me = userId(review.user) === viewer
      if (me) found = true
      if (!me && !mine) continue
      if (mine && review.state === 'requested_changes') {
        if (!reasons.includes('changes')) reasons.push('changes')
      } else if (me && ['unreviewed', 'review_started'].includes(String(review.state))) reasons.push('review')
      else if (!['unreviewed', 'review_started', 'reviewed', 'approved', 'requested_changes', 'unapproved'].includes(String(review.state)))
        uncertain = true
    }
    if (!mine && !found && Array.isArray(row.reviewers)) uncertain = true
    return { reasons, uncertain }
  } catch (error) {
    // A missing optional endpoint (e.g. reviewers) is inconclusive. The caller
    // still revalidates the repository and account before exposing any rows.
    if (!(error instanceof ForgeReadError) || (error.status !== 404 && error.problem.code === 'permission') ||
        ['authentication', 'identityChanged', 'invalidSource', 'missingTool'].includes(error.problem.code))
      throw error
    return { reasons, uncertain: true }
  }
}
