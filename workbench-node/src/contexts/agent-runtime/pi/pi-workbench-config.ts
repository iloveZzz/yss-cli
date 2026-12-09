import { existsSync, lstatSync, mkdirSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { missing, publishPrivateFile, readLocal } from '../../../kernel/app-paths.js'
import { WorkbenchError } from '../../../protocol.js'
import {
  isPiVersionCompatible,
  PI_ENTRY_RELATIVE,
  PI_MANIFEST_RELATIVE,
  PI_PACKAGE_NAME,
} from './pi-catalog.js'

const MAX_CONFIG_BYTES = 128 * 1024
const RELEASE_DIR_RE = /^pi-release-[0-9a-f]{32}$/

export type PiPreferredSource = 'external' | 'managed'

export interface PiWorkbenchConfig {
  readonly preferredSource: PiPreferredSource
  readonly workbenchSkipIds: readonly string[]
  readonly registry: string | null
  readonly proxy: string | null
}

export interface ManagedPiReleaseRecord {
  readonly directory: string
  readonly version: string
  readonly installedAt: string
  readonly source: 'registry' | 'offline_tarball'
}

export interface ManagedPiActiveState {
  readonly active: ManagedPiReleaseRecord
  readonly previous: ManagedPiReleaseRecord | null
}

export interface ResolvedManagedPi {
  readonly entry: string
  readonly releaseDir: string
  readonly version: string
  readonly installedAt: string
  readonly source: 'registry' | 'offline_tarball'
  readonly previous: ManagedPiReleaseRecord | null
}

const configSchema = z.object({
  preferredSource: z.enum(['external', 'managed']).default('external'),
  workbenchSkipIds: z.array(z.string().min(1).max(256)).max(200).default([]),
  registry: z.string().min(1).max(1024).nullable().optional(),
  proxy: z.string().min(1).max(1024).nullable().optional(),
})

const releaseRecordSchema = z.object({
  directory: z.string().regex(RELEASE_DIR_RE),
  version: z.string().min(1).max(64),
  installedAt: z.string().min(1).max(64),
  source: z.enum(['registry', 'offline_tarball']).default('registry'),
})

const activeStateSchema = z.object({
  active: releaseRecordSchema,
  previous: releaseRecordSchema.nullable().optional(),
})

export function piToolsDirectory(dataDir: string): string {
  return join(dataDir, 'tools')
}

export function ensurePiToolsDirectory(dataDir: string): string {
  const dir = piToolsDirectory(dataDir)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  return realpathSync(dir)
}

export function piWorkbenchConfigPath(dataDir: string): string {
  return join(piToolsDirectory(dataDir), 'pi-workbench-config.json')
}

export function managedPiActivePath(dataDir: string): string {
  return join(piToolsDirectory(dataDir), 'pi-active.json')
}

/**
 * Validate Registry / HTTP(S) proxy URL per FR-03.4 / M-2:
 * must be valid http(s) URL and must NOT embed plaintext credentials (`user:pass@host`).
 */
export function validateNetworkUrl(raw: string | null | undefined, label: string): string | null {
  if (raw === undefined || raw === null) return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new WorkbenchError('INVALID_INPUT', `${label}格式无效，请填写合法的 http:// 或 https:// 地址。`)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new WorkbenchError('INVALID_INPUT', `${label}仅支持 http:// 或 https:// 协议。`)
  }
  if (parsed.username || parsed.password) {
    throw new WorkbenchError('INVALID_INPUT', `${label}禁止嵌入明文账号或口令，请改用系统网络认证或环境变量。`)
  }
  return parsed.href.replace(/\/$/, '')
}

export function readPiWorkbenchConfig(dataDir: string): PiWorkbenchConfig {
  const path = piWorkbenchConfigPath(dataDir)
  try {
    const raw = readLocal(path, MAX_CONFIG_BYTES, { privateFile: true }).toString('utf8')
    const parsed = configSchema.safeParse(JSON.parse(raw))
    if (!parsed.success) {
      return { preferredSource: 'external', workbenchSkipIds: [], registry: null, proxy: null }
    }
    let registry: string | null = null
    let proxy: string | null = null
    try { registry = validateNetworkUrl(parsed.data.registry, '镜像源') } catch { registry = null }
    try { proxy = validateNetworkUrl(parsed.data.proxy, '代理地址') } catch { proxy = null }
    return {
      preferredSource: parsed.data.preferredSource,
      workbenchSkipIds: [...new Set(parsed.data.workbenchSkipIds)],
      registry,
      proxy,
    }
  } catch (error) {
    if (missing(error)) {
      return { preferredSource: 'external', workbenchSkipIds: [], registry: null, proxy: null }
    }
    return { preferredSource: 'external', workbenchSkipIds: [], registry: null, proxy: null }
  }
}

export function writePiWorkbenchConfig(dataDir: string, next: PiWorkbenchConfig): PiWorkbenchConfig {
  const registry = validateNetworkUrl(next.registry, '镜像源地址')
  const proxy = validateNetworkUrl(next.proxy, '代理地址')
  const sanitized: PiWorkbenchConfig = {
    preferredSource: next.preferredSource === 'managed' ? 'managed' : 'external',
    workbenchSkipIds: [...new Set(next.workbenchSkipIds.map(id => id.trim()).filter(Boolean))].slice(0, 200),
    registry,
    proxy,
  }
  ensurePiToolsDirectory(dataDir)
  publishPrivateFile(piWorkbenchConfigPath(dataDir), JSON.stringify(sanitized, null, 2))
  return sanitized
}

export function verifyManagedPiReleaseDir(releaseDir: string, expectedVersion?: string): {
  readonly entry: string
  readonly version: string
} {
  if (!existsSync(releaseDir) || !lstatSync(releaseDir).isDirectory()) {
    throw new WorkbenchError('NOT_READY', '受管 Pi 版本目录不存在或类型无效。', 503)
  }
  const manifestPath = join(releaseDir, PI_MANIFEST_RELATIVE)
  const raw = readLocal(manifestPath, 1024 * 1024).toString('utf8')
  const pkg = JSON.parse(raw) as { name?: unknown, version?: unknown, bin?: Record<string, unknown> }
  if (pkg.name !== PI_PACKAGE_NAME) {
    throw new WorkbenchError('INVALID_INPUT', `受管 Pi 包身份不匹配：期望 ${PI_PACKAGE_NAME}。`)
  }
  if (typeof pkg.version !== 'string' || !isPiVersionCompatible(pkg.version)) {
    throw new WorkbenchError('INVALID_INPUT', `受管 Pi 版本 ${String(pkg.version ?? '未知')} 不在支持区间（>= 1.8.0 且 < 2.0.0）。`)
  }
  if (expectedVersion && pkg.version !== expectedVersion) {
    throw new WorkbenchError('INVALID_INPUT', `受管 Pi 版本不匹配：期望 ${expectedVersion}，实际 ${pkg.version}。`)
  }
  const binEntry = pkg.bin?.pi
  if (binEntry !== 'dist/bundle/cli.js' && binEntry !== './dist/bundle/cli.js') {
    throw new WorkbenchError('INVALID_INPUT', '受管 Pi 入口定义不匹配（需为 dist/bundle/cli.js）。')
  }
  const entryPath = join(releaseDir, PI_ENTRY_RELATIVE)
  if (!existsSync(entryPath) || !lstatSync(entryPath).isFile()) {
    throw new WorkbenchError('INVALID_INPUT', '受管 Pi 可执行入口文件缺失。')
  }
  return { entry: realpathSync(entryPath), version: pkg.version }
}

export function readManagedPiActiveState(dataDir: string): ManagedPiActiveState | null {
  const activePath = managedPiActivePath(dataDir)
  try {
    const raw = readLocal(activePath, 16 * 1024, { privateFile: true }).toString('utf8')
    const parsed = activeStateSchema.safeParse(JSON.parse(raw))
    if (!parsed.success) return null
    return {
      active: parsed.data.active,
      previous: parsed.data.previous ?? null,
    }
  } catch {
    return null
  }
}

export function resolveActiveManagedPi(dataDir: string): ResolvedManagedPi | null {
  const state = readManagedPiActiveState(dataDir)
  if (!state) return null
  const toolsDir = piToolsDirectory(dataDir)
  const releaseDir = join(toolsDir, state.active.directory)
  try {
    const verified = verifyManagedPiReleaseDir(releaseDir, state.active.version)
    let previous = state.previous
    if (previous) {
      const prevDir = join(toolsDir, previous.directory)
      try {
        verifyManagedPiReleaseDir(prevDir, previous.version)
      } catch {
        previous = null
      }
    }
    return {
      entry: verified.entry,
      releaseDir: realpathSync(releaseDir),
      version: verified.version,
      installedAt: state.active.installedAt,
      source: state.active.source,
      previous,
    }
  } catch {
    return null
  }
}

export function writeManagedPiActiveState(dataDir: string, state: ManagedPiActiveState): void {
  ensurePiToolsDirectory(dataDir)
  publishPrivateFile(managedPiActivePath(dataDir), JSON.stringify(state, null, 2))
}
