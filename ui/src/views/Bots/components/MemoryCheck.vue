<script setup lang="ts">
import { shallowRef, watch, onScopeDispose, onMounted } from 'vue'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { errorMessage } from '@/services/workbench'
import { inspectDraft, type MemoryHit, type ScopeKey, type Selection } from '@/services/memory-context'
import type { BotComposerReference } from '@/services/workbench-bots'
import { modes, type Entry } from '../schemas/context'

const props = defineProps<{ scope: ScopeKey; id: string; version: number; revision: number; factRevision: number
  draft: string; references: BotComposerReference[]; entries: Entry[]; locked: boolean }>()
const emit = defineEmits<{ view: [key: string]; ignore: [entry: Entry]; refresh: [] }>()
const sentence = shallowRef(props.draft)
const result = shallowRef<Selection>()
const other = shallowRef<Selection | null>()
const error = shallowRef('')
const loading = shallowRef(false)
let request: AbortController | undefined
function clear() {
  request?.abort()
  result.value = other.value = undefined
  loading.value = false
  error.value = ''
}
watch([sentence, () => props.entries, () => props.version, () => props.references], clear, { flush:'sync' })
onScopeDispose(clear)
async function run(compare = false) {
  if (!sentence.value.trim()) return
  clear()
  if (sentence.value.includes('\0') || sentence.value.length > 32_000 ||
    new TextEncoder().encode(sentence.value).byteLength > 32_768) {
    error.value = '草稿最多 32,000 字符、32 KiB，不能包含空字符。'
    return
  }
  const active = request = new AbortController()
  loading.value = true
  try {
    const response = await inspectDraft(props.scope, { id: props.id, version: props.version, revision: props.revision,
      factRevision: props.factRevision, prompt: sentence.value, references: props.references, compare }, active.signal)
    if (!active.signal.aborted) { result.value = response.current; other.value = response.other }
  } catch (cause) {
    if (!active.signal.aborted) { error.value = errorMessage(cause); emit('refresh') }
  } finally {
    if (!active.signal.aborted) loading.value = false
  }
}
function example(value: string) { sentence.value = value; void run() }
const lookup = (hit: MemoryHit) => props.entries.find(e => e.key === hit.source + ':' + hit.id)
onMounted(() => run())
</script>
<template>
  <Textarea v-model="sentence" rows="3" aria-label="试用语句" placeholder="输入一句话，主动检查匹配" />
  <div class="mc-row">
    <Button v-for="s in ['查看通讯录','不含联系人','核对 src/views/contacts/List.vue']" :key="s" size="sm" variant="outline" @click="example(s)">{{ s }}</Button>
    <Button size="sm" :disabled="loading || !sentence.trim()" @click="run()">检查匹配</Button>
  </div>
  <p role="status">{{ loading ? '检查中…' : error }}</p>
  <template v-if="result">
    <div class="mc-line"><strong>{{ modes[result.mode] }} · 专题 {{ result.matches.length }} / 8 条 · {{ result.bytes }} / 12,288 字节</strong>
      <Button size="sm" variant="outline" :disabled="references.some(r => r.kind === 'ignore_memory')" @click="run(true)">比较{{ result.mode === 'lean' ? '自动' : '精简' }}模式 · 不切换</Button>
    </div>
    <small v-if="references.some(r => r.kind === 'ignore_memory')">先移除单轮忽略，再比较模式。</small>
    <div v-if="other" class="mc-note">
      {{ modes[other.mode] }}模式保留 {{ other.resident.length }} 条常驻项。精简不自动带入下列专题、跨话题历史和简报。
      {{ [...other.matches, ...result.matches].map(hit => lookup(hit)?.label).join('、') || '本句没有专题差异。' }}
    </div>
    <div v-for="group in [{label:'专题匹配',rows:result.matches}, {label:'始终使用',rows:result.resident}]" :key="group.label">
      <strong>{{ group.label }} · {{ group.rows.length }}</strong>
      <div v-for="hit in group.rows" :key="hit.source+hit.id" class="mc-row mc-hit">
        <span class="grow">{{ lookup(hit)?.label }}<small>{{ hit.reason }}</small></span>
        <Button variant="ghost" size="sm" @click="emit('view', hit.source+':'+hit.id)">查看</Button>
        <Button v-if="hit.source === 'personal' && lookup(hit)" size="sm" variant="outline" :disabled="locked" @click="emit('ignore',lookup(hit)!)">下一轮忽略</Button>
      </div>
    </div>
    <details><summary>未选原因 · {{ result.missed.length }}</summary>
      <div v-for="hit in result.missed" :key="hit.source+hit.id" class="mc-line">{{ lookup(hit)?.label }}<small>{{ hit.reason }}</small></div>
    </details>
    <p v-if="!result.matches.length && !result.resident.length">没有选入可核对的记忆或工程事实。历史、工具与宿主已有材料不在检查范围内。</p>
  </template>
  <small>仅检查本句的记忆和工程事实。动态额度按完整条目计算。不会发送、保存试句或估算费用，发送时重新核验。</small>
</template>
