import { execFile } from 'node:child_process'
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, relative, sep } from 'node:path'
import { promisify } from 'node:util'
import { inside, isProtectedFileName, normalizeRelativePath } from '../../../kernel/paths.js'
import { WorkbenchError } from '../../../protocol.js'

const execFileAsync = promisify(execFile)

const MAX_OUTPUT_CHARS = 96 * 1024
const MAX_EXEC_BUFFER = 8 * 1024 * 1024
const MAX_UNTRACKED_FILE_BYTES = 512 * 1024
const MAX_BACKGROUND_FILE_BYTES = 1024 * 1024
const MAX_BACKGROUND_CHARS = 8_000
const DEFAULT_TIMEOUT_MS = 30_000
const NATIVE_REVIEW_TIMEOUT_MS = 10 * 60 * 1000
const SAFE_REF_RE = /^[A-Za-z0-9._/@~^][A-Za-z0-9._/@~^-]{0,199}$/
const SAFE_EXCLUDE_RE = /^[A-Za-z0-9._/*?,{}-]{1,400}$/

export interface OcrToolDefinition {
  readonly name: string
  readonly description: string
  readonly inputSchema: Record<string, unknown>
}

export interface OcrToolBridge {
  readonly definitions: readonly OcrToolDefinition[]
  readonly invoke: (
    name: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ) => Promise<{ text: string; isError?: boolean; errorCode?: string }>
}

const OCR_TOOL_DEFINITIONS: readonly OcrToolDefinition[] = [
  {
    name: 'ocr_health',
    description: '只读探测本机 git（需 >= 2.41）与 ocr CLI（需 >= 1.9.0 支持 JSON 委托）安装状态、版本号，以及 OCR 原生模式是否已配置独立 LLM 端点（不读取也不回显任何密钥值）。',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'ocr_delegate_preview',
    description: '受控只读运行 `ocr delegate preview --format json`（零 OCR LLM 调用、零 API Key），返回待审模式、ref 元数据、可审文件清单与排除原因；若 ocr < 1.9.0 自动回退文本输出。',
    inputSchema: {
      type: 'object',
      properties: {
        from: { type: 'string', description: '可选基线引用（如 main、origin/main）' },
        to: { type: 'string', description: '可选目标引用（传入 from 且省略 to 时默认 HEAD）' },
        commit: { type: 'string', description: '可选单次提交 SHA（与 from/to 互斥）' },
        exclude: { type: 'string', description: '可选逗号分隔排除 glob 模式' },
        background: { type: 'string', description: '可选精简业务背景文本（<= 8000 字符）' },
        background_file: { type: 'string', description: '可选仓库内精简 Markdown 背景文件相对路径（<= 1 MiB 且 <= 8000 字符）' },
      },
    },
  },
  {
    name: 'ocr_delegate_rule',
    description: '受控只读运行 `ocr delegate rule --format json <paths...>`，按四层优先级解析文件生效审查规则并按内容去重分组；所有路径须位于当前允许读取范围内。',
    inputSchema: {
      type: 'object',
      properties: {
        paths: {
          type: 'array',
          items: { type: 'string' },
          minItems: 1,
          maxItems: 100,
          description: '仓库内相对路径列表（来自 ocr_delegate_preview）',
        },
        from: { type: 'string', description: '可选基线引用（与 preview 保持一致）' },
        to: { type: 'string', description: '可选目标引用' },
        commit: { type: 'string', description: '可选单次提交 SHA' },
      },
      required: ['paths'],
    },
  },
  {
    name: 'ocr_git_diff',
    description: '受控只读拉取单个允许范围内文件的纯文本 Git 补丁（或未跟踪新文件全文），使用 git --no-pager --no-ext-diff --no-textconv --no-color，绝不写盘或修改工作树。',
    inputSchema: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: ['workspace', 'range', 'commit'], description: '来自 ocr_delegate_preview 的模式' },
        path: { type: 'string', description: '仓库内相对文件路径' },
        merge_base: { type: 'string', description: 'range 模式下的 merge_base 引用' },
        to: { type: 'string', description: 'range 模式下的目标引用（默认 HEAD）' },
        commit: { type: 'string', description: 'commit 模式下的提交 SHA' },
        untracked: { type: 'boolean', description: 'workspace 模式下若为未跟踪新文件，置为 true 直接读取全文' },
      },
      required: ['mode', 'path'],
    },
  },
  {
    name: 'ocr_review',
    description: '仅在用户显式要求「OCR 原生独立二审 / 全文件扫描（ocr scan）」时调用。使用本机 OCR 独立配置模型执行只读评审；若缺少 OCR 独立凭证则直接返回缺口提示，绝不静默切换为委托模式，且默认禁用未审批外部第三方 MCP。',
    inputSchema: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: ['review', 'scan'], description: 'review（diff 评审，默认）或 scan（无 diff 全文件扫描）' },
        from: { type: 'string', description: 'review 模式基线引用' },
        to: { type: 'string', description: 'review 模式目标引用' },
        commit: { type: 'string', description: 'review 模式单次提交 SHA' },
        scan_path: { type: 'string', description: 'scan 模式下的仓库内目录或文件相对路径' },
        background: { type: 'string', description: '可选精简业务背景文本' },
        skip_analysis: { type: 'boolean', description: '是否显式跳过 --analysis（默认对全新 commit/from 自动开启）' },
        preview: { type: 'boolean', description: '仅预览待审文件（不调用 LLM，不附加 --analysis）' },
        max_tokens_budget: { type: 'integer', minimum: 10000, maximum: 2000000, description: '可选总 Token 预算上限' },
        concurrency: { type: 'integer', minimum: 1, maximum: 8, description: '可选并发文件数（默认 4）' },
      },
    },
  },
]

function parseSemverTuple(raw: string): [number, number, number] | null {
  const m = raw.match(/(\d+)\.(\d+)(?:\.(\d+))?/)
  if (!m) return null
  return [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)]
}

function semverGte(actual: [number, number, number] | null, min: [number, number, number]): boolean {
  if (!actual) return false
  for (let i = 0; i < 3; i += 1) {
    if (actual[i]! > min[i]!) return true
    if (actual[i]! < min[i]!) return false
  }
  return true
}

function validateSafeRef(value: unknown, label: string): string | undefined {
  if (value === undefined || value === null || value === '') return undefined
  if (typeof value !== 'string') {
    throw new WorkbenchError('INVALID_INPUT', `${label} 必须是字符串。`)
  }
  const trimmed = value.trim()
  if (!trimmed) return undefined
  if (trimmed.startsWith('-') || !SAFE_REF_RE.test(trimmed) || trimmed.includes('..') || /\s/.test(trimmed)) {
    throw new WorkbenchError('UNSAFE_PATH', `${label} 包含非法字符或不支持的引用语法：${trimmed}`)
  }
  return trimmed
}

function truncateText(text: string): string {
  if (text.length <= MAX_OUTPUT_CHARS) return text
  return `${text.slice(0, MAX_OUTPUT_CHARS)}\n\n[已截断：原始输出共 ${text.length} 字符，建议按单文件或分批缩小范围]`
}

function isProtectedRelPath(relPath: string): boolean {
  return relPath.split('/').some(seg => isProtectedFileName(seg))
}

function inspectOcrConfigStatus(): {
  configPath: string
  hasNativeCredentials: boolean
  configuredMcpServers: string[]
} {
  const ocrHome = process.env.OCR_HOME?.trim() || join(homedir(), '.opencodereview')
  const configPath = join(ocrHome, 'config.json')
  try {
    if (!existsSync(configPath)) {
      return { configPath, hasNativeCredentials: false, configuredMcpServers: [] }
    }
    const raw = JSON.parse(readFileSync(configPath, 'utf8')) as Record<string, unknown>
    const llm = raw.llm && typeof raw.llm === 'object' && !Array.isArray(raw.llm)
      ? (raw.llm as Record<string, unknown>)
      : {}
    const providers = raw.providers && typeof raw.providers === 'object' && !Array.isArray(raw.providers)
      ? (raw.providers as Record<string, unknown>)
      : {}
    const customProviders = raw.custom_providers && typeof raw.custom_providers === 'object' && !Array.isArray(raw.custom_providers)
      ? (raw.custom_providers as Record<string, unknown>)
      : {}
    const activeProvider = typeof raw.provider === 'string' ? raw.provider.trim() : ''
    const rawActiveProvider = activeProvider
      ? (providers[activeProvider] ?? customProviders[activeProvider])
      : null
    const activeProviderObj = rawActiveProvider && typeof rawActiveProvider === 'object' && !Array.isArray(rawActiveProvider)
      ? (rawActiveProvider as Record<string, unknown>)
      : null
    const hasLegacyLlm = Boolean(
      llm.url
      && llm.model
      && (llm.auth_token || llm.auth_token_cmd || process.env.OCR_LLM_TOKEN),
    )
    const hasProvider = Boolean(
      activeProvider
      && (activeProvider === 'bedrock'
        || activeProvider === 'chatgpt'
        || activeProviderObj?.api_key
        || activeProviderObj?.api_key_cmd
        || activeProviderObj?.auth_token),
    )
    const mcpServers = raw.mcp_servers && typeof raw.mcp_servers === 'object' && !Array.isArray(raw.mcp_servers)
      ? Object.keys(raw.mcp_servers as Record<string, unknown>)
      : []
    return {
      configPath,
      hasNativeCredentials: hasLegacyLlm || hasProvider,
      configuredMcpServers: mcpServers,
    }
  } catch {
    return { configPath, hasNativeCredentials: false, configuredMcpServers: [] }
  }
}

export function createReadOnlyOcrTools(options: {
  repoRoot: string
  allowedPath: (relPath: string) => boolean
  hasScopeRestriction?: boolean
  allowDelegateTools?: boolean
}): OcrToolBridge {
  const realRoot = realpathSync(options.repoRoot)
  const hasScopeRestriction = options.hasScopeRestriction === true
  const allowDelegateTools = options.allowDelegateTools !== false
  const exposedDefinitions = allowDelegateTools
    ? OCR_TOOL_DEFINITIONS
    : OCR_TOOL_DEFINITIONS.filter(d => d.name !== 'ocr_delegate_preview' && d.name !== 'ocr_delegate_rule')

  const isAllowedRelPath = (relPath: string): boolean => {
    try {
      const normalized = normalizeRelativePath(relPath)
      if (isProtectedRelPath(normalized) || !options.allowedPath(normalized)) return false
      const absPath = join(realRoot, normalized)
      if (existsSync(absPath)) {
        const resolved = realpathSync(absPath)
        if (!inside(realRoot, resolved)) return false
        const resolvedRel = relative(realRoot, resolved).split(sep).join('/')
        if (resolvedRel && (isProtectedRelPath(resolvedRel) || !options.allowedPath(resolvedRel))) {
          return false
        }
      }
      return true
    } catch {
      return false
    }
  }

  const validateRepoPath = (rawPath: unknown): { relPath: string; absPath: string } => {
    const relPath = normalizeRelativePath(rawPath)
    if (isProtectedRelPath(relPath)) {
      throw new WorkbenchError('UNSAFE_PATH', `路径命中工作台保护文件，拒绝读取：${relPath}`)
    }
    if (!options.allowedPath(relPath)) {
      throw new WorkbenchError('UNSAFE_PATH', `路径超出当前允许读取目录范围：${relPath}`)
    }
    const absPath = join(realRoot, relPath)
    if (existsSync(absPath)) {
      const resolved = realpathSync(absPath)
      if (!inside(realRoot, resolved)) {
        throw new WorkbenchError('UNSAFE_PATH', `路径符号链接逃逸仓库根目录，拒绝访问：${relPath}`)
      }
      const resolvedRel = relative(realRoot, resolved).split(sep).join('/')
      if (resolvedRel && isProtectedRelPath(resolvedRel)) {
        throw new WorkbenchError('UNSAFE_PATH', `符号链接目标命中工作台保护文件，拒绝读取：${relPath}`)
      }
      if (resolvedRel && !options.allowedPath(resolvedRel)) {
        throw new WorkbenchError('UNSAFE_PATH', `符号链接目标超出当前允许读取目录范围：${relPath}`)
      }
      return { relPath, absPath: resolved }
    }
    try {
      if (lstatSync(absPath).isSymbolicLink()) {
        throw new WorkbenchError('UNSAFE_PATH', `拒绝访问悬空符号链接：${relPath}`)
      }
    } catch (err) {
      if (err instanceof WorkbenchError) throw err
    }
    if (!inside(realRoot, absPath)) {
      throw new WorkbenchError('UNSAFE_PATH', `路径越界：${relPath}`)
    }
    return { relPath, absPath }
  }

  const filterPreviewStdout = (stdout: string): string => {
    try {
      const parsed = JSON.parse(stdout) as Record<string, unknown>
      if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.reviewable_files)) {
        return truncateText(stdout)
      }
      const kept: unknown[] = []
      const existingExcluded = Array.isArray(parsed.excluded_files) ? [...parsed.excluded_files] : []
      let filteredCount = 0
      for (const item of parsed.reviewable_files) {
        const itemPath = typeof item === 'string'
          ? item
          : (item && typeof item === 'object' && typeof (item as Record<string, unknown>).path === 'string'
            ? String((item as Record<string, unknown>).path)
            : null)
        if (!itemPath || !isAllowedRelPath(itemPath)) {
          filteredCount += 1
          if (itemPath) {
            existingExcluded.push({ path: itemPath, reason: 'workbench_scope_restricted' })
          }
          continue
        }
        kept.push(item)
      }
      if (filteredCount === 0) return truncateText(stdout)
      const next = {
        ...parsed,
        reviewable_files: kept,
        excluded_files: existingExcluded,
        ...(typeof parsed.reviewable_count === 'number' ? { reviewable_count: kept.length } : {}),
        ...(typeof parsed.excluded_count === 'number' ? { excluded_count: existingExcluded.length } : {}),
        workbench_scope_filtered_count: filteredCount,
      }
      return truncateText(JSON.stringify(next, null, 2))
    } catch {
      return truncateText(stdout)
    }
  }

  const runExec = async (
    cmd: 'ocr' | 'git',
    args: string[],
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<{ ok: true; stdout: string; stderr: string } | { ok: false; code: string; message: string; stderr: string }> => {
    try {
      const { stdout, stderr } = await execFileAsync(cmd, args, {
        cwd: realRoot,
        timeout: timeoutMs,
        maxBuffer: MAX_EXEC_BUFFER,
        encoding: 'utf8',
        windowsHide: true,
        signal,
        env: {
          ...process.env,
          OCR_NO_UPDATE: '1',
        },
      })
      return { ok: true, stdout, stderr }
    } catch (error) {
      const err = error as NodeJS.ErrnoException & { stdout?: string; stderr?: string }
      if (err.code === 'ENOENT') {
        return {
          ok: false,
          code: 'not_installed',
          message: `本机未找到 ${cmd} 命令。`,
          stderr: '',
        }
      }
      return {
        ok: false,
        code: 'command_failed',
        message: err.message || `${cmd} 执行失败。`,
        stderr: typeof err.stderr === 'string' ? err.stderr : '',
      }
    }
  }

  const runOcrDelegateWithFallback = async (
    cliArgs: string[],
    signal: AbortSignal | undefined,
    opts?: {
      onJsonStdout?: (stdout: string) => string
      fallbackNote?: string
      errorSuffix?: string
    },
  ): Promise<{ text: string; isError?: boolean; errorCode?: string }> => {
    let res = await runExec('ocr', cliArgs, DEFAULT_TIMEOUT_MS, signal)
    if (!res.ok && res.stderr.includes('unknown flag: --format')) {
      const fallbackArgs = cliArgs.filter((a, i) => !(a === '--format' || (i > 0 && cliArgs[i - 1] === '--format')))
      res = await runExec('ocr', fallbackArgs, DEFAULT_TIMEOUT_MS, signal)
      if (res.ok) {
        const prefix = opts?.fallbackNote
          ? `[OCR < 1.9.0 文本兼容模式，建议升级 ocr；${opts.fallbackNote}]\n`
          : '[OCR < 1.9.0 文本兼容模式，建议升级 ocr]\n'
        return { text: `${prefix}${truncateText(res.stdout)}` }
      }
    }
    if (!res.ok) {
      const suffix = opts?.errorSuffix ? `\n${opts.errorSuffix}` : ''
      return {
        text: `${res.message}${res.stderr ? `\n${res.stderr.trim()}` : ''}${suffix}`,
        isError: true,
        errorCode: res.code,
      }
    }
    return { text: opts?.onJsonStdout ? opts.onJsonStdout(res.stdout) : truncateText(res.stdout) }
  }

  return {
    definitions: exposedDefinitions,
    invoke: async (name, args, signal) => {
      try {
        if (!allowDelegateTools && (name === 'ocr_delegate_preview' || name === 'ocr_delegate_rule')) {
          return {
            text: '当前助手已显式关闭 open-code-review-delegate 技能，委托模式 OCR 工具不可用；请仅使用纯 YSS code-review 流程。',
            isError: true,
            errorCode: 'delegate_skill_disabled',
          }
        }
        if (name === 'ocr_health') {
          const [gitRes, ocrRes] = await Promise.all([
            runExec('git', ['--version'], 5_000, signal),
            runExec('ocr', ['version'], 5_000, signal),
          ])
          const gitVersion = gitRes.ok ? gitRes.stdout.trim() : null
          const ocrVersion = ocrRes.ok ? ocrRes.stdout.trim().split(/\r?\n/)[0] ?? null : null
          const gitOk = Boolean(gitVersion && semverGte(parseSemverTuple(gitVersion), [2, 41, 0]))
          const ocrInstalled = Boolean(ocrRes.ok && ocrVersion)
          const ocrJsonDelegateOk = Boolean(ocrVersion && semverGte(parseSemverTuple(ocrVersion), [1, 9, 0]))
          const cfg = inspectOcrConfigStatus()
          return {
            text: JSON.stringify({
              git: { installed: gitRes.ok, version: gitVersion, meetsMin241: gitOk },
              ocr: {
                installed: ocrInstalled,
                version: ocrVersion,
                supportsJsonDelegate: ocrJsonDelegateOk,
                hasNativeCredentials: cfg.hasNativeCredentials,
                configuredMcpServersCount: cfg.configuredMcpServers.length,
              },
              delegateReady: gitOk && ocrInstalled,
              guidance: !ocrInstalled
                ? '未检测到本机 ocr CLI：常规审查将自动优雅降级为纯 YSS code-review 并在报告中披露缺口；如需启用 OCR 可安装：npm install -g @alibaba-group/open-code-review'
                : !gitOk
                  ? '本机 Git 低于 2.41：常规审查将优雅降级回纯 YSS code-review 并注明原因。'
                  : '本机已就绪，可直接以零密钥委托模式执行 ocr_delegate_preview / ocr_delegate_rule。',
            }, null, 2),
          }
        }

        if (name === 'ocr_delegate_preview') {
          const from = validateSafeRef(args.from, 'from')
          const to = validateSafeRef(args.to, 'to')
          const commit = validateSafeRef(args.commit, 'commit')
          if (commit && (from || to)) {
            return { text: 'commit 与 from/to 参数互斥，请二选一。', isError: true, errorCode: 'invalid_input' }
          }
          const cliArgs = ['delegate', 'preview', '--format', 'json']
          if (from) cliArgs.push('--from', from)
          if (to) cliArgs.push('--to', to)
          if (commit) cliArgs.push('--commit', commit)
          if (typeof args.exclude === 'string' && args.exclude.trim()) {
            const ex = args.exclude.trim()
            if (!SAFE_EXCLUDE_RE.test(ex) || ex.startsWith('-')) {
              return { text: `exclude 模式包含不支持的字符：${ex}`, isError: true, errorCode: 'invalid_input' }
            }
            cliArgs.push('--exclude', ex)
          }
          if (typeof args.background_file === 'string' && args.background_file.trim()) {
            const { relPath, absPath } = validateRepoPath(args.background_file.trim())
            if (!existsSync(absPath)) {
              return { text: `找不到背景文件：${relPath}`, isError: true, errorCode: 'not_found' }
            }
            const st = lstatSync(absPath)
            if (!st.isFile() || st.size > MAX_BACKGROUND_FILE_BYTES) {
              return { text: `背景文件超过 OCR 1 MiB 限制（${relPath}），请先提炼 <= 2000 字符的 FR/AC 摘要再传入 background 参数或直接读取原文。`, isError: true, errorCode: 'invalid_input' }
            }
            const content = readFileSync(absPath, 'utf8')
            if (content.length > MAX_BACKGROUND_CHARS) {
              return { text: `背景文件超过 OCR 8000 字符限制（${relPath}，当前 ${content.length} 字符），严禁静默截断，请提炼精简摘要通过 background 参数传入或直接读取完整 Spec。`, isError: true, errorCode: 'invalid_input' }
            }
            cliArgs.push('--background-file', relPath)
          } else if (typeof args.background === 'string' && args.background.trim()) {
            const bg = args.background.trim()
            if (bg.length > MAX_BACKGROUND_CHARS) {
              return { text: `background 文本超过 OCR 8000 字符限制（当前 ${bg.length} 字符），请先提炼摘要。`, isError: true, errorCode: 'invalid_input' }
            }
            cliArgs.push('--background', bg)
          }

          return await runOcrDelegateWithFallback(cliArgs, signal, {
            onJsonStdout: filterPreviewStdout,
            fallbackNote: hasScopeRestriction ? '当前助手存在目录读取限制，后续规则与 diff 读取将强制按允许目录校验' : undefined,
            errorSuffix: '（请按优雅降级规则退回纯 YSS code-review 并在覆盖率区块如实披露未运行 OCR 的原因）',
          })
        }

        if (name === 'ocr_delegate_rule') {
          if (!Array.isArray(args.paths) || args.paths.length === 0 || args.paths.length > 100) {
            return { text: 'paths 必须包含 1 至 100 条仓库内相对路径。', isError: true, errorCode: 'invalid_input' }
          }
          const validatedPaths = args.paths.map(p => validateRepoPath(p).relPath)
          const from = validateSafeRef(args.from, 'from')
          const to = validateSafeRef(args.to, 'to')
          const commit = validateSafeRef(args.commit, 'commit')
          if (commit && (from || to)) {
            return { text: 'commit 与 from/to 参数互斥。', isError: true, errorCode: 'invalid_input' }
          }
          const cliArgs = ['delegate', 'rule', '--format', 'json']
          if (from) cliArgs.push('--from', from)
          if (to) cliArgs.push('--to', to)
          if (commit) cliArgs.push('--commit', commit)
          cliArgs.push('--', ...validatedPaths)

          return await runOcrDelegateWithFallback(cliArgs, signal)
        }

        if (name === 'ocr_git_diff') {
          const mode = typeof args.mode === 'string' ? args.mode : ''
          if (mode !== 'workspace' && mode !== 'range' && mode !== 'commit') {
            return { text: 'mode 必须为 workspace、range 或 commit。', isError: true, errorCode: 'invalid_input' }
          }
          const { relPath, absPath } = validateRepoPath(args.path)
          if (mode === 'workspace' && args.untracked === true) {
            if (!existsSync(absPath)) {
              return { text: `找不到未跟踪文件：${relPath}`, isError: true, errorCode: 'not_found' }
            }
            const st = lstatSync(absPath)
            if (!st.isFile() || st.size > MAX_UNTRACKED_FILE_BYTES) {
              return { text: `未跟踪文件不是普通文本文件或超过 512 KiB：${relPath}`, isError: true, errorCode: 'invalid_input' }
            }
            return { text: truncateText(readFileSync(absPath, 'utf8')) }
          }
          let gitArgs: string[]
          if (mode === 'range') {
            const mergeBase = validateSafeRef(args.merge_base, 'merge_base')
            const to = validateSafeRef(args.to, 'to') ?? 'HEAD'
            if (!mergeBase) {
              return { text: 'range 模式必须提供 merge_base。', isError: true, errorCode: 'invalid_input' }
            }
            gitArgs = ['--no-pager', 'diff', '--no-ext-diff', '--no-textconv', '--no-color', `${mergeBase}..${to}`, '--', relPath]
          } else if (mode === 'commit') {
            const commit = validateSafeRef(args.commit, 'commit')
            if (!commit) {
              return { text: 'commit 模式必须提供 commit。', isError: true, errorCode: 'invalid_input' }
            }
            gitArgs = ['--no-pager', 'show', '--no-ext-diff', '--no-textconv', '--no-color', commit, '--', relPath]
          } else {
            gitArgs = ['--no-pager', 'diff', '--no-ext-diff', '--no-textconv', '--no-color', 'HEAD', '--', relPath]
          }
          const res = await runExec('git', gitArgs, DEFAULT_TIMEOUT_MS, signal)
          if (!res.ok) {
            if (
              mode === 'workspace'
              && /ambiguous argument 'HEAD'|unknown revision|bad revision 'HEAD'/i.test(res.stderr)
            ) {
              return {
                text: `当前仓库尚无初始提交（缺少 HEAD），无法执行 git diff HEAD；请对新文件传入 untracked: true 直接读取全文。`,
                isError: true,
                errorCode: 'no_head_commit',
              }
            }
            return { text: `${res.message}${res.stderr ? `\n${res.stderr.trim()}` : ''}`, isError: true, errorCode: res.code }
          }
          return { text: truncateText(res.stdout || '(该路径无 diff 输出)') }
        }

        if (name === 'ocr_review') {
          const cfg = inspectOcrConfigStatus()
          if (cfg.configuredMcpServers.length > 0) {
            return {
              text: `检测到本机 OCR 配置了 ${cfg.configuredMcpServers.length} 个外部 MCP 服务器（${cfg.configuredMcpServers.join(', ')}）。为遵循工作台默认禁用未审批外部第三方 MCP 的安全护栏，已中止原生 ocr_review；请清理未审批 MCP 或在外部终端按授权运行。`,
              isError: true,
              errorCode: 'mcp_policy_blocked',
            }
          }
          const preview = args.preview === true
          if (!preview && !cfg.hasNativeCredentials) {
            return {
              text: '本机尚未配置 OCR 独立 LLM 凭证，已停止原生模式运行（未静默切换为委托模式，也请勿在对话中粘贴 API Key）。请询问用户选择：① 改用当前工作台助手模型执行委托模式（ocr_delegate_preview / ocr_delegate_rule）；② 在本机终端执行 `ocr config provider && ocr config model && ocr llm test` 后重试。',
              isError: true,
              errorCode: 'ocr_credentials_missing',
            }
          }
          if (typeof args.background === 'string' && args.background.trim().length > MAX_BACKGROUND_CHARS) {
            return {
              text: `background 文本超过 OCR ${MAX_BACKGROUND_CHARS} 字符限制（当前 ${args.background.trim().length} 字符），严禁静默截断，请先提炼精简摘要。`,
              isError: true,
              errorCode: 'invalid_input',
            }
          }
          const mode = args.mode === 'scan' ? 'scan' : 'review'
          const concurrency = typeof args.concurrency === 'number' && Number.isInteger(args.concurrency)
            ? Math.max(1, Math.min(8, args.concurrency))
            : 4
          if (mode === 'scan') {
            if (hasScopeRestriction && !(typeof args.scan_path === 'string' && args.scan_path.trim())) {
              return {
                text: '当前助手配置了目录读取范围限制，原生 ocr scan 必须显式指定允许范围内的 scan_path，避免越界外发。',
                isError: true,
                errorCode: 'scope_restricted_native_scan',
              }
            }
            const cliArgs = ['scan', '--audience', 'agent', '--format', 'json', '--concurrency', String(concurrency)]
            if (typeof args.scan_path === 'string' && args.scan_path.trim()) {
              const { relPath } = validateRepoPath(args.scan_path.trim())
              cliArgs.push('--path', relPath)
            }
            if (typeof args.background === 'string' && args.background.trim()) {
              cliArgs.push('--background', args.background.trim())
            }
            const res = await runExec('ocr', cliArgs, NATIVE_REVIEW_TIMEOUT_MS, signal)
            if (!res.ok) {
              return { text: `${res.message}${res.stderr ? `\n${res.stderr.trim()}` : ''}`, isError: true, errorCode: res.code }
            }
            return { text: truncateText(res.stdout) }
          }

          if (hasScopeRestriction && !preview) {
            return {
              text: '当前助手配置了目录读取范围限制，原生 ocr review 会基于整仓差异向外部 LLM 发送代码，已拒绝执行；请改用受目录范围过滤的委托模式（ocr_delegate_preview / ocr_delegate_rule / ocr_git_diff），或改用指定允许目录的 scan 模式。',
              isError: true,
              errorCode: 'scope_restricted_native_review',
            }
          }
          const from = validateSafeRef(args.from, 'from')
          const to = validateSafeRef(args.to, 'to')
          const commit = validateSafeRef(args.commit, 'commit')
          if (commit && (from || to)) {
            return { text: 'commit 与 from/to 参数互斥。', isError: true, errorCode: 'invalid_input' }
          }
          const cliArgs = ['review', '--audience', 'agent', '--format', 'json', '--concurrency', String(concurrency)]
          if (from) cliArgs.push('--from', from)
          if (to) cliArgs.push('--to', to)
          if (commit) cliArgs.push('--commit', commit)
          if (preview) {
            cliArgs.push('--preview')
          } else if ((from || commit) && args.skip_analysis !== true) {
            // Fresh commit or range reviews attach --analysis by default; workspace & preview omit --analysis.
            cliArgs.push('--analysis')
          }
          if (typeof args.max_tokens_budget === 'number' && Number.isInteger(args.max_tokens_budget)) {
            cliArgs.push('--max-tokens-budget', String(args.max_tokens_budget))
          }
          if (typeof args.background === 'string' && args.background.trim()) {
            cliArgs.push('--background', args.background.trim())
          }
          const res = await runExec('ocr', cliArgs, NATIVE_REVIEW_TIMEOUT_MS, signal)
          if (!res.ok) {
            return { text: `${res.message}${res.stderr ? `\n${res.stderr.trim()}` : ''}`, isError: true, errorCode: res.code }
          }
          return { text: truncateText(res.stdout) }
        }

        return { text: `未知的 OCR 工具：${name}`, isError: true, errorCode: 'unknown_tool' }
      } catch (error) {
        if (error instanceof WorkbenchError) {
          return { text: error.message, isError: true, errorCode: error.code.toLowerCase() }
        }
        return { text: error instanceof Error ? error.message : String(error), isError: true, errorCode: 'ocr_tool_failed' }
      }
    },
  }
}
