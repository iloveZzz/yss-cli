import type { AgentModelOption } from '@/services/workbench-agent'

// MiniMax Code appends the wire ID to the service label. Keep the original
// provider and ID for matching, search and dispatch, even for identical names.
export function miniMaxModelLabel({ provider, id, displayName }: AgentModelOption) {
  const suffix = ' · ' + id
  const source = displayName?.endsWith(suffix) ? displayName.slice(0, -suffix.length) : provider
  const magpie = /^magpie(?:@|$)/i.test(provider)
  // Only the persisted provider key is available while the catalog reloads.
  const service = magpie ? 'Magpie' : source.split(' · ')[0]!.replace(/@[a-f0-9]{20}$/, '')
  const label = { source, service, title: source + suffix }
  const separator = id.lastIndexOf('~')
  if (!magpie || separator <= 0 || separator === id.length - 1 || id.startsWith('group~')) {
    return { ...label, name: id, route: '' }
  }

  // Magpie encodes upstream paths with "~". Preserve a leading "~" in a
  // segment (e.g. openrouter~~google) instead of merging distinct routes.
  const route = id.slice(0, separator).replace(/~+/g, part => ' / ' + part.slice(1))
  return { ...label, name: id.slice(separator + 1), route }
}
