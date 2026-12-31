import { existsSync, readdirSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { scanStructuredSecrets } from '../../domain/bot-memory-security.js'
import { projectFile, readLocal } from '../../../../kernel/app-paths.js'
import { WorkbenchError, sha256 } from '../../../../protocol.js'
import {
  bindSkill,
  emptyComposition,
  initialSource,
  legacyChoices,
  migrateSkills,
  scopedBindings,
  type SkillComposition,
} from '../../domain/skill-composition.js'
import { join, relative, sep } from 'node:path'
import {
  botProfileIds,
  deliveryRoleSkill,
  deliveryRoleSkills,
  type RoleSkillStatus,
} from '../../../../protocol/contracts/bot-profiles.js'
import { cliDefaultSkills, parseBundleSkillId, type CliBundleProfilePort, type CliBundleCatalogSnapshot } from '../../domain/bundle-profiles-port.js'
import {
  MAX_SKILL_FILE_BYTES,
  assetDigests,
  borrowedReferences,
  combinedFingerprint,
  matchesBundleVersion,
  projectSkillReferences,
  projectSupportFiles,
  readSkillVersion,
} from '../../infrastructure/bot-skill-source.js'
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

// Historical composition baseline only. Never use for a newly created assistant.
export const PROFILE_DEFAULT_SKILLS: Record<string, readonly string[]> = {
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
  frontend: ['implement', 'yss-frontend-application', 'yss-frontend-loading', 'shadcn-vue', 'vue-best-practices', 'formkit'],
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
  supportFiles?: Record<string, string | null>
  sourceFingerprint?: string
  assetDigests?: Record<string, string>
  limitation?: string
  assigned?: boolean
  status?: 'ready' | 'missing' | 'unassigned' | 'conflict' | 'changed' | 'migration' | 'restricted'
  bindingIds?: string[]
  referenceContents?: Record<string, string>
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
  if (!stored) return false
  if (stored === current) return true
  // Backward compatibility for legacy 16-hex prefix fingerprints stored before full SHA-256 alignment.
  return stored.length === 16 && current.startsWith(stored)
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
  importDir?: string,
  selectedIds?: ReadonlySet<string>,
): DiscoveredBotSkill[] {
  const skillsDir = join(dir, '.agents', 'skills')
  const items: DiscoveredBotSkill[] = []
  const unavailable = (dirName: string) => {
    if (importDir || !projectId) return
    items.push({
      id: namespacePrefix + '/' + dirName,
      name: dirName,
      description: '',
      source: sourceLabel,
      projectId,
      relPath: '',
      fingerprint: '',
      content: '',
      enabled: false,
      available: false,
      reason: '工程来源无法核验，请检查文件、引用和目录范围',
    })
  }
  let realBaseRoot: string
  let realSkillsDir: string
  try {
    realBaseRoot = realpathSync(dir)
    if (!importDir && realBaseRoot === homedir()) return items
    if (!existsSync(skillsDir)) return items
    realSkillsDir = realpathSync(skillsDir)
    // Fail-Closed: reject `.agents/skills` symlink escaping outside project/home root (GAP-09 / FR-20).
    if (!inside(realBaseRoot, realSkillsDir)) return items
  } catch (error) {
    if (!missing(error)) throw error
    return items
  }
  try {
    const referenceOnly = borrowedReferences(realBaseRoot, allowed)
    for (const entry of importDir
      ? [{ name: importDir, isDirectory: () => true, isSymbolicLink: () => false }]
      : readdirSync(realSkillsDir, { withFileTypes: true })) {
      if (selectedIds && !selectedIds.has(namespacePrefix + '/' + entry.name)) continue
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue
      const entryDir = join(realSkillsDir, entry.name)
      const skillMd = join(entryDir, 'SKILL.md')
      if (!existsSync(skillMd)) {
        if (projectId && !importDir && !entry.isSymbolicLink() && referenceOnly(entry.name)) continue
        unavailable(entry.name)
        continue
      }
      try {
        // Canonical realpath containment: reject any symlinked skill folder or SKILL.md escaping outside base root!
        const realEntryDir = realpathSync(entryDir)
        const realSkillMd = realpathSync(skillMd)
        if (
          !inside(realBaseRoot, realEntryDir) ||
          !inside(realEntryDir, realSkillMd) ||
          realEntryDir !== entryDir ||
          realSkillMd !== skillMd
        ) {
          unavailable(entry.name)
          continue
        }
        const relPath = `.agents/skills/${entry.name}/SKILL.md`
        if (allowed && (!allowed(relPath) || !allowed(relative(realBaseRoot, realSkillMd).split(sep).join('/')))) continue
        if (importDir && realSkillMd !== join(realBaseRoot, relPath)) continue
        const text = readLocal(projectFile(realBaseRoot, relPath), MAX_SKILL_FILE_BYTES).toString('utf8')
        if (!text.trim()) {
          unavailable(entry.name)
          continue
        }
        const meta = parseSkillFrontmatter(text)
        if (meta.disableModelInvocation && !includeManual) continue
        const skillName = meta.name || entry.name
        const version = readSkillVersion(skillName, text, realBaseRoot, relPath, allowed)
        const references = projectSkillReferences(text, realBaseRoot, relPath, allowed)
        const assets = assetDigests(realBaseRoot, relPath, allowed)
        const absent = [...text.matchAll(/\]\((?:\.\/)?(references\/[^)#]+\.md)(?:#[^)]*)?\)/g)]
          .map((m) => m[1]!)
          .filter((k) => !Object.hasOwn(references, k))
        const reason = version.reason ?? (absent.length ? '引用不可用：' + absent.join('、') : null)
        items.push({
          id: `${namespacePrefix}/${entry.name}`,
          enabled: false,
          name: skillName,
          description: (meta.description ?? '').slice(0, 240),
          source: sourceLabel,
          projectId,
          relPath,
          absPath: realSkillMd,
          available: !reason,
          reason,
          sourceFingerprint: version.fingerprint,
          fingerprint: combinedFingerprint(version.fingerprint, references, assets),
          referenceDigests: references,
          assetDigests: assets,
          supportFiles: projectId && !importDir ? projectSupportFiles(text, realBaseRoot, relPath, allowed) : undefined,
          content: text,
          ...(meta.disableModelInvocation ? { manualOnly: true } : {}),
        })
      } catch {
        unavailable(entry.name)
      }
    }
  } catch (error) {
    if (!missing(error)) throw error
  }
  return items
}

export function discoverBotSkills(dir: string, sourceLabel: string, namespacePrefix = 'project') {
  return discoverSkillFiles(dir, sourceLabel, namespacePrefix, null).map(skillMetadata)
}

/**
 * FR-01.6 (GAP-09) & FR-02.2 & FR-20:
 * Strictly scopes project skill discovery to the currently bound ACTIVE project only
 * (never scans unrelated or archived projects), namespaces IDs by project to prevent
 * same-name overwrites, enforces canonical realpath containment against symlink escapes,
 * and removes the old 48 KiB truncation loop (skills are now pointer-indexed & read on demand).
 */
export function skillCatalog(
  workbench: Workbench,
  options: StoredOptions,
  currentProjectId?: string | null,
  currentCheckoutRoot?: string | null,
  profile?: string,
  folderScope?: BotFolderScope | null,
  projectPathAllowed?: (relPath: string) => boolean,
  catalog?: CliBundleCatalogSnapshot | null,
  selectedIds?: ReadonlySet<string>,
): DiscoveredBotSkill[] {
  const rows: DiscoveredBotSkill[] = []
  const allowed = (path: string) =>
    (!projectPathAllowed || projectPathAllowed(path)) &&
    (!folderScope ||
      folderScope.mode === 'default' ||
      (folderScope.mode === 'selected' &&
        Object.keys(folderScope.directories).some((dir) => path === dir || path.startsWith(dir + '/'))))
  if (
    currentProjectId &&
    (!selectedIds || [...selectedIds].some((id) => id.startsWith('project:' + currentProjectId + '/'))) &&
    options.folders[currentProjectId]?.mode !== 'blocked' &&
    folderScope?.mode !== 'blocked'
  ) {
    try {
      const p = workbench.project(currentProjectId)
      if (p.active === true && !folderScope && options.folders[currentProjectId])
        folderScope = computeBotFolderScope(options, currentProjectId, currentCheckoutRoot || getRoot(p))
      if (p.active === true && folderScope?.mode !== 'blocked')
        rows.push(
          ...discoverSkillFiles(
            currentCheckoutRoot || getRoot(p),
            '工程 · ' + String(p.name ?? currentProjectId),
            'project:' + currentProjectId,
            currentProjectId,
            true,
            allowed,
            undefined,
            selectedIds,
          ),
        )
    } catch {
      /* Keep unavailable bindings in the result, never substitute a different checkout. */
    }
  }
  if (catalog) {
    const profiles = profile && profile !== 'custom' ? [profile] : botProfileIds.filter((id) => id !== 'custom')
    for (const key of profiles) {
      const entry = catalog.profileCatalog[key]
      if (!entry) continue
      for (const [dir, fp] of Object.entries(entry.skills)) {
        if (selectedIds && !selectedIds.has('bundle:' + key + '/' + dir)) continue
        const meta = catalog.skillCatalog[fp]
        if (!meta) continue
        const resources = entry.resources?.[dir]
        const reason = resources?.missing.length ? '引用不可用：' + resources.missing.join('、') : null
        rows.push({
          id: 'bundle:' + key + '/' + dir,
          name: meta.name,
          source: 'CLI Bundle (' + key + ')',
          projectId: null,
          relPath: '',
          description: meta.description,
          content: '',
          manualOnly: meta.manualOnly,
          sourceFingerprint: fp,
          fingerprint: combinedFingerprint(fp, resources?.references, resources?.assets),
          referenceDigests: resources?.references,
          assetDigests: resources?.assets,
          supportFiles: resources?.support,
          limitation: resources ? undefined : '旧版 CLI 仅支持专项示例，其他引用需升级 CLI',
          reason,
          available: !reason,
          enabled: false,
        })
      }
    }
  }
  return rows.filter((row) => !suppressed(row.id, row.name))
}

function suppressed(id: string, name: string) {
  return isSuppressedExternalCuaSkill(name) || isSuppressedExternalCuaSkill(id.split('/').at(-1) ?? '')
}

export function initialComposition(
  profile: string,
  scope: string | null,
  rows: DiscoveredBotSkill[],
  names: readonly string[],
) {
  const group = emptyComposition()
  for (const name of names) bindSkill(group, name, scope, initialSource(name, scope, profile, rows), true, 'template')
  return group
}

export function creationSkillPreview(group: SkillComposition) {
  const items = group.items.map(({ name, bindings }) => {
    const pin = bindings[0]
    return { name, id: pin?.id, fingerprint: pin?.fingerprint, manualOnly: pin?.manualOnly }
  })
  return { items, digest: sha256(JSON.stringify(items)) }
}

export function verifyCreationPreview(group: SkillComposition, expected: unknown) {
  if (expected !== undefined && expected !== creationSkillPreview(group).digest)
    throw new WorkbenchError('CONCURRENT_CHANGE', '技能预选来源或版本已变化，请刷新并重新核对。', 409)
}

export function initializeProfile(
  workbench: Workbench,
  options: StoredOptions,
  profile: string,
  bundle?: CliBundleCatalogSnapshot | null,
  expectedPreview?: unknown,
) {
  options.skillComposition ??= initialComposition(
    profile,
    null,
    skillCatalog(workbench, options, null, null, profile, null, undefined, bundle),
    cliDefaultSkills(profile, bundle),
  )
  verifyCreationPreview(options.skillComposition, expectedPreview)
  options.skills = legacyChoices(options.skillComposition)
}

export function compositionFor(options: StoredOptions, profile: string): SkillComposition {
  return (
    options.skillComposition ??
    migrateSkills(
      options.skills,
      Object.keys(options.skills).length ? [] : (PROFILE_DEFAULT_SKILLS[profile] ?? []),
      options.projectBinding.projectId,
    )
  )
}

export function skillMetadata({ content: _text, absPath: _path, referenceContents: _refs, ...row }: DiscoveredBotSkill) {
  return row
}

export function prepareSkillImport(dir: string) {
  if (!/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,127}$/.test(dir))
    throw new WorkbenchError('INVALID_INPUT', '请选择 ~/.agents/skills 下的单个技能目录。')
  const root = realpathSync(homedir())
  const row = discoverSkillFiles(root, '导入副本', 'import', null, true, undefined, dir)[0]
  if (!row || !row.available || suppressed(row.id, row.name) || !row.name || row.name.length > 512)
    throw new WorkbenchError('INVALID_INPUT', row?.reason ?? '该技能无法安全导入，请核对目录、正文和引用。')
  if (!scanStructuredSecrets('SKILL.md', row.content).clean || /\]\((?:\.\/)?(?:\.\.\/|\/|[A-Za-z]:[\\/])/.test(row.content))
    throw new WorkbenchError('UNSAFE_PATH', '技能正文包含敏感内容或越界引用。')
  const references: Record<string, string> = {}
  for (const key of Object.keys(row.referenceDigests ?? {})) {
    const bytes = readLocal(projectFile(root, '.agents/skills/' + dir + '/' + key), MAX_SKILL_FILE_BYTES)
    if (sha256(bytes) !== row.referenceDigests![key]) throw new WorkbenchError('CONCURRENT_CHANGE', '技能引用已变化。', 409)
    references[key] = bytes.toString('utf8')
    if (!scanStructuredSecrets(key, references[key]!).clean) throw new WorkbenchError('INVALID_INPUT', '引用包含敏感信息，不能导入。')
  }
  const assets: Record<string, string> = {}
  const digests = assetDigests(root, row.relPath, undefined, assets)
  if (combinedFingerprint(row.sourceFingerprint!, row.referenceDigests, digests) !== row.fingerprint)
    throw new WorkbenchError('CONCURRENT_CHANGE', '技能资产已变化。', 409)
  if (Buffer.byteLength(JSON.stringify({ references, assets })) > 8 * 1024 * 1024)
    throw new WorkbenchError('INVALID_INPUT', '副本资源合计超过 8 MiB。')
  const id = 'snapshot/' + sha256(dir + ':' + row.fingerprint)
  const { absPath: _abs, ...copy } = row
  const skill = { ...copy, id, relPath: '', referenceContents: references }
  return {
    skill,
    record: {
      kind: 'botSkillSnapshot',
      id: id.slice(9),
      payload: {
        skill,
        assets,
        original: dir,
        importedAt: new Date().toISOString(),
      },
    },
  }
}

function snapshot(workbench: Workbench, id: string) {
  const saved = new BotDirectoryRepository(workbench.store).find('botSkillSnapshot', id.slice(9))
  const row = saved?.skill as DiscoveredBotSkill | undefined
  if (
    !row ||
    row.id !== id ||
    row.absPath ||
    row.projectId ||
    suppressed(id, row.name) ||
    id !== 'snapshot/' + sha256(String(saved?.original) + ':' + row.fingerprint)
  )
    return
  const refs = Object.fromEntries(Object.entries(row.referenceContents ?? {}).map(([path, data]) => [path, sha256(data)]))
  const assets = Object.fromEntries(
    Object.entries((saved?.assets ?? {}) as Record<string, string>).map(([path, data]) => [path, sha256(Buffer.from(data, 'base64'))]),
  )
  const manifest = sha256(row.content)
  const example = refs['references/example.md']
  const version =
    example && Object.values(deliveryRoleSkills).some((n) => n === row.name) && row.content.includes('](references/example.md)')
      ? sha256([manifest, 'references/example.md', example].join('\0'))
      : manifest
  if (combinedFingerprint(version, refs, assets) !== row.fingerprint) return
  return { ...row, referenceDigests: refs, assetDigests: assets }
}

export function resolveComposition(
  workbench: Workbench,
  group: SkillComposition,
  projectId: string | null,
  rows: DiscoveredBotSkill[],
) {
  const result: DiscoveredBotSkill[] = []
  for (const item of group.items) {
    const pins = scopedBindings(item, projectId)
    const pin = pins[0]
    const history = pins
    const suppressedByWorkbench = suppressed(pin?.id ?? '', item.name)
    let match: DiscoveredBotSkill | undefined
    try {
      match = pin?.id.startsWith('snapshot/') ? snapshot(workbench, pin.id) : rows.find((row) => row.id === pin?.id)
    } catch {
      /* An invalid snapshot only makes this assignment unavailable. */
    }
    let status: DiscoveredBotSkill['status'] = 'ready'
    let reason: string | null = null
    if (suppressedByWorkbench) {
      status = 'restricted'
      reason = '已由工作台内置受控纪律接管'
    } else if (pins.length > 1) {
      status = 'conflict'
      reason = '多个历史来源已启用，请指定唯一来源'
    } else if (!pin) {
      status = 'unassigned'
      reason = item.pending ?? '当前范围未指定来源'
    } else if (pin.id.startsWith('user/')) {
      status = 'migration'
      reason = '旧全局绑定已暂停，请主动导入副本或选择其他来源'
    } else if (!pin.id.includes('/')) {
      status = 'unassigned'
      reason = '历史选择未记录来源，请核对'
    } else if (!match || match.name !== item.name || (!match.fingerprint && !match.available)) {
      status = 'missing'
      reason = '原来源缺失或不在当前允许范围'
    } else if (!match.available) {
      status = 'restricted'
      reason = match.reason ?? '当前来源不可用'
    } else if (
      !fingerprintMatches(pin.fingerprint, match.fingerprint) ||
      (pin.manualOnly !== undefined && pin.manualOnly !== !!match.manualOnly)
    ) {
      status = 'changed'
      reason = '技能内容已更新，请重新核对这一版本'
    }
    const enabled = item.enabled && !suppressedByWorkbench
    const manualOnly = !!(match?.manualOnly ?? pin?.manualOnly)
    result.push({
      ...(status === 'ready' && match
        ? match
        : {
            id: pin?.id ?? 'pending/' + item.name,
            name: item.name,
            description: '',
            content: '',
            projectId: null,
            relPath: '',
            source: match?.source ?? pin?.id.split('/')[0] ?? '待指定',
            fingerprint: pin?.fingerprint ?? '',
          }),
      name: item.name,
      assigned: enabled,
      enabled: enabled && !manualOnly,
      manualOnly,
      available: !reason,
      selectable: enabled && !reason,
      status,
      reason,
      suppressedByWorkbench,
      bindingIds: history.map((b) => b.id),
    })
  }
  return result
}

export function selectedBindingIds(group: SkillComposition, scope: string | null) {
  return new Set(group.items.flatMap((item) => scopedBindings(item, scope).map((b) => b.id)))
}

export function discoverAssistantSkillsWithContent(
  workbench: Workbench,
  options: StoredOptions,
  currentProjectId?: string | null,
  currentCheckoutRoot?: string | null,
  profile = 'custom',
  folderScope?: BotFolderScope | null,
  includeManual = false,
  projectPathAllowed?: (rel: string) => boolean,
  bundleCatalog?: CliBundleCatalogSnapshot | null,
): DiscoveredBotSkill[] {
  const group = compositionFor(options, profile)
  if (!group.items.length) return []
  const rows = skillCatalog(
    workbench,
    options,
    currentProjectId,
    currentCheckoutRoot,
    profile,
    folderScope,
    projectPathAllowed,
    bundleCatalog,
    selectedBindingIds(group, currentProjectId ?? null),
  )
  return resolveComposition(workbench, group, currentProjectId ?? null, rows).filter((s) => includeManual || !s.manualOnly)
}

export function discoverDeliverySkills(
  workbench: Workbench,
  assistantId: string,
  projectId: string,
  root: string,
  options: StoredOptions,
  projectPathAllowed?: (relPath: string) => boolean,
  directoryRepo?: BotDirectoryRepository,
  bundleCatalog?: CliBundleCatalogSnapshot | null,
) {
  const repo = directoryRepo ?? new BotDirectoryRepository(workbench.store)
  const catalog = repo.find(BOT_CATALOG_KIND, 'main')
  const assistant = asArray(catalog?.assistants).find((row) => row.id === assistantId && row.archived !== true)
  if (!assistant) return []
  const profile = (assistant.settings as ModelRow | undefined)?.profile
  const scope = computeBotFolderScope(options, projectId, root)
  return discoverAssistantSkillsWithContent(
    workbench,
    options,
    projectId,
    root,
    typeof profile === 'string' ? profile : 'custom',
    scope,
    false,
    projectPathAllowed,
    bundleCatalog,
  ).filter((skill) => skill.available && skill.enabled)
}

/** Capture the validated bytes at issuance. A frozen mandate must never read a newer checkout or bundle. */
export async function freezeSkill(
  row: Pick<
    DiscoveredBotSkill,
    'id' | 'name' | 'fingerprint' | 'content' | 'referenceDigests' | 'referenceContents' | 'sourceFingerprint' | 'absPath' | 'relPath'
  >,
  root: string,
  bundle: CliBundleProfilePort,
) {
  const parsed = parseBundleSkillId(row.id)
  const read = async (path?: string) => {
    if (parsed) {
      const payload = await bundle.readBundleSkill(parsed.profile, parsed.skill, path)
      if (!payload || !matchesBundleVersion(row, payload))
        throw new WorkbenchError('CONFLICT', '冻结时 CLI 技能已变化。', 409)
      return payload.content
    }
    if (!path) return row.content
    if (row.absPath) return readLocal(projectFile(root, row.relPath.slice(0, -8) + path), MAX_SKILL_FILE_BYTES).toString('utf8')
    return row.referenceContents?.[path]
  }
  const content = await read()
  if (!content) throw new WorkbenchError('CONFLICT', '无法冻结空技能。', 409)
  const referenceContents: Record<string, string> = {}
  for (const [path, digest] of Object.entries(row.referenceDigests ?? {})) {
    const text = await read(path)
    if (!text || sha256(text) !== digest) throw new WorkbenchError('CONFLICT', '冻结时技能引用已变化。', 409)
    referenceContents[path] = text
  }
  return { content, referenceContents, referenceDigests: row.referenceDigests }
}

export function roleSkillStatus(
  profile: string,
  skills: Pick<DiscoveredBotSkill, 'id' | 'name' | 'enabled' | 'available' | 'reason'>[],
  choices: StoredOptions['skills'],
): RoleSkillStatus | null {
  const name = deliveryRoleSkill(profile)
  if (!name) return null
  const matches = skills.filter((skill) => skill.name === name)
  if (matches.some((skill) => skill.enabled && skill.available)) return { name, state: 'ready' }
  if (matches.some((skill) => skill.reason?.startsWith('技能内容已更新'))) return { name, state: 'review' }
  if (matches.some((skill) => skill.available && (choices[skill.id] ?? choices[name])?.enabled === false)) {
    return { name, state: 'disabled' }
  }
  if (choices[name]?.enabled && matches.some((skill) => skill.available)) return { name, state: 'review' }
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
  ).map(skillMetadata)
}
