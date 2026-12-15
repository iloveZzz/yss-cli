import { lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { missing, projectFile } from '../../../kernel/app-paths.js'
import { sha256, WorkbenchError } from '../../../protocol.js'
import type { ModelRow, WorkbenchStore } from '../../../store.js'
import {
  canonicalLedgerJson, ledgerEventFilename, ledgerEventSchema, resolveRenameChain,
  SPEC_LEDGER_DIR, MAX_LEDGER_EVENT_BYTES, type LedgerEvent,
} from '../domain/spec-ledger-types.js'
import {
  clearPendingLedgerEvent, listPendingLedgerEvents, readRepoLedger, savePendingLedgerEvent,
  pendingDigest, readPendingItem, rootKey, writeLedgerEvent, type LedgerPendingItem, type PendingLedgerRecord, type RepoLedgerSnapshot,
} from './spec-ledger.js'

export function stageLedger(store: WorkbenchStore, input: {
  root: string, projectId: string, specId: string, event: LedgerEvent, at: string
}): PendingLedgerRecord {
  const event = ledgerEventSchema.parse(input.event)
  if (Buffer.byteLength(JSON.stringify(event, null, 2) + '\n') > MAX_LEDGER_EVENT_BYTES)
    throw new WorkbenchError('INVALID_INPUT', '原事件超过账本单文件上限。')
  const key = rootKey(input.root)
  const record = {
    id: event.id, event, specId: input.specId, projectId: input.projectId, rootKey: key,
    eventDigest: pendingDigest(input.projectId, input.specId, key, event),
    failedAt: input.at, errorMessage: '本机已保存，待核实落盘。缺文件时请显式重试。',
  }
  savePendingLedgerEvent(store, record)
  return record
}

function verifyTarget(store: WorkbenchStore, item: PendingLedgerRecord) {
  const { projectId, specId, event } = item
  const project = store.find('projects', projectId)
  const spec = store.find('specs', specId)
  if (!project?.active || !spec?.active || spec.projectId !== projectId || event.id !== item.id)
    throw new Error('工程、规格或原事件归属无法核实。')
  const root = String(project.rootPath)
  const key = rootKey(root)
  if (item.rootKey && item.rootKey !== key) throw new Error('工程已重绑，无法核实原目录。')
  const current = String(spec.sourcePath)
  if (!lstatSync(projectFile(root, current)).isFile()) throw new Error('规格目标不再是普通文件。')
  const ledger = readRepoLedger(root)
  const paths = new Set(store.rows('specs').filter(s => s.projectId === projectId).map(s => String(s.sourcePath)))
  if (store.rows('specs').some(s => s.id !== specId && s.projectId === projectId &&
    String(s.sourcePath).normalize('NFC').toLowerCase() === current.normalize('NFC').toLowerCase()))
    throw new Error('同一路径存在多个登记，无法核实规格归属。')
  const renames = listPendingLedgerEvents(store, specId)
    .flatMap(p => p.projectId === projectId && (!p.rootKey || p.rootKey === key) && p.event?.kind === 'renameSpec' ? [p.event] : [])
  const chain = resolveRenameChain(current, [...ledger.renames, ...renames], paths)
  if (chain.ambiguous || !chain.paths.has(event.kind === 'renameSpec' ? event.toPath : event.specPath))
    throw new Error(chain.reason || '规格来源已变化，请核对改名归属。')
  if (event.kind === 'questionDecision' && ledger.tamperedQuestionKeys.has(event.specPath + '::' + event.questionId))
    throw new Error('原问题的账本依据存在冲突，须人工核实。')
  if (event.kind === 'confirm' && ledger.tamperedConfirmSpecPaths.has(event.specPath))
    throw new Error('原确认依据存在冲突，须人工核实。')
  const all = [...ledger.confirmations, ...ledger.decisions, ...ledger.renames, ...ledger.scopes ?? []]
  if (ledger.tamperedIds.has(item.id) || all.some(e => e.id === item.id && canonicalLedgerJson(e) !== canonicalLedgerJson(event)))
    throw new Error('同一账本事件存在不同内容，须人工核实。')
  const filename = ledgerEventFilename(event)
  const path = SPEC_LEDGER_DIR + '/' + filename
  if (ledger.anomalies.some(a => a.eventId === item.id || a.file === path || a.kind === 'unsafePath' && path.startsWith(a.file + '/')))
    throw new Error('账本路径或内容无法核实。')
  for (const dir of [join(root, '.yss'), join(root, SPEC_LEDGER_DIR)]) {
    try {
      if (!lstatSync(dir).isDirectory()) throw new Error('账本目录不安全。')
    } catch (err) { if (!missing(err)) throw err }
  }
  const target = join(root, path)
  let stat
  try { stat = lstatSync(target) } catch (err) {
    if (!missing(err)) throw err
    if (all.some(e => e.id === item.id)) throw new Error('原事件文件位置异常，请人工核实。')
    return { root, path, exists: false }
  }
  if (!stat.isFile() || stat.size > MAX_LEDGER_EVENT_BYTES || !all.some(e => e.id === item.id) ||
      canonicalLedgerJson(JSON.parse(readFileSync(target, 'utf8'))) !== canonicalLedgerJson(event))
    throw new Error('原事件文件不安全或内容冲突。')
  return { root, path, exists: true }
}

// Called in a local transaction. Startup can acknowledge an existing file but never creates one.
export function settleLedger(store: WorkbenchStore, item: PendingLedgerRecord, allowWrite: boolean) {
  let path: string
  try {
    const target = verifyTarget(store, item)
    if (!target.exists && !allowWrite) throw new Error('本机已保存，仓库缺文件，请显式重试落盘。')
    path = target.exists ? target.path : writeLedgerEvent(target.root, item.event).path
  } catch (cause) {
    const errorMessage = cause instanceof Error && !('path' in cause) && !(cause instanceof WorkbenchError && cause.code === 'IO_ERROR')
      ? cause.message : '无法访问账本，请核对工程目录和读写权限。'
    if (errorMessage !== item.errorMessage)
      savePendingLedgerEvent(store, { ...item, errorMessage, failedAt: new Date().toISOString() })
    return { written: false, path: null, errorMessage } as const
  }
  store.writeExtension('specLedgerCompleted', item.id, {
    id: item.id, specId: item.specId, projectId: item.projectId, path,
    rootKey: item.rootKey, digest: sha256(canonicalLedgerJson(item.event)), completedAt: new Date().toISOString(),
  })
  clearPendingLedgerEvent(store, item.id)
  return { written: true, path, errorMessage: null } as const
}

export async function reconcileLedger(store: WorkbenchStore, canVerify?: (id: string) => Promise<boolean>) {
  for (const item of listPendingLedgerEvents(store)) {
    if (!item.event) {
      console.warn('保留无法解析的账本待办', item.id)
      continue
    }
    try {
      if (canVerify && !await canVerify(item.projectId)) {
        const errorMessage = '无法核实当前团队权限，保留本机待办，请恢复权限后显式重试。'
        if (item.errorMessage !== errorMessage) store.mutateExtension(() => {
          savePendingLedgerEvent(store, { ...item, errorMessage })
          return { changed: false, result: {} }
        })
        continue
      }
      store.mutateExtension(() => ({ result: settleLedger(store, item, false), changed: false }))
    } catch (error) {
      console.warn('保留无法核对的账本待办', item.id, error instanceof Error ? error.message : '本机状态不可用')
    }
  }
}

function verifiedCompletion(ledger: RepoLedgerSnapshot, done: ModelRow, file: LedgerEvent | undefined, spec: ModelRow) {
  return !!file && done.specId === spec.id && done.projectId === spec.projectId &&
    (!done.rootKey || done.rootKey === ledger.rootKey) && done.path === SPEC_LEDGER_DIR + '/' + ledgerEventFilename(file) &&
    ledger.fileDigests?.get(String(done.path)) === done.digest && sha256(canonicalLedgerJson(file)) === done.digest
}

export function ledgerEvidence(store: WorkbenchStore, spec: ModelRow, ledger: RepoLedgerSnapshot,
  pending: LedgerPendingItem[], confirmations: ModelRow[]) {
  const specId = String(spec.id)
  const files = new Map([...ledger.confirmations, ...ledger.decisions, ...ledger.renames, ...ledger.scopes ?? []].map(e => [e.id, e]))
  const done = store.extensionRows('specLedgerCompleted', '$.specId', specId)
  const known = new Set([...files.keys(), ...pending.map(p => p.id), ...done.map(d => String(d.id))])
  const local = [...confirmations.filter(c => c.specId === specId), ...store.questionResponses(specId)]
  return [
    ...pending.map(p => ({ id: p.id, state: 'pending', reason: p.errorMessage })),
    ...done.map(d => {
      const file = files.get(String(d.id))
      const verified = verifiedCompletion(ledger, d, file, spec)
      return { id: d.id, state: verified ? 'written' : 'unverified', path: d.path, completedAt: d.completedAt,
        reason: verified ? null : '曾落盘，当前缺文件或内容无法核实，请检查仓库。' }
    }),
    ...local.filter(c => !known.has(String(c.id))).map(c => ({
      id: c.id, state: 'unknown', reason: '本机记录缺少原落盘依据，请核对历史，普通重试不会重建。',
    })),
  ]
}

export function checkedReceipt(store: WorkbenchStore, specId: string, result: ModelRow, cache?: Map<string, RepoLedgerSnapshot>) {
  const spec = store.find('specs', specId)
  if (!spec || spec.projectId !== result.projectId || result.specId !== specId || !store.find('projects', String(spec.projectId)))
    throw new WorkbenchError('CONFLICT', '回执归属无法核实。请按原请求号核对。', 409)
  const project = store.find('projects', String(spec.projectId))!
  if (result.rootDigest && result.rootDigest !== sha256(String(project.rootPath)))
    throw new WorkbenchError('CONFLICT', '工程已重绑，请先核实原请求归属。', 409)
  if (result.originalSource) {
    const other = store.rows('specs').some(s => s.id !== specId && s.projectId === spec.projectId &&
      String(s.sourcePath).normalize('NFC').toLowerCase() === String(result.originalSource).normalize('NFC').toLowerCase())
    if (other) throw new WorkbenchError('CONFLICT', '原路径已由其他规格复用，请核对原请求。', 409)
  }
  const id = result.ledgerEventId
  const raw = typeof id === 'string' ? store.extensionByIdRaw('specLedgerPending', id) : null
  const pending = raw !== null && readPendingItem(String(id), raw)
  const done = typeof id === 'string' && store.extensionById('specLedgerCompleted', id)
  let verified = false
  if (done) {
    try {
      const root = String(project.rootPath)
      const ledger = cache?.get(root) ?? readRepoLedger(root)
      cache?.set(root, ledger)
      const file = [...ledger.confirmations, ...ledger.decisions, ...ledger.renames, ...ledger.scopes ?? []].find(e => e.id === id)
      verified = verifiedCompletion(ledger, done, file, spec)
    } catch { /* the original receipt remains authoritative */ }
  }
  const ledgerFlush = pending ? { written: false, path: null, errorMessage: pending.errorMessage }
    : done ? { written: verified, path: done.path, completedAt: done.completedAt,
      errorMessage: verified ? null : '曾落盘，当前文件无法核实。' }
    : id ? { written: false, path: null, errorMessage: '本机已保存，缺少原落盘依据，请核对历史。' } : null
  return { ...result, changed: typeof result.changed === 'boolean' ? result.changed : null, ...(ledgerFlush ? { ledgerFlush } : {}) }
}
