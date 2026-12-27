import { createHash } from 'node:crypto'
import {
  chmodSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, writeFileSync,
} from 'node:fs'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { gunzipSync, gzipSync } from 'node:zlib'
import { z } from 'zod'
import { dataDirectory, inside, missing, publishPrivateFile, readLocal, syncDirectory } from '../app-paths.js'
import { digest, identifier, sha256, WorkbenchError } from '../../protocol.js'
import { assertMandatorySecurityConstraints, parseSecurityConstraintObject } from '../../protocol/wire.js'
import { newId, parseJson, type ModelRow, type WorkbenchStore } from '../../store.js'

const ACTIVE_JOB_STATUSES = new Set(['running', 'preparing', 'waitingInput', 'canceling', 'queued', 'dispatching'])
const UNBACKED_LEASE_KINDS = ['piCommandRecovery', 'grokCleanupLease', 'idleAcpLease'] as const
const DATABASE_NAME = 'workbench.sqlite3'
const MARKER_NAME = 'state.json'
const MANIFEST_NAME = 'manifest.json'
const MAX_ARCHIVE_BYTES = 512 * 1024 * 1024

const backupRequestShape = {
  targetPath: z.string().min(1).max(4096),
  requestId: z.string().min(1).max(128),
}

const mappingSchema = z.object({
  projectId: identifier,
  rootPath: z.string().min(1).max(4096),
  verified: z.boolean().optional().default(false),
})

const restorePreviewSchema = z.object({
  archivePath: z.string().min(1).max(4096),
  archiveDigest: digest.optional(),
  targetPath: z.string().min(1).max(4096).optional(),
  mappings: z.array(mappingSchema).optional().default([]),
})

const restoreExecuteShape = {
  archivePath: z.string().min(1).max(4096),
  targetPath: z.string().min(1).max(4096),
  requestId: z.string().min(1).max(128),
  archiveDigest: digest.optional(),
  checkedDigest: digest.optional(),
  mappings: z.array(mappingSchema).optional().default([]),
}

const storageMaintainReclaimShape = {
  action: z.literal('reclaim'),
  previewDigest: digest,
  compact: z.boolean().optional().default(false),
  requestId: z.string().min(1).max(128),
}

const storageMaintainArchiveShape = {
  action: z.literal('archive'),
  before: z.iso.date(),
  archivePath: z.string().min(1).max(4096),
  previewDigest: digest,
  compact: z.boolean().optional().default(false),
  requestId: z.string().min(1).max(128),
}

function parseStorageMaintainInput(body: unknown) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new WorkbenchError('INVALID_INPUT', '存储维护请求格式无效。', 400)
  }
  const raw = body as Record<string, unknown>
  assertMandatorySecurityConstraints(raw, ['action', 'previewDigest', 'requestId'], '存储维护')
  if (raw.action === 'reclaim') {
    return parseSecurityConstraintObject(storageMaintainReclaimShape, body, '存储空间回收')
  }
  if (raw.action === 'archive') {
    assertMandatorySecurityConstraints(raw, ['before', 'archivePath'], '存储历史归档')
    return parseSecurityConstraintObject(storageMaintainArchiveShape, body, '存储历史归档')
  }
  throw new WorkbenchError('INVALID_INPUT', '未知的存储维护动作。', 400)
}

const manifestSchema = z.object({
  schemaVersion: z.number().int().positive(),
  createdAt: z.string().min(1),
  revision: z.number().int().nonnegative(),
  userVersion: z.number().int().min(1).max(5).optional(),
  files: z.record(z.string(), z.object({
    sha256: digest,
    size: z.number().int().nonnegative(),
  })),
  origin: z.object({
    platform: z.string(),
    version: z.string(),
    projects: z.record(z.string(), z.object({
      repository: z.object({ identity: z.string(), subpath: z.string() }).nullable().optional(),
      commit: z.string().nullable().optional(),
    })).optional().default({}),
  }).nullable().optional(),
})

type BackupManifest = z.infer<typeof manifestSchema>

function packTar(entries: Array<{ name: string, data: Buffer }>): Buffer {
  const blocks: Buffer[] = []
  const nowSec = Math.floor(Date.now() / 1000)
  for (const entry of entries) {
    if (entry.name.includes('/') || entry.name.includes('..') || Buffer.byteLength(entry.name) > 99) {
      throw new WorkbenchError('UNSAFE_PATH', `备份归档文件名非法：${entry.name}`)
    }
    const header = Buffer.alloc(512, 0)
    header.write(entry.name, 0, 100, 'utf8')
    header.write('0000600\0', 100, 8, 'ascii')
    header.write('0000000\0', 108, 8, 'ascii')
    header.write('0000000\0', 116, 8, 'ascii')
    header.write(entry.data.length.toString(8).padStart(11, '0') + '\0', 124, 12, 'ascii')
    header.write(nowSec.toString(8).padStart(11, '0') + '\0', 136, 12, 'ascii')
    header.write('        ', 148, 8, 'ascii')
    header.write('0', 156, 1, 'ascii')
    header.write('ustar\0', 257, 6, 'ascii')
    header.write('00', 263, 2, 'ascii')
    let sum = 0
    for (let i = 0; i < 512; i++) sum += header[i]!
    header.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii')
    blocks.push(header)
    blocks.push(entry.data)
    const pad = (512 - (entry.data.length % 512)) % 512
    if (pad > 0) blocks.push(Buffer.alloc(pad, 0))
  }
  blocks.push(Buffer.alloc(1024, 0))
  return Buffer.concat(blocks)
}

function unpackTar(tar: Buffer): Map<string, Buffer> {
  const files = new Map<string, Buffer>()
  let offset = 0
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512)
    if (header.every(byte => byte === 0)) break
    const rawName = header.subarray(0, 100).toString('utf8').replace(/\0.*$/, '')
    const rawPrefix = header.subarray(345, 500).toString('utf8').replace(/\0.*$/, '')
    const name = rawPrefix ? `${rawPrefix}/${rawName}` : rawName
    const typeFlag = header.subarray(156, 157).toString('ascii')
    const sizeText = header.subarray(124, 136).toString('ascii').replace(/\0.*$/, '').trim()
    const size = parseInt(sizeText || '0', 8)
    if (!Number.isSafeInteger(size) || size < 0 || offset + 512 + size > tar.length) {
      throw new WorkbenchError('UNSUPPORTED_FORMAT', '备份归档结构损坏。')
    }
    offset += 512
    const data = Buffer.from(tar.subarray(offset, offset + size))
    offset += Math.ceil(size / 512) * 512
    if (typeFlag === 'x' || typeFlag === 'g' || typeFlag === '5') continue
    if (typeFlag !== '0' && typeFlag !== '\0' && typeFlag !== '') {
      throw new WorkbenchError('UNSAFE_PATH', '备份归档包含不受支持的链接或特殊文件。')
    }
    const clean = name.replace(/^\.\//, '')
    if (!clean || clean.includes('/') || clean.includes('\\') || clean === '.' || clean === '..') {
      throw new WorkbenchError('UNSAFE_PATH', `备份归档条目路径非法：${name}`)
    }
    if (files.has(clean)) throw new WorkbenchError('UNSUPPORTED_FORMAT', `备份归档包含重复文件：${clean}`)
    files.set(clean, data)
  }
  return files
}

function projectRoots(store: WorkbenchStore): string[] {
  return store.rows('projects')
    .map(p => (typeof p.rootPath === 'string' ? p.rootPath : ''))
    .filter(p => p && isAbsolute(p))
}

function assertWritableOutputFile(store: WorkbenchStore, rawPath: string, label: string): string {
  if (!isAbsolute(rawPath)) throw new WorkbenchError('INVALID_INPUT', `${label}必须使用绝对路径。`)
  const normalized = resolve(rawPath)
  const parent = dataDirectory(dirname(normalized))
  const name = basename(normalized)
  if (!name) throw new WorkbenchError('INVALID_INPUT', `${label}缺少文件名。`)
  const target = join(parent, name)
  if (inside(store.directory, target) || inside(target, store.directory)) {
    throw new WorkbenchError('UNSAFE_PATH', `${label}必须位于工作台数据目录之外。`)
  }
  for (const root of projectRoots(store)) {
    const resolvedRoot = resolve(root)
    if (inside(resolvedRoot, target) || inside(target, resolvedRoot)) {
      throw new WorkbenchError('UNSAFE_PATH', `${label}不能位于已登记工程目录内。`)
    }
  }
  try {
    lstatSync(target)
    throw new WorkbenchError('CONFLICT', `${label}已存在，禁止覆盖。`, 409)
  } catch (cause) {
    if (!missing(cause)) throw cause
  }
  return target
}

function assertNoMaintenanceBlockers(store: WorkbenchStore, actionLabel: string): void {
  for (const kind of UNBACKED_LEASE_KINDS) {
    if (store.extensionRows(kind).length > 0) {
      throw new WorkbenchError(
        'RECOVERY_REQUIRED',
        `存在尚未核对的恢复暂存或进程租约（${kind}），无法执行${actionLabel}；请先处理恢复记录。`,
        409,
      )
    }
  }
  const activeJob = store.extensionRows('job').find(job => ACTIVE_JOB_STATUSES.has(String(job.status ?? '')))
  if (activeJob) {
    throw new WorkbenchError(
      'CONFLICT',
      `当前存在在途运行作业（${String(activeJob.id ?? '')}），无法执行${actionLabel}。`,
      409,
    )
  }
}

function recordLocalAdminJob(
  store: WorkbenchStore,
  input: { kind: string, title: string, result: ModelRow },
  receipt?: { key: string, fingerprint: string },
): ModelRow {
  const now = new Date().toISOString()
  const job: ModelRow = {
    id: newId(),
    kind: input.kind,
    title: input.title,
    status: 'completed',
    roots: [],
    createdAt: now,
    updatedAt: now,
    finishedAt: now,
    result: input.result,
    error: null,
  }
  return store.mutateExtension(() => {
    if (receipt) {
      const existing = store.findReceipt(receipt.key, receipt.fingerprint)
      if (existing) return { changed: false, result: existing }
    }
    store.writeExtension('job', String(job.id), job)
    if (receipt) {
      store.saveReceipt(receipt.key, receipt.fingerprint, job)
    }
    return { changed: true, result: job }
  })
}

export async function createBackupArchive(
  store: WorkbenchStore,
  buildVersion: string,
  body: unknown,
): Promise<ModelRow> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new WorkbenchError('INVALID_INPUT', '工作台备份请求格式无效。', 400)
  }
  assertMandatorySecurityConstraints(body as Record<string, unknown>, ['targetPath', 'requestId'], '工作台备份')
  const input = parseSecurityConstraintObject(backupRequestShape, body, '工作台备份')
  const receiptKey = `backup:${input.requestId}`
  const fingerprint = sha256(JSON.stringify({ kind: 'backup', targetPath: resolve(input.targetPath) }))
  const existing = store.findReceipt(receiptKey, fingerprint)
  if (existing) return existing

  assertNoMaintenanceBlockers(store, '备份')
  const targetPath = assertWritableOutputFile(store, input.targetPath, '备份文件')
  const result = await writeStandardArchive(store, buildVersion, targetPath)
  return recordLocalAdminJob(store, { kind: 'backup', title: '工作台容灾备份', result },
    { key: receiptKey, fingerprint })
}

async function writeStandardArchive(store: WorkbenchStore, buildVersion: string, targetPath: string, exclusive = false) {
  const stageDir = mkdtempSync(join(dirname(targetPath), '.yss-backup-stage-'))
  if (process.platform !== 'win32') chmodSync(stageDir, 0o700)
  try {
    const snapPath = join(stageDir, DATABASE_NAME)
    const snap = await store.exportSnapshot(snapPath)
    const dbBytes = readFileSync(snapPath)
    const stateBytes = readLocal(join(store.directory, MARKER_NAME), 64 * 1024)
    const entries: Array<{ name: string, data: Buffer }> = [
      { name: DATABASE_NAME, data: dbBytes },
      { name: MARKER_NAME, data: stateBytes },
    ]
    const files: BackupManifest['files'] = {
      [DATABASE_NAME]: { sha256: snap.sha256, size: snap.size },
      [MARKER_NAME]: { sha256: sha256(stateBytes), size: stateBytes.length },
    }
    const projectsOrigin: Record<string, { repository: null, commit: null }> = {}
    for (const p of store.rows('projects')) {
      projectsOrigin[String(p.id)] = { repository: null, commit: null }
    }
    const manifest: BackupManifest = {
      schemaVersion: 1,
      createdAt: new Date().toISOString(),
      revision: snap.revision,
      userVersion: snap.schemaVersion,
      files,
      origin: { platform: process.platform, version: buildVersion, projects: projectsOrigin },
    }
    const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2))
    entries.unshift({ name: MANIFEST_NAME, data: manifestBytes })
    const tarGz = gzipSync(packTar(entries))
    if (exclusive) {
      const staged = join(stageDir, 'backup.tar.gz')
      publishPrivateFile(staged, tarGz)
      linkSync(staged, targetPath)
      syncDirectory(dirname(targetPath))
    } else {
      publishPrivateFile(targetPath, tarGz)
    }
    return {
      archivePath: targetPath, archiveSha256: sha256(tarGz), archiveBytes: tarGz.length,
      revision: snap.revision, userVersion: snap.schemaVersion,
    }
  } finally {
    rmSync(stageDir, { recursive: true, force: true })
  }
}

export async function backupBeforePersonalMemory(store: WorkbenchStore, version: string) {
  assertNoMaintenanceBlockers(store, '记忆升级')
  const revision = store.revision()
  const directory = join(dirname(store.directory), basename(store.directory) + '-private-backups')
  if (projectRoots(store).some(root => inside(resolve(root), directory)))
    throw new WorkbenchError('UNSAFE_PATH', '升级备份目录不能位于工程内。')
  const folder = dataDirectory(directory, true)
  if (directory !== folder || (process.platform !== 'win32' && (lstatSync(folder).mode & 0o077)))
    throw new WorkbenchError('UNSAFE_PATH', '请将升级备份目录设为当前用户私有，且不要使用符号链接。')
  const key = sha256(JSON.stringify([store.databaseId, revision])).slice(0, 24)
  const prior = readdirSync(folder).find(name => name.startsWith('before-personal-memory-') && name.endsWith(`-${key}.tar.gz`))
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const archivePath = join(folder, prior ?? `before-personal-memory-${stamp}-${key}.tar.gz`)
  if (!prior) await writeStandardArchive(store, version, assertWritableOutputFile(store, archivePath, '记忆升级备份'), true)
  const info = lstatSync(archivePath)
  if (!info.isFile() || (process.platform !== 'win32' && (info.mode & 0o077)))
    throw new WorkbenchError('UNSAFE_PATH', '记忆升级备份必须是私有常规文件。')
  const opened = openAndVerifyArchive(archivePath)
  try {
    const { manifest, db, stateJson } = opened
    const personal = db.prepare("SELECT id, payload FROM workbench_records WHERE kind='botAssistantOptions' ORDER BY id").all()
    const current = store.extensionRowsRaw('botAssistantOptions')
    const id = db.prepare('SELECT database_id FROM workbench_meta WHERE id=1').get()?.database_id
    if (personal.length !== current.length || current.some((v, i) => v.id !== personal[i]?.id || v.rawPayload !== personal[i]?.payload)
      || id !== store.databaseId || manifest.revision !== revision || revision !== store.revision()
      || !stateJson.equals(readLocal(join(store.directory, MARKER_NAME), 64 * 1024))
      || !manifest.files[DATABASE_NAME] || !manifest.files[MARKER_NAME]
      || manifest.userVersion !== db.prepare('PRAGMA user_version').get()?.user_version)
      throw new WorkbenchError('RECOVERY_REQUIRED', '升级归档与当前数据库身份、版本或状态不一致。', 409)
    readArchiveSummary(db, manifest)
    assertNoMaintenanceBlockers(store, '记忆升级')
    return { revision, archivePath, archiveDigest: opened.archiveDigest, archiveSha256: sha256(readFileSync(archivePath)) }
  } finally {
    opened.db.close()
    rmSync(opened.stageDir, { recursive: true, force: true })
  }
}

function openAndVerifyArchive(archivePath: string): {
  stageDir: string
  manifest: BackupManifest
  archiveDigest: string
  db: DatabaseSync
  stateJson: Buffer
} {
  if (!isAbsolute(archivePath)) throw new WorkbenchError('INVALID_INPUT', '归档路径必须使用绝对路径。')
  const normalized = resolve(archivePath)
  const parent = dataDirectory(dirname(normalized))
  const fullPath = join(parent, basename(normalized))
  const stat = lstatSync(fullPath)
  if (!stat.isFile() || stat.size > MAX_ARCHIVE_BYTES) {
    throw new WorkbenchError('UNSAFE_PATH', '归档文件无效或超出大小限制。')
  }
  const raw = readFileSync(fullPath)
  let tar: Buffer
  try {
    tar = gunzipSync(raw)
  } catch {
    throw new WorkbenchError('UNSUPPORTED_FORMAT', '无法解压备份归档，文件可能已损坏。')
  }
  const files = unpackTar(tar)
  const manifestBytes = files.get(MANIFEST_NAME)
  if (!manifestBytes) throw new WorkbenchError('UNSUPPORTED_FORMAT', '备份归档缺少清单文件。')
  const manifest = manifestSchema.parse(parseJson(manifestBytes))
  for (const [name, expected] of Object.entries(manifest.files)) {
    const data = files.get(name)
    if (!data || data.length !== expected.size || sha256(data) !== expected.sha256) {
      throw new WorkbenchError('RECOVERY_REQUIRED', `备份归档文件校验失败：${name}`, 409)
    }
  }
  const dbBytes = files.get(DATABASE_NAME)
  const stateBytes = files.get(MARKER_NAME)
  if (!dbBytes || !stateBytes) {
    throw new WorkbenchError('UNSUPPORTED_FORMAT', '备份归档缺少数据库或状态标记文件。')
  }
  const stageDir = mkdtempSync(join(parent, '.yss-restore-stage-'))
  let db: DatabaseSync | undefined
  try {
    if (process.platform !== 'win32') chmodSync(stageDir, 0o700)
    const dbPath = join(stageDir, DATABASE_NAME)
    writeFileSync(dbPath, dbBytes, { mode: 0o600 })
    writeFileSync(join(stageDir, MARKER_NAME), stateBytes, { mode: 0o600 })
    for (const [name, data] of files.entries()) {
      if (name !== MANIFEST_NAME && name !== DATABASE_NAME && name !== MARKER_NAME) {
        writeFileSync(join(stageDir, name), data, { mode: 0o600 })
      }
    }
    db = new DatabaseSync(dbPath, { readOnly: false, enableForeignKeyConstraints: true })
    db.exec('PRAGMA trusted_schema=OFF')
    if (db.prepare('PRAGMA integrity_check(1)').get()?.integrity_check !== 'ok') {
      throw new WorkbenchError('RECOVERY_REQUIRED', '备份归档内数据库完整性校验失败。', 409)
    }
    const meta = db.prepare('SELECT revision FROM workbench_meta WHERE id=1').get() as { revision?: number } | undefined
    if (meta?.revision !== manifest.revision) {
      throw new WorkbenchError('UNSUPPORTED_FORMAT', '恢复状态版本与备份清单不一致。')
    }
    return {
      stageDir,
      manifest,
      archiveDigest: sha256(JSON.stringify(manifest)),
      db,
      stateJson: stateBytes,
    }
  } catch (err) {
    db?.close()
    rmSync(stageDir, { recursive: true, force: true })
    throw err
  }
}

function assertRestoreTargetDir(store: WorkbenchStore, rawTarget: string): string {
  if (!isAbsolute(rawTarget)) throw new WorkbenchError('INVALID_INPUT', '还原目标目录必须使用绝对路径。')
  const normalized = resolve(rawTarget)
  if (normalized === store.directory || inside(store.directory, normalized) || inside(normalized, store.directory)) {
    throw new WorkbenchError('CONFLICT', '禁止原地覆盖当前运行中的工作台数据目录，请选择新的空目录。', 409)
  }
  for (const root of projectRoots(store)) {
    const resolvedRoot = resolve(root)
    if (inside(resolvedRoot, normalized) || inside(normalized, resolvedRoot)) {
      throw new WorkbenchError('UNSAFE_PATH', '还原目标目录不能位于已登记工程目录内。')
    }
  }
  const parent = dataDirectory(dirname(normalized))
  const target = join(parent, basename(normalized))
  try {
    const info = lstatSync(target)
    if (!info.isDirectory()) throw new WorkbenchError('UNSAFE_PATH', '还原目标位置不是目录。')
    if (readdirSync(target).length > 0) {
      throw new WorkbenchError('CONFLICT', '还原目标必须是新目录或空目录，禁止覆盖已有数据。', 409)
    }
  } catch (cause) {
    if (!missing(cause)) throw cause
  }
  return target
}

function readArchiveSummary(db: DatabaseSync, manifest: BackupManifest) {
  const projects = db.prepare('SELECT payload FROM projects ORDER BY position').all()
    .map(r => parseJson(String(r.payload)) as ModelRow)
  const specs = db.prepare('SELECT payload FROM specs ORDER BY position').all()
    .map(r => parseJson(String(r.payload)) as ModelRow)
  const confirmations = db.prepare('SELECT COUNT(*) AS c FROM confirmations').get() as { c: number }
  const countKind = (kind: string) => {
    const row = db.prepare('SELECT COUNT(*) AS c FROM workbench_records WHERE kind=?').get(kind) as { c: number } | undefined
    return Number(row?.c ?? 0)
  }
  const originProjects = manifest.origin?.projects ?? {}
  return {
    specCount: specs.length,
    confirmationCount: Number(confirmations?.c ?? 0),
    lifecycleCounts: {
      goals: countKind('lifecycleGoal'),
      reports: countKind('lifecycleReport'),
      decisions: countKind('lifecycleDecision'),
    },
    projects: projects.map(project => {
      const id = String(project.id)
      const sourceRoot = String(project.rootPath ?? '')
      let suggestedRoot: string | null = null
      try {
        if (sourceRoot && isAbsolute(sourceRoot) && lstatSync(sourceRoot).isDirectory()) suggestedRoot = sourceRoot
      } catch { /* ignore */ }
      const originInfo = originProjects[id]
      return {
        id,
        name: String(project.name ?? id),
        sourceRoot,
        suggestedRoot,
        repository: originInfo?.repository ?? null,
        commit: originInfo?.commit ?? null,
        specPaths: specs.filter(s => String(s.projectId) === id).map(s => String(s.sourcePath ?? '')),
      }
    }),
  }
}

export function previewRestoreArchive(store: WorkbenchStore, body: unknown) {
  const input = restorePreviewSchema.parse(body)
  const opened = openAndVerifyArchive(input.archivePath)
  try {
    if (input.archiveDigest && input.archiveDigest !== opened.archiveDigest) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '归档在预检后发生变化，请重新预检。', 409)
    }
    const summary = readArchiveSummary(opened.db, opened.manifest)
    let checked: {
      digest: string
      projects: Array<{ projectId: string, rootPath: string, commit: string | null, versionDiffers: boolean }>
    } | null = null
    if (input.targetPath) {
      const target = assertRestoreTargetDir(store, input.targetPath)
      const mapped = summary.projects.map(p => {
        const override = input.mappings.find(m => m.projectId === p.id)
        const rootPath = override ? resolve(override.rootPath) : (p.suggestedRoot ?? p.sourceRoot)
        if (!rootPath || !isAbsolute(rootPath)) {
          throw new WorkbenchError('INVALID_INPUT', `工程 ${p.name} 缺少有效的还原映射路径。`)
        }
        return { projectId: p.id, rootPath, commit: p.commit, versionDiffers: false }
      })
      checked = {
        digest: sha256(JSON.stringify({ archiveDigest: opened.archiveDigest, target, projects: mapped })),
        projects: mapped,
      }
    }
    return {
      archiveDigest: opened.archiveDigest,
      createdAt: opened.manifest.createdAt,
      sourcePlatform: opened.manifest.origin?.platform ?? null,
      sourceVersion: opened.manifest.origin?.version ?? null,
      ...summary,
      checked,
    }
  } finally {
    opened.db.close()
    rmSync(opened.stageDir, { recursive: true, force: true })
  }
}

export function executeRestoreArchive(store: WorkbenchStore, body: unknown): ModelRow {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new WorkbenchError('INVALID_INPUT', '工作台还原请求格式无效。', 400)
  }
  assertMandatorySecurityConstraints(body as Record<string, unknown>, ['archivePath', 'targetPath', 'requestId'], '工作台还原')
  const input = parseSecurityConstraintObject(restoreExecuteShape, body, '工作台还原')
  const receiptKey = `restore:${input.requestId}`
  const fingerprint = sha256(JSON.stringify({
    kind: 'restore', archivePath: resolve(input.archivePath), targetPath: resolve(input.targetPath),
  }))
  const existing = store.findReceipt(receiptKey, fingerprint)
  if (existing) return existing

  assertNoMaintenanceBlockers(store, '还原')
  const target = assertRestoreTargetDir(store, input.targetPath)
  const opened = openAndVerifyArchive(input.archivePath)
  let moved = false
  try {
    if (input.archiveDigest && input.archiveDigest !== opened.archiveDigest) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '归档在预检后发生变化，请重新预检。', 409)
    }
    const summary = readArchiveSummary(opened.db, opened.manifest)
    const mapped = summary.projects.map(p => {
      const override = input.mappings.find(m => m.projectId === p.id)
      const rootPath = override ? resolve(override.rootPath) : (p.suggestedRoot ?? p.sourceRoot)
      if (!rootPath || !isAbsolute(rootPath)) {
        throw new WorkbenchError('INVALID_INPUT', `工程 ${p.name} 缺少有效的还原映射路径。`)
      }
      return { projectId: p.id, rootPath, commit: p.commit, versionDiffers: false }
    })
    const expectedChecked = sha256(JSON.stringify({ archiveDigest: opened.archiveDigest, target, projects: mapped }))
    if (input.checkedDigest && input.checkedDigest !== expectedChecked) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '还原预检映射已过期，请重新预检。', 409)
    }
    // Update mapped project paths & settle any non-terminal jobs to interrupted inside staged restored DB
    const now = new Date().toISOString()
    const mapById = new Map(mapped.map(m => [m.projectId, m.rootPath]))
    opened.db.exec('BEGIN IMMEDIATE')
    try {
      for (const row of opened.db.prepare('SELECT id, payload FROM projects').all()) {
        const proj = parseJson(String(row.payload)) as ModelRow
        const nextRoot = mapById.get(String(row.id))
        if (nextRoot && proj.rootPath !== nextRoot) {
          proj.rootPath = nextRoot
          opened.db.prepare('UPDATE projects SET payload=? WHERE id=?').run(JSON.stringify(proj), String(row.id))
        }
      }
      const hasRecords = opened.db.prepare("SELECT 1 FROM sqlite_schema WHERE name='workbench_records'").get()
      if (hasRecords) {
        for (const row of opened.db.prepare("SELECT id, payload FROM workbench_records WHERE kind='job'").all()) {
          const job = parseJson(String(row.payload)) as ModelRow
          const status = String(job.status ?? '')
          if (!['completed', 'failed', 'canceled', 'interrupted', 'stopped'].includes(status)) {
            job.status = 'interrupted'
            job.updatedAt = now
            job.restoredInterruptedAt = now
            opened.db.prepare("UPDATE workbench_records SET payload=? WHERE kind='job' AND id=?").run(JSON.stringify(job), String(row.id))
          }
        }
      }
      opened.db.exec('COMMIT')
    } catch (err) {
      if (opened.db.isTransaction) opened.db.exec('ROLLBACK')
      throw err
    }
    // Normalize state.json to active Node format matching restored databaseId
    const meta = opened.db.prepare('SELECT database_id FROM workbench_meta WHERE id=1').get() as { database_id: string }
    const parsedState = parseJson(opened.stateJson) as ModelRow
    if (parsedState.format !== 'yss.workbench.node') {
      publishPrivateFile(join(opened.stageDir, MARKER_NAME), JSON.stringify({
        format: 'yss.workbench.node',
        version: 1,
        phase: 'active',
        databaseId: meta.database_id,
      }))
    }
    opened.db.close()
    // Remove empty pre-existing target dir if present, then atomically rename staged dir into place
    try {
      if (lstatSync(target).isDirectory()) rmdirSync(target)
    } catch (cause) {
      if (!missing(cause)) throw cause
    }
    renameSync(opened.stageDir, target)
    moved = true
    return recordLocalAdminJob(
      store,
      {
        kind: 'restore',
        title: '工作台容灾还原',
        result: {
          archivePath: resolve(input.archivePath),
          targetPath: target,
          revision: opened.manifest.revision,
          projectCount: mapped.length,
        },
      },
      { key: receiptKey, fingerprint },
    )
  } finally {
    if (!moved) {
      try { opened.db.close() } catch { /* already closed */ }
      rmSync(opened.stageDir, { recursive: true, force: true })
    }
  }
}

export function executeStorageMaintenance(store: WorkbenchStore, body: unknown): ModelRow {
  const input = parseStorageMaintainInput(body)
  const receiptKey = `storage-maintain:${input.requestId}`
  const fingerprint = sha256(JSON.stringify({
    kind: 'storage-maintain',
    action: input.action,
    before: input.action === 'archive' ? input.before : null,
    archivePath: input.action === 'archive' ? resolve(input.archivePath) : null,
    compact: input.compact,
  }))
  const existing = store.findReceipt(receiptKey, fingerprint)
  if (existing) return existing

  assertNoMaintenanceBlockers(store, '存储维护')
  let cutoff: string | undefined
  let archiveTarget: string | undefined
  if (input.action === 'archive') {
    cutoff = `${input.before}T00:00:00Z`
    if (Date.parse(cutoff) > Date.now()) {
      throw new WorkbenchError('INVALID_INPUT', '归档日期不能晚于今天（UTC）。')
    }
    archiveTarget = assertWritableOutputFile(store, input.archivePath, '历史归档文件')
  }
  let archiveSha256: string | null = null
  const outcome = store.maintainStorage({
    cutoff,
    expectedDigest: input.previewDigest,
    compact: input.compact,
    onArchiveEvents: archiveTarget
      ? (events) => {
          const payload = Buffer.from(
            events.map(ev => JSON.stringify(ev)).join('\n') + (events.length ? '\n' : ''),
            'utf8',
          )
          publishPrivateFile(archiveTarget!, payload)
          const verified = readFileSync(archiveTarget!)
          archiveSha256 = sha256(verified)
          if (archiveSha256 !== sha256(payload)) {
            throw new WorkbenchError('IO', '历史归档文件写入校验失败，已中止删除。', 500)
          }
        }
      : undefined,
  })
  return recordLocalAdminJob(
    store,
    {
      kind: 'storageMaintenance',
      title: input.action === 'archive' ? '存储历史归档清理' : '存储空间回收',
      result: {
        action: input.action,
        ...outcome,
        ...(archiveTarget ? { archivePath: archiveTarget, archiveSha256 } : {}),
      },
    },
    { key: receiptKey, fingerprint },
  )
}
