<script setup lang="ts">
import BotCardDisclosure from '../BotCardDisclosure.vue'
import { computed, nextTick, ref, shallowRef, watch } from 'vue'
import { Check, PanelRight, Send, History } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { Dialog, DialogContent, DialogTitle, DialogDescription, DialogFooter } from '@/components/ui/dialog'
import { errorMessage } from '@/services/workbench'
import {
  cancelStructuredInput, getStructuredInput, retryStructuredInput, submitStructuredInput, reviseSkillAnswer, stopBlockedSkillRound,
  type BotStructuredInputCard as Card,
} from '@/services/workbench-bots'
import {
  applicable, recommendations, pruneAnswers, adoption, parseNumberedAnswer, skillAnswerLimit, skillAnswerSchema, usesRecommendations,
  skillApplicationMessage, skillDestinations, skillTarget, type SkillScope,
  type SkillAnswer, type SkillValues,
} from '@yss/protocol/bot-skill-interaction'
import SkillOptions from './SkillOptions.vue'
import { blockedDraftText, readSkillDraft, unacceptedDraft, writeSkillDraft } from './skillDraft'

const props = defineProps<{
  card: Card; cards: Card[]; channelContinuation?: boolean; continuationBlocked?: boolean; canStopWaiting?: boolean
  readOnly: boolean; canRevise: boolean; canWrite: boolean; project?: string; projectId?: string
}>()
const emit = defineEmits<{
  continue: []
  changed: []
  inspect: [id: string, values: SkillValues, mode?: 'impact' | 'trial' | 'history']
  draft: [text: string]
}>()
const pack = computed(() => props.card.interaction!)
const local = ref<Card>()
const card = computed(() => local.value?.id === props.card.id && local.value.updatedAt > props.card.updatedAt ? local.value : props.card)
const active = computed(() => card.value.status === 'pending')
const busy = ref(false)
const uncertain = ref(false)
const scopeIssue = shallowRef('')
const recoveredDraft = shallowRef('')
const continueAfterStop = shallowRef(false)
const copyNotice = shallowRef('')
const revising = ref(false)
const note = ref('')
const text = ref('')
const error = ref('')
const submitted = ref<SkillAnswer>()
const competing = ref('')
const defer = ref(false)
const custom = ref<string[]>([])
const values = ref<SkillValues>({})
const dialog = ref<'fill' | 'send' | ''>('')
const receipt = computed(() => skillAnswerSchema.safeParse(card.value.lockedPayload).data)
const scope = computed(() => props.cards.filter(c => c.conversationId === card.value.conversationId && c.matterId === card.value.matterId))
const replaced = computed(() => {
  const index = scope.value.findIndex(c => c.id === card.value.id)
  return index < 0 || scope.value.slice(index + 1).some(c => c.interaction && c.status === 'answered' &&
    (pack.value.purpose !== 'clarify' || (c.interaction.key === pack.value.key && c.interaction.purpose === 'clarify')))
})
const many = computed(() => props.cards.some(c => c.id !== card.value.id && ['pending','deliveryFailed','submitting'].includes(c.status)))
const review = computed(() => pack.value.purpose !== 'clarify')
const ready = computed(() => !busy.value && !uncertain.value && !props.readOnly)
const editable = computed(() => ready.value && !scopeIssue.value && (active.value || revising.value))
const canPrepare = computed(() => !props.continuationBlocked && !many.value && !replaced.value)
const prepareOnStop = computed(() => props.channelContinuation && canPrepare.value)
const canCorrect = computed(() => ready.value && props.canRevise && !many.value && !replaced.value && card.value.status === 'answered')
const rows = computed(() => applicable(pack.value, values.value))
const missing = computed(() => rows.value.filter(q => !values.value[q.id]?.trim()))
const hasRecommendations = computed(() => rows.value.some(q => q.recommend))
const filled = computed(() => recommendations(pack.value, values.value))
const withoutRecommendation = computed(() => applicable(pack.value, filled.value).filter(q => !q.recommend))
const answerPlaceholder = computed(() => {
  if (defer.value) return '请说明延期原因及复查条件'
  if (review.value) return '填写复现步骤及修改意见'
  const [only] = missing.value
  if (!card.value.textOnly && missing.value.length === 1 && !only.choices.length) return '可在原题填写，或输入“' + only.id + ' 答案”'
  if (!withoutRecommendation.value.length) return '输入「全部采用推荐」，或按“题号 选项全名”逐行答复'
  return '按“题号 答案”逐行答复' + (hasRecommendations.value ? '，可另起一行写“其余按推荐”' : '')
})
const changes = computed(() => rows.value.filter(q => values.value[q.id] && values.value[q.id] !== filled.value[q.id]))
const application = ref(false)
const target = ref('')
const parts = ref<SkillScope>(pack.value.spec ? '规格与验收' : '原型与说明')
function requestApplication() {
  if (!canCorrect.value || !props.canWrite || !props.projectId || !skillTarget.test(target.value)) return
  emit('draft', skillApplicationMessage(card.value.id, target.value, parts.value, props.projectId))
  application.value = false
}
const address = (id: string) => 'skill-' + card.value.id + '-' + id
const labels = { pending: '待你答复', submitting: '正在送达', deliveryFailed: '未送达', cancelled: '已跳过', answered: '已答复', expired: '已过期' }

function setAnswers(answers: SkillValues) {
  values.value = answers
  custom.value = rows.value.filter(q => answers[q.id] && !q.choices.some(o => o.label === answers[q.id])).map(q => q.id)
}
function reset() {
  setAnswers({ ...receipt.value?.answers })
  text.value = error.value = note.value = dialog.value = ''
  defer.value = revising.value = uncertain.value = false
}
watch(() => [card.value.id,card.value.status].join('/'), () => {
  const expired = card.value.status === 'expired' && card.value.isChannel
  recoveredDraft.value = expired && scopeIssue.value && !props.readOnly && !card.value.lockedPayload
    ? blockedDraftText({ answers: values.value, text: text.value, defer: defer.value }) : ''
  scopeIssue.value = ''
  reset()
  if (active.value || card.value.status === 'submitting') return
  if (expired) {
    submitted.value = undefined
    if (props.readOnly) return
    if (recoveredDraft.value) return
    try {
      const saved = readSkillDraft(card.value)
      if (saved?.scopeBlocked) {
        recoveredDraft.value = blockedDraftText(saved)
        if (recoveredDraft.value) return
      }
    } catch { /* A malformed draft cannot replace the server receipt. */ }
  }
  // A receipt can arrive by refresh or conversation sync before the POST returns.
  if (card.value.status === 'answered' && !props.readOnly) {
    try {
      competing.value = unacceptedDraft(card.value, submitted.value)
    } catch { /* A malformed draft cannot replace the server receipt. */ }
  }
  submitted.value = undefined
  try { writeSkillDraft(card.value) } catch { /* The server receipt takes precedence. */ }
}, { immediate: true })
watch([active, () => props.readOnly], ([pending, readOnly]) => {
  if (!pending || readOnly || busy.value || uncertain.value || text.value || Object.keys(values.value).length) return
  try {
    const saved = readSkillDraft(card.value)
    if (!saved) return
    setAnswers(saved.answers)
    custom.value = [...new Set([...custom.value, ...saved.custom])]
    text.value = saved.text
    defer.value = saved.defer
    uncertain.value = saved.uncertain
    submitted.value = saved.submitted
    if (saved.scopeBlocked) {
      scopeIssue.value = '上次答复时接收范围已变化。'
      return
    }
    note.value = saved.uncertain ? '上次提交结果待核实，请先核对受理结果。' : '已恢复本页答复草稿，尚未提交。'
  } catch {
    error.value = '上次答复草稿无法恢复，请核对原题后重新填写。'
  }
}, { immediate: true })
watch([values, custom, text, defer, busy, uncertain, scopeIssue], () => {
  if (!active.value || props.readOnly) return
  try {
    writeSkillDraft(card.value, {
      answers: values.value, custom: custom.value, text: text.value, defer: defer.value,
      uncertain: busy.value || uncertain.value, submitted: submitted.value, scopeBlocked: !!scopeIssue.value,
    })
  } catch {
    error.value = '本页无法暂存草稿，请在切换话题或刷新前保留答复内容。'
  }
})
watch(replaced, stale => { if (stale && revising.value) reset() })
watch(values, value => emit('inspect', card.value.id, value), { deep: true })
function inspect(mode: 'impact' | 'trial' | 'history') { emit('inspect', card.value.id, values.value, mode) }
function pick(id: string, label: string, other = false) {
  if (!editable.value) return
  const before = rows.value.map(q => q.id)
  const next = pruneAnswers(pack.value, { ...values.value, [id]: label })
  if (other) next[id] = label
  values.value = next
  custom.value = custom.value.filter(k => k !== id && !!next[k])
  if (other) custom.value.push(id)
  const affected = [...new Set([...before, ...rows.value.map(q => q.id)])].filter(key =>
    before.includes(key) !== rows.value.some(q => q.id === key))
  error.value = ''
  note.value = affected.length ? '请复查关联项 ' + affected.join('、') + '，其余答案保留。' : ''
}

async function reconcile() {
  busy.value = true
  note.value = ''
  try {
    const current = await getStructuredInput(card.value.id)
    // A conversation update may already have brought in a newer receipt.
    if (current.id !== card.value.id || current.updatedAt < card.value.updatedAt ||
        (current.updatedAt === card.value.updatedAt && current.status !== card.value.status)) return
    const wasBlocked = !!scopeIssue.value
    local.value = current
    if (current.status === 'pending' || current.status === 'deliveryFailed') scopeIssue.value = current.scopeIssue ?? ''
    if (current.status === 'pending') submitted.value = undefined
    uncertain.value = current.status === 'submitting'
    error.value = !scopeIssue.value && !wasBlocked && current.status === 'pending' ? '尚未受理，已保留原答复。请核对后再提交。' : ''
    if (wasBlocked && !scopeIssue.value && current.status === 'pending') note.value = '接收范围已恢复，请核对后提交原答复。'
    emit('changed')
  } catch { uncertain.value = true; error.value = '受理结果暂时无法核实。请先核对原题，不要重复提交。' }
  finally { busy.value = false }
}
async function act(action: 'submit' | 'retry' | 'cancel' | 'revise', reply?: SkillAnswer) {
  if (!ready.value || scopeIssue.value || (action === 'revise' && !canCorrect.value)) return
  busy.value = true
  const id = card.value.id
  if (action === 'submit') submitted.value = reply
  error.value = note.value = ''
  try {
    const result = action === 'revise' ? await reviseSkillAnswer(id,reply!)
      : action === 'cancel' ? await cancelStructuredInput(id)
        : action === 'retry' ? await retryStructuredInput(id) : await submitStructuredInput(id,reply)
    if (action === 'revise') { reset(); note.value = review.value ? '已补充同版确认。' : '已保存新版本。原答复只读，后续工作沿用修订结果。' }
    else local.value = result
    emit('changed')
  } catch (cause) {
    error.value = errorMessage(cause)
    if (action === 'revise') { emit('changed'); return }
    const message = error.value
    await reconcile()
    if (!uncertain.value && !scopeIssue.value && active.value) error.value = message
  } finally { busy.value = false }
}

async function stopWaiting() {
  if (!ready.value || !scopeIssue.value || !props.canStopWaiting) return
  const prepare = prepareOnStop.value
  busy.value = true
  error.value = note.value = ''
  try {
    const stopped = await stopBlockedSkillRound(card.value)
    local.value = stopped
    continueAfterStop.value = !!prepare && stopped.status === 'expired'
    emit('changed')
  } catch (cause) {
    await reconcile()
    if (!uncertain.value && scopeIssue.value) error.value = errorMessage(cause)
  } finally { busy.value = false }
}

// Stopping expires the card synchronously, but the host still needs to settle.
watch([continueAfterStop, () => props.canRevise], ([requested, settled]) => {
  if (!requested || !settled) return
  continueAfterStop.value = false
  if (ready.value && prepareOnStop.value && card.value.status === 'expired') emit('continue')
}, { flush: 'post' })

async function copyDraft() {
  try {
    await navigator.clipboard.writeText(recoveredDraft.value)
    copyNotice.value = '已复制'
  } catch { copyNotice.value = '请选中文字复制' }
}

function send(source: SkillAnswer['source'], answers: SkillValues, raw?: string, confirmed?: SkillAnswer['confirmed']) {
  const next = source === 'recommendation' ? adoption(raw ?? '') : undefined
  void act(revising.value || !active.value ? 'revise' : 'submit', {
    source, cardId: card.value.id, answers, text: raw || undefined, confirmed, next: next === 'all' ? undefined : next,
  })
}
function canAdopt() {
  if (many.value) error.value = '有多个待答事项，请单独核对当前题组并手动提交。'
  else if (pack.value.conflicts?.length) error.value = '存在未决分歧，请核对原题后逐项提交。'
  return !error.value
}
function fill(submit = false, replace = false) {
  if (!editable.value) return
  error.value = note.value = ''
  if (submit && !canAdopt()) return
  const incomplete = withoutRecommendation.value.length > 0
  if (submit && incomplete && (card.value.textOnly || adoption(text.value) !== 'all')) {
    error.value = withoutRecommendation.value.map(q => q.id).join('、') + ' 没有推荐。请按“题号 答案”逐行答复。'
      + (hasRecommendations.value ? '其他题可写“其余按推荐”。' : '')
    return
  }
  if (!replace && changes.value.length) { dialog.value = submit ? 'send' : 'fill'; return }
  dialog.value = ''
  setAnswers(filled.value)
  if (submit && !incomplete) { send('recommendation',values.value,text.value.trim()); return }
  if (submit) text.value = ''
  const result = hasRecommendations.value ? '已填入可用推荐' : '本轮没有推荐'
  note.value = result + '，尚未提交。' + (missing.value.length
    ? '请补答 ' + missing.value.map(q => q.id).join('、') + '。' : '请核对后提交答复。')
  if (submit && missing.value.length) void locate()
}
function answerText() {
  const raw = text.value.trim()
  if (!raw || !editable.value) return
  error.value = note.value = ''
  if (defer.value) { send('defer',{},raw); return }
  if (review.value) { send('review',{},raw); return }
  if (adoption(raw)) { fill(true); return }
  if (usesRecommendations(pack.value, { source: 'text', text: raw }) && !canAdopt()) return
  const previous = card.value.textOnly ? {} : pruneAnswers(pack.value, values.value)
  const parsed = parseNumberedAnswer(pack.value, raw, previous)
  if (!parsed) {
    error.value = '请按“题号 选项全名”逐行答复，开放题请写“题号 答案”。'
    return
  }
  const tooLong = Object.keys(parsed).filter(id => parsed[id].length > skillAnswerLimit)
  if (tooLong.length) {
    error.value = tooLong.join('、') + ' 每题最多 ' + skillAnswerLimit + ' 字，请缩短后再发送。'
    return
  }
  const conflicts = Object.keys(parsed).filter(id => previous[id] && previous[id] !== parsed[id])
  if (conflicts.length) {
    error.value = conflicts.join('、') + ' 的文字答复与已填答案不同，请核对后修改原题或文字。'
    return
  }
  // Keep a complete text reply independent of the form so a rejected message stays editable.
  const combined = { ...previous, ...parsed }
  if (applicable(pack.value, combined).every(q => parsed[q.id])) {
    send('text',parsed,raw)
    return
  }
  setAnswers(combined)
  if (!card.value.textOnly) text.value = ''
  note.value = missing.value.length ? '请补答 ' + missing.value.map(q => q.id).join('、') + '。'
    : '文字已补入原题，已保留其他选择。请核对后点击“提交答复”。'
}
function confirm(part: 'spec' | 'prototype') {
  if (pack.value.conflicts?.length || text.value.trim()) return
  send('review',{},undefined,[part])
}
function follow(prompt: string) {
  emit('draft', prompt + '\n请核对本话题「' + card.value.title + '」第 ' + card.value.revision + ' 版答复（' + card.value.id + '）。只沿用仍有效的决定。')
}
async function locate() {
  await nextTick()
  const id = missing.value[0]?.id
  if (!id) return
  const row = document.getElementById(address(id))
  const target = row?.querySelector('textarea') ?? row
  target?.focus()
}
</script>

<template>
  <section data-bot-card :data-preserve="revising || application || busy || !!dialog || undefined" :id="'skill-' + card.id" tabindex="-1" :class="{ 'skill-card': !card.textOnly }" class="my-3 min-w-0 space-y-3 text-sm">
    <BotCardDisclosure :card="card" :label="busy ? '正在核对' : uncertain ? '结果待核实' : scopeIssue ? '接收范围待核对' : revising ? '修订中 · 原答复仍有效' : replaced ? '历史只读' : labels[card.status]">
    <p v-if="card.reason" class="text-xs text-muted-foreground">{{ card.reason }}</p>
    <div v-if="!card.textOnly" class="flex flex-wrap gap-1.5">
      <Button size="sm" variant="outline" @click="inspect('impact')"><PanelRight />{{ review ? '查看草稿' : '分析' }}</Button>
      <Button v-if="pack.prototypeHtml" size="sm" variant="outline" @click="inspect('trial')">试用原型</Button>
      <Button size="sm" variant="ghost" @click="inspect('history')"><History />决定历史</Button>
      <Button v-if="(active || revising) && !scopeIssue && !review && hasRecommendations" size="sm" variant="ghost"
        class="text-primary" :disabled="!editable" @click="fill()">填入本轮推荐</Button>
    </div>
    <p v-if="card.prototypeIssue" class="rounded-md bg-amber-500/10 p-2">{{ card.prototypeIssue }} 规格草稿已保留，可单独评审。</p>
    <p v-for="conflict in pack.conflicts" :key="conflict" class="rounded-md bg-amber-500/10 p-2">待复查 · {{ conflict }}</p>
    <template v-if="active || revising">
      <template v-if="!review">
        <div v-if="card.textOnly" class="space-y-2">
          <p v-for="q in pack.questions" :key="q.id">
            {{ q.id }} {{ q.when ? '（仅当 ' + q.when.id + ' 选 ' + q.when.equals + '）' : '' }}{{ q.prompt }}
            <span v-for="o in q.choices" :key="o.label" class="block">{{ o.label }}　{{ o.impact }}</span>
            <span v-if="q.recommend">推荐 {{ q.recommend }}　{{ q.reason }}</span>
          </p>
        </div>
        <SkillOptions v-else :card-id="card.id" :conversation="card.conversationId" :questions="rows" :values="values" :disabled="!editable" @pick="pick">
          <template #default="{ question: q }">
            <button v-if="q.choices.length && !custom.includes(q.id)" type="button" :disabled="!editable"
              class="text-xs text-muted-foreground underline underline-offset-2" @click="pick(q.id,'',true)">都不适用，自己填写</button>
            <Textarea v-else :aria-label="q.id + ' 自填'" :model-value="values[q.id] ?? ''" :maxlength="skillAnswerLimit" :rows="2" placeholder="写下实际取舍"
              :disabled="!editable" @update:model-value="v => pick(q.id, String(v),true)" />
          </template>
        </SkillOptions>
        <p v-for="q in !card.textOnly ? pack.questions?.filter(q => q.when && q.recommend && !rows.includes(q)) : []"
          :key="q.id" class="text-xs text-muted-foreground">{{ q.when?.id }} 选「{{ q.when?.equals }}」时，{{ q.id }} {{ q.prompt }} 推荐「{{ q.recommend }}」 · {{ q.reason }}</p>
        <p v-if="!scopeIssue && !card.textOnly && text.trim() && !defer" class="text-xs text-muted-foreground">
          有未发送的文字。请发送文字答复，或<button type="button" class="underline underline-offset-2" :disabled="!editable" @click="text = error = ''">清空文字</button>后提交选项。
        </p>
        <div v-if="!scopeIssue && !card.textOnly && !defer" class="flex flex-wrap items-center justify-end gap-2">
          <button v-if="missing.length" type="button" class="text-xs text-muted-foreground" @click="locate">待答 {{ missing.map(q => q.id).join('、') }}</button>
          <Button v-if="revising" size="sm" variant="outline" :disabled="busy" @click="reset">取消修订</Button>
          <Button size="sm" :disabled="!editable || !!missing.length || !!text.trim()" @click="send('selection',pruneAnswers(pack,values))">{{ revising ? '保存修订' : '提交答复' }}<Send /></Button>
        </div>
      </template>
      <div v-else>
        <details v-if="pack.spec" :open="card.textOnly"><summary class="cursor-pointer font-medium">规格与验收预览</summary>
          <div class="max-h-72 overflow-auto whitespace-pre-wrap py-2">{{ pack.spec }}</div>
        </details>
        <p v-if="pack.guide" class="text-muted-foreground">{{ pack.guide }}</p>
        <small>仅话题材料，确认不写入工程。</small>
      </div>
      <div v-if="!revising && !readOnly && !scopeIssue" class="space-y-1.5 border-t pt-3">
        <Textarea v-model="text" :maxlength="4000" :rows="2" :disabled="!editable" aria-label="本轮文字答复"
          :placeholder="answerPlaceholder" @input="error = ''" />
        <div class="flex flex-wrap items-center gap-1">
          <Button size="sm" variant="ghost" :disabled="!editable" @click="act('cancel')">跳过</Button>
          <Button size="sm" variant="ghost" :disabled="!editable" @click="defer = !defer">{{ defer ? '取消延期' : '延期' }}</Button>
          <Button size="sm" variant="outline" class="ml-auto" :disabled="!editable || !text.trim()" @click="answerText">{{ defer ? '记录延期' : review ? '提交修改意见' : '发送文字答复' }}</Button>
        </div>
      </div>
    </template>
    <template v-else>
      <p v-if="card.readableSummary" class="whitespace-pre-wrap rounded-md bg-muted/50 p-2.5">{{ card.readableSummary }}</p>
      <details v-if="card.textOnly && pack.spec"><summary>回看当时规格</summary><p class="whitespace-pre-wrap">{{ pack.spec }}</p></details>
      <template v-if="card.status === 'expired'">
        <p class="text-muted-foreground">原轮已中止或到期，未受理的内容仅供回看。</p>
        <Button v-if="canPrepare && ready && canRevise" size="sm" variant="outline"
          @click="channelContinuation ? emit('continue') : follow('原轮已中断。请核实已有回执，仅重新提出未决定的问题或未完成的评审，不重复成稿或写入。')">{{ channelContinuation ? '继续处理原任务' : '准备续办原问题' }}</Button>
      </template>
      <div v-if="card.status === 'deliveryFailed' && !scopeIssue" class="flex items-center gap-2">
        <span>{{ card.deliveryError }}</span><Button v-if="!readOnly" size="sm" :disabled="!ready" @click="act('retry')">重试原答复</Button>
      </div>
      <div v-if="canCorrect && !card.textOnly" class="flex flex-wrap gap-1">
        <template v-if="!review && receipt?.source !== 'defer'">
          <Button size="sm" variant="outline" @click="revising = true">修订答复</Button>
          <Button size="sm" variant="outline" @click="follow('仅起草规格与验收预览，不写入项目。')">起草规格</Button>
          <Button size="sm" variant="outline" @click="follow('请按当前选择生成可操作规则试验及说明，不写入项目。')">试用规则</Button>
          <Button size="sm" @click="follow('请生成规格与验收、可操作原型和交互说明，留在话题预览。')">生成规格与原型</Button>
        </template>
        <Button v-if="card.prototypeIssue" variant="outline" size="sm" @click="follow('仅补齐尚未完成的离线原型与说明，使用已保留的规格，不改写正文或工程。')">补齐原型与说明</Button>
        <Button v-if="review && canWrite && !pack.conflicts?.length" size="sm" variant="outline"
          @click="application = true">核对应用目标</Button>
        <small v-if="review && !canWrite" class="text-muted-foreground">仅保留话题材料，应用需关联有写入权限的工程。</small>
      </div>
    </template>
    <div v-if="review && !scopeIssue && !defer && (active || (canCorrect && (receipt?.confirmed || receipt?.source === 'draft')))" class="flex flex-wrap gap-2">
      <Button v-if="active" size="sm" variant="ghost" :disabled="!ready || !!text.trim()" @click="send('draft',{})">保留草稿，暂不确认</Button>
      <Button v-if="pack.spec" size="sm" variant="outline" :disabled="!ready || !!pack.conflicts?.length || !!text.trim() || receipt?.confirmed?.includes('spec')" @click="confirm('spec')">
        <Check v-if="receipt?.confirmed?.includes('spec')" />确认规格与验收
      </Button>
      <Button v-if="pack.prototypeHtml" size="sm" variant="outline" :disabled="!ready || !!pack.conflicts?.length || !!text.trim() || receipt?.confirmed?.includes('prototype')" @click="confirm('prototype')">
        <Check v-if="receipt?.confirmed?.includes('prototype')" />确认原型与说明
      </Button>
      <Button v-if="active && pack.spec && pack.prototypeHtml" size="sm" :disabled="!ready || !!pack.conflicts?.length || !!text.trim()" @click="send('review',{},undefined,['spec','prototype'])">确认本版两项</Button>
    </div>
    <div v-if="scopeIssue && !readOnly && !uncertain" class="space-y-2 border-t pt-3">
      <p v-if="text.trim()" class="whitespace-pre-wrap break-words">{{ text }}</p>
      <p role="alert" class="font-medium">{{ active ? '本次答复未提交。' : '原答复未送达。' }}{{ scopeIssue }}</p>
      <p class="text-xs text-muted-foreground">
        <template v-if="canStopWaiting">原设置恢复后，可重新核对并提交。{{ prepareOnStop ? '续办会把原任务放回草稿，答复留在本页，需手动发送。' : '停止本轮不会撤销已完成的操作。' }}</template>
        <template v-else>请在本机原频道核对成员和工程，或停止当前轮次。</template>
      </p>
      <div class="flex flex-wrap justify-end gap-2">
        <Button type="button" size="sm" variant="outline" :disabled="busy" @click="reconcile">重新核对</Button>
        <Button v-if="canStopWaiting" type="button" size="sm" :disabled="busy" @click="stopWaiting">
          {{ prepareOnStop ? '停止本轮并准备续办' : '仅停止本轮' }}
        </Button>
      </div>
    </div>
    <p v-if="note" role="status" class="text-xs text-primary">{{ note }}</p>
    <p v-if="error" role="alert" class="text-destructive">{{ error }}</p>
    <Button v-if="uncertain || card.status === 'submitting'" size="sm" variant="outline" :disabled="busy" @click="reconcile">核对受理结果</Button>
    <Dialog v-model:open="application">
      <DialogContent>
        <DialogTitle>核对应用目标 · 第 {{ card.revision }} 版</DialogTitle>
        <DialogDescription>工程「{{ project }}」。发送后按文件核对差异。{{ parts === '原型与说明' ? '只更新已登记主规格的附件。' : '写入规格后登记或刷新同一主规格。' }}</DialogDescription>
        <label class="space-y-1 text-sm">主规格目录名
          <input v-model.trim="target" maxlength="96" placeholder="例如 2026-12-12-user-profile" class="block w-full rounded-md border bg-background px-3 py-2" />
        </label>
        <p v-if="target && !skillTarget.test(target)" class="text-xs text-destructive">仅支持字母、数字、下划线和短横线，以字母或数字开头。</p>
        <select v-model="parts" class="rounded-md border bg-background p-2 text-sm" aria-label="应用范围">
          <option v-if="pack.spec">规格与验收</option>
          <option v-if="pack.prototypeHtml">原型与说明</option>
          <option v-if="pack.prototypeHtml && pack.spec">两项</option>
        </select>
        <ul v-if="skillTarget.test(target)" class="space-y-2 break-all text-xs text-muted-foreground">
          <li v-for="file in skillDestinations(target, parts)" :key="file.path">{{ file.path }}</li>
        </ul>
        <DialogFooter>
          <Button variant="outline" @click="application = false">取消</Button>
          <Button :disabled="!canCorrect || !canWrite || !skillTarget.test(target)" @click="requestApplication">放入输入框</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    <Dialog :open="!!dialog" @update:open="v => { if (!v) dialog = '' }">
      <DialogContent>
        <DialogTitle>你的选择与推荐不同</DialogTitle>
        <DialogDescription>替换会重算受影响的分支，其他决定不会改变。</DialogDescription>
        <p v-for="q in changes" :key="q.id">{{ q.id }}　{{ values[q.id] }} → {{ filled[q.id] || '不再适用' }}</p>
        <DialogFooter>
          <Button variant="outline" @click="() => { if (dialog === 'send') text = ''; dialog = '' }">保留我的选择</Button>
          <Button :disabled="!editable" @click="fill(dialog === 'send',true)">{{ dialog === 'send' && !withoutRecommendation.length ? '采用推荐并提交' : '替换为推荐，暂不提交' }}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    </BotCardDisclosure>
    <p v-if="continueAfterStop" role="status" class="text-xs text-muted-foreground">正在等待本轮停止，确认后准备续办草稿。</p>
    <div v-if="recoveredDraft && !readOnly && card.status === 'expired'" class="space-y-1 border-t pt-2">
      <div class="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span>本页答复草稿 · 未提交</span>
        <Button type="button" size="xs" variant="outline" @click="copyDraft">复制答复</Button>
        <span role="status">{{ copyNotice }}</span>
      </div>
      <p class="max-h-36 overflow-auto whitespace-pre-wrap break-words select-text">{{ recoveredDraft }}</p>
    </div>
    <p v-if="competing" role="alert" class="whitespace-pre-wrap rounded-md bg-amber-500/10 p-2">原题已收到另一份答复。以下内容未计入回执，可复制保留。{{ '\n' + competing }}</p>
  </section>
</template>

<style scoped>
.skill-card { border: 1px solid var(--border); padding: 1rem; background: var(--card); border-radius: var(--radius-xl, 14px); overflow-wrap: anywhere; }
.skill-card:focus-visible { outline: 2px solid var(--ring); }
</style>
