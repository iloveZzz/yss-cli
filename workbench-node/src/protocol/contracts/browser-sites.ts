function isCanonicalIp(host: string): boolean {
  return host.startsWith('[') || /^(?:\d+\.){3}\d+$/.test(host)
}

/** Accept host names and individual IP literals only. URL handles IDNA and IP canonicalization. */
export function normalizeBlockedSite(raw: string): string | null {
  const input = raw.trim()
  if (!input || /[\s@/\\?#*%]/u.test(input)) return null
  const value = !input.startsWith('[') && input.includes(':') ? '[' + input + ']' : input
  if (value.includes(':') && !(value.startsWith('[') && value.endsWith(']'))) return null
  try {
    const host = new URL('https://' + value).hostname.toLowerCase().replace(/\.$/, '')
    if (isCanonicalIp(host)) {
      if (!host.startsWith('[') && host !== input.replace(/\.$/, '')) return null
      return host
    }
    if (host.length > 253 || host.split('.').some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return null
    return host
  } catch {
    return null
  }
}

export function isBlockedSite(hostname: string, blockedSites: readonly string[]): boolean {
  const host = hostname.toLowerCase().replace(/\.+$/, '')
  return blockedSites.some(site => host === site || (!isCanonicalIp(site) && host.endsWith('.' + site)))
}
