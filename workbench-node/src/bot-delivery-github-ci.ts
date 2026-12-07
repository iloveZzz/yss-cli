import {
  buildCiBasisText,
  computeExpectedFrozenTreeOid,
  resolveLocalCommitTreeOid,
  type FrozenSnapshotForGitLabCi,
} from './bot-delivery-gitlab-ci.js'
import { connectForge, type Forge, ForgeReadError, forgeText, record, type Repository } from './forge.js'
import { verifyRepository } from './forge-reads.js'
import { WorkbenchError } from './protocol.js'

export interface GitHubCiVerificationResult {
  verified: boolean
  outcome: 'passed' | 'unverified'
  reason: string
  reference: string
  basisText: string
  repoSlug: string
  repoOrigin: string
  kind: 'job' | 'run' | 'checkRun'
  targetId: number | null
  runId: number | null
  name: string | null
  status: string | null
  conclusion: string | null
  commitSha: string | null
  expectedTreeOid: string | null
  actualTreeOid: string | null
  treeSource: 'local' | 'remoteCommit' | null
}

export interface VerifyGitHubCiParams {
  repoRoot: string
  repo: Repository
  frozen: FrozenSnapshotForGitLabCi
  ciRef: string
  signal?: AbortSignal
  resolveBlob?: (sha256: string, size?: number) => Uint8Array
  /** Optional Forge client override for isolated verification tests. */
  forgeClient?: Forge
}

const ID_RE = /^\d+$/
const SHA_RE = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/i

export interface ParsedGitHubCiRef {
  kind: 'job' | 'run' | 'checkRun' | 'auto'
  id: number
  runId: number | null
  crossRepoError: string | null
}

/**
 * Parse a GitHub Actions Job / Workflow Run / Check Run URL or positive integer ID.
 * Supported URL patterns:
 * - https://github.com/<owner>/<repo>/actions/runs/<runId>/job(s)/<jobId>
 * - https://github.com/<owner>/<repo>/actions/runs/<runId>
 * - https://github.com/<owner>/<repo>/runs/<checkRunId>
 */
export function parseGitHubCiReference(raw: string, expectedRepo: Repository): ParsedGitHubCiRef {
  const trimmed = raw.trim()
  if (!trimmed || /[\r\n\0\x00-\x1f\x7f]/.test(trimmed)) {
    throw new WorkbenchError('INVALID_INPUT', '请提供有效的 GitHub Actions Run/Job 编号或单行链接。')
  }
  if (ID_RE.test(trimmed)) {
    const id = Number(trimmed)
    if (!Number.isSafeInteger(id) || id <= 0) {
      throw new WorkbenchError('INVALID_INPUT', 'GitHub Actions 编号须为正整数。')
    }
    return { kind: 'auto', id, runId: null, crossRepoError: null }
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new WorkbenchError('INVALID_INPUT', '无法解析 GitHub Actions 链接或编号，请提供正整数或完整 URL。')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new WorkbenchError('INVALID_INPUT', 'GitHub Actions 链接仅支持 http 或 https 协议。')
  }

  let urlSlug = ''
  let kind: 'job' | 'run' | 'checkRun'
  let id: number
  let runId: number | null = null

  const jobMatch = /^\/([^/]+\/[^/]+)\/actions\/runs\/(\d+)\/jobs?\/(\d+)(?:\/.*)?$/i.exec(parsed.pathname)
  const runMatch = /^\/([^/]+\/[^/]+)\/actions\/runs\/(\d+)(?:\/.*)?$/i.exec(parsed.pathname)
  const checkMatch = /^\/([^/]+\/[^/]+)\/runs\/(\d+)(?:\/.*)?$/i.exec(parsed.pathname)

  if (jobMatch) {
    urlSlug = jobMatch[1]
    kind = 'job'
    runId = Number(jobMatch[2])
    id = Number(jobMatch[3])
  } else if (runMatch) {
    urlSlug = runMatch[1]
    kind = 'run'
    runId = Number(runMatch[2])
    id = runId
  } else if (checkMatch) {
    urlSlug = checkMatch[1]
    kind = 'checkRun'
    id = Number(checkMatch[2])
  } else {
    throw new WorkbenchError(
      'INVALID_INPUT',
      'GitHub Actions 链接格式无效，应为 /actions/runs/<runId>、/actions/runs/<runId>/job/<jobId> 或 /runs/<checkRunId>。',
    )
  }

  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new WorkbenchError('INVALID_INPUT', 'GitHub Actions 编号须为正整数。')
  }
  if (parsed.origin !== expectedRepo.origin) {
    return {
      kind,
      id,
      runId,
      crossRepoError: `CI 链接所属实例（${parsed.origin}）与当前实现工程登记的 GitHub 实例（${expectedRepo.origin}）不一致。`,
    }
  }
  if (urlSlug.toLowerCase() !== expectedRepo.slug.toLowerCase()) {
    return {
      kind,
      id,
      runId,
      crossRepoError: `CI 链接所属仓库（${urlSlug}）与当前实现工程仓库（${expectedRepo.slug}）不一致。`,
    }
  }
  return { kind, id, runId, crossRepoError: null }
}

function isNotFoundForgeError(err: unknown): boolean {
  return err instanceof ForgeReadError && (err.status === 404 || err.problem.code === 'notFound')
}

/**
 * Verify a real GitHub Actions Job / Workflow Run / Check Run against a frozen delivery snapshot.
 * Only marks `verified=true` (`outcome='passed'`) when:
 * 1. The run/job belongs to the registered GitHub instance & repository;
 * 2. The run/job is completed with `conclusion === 'success'`;
 * 3. The head commit's Git tree OID strictly matches `baseline + frozen.changes`.
 */
export async function verifyGitHubCiRun(params: VerifyGitHubCiParams): Promise<GitHubCiVerificationResult> {
  const { repoRoot, repo, frozen, ciRef } = params
  if (repo.platform !== 'github') {
    throw new WorkbenchError('INVALID_INPUT', '当前实现工程的远端仓库不是 GitHub，无法核实 GitHub Actions 凭证。')
  }

  const parsedRef = parseGitHubCiReference(ciRef, repo)
  const fallbackReference = parsedRef.kind === 'run'
    ? `${repo.origin}/${repo.slug}/actions/runs/${parsedRef.id}`
    : parsedRef.kind === 'checkRun'
      ? `${repo.origin}/${repo.slug}/runs/${parsedRef.id}`
      : parsedRef.runId
        ? `${repo.origin}/${repo.slug}/actions/runs/${parsedRef.runId}/job/${parsedRef.id}`
        : `${repo.origin}/${repo.slug}/actions/runs/${parsedRef.id}`

  if (parsedRef.crossRepoError) {
    const reason = parsedRef.crossRepoError
    return {
      verified: false,
      outcome: 'unverified',
      reason,
      reference: ciRef.trim().slice(0, 2048),
      basisText: buildCiBasisText([
        'GitHub Actions 凭证核验结果：待核实（仓库或实例不匹配）',
        `登记工程仓库：${repo.origin}/${repo.slug}`,
        `冻结版本：${frozen.id}（digest: ${frozen.digest}）`,
        `核验原因：${reason}`,
      ], null, 'GitHub Actions 输出摘录'),
      repoSlug: repo.slug,
      repoOrigin: repo.origin,
      kind: parsedRef.kind === 'auto' ? 'job' : parsedRef.kind,
      targetId: parsedRef.id,
      runId: parsedRef.runId,
      name: null,
      status: null,
      conclusion: null,
      commitSha: null,
      expectedTreeOid: null,
      actualTreeOid: null,
      treeSource: null,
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
      basisText: buildCiBasisText([
        'GitHub Actions 凭证核验结果：待核实（冻结树计算失败）',
        `登记工程仓库：${repo.origin}/${repo.slug}`,
        `冻结版本：${frozen.id}（baseline: ${frozen.baseline}，digest: ${frozen.digest}）`,
        `核验原因：${reason}`,
      ], null, 'GitHub Actions 输出摘录'),
      repoSlug: repo.slug,
      repoOrigin: repo.origin,
      kind: parsedRef.kind === 'auto' ? 'job' : parsedRef.kind,
      targetId: parsedRef.id,
      runId: parsedRef.runId,
      name: null,
      status: null,
      conclusion: null,
      commitSha: null,
      expectedTreeOid: null,
      actualTreeOid: null,
      treeSource: null,
    }
  }

  const signal = params.signal ?? AbortSignal.timeout(20_000)
  let resolvedKind: 'job' | 'run' | 'checkRun' = parsedRef.kind === 'auto' ? 'job' : parsedRef.kind
  let payload: Record<string, unknown>
  let traceText: string | null = null
  let client: Forge

  try {
    client = params.forgeClient ?? await connectForge(repo, signal)
    await verifyRepository(repo, client)

    const fetchByKind = async (k: 'job' | 'run' | 'checkRun') => {
      if (k === 'job') return record((await client.get(`repos/${repo.slug}/actions/jobs/${parsedRef.id}`)).data)
      if (k === 'run') return record((await client.get(`repos/${repo.slug}/actions/runs/${parsedRef.id}`)).data)
      return record((await client.get(`repos/${repo.slug}/check-runs/${parsedRef.id}`)).data)
    }

    if (parsedRef.kind !== 'auto') {
      payload = await fetchByKind(parsedRef.kind)
    } else {
      const order: Array<'job' | 'run' | 'checkRun'> = ['run', 'job', 'checkRun']
      let found: Record<string, unknown> | null = null
      let lastErr: unknown = null
      for (const candidateKind of order) {
        try {
          found = await fetchByKind(candidateKind)
          resolvedKind = candidateKind
          break
        } catch (err) {
          if (isNotFoundForgeError(err)) {
            lastErr = err
            continue
          }
          throw err
        }
      }
      if (!found) throw lastErr ?? new Error(`未找到编号为 ${parsedRef.id} 的 GitHub Actions 记录`)
      payload = found
    }

    if (resolvedKind === 'job') {
      try {
        const log = await client.getText(`repos/${repo.slug}/actions/jobs/${parsedRef.id}/logs`, {}, 64 * 1024)
        traceText = log.text || null
      } catch {
        traceText = null
      }
    } else if (resolvedKind === 'checkRun') {
      const out = payload.output && typeof payload.output === 'object' && !Array.isArray(payload.output)
        ? (payload.output as Record<string, unknown>)
        : null
      const pieces = [forgeText(out?.title), forgeText(out?.summary), forgeText(out?.text)].filter(Boolean)
      traceText = pieces.length ? pieces.join('\n') : null
    }
  } catch (err) {
    const detail = err instanceof ForgeReadError
      ? `${err.problem.message}（${err.problem.code}）`
      : (err instanceof Error ? err.message : String(err))
    const reason = `无法访问或核实 GitHub Actions #${parsedRef.id}：${detail}`
    return {
      verified: false,
      outcome: 'unverified',
      reason,
      reference: fallbackReference,
      basisText: buildCiBasisText([
        'GitHub Actions 凭证核验结果：待核实（远端作业不可访问）',
        `登记工程仓库：${repo.origin}/${repo.slug}`,
        `目标记录：#${parsedRef.id}`,
        `冻结版本：${frozen.id}（baseline: ${frozen.baseline}，expectedTree: ${expectedTreeOid}）`,
        `核验原因：${reason}`,
      ], null, 'GitHub Actions 输出摘录'),
      repoSlug: repo.slug,
      repoOrigin: repo.origin,
      kind: resolvedKind,
      targetId: parsedRef.id,
      runId: parsedRef.runId,
      name: null,
      status: null,
      conclusion: null,
      commitSha: null,
      expectedTreeOid,
      actualTreeOid: null,
      treeSource: null,
    }
  }

  const targetId = typeof payload.id === 'number' && Number.isSafeInteger(payload.id) ? payload.id : parsedRef.id
  const runId = resolvedKind === 'run'
    ? targetId
    : (typeof payload.run_id === 'number' && Number.isSafeInteger(payload.run_id) ? payload.run_id : parsedRef.runId)
  const name = forgeText(payload.name) ?? forgeText(payload.display_title)
  const status = forgeText(payload.status)?.toLowerCase() ?? null
  const conclusion = forgeText(payload.conclusion)?.toLowerCase() ?? null
  const webUrl = forgeText(payload.html_url) ?? fallbackReference
  const commitSha = forgeText(payload.head_sha) ?? null

  let actualTreeOid: string | null = null
  let treeSource: 'local' | 'remoteCommit' | null = null
  if (commitSha) {
    actualTreeOid = await resolveLocalCommitTreeOid(repoRoot, commitSha)
    if (actualTreeOid) {
      treeSource = 'local'
    } else if (SHA_RE.test(commitSha)) {
      try {
        const remoteCommit = record((await client.get(`repos/${repo.slug}/git/commits/${commitSha}`)).data)
        const treeObj = remoteCommit.tree && typeof remoteCommit.tree === 'object' && !Array.isArray(remoteCommit.tree)
          ? (remoteCommit.tree as Record<string, unknown>)
          : null
        const remoteTreeSha = forgeText(treeObj?.sha)
        if (remoteTreeSha && SHA_RE.test(remoteTreeSha)) {
          actualTreeOid = remoteTreeSha
          treeSource = 'remoteCommit'
        }
      } catch {
        // Leave actualTreeOid null when neither local nor remote commit object can be resolved.
      }
    }
  }

  const failures: string[] = []
  if (status !== 'completed' || conclusion !== 'success') {
    failures.push(`作业状态为「${status ?? '未知'} / ${conclusion ?? '无结论'}」，非 completed + success`)
  }
  if (!commitSha) {
    failures.push('作业响应缺少 head_sha，无法核对候选内容')
  } else if (!actualTreeOid) {
    failures.push(`未能核对作业提交 ${commitSha} 的 Git 提交树，请先拉取（fetch）后再重新核对`)
  } else if (actualTreeOid !== expectedTreeOid) {
    failures.push(`作业提交树（${actualTreeOid}）与冻结候选提交树（${expectedTreeOid}）不一致`)
  }

  const verified = failures.length === 0
  const outcome: 'passed' | 'unverified' = verified ? 'passed' : 'unverified'
  const kindLabel = resolvedKind === 'job' ? 'Job' : resolvedKind === 'run' ? 'Workflow Run' : 'Check Run'
  const reason = verified
    ? `GitHub Actions ${kindLabel} #${targetId} 已成功且提交树 ${actualTreeOid}（来源：${treeSource === 'local' ? '本机 Git' : '远端 Git Commit'}）与冻结候选完全一致。`
    : `待核实：${failures.join('；')}。`

  const summaryLines = [
    `GitHub Actions 凭证核验结果：${verified ? '已核实通过' : '待核实'}`,
    `仓库：${repo.origin}/${repo.slug}`,
    `类型：${kindLabel} #${targetId}${runId && resolvedKind !== 'run' ? `（Run #${runId}）` : ''} · 名称：${name ?? '-'}`,
    `链接：${webUrl}`,
    `状态 / 结论：${status ?? '未知'} / ${conclusion ?? '无'}`,
    `作业提交 SHA：${commitSha ?? '缺失'}`,
    `冻结版本：${frozen.id}（rev ${frozen.revision}，baseline: ${frozen.baseline}，digest: ${frozen.digest}）`,
    `期望提交树（baseline + 冻结差异）：${expectedTreeOid}`,
    `实际作业提交树：${actualTreeOid ?? '未找到'}${treeSource ? `（${treeSource === 'local' ? '本机 Git' : '远端 Git Commit'}）` : ''}`,
    `核验结论：${reason}`,
  ]

  return {
    verified,
    outcome,
    reason,
    reference: webUrl,
    basisText: buildCiBasisText(summaryLines, traceText, 'GitHub Actions 输出摘录'),
    repoSlug: repo.slug,
    repoOrigin: repo.origin,
    kind: resolvedKind,
    targetId,
    runId,
    name,
    status,
    conclusion,
    commitSha,
    expectedTreeOid,
    actualTreeOid,
    treeSource,
  }
}
