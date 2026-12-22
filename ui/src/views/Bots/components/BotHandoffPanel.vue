<script setup lang="ts">
import { computed, nextTick, onScopeDispose, shallowRef, watch } from 'vue'
import {
  ArrowRight, BookOpen, CircleAlert, GitBranchPlus, LoaderCircle, PencilLine, ShieldCheck, Square,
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
import { Textarea } from '@/components/ui/textarea'
import { errorMessage } from '@/services/workbench'
import {
  getHandoffEvidence,
  type HandoffEvidence,
  type BotConversationView,
} from '@/services/workbench-bots'
import type { HandoffConflicts,HandoffMode } from '@yss/protocol/contracts/bot-handoff'
import { fields } from '../hooks/handoff-form'
import { useHandoffReview } from '../hooks/useHandoffReview'

const props = defineProps<{
  view: BotConversationView
  active: boolean
  limited: boolean
  factsOnly?: boolean
  targetId?: string
  saveDraft: (id: string) => Promise<boolean>
}>()
const open = defineModel<boolean>('open', { required: true })
const emit = defineEmits<{ updated: [id: string, draft:BotConversationView['handoffDraft']]; openedNewConversation: [id: string]; busy: [value: boolean] }>()
const cid = props.view.conversation.id
const {
  ready, reload, progress, phase, reusable, confirmedId, v2, checked, flush, previousRemark, saveError, saving, dirty,
  conflicts, hasConflicts, resolve, snapshot,
  blocked,
  drafting, completing, progressive,
  draft,
  sections,
  form,
  rule,
  outcome,
  note,
  remark,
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
  (value) => emit('updated', cid, value),
  (id) => {
    open.value = false
    emit('openedNewConversation', id)
  },
)
if (pending.value) open.value = true
watch(drafting, (value) => emit('busy', value), { immediate: true })
onScopeDispose(() => emit('busy', false))
const coverage = computed(() => draft.value?.coverage)
const scopes = computed(()=>[...new Set(props.view.rounds.map(r=>r.bot.matterId ?? ''))])
const selection = shallowRef<string>()
const selectedScope = computed(()=>selection.value ?? (scopes.value.length === 1 ? scopes.value[0] : undefined))
const related = computed(()=>v2.value ? confirmedId.value : draft.value?.confirmedConversationId)
const canSelect = computed(()=>scopes.value.length <= 1 || selectedScope.value !== undefined)
function start(mode:HandoffMode) {
  const matter = stale.value || mode === 'incremental' || mode === 'reuse' ? coverage.value?.matterId : selectedScope.value
  void generate(mode,matter || null)
}
const showPrevious = shallowRef(false)
function inheritRemark() {
  if (remark.value && !showPrevious.value) { showPrevious.value=true; return }
  remark.value=previousRemark.value
  showPrevious.value=false
}
const conflictList = computed(()=>Object.keys(conflicts.value) as Array<keyof HandoffConflicts>)
function conflictName(key:keyof HandoffConflicts) {
  return fields.find(f=>f[0]===key)?.[1] ?? ({remark:'备注',note:'处理结论',outcome:'处理方式',rule:'手机号规则'} as Record<string,string>)[key]
}
function mine(key:keyof HandoffConflicts) {
  if (key === 'remark') return remark.value
  if (key === 'note') return note.value
  if (key === 'rule') return rule.value
  if (key === 'outcome') return outcome.value
  return sections.value[key]
}
async function changeOpen(value:boolean) {
  if (value || !busy.value && await flush()) open.value=value
}
watch(open,value=>{
  showPrevious.value=false
  if (value && !drafting.value) void reload({
    factsOnly: !!props.factsOnly || props.limited, stillOpen: () => open.value,
  })
  if (!value) void flush()
},{immediate:true})


const evidence = shallowRef<HandoffEvidence>()
const inspecting = shallowRef('')
const evidenceError = shallowRef('')
let trigger: HTMLElement | null = null
let evidenceRequest = 0
async function inspect(id: string, event: Event) {
  if (!open.value || !reviewing.value || !draft.value) return
  const request = ++evidenceRequest
  trigger = event.currentTarget as HTMLElement
  inspecting.value = id
  evidence.value = undefined
  evidenceError.value = ''
  try {
    const detail = await getHandoffEvidence(draft.value.id, id)
    if (request === evidenceRequest && reviewing.value) evidence.value = detail
  } catch (cause) {
    if (request === evidenceRequest && reviewing.value) evidenceError.value = errorMessage(cause)
  }
}
function leaveEvidence() {
  evidenceRequest++
  inspecting.value = ''
}
function releaseEvidence() {
  if (inspecting.value) return
  evidence.value = undefined
  evidenceError.value = ''
}
const expanded = shallowRef(false)
const sourcesOpen = shallowRef(false)
const discardOpen = shallowRef(false)
const sourceButton = shallowRef<HTMLButtonElement>()
const discardButton = shallowRef<HTMLButtonElement>()
const phone = computed(() => coverage.value?.phoneChoice)
const sourceCount = computed(() => coverage.value?.sources.filter(s => s.kind !== 'omitted').length ?? 0)
const manual = computed(() => draft.value?.hostUsed === 'manual')
const canIncrement = computed(() => {
  const count = draft.value?.sourceRoundCount
  const scope = coverage.value
  if (!v2.value || props.limited || manual.value || count === undefined || !scope || scope.omitted ||
      scope.sources.some(source => source.conflict) || !draft.value?.sourceDigest) return false
  if (draft.value.status === 'confirmed' && selectedScope.value !== undefined &&
      selectedScope.value !== (scope.matterId ?? '')) return false
  return props.view.rounds.slice(count).some(round => (round.bot.matterId ?? null) === scope.matterId)
})
const elapsed = shallowRef(0)
watch([open, drafting, () => progress.value?.startedAt], ([visible, running, start], _, cleanup) => {
  elapsed.value = 0
  if (!visible || !running || !start) return
  const since = Date.parse(start)
  if (!Number.isFinite(since)) return
  const tick = () => { elapsed.value = Math.max(0, Math.floor((Date.now() - since) / 1000)) }
  tick()
  const timer = setInterval(tick, 1000)
  cleanup(() => clearInterval(timer))
}, { immediate: true })
const stale = computed(() => draft.value?.status === 'handoffStaleRegular')
const reviewing = computed(() => (ready.value || (v2.value && stale.value)) && !pending.value && !blocked.value && !props.active && !!props.targetId &&
  (!draft.value?.targetAssistantId || draft.value.targetAssistantId === props.targetId))
const showProgress = computed(() => /(?:\bspec\b|规格|进展|签收)/i.test([props.view.conversation.title, draft.value?.sections.goalAndStage].join(' ')))
const issue = computed(() => reviewing.value ? form.value.issue : undefined)

watch([open, reviewing, () => draft.value?.id, () => draft.value?.revision], () => {
  sourcesOpen.value = discardOpen.value = false
  if (!open.value || !reviewing.value) expanded.value = false
  else if (progressive.value) expanded.value = true
  leaveEvidence()
})
function inspectRound(number: number, event: Event) {
  const source = coverage.value?.sources.find(s => s.number === number)
  if (source) void inspect(source.id, event)
}
async function focusIssue() {
  const field = issue.value?.field
  if (!field) return
  if (field !== 'remark' && field !== 'resolution' && !(manual.value && field === 'nextSteps')) expanded.value = true
  await nextTick()
  document.getElementById('handoff-' + field)?.focus()
}
function requestDiscard(event: Event) {
  discardButton.value = event.currentTarget as HTMLButtonElement
  discardOpen.value = true
}
function showSources(event: Event) {
  sourceButton.value = event.currentTarget as HTMLButtonElement
  sourcesOpen.value = true
}
function openRelated(id: string) {
  open.value = false
  emit('openedNewConversation', id)
}
</script>

<template>
  <Dialog :open="open" @update:open="changeOpen">
    <DialogContent
      :class="{ 'h-[620px]':reviewing }" class="handoff-panel max-h-[90dvh] max-w-[min(528px,calc(100vw-24px))] grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden p-0 sm:max-w-[528px]"
      :show-close-button="!busy" @escape-key-down="busy && $event.preventDefault()" @interact-outside="busy && $event.preventDefault()"
      data-a2ui-surface="handoff"
    >
      <DialogHeader class="gap-1 border-b py-4 pr-10 pl-4 text-left sm:pl-5">
        <DialogTitle class="flex items-center gap-2 text-base"
          ><GitBranchPlus class="size-4 text-primary" />{{ completing ? '交接草稿' : drafting ? '正在整理交接' : stale ? '交接待更新' : reviewing ? '交接到新话题' : '整理交接' }}</DialogTitle
        >
        <DialogDescription class="text-xs leading-relaxed [overflow-wrap:anywhere]"
          ><template v-if="blocked">来源已失效</template><template v-else>{{ view.conversation.title }}<template v-if="coverage?.matterId"> · 历史记录 {{ coverage.matterId.slice(-8) }}</template><template v-if="drafting && progress"> · 整理至第 {{ progress.throughRound }} 轮</template><template v-else-if="draft?.sourceRoundCount"> · 截至第 {{ draft.sourceRoundCount }} 轮</template></template></DialogDescription
        >
      </DialogHeader>
      <div class="handoff-body min-w-0 space-y-3.5 overflow-y-auto p-4 text-xs leading-relaxed [overflow-wrap:anywhere] sm:px-5">
        <p v-if="blocked" role="alert">来源已失效，请新建干净话题。已撤回的内容无法重新使用。</p>
        <div v-else-if="pending" class="space-y-2">
          <strong>正在等待交接回执</strong>
          <p>只查询这次确认是否受理，不会再次创建话题。</p>
          <Button size="sm" :disabled="busy" @click="reconcile">核对原请求</Button>
        </div>
        <template v-else>
        <div v-if="drafting" class="flex flex-wrap items-center gap-2 rounded-md bg-muted px-3 py-2" role="status">
          <LoaderCircle class="size-4 animate-spin text-primary" />{{ phase }}
          <span v-if="elapsed" class="tabular-nums text-muted-foreground" aria-live="off">已用 {{ elapsed }} 秒</span>
          <Button v-if="progress || draft?.status === 'handoffDrafting'" variant="outline" size="sm" :disabled="busy" @click="stop">
            <Square class="size-3" />停止整理
          </Button>
          <p v-if="progress && view.rounds.length > progress.throughRound" class="basis-full text-muted-foreground">
            已有新消息。本次保留至第 {{ progress.throughRound }} 轮，稍后可按需更新。
          </p>
          <p v-else-if="completing" class="basis-full text-muted-foreground">事实已填至第 {{ progress?.throughRound }} 轮，可先编辑并确认交接。</p>
          <p v-else class="basis-full text-muted-foreground">可以关闭窗口继续对话，整理将在后台完成。</p>
        </div>
        <p v-if="active" role="status">本轮结束后可更新或确认交接。已有手稿会保留。</p>
        <p v-else-if="!checked" role="status">{{ error ? '交接记录暂不可用' : '正在读取本机交接记录…' }}</p>
        <p v-else-if="drafting && !reviewing" class="text-muted-foreground">本次只整理已选范围，确认后才会创建关联话题。</p>
        <p
          v-else-if="!targetId || ((ready || stale) && draft?.targetAssistantId && draft.targetAssistantId !== targetId)"
          role="alert"
        >
          请返回话题核对接手助手。原稿已保留，恢复原目标后可继续审阅。
          <Button v-if="ready || stale" variant="ghost" size="sm" :disabled="disabled || drafting" @click="requestDiscard">放弃原稿</Button>
        </p>
        <template v-else-if="reviewing && draft">
          <div v-if="stale && !drafting" class="space-y-2">
            <p>{{ draft.staleReason || '原话题有更新，已保留原稿。' }}</p>
            <div class="flex flex-wrap gap-1.5">
              <Button v-if="canIncrement" size="sm" :disabled="disabled || hasConflicts" @click="start(progressive ? 'auto' : 'incremental')">更新至第 {{ view.rounds.length }} 轮</Button>
              <Button v-if="!limited" variant="outline" size="sm" :disabled="disabled || hasConflicts" @click="start('model')">完整整理</Button>
              <Button variant="outline" size="sm" :disabled="disabled || hasConflicts" @click="start('facts')">更新事实</Button>
            </div>
          </div>
          <p v-if="progress?.summaryThroughRound && progress.summaryThroughRound < progress.throughRound" class="text-muted-foreground">
            已复用至第 {{ progress.summaryThroughRound }} 轮的摘要，新增材料单独核对。
          </p>
          <p v-if="manual && !drafting && !stale && !limited && progressive" class="flex items-center gap-2 text-muted-foreground">
            可直接补充缺项，或让当前模型整理。
            <Button size="xs" variant="outline" :disabled="disabled || hasConflicts" @click="generate('model', coverage?.matterId ?? null)">模型整理</Button>
          </p>
          <p v-if="coverage?.legacyConstraint" role="alert">旧稿的约束和备注无法可靠分离，已排除混合段落。请打开来源核对，再补充仍有效的约束。</p>
          <p v-if="coverage?.omitted || coverage?.partial" class="text-muted-foreground">
            {{ coverage.partial }} 轮仅保留摘录，{{ coverage.omitted }} 轮未纳入。确认前请核对来源。
          </p>
          <div v-if="saveError" class="text-destructive" role="alert">
            {{ saveError }} <Button size="xs" variant="outline" @click="dirty ? flush() : reload()">重试</Button>
          </div>
          <div v-for="key in conflictList" :key="key" class="handoff-conflict space-y-2">
            <strong>请核对「{{ conflictName(key) }}」</strong>
            <p class="whitespace-pre-wrap">我的修改　{{ mine(key) || '已删除' }}</p>
            <p class="whitespace-pre-wrap">新内容　{{ conflicts[key] || '已删除' }}</p>
            <div class="flex gap-2">
              <Button size="xs" :disabled="disabled" @click="resolve(key,false)">保留我的修改</Button>
              <Button size="xs" variant="outline" :disabled="disabled" @click="resolve(key,true)">采用新内容</Button>
            </div>
          </div>
          <div class="handoff-bar flex flex-wrap items-center gap-0.5 sm:gap-1.5">
            <h3 class="mr-auto text-[13px] font-semibold">{{ manual ? '事实预填' : '交接摘要' }}</h3>
            <Button v-if="coverage && !stale" variant="ghost" size="xs" class="h-7 gap-1 px-1.5 text-muted-foreground" @click="showSources">
              <BookOpen class="size-3.5" />来源 · {{ sourceCount }} 轮
            </Button>
            <Button variant="ghost" size="xs" class="h-7 gap-1 px-1.5 text-primary" :aria-expanded="expanded"
              aria-controls="handoff-details" @click="expanded = !expanded">
              <PencilLine class="size-3.5" />{{ expanded ? '收起' : '编辑摘要' }}
            </Button>
          </div>
          <fieldset v-if="phone" :disabled="disabled" class="handoff-conflict" aria-label="本次交接的手机号规则">
            <div class="flex flex-wrap items-center justify-between gap-x-3">
              <strong class="flex items-center gap-1"><CircleAlert class="size-3.5" />手机号规则冲突</strong>
              <span>
                <button class="underline underline-offset-2" @click="inspectRound(phone.maskedRound, $event)">第 {{ phone.maskedRound }} 轮脱敏</button> ·
                <button class="underline underline-offset-2" @click="inspectRound(phone.plainRound, $event)">第 {{ phone.plainRound }} 轮明文</button>
              </span>
            </div>
            <div class="flex flex-wrap gap-x-4 gap-y-1 text-[13px] text-foreground">
              <label><input v-model="rule" type="radio" name="phone-rule" value="mask" />隐藏中间四位</label>
              <label><input v-model="rule" type="radio" name="phone-rule" value="omit" />排除手机号</label>
            </div>
          </fieldset>
          <fieldset v-else-if="form.conflict" :disabled="disabled" class="handoff-conflict" aria-label="处理冲突">
            <strong>来源有冲突，请核对后写明处理结论</strong>
            <div class="flex flex-wrap gap-3 text-foreground">
              <label><input v-model="outcome" type="radio" name="resolution" value="resolved" />采用最终决定</label>
              <label><input v-model="outcome" type="radio" name="resolution" value="excluded" />排除部分工作</label>
            </div>
            <Textarea id="handoff-resolution" v-model="note" aria-label="处理结论" class="bg-background text-foreground"
              :placeholder="outcome === 'resolved' ? '写明最终决定' : '写明不执行的范围'" />
          </fieldset>
          <div id="handoff-details">
            <div v-if="expanded" class="grid gap-3">
              <div v-for="[key, label] in fields" :key="key" class="grid gap-1.5">
                <Label :for="'handoff-' + key" class="text-xs">
                  {{ label }}
                  <span v-if="key === 'confirmedDecisions' && phone" class="text-muted-foreground">按上方选择预览</span>
                  <span v-else-if="manual && key === 'nextSteps'" class="text-muted-foreground">人工补充</span>
                  <span v-else-if="key === 'excludedAttempts'" class="text-muted-foreground">选填</span>
                </Label>
                <Textarea :id="'handoff-' + key" :model-value="key === 'confirmedDecisions' && phone ? form.sections[key] : sections[key]"
                  :readonly="key === 'confirmedDecisions' && !!phone" :disabled="disabled" :aria-invalid="issue?.field === key"
                  :aria-required="key !== 'excludedAttempts'" rows="2" @update:model-value="sections[key] = String($event)" />
              </div>
              <div class="flex flex-wrap items-center justify-between gap-1 text-muted-foreground">
                <span>{{ form.total.toLocaleString('en-US') }} / 8,000 字 · 每栏最多 2,500 字</span>
                <Button size="xs" variant="ghost" :disabled="disabled || drafting" @click="requestDiscard">放弃交接</Button>
              </div>
            </div>
            <dl v-else class="brief-list">
              <template v-if="showProgress"><dt>进展</dt><dd>{{ sections.goalAndStage || '待补充' }}</dd></template>
              <dt>{{ showProgress ? '约定' : '范围' }}</dt><dd>{{ form.sections.confirmedDecisions || sections.goalAndStage || '待补充' }}</dd>
              <dt><label v-if="manual" for="handoff-nextSteps">下一步</label><template v-else>下一步</template></dt>
              <dd>
                <Textarea v-if="manual" id="handoff-nextSteps" v-model="sections.nextSteps" :disabled="disabled"
                  :aria-invalid="issue?.field === 'nextSteps'" rows="2" placeholder="补充下一步…" />
                <template v-else>{{ sections.nextSteps || '待补充' }}</template>
              </dd>
            </dl>
          </div>
          <div class="grid gap-1.5">
            <Label for="handoff-remark" class="text-[13px] font-semibold">备注
              <span class="text-xs font-normal text-muted-foreground">选填</span>
            </Label>
            <div v-if="previousRemark" class="flex items-center gap-2">
              <Button size="xs" variant="outline" :disabled="disabled" @click="inheritRemark">{{ showPrevious ? '替换本次备注' : '沿用上次备注' }}</Button>
              <Button v-if="showPrevious" size="xs" variant="ghost" @click="showPrevious=false">保留本次备注</Button>
            </div>
            <p v-if="showPrevious" class="whitespace-pre-wrap text-muted-foreground">{{ previousRemark }}</p>
            <Textarea id="handoff-remark"  v-model="remark" rows="2" class="min-h-[68px]" placeholder="补充想带到新话题的内容…"
              :disabled="disabled" :aria-invalid="issue?.field === 'remark'" />
          </div>
        </template>
        <template v-else>
          <details v-if="stale && draft" class="space-y-2">
            <summary class="cursor-pointer text-primary">查看详情</summary>
            <p v-for="[key, label] in fields" :key="key" class="whitespace-pre-wrap"><strong>{{ label }}</strong>　{{ draft.sections[key] }}</p>
          </details>
          <p v-if="stale && draft" role="alert">
            原稿截至第 {{ draft.sourceRoundCount }} 轮。{{ draft.staleReason || '原话题有更新，请重新整理。' }}
          </p>
          <p
            v-if="related"
            class="flex flex-wrap items-center gap-2"
          >
            上次交接已完成
            <Button
              size="sm"
              variant="link"
              @click="openRelated(related)"
              >查看关联话题</Button
            >
          </p>
          <label v-if="scopes.length > 1" class="flex items-center gap-2">本次交接范围
            <select v-model="selection" class="rounded border bg-background p-1">
              <option :value="undefined" disabled>请选择事项</option>
              <option v-for="scope in scopes" :key="scope" :value="scope">{{ scope ? '事项 ' + scope.slice(-8) : '普通对话' }}</option>
            </select>
          </label>
          <p v-if="checked && !v2" class="text-muted-foreground">当前服务使用旧版交接，本机手稿保存和增量更新不可用。</p>
          <p v-if="limited">当前宿主无法核验受控摘要。可从答复和回执预填事实，再由你补齐缺项。</p>
          <p v-else>
            模型整理会把所选范围的对话、答复、文件回执和适用的交接摘要交给当前宿主，不使用工具。事实预填不调用模型，无法核实的内容留空。
          </p>
          <div v-if="!view.conversation.archived" class="flex flex-wrap gap-2">
            <Button v-if="reusable && draft?.status==='confirmed' && draft.targetAssistantId===targetId" size="sm"
              :disabled="disabled" @click="start('reuse')">复用上次摘要</Button>
            <Button v-else-if="canIncrement && draft?.status==='confirmed' && draft.targetAssistantId===targetId"
              size="sm" :disabled="disabled" @click="start(progressive ? 'auto' : 'incremental')">增量更新</Button>
            <Button
              v-if="!limited"
              :variant="reusable || canIncrement ? 'outline' : 'default'"
              size="sm"
              :disabled="disabled || !canSelect"
              @click="start('model')"
              >{{ stale || reusable ? '重新整理' : '模型整理' }}</Button
            >
            <Button
              size="sm"
              :variant="limited ? 'default' : 'outline'"
              :disabled="disabled || !canSelect"
              @click="start('facts')"
              >事实预填 · 不调用模型</Button
            >
            <Button
              v-if="draft?.status === 'handoffStaleRegular'"
              size="sm"
              variant="ghost"
              :disabled="disabled"
              @click="requestDiscard"
              >放弃旧稿</Button
            >
          </div>
        </template>
        </template>
        <p v-if="notice" role="status">{{ notice }}</p>
      </div>
      <footer class="handoff-footer flex flex-wrap items-center justify-end gap-2 border-t px-4 py-3 sm:px-5">
        <p v-if="error" class="mr-auto text-xs text-destructive" role="alert">{{ error }}</p>
        <button v-else-if="issue" class="mr-auto flex items-center gap-1 text-left text-xs text-destructive" aria-live="polite" @click="focusIssue">
          <CircleAlert class="size-3.5 shrink-0" />{{ issue.text }}
        </button>
        <span v-else-if="reviewing" class="mr-auto flex items-center gap-1 text-xs text-muted-foreground">
          <ShieldCheck class="size-3.5" />{{ !v2 ? '草稿与授权留在原话题' : saveError ? '尚未保存' : saving ? '正在保存…' : dirty ? '有未保存修改' : snapshot ? '已保存到本机' : '正在读取手稿…' }}
        </span>
        <div class="flex items-center gap-2">
          <Button variant="outline" size="sm" :disabled="busy" @click="changeOpen(false)">{{ drafting ? '后台整理' : '返回原话题' }}</Button>
          <Button v-if="reviewing && ready && (!drafting || completing)" size="sm" :disabled="disabled || !!issue || hasConflicts || !!saveError || (v2 && !snapshot)" @click="confirm">
            <LoaderCircle v-if="busy" class="size-3.5 animate-spin" />{{ busy ? '交接中…' : form.label }}<ArrowRight v-if="!busy" class="size-3.5" />
          </Button>
        </div>
      </footer>
      <Dialog v-model:open="discardOpen">
        <DialogContent class="sm:max-w-sm" @close-auto-focus.prevent="discardButton?.focus()">
          <DialogHeader><DialogTitle>放弃交接？</DialogTitle>
            <DialogDescription>将丢弃摘要和备注。原话题和未发送的消息会保留。</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button size="sm" variant="outline" @click="discardOpen = false">继续编辑</Button>
            <Button size="sm" variant="destructive" :disabled="disabled" @click="discardOpen = false; discard()">确认放弃</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog v-model:open="sourcesOpen">
        <DialogContent v-if="coverage && reviewing" class="max-h-[82dvh] overflow-y-auto sm:max-w-md"
          @close-auto-focus.prevent="sourceButton?.focus()">
          <DialogHeader>
            <DialogTitle>摘要来源</DialogTitle>
            <DialogDescription>共 {{ coverage.total }} 轮 · 已纳入 {{ sourceCount }} 轮 · 未纳入 {{ coverage.omitted }} 轮</DialogDescription>
          </DialogHeader>
          <div class="grid gap-1">
            <Button v-for="s in coverage.sources" :key="s.id" variant="ghost" size="sm"
              class="h-auto justify-start py-2 text-left whitespace-normal" @click="inspect(s.id, $event)">
              第 {{ s.number }} 轮 · {{ s.kind === 'excerpt' ? '摘录' : s.kind === 'omitted' ? '未纳入' : '完整' }}
              {{ s.hasFiles ? ' · 文件' : '' }}{{ s.conflict ? ' · 待裁决' : '' }}
              {{ s.supersededBy ? ' · 已由第 ' + s.supersededBy + ' 轮修订' : '' }}
              {{ s.suggestedRevision ? ' · 请与第 ' + s.suggestedRevision + ' 轮对照' : '' }}
            </Button>
          </div>
          <details v-if="coverage.inherited && view.conversation.handoffSummary">
            <summary class="cursor-pointer">查看上次确认内容</summary>
            <p class="text-sm whitespace-pre-wrap break-words">{{ view.conversation.handoffSummary }}</p>
          </details>
          <DialogFooter><Button size="sm" @click="sourcesOpen = false">返回摘要</Button></DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog :open="!!inspecting" @update:open="(value) => !value && leaveEvidence()">
        <DialogContent class="h-[480px] max-h-[82dvh] grid-rows-[auto_minmax(0,1fr)_auto] sm:max-w-xl" @close-auto-focus.prevent="releaseEvidence(); open && reviewing && trigger?.focus({ preventScroll: true })">
          <DialogHeader
            ><DialogTitle>原轮依据{{ evidence ? ' · 第 ' + evidence.number + ' 轮' : '' }}</DialogTitle>
            <DialogDescription>仅供核对，未重新执行原操作。</DialogDescription>
          </DialogHeader>
          <div v-if="evidence" class="overflow-y-auto overscroll-contain space-y-3 whitespace-pre-wrap break-words text-sm leading-relaxed">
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
          <DialogFooter><Button size="sm" @click="leaveEvidence">{{ sourcesOpen ? '返回来源' : '返回摘要' }}</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </DialogContent>
  </Dialog>
</template>

<style scoped>
.handoff-panel .handoff-body :deep(textarea) {
  font-size: 13px !important;
  line-height: 1.6;
  max-height: 12rem;
  resize: vertical;
}
[data-a2ui-surface="handoff"] .handoff-body { font-size: 12px; padding-block: 16px; }
.handoff-panel .handoff-bar h3 { margin-right: auto; }
.handoff-panel .handoff-bar :deep(button) { min-height: 26px; height: 26px; font-size: 12px; }
.handoff-panel .handoff-body > * + * { margin-top: 12px; }
.handoff-panel .handoff-body :deep(label) { font-size: 13px; line-height: 1.55; }
.handoff-panel .handoff-body :deep(#handoff-remark) { min-height: 68px; }
.handoff-panel .handoff-footer { padding-block: 12px; }
.handoff-panel .handoff-footer > :first-child:not(div) { font-size: 12px; }
.handoff-panel .handoff-footer > span { margin-right: auto; }
.handoff-panel .handoff-conflict {
  font-size: 12px;
  background-color: rgb(255 179 41 / 13%) !important;
}
.brief-list {
  display: grid;
  grid-template-columns: max-content minmax(0,1fr);
  gap: 8px 14px;
  align-items: baseline;
  line-height: 1.65;
  font-size: 13px;
}
.brief-list dt { color: var(--muted-foreground); font-size: 12px; }
.brief-list dd { white-space: pre-wrap; max-height: 7em; overflow: auto; }
.brief-list dd:has(textarea) { max-height: none; overflow: visible; }
.handoff-conflict {
  display: grid;
  gap: 6px;
  padding: 10px 12px;
  border-radius: var(--radius);
  color: light-dark(#90540a,#ffd38f);

}
.handoff-conflict label { display: flex; align-items: center; gap: 6px; cursor: pointer; }
.handoff-conflict input { width: 14px; height: 14px; accent-color: var(--primary); }
@media(max-width: 460px) {
  .handoff-footer > :first-child:not(div) { width: 100%; }
  .brief-list { gap: 7px 10px; }
}
</style>
