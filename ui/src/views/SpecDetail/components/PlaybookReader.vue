<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, watch } from 'vue'
import { ArrowLeft, ArrowUpRight, BookOpen, FlaskConical, FileText, FolderSearch, Handshake, Layers,
  ListFilter, Monitor, PackageCheck, SquareCode, X } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { readOriginal, stages, type Evidence, type Reader, type Stage } from '@/services/spec-reader'
import ModalDialog from '@/components/ModalDialog.vue'
import LoadingIndicator from '@/components/LoadingIndicator.vue'
import { errorMessage } from '@/services/workbench'

const props = defineProps<{ doc: Reader; stage?: Stage; clause: string; fact?: string; team: boolean; active: boolean }>()
const emit = defineEmits<{ filter: [stage?: Stage]; clear: []; back: []; source: []; open: [id?: string] }>()
const icons = { research: FolderSearch, analysis: Layers, spec: FileText, prototype: Monitor,
  handoff: Handshake, implementation: SquareCode, verification: FlaskConical, delivery: PackageCheck }
const keys = Object.keys(stages) as Stage[]
const relevant = computed(() => props.doc.evidence.filter(fact => !props.clause || fact.clauses.includes(props.clause)))
const groups = computed(() => (props.stage ? [props.stage] : keys).map(stage => ({
  stage, items: relevant.value.filter(f => f.stages.includes(stage)),
})).filter(group => group.items.length))
const chosen = computed(() => groups.value.flatMap(g => g.items).find(f => f.id === props.fact))
const original = shallowRef<{text:string; version?:string}>()
const error = ref('')
const loading = ref(false)
const open = computed({ get: () => !!chosen.value && props.active, set: v => { if (!v) emit('open') } })
function version(f: Evidence) {
  if (!f.version) return '版本未记录'
  const v = f.version === props.doc.version ? '当前正文' : '原始条件'
  return v + ' · ' + short(f.version)
}
function short(v: string) { return /^[a-f0-9]{64}$/.test(v) ? v.slice(0, 12) : v }
const retry = ref(0)
watch([chosen, open, retry], async ([item, visible], _, cleanup) => {
  original.value = undefined
  error.value = ''
  loading.value = false
  if (!item || !visible) return
  if (item.original) { original.value = { text: item.original, version: item.version }; return }
  if (props.team || !/^(decision|scope|test):/.test(item.id)) return
  const controller = new AbortController()
  cleanup(() => controller.abort())
  loading.value = true
  await nextTick()
  try {
    const result = await readOriginal(props.doc.specId, item.id, controller.signal)
    if (!controller.signal.aborted) original.value = result
  } catch (cause) {
    if (!controller.signal.aborted) error.value = errorMessage(cause)
  } finally {
    if (!controller.signal.aborted) loading.value = false
  }
}, { immediate: true })
</script>

<template>
  <section class="reader-panel p-3 sm:p-5">
    <div v-if="clause" class="mb-4 flex flex-wrap items-center gap-2">
      <Button variant="outline" size="sm" @click="emit('back')"><ArrowLeft /> 返回条款</Button>
      <Button variant="secondary" size="sm" :aria-label="'清除条款筛选 ' + clause" @click="emit('clear')">
        <ListFilter /> {{ clause }} <X />
      </Button>
    </div>
    <div class="stages" role="group" aria-label="按阶段查证">
      <button v-for="key in keys" :key="key" type="button" :aria-pressed="stage === key"
        @click="emit('filter', key)">
        <component :is="icons[key]" :size="16" aria-hidden="true" />{{ stages[key][0] }}
      </button>
    </div>
    <header class="my-5 flex flex-wrap items-center gap-3">
      <div class="mr-auto">
        <h2 class="text-sm font-semibold">{{ stage ? stages[stage][1] : '可查证据' }}</h2>
        <p class="muted mt-1">{{ stage ? stages[stage][2] : '按原始出处查阅，每项记录仅适用于所列范围。' }}</p>
      </div>
      <Button v-if="stage" variant="outline" size="sm" @click="emit('filter')">全部阶段</Button>
    </header>
    <p v-if="!groups.length" class="muted border-t py-8 text-center" role="status">
      在当前可查范围内未找到记录
    </p>
    <details v-for="group in groups" :key="group.stage" open class="border-t">
      <summary class="cursor-pointer py-3 text-sm font-semibold">{{ stages[group.stage][0] }}</summary>
      <article v-for="item in group.items" :key="item.id" class="fact">
        <div class="min-w-0 flex-1">
          <p class="mb-1.5 text-xs text-muted-foreground">{{ [item.kind, ...item.clauses, version(item), item.environment && short(item.environment)].filter(Boolean).join(' · ') }}</p>
          <p class="whitespace-pre-wrap text-sm font-medium leading-relaxed">{{ item.observation }}</p>
          <p class="mt-2 text-xs leading-relaxed text-muted-foreground">{{ [item.source, item.actor, item.at].filter(Boolean).join(' · ') }}</p>
          <p v-if="item.limits" class="mt-1 text-xs text-muted-foreground">{{ item.limits }}</p>
        </div>
        <Button v-if="item.id === 'text:' + doc.version" variant="outline" size="sm" @click="emit('source')">
          <BookOpen /> 阅读正文
        </Button>
        <Button v-else variant="outline" size="sm" @click="emit('open', item.id)">
          {{ item.original || (!team && /^(decision|scope|test):/.test(item.id)) ? '查看原件' : '核对出处' }} <ArrowUpRight />
        </Button>
      </article>
    </details>
    <ModalDialog v-model="open" title="核对出处">
      <template v-if="chosen">
        <div class="space-y-3 wrap-anywhere">
          <p class="whitespace-pre-wrap font-medium">{{ chosen.observation }}</p>
          <dl class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
            <template v-for="(v, label) in { 出处:chosen.source, 适用条款:chosen.clauses.join('、'), 版本:chosen.version || '未记录', 条件:chosen.environment, 操作:chosen.action, 提供者:chosen.actor, 时间:chosen.at, 限制:chosen.limits }" :key="label">
              <template v-if="v"><dt class="muted">{{ label }}</dt><dd>{{ v }}</dd></template>
            </template>
          </dl>
          <LoadingIndicator :active="loading" label="正在核对原件" />
          <p v-if="error" role="alert">{{ error }} <Button variant="outline" @click="retry++">重试</Button></p>
          <template v-if="original">
            <h3 class="border-t pt-3 text-sm font-semibold">原件 · {{ original.version ? short(original.version) : chosen.source }}</h3>
            <pre class="max-h-[45vh] overflow-auto whitespace-pre-wrap rounded-md bg-muted p-3 text-xs">{{ original.text }}</pre>
          </template>
        </div>
      </template>
    </ModalDialog>
  </section>
</template>

<style scoped>
.stages { display:grid; gap:6px; grid-template-columns:repeat(8,minmax(0,1fr)) }
.stages button { display:flex; align-items:center; justify-content:center; gap:7px; padding:10px 4px; min-height:38px; font-size:13px; font-weight:500; border:1px solid var(--workbench-border); border-radius:8px; cursor:pointer; transition:var(--workbench-choice-transition) }
.stages button:hover { background:var(--workbench-choice-hover) }
.stages button[aria-pressed="true"] { background:var(--workbench-choice-pressed); color:var(--workbench-action-hover); border-color:var(--workbench-choice-edge) }
.stages button:focus-visible { outline:2px solid var(--workbench-action-hover); outline-offset:2px }
.fact { display:flex; align-items:start; gap:16px; padding:14px 16px; background:var(--workbench-choice-hover); border-radius:8px; margin-bottom:12px; overflow-wrap:anywhere }
@container reader (width < 860px) { .stages {grid-template-columns:repeat(4,minmax(0,1fr))} }
@container reader (width < 500px) { .stages {grid-template-columns:repeat(2,minmax(0,1fr))} .fact {flex-direction:column} }
</style>
