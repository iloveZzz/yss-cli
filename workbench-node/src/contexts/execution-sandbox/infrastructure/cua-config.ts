import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { z } from 'zod'
import { publishPrivateFile, readLocal } from '../../../kernel/app-paths.js'
import {
  GUI_HANDOFF_TIMEOUT_DEFAULT_MINUTES,
  GUI_HANDOFF_TIMEOUT_MAX_MINUTES,
  GUI_HANDOFF_TIMEOUT_MIN_MINUTES,
  type GuiHostingMode,
  type GuiIsolatedProfileSummary,
} from '../../../protocol/contracts/gui-control.js'

const MAX_CONFIG_BYTES = 128 * 1024

export interface CuaIsolatedProfileRecord {
  profileKey: string
  assistantId: string
  scopeId: string
  profileName: string
  driverProfileName?: string
  generation?: number
  lastUsedAt?: string
}

export interface CuaWorkbenchConfig {
  preferredMode: GuiHostingMode
  isolatedProfiles: CuaIsolatedProfileRecord[]
  profileGenerations?: Record<string, number>
  handoffTimeoutMinutes: number
}

export interface EmbeddedCuaHostDescriptor {
  available: boolean
  isDesktopHost: boolean
  socketPath?: string
  binaryPath?: string
  generation: number
  expectedBundleId?: string
  isAdhocSigned: boolean
  hostPid?: number
}

const profileRecordSchema = z.object({
  profileKey: z.string().min(1).max(240),
  assistantId: z.string().min(1).max(120),
  scopeId: z.string().min(1).max(120),
  profileName: z.string().min(1).max(80),
  driverProfileName: z.string().min(1).max(64).optional(),
  generation: z.number().int().min(1).optional(),
  lastUsedAt: z.string().max(64).optional(),
})

const cuaConfigSchema = z.object({
  preferredMode: z.enum(['standalone', 'embedded']).default('standalone'),
  isolatedProfiles: z.array(profileRecordSchema).max(200).default([]),
  profileGenerations: z.record(z.string(), z.number().int().min(1)).optional(),
  handoffTimeoutMinutes: z
    .number()
    .int()
    .min(GUI_HANDOFF_TIMEOUT_MIN_MINUTES)
    .max(GUI_HANDOFF_TIMEOUT_MAX_MINUTES)
    .default(GUI_HANDOFF_TIMEOUT_DEFAULT_MINUTES),
})

export function buildDriverProfileName(profileKey: string, generation: number): string {
  const digest = createHash('sha256').update(`${profileKey}:${generation}`).digest('hex').slice(0, 24)
  return `yss-${digest}`
}

export function cuaConfigPath(dataDir: string): string {
  return join(dataDir, 'tools', 'cua-workbench-config.json')
}

export function guiProfilesRootDir(dataDir: string): string {
  return join(dataDir, 'gui-profiles')
}

function sanitizeSegment(raw: string): string {
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9._-]/g, '_')
  return cleaned || 'default'
}

export function buildIsolatedProfileKey(assistantId: string, scopeId: string, profileName: string): string {
  return `${sanitizeSegment(assistantId)}__${sanitizeSegment(scopeId)}__${sanitizeSegment(profileName)}`
}

export function isolatedProfileDirPath(
  dataDir: string,
  assistantId: string,
  scopeId: string,
  profileName: string,
): string {
  return join(
    guiProfilesRootDir(dataDir),
    sanitizeSegment(assistantId),
    sanitizeSegment(scopeId),
    sanitizeSegment(profileName),
  )
}

export function readDefaultGuiHostingMode(env: NodeJS.ProcessEnv = process.env): GuiHostingMode {
  return env.YSS_CUA_DEFAULT_MODE === 'embedded' ? 'embedded' : 'standalone'
}

export function readCuaWorkbenchConfig(
  dataDir: string,
  defaultMode: GuiHostingMode = 'standalone',
): CuaWorkbenchConfig {
  const path = cuaConfigPath(dataDir)
  try {
    const raw = readLocal(path, MAX_CONFIG_BYTES, { privateFile: true }).toString('utf8')
    const parsed = cuaConfigSchema.safeParse(JSON.parse(raw))
    if (!parsed.success) {
      return {
        preferredMode: defaultMode,
        isolatedProfiles: [],
        handoffTimeoutMinutes: GUI_HANDOFF_TIMEOUT_DEFAULT_MINUTES,
      }
    }
    return {
      preferredMode: parsed.data.preferredMode,
      isolatedProfiles: parsed.data.isolatedProfiles,
      profileGenerations: parsed.data.profileGenerations,
      handoffTimeoutMinutes: parsed.data.handoffTimeoutMinutes,
    }
  } catch {
    return {
      preferredMode: defaultMode,
      isolatedProfiles: [],
      handoffTimeoutMinutes: GUI_HANDOFF_TIMEOUT_DEFAULT_MINUTES,
    }
  }
}

export function writeCuaWorkbenchConfig(dataDir: string, config: CuaWorkbenchConfig): CuaWorkbenchConfig {
  const dir = join(dataDir, 'tools')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const timeoutMinutes = Number.isInteger(config.handoffTimeoutMinutes)
    ? Math.min(
        GUI_HANDOFF_TIMEOUT_MAX_MINUTES,
        Math.max(GUI_HANDOFF_TIMEOUT_MIN_MINUTES, config.handoffTimeoutMinutes),
      )
    : GUI_HANDOFF_TIMEOUT_DEFAULT_MINUTES
  const normalized: CuaWorkbenchConfig = {
    preferredMode: config.preferredMode === 'embedded' ? 'embedded' : 'standalone',
    isolatedProfiles: config.isolatedProfiles.slice(0, 200),
    ...(config.profileGenerations ? { profileGenerations: config.profileGenerations } : {}),
    handoffTimeoutMinutes: timeoutMinutes,
  }
  publishPrivateFile(cuaConfigPath(dataDir), `${JSON.stringify(normalized, null, 2)}\n`)
  return normalized
}

export function registerIsolatedProfileUsage(
  dataDir: string,
  assistantId: string,
  scopeId: string,
  profileName: string,
): { profileKey: string; driverProfileName: string; dirPath: string } {
  const profileKey = buildIsolatedProfileKey(assistantId, scopeId, profileName)
  const dirPath = isolatedProfileDirPath(dataDir, assistantId, scopeId, profileName)
  mkdirSync(dirPath, { recursive: true, mode: 0o700 })

  const current = readCuaWorkbenchConfig(dataDir)
  const existing = current.isolatedProfiles.find(item => item.profileKey === profileKey)
  const generation = existing?.generation ?? current.profileGenerations?.[profileKey] ?? 1
  const driverProfileName = existing?.driverProfileName ?? buildDriverProfileName(profileKey, generation)
  const now = new Date().toISOString()
  const nextProfiles = current.isolatedProfiles.filter(item => item.profileKey !== profileKey)
  nextProfiles.unshift({
    profileKey,
    assistantId,
    scopeId,
    profileName: sanitizeSegment(profileName),
    driverProfileName,
    generation,
    lastUsedAt: now,
  })
  writeCuaWorkbenchConfig(dataDir, {
    ...current,
    isolatedProfiles: nextProfiles,
    profileGenerations: { ...(current.profileGenerations ?? {}), [profileKey]: generation },
  })
  return { profileKey, driverProfileName, dirPath }
}

function measureDirBytes(dir: string): number {
  if (!existsSync(dir)) return 0
  let total = 0
  try {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry)
      const st = statSync(full)
      if (st.isDirectory()) total += measureDirBytes(full)
      else if (st.isFile()) total += st.size
    }
  } catch {
    // ignore inaccessible entries
  }
  return total
}

export function listIsolatedProfiles(dataDir: string): GuiIsolatedProfileSummary[] {
  const config = readCuaWorkbenchConfig(dataDir)
  return config.isolatedProfiles.map(item => {
    const dir = isolatedProfileDirPath(dataDir, item.assistantId, item.scopeId, item.profileName)
    return {
      profileKey: item.profileKey,
      assistantId: item.assistantId,
      scopeId: item.scopeId,
      profileName: item.profileName,
      lastUsedAt: item.lastUsedAt,
      bytes: measureDirBytes(dir),
    }
  })
}

const DRIVER_OWNED_PROFILE_NAME_RE = /^yss-[a-f0-9]{24}$/

function cleanupDriverOwnedProfileDir(driverProfileName: string | undefined): void {
  if (!driverProfileName || !DRIVER_OWNED_PROFILE_NAME_RE.test(driverProfileName)) return
  if (process.platform !== 'darwin') return
  const baseDir = resolve(join(homedir(), 'Library', 'Application Support', 'CuaDriver', 'BrowserProfiles'))
  const candidate = resolve(join(baseDir, driverProfileName))
  if (!candidate.startsWith(`${baseDir}/`) || !existsSync(candidate)) return
  try {
    rmSync(candidate, { recursive: true, force: true })
  } catch {
    // Best-effort cleanup; generation bump guarantees logical isolation regardless.
  }
}

export function resolveIsolatedProfilePartition(
  dataDir: string,
  assistantId: string,
  scopeId: string,
  profileName: string,
): { profileKey: string; driverProfileName: string; generation: number } {
  const profileKey = buildIsolatedProfileKey(assistantId, scopeId, profileName)
  const current = readCuaWorkbenchConfig(dataDir)
  const existing = current.isolatedProfiles.find(item => item.profileKey === profileKey)
  const generation = existing?.generation ?? current.profileGenerations?.[profileKey] ?? 1
  const driverProfileName = existing?.driverProfileName ?? buildDriverProfileName(profileKey, generation)
  return { profileKey, driverProfileName, generation }
}

export function clearIsolatedProfileWithInfo(
  dataDir: string,
  profileKey: string,
): { cleared: boolean; previousDriverProfileName?: string; nextDriverProfileName: string; nextGeneration: number } {
  const current = readCuaWorkbenchConfig(dataDir)
  const target = current.isolatedProfiles.find(item => item.profileKey === profileKey)
  const prevGen = target?.generation ?? current.profileGenerations?.[profileKey] ?? 1
  const previousDriverProfileName = target?.driverProfileName ?? buildDriverProfileName(profileKey, prevGen)
  if (target) {
    const dir = isolatedProfileDirPath(dataDir, target.assistantId, target.scopeId, target.profileName)
    const root = resolve(guiProfilesRootDir(dataDir))
    const resolved = resolve(dir)
    if (resolved.startsWith(`${root}/`) && existsSync(resolved)) {
      rmSync(resolved, { recursive: true, force: true })
    }
    cleanupDriverOwnedProfileDir(target.driverProfileName)
  }
  // Always bump generation even if never ran a Bot round yet (supports G0/G1 pre-login & offline Web clear, FR-03.3 / AC-10)
  const nextGeneration = prevGen + 1
  const nextDriverProfileName = buildDriverProfileName(profileKey, nextGeneration)
  writeCuaWorkbenchConfig(dataDir, {
    ...current,
    isolatedProfiles: current.isolatedProfiles.filter(item => item.profileKey !== profileKey),
    profileGenerations: { ...(current.profileGenerations ?? {}), [profileKey]: nextGeneration },
  })
  return { cleared: true, previousDriverProfileName, nextDriverProfileName, nextGeneration }
}

export function clearIsolatedProfile(dataDir: string, profileKey: string): boolean {
  return clearIsolatedProfileWithInfo(dataDir, profileKey).cleared
}

export function listAssistantDriverProfileNames(dataDir: string, assistantId: string): string[] {
  const current = readCuaWorkbenchConfig(dataDir)
  const out = new Set<string>()
  for (const item of current.isolatedProfiles) {
    if (item.assistantId === assistantId && item.driverProfileName) out.add(item.driverProfileName)
  }
  const prefix = `${sanitizeSegment(assistantId)}__`
  for (const [pk, gen] of Object.entries(current.profileGenerations ?? {})) {
    if (pk.startsWith(prefix)) out.add(buildDriverProfileName(pk, gen))
  }
  return [...out]
}

export function clearIsolatedProfilesForAssistant(dataDir: string, assistantId: string): number {
  const current = readCuaWorkbenchConfig(dataDir)
  const matching = current.isolatedProfiles.filter(item => item.assistantId === assistantId)
  const assistantDir = resolve(join(guiProfilesRootDir(dataDir), sanitizeSegment(assistantId)))
  const root = resolve(guiProfilesRootDir(dataDir))
  if (assistantDir.startsWith(`${root}/`) && existsSync(assistantDir)) {
    rmSync(assistantDir, { recursive: true, force: true })
  }
  for (const item of matching) {
    cleanupDriverOwnedProfileDir(item.driverProfileName)
  }
  if (matching.length > 0) {
    const nextGens = { ...(current.profileGenerations ?? {}) }
    for (const item of matching) {
      nextGens[item.profileKey] = (item.generation ?? nextGens[item.profileKey] ?? 1) + 1
    }
    writeCuaWorkbenchConfig(dataDir, {
      ...current,
      isolatedProfiles: current.isolatedProfiles.filter(item => item.assistantId !== assistantId),
      profileGenerations: nextGens,
    })
  }
  return matching.length
}

export function readEmbeddedHostDescriptorFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): EmbeddedCuaHostDescriptor {
  const isDesktopHost =
    env.YSS_WORKBENCH_DESKTOP === '1' ||
    env.YSS_DESKTOP_HOST === '1' ||
    Boolean(env.YSS_CUA_EMBEDDED_SOCKET) ||
    Boolean(env.YSS_CUA_EMBEDDED_AVAILABLE === '1')
  const socketPath = env.YSS_CUA_EMBEDDED_SOCKET?.trim() || undefined
  const binaryPath = env.YSS_CUA_EMBEDDED_BINARY?.trim() || undefined
  const generationRaw = Number(env.YSS_CUA_EMBEDDED_GENERATION ?? '0')
  const generation = Number.isFinite(generationRaw) && generationRaw > 0 ? Math.floor(generationRaw) : 0
  const hostPidRaw = Number(env.YSS_CUA_EMBEDDED_HOST_PID ?? env.YSS_DESKTOP_PID ?? '')
  const hostPid = Number.isFinite(hostPidRaw) && hostPidRaw > 0 ? Math.floor(hostPidRaw) : undefined
  const expectedBundleId = env.YSS_CUA_EMBEDDED_APP_BUNDLE_ID?.trim() || undefined
  const isAdhocSigned = env.YSS_CUA_EMBEDDED_SIGNED !== 'developer_id'
  const available = Boolean(isDesktopHost && (socketPath || binaryPath || env.YSS_CUA_EMBEDDED_AVAILABLE === '1'))
  return {
    available,
    isDesktopHost,
    socketPath,
    binaryPath,
    generation,
    expectedBundleId,
    isAdhocSigned,
    hostPid,
  }
}

const embeddedRuntimeDescriptorSchema = z.object({
  available: z.boolean().optional(),
  running: z.boolean().optional(),
  binaryPath: z.string().min(1).optional(),
  socketPath: z.string().min(1).optional(),
  generation: z.number().int().min(0).optional(),
  expectedBundleId: z.string().min(1).optional(),
  isAdhocSigned: z.boolean().optional(),
  hostPid: z.number().int().positive().optional(),
})

/**
 * Merges the live Electron main-process descriptor (`dataDir/tmp/cua-embedded-host.json`)
 * over static startup env variables so live mode switches and embedded daemon hot restarts
 * immediately propagate the new socket path and generation to `workbench-node`.
 */
export function readEmbeddedHostRuntimeDescriptor(
  dataDir: string,
  env: NodeJS.ProcessEnv = process.env,
): EmbeddedCuaHostDescriptor {
  const base = readEmbeddedHostDescriptorFromEnv(env)
  if (!base.isDesktopHost || env.YSS_CUA_EMBEDDED_DISABLED === '1') return base
  const descPath = join(dataDir, 'tmp', 'cua-embedded-host.json')
  if (!existsSync(descPath)) return base
  try {
    const raw = readLocal(descPath, 16 * 1024, { privateFile: true }).toString('utf8')
    const parsed = embeddedRuntimeDescriptorSchema.safeParse(JSON.parse(raw))
    if (!parsed.success) return base
    const d = parsed.data
    if (base.hostPid && d.hostPid && d.hostPid !== base.hostPid) return base
    return {
      ...base,
      available: d.available ?? base.available,
      binaryPath: d.binaryPath ?? base.binaryPath,
      socketPath: d.socketPath ?? base.socketPath,
      generation: typeof d.generation === 'number' && d.generation > 0 ? d.generation : base.generation,
      expectedBundleId: d.expectedBundleId ?? base.expectedBundleId,
      isAdhocSigned: d.isAdhocSigned ?? base.isAdhocSigned,
      hostPid: d.hostPid ?? base.hostPid,
    }
  } catch {
    return base
  }
}
