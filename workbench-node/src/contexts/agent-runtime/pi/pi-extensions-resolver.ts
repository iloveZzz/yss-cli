import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import {
  classifyExtension,
  findBuiltinExtension,
  findCuratedExtension,
  normalizePackageIdFromSource,
  PI_BUILTIN_SPECS,
  type PiExtensionCompatibility,
  type PiExtensionSafetyClass,
} from './pi-catalog.js'
import { readPiWorkbenchConfig } from './pi-workbench-config.js'
import type { AgentExtensionPolicy, AgentSandboxMode } from '../types.js'

const SETTINGS_LIMIT = 1024 * 1024

export interface SharedPiSettings {
  readonly raw: Record<string, unknown>
  readonly packages: readonly {
    readonly rawEntry: unknown
    readonly source: string
    readonly id: string
    readonly kind: 'npm' | 'git' | 'local'
    readonly disabledByEmptyFilter: boolean
  }[]
  readonly extensionRules: readonly string[]
}

export interface DiscoveredSharedExtension {
  readonly id: string
  readonly label: string
  readonly kind: 'builtin' | 'package' | 'local_script'
  readonly source: string
  readonly version: string | null
  readonly entryPath: string | null
  readonly compatibility: PiExtensionCompatibility
  readonly safetyClass: PiExtensionSafetyClass
  readonly requiresProjectCwd: boolean
  readonly enabledInSharedSettings: boolean
  readonly skippedByWorkbench: boolean
  readonly readonlyProtected: boolean
  readonly configurable: boolean
}

export interface WebAccessConfigSummary {
  readonly exists: boolean
  readonly provider: string | null
  readonly searxngUrl: string | null
  readonly workflow: string | null
  readonly autoOpenBrowser: boolean
  readonly allowBrowserCookies: boolean
  readonly githubCloneEnabled: boolean
  readonly videoEnabled: boolean
  readonly popupRisk: boolean
  readonly popupRiskReason: string | null
}

export interface SharedExtensionsInspection {
  readonly configDir: string
  readonly builtins: readonly DiscoveredSharedExtension[]
  readonly packages: readonly DiscoveredSharedExtension[]
  readonly localScripts: readonly DiscoveredSharedExtension[]
  readonly mcpConflict: boolean
  readonly mcpControlledByAdapter: boolean
  readonly webAccessConfig: WebAccessConfigSummary
}

export interface TurnExtensionDecisionItem {
  readonly version?: string | null
  readonly id: string
  readonly label: string
  readonly kind: 'builtin' | 'package' | 'local_script'
  readonly safetyClass: PiExtensionSafetyClass
  readonly compatibility: PiExtensionCompatibility
  readonly reasonCode?: string
  readonly reason?: string
}

export interface TurnExtensionPlan {
  readonly sandboxMode: AgentSandboxMode
  readonly extensionPolicy: AgentExtensionPolicy
  readonly loaded: readonly TurnExtensionDecisionItem[]
  readonly skipped: readonly TurnExtensionDecisionItem[]
  readonly extensionArgs: readonly string[]
  readonly enableBuiltinMcp: boolean
  readonly hasWriteCapableLoaded: boolean
  readonly webAccessPopupSuppressed: boolean
}

function safeReadJsonObject(filePath: string): Record<string, unknown> | null {
  try {
    if (!existsSync(filePath)) return null
    const st = lstatSync(filePath)
    if (!st.isFile() || st.size > SETTINGS_LIMIT) return null
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'))
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
    return null
  } catch {
    return null
  }
}

export function readSharedPiSettings(configDir: string): SharedPiSettings {
  const raw = safeReadJsonObject(join(configDir, 'settings.json')) ?? {}
  const rawPackages = Array.isArray(raw.packages) ? raw.packages : []
  const packages: SharedPiSettings['packages'][number][] = []
  for (const item of rawPackages) {
    let source = ''
    let disabledByEmptyFilter = false
    if (typeof item === 'string') {
      source = item.trim()
    } else if (item && typeof item === 'object' && !Array.isArray(item)) {
      const obj = item as Record<string, unknown>
      if (typeof obj.source === 'string') source = obj.source.trim()
      if (Array.isArray(obj.extensions) && obj.extensions.length === 0) {
        disabledByEmptyFilter = true
      }
    }
    if (!source) continue
    const kind: 'npm' | 'git' | 'local' = source.startsWith('npm:')
      ? 'npm'
      : source.startsWith('git:') || /^https?:\/\//i.test(source)
        ? 'git'
        : 'local'
    const id = kind === 'npm' ? normalizePackageIdFromSource(source) : source
    packages.push({ rawEntry: item, source, id, kind, disabledByEmptyFilter })
  }
  const extensionRules = Array.isArray(raw.extensions)
    ? raw.extensions.filter((item): item is string => typeof item === 'string' && item.trim().length > 0).map(item => item.trim())
    : []
  return { raw, packages, extensionRules }
}

function isBuiltinEnabledInRules(id: string, rules: readonly string[]): boolean {
  let enabled = true
  for (const rule of rules) {
    if (rule === `-${id}` || rule === `!${id}`) enabled = false
    else if (rule === `+${id}` || rule === id) enabled = true
  }
  return enabled
}

function isLocalScriptDisabledInRules(scriptName: string, fullPath: string, rules: readonly string[]): boolean {
  let disabled = false
  for (const rule of rules) {
    if (
      rule === `-${fullPath}` ||
      rule === `!${fullPath}` ||
      rule === `-extensions/${scriptName}` ||
      rule === `!extensions/${scriptName}`
    ) {
      disabled = true
    } else if (
      rule === `+${fullPath}` ||
      rule === fullPath ||
      rule === `+extensions/${scriptName}`
    ) {
      disabled = false
    }
  }
  return disabled
}

function resolveInstalledPackageInfo(
  configDir: string,
  pkg: SharedPiSettings['packages'][number],
): { readonly version: string | null, readonly entryPath: string | null } {
  if (pkg.kind === 'npm') {
    const pkgDir = join(configDir, 'npm', 'node_modules', ...pkg.id.split('/'))
    const manifest = safeReadJsonObject(join(pkgDir, 'package.json'))
    const version = typeof manifest?.version === 'string' ? manifest.version : null
    if (!existsSync(pkgDir)) return { version, entryPath: null }
    return { version, entryPath: pkgDir }
  }
  if (pkg.kind === 'local') {
    const resolved = isAbsolute(pkg.source) ? pkg.source : resolve(configDir, pkg.source)
    if (!existsSync(resolved)) return { version: null, entryPath: null }
    const manifest = safeReadJsonObject(join(resolved, 'package.json'))
    const version = typeof manifest?.version === 'string' ? manifest.version : null
    return { version, entryPath: resolved }
  }
  // Git packages live under `<configDir>/git/...`; look up matching repo directory if present.
  const gitRoot = join(configDir, 'git')
  if (existsSync(gitRoot)) {
    const stripped = pkg.source.replace(/^git:/, '').replace(/^https?:\/\//, '').replace(/@[^/]+$/, '').replace(/\.git$/, '')
    const candidate = join(gitRoot, ...stripped.split('/').filter(Boolean))
    if (existsSync(candidate)) {
      const manifest = safeReadJsonObject(join(candidate, 'package.json'))
      const version = typeof manifest?.version === 'string' ? manifest.version : null
      return { version, entryPath: candidate }
    }
  }
  return { version: null, entryPath: null }
}

export function inspectWebAccessConfig(configDir: string): WebAccessConfigSummary {
  const filePath = join(configDir, 'web-search.json')
  const raw = safeReadJsonObject(filePath)
  if (!raw) {
    return {
      exists: false,
      provider: null,
      searxngUrl: null,
      workflow: null,
      autoOpenBrowser: false,
      allowBrowserCookies: false,
      githubCloneEnabled: false,
      videoEnabled: false,
      popupRisk: false,
      popupRiskReason: null,
    }
  }
  const provider = typeof raw.provider === 'string'
    ? raw.provider
    : typeof raw.searchProvider === 'string'
      ? raw.searchProvider
      : null
  const searxngUrl = typeof raw.searxngUrl === 'string'
    ? raw.searxngUrl
    : typeof (raw.searxng as Record<string, unknown> | undefined)?.baseUrl === 'string'
      ? String((raw.searxng as Record<string, unknown>).baseUrl)
      : null
  const workflow = typeof raw.workflow === 'string' ? raw.workflow : null
  const autoOpenBrowser = raw.autoOpenBrowser === true
  const allowBrowserCookies = raw.allowBrowserCookies === true
  const githubClone = raw.githubClone && typeof raw.githubClone === 'object' ? (raw.githubClone as Record<string, unknown>) : null
  const githubCloneEnabled = githubClone?.enabled === true
  const video = raw.video && typeof raw.video === 'object' ? (raw.video as Record<string, unknown>) : null
  const videoEnabled = video?.enabled === true
  const risks: string[] = []
  if (workflow === 'summary-review') risks.push('workflow 配置为 summary-review（工作台 RPC 下可能触发本地审核服务弹窗）')
  if (autoOpenBrowser) risks.push('autoOpenBrowser 已开启（可能自动拉起外部浏览器）')
  return {
    exists: true,
    provider,
    searxngUrl,
    workflow,
    autoOpenBrowser,
    allowBrowserCookies,
    githubCloneEnabled,
    videoEnabled,
    popupRisk: risks.length > 0,
    popupRiskReason: risks.length > 0 ? risks.join('；') : null,
  }
}

export function inspectSharedPiExtensions(configDir: string, dataDir: string): SharedExtensionsInspection {
  const settings = readSharedPiSettings(configDir)
  const workbenchConfig = readPiWorkbenchConfig(dataDir)
  const skipSet = new Set(workbenchConfig.workbenchSkipIds)

  const builtins: DiscoveredSharedExtension[] = PI_BUILTIN_SPECS.map(spec => ({
    id: spec.id,
    label: spec.label,
    kind: 'builtin',
    source: spec.id,
    version: null,
    entryPath: spec.id,
    compatibility: spec.compatibility,
    safetyClass: spec.safetyClass,
    requiresProjectCwd: spec.requiresProjectCwd,
    enabledInSharedSettings: isBuiltinEnabledInRules(spec.id, settings.extensionRules),
    skippedByWorkbench: skipSet.has(spec.id),
    readonlyProtected: false,
    configurable: false,
  }))

  const packages: DiscoveredSharedExtension[] = []
  const seenPkgIds = new Set<string>()
  for (const pkg of settings.packages) {
    if (seenPkgIds.has(pkg.id)) continue
    seenPkgIds.add(pkg.id)
    const curated = findCuratedExtension(pkg.id)
    const classified = classifyExtension(pkg.id, 'package')
    const resolved = resolveInstalledPackageInfo(configDir, pkg)
    packages.push({
      id: pkg.id,
      label: curated?.label ?? pkg.id,
      kind: 'package',
      source: pkg.source,
      version: resolved.version,
      entryPath: resolved.entryPath,
      compatibility: classified.compatibility,
      safetyClass: classified.safetyClass,
      requiresProjectCwd: classified.requiresProjectCwd,
      enabledInSharedSettings: !pkg.disabledByEmptyFilter,
      skippedByWorkbench: skipSet.has(pkg.id),
      readonlyProtected: false,
      configurable: Boolean(curated?.configurable),
    })
  }

  const localScripts: DiscoveredSharedExtension[] = []
  const extDir = join(configDir, 'extensions')
  try {
    if (existsSync(extDir) && lstatSync(extDir).isDirectory()) {
      for (const entry of readdirSync(extDir, { withFileTypes: true })) {
        if (!entry.isFile()) continue
        if (!/\.(?:ts|js|mjs|cjs)$/.test(entry.name)) continue
        const fullPath = join(extDir, entry.name)
        const id = `local:${entry.name}`
        const classified = classifyExtension(id, 'local_script')
        localScripts.push({
          id,
          label: entry.name,
          kind: 'local_script',
          source: fullPath,
          version: null,
          entryPath: fullPath,
          compatibility: classified.compatibility,
          safetyClass: classified.safetyClass,
          requiresProjectCwd: classified.requiresProjectCwd,
          enabledInSharedSettings: !isLocalScriptDisabledInRules(entry.name, fullPath, settings.extensionRules),
          skippedByWorkbench: skipSet.has(id) || skipSet.has(entry.name),
          readonlyProtected: true,
          configurable: false,
        })
      }
    }
  } catch {
    // Missing or unreadable extensions directory is non-fatal.
  }

  const builtinMcpEnabled = builtins.find(item => item.id === 'builtin:mcp')?.enabledInSharedSettings ?? false
  const mcpAdapterEnabled = packages.some(item => item.id === 'pi-mcp-adapter' && item.enabledInSharedSettings)
  const mcpConflict = builtinMcpEnabled && mcpAdapterEnabled
  const mcpControlledByAdapter = !builtinMcpEnabled && mcpAdapterEnabled

  return {
    configDir,
    builtins,
    packages,
    localScripts,
    mcpConflict,
    mcpControlledByAdapter,
    webAccessConfig: inspectWebAccessConfig(configDir),
  }
}

function skipReasonLabel(policyReason: string | null | undefined): { code: string, text: string } {
  switch (policyReason) {
    case 'standalone':
      return { code: 'standalone', text: '独立范围（无绑定项目）自动跳过潜在写盘扩展' }
    case 'folder_blocked':
      return { code: 'folder_blocked', text: '有效工作区受阻，自动跳过潜在写盘扩展' }
    case 'read_only':
      return { code: 'read_only', text: '仅工作区只读保护，自动跳过潜在写盘扩展' }
    case 'request_edit':
      return { code: 'request_edit', text: '先询问防绕过保护，切至「完全访问」后可用' }
    case 'queued_note_readonly':
      return { code: 'queued_note_readonly', text: '队列自动只读接续，自动跳过潜在写盘扩展' }
    case 'assistant_ceiling':
      return { code: 'assistant_ceiling', text: '接手助手权限上限降级，自动跳过潜在写盘扩展' }
    case 'restricted_directory':
      return { code: 'restricted_directory', text: '显式受限目录保护（Q9），自动跳过不可受目录约束的写盘扩展' }
    case 'delivery_or_mandate':
      return { code: 'delivery_or_mandate', text: 'Spec 交付与 Mandate 轮次一律跳过潜在写盘扩展以守住候选白名单' }
    case 'setup_guide':
      return { code: 'setup_guide', text: '对话式搭建引导自动跳过潜在写盘扩展' }
    default:
      return { code: 'policy_readonly', text: '当前运行权限低于默认全目录完全访问，自动跳过潜在写盘扩展' }
  }
}

/**
 * Resolve exact extensions to load vs skip for a single Pi RPC turn (FR-01, FR-02, Q6, Q9).
 */
export function resolveTurnExtensionPlan(input: {
  readonly configDir: string
  readonly dataDir: string
  readonly sandboxMode: AgentSandboxMode
  readonly extensionPolicy: AgentExtensionPolicy
  readonly extensionSkipReason?: string | null
  readonly hasProjectCheckout?: boolean
  readonly managedSubagents?: boolean
  readonly cuaBrowserActive?: boolean
}): TurnExtensionPlan {
  const inspection = inspectSharedPiExtensions(input.configDir, input.dataDir)
  const all: DiscoveredSharedExtension[] = [
    ...inspection.builtins,
    ...inspection.packages,
    ...inspection.localScripts,
  ].filter(item => item.enabledInSharedSettings)

  const loaded: TurnExtensionDecisionItem[] = []
  const skipped: TurnExtensionDecisionItem[] = []
  const extensionArgs: string[] = []
  let enableBuiltinMcp = false
  let hasWriteCapableLoaded = false
  let webAccessLoaded = false

  // Sandbox mode or zero-tool policy ('none') disables all extensions (FR-01.2, FR-01.4).
  if (input.sandboxMode === 'required' || input.extensionPolicy === 'none') {
    const code = input.sandboxMode === 'required' ? 'sandbox_mode' : 'zero_tool_chain'
    const text = input.sandboxMode === 'required'
      ? '已开启安全沙箱隔离，关闭全部扩展与外部 MCP'
      : '零工具纯分析链路，不挂载外部扩展与联网工具'
    for (const item of all) {
      skipped.push({
        id: item.id,
        label: item.label,
        kind: item.kind,
        safetyClass: item.safetyClass,
        compatibility: item.compatibility,
        reasonCode: code,
        reason: text,
      })
    }
    return {
      sandboxMode: input.sandboxMode,
      extensionPolicy: input.extensionPolicy,
      loaded,
      skipped,
      extensionArgs,
      enableBuiltinMcp: false,
      hasWriteCapableLoaded: false,
      webAccessPopupSuppressed: false,
    }
  }

  const writeSkip = skipReasonLabel(input.extensionSkipReason)
  for (const item of all) {
    if (input.managedSubagents && item.id === 'pi-subagents') {
      skipped.push({ id: item.id, label: item.label, kind: item.kind, safetyClass: item.safetyClass,
        compatibility: item.compatibility, reasonCode: 'managed_subagents', reason: '本轮使用工作台只读子代理' })
      continue
    }
    if (item.skippedByWorkbench) {
      skipped.push({
        id: item.id,
        label: item.label,
        kind: item.kind,
        safetyClass: item.safetyClass,
        compatibility: item.compatibility,
        reasonCode: 'workbench_skip',
        reason: '已加入工作台运行期跳过名单',
      })
      continue
    }

    // In conflict state (both builtin:mcp & pi-mcp-adapter enabled), defer builtin:mcp to avoid double /mcp.
    if (item.id === 'builtin:mcp' && inspection.mcpConflict) {
      skipped.push({
        id: item.id,
        label: item.label,
        kind: item.kind,
        safetyClass: item.safetyClass,
        compatibility: item.compatibility,
        reasonCode: 'mcp_conflict',
        reason: '与已启用的 pi-mcp-adapter 冲突，本次跳过内置 MCP',
      })
      continue
    }

    // When G2/G3 governs browsing (including temporary outages), suppress `betterwright`
    // so the model sees a single authoritative browser channel without cross-tool fallback loops.
    if (input.cuaBrowserActive && item.id === 'betterwright') {
      skipped.push({
        id: item.id,
        label: item.label,
        kind: item.kind,
        safetyClass: item.safetyClass,
        compatibility: item.compatibility,
        reasonCode: 'cua_browser_active',
        reason: '本轮仅允许工作台受控浏览器，已停用 betterwright',
      })
      continue
    }

    if (item.requiresProjectCwd && !input.hasProjectCheckout) {
      skipped.push({
        id: item.id,
        label: item.label,
        kind: item.kind,
        safetyClass: item.safetyClass,
        compatibility: item.compatibility,
        reasonCode: 'no_project_cwd',
        reason: '当前无有效绑定项目目录，跳过项目上下文扩展',
      })
      continue
    }

    if (item.safetyClass === 'potential_write' && input.extensionPolicy !== 'full') {
      skipped.push({
        id: item.id,
        label: item.label,
        kind: item.kind,
        safetyClass: item.safetyClass,
        compatibility: item.compatibility,
        reasonCode: writeSkip.code,
        reason: writeSkip.text,
      })
      continue
    }

    if (!item.entryPath) {
      skipped.push({
        id: item.id,
        label: item.label,
        kind: item.kind,
        safetyClass: item.safetyClass,
        compatibility: item.compatibility,
        reasonCode: 'missing_files',
        reason: '未在共享目录找到已安装的扩展文件',
      })
      continue
    }

    loaded.push({
      id: item.id,
      version: item.version,
      label: item.label,
      kind: item.kind,
      safetyClass: item.safetyClass,
      compatibility: item.compatibility,
    })
    extensionArgs.push('--extension', item.entryPath)
    if (item.id === 'builtin:mcp') enableBuiltinMcp = true
    if (item.safetyClass === 'potential_write') hasWriteCapableLoaded = true
    if (item.id === 'pi-web-access') webAccessLoaded = true
  }

  return {
    sandboxMode: input.sandboxMode,
    extensionPolicy: input.extensionPolicy,
    loaded,
    skipped,
    extensionArgs,
    enableBuiltinMcp,
    hasWriteCapableLoaded,
    webAccessPopupSuppressed: webAccessLoaded && inspection.webAccessConfig.popupRisk,
  }
}

/**
 * Prepare a temporary run-scoped `PI_CODING_AGENT_DIR` that:
 * 1. Never mutates user's real `~/.pi/agent/settings.json` or `web-search.json`;
 * 2. Disables host silent auto-compaction inside the run copy of `settings.json`;
 * 3. Non-invasively suppresses `pi-web-access` popup curator / auto-open-browser in the run copy;
 * 4. Symlinks shared state directories (`npm`, `git`, `pi-web-access`, `pi-subagents`) in direct mode
 *    so loaded extensions retain access to their dependencies & caches.
 */
export function preparePiRunConfigDir(input: {
  readonly runReal: string
  readonly sharedConfigDir: string
  readonly sandboxMode: AgentSandboxMode
  readonly linkSharedDirs: boolean
}): { readonly runConfigDir: string, readonly webAccessSanitized: boolean } {
  const runConfigDir = join(input.runReal, 'pi-agent')
  mkdirSync(runConfigDir, { recursive: true, mode: 0o700 })

  let webAccessSanitized = false
  try {
    if (existsSync(input.sharedConfigDir)) {
      for (const entry of readdirSync(input.sharedConfigDir, { withFileTypes: true })) {
        const src = join(input.sharedConfigDir, entry.name)
        const dest = join(runConfigDir, entry.name)
        if (entry.isFile() && entry.name.endsWith('.json')) {
          copyFileSync(src, dest)
          chmodSync(dest, 0o600)
        } else if (
          input.linkSharedDirs &&
          input.sandboxMode === 'off' &&
          entry.isDirectory() &&
          ['npm', 'git', 'pi-web-access', 'pi-subagents', 'pi-background-tasks', 'background-tasks', 'web-search-cache', 'bin'].includes(entry.name)
        ) {
          try {
            symlinkSync(src, dest, 'dir')
          } catch {
            // Optional state symlink; ignore if unsupported.
          }
        }
      }
    }
  } catch {
    // Missing shared config directory falls back cleanly.
  }

  // Disable host-side auto-compaction strictly in the temporary run copy (never touches ~/.pi/agent/settings.json).
  try {
    const settingsPath = join(runConfigDir, 'settings.json')
    const settingsObj = safeReadJsonObject(settingsPath) ?? {}
    const prevCompaction = settingsObj.compaction && typeof settingsObj.compaction === 'object' && !Array.isArray(settingsObj.compaction)
      ? (settingsObj.compaction as Record<string, unknown>)
      : {}
    settingsObj.compaction = { ...prevCompaction, enabled: false }
    settingsObj.autoCompaction = false
    writeFileSync(settingsPath, JSON.stringify(settingsObj, null, 2), { mode: 0o600 })
  } catch {
    // RPC set_auto_compaction also guards this.
  }

  // FR-02.3: Non-invasively suppress interactive curator popup & browser auto-open for terminal-preinstalled pi-web-access.
  try {
    const webSearchPath = join(runConfigDir, 'web-search.json')
    const webSearchObj = safeReadJsonObject(webSearchPath)
    if (webSearchObj) {
      let changed = false
      if (webSearchObj.workflow === 'summary-review') {
        webSearchObj.workflow = 'none'
        changed = true
      }
      if (webSearchObj.autoOpenBrowser === true) {
        webSearchObj.autoOpenBrowser = false
        changed = true
      }
      if (changed) {
        webAccessSanitized = true
        writeFileSync(webSearchPath, JSON.stringify(webSearchObj, null, 2), { mode: 0o600 })
      }
    }
  } catch {
    // Non-fatal.
  }

  return { runConfigDir, webAccessSanitized }
}

export function classifyPiToolSource(
  toolName: string,
  workbenchToolNames: ReadonlySet<string>,
): 'workbench' | 'builtin' | 'extension' {
  if (workbenchToolNames.has(toolName)) return 'workbench'
  if (toolName === 'codemode' || toolName === 'tool_search' || findBuiltinExtension(`builtin:${toolName}`)) {
    return 'builtin'
  }
  return 'extension'
}
