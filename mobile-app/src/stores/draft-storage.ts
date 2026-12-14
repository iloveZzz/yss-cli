import { secureStorageDelete, secureStorageGet, secureStorageSet } from '@/native/capacitor-bridge'
import { randomHex } from '@yss/mobile-e2ee'

const indexKey = 'draft_manifest_v3'
type Index = { refs: Record<string, string>; metadata: string; retired: string[] }
export function useDraftStorage(drafts: Record<string, string>, fail: (message: string) => void) {
  let index: Index = { refs: {}, metadata: '{}', retired: [] }
  let pending = Promise.resolve(true)
  const dirty = new Set<string>()
  let timer: ReturnType<typeof setTimeout> | undefined
  async function restore() {
    const data = await secureStorageGet(indexKey)
    if (!data) return
    index = JSON.parse(data)
    for (const [key, id] of Object.entries(index.refs)) {
      const value = await secureStorageGet(id)
      if (value == null) throw Error('未能读取原草稿，已保留索引。')
      drafts[key] = value
    }
    return JSON.parse(index.metadata)
  }
  function change(key: string, save: () => Promise<boolean>) {
    dirty.add(key)
    clearTimeout(timer)
    if (key.endsWith(':images')) void save()
    else timer = setTimeout(save, 300)
  }
  function flush(metadata: string) {
    clearTimeout(timer)
    const snapshot = new Map([...dirty].map((key) => [key, drafts[key]]))
    dirty.clear()
    pending = pending.then(async () => {
      if (!snapshot.size && metadata === index.metadata && !index.retired.length) return true
      const next: Index = { refs: { ...index.refs }, metadata, retired: [...index.retired] }
      try {
        for (const [key, value] of snapshot) {
          const old = next.refs[key]
          if (old) next.retired.push(old)
          delete next.refs[key]
          if (!value) continue
          const id = (key.endsWith(':images') ? 'attachment_' : 'draft_') + randomHex(16)
          await secureStorageSet(id, value)
          if ((await secureStorageGet(id)) !== value) throw Error()
          next.refs[key] = id
        }
        // Publish references only after every new value is readable. Retire old files last.
        const data = JSON.stringify(next)
        await secureStorageSet(indexKey, data)
        if ((await secureStorageGet(indexKey)) !== data) throw Error()
        index = next
        if (next.retired.length) {
          for (const id of next.retired) await secureStorageDelete(id)
          index = { ...next, retired: [] }
          await secureStorageSet(indexKey, JSON.stringify(index))
        }
        return true
      } catch {
        for (const key of snapshot.keys()) dirty.add(key)
        fail('草稿安全存储失败，请保留输入并重试。')
        return false
      }
    })
    return pending
  }
  return { restore, flush, change, mark: (key: string) => dirty.add(key) }
}
