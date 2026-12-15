import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, relative, sep } from 'node:path'
import { botProfileIds, deliveryRoleSkill, deliveryRoleSkills, type RoleSkillStatus } from '../../../../protocol/contracts/bot-profiles.js'
import type { CliBundleCatalogSnapshot } from '../../domain/bundle-profiles-port.js'
import { MAX_SKILL_FILE_BYTES, projectSkillReferences, readSkillVersion } from '../../infrastructure/bot-skill-source.js'
import { isSuppressedExternalCuaSkill } from '../../../execution-sandbox/index.js'
import { inside, missing } from '../../../../kernel/paths.js'
import type { ModelRow } from '../../../../store.js'
import { getRoot, type Workbench } from '../../../spec-governance/index.js'
import { BotDirectoryRepository } from '../../infrastructure/bot-cognition-repositories.js'
import {
  asArray,
  BOT_CATALOG_KIND,
  computeBotFolderScope,
  type BotFolderScope,
  type StoredOptions,
} from './admin-types-and-options.js'

export { MAX_SKILL_FILE_BYTES } from '../../infrastructure/bot-skill-source.js'

const PROFILE_DEFAULT_SKILLS: Record<string, readonly string[]> = {
  custom: [],
  test: [deliveryRoleSkills.test],
  deploy: [deliveryRoleSkills.deploy],
  maintain: [deliveryRoleSkills.maintain],
  review: ['code-review', 'open-code-review-delegate', 'open-code-review', 'yss-home-repo', 'yss-research'],
  spec: [
    'yss-build-spec',
    'yss-design-ui',
    'yss-research',
    'yss-analyze-business',
    'grilling',
    'yss-prototype-logic',
    'prototype-review',
    'yss-a2ui-prototype',
    'to-spec',
    'yss-spec-progress',
    'yss-spec-autopilot',
    'yss-home-repo',
    'domain-modeling',
    'yss-write-docs',
  ],
  frontend: [
    'implement',
    'yss-frontend-application',
    'yss-frontend-loading',
    'shadcn-vue',
    'vue-best-practices',
    'formkit',
  ],
  backend: [
    'implement',
    'yss-technical-design',
    'yss-domain',
    'yss-application',
    'yss-repository',
    'yss-web-controller',
    'yss-backend-testing',
  ],
}

export interface DiscoveredBotSkill {
  id: string
  name: string
  description: string
  source: string
  projectId: string | null
  relPath: string
  absPath?: string
  available: boolean
  reason: string | null
  fingerprint: string
  enabled: boolean
  manualOnly?: boolean
  referenceDigests?: Record<string, string>
  selectable?: boolean
  suppressedByWorkbench?: boolean
  content: string
}

function fingerprintMatches(stored: string, current: string): boolean {
  if (stored === current) return true
  // Backward compatibility for legacy 16-hex prefix fingerprints stored before full SHA-256 alignment.
  return stored.length === 16 && current.startsWith(stored)
}

function isProfileDefaultSkill(profile: string | undefined, name: string): boolean {
  const defaults = PROFILE_DEFAULT_SKILLS[profile ?? 'custom'] ?? []
  return defaults.includes(name)
}

function parseSkillFrontmatter(text: string): {
  name?: string
  description?: string
  disableModelInvocation: boolean
} {
  const normalized = text.replace(/\r\n/g, '\n').replace(/^\uFEFF/, '')
  const match = normalized.match(/^---\n([\s\S]*?)\n---(?:\n|$)/)
  if (!match) {
    const descMatch = normalized.match(/^description:\s*(.+)$/m)
    return {
      description: descMatch?.[1]?.trim().replace(/^['"]|['"]$/g, ''),
      disableModelInvocation: false,
    }
  }
  const header = match[1]
  const nameMatch = header.match(/^name:\s*(.+)$/m)
  const descMatch = header.match(/^description:\s*(.+)$/m)
  const disableMatch = header.match(/^disable-model-invocation:\s*(true)\s*$/m)
  return {
    name: nameMatch?.[1]?.trim().replace(/^['"]|['"]$/g, ''),
    description: descMatch?.[1]?.trim().replace(/^['"]|['"]$/g, ''),
    disableModelInvocation: Boolean(disableMatch),
  }
}

function discoverSkillFiles(
  dir: string,
  sourceLabel: string,
  namespacePrefix: string,
  projectId: string | null,
  includeManual = false,
  allowed?: (relPath: string) => boolean,
): Array<{
  id: string
  rawDirName: string
  name: string
  description: string
  source: string
  projectId: string | null
  relPath: string
  absPath: string
  available: boolean
  reason: string | null
  fingerprint: string
  content: string
  manualOnly?: boolean
  referenceDigests?: Record<string, string>
}> {
  const skillsDir = join(dir, '.agents', 'skills')
  const items: Array<{
    id: string
    rawDirName: string
    name: string
    description: string
    source: string
    projectId: string | null
    relPath: string
    absPath: string
    available: boolean
    reason: string | null
    fingerprint: string
    content: string
    manualOnly?: boolean
    referenceDigests?: Record<string, string>
  }> = []
  let realBaseRoot: string
  let realSkillsDir: string
  try {
    realBaseRoot = realpathSync(dir)
    if (!existsSync(skillsDir)) return items
    realSkillsDir = realpathSync(skillsDir)
    // Fail-Closed: reject `.agents/skills` symlink escaping outside project/home root (GAP-09 / FR-20).
    if (!inside(realBaseRoot, realSkillsDir)) return items
  } catch (error) {
    if (!missing(error)) throw error
    return items
  }
  try {
    for (const entry of readdirSync(realSkillsDir, { withFileTypes: true })) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue
      const entryDir = join(realSkillsDir, entry.name)
      const skillMd = join(entryDir, 'SKILL.md')
      if (!existsSync(skillMd)) continue
      try {
        // Canonical realpath containment: reject any symlinked skill folder or SKILL.md escaping outside base root!
        const realEntryDir = realpathSync(entryDir)
        const realSkillMd = realpathSync(skillMd)
        if (!inside(realBaseRoot, realEntryDir) || !inside(realBaseRoot, realSkillMd)) continue
        const relPath = `.agents/skills/${entry.name}/SKILL.md`
        if (allowed && (!allowed(relPath) || !allowed(relative(realBaseRoot, realSkillMd).split(sep).join('/')))) continue
        const st = statSync(realSkillMd)
        if (!st.isFile() || st.size > MAX_SKILL_FILE_BYTES) continue
        const text = readFileSync(realSkillMd, 'utf8')
        const meta = parseSkillFrontmatter(text)
        if (meta.disableModelInvocation && !includeManual) continue
        const skillName = meta.name || entry.name
        const version = readSkillVersion(skillName, text, realBaseRoot, relPath, allowed)
        items.push({
          id: `${namespacePrefix}/${entry.name}`,
          rawDirName: entry.name,
          name: skillName,
          description: (meta.description ?? '').slice(0, 240),
          source: sourceLabel,
          projectId,
          relPath,
          absPath: realSkillMd,
          available: !version.reason,
          reason: version.reason ?? null,
          fingerprint: version.fingerprint,
          ...(projectId ? { referenceDigests: projectSkillReferences(text, realBaseRoot, relPath, allowed) } : {}),
          content: text,
          ...(meta.disableModelInvocation ? { manualOnly: true } : {}),
        })
      } catch {
        // Ignore unreadable or escaping skill manifest.
      }
    }
  } catch (error) {
    if (!missing(error)) throw error
  }
  return items
}

export function discoverBotSkills(dir: string, sourceLabel: string, namespacePrefix = 'project') {
  return discoverSkillFiles(dir, sourceLabel, namespacePrefix, null).map(({ content: _content, absPath: _abs, referenceDigests: _digests, ...rest }) => rest)
}

/**
 * FR-01.6 (GAP-09) & FR-02.2 & FR-20:
 * Strictly scopes project skill discovery to the currently bound ACTIVE project only
 * (never scans unrelated or archived projects), namespaces IDs by project to prevent
 * same-name overwrites, enforces canonical realpath containment against symlink escapes,
 * and removes the old 48 KiB truncation loop (skills are now pointer-indexed & read on demand).
 */
export function discoverAssistantSkillsWithContent(
  workbench: Workbench,
  options: StoredOptions,
  currentProjectId?: string | null,
  currentCheckoutRoot?: string | null,
  profile?: string,
  folderScope?: BotFolderScope | null,
  includeManual = false,
  projectPathAllowed?: (relPath: string) => boolean,
  bundleCatalog?: CliBundleCatalogSnapshot | null,
): DiscoveredBotSkill[] {
  const seenIds = new Set<string>()
  const collected: Array<ReturnType<typeof discoverSkillFiles>[number]> = []

  const collectFromRoot = (
    rootPath: string,
    sourceLabel: string,
    namespacePrefix: string,
    projectId: string | null,
    allowedRelCheck?: (relPath: string) => boolean,
  ) => {
    if (!rootPath) return
    for (const skill of discoverSkillFiles(rootPath, sourceLabel, namespacePrefix, projectId, includeManual, allowedRelCheck)) {
      if (seenIds.has(skill.id)) continue
      seenIds.add(skill.id)
      collected.push(skill)
    }
  }

  const currentScopeAllows = (relPath: string) => {
    if (projectPathAllowed && !projectPathAllowed(relPath)) return false
    if (!folderScope || folderScope.mode === 'default') return true
    if (folderScope.mode === 'blocked') return false
    const dirs = Object.keys(folderScope.directories)
    return dirs.some(prefix => relPath === prefix || relPath.startsWith(`${prefix}/`))
  }

  // Strictly scan ONLY the currently bound active project (never unrelated or archived projects).
  if (currentProjectId && options.folders[currentProjectId]?.mode !== 'blocked' && folderScope?.mode !== 'blocked') {
    try {
      const project = workbench.project(currentProjectId)
      if (project.active === true) {
        const name = typeof project.name === 'string' && project.name.trim() ? project.name.trim() : currentProjectId
        collectFromRoot(
          currentCheckoutRoot || getRoot(project),
          `工程 · ${name}`,
          `project:${currentProjectId}`,
          currentProjectId,
          currentScopeAllows,
        )
      }
    } catch {
      // A checkout alone cannot establish that the bound project is active.
    }
  } else if (!currentProjectId && currentCheckoutRoot && folderScope?.mode !== 'blocked') {
    collectFromRoot(currentCheckoutRoot, 'project', 'project:local', null, currentScopeAllows)
  }

  if (options.includeGlobalSkills) {
    for (const skill of discoverSkillFiles(homedir(), 'user', 'user', null, includeManual)) {
      if (seenIds.has(skill.id)) continue
      seenIds.add(skill.id)
      collected.push(skill)
    }
  }

  const hasExplicitBundleChoice = Object.keys(options.skills).some(id => id.startsWith('bundle:'))
  if ((options.includeBundleSkills || hasExplicitBundleChoice) && bundleCatalog) {
    const projectSkillNames = new Set(
      collected.filter(skill => skill.projectId !== null || skill.source === 'project').map(skill => skill.name),
    )
    const targetProfiles: string[] = profile && profile !== 'custom' && bundleCatalog.profileCatalog[profile]
      ? [profile]
      : botProfileIds.filter(id => id !== 'custom' && Boolean(bundleCatalog.profileCatalog[id]))
    const seenBundleNamesForCustom = new Set<string>()
    for (const pKey of targetProfiles) {
      const entry = bundleCatalog.profileCatalog[pKey]
      if (!entry) continue
      for (const [dirName, fingerprint] of Object.entries(entry.skills)) {
        const meta = bundleCatalog.skillCatalog[fingerprint]
        if (!meta) continue
        if (meta.manualOnly && !includeManual) continue
        const skillId = `bundle:${pKey}/${dirName}`
        if (seenIds.has(skillId)) continue
        const explicitlyConfigured = Boolean(options.skills[skillId])
        if (!options.includeBundleSkills && !explicitlyConfigured) continue
        // Project local skills take precedence over unchosen bundle fallbacks.
        if (projectSkillNames.has(meta.name) && !explicitlyConfigured) continue
        if (profile === 'custom' && seenBundleNamesForCustom.has(meta.name) && !explicitlyConfigured) continue
        seenBundleNamesForCustom.add(meta.name)
        seenIds.add(skillId)
        collected.push({
          id: skillId,
          rawDirName: dirName,
          name: meta.name,
          description: meta.description,
          source: `CLI Bundle (${pKey})`,
          projectId: null,
          relPath: '',
          absPath: '',
          available: true,
          reason: null,
          fingerprint,
          content: '',
          ...(meta.manualOnly ? { manualOnly: true } : {}),
        })
      }
    }
  }

  // Keep a persisted source choice even when that source disappears or its content changes.
  const hasExplicitChoiceForName = (skillName: string): boolean =>
    Object.entries(options.skills).some(([id, choice]) =>
      choice.name === skillName || id === skillName || id.endsWith('/' + skillName))
    || collected.some(skill => skill.name === skillName && Boolean(options.skills[skill.id]))

  const requiredSkill = deliveryRoleSkill(profile)
  const hasSourceChoice = requiredSkill ? hasExplicitChoiceForName(requiredSkill) : false
  const defaultSource = requiredSkill && !hasSourceChoice
    ? collected.find(skill => skill.name === requiredSkill && skill.rawDirName === requiredSkill
      && skill.available && !skill.manualOnly)?.id
    : undefined

  // For multi-skill role profiles (e.g. `review`), resolve a single default source per default skill name
  // while respecting explicit user overrides and avoiding duplicate/untrusted auto-enabling.
  const defaultRoleSkillSources = new Map<string, string>()
  if (requiredSkill && profile && profile !== 'custom') {
    for (const skill of collected) {
      if (skill.name === requiredSkill) continue
      if (!isProfileDefaultSkill(profile, skill.name)) continue
      if (defaultRoleSkillSources.has(skill.name) || hasExplicitChoiceForName(skill.name)) continue
      if (skill.rawDirName === skill.name && skill.available && !skill.manualOnly) {
        defaultRoleSkillSources.set(skill.name, skill.id)
      }
    }
  }

  const result: DiscoveredBotSkill[] = collected.map((skill) => {
    // FR-02.3 / AC-15: Non-destructively suppress canonical external `cua-driver` skill
    if (isSuppressedExternalCuaSkill(skill.name) || isSuppressedExternalCuaSkill(skill.rawDirName)) {
      return {
        id: skill.id,
        name: skill.name,
        description: skill.description,
        source: skill.source,
        projectId: skill.projectId,
        relPath: skill.relPath,
        absPath: skill.absPath,
        fingerprint: skill.fingerprint,
        enabled: false,
        ...(includeManual ? { manualOnly: false, selectable: false } : {}),
        available: false,
        suppressedByWorkbench: true,
        reason: '已由工作台内置受控桌面控制纪律接管，无需手动启用',
        content: '',
      }
    }
    const legacyChoice = options.skills[skill.rawDirName]
    // A legacy name-only opt-in cannot identify which delivery method the user selected.
    const chosen = options.skills[skill.id] ?? (skill.name === requiredSkill && legacyChoice?.enabled ? undefined : legacyChoice)
    const drifted = chosen?.enabled && !skill.manualOnly && !fingerprintMatches(chosen.fingerprint, skill.fingerprint)
    const reason = skill.reason ?? (drifted ? '技能内容已更新，请重新核对这一版本' : null)
    const defaultEnabled = requiredSkill
      ? (skill.name === requiredSkill
        ? skill.id === defaultSource
        : defaultRoleSkillSources.get(skill.name) === skill.id)
      : (skill.source !== 'user' && (!profile || profile === 'custom')) || isProfileDefaultSkill(profile, skill.name)
    const enabled = !skill.manualOnly && (chosen ? chosen.enabled : defaultEnabled)
    return {
      id: skill.id,
      name: skill.name,
      description: skill.description,
      source: skill.source,
      projectId: skill.projectId,
      relPath: skill.relPath,
      absPath: skill.absPath,
      fingerprint: skill.fingerprint,
      enabled,
      ...(includeManual ? {
        manualOnly: skill.manualOnly === true,
        selectable: reason === null && (skill.manualOnly ? chosen?.enabled !== false : enabled),
      } : {}),
      available: reason === null,
      reason,
      content: skill.content,
      referenceDigests: skill.referenceDigests,
    }
  })

  // Preserve explicitly configured skills whose source belongs to current scope/global but is missing/unlinked (FR-20).
  const coveredRawNames = new Set(collected.map(s => s.rawDirName))
  for (const [id, choice] of Object.entries(options.skills)) {
    if (result.some(skill => skill.id === id)) continue
    if (!id.includes('/') && coveredRawNames.has(id)) continue
    // Do not expose another project's namespaced skill inside an unrelated project view.
    if (id.startsWith('project:') && currentProjectId && !id.startsWith(`project:${currentProjectId}/`)) {
      continue
    }
    const segments = id.split('/')
    const derivedName = segments.length >= 2 ? (segments[segments.length - 1] || id) : id
    const derivedSource = segments.length >= 2 ? segments[0] : '原来源'
    const suppressed = isSuppressedExternalCuaSkill(choice.name ?? derivedName)
    result.push({
      id,
      name: choice.name ?? derivedName,
      description: '',
      source: derivedSource,
      projectId: id.startsWith('project:') ? (id.slice('project:'.length).split('/')[0] ?? null) : null,
      relPath: '',
      fingerprint: choice.fingerprint,
      enabled: suppressed ? false : choice.enabled,
      ...(includeManual ? { selectable: false } : {}),
      available: false,
      ...(suppressed ? { suppressedByWorkbench: true } : {}),
      reason: suppressed ? '已由工作台内置受控桌面控制纪律接管，无需手动启用' : '原来源当前未发现或未关联该工程',
      content: '',
    })
  }

  result.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
  return result
}

export function discoverDeliverySkills(
  workbench: Workbench, assistantId: string, projectId: string, root: string,
  options: StoredOptions, projectPathAllowed?: (relPath: string) => boolean,
  directoryRepo?: BotDirectoryRepository,
  bundleCatalog?: CliBundleCatalogSnapshot | null,
) {
  const repo = directoryRepo ?? new BotDirectoryRepository(workbench.store)
  const catalog = repo.find(BOT_CATALOG_KIND, 'main')
  const assistant = asArray(catalog?.assistants).find(row => row.id === assistantId && row.archived !== true)
  if (!assistant) return []
  const profile = (assistant.settings as ModelRow | undefined)?.profile
  const scope = computeBotFolderScope(options, projectId, root)
  return discoverAssistantSkillsWithContent(workbench, options, projectId, root,
    typeof profile === 'string' ? profile : 'custom', scope, false, projectPathAllowed, bundleCatalog,
  ).filter(skill => skill.available && skill.enabled)
}

export function roleSkillStatus(
  profile: string, skills: Pick<DiscoveredBotSkill, 'id' | 'name' | 'enabled' | 'available' | 'reason'>[],
  choices: StoredOptions['skills'],
): RoleSkillStatus | null {
  const name = deliveryRoleSkill(profile)
  if (!name) return null
  const matches = skills.filter(skill => skill.name === name)
  if (matches.some(skill => skill.enabled && skill.available)) return { name, state: 'ready' }
  if (matches.some(skill => skill.reason?.startsWith('技能内容已更新'))) return { name, state: 'review' }
  if (matches.some(skill => skill.available && (choices[skill.id] ?? choices[name])?.enabled === false)) {
    return { name, state: 'disabled' }
  }
  if (choices[name]?.enabled && matches.some(skill => skill.available)) return { name, state: 'review' }
  return { name, state: 'missing' }
}

export function discoverAssistantSkills(
  workbench: Workbench,
  options: StoredOptions,
  currentProjectId?: string | null,
  currentCheckoutRoot?: string | null,
  profile?: string,
  folderScope?: BotFolderScope | null,
  includeManual = false,
  bundleCatalog?: CliBundleCatalogSnapshot | null,
) {
  return discoverAssistantSkillsWithContent(
    workbench,
    options,
    currentProjectId,
    currentCheckoutRoot,
    profile,
    folderScope,
    includeManual,
    undefined,
    bundleCatalog,
  ).map(({ content: _content, absPath: _abs, referenceDigests: _digests, ...rest }) => rest)
}
