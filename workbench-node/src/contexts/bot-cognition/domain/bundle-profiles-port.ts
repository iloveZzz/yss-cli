export interface CliBundleSkillSummary {
  readonly name: string
  readonly description: string
  readonly manualOnly: boolean
  readonly hasExample: boolean
}

export interface CliBundleProfileEntry {
  readonly resources?: Record<string, { references: Record<string,string>; assets: Record<string,string>; missing: string[] }>
  readonly id: string
  readonly defaultSkills: readonly string[]
  readonly optionalSkills: readonly string[]
  readonly retiredSkills: Readonly<Record<string, { readonly replacements: readonly string[]; readonly reason: string }>>
  readonly skills: Readonly<Record<string, string>>
}

export interface CliBundleCatalogSnapshot {
  readonly bundleDigest: string
  readonly processVersion: string
  readonly profileCatalog: Readonly<Record<string, CliBundleProfileEntry>>
  readonly skillCatalog: Readonly<Record<string, CliBundleSkillSummary>>
}

export interface CliBundleSkillPayload {
  readonly id: string
  readonly profile: string
  readonly skill: string
  readonly name: string
  readonly description: string
  readonly manualOnly: boolean
  readonly hasExample: boolean
  readonly fingerprint: string
  readonly reference?: string | null
  readonly resources?: { references: Record<string,string>; assets: Record<string,string>; missing: string[] }
  readonly contentDigest: string
  readonly content: string
  readonly bundleDigest: string
}

export interface CliBundleProfilePort {
  cachedCatalogSync(): CliBundleCatalogSnapshot | null
  ensureCatalog(signal?: AbortSignal): Promise<CliBundleCatalogSnapshot | null>
  readBundleSkill(
    profile: string,
    skill: string,
    reference?: string,
    signal?: AbortSignal,
  ): Promise<CliBundleSkillPayload | null>
}

export function parseBundleSkillId(skillId: string): { profile: string; skill: string } | null {
  if (!skillId.startsWith('bundle:')) return null
  const rest = skillId.slice('bundle:'.length)
  const slash = rest.indexOf('/')
  if (slash <= 0 || slash === rest.length - 1) return null
  const profile = rest.slice(0, slash).trim()
  const skill = rest.slice(slash + 1).trim()
  if (!profile || !skill || skill.includes('/')) return null
  return { profile, skill }
}
