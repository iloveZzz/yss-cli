/**
 * Curated Pi 1.8+ built-in capabilities, role preset suites, community extension catalog,
 * compatibility classification, and safety classification (FR-02, FR-03, FR-04).
 *
 * Pure zero-I/O definitions shared by `pi-runtime.ts`, `pi-manager.ts`, and UI catalog views.
 */

export const PI_PACKAGE_NAME = '@earendil-works/pi-coding-agent'
export const PI_MIN_COMPATIBLE_VERSION = '1.8.0'
export const PI_RECOMMENDED_VERSION = '1.12.0'
export const BETTERWRIGHT_MIN_BUN_VERSION = '1.4.5'
export const PI_SUPPORTED_MAJOR = 1
export const PI_ENTRY_RELATIVE = 'node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js'
export const PI_MANIFEST_RELATIVE = 'node_modules/@earendil-works/pi-coding-agent/package.json'

export type PiExtensionCompatibility = 'workbench_and_terminal' | 'terminal_tui_only' | 'local_host_script'
export type PiExtensionSafetyClass = 'readonly' | 'potential_write'
export type PiPrerequisiteKind = 'bun_1_4' | 'lsp_servers'

export interface PiBuiltinSpec {
  readonly id: 'builtin:codemode' | 'builtin:mcp' | 'builtin:tool-search'
  readonly label: string
  readonly description: string
  readonly safetyClass: PiExtensionSafetyClass
  readonly compatibility: 'workbench_and_terminal'
  readonly requiresProjectCwd: boolean
}

export interface PiCuratedExtensionSpec {
  readonly id: string
  readonly packageName: string
  readonly installSpec: string
  readonly recommendedVersion: string
  readonly label: string
  readonly description: string
  readonly compatibility: 'workbench_and_terminal' | 'terminal_tui_only'
  readonly safetyClass: PiExtensionSafetyClass
  readonly requiresProjectCwd: boolean
  readonly conflictsWith?: readonly string[]
  readonly prerequisite?: {
    readonly kind: PiPrerequisiteKind
    readonly blocking: boolean
    readonly summary: string
    readonly guidance: string
  }
  readonly configurable?: boolean
  readonly tier: 'preset_default' | 'preset_role' | 'advanced' | 'terminal_efficiency'
}

export interface PiRolePresetSpec {
  readonly id: 'standard' | 'code-engineering' | 'frontend-e2e' | 'minimal'
  readonly label: string
  readonly subtitle: string
  readonly recommended: boolean
  readonly builtins: readonly ('builtin:codemode' | 'builtin:mcp' | 'builtin:tool-search')[]
  readonly extensions: readonly string[]
  readonly estimatedTimeHint: string
}

export const PI_BUILTIN_SPECS: readonly PiBuiltinSpec[] = [
  {
    id: 'builtin:codemode',
    label: 'Codemode 脚本编排',
    description: '在内置 QuickJS 沙箱中并行编排会话工具调用并过滤大结果，零外部依赖。',
    safetyClass: 'readonly',
    compatibility: 'workbench_and_terminal',
    requiresProjectCwd: false,
  },
  {
    id: 'builtin:mcp',
    label: '原生 MCP 客户端',
    description: '支持 stdio 与 Streamable HTTP MCP 服务端及 OAuth（归入外部 MCP，仅默认全目录「完全访问」加载）。',
    safetyClass: 'potential_write',
    compatibility: 'workbench_and_terminal',
    requiresProjectCwd: false,
  },
  {
    id: 'builtin:tool-search',
    label: '延迟工具搜索',
    description: '按需检索并声明延迟加载工具，降低上下文占用。',
    safetyClass: 'readonly',
    compatibility: 'workbench_and_terminal',
    requiresProjectCwd: false,
  },
] as const

export const PI_UNMANAGED_BUILTINS: readonly string[] = ['builtin:llama.cpp']

export const PI_CURATED_EXTENSIONS: readonly PiCuratedExtensionSpec[] = [
  {
    id: 'pi-web-access',
    packageName: 'pi-web-access',
    installSpec: 'npm:pi-web-access',
    recommendedVersion: '0.49.0',
    label: '联网检索与文档抽取',
    description: '提供联网搜索、网页与 PDF 正文抽取及来源核验，零配置可用并支持内网 SearXNG。',
    compatibility: 'workbench_and_terminal',
    safetyClass: 'readonly',
    requiresProjectCwd: false,
    configurable: true,
    tier: 'preset_default',
  },
  {
    id: 'pi-subagents',
    packageName: 'pi-subagents',
    installSpec: 'npm:pi-subagents',
    recommendedVersion: '0.91.0',
    label: '多子代理分工协作',
    description: '提供 scout、reviewer、worker、researcher 等子代理并行探索与审查（仅默认全目录「完全访问」放行）。',
    compatibility: 'workbench_and_terminal',
    safetyClass: 'potential_write',
    requiresProjectCwd: true,
    tier: 'preset_default',
  },
  {
    id: 'pi-background-tasks',
    packageName: 'pi-background-tasks',
    installSpec: 'npm:pi-background-tasks',
    recommendedVersion: '2.8.1',
    label: '后台任务与异步委派',
    description: '支持持久化后台 Shell 任务、只读异步委派代理与多模型协作流（仅默认全目录「完全访问」放行）。',
    compatibility: 'workbench_and_terminal',
    safetyClass: 'potential_write',
    requiresProjectCwd: true,
    tier: 'preset_default',
  },
  {
    id: '@ian-pascoe/pi-lsp',
    packageName: '@ian-pascoe/pi-lsp',
    installSpec: 'npm:@ian-pascoe/pi-lsp',
    recommendedVersion: '0.15.6',
    label: 'LSP 语义与改后诊断',
    description: '提供定义跳转、引用查找、改后实时诊断与重构应用（含 lsp_apply 写盘能力，仅默认全目录「完全访问」放行），依赖本机语言服务器与绑定项目目录。',
    compatibility: 'workbench_and_terminal',
    safetyClass: 'potential_write',
    requiresProjectCwd: true,
    conflictsWith: ['pi-lens'],
    prerequisite: {
      kind: 'lsp_servers',
      blocking: false,
      summary: '依赖本机语言服务器（如 typescript-language-server / jdtls / pyright / rust-analyzer / gopls）',
      guidance: '请按项目语言在本机安装对应语言服务器后使用；缺少部分语言服务器不阻断扩展安装。',
    },
    tier: 'preset_default',
  },
  {
    id: 'pi-lens',
    packageName: 'pi-lens',
    installSpec: 'npm:pi-lens',
    recommendedVersion: '4.9.0',
    label: 'Pi Lens 代码语义备选',
    description: 'LSP 代码洞察与诊断扩展，与 @ian-pascoe/pi-lsp 互斥备选。',
    compatibility: 'workbench_and_terminal',
    safetyClass: 'readonly',
    requiresProjectCwd: true,
    conflictsWith: ['@ian-pascoe/pi-lsp'],
    prerequisite: {
      kind: 'lsp_servers',
      blocking: false,
      summary: '依赖本机语言服务器',
      guidance: '建议与 @ian-pascoe/pi-lsp 二选一，避免双语言服务器开销。',
    },
    tier: 'advanced',
  },
  {
    id: 'betterwright',
    packageName: 'betterwright',
    installSpec: 'npm:betterwright',
    recommendedVersion: '2.10.0',
    label: 'Betterwright 浏览器验收',
    description: '持久化 Playwright 浏览器操作、截图取证与页面交互验收（仅默认全目录「完全访问」放行）。',
    compatibility: 'workbench_and_terminal',
    safetyClass: 'potential_write',
    requiresProjectCwd: false,
    prerequisite: {
      kind: 'bun_1_4',
      blocking: true,
      summary: `需要 Bun >= ${BETTERWRIGHT_MIN_BUN_VERSION}，首次初始化还需下载数百 MB 的 BetterChromium。`,
      guidance: `请先安装 Bun >= ${BETTERWRIGHT_MIN_BUN_VERSION}（https://bun.sh），再安装扩展并运行 betterwright setup。`,
    },
    tier: 'preset_role',
  },
  {
    id: 'billion-context',
    packageName: 'billion-context',
    installSpec: 'npm:billion-context',
    recommendedVersion: '0.1.219',
    label: 'Billion Context 主动上下文压缩',
    description: '模型驱动的可逆上下文主动压缩插件（提供 compress 等工具，缓解长任务与浏览器观测带来的上下文爆炸）。',
    compatibility: 'workbench_and_terminal',
    safetyClass: 'readonly',
    requiresProjectCwd: false,
    tier: 'preset_default',
  },
  {
    id: 'pi-mcp-adapter',
    packageName: 'pi-mcp-adapter',
    installSpec: 'npm:pi-mcp-adapter',
    recommendedVersion: '7.0.1',
    label: 'MCP 适配器（进阶替代）',
    description: '提供 MCP 懒启动、闲置回收、系统钥匙串凭据与语义工具搜索；与原生 builtin:mcp 互斥。',
    compatibility: 'workbench_and_terminal',
    safetyClass: 'potential_write',
    requiresProjectCwd: false,
    conflictsWith: ['builtin:mcp'],
    tier: 'advanced',
  },
  {
    id: '@narumitw/pi-btw',
    packageName: '@narumitw/pi-btw',
    installSpec: 'npm:@narumitw/pi-btw',
    recommendedVersion: '0.68.1',
    label: '终端 /btw 旁路提问',
    description: '在终端 Pi 中发起不污染主会话上下文的旁路问答（依赖终端自定义浮层，仅终端 TUI 生效）。',
    compatibility: 'terminal_tui_only',
    safetyClass: 'readonly',
    requiresProjectCwd: false,
    tier: 'terminal_efficiency',
  },
  {
    id: 'pi-context-view',
    packageName: 'pi-context-view',
    installSpec: 'npm:pi-context-view',
    recommendedVersion: '0.10.0',
    label: '终端上下文占用透视',
    description: '在终端可视化排查系统提示词、工具与扩展的 Token 占比（仅终端 TUI 生效）。',
    compatibility: 'terminal_tui_only',
    safetyClass: 'readonly',
    requiresProjectCwd: false,
    tier: 'terminal_efficiency',
  },
  {
    id: '@nredd/pi-plan-mode',
    packageName: '@nredd/pi-plan-mode',
    installSpec: 'npm:@nredd/pi-plan-mode',
    recommendedVersion: '0.59.3-nredd.6',
    label: '终端只读规划模式',
    description: '为终端 Pi 提供只读 /plan 协作规划流（仅终端场景使用）。',
    compatibility: 'terminal_tui_only',
    safetyClass: 'readonly',
    requiresProjectCwd: false,
    tier: 'terminal_efficiency',
  },
  {
    id: '@plannotator/pi-extension',
    packageName: '@plannotator/pi-extension',
    installSpec: 'npm:@plannotator/pi-extension',
    recommendedVersion: '0.29.56',
    label: 'Plannotator 终端批注评审',
    description: '在终端 Pi 中拉起本地页面批注 Plan 与代码差异（与工作台内置审阅重叠，主要面向终端使用）。',
    compatibility: 'terminal_tui_only',
    safetyClass: 'potential_write',
    requiresProjectCwd: false,
    tier: 'terminal_efficiency',
  },
] as const

export const PI_ROLE_PRESETS: readonly PiRolePresetSpec[] = [
  {
    id: 'code-engineering',
    label: '深度代码工程套件',
    subtitle: '联网检索、多子代理协作、后台任务、主动上下文压缩 + LSP 符号跳转与改后诊断（默认安装）',
    recommended: true,
    builtins: ['builtin:codemode', 'builtin:mcp', 'builtin:tool-search'],
    extensions: ['pi-web-access', 'pi-subagents', 'pi-background-tasks', 'billion-context', '@ian-pascoe/pi-lsp'],
    estimatedTimeHint: '约 35–65 秒（LSP 依赖本机语言服务器）',
  },
  {
    id: 'standard',
    label: '标准研发套件',
    subtitle: '联网检索、多子代理协作、后台任务与主动上下文压缩，零外部二进制依赖（不含 LSP）',
    recommended: false,
    builtins: ['builtin:codemode', 'builtin:mcp', 'builtin:tool-search'],
    extensions: ['pi-web-access', 'pi-subagents', 'pi-background-tasks', 'billion-context'],
    estimatedTimeHint: '约 25–50 秒',
  },
  {
    id: 'frontend-e2e',
    label: '前端与 E2E 验收套件',
    subtitle: '标准研发套件 + Betterwright 浏览器交互与截图取证',
    recommended: false,
    builtins: ['builtin:codemode', 'builtin:mcp', 'builtin:tool-search'],
    extensions: ['pi-web-access', 'pi-subagents', 'pi-background-tasks', 'billion-context', 'betterwright'],
    estimatedTimeHint: `需 Bun >= ${BETTERWRIGHT_MIN_BUN_VERSION}，首次初始化浏览器较耗时`,
  },
  {
    id: 'minimal',
    label: '轻量纯净底座',
    subtitle: '仅启用 Pi 原生内置能力，零第三方扩展',
    recommended: false,
    builtins: ['builtin:codemode', 'builtin:mcp', 'builtin:tool-search'],
    extensions: [],
    estimatedTimeHint: '最快，零第三方包下载',
  },
] as const

export interface ParsedSemver {
  readonly major: number
  readonly minor: number
  readonly patch: number
  readonly prerelease: string
}

export function parseSemver(raw: string | null | undefined): ParsedSemver | null {
  if (!raw) return null
  const match = raw.trim().replace(/^v/i, '').match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/)
  if (!match) return null
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ?? '',
  }
}

export function compareSemver(a: ParsedSemver, b: ParsedSemver): number {
  if (a.major !== b.major) return a.major - b.major
  if (a.minor !== b.minor) return a.minor - b.minor
  if (a.patch !== b.patch) return a.patch - b.patch
  if (!a.prerelease && b.prerelease) return 1
  if (a.prerelease && !b.prerelease) return -1
  return a.prerelease.localeCompare(b.prerelease)
}

/**
 * FR-03.1: Compatible Pi version range is `>= 1.8.0 && < 2.0.0` (stable release or matching minor).
 */
export function isPiVersionCompatible(raw: string | null | undefined): boolean {
  const parsed = parseSemver(raw)
  if (!parsed) return false
  if (parsed.major !== PI_SUPPORTED_MAJOR) return false
  if (parsed.prerelease) return false
  const min = parseSemver(PI_MIN_COMPATIBLE_VERSION)!
  return compareSemver(parsed, min) >= 0
}

export function piVersionCompatibilityReason(raw: string | null | undefined): string | null {
  const parsed = parseSemver(raw)
  if (!parsed) return '无法识别 Pi 版本号。'
  if (parsed.major > PI_SUPPORTED_MAJOR) {
    return `检测到外部 Pi ${raw}（主版本 >= 2.0.0），超出当前工作台支持的范围。请安装工作台受管 Pi 或切换兼容版本。`
  }
  if (parsed.major < PI_SUPPORTED_MAJOR || parsed.minor < 8 || parsed.prerelease) {
    return `检测到外部 Pi ${raw}，低于工作台要求的最小兼容版本 ${PI_MIN_COMPATIBLE_VERSION}；请安装工作台受管 Pi 或升级本机 Pi。`
  }
  return null
}

export function normalizePackageIdFromSource(source: string): string {
  const trimmed = source.trim()
  if (trimmed.startsWith('npm:')) {
    const body = trimmed.slice(4)
    if (body.startsWith('@')) {
      const slash = body.indexOf('/')
      if (slash > 0) {
        const at = body.indexOf('@', slash + 1)
        return at > 0 ? body.slice(0, at) : body
      }
    }
    const at = body.indexOf('@')
    return at > 0 ? body.slice(0, at) : body
  }
  return trimmed
}

export function findCuratedExtension(idOrPkg: string): PiCuratedExtensionSpec | undefined {
  const normalized = normalizePackageIdFromSource(idOrPkg)
  return PI_CURATED_EXTENSIONS.find(item => item.id === normalized || item.packageName === normalized)
}

export function findBuiltinExtension(id: string): PiBuiltinSpec | undefined {
  return PI_BUILTIN_SPECS.find(item => item.id === id)
}

export function classifyExtension(
  id: string,
  kind: 'builtin' | 'package' | 'local_script',
): {
  readonly safetyClass: PiExtensionSafetyClass
  readonly compatibility: PiExtensionCompatibility
  readonly requiresProjectCwd: boolean
} {
  if (kind === 'builtin') {
    const builtin = findBuiltinExtension(id)
    if (builtin) {
      return {
        safetyClass: builtin.safetyClass,
        compatibility: builtin.compatibility,
        requiresProjectCwd: builtin.requiresProjectCwd,
      }
    }
    return { safetyClass: 'potential_write', compatibility: 'workbench_and_terminal', requiresProjectCwd: false }
  }
  if (kind === 'local_script') {
    return {
      safetyClass: 'potential_write',
      compatibility: 'local_host_script',
      requiresProjectCwd: false,
    }
  }
  const curated = findCuratedExtension(id)
  if (curated) {
    return {
      safetyClass: curated.safetyClass,
      compatibility: curated.compatibility,
      requiresProjectCwd: curated.requiresProjectCwd,
    }
  }
  // FR-02 / Q6: Unknown third-party packages default to conservative potential_write.
  return {
    safetyClass: 'potential_write',
    compatibility: 'workbench_and_terminal',
    requiresProjectCwd: false,
  }
}
