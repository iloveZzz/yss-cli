interface HostCapabilityProfile {
  hostLabel: string
  capabilities: {
    tokenUsage: boolean
    cacheUsage: boolean
    costUsage: boolean
    perCallModelSteps: boolean
  }
}

const HOST_CAPABILITY_PROFILES: Record<string, HostCapabilityProfile> = {
  pi: {
    hostLabel: 'Pi',
    capabilities: {
      tokenUsage: true,
      cacheUsage: true,
      costUsage: true,
      perCallModelSteps: true,
    },
  },
  dsh: {
    hostLabel: 'DSH',
    capabilities: {
      tokenUsage: false,
      cacheUsage: false,
      costUsage: false,
      perCallModelSteps: false,
    },
  },
  grok: {
    hostLabel: 'Grok（历史只读）',
    capabilities: {
      tokenUsage: false,
      cacheUsage: false,
      costUsage: false,
      perCallModelSteps: false,
    },
  },
}

const DEFAULT_HOST_PROFILE: HostCapabilityProfile = {
  hostLabel: '历史/未知宿主',
  capabilities: {
    tokenUsage: false,
    cacheUsage: false,
    costUsage: false,
    perCallModelSteps: false,
  },
}

export function resolveHostProfile(rawHost: unknown): { host: string | null, profile: HostCapabilityProfile } {
  const normalized = typeof rawHost === 'string' && rawHost.trim() ? rawHost.trim().toLowerCase() : null
  if (!normalized) return { host: null, profile: DEFAULT_HOST_PROFILE }
  return {
    host: normalized,
    profile: HOST_CAPABILITY_PROFILES[normalized] ?? {
      ...DEFAULT_HOST_PROFILE,
      hostLabel: normalized.toUpperCase(),
    },
  }
}
