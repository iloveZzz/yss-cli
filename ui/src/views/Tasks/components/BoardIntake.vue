<script setup lang="ts">
import StepPath from '@/components/workflow/StepPath.vue'
import { computed, nextTick, ref, watch } from 'vue'
import { ArrowRight, Check, ChevronRight, Copy, FolderGit2, ListChecks, RotateCcw } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import SingleSelect from '@/components/SingleSelect.vue'
import { duplicatePlan, type Work } from '@yss/protocol/acceptance-board'
import SignoffScope from './SignoffScope.vue'
import { scopeIssue } from '../schemas/signoff'
import { attemptFinished, isPrivatePlan, reviewConflict, type BoardAction } from '@/services/acceptance-board'
import { choices, person } from '../schemas/board'
import { useDispatchPreview } from '../hooks/useDispatchPreview'
import { useIntake, type IntakeProps } from '../hooks/useIntake'

const props = defineProps<IntakeProps>()
const emit = defineEmits<{ refresh: []; verify:[ids:string[]]; configureChannel: []; keep: []; self: [ids: string[]]; create: [action: BoardAction, key: string]; open: [id: string]; cancel: []; adjust: [] }>()
const {
  personal,
  brief,
  source,
  initial,
  purposes,
  purpose,
  transferred,
  projects,
  mapping,
  checking,
  projectError,
  reload,
  toggleProject,
  channels,
  draft,
  fields,
  transfer,
  ids,
  rows,
  acs,
  common,
  options,
  primary,
  primaryLabel,
  include,
  bound,
  canAccept,
  conflict,
  issue,
} = useIntake(props)
const direct = ref(props.resume?.direct ?? (!personal && !!initial.length && !brief.value && !props.parent))
const review = ref(props.resume?.review ?? direct.value)
const expanded = ref(props.resume?.expanded ?? (!!props.outside?.length || direct.value || !!props.showScope || !!(personal && props.parent && !props.inline) || (!personal && !initial.length && !!bound.value)))
const showAll = ref(props.resume?.showAll ?? false)
const editBrief = ref(props.resume?.editBrief ?? (brief.value && (!draft.value.title.trim() || !draft.value.product.trim())))
const editNotes = ref(props.resume?.editNotes ?? (personal && !draft.value.product.trim()))
const editProjects = ref(props.resume?.editProjects ?? false)
const advanced = ref(props.resume?.advanced ?? false)
function rememberView() {
  return {
    brief: brief.value, direct:direct.value, review: review.value, expanded: expanded.value, showAll: showAll.value,
    advanced: advanced.value, editBrief: editBrief.value, editNotes: editNotes.value, editProjects: editProjects.value,
  }
}
defineExpose({ brief, review, direct, transferred, back, rememberView })
const independent = ref(false)
const scroll = ref<HTMLElement>()
const copied = ref('')
const copyText = ref<HTMLTextAreaElement>()
const details = ref<HTMLDetailsElement>()
const channelInfo = computed(() => channels.value.find((c) => c.id === fields.value.channel))
const chosenBot = computed({
  get: () => draft.value.chosenBot ?? '',
  set: (value:string) => { draft.value.chosenBot = value },
})
const completion = computed({
  get: () => draft.value.completion ?? '人工核对',
  set: (value:string) => { draft.value.completion = value },
})
const canVerify = computed(() => !personal && !props.team && fields.value.responsibility==='实现' &&
  ids.value.length===1 && !!channelInfo.value?.coordinator)
const completionMode = computed(() => !canVerify.value ? undefined :
  completion.value==='候选核验通过' ? 'candidate' : completion.value==='已核验并写回' ? 'writeback' : undefined)
const eligibleBots = computed(() => {
  if (personal) return []
  const task = {
    id: '', personal, responsibility: fields.value.responsibility, projects: fields.value.projects,
    parent: props.parent?.id || '', links: [], proofs: [],
    scope: source?.version && bound.value ? { spec: source.specId, version: source.version, clauses: ids.value } : undefined,
  }
  return (channelInfo.value?.members ?? []).filter((m) =>
    m.available &&
    (!completionMode.value || m.id === channelInfo.value?.coordinator) &&
    (fields.value.responsibility !== '独立审查' || m.skills.includes('code-review')) &&
    (props.team
      ? !mapping.value || mapping.value.some((p) => p.project === m.project && fields.value.projects.includes(p.repo))
      : fields.value.projects.includes(m.project)) &&
    !reviewConflict(props.board.tasks, task, m.id),
  )
})
const candidate = computed(() => {
  const channel = channelInfo.value
  if (!channel) return
  const available = channel.members.filter((m) => m.available)
  const id = chosenBot.value || channel.defaultBot || (available.length === 1 ? available[0].id : '')
  return eligibleBots.value.find((m) => m.id === id)
})
const scopeSearch = ref('')
const scopeRows = computed(() => review.value && !verify.value ? acs.value : rows.value)
const visibleRows = computed(() => {
  const query = scopeSearch.value.trim().toLowerCase()
  return query
    ? scopeRows.value.filter((c) => [c.id, c.title, ...(c.frRefs ?? [])].join(' ').toLowerCase().includes(query))
    : scopeRows.value
})
const matchingIds = computed(() => new Set(visibleRows.value.map((c) => c.id)))
const allMatching = computed(() => visibleRows.value.every((c) => ids.value.includes(c.id)))
function toggleMatching() {
  const selected = new Set(ids.value)
  const remove = allMatching.value
  include(initial.filter((id) => matchingIds.value.has(id) ? !remove : selected.has(id)))
  touched.value = true
}
// Local acceptance goes through the same versioned ledger as the requirements page.
// Never silently downgrade a request to a single ordinary read-only chat turn.
const linked = computed(() => props.mode === '交办任务' && !personal && !props.parent && !props.team && (!!initial.length || !!ids.value.length))
const verify = computed(() => linked.value && fields.value.responsibility === '联调验证')
const verificationIssue = computed(() => conflict.value || (ids.value.some(id=>props.outside?.includes(id)) ? '请先移除筛选外的条件' : '') ||
  (!props.automatic || !source?.version || source.specId !== props.reader?.specId || source.version !== props.reader.version
    ? '请在本机当前版本发起联调验证。' : ''))
function autoVerify() {
  if (props.busy || !linked.value || !ids.value.length || verificationIssue.value) return
  emit('verify', [...ids.value])
}
const launch = computed(() => !completionMode.value && !!candidate.value && draft.value.useDefault &&
  !!candidate.value.deliveryTag && !personal && !brief.value)
const { checking: checkingDispatch, issue: dispatchIssue, recheck } = useDispatchPreview(
  () => channelInfo.value, () => review.value && launch.value ? candidate.value?.id ?? '' : '',
)
const owners = computed(() => props.board.members.filter(m=>m.roles.includes('manage') && m.roles.includes('view')))
const changeOwner = computed(()=> props.team && !props.board.notice && owners.value.some(m=>m.id!==props.board.actor))
const projectNames = computed(() => projects.value.filter((p) => fields.value.projects.includes(p.id)).map((p) => p.name))
const visibility = computed(() => (brief.value ? '仅本页暂存' : props.team && !personal ? '团队共享摘要' : '仅本机可见'))
const preview = computed(() =>
  [
    '【' + purpose.value + '】',
    draft.value.title,
    '预期成果：' + draft.value.product,
    '来源工程：' + (props.board.projects.find(p => p.id === source?.projectId)?.name || source?.projectId || source?.title || '当前工程'),
    ...(bound.value
      ? [
          '来源规格：' + (source?.sourcePath || source?.title),
          '版本：' + source?.version,
          '主需求：' + (primary.value || '待选择'),
          ...acs.value.map((c) =>
            [c.id, c.title, c.line && '第 ' + c.line + ' 行', c.frRefs?.join('、')].filter(Boolean).join(' · '),
          ),
        ]
      : []),
    '仅限本次引用范围。执行与写入须另行核对授权。',
  ].join('\n'),
)
const overlap = computed(() => [...props.board.tasks,...(props.board.related ?? [])].filter(t =>
  !t.hidden && !t.unsynced && !t.deliveryHistory && isPrivatePlan(t) === personal && t.id !== props.parent?.id && (!props.parent || t.parent === props.parent.id) &&
  (personal ? t.owner === props.board.actor : true) &&
  ((t.scope && t.scope.version === source?.version && t.scope.spec === source?.specId &&
    ids.value.some(id => t.scope?.clauses.includes(id))) || (!personal && t.projects.some(p => fields.value.projects.includes(p)) && t.title.trim() === draft.value.title.trim()))
))
const planMatch = (t:Work) => duplicatePlan(t,{
  title:draft.value.title, projects:fields.value.projects, owner:props.board.actor, parent:props.parent?.id ?? '',
},{spec:source?.specId ?? '',version:source?.version ?? '',primary:primary.value,clauses:ids.value})
const duplicates = computed(() => overlap.value.filter(t => personal ? planMatch(t) : t.stage !== '已结束' &&
  (t.title.trim() === draft.value.title.trim() || (ids.value.length > 0 && t.scope?.primary === primary.value &&
    ids.value.every(id => t.scope?.clauses.includes(id))))))
const occupied = computed(() => {
  if (props.team || personal || props.parent || verify.value) return
  return overlap.value.find(t => t.scope?.spec === source?.specId && t.scope?.version === source?.version &&
    t.scope?.path === (source?.sourcePath ?? source?.title) && t.scope?.clauses.some(id => ids.value.includes(id)) &&
    (t.stage !== '已结束' || t.attempts.some(a => !attemptFinished(a.status))) &&
    (t.delivery?.some(d => d.status === 'running' && ids.value.includes(d.clause)) ||
      !(fields.value.responsibility === '实现' && t.responsibility === '独立审查' ||
        fields.value.responsibility === '独立审查' && t.responsibility === '实现')))
})
const duplicate = computed(() => occupied.value || duplicates.value[0])
const duplicatePending = computed(() => !personal && review.value && !!duplicate.value && !independent.value)
const related = computed(() => {
  const strong = new Set(duplicates.value)
  const sorted = [...strong, ...overlap.value.filter(t => !strong.has(t))]
  return showAll.value ? sorted : sorted.slice(0, 2)
})
const projectChoice = computed(() => editProjects.value || (personal && projects.value.length>1 && draft.value.choseProjects) ||
  !fields.value.projects.length || !!projectError.value ||
  checking.value || projectNames.value.length !== fields.value.projects.length)
const hiddenIds = computed(() => ids.value.filter(id => props.outside?.includes(id)))
const requiresReview = computed(() => !personal || !!duplicate.value || !!hiddenIds.value.length)
const reviewBasis = computed(() => JSON.stringify([completionMode.value, draft.value.title, draft.value.product, ids.value, primary.value, fields.value,
  draft.value.useDefault, draft.value.signoffs, props.team, channelInfo.value, candidate.value,
  props.board.members, projectNames.value, overlap.value.map(t => [t.id,t.revision])]))
watch(reviewBasis, () => {
  if (review.value && !checking.value && !direct.value) back()
  independent.value = false
})
let editTarget = ''
function modify(field: string) {
  editTarget = field
  if (field === 'product') editNotes.value = true
  if (field === 'projects') editProjects.value = true
  if (['bot','owner','responsibility'].includes(field)) advanced.value = true
  if (review.value) return back()
  editTarget = ''
  void nextTick(() => focusField(field))
}
function focusField(field: string) {
  const el = scroll.value?.querySelector<HTMLElement>('[data-edit="' + field + '"]')
  const input = el?.querySelector<HTMLElement>('textarea, input:not([type=hidden]), button:not(:disabled)') || el
  input?.focus({ preventScroll: true })
  input?.scrollIntoView({ block: 'center' })
}
const formIssue = computed(() => {
  if (verify.value) return verificationIssue.value
  if (occupied.value) return '已有任务 #' + occupied.value.number + ' 承接部分或全部条款，请续办原任务或缩小范围。'
  if (issue.value) return issue.value
  if (completionMode.value && (!candidate.value || !draft.value.useDefault || candidate.value.id !== channelInfo.value?.coordinator))
    return '隔离研发需选择频道协调人作为执行助手'
  return canAccept.value && fields.value.needsAcceptance ? scopeIssue(draft.value.signoffs, ids.value) : ''
})
const hint = computed(() => formIssue.value || (!verify.value && duplicatePending.value ? '请查看已有工作，或确认独立登记' : ''))
const button = computed(() =>
  review.value
    ? personal
      ? duplicate.value ? '仍要独立创建' : '确认创建个人计划'
      : launch.value ? '确认只读执行' : overlap.value.length ? '确认独立登记' : '确认登记'
    : personal
      ? requiresReview.value
        ? duplicate.value ? '核对已有计划' : '核对本次范围'
        : props.parent ? '创建子任务' : '创建个人计划'
      : '核对交办',
)
const touched = ref(false)
const error = computed(() => (touched.value ? conflict.value : ''))
watch(preview, () => {
  copied.value = ''
})
watch([purpose, brief, review], async () => {
  copied.value = ''
  scopeSearch.value = ''
  const field = editTarget
  editTarget = ''
  expanded.value = field === 'scope' || !!(personal && props.parent && !props.inline) || (!initial.length && !!bound.value)
  editBrief.value = brief.value && (!draft.value.title.trim() || !draft.value.product.trim() || purpose.value === '自定义')
  touched.value = false
  await nextTick()
  if (field) return focusField(field)
  scroll.value?.scrollTo(0, 0)
  scroll.value?.focus({ preventScroll: true })
})
watch(
  () => overlap.value.map((t) => t.id).join(','),
  () => {
    independent.value = false
  },
)
function toggle(id: string) {
  include(ids.value.includes(id) ? ids.value.filter((i) => i !== id) : initial.filter((i) => i === id || ids.value.includes(i)))
  touched.value = true
}
function back() {
  if (review.value) {
    direct.value = false
    review.value = false
    independent.value = false
  } else if (transferred.value) brief.value = true
  else emit('cancel')
}
async function copy() {
  const text = preview.value
  try {
    await navigator.clipboard.writeText(text)
    if (!brief.value || preview.value !== text) return
    copied.value = '草稿已复制，未发送消息'
  } catch {
    if (!brief.value || preview.value !== text) return
    if (details.value) details.value.open = true
    await nextTick()
    copyText.value?.focus()
    copyText.value?.select()
    copied.value = '请复制已选内容'
  }
}
function submit() {
  if (hint.value || props.busy || brief.value || checkingDispatch.value || dispatchIssue.value) return
  if (verify.value) return autoVerify()
  if (requiresReview.value && !review.value) {
    review.value = true
    return
  }
  emit(
    'create',
    {
      kind: 'create',
      ...fields.value,
      signoffs: canAccept.value && fields.value.needsAcceptance ? draft.value.signoffs : undefined,
      needsAcceptance: canAccept.value && fields.value.needsAcceptance,
      dispatchTarget: launch.value && candidate.value && channelInfo.value
        ? {conversation:channelInfo.value.conversation,tag:candidate.value.deliveryTag!} : undefined,
      dispatchRequest: launch.value ? draft.value.key.replaceAll('-','') : undefined,
      independent: independent.value || (personal && review.value && !!duplicate.value) || undefined,
      completion: completionMode.value,
      initialBot: draft.value.useDefault && candidate.value ? candidate.value.id : undefined,
      title: draft.value.title,
      product: draft.value.product,
      personal,
      parent: props.parent?.id ?? '',
      primary: primary.value,
      spec: bound.value ? source!.specId : '',
      version: bound.value ? source!.version! : '',
      clauses: ids.value,
    },
    draft.value.key,
  )
}
</script>
<template>
  <div v-if="inline" class="acb-box inline-plan" @keydown.esc.stop="!busy && emit('cancel')">
    <label>子任务名称
      <Input :model-value="draft.title" @update:model-value="draft.title = String($event)" maxlength="1200" aria-label="子任务名称"
        placeholder="输入子任务名称" @keydown.enter.prevent="!$event.isComposing && !duplicate && submit()" />
    </label>
    <div class="acb-line"><small>继承 #{{ parent?.number }} · {{ primary }} · {{ ids.length }} 条验收 · {{ projectNames.length }} 个工程</small>
      <button type="button" class="accent" :disabled="busy" @click="emit('adjust')">调整范围和说明</button>
    </div>
    <small v-if="duplicate" role="status">与 #{{ duplicate.number }}「{{ duplicate.title }}」可能重复。{{ review ? '独立创建会保留原任务。' : '可先调整范围。' }}</small>
    <small v-if="hint && draft.title" class="intake-error">{{ hint }}</small>
    <div class="acb-line">
      <Button variant="ghost" :disabled="busy" @click="emit('cancel')">取消</Button>
      <Button :disabled="busy || !!hint" @click="submit">{{ button }}</Button>
    </div>
  </div>
  <template v-else>
  <div ref="scroll" class="acb-scroll intake" tabindex="-1">
    <div v-if="brief" class="intake-purpose" role="group" aria-label="草稿用途">
      <button v-for="item in purposes" :key="item" :aria-pressed="purpose === item" @click="purpose = item">{{ item }}</button>
    </div>
    <StepPath v-else-if="!personal && !verify" title="交办步骤" :current="review ? 2 : 1"
      :labels="[transferred ? '草稿转交办' : '填写任务', '确认安排']" />
    <div v-if="linked && (verify || (direct && fields.responsibility==='交付' && automatic))" class="acb-line">
      <b v-if="verify">仅验收</b>
      <small>只核验所选条件，不改代码</small>
      <Button v-if="!verify" :disabled="busy || !!verificationIssue" @click="autoVerify">直接验收 {{ids.length}} 条</Button>
      <Button v-else variant="ghost" @click="fields.responsibility='交付'">返回普通交办</Button>
    </div>
    <div v-else-if="!personal && !brief && !parent && !checking && !candidate && !completionMode" class="acb-box">
      <b>{{ eligibleBots.length ? '请选择执行助手' : !channelInfo && channels.length ? '请选择交办频道' : channelInfo ? '当前工程和职责没有匹配的助手' : '暂无可用频道' }}</b>
      <div class="acb-line">
        <Button v-if="eligibleBots.length" :disabled="busy" @click="modify('bot')">选择助手</Button>
        <Button v-else-if="!channelInfo && channels.length" :disabled="busy" @click="modify('channel')">选择频道</Button>
        <Button v-if="ids.length" variant="outline" :disabled="busy || !!conflict" @click="emit('self', [...ids])">我来处理</Button>
        <Button variant="outline" :disabled="busy" @click="emit('keep')">先存草稿</Button>
        <Button variant="ghost" :disabled="busy" @click="emit('configureChannel')">配置频道</Button>
      </div>
    </div>
    <div v-if="hiddenIds.length" class="acb-line">
      <details class="grow">
        <summary>包含筛选外 {{ hiddenIds.length }} 条</summary>
        <small>{{ hiddenIds.join('、') }}</small>
      </details>
      <Button v-if="hiddenIds.length < ids.length" variant="outline" @click="include(ids.filter(id => !hiddenIds.includes(id)))">移除筛选外条款</Button>
    </div>
    <div v-if="personal && parent" class="plan-origin">
      <b>上级计划 #{{ parent.number }} · {{ parent.title }}</b>
      <small>仅可缩小上级的验收和工程范围</small>
    </div>
    <details v-if="brief" ref="details" class="intake-preview" :open="!editBrief">
      <summary>草稿与引用 · {{ preview.length }} 字</summary>
      <textarea ref="copyText" readonly rows="6" :value="preview" aria-label="引用预览" />
    </details>
    <div data-edit="scope" tabindex="-1" v-if="source && (initial.length || bound || !review)" class="intake-scope">
      <div class="acb-line">
        <button class="intake-toggle" :aria-expanded="expanded" @click="expanded = !expanded">
          <ListChecks class="accent" />
          <strong>{{ ids.length ? '本次 ' + ids.length + ' 条验收条件' : initial.length ? '未选条款' : bound ? primaryLabel || '已关联规格' : '关联规格（可选）' }}</strong>
          <span v-if="(initial.length || bound) && !expanded && !review">{{ source.title }}<template v-if="personal"> · {{ source.version?.slice(0, 12) }}</template></span>
          <span v-if="initial.length && initial.length !== ids.length">原选 {{ initial.length }} 条</span>
          <ChevronRight :class="{ turned: expanded }" />
        </button>
        <button v-if="review && !verify" class="accent" @click="modify('scope')">修改范围</button>
        <button v-if="!review && initial.length && initial.length !== ids.length" class="accent" @click="include([...initial])">
          <RotateCcw /> 恢复原选
        </button>
      </div>
      <small v-if="expanded || review">{{ source.title }} · {{ source.version?.slice(0, 12) }}</small>
      <template v-if="expanded">
        <small v-if="initial.length && !review && !verify && !parent">仅调整本次范围，不改列表勾选</small>
        <div v-if="scopeRows.length > 7 || scopeSearch" class="acb-line scope-search">
          <Input v-model="scopeSearch" type="search" placeholder="搜索条款、需求编号或标题" aria-label="搜索本次验收条件" />
          <template v-if="scopeSearch.trim()">
            <small role="status">匹配 {{ visibleRows.length }} 条</small>
            <button v-if="initial.length && (!review || verify) && visibleRows.length" class="accent" @click="toggleMatching">
              {{ allMatching ? '取消勾选匹配项' : '勾选匹配项' }}
            </button>
            <button class="accent" @click="scopeSearch = ''">清空搜索</button>
          </template>
        </div>
        <div class="intake-rows">
          <label v-for="c in visibleRows" :key="c.id" class="acb-line">
            <Checkbox
              v-if="initial.length && (!review || verify)"
              :aria-label="'本次包含 ' + c.id"
              :model-value="ids.includes(c.id)"
              @update:model-value="toggle(c.id)"
            />
            <span
              >{{ hiddenIds.includes(c.id) ? '筛选外 · ' : '' }}{{ c.id }}　{{ c.title
              }}<small>{{ c.frRefs?.join(' · ') }}{{ c.line ? ' · 第 ' + c.line + ' 行' : '' }}</small></span
            >
          </label>
        </div>
      </template>
      <div v-if="common.length === 1 || (personal && parent) || (review && (primaryLabel || !ids.length))" v-show="personal || expanded || review || !!parent" class="intake-main">
        <Check v-if="common.length === 1" class="accent" /><span v-if="personal || common.length!==1">{{personal && !parent && common.length===1 ? '唯一共同需求' : '主需求'}}</span>{{ primaryLabel || '工程维护' }}
      </div>
      <label v-else-if="!brief && !verify && (ids.length || !initial.length)" v-show="expanded || !!ids.length || !!bound || !!conflict"
        >主需求
        <SingleSelect
          :model-value="primary"
          aria-label="主需求"
          :placeholder="ids.length ? '请选择主需求' : '不绑定规格'"
          :options="ids.length ? options : [{ value: '', label: '不绑定规格' }, ...options]"
          @update:model-value="fields.primary = $event"
        />
        <small v-if="ids.length && !primary">{{
          common.length ? '有 '+common.length+' 项共同需求，请选主归属' : '没有共同需求，按所选主需求分组，保留原关联'
        }}</small>
      </label>
    </div>
    <template v-if="!verify && !review">
      <button v-if="brief" class="accent self-start" :aria-expanded="editBrief" @click="editBrief = !editBrief">{{ editBrief ? '收起编辑' : '修改说明和预期成果' }}</button>
      <label v-if="!brief || editBrief || !draft.title.trim() || conflict" data-edit="goal" @focusin="brief && (editBrief = true)">
        <span class="acb-line">{{ personal ? (parent ? '子任务名称' : '计划名称') : brief ? '给 Bot 的说明' : '交付目标' }}<span class="grow"/><small v-if="!personal">{{ draft.title.length }} / 1200</small></span>
        <Input
          v-if="personal"
          v-model="draft.title"
          :aria-label="parent ? '子任务名称' : '计划名称'"
          maxlength="1200"
          required
          :aria-describedby="error ? 'intake-error' : undefined"
          placeholder="填写名称"
          @blur="touched = true"
        />
        <Textarea
          v-else
          v-model="draft.title"
          rows="2"
          required
          maxlength="1200"
          :aria-describedby="error ? 'intake-error' : undefined"
          placeholder="填写目标，或输入完整的 FR、AC 编号"
          @blur="touched = true"
        />
      </label>
      <button v-if="personal && parent" class="accent self-start" :aria-expanded="editNotes" @click="editNotes = !editNotes">{{ editNotes ? '收起说明' : '查看或修改说明' }}</button>
      <label v-if="(personal ? !parent || editNotes : !brief || editBrief) || !draft.product.trim() || conflict" data-edit="product" @focusin="personal ? (editNotes = true) : brief && (editBrief = true)"
        >{{ personal ? (parent ? '子任务说明' : '计划说明') : '预期成果' }}
        <Textarea
          v-model="draft.product"
          rows="2"
          required
          maxlength="3000"
          placeholder="说明交付内容和核对方式"
          :aria-describedby="error ? 'intake-error' : undefined"
          @blur="touched = true"
        />
      </label>
      <p v-if="error" id="intake-error" class="intake-error">{{ error }}</p>
      <template v-if="!brief && !verify">
        <div v-if="!personal && !parent && ((team && channels.length === 1 && channelInfo) || (!team && !channels.length && !fields.channel))" data-edit="channel" tabindex="-1">交办频道　{{ channelInfo?.name || '仅在本机登记' }}</div>
        <label data-edit="channel" v-else-if="!personal && !parent"
          >交办频道
          <SingleSelect
            v-model="fields.channel"
            aria-label="交办频道"
            :disabled="!!team && !channels.length"
            :placeholder="channels.length ? '请选择频道' : '暂无已同步的频道'"
            :options="[
              ...(!team ? [{ value: '', label: '仅在本机登记' }] : []),
              ...channels.map((c) => ({ value: c.id, label: c.name })),
            ]"
          />
        </label>
        <div v-if="!projectChoice" class="acb-line" data-edit="projects" tabindex="-1">
          <FolderGit2 /><span>执行工程 · {{ projectNames.join('、') }}</span>
          <button v-if="projects.length > 1" class="accent" @click="editProjects = true">调整工程</button>
        </div>
        <fieldset v-else data-edit="projects" tabindex="-1" class="intake-projects">
          <legend>执行工程 <small v-if="personal && projects.length > 1">可多选 · 已选 {{ fields.projects.length }} 项</small></legend>
          <small v-if="checking">正在核对频道工程…</small>
          <Button v-else-if="projectError" variant="outline" @click="reload++">重新核对工程</Button>
          <div v-else-if="personal && projects.length === 1 && fields.projects.includes(projects[0].id)" class="acb-line intake-project"><FolderGit2 />{{ projects[0].name }}</div>
          <template v-else>
            <label v-for="p in projects" :key="p.id" class="acb-line">
              <Checkbox
                :model-value="fields.projects.includes(p.id)"
                @update:model-value="(v) => toggleProject(p.id, v === true)"
              />
              {{ p.name }}
            </label>
            <small v-if="!projects.length">{{ mapping ? '频道范围内暂无可用工程' : '请在工作台登记可用工程' }}</small>
          </template>
        </fieldset>
        <button v-if="!personal" class="acb-line accent" :aria-expanded="advanced" @click="advanced = !advanced">
          更多执行设置 <small>{{ fields.responsibility }} · {{ candidate && draft.useDefault ? candidate.name : '暂不关联助手' }}</small>
          <ChevronRight :style="{transform: advanced ? 'rotate(90deg)' : ''}" />
        </button>
        <template v-if="!personal && advanced">
          <label v-if="changeOwner" data-edit="owner">指定负责人
            <SingleSelect v-model="fields.owner" aria-label="指定负责人" :options="owners.map(m=>({value:m.id,label:person(m.id)}))" />
          </label>
          <label v-if="canVerify">自动完成条件<SingleSelect v-model="completion" :options="choices(['人工核对','候选核验通过','已核验并写回'])" /></label>
          <label data-edit="responsibility">交付职责<SingleSelect v-model="fields.responsibility" aria-label="职责"
            :options="choices(['交付', '子任务', '实现', '独立审查', '联调验证', '工程维护'])" /></label>
        <div data-edit="bot" tabindex="-1">
          <div class="acb-line">执行助手<span class="grow"/><small>{{ completionMode ? '需另行授权隔离研发' : '本次只读' }}</small></div>
          <SingleSelect
            v-if="eligibleBots.length"
            :model-value="candidate && draft.useDefault ? candidate.id : ''"
            aria-label="执行助手"
            :options="[
              { value: '', label: '暂不关联' },
              ...eligibleBots.map((m) => ({ value: m.id, label: m.name + ' · ' + m.duty })),
            ]"
            @update:model-value="chosenBot = $event; draft.useDefault = !!$event"
          />
          <small v-else>{{ channelInfo ? '请核对执行工程、职责和频道成员' : '先选择交办频道' }}</small>
        </div>
        </template>
        <div v-if="canAccept" data-edit="endpoint" tabindex="-1"><b>完成条件</b>
          <div class="intake-purpose">
            <button :aria-pressed="!fields.needsAcceptance" @click="fields.needsAcceptance=false">提交工程成果</button>
            <button :aria-pressed="fields.needsAcceptance" @click="fields.needsAcceptance=true">还需业务确认</button>
          </div>
        </div>
        <SignoffScope v-if="canAccept && fields.needsAcceptance" v-model="draft.signoffs" :clauses="ids" />
      </template>
    </template>
    <template v-else-if="!verify">
      <div v-if="completionMode" class="acb-box">
        <b>本次不授权写入</b>
        <small>登记后再确认执行者、文件范围和验证器。</small>
      </div>
      <div v-if="personal && duplicate" class="acb-box">#{{ duplicate.number }} {{ planMatch(duplicate) }}。独立创建将保留原计划。</div>
      <div class="intake-review">
        <div class="acb-line">{{ personal ? '计划名称' : '交付目标' }}<span class="grow"/><button class="accent" @click="modify('goal')">修改目标</button></div><strong class="preserve">{{ draft.title }}</strong>
        <div class="acb-line">{{ personal ? '计划说明' : '预期成果' }}<span class="grow"/><button class="accent" @click="modify('product')">修改成果</button></div>
        <p class="preserve">{{ draft.product }}</p>
      </div>
      <dl class="intake-info">
        <dt>可见范围</dt>
        <dd>{{ visibility }}{{ channelInfo ? ' · ' + channelInfo.name : '' }} <button v-if="!personal && !parent && channels.length > (team && channelInfo ? 1 : 0)" class="accent" @click="modify('channel')">修改频道</button></dd>
        <dt>执行工程</dt>
        <dd>{{ projectNames.join('、') }} <button v-if="projects.length > 1" class="accent" @click="modify('projects')">修改工程</button></dd>
        <template v-if="!personal">
          <dt>负责人</dt>
          <dd>{{ person(fields.owner) }} <button v-if="changeOwner" class="accent" @click="modify('owner')">指定负责人</button></dd>
          <dt>交付职责</dt><dd>{{ fields.responsibility }} <button class="accent" @click="modify('responsibility')">修改职责</button></dd>
          <dt v-if="canAccept">交付方式</dt>
          <dd v-if="canAccept">{{ fields.needsAcceptance ? '业务签收' : '工程交付' }}
            <button class="accent" @click="modify('endpoint')">修改方式</button>
            <template v-if="canAccept && fields.needsAcceptance">
              <p v-for="(item,i) in draft.signoffs" :key="i">{{ item.branch }} · {{ item.clauses.join('、') }}</p>
            </template></dd>
          <template v-if="!canAccept || !fields.needsAcceptance">
            <dt>完成条件</dt><dd>{{ canVerify ? completion : '人工核对成果' }}</dd>
          </template>
          <dt>执行助手</dt>
          <dd>
            {{ candidate && draft.useDefault ? candidate.name + ' · ' + candidate.duty : '暂不关联' }} <button class="accent" @click="modify('bot')">修改助手</button>
          </dd>
        </template>
      </dl>
    </template>
    <div v-if="overlap.length && !brief && !verify" data-edit="matches" tabindex="-1" class="intake-matches" :class="{ summarized: !showAll }">
      <div class="acb-line">已有相关{{ personal ? '个人计划' : '任务' }} · {{ overlap.length }}<span class="grow"/><button v-if="overlap.length > 2" class="accent" :aria-expanded="showAll" @click="showAll = !showAll">{{ showAll ? '收起' : '查看全部' }}</button></div>
      <small v-if="occupied" role="status">#{{ occupied.number }} 已承接所选条款，请续办原任务。</small>
      <small v-else-if="personal && duplicate && !review" role="status">#{{duplicate.number}} {{planMatch(duplicate)}}。可打开核对，返回保留输入。</small>
      <small v-else-if="!personal && duplicate" role="status">#{{ duplicate.number }} {{ duplicate.title.trim() === draft.title.trim() ? '同名' : '已覆盖全部范围' }}{{ duplicates.length > 1 ? '，另有 ' + (duplicates.length - 1) + ' 项可能重复' : '' }}，可直接续办。</small>
      <small v-else-if="!personal && review">独立登记不继承成果和签收。</small>
      <Button v-for="t in related" :key="t.id" :data-return-id="'related:' + t.id" variant="outline" @click="emit('open', t.id)">
        <span :title="t.title">{{t.originLink?.title}} #{{ t.number }} {{ t.title }}</span><span class="grow"/><small>{{ t.stage }}</small><ChevronRight/>
      </Button>
      <label v-if="review && !personal && duplicate && !occupied" class="acb-line"><Checkbox v-model="independent"/>独立登记，不沿用已有成果和签收</label>
    </div>
  </div>
  <footer class="intake-footer">
    <small v-if="dispatchIssue" class="intake-error" role="alert">{{ dispatchIssue }}</small>
    <small v-else-if="checkingDispatch" role="status">正在核对频道和助手…</small>
    <small v-else-if="!verify || hint" :role="hint ? 'alert' : 'status'" :class="{ 'intake-error': hint && (touched || verify) }">{{
      hint ||
      (brief && copied) ||
      (brief
        ? '复制不发送 · 转交办使用副本'
        : personal
          ? parent ? '子任务进度独立记录' : '仅自己可见 · 个人计划'
          : visibility + (launch ? ' · 只读执行一次，发送目标、成果要求与规格范围' : completionMode ? ' · 仅登记，需另行授权隔离研发' : ' · 仅登记，不启动 Bot'))
    }}</small>
    <div class="acb-line">
      <Button variant="ghost" :disabled="busy" @click="verify ? emit('cancel') : back()">{{
        verify ? '取消' : review ? direct ? '修改安排' : '返回修改' : transferred ? '返回草稿' : brief ? '暂存关闭' : '取消'
      }}</Button>
      <span class="grow" />
      <template v-if="brief">
        <Button variant="outline" :disabled="!!issue" @click="transfer">转为交办</Button>
        <Button :disabled="!!issue" @click="copy"><Copy />复制草稿</Button>
      </template>
      <Button v-else-if="verify" :disabled="busy || !!hint" @click="submit">验收 {{ids.length}} 条</Button>
      <Button v-else-if="duplicatePending && !formIssue" variant="outline" :disabled="busy" @click="focusField('matches')">核对重复项</Button>
      <Button v-else-if="dispatchIssue" :disabled="busy" @click="emit('refresh'); recheck()">刷新并核对</Button>
      <Button v-else :disabled="busy || !!hint || checkingDispatch" @click="submit">{{ button }}<ArrowRight v-if="!review && !personal" /></Button>
    </div>
  </footer>
  </template>
</template>

<style scoped>
.scope-search {
  flex-wrap: wrap;
}
.scope-search input {
  flex: 1 1 12rem;
}
</style>
