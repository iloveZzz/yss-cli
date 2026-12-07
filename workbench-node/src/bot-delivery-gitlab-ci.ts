import { execFile } from 'node:child_process'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { connectForge, type Forge, ForgeReadError, forgeText, record, type Repository } from './forge.js'
import { verifyRepository } from './forge-reads.js'
import { WorkbenchError } from './protocol.js'
import { MAX_BASIS_BYTES } from './bot-delivery-evidence.js'

const execFileAsync = promisify(execFile)

export interface FrozenChangeForTree {
  path: string
  previousPath?: string | null
  after: string | null
  afterBlobSha256?: string | null
  afterByteLength?: number | null
  afterDescriptor: { mode: number } | null
}

export interface FrozenSnapshotForGitLabCi {
  id: string
  revision: number
  digest: string
  baseline: string
  prefix?: string
  losslessTreeOid?: string | null
  changes: FrozenChangeForTree[]
}

export interface GitLabCiVerificationResult {
  verified: boolean
  outcome: 'passed' | 'unverified'
  reason: string
  reference: string
  basisText: string
  repoSlug: string
  repoOrigin: string
  jobId: number | null
  pipelineId: number | null
  jobName: string | null
  jobStage: string | null
  jobStatus: string | null
  jobCommitSha: string | null
  expectedTreeOid: string | null
  actualTreeOid: string | null
}

export interface VerifyGitLabCiParams {
  repoRoot: string
  repo: Repository
  frozen: FrozenSnapshotForGitLabCi
  jobRef: string
  signal?: AbortSignal
  /** Resolve lossless frozen file bytes by SHA-256 from artifact_blobs. */
  resolveBlob?: (sha256: string, size?: number) => Uint8Array
  /** Optional Forge client override for isolated verification tests. */
  forgeClient?: Forge
}

const SHA_RE = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/i
const LEGACY_DIGEST_RE = /^[0-9a-f]{64}$/i
const JOB_ID_RE = /^\d+$/

/**
 * Parse a GitLab Job reference: either a positive integer job ID or a full GitLab Job URL
 * (`http(s)://<host>/<group>/<project>/-/jobs/<id>` or `/jobs/<id>`).
 */
export function parseGitLabJobReference(
  raw: string,
  expectedRepo: Repository,
): { jobId: number, crossRepoError: string | null } {
  const trimmed = raw.trim()
  if (!trimmed || /[\r\n\0\x00-\x1f\x7f]/.test(trimmed)) {
    throw new WorkbenchError('INVALID_INPUT', '请提供有效的 GitLab Job 编号或单行 Job 链接。')
  }
  if (JOB_ID_RE.test(trimmed)) {
    const id = Number(trimmed)
    if (!Number.isSafeInteger(id) || id <= 0) {
      throw new WorkbenchError('INVALID_INPUT', 'GitLab Job 编号须为正整数。')
    }
    return { jobId: id, crossRepoError: null }
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new WorkbenchError('INVALID_INPUT', '无法解析 GitLab Job 链接或编号，请提供正整数或完整 Job URL。')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new WorkbenchError('INVALID_INPUT', 'GitLab Job 链接仅支持 http 或 https 协议。')
  }
  const match = /^\/(.+?)\/(?:-\/)?jobs\/(\d+)(?:\/.*)?$/i.exec(parsed.pathname)
  if (!match) {
    throw new WorkbenchError('INVALID_INPUT', 'GitLab Job 链接格式无效，应包含 /-/jobs/<编号>。')
  }
  const urlSlug = match[1].replace(/^\/+|\/+$/g, '')
  const id = Number(match[2])
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new WorkbenchError('INVALID_INPUT', 'GitLab Job 编号须为正整数。')
  }
  if (parsed.origin !== expectedRepo.origin) {
    return {
      jobId: id,
      crossRepoError: `Job 链接所属实例（${parsed.origin}）与当前实现工程登记的 GitLab 实例（${expectedRepo.origin}）不一致。`,
    }
  }
  if (urlSlug.toLowerCase() !== expectedRepo.slug.toLowerCase()) {
    return {
      jobId: id,
      crossRepoError: `Job 链接所属仓库（${urlSlug}）与当前实现工程仓库（${expectedRepo.slug}）不一致。`,
    }
  }
  return { jobId: id, crossRepoError: null }
}

async function runGit(
  args: string[],
  options: { cwd?: string, env?: NodeJS.ProcessEnv, input?: string | Uint8Array } = {},
): Promise<string> {
  const { stdout } = await new Promise<{ stdout: string, stderr: string }>((resolve, reject) => {
    const child = execFile(
      '/usr/bin/git',
      args,
      {
        cwd: options.cwd,
        env: options.env,
        maxBuffer: 16 * 1024 * 1024,
        timeout: 15_000,
      },
      (err, stdout, stderr) => {
        if (err) {
          const detail = stderr?.trim() || err.message
          reject(new Error(`git ${args[0]} failed: ${detail}`))
          return
        }
        resolve({ stdout, stderr })
      },
    )
    if (options.input !== undefined && child.stdin) {
      if (typeof options.input === 'string') child.stdin.end(options.input, 'utf8')
      else child.stdin.end(options.input)
    }
  })
  return stdout.trim()
}

function withPrefix(prefix: string | undefined, relPath: string): string {
  const cleanRel = relPath.replace(/^\/+/, '')
  const cleanPrefix = (prefix ?? '').replace(/^\/+|\/+$/g, '')
  return cleanPrefix ? `${cleanPrefix}/${cleanRel}` : cleanRel
}

/**
 * Compute the exact Git tree OID produced by applying `frozen.changes` on top of `frozen.baseline`,
 * using an isolated temporary index & object directory so the repository's `.git/index`, `.git/objects`,
 * and working tree are never modified.
 */
export async function computeExpectedFrozenTreeOid(
  repoRoot: string,
  frozen: FrozenSnapshotForGitLabCi,
  resolveBlob?: (sha256: string, size?: number) => Uint8Array,
): Promise<string> {
  if (!SHA_RE.test(frozen.baseline)) {
    throw new WorkbenchError('CONFLICT', `冻结快照基线提交无效：${frozen.baseline}`, 409)
  }

  const nonDeleted = frozen.changes.filter(c => c.after !== null)
  const allHaveBlobs = Boolean(resolveBlob) && nonDeleted.every(c => typeof c.afterBlobSha256 === 'string' && c.afterBlobSha256.length > 0)
  if (!allHaveBlobs && frozen.losslessTreeOid && SHA_RE.test(frozen.losslessTreeOid)) {
    return frozen.losslessTreeOid
  }

  const gitDir = await runGit(['rev-parse', '--absolute-git-dir'], { cwd: repoRoot })
  const commonDir = await runGit(['rev-parse', '--git-common-dir'], { cwd: repoRoot })
  const realObjectsDir = join(commonDir.startsWith('/') ? commonDir : join(repoRoot, commonDir), 'objects')

  const scratch = await mkdtemp(join(tmpdir(), 'yss-gitlab-ci-tree-'))
  const tempIndex = join(scratch, 'index')
  const tempObjects = join(scratch, 'objects')
  await mkdir(tempObjects, { recursive: true })

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',
    GIT_DIR: gitDir,
    GIT_INDEX_FILE: tempIndex,
    GIT_OBJECT_DIRECTORY: tempObjects,
    GIT_ALTERNATE_OBJECT_DIRECTORIES: realObjectsDir,
  }

  try {
    await runGit(['read-tree', frozen.baseline], { env })
    for (const change of frozen.changes) {
      const normalizedPath = withPrefix(frozen.prefix, change.path)
      if (!normalizedPath || normalizedPath.includes('..') || normalizedPath.includes('\0')) {
        throw new WorkbenchError('CONFLICT', `冻结快照包含非法路径：${change.path}`, 409)
      }
      if (change.after === null) {
        await runGit(['update-index', '--force-remove', '--', normalizedPath], { env })
      } else {
        if (change.previousPath && change.previousPath !== change.path) {
          const prevNormalized = withPrefix(frozen.prefix, change.previousPath)
          await runGit(['update-index', '--force-remove', '--', prevNormalized], { env })
        }
        let payload: string | Uint8Array
        if (change.afterBlobSha256 && resolveBlob) {
          payload = resolveBlob(change.afterBlobSha256, change.afterByteLength ?? undefined)
        } else if (LEGACY_DIGEST_RE.test(change.after) || change.after === 'modified') {
          throw new WorkbenchError(
            'CONFLICT',
            `历史冻结版本 ${frozen.id} 未保存文件无损正文（${change.path} 仅存摘要），无法精确核算提交树。`,
            409,
          )
        } else {
          payload = change.after
        }
        const blobOid = await runGit(['hash-object', '-w', '--stdin'], { env, input: payload })
        const mode = change.afterDescriptor && (change.afterDescriptor.mode & 0o111) !== 0 ? '100755' : '100644'
        await runGit(['update-index', '--add', '--cacheinfo', `${mode},${blobOid},${normalizedPath}`], { env })
      }
    }
    const treeOid = await runGit(['write-tree'], { env })
    if (!SHA_RE.test(treeOid)) {
      throw new Error(`unexpected tree oid: ${treeOid}`)
    }
    return treeOid
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}

export async function resolveLocalCommitTreeOid(repoRoot: string, commitSha: string): Promise<string | null> {
  if (!SHA_RE.test(commitSha)) return null
  try {
    const out = await runGit(['rev-parse', '--verify', `${commitSha}^{tree}`], { cwd: repoRoot })
    return SHA_RE.test(out) ? out : null
  } catch {
    return null
  }
}

export function buildCiBasisText(summaryLines: string[], traceExcerpt: string | null, excerptLabel = 'CI 作业输出摘录'): string {
  const header = summaryLines.join('\n')
  if (!traceExcerpt) return header
  const prefix = `${header}\n\n--- ${excerptLabel} ---\n`
  const prefixBytes = Buffer.byteLength(prefix, 'utf8')
  const budget = Math.max(0, MAX_BASIS_BYTES - prefixBytes - 64)
  if (budget <= 0) return header
  let excerpt = traceExcerpt.replace(/\0/g, '')
  if (Buffer.byteLength(excerpt, 'utf8') > budget) {
    // Keep the tail of the CI job log where test summaries normally appear.
    const buf = Buffer.from(excerpt, 'utf8')
    excerpt = '[...已截断前置日志...]\n' + buf.subarray(buf.byteLength - budget).toString('utf8')
  }
  return prefix + excerpt
}

function buildBasisText(summaryLines: string[], traceExcerpt: string | null): string {
  return buildCiBasisText(summaryLines, traceExcerpt, 'GitLab Job 输出摘录')
}

/**
 * Verify a real GitLab CI Job against a frozen delivery snapshot (AC-08, AC-09, AC-11).
 * Only marks `verified=true` (`outcome='passed'`) when:
 * 1. The job belongs to the same GitLab instance & repository as the registered implementation project;
 * 2. The job is accessible and completed with `status === 'success'`;
 * 3. The job commit's Git tree OID strictly matches `baseline + frozen.changes`.
 * Any mismatch, failure, or inaccessible job returns `verified=false` (`outcome='unverified'`, i.e. 待核实).
 */
export async function verifyGitLabCiJob(params: VerifyGitLabCiParams): Promise<GitLabCiVerificationResult> {
  const { repoRoot, repo, frozen, jobRef } = params
  if (repo.platform !== 'gitlab') {
    throw new WorkbenchError('INVALID_INPUT', '当前实现工程的远端仓库不是 GitLab，无法核实 GitLab CI 凭证。')
  }

  const parsedRef = parseGitLabJobReference(jobRef, repo)
  const fallbackReference = `${repo.origin}/${repo.slug}/-/jobs/${parsedRef.jobId}`
  if (parsedRef.crossRepoError) {
    const reason = parsedRef.crossRepoError
    return {
      verified: false,
      outcome: 'unverified',
      reason,
      reference: jobRef.trim().slice(0, 2048),
      basisText: buildBasisText([
        'GitLab CI 凭证核验结果：待核实（仓库或实例不匹配）',
        `登记工程仓库：${repo.origin}/${repo.slug}`,
        `冻结版本：${frozen.id}（digest: ${frozen.digest}）`,
        `核验原因：${reason}`,
      ], null),
      repoSlug: repo.slug,
      repoOrigin: repo.origin,
      jobId: parsedRef.jobId,
      pipelineId: null,
      jobName: null,
      jobStage: null,
      jobStatus: null,
      jobCommitSha: null,
      expectedTreeOid: null,
      actualTreeOid: null,
    }
  }

  let expectedTreeOid: string | null = null
  try {
    expectedTreeOid = await computeExpectedFrozenTreeOid(repoRoot, frozen, params.resolveBlob)
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    const reason = `无法基于冻结基线与差异计算目标提交树：${msg}`
    return {
      verified: false,
      outcome: 'unverified',
      reason,
      reference: fallbackReference,
      basisText: buildBasisText([
        'GitLab CI 凭证核验结果：待核实（冻结树计算失败）',
        `登记工程仓库：${repo.origin}/${repo.slug}`,
        `冻结版本：${frozen.id}（baseline: ${frozen.baseline}，digest: ${frozen.digest}）`,
        `核验原因：${reason}`,
      ], null),
      repoSlug: repo.slug,
      repoOrigin: repo.origin,
      jobId: parsedRef.jobId,
      pipelineId: null,
      jobName: null,
      jobStage: null,
      jobStatus: null,
      jobCommitSha: null,
      expectedTreeOid: null,
      actualTreeOid: null,
    }
  }

  const signal = params.signal ?? AbortSignal.timeout(20_000)
  const encodedSlug = encodeURIComponent(repo.slug)
  let jobData: Record<string, unknown>
  let traceText: string | null = null

  try {
    const client = params.forgeClient ?? await connectForge(repo, signal)
    await verifyRepository(repo, client)
    jobData = record((await client.get(`projects/${encodedSlug}/jobs/${parsedRef.jobId}`)).data)
    try {
      const trace = await client.getText(`projects/${encodedSlug}/jobs/${parsedRef.jobId}/trace`, {}, 64 * 1024)
      traceText = trace.text || null
    } catch {
      traceText = null
    }
  } catch (err) {
    const detail = err instanceof ForgeReadError
      ? `${err.problem.message}（${err.problem.code}）`
      : (err instanceof Error ? err.message : String(err))
    const reason = `无法访问或核实 GitLab Job #${parsedRef.jobId}：${detail}`
    return {
      verified: false,
      outcome: 'unverified',
      reason,
      reference: fallbackReference,
      basisText: buildBasisText([
        'GitLab CI 凭证核验结果：待核实（远端作业不可访问）',
        `登记工程仓库：${repo.origin}/${repo.slug}`,
        `目标 Job：#${parsedRef.jobId}`,
        `冻结版本：${frozen.id}（baseline: ${frozen.baseline}，expectedTree: ${expectedTreeOid}）`,
        `核验原因：${reason}`,
      ], null),
      repoSlug: repo.slug,
      repoOrigin: repo.origin,
      jobId: parsedRef.jobId,
      pipelineId: null,
      jobName: null,
      jobStage: null,
      jobStatus: null,
      jobCommitSha: null,
      expectedTreeOid,
      actualTreeOid: null,
    }
  }

  const jobId = typeof jobData.id === 'number' && Number.isSafeInteger(jobData.id) ? jobData.id : parsedRef.jobId
  const jobName = forgeText(jobData.name)
  const jobStage = forgeText(jobData.stage)
  const jobStatus = forgeText(jobData.status)?.toLowerCase() ?? null
  const webUrl = forgeText(jobData.web_url) ?? fallbackReference
  const pipelineObj = jobData.pipeline && typeof jobData.pipeline === 'object' && !Array.isArray(jobData.pipeline)
    ? (jobData.pipeline as Record<string, unknown>)
    : null
  const commitObj = jobData.commit && typeof jobData.commit === 'object' && !Array.isArray(jobData.commit)
    ? (jobData.commit as Record<string, unknown>)
    : null
  const pipelineId = pipelineObj && typeof pipelineObj.id === 'number' && Number.isSafeInteger(pipelineObj.id)
    ? pipelineObj.id
    : null
  const jobCommitSha = forgeText(commitObj?.id) ?? forgeText(pipelineObj?.sha) ?? null

  const actualTreeOid = jobCommitSha ? await resolveLocalCommitTreeOid(repoRoot, jobCommitSha) : null

  const failures: string[] = []
  if (jobStatus !== 'success') {
    failures.push(`Job 状态为「${jobStatus ?? '未知'}」，非 success`)
  }
  if (!jobCommitSha) {
    failures.push('Job 响应缺少提交 SHA，无法核对候选内容')
  } else if (!actualTreeOid) {
    failures.push(`本机 Git 仓库尚未包含作业提交 ${jobCommitSha}，请先拉取（fetch）后再重新核对`)
  } else if (actualTreeOid !== expectedTreeOid) {
    failures.push(`作业提交树（${actualTreeOid}）与冻结候选提交树（${expectedTreeOid}）不一致`)
  }

  const verified = failures.length === 0
  const outcome: 'passed' | 'unverified' = verified ? 'passed' : 'unverified'
  const reason = verified
    ? `GitLab Job #${jobId}（Pipeline #${pipelineId ?? '-'}）已成功且提交树 ${actualTreeOid} 与冻结候选完全一致。`
    : `待核实：${failures.join('；')}。`

  const summaryLines = [
    `GitLab CI 凭证核验结果：${verified ? '已核实通过' : '待核实'}`,
    `仓库：${repo.origin}/${repo.slug}`,
    `Pipeline：#${pipelineId ?? '-'} | Job：#${jobId}（${jobName ?? '-'} / ${jobStage ?? '-'}）`,
    `Job 链接：${webUrl}`,
    `Job 状态：${jobStatus ?? '未知'}`,
    `作业提交 SHA：${jobCommitSha ?? '缺失'}`,
    `冻结版本：${frozen.id}（rev ${frozen.revision}，baseline: ${frozen.baseline}，digest: ${frozen.digest}）`,
    `期望提交树（baseline + 冻结差异）：${expectedTreeOid}`,
    `实际作业提交树：${actualTreeOid ?? '未找到'}`,
    `核验结论：${reason}`,
  ]

  return {
    verified,
    outcome,
    reason,
    reference: webUrl,
    basisText: buildBasisText(summaryLines, traceText),
    repoSlug: repo.slug,
    repoOrigin: repo.origin,
    jobId,
    pipelineId,
    jobName,
    jobStage,
    jobStatus,
    jobCommitSha,
    expectedTreeOid,
    actualTreeOid,
  }
}
