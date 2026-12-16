import { z } from 'zod'
import { digest, identifier, sha256, WorkbenchError } from '../../../protocol.js'
import { getRoot, projectFile, readLocal } from '../../../kernel/app-paths.js'
import type { ModelRow } from '../../../store.js'
import {
  canonicalLedgerJson,
  ledgerScopeEvent,
  safeRelativePath,
  MAX_LEDGER_EVENT_BYTES,
  MAX_PROTOTYPE_INPUTS,
} from '../domain/spec-ledger-types.js'
import { expandClauseReferences, type TableRows } from '../domain/spec-clauses-parser.js'
import { settleLedger, stageLedger } from './ledger-recovery.js'
import { resolveGitHistoricalText, resolveLedgerActor } from './spec-ledger.js'
import { discussion } from './spec-discussion.js'
import { scopedCheckout, specEdit } from './spec-edit.js'
import {
  acceptedClauses,
  normalizedBusinessText,
  fragments,
  scopeHead,
  scopeVersion,
  type Fragment,
  type ScopePart,
  type Material,
} from '../application/spec-scope.js'
import { specMetadata, type Workbench } from './workbench.js'
import { prototypeMaterial, prototypeSource } from './spec-change-prototype.js'

const fileEdit = z
  .object({
    path: safeRelativePath,
    before: z.string().min(1),
    after: z.string(),
    reason: z.string().trim().min(1).max(500).optional(),
  })
  .strict()
  .refine((x) => x.before !== x.after && (!!x.after.trim() || !!x.reason))
const groupInput = z
  .object({
    id: identifier,
    clauses: z.array(identifier).max(500),
    answers: z
      .array(z.object({ questionId: identifier, responseId: identifier }).strict())
      .max(100)
      .default([]),
    edits: z.array(fileEdit).max(200).default([]),
    exclude: z
      .array(z.object({ id: identifier, reason: z.string().trim().min(1).max(500) }).strict())
      .max(500)
      .default([]),
    materials: z
      .array(z.object({ path: safeRelativePath, inputs: z.array(safeRelativePath).max(MAX_PROTOTYPE_INPUTS).default([]) }).strict())
      .max(50)
      .optional(),
  })
  .strict()
  .refine((g) => g.clauses.length + g.exclude.length > 0)
const change = z
  .object({
    decisionId: identifier,
    operationId: identifier,
    baseDigest: digest.nullable(),
    sourceDigest: digest,
    checkoutDigest: digest.optional(),
    authorization: digest.optional(),
    groups: z.array(groupInput).min(1).max(40),
  })
  .strict()
type Group = z.infer<typeof groupInput>
type Change = z.infer<typeof change>
type Effect = {
  id: string
  state: 'pending' | 'ready' | 'adopted' | 'ledgerPending' | 'blocked'
  reason?: string
  version?: string
  files: { path: string; beforeDigest: string; afterDigest: string; written: boolean }[]
  impact?: { changed: string[]; reverify: string[]; retained: string[]; review: string[]; excluded: string[] }
  startedAt?: string
  waitingSince?: string
  waits?: Array<{ since: string; until: string; reason: string }>
  completedAt?: string
}
type Receipt = {
  id: string
  owner: string
  specId: string
  operationId: string
  decisionId: string
  requestHash: string
  initial: string[]
  createdAt: string
  updatedAt: string
  groups: Effect[]
  team: 'notSubmitted'
  input: Change
}
const recordKind = 'specChangeReceipt'
const keyOf = (value: unknown) => sha256(canonicalLedgerJson(value))
const limit = 2 * 1024 * 1024
function stop(message: string): never {
  throw new WorkbenchError('CONCURRENT_CHANGE', message, 409)
}
function part(row: Fragment, source: string, materials: string[]): ScopePart {
  return {
    id: row.id,
    kind: row.kind,
    line: row.line,
    hash: sha256(row.text),
    condition: sha256(normalizedBusinessText(row.text)),
    bytes: Buffer.byteLength(row.text),
    source,
    refs: [...new Set(row.refs)].sort(),
    materials: [...materials].sort(),
  }
}
function baseline(w: Workbench, spec: ModelRow, root: string) {
  const head = scopeHead(w, spec)
  const ctx = w.specLedgerContext(spec, root)
  if (ctx.anomalies.length || ctx.renameChain.ambiguous) stop('原有账本或改名记录存在冲突，请核实来源。')
  if (head)
    return { digest: head.version, parts: head.parts, materials: head.materials, original: new Map<string, string>() }
  const full = ctx.confirmations.at(-1)
  const original = new Map<string, string>()
  if (!full) return { digest: null, parts: [] as ScopePart[], materials: [] as Material[], original }
  const snapshot = w.store.extensionById('confirmationSnapshot', String(full.id))
  const files = z
    .array(z.object({ path: safeRelativePath, kind: z.string(), sha256: digest, size: z.int().nonnegative() }))
    .parse(full.ledgerFiles ?? snapshot?.files ?? [])
  const primary = files.find((f) => f.kind === 'spec')
  if (!primary) stop('找不到原采用版主文的摘要，不能用当前文件代替。')
  const source = w.source(String(spec.id))
  const old =
    source.digest === primary.sha256
      ? source.text
      : (w.capturedPrimary(String(spec.id), String(full.artifactDigest), primary.sha256) ??
        resolveGitHistoricalText(root, primary.path, primary.sha256)?.toString('utf8'))
  if (!old || sha256(old) !== primary.sha256) stop('缺少可核实的原采用版主文，请恢复原件。')
  const materials: Material[] = files
    .filter((f) => f.kind !== 'spec')
    .map(({ kind: _, ...m }) => {
      const item = { ...m, inputs: [] }
      return { ...item, key: keyOf(item) }
    })
  const parsed = fragments(old)
  if (!parsed.parts.size || parsed.parsed.warnings.some((x) => x.kind === 'duplicateAc'))
    stop('原采用版缺少唯一的条款定义，请先核对原验收范围。')
  const parts = Array.from(parsed.parts.values(), (r) => {
    original.set(r.id, r.text)
    // A whole-document confirmation has no individual resource assignments.
    // Preserve that distinction when a later group resumes after a restart.
    return {
      ...part(
        r,
        primary.sha256,
        materials.map((m) => m.key),
      ),
      inherited: true as const,
    }
  })
  return { digest: String(full.artifactDigest), parts, materials, original }
}

function summary(r: Receipt) {
  return {
    operationId: r.operationId,
    decisionId: r.decisionId,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    groups: r.groups,
    team: r.team,
    completed: r.groups.every((g) => g.state === 'adopted'),
  }
}
export function readChange(w: Workbench, id: string, identity: string, op?: string) {
  const { owner } = discussion(w, id, identity)
  if (op) {
    const receipt = w.store.extensionById(recordKind, keyOf([owner, op])) as Receipt | undefined
    if (!receipt || receipt.owner !== owner) throw new WorkbenchError('NOT_FOUND', '未找到此操作的本人回执。', 404)
    return summary(receipt)
  }
  const source = w.source(id)
  const spec = w.spec(id)
  const root = getRoot(w.project(String(spec.projectId)))
  const first = scopeHead(w, spec)?.version ?? w.specLedgerContext(spec, root).confirmations.at(-1)?.artifactDigest ?? null
  const tables: TableRows = new Map()
  const rows = fragments(source.text, tables)
  // Preserve the full source. Share headers by line instead of copying them for every row.
  const tableHeaders: Record<number, string[]> = {}
  const clauses = Array.from(rows.parts.values(), (r) => {
    const table = tables.get(r.line)
    if (table) tableHeaders[table.line] = table.headers
    const label = table ? table.cells.join(' · ') : r.text.replace(/^#{1,6}\s+/, '')
    return {
      id: r.id, kind: r.kind, line: r.line, refs: r.refs,
      title: label.replace(/\s+/g, ' ').trim().slice(0, 180),
      markdown: r.text, headerLine: table?.line,
    }
  })
  const latest = (w.store.extensionRows(recordKind) as Receipt[])
    .filter((r) => r.owner === owner)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0]
  const accepted = acceptedClauses(w, spec)
  let checkoutDigest: string | undefined
  try {
    checkoutDigest = scopedCheckout(w, id, String(first ?? source.digest)).checkoutDigest
  } catch {
    /* external editors still work */
  }
  return {
    sourcePath: source.sourcePath,
    sourceDigest: source.digest,
    baseDigest: first,
    checkoutDigest,
    owner,
    accepted,
    latest: latest && summary(latest),
    warnings: rows.parsed.warnings,
    clauses,
    tableHeaders,
  }
}

function impactOf(old: ScopePart[], next: ScopePart[], selected: Set<string>, exclusions: string[]) {
  const byId = new Map(old.map((p) => [p.id, p]))
  const changed = next
    .filter((p) => {
      const prior = byId.get(p.id)
      return (
        !prior ||
        (p.condition ?? p.hash) !== (prior.condition ?? prior.hash) ||
        keyOf(p.refs) !== keyOf(prior.refs) ||
        keyOf(p.materials) !== keyOf(prior.materials)
      )
    })
    .map((p) => p.id)
  const touched = new Set([...changed, ...exclusions])
  for (const id of touched) for (const p of next) if (p.refs.includes(id)) touched.add(p.id)
  const retained: string[] = [],
    review: string[] = [],
    reverify: string[] = []
  for (const p of next) {
    if (touched.has(p.id)) {
      if (p.kind === 'ac') reverify.push(p.id)
    } else if (p.kind === 'ac' && !p.refs.length && changed.length && !selected.has(p.id)) review.push(p.id)
    else retained.push(p.id)
  }
  return { changed, reverify, retained, review, excluded: exclusions }
}

function reflectAnswers(view: ReturnType<Workbench['specView']>, main: string, group: Group) {
  if (!group.answers.length) return main
  const block = /<!--\s*yss-spec\s+([\s\S]*?)-->/.exec(main)
  if (!block) stop('无法定位原问题，请核实元数据。')
  const raw = JSON.parse(block[1])
  const metadata = specMetadata(main)
  if (!metadata?.questions || !Array.isArray(raw.questions)) stop('找不到问题原件。')
  const selected = new Set(group.clauses)
  const { parsed } = fragments(main)
  for (const { questionId, responseId } of group.answers) {
    const row = view.content.questions.find((q) => q.question.id === questionId)
    const response = row?.response
    if (
      !row ||
      !response ||
      response.id !== responseId ||
      response.kind !== 'answer' ||
      !String(response.answer ?? '').trim() ||
      !['pendingWriteback', 'resolved'].includes(row.state)
    )
      stop(questionId + ' 答复无效或已有新决定，请核实原答复。')
    const target = raw.questions.find((q: { id: string }) => q.id === questionId)
    if (!target) stop('找不到原问题 ' + questionId)
    const refs = expandClauseReferences(
      row.question.affectedScope,
      parsed.frs.map((f) => f.id),
      parsed.acs.map((a) => a.id),
    )
    const ids = [...refs.frIds, ...refs.acIds]
    if (!ids.length || refs.invalidRanges.length || refs.undefinedFrRefs.length || ids.some((id) => !selected.has(id)))
      stop(questionId + ' 的受影响范围尚未完整纳入本组。')
    Object.assign(target, { appliedDecisionId: responseId, resolution: response.answer, status: 'resolved' })
  }
  const serialized = JSON.stringify(raw, null, 2).replaceAll('-->', '--\\u003e')
  return (
    main.slice(0, block.index) + block[0].replace(block[1], () => serialized) + main.slice(block.index + block[0].length)
  )
}

function checkQuestions(
  w: Workbench,
  spec: ModelRow,
  text: string,
  selected: Set<string>,
  parsed: ReturnType<typeof fragments>['parsed'],
) {
  const questions = w.specView(spec, w.store.rows('confirmations')).content.questions
  const metadata = specMetadata(text)
  const touched = new Set(selected)
  for (const row of parsed.acs) if (touched.has(row.id)) for (const ref of row.frRefs) touched.add(ref)
  for (const q of questions) {
    const updated = metadata?.questions?.find((item) => item.id === q.question.id)
    if (
      q.state === 'resolved' ||
      (q.state === 'pendingWriteback' &&
        q.response?.kind === 'answer' &&
        updated?.status === 'resolved' &&
        updated.appliedDecisionId === q.response.id &&
        updated.resolution === q.response.answer)
    )
      continue
    const refs = expandClauseReferences(
      q.question.affectedScope,
      parsed.frs.map((f) => f.id),
      parsed.acs.map((a) => a.id),
    )
    const keys = [...refs.frIds, ...refs.acIds]
    if (
      !keys.length ||
      refs.invalidRanges.length ||
      refs.undefinedFrRefs.length ||
      keys.some((k) => touched.has(k)) ||
      parsed.acs.some((a) => keys.includes(a.id) && a.frRefs.some((f) => touched.has(f)))
    )
      stop(q.question.id + ' 涉及本次范围或影响尚不明确，请核对原答复与实际回写。')
  }
  if (metadata?.questions?.some((q) => !questions.some((x) => x.question.id === q.id)))
    stop('有新增问题，请先核对影响范围。')
}

async function applyGroup(
  w: Workbench,
  spec: ModelRow,
  root: string,
  cmd: Change,
  group: Group,
  effect: Effect,
  receipt: Receipt,
  preview: boolean,
  save: () => void,
  prior: ReturnType<typeof baseline>,
  virtual: Map<string, string>,
  verify?: () => Promise<void>,
) {
  const id = String(spec.id),
    path = String(spec.sourcePath)
  const selected = new Set(group.clauses)
  const exclude = group.exclude.map((x) => x.id)
  const touched = [...selected, ...exclude]
  const source = w.source(id)
  const filesBefore = materialWitness(w, spec, root, cmd)
  const view = w.specView(spec, w.store.rows('confirmations'))
  if (view.content.metadataError || view.content.ledger.pendingFlushCount)
    stop('元数据无法解析或上次账本待落盘，请核对后显式重试。')
  if (view.resources.some((r) => r.record.usage !== 'reference' && r.record.targetType !== 'local'))
    stop('需要核对的外部资源缺少本地快照。')
  const resources = view.resources.map((x) => x.record).filter((x) => x.targetType === 'local' && x.usage !== 'reference')
  const candidates = resources.filter((x) => x.kind === 'prototype')
  const fileText = (p: string) =>
    virtual.get(p) ??
    new TextDecoder('utf8', { fatal: true, ignoreBOM: true }).decode(
      readLocal(projectFile(root, p), p.endsWith('/dist/index.html') ? 16 * 1024 * 1024 : limit),
    )
  const before = fileText(path)
  const original = receipt.initial[cmd.groups.indexOf(group)]
  const wroteMain = effect.files.find((f) => f.path === path)
  if (witness(before, group) !== original && sha256(before) !== wroteMain?.afterDigest)
    stop('待续办的条款已被改写，请只核对冲突内容。')
  const patches = new Map<string, string>()
  const version = prior.digest ?? source.digest
  if ((group.edits.length || group.answers.length) && scopedCheckout(w, id, version).checkoutDigest !== cmd.checkoutDigest)
    stop('工程检出已改变或未提供检出摘要，请重新获取变更上下文。')
  for (const edit of group.edits) {
    if (
      edit.path !== path &&
      !resources.some(
        (x) => x.target === edit.path && ['interaction', 'supplement'].includes(x.kind) && /\.(?:md|txt)$/i.test(edit.path),
      ) &&
      !candidates.some((p) => prototypeSource(p.target, edit.path))
    )
      stop('只可修改本规格、已关联的交互说明或对应原型源码。')
    const finished = effect.files.find((f) => f.path === edit.path)
    if (finished && sha256(fileText(edit.path)) === finished.afterDigest) {
      const priorEdit = w.store.extensionById('nodeSpecEdit', keyOf([receipt.id, group.id, edit.path]))
      if (priorEdit?.status !== 'completed' || priorEdit.afterDigest !== finished.afterDigest)
        stop('文件已有变化，原写入回执尚未核实。')
      finished.written = true
      continue
    }
    if (finished && sha256(fileText(edit.path)) !== finished.beforeDigest)
      stop(edit.path + ' 已有后续编辑，请核对原操作，未覆盖文件。')
    const text = patches.get(edit.path) ?? fileText(edit.path)
    const index = text.indexOf(edit.before)
    if (index < 0 || text.indexOf(edit.before, index + 1) !== -1)
      stop(edit.path + ' 原片段不存在或不唯一，请缩小到可核实的条款。')
    patches.set(edit.path, text.slice(0, index) + edit.after + text.slice(index + edit.before.length))
  }
  const edited = patches.get(path) ?? before
  if (keyOf(specMetadata(before) ?? null) !== keyOf(specMetadata(edited) ?? null)) stop('问题元数据只可通过原答复回写。')
  const main = reflectAnswers(view, edited, group)
  if (main !== edited) patches.set(path, main)
  const rows = fragments(main)
  if (patches.has(path)) {
    const old = fragments(before)
    for (const k of new Set([...old.parts.keys(), ...rows.parts.keys()])) {
      if (!touched.includes(k) && old.parts.get(k)?.text !== rows.parts.get(k)?.text) stop('补丁越过本次条款范围 ' + k)
      if (exclude.includes(k) && rows.parts.has(k) && old.parts.get(k)?.text !== rows.parts.get(k)?.text)
        stop('排除条款不能同时改写内容。')
    }
  }
  if (
    rows.parsed.warnings.some(
      (x) => x.clauseId && selected.has(x.clauseId) && ['duplicateAc', 'invalidRange', 'undefinedFrRef'].includes(x.kind),
    )
  )
    stop('所选条款存在重复定义或不可解析的关联，请核对原文。')
  for (const item of selected) if (!rows.parts.has(item)) stop(item + ' 无法定位，删除需要明确排除及理由。')
  for (const item of exclude) if (!prior.parts.some((x) => x.id === item)) stop('无法排除未采用条款 ' + item)
  checkQuestions(w, spec, main, new Set(touched), rows.parsed)
  const materials = new Map(prior.materials.map((m) => [m.key, m]))
  const bound: string[] = []
  const requested = group.materials ?? resources.map((x) => ({ path: x.target, inputs: [] as string[] }))
  const paths = new Set(requested.map((m) => m.path))
  if (paths.size !== requested.length) stop('同一范围的关联材料不能重复。')
  for (const item of selected) {
    const previous = prior.parts.find((p) => p.id === item)
    const required = resources.filter(
      (resource) =>
        rows.parts.get(item)!.text.includes(resource.target) ||
        (!previous?.inherited && previous?.materials.some((key) => materials.get(key)?.path === resource.target)),
    )
    if (required.some((resource) => !paths.has(resource.target))) stop(item + ' 缺少关联材料，请核对原采用版本。')
  }
  if (
    group.edits.some((e) => e.path !== path && !requested.some((m) => m.path === e.path || prototypeSource(m.path, e.path)))
  )
    stop('本次编辑的关联材料未纳入。')
  for (const item of requested) {
    const resource = resources.find((r) => r.target === item.path)
    if (!resource) stop('材料未在此规格登记 ' + item.path)
    const bytes = patches.has(item.path)
      ? Buffer.from(patches.get(item.path)!)
      : readLocal(projectFile(root, item.path), 16 * 1024 * 1024)
    const material =
      resource.kind === 'prototype'
        ? await prototypeMaterial(
            root,
            item,
            bytes,
            patches,
            preview,
            group.edits.some((e) => prototypeSource(item.path, e.path)),
          )
        : { path: item.path, sha256: sha256(bytes), size: bytes.length, inputs: [] }
    // A provenance receipt for the same artifact and inputs survives a later text-only adoption.
    const existingBuild =
      !('build' in material && material.build) &&
      prior.materials.find(
        (m) =>
          m.build && m.path === material.path && m.sha256 === material.sha256 && keyOf(m.inputs) === keyOf(material.inputs),
      )
    if (existingBuild) bound.push(existingBuild.key)
    else {
      const key = keyOf(material)
      materials.set(key, { key, ...material })
      bound.push(key)
    }
  }
  if (!preview) {
    await verify?.()
    if (
      w.source(id).digest !== source.digest ||
      materialWitness(w, spec, root, cmd) !== filesBefore ||
      baseline(w, spec, root).digest !== prior.digest
    )
      stop('工程材料或采用版本已变化，未覆盖其他编辑。')
    for (const key of bound) {
      const material = materials.get(key)!
      for (const input of material.inputs)
        if (!patches.has(input.path) && sha256(readLocal(projectFile(root, input.path), 16 * 1024 * 1024)) !== input.sha256)
          stop('构建期间依赖已变化，请核对来源。')
    }
  }
  for (const file of effect.files)
    if (!patches.has(file.path) && sha256(fileText(file.path)) === file.afterDigest) {
      const original = w.store.extensionById('nodeSpecEdit', keyOf([receipt.id, group.id, file.path]))
      if (original?.status !== 'completed' || original.afterDigest !== file.afterDigest) stop('原写入结果仍待核实。')
      file.written = true
    }
  const files = [...patches].map(([p, text]) => {
    const original = fileText(p)
    const requestId = keyOf([receipt.id, group.id, p])
    const authorization =
      preview && virtual.has(p)
        ? undefined
        : (specEdit(w, { specId: id, action: 'preview', path: p, text }, version) as {
            authorization: string
            before: string
            checkoutDigest: string
          })
    if (authorization && (authorization.before !== original || authorization.checkoutDigest !== cmd.checkoutDigest))
      stop('文件或检出已被修改。')
    let entry = effect.files.find((f) => f.path === p)
    if (!entry) {
      entry = { path: p, beforeDigest: sha256(original), afterDigest: sha256(text), written: false }
      effect.files.push(entry)
    }
    if (entry.afterDigest !== sha256(text)) stop('操作内容变化，不能重复使用原回执。')
    return { p, text, requestId, authorization: authorization?.authorization, entry }
  })
  const next = new Map(prior.parts.map((p) => [p.id, p]))
  for (const key of exclude) next.delete(key)
  for (const key of selected) {
    const row = rows.parts.get(key)!
    next.set(key, part(row, sha256(main), bound))
  }
  for (const p of next.values())
    for (const ref of p.refs) {
      if (!next.has(ref) && (selected.has(p.id) || exclude.includes(ref)))
        stop(p.id + ' 尚依赖 ' + ref + '，请核对关联范围。')
      if (
        selected.has(p.id) &&
        !selected.has(ref) &&
        rows.parts.get(ref) &&
        sha256(rows.parts.get(ref)!.text) !== next.get(ref)?.hash
      )
        stop(ref + ' 的关联变化尚未纳入。')
    }
  const parts = Array.from(next.values()).sort((a, b) => a.line - b.line || a.id.localeCompare(b.id))
  const used = new Set(parts.flatMap((p) => p.materials))
  const boundMaterials = Array.from(materials.values()).filter((m) => used.has(m.key))
  const time = new Date().toISOString()
  const event = ledgerScopeEvent.parse({
    schemaVersion: 1,
    kind: 'adoptScope',
    specPath: path,
    createdAt: time,
    id: keyOf([id, cmd.operationId, group.id]).slice(0, 32),
    parent: prior.digest,
    actor: resolveLedgerActor(root),
    operation: cmd.operationId,
    decision: cmd.decisionId,
    requestHash: receipt.requestHash,
    group: group.id,
    exclusions: group.exclude,
    parts,
    materials: boundMaterials,
    version: scopeVersion(parts),
  })
  if (Buffer.byteLength(JSON.stringify(event, null, 2) + '\n') > MAX_LEDGER_EVENT_BYTES)
    stop('采用记录超过 512 KiB，未截断或写入。')
  effect.impact = impactOf(prior.parts, parts, selected, exclude)
  effect.version = event.version
  if (preview) {
    for (const f of files) virtual.set(f.p, f.text)
    effect.state = 'ready'
  } else {
    save()
    for (const f of files) {
      const result = specEdit(
        w,
        { action: 'execute', requestId: f.requestId, authorization: f.authorization, specId: id, path: f.p, text: f.text },
        version,
      )
      if (!('status' in result) || result.status !== 'completed') stop(f.p + ' 等待原文件事务核对。')
      f.entry.written = true
      save()
    }
    if (
      w.source(id).digest !== sha256(main) ||
      effect.files.some((f) => sha256(readLocal(projectFile(root, f.path), 16 * 1024 * 1024)) !== f.afterDigest)
    )
      stop('文件在登记前发生变化，保留原写入，请核实差异。')
    if (baseline(w, spec, root).digest !== prior.digest) stop('采用版本已变化，请按原回执核对。')
    for (const m of boundMaterials.filter((m) => bound.includes(m.key))) {
      if (
        sha256(readLocal(projectFile(root, m.path), 16 * 1024 * 1024)) !== m.sha256 ||
        m.inputs.some((i) => sha256(readLocal(projectFile(root, i.path), 16 * 1024 * 1024)) !== i.sha256)
      )
        stop('关联材料已变化，请重新核实。')
    }
    const pending = w.store.mutateExtension(() => {
      for (const row of parts) {
        const body = selected.has(row.id) ? rows.parts.get(row.id)?.text : prior.original.get(row.id)
        if (body && sha256(body) === row.hash) w.store.storeArtifactBlob(row.hash, Buffer.from(body))
      }
      const result = stageLedger(w.store, { root, projectId: String(spec.projectId), specId: id, event, at: time })
      return { changed: true, result: { ...result } }
    })
    const flush = w.store.mutateExtension(() => ({ changed: false, result: settleLedger(w.store, pending, true) }))
    effect.state = flush.written ? 'adopted' : 'ledgerPending'
    if (!flush.written) effect.reason = flush.errorMessage
    else effect.completedAt = new Date().toISOString()
  }
  return { digest: event.version, parts, materials: boundMaterials, original: prior.original }
}

// The immutable request and a digest of its original affected clauses survive a
// restart. Independent edits can be merged, but a retry cannot accept a new
// version of the very rule that failed the first time.
function witness(text: string, group: Group) {
  const { parts } = fragments(text)
  const ids = new Set([...group.clauses, ...group.exclude.map((e) => e.id)])
  for (const id of ids) for (const ref of parts.get(id)?.refs ?? []) ids.add(ref)
  return keyOf([...ids].sort().map((id) => [id, parts.get(id)?.text ?? null]))
}

function canRebase(w: Workbench, id: string, before: string, source: string, groups: Group[], root: string, path: string) {
  const file = w.store
    .extensionRows('nodeSpecEdit')
    .find(
      (row) =>
        row.specId === id &&
        row.path === path &&
        row.beforeDigest === before &&
        typeof row.before === 'string' &&
        sha256(row.before) === before,
    )
  const original =
    typeof file?.before === 'string' ? file.before : resolveGitHistoricalText(root, path, before)?.toString('utf8')
  return (
    !!original &&
    sha256(original) === before &&
    keyOf(specMetadata(original) ?? null) === keyOf(specMetadata(source) ?? null) &&
    groups.every((g) => witness(original, g) === witness(source, g))
  )
}

function materialWitness(w: Workbench, spec: ModelRow, root: string, cmd: Change) {
  const resources = w.specView(spec, w.store.rows('confirmations')).resources.map((x) => x.record)
  const paths = new Set(resources.filter((r) => r.targetType === 'local' && r.usage !== 'reference').map((r) => r.target))
  for (const group of cmd.groups) for (const edit of group.edits) paths.add(edit.path)
  return keyOf(
    [...paths].sort().map((path) => {
      try {
        return [path, sha256(readLocal(projectFile(root, path), 16 * 1024 * 1024))]
      } catch {
        return [path, null]
      }
    }),
  )
}

export async function specChange(
  w: Workbench,
  id: string,
  identity: string,
  input: unknown,
  preview: boolean,
  verify?: () => Promise<void>,
) {
  const { owner } = discussion(w, id, identity)
  const retry = z
    .object({ operationId: identifier, resume: z.literal(true) })
    .strict()
    .safeParse(input)
  const parsed = retry.success ? null : change.parse(input)
  const operationId = parsed?.operationId ?? retry.data!.operationId
  const key = keyOf([owner, operationId])
  const existing = w.store.extensionById(recordKind, key) as Receipt | undefined
  if (!parsed && !existing) stop('没有本人提交的原操作。')
  const cmd = parsed ?? existing!.input
  const { authorization, ...payload } = cmd
  const requestHash = keyOf(payload)
  if (existing && existing.requestHash !== requestHash) stop('同一操作标识已有不同内容，请核对原回执。')
  if (existing && !preview && existing.groups.every((g) => g.state === 'adopted')) return summary(existing)
  const ids = cmd.groups.flatMap((g) => [...g.clauses, ...g.exclude.map((x) => x.id)])
  if (new Set(ids).size !== ids.length || new Set(cmd.groups.map((g) => g.id)).size !== cmd.groups.length)
    stop('同一条款或范围只能办理一次。')
  const spec = w.spec(id)
  const root = getRoot(w.project(String(spec.projectId)))
  const source = w.source(id)
  let prior = baseline(w, spec, root)
  const time = new Date().toISOString()
  const receipt: Receipt = existing ?? {
    id: key,
    owner,
    specId: id,
    operationId,
    decisionId: cmd.decisionId,
    requestHash,
    input: cmd,
    initial: cmd.groups.map((group) => witness(source.text, group)),
    createdAt: time,
    updatedAt: time,
    groups: cmd.groups.map((g) => ({ id: g.id, state: 'pending', files: [] })),
    team: 'notSubmitted',
  }
  const ctx = w.specLedgerContext(spec, root)
  const events = (ctx.ledger.scopes ?? []).filter((e) => ctx.renameChain.paths.has(e.specPath))
  const recorded = events.filter((e) => e.operation === operationId)
  if (recorded.some((e) => e.requestHash !== requestHash)) stop('仓库已有同一操作的不同请求。')
  for (const event of recorded) {
    const result = receipt.groups.find((g) => g.id === event.group)
    if (!result || result.state === 'adopted') continue
    if (result.waitingSince && result.reason) {
      result.waits ??= []
      result.waits.push({ since: result.waitingSince, reason: result.reason, until: time })
      delete result.waitingSince
    }
    result.state = 'adopted'
    result.version = event.version
    result.completedAt ??= result.startedAt ? time : event.createdAt
    delete result.reason
  }
  const save = () => {
    if (preview) return
    receipt.updatedAt = new Date().toISOString()
    w.store.saveExtension(recordKind, key, receipt)
  }
  if (receipt.groups.every((g) => g.state === 'adopted')) {
    save()
    return summary(receipt)
  }
  if (cmd.baseDigest !== prior.digest && !recorded.some((e) => e.version === prior.digest)) {
    const then =
      recorded.findLast((e) => !recorded.some((next) => next.parent === e.version)) ??
      events.find((e) => e.version === cmd.baseDigest)
    const initial = !cmd.baseDigest && events.some((e) => e.parent === null) && !ctx.confirmations.length
    const remaining = new Set(
      cmd.groups.flatMap((g, i) =>
        receipt.groups[i].state === 'adopted' ? [] : [...g.clauses, ...g.exclude.map((e) => e.id)],
      ),
    )
    for (const id of remaining) for (const ref of then?.parts.find((p) => p.id === id)?.refs ?? []) remaining.add(ref)
    if (
      (!then && !initial) ||
      [...remaining].some(
        (id) => keyOf(then?.parts.find((p) => p.id === id) ?? null) !== keyOf(prior.parts.find((p) => p.id === id) ?? null),
      )
    )
      stop('采用基线已改变，所选条款无法核实为独立。')
  }
  const stamp = keyOf([
    owner,
    requestHash,
    source.digest,
    prior.digest,
    cmd.checkoutDigest,
    materialWitness(w, spec, root, cmd),
  ])
  if (!existing && !recorded.length && authorization && authorization !== stamp) stop('预览已失效，请核对当前版本。')
  if (!existing && !recorded.length && source.digest !== cmd.sourceDigest) {
    if (!canRebase(w, id, cmd.sourceDigest, source.text, cmd.groups, root, String(spec.sourcePath)))
      stop('正文基线已变化，未覆盖任何编辑。')
  }
  const virtual = new Map<string, string>()
  save()
  for (const [index, group] of cmd.groups.entries()) {
    const result = receipt.groups[index]
    if (result.state === 'adopted') continue
    result.startedAt ??= new Date().toISOString()
    const wait = result.waitingSince && result.reason ? { since: result.waitingSince, reason: result.reason } : undefined
    delete result.reason
    try {
      prior = await applyGroup(w, spec, root, cmd, group, result, receipt, preview, save, prior, virtual, verify)
    } catch (error) {
      if (error instanceof WorkbenchError && error.code === 'FORBIDDEN') throw error
      result.state = 'blocked'
      result.reason =
        error instanceof WorkbenchError
          ? error.message
          : error instanceof z.ZodError
            ? '范围、材料或请求格式无法核实。'
            : '材料不可读或办理中断，请核对文件及原回执。'
    }
    if (wait && wait.reason !== result.reason) {
      ;(result.waits ??= []).push({ ...wait, until: new Date().toISOString() })
      delete result.waitingSince
    }
    if (result.reason) result.waitingSince ??= new Date().toISOString()
    save()
  }
  return { ...summary(receipt), ...(preview ? { authorization: stamp } : {}) }
}
