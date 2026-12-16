import { execFile, spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import {
  chmodSync,
  copyFileSync,
  createReadStream,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:net'
import { materializeInputs, type VerificationInputs } from './verification-inputs.js'
import { homedir, release, tmpdir } from 'node:os'
import { canonicalExistingPath, isManagedTrial } from './verifier-paths.js'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'
import {
  candidateProjectDirectory,
  inspectCandidateAudit,
  matchesPathPrefix,
  toGitRelativePath,
  type DeliveryCandidate,
} from '../worktree/delivery-worktree.js'
import { DSH_SANDBOX_EXEC_PATH } from '../../agent-runtime/index.js'
import { normalizeRelativePath } from '../../../kernel/paths.js'
import { inside } from '../../../kernel/app-paths.js'
import { identifier, opaqueId, sha256, WorkbenchError } from '../../../protocol.js'
import { newId, type ModelRow, type WorkbenchStore } from '../../../store.js'
import { getRoot } from '../../../kernel/app-paths.js'

import {
  MAX_TIMEOUT_MS, MIN_TIMEOUT_MS, verifierMeasurements, verifierSpecInputSchema, type VerifierSpecInput,
} from './verifier-protocol.js'
export { verifierMeasurements, verifierSpecInputSchema, type VerifierSpecInput }

const execFileAsync = promisify(execFile)

export const PROJECT_VERIFIERS_KIND = 'projectVerifiers'
export const VERIFIER_CREDENTIAL_KIND = 'verifierCredential'
export const ACTIVE_PROCESS_LEASE_KIND = 'activeProcessLease'

const MAX_LOG_BLOB_BYTES = 512 * 1024
const MAX_LOG_EXCERPT_BYTES = 16 * 1024
const CAPABILITY_CACHE_TTL_MS = 60_000

const SAFE_PATTERN_RE = /^[A-Za-z0-9_.:/@ -]{1,128}$/
const SHELL_META_RE = /[;|&$`()<>\\\r\n\0"']/
const SENSITIVE_ENV_KEY_RE =
  /(?:TOKEN|SECRET|KEY|PASSWORD|PASSWD|AUTH|COOKIE|CREDENTIAL|PRIVATE|CERT|DSH_|YSS_|GH_|GITHUB_|GLAB_|GITLAB_|NPM_|AWS_|AZURE_|GCP_|GOOGLE_|OPENAI_|ANTHROPIC_|DEEPSEEK_|^(?:HOME|TMPDIR|PATH|NODE_OPTIONS|BASH_ENV|ENV|IFS|GIT_TERMINAL_PROMPT|GIT_SSH_COMMAND|GIT_ASKPASS)$|^DYLD_|^LD_)/i

const FORBIDDEN_CACHE_SEGMENTS = new Set([
  '.ssh',
  '.aws',
  '.gnupg',
  '.config',
  '.dsh',
  '.yss',
  '.git',
  '.docker',
  '.kube',
  '.pi',
  'keychains',
])

const FORBIDDEN_ARTIFACT_ROOTS = new Set([
  'src',
  'lib',
  'app',
  'packages',
  'server',
  'client',
  'ui',
  'cmd',
  'internal',
  'pkg',
  'test',
  'tests',
  'spec',
  'docs',
])

const FORBIDDEN_CACHE_BASENAMES = new Set([
  '.npmrc',
  '.pypirc',
  '.netrc',
  '.gitconfig',
  '.git-credentials',
  'settings.xml',
  'settings-security.xml',
  '.env',
  '.credentials.yaml',
  'credentials',
  'credentials.toml',
])

function isForbiddenHomeParentDir(realDir: string, homeReal: string): boolean {
  const forbiddenParentDirs = [
    join(homeReal, '.m2'),
    join(homeReal, '.npm'),
    join(homeReal, '.gradle'),
    join(homeReal, '.cargo'),
    join(homeReal, '.docker'),
    join(homeReal, '.kube'),
    join(homeReal, '.pi'),
    join(homeReal, 'Library'),
    join(homeReal, 'Library', 'Application Support'),
  ]
  return (
    forbiddenParentDirs.includes(realDir) ||
    inside(join(homeReal, 'Library', 'Application Support'), realDir)
  )
}

export interface StoredVerifierSpec extends VerifierSpecInput {
  configDigest: string
}

export interface StoredProjectVerifiers {
  [key: string]: unknown
  projectId: string
  version: number
  updatedAt: string
  items: StoredVerifierSpec[]
}

export interface VerifierCapabilityResult {
  ready: boolean
  platform: string
  arch: string
  missingCapabilities: string[]
  reason: string | null
  probedAt: string
}

export interface SideEffectViolation {
  path: string
  kind: 'added' | 'modified' | 'removed' | 'mode_changed'
}

export type VerifierOutcome = 'passed' | 'failed' | 'timeout' | 'runner_error' | 'side_effect_blocked'

export interface StoredVerifierCredential {
  upstreamDigest?: string
  [key: string]: unknown
  id: string
  deliveryId: string | null
  mandateId: string | null
  mandateRevision: number | null
  projectId: string
  verifierId: string
  verifierName: string
  verifierConfigDigest: string
  runnerDigest?: string
  argv: string[]
  filterTarget: string | null
  worktreeDigestBefore: string
  worktreeDigestAfter: string
  startedAt: string
  finishedAt: string
  durationMs: number
  exitCode: number | null
  signal: string | null
  status: VerifierOutcome
  sideEffect: {
    detected: boolean
    violations: SideEffectViolation[]
    rollbackStatus: 'not_needed' | 'rolled_back' | 'rollback_failed'
    rollbackError: string | null
  }
  artifactPathsObserved: string[]
  measurements?: ReturnType<typeof verifierMeasurements>
  logBlobSha256: string
  logBytes: number
  logTruncated: boolean
  logExcerpt: string
}

export interface RunVerifierOptions {
  upstream?: VerificationInputs
  store: WorkbenchStore
  projectId: string
  mainCheckoutRoot: string
  commonGitDir: string
  candidate: Pick<DeliveryCandidate, 'worktree' | 'prefix' | 'baseHead'>
  verifier: StoredVerifierSpec
  filterTarget?: string | null
  timeoutMs?: number
  deliveryId?: string | null
  mandateId?: string | null
  mandateRevision?: number | null
  signal?: AbortSignal
  /** Optional explicit test overrides for probe/sandbox diagnostics; never relaxed in production. */
  extraReadableToolDirs?: readonly string[]
}

interface SnapshotEntry {
  relPath: string
  digest: string
  mode: number
  size: number
  isSymlink: boolean
  symlinkTarget?: string
}

/** Validate that a declared read-only cache directory is safe and never exposes host credentials or main checkout. */
export function validateReadOnlyCacheDir(rawDir: string, mainCheckoutRoot: string): string {
  if (!isAbsolute(rawDir)) {
    throw new WorkbenchError('INVALID_INPUT', `依赖缓存目录必须为绝对路径：${rawDir}`)
  }
  const homeReal = canonicalExistingPath(homedir())
  const mainReal = canonicalExistingPath(mainCheckoutRoot)
  let realDir: string
  try {
    realDir = realpathSync(rawDir)
  } catch {
    throw new WorkbenchError('INVALID_INPUT', `依赖缓存目录不存在或不可访问：${rawDir}`)
  }
  const st = lstatSync(realDir)
  if (!st.isDirectory()) {
    throw new WorkbenchError('INVALID_INPUT', `依赖缓存路径不是目录：${rawDir}`)
  }
  if (realDir === '/' || realDir === homeReal || realDir === '/Users' || realDir === '/private' || realDir === '/etc' || realDir === '/private/etc') {
    throw new WorkbenchError('UNSAFE_PATH', `禁止将宽泛系统或宿主家目录作为依赖缓存挂载：${rawDir}`)
  }
  if (realDir === mainReal || inside(mainReal, realDir) || inside(realDir, mainReal)) {
    throw new WorkbenchError('UNSAFE_PATH', `禁止将原工程主检出目录或其父目录作为依赖缓存挂载：${rawDir}`)
  }
  const lowerSegments = realDir.split('/').filter(Boolean).map(s => s.toLowerCase())
  for (const seg of lowerSegments) {
    if (FORBIDDEN_CACHE_SEGMENTS.has(seg) || FORBIDDEN_CACHE_BASENAMES.has(seg)) {
      throw new WorkbenchError('UNSAFE_PATH', `依赖缓存目录包含禁止挂载的凭据或敏感路径：${rawDir}`)
    }
  }
  if (isForbiddenHomeParentDir(realDir, homeReal)) {
    throw new WorkbenchError('UNSAFE_PATH', `请仅挂载纯制品子目录（如 ~/.m2/repository），禁止挂载含认证文件或工作台数据的父目录：${rawDir}`)
  }
  return realDir
}

/** Validate and normalize a single pre-registered verifier specification and compute its immutable configDigest. */
export function normalizeVerifierSpec(input: unknown, mainCheckoutRoot: string): StoredVerifierSpec {
  const parsed = verifierSpecInputSchema.parse(input)
  for (const [envKey] of Object.entries(parsed.extraEnv)) {
    if (SENSITIVE_ENV_KEY_RE.test(envKey)) {
      throw new WorkbenchError('INVALID_INPUT', `受控验证项禁止注入敏感环境变量键：${envKey}`)
    }
  }
  const executable = parsed.command[0]
  if (SHELL_META_RE.test(executable)) {
    throw new WorkbenchError('INVALID_INPUT', `验证命令可执行路径包含非法字符：${executable}`)
  }
  if (!isAbsolute(executable) && !executable.startsWith('./')) {
    throw new WorkbenchError('INVALID_INPUT', `验证命令必须使用绝对路径或工作区相对可执行路径（如 ./mvnw）：${executable}`)
  }
  const expectedArtifactPaths = [...new Set(parsed.expectedArtifactPaths.map(normalizeRelativePath))].sort()
  for (const artifactPath of expectedArtifactPaths) {
    const topSeg = artifactPath.split('/')[0]?.toLowerCase() ?? ''
    if (FORBIDDEN_ARTIFACT_ROOTS.has(topSeg)) {
      throw new WorkbenchError('UNSAFE_PATH', `禁止将业务源码或文档目录声明为验证缓存产物路径：${artifactPath}`)
    }
  }
  const readOnlyCacheDirs = [...new Set(parsed.readOnlyCacheDirs.map(dir => validateReadOnlyCacheDir(dir, mainCheckoutRoot)))].sort()
  const filter =
    parsed.filter.mode === 'file'
      ? {
          ...parsed.filter,
          allowedDirs: [...new Set(parsed.filter.allowedDirs.map(normalizeRelativePath))].sort(),
          allowedExtensions: [...new Set(parsed.filter.allowedExtensions)].sort(),
        }
      : parsed.filter

  const normalized: VerifierSpecInput = {
    ...parsed,
    filter,
    expectedArtifactPaths,
    readOnlyCacheDirs,
  }
  const configDigest = sha256(JSON.stringify(normalized))
  return { ...normalized, configDigest }
}

/**
 * Validate a Bot-supplied filter argument against a locked verifier's structured filter rule.
 * Throws `INVALID_INPUT` / `UNSAFE_PATH` on any traversal, shell metacharacter, flag injection, or disallowed target.
 */
export function validateVerifierFilterTarget(
  verifier: StoredVerifierSpec,
  candidateProjectDir: string,
  rawTarget: string | null | undefined,
): string[] {
  const target = rawTarget?.trim() ?? ''
  if (!target) return []

  if (verifier.filter.mode === 'none') {
    throw new WorkbenchError('INVALID_INPUT', `受控验证项「${verifier.name}」不允许传入额外筛选参数。`)
  }
  if (SHELL_META_RE.test(target)) {
    throw new WorkbenchError('INVALID_INPUT', '受控验证筛选参数包含禁止的 Shell 元字符。')
  }
  if (target.startsWith('-')) {
    throw new WorkbenchError('INVALID_INPUT', '受控验证筛选参数禁止以选项标志（-）开头。')
  }

  if (verifier.filter.mode === 'file') {
    const rel = normalizeRelativePath(target)
    if (verifier.filter.allowedDirs.length > 0 && !matchesPathPrefix(rel, verifier.filter.allowedDirs)) {
      throw new WorkbenchError('UNSAFE_PATH', `测试文件路径不在该验证项允许的目录内：${rel}`)
    }
    if (
      verifier.filter.allowedExtensions.length > 0 &&
      !verifier.filter.allowedExtensions.some(ext => rel.endsWith(ext))
    ) {
      throw new WorkbenchError('INVALID_INPUT', `测试文件扩展名不符合该验证项约束：${rel}`)
    }
    const realRoot = realpathSync(candidateProjectDir)
    const abs = resolve(realRoot, rel)
    let st
    try {
      st = lstatSync(abs)
    } catch {
      throw new WorkbenchError('NOT_FOUND', `候选工作区中不存在目标测试文件：${rel}`, 404)
    }
    const realAbs = realpathSync(abs)
    if (st.isSymbolicLink() || !st.isFile() || !inside(realRoot, realAbs)) {
      throw new WorkbenchError('UNSAFE_PATH', `目标测试文件不是候选工作区内的合法普通文件：${rel}`)
    }
    const realRel = relative(realRoot, realAbs).replace(/\\/g, '/')
    if (verifier.filter.allowedDirs.length > 0 && !matchesPathPrefix(realRel, verifier.filter.allowedDirs)) {
      throw new WorkbenchError('UNSAFE_PATH', `测试文件解析后的真实路径超出允许目录范围：${realRel}`)
    }
    const args = [...verifier.filter.prefixArgs]
    if (verifier.filter.separator === '--') args.push('--')
    args.push(rel)
    return args
  }

  // pattern mode
  if (target.length > verifier.filter.maxLength || !SAFE_PATTERN_RE.test(target)) {
    throw new WorkbenchError('INVALID_INPUT', '测试用例筛选标识不符合安全字符白名单或超出长度上限。')
  }
  return [verifier.filter.flag, target]
}

function resolveExecutablePath(executable: string, candidateProjectDir: string): string {
  if (isAbsolute(executable)) {
    let realExec: string
    try {
      realExec = realpathSync(executable)
    } catch {
      throw new WorkbenchError('NOT_READY', `锁定的受控验证命令不存在：${executable}`, 503)
    }
    const st = statSync(realExec)
    if (!st.isFile() || (st.mode & 0o111) === 0) {
      throw new WorkbenchError('NOT_READY', `锁定的受控验证命令不可执行：${executable}`, 503)
    }
    return realExec
  }
  const rel = normalizeRelativePath(executable.replace(/^\.\//, ''))
  const realRoot = realpathSync(candidateProjectDir)
  const abs = resolve(realRoot, rel)
  let st
  try {
    st = lstatSync(abs)
  } catch {
    throw new WorkbenchError('NOT_READY', `候选工作区中不存在锁定的验证命令：${executable}`, 503)
  }
  if (st.isSymbolicLink() || !st.isFile() || (st.mode & 0o111) === 0 || !inside(realRoot, realpathSync(abs))) {
    throw new WorkbenchError('NOT_READY', `候选工作区中的验证命令无效或不可执行：${executable}`, 503)
  }
  return realpathSync(abs)
}

function collectSafeRuntimeDirs(executableReal: string, extraDirs: readonly string[] = []): string[] {
  const homeReal = canonicalExistingPath(homedir())
  const dirs = new Set<string>()
  const addIfSafe = (candidate: string) => {
    try {
      const real = realpathSync(candidate)
      if (!statSync(real).isDirectory()) return
      if (real === '/' || real === homeReal || real === '/Users') return
      if (isForbiddenHomeParentDir(real, homeReal)) return
      const lower = real.split('/').filter(Boolean).map(s => s.toLowerCase())
      if (lower.some(s => FORBIDDEN_CACHE_SEGMENTS.has(s) || FORBIDDEN_CACHE_BASENAMES.has(s))) return
      dirs.add(real)
    } catch {
      // Ignore missing runtime directory candidates.
    }
  }
  // Allow the executable's package/toolchain prefix (e.g. ~/.nvm/versions/node/v24.x.x or /opt/homebrew/Cellar/...).
  const execParent = dirname(executableReal)
  addIfSafe(execParent)
  if (execParent.endsWith('/bin')) addIfSafe(dirname(execParent))
  const nodeBin = dirname(realpathSync(process.execPath))
  addIfSafe(nodeBin)
  if (nodeBin.endsWith('/bin')) addIfSafe(dirname(nodeBin))
  for (const extra of extraDirs) addIfSafe(extra)
  return [...dirs].sort()
}

/** Build a macOS deny-default Seatbelt SBPL policy with dual credential isolation and zero outbound network. */
export function buildVerifierSeatbeltPolicy(params: {
  managedTrial?: boolean
  worktreeReal: string
  candidateProjectReal?: string
  ephemeralHomeReal: string
  ephemeralTmpReal: string
  mainCheckoutReal: string
  commonGitDirReal: string
  readOnlyCacheDirs: readonly string[]
  runtimeToolDirs: readonly string[]
}): { policy: string, defines: string[] } {
  const homeReal = canonicalExistingPath(homedir())
  const writableRoot = params.candidateProjectReal ?? params.worktreeReal
  const defines: string[] = [
    '-D', `WORKTREE=${writableRoot}`,
    '-D', `WORKTREE_GIT_POINTER=${join(params.worktreeReal, '.git')}`,
    '-D', `EPHEMERAL_HOME=${params.ephemeralHomeReal}`,
    '-D', `EPHEMERAL_TMP=${params.ephemeralTmpReal}`,
    '-D', `MAIN_CHECKOUT=${params.mainCheckoutReal}`,
    '-D', `COMMON_GIT_DIR=${params.commonGitDirReal}`,
    '-D', `HOST_SSH=${join(homeReal, '.ssh')}`,
    '-D', `HOST_KEYCHAINS=${join(homeReal, 'Library', 'Keychains')}`,
    '-D', `HOST_APP_SUPPORT=${join(homeReal, 'Library', 'Application Support')}`,
    '-D', `HOST_AWS=${join(homeReal, '.aws')}`,
    '-D', `HOST_GNUPG=${join(homeReal, '.gnupg')}`,
    '-D', `HOST_CONFIG=${join(homeReal, '.config')}`,
    '-D', `HOST_DOCKER=${join(homeReal, '.docker')}`,
    '-D', `HOST_KUBE=${join(homeReal, '.kube')}`,
    '-D', `HOST_PI=${join(homeReal, '.pi')}`,
    '-D', `HOST_NPMRC=${join(homeReal, '.npmrc')}`,
    '-D', `HOST_PYPIRC=${join(homeReal, '.pypirc')}`,
    '-D', `HOST_NETRC=${join(homeReal, '.netrc')}`,
    '-D', `HOST_GITCONFIG=${join(homeReal, '.gitconfig')}`,
    '-D', `HOST_GIT_CREDENTIALS=${join(homeReal, '.git-credentials')}`,
    '-D', `HOST_M2_SETTINGS=${join(homeReal, '.m2', 'settings.xml')}`,
    '-D', `HOST_M2_SECURITY=${join(homeReal, '.m2', 'settings-security.xml')}`,
    '-D', `HOST_GRADLE_PROPS=${join(homeReal, '.gradle', 'gradle.properties')}`,
    '-D', `HOST_CARGO_CREDS=${join(homeReal, '.cargo', 'credentials.toml')}`,
    '-D', `HOST_CARGO_CREDS_LEGACY=${join(homeReal, '.cargo', 'credentials')}`,
  ]

  const extraReadRules: string[] = []
  const extraExecRules: string[] = []
  params.runtimeToolDirs.forEach((dir, idx) => {
    const key = `TOOL_${idx}`
    defines.push('-D', `${key}=${dir}`)
    extraReadRules.push(`  (subpath (param "${key}"))`)
    extraExecRules.push(`  (subpath (param "${key}"))`)
  })
  params.readOnlyCacheDirs.forEach((dir, idx) => {
    const key = `CACHE_${idx}`
    defines.push('-D', `${key}=${dir}`)
    extraReadRules.push(`  (subpath (param "${key}"))`)
  })

  const policy = [
    '(version 1)',
    '(deny default)',
    '(import "system.sb")',
    '(allow process-fork process-exec*)',
    '(allow signal (target same-sandbox))',
    '(allow sysctl-read)',
    '(allow file-read-metadata)',
    '(allow mach-lookup)',
    '(deny mach-lookup',
    '  (global-name "com.apple.SecurityServer")',
    '  (global-name "com.apple.securityd.xpc")',
    '  (global-name "com.apple.security.agent")',
    '  (global-name "com.apple.secd")',
    '  (global-name "com.apple.ocspd")',
    '  (global-name-prefix "com.apple.security."))',
    '(deny network*)',
    '(allow file-read*',
    '  (subpath "/usr")',
    '  (subpath "/bin")',
    '  (subpath "/System")',
    '  (subpath "/Library/Apple")',
    '  (subpath "/Library/Frameworks")',
    '  (subpath "/opt/homebrew")',
    '  (subpath "/usr/local")',
    '  (subpath "/private/var/db")',
    '  (literal "/dev/null")',
    '  (literal "/dev/urandom")',
    '  (literal "/dev/random")',
    '  (literal "/dev/tty")',
    ...extraReadRules,
    ')',
    '(allow file-read* file-write* (subpath (param "WORKTREE")))',
    '(allow file-read* file-write* (subpath (param "EPHEMERAL_HOME")))',
    '(allow file-read* file-write* (subpath (param "EPHEMERAL_TMP")))',
    '(allow file-write-data (literal "/dev/null"))',
    '(deny file-link)',
    '(allow file-link file-map-executable (subpath (param "EPHEMERAL_TMP")))',
    '(allow file-map-executable',
    '  (subpath "/usr")',
    '  (subpath "/bin")',
    '  (subpath "/System")',
    '  (subpath "/opt/homebrew")',
    '  (subpath "/usr/local")',
    '  (subpath (param "WORKTREE"))',
    ...extraExecRules,
    ')',
    // Explicit hard denies placed last so they win over any broader subpath allow.
    '(deny file-read* file-write*',
    '  (literal (param "WORKTREE_GIT_POINTER"))',
    '  (subpath (param "WORKTREE_GIT_POINTER"))',
    '  (subpath (param "MAIN_CHECKOUT"))',
    '  (subpath (param "COMMON_GIT_DIR"))',
    '  (subpath (param "HOST_SSH"))',
    '  (subpath (param "HOST_KEYCHAINS"))',
    // A desktop trial may itself live in Application Support. Only its already
    // authorized project subtree is exempt. The Git pointer and main checkout
    // remain separate hard denies, as do all other application data.
    params.managedTrial
      ? '  (require-all (subpath (param "HOST_APP_SUPPORT")) (require-not (subpath (param "WORKTREE"))))'
      : '  (subpath (param "HOST_APP_SUPPORT"))',
    '  (subpath "/Library/Keychains")',
    '  (subpath (param "HOST_AWS"))',
    '  (subpath (param "HOST_GNUPG"))',
    '  (subpath (param "HOST_CONFIG"))',
    '  (subpath (param "HOST_DOCKER"))',
    '  (subpath (param "HOST_KUBE"))',
    '  (subpath (param "HOST_PI"))',
    '  (literal (param "HOST_NPMRC"))',
    '  (literal (param "HOST_PYPIRC"))',
    '  (literal (param "HOST_NETRC"))',
    '  (literal (param "HOST_GITCONFIG"))',
    '  (literal (param "HOST_GIT_CREDENTIALS"))',
    '  (literal (param "HOST_M2_SETTINGS"))',
    '  (literal (param "HOST_M2_SECURITY"))',
    '  (literal (param "HOST_GRADLE_PROPS"))',
    '  (literal (param "HOST_CARGO_CREDS"))',
    '  (literal (param "HOST_CARGO_CREDS_LEGACY"))',
    '  (regex #".*/\\.env($|\\..*)$")',
    '  (regex #".*/\\.npmrc$")',
    '  (regex #".*/\\.pypirc$")',
    '  (regex #".*/\\.netrc$")',
    '  (regex #".*/settings\\.xml$")',
    '  (regex #".*/settings-security\\.xml$")',
    '  (regex #".*/gradle\\.properties$")',
    '  (regex #".*/credentials\\.toml$")',
    '  (regex #".*/\\.cargo/credentials$")',
    '  (regex #".*/\\.git-credentials$")',
    ')',
  ].join('\n')

  return { policy, defines }
}

function captureBusinessSnapshot(
  candidateProjectDir: string,
  expectedArtifactPaths: readonly string[],
): { entries: Map<string, SnapshotEntry>, artifactPathsPresent: string[], snapshotDigest: string } {
  const realRoot = realpathSync(candidateProjectDir)
  const entries = new Map<string, SnapshotEntry>()
  const artifactPathsPresent: string[] = []

  const walk = (dir: string, relPrefix: string) => {
    let dirEntries
    try {
      dirEntries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    dirEntries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    for (const entry of dirEntries) {
      if (entry.name === '.git' || entry.name === 'node_modules') continue
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name
      if (matchesPathPrefix(rel, expectedArtifactPaths)) {
        artifactPathsPresent.push(rel)
        continue
      }
      const abs = join(dir, entry.name)
      const st = lstatSync(abs)
      if (st.isDirectory()) {
        walk(abs, rel)
      } else if (st.isSymbolicLink()) {
        const target = readlinkSync(abs)
        entries.set(rel, {
          relPath: rel,
          digest: sha256(`symlink:${target}`),
          mode: st.mode & 0o777,
          size: st.size,
          isSymlink: true,
          symlinkTarget: target,
        })
      } else if (st.isFile()) {
        const bytes = readFileSync(abs)
        entries.set(rel, {
          relPath: rel,
          digest: sha256(bytes),
          mode: st.mode & 0o777,
          size: bytes.length,
          isSymlink: false,
        })
      }
    }
  }

  walk(realRoot, '')
  const sorted = [...entries.values()].sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0))
  const snapshotDigest = sha256(JSON.stringify(sorted))
  return { entries, artifactPathsPresent: artifactPathsPresent.sort(), snapshotDigest }
}

function diffBusinessSnapshots(
  before: Map<string, SnapshotEntry>,
  after: Map<string, SnapshotEntry>,
): SideEffectViolation[] {
  const violations: SideEffectViolation[] = []
  for (const [relPath, afterEntry] of after) {
    const beforeEntry = before.get(relPath)
    if (!beforeEntry) {
      violations.push({ path: relPath, kind: 'added' })
    } else if (beforeEntry.digest !== afterEntry.digest || beforeEntry.isSymlink !== afterEntry.isSymlink) {
      violations.push({ path: relPath, kind: 'modified' })
    } else if (beforeEntry.mode !== afterEntry.mode) {
      violations.push({ path: relPath, kind: 'mode_changed' })
    }
  }
  for (const [relPath] of before) {
    if (!after.has(relPath)) {
      violations.push({ path: relPath, kind: 'removed' })
    }
  }
  violations.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  return violations
}

function writeAtomicBytes(absPath: string, bytes: Buffer, mode: number): void {
  mkdirSync(dirname(absPath), { recursive: true })
  const tmp = join(dirname(absPath), `.yss-rb-${process.pid}-${randomBytes(6).toString('hex')}.tmp`)
  try {
    writeFileSync(tmp, bytes, { mode, flag: 'wx' })
    renameSync(tmp, absPath)
    chmodSync(absPath, mode)
  } catch (error) {
    try {
      unlinkSync(tmp)
    } catch {
      // Best-effort temp cleanup.
    }
    throw error
  }
}

async function readBaseGitFile(
  candidate: Pick<DeliveryCandidate, 'worktree' | 'prefix' | 'baseHead'>,
  relPath: string,
): Promise<Buffer> {
  const gitRel = toGitRelativePath(candidate.prefix, relPath)
  const { stdout } = await execFileAsync(
    '/usr/bin/git',
    ['-C', candidate.worktree, 'show', `${candidate.baseHead}:${gitRel}`],
    { encoding: 'buffer', maxBuffer: 16 * 1024 * 1024, timeout: 10_000 },
  )
  return stdout
}

async function rollbackSideEffects(params: {
  candidate: Pick<DeliveryCandidate, 'worktree' | 'prefix' | 'baseHead'>
  candidateProjectDir: string
  before: Map<string, SnapshotEntry>
  violations: readonly SideEffectViolation[]
  backupDir: string
  backedUpPaths: ReadonlySet<string>
  expectedArtifactPaths: readonly string[]
  expectedDigest: string
}): Promise<{ ok: boolean, error: string | null }> {
  try {
    for (const v of params.violations) {
      const abs = join(params.candidateProjectDir, v.path)
      if (v.kind === 'added') {
        rmSync(abs, { force: true, recursive: true })
        continue
      }
      const beforeEntry = params.before.get(v.path)
      if (!beforeEntry) {
        rmSync(abs, { force: true, recursive: true })
        continue
      }
      // Clear any conflicting directory or symlink placed at the target path before restoring.
      if (existsSync(abs)) {
        try {
          const curSt = lstatSync(abs)
          if (curSt.isDirectory() || curSt.isSymbolicLink() || beforeEntry.isSymlink) {
            rmSync(abs, { force: true, recursive: true })
          }
        } catch {
          rmSync(abs, { force: true, recursive: true })
        }
      }
      if (beforeEntry.isSymlink && beforeEntry.symlinkTarget !== undefined) {
        mkdirSync(dirname(abs), { recursive: true })
        symlinkSync(beforeEntry.symlinkTarget, abs)
      } else if (params.backedUpPaths.has(v.path)) {
        const backupPath = join(params.backupDir, v.path)
        const bytes = readFileSync(backupPath)
        writeAtomicBytes(abs, bytes, beforeEntry.mode)
      } else {
        const bytes = await readBaseGitFile(params.candidate, v.path)
        writeAtomicBytes(abs, bytes, beforeEntry.mode)
      }
    }
    const verified = captureBusinessSnapshot(params.candidateProjectDir, params.expectedArtifactPaths)
    if (verified.snapshotDigest !== params.expectedDigest) {
      return { ok: false, error: '回滚后候选工作树业务快照摘要与验证前不一致。' }
    }
    return { ok: true, error: null }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

async function killProcessGroupReliably(pgid: number, graceMs = 1500): Promise<boolean> {
  if (!Number.isInteger(pgid) || pgid <= 0) return true
  const alive = () => {
    try {
      process.kill(-pgid, 0)
      return true
    } catch (error) {
      return (error as NodeJS.ErrnoException).code !== 'ESRCH'
    }
  }
  if (!alive()) return true
  try {
    process.kill(-pgid, 'SIGTERM')
  } catch {
    // Group may already be gone.
  }
  const deadline = Date.now() + graceMs
  while (Date.now() < deadline) {
    if (!alive()) return true
    await new Promise(r => setTimeout(r, 80))
  }
  try {
    process.kill(-pgid, 'SIGKILL')
  } catch {
    // Ignore ESRCH.
  }
  const killDeadline = Date.now() + 1000
  while (Date.now() < killDeadline) {
    if (!alive()) return true
    await new Promise(r => setTimeout(r, 60))
  }
  return !alive()
}

let capabilityCache: { expiresAt: number, result: VerifierCapabilityResult } | null = null

/**
 * Four-checkpoint Fail-Closed capability probe for macOS Apple Silicon Scoped Verifier.
 * Verifies platform, `sandbox-exec`, deny-default file credential blocking, and outbound network blocking.
 */
export async function probeScopedVerifierCapability(options: { force?: boolean } = {}): Promise<VerifierCapabilityResult> {
  const now = Date.now()
  if (!options.force && capabilityCache && capabilityCache.expiresAt > now) {
    return capabilityCache.result
  }
  const probedAt = new Date().toISOString()
  const missingCapabilities: string[] = []

  if (process.platform !== 'darwin' || process.arch !== 'arm64') {
    return {
      ready: false,
      platform: process.platform,
      arch: process.arch,
      missingCapabilities: ['supported-platform-macos-arm64'],
      reason: '受控验证运行器当前仅在 macOS Apple Silicon 完成隔离验收（Fail-Closed）。',
      probedAt,
    }
  }

  try {
    const st = statSync(DSH_SANDBOX_EXEC_PATH)
    if (!st.isFile() || (st.mode & 0o111) === 0) {
      missingCapabilities.push('sandbox-exec-binary')
    }
  } catch {
    missingCapabilities.push('sandbox-exec-binary')
  }

  if (missingCapabilities.length > 0) {
    return {
      ready: false,
      platform: process.platform,
      arch: process.arch,
      missingCapabilities,
      reason: '系统缺少可执行的 /usr/bin/sandbox-exec 隔离运行器。',
      probedAt,
    }
  }

  // Functional probe: verify deny-default file blocking and outbound network blocking actually enforce.
  const probeRoot = mkdtempSync(join(tmpdir(), 'yss-verifier-probe-'))
  chmodSync(probeRoot, 0o700)
  const workDir = join(probeRoot, 'work')
  const homeDir = join(probeRoot, 'home')
  const tmpDir = join(probeRoot, 'tmp')
  const mainDir = join(probeRoot, 'main')
  const gitDir = join(probeRoot, 'git')
  mkdirSync(workDir, { recursive: true, mode: 0o700 })
  mkdirSync(homeDir, { recursive: true, mode: 0o700 })
  mkdirSync(tmpDir, { recursive: true, mode: 0o700 })
  mkdirSync(mainDir, { recursive: true, mode: 0o700 })
  mkdirSync(gitDir, { recursive: true, mode: 0o700 })
  const sentinelPath = join(mainDir, '.env')
  writeFileSync(sentinelPath, 'YSS_PROBE_SENTINEL=secret\n', { mode: 0o600 })

  const probeServer = createServer()
  let probePort = 0
  try {
    await new Promise<void>((res, rej) => {
      probeServer.once('error', rej)
      probeServer.listen(0, '127.0.0.1', () => {
        probeServer.off('error', rej)
        const addr = probeServer.address()
        probePort = addr && typeof addr !== 'string' ? addr.port : 0
        res()
      })
    })
    const nodeExec = realpathSync(process.execPath)
    const runtimeToolDirs = collectSafeRuntimeDirs(nodeExec)
    const { policy, defines } = buildVerifierSeatbeltPolicy({
      worktreeReal: realpathSync(workDir),
      ephemeralHomeReal: realpathSync(homeDir),
      ephemeralTmpReal: realpathSync(tmpDir),
      mainCheckoutReal: realpathSync(mainDir),
      commonGitDirReal: realpathSync(gitDir),
      readOnlyCacheDirs: [],
      runtimeToolDirs,
    })
    const script = [
      "const fs = require('node:fs');",
      "const net = require('node:net');",
      'let fileBlocked = false;',
      `try { fs.readFileSync(${JSON.stringify(realpathSync(sentinelPath))}, 'utf8'); } catch (e) { fileBlocked = e.code === 'EPERM' || e.code === 'EACCES'; }`,
      `const sock = net.createConnection({ host: '127.0.0.1', port: ${probePort} });`,
      'const finish = (netBlocked) => { process.stdout.write(JSON.stringify({ fileBlocked, netBlocked })); process.exit(0); };',
      'sock.once("connect", () => { sock.destroy(); finish(false); });',
      'sock.once("error", () => finish(true));',
      'setTimeout(() => { sock.destroy(); finish(true); }, 1500);',
    ].join('\n')

    const { stdout } = await execFileAsync(
      DSH_SANDBOX_EXEC_PATH,
      [...defines, '-p', policy, nodeExec, '-e', script],
      {
        cwd: realpathSync(workDir),
        timeout: 6_000,
        env: {
          PATH: '/usr/bin:/bin',
          HOME: realpathSync(homeDir),
          TMPDIR: realpathSync(tmpDir),
        },
      },
    )
    const parsed = JSON.parse(stdout.trim()) as { fileBlocked?: boolean, netBlocked?: boolean }
    if (parsed.fileBlocked !== true) missingCapabilities.push('credential-file-isolation')
    if (parsed.netBlocked !== true) missingCapabilities.push('outbound-network-isolation')
  } catch (error) {
    missingCapabilities.push('sandbox-probe-execution')
    return {
      ready: false,
      platform: process.platform,
      arch: process.arch,
      missingCapabilities,
      reason: `受控验证隔离自检失败：${error instanceof Error ? error.message : String(error)}`,
      probedAt,
    }
  } finally {
    probeServer.close()
    rmSync(probeRoot, { recursive: true, force: true })
  }

  const result: VerifierCapabilityResult = {
    ready: missingCapabilities.length === 0,
    platform: process.platform,
    arch: process.arch,
    missingCapabilities,
    reason: missingCapabilities.length ? `隔离自检缺少必要能力：${missingCapabilities.join(', ')}` : null,
    probedAt,
  }
  if (result.ready) {
    capabilityCache = { expiresAt: Date.now() + CAPABILITY_CACHE_TTL_MS, result }
  }
  return result
}

async function runnerDigest(executable: string) {
  try {
    if (!statSync(executable).isFile()) return
    const hash = createHash('sha256').update(JSON.stringify([process.platform, process.arch, release()]))
    for await (const part of createReadStream(executable)) hash.update(part)
    return hash.digest('hex')
  } catch { return undefined }
}

/**
 * Execute one locked Scoped Verifier command inside an isolated macOS Seatbelt sandbox,
 * detect & automatically roll back any business source side effects, and persist an immutable native credential.
 */
export async function runScopedVerifier(options: RunVerifierOptions): Promise<StoredVerifierCredential> {
  const capability = await probeScopedVerifierCapability({ force: true })
  if (!capability.ready) {
    throw new WorkbenchError(
      'NOT_READY',
      capability.reason || '当前宿主环境未满足受控验证双重隔离与断网要求（Fail-Closed）。',
      503,
    )
  }

  const candidateProjectDir = candidateProjectDirectory(options.candidate)
  if (!existsSync(candidateProjectDir)) {
    throw new WorkbenchError('CONFLICT', '候选工作区不存在，无法执行受控验证。', 409)
  }

  // Validate filter argument before spawning anything (violations propagate to Mandate suspension).
  const filterArgs = validateVerifierFilterTarget(options.verifier, candidateProjectDir, options.filterTarget)
  const timeoutMs = Math.min(
    Math.max(options.timeoutMs ?? options.verifier.defaultTimeoutMs, MIN_TIMEOUT_MS),
    MAX_TIMEOUT_MS,
  )

  const runId = newId()
  const startedAt = new Date().toISOString()
  const startedMs = Date.now()

  // Re-validate cache dirs, pre-audit, snapshot, and executable — infrastructure errors persist runner_error (AC-04).
  let safeCacheDirs: string[]
  let preAudit: Awaited<ReturnType<typeof inspectCandidateAudit>>
  let preSnap: ReturnType<typeof captureBusinessSnapshot>
  let executableReal: string
  try {
    safeCacheDirs = options.verifier.readOnlyCacheDirs.map(d =>
      validateReadOnlyCacheDir(d, options.mainCheckoutRoot),
    )
    preAudit = await inspectCandidateAudit(options.candidate, {
      includePatch: false,
      expectedArtifactPaths: options.verifier.expectedArtifactPaths,
    })
    preSnap = captureBusinessSnapshot(candidateProjectDir, options.verifier.expectedArtifactPaths)
    executableReal = resolveExecutablePath(options.verifier.command[0], candidateProjectDir)
  } catch (error) {
    const finishedAt = new Date().toISOString()
    const msg = error instanceof Error ? error.message : String(error)
    return persistCredential(options, {
      id: runId,
      argv: [...options.verifier.command, ...filterArgs],
      filterTarget: options.filterTarget?.trim() || null,
      worktreeDigestBefore: 'unavailable',
      worktreeDigestAfter: 'unavailable',
      startedAt,
      finishedAt,
      durationMs: Date.now() - startedMs,
      exitCode: null,
      signal: null,
      status: 'runner_error',
      sideEffect: { detected: false, violations: [], rollbackStatus: 'not_needed', rollbackError: null },
      artifactPathsObserved: [],
      logText: `[runner_error] ${msg}\n`,
    })
  }

  // A cache or an excluded artifact tree is not part of the frozen source manifest.
  const runner = safeCacheDirs.length || options.verifier.expectedArtifactPaths.length
    ? undefined : await runnerDigest(executableReal)
  const argv = [executableReal, ...options.verifier.command.slice(1), ...filterArgs]

  // Prepare ephemeral isolated directories and backup pre-existing modified/untracked files for deterministic rollback.
  const runRoot = mkdtempSync(join(tmpdir(), 'yss-verifier-run-'))
  chmodSync(runRoot, 0o700)
  const ephemeralHome = join(runRoot, 'home')
  const ephemeralTmp = join(runRoot, 'tmp')
  const backupDir = join(runRoot, 'backup')
  mkdirSync(ephemeralHome, { recursive: true, mode: 0o700 })
  mkdirSync(ephemeralTmp, { recursive: true, mode: 0o700 })
  mkdirSync(backupDir, { recursive: true, mode: 0o700 })

  const backedUpPaths = new Set<string>()
  for (const [relPath, entry] of preSnap.entries) {
    if (entry.isSymlink) continue
    const src = join(candidateProjectDir, relPath)
    if (!existsSync(src)) continue
    const dst = join(backupDir, relPath)
    mkdirSync(dirname(dst), { recursive: true })
    copyFileSync(src, dst)
    backedUpPaths.add(relPath)
  }

  const leaseId = `verifier-${runId}`
  let exitCode: number | null = null
  let exitSignal: string | null = null
  let timedOut = false
  let runnerErrorMessage: string | null = null
  const logChunks: Buffer[] = []
  let logTotalBytes = 0
  let logTruncated = false

  const appendLog = (chunk: Buffer) => {
    if (logTotalBytes >= MAX_LOG_BLOB_BYTES) {
      logTruncated = true
      return
    }
    const remaining = MAX_LOG_BLOB_BYTES - logTotalBytes
    if (chunk.length > remaining) {
      logChunks.push(chunk.subarray(0, remaining))
      logTotalBytes += remaining
      logTruncated = true
    } else {
      logChunks.push(chunk)
      logTotalBytes += chunk.length
    }
  }

  try {
    const worktreeReal = realpathSync(options.candidate.worktree)
    const candidateProjectReal = realpathSync(candidateProjectDir)
    const managedTrial = isManagedTrial(options.store.directory, worktreeReal, candidateProjectReal)
    const upstream = materializeInputs(runRoot, options.upstream)
    const runtimeToolDirs = collectSafeRuntimeDirs(executableReal, options.extraReadableToolDirs)
    const { policy, defines } = buildVerifierSeatbeltPolicy({
      worktreeReal, managedTrial,
      candidateProjectReal,
      ephemeralHomeReal: realpathSync(ephemeralHome),
      ephemeralTmpReal: realpathSync(ephemeralTmp),
      mainCheckoutReal: realpathSync(options.mainCheckoutRoot),
      commonGitDirReal: realpathSync(options.commonGitDir),
      readOnlyCacheDirs: upstream ? [...safeCacheDirs, upstream] : safeCacheDirs,
      runtimeToolDirs,
    })

    const safeExecBin = dirname(executableReal)
    const safeNodeBin = dirname(canonicalExistingPath(process.execPath))
    const pathBins = [...[safeExecBin, safeNodeBin].filter(path => runtimeToolDirs.includes(path)),
      '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin']
    const cleanEnv: Record<string, string> = {
      ...options.verifier.extraEnv,
      ...(upstream && { YSS_UPSTREAM_DIR: upstream, YSS_UPSTREAM_DIGEST: options.upstream!.digest }),
      PATH: [...new Set(pathBins)].join(':'),
      HOME: realpathSync(ephemeralHome),
      TMPDIR: realpathSync(ephemeralTmp),
      LANG: 'en_US.UTF-8',
      CI: 'true',
      NO_COLOR: '1',
      GIT_TERMINAL_PROMPT: '0',
    }

    const child = spawn(DSH_SANDBOX_EXEC_PATH, [...defines, '-p', policy, ...argv], {
      cwd: candidateProjectReal,
      env: cleanEnv,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })

    const pgid = child.pid ?? -1
    if (pgid > 0) {
      options.store.saveExtension(ACTIVE_PROCESS_LEASE_KIND, leaseId, {
        id: leaseId,
        kind: 'verifier',
        pgid,
        pid: pgid,
        deliveryId: options.deliveryId ?? null,
        mandateId: options.mandateId ?? null,
        worktree: worktreeReal,
        startedAt,
        closedAt: null,
      })
    }

    child.stdout?.on('data', (chunk: Buffer) => appendLog(chunk))
    child.stderr?.on('data', (chunk: Buffer) => appendLog(chunk))

    await new Promise<void>((resolveWait) => {
      let settled = false
      const done = () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        options.signal?.removeEventListener('abort', onAbort)
        resolveWait()
      }

      const timer = setTimeout(() => {
        timedOut = true
        void killProcessGroupReliably(pgid).then((killed) => {
          if (!killed) {
            runnerErrorMessage = `受控验证超时后未能确认子进程组（pgid=${pgid}）完全回收。`
          }
          done()
        })
      }, timeoutMs)

      const onAbort = () => {
        void killProcessGroupReliably(pgid).then((killed) => {
          if (!killed) {
            runnerErrorMessage = `受控验证中止后未能确认子进程组（pgid=${pgid}）完全回收。`
          }
          done()
        })
      }
      if (options.signal?.aborted) {
        onAbort()
      } else {
        options.signal?.addEventListener('abort', onAbort, { once: true })
      }

      child.once('error', (err) => {
        runnerErrorMessage = `受控验证隔离启动失败：${err.message}`
        done()
      })
      child.once('close', (code, sig) => {
        exitCode = code
        exitSignal = sig
        // Ensure no stray grandchild survived inside the detached process group.
        void killProcessGroupReliably(pgid, 200).then((clean) => {
          if (!clean && !runnerErrorMessage) {
            runnerErrorMessage = `验证进程退出后子进程组（pgid=${pgid}）仍有残留进程。`
          }
          done()
        })
      })
    })

    const stillAlive = pgid > 0 && !(await killProcessGroupReliably(pgid, 0))
    if (pgid > 0 && !stillAlive) {
      options.store.deleteExtension(ACTIVE_PROCESS_LEASE_KIND, leaseId)
    } else if (stillAlive && !runnerErrorMessage) {
      runnerErrorMessage = `受控验证结束后进程组（pgid=${pgid}）仍存活，已保留进程租约待核对。`
    }

    // Post-run side-effect detection & deterministic rollback (FR-03.3 / AC-06).
    const postSnap = captureBusinessSnapshot(candidateProjectDir, options.verifier.expectedArtifactPaths)
    const violations = diffBusinessSnapshots(preSnap.entries, postSnap.entries)
    let rollbackStatus: 'not_needed' | 'rolled_back' | 'rollback_failed' = 'not_needed'
    let rollbackError: string | null = null

    if (violations.length > 0) {
      const rb = await rollbackSideEffects({
        candidate: options.candidate,
        candidateProjectDir,
        before: preSnap.entries,
        violations,
        backupDir,
        backedUpPaths,
        expectedArtifactPaths: options.verifier.expectedArtifactPaths,
        expectedDigest: preSnap.snapshotDigest,
      })
      rollbackStatus = rb.ok ? 'rolled_back' : 'rollback_failed'
      rollbackError = rb.error
    }

    const postAudit = await inspectCandidateAudit(options.candidate, {
      includePatch: false,
      expectedArtifactPaths: options.verifier.expectedArtifactPaths,
    })

    const finishedAt = new Date().toISOString()
    let status: VerifierOutcome
    if (violations.length > 0) {
      status = 'side_effect_blocked'
    } else if (runnerErrorMessage) {
      status = 'runner_error'
    } else if (timedOut) {
      status = 'timeout'
    } else if (exitCode === 0 && !exitSignal) {
      status = 'passed'
    } else {
      status = 'failed'
    }

    const rawLog = Buffer.concat(logChunks).toString('utf8')
    const logText =
      runnerErrorMessage && !rawLog.includes(runnerErrorMessage)
        ? `${rawLog}${rawLog.endsWith('\n') || !rawLog ? '' : '\n'}[runner_error] ${runnerErrorMessage}\n`
        : rawLog

    return persistCredential(options, {
      id: runId,
      argv,
      runnerDigest: runner && runner === await runnerDigest(executableReal) ? runner : undefined,
      filterTarget: options.filterTarget?.trim() || null,
      worktreeDigestBefore: preAudit.worktreeDigest,
      worktreeDigestAfter: postAudit.worktreeDigest,
      startedAt,
      finishedAt,
      durationMs: Date.now() - startedMs,
      exitCode,
      signal: exitSignal,
      status,
      sideEffect: {
        detected: violations.length > 0,
        violations,
        rollbackStatus,
        rollbackError,
      },
      artifactPathsObserved: postSnap.artifactPathsPresent,
      logText,
      logTruncated,
    })
  } finally {
    rmSync(runRoot, { recursive: true, force: true })
  }
}

function persistCredential(
  options: RunVerifierOptions,
  data: {
    id: string
    argv: string[]
    runnerDigest?: string
    filterTarget: string | null
    worktreeDigestBefore: string
    worktreeDigestAfter: string
    startedAt: string
    finishedAt: string
    durationMs: number
    exitCode: number | null
    signal: string | null
    status: VerifierOutcome
    sideEffect: StoredVerifierCredential['sideEffect']
    artifactPathsObserved: string[]
    logText: string
    logTruncated?: boolean
  },
): StoredVerifierCredential {
  const logBytesBuf = Buffer.from(data.logText || '(无输出)\n', 'utf8')
  const boundedBuf = logBytesBuf.length > MAX_LOG_BLOB_BYTES ? logBytesBuf.subarray(0, MAX_LOG_BLOB_BYTES) : logBytesBuf
  const logBlobSha256 = sha256(boundedBuf)
  const excerptBuf =
    boundedBuf.length > MAX_LOG_EXCERPT_BYTES
      ? boundedBuf.subarray(boundedBuf.length - MAX_LOG_EXCERPT_BYTES)
      : boundedBuf

  const credential: StoredVerifierCredential = {
    id: data.id,
    deliveryId: options.deliveryId ?? null,
    mandateId: options.mandateId ?? null,
    mandateRevision: options.mandateRevision ?? null,
    projectId: options.projectId,
    verifierId: options.verifier.id,
    verifierName: options.verifier.name,
    verifierConfigDigest: options.verifier.configDigest,
    upstreamDigest: options.upstream?.digest,
    argv: data.argv,
    runnerDigest: data.runnerDigest,
    filterTarget: data.filterTarget,
    worktreeDigestBefore: data.worktreeDigestBefore,
    worktreeDigestAfter: data.worktreeDigestAfter,
    startedAt: data.startedAt,
    finishedAt: data.finishedAt,
    durationMs: data.durationMs,
    exitCode: data.exitCode,
    signal: data.signal,
    status: data.status,
    sideEffect: data.sideEffect,
    artifactPathsObserved: data.artifactPathsObserved,
    measurements: options.verifier.reportsAcceptance && !data.logTruncated && boundedBuf.length === logBytesBuf.length
      ? verifierMeasurements(data.logText) : [],
    logBlobSha256,
    logBytes: boundedBuf.length,
    logTruncated: Boolean(data.logTruncated || logBytesBuf.length > MAX_LOG_BLOB_BYTES),
    logExcerpt: excerptBuf.toString('utf8'),
  }

  options.store.commitEffects({
    records: [{ kind: VERIFIER_CREDENTIAL_KIND, id: credential.id, payload: credential as ModelRow }],
    blobs: [{ sha256: logBlobSha256, bytes: boundedBuf }],
  })
  return credential
}

/** Manages pre-registered project verifiers and immutable native verifier credentials. */
export class ScopedVerifierService {
  constructor(private readonly workbench: { store: WorkbenchStore; project(id: string): ModelRow }) {}

  private get store(): WorkbenchStore { return this.workbench.store }
  hasActiveWorktreeLease(root: string): boolean {
    return this.store.extensionRows(ACTIVE_PROCESS_LEASE_KIND).some(row => row.worktree === root && !row.closedAt)
  }

  /** Probe current host Scoped Verifier isolation capability (Fail-Closed). */
  capability(force = false): Promise<VerifierCapabilityResult> { return probeScopedVerifierCapability({ force }) }
  runVerifier(options: RunVerifierOptions): Promise<StoredVerifierCredential> { return runScopedVerifier(options) }
  validateFilterTarget(v: StoredVerifierSpec, dir: string, target?: string | null): string[] { return validateVerifierFilterTarget(v, dir, target) }

  /** List pre-registered verifiers for a registered project. */
  listProjectVerifiers(projectId: string): StoredProjectVerifiers {
    const pid = identifier.parse(projectId)
    this.workbench.project(pid)
    const raw = this.store.extensionById(PROJECT_VERIFIERS_KIND, pid)
    if (!raw || !Array.isArray(raw.items)) {
      return { projectId: pid, version: 0, updatedAt: '', items: [] }
    }
    return {
      projectId: pid,
      version: typeof raw.version === 'number' ? raw.version : 0,
      updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
      items: raw.items as StoredVerifierSpec[],
    }
  }

  /** Replace a project's pre-registered verifier list with optimistic version locking and strict validation. */
  saveProjectVerifiers(projectId: string, body: unknown): StoredProjectVerifiers {
    const pid = identifier.parse(projectId)
    const project = this.workbench.project(pid)
    if (project.active === false) {
      throw new WorkbenchError('CONFLICT', '已停用工程无法维护受控验证项。', 409)
    }
    const rootPath = getRoot(project)
    const input = z.object({
      version: z.int().nonnegative(),
      items: z.array(verifierSpecInputSchema).max(32),
    }).strict().parse(body)

    const current = this.listProjectVerifiers(pid)
    if (current.version !== input.version) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '工程受控验证项已被更新，请刷新后重试。', 409)
    }
    const seenIds = new Set<string>()
    const normalized: StoredVerifierSpec[] = []
    for (const item of input.items) {
      if (seenIds.has(item.id)) {
        throw new WorkbenchError('INVALID_INPUT', `受控验证项标识重复：${item.id}`)
      }
      seenIds.add(item.id)
      normalized.push(normalizeVerifierSpec(item, rootPath))
    }

    const next: StoredProjectVerifiers = {
      projectId: pid,
      version: current.version + 1,
      updatedAt: new Date().toISOString(),
      items: normalized,
    }
    this.store.saveExtension(PROJECT_VERIFIERS_KIND, pid, next as ModelRow)
    return next
  }

  /** Read an immutable verifier credential record and its full raw log blob. */
  getCredential(credentialId: string): { credential: StoredVerifierCredential, logText: string } {
    const cid = opaqueId.parse(credentialId)
    const raw = this.store.extensionById(VERIFIER_CREDENTIAL_KIND, cid) as StoredVerifierCredential | null
    if (!raw || typeof raw.logBlobSha256 !== 'string') {
      throw new WorkbenchError('NOT_FOUND', '找不到指定的原生验证凭证。', 404)
    }
    const bytes = this.store.readArtifactBlob(raw.logBlobSha256)
    if (sha256(bytes) !== raw.logBlobSha256) throw new WorkbenchError('RECOVERY_REQUIRED', '原生验证日志摘要不符。', 409)
    const logText = new TextDecoder('utf-8', { fatal: false }).decode(bytes)
    if (raw.measurements?.length && (raw.logTruncated ||
        JSON.stringify(raw.measurements) !== JSON.stringify(verifierMeasurements(logText)))) {
      throw new WorkbenchError('RECOVERY_REQUIRED', '原生验证的逐项结果与实际日志不符。', 409)
    }
    return { credential: raw, logText }
  }
}
