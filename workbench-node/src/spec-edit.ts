import { execFileSync } from 'node:child_process'
import { accessSync, constants, lstatSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, join, resolve } from 'node:path'
import { z } from 'zod'
import { editHistory } from './history.js'
import { assertHomeWriteAllowed } from './home-maps.js'
import { inside, readLocal } from './paths.js'
import { digest, identifier, opaqueId, sameSecret, sha256, WorkbenchError } from './protocol.js'
import { newId, type ModelRow } from './store.js'
import { getRoot, projectFile, type Workbench } from './workbench.js'

const limit = 16 * 1024
const recordKind = 'nodeSpecEdit'
const unacceptedKind = 'specFileEditUnaccepted'
const edit = z.object({
  specId: opaqueId, path: z.string().min(1).max(1024),
  text: z.string().max(limit).refine(value => !value.includes('\0') && Buffer.byteLength(value) <= limit),
})
const request = z.discriminatedUnion('action', [
  edit.extend({ action: z.literal('preview') }).strict(),
  edit.extend({ action: z.literal('execute'), requestId: identifier, authorization: digest }).strict(),
  z.object({ action: z.literal('resolve'), specId: opaqueId, requestId: identifier }).strict(),
])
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

function checkoutBasis(workbench: Workbench, specId: string) {
  if (process.platform !== 'darwin' || process.arch !== 'arm64') {
    throw new WorkbenchError('NOT_IMPLEMENTED', '此候选仅在 Apple 芯片 macOS 支持本机检出及单文件事务。', 501)
  }
  const spec = workbench.spec(specId)
  const projectId = String(spec.projectId)
  const project = workbench.project(projectId)
  if (!spec.active || !project.active) throw conflict('规格或所属工程已停用。')
  const projectRoot = getRoot(project)
  const specDigest = workbench.adoptedVersion(spec, projectRoot)
  const { checkout, checkoutDigest, gitRoot } = gitCheckout(projectRoot)
  return {
    data: { specId, specDigest, projectId, projectRoot, sourcePath: spec.sourcePath, checkout, checkoutDigest },
    gitRoot,
  }
}

export function specCheckout(workbench: Workbench, specId: string) {
  return checkoutBasis(workbench, specId).data
}

function editBasis(workbench: Workbench, { specId, path, text }: z.infer<typeof edit>) {
  if (path.split('/').some(protectedName) || /[\x00-\x1f]/.test(path)) {
    throw new WorkbenchError('UNSAFE_PATH', '所选路径受保护。')
  }
  const { data, gitRoot } = checkoutBasis(workbench, specId)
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
  const original = readLocal(target, limit)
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

export function specEdit(workbench: Workbench, input: unknown) {
  const command = request.parse(input)
  const store = workbench.store
  if (command.action === 'preview') return editBasis(workbench, command).preview
  const { requestId, specId } = command
  workbench.spec(specId)
  const previous = store.extensionById(recordKind, requestId)
  const legacy = store.extensionById('specFileEdit', requestId)
  const unaccepted = store.extensionById(unacceptedKind, requestId)
  if (store.extensionById('specReadOnlyReview', requestId) || store.extensionById('specDshProposal', requestId)) {
    throw conflict('该请求标识已用于原工作台的轮次。')
  }
  for (const item of [previous, legacy, unaccepted]) {
    if (item && (item.specId !== specId || item.dshSessionId)) throw conflict('该请求标识已用于另一轮次。')
  }
  if (command.action === 'resolve') {
    if (previous) return recoveryEvidence(workbench, previous)
    if (legacy) return editHistory(legacy)
    if (!unaccepted) store.saveExtension(unacceptedKind, requestId, { specId, dshSessionId: null })
    return { id: requestId, status: 'notAccepted', sessionId: null }
  }
  if (unaccepted) throw conflict('该请求标识已核实为未受理。')
  const prior = previous ?? legacy
  if (prior) {
    if (prior.path !== command.path || prior.authorization !== command.authorization || prior.afterDigest !== sha256(command.text)) {
      throw conflict('该请求标识已绑定其他路径、授权或拟写内容。')
    }
    return previous ? recoveryEvidence(workbench, previous) : editHistory(prior)
  }
  const original = editBasis(workbench, command)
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
  const binding = require('../build/Release/workbench_lock.node') as { replaceFile?: ReplaceFile }
  if (!binding.replaceFile) throw new WorkbenchError('NOT_READY', '随包的文件事务组件未就绪。', 503)
  const transactionId = newId()
  const temp = `.yss-workbench-edit-${transactionId}`
  const time = new Date().toISOString()
  const record: ModelRow = {
    id: requestId, specId, projectId, projectRoot, specDigest, checkout, checkoutDigest,
    path: command.path, authorization: command.authorization, before: original.preview.before, after: command.text,
    beforeDigest: original.beforeDigest, afterDigest: original.afterDigest, createdAt: time, updatedAt: time,
    transactionId, recoveryPath: join(original.parent, temp), status: 'recoveryRequired',
  }
  store.saveExtension(recordKind, requestId, record)
  let matching = false
  try { matching = editBasis(workbench, command).preview.authorization === command.authorization } catch {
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
