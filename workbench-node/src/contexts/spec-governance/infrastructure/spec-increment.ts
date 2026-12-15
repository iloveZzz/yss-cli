import { z } from 'zod'
import { digest, sha256, WorkbenchError } from '../../../protocol.js'
import { parseSpecClauses } from '../domain/spec-clauses-parser.js'
import { materialDigest } from './local-artifacts.js'
import { discussion } from './spec-discussion.js'
import { specEdit } from './spec-edit.js'
import { getRoot, type Workbench } from './workbench.js'

const selection = z.object({
  owner: digest, revision: z.int().nonnegative(), start: z.int().nonnegative(), end: z.int().positive(),
  fr: z.string().max(64).optional(), ac: z.string().max(64).optional(),
  authorization: digest.optional(),
}).strict()

function stop(message: string): never {
  throw new WorkbenchError('CONCURRENT_CHANGE', message, 409)
}

// A narrow additive edit. Changes to other files, scope, removals and unstructured
// clauses use the normal authoring and material comparison path.
export function specIncrement(workbench: Workbench, id: string, identity: string, body: unknown) {
  const input = selection.parse(body)
  const current = discussion(workbench, id, identity)
  if (current.owner !== input.owner || current.revision !== input.revision)
    stop('草稿已变化，请重读并选择当前内容。')
  const snippet = current.text.slice(input.start, input.end).trim()
  if (input.end > current.text.length || !snippet || snippet.length > 500 ||
      /[\p{Cc}\p{Cf}\p{Cs}<>|\[\]\\`*_~#]/u.test(snippet))
    stop('只可选择一条可验收的纯文本补充，最多 500 字。多条规则或格式化内容请先整理正文。')
  const spec = workbench.spec(id)
  const root = getRoot(workbench.project(String(spec.projectId)))
  const view = workbench.specView(spec, workbench.store.rows('confirmations'))
  const adopted = view.content.confirmedVersion
  if (!adopted || current.base !== adopted.artifactDigest || view.content.status !== 'confirmed' ||
      view.content.ledger.pendingFlushCount || view.content.ledger.anomalies.length || view.content.ledger.renameAmbiguous)
    stop('采用范围已变化或有材料待核对，请先查看当前正文和差异。')
  const path = String(spec.sourcePath)
  const capture = workbench.captureVersion(spec, root)
  const primary = capture.files.find(file => file.path === path)
  if (!primary || primary.bytes.length > 2 * 1024 * 1024)
    stop('正文超过直接编辑范围。请在工程中按原编号更新正文和验收，再核对材料差异。')
  const before = primary.bytes.toString('utf8')
  const { frs, acs, warnings } = parseSpecClauses(before)
  const options = {
    rules: frs.map(f => ({ value: f.id, label: f.id + ' ' + f.title })),
    checks: acs.map(a => ({ value: a.id, label: a.title === a.id ? a.id : a.id + ' ' + a.title, rules: a.frRefs })),
  }
  if (!frs.length || !acs.length) stop('当前正文缺少可定位的规则或验收，请先按原规格格式整理材料。')
  if (!input.fr && !input.ac && !input.authorization) return { ...options, snippet }
  const fr = frs.find(f => f.id === input.fr)
  const ac = acs.find(a => a.id === input.ac)
  if (!fr || !ac || frs.filter(f => f.id === fr.id).length !== 1 ||
      (ac.frRefs.length && !ac.frRefs.includes(fr.id)) ||
      warnings.some(w => w.kind === 'duplicateAc' && w.clauseId === ac.id))
    stop('规则与验收关联不明确，请核对原编号。')
  const eol = before.includes('\r\n') ? '\r\n' : '\n'
  const lines = before.split(eol)
  const changes: { id: string, before: string, after: string }[] = []
  for (const clause of fr.line === ac.line ? [ac] : [fr, ac]) {
    const line = lines[clause.line - 1]
    if (!line || !line.includes(clause.id) || line.includes('<!--')) stop('无法安全定位原条款，请在正文中核对。')
    let after: string
    let context = ''
    if (clause.sourceKind === 'heading') {
      const tail = lines.slice(clause.line)
      const next = tail.findIndex(value => /^#{1,6}\s/.test(value))
      const section = tail.slice(0, next < 0 ? undefined : next).join(eol)
      if (section.includes(snippet)) stop('该条款已包含选中的内容，请核对采用记录。')
      context = section.slice(0, 350) + (section.length > 350 ? '…' : '')
      after = line + eol + eol + '补充要求：' + snippet
    } else if (clause.sourceKind === 'table' || clause.sourceKind === 'combinedTable') {
      if (!/^\|.+\|\s*$/.test(line) || !line.split('|').at(-2)?.trim()) stop('此表格不能直接补写，请核对原列。')
      let header = clause.line - 1
      while (header > 0 && lines[header - 1]?.startsWith('|')) header--
      const columns = lines[header]?.split('|') ?? []
      const last = columns.at(-2)?.trim() ?? ''
      if (columns.length !== line.split('|').length || !/预期|行为|要求|规则|验收|判定|通过条件|结果|说明/.test(last) ||
          /实测|执行结果|回写/.test(last)) stop('无法确认表格的补充位置，请按原列整理正文和验收。')
      after = line.replace(/\s*\|\s*$/, () => ' 补充要求：' + snippet + ' |')
    } else {
      after = line + ' 补充要求：' + snippet
    }
    if (line.includes(snippet) || lines[clause.line + 1] === '补充要求：' + snippet)
      stop('条款已有该内容，请核对采用记录，避免重复写入。')
    changes.push({ id: clause.id, before: line + context, after: after + context })
    lines[clause.line - 1] = after
  }
  const text = lines.join(eol)
  const edit = { specId: id, path, text }
  const preview = specEdit(workbench, { ...edit, action: 'preview' })
  if (!('authorization' in preview) || preview.before !== before || preview.specDigest !== current.base)
    stop('来源文件已变化，请重新核对。')
  const authorization = sha256(JSON.stringify([preview.authorization, input.owner, input.revision,
    input.start, input.end, fr.id, ac.id, capture.digest, adopted.id]))
  if (!input.authorization) return { changes, authorization, scope: capture.scope,
    preserved: capture.files.filter(file => file.path !== path).map(file => file.path) }
  if (authorization !== input.authorization) stop('材料、选段或授权已变化，请重新查看差异。')
  const result = specEdit(workbench, { ...edit, action: 'execute', authorization: preview.authorization,
    requestId: sha256('edit:' + authorization).slice(0, 32) })
  if (!('status' in result) || result.status !== 'completed') stop('文件事务待核对，草稿已保留。请查原写入回执。')
  const artifactDigest = materialDigest(capture.scope, capture.inputs.map(f =>
    f.path === path ? { path, sha256: sha256(Buffer.from(text)) } : f))
  try {
    workbench.command({ requestId: sha256('adopt:' + authorization).slice(0, 32), expectedRevision: workbench.store.revision(),
      action: { kind: 'confirmContent', specId: id, scope: capture.scope, artifactDigest } })
  } catch {
    stop('正文已写入，尚未核实采用。草稿已保留，请核对材料差异和采用记录。')
  }
  const saved = workbench.specView(spec, workbench.store.rows('confirmations')).content
  if (saved.confirmedVersion?.artifactDigest !== artifactDigest || saved.ledger.pendingFlushCount)
    stop('正文已写入，采用记录或账本待核实。请核对原回执或重试账本，草稿已保留。')
  const rest = current.text.slice(0, input.start) + current.text.slice(input.end)
  // Remaining independent discussion keeps its original basis until explicitly reviewed.
  return { artifactDigest, draft: discussion(workbench, id, identity, { ...current, text: rest.trim() ? rest : null }) }
}
