import { assertGeneratedBaseline } from './project-initialization.js'
import { execFile } from 'node:child_process'
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { promisify } from 'node:util'
import { isProtectedFileName, normalizeRelativePath } from '../../../kernel/paths.js'
import { inside, missing } from '../../../kernel/app-paths.js'
import { sha256, WorkbenchError } from '../../../protocol.js'
import { newId } from '../../../store.js'

const execFileAsync = promisify(execFile)

export const WORKTREES_DIR = 'bot-delivery-worktrees'
export const MAX_WORKTREE_ENTRIES = 25_000
export const MAX_WORKTREE_DIFF_BYTES = 384 * 1024
export const MAX_DIFF_FILES = 160
const MAX_TEXT_PREVIEW_BYTES = 256 * 1024
const MAX_FROZEN_FILE_BYTES = 4 * 1024 * 1024
const MAX_FROZEN_TOTAL_BYTES = 32 * 1024 * 1024

export interface GitIdentity {
  volume: number
  index: number
}

export interface GitBaseline {
  head: string
  branch: string | null
  indexDigest: string
  gitDir: string
  gitDirIdentity: GitIdentity
  commonDir: string
  commonDirIdentity: GitIdentity
}

export interface PinnedCheckout {
  projectId: string
  rootPath: string
  gitRoot: string
  prefix: string
  expectedHead: string
  expectedBranch: string | null
  gitBaseline: GitBaseline
}

export interface DeliveryCandidate {
  [key: string]: unknown
  deliveryId: string
  key: string
  branch: string
  worktree: string
  gitRoot: string
  prefix: string
  baseHead: string
  revision: number
  createdAt: string
}

export interface CandidateFileChange {
  path: string
  kind: 'added' | 'modified' | 'removed' | 'renamed'
  additions: number
  deletions: number
  binary?: boolean
  previousPath?: string
  afterDigest?: string | null
  beforeMode?: number | null
  afterMode?: number | null
}

export interface CandidateDiffSummary {
  baseHead: string
  head: string
  clean: boolean
  truncated: boolean
  files: CandidateFileChange[]
  allFiles?: CandidateFileChange[]
  diff: string
  inventoryTruncated?: boolean
}

export interface LosslessFrozenArtifacts {
  losslessTreeOid: string
  patchBlobSha256: string
  patchByteLength: number
  fileBlobs: Map<string, { sha256: string, size: number }>
  blobs: Array<{ sha256: string, bytes: Uint8Array }>
}

export interface CandidateAuditResult {
  diff: CandidateDiffSummary
  stagedFiles: string[]
  unexpectedIgnoredFiles: string[]
  protectedFiles: string[]
  worktreeDigest: string
}

async function runGit(cwd: string, args: string[], timeoutMs = 15_000): Promise<{ stdout: Buffer, stderr: Buffer }> {
  try {
    const result = await execFileAsync('/usr/bin/git', ['-C', cwd, ...args], {
      encoding: 'buffer',
      maxBuffer: 16 * 1024 * 1024,
      timeout: timeoutMs,
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: '0',
      },
    })
    return { stdout: result.stdout, stderr: result.stderr }
  } catch (error) {
    const stderr =
      error && typeof error === 'object' && 'stderr' in error && Buffer.isBuffer((error as { stderr: unknown }).stderr)
        ? (error as { stderr: Buffer }).stderr.toString('utf8').trim()
        : error instanceof Error
          ? error.message
          : String(error)
    throw new WorkbenchError('IO', `Git 命令执行失败（git ${args[0] ?? ''}）：${stderr || '未知错误'}`, 500)
  }
}

function statIdentity(path: string): GitIdentity {
  const st = statSync(path)
  return { volume: st.dev, index: st.ino }
}

/** Probe a project directory's current Git baseline and prefix relative to the repository top level. */
export async function probeGitBaseline(rootPath: string): Promise<{
  realRoot: string
  gitRoot: string
  prefix: string
  baseline: GitBaseline
}> {
  let realRoot: string
  try {
    realRoot = realpathSync(rootPath)
  } catch {
    throw new WorkbenchError('NOT_FOUND', `工程目录不存在：${rootPath}`, 404)
  }
  const topOut = await runGit(realRoot, ['rev-parse', '--show-toplevel'])
  const gitRoot = realpathSync(topOut.stdout.toString('utf8').trim())
  if (realRoot !== gitRoot && !inside(gitRoot, realRoot)) {
    throw new WorkbenchError('UNSAFE_PATH', '工程目录不在 Git 仓库根路径之内。')
  }
  const relPrefix = realRoot === gitRoot ? '' : relative(gitRoot, realRoot).split('\\').join('/')
  const head = (await runGit(realRoot, ['rev-parse', 'HEAD'])).stdout.toString('utf8').trim()
  let branch: string | null = null
  try {
    const b = (await runGit(realRoot, ['symbolic-ref', '--short', 'HEAD'])).stdout.toString('utf8').trim()
    branch = b || null
  } catch {
    branch = null
  }
  const rawGitDir = (await runGit(realRoot, ['rev-parse', '--git-dir'])).stdout.toString('utf8').trim()
  const rawCommonDir = (await runGit(realRoot, ['rev-parse', '--git-common-dir'])).stdout.toString('utf8').trim()
  const gitDir = realpathSync(resolve(realRoot, rawGitDir))
  const commonDir = realpathSync(resolve(realRoot, rawCommonDir))
  const stageBytes = (await runGit(gitRoot, ['ls-files', '--stage', '-z'])).stdout
  const baseline: GitBaseline = {
    head,
    branch,
    indexDigest: sha256(stageBytes),
    gitDir,
    gitDirIdentity: statIdentity(gitDir),
    commonDir,
    commonDirIdentity: statIdentity(commonDir),
  }
  return { realRoot, gitRoot, prefix: relPrefix, baseline }
}

/** Pin a project's Git checkout state for deterministic Bot Delivery execution and re-verification. */
export async function pinProjectCheckout(projectId: string, rootPath: string): Promise<PinnedCheckout> {
  const probed = await probeGitBaseline(rootPath)
  return {
    projectId,
    rootPath: probed.realRoot,
    gitRoot: probed.gitRoot,
    prefix: probed.prefix,
    expectedHead: probed.baseline.head,
    expectedBranch: probed.baseline.branch,
    gitBaseline: probed.baseline,
  }
}

/** Verify that a previously pinned project checkout has not drifted to a different commit or repository. */
export async function verifyPinnedCheckout(expected: PinnedCheckout): Promise<void> {
  const current = await probeGitBaseline(expected.rootPath)
  if (
    current.gitRoot !== expected.gitRoot ||
    current.baseline.head !== expected.expectedHead ||
    current.baseline.gitDirIdentity.volume !== expected.gitBaseline.gitDirIdentity.volume ||
    current.baseline.gitDirIdentity.index !== expected.gitBaseline.gitDirIdentity.index
  ) {
    throw new WorkbenchError(
      'CONCURRENT_CHANGE',
      `工程 ${expected.projectId} 的 Git 基线已变化（当前 HEAD=${current.baseline.head.slice(0, 8)}，期望=${expected.expectedHead.slice(0, 8)}），请重新核对工程基线。`,
      409,
    )
  }
}

/** Convert a project-relative POSIX path to a Git-root relative POSIX path. */
export function toGitRelativePath(prefix: string, projectRelPath: string): string {
  const norm = normalizeRelativePath(projectRelPath)
  return prefix ? `${prefix}/${norm}` : norm
}

/** Convert a Git-root relative path back into project-relative space, or null if outside prefix. */
export function fromGitRelativePath(prefix: string, gitRelPath: string): string | null {
  const clean = gitRelPath.replace(/^\/+/, '')
  const segments = clean.split('/').filter(Boolean)
  if (segments.some(part => part === '..' || isProtectedFileName(part))) return null
  if (!prefix) return segments.join('/')
  if (clean === prefix) return null
  if (!clean.startsWith(`${prefix}/`)) return null
  return clean.slice(prefix.length + 1)
}

/** Return the directory inside a candidate worktree corresponding to the pinned project folder. */
export function candidateProjectDirectory(candidate: Pick<DeliveryCandidate, 'worktree' | 'prefix'>): string {
  return candidate.prefix ? join(candidate.worktree, candidate.prefix) : candidate.worktree
}

/** Create an isolated `yss/bot-<key>` worktree and tear it down if preparation fails. */
export async function prepareCandidateWorktree(options: {
  dataDir: string
  deliveryId: string
  revision: number
  pinned: PinnedCheckout
  key?: string
}): Promise<DeliveryCandidate> {
  await verifyPinnedCheckout(options.pinned)
  await assertGeneratedBaseline(options.pinned.rootPath, options.pinned.expectedHead)
  const key = options.key ?? newId()
  const branch = `yss/bot-${key}`
  const baseDir = join(options.dataDir, WORKTREES_DIR)
  mkdirSync(baseDir, { recursive: true, mode: 0o700 })
  const worktree = join(baseDir, key)
  await runGit(options.pinned.gitRoot, ['rev-parse', '--verify', `${options.pinned.expectedHead}^{commit}`])

  const candidate: DeliveryCandidate = {
    deliveryId: options.deliveryId,
    key,
    branch,
    worktree,
    gitRoot: options.pinned.gitRoot,
    prefix: options.pinned.prefix,
    baseHead: options.pinned.expectedHead,
    revision: options.revision,
    createdAt: new Date().toISOString(),
  }

  let created = false
  try {
    await runGit(options.pinned.gitRoot, ['worktree', 'add', '-b', branch, worktree, options.pinned.expectedHead], 30_000)
    created = true
    const headNow = (await runGit(worktree, ['rev-parse', 'HEAD'])).stdout.toString('utf8').trim()
    if (headNow !== options.pinned.expectedHead) {
      throw new WorkbenchError('RECOVERY_REQUIRED', '隔离工作树 HEAD 与期望基线提交不一致。', 409)
    }
    const projectDir = candidateProjectDirectory(candidate)
    if (options.pinned.prefix) {
      mkdirSync(projectDir, { recursive: true })
    }
    return candidate
  } catch (error) {
    if (created) {
      await removeCandidateWorktree(candidate).catch((cleanupError) => {
        recordWorktreeCleanupFailure('rollback_created_worktree', candidate.worktree, cleanupError)
      })
    }
    // A failed Git add does not prove ownership of a pre-existing directory or branch.
    throw error
  }
}

export interface WorktreeCleanupFailure {
  readonly operation: string
  readonly target: string
  readonly message: string
  readonly timestamp: string
}

const worktreeCleanupFailures: WorktreeCleanupFailure[] = []

export function recordWorktreeCleanupFailure(operation: string, target: string, error: unknown): void {
  const entry: WorktreeCleanupFailure = {
    operation,
    target,
    message: error instanceof Error ? error.message : String(error),
    timestamp: new Date().toISOString(),
  }
  worktreeCleanupFailures.push(entry)
  if (worktreeCleanupFailures.length > 200) worktreeCleanupFailures.shift()
}

export function recentWorktreeCleanupFailures(): readonly WorktreeCleanupFailure[] {
  return [...worktreeCleanupFailures]
}

export function clearWorktreeCleanupFailures(): void {
  worktreeCleanupFailures.length = 0
}

/** Remove a candidate Git worktree directory and delete its temporary `yss/bot-*` branch. */
export async function removeCandidateWorktree(candidate: Pick<DeliveryCandidate, 'worktree' | 'gitRoot' | 'branch'>): Promise<void> {
  try {
    await runGit(candidate.gitRoot, ['worktree', 'remove', '--force', candidate.worktree], 10_000)
  } catch (error) {
    recordWorktreeCleanupFailure('git_worktree_remove', candidate.worktree, error)
  }
  try {
    rmSync(candidate.worktree, { recursive: true, force: true })
  } catch (error) {
    recordWorktreeCleanupFailure('fs_rm_worktree', candidate.worktree, error)
  }
  try {
    await runGit(candidate.gitRoot, ['worktree', 'prune'])
  } catch (error) {
    recordWorktreeCleanupFailure('git_worktree_prune', candidate.gitRoot, error)
  }
  if (candidate.branch.startsWith('yss/bot-')) {
    try {
      await runGit(candidate.gitRoot, ['branch', '-D', candidate.branch])
    } catch (error) {
      recordWorktreeCleanupFailure('git_branch_delete', `${candidate.gitRoot}:${candidate.branch}`, error)
    }
  }
}

/**
 * Remove orphan `bot-delivery-worktrees/*` directories and stray `yss/bot-*` branches not owned by live candidates.
 */
export async function pruneOrphanDeliveryWorktrees(
  dataDir: string,
  activeCandidates: ReadonlyArray<Pick<DeliveryCandidate, 'key' | 'worktree' | 'gitRoot' | 'branch'>>,
  extraGitRoots: ReadonlyArray<string> = [],
): Promise<{ removedDirs: string[], removedBranches: string[], failures: WorktreeCleanupFailure[] }> {
  const activeKeys = new Set(activeCandidates.map(c => c.key))
  const activeBranches = new Set(activeCandidates.map(c => c.branch))
  const removedDirs: string[] = []
  const orphanBranches = new Set<string>()
  const removedBranches: string[] = []
  const failures: WorktreeCleanupFailure[] = []

  const trackFailure = (operation: string, target: string, error: unknown) => {
    const entry: WorktreeCleanupFailure = {
      operation,
      target,
      message: error instanceof Error ? error.message : String(error),
      timestamp: new Date().toISOString(),
    }
    failures.push(entry)
    recordWorktreeCleanupFailure(operation, target, error)
  }

  const gitRoots = new Set<string>(extraGitRoots)
  for (const c of activeCandidates) gitRoots.add(c.gitRoot)

  const baseDir = join(dataDir, WORKTREES_DIR)
  try {
    for (const entry of readdirSync(baseDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      if (activeKeys.has(entry.name) || !/^[0-9a-f]{32}$/.test(entry.name)) continue
      const orphanDir = join(baseDir, entry.name)
      try {
        const gitFile = readFileSync(join(orphanDir, '.git'), 'utf8')
        const root = gitFile.match(/^gitdir:\s*(.+)\/\.git\/worktrees\//m)?.[1]
        if (!root || !gitRoots.has(root)) continue
        const branch = 'yss/bot-' + entry.name
        const head = (await runGit(orphanDir, ['branch', '--show-current'])).stdout.toString('utf8').trim()
        if (head !== branch || activeBranches.has(branch)) continue
        const dirty = await runGit(orphanDir, ['status', '--porcelain', '--ignored', '--untracked-files=all'])
        if (dirty.stdout.length) continue
        await runGit(root, ['worktree', 'remove', orphanDir])
        orphanBranches.add(root + '/' + branch)
        removedDirs.push(orphanDir)
      } catch (error) {
        trackFailure('remove_orphan_worktree_dir', orphanDir, error)
      }
    }
  } catch (error) {
    if (!missing(error)) {
      trackFailure('scan_orphan_worktrees', baseDir, error)
    }
  }

  for (const gitRoot of gitRoots) {
    try {
      if (!orphanBranches.size) continue
      const refsOut = await runGit(gitRoot, ['for-each-ref', '--format=%(refname:short)', 'refs/heads/yss/bot-*'])
      for (const ref of refsOut.stdout.toString('utf8').split('\n').map(s => s.trim()).filter(Boolean)) {
        if (!orphanBranches.has(gitRoot + '/' + ref) || activeBranches.has(ref)) continue
        try {
          await runGit(gitRoot, ['branch', '-d', ref])
          removedBranches.push(ref)
        } catch (error) {
          trackFailure('remove_orphan_branch', `${gitRoot}:${ref}`, error)
        }
      }
    } catch (error) {
      trackFailure('scan_orphan_branches', gitRoot, error)
    }
  }

  return { removedDirs, removedBranches, failures }
}

/** List non-ignored files inside the candidate project folder (up to 25,000 entries). */
export async function listCandidateInventory(
  candidate: Pick<DeliveryCandidate, 'worktree' | 'prefix'>,
): Promise<{ files: string[], truncated: boolean }> {
  const pathSpec = candidate.prefix ? ['--', candidate.prefix] : []
  const out = await runGit(candidate.worktree, ['ls-files', '-z', '--cached', '--others', '--exclude-standard', ...pathSpec])
  const entries = out.stdout
    .toString('utf8')
    .split('\0')
    .filter(Boolean)
    .map(raw => fromGitRelativePath(candidate.prefix, raw))
    .filter((p): p is string => p !== null)
    .sort()

  if (entries.length > MAX_WORKTREE_ENTRIES) {
    return { files: entries.slice(0, MAX_WORKTREE_ENTRIES), truncated: true }
  }
  return { files: entries, truncated: false }
}

/** Collect bounded file changes and unified patch diff from the candidate worktree against `baseHead`. */
export async function inspectCandidateChanges(
  candidate: Pick<DeliveryCandidate, 'worktree' | 'prefix' | 'baseHead'>,
  options: { includePatch?: boolean, expectedArtifactPaths?: readonly string[] } = {},
): Promise<CandidateDiffSummary> {
  const head = (await runGit(candidate.worktree, ['rev-parse', 'HEAD'])).stdout.toString('utf8').trim()
  const pathSpec = candidate.prefix ? ['--', candidate.prefix] : []
  const filesMap = new Map<string, CandidateFileChange>()

  const statusRaw = (
    await runGit(candidate.worktree, ['diff', '--name-status', '-z', '--find-renames', candidate.baseHead, ...pathSpec])
  ).stdout.toString('utf8')
  const statusTokens = statusRaw.split('\0').filter(Boolean)
  for (let i = 0; i < statusTokens.length; ) {
    const code = statusTokens[i++]
    const firstPath = statusTokens[i++]
    if (!code || !firstPath) break
    let kind: CandidateFileChange['kind'] = 'modified'
    let rel = fromGitRelativePath(candidate.prefix, firstPath)
    let previousPath: string | undefined
    if (code.startsWith('R')) {
      const targetPath = statusTokens[i++]
      kind = 'renamed'
      previousPath = rel ?? undefined
      rel = targetPath ? fromGitRelativePath(candidate.prefix, targetPath) : null
    } else if (code.startsWith('A')) {
      kind = 'added'
    } else if (code.startsWith('D')) {
      kind = 'removed'
    }
    if (!rel) continue
    filesMap.set(rel, {
      path: rel,
      kind,
      additions: 0,
      deletions: 0,
      ...(previousPath ? { previousPath } : {}),
    })
  }

  const numstatRaw = (
    await runGit(candidate.worktree, ['diff', '--numstat', '-z', candidate.baseHead, ...pathSpec])
  ).stdout.toString('utf8')
  const numTokens = numstatRaw.split('\0').filter(Boolean)
  for (const token of numTokens) {
    const parts = token.split('\t')
    if (parts.length < 3) continue
    const [adds, dels, rawPath] = parts
    const rel = fromGitRelativePath(candidate.prefix, rawPath)
    if (!rel) continue
    const existing = filesMap.get(rel) ?? { path: rel, kind: 'modified' as const, additions: 0, deletions: 0 }
    if (adds === '-' || dels === '-') {
      existing.binary = true
    } else {
      existing.additions = Number(adds) || 0
      existing.deletions = Number(dels) || 0
    }
    filesMap.set(rel, existing)
  }

  const untrackedOut = (
    await runGit(candidate.worktree, ['ls-files', '-z', '--others', '--exclude-standard', ...pathSpec])
  ).stdout.toString('utf8')
  for (const raw of untrackedOut.split('\0').filter(Boolean)) {
    const rel = fromGitRelativePath(candidate.prefix, raw)
    if (!rel || filesMap.has(rel)) continue
    let lineCount = 0
    let binary = false
    try {
      const buf = readFileSync(join(candidate.worktree, raw))
      if (buf.includes(0)) binary = true
      else lineCount = buf.toString('utf8').split('\n').length
    } catch {
      binary = true
    }
    filesMap.set(rel, {
      path: rel,
      kind: 'added',
      additions: lineCount,
      deletions: 0,
      ...(binary ? { binary: true } : {}),
    })
  }

  const expectedArtifacts = options.expectedArtifactPaths ?? []
  const allFiles = Array.from(filesMap.values())
    .filter(file => expectedArtifacts.length === 0 || !matchesPathPrefix(file.path, expectedArtifacts))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  const baseModes = new Map<string, number>()
  try {
    const lsTree = (await runGit(candidate.worktree, ['ls-tree', '-r', '-z', candidate.baseHead, ...pathSpec])).stdout.toString('utf8')
    for (const entry of lsTree.split('\0').filter(Boolean)) {
      const tab = entry.indexOf('\t')
      if (tab < 0) continue
      const meta = entry.slice(0, tab).split(' ')
      const modeNum = parseInt(meta[0] ?? '', 8)
      const rel = fromGitRelativePath(candidate.prefix, entry.slice(tab + 1))
      if (rel && Number.isFinite(modeNum)) baseModes.set(rel, modeNum)
    }
  } catch {
    // Fallback to default regular file mode when base tree metadata cannot be read.
  }

  for (const file of allFiles) {
    file.beforeMode = file.kind === 'added' ? null : (baseModes.get(file.previousPath ?? file.path) ?? 0o100644)
    if (file.kind === 'removed') {
      file.afterDigest = null
      file.afterMode = null
      continue
    }
    try {
      const abs = join(candidateProjectDirectory(candidate), file.path)
      const st = lstatSync(abs)
      file.afterDigest = st.isFile() ? sha256(readFileSync(abs)) : null
      file.afterMode = st.isFile() ? ((st.mode & 0o111) ? 0o100755 : 0o100644) : null
    } catch {
      file.afterDigest = null
      file.afterMode = null
    }
  }

  let truncated = allFiles.length > MAX_DIFF_FILES
  const files = truncated ? allFiles.slice(0, MAX_DIFF_FILES) : allFiles
  let diff = ''

  if (options.includePatch !== false) {
    const chunks: string[] = []
    let bytes = 0
    const excludePathSpecs = expectedArtifacts.map(p => `:(exclude)${toGitRelativePath(candidate.prefix, p)}`)
    const diffPathSpecs =
      candidate.prefix
        ? ['--', candidate.prefix, ...excludePathSpecs]
        : excludePathSpecs.length > 0
          ? ['--', '.', ...excludePathSpecs]
          : []
    const trackedDiff = (
      await runGit(candidate.worktree, ['diff', '--no-color', '--unified=3', candidate.baseHead, ...diffPathSpecs])
    ).stdout
    if (trackedDiff.length > MAX_WORKTREE_DIFF_BYTES) {
      chunks.push(trackedDiff.subarray(0, MAX_WORKTREE_DIFF_BYTES).toString('utf8'))
      bytes = MAX_WORKTREE_DIFF_BYTES
      truncated = true
    } else {
      chunks.push(trackedDiff.toString('utf8'))
      bytes = trackedDiff.length
    }

    for (const file of files) {
      if (file.kind !== 'added' || file.binary || bytes >= MAX_WORKTREE_DIFF_BYTES) continue
      const gitRel = toGitRelativePath(candidate.prefix, file.path)
      const abs = join(candidate.worktree, gitRel)
      try {
        const st = lstatSync(abs)
        if (!st.isFile() || st.size > MAX_TEXT_PREVIEW_BYTES) continue
        const text = readFileSync(abs, 'utf8')
        const patchLines = text.split('\n').map(l => `+${l}`).join('\n')
        const block = `\ndiff --git a/${gitRel} b/${gitRel}\nnew file mode 100644\n--- /dev/null\n+++ b/${gitRel}\n@@ -0,0 +1,${text.split('\n').length} @@\n${patchLines}\n`
        const blockBytes = Buffer.byteLength(block, 'utf8')
        if (bytes + blockBytes > MAX_WORKTREE_DIFF_BYTES) {
          chunks.push(block.slice(0, Math.max(0, MAX_WORKTREE_DIFF_BYTES - bytes)))
          truncated = true
          break
        }
        chunks.push(block)
        bytes += blockBytes
      } catch {
        // Skip unreadable or removed untracked file during diff assembly.
      }
    }
    diff = chunks.join('')
  }

  return {
    baseHead: candidate.baseHead,
    head,
    clean: allFiles.length === 0,
    truncated,
    files,
    allFiles,
    diff,
  }
}

/** Read a single UTF-8 file or base vs current comparison from a candidate worktree for inspection. */
export async function readCandidateFileComparison(
  candidate: Pick<DeliveryCandidate, 'worktree' | 'prefix' | 'baseHead'>,
  projectRelPath: string,
): Promise<{ path: string, baseText: string | null, currentText: string | null, binary: boolean }> {
  const rel = normalizeRelativePath(projectRelPath)
  const gitRel = toGitRelativePath(candidate.prefix, rel)
  let baseText: string | null = null
  let currentText: string | null = null
  let binary = false

  try {
    const out = await runGit(candidate.worktree, ['show', `${candidate.baseHead}:${gitRel}`])
    if (out.stdout.includes(0) || out.stdout.length > MAX_TEXT_PREVIEW_BYTES) binary = true
    else baseText = out.stdout.toString('utf8')
  } catch {
    baseText = null
  }

  try {
    const abs = join(candidateProjectDirectory(candidate), rel)
    const st = lstatSync(abs)
    if (st.isSymbolicLink() || !st.isFile()) {
      throw new WorkbenchError('UNSAFE_PATH', '候选文件不是普通文本文件。')
    }
    if (st.size > MAX_TEXT_PREVIEW_BYTES) {
      binary = true
    } else {
      const buf = readFileSync(abs)
      if (buf.includes(0)) binary = true
      else currentText = new TextDecoder('utf-8', { fatal: true }).decode(buf)
    }
  } catch (error) {
    if (!missing(error)) throw error
    currentText = null
  }

  return { path: rel, baseText, currentText, binary }
}

/** Check whether a candidate-relative path matches one of the configured artifact/cache ignore prefixes. */
export function matchesPathPrefix(relPath: string, prefixes: readonly string[]): boolean {
  for (const raw of prefixes) {
    const clean = raw.replace(/^\/+|\/+$/g, '')
    if (!clean) continue
    if (relPath === clean || relPath.startsWith(`${clean}/`)) return true
  }
  return false
}

/**
 * Audit a candidate worktree for freeze/verification integrity:
 * detects staged drift, protected file touches, unexpected ignored files, and computes a deterministic tree digest.
 */
export async function inspectCandidateAudit(
  candidate: Pick<DeliveryCandidate, 'worktree' | 'prefix' | 'baseHead'>,
  options: { includePatch?: boolean, expectedArtifactPaths?: readonly string[], ignoredArtifactPaths?: readonly string[] } = {},
): Promise<CandidateAuditResult> {
  const expectedArtifacts = options.expectedArtifactPaths ?? []
  const pathSpec = candidate.prefix ? ['--', candidate.prefix] : []
  const diff = await inspectCandidateChanges(candidate, {
    includePatch: options.includePatch,
    expectedArtifactPaths: expectedArtifacts,
  })

  const stagedRaw = (await runGit(candidate.worktree, ['diff', '--cached', '--name-only', '-z', ...pathSpec])).stdout.toString('utf8')
  const stagedFiles = stagedRaw
    .split('\0')
    .filter(Boolean)
    .map(raw => fromGitRelativePath(candidate.prefix, raw) ?? raw)
    .sort()

  const statusRaw = (
    await runGit(candidate.worktree, ['status', '--porcelain=v1', '-z', '--ignored=matching', '--untracked-files=all', ...pathSpec])
  ).stdout.toString('utf8')
  const unexpectedIgnoredFiles: string[] = []
  const protectedFiles: string[] = []
  const tokens = statusRaw.split('\0').filter(Boolean)
  for (let i = 0; i < tokens.length; i += 1) {
    const entry = tokens[i]
    if (entry.length < 4) continue
    const code = entry.slice(0, 2)
    const rawPath = entry.slice(3).replace(/\/+$/, '')
    if (code.startsWith('R') || code.startsWith('C')) i += 1
    const cleanRaw = rawPath.replace(/^\/+/, '')
    const segments = cleanRaw.split('/').filter(Boolean)
    const insidePrefix = !candidate.prefix || cleanRaw === candidate.prefix || cleanRaw.startsWith(`${candidate.prefix}/`)
    if (!insidePrefix) continue
    const rel = candidate.prefix ? cleanRaw.slice(candidate.prefix.length + 1) : cleanRaw
    if (!rel) continue
    if (segments.some(part => isProtectedFileName(part))) {
      protectedFiles.push(rel)
      continue
    }
    if (code === '!!') {
      // node_modules and declared expected verifier artifact paths are excluded from unexpected ignored changes.
      if (rel === 'node_modules' || rel.startsWith('node_modules/') || matchesPathPrefix(rel, expectedArtifacts) ||
          matchesPathPrefix(rel, options.ignoredArtifactPaths ?? [])) {
        continue
      }
      unexpectedIgnoredFiles.push(rel)
    }
  }
  unexpectedIgnoredFiles.sort()
  protectedFiles.sort()

  const worktreeDigest = sha256(
    JSON.stringify({
      baseHead: diff.baseHead,
      head: diff.head,
      stagedFiles,
      files: diff.files.map(f => ({
        path: f.path,
        kind: f.kind,
        afterDigest: f.afterDigest ?? null,
        afterMode: f.afterMode ?? null,
      })),
    }),
  )

  return {
    diff,
    stagedFiles,
    unexpectedIgnoredFiles,
    protectedFiles,
    worktreeDigest,
  }
}

async function runGitWithInput(
  args: string[],
  options: { cwd?: string, env?: NodeJS.ProcessEnv, input?: Uint8Array, timeoutMs?: number },
): Promise<Buffer> {
  return await new Promise<Buffer>((resolveOut, rejectOut) => {
    const child = execFile(
      '/usr/bin/git',
      args,
      {
        cwd: options.cwd,
        env: options.env,
        encoding: 'buffer',
        maxBuffer: MAX_FROZEN_TOTAL_BYTES + 1024 * 1024,
        timeout: options.timeoutMs ?? 20_000,
      },
      (err, stdout, stderr) => {
        if (err) {
          const detail = Buffer.isBuffer(stderr) ? stderr.toString('utf8').trim() : err.message
          rejectOut(new WorkbenchError('IO', `Git 命令执行失败（git ${args[0] ?? ''}）：${detail || '未知错误'}`, 500))
          return
        }
        resolveOut(Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout))
      },
    )
    if (options.input !== undefined && child.stdin) {
      child.stdin.end(options.input)
    }
  })
}

/**
 * Capture lossless file blobs, exact Git tree OID, and a full `git apply`-compatible patch
 * from the candidate worktree using an isolated temporary index & object store (zero side effects).
 */
export async function captureLosslessFrozenArtifacts(
  candidate: Pick<DeliveryCandidate, 'worktree' | 'prefix' | 'baseHead'>,
  allFiles: CandidateFileChange[],
): Promise<LosslessFrozenArtifacts> {
  const gitDir = (await runGit(candidate.worktree, ['rev-parse', '--absolute-git-dir'])).stdout.toString('utf8').trim()
  const commonDir = (await runGit(candidate.worktree, ['rev-parse', '--git-common-dir'])).stdout.toString('utf8').trim()
  const realObjectsDir = join(commonDir.startsWith('/') ? commonDir : join(candidate.worktree, commonDir), 'objects')

  const scratch = mkdtempSync(join(tmpdir(), 'yss-frozen-tree-'))
  const tempIndex = join(scratch, 'index')
  const tempObjects = join(scratch, 'objects')
  mkdirSync(tempObjects, { recursive: true })

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',
    GIT_DIR: gitDir,
    GIT_INDEX_FILE: tempIndex,
    GIT_OBJECT_DIRECTORY: tempObjects,
    GIT_ALTERNATE_OBJECT_DIRECTORIES: realObjectsDir,
  }

  const blobMap = new Map<string, Uint8Array>()
  const fileBlobs = new Map<string, { sha256: string, size: number }>()
  let totalBytes = 0

  try {
    await runGitWithInput(['read-tree', candidate.baseHead], { env })
    const projectDir = candidateProjectDirectory(candidate)

    for (const file of allFiles) {
      const gitRel = toGitRelativePath(candidate.prefix, file.path)
      if (!gitRel || gitRel.includes('..') || gitRel.includes('\0')) {
        throw new WorkbenchError('UNSAFE_PATH', `冻结文件包含非法路径：${file.path}`)
      }
      if (file.kind === 'removed') {
        await runGitWithInput(['update-index', '--force-remove', '--', gitRel], { env })
        continue
      }
      if (file.kind === 'renamed' && file.previousPath && file.previousPath !== file.path) {
        const prevGitRel = toGitRelativePath(candidate.prefix, file.previousPath)
        await runGitWithInput(['update-index', '--force-remove', '--', prevGitRel], { env })
      }
      const abs = join(projectDir, file.path)
      const st = lstatSync(abs)
      if (!st.isFile() || st.isSymbolicLink()) {
        throw new WorkbenchError('CONFLICT', `冻结文件不是普通文件：${file.path}`, 409)
      }
      if (st.size > MAX_FROZEN_FILE_BYTES) {
        throw new WorkbenchError('CONFLICT', `冻结单文件超过 4 MiB 上限：${file.path}`, 409)
      }
      totalBytes += st.size
      if (totalBytes > MAX_FROZEN_TOTAL_BYTES) {
        throw new WorkbenchError('CONFLICT', '冻结候选总文件体积超过 32 MiB 上限。', 409)
      }
      const bytes = new Uint8Array(readFileSync(abs))
      const hash = sha256(bytes)
      blobMap.set(hash, bytes)
      fileBlobs.set(file.path, { sha256: hash, size: bytes.byteLength })

      const blobOid = (await runGitWithInput(['hash-object', '-w', '--stdin'], { env, input: bytes })).toString('utf8').trim()
      const mode = file.afterMode && (file.afterMode & 0o111) !== 0 ? '100755' : '100644'
      await runGitWithInput(['update-index', '--add', '--cacheinfo', `${mode},${blobOid},${gitRel}`], { env })
    }

    const losslessTreeOid = (await runGitWithInput(['write-tree'], { env })).toString('utf8').trim()
    if (!/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/i.test(losslessTreeOid)) {
      throw new WorkbenchError('IO', `冻结树摘要异常：${losslessTreeOid}`, 500)
    }

    const patchBuf = await runGitWithInput(
      ['diff', '--binary', '--full-index', '--no-color', candidate.baseHead, losslessTreeOid],
      { env },
    )
    const patchBytes = new Uint8Array(patchBuf)
    const patchBlobSha256 = sha256(patchBytes)
    blobMap.set(patchBlobSha256, patchBytes)

    return {
      losslessTreeOid,
      patchBlobSha256,
      patchByteLength: patchBytes.byteLength,
      fileBlobs,
      blobs: Array.from(blobMap.entries()).map(([hash, bytes]) => ({ sha256: hash, bytes })),
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

/**
 * Verify whether a Git repository contains a specific commit SHA (used by cross-member handoff FR-07.2).
 */
export async function verifyCommitExists(gitRoot: string, commitSha: string): Promise<boolean> {
  try {
    const out = await runGit(gitRoot, ['cat-file', '-t', commitSha])
    return out.stdout.toString('utf8').trim() === 'commit'
  } catch {
    return false
  }
}

/**
 * Apply a lossless Git binary patch inside a freshly prepared isolated candidate worktree
 * and assert byte-for-byte tree OID equality against `expectedTreeOid` (FR-07.2 / AC-10).
 */
export async function applyLosslessPatchToCandidate(
  candidate: Pick<DeliveryCandidate, 'worktree' | 'prefix' | 'baseHead'>,
  patchBytes: Uint8Array,
  expectedTreeOid: string,
): Promise<{ actualTreeOid: string, changedPaths: string[] }> {
  if (patchBytes.byteLength > 0) {
    try {
      await runGitWithInput(['apply', '--binary', '--whitespace=nowarn', '-'], {
        cwd: candidate.worktree,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
        input: patchBytes,
      })
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      throw new WorkbenchError('CONFLICT', `受控补丁无法无损应用到基线工作树：${detail}`, 409)
    }
  }
  const diff = await inspectCandidateChanges(candidate, { includePatch: false })
  const allFiles = diff.allFiles ?? diff.files
  const verified = await captureLosslessFrozenArtifacts(candidate, allFiles)
  if (verified.losslessTreeOid !== expectedTreeOid) {
    throw new WorkbenchError(
      'CONFLICT',
      `补丁应用后的树 OID（${verified.losslessTreeOid}）与原报告无损树 OID（${expectedTreeOid}）不一致，已阻断接力并清理临时工作树。`,
      409,
    )
  }
  return {
    actualTreeOid: verified.losslessTreeOid,
    changedPaths: allFiles.map(f => f.path),
  }
}
