<script setup lang="ts">
import { computed, shallowRef, watch } from 'vue'
import { Loader2, Send } from '@lucide/vue'
import { errorMessage } from '@/services/workbench'
import { previewRecipients, type AudienceChoice, type AudiencePreview } from '@/services/workbench-matters'
import ChannelInitialization from './ChannelInitialization.vue'
import { standardInitialization } from '@yss/protocol/contracts/bot-initialization.js'
import BotAudience from './BotAudience.vue'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Checkbox } from '@/components/ui/checkbox'
import type { BotRound, ChannelIntake, ChannelSuggestion } from '@/services/workbench-bots'
import { capabilityIssue, requiredSkills, requiresProjectWrite, type ChannelCapability } from '@yss/protocol/contracts/bot-channel-capabilities.js'
import type { ProfessionalIntent } from '@yss/protocol/contracts/bot-professional-routing.js'
import { engineerOptions, type ChannelSkillNeed, type IntakeAction } from '../hooks/useChannelIntake'

const props = defineProps<{
  item: ChannelIntake
  inline: boolean
  projectName?: string
  linkable: BotRound[]
  canResumeReadOnly: boolean
  takeSubmission: (item: ChannelIntake) => { directory: string; identity: string } | undefined
  conversationId: string
  canBind: boolean
  members: ChannelCapability[]
  selector?: ChannelCapability
  suggestion?: ChannelSuggestion
  route: ProfessionalIntent
  label: string
  answerLabel: (item: ChannelIntake, answer: string) => string
  name: (id: string) => string
  preferred?: Record<string, string>
  judging: boolean
  assigning?: string
  disabled: boolean
  locked: boolean
  running: boolean
}>()
const emit = defineEmits<{ status: [value: ChannelIntake['initializationStatus']]; act: [action: IntakeAction]; bind: [event: MouseEvent]; skills: [needs: ChannelSkillNeed[]] }>()
const linkId = shallowRef('')
const original = computed(() => props.linkable.find(row => row.id === props.item.origin?.sourceRoundId))
const canLink = computed(() => !props.item.origin && props.linkable.length && !props.item.initializationStatus &&
  ['selector','clarify','busy','ready'].includes(props.item.kind) && !props.item.draft.images?.length &&
  !props.item.draft.composerReferences?.length && !props.item.draft.expectedDelivery?.length &&
  props.item.draft.reference?.kind !== 'message' && !props.item.draft.recipientIds?.length && !props.item.draft.assistantId)
const selection = computed(() => props.item.kind === 'scaffold' ? standardInitialization(props.item.draft.text) : undefined)
const readyToReview = computed(() => props.item.kind === 'ready' && props.route.mode === 'direct' && !props.route.independent)
const answer = shallowRef('')
const other = shallowRef(false)
const remember = shallowRef(false)
const receivers = shallowRef<Record<string, string>>({})
const receiverOptions = computed(() => props.members.filter(m => !m.dedicated && !m.blocked && m.deliveryTag))
const directoryA = shallowRef('frontend')
const directoryB = shallowRef('backend')
function engineer(role: string) {
  const id = shallowRef('')
  const group = computed(() => engineerOptions(props.members, role, props.item.draft.text,
    props.item.draft.recipientIds, props.preferred))
  const choice = computed(() => id.value ? group.value.options.find(m => m.assistantId === id.value)
    : group.value.selected ?? group.value.unavailable)
  const options = computed(() => group.value.options.length > 1 && !group.value.selected || !!id.value ? group.value.options : [])
  return { id, choice, options }
}
const { id: frontId, choice: front, options: fronts } = engineer('frontend')
const { id: backId, choice: back, options: backs } = engineer('backend')
const missingSetup = computed(() => {
  const targets = props.item.kind === 'plan' ? [front.value, back.value]
    : props.route.mode === 'clarify' ? props.members.filter(m => props.route.candidates?.includes(m.assistantId)) : []
  const members = targets.filter((m): m is ChannelCapability => !!m && !m.blocked)
  const text = props.item.draft.text
  if (props.canBind && members.some(m => m.projectSource === 'materials' && !m.projectId && requiresProjectWrite(text, m.role)))
    return 'project'
  if (props.item.kind !== 'plan' && members.length !== 1) return
  const needs = members.flatMap(m => {
    const names = requiredSkills(text, m.role).filter(skill => !m.skills.includes(skill))
    return m.projectId && names.length ? [{ id: m.assistantId, projectId: m.projectId, names }] : []
  })
  return needs.length ? needs : undefined
})
function openSetup(event: MouseEvent) {
  if (missingSetup.value === 'project') emit('bind', event)
  else if (missingSetup.value) emit('skills', missingSetup.value)
}
const same = computed(() => !!front.value?.projectId && front.value.projectId === back.value?.projectId)
const valid = computed(() => !same.value || [directoryA.value, directoryB.value].every(dir =>
  /^[\p{L}\p{N}_-][\p{L}\p{N}_.-]{0,62}$/u.test(dir) && !dir.endsWith('.')) &&
  directoryA.value.normalize('NFKC').toLowerCase() !== directoryB.value.normalize('NFKC').toLowerCase())
function issue(member?: ChannelCapability) {
  if (!member) return '请核对该岗位的成员'
  return capabilityIssue(props.item.draft.text, member.role, member, true) ||
    (!member.hostCanAssign ? '协调员缺少委派权限' : !member.projectId ? '需要绑定工程' : '')
}
function describe(member?: ChannelCapability) {
  return member ? [props.name(member.assistantId), member.projectName, issue(member) || '按工程权限执行'].filter(Boolean).join(' · ') : issue()
}
const otherMembers = computed(() => {
  const first = props.members.find(m => m.assistantId === props.item.draft.recipientIds?.[0])
  return props.members.filter(m => m.role === (first?.role === 'frontend' ? 'backend' : 'frontend') && !m.blocked)
})
const stack = shallowRef(/Vue|Vite|React|Angular|Spring|Java|Node|Python|Go\b/i.test(props.item.draft.text)
  ? '按原请求和现有技术约定执行' : '沿用工程约定，空工程使用前端 Vue 3 + Vite、后端 Java + Spring Boot')
function selectReceiver(m: ChannelCapability, value: boolean) {
  const tags = { ...receivers.value }
  if (value && m.deliveryTag) tags[m.assistantId] = m.deliveryTag
  else delete tags[m.assistantId]
  receivers.value = tags
}
function act(action: IntakeAction['action'], extras: Partial<IntakeAction> = {}) {
  if (!props.disabled) emit('act', { item: props.item, action, ...extras })
}
const plan = computed(() => {
  if (props.item.kind !== 'plan' || !valid.value || !stack.value.trim() ||
      !front.value || !back.value || issue(front.value) || issue(back.value)) return
  const dirs = same.value ? '确认目录：前端 ' + directoryA.value + '/，后端 ' + directoryB.value + '/。' : '按各自绑定的工程执行。'
  const engineers = [front.value.assistantId, back.value.assistantId]
  const others = props.item.draft.recipientIds?.filter(id => !engineers.includes(id) && !props.members.find(m => m.assistantId === id)?.dedicated)
  return { engineers: [...engineers, ...others ?? []],
    answer: '技术方案：' + stack.value.trim() + '。' + dirs + '两端分别初始化并自验，保留既有文件，同名冲突先停下核对。' }
})
const review = shallowRef<{ requestId: string; preview: AudiencePreview }>()
const reviewIssue = shallowRef('')
const retry = shallowRef(0)
const paused = shallowRef(false)
// This endpoint only projects the proposed recipients. Keep the original card
// intact until the user accepts exactly the scope and directories shown here.
watch(() => JSON.stringify([props.conversationId, props.item.revision, plan.value, props.selector?.assistantId,
  props.members.map(m => m.deliveryTag), paused.value, retry.value, props.disabled]), (_, __, cleanup) => {
  review.value = undefined
  reviewIssue.value = ''
  const proposal = plan.value
  if (!proposal || paused.value || props.disabled) return
  let obsolete = false
  const timer = setTimeout(async () => {
    const requestId = crypto.randomUUID()
    const prompt = (props.item.draft.text + '\n' + proposal.answer).trim()
    try {
      const preview = await previewRecipients(props.conversationId, { requestId, prompt, recipientIds: proposal.engineers })
      if (obsolete) return
      if (!preview.required?.includes(preview.hostId) || preview.hostId !== props.selector?.assistantId ||
          !proposal.engineers.every(id => preview.required.includes(id))) {
        reviewIssue.value = '当前主持或分工与预览不一致，请核对原请求。'
        return
      }
      review.value = { requestId, preview }
    } catch (cause) { if (!obsolete) reviewIssue.value = errorMessage(cause) }
  }, 260)
  cleanup(() => { obsolete = true; clearTimeout(timer) })
}, { immediate: true, flush: 'sync' })
function confirmPlan(choice: AudienceChoice) {
  if (!plan.value || !review.value || props.running) return
  act('send', { ...plan.value, review: { ...review.value, choice } })
}
</script>

<template>
  <article :id="'intake-' + item.id" class="mx-auto my-3 grid w-full min-w-0 max-w-3xl gap-2 px-3 text-sm" aria-label="待办理的频道消息" tabindex="-1">
    <div v-if="!inline || item.draft.text !== original?.bot.prompt && !item.legacy" class="max-w-[90%] justify-self-end whitespace-pre-wrap rounded-2xl bg-muted px-4 py-2 [overflow-wrap:anywhere]">{{ item.legacy && original ? original.bot.prompt : item.draft.text }}<small v-if="item.draft.images?.length"> · {{ item.draft.images.length }} 张图片</small></div>
    <div v-if="item.origin && projectName" class="text-xs text-muted-foreground">当前工程 · {{ projectName }}</div>
    <ChannelInitialization v-if="selection" :selection="selection" :conversation-id="conversationId" :take-submission="takeSubmission"
      :item="item" :disabled="disabled || locked || running" :can-bind="canBind"
      @bind="emit('bind', $event)" @cancel="act('cancel')" @edit="act('resume')" @status="emit('status', $event)" />
    <div v-else-if="judging || assigning" class="flex min-w-0 items-center gap-2 py-1 text-xs text-muted-foreground">
      <div role="status" aria-live="polite" aria-atomic="true" class="min-w-0">
        <span :key="assigning || 'matching'" class="match-step flex min-w-0 items-center gap-2">
          <Send v-if="assigning" :size="15" class="shrink-0 text-primary" aria-hidden="true" />
          <Loader2 v-else :size="15" class="shrink-0 text-primary motion-safe:animate-spin" aria-hidden="true" />
          <span class="truncate">{{ assigning ? '正在交给 ' + name(assigning) : '正在匹配接手助手…' }}</span>
        </span>
      </div>
      <Button v-if="!assigning" size="xs" variant="ghost" type="button" :disabled="disabled" @click="act('cancel')">取消请求</Button>
    </div>
    <div v-else class="grid min-w-0 gap-2 border-s-2 border-primary/40 ps-3">
      <div class="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span role="status">{{ item.legacy ? '待续办' : item.origin && !canResumeReadOnly ? '待核对' : item.kind === 'busy' ? (running ? '已收下 · 等待上一轮结束' : '已收下 · 等你继续') : item.kind === 'plan' ? '待确认分工' : readyToReview ? '待发送' : '待补充' }}</span>
        <span>尚未派工</span>
        <Button size="xs" variant="ghost" type="button" :disabled="disabled" @click="act('cancel')">取消请求</Button>
      </div>
      <fieldset :disabled="disabled || locked" class="grid min-w-0 gap-2">
        <template v-if="item.legacy">
          <p>原轮已结束，可按原始需求继续办理。旧答复仅供核对。</p>
          <Button size="sm" type="button" class="justify-self-start" :disabled="running" @click="act('continue')">继续处理</Button>
        </template>
        <template v-else-if="item.draft.continuation && item.kind === 'ready'">
          <p>{{ label }}</p>
          <p v-if="original && !canResumeReadOnly" class="text-xs text-muted-foreground">
            原接手人 {{ original.bot.assistantName }} · {{ original.bot.checkout?.name || '独立范围' }} · {{ original.bot.accessMode === 'readOnly' ? '只读' : '涉及写入' }}
          </p>
          <p v-if="item.draft.continuation.activity && !canResumeReadOnly" class="text-xs">
            原轮写入回执 {{ item.draft.continuation.activity.written }} 次，失败 {{ item.draft.continuation.activity.failed }} 次。可展开原轮依据与差异核对。
          </p>
          <p v-if="item.draft.expectedDelivery?.length" class="text-xs">待核验交付 · {{ item.draft.expectedDelivery.join('、') }}</p>
          <p v-for="text in item.draft.continuation.supplements" :key="text" class="whitespace-pre-wrap break-words text-xs">补充 · {{ text }}</p>
          <p v-if="item.draft.continuation.hasMaterials" class="text-xs">请核对所需材料，原图和引用不会自动重发。</p>
          <p v-if="!canResumeReadOnly" class="text-xs text-muted-foreground">请先核对原轮差异和未完成内容。选择接手人后，在输入区确认本次权限并发送。</p>
          <div class="flex flex-wrap gap-2">
            <Button v-if="canResumeReadOnly" type="button" size="sm" :disabled="running" @click="act('send')">继续处理</Button>
            <Button v-else type="button" size="sm" :disabled="running" @click="act('resume')">核对并继续</Button>
            <Button v-for="member in receiverOptions.filter(m => m.assistantId !== item.draft.assistantId)" :key="member.assistantId"
              type="button" size="sm" variant="outline" :disabled="running" @click="act('choose', { member: member.assistantId })">改由 {{ name(member.assistantId) }} 接手</Button>
          </div>
        </template>
        <template v-else-if="item.kind === 'scaffold'">
          <strong>要初始化哪种工程？</strong>
          <div class="flex flex-wrap gap-2">
            <div v-for="option in ['前端应用', 'Java 后端', '前后端一起']" :key="option" class="grid min-w-28 flex-1 content-start gap-1">
              <Button size="sm" type="button" variant="outline" :title="answerLabel(item, option)" @click="act('answer', { answer: option })">{{ option }}</Button>
              <small class="truncate text-muted-foreground">{{ answerLabel(item, option) }}</small>
            </div>
          </div>
          <Button size="xs" type="button" variant="link" class="justify-self-start" @click="other = true">其他工程类型</Button>
        </template>
        <template v-else-if="item.kind === 'project' && route.ask === 'project' && route.candidates?.length === 1">
          <p>{{ name(route.candidates[0]!) }} · {{ route.reason }}</p>
          <Button type="button" size="sm" variant="outline" class="justify-self-start" @click="act('project', { member: route.candidates[0] })">核对协作事项</Button>
        </template>
        <template v-else-if="item.kind === 'expand'">
          <p>{{ item.reason }}</p>
          <Button v-for="m in otherMembers" :key="m.assistantId" type="button" size="sm" variant="outline" class="justify-self-start" @click="act('expand', { member: m.assistantId })">加入 {{ name(m.assistantId) }} 并核对</Button>
          <Button type="button" size="sm" variant="ghost" class="justify-self-start" @click="act('resume')">调整原请求</Button>
        </template>
        <template v-else-if="item.kind === 'plan'">
          <strong>在现有工程初始化，两端分别生成并自验</strong>
          <select v-if="fronts.length" v-model="frontId" aria-label="选择前端成员" class="rounded-md border bg-background p-1">
            <option value="" disabled>选择前端成员</option>
            <option v-for="m in fronts" :key="m.assistantId" :value="m.assistantId">{{ describe(m) }}</option>
          </select>
          <label class="flex flex-wrap items-center gap-2">前端 · {{ describe(front) }}
            <Input v-if="same" v-model="directoryA" class="w-36" aria-label="前端目录" />
          </label>
          <select v-if="backs.length" v-model="backId" aria-label="选择后端成员" class="rounded-md border bg-background p-1">
            <option value="" disabled>选择后端成员</option>
            <option v-for="m in backs" :key="m.assistantId" :value="m.assistantId">{{ describe(m) }}</option>
          </select>
          <label class="flex flex-wrap items-center gap-2">后端 · {{ describe(back) }}
            <Input v-if="same" v-model="directoryB" class="w-36" aria-label="后端目录" />
          </label>
          <Button v-if="missingSetup" type="button" size="sm" variant="outline" class="justify-self-start" aria-haspopup="dialog"
            :disabled="running" @click="openSetup">{{ missingSetup === 'project' ? '选择工程' : '检查成员技能' }}</Button>
          <label>技术方案（可改）<Input v-model="stack" maxlength="180" /></label>
          <p v-if="!valid" role="alert">请填写两个不同的相对目录名。</p>
          <p class="text-xs text-muted-foreground">协调员负责分工和汇总。写入另行核权，遇到同名文件先停下。</p>
          <BotAudience v-if="review" plan :preview="review.preview" :busy="disabled || running" @confirm="confirmPlan" @cancel="paused = true" />
          <template v-else-if="plan && !disabled">
            <p v-if="reviewIssue" role="alert">{{ reviewIssue }}</p>
            <Button v-if="reviewIssue || paused" type="button" size="sm" variant="outline" class="justify-self-start" @click="paused = false; retry++">重新核对分工</Button>
            <small v-else role="status">正在核对接收范围…</small>
          </template>
          <Button type="button" size="sm" variant="ghost" class="justify-self-start" @click="act('resume')">调整请求</Button>
        </template>
        <template v-else-if="item.kind === 'selector' && !suggestion && selector?.selectorTag && !item.draft.reference &&
          !item.draft.composerReferences?.length && !/[\r\n\u2028\u2029]/u.test(item.draft.text.trim())">
          <strong>需要帮你判断由谁回答吗？</strong>
          <p class="text-xs text-muted-foreground">仅向 {{ selector.service }} 提供必要文字、成员职责和示例。只判断一次，不传图片、不调用工具。</p>
          <details v-if="!item.draft.images?.length">
            <summary class="cursor-pointer">可直接接收本题文字的成员（可选，已选 {{ Object.keys(receivers).length }} 位）</summary>
            <label v-for="m in receiverOptions" :key="m.assistantId" class="mt-2 flex items-start gap-2 text-xs">
              <Checkbox :model-value="receivers[m.assistantId] === m.deliveryTag" @update:model-value="value => selectReceiver(m, value === true)" />
              {{ name(m.assistantId) }} · {{ m.service }} · {{ m.projectName || '仅材料' }}
            </label>
          </details>
          <label class="flex items-center gap-2 text-xs"><Checkbox v-model="remember" />本频道记住相同范围</label>
          <div class="flex flex-wrap gap-2">
            <Button type="button" size="sm" @click="act('judge', { remember, receivers, service: selector.selectorTag })">{{ remember ? '记住并判断' : '仅本次判断' }}</Button>
            <Button type="button" size="sm" variant="outline" @click="act('decline')">不使用判断服务</Button>
          </div>
        </template>
        <template v-else-if="suggestion?.member">
          <p>{{ name(suggestion.member) }} 可以回答，当前接收条件需要核对。</p>
          <Button size="sm" type="button" :disabled="running" class="justify-self-start" @click="act('send')">交给该助手</Button>
        </template>
        <template v-else-if="suggestion?.kind === 'coordinate'">
          <p>这个问题可能需要多人共同完成。</p>
          <Button type="button" size="sm" variant="outline" class="justify-self-start" @click="act('coordinate')">核对新事项</Button>
        </template>
        <template v-else>
          <p>{{ item.kind === 'busy' ? (running ? '原轮结束后，由你决定何时继续。' : label) : item.kind === 'selector' || route.pending ? '请选择接手助手。普通文字问题会直接发送，也可以先补充说明。' : label }}</p>
          <p v-if="item.kind === 'clarify' && !route.retryRound && item.reason && route.mode !== 'clarify' && item.reason !== label" class="text-xs text-muted-foreground">{{ item.reason }}</p>
          <div class="flex flex-wrap gap-2">
            <Button v-for="member in (route.pending || item.kind === 'selector') && !route.choices?.length ? receiverOptions : []" :key="member.assistantId" type="button" size="sm" variant="outline" :disabled="running"
              @click="act('choose', { member: member.assistantId, answer: answer.trim() })">{{ name(member.assistantId) }}</Button>
            <Button v-for="id in route.choices" :key="id" type="button" size="sm" variant="outline" :disabled="running" @click="act('choose', { member: id, answer: answer.trim() })">{{ name(id) }}</Button>
            <Button v-if="missingSetup" type="button" size="sm" variant="outline" aria-haspopup="dialog"
              :disabled="running" @click="openSetup">{{ missingSetup === 'project' ? '选择工程' : '检查成员技能' }}</Button>
            <Button v-else-if="item.kind === 'clarify' && !route.retryRound && route.mode === 'direct' && route.readOnly && route.id && !route.independent &&
                !item.draft.images?.length && !item.draft.reference && !item.draft.composerReferences?.length"
              type="button" size="sm" :disabled="running" @click="act('send')">确认交给 {{ name(route.id) }} 答复</Button>
            <Button v-else type="button" size="sm" variant="outline" :disabled="running" @click="act('resume', { answer: answer.trim() })">{{ readyToReview ? '核对草稿' : '继续编辑' }}</Button>
          </div>
        </template>
        <details v-if="canLink" class="text-xs text-muted-foreground">
          <summary class="cursor-pointer">关联原任务</summary>
          <p class="my-2">当前文字将保留在历史中，按选中任务的原始需求办理。</p>
          <select v-model="linkId" class="max-w-full rounded border bg-background p-1" aria-label="选择原任务">
            <option value="" disabled>选择原任务</option>
            <option v-for="row in linkable" :key="row.id" :value="row.id">{{ row.id.slice(0,8) }} · {{ row.bot.prompt.slice(0,70) }}</option>
          </select>
          <Button type="button" size="sm" variant="outline" :disabled="running || !linkId" @click="act('continue', { member: linkId })">确认关联</Button>
        </details>
        <form v-if="!item.origin && !['plan', 'busy'].includes(item.kind) && !suggestion?.member && (item.kind !== 'scaffold' || other)" class="flex min-w-0 items-center gap-2" @submit.prevent="answer.trim() && act('answer', { answer: answer.trim() })">
          <small v-if="answer.trim()" class="max-w-[40%] truncate text-muted-foreground" :title="answerLabel(item, answer)">{{ answerLabel(item, answer) }}</small>
          <Input v-model="answer" aria-label="补充原问题" :placeholder="item.kind === 'scaffold' ? '说明技术栈或其他工程类型' : '补充原问题…'" maxlength="4000" />
          <Button size="sm" variant="outline" type="submit" :disabled="!answer.trim()">补充</Button>
        </form>
      </fieldset>
    </div>
    <details v-if="item.history?.length" class="text-xs text-muted-foreground">
      <summary class="cursor-pointer">历史处理记录（{{ item.history.length }} 条）</summary>
      <p v-for="h in item.history" :key="h.id + ':' + h.revision" class="my-2 whitespace-pre-wrap [overflow-wrap:anywhere]">{{ h.createdAt }} · {{ h.reason || '尚未派工' }} {{ h.text }}</p>
    </details>
  </article>
</template>

<style scoped>
@media (prefers-reduced-motion: no-preference) {
  .match-step { animation: match-in 160ms ease-out; }
  @keyframes match-in {
    from { opacity: 0; transform: translateY(3px); }
    to { opacity: 1; transform: translateY(0); }
  }
}
</style>
