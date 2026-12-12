<script setup lang="ts">
import { computed, nextTick, onScopeDispose, shallowRef, watch, type Component } from 'vue'
import {
  ArrowRight,
  Ban,
  CheckCircle2,
  FileCode2,
  GitBranchPlus,
  LoaderCircle,
  ShieldAlert,
  Square,
  Target,
  Waypoints,
} from '@lucide/vue'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { errorMessage } from '@/services/workbench'
import {
  getHandoffEvidence,
  type HandoffEvidence,
  type BotConversationView,
  type BotHandoffSections,
} from '@/services/workbench-bots'
import { useHandoffReview } from '../hooks/useHandoffReview'

const props = defineProps<{
  view: BotConversationView
  active: boolean
  limited: boolean
  targetId?: string
  matters: Array<{ id: string; goal: string }>
  currentMatter?: string | null
  saveDraft: (id: string) => Promise<boolean>
}>()
const open = defineModel<boolean>('open', { required: true })
const emit = defineEmits<{ updated: [id: string]; openedNewConversation: [id: string]; busy: [value: boolean] }>()
const cid = props.view.conversation.id
const {
  ready,
  blocked,
  drafting,
  draft,
  sections,
  review,
  note,
  needsNote,
  error,
  notice,
  busy,
  disabled,
  pending,
  generate,
  confirm,
  reconcile,
  stop,
  discard,
} = useHandoffReview(
  props,
  () => emit('updated', cid),
  (id) => {
    open.value = false
    emit('openedNewConversation', id)
  },
)
if (pending.value) open.value = true
watch(drafting, (value) => emit('busy', value), { immediate: true })
onScopeDispose(() => emit('busy', false))
const coverage = computed(() => draft.value?.coverage)
const selected = shallowRef<string>()
const choices = computed(() => [
  ...new Set(
    props.view.rounds
      .filter((r) => !r.bot.delegation && !r.bot.delegationWakeup && !r.bot.matterContinuation?.expertId)
      .map((r) => r.bot.matterId || '-'),
  ),
])
watch(
  [open, () => props.currentMatter],
  () => {
    selected.value = choices.value.length === 1 ? choices.value[0] : props.currentMatter || undefined
  },
  { immediate: true },
)
function matterLabel(id: string) {
  if (id === '-') return '普通对话'
  return (props.matters.find((m) => m.id === id)?.goal || '原事项') + ' · ' + id.slice(-8)
}
function start(manual: boolean) {
  if (!selected.value && choices.value.length > 1) return
  void generate(manual, selected.value === '-' ? null : selected.value)
}

const fieldDefs: Array<{ key: keyof BotHandoffSections; label: string; icon: Component; hint: string }> = [
  { key: 'goalAndStage', label: '任务目标与当前阶段', icon: Target, hint: '明确交接终点与当前进展' },
  { key: 'confirmedDecisions', label: '已确认的业务决策与口径', icon: CheckCircle2, hint: '新会话须直接沿用的共识' },
  { key: 'filesAndState', label: '涉及文件路径与当前状态', icon: FileCode2, hint: '关键文件、分支与修改现状' },
  { key: 'excludedAttempts', label: '已尝试并排除的方案及原因', icon: Ban, hint: '避免新会话重复踩坑' },
  { key: 'pendingConstraints', label: '必须保留的未决约束与红线', icon: ShieldAlert, hint: '合规、安全与架构边界' },
  { key: 'nextSteps', label: '推荐的下一步动作', icon: Waypoints, hint: '写明下一步，涉及操作时重新核权' },
]

const evidence = shallowRef<HandoffEvidence>()
const inspecting = shallowRef('')
const evidenceError = shallowRef('')
let trigger: HTMLElement | null = null
async function inspect(id: string, event: Event) {
  if (!ready.value || !draft.value) return
  trigger = event.currentTarget as HTMLElement
  inspecting.value = id
  evidence.value = undefined
  evidenceError.value = ''
  try {
    const detail = await getHandoffEvidence(draft.value.id, id)
    if (inspecting.value === id && ready.value) evidence.value = detail
  } catch (cause) {
    if (inspecting.value === id) evidenceError.value = errorMessage(cause)
  }
}
function leaveEvidence() {
  inspecting.value = ''
  evidence.value = undefined
  void nextTick(() => trigger?.focus())
}
watch([ready, open], () => {
  if (!ready.value || !open.value) leaveEvidence()
})
const conflict = computed(() => coverage.value?.sources.some((s) => s.conflict))
function decide(value: (typeof outcomes)[number]['value']) {
  review.value = value
  note.value = ''
}
function openRelated(id: string) {
  open.value = false
  emit('openedNewConversation', id)
}
const outcomes = [
  { value: 'verified', label: '已核对，无关键冲突' },
  { value: 'resolved', label: '已解决冲突' },
  { value: 'excluded', label: '排除部分工作' },
] as const
const lengthOf = (value: string) => [...value.trim()].length
const missingField = computed(() =>
  fieldDefs.find((f) => f.key !== 'excludedAttempts' && !sections.value[f.key].trim()),
)
const fieldError = computed(() => fieldDefs.find((f) => lengthOf(sections.value[f.key]) > 2500))
</script>

<template>
  <Dialog v-model:open="open">
    <DialogContent
      class="max-h-[90dvh] gap-0 overflow-hidden p-0 sm:max-w-3xl grid-rows-[auto_minmax(0,1fr)_auto]"
      data-a2ui-surface="handoff"
    >
      <DialogHeader class="border-b px-5 py-4 pr-10 text-left">
        <DialogTitle class="flex items-center gap-2 text-base"
          ><GitBranchPlus class="size-4 text-primary" />{{ ready ? '审阅交接摘要' : '整理交接' }}</DialogTitle
        >
        <DialogDescription class="truncate text-xs"
          >{{ view.conversation.title }} · 只在确认后创建关联新话题，不继承批准或发送草稿</DialogDescription
        >
      </DialogHeader>
      <div class="min-w-0 space-y-3 overflow-y-auto px-5 py-4 text-xs leading-relaxed">
        <p v-if="blocked" role="alert">来源已失效，请新建干净话题。已撤回的内容无法重新使用。</p>
        <div v-else-if="pending" class="space-y-2">
          <strong>确认结果待核对</strong>
          <p>只查询这次确认是否受理，不会再次创建话题。</p>
          <Button size="sm" :disabled="busy" @click="reconcile">核对原请求</Button>
        </div>
        <p v-else-if="active" role="status">
          请先返回原话题处理运行中的轮次、答复、待批准操作或未结事项。待审稿仍保留。
        </p>
        <div v-else-if="drafting" class="flex flex-wrap items-center gap-2">
          <LoaderCircle class="size-4 animate-spin text-primary" />正在整理本话题，仅读取允许的记录…
          <Button v-if="draft?.status === 'handoffDrafting'" variant="outline" size="sm" :disabled="busy" @click="stop"
            ><Square class="size-3" />停止生成</Button
          >
        </div>
        <p
          v-else-if="!targetId || (ready && draft?.targetAssistantId && draft.targetAssistantId !== targetId)"
          role="alert"
        >
          请返回话题核对接手助手。原稿已保留，恢复原目标后可继续审阅。
          <Button v-if="ready" variant="ghost" size="sm" :disabled="disabled" @click="discard">放弃原稿</Button>
        </p>
        <template v-else-if="ready && draft">
          <div class="space-y-2 rounded-lg bg-muted/60 p-3">
            <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
              <strong>{{
                draft.hostUsed === 'manual' ? '事实预填 · 未调用模型' : (draft.hostUsed || '模型') + ' · 只读整理'
              }}</strong>
              <span>{{ matterLabel(coverage?.matterId || '-') }} · 截至本话题第 {{ draft.sourceRoundCount }} 轮</span>
            </div>
            <p v-if="coverage">
              本次 {{ coverage.total }} 轮 · 摘录 {{ coverage.partial }} 轮 · 未纳入 {{ coverage.omitted }} 轮{{
                coverage.inherited ? ' · 含上次交接' : ''
              }}。点轮次核对依据，回执仅代表当时状态。
            </p>
            <div class="flex max-h-24 flex-wrap gap-1 overflow-y-auto">
              <Button
                v-for="s in coverage?.sources"
                :key="s.id"
                size="sm"
                variant="outline"
                class="h-6 px-2 text-xs"
                @click="inspect(s.id, $event)"
                >第 {{ s.number }} 轮{{ s.kind === 'excerpt' ? ' · 摘录' : s.kind === 'omitted' ? ' · 未纳入' : ''
                }}{{ s.hasFiles ? ' · 文件' : ''
                }}{{ s.supersededBy ? ' · 答复已由第 ' + s.supersededBy + ' 轮修订' : ''
                }}{{ s.suggestedRevision ? ' · 请与第 ' + s.suggestedRevision + ' 轮对照' : ''
                }}{{ s.conflict ? ' · 待裁决' : '' }}</Button
              >
            </div>
            <p v-if="conflict" role="alert">
              来源之间可能有冲突。请打开标有“待裁决”的依据，并写明采用的规则或排除范围。
            </p>
            <details v-if="coverage?.inherited && view.conversation.handoffSummary">
              <summary class="cursor-pointer">查看上次确认内容</summary>
              <p class="whitespace-pre-wrap break-words">{{ view.conversation.handoffSummary }}</p>
            </details>
          </div>
          <p class="text-muted-foreground">
            请补齐空白栏，无相关内容可填“无”。旧决定已被修改时，写明最终口径。缺失的无关材料请在约束中注明。
          </p>
          <div class="grid gap-x-4 gap-y-3 sm:grid-cols-2">
            <div v-for="(field, idx) in fieldDefs" :key="field.key" class="min-w-0 space-y-1.5">
              <Label :for="'handoff-' + field.key" class="flex items-center gap-1.5 text-xs">
                <component :is="field.icon" class="size-3.5 text-primary" />{{ idx + 1 }}. {{ field.label }}
                <span v-if="draft.sections[field.key] !== sections[field.key]" class="ml-auto text-primary"
                  >已编辑</span
                >
              </Label>
              <Textarea
                :id="'handoff-' + field.key"
                v-model="sections[field.key]"
                :rows="3"
                class="min-h-20 text-sm leading-5"
                :placeholder="field.hint"
                :disabled="disabled"
                :aria-invalid="lengthOf(sections[field.key]) > 2500"
              />
              <span v-if="lengthOf(sections[field.key]) > 2300" class="text-muted-foreground"
                >{{ lengthOf(sections[field.key]) }} / 2500 字</span
              >
            </div>
          </div>
          <fieldset class="space-y-2 border-t pt-2">
            <legend class="pr-2 font-medium">核对决定、回执和缺口</legend>
            <div class="flex flex-wrap gap-1.5">
              <Button
                v-for="option in outcomes"
                :key="option.value"
                size="sm"
                :variant="review === option.value ? 'default' : 'outline'"
                :disabled="disabled || (option.value === 'verified' && conflict)"
                :aria-pressed="review === option.value"
                @click="decide(option.value)"
                >{{ option.label }}</Button
              >
            </div>
            <Textarea
              v-if="needsNote"
              v-model="note"
              :disabled="disabled"
              aria-label="处理结论"
              class="min-h-16"
              :placeholder="
                review === 'excluded' ? '写明不再执行的部分，将追加到第 5 栏' : '写明最终采用的规则，将追加到第 5 栏'
              "
            />
            <p class="text-muted-foreground">每栏最多 2,500 字，含标题合计最多 8,000 字。改动六栏后请重新核对。</p>
          </fieldset>
        </template>
        <template v-else>
          <p v-if="draft?.status === 'handoffStaleRegular'" role="alert">
            原稿截至第 {{ draft.sourceRoundCount }} 轮。{{ draft.staleReason || '原话题有更新，请重新整理。' }}
          </p>
          <p
            v-if="draft?.status === 'confirmed' && draft.confirmedConversationId"
            class="flex flex-wrap items-center gap-2"
          >
            上次交接已完成
            <Button
              size="sm"
              variant="link"
              @click="openRelated(draft.confirmedConversationId)"
              >查看关联话题</Button
            >
          </p>
          <div v-if="choices.length > 1" class="space-y-2">
            <Label for="handoff-scope">本次只带一个事项的共享记录</Label>
            <Select v-model="selected">
              <SelectTrigger id="handoff-scope" class="w-full"><SelectValue placeholder="选择事项" /></SelectTrigger>
              <SelectContent
                ><SelectItem v-for="id in choices" :key="id" :value="id">{{
                  matterLabel(id)
                }}</SelectItem></SelectContent
              >
            </Select>
          </div>
          <p v-if="limited">MiniMax 无法核验受控摘要。可从答复和回执预填事实，再由你补齐六栏。</p>
          <p v-else>
            模型整理会把所选范围的对话、答复、文件回执和适用的交接摘要交给当前宿主，不使用工具。事实预填不调用模型，无法核实的内容留空。
          </p>
          <div v-if="!view.conversation.archived" class="flex flex-wrap gap-2">
            <Button
              v-if="!limited"
              size="sm"
              :disabled="disabled || (!selected && choices.length > 1)"
              @click="start(false)"
              >模型整理</Button
            >
            <Button
              size="sm"
              :variant="limited ? 'default' : 'outline'"
              :disabled="disabled || (!selected && choices.length > 1)"
              @click="start(true)"
              >事实预填 · 不调用模型</Button
            >
            <Button
              v-if="draft?.status === 'handoffStaleRegular'"
              size="sm"
              variant="ghost"
              :disabled="disabled"
              @click="discard"
              >放弃旧稿</Button
            >
          </div>
        </template>
        <p v-if="notice" role="status">{{ notice }}</p>
      </div>
      <DialogFooter class="flex-wrap items-center border-t px-5 py-3">
        <p v-if="error || (ready && fieldError)" class="mr-auto flex-1 text-xs text-destructive" role="alert">
          {{ error || fieldError?.label + '超过 2500 字' }}
        </p>
        <span v-else-if="ready && missingField && !pending && !active" class="mr-auto text-xs text-muted-foreground"
          >请补齐{{ missingField.label }}</span
        >
        <Button v-if="ready && !pending && !active" variant="ghost" size="sm" :disabled="disabled" @click="discard"
          >放弃交接</Button
        >
        <Button variant="outline" size="sm" :disabled="busy" @click="open = false">返回原话题</Button>
        <Button
          v-if="ready && !pending && !active"
          size="sm"
          :disabled="disabled || !!fieldError || !!missingField || !review || (needsNote && !note.trim())"
          @click="confirm"
        >
          确认并开关联新话题 <ArrowRight class="size-3.5" />
        </Button>
      </DialogFooter>
      <Dialog :open="!!inspecting" @update:open="(value) => !value && leaveEvidence()">
        <DialogContent class="max-h-[82dvh] overflow-y-auto sm:max-w-xl" @close-auto-focus.prevent="trigger?.focus()">
          <DialogHeader
            ><DialogTitle>原轮依据{{ evidence ? ' · 第 ' + evidence.number + ' 轮' : '' }}</DialogTitle>
            <DialogDescription>仅供核对，未重新执行原操作。</DialogDescription>
          </DialogHeader>
          <div v-if="evidence" class="space-y-3 whitespace-pre-wrap break-words text-sm leading-relaxed">
            <div>
              <strong>用户原话</strong>
              <p>{{ evidence.user }}</p>
            </div>
            <div v-if="evidence.decisions.length">
              <strong>有效答复</strong>
              <p>{{ evidence.decisions.join('\n') }}</p>
            </div>
            <div>
              <strong>{{ evidence.assistant }}答复</strong>
              <p>{{ evidence.reply || '无可核对正文' }}</p>
            </div>
            <div>
              <strong>当时的执行回执</strong>
              <p>{{ evidence.receipt }}</p>
            </div>
          </div>
          <p v-else role="status">{{ evidenceError || '正在核对来源…' }}</p>
          <DialogFooter><Button size="sm" @click="leaveEvidence">返回编辑</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </DialogContent>
  </Dialog>
</template>
