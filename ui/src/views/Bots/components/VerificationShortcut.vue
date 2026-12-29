<script setup lang="ts">
import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue'
import { useRouter } from 'vue-router'
import { Button } from '@/components/ui/button'
import SingleSelect from '@/components/SingleSelect.vue'
import { stageVerification, verificationReference } from '@/features/acceptance-board'
import { readBoard, type BoardSnapshot } from '@/services/acceptance-board'
import { readSpec } from '@/services/spec-reader'
import { errorMessage } from '@/services/workbench'

const props = defineProps<{ draft:string; disabled:boolean }>()
const router = useRouter()
const board = shallowRef<BoardSnapshot>()
const spec = ref('')
const error = ref('')
const busy = ref(false)
const explicit = computed(() => props.draft.length <= 240 &&
  /验完|只验收|仅验收|推进并验收|帮我验收|完成验收|验收\s*(?:(?:AC|FR)-|AV-AC\d)/i.test(props.draft) &&
  !/不要(?:再)?验|不验收|不用验|暂不|先别|取消验收|停止验收|别验收|如何|怎么|为什么|[?？]/.test(props.draft))
let request:AbortController|undefined
function clear() {
  request?.abort()
  board.value = undefined
  spec.value = error.value = ''
  busy.value = false
}
watch(() => props.draft, clear, {flush:'sync'})
onScopeDispose(clear)
async function inspect() {
  if (props.disabled || busy.value || !explicit.value) return
  const ctrl = request = new AbortController()
  error.value = ''
  busy.value = true
  try {
    const source = board.value ?? await readBoard('', ctrl.signal)
    if (ctrl.signal.aborted || props.disabled) return
    board.value = source
    if (!source.specs.length) { error.value = '暂无可读取的本机规格。'; return }
    if (!spec.value && source.specs.length > 1) return
    const reader = await readSpec(spec.value || source.specs[0].id, false, ctrl.signal)
    if (ctrl.signal.aborted || props.disabled) return
    const target = verificationReference(props.draft,reader)
    if (!target) { error.value = '请在草稿中明确一条需求或验收编号，或使用完整标题。'; return }
    await router.push({path:'/tasks', query:{view:'scope'},state:{
      verificationPreview:stageVerification({...target,identity:source.identity}),
    }})
  } catch (cause) {
    if (!ctrl.signal.aborted) error.value = errorMessage(cause)
  } finally {
    if (request === ctrl) busy.value = false
  }
}
</script>
<template>
  <div v-if="explicit" class="flex flex-wrap items-center gap-2 px-2 pb-1 text-xs">
    <SingleSelect v-if="board && board.specs.length>1" v-model="spec" aria-label="选择本机规格" placeholder="选择本机规格"
      :disabled="busy" :options="board.specs.map(s=>({value:s.id,label:s.title+' · '+(board?.projects.find(p=>p.id===s.project)?.name || s.id)}))" />
    <Button type="button" variant="link" size="sm" class="h-auto px-0" :disabled="busy || disabled || (!!board && board.specs.length>1 && !spec)" @click="inspect">
      在任务页核对验收范围
    </Button>
    <span class="text-muted-foreground" role="status">{{ error || '仅验收，不发送草稿或修改代码。' }}</span>
  </div>
</template>
