<script setup lang="ts">
import { computed, ref, shallowRef, useId, watch } from 'vue'
import { onBeforeRouteLeave, onBeforeRouteUpdate, useRoute, useRouter } from 'vue-router'
import { useEventListener } from '@vueuse/core'
import { FilePenLine, LockKeyhole, ChevronRight } from '@lucide/vue'
import SpecChangePanel from './SpecChangePanel.vue'
import SpecIncrement from './SpecIncrement.vue'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogFooter, DialogHeader } from '@/components/ui/dialog'
import { ApiError, apiRequest, errorMessage, type SpecView } from '@/services/workbench'
import { discussionPath, notifyDiscussion, useSpecDiscussion, type Discussion } from '@/hooks/useSpecDiscussion'

const props = defineProps<{spec: SpecView; readOnly?: boolean; snapshot?: boolean}>()
const emit = defineEmits<{adopted: []}>()
const route = useRoute()
const range = ref({start: 0, end: 0})
const notice = ref('')
function selectText(event: Event) {
  const el = event.target as HTMLTextAreaElement
  range.value = { start: el.selectionStart, end: el.selectionEnd }
}
function complete(next: Discussion) {
  if (base.value?.owner !== next.owner) return
  reset(next)
  range.value = {start: 0, end: 0}
  notice.value = '已纳入选中内容，正文和对应验收已更新。团队轮次保持原状。'
  notifyDiscussion()
  emit('adopted')
}
const router = useRouter()
const editing = computed(() => !props.snapshot && route.query.draft === '1')
const { saved, refresh, loading, error } = useSpecDiscussion(() => editing.value ? props.spec.record.id : undefined)
const content = computed(() => props.spec.content)
const adopted = computed(() => content.value.confirmedVersion)
const expanded = ref(false)
const detailsId = useId()
const readable = computed(() => props.spec.sourceHealth === 'available')
const canReview = computed(() => !props.snapshot && !props.readOnly && !content.value.adoptedScope
  && (content.value.hasUnadoptedChanges || content.value.canConfirm))
const showInfo = computed(() => !editing.value && (readable.value || canReview.value))
const summary = computed(() => {
  if (content.value.adoptedScope) return content.value.adoptedScope.unavailable.length ? '部分已确认 · 材料待核实' : '部分已确认'
  if (content.value.status === 'confirmed') return '已确认当前版本'
  if (canReview.value && !adopted.value) return '首次采用'
  if (canReview.value || content.value.hasUnadoptedChanges) return '有未采用的修改'
  return '正文可读'
})
const base = shallowRef<Discussion>()
const note = ref('')
const issue = ref('')
const discarding = ref(false)
const saving = ref(false)
const dirty = computed(() => !!base.value && note.value !== base.value.text && !!note.value.trim())
let pending: Promise<boolean> | undefined
function reset(value?: Discussion) {
  base.value = value
  note.value = value?.text ?? ''
  issue.value = ''
  discarding.value = false
}
watch(saved, value => {
  if (!value || base.value?.owner !== value.owner) {
    notice.value = ''
    return reset(value)
  }
  if (base.value.revision > value.revision) return
  if (saving.value) return
  if (!dirty.value) reset(value)
  else if (value.revision !== base.value.revision) issue.value = '另一窗口更新了草稿。请复制当前输入，再读取最新内容。'
}, { immediate: true })

async function save(remove = false, rebase = false) {
  if (pending) return pending
  if (!base.value || (!dirty.value && !remove && !rebase)) return true
  const id = props.spec.record.id
  const owner = base.value.owner
  saving.value = true
  issue.value = ''
  pending = (async () => {
    try {
      do {
        const prior = base.value!
        const text = remove ? null : note.value
        const result = await apiRequest<Discussion>(discussionPath(id), {
          method: 'PUT', trackIntent: false,
          body: { owner, revision: prior.revision, text, base: prior.text && !rebase ? prior.base : adopted.value?.artifactDigest ?? null }
        })
        if (base.value?.owner !== owner || id !== props.spec.record.id) return false
        base.value = result
        if (remove) reset(result)
      } while (dirty.value)
      notifyDiscussion()
      return true
    } catch (cause) {
      if (cause instanceof ApiError && [401, 403, 404].includes(cause.status)) {
        reset()
        refresh()
      } else if (base.value?.owner === owner) issue.value = errorMessage(cause)
      return false
    } finally {
      pending = undefined
      saving.value = false
    }
  })()
  return pending
}
watch(note, (_, __, cleanup) => {
  range.value = {start: 0, end: 0}
  if (issue.value || !dirty.value) return
  notice.value = ''
  const timer = setTimeout(() => { void save() }, 350)
  cleanup(() => clearTimeout(timer))
})
async function flush() {
  if (!editing.value || (!dirty.value && !pending)) return true
  return await save()
}
onBeforeRouteLeave(flush)
onBeforeRouteUpdate(flush)
useEventListener(window, 'beforeunload', (event) => {
  if (dirty.value || saving.value) { event.preventDefault(); event.returnValue = true }
})
function openMaterials() {
  void router.push({ query: { ...route.query, draft: undefined, tab: 'content', focus: 'materials' } })
}
</script>
<template>
  <div :class="{ 'spec-info': showInfo }">
    <div class="info-row">
      <div v-if="showInfo" class="inline-actions">
        <button type="button" class="info-toggle" :aria-expanded="expanded" :aria-controls="detailsId"
          @click="expanded = !expanded">
          <ChevronRight :size="15" aria-hidden="true" />{{ summary }}
        </button>
        <Button v-if="canReview" variant="link" size="sm" @click="openMaterials">
          {{ adopted ? '查看差异' : '核对采用范围' }}
        </Button>
      </div>
      <SpecChangePanel v-if="!snapshot && !readOnly" :spec="spec" :owner="editing ? base?.owner : undefined"
        :selection="editing ? note.slice(range.start,range.end) : undefined" @adopted="emit('adopted')" />
    </div>
    <div v-if="showInfo" v-show="expanded" :id="detailsId" class="info-details">
      <template v-if="canReview">
        <p>{{ adopted?.scope || content.scope }}</p>
        <p class="muted">{{ adopted ? '原采用范围继续保留。查看差异不会改变本轮。' : '核对范围、验收和适用原型。采用不会自动启动研发。' }}</p>
      </template>
      <div v-if="readable" class="inline-actions muted">
        <span v-if="canReview || content.hasUnadoptedChanges">正文可读</span>
        <slot />
      </div>
    </div>
  </div>
  <div v-if="editing" class="discussion-grid">
    <section class="panel stack discussion-panel">
      <h2 class="inline-actions"><FilePenLine :size="16" />个人草稿</h2>
      <div v-if="error" role="alert">{{ error }} <Button variant="outline" @click="refresh">重试</Button></div>
      <p v-else-if="!base" role="status">正在读取本机草稿…</p>
      <template v-else>
        <Label for="discussion-text">还在讨论的想法</Label>
        <Textarea id="discussion-text" v-model="note" :maxlength="65536" rows="8" :readonly="discarding"
          @select="selectText" @keyup="selectText" @mouseup="selectText" placeholder="记录以后再定的范围、备选方案或待澄清的影响。" @blur="!issue && save()" />
        <p v-if="issue" role="alert">{{ issue }}</p>
        <p v-else class="muted" role="status">
          {{ saving ? '正在保存…' : dirty ? '尚未保存' : !note.trim() && base.text ? '空白不会覆盖原文。删除请点放弃草稿。' : base.text ? '已保存到当前账号的本机草稿。' : '输入后自动保存，只有本人可见。' }}
        </p>
        <p v-if="notice" role="status">{{ notice }}</p>
        <p v-if="!readOnly && !content.adoptedScope && base.text && adopted && base.base === adopted.artifactDigest && !content.hasUnadoptedChanges" class="muted">选中一句可验收的补充，可只纳入这一项。</p>
        <div class="inline-actions">
          <SpecIncrement v-if="!readOnly && !content.adoptedScope && base.text && adopted && base.base === adopted.artifactDigest && !content.hasUnadoptedChanges && !dirty && !saving && !issue"
            :id="spec.record.id" :draft="base" :range="range" @adopted="complete" />
          <Button v-if="adopted && base.text && base.base !== adopted.artifactDigest && !content.hasUnadoptedChanges"
            variant="outline" :disabled="saving || dirty || !!issue" @click="save(false, true)">已核对，按当前采用版续写</Button>
          <Button v-if="issue" :disabled="saving" @click="save()">重试保存</Button>
          <Button v-if="issue" variant="outline" :disabled="loading || saving" @click="reset();refresh()">丢弃本地输入并重读</Button>
          <Button v-if="base.text || note.trim()" variant="outline" :disabled="saving || !!issue" @click="discarding=true">放弃草稿</Button>

        </div>
      </template>
    </section>
    <aside class="panel stack discussion-panel">
      <h2 class="inline-actions"><LockKeyhole :size="16" />采用范围保持不变</h2>
      <p>{{ content.adoptedScope?.scope || adopted?.scope || '尚未采用' }}</p>
      <p v-if="base?.base" class="muted">起草依据 {{ base.base.slice(0,12) }}{{ adopted?.artifactDigest !== base.base ? ' · 采用范围已变化，请核对差异' : '' }}</p>
      <p class="muted">讨论不会修改主规格、验收分母和团队轮次。确定后只把选定的变化写入正文、验收及适用的交互材料。</p>
      <Button v-if="!readOnly && !content.adoptedScope && (content.hasUnadoptedChanges || content.canConfirm)" variant="outline" @click="openMaterials">{{ adopted ? '核对已写回的差异' : '核对首次采用范围' }}</Button>
    </aside>
    <Dialog v-model:open="discarding">
      <DialogContent>
        <DialogHeader><DialogTitle>放弃这份个人草稿？</DialogTitle><DialogDescription>仅清除当前草稿。采用记录、执行结果和已答复事项保持不变。</DialogDescription></DialogHeader>
        <DialogFooter><Button variant="outline" @click="discarding=false">取消</Button><Button :disabled="saving" @click="discarding=false;save(true)">确定放弃</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  </div>
</template>
<style scoped>
.discussion-grid { display:grid; grid-template-columns:minmax(0,2fr) minmax(260px,1fr); align-items:start; gap:16px }
.discussion-panel { display:flex; flex-direction:column; align-items:stretch; padding:16px; gap:10px; overflow-wrap:anywhere }
.discussion-panel textarea { min-height:180px; resize:vertical }
.spec-info { margin-bottom:12px; padding:6px 12px; border:1px solid #dfe7f9; border-radius:8px; background:#f3f6fd; }
.info-row { display:flex; align-items:center; justify-content:space-between; gap:6px 16px; flex-wrap:wrap; }
.info-toggle { display:inline-flex; align-items:center; gap:5px; min-height:28px; font-weight:600; }
.info-toggle:hover { color:var(--yss-color-primary-control-hover); }
.info-toggle[aria-expanded=true] svg { transform:rotate(90deg); }
.info-details { display:grid; gap:6px; margin-top:6px; padding:10px 0 2px; border-top:1px solid #dfe7f9; overflow-wrap:anywhere; }
.info-details p { max-width:80ch; line-height:1.7; }
.info-details .inline-actions { font-size:12px; gap:4px 12px; }
@media(max-width:850px){.discussion-grid{grid-template-columns:minmax(0,1fr)}}
</style>
