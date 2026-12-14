import { useRealtimeTopic } from '@/hooks/useRealtimeTopic'
import { computed, onScopeDispose, shallowRef, watch } from 'vue'
import { errorMessage } from '@/services/workbench'
import { checkHistoryReferences, validateBotSearch, previewHistoryReferences, type BotHistoryHit, type BotHistoryKind, type BotComposerReference } from '@/services/workbench-bots'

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

  let proof: {pid:string; version:string} | undefined
  let verifying = 0
  const checked = shallowRef(new Set<string>())
  const hidden = shallowRef(false)
  async function validate(mask = true) {
    const cid = props.conversationId, list = selected.value, receipt = proof
    const seq = ++verifying
    if (mask) {
      checked.value = new Set()
      hidden.value = true
    }
    if (!cid || document.hidden || (!list.length && !receipt)) return
    const signal = AbortSignal.timeout(3000)
    const [result, picked] = await Promise.all([
      receipt ? validateBotSearch(receipt.pid,'',receipt.version,false,signal).catch(()=>null) : null,
      list.length ? checkHistoryReferences(cid,list,signal).catch(()=>null) : null,
    ])
    if (seq!==verifying || props.conversationId!==cid || document.hidden) return
    checked.value = new Set(list.filter((_,i)=>picked?.valid[i]).map(sizeKey))
    if (receipt && receipt===proof && !result?.valid[0]) {
      hits.value = []
      proof = undefined
      failure.value = '资料或权限已变化，请重新选择。'
    }
    hidden.value = false
  }
  function referenceTitle(item:BotComposerReference) {
    if (item.kind!=='history') return item.name
    return checked.value.has(sizeKey(item)) ? item.name : '待核验的历史引用'
  }
  function refresh() { void validate() }
  watch([selected,()=>props.conversationId],refresh,{immediate:true,flush:'sync'})
  useRealtimeTopic('bots:overview',refresh,{includeResync:true})
  const interval = setInterval(()=>{ if (!document.hidden && !hidden.value && (proof || selected.value.length)) void validate(false) },2000)
  window.addEventListener('focus',refresh)
  document.addEventListener('visibilitychange',refresh)
  onScopeDispose(()=>{
    verifying++
    clearInterval(interval)
    window.removeEventListener('focus',refresh)
    document.removeEventListener('visibilitychange',refresh)
  })
  watch(shortcut, kind => { if (kind && props.conversationId) source.value = kind })
  watch(mention, value => { if (value === undefined) source.value = 'assistant' })
  watch([() => props.conversationId, source, term, () => mention() !== undefined, () => props.projectId, () => selected.value.length], ([id, kind, q, open], _, cleanup) => {
    proof = undefined
    hits.value = []
    failure.value = ''
    loading.value = false
    if (!id || !open || selected.value.length >= 3 || kind === 'assistant' || kind === 'ignore_memory') return
    const controller = new AbortController()
    loading.value = true
    const timer = setTimeout(async () => {
      try {
        const res = await previewHistoryReferences(id, q, kind, controller.signal)
        if (controller.signal.aborted) return
        proof = {pid:res.projectId || '',version:res.scopeVersion}
        hits.value = res.hits
        await validate()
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
  return { tabs, source, label, term, history, selected, hits:computed(()=>hidden.value ? [] : hits.value), referenceTitle, loading, failure, remember, step }
}
