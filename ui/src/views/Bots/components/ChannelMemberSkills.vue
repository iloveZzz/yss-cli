<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { RotateCcw, ChevronDown } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { apiRequest, errorMessage } from '@/services/workbench'
import type { ChannelSkillNeed } from '../hooks/useChannelRoster'

type Skill = { name: string; state: string; active: boolean; assignable: boolean; source?: string; fingerprint?: string; manualOnly: boolean; extra: boolean }
type Member = { id: string; profile: string; name: string; projectName: string; scope: string; projectSource: string; reason: string;
  skills: Skill[]; preview: boolean; inheritedPreview: boolean; previewRole: boolean; gui: string }
type Result = { digest: string; unavailable?: string; independent: boolean; members: Member[]; batches: { id: string; at: string; count: number; changes: { member:string; name:string; source?:string }[] }[] }
const props = defineProps<{ channelId: string; conversationId: string; needs?: ChannelSkillNeed[]; resumeId?: string; resumeMember?: string; resumeProject?: string }>()
const emit = defineEmits<{ applied: [resumeId?: string] }>()
const opened = defineModel<boolean>({ required: true })
const result = shallowRef<Result>()
const selection = ref<Record<string, string[]>>({})
const grants = ref<Record<string, boolean>>({})
const busy = ref(false)
const failure = ref('')
const undo = ref('')
const note = ref('')
let requestId = 0

function request<T>(body: Record<string,unknown>) {
  return apiRequest<T>('/api/bots/channels/' + encodeURIComponent(props.channelId) + '/member-skills', {
    body: { conversationId: props.conversationId, ...body },
  })
}
function candidates(row: Member) { return row.skills.filter(s => s.assignable).map(s => s.name) }
const rows = computed(() => result.value?.members ?? [])
const choices = computed(() => rows.value.filter(m => !!m.scope).map(m => ({
  id: m.id, names: selection.value[m.id] ?? [],
  ...(grants.value[m.id] !== m.preview ? { preview: grants.value[m.id] } : {}),
})).filter(m => m.names.length || m.preview !== undefined))
const total = computed(() => choices.value.reduce((sum, m) => sum + m.names.length, 0))
const permissionCount = computed(() => choices.value.filter(m => m.preview !== undefined).length)
function toggleAll() {
  const clear = total.value > 0
  for (const row of rows.value) selection.value[row.id] = clear ? [] : candidates(row)
}
function toggle(row: Member, name: string, checked: boolean) {
  const names = new Set(selection.value[row.id])
  if (checked) names.add(name)
  else names.delete(name)
  selection.value[row.id] = [...names]
}
async function load() {
  const seq = ++requestId
  busy.value = true
  failure.value = ''
  undo.value = ''
  result.value = undefined
  try {
    const next = await request<Result>({ action: 'preview' })
    if (seq !== requestId) return
    // An intake can request only named missing skills on the displayed
    // project. Never fall back to the full channel when that project changed.
    if (props.needs) {
      const needs = props.needs
      next.members = next.members.flatMap(member => {
        const need = needs.find(n => n.id === member.id && n.projectId === member.scope)
        return need ? [{ ...member, skills: member.skills.filter(s => need.names.includes(s.name)) }] : []
      })
      if (next.members.length !== needs.length) {
        failure.value = '成员或工程已变化，请回到原消息核对。'
        return
      }
    }
    selection.value = Object.fromEntries(next.members.map(m => [m.id, candidates(m)]))
    grants.value = Object.fromEntries(next.members.map(m => [m.id, m.preview]))
    result.value = next
  } catch (err) { if (seq === requestId) failure.value = errorMessage(err) }
  finally { if (seq === requestId) busy.value = false }
}
async function apply(resume = false) {
  if (!result.value || busy.value) return
  const seq = ++requestId
  busy.value = true
  failure.value = ''
  const resumeId = resume ? props.resumeId : undefined
  try {
    const response = await request<{ changed: number; skipped: number; previewChanges: number }>({
      action: undo.value ? 'undo' : 'apply', digest: result.value.digest,
      ...(undo.value ? { batchId: undo.value } : { choices: choices.value }),
    })
    if (seq !== requestId) return
    note.value = (undo.value ? '已撤销 ' : '已补齐 ') + response.changed + ' 项技能'
      + (response.previewChanges ? '，已调整 ' + response.previewChanges + ' 位成员的预览授权' : '')
      + (response.skipped ? '，跳过 ' + response.skipped + ' 个已变化项' : '')
    emit('applied',resumeId)
    if (resumeId || (props.needs && response.changed && !response.skipped)) opened.value = false
    else await load()
  } catch (err) { if (seq === requestId) failure.value = errorMessage(err) }
  finally { if (seq === requestId) busy.value = false }
}
watch([opened, () => props.conversationId], ([isOpen]) => {
  requestId++
  note.value = ''
  if (isOpen) void load()
}, { immediate:true })
</script>

<template>
  <Dialog v-model:open="opened">
    <DialogContent class="member-skill-dialog sm:max-w-3xl">
      <DialogHeader>
        <DialogTitle>{{ needs ? '检查本次所需技能' : '检查与补齐成员技能' }}</DialogTitle>
        <DialogDescription v-if="needs">只补齐本次任务在当前频道缺少的技能。补齐后回到原消息，不会自动派工。</DialogDescription>
        <DialogDescription v-else>按成员负责的工程对照 CLI 默认选择。仅修改当前频道，保留私聊、其他频道、自定义来源和已停用项。</DialogDescription>
      </DialogHeader>
      <div class="member-scroll">
        <p v-if="busy && !result" role="status">正在核对成员、工程和技能来源…</p>
        <p v-if="note" role="status" class="text-primary">{{ note }}</p>
        <p v-if="failure" role="alert" class="text-destructive">{{ failure }}
          <Button size="sm" variant="outline" :disabled="busy" @click="load">重新检查</Button>
        </p>
        <template v-if="result">
          <p v-if="result.unavailable" role="alert" class="warning-text">{{ result.unavailable }}
            <Button size="sm" variant="outline" :disabled="busy" @click="load">重新检查</Button>
          </p>
          <p v-if="result.independent" class="text-muted-foreground">当前频道使用独立组合，会整体替换成员技能。切换为跟随成员后才能补齐。</p>
          <p v-if="!needs && !result.independent" class="summary">
            <span>{{ rows.length }} 位成员 · 已选 {{ total }} 项</span>
            <Button variant="ghost" size="sm" :disabled="busy" @click="toggleAll">{{ total ? '清空选择' : '选择全部缺项' }}</Button>
          </p>
          <details v-for="m in rows" :key="m.id" class="member" :open="!!needs">
            <summary>
              <span><b>{{ m.name }}</b><small>{{ m.projectSource }} {{ m.projectName }}</small></span>
              <span class="counts">自动 {{ m.skills.filter(s => s.active && !s.manualOnly).length }} · 手选 {{ m.skills.filter(s => s.active && s.manualOnly).length }}
                <strong v-if="candidates(m).length"> 可补 {{ candidates(m).length }}</strong>
              </span>
              <ChevronDown :size="16" />
            </summary>
            <p v-if="m.reason" class="text-muted-foreground">{{ m.reason }}</p>
            <p v-if="m.profile === 'custom' && !m.skills.length" class="text-muted-foreground">自定义角色无 CLI 默认技能。专职协调员可以调用频道成员。</p>
            <p v-if="needs && !m.skills.length" class="text-muted-foreground">当前工程没有对应的默认技能来源，请在频道设置中核对。</p>
            <template v-if="!needs && candidates(m).length">
              <label class="choice">
                <Checkbox :model-value="selection[m.id]?.length === candidates(m).length" :disabled="busy"
                  @update:model-value="selection[m.id] = $event === true ? candidates(m) : []" />
                选择本成员全部缺项
              </label>
            </template>
            <label v-for="s in m.skills" :key="s.name" class="skill">
              <Checkbox v-if="s.assignable" :disabled="busy" :model-value="selection[m.id]?.includes(s.name)"
                @update:model-value="toggle(m, s.name, $event === true)" />
              <span v-else />
              <span>{{ s.name }}<small v-if="s.source" :title="s.fingerprint">{{ s.source }} · {{ s.fingerprint?.slice(0,8) }}</small></span>
              <span :class="s.assignable ? 'text-primary' : 'text-muted-foreground'">{{ s.manualOnly ? '仅手选 · ' : '' }}{{ s.state }}</span>
            </label>
          </details>
          <section v-if="!needs" class="preview">
            <b>允许预览绑定工程内的本地静态原型</b>
            <small>独立授权给选定成员和工程。仍受当前会话、目录范围和浏览器级别限制。取消频道授权不改变助手已有权限。</small>
            <label v-for="m in rows.filter(m => m.previewRole)" :key="m.id" class="choice">
              <Checkbox :model-value="grants[m.id] === true" :disabled="busy || !m.scope || (!!m.reason && !m.preview)"
                @update:model-value="grants[m.id] = $event === true" />
              {{ m.name }} · {{ m.projectName || '未绑定' }} · {{ m.gui }}
              <span v-if="m.inheritedPreview" class="text-muted-foreground">助手自身已允许</span>
            </label>
          </section>
          <details v-if="!needs && result.batches.length && !result.independent && !result.unavailable">
            <summary>最近补齐记录 · 仅撤销仍匹配的技能，预览授权单独调整</summary>
            <div v-for="batch in result.batches" :key="batch.id" class="summary">
              <details><summary>{{ new Date(batch.at).toLocaleString() }} · 本工程 {{ batch.changes.length }} / {{ batch.count }} 项</summary>
                <p v-for="change in batch.changes" :key="change.member + change.name" class="break-all text-xs">
                  {{ rows.find(r => r.id === change.member)?.name }} · 新增 {{ change.source || change.name }}
                </p>
              </details>
              <Button size="sm" variant="ghost" :disabled="busy || !batch.changes.length" @click="undo = undo === batch.id ? '' : batch.id">
                <RotateCcw :size="14" /> {{ undo === batch.id ? '取消撤销' : '撤销这批' }}
              </Button>
            </div>
          </details>
        </template>
      </div>
      <DialogFooter class="flex-wrap">
        <Button variant="outline" :disabled="busy" @click="opened = false">关闭</Button>
        <Button v-if="undo" variant="destructive" :disabled="busy || !!failure" @click="apply()">确认撤销该批技能</Button>
        <template v-else>
          <Button :disabled="busy || !choices.length || !!failure" @click="apply()">应用 {{ total }} 项技能<template v-if="!needs"> · {{ permissionCount }} 项授权调整</template></Button>
          <Button v-if="resumeId && choices.some(m => m.id === resumeMember && m.preview) && rows.some(m => m.id === resumeMember && m.scope === resumeProject)" :disabled="busy || !!failure" @click="apply(true)">应用并继续原型验证</Button>
        </template>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>

<style scoped>
:global(.member-skill-dialog[data-slot='dialog-content']) {
  display:flex;
  flex-direction:column;
  height:min(600px, 88dvh);
  gap:14px;
}
.member-scroll { flex:1; overflow:auto; scrollbar-gutter:stable; min-height:0; font-size:13px; padding-right:6px; }
.member-scroll details { border-bottom:1px solid var(--border); padding:8px 0; }
.member-scroll summary, .summary, .choice { display:flex; align-items:center; gap:9px; }
.member-scroll summary { list-style:none; cursor:pointer; min-height:32px; }
.member-scroll summary::-webkit-details-marker { display:none; }
.member-scroll summary .counts { margin-left:auto; text-align:right; font-size:12px; }
.member-scroll summary strong { color:var(--primary); }
.member-scroll small { display:block; font-size:12px; color:var(--muted-foreground); overflow-wrap:anywhere; }
.summary { justify-content:space-between; }
.choice { margin:8px 0; }
.skill { display:grid; grid-template-columns:16px 1fr minmax(76px,32%); gap:9px; align-items:center; padding:6px 0; overflow-wrap:anywhere; }
.skill span:last-child { text-align:right; font-size:12px; }
.preview { padding:14px 0 6px; }
</style>
