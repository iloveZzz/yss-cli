// Cache pure syntax only. Callers must read and hash the actual bytes again
// before lookup. Never keep an authorization, file handle, verdict or run here.
export function syntaxCache<T>() {
  const entries = new Map<string, { bytes: number; value: T }>()
  const limit = 6 * 1024 * 1024
  let total = 0
  return (key: string, bytes: number, parse: () => T) => {
    const hit = entries.get(key)
    if (hit) {
      entries.delete(key)
      entries.set(key, hit)
      return hit.value
    }
    const value = parse()
    if (bytes > limit) return value
    while (entries.size && (entries.size >= 256 || total + bytes > limit)) {
      const oldest = entries.keys().next().value!
      total -= entries.get(oldest)!.bytes
      entries.delete(oldest)
    }
    entries.set(key, { bytes, value })
    total += bytes
    return value
  }
}
