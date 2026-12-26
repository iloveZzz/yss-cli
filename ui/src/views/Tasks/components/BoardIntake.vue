<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { ArrowRight, Check, ChevronRight, Copy, FolderGit2, ListChecks, RotateCcw } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import SingleSelect from '@/components/SingleSelect.vue'
import SignoffScope from './SignoffScope.vue'
import { scopeIssue } from '../schemas/signoff'
import { isPrivatePlan, reviewConflict, type BoardAction } from '@/services/acceptance-board'
import { choices, person } from '../schemas/board'
import { useIntake, type IntakeProps } from '../hooks/useIntake'

const props = defineProps<IntakeProps>()
const emit = defineEmits<{ configureChannel: []; keep: []; self: [ids: string[]]; create: [action: BoardAction, key: string]; open: [id: string]; cancel: []; adjust: [] }>()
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
const expanded = ref(props.resume?.expanded ?? (!!props.outside?.length || direct.value || !!props.showScope || !!(personal && props.parent && !props.inline) || (!personal && !initial.length)))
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
const candidate = computed(() => {
  const c = channelInfo.value
  return (
    !personal &&
    c?.members.find(
      (m) =>
        m.id === (chosenBot.value || c.defaultBot || (c.members.filter(x=>x.available).length===1 ? c.members.find(x=>x.available)?.id : '')) &&
        m.available &&
        !reviewConflict(props.board.tasks, {
          id:'', personal, responsibility:fields.value.responsibility, projects:fields.value.projects,
          parent:props.parent?.id || '', links:[], proofs:[],
          scope:source?.version && bound.value ? {spec:source.specId,version:source.version,clauses:ids.value} : undefined
        },m.id) &&
        (props.team
          ? !mapping.value || mapping.value.some((p) => p.project === m.project && fields.value.projects.includes(p.repo))
          : fields.value.projects.includes(m.project)) &&
        (fields.value.responsibility !== '独立审查' || m.skills.includes('code-review')),
    )
  )
})
const launch = computed(() => !completionMode.value && !!candidate.value && draft.value.useDefault &&
  !!candidate.value.deliveryTag && !personal && !brief.value)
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
  !t.hidden && !t.unsynced && isPrivatePlan(t) === personal && t.id !== props.parent?.id && (!props.parent || t.parent === props.parent.id) &&
  (personal ? t.owner === props.board.actor : true) &&
  ((t.scope && t.scope.version === source?.version && t.scope.spec === source?.specId &&
    ids.value.some(id => t.scope?.clauses.includes(id))) || (!personal && t.projects.some(p => fields.value.projects.includes(p)) && t.title.trim() === draft.value.title.trim()))
))
const duplicates = computed(() => overlap.value.filter(t => t.stage !== '已结束' &&
  (t.title.trim() === draft.value.title.trim() || (ids.value.length > 0 && t.scope?.primary === primary.value &&
    ids.value.every(id => t.scope?.clauses.includes(id))))))
const duplicate = computed(() => duplicates.value[0])
const related = computed(() => {
  const strong = new Set(duplicates.value)
  const sorted = [...strong, ...overlap.value.filter(t => !strong.has(t))]
  return showAll.value ? sorted : sorted.slice(0, 2)
})
const projectChoice = computed(() => editProjects.value || !fields.value.projects.length || !!projectError.value ||
  checking.value || projectNames.value.length !== fields.value.projects.length)
const hiddenIds = computed(() => ids.value.filter(id => props.outside?.includes(id)))
const requiresReview = computed(() => !personal || !!duplicate.value || !!hiddenIds.value.length)
const reviewBasis = computed(() => JSON.stringify([completionMode.value, draft.value.title, draft.value.product, ids.value, primary.value, fields.value, props.team, channelInfo.value, candidate.value,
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
  back()
}
function focusField(field: string) {
  const el = scroll.value?.querySelector<HTMLElement>('[data-edit="' + field + '"]')
  const input = el?.querySelector<HTMLElement>('textarea, input:not([type=hidden]), button:not(:disabled)') || el
  input?.focus({ preventScroll: true })
  el?.scrollIntoView({block:'center'})
}
const hint = computed(
  () => issue.value || (completionMode.value && (!candidate.value || !draft.value.useDefault ||
    candidate.value.id!==channelInfo.value?.coordinator) ? '隔离研发需选择频道协调人作为执行助手' : '') || (canAccept.value && fields.value.needsAcceptance && scopeIssue(draft.value.signoffs,ids.value)) || (!personal && review.value && duplicate.value && !independent.value ? '请查看已有工作，或确认独立登记' : ''),
)
const button = computed(() =>
  review.value
    ? personal
      ? duplicate.value ? '仍要独立创建' : '确认创建个人计划'
      : launch.value ? '确认并开始执行' : overlap.value.length ? '确认独立登记' : '确认登记'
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
  const field = editTarget
  editTarget = ''
  expanded.value = field === 'scope' || !!(personal && props.parent && !props.inline) || !initial.length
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
  try {
    await navigator.clipboard.writeText(preview.value)
    copied.value = '草稿已复制，未发送消息'
  } catch {
    if (details.value) details.value.open = true
    await nextTick()
    copyText.value?.focus()
    copyText.value?.select()
    copied.value = '请复制已选内容'
  }
}
function submit() {
  if (hint.value || props.busy || brief.value) return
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
      independent: independent.value || undefined,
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
    <small v-if="duplicate" role="status">在办子任务 #{{ duplicate.number }}「{{ duplicate.title }}」同名或覆盖本次范围。可调整范围或独立创建。</small>
    <small v-if="review && duplicate">请确认仍需新增，已有子任务将保留。</small>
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
    <div v-else-if="!personal" class="acb-line intake-steps">
      <span :class="{ accent: !review }">{{ transferred ? '草稿转交办' : '填写任务' }}</span>
      <ChevronRight /><span :class="{ accent: review }">确认安排</span>
    </div>
    <div v-if="!personal && !brief && !parent && !checking && !candidate && !completionMode" class="acb-box">
      <b>{{ channels.length ? '尚未选择可用助手' : '当前没有可用频道' }}</b>
      <small>先存草稿可从相同入口恢复。仅登记会保留任务编号，配置和确认前不会执行。</small>
      <div class="acb-line">
        <Button v-if="ids.length" :disabled="busy || !!conflict" @click="emit('self', [...ids])">我来处理</Button>
        <Button variant="outline" :disabled="busy" @click="emit('keep')">先存草稿</Button>
        <Button variant="ghost" :disabled="busy" @click="emit('configureChannel')">去配置频道并返回</Button>
      </div>
    </div>
    <div v-if="hiddenIds.length" class="acb-box">
      <b>筛选外 {{ hiddenIds.length }} 条 · {{ hiddenIds.join('、') }}</b>
      <Button v-if="hiddenIds.length < ids.length" variant="outline" @click="include(ids.filter(id => !hiddenIds.includes(id)))">只处理当前可见</Button>
    </div>
    <div v-if="personal && parent" class="plan-origin">
      <b>上级计划 #{{ parent.number }} · {{ parent.title }}</b>
      <small>继承上级主需求，仅可缩小验收和工程范围。</small>
    </div>
    <details v-if="brief" ref="details" class="intake-preview" open>
      <summary>草稿全文 · {{ preview.length }} 字，含完整引用</summary>
      <textarea ref="copyText" readonly rows="10" :value="preview" aria-label="引用预览" />
    </details>
    <div data-edit="scope" tabindex="-1" v-if="source && (initial.length || bound || !review)" class="intake-scope">
      <div class="acb-line">
        <button class="intake-toggle" :aria-expanded="expanded" @click="expanded = !expanded">
          <ListChecks class="accent" />
          <strong>{{ ids.length ? '本次 ' + ids.length + ' 条验收条件' : initial.length ? '未选条款' : source.title }}</strong>
          <span v-if="initial.length && !expanded && !review">{{ source.title }}</span>
          <span v-if="initial.length && initial.length !== ids.length">原选 {{ initial.length }} 条</span>
          <ChevronRight :class="{ turned: expanded }" />
        </button>
        <button v-if="review" class="accent" @click="modify('scope')">修改范围</button>
        <button v-if="personal && !review && !parent && initial.length > 1" class="accent" @click="expanded = !expanded">{{ expanded ? '查看引用' : '调整本次范围' }}</button>
        <button v-if="!review && initial.length && initial.length !== ids.length" class="accent" @click="include([...initial])">
          <RotateCcw /> 恢复原选
        </button>
      </div>
      <small v-if="expanded || review">{{ source.title }} · {{ source.version?.slice(0, 12) }}</small>
      <template v-if="expanded">
        <small v-if="initial.length && !review && !parent">仅调整本次范围，列表勾选保持不变</small>
        <div class="intake-rows">
          <label v-for="c in review ? acs : rows" :key="c.id" class="acb-line">
            <Checkbox
              v-if="initial.length && !review"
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
      <div v-if="common.length === 1 || (personal && parent) || (review && (primaryLabel || !ids.length))" v-show="expanded || review || !!parent" class="intake-main">
        <Check v-if="common.length === 1" class="accent" /><span v-else>主需求</span>{{ primaryLabel || '工程维护' }}
      </div>
      <label v-else-if="!brief && (ids.length || !initial.length)"
        >主需求
        <SingleSelect
          :model-value="primary"
          aria-label="主需求"
          :placeholder="ids.length ? '请选择主需求' : '不绑定规格'"
          :options="ids.length ? options : [{ value: '', label: '不绑定规格' }, ...options]"
          @update:model-value="fields.primary = $event"
        />
        <small v-if="ids.length">{{
          common.length ? '多项需求共同关联，请选择主归属' : '没有共同需求，请选择分组，原有条款关联将保留'
        }}</small>
      </label>
    </div>
    <template v-if="!review">
      <button v-if="brief" class="accent self-start" :aria-expanded="editBrief" @click="editBrief = !editBrief">{{ editBrief ? '收起编辑' : '修改说明和预期成果' }}</button>
      <b v-if="!personal && !brief">要做什么</b>
      <label v-if="!brief || editBrief || !draft.title.trim() || conflict" data-edit="goal" @focusin="brief && (editBrief = true)">
        <span class="acb-line">{{ personal ? (parent ? '子任务名称' : '计划名称') : brief ? '给 Bot 的说明' : '交付目标' }}<span class="grow"/><small>{{ personal ? '可修改' : draft.title.length + ' / 1200' }}</small></span>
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
      <button v-if="personal" class="accent self-start" :aria-expanded="editNotes" @click="editNotes = !editNotes">{{ editNotes ? '收起说明' : '查看或修改说明' }}</button>
      <label v-if="(personal ? editNotes : !brief || editBrief) || !draft.product.trim() || conflict" data-edit="product" @focusin="personal ? (editNotes = true) : brief && (editBrief = true)"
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
      <template v-if="!brief">
        <b v-if="!personal">交给谁</b>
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
          <div class="intake-purpose">
            <button v-for="m in channelInfo?.members.filter(m=>m.available)" :key="m.id" :aria-pressed="!!candidate && candidate.id===m.id && draft.useDefault" @click="chosenBot=m.id;draft.useDefault=true">{{ m.name }} · {{ m.duty }}</button>
            <button :aria-pressed="!candidate || !draft.useDefault" @click="draft.useDefault = false">暂不关联</button>
          </div>
          <small v-if="!candidate || !draft.useDefault">由负责人后续配置或安排人工接管。</small>
        </div>
        </template>
        <div v-if="!personal && !canAccept" class="acb-line"><b>怎样算完成</b>提交工程成果</div>
        <div v-if="canAccept" data-edit="endpoint"><b>怎样算完成</b>
          <div class="intake-purpose">
            <button :aria-pressed="!fields.needsAcceptance" @click="fields.needsAcceptance=false">提交工程成果</button>
            <button :aria-pressed="fields.needsAcceptance" @click="fields.needsAcceptance=true">还需业务确认</button>
          </div>
        </div>
        <SignoffScope v-if="canAccept && fields.needsAcceptance" v-model="draft.signoffs" :clauses="ids" />
      </template>
    </template>
    <template v-else>
      <div v-if="completionMode" class="acb-box">
        <b>先登记，再授权隔离研发</b>
        <small>请在任务中核对执行者、文件范围和验证器。登记不会授予写入权限。</small>
      </div>
      <div v-else-if="!personal && !launch && (candidate || parent)" class="acb-box">
        <small>仅登记本次安排，不启动 Bot。</small>
      </div>
      <div v-if="personal && duplicate" class="acb-box">#{{ duplicate.number }} 已同名或覆盖本次范围。独立创建将保留原计划。</div>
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
          <dt>交付终点</dt>
          <dd>{{ canAccept && fields.needsAcceptance ? '业务签收' : '工程交付' }}
            <button v-if="canAccept" class="accent" @click="modify('endpoint')">修改终点</button>
            <template v-if="canAccept && fields.needsAcceptance">
              <p v-for="(item,i) in draft.signoffs" :key="i">{{ item.branch }} · {{ item.clauses.join('、') }}</p>
            </template></dd>
          <dt>完成条件</dt><dd>{{fields.needsAcceptance ? '人工业务签收' : canVerify ? completion : '人工核对成果'}}</dd>
          <dt>执行助手</dt>
          <dd>
            {{ candidate && draft.useDefault ? candidate.name + ' · ' + candidate.duty : '暂不关联' }} <button class="accent" @click="modify('bot')">修改助手</button>
          </dd>
        </template>
      </dl>
    </template>
    <div v-if="overlap.length && !brief" class="intake-matches" :class="{ summarized: !showAll }">
      <div class="acb-line">已有相关{{ personal ? '个人计划' : '任务' }} · {{ overlap.length }}<span class="grow"/><button v-if="overlap.length > 2" class="accent" :aria-expanded="showAll" @click="showAll = !showAll">{{ showAll ? '收起' : '查看全部' }}</button></div>
      <small v-if="!personal && duplicate" role="status">在办任务 #{{ duplicate.number }} {{ duplicate.title.trim() === draft.title.trim() ? '与本次同名' : '已覆盖全部范围' }}{{ duplicates.length > 1 ? '，另有 ' + (duplicates.length - 1) + ' 项可能重复' : '' }}，请核对后再独立登记。</small>
      <small v-else-if="!personal && review">可打开原任务续办。独立登记不继承成果和签收。</small>
      <Button v-for="t in related" :key="t.id" :data-return-id="'related:' + t.id" variant="outline" @click="emit('open', t.id)">
        <span :title="t.title">{{t.originLink?.title}} #{{ t.number }} {{ t.title }}</span><span class="grow"/><small>{{ t.stage }}</small><ChevronRight/>
      </Button>
      <label v-if="review && !personal && duplicate" class="acb-line"><Checkbox v-model="independent"/>独立登记，不沿用已有成果和签收</label>
    </div>
  </div>
  <footer class="intake-footer">
    <small role="status" :class="{ 'intake-error': hint && touched }">{{
      hint ||
      (brief && copied) ||
      (brief
        ? '复制不会发送消息，转交办将使用独立副本。'
        : personal
          ? parent ? '创建后返回上级计划，下级状态单独维护。' : '仅自己可见，创建后可在「需要我决定」的个人计划中查看'
          : visibility + (launch ? ' · 只读执行一次，发送目标、成果要求与规格范围' : completionMode ? ' · 仅登记，需另行授权隔离研发' : ' · 仅登记，不启动 Bot'))
    }}</small>
    <div class="acb-line">
      <Button variant="ghost" :disabled="busy" @click="back">{{
        review ? direct ? '修改安排' : '返回修改' : transferred ? '返回草稿' : brief ? '暂存关闭' : '取消'
      }}</Button>
      <span class="grow" />
      <template v-if="brief">
        <Button variant="outline" :disabled="!!issue" @click="transfer">转为交办</Button>
        <Button :disabled="!!issue" @click="copy"><Copy />复制草稿</Button>
      </template>
      <Button v-else :disabled="busy || !!hint" @click="submit">{{ button }}<ArrowRight v-if="!review && !personal" /></Button>
    </div>
  </footer>
  </template>
</template>
