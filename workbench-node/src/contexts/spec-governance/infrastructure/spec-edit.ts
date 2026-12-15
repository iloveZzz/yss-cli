import { scopeHead } from '../application/spec-scope.js'
import { execFileSync } from 'node:child_process'
import { accessSync, constants, lstatSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, join, resolve } from 'node:path'
import { z } from 'zod'
import { editHistory } from '../../../kernel/storage/history.js'
import { assertHomeWriteAllowed } from './home-maps.js'
import { inside, readLocal } from '../../../kernel/app-paths.js'
import { digest, identifier, opaqueId, sameSecret, sha256, WorkbenchError } from '../../../protocol.js'
import { assertMandatorySecurityConstraints, parseSecurityConstraintObject } from '../../../protocol/wire.js'
import { newId, type ModelRow } from '../../../store.js'
import { getRoot, projectFile, type Workbench } from './workbench.js'

const limit = 2 * 1024 * 1024
const generatedLimit=16 * 1024 * 1024
const recordKind = 'nodeSpecEdit'
const reviewKind = 'specReadOnlyReview'
const proposalKind = 'specDshProposal'
const draftLinkKind = 'dshDraftLink'
const unacceptedKind = 'specFileEditUnaccepted'
const uuidV4Pattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const editShape = {
  specId: opaqueId, path: z.string().min(1).max(1024),
  text: z.string().max(generatedLimit).refine(value => !value.includes('\0') && Buffer.byteLength(value) <= generatedLimit),
  dshSessionId: z.string().min(1).max(250).nullable().optional(),
}
const edit = z.object(editShape)
const editPreviewShape = { ...editShape, action: z.literal('preview') }
const editExecuteShape = { ...editShape, action: z.literal('execute'), requestId: identifier, authorization: digest }
const editResolveShape = {
  action: z.literal('resolve'),
  specId: opaqueId,
  requestId: identifier,
  dshSessionId: z.string().min(1).max(250).nullable().optional(),
}

function parseSpecEditInput(input: unknown) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new WorkbenchError('INVALID_INPUT', 'Spec 文件编辑请求格式无效。', 400)
  }
  const raw = input as Record<string, unknown>
  assertMandatorySecurityConstraints(raw, ['action', 'specId'], 'Spec 文件编辑')
  switch (raw.action) {
    case 'preview':
      assertMandatorySecurityConstraints(raw, ['path', 'text'], 'Spec 文件编辑预览')
      return parseSecurityConstraintObject(editPreviewShape, input, 'Spec 文件编辑预览')
    case 'execute':
      assertMandatorySecurityConstraints(raw, ['path', 'text', 'requestId', 'authorization'], 'Spec 文件编辑写入')
      return parseSecurityConstraintObject(editExecuteShape, input, 'Spec 文件编辑写入')
    case 'resolve':
      assertMandatorySecurityConstraints(raw, ['requestId'], 'Spec 文件编辑核实')
      return parseSecurityConstraintObject(editResolveShape, input, 'Spec 文件编辑核实')
    default:
      throw new WorkbenchError('INVALID_INPUT', '未知的 Spec 文件编辑操作类型。', 400)
  }
}

export function validDshSessionId(id: string, specId: string): boolean {
  const prefix = `yss-local-draft-${specId}-`
  if (!id.startsWith(prefix)) return false
  return uuidV4Pattern.test(id.slice(prefix.length))
}
type ReplaceFile = (parent: string, name: string, temp: string,
  parentDev: bigint, parentIno: bigint, fileDev: bigint, fileIno: bigint, mode: number, changedAt: bigint,
  before: Buffer, after: Buffer) => 'changed' | 'completed' | 'recoveryRequired'
const require = createRequire(import.meta.url)

function conflict(message: string) {
  return new WorkbenchError('CONFLICT', message, 409)
}

function fileIdentity(path: string) {
  return lstatSync(path, { bigint: true })
}

function legacyIdentity(info: ReturnType<typeof fileIdentity>) {
  const id = Buffer.alloc(16)
  id.writeBigUInt64LE(info.ino)
  return { index: Array.from(id), volume: Number(info.dev) }
}

function protectedName(part: string) {
  const name = part.toLowerCase()
  return ['.git', '.gitmodules', '.yss', '.grok', '.claude', '.cursor', '.mcp.json', '.env'].includes(name) ||
    name.startsWith('.env.') || /\.(pem|key|p12|pfx)$/.test(name) || name.startsWith('.yss-workbench-edit-')
}

function git(directory: string, ...args: string[]) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')))
  try {
    return execFileSync('git', ['-C', directory, ...args], {
      env: { ...env, GIT_OPTIONAL_LOCKS: '0' }, stdio: ['ignore', 'pipe', 'pipe'], timeout: 5000, maxBuffer: 4 * 1024 * 1024,
    })
  } catch {
    throw new WorkbenchError('NOT_READY', '无法核对已登记工程的 Git 检出。', 409)
  }
}

function gitPath(directory: string, ...args: string[]) {
  return realpathSync(git(directory, 'rev-parse', ...args).toString('utf8').trimEnd())
}

function gitCheckout(projectRoot: string) {
  const projectIdentity = fileIdentity(projectRoot)
  const gitRoot = gitPath(projectRoot, '--show-toplevel')
  if (!inside(gitRoot, projectRoot)) throw new WorkbenchError('UNSAFE_PATH', '登记工程不在 Git 检出内。')
  const ref = git(gitRoot, 'rev-parse', '--symbolic-full-name', 'HEAD').toString('utf8').trimEnd()
  const branch = ref === 'HEAD' ? null : ref
  const gitDir = gitPath(gitRoot, '--absolute-git-dir')
  const commonDir = gitPath(gitRoot, '--path-format=absolute', '--git-common-dir')
  const head = git(gitRoot, 'rev-parse', '--verify', 'HEAD').toString('utf8').trimEnd()
  const indexDigest = sha256(git(gitRoot, 'ls-files', '--stage', '-z'))
  const baseline = { branch, commonDir, commonDirIdentity: legacyIdentity(fileIdentity(commonDir)),
    gitDir, gitDirIdentity: legacyIdentity(fileIdentity(gitDir)), head, indexDigest }
  const checkoutDigest = sha256(JSON.stringify([baseline, legacyIdentity(projectIdentity)]) + '\n')
  const checkout = { branch: branch?.replace(/^refs\/heads\//, '') ?? null, head }
  return { checkout, checkoutDigest, gitRoot }
}

function checkoutBasis(workbench: Workbench, specId: string, scopedVersion?: string) {
  if (process.platform !== 'darwin' || process.arch !== 'arm64') {
    throw new WorkbenchError('NOT_IMPLEMENTED', '当前平台可通过已有授权编辑工具修改文件，再回到工作台核对。受控文件写入仅支持 Apple 芯片 macOS。', 501)
  }
  const spec = workbench.spec(specId)
  const projectId = String(spec.projectId)
  const project = workbench.project(projectId)
  if (!spec.active || !project.active) throw conflict('规格或所属工程已停用。')
  const projectRoot = getRoot(project)
  const specDigest = scopedVersion ?? scopeHead(workbench,spec)?.version ?? workbench.adoptedVersion(spec, projectRoot)
  const { checkout, checkoutDigest, gitRoot } = gitCheckout(projectRoot)
  return {
    data: { specId, specDigest, projectId, projectRoot, sourcePath: spec.sourcePath, checkout, checkoutDigest },
    gitRoot,
  }
}

export function scopedCheckout(workbench: Workbench, specId: string, version: string) {
  return checkoutBasis(workbench,specId,version).data
}

export function specCheckout(workbench: Workbench, specId: string) {
  return checkoutBasis(workbench, specId).data
}

function editBasis(workbench: Workbench, { specId, path, text, dshSessionId }: z.infer<typeof edit>, scopedVersion?: string) {
  if (dshSessionId && !validDshSessionId(dshSessionId, specId)) {
    throw new WorkbenchError('INVALID_INPUT', 'DSH 原生草稿会话与 Spec 不匹配。')
  }
  if (path.split('/').some(protectedName) || /[\x00-\x1f]/.test(path)) {
    throw new WorkbenchError('UNSAFE_PATH', '所选路径受保护。')
  }
  const { data, gitRoot } = checkoutBasis(workbench, specId, scopedVersion)
  const target = projectFile(data.projectRoot, path)
  assertHomeWriteAllowed(workbench.store, data.projectId, target)
  const parent = dirname(target)
  const file = fileIdentity(target)
  const directory = fileIdentity(parent)
  for (const project of workbench.store.rows('projects')) {
    if (project.id === data.projectId) continue
    const root = String(project.rootPath)
    if (root !== data.projectRoot && inside(data.projectRoot, root) && inside(root, target)) {
      throw new WorkbenchError('UNSAFE_PATH', '写入目标属于另一登记工程。')
    }
  }
  if (gitPath(parent, '--show-toplevel') !== gitRoot) {
    throw new WorkbenchError('UNSAFE_PATH', '写入目标属于另一 Git 检出。')
  }
  try { accessSync(target, constants.W_OK) } catch {
    throw new WorkbenchError('FORBIDDEN', '当前账号无权写入所选文件。', 403)
  }
  const allowed = scopedVersion && path.endsWith('/dist/index.html') ? generatedLimit : limit
  if(Buffer.byteLength(text)>allowed) throw new WorkbenchError('INVALID_INPUT','文件超出受控回写上限。')
  const original = readLocal(target, allowed)
  const after = Buffer.from(text, 'utf8')
  let before: string
  try { before = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(original) } catch {
    throw new WorkbenchError('INVALID_INPUT', '写入目标须为已有的 UTF-8 文本。')
  }
  if (before.includes('\0') || original.equals(after)) throw new WorkbenchError('INVALID_INPUT', '文件暂无文本变化，或正文包含无效字符。')
  const beforeDigest = sha256(original)
  const afterDigest = sha256(after)
  const authorization = sha256(JSON.stringify([
    workbench.store.directory, workbench.store.databaseId,
    data, path, file.dev.toString(), file.ino.toString(), file.mode.toString(),
    directory.dev.toString(), directory.ino.toString(), file.ctimeNs.toString(), beforeDigest, afterDigest,
    dshSessionId ?? null,
  ]))
  return {
    preview: { ...data, authorization, authorizedPath: path, before, after: text },
    parent, target, file, directory, original, after, beforeDigest, afterDigest,
  }
}

function recoveryEvidence(workbench: Workbench, record: ModelRow) {
  const receipt = editHistory(record)
  if (record.status !== 'recoveryRequired') return receipt
  try {
    const spec = workbench.spec(String(record.specId))
    const root = getRoot(workbench.project(String(spec.projectId)))
    if (spec.projectId === record.projectId && root === record.projectRoot &&
        gitCheckout(root).checkoutDigest === record.checkoutDigest) {
      const bytes = readLocal(projectFile(root, String(record.path)), limit)
      const observed = sha256(bytes)
      const disk = observed === record.beforeDigest ? 'before' : observed === record.afterDigest ? 'after' : 'different'
      return { ...receipt, disk: { status: disk, sha256: observed } }
    }
  } catch {
    // Keep the durable receipt available even when the selected checkout moved.
  }
  return { ...receipt, disk: { status: 'unavailable' } }
}

export function specEdit(workbench: Workbench, input: unknown, scopedVersion?: string) {
  const command = parseSpecEditInput(input)
  const store = workbench.store
  if (command.action === 'preview') return editBasis(workbench, command, scopedVersion).preview
  const { requestId, specId } = command
  const dshSessionId = command.dshSessionId ?? null
  if (dshSessionId && !validDshSessionId(dshSessionId, specId)) {
    throw new WorkbenchError('INVALID_INPUT', 'DSH 原生草稿会话与 Spec 不匹配。')
  }
  workbench.spec(specId)
  const previous = store.extensionById(recordKind, requestId)
  const legacy = store.extensionById('specFileEdit', requestId)
  const unaccepted = store.extensionById(unacceptedKind, requestId)
  if (store.extensionById(reviewKind, requestId)) {
    throw conflict('该请求标识已用于只读核对轮次。')
  }
  if (!dshSessionId && store.extensionById(proposalKind, requestId)) {
    throw conflict('该请求标识已用于 DSH 修改建议轮次。')
  }
  for (const item of [previous, legacy, unaccepted]) {
    if (item && (item.specId !== specId || (item.dshSessionId ?? null) !== dshSessionId)) {
      throw conflict('该请求标识已用于另一轮次。')
    }
  }
  if (command.action === 'resolve') {
    if (previous) return recoveryEvidence(workbench, previous)
    if (legacy) return editHistory(legacy)
    if (!unaccepted) store.saveExtension(unacceptedKind, requestId, { specId, dshSessionId })
    return { id: requestId, status: 'notAccepted', sessionId: dshSessionId }
  }
  if (unaccepted) throw conflict('该请求标识已核实为未受理。')
  const prior = previous ?? legacy
  if (prior) {
    if (prior.path !== command.path || prior.authorization !== command.authorization || prior.afterDigest !== sha256(command.text)) {
      throw conflict('该请求标识已绑定其他路径、授权或拟写内容。')
    }
    return previous ? recoveryEvidence(workbench, previous) : editHistory(prior)
  }
  const original = editBasis(workbench, command, scopedVersion)
  if (!sameSecret(command.authorization, original.preview.authorization)) {
    throw new WorkbenchError('CONCURRENT_CHANGE', '采用版本、检出或目标文件已变化，请重新预览和授权。', 409)
  }
  const { projectRoot, projectId, specDigest, checkout, checkoutDigest } = original.preview
  const filename = (path: string) => path.normalize('NFC').toLowerCase()
  for (const kind of [recordKind, 'specFileEdit']) {
    if (store.extensionRows(kind).some(item => item.status === 'recoveryRequired' &&
        filename(resolve(String(item.projectRoot), String(item.path))) === filename(original.target))) {
      throw new WorkbenchError('RECOVERY_REQUIRED', '此文件有上一轮写入待核对，请先查回原回执。', 409)
    }
  }
  const binding = require('../../../../build/Release/workbench_lock.node') as { replaceFile?: ReplaceFile }
  if (!binding.replaceFile) throw new WorkbenchError('NOT_READY', '随包的文件事务组件未就绪。', 503)
  const transactionId = newId()
  const temp = `.yss-workbench-edit-${transactionId}`
  const time = new Date().toISOString()
  const record: ModelRow = {
    id: requestId, specId, projectId, projectRoot, specDigest, checkout, checkoutDigest,
    path: command.path, authorization: command.authorization, before: original.preview.before, after: command.text,
    beforeDigest: original.beforeDigest, afterDigest: original.afterDigest, createdAt: time, updatedAt: time,
    transactionId, recoveryPath: join(original.parent, temp), status: 'recoveryRequired',
    ...(dshSessionId ? { dshSessionId } : {}),
  }
  store.saveExtension(recordKind, requestId, record)
  let matching = false
  try { matching = editBasis(workbench, command, scopedVersion).preview.authorization === command.authorization } catch {
    // A failed recheck has not touched the project file.
  }
  store.assertCurrent()
  const state = matching ? binding.replaceFile(
    original.parent, basename(original.target), temp, original.directory.dev, original.directory.ino,
    original.file.dev, original.file.ino, Number(original.file.mode), original.file.ctimeNs, original.original, original.after,
  ) : 'changed'
  if (state === 'recoveryRequired') return recoveryEvidence(workbench, record)
  const finishedAt = new Date().toISOString()
  const result = { ...record, updatedAt: finishedAt, status: state === 'completed' ? 'completed' : 'stopped',
    recordedAt: state === 'completed' ? finishedAt : null }
  store.saveExtension(recordKind, requestId, result)
  if (state === 'changed') throw new WorkbenchError('CONCURRENT_CHANGE', '目标在写入前发生变化，请核对原轮后重新授权。', 409)
  return editHistory(result)
}

const draftLinkInput = z.object({
  specId: opaqueId,
  specDigest: digest,
  checkoutDigest: digest,
  sessionId: z.string().min(1).max(250).nullable().optional(),
}).strict()

export function dshDraftLinks(workbench: Workbench, input: unknown) {
  const parsed = draftLinkInput.parse(input)
  const current = specCheckout(workbench, parsed.specId)
  if (current.specDigest !== parsed.specDigest || current.checkoutDigest !== parsed.checkoutDigest) {
    throw conflict('Spec 采用版本或检出已变化，请重新核对原生草稿。')
  }
  const store = workbench.store
  if (parsed.sessionId) {
    if (!validDshSessionId(parsed.sessionId, parsed.specId)) {
      throw new WorkbenchError('INVALID_INPUT', 'DSH 原生草稿会话与 Spec 不匹配。')
    }
    const existing = store.extensionById(draftLinkKind, parsed.sessionId)
    if (existing) {
      if (existing.specId !== parsed.specId || existing.specDigest !== parsed.specDigest
        || existing.checkoutDigest !== parsed.checkoutDigest || existing.sessionId !== parsed.sessionId) {
        throw conflict('该原生草稿已关联其他检出。')
      }
    } else {
      store.saveExtension(draftLinkKind, parsed.sessionId, {
        specId: parsed.specId,
        specDigest: parsed.specDigest,
        checkoutDigest: parsed.checkoutDigest,
        sessionId: parsed.sessionId,
      })
    }
    return { sessionIds: [parsed.sessionId] }
  }
  const sessions: string[] = []
  for (const saved of store.extensionRows(draftLinkKind)) {
    if (saved.specId === parsed.specId
      && saved.specDigest === parsed.specDigest
      && saved.checkoutDigest === parsed.checkoutDigest
      && typeof saved.sessionId === 'string'
      && validDshSessionId(saved.sessionId, parsed.specId)) {
      sessions.push(saved.sessionId)
    }
  }
  return { sessionIds: sessions }
}

const reviewShape = {
  specId: opaqueId,
  requestId: identifier,
  specDigest: digest,
  checkoutDigest: digest,
  dshSessionId: z.string().min(1).max(250).nullable().optional(),
}

function parseSpecReviewInput(input: unknown) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new WorkbenchError('INVALID_INPUT', 'Spec 只读核对请求格式无效。', 400)
  }
  assertMandatorySecurityConstraints(
    input as Record<string, unknown>,
    ['specId', 'requestId', 'specDigest', 'checkoutDigest'],
    'Spec 只读核对',
  )
  return parseSecurityConstraintObject(reviewShape, input, 'Spec 只读核对')
}

function reviewHistory(receipt: ModelRow) {
  const checkout = receipt.checkout as ModelRow
  return {
    id: receipt.id,
    runId: receipt.id,
    specDigest: checkout.specDigest,
    host: receipt.dshSessionId ? 'dsh-desktop' : 'yss-cli',
    status: 'completed',
    updatedAt: receipt.createdAt,
    mode: 'readOnly',
    sessionId: receipt.dshSessionId ?? null,
    projectRoot: checkout.projectRoot,
    checkout: checkout.checkout,
    checkoutDigest: checkout.checkoutDigest,
    writes: { items: [], truncated: false },
  }
}

export function specReview(workbench: Workbench, input: unknown) {
  const parsed = parseSpecReviewInput(input)
  const dshSessionId = parsed.dshSessionId ?? null
  if (dshSessionId && !validDshSessionId(dshSessionId, parsed.specId)) {
    throw new WorkbenchError('INVALID_INPUT', 'DSH 原生草稿会话与 Spec 不匹配。')
  }
  const store = workbench.store
  const existing = store.extensionById(reviewKind, parsed.requestId)
  if (existing) {
    const checkout = existing.checkout as ModelRow | undefined
    if (existing.specId !== parsed.specId
      || (existing.dshSessionId ?? null) !== dshSessionId
      || checkout?.specDigest !== parsed.specDigest
      || checkout?.checkoutDigest !== parsed.checkoutDigest) {
      throw conflict('请求 ID 已绑定其他轮次。')
    }
    return reviewHistory(existing)
  }
  if (store.extensionById(recordKind, parsed.requestId)
    || store.extensionById('specFileEdit', parsed.requestId)
    || store.extensionById(unacceptedKind, parsed.requestId)
    || store.extensionById(proposalKind, parsed.requestId)) {
    throw conflict('请求 ID 已绑定编辑轮次。')
  }
  const checkout = specCheckout(workbench, parsed.specId)
  if (checkout.specDigest !== parsed.specDigest || checkout.checkoutDigest !== parsed.checkoutDigest) {
    throw new WorkbenchError('CONCURRENT_CHANGE', '采用版本或检出已变化，请重新核对。', 409)
  }
  const receipt: ModelRow = {
    id: parsed.requestId,
    specId: parsed.specId,
    dshSessionId,
    createdAt: new Date().toISOString(),
    checkout,
  }
  store.saveExtension(reviewKind, parsed.requestId, receipt)
  return reviewHistory(receipt)
}

const proposalBasisShape = {
  specId: opaqueId,
  sessionId: z.string().min(1).max(250),
  requestId: identifier,
  specDigest: digest,
  checkoutDigest: digest,
}
const proposalBasis = z.object(proposalBasisShape)

const proposalOpTargetShape = { action: z.literal('target'), path: z.string().min(1).max(1024) }
const proposalOpStartShape = { action: z.literal('start'), path: z.string().min(1).max(1024), baseline: digest }
const patchShape=z.object({path:z.string().min(1).max(1024),before:z.string().min(1),after:z.string()}).strict()
const proposalOpCompleteShape = { action: z.literal('complete'), replacement: z.string().optional(), patches:z.array(patchShape).min(1).max(128).optional() }
const proposalOpFailedShape = { action: z.literal('failed') }
const proposalOpStatusShape = { action: z.literal('status') }
const proposalOpPreviewShape = { action: z.literal('preview') }
const proposalOpCancelShape = { action: z.literal('cancel') }
const proposalOpApplyShape = { action: z.literal('apply'), authorization: digest }

type ProposalBasis = z.infer<typeof proposalBasis>

function parseProposalRequest(input: unknown) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new WorkbenchError('INVALID_INPUT', 'DSH 修改建议请求格式无效。', 400)
  }
  const raw = input as Record<string, unknown>
  assertMandatorySecurityConstraints(raw, ['basis', 'operation'], 'DSH 修改建议')
  parseSecurityConstraintObject({ basis: z.unknown(), operation: z.unknown() }, input, 'DSH 修改建议')
  if (!raw.basis || typeof raw.basis !== 'object' || Array.isArray(raw.basis)) {
    throw new WorkbenchError('INVALID_INPUT', 'DSH 修改建议 basis 格式无效。', 400)
  }
  assertMandatorySecurityConstraints(
    raw.basis as Record<string, unknown>,
    ['specId', 'sessionId', 'requestId', 'specDigest', 'checkoutDigest'],
    'DSH 修改建议基线',
  )
  const basis = parseSecurityConstraintObject(proposalBasisShape, raw.basis, 'DSH 修改建议基线')
  if (!raw.operation || typeof raw.operation !== 'object' || Array.isArray(raw.operation)) {
    throw new WorkbenchError('INVALID_INPUT', 'DSH 修改建议 operation 格式无效。', 400)
  }
  const rawOp = raw.operation as Record<string, unknown>
  assertMandatorySecurityConstraints(rawOp, ['action'], 'DSH 修改建议动作')
  let operation:
    | z.infer<z.ZodObject<typeof proposalOpTargetShape>>
    | z.infer<z.ZodObject<typeof proposalOpStartShape>>
    | z.infer<z.ZodObject<typeof proposalOpCompleteShape>>
    | z.infer<z.ZodObject<typeof proposalOpFailedShape>>
    | z.infer<z.ZodObject<typeof proposalOpStatusShape>>
    | z.infer<z.ZodObject<typeof proposalOpPreviewShape>>
    | z.infer<z.ZodObject<typeof proposalOpCancelShape>>
    | z.infer<z.ZodObject<typeof proposalOpApplyShape>>
  switch (rawOp.action) {
    case 'target':
      assertMandatorySecurityConstraints(rawOp, ['path'], 'DSH 修改建议目标')
      operation = parseSecurityConstraintObject(proposalOpTargetShape, rawOp, 'DSH 修改建议目标')
      break
    case 'start':
      assertMandatorySecurityConstraints(rawOp, ['path', 'baseline'], 'DSH 修改建议启动')
      operation = parseSecurityConstraintObject(proposalOpStartShape, rawOp, 'DSH 修改建议启动')
      break
    case 'complete':
      if ((rawOp.replacement===undefined)===(rawOp.patches===undefined)) throw conflict('每轮只能提交一种文件建议。')
      operation = parseSecurityConstraintObject(proposalOpCompleteShape, rawOp, 'DSH 修改建议完成')
      break
    case 'failed':
      operation = parseSecurityConstraintObject(proposalOpFailedShape, rawOp, 'DSH 修改建议失败')
      break
    case 'status':
      operation = parseSecurityConstraintObject(proposalOpStatusShape, rawOp, 'DSH 修改建议状态')
      break
    case 'preview':
      operation = parseSecurityConstraintObject(proposalOpPreviewShape, rawOp, 'DSH 修改建议预览')
      break
    case 'cancel':
      operation = parseSecurityConstraintObject(proposalOpCancelShape, rawOp, 'DSH 修改建议取消')
      break
    case 'apply':
      assertMandatorySecurityConstraints(rawOp, ['authorization'], 'DSH 修改建议落盘')
      operation = parseSecurityConstraintObject(proposalOpApplyShape, rawOp, 'DSH 修改建议落盘')
      break
    default:
      throw new WorkbenchError('INVALID_INPUT', '未知的 DSH 修改建议操作。', 400)
  }
  return { basis, operation }
}

function proposalHistory(proposal: ModelRow) {
  const basis = proposal.basis as ModelRow
  return {
    id: basis.requestId,
    sessionId: basis.sessionId,
    host: 'dsh',
    specDigest: basis.specDigest,
    checkoutDigest: basis.checkoutDigest,
    status: proposal.status,
    authorizedPath: proposal.path,
    createdAt: proposal.createdAt,
    updatedAt: proposal.updatedAt,
    writes: { items: [], truncated: false },
  }
}

function sameBasis(stored: ModelRow, incoming: ProposalBasis): boolean {
  return stored.specId === incoming.specId
    && stored.sessionId === incoming.sessionId
    && stored.requestId === incoming.requestId
    && stored.specDigest === incoming.specDigest
    && stored.checkoutDigest === incoming.checkoutDigest
}

function fileTarget(workbench: Workbench, basis: ProposalBasis, path: string) {
  const proofText = `YSS proposal baseline ${basis.requestId}`
  const { preview } = editBasis(workbench, {
    specId: basis.specId,
    path,
    text: proofText,
    dshSessionId: basis.sessionId,
  })
  if (preview.specDigest !== basis.specDigest || preview.checkoutDigest !== basis.checkoutDigest) {
    throw conflict('采用版本或检出已变化，请重新核对目标文件。')
  }
  return { path, before: preview.before, baseline: preview.authorization }
}

function proposalTarget(w:Workbench,basis:ProposalBasis,selection:string) {
  const entries=selection.trim().split(/\r?\n/)
  if(entries.length>12) throw conflict('一轮最多选择 12 份文件。')
  const paths=new Set<string>()
  const files=entries.map(line=>{
    const match=/^(.+?)#L([1-9]\d*)(?:-L?([1-9]\d*))?$/.exec(line)
    const path=match?.[1]??line
    const key=path.toLowerCase().normalize('NFC')
    if(paths.has(key) || /(?:^|\/)(?:dist|node_modules)\//i.test(path) || /\.html?$/i.test(path))
      throw conflict('请选择互不重复的正文、交互说明或原型源码，不能直接编辑生成结果。')
    paths.add(key)
    const target=fileTarget(w,basis,path)
    let before=target.before
    if(match) {
      const lines=before.split('\n')
      const start=Number(match[2]),end=Number(match[3]??match[2])
      if(start>end || end>lines.length) throw conflict('选定行号超出文件范围。')
      before=lines.slice(start-1,end).join('\n')
    }
    return {...target,before}
  })
  const before=files.length===1?files[0].before:JSON.stringify(files.map(({path,before})=>({path,before})),null,2)
  if(Buffer.byteLength(before)>192*1024) throw conflict('选入片段超过 192 KiB。可在文件名后加 #L10-L50 仅发送相关行。')
  const baseline=sha256(JSON.stringify([selection,files.map(f=>f.baseline)]))
  return {path:selection,before,baseline,files}
}

type ProposalFile={path:string,authorization:string,requestId:string,afterDigest:string,beforeDigest:string}
function proposedFiles(w:Workbench,basis:ProposalBasis,prior:ModelRow) {
  const selected=proposalTarget(w,basis,String(prior.path))
  if(selected.baseline!==prior.baseline) throw conflict('文件或检出已变化，请重新核对差异。')
  const patches=z.array(patchShape).parse(prior.patches)
  if(patches.some(p=>!selected.files.some(f=>f.path===p.path && f.before.includes(p.before)))) throw conflict('修改建议超出了已选文件或片段。')
  const files:ProposalFile[]=[]
  for(const {path} of selected.files) {
    const items=patches.filter(p=>p.path===path)
    if(!items.length) continue
    const original=fileTarget(w,basis,path).before
    const edits=items.map(p=>({...p,start:original.indexOf(p.before)})).sort((a,b)=>b.start-a.start)
    let text=original, boundary=text.length
    for(const edit of edits) {
      if(edit.start<0 || original.indexOf(edit.before,edit.start+1)!==-1 || edit.start+edit.before.length>boundary)
        throw conflict('建议片段重复、重叠或无法定位。请使用唯一原文。')
      text=text.slice(0,edit.start)+edit.after+text.slice(edit.start+edit.before.length)
      boundary=edit.start
    }
    const preview=editBasis(w,{specId:basis.specId,path,text,dshSessionId:basis.sessionId}).preview
    if(preview.before!==original || preview.checkoutDigest!==basis.checkoutDigest || preview.specDigest!==basis.specDigest)
      throw conflict('核对文件时检出或内容已变化。')
    files.push({path,authorization:preview.authorization,requestId:'dsh-file-'+sha256(JSON.stringify([basis,path])),
      beforeDigest:sha256(original),afterDigest:sha256(text)})
  }
  const checkout=specCheckout(w,basis.specId)
  return {files,preview:{authorizedPath:files.map(f=>f.path).join('、'),specDigest:basis.specDigest,checkout:checkout.checkout,
    authorization:sha256(JSON.stringify([basis,files,patches])),patches}}
}

// An earlier file in a group can legitimately make the working tree differ from
// the adopted snapshot. Check the actual adoption and checkout, then each receipt.
function proposalCheckout(w: Workbench, basis: ProposalBasis) {
  const spec = w.spec(basis.specId)
  const current = scopedCheckout(w, basis.specId, basis.specDigest)
  const ctx = w.specLedgerContext(spec, current.projectRoot)
  const version = scopeHead(w, spec)?.version ?? ctx.confirmations.at(-1)?.artifactDigest
  if (version !== basis.specDigest || current.checkoutDigest !== basis.checkoutDigest ||
      ctx.renameChain.ambiguous || ctx.anomalies.length) throw conflict('原采用版本或工程已变化，请核对原回执。')
  return current
}

function finishProposed(w:Workbench,basis:ProposalBasis,prior:ModelRow,authorization:string) {
  const store=w.store
  const patches=z.array(patchShape).parse(prior.patches)
  let record=prior
  if(prior.status==='proposed') {
    const {files,preview}=proposedFiles(w,basis,prior)
    if(preview.authorization!==authorization) throw conflict('整组差异已改变，未写入。')
    record={...prior,status:'applying',files,authorization}
    store.saveExtension(proposalKind,basis.requestId,record)
  }
  if(record.authorization!==authorization) throw conflict('原建议授权不匹配。')
  const files=record.files as ProposalFile[]
  const writes:unknown[]=[]
  for(const f of files) {
    const checkout = proposalCheckout(w, basis)
    const current=readLocal(projectFile(checkout.projectRoot,f.path),limit)
    const previous=store.extensionById(recordKind,f.requestId)
    if (previous?.status === 'completed') {
      if (previous.authorization !== f.authorization || sha256(current) !== f.afterDigest)
        throw conflict('已写入的文件有后续变化，保留后续编辑。')
      writes.push(...editHistory(previous).writes.items)
      continue
    }
    if(sha256(current)!==f.beforeDigest) throw conflict('文件在写入期间发生变化，请核对已完成部分。')
    const original=current.toString('utf8')
    const edits=patches.filter(p=>p.path===f.path).map(p=>({...p,start:original.indexOf(p.before)})).sort((a,b)=>b.start-a.start)
    const text=edits.reduce((result,e)=>result.slice(0,e.start)+e.after+result.slice(e.start+e.before.length),original)
    if(sha256(text)!==f.afterDigest) throw conflict('建议内容与授权不一致。')
    const result=specEdit(w,{specId:basis.specId,path:f.path,requestId:f.requestId,authorization:f.authorization,
      text,dshSessionId:basis.sessionId,action:'execute'},basis.specDigest)
    if(!('writes' in result) || result.status!=='completed') throw conflict('写入中断，请先核实原回执。')
    writes.push(...result.writes.items)
  }
  const completed={...record,updatedAt:new Date().toISOString(),status:'completed'}
  store.saveExtension(proposalKind,basis.requestId,completed)
  return {...proposalHistory(completed),writes:{items:writes,truncated:false}}
}

export function dshProposal(workbench: Workbench, input: unknown) {
  const { basis, operation } = parseProposalRequest(input)
  if (!basis.requestId.startsWith('dsh-edit-') || !validDshSessionId(basis.sessionId, basis.specId)) {
    throw new WorkbenchError('INVALID_INPUT', '修改建议的原生轮次无效。')
  }
  if (operation.action === 'target') {
    return proposalTarget(workbench, basis, operation.path)
  }
  const store = workbench.store
  const prior = store.extensionById(proposalKind, basis.requestId)
  if (prior && !sameBasis(prior.basis as ModelRow, basis)) {
    throw conflict('该轮绑定了不同的会话或检出。')
  }
  if (operation.action === 'start') {
    if (prior) {
      if (prior.path !== operation.path || prior.baseline !== operation.baseline) {
        throw conflict('该轮已绑定另一份发送范围。')
      }
      return { dispatch: false, round: proposalHistory(prior) }
    }
    if (store.extensionById(recordKind, basis.requestId)
      || store.extensionById('specFileEdit', basis.requestId)
      || store.extensionById(reviewKind, basis.requestId)
      || store.extensionById(unacceptedKind, basis.requestId)) {
      throw conflict('该轮已受理过其他操作。')
    }
    for (const other of store.extensionRows(proposalKind)) {
      const otherBasis = other.basis as ModelRow
      if (otherBasis.sessionId === basis.sessionId
        && (other.status === 'generating' || other.status === 'proposed' || other.status==='applying')
        && !store.extensionById(recordKind, String(otherBasis.requestId))
        && !store.extensionById('specFileEdit', String(otherBasis.requestId))) {
        throw conflict('该会话已有待核对的修改建议。')
      }
    }
    const current = proposalTarget(workbench, basis, operation.path)
    if (current.baseline !== operation.baseline) {
      throw conflict('文件自核对后已变化，请重新核对发送范围。')
    }
    const now = new Date().toISOString()
    const record: ModelRow = {
      basis,
      path: operation.path,
      baseline: operation.baseline,
      status: 'generating',
      createdAt: now,
      updatedAt: now,
      replacement: null,
    }
    store.saveExtension(proposalKind, basis.requestId, record)
    return { dispatch: true, round: proposalHistory(record), before: current.before }
  }
  if (!prior) throw new WorkbenchError('NOT_FOUND', '原修改建议尚未受理。', 404)
  const existingEdit = store.extensionById(recordKind, basis.requestId) ?? store.extensionById('specFileEdit', basis.requestId)
  if (existingEdit) {
    if (operation.action === 'status' || operation.action === 'apply') {
      return existingEdit.status === 'recoveryRequired' && store.extensionById(recordKind, basis.requestId)
        ? recoveryEvidence(workbench, existingEdit)
        : editHistory(existingEdit)
    }
    throw conflict('原轮已有实际结果，请查阅回执。')
  }
  const save = (next: ModelRow) => {
    const updated = { ...next, updatedAt: new Date().toISOString() }
    store.saveExtension(proposalKind, basis.requestId, updated)
    return proposalHistory(updated)
  }
  if (operation.action === 'status') {
    let recovery
    if (prior.status === 'applying') {
      try {
        const { projectRoot, specDigest, checkoutDigest } = proposalCheckout(workbench, basis)
        recovery = { projectRoot, specDigest, checkoutDigest }
      } catch { /* Keep original file receipts readable after a checkout change. */ }
    }
    return { ...proposalHistory(prior), recovery, files: (prior.files as ProposalFile[] | undefined)?.map(f => ({
      path: f.path, status: store.extensionById(recordKind, f.requestId)?.status ?? 'pending',
    })) }
  }
  if (operation.action==='apply' && prior.status==='completed' && operation.authorization===prior.authorization) return proposalHistory(prior)
  if (operation.action==='apply' && prior.status==='applying') return finishProposed(workbench,basis,prior,operation.authorization)
  if (operation.action==='preview' && prior.status==='applying') return {authorization:prior.authorization,
    patches:prior.patches,authorizedPath:prior.path,specDigest:basis.specDigest,checkout:proposalCheckout(workbench, basis).checkout}
  if (operation.action === 'complete' && prior.status === 'generating') {
    if(operation.patches) {
      if(Buffer.byteLength(JSON.stringify(operation.patches))>192*1024) throw conflict('补丁已超过发送范围。')
      proposedFiles(workbench,basis,{...prior,patches:operation.patches})
      return save({...prior,patches:operation.patches,status:'proposed'})
    }
    if(!operation.replacement || /[\r\n]|#L\d/.test(String(prior.path))) throw conflict('多个文件或局部修改需要逐项核对片段。')
    if (Buffer.byteLength(operation.replacement) > limit || operation.replacement.includes('\0')) {
      throw new WorkbenchError('INVALID_INPUT', '模型建议超过支持的文本范围。')
    }
    return save({ ...prior, replacement: operation.replacement, status: 'proposed' })
  }
  if (operation.action === 'failed' && prior.status === 'generating') {
    return save({ ...prior, status: 'failed' })
  }
  if (operation.action === 'cancel' && (prior.status === 'generating' || prior.status === 'proposed')) {
    return save({ ...prior, status: 'canceled', replacement: null, patches:undefined })
  }
  if ((operation.action === 'preview' || operation.action === 'apply') && prior.status === 'proposed') {
    if(prior.patches) return operation.action==='apply' ? finishProposed(workbench,basis,prior,operation.authorization)
      : proposedFiles(workbench,basis,prior).preview
    if (typeof prior.replacement !== 'string') {
      throw new WorkbenchError('INVALID_INPUT', '原轮缺少可核对的文本建议。')
    }
    const path = String(prior.path)
    const current = proposalTarget(workbench, basis, path)
    if (current.baseline !== prior.baseline) {
      throw conflict('生成建议后文件或检出已变化，请重新开始一轮。')
    }
    if (operation.action === 'apply') {
      return specEdit(workbench, {
        action: 'execute',
        specId: basis.specId,
        path,
        text: prior.replacement,
        requestId: basis.requestId,
        authorization: operation.authorization,
        dshSessionId: basis.sessionId,
      })
    }
    return editBasis(workbench, {
      specId: basis.specId,
      path,
      text: prior.replacement,
      dshSessionId: basis.sessionId,
    }).preview
  }
  throw conflict('该原轮目前不接受此操作，请核对建议或回执状态。')
}
