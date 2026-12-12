import { computed, shallowRef, watch } from 'vue'
import { errorMessage } from '@/services/workbench'
import { previewHistoryReferences, type BotHistoryHit, type BotHistoryKind, type BotComposerReference } from '@/services/workbench-bots'

type Source = 'assistant' | BotHistoryKind | 'ignore_memory'
const tabs = [
  { kind: 'assistant', label: '助手' },
  { kind: 'history', label: '历史话题' },
  { kind: 'decision', label: '有效决定' },
  { kind: 'project_fact', label: '项目事实' },
  { kind: 'delivery_summary', label: '交付验收' },
  { kind: 'ignore_memory', label: '本轮忽略' },
] as const
const keywords: Record<string, Source> = {
  历史: 'history', 历史话题: 'history', 决定: 'decision', 有效决定: 'decision', 事实: 'project_fact',
  项目事实: 'project_fact', 交付: 'delivery_summary', 交付验收: 'delivery_summary', 忽略: 'ignore_memory', 本轮忽略: 'ignore_memory',
}

export function useHistoryReferences(props: {
  conversationId?: string
  projectId?: string
  references: BotComposerReference[]
}, mention: () => string | undefined) {
  const source = shallowRef<Source>('assistant')
  const label = computed(() => tabs.find(tab => tab.kind === source.value)?.label)
  const query = computed(() => mention()?.trim() ?? '')
  const keyword = computed(() => /^([^\s：:]+)(?:[\s：:]+(.*))?$/u.exec(query.value))
  const shortcut = computed(() => {
    const key = keyword.value?.[1] ?? ''
    return Object.hasOwn(keywords, key) ? keywords[key] : undefined
  })
  const term = computed(() => (shortcut.value ? keyword.value?.[2] ?? '' : query.value).trim())
  const hits = shallowRef<BotHistoryHit[]>([])
  const loading = shallowRef(false)
  const failure = shallowRef('')
  const history = computed(() => source.value !== 'assistant' && source.value !== 'ignore_memory')
  const selected = computed(() => props.references.filter(ref => ref.kind === 'history'))
  const sizes = new Map<string, number>()
  const encoder = new TextEncoder()
  const sizeKey = (ref: Extract<BotComposerReference, { kind: 'history' }>) => JSON.stringify([ref.id, ref.fingerprint, ref.query])
  const knownBytes = computed(() => selected.value.reduce((sum, item) => sum + (sizes.get(sizeKey(item)) ?? 0), 0))

  watch(shortcut, kind => { if (kind && props.conversationId) source.value = kind })
  watch(mention, value => { if (value === undefined) source.value = 'assistant' })
  watch([() => props.conversationId, source, term, () => mention() !== undefined, () => props.projectId, () => selected.value.length], ([id, kind, q, open], _, cleanup) => {
    hits.value = []
    failure.value = ''
    loading.value = false
    if (!id || !open || selected.value.length >= 3 || kind === 'assistant' || kind === 'ignore_memory') return
    const controller = new AbortController()
    loading.value = true
    const timer = setTimeout(async () => {
      try {
        const res = await previewHistoryReferences(id, q, kind, controller.signal)
        if (!controller.signal.aborted) hits.value = res.hits
      } catch (err) {
        if (!controller.signal.aborted) failure.value = errorMessage(err)
      } finally {
        if (!controller.signal.aborted) loading.value = false
      }
    }, 200)
    cleanup(() => {
      clearTimeout(timer)
      controller.abort()
    })
  })

  function remember(ref: Extract<BotComposerReference, { kind: 'history' }>) {
    const hit = hits.value.find(item => item.id === ref.id && item.fingerprint === ref.fingerprint)
    if (!hit || selected.value.length >= 3) return false
    const size = encoder.encode(hit.snippet).length
    if (knownBytes.value + size > 12 * 1024) {
      failure.value = '引用合计超过 12 KiB，请先移除其他引用。'
      return false
    }
    sizes.set(sizeKey(ref), size)
    return true
  }
  function step(direction: number) {
    const position = tabs.findIndex(tab => tab.kind === source.value)
    source.value = tabs[(position + direction + tabs.length) % tabs.length]!.kind
  }
  return { tabs, source, label, term, history, selected, hits, loading, failure, remember, step }
}
