import { isDeepStrictEqual } from 'node:util'
import { sha256 } from '../../../protocol.js'
import type { SpecEvidence } from '../../../protocol/spec-reader.js'
import type { ModelRow, WorkbenchStore } from '../../../store.js'
import { archiveReportProjects, readArchiveRecords } from './progress-archive-records.js'

export type StoredFact = { specId: string; projects: string[]; fact: SpecEvidence }
export const factKind = 'specEvidence'
function text(value: unknown) { return typeof value === 'string' && value.trim() ? value : undefined }

export function answerFact(row: ModelRow): SpecEvidence | undefined {
  if (row.kind !== 'answer' || !text(row.answer) || !text(row.id)) return
  const version = text(row.specDigest) || text((row.origin as ModelRow | undefined)?.sourceDigest)
  return {
    id: 'answer:' + row.id, stages: ['analysis'], kind: '原答复',
    observation: String(row.answer), source: '原答复 ' + row.questionId + ' · ' + row.id,
    actor: text(row.actor), at: text(row.createdAt), clauses: [], version,
    limits: [!version && '未记录正文版本', text(row.impact), text(row.excludedScope)].filter(Boolean).join(' · ') || undefined,
  }
}

// Both a read before disposal and a verified migration use the same projection. A workflow
// state, automatic verdict or suggested action never becomes an observation.
function project(store: WorkbenchStore, specId: string, projectId: string, retiring = false): StoredFact[] {
  const archive = readArchiveRecords(store, specId, retiring)
  if (retiring) {
    const spec = store.find('specs', specId)
    const stages = store.rows('stage_records').filter(row => row.specId === specId)
    // Free text may be the only surviving account. Do not delete it or publish it on a guess.
    if (text(spec?.notes) || stages.some(stage => text(stage.note)))
      throw new Error('旧备注需要先辨认原始事实')
    if (store.extensionRows('specLedgerPending', '$.specId', specId).some(row => !row.event))
      throw new Error('原决定缺少有效内容')
  }
  const facts = new Map<string, StoredFact>()
  function put(fact: SpecEvidence, projects: string[] = []) {
    const row = { specId, projects: [...new Set([projectId, ...projects])], fact }
    const prior = facts.get(fact.id)
    if (prior && !isDeepStrictEqual(prior, row)) throw new Error('原始凭据标识重复')
    facts.set(fact.id, row)
  }
  for (const row of store.questionResponses(specId)) {
    if (row.specId !== specId) throw new Error('原答复归属不匹配')
    const answer = answerFact(row)
    if (answer) put(answer)
    else if (retiring && row.kind !== 'defer') throw new Error('原始答复无法核实')
  }
  for (const report of archive.reports) {
    if (report.specId !== specId) throw new Error('原报告归属不匹配')
    const projects = [...archiveReportProjects(report, projectId), ...report.checkedInputs.map(item => item.projectId)]
    const environment = report.versions.map(v => [v.projectId, v.commit, v.workingTreeDigest].filter(Boolean).join(' · ')).join(' / ')
    const onlyMarker = /^(?:已?完成|done|未开始|进行中|已跳过)[。.!！]?$/i
    const summary = onlyMarker.test(report.summary.trim()) ? '' : report.summary.trim()
    if (retiring && !report.evidence.length && summary) throw new Error('原报告缺少可分离的事实')
    if (summary && report.evidence.length > 1) {
      put({ id: 'summary:' + report.id, stages: [report.stage], kind: '原报告摘录', source: '原报告 ' + report.id,
        version: report.specDigest || undefined, clauses: [], observation: summary, environment: environment || undefined,
        actor: report.actor ?? undefined, at: report.recordedAt, limits: '仅为报告原话，不对应任一单独验收。' }, projects)
    }
    for (const [index, proof] of report.evidence.entries()) {
      if (!proof.reference.trim() || !proof.label.trim()) throw new Error('旧凭据缺失来源')
      if (!proof.outcome && onlyMarker.test(proof.label.trim())) {
        if (retiring && summary) throw new Error('步骤与事实无法分开')
        continue
      }
      const outcome = proof.outcome === 'passed' ? '通过' : proof.outcome === 'failed' ? '失败' : ''
      put({
        id: 'report:' + report.id + ':' + index, stages: [report.stage],
        kind: proof.kind, source: '原报告 ' + report.id + ' · ' + proof.reference,
        observation: [proof.label, outcome, report.evidence.length === 1 && summary,
           ...proof.resolvesFailures.map(r => r.reportId + ' · ' + r.reason)].filter(Boolean).join(' · '),
        clauses: proof.acceptanceRefs, action: proof.replay ?? undefined, at: report.recordedAt, actor: report.actor ?? undefined,
        environment: environment || undefined, version: report.specDigest || undefined,
        limits: [!report.specDigest && '未记录正文版本', '仅引用原报告的记载，外部原件未重新核实。'].filter(Boolean).join(' · '),
      }, projects)
    }
  }
  for (const decision of archive.decisions) {
    if (decision.specId !== specId) throw new Error('原决定归属不匹配')
    if (decision.origin !== 'manual') continue
    const goal = archive.goals.find(item => item.goalVersion === decision.goalVersion)
    const signed = Object.values(decision.signedReports)
    const reports = archive.reports.filter(row => signed.includes(row.id))
    if (signed.some(id => !reports.some(item => item.id === id))) throw new Error('无法核实签收范围')
    if (decision.specDigest && goal?.specDigest && decision.specDigest !== goal.specDigest)
      throw new Error('原签收与对应的版本不一致')
    if (reports.some(row => row.goalVersion !== decision.goalVersion)) throw new Error('签收范围无法核实')
    const version = decision.specDigest || goal?.specDigest || undefined
    put({
      id: 'opinion:' + decision.id, stages: [decision.stage],
      kind: decision.stage === 'verification' ? '原签收意见' : '原决定',
      observation: (decision.decision === 'confirm' ? '确认 · ' : '退回 · ') + decision.scope,
      source: decision.source + ' · ' + decision.id, version, actor: decision.actor ?? undefined,
      at: decision.recordedAt, clauses: decision.acceptanceRefs,
      limits: [!version && '未记录正文版本', signed.length && '对应原报告 ' + signed.join('、')].filter(Boolean).join(' · ') || undefined,
    }, reports.flatMap(r => [...archiveReportProjects(r, projectId), ...r.checkedInputs.map(item => item.projectId)]))
  }
  return [...facts.values()]
}

function key(row: StoredFact) { return sha256(JSON.stringify([row.specId, row.fact.id])) }
function savedFact(store: WorkbenchStore, row: StoredFact) {
  const ownership = row.projects.map(pid => {
    const project = store.find('projects', pid)
    if (!project?.active) throw new Error('原工程已不可用')
    return [pid, project.rootPath]
  })
  const body = JSON.parse(JSON.stringify(row)) as StoredFact
  return { ...body, digest: sha256(JSON.stringify([body, ownership])) }
}

export function legacyFacts(store: WorkbenchStore, specId: string, projectId: string) {
  const result = new Map<string, StoredFact>()
  for (const entry of store.extensionRowsRaw(factKind, '$.specId', specId)) {
    try {
      const saved = JSON.parse(entry.rawPayload)
      const row: StoredFact = { specId, projects: saved.projects, fact: saved.fact }
      if (row.projects[0] === projectId && key(row) === entry.id && isDeepStrictEqual(saved, savedFact(store, row)))
        result.set(entry.id, row)
    } catch { /* Never disclose damaged or re-bound copies. */ }
  }
  for (const row of project(store, specId, projectId)) result.set(key(row), row)
  return [...result.values()]
}

// Opt-in by the local data owner. Transaction boundaries are per Spec. Broken, changed or
// unidentified receipts stay in place; readers cannot see a half-written projection.
export function retireLocalRecords(store: WorkbenchStore, canDispose: (projectId: string) => boolean) {
  for (const spec of store.rows('specs')) {
    const specId = String(spec.id), projectId = String(spec.projectId)
    if (!store.find('projects', projectId)?.active || !spec.active) continue
    try {
      store.mutateExtension(() => {
        if (!canDispose(projectId)) return { changed: false, result: {} }
        const expected = project(store, specId, projectId, true)
        const permits = () => canDispose(projectId) && expected.every(row => row.projects.every(canDispose))
        if (!permits()) throw new Error('无处置权')
        for (const row of expected) {
          const canonical = savedFact(store, row)
          const prior = store.extensionById(factKind, key(row))
          if (prior && !isDeepStrictEqual(prior, canonical)) throw new Error('迁移内容或权限不一致')
          if (!prior) store.writeExtension(factKind, key(row), canonical)
          if (!isDeepStrictEqual(store.extensionById(factKind, key(row)), canonical))
            throw new Error('迁出记录未能回读')
        }
        if (!permits()) throw new Error('原处置权限已变化')
        const changed = store.retireSpecWorkflow(specId)
        if (!permits() || expected.some(row =>
          !isDeepStrictEqual(store.extensionById(factKind, key(row)), savedFact(store, row))))
          throw new Error('清理前后凭据不一致')
        return { changed: changed || expected.length > 0, result: {} }
      })
    } catch {
      console.warn('部分旧规格记录无法安全分离，原件已保护。')
    }
  }
}
