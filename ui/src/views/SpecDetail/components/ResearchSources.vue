<script setup lang="ts">
import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue'
import { Button } from '@/components/ui/button'
import { apiRequest, errorMessage } from '@/services/workbench'
import { useWorkbench } from '@/hooks/useWorkbench'

interface ResearchSource {
  id: string
  title: string
  reference: string
  session: string
  notes: string
  specId: string | null
}

const props = defineProps<{ projectId: string; specId: string; writable: boolean }>()
const { sourceState } = useWorkbench()
const endpoint = computed(() => '/api/projects/' + encodeURIComponent(props.projectId) + '/research-sources')
const items = shallowRef<ResearchSource[]>([])
const error = ref('')
const claiming = ref('')
let loading: AbortController | undefined
let refreshQueued = false
const visible = computed(() => items.value.filter((item) => item.specId === props.specId || (!item.specId && props.writable)))

async function load() {
  if (loading) {
    refreshQueued = true
    return
  }
  const own = new AbortController()
  loading = own
  refreshQueued = false
  try {
    const data = await apiRequest<{ sources: ResearchSource[] }>(endpoint.value, { signal: own.signal })
    if (!own.signal.aborted && !refreshQueued) items.value = data.sources
  } catch (cause) {
    if (!own.signal.aborted && !refreshQueued && items.value.length) error.value = errorMessage(cause)
  } finally {
    if (loading === own) {
      loading = undefined
      if (refreshQueued) void load()
    }
  }
}

function stopLoading() {
  loading?.abort()
  loading = undefined
  refreshQueued = false
}

watch(endpoint, () => {
  stopLoading()
  items.value = []
  void load()
}, { immediate: true })
watch(() => sourceState.value?.projectionVersion, () => { void load() })
onScopeDispose(stopLoading)

async function claim(source: ResearchSource) {
  if (!props.writable || claiming.value) return
  const url = endpoint.value
  claiming.value = source.id
  error.value = ''
  try {
    const linked = await apiRequest<ResearchSource>(url, {
      body: { kind: 'claim', id: source.id, specId: props.specId },
    })
    if (url === endpoint.value) {
      items.value = items.value.map((item) => item.id === linked.id ? linked : item)
      if (loading) refreshQueued = true
    }
  } catch (cause) {
    error.value = errorMessage(cause)
  } finally {
    claiming.value = ''
  }
}
</script>

<template>
  <section v-if="visible.length" class="grid gap-2 rounded-md border p-3" aria-label="调研来源">
    <h3 class="text-sm font-medium">调研来源</h3>
    <ul class="grid gap-2">
      <li v-for="source in visible" :key="source.id" class="grid gap-1 text-sm">
        <strong>{{ source.title }} · {{ source.specId ? '已关联' : '待关联' }}</strong>
        <p class="break-all text-muted-foreground">{{ source.reference }} · 原会话 {{ source.session }}</p>
        <p v-if="source.notes" class="whitespace-pre-wrap">{{ source.notes }}</p>
        <Button v-if="!source.specId && writable" type="button" size="sm" variant="outline" class="justify-self-start"
          :disabled="!!claiming" @click="claim(source)">关联到当前 Spec</Button>
      </li>
    </ul>
    <p v-if="error" class="text-sm text-destructive" role="alert">{{ error }}</p>
  </section>
</template>
