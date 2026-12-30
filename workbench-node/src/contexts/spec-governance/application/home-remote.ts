export function remoteUrl(raw: string) {
  const address = raw.trim().replace(/^\x60+|\x60+$/g, '')
  const scp = address.match(/^git@([^:]+):(.+)$/)
  try { return new URL(scp ? 'ssh://' + scp[1] + '/' + scp[2] : address) } catch { return undefined }
}

export function hasCredentials(url: URL) {
  return !!(url.password || url.search || url.hash || (url.username && !(url.protocol === 'ssh:' && url.username === 'git')))
}

export function remoteKey(raw: string) {
  const url = remoteUrl(raw)
  return url?.hostname && !hasCredentials(url)
    ? (url.host + url.pathname.replace(/\/+$/, '').replace(/\.git$/, '')).toLowerCase()
    : undefined
}
