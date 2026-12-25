<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { useClipboard } from '@vueuse/core'
import { ArrowLeft, Check, Copy, RefreshCw } from '@lucide/vue'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Button } from '@/components/ui/button'
import LoadingIndicator from '@/components/LoadingIndicator.vue'
import { readOriginal, type Evidence, type Clause } from '@/services/spec-reader'
import { errorMessage } from '@/services/workbench'
import { artFor, groupOf, titleOf } from '../schemas/playbook'

const props = defineProps<{ item: Evidence; options?: Evidence[]; currentClause?: Clause; currentVersion?: string; specId: string; team: boolean }>()
const emit = defineEmits<{ close: [] }>()
const { copy, copied } = useClipboard({ legacy: true })
const compare = ref(props.options?.[0]?.id ?? '')
const other = computed(() => props.options?.find(c => c.id === compare.value))
const rows = computed(() => other.value ? [props.item, other.value] : [props.item])
const original = shallowRef<{ text: string; version?: string }>()
const loading = ref(false)
const error = ref('')
const retry = ref(0)
watch([() => props.item, retry], async ([item], _, cleanup) => {
  error.value = ''
  original.value = undefined
  loading.value = false
  if (props.options) return
  if (item.original) {
    original.value = { text: item.original, version: item.version }
    return
  }
  if (props.team || !/^(decision|scope|test|bot):/.test(item.id)) return
  const request = new AbortController()
  cleanup(() => request.abort())
  loading.value = true
  try {
    const result = await readOriginal(props.specId, item.id, request.signal)
    if (!request.signal.aborted) original.value = result
  } catch (cause) {
    if (!request.signal.aborted) error.value = errorMessage(cause)
  } finally {
    if (!request.signal.aborted) loading.value = false
  }
}, { immediate:true })
</script>
<template>
  <Sheet :open="true" @update:open="open => !open && emit('close')">
    <SheetContent class="w-full gap-0" :class="options ? 'sm:max-w-[920px]' : 'sm:max-w-[660px]'">
      <SheetHeader class="border-b px-6 py-5 pr-12">
        <Button class="self-start" variant="ghost" size="sm" @click="emit('close')">
          <ArrowLeft />返回证据
        </Button>
        <SheetTitle>{{ options ? '对照实测' : '记录与出处' }}</SheetTitle>
        <SheetDescription>{{ options ? '逐项核对受测版本、操作和环境。' : '以原始记录注明的条件和范围为准。' }}</SheetDescription>
      </SheetHeader>
      <div class="sheet-body">
        <label v-if="options">选择对照记录
          <select v-model="compare" class="mb-5 mt-2 block w-full rounded-lg border bg-background p-2">
            <option v-for="row in options" :key="row.id" :value="row.id">{{ titleOf(row) }} · {{ row.at || row.version }}</option>
          </select>
        </label>
        <div :class="{ comparison: options }">
          <section v-for="row in rows" :key="row.id">
            <div class="flex items-center gap-2 text-xs text-muted-foreground">
              <img :src="artFor(row)" width="30" alt="" />{{ row.kind || groupOf(row) }}
            </div>
            <h3>{{ titleOf(row) }}</h3>
            <dl>
              <dt>适用版本</dt><dd>{{ row.version || '原件未注明版本' }}</dd>
              <template v-if="row.clauses.length"><dt>范围</dt><dd>{{ row.clauses.join('、') }}</dd></template>
              <template v-if="row.actor"><dt>提供者</dt><dd>{{ row.actor }}</dd></template>
              <template v-if="row.at"><dt>时间</dt><dd>{{ row.at }}</dd></template>
              <template v-if="row.environment"><dt>环境</dt><dd>{{ row.environment }}</dd></template>
              <template v-if="row.target"><dt>目标</dt><dd>{{ row.target }}</dd></template>
              <template v-if="row.scenario"><dt>场景</dt><dd>{{ row.scenario }}</dd></template>
              <template v-if="row.action"><dt>操作</dt><dd>{{ row.action }}</dd></template>
              <dt>原记录</dt><dd>{{ row.observation }}</dd>
              <template v-if="row.limits"><dt>限制</dt><dd>{{ row.limits }}</dd></template>
              <dt>出处</dt><dd>{{ row.source }}</dd>
            </dl>
          </section>
        </div>
        <LoadingIndicator :active="loading" label="正在读取原件" />
        <div v-if="error" class="mt-4" role="alert">{{ error }} <Button variant="outline" @click="retry++"><RefreshCw />重试</Button></div>
        <template v-if="original">
          <h3>{{ currentClause ? '原记录与当前条款' : '原件内容' }}</h3>
          <p v-if="original.version" class="mb-2 text-xs text-muted-foreground">原版 · {{ original.version }}</p>
          <div :class="{ comparison: currentClause }">
            <pre>{{ original.text }}</pre>
            <div v-if="currentClause">
              <b>{{ currentClause.id }} · 当前稿 {{ currentVersion?.slice(0,10) }}</b>
              <pre>{{ currentClause.summary }}</pre>
            </div>
          </div>
        </template>
        <Button v-if="!options" variant="outline" class="mt-4" @click="copy(item.source)">
          <Check v-if="copied" /><Copy v-else />{{ copied ? '已复制' : '复制出处' }}
        </Button>
      </div>
    </SheetContent>
  </Sheet>
</template>
<style scoped>
.sheet-body { padding:24px; overflow:auto; overscroll-behavior:contain; font-size:13px; line-height:1.8; overflow-wrap:anywhere }
.comparison { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(310px,100%),1fr)); gap:16px }
.comparison section,pre { padding:18px; border-radius:10px; background:var(--workbench-surface); border:1px solid var(--workbench-border) }
h3 { font-size:16px; margin:14px 0; font-weight:600 }
dl { display:grid; grid-template-columns:auto minmax(0,1fr); gap:12px 18px }
dt { color:var(--workbench-secondary) }
dd,pre { white-space:pre-wrap }
pre { font-size:12px; user-select:text }
</style>
