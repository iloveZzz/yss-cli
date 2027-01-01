<script lang="ts">
export const controls = {
  delegation: '委派协作',
  guiControl: '桌面与浏览器控制',
  effectiveContext: '生效上下文与边界',
  history: '配置历史',
} as const
export type ControlPage = typeof controls[keyof typeof controls] | '基础与模型' | '记忆与偏好'
export function isControlPage(page: string): page is ControlPage {
  return [...Object.values(controls), '基础与模型', '记忆与偏好'].includes(page)
}
export type Snapshot = {
  revision: number
  inbound: boolean
  outbound: boolean
  targets: string
  desktop: string
  blocked: string
  memory: boolean
}
export type PreviewDraft = { baseline: Snapshot; draft: Snapshot }
export const initialSnapshots = (): Snapshot[] => [
  { revision: 2, inbound: true, outbound: true, targets: '', desktop: 'G2 隔离浏览器', blocked: '', memory: true },
  { revision: 1, inbound: true, outbound: false, targets: '', desktop: 'G0 关闭', blocked: '', memory: true },
]
export function policy(snapshot: Snapshot) {
  if (!snapshot.outbound) return snapshot.inbound ? '仅接受委派' : '已关闭委派'
  if (snapshot.targets) return (snapshot.inbound ? '双向' : '仅主动') + ' · 白名单 1 项'
  return snapshot.inbound ? '允许双向委派' : '仅主动委派'
}
</script>

<script setup lang="ts">
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'

const props = defineProps<{
  who: string
  project: string
  page: ControlPage
  versions: Snapshot[]
  assistants: readonly string[]
  editable: boolean
}>()
const emit = defineEmits<{ save: [snapshot: Snapshot] }>()
const current = computed(() => props.versions[0])
const pending = defineModel<PreviewDraft>('pending')
const baseline = ref(pending.value?.baseline ?? current.value)
const draft = ref({ ...(pending.value?.draft ?? current.value) })
const restoring = ref<Snapshot>()
const notice = ref('')
const confirmation = useTemplateRef<HTMLDialogElement>('confirmation')
const acknowledged = ref(false)
const changes = computed(() => {
  const next = restoring.value
  if (!next) return []
  const previous = current.value
  const messages = []
  if (next.inbound && !previous.inbound) messages.push('允许其他助手向此助手委派任务。')
  if (next.outbound && (!previous.outbound || (previous.targets && previous.targets !== next.targets))) {
    messages.push(next.targets ? '可向' + next.targets + '委派任务。' : '可向所有在用助手委派任务。')
  }
  if (levels.indexOf(next.desktop) > levels.indexOf(previous.desktop)) messages.push('控制上限提升至 ' + next.desktop + '。')
  if (previous.blocked && previous.blocked !== next.blocked) messages.push('网站限制将更改，请核对原先禁止访问的网站。')
  return messages
})
async function preview(item: Snapshot) {
  restoring.value = item
  acknowledged.value = false
  notice.value = ''
  await nextTick()
  confirmation.value?.showModal()
}


// Compare and submit just this page. An unrelated save must survive a later one.
function fields(s: Snapshot): Partial<Snapshot> {
  if (props.page === controls.delegation) return { inbound: s.inbound, outbound: s.outbound, targets: s.targets }
  if (props.page === controls.guiControl) return { desktop: s.desktop, blocked: s.blocked }
  if (props.page === '记忆与偏好') return { memory: s.memory }
  return {}
}
const key = (s: Snapshot) => JSON.stringify(fields(s))
const dirty = computed(() => key(draft.value) !== key(baseline.value))
const changed = computed(() => key(baseline.value) !== key(current.value))
watch(draft, value => {
  pending.value = dirty.value ? { baseline: baseline.value, draft: { ...value } } : undefined
}, { deep: true })
function reset() {
  baseline.value = current.value
  draft.value = { ...current.value }
  notice.value = ''
}
const levels = ['G0 关闭', 'G1 只读观测', 'G2 隔离浏览器', 'G3 原生后台控制']
function save(candidate: Snapshot) {
  if (!props.editable || changed.value || (restoring.value && changes.value.length && !acknowledged.value)) return
  const saved = restoring.value ? candidate : { ...current.value, ...fields(candidate) }
  const next = { ...saved, revision: current.value.revision + 1 }
  baseline.value = next
  emit('save', next)
  draft.value = { ...next }
  notice.value = '已' + (restoring.value ? '恢复为' : '保存为') + '样例修订 ' + next.revision
  confirmation.value?.close()
  restoring.value = undefined
}
</script>

<template>
  <section class="preview-options" :aria-label="who + ' · ' + page">
    <small>{{ who }} · {{ editable ? '仅在本次原型中演示，不会更改实际权限。' : '只读样例，无法修改设置。' }}</small>
    <dl v-if="page === '基础与模型'">
      <dt>助手</dt><dd>{{ who }}</dd>
      <dt>模型</dt><dd>本地模拟</dd>
      <dt>工程</dt><dd>{{ project }}</dd>
    </dl>
    <dl v-else-if="page === controls.effectiveContext">
      <dt>当前工程</dt><dd>{{ project }}</dd>
      <dt>委派策略</dt><dd>{{ policy(current) }}</dd>
      <template v-if="current.outbound && current.targets"><dt>可委派给</dt><dd>{{ current.targets }}</dd></template>
      <dt>控制上限</dt><dd>{{ current.desktop }}</dd>
      <dt>记忆</dt><dd>{{ current.memory ? '已启用' : '已暂停' }}</dd>
      <dt>本轮边界</dt><dd>以上为已保存的配置，不含草稿。实际执行仍受工程和话题授权限制。</dd>
    </dl>
    <template v-else-if="page === controls.history">
      <p>当前修订 {{ current.revision }} · 最多保留 20 条快照</p>
      <div v-for="item in versions.slice(1)" :key="item.revision" class="snapshot">
        <b>修订 {{ item.revision }}</b>
        <span>{{ policy(item) }} · {{ item.desktop }}</span>
        <Button variant="outline" size="sm" :disabled="!editable" @click="preview(item)">恢复此版本</Button>
      </div>
      <dialog ref="confirmation" class="b20-confirm" aria-label="核对恢复内容" @close="restoring=undefined"
        @keydown.esc.stop.prevent="confirmation?.close()">
        <template v-if="restoring">
          <b>核对恢复内容</b>
          <p>目标快照 · 修订 {{ restoring.revision }}<br />{{ policy(restoring) }} · {{ restoring.desktop }}</p>
          <small>会先留存当前配置，已完成的任务和历史记录保持不变。</small>
          <div v-if="changes.length" class="scope-change">
            <b>恢复将扩大权限或范围</b>
            <ul><li v-for="line in changes" :key="line">{{ line }}</li></ul>
            <label><Checkbox v-model="acknowledged" />我已核对以上变化并同意扩大范围</label>
          </div>
          <div class="actions">
            <Button variant="outline" size="sm" @click="confirmation?.close()">取消</Button>
            <Button size="sm" :disabled="!editable || (!!changes.length && !acknowledged)" @click="save(restoring)">确认恢复</Button>
          </div>
        </template>
      </dialog>
    </template>
    <template v-else>
      <fieldset :disabled="!editable">
        <template v-if="page === controls.delegation">
          <p>接受委派时沿用来源会话或频道话题的任务权限。</p>
          <label><Checkbox v-model="draft.inbound" />允许被其他助手委派</label>
          <label><Checkbox v-model="draft.outbound" />允许主动委派其他助手</label>
          <template v-if="draft.outbound">
            <label for="assistant-target">可委派目标范围</label>
            <select id="assistant-target" v-model="draft.targets">
              <option value="">所有可用助手</option>
              <option v-for="name in assistants.filter(a => a !== who && a !== '未配置')" :key="name" :value="name">仅 {{ name }}</option>
            </select>
          </template>
        </template>
        <template v-else-if="page === controls.guiControl">
          <legend>助手控制权限</legend>
          <label v-for="level in levels" :key="level">
            <input v-model="draft.desktop" type="radio" name="assistant-desktop" :value="level" />{{ level }}
          </label>
          <details v-if="draft.desktop.startsWith('G2') || draft.desktop.startsWith('G3')" :open="!!pending?.draft.blocked">
            <summary>网站与浏览器配置</summary>
            <label for="blocked-sites">禁止访问的网站</label>
            <input id="blocked-sites" v-model="draft.blocked" type="text" placeholder="例如 example.org" />
          </details>
        </template>
        <label v-else><Checkbox v-model="draft.memory" />启用记忆</label>
      </fieldset>
      <p v-if="changed" role="alert">检测到新修订，重置后可核对最新设置。</p>
      <div class="actions">
        <Button size="sm" variant="outline" :disabled="(!dirty && !changed) || !editable" @click="reset">重置</Button>
        <Button size="sm" :disabled="!dirty || !editable || changed" @click="save(draft)">{{ page === controls.guiControl ? '保存桌面控制设置' : '保存设置' }}</Button>
      </div>
    </template>
    <small v-if="notice && !dirty" role="status">{{ notice }}</small>
  </section>
</template>

<style scoped>
.b20-confirm .actions { margin-top:16px; justify-content:flex-end; }
.scope-change { margin-top:10px; padding:10px; border-radius:8px; font-size:12px; background:color-mix(in srgb,var(--workbench-warning) 10%,transparent); }
.scope-change label { flex-wrap:nowrap; cursor:pointer; }
.scope-change ul { margin-block:5px; }
.preview-options, fieldset, .snapshot { display:grid; gap:12px; grid-template-columns:minmax(0,1fr); min-width:0; }
.preview-options { color:var(--foreground); line-height:1.6; font-size:13px; overflow-wrap:anywhere; }
small, dt { color:var(--workbench-secondary); font-size:12px; }
label, .actions { display:flex; align-items:center; gap:9px; min-height:32px; flex-wrap:wrap; }
summary { cursor:pointer; padding-block:8px; border-top:1px solid var(--border); }
input[type=text], select { width:100%; min-width:0; min-height:34px; padding:6px 9px; border:1px solid var(--border); border-radius:6px; background:var(--background); }
input[type=radio] { accent-color:var(--primary); }
.snapshot, dl { padding:12px; border:1px solid var(--border); border-radius:10px; }
dl { display:grid; grid-template-columns:auto minmax(0,1fr); gap:10px 14px; }
button { justify-self:start; }
small[role=status] { color:var(--primary); }
</style>
