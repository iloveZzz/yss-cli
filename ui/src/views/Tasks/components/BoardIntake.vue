<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { ArrowRight, Check, ChevronRight, Copy, ListChecks, RotateCcw } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Textarea } from '@/components/ui/textarea'
import SingleSelect from '@/components/SingleSelect.vue'
import SignoffScope from './SignoffScope.vue'
import { scopeIssue } from '../schemas/signoff'
import { reviewConflict, type BoardAction } from '@/services/acceptance-board'
import { choices, person } from '../schemas/board'
import { useIntake, type IntakeProps } from '../hooks/useIntake'

const props = defineProps<IntakeProps>()
const emit = defineEmits<{ create: [action: BoardAction, key: string]; open: [id: string]; cancel: [] }>()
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
defineExpose({ brief })
const review = ref(false)
const expanded = ref(false)
const independent = ref(false)
const scroll = ref<HTMLElement>()
const copied = ref('')
const copyText = ref<HTMLTextAreaElement>()
const details = ref<HTMLDetailsElement>()
const channelInfo = computed(() => channels.value.find((c) => c.id === fields.value.channel))
const candidate = computed(() => {
  const c = channelInfo.value
  return (
    !personal &&
    c?.members.find(
      (m) =>
        m.id === c.defaultBot &&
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
const projectNames = computed(() => projects.value.filter((p) => fields.value.projects.includes(p.id)).map((p) => p.name))
const visibility = computed(() => (brief.value ? '仅本页暂存' : props.team && !personal ? '团队共享摘要' : '仅本机可见'))
const preview = computed(() =>
  [
    draft.value.title,
    draft.value.product,
    ...(bound.value
      ? [
          source?.sourcePath,
          source?.version,
          primary.value || '主需求待选择',
          ...acs.value.map((c) =>
            [c.id, c.title, c.line && '第 ' + c.line + ' 行', c.frRefs?.join('、')].filter(Boolean).join(' · '),
          ),
        ]
      : []),
    '仅限本次交付范围，执行与写入须另行核对授权。',
  ].join('\n'),
)
const overlap = computed(() =>
  props.board.tasks.filter(
    (t) =>
      !props.parent &&
      t.personal === personal &&
      t.projects.some((p) => fields.value.projects.includes(p)) &&
      (t.title === draft.value.title.trim() ||
        (t.scope?.version === source?.version &&
          t.scope?.spec === source?.specId &&
          ids.value.some((id) => t.scope?.clauses.includes(id)))),
  ),
)
const requiresReview = computed(() => !personal || !!overlap.value.length)
const hint = computed(
  () => issue.value || (canAccept.value && fields.value.needsAcceptance && scopeIssue(draft.value.signoffs,ids.value)) || (review.value && overlap.value.length && !independent.value ? '请查看已有工作，或确认独立登记' : ''),
)
const button = computed(() =>
  review.value
    ? personal
      ? '确认创建'
      : '确认登记'
    : personal
      ? requiresReview.value
        ? '核对已有计划'
        : '创建个人计划'
      : '核对交办',
)
const touched = ref(false)
const error = computed(() => (touched.value ? conflict.value : ''))
watch(preview, () => {
  copied.value = ''
})
watch([purpose, brief, review], async () => {
  expanded.value = false
  touched.value = false
  await nextTick()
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
    review.value = false
    independent.value = false
  } else if (transferred.value) brief.value = true
  else emit('cancel')
}
async function copy() {
  try {
    await navigator.clipboard.writeText(preview.value)
    copied.value = '已复制'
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
  <div ref="scroll" class="acb-scroll intake" tabindex="-1">
    <div v-if="brief" class="intake-purpose" role="group" aria-label="草稿用途">
      <button v-for="item in purposes" :key="item" :aria-pressed="purpose === item" @click="purpose = item">{{ item }}</button>
    </div>
    <div v-else-if="!personal" class="acb-line intake-steps">
      <span :class="{ accent: !review }">{{ transferred ? '草稿转交办' : '填写任务' }}</span>
      <ChevronRight /><span :class="{ accent: review }">确认登记</span>
    </div>
    <div v-if="source && (initial.length || bound || !review)" class="intake-scope">
      <div class="acb-line">
        <button class="intake-toggle" :aria-expanded="expanded" @click="expanded = !expanded">
          <ListChecks class="accent" />
          <strong>{{ ids.length ? '本次 ' + ids.length + ' 条验收条件' : initial.length ? '未选条款' : source.title }}</strong>
          <span v-if="initial.length && initial.length !== ids.length">原选 {{ initial.length }} 条</span>
          <ChevronRight :class="{ turned: expanded }" />
        </button>
        <button v-if="!review && initial.length && initial.length !== ids.length" class="accent" @click="include([...initial])">
          <RotateCcw /> 恢复原选
        </button>
      </div>
      <small v-if="expanded || review">{{ source.title }} · {{ source.version?.slice(0, 12) }}</small>
      <template v-if="expanded">
        <small v-if="initial.length && !review">仅调整本次范围，列表勾选保持不变</small>
        <div class="intake-rows">
          <label v-for="c in review ? acs : rows" :key="c.id" class="acb-line">
            <Checkbox
              v-if="initial.length && !review"
              :aria-label="'本次包含 ' + c.id"
              :model-value="ids.includes(c.id)"
              @update:model-value="toggle(c.id)"
            />
            <span
              >{{ c.id }}　{{ c.title
              }}<small>{{ c.frRefs?.join(' · ') }}{{ c.line ? ' · 第 ' + c.line + ' 行' : '' }}</small></span
            >
          </label>
        </div>
      </template>
      <div v-if="common.length === 1 || review" class="intake-main">
        <Check v-if="common.length === 1" class="accent" /><span v-else>主需求</span>{{ primaryLabel || '工程维护' }}
      </div>
      <label v-else-if="ids.length || !initial.length"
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
      <label
        >{{ personal ? '计划名称' : '交付目标' }}
        <Textarea
          v-model="draft.title"
          :rows="personal ? 1 : 2"
          required
          maxlength="1200"
          :aria-describedby="error ? 'intake-error' : undefined"
          placeholder="填写目标，或输入完整的 FR、AC 编号"
          @blur="touched = true"
        />
      </label>
      <label
        >{{ personal ? '计划说明' : '预期成果' }}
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
      <details v-if="brief" ref="details" class="intake-preview">
        <summary>查看完整草稿与原文引用</summary>
        <textarea ref="copyText" readonly rows="8" :value="preview" aria-label="引用预览" />
      </details>
      <template v-else>
        <label v-if="!personal && !parent"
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
        <div v-if="!personal" class="acb-line">
          <label
            >负责人<SingleSelect
              v-model="fields.owner"
              aria-label="负责人"
              :options="
                board.members.filter((m) => m.roles.includes('manage')).map((m) => ({ value: m.id, label: person(m.id) }))
              "
          /></label>
          <label
            >职责<SingleSelect
              v-model="fields.responsibility"
              aria-label="职责"
              :options="choices(['交付', '子任务', '实现', '独立审查', '联调验证', '工程维护'])"
          /></label>
        </div>
        <fieldset class="intake-projects">
          <legend>执行工程</legend>
          <small v-if="checking">正在核对频道工程…</small>
          <Button v-else-if="projectError" variant="outline" @click="reload++">重新核对工程</Button>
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
        <label v-if="canAccept" class="acb-line"><Checkbox v-model="fields.needsAcceptance" />交付终点包含业务签收</label>
        <SignoffScope v-if="canAccept && fields.needsAcceptance" v-model="draft.signoffs" :clauses="ids" />
      </template>
    </template>
    <template v-else>
      <div class="intake-review">
        <small>{{ personal ? '计划名称' : '交付目标' }}</small><strong class="preserve">{{ draft.title }}</strong>
        <small>{{ personal ? '计划说明' : '预期成果' }}</small>
        <p class="preserve">{{ draft.product }}</p>
      </div>
      <dl class="intake-info">
        <dt>可见范围</dt>
        <dd>{{ visibility }}{{ channelInfo ? ' · ' + channelInfo.name : '' }}</dd>
        <dt>执行工程</dt>
        <dd>{{ projectNames.join('、') }}</dd>
        <template v-if="!personal">
          <dt>负责人</dt>
          <dd>{{ person(fields.owner) }} · {{ fields.responsibility }}</dd>
          <dt>交付终点</dt>
          <dd>{{ canAccept && fields.needsAcceptance ? '业务签收' : '工程交付' }}
            <template v-if="canAccept && fields.needsAcceptance">
              <p v-for="(item,i) in draft.signoffs" :key="i">{{ item.branch }} · {{ item.clauses.join('、') }}</p>
            </template></dd>
          <dt>执行助手</dt>
          <dd>
            <label v-if="candidate" class="acb-line"
              ><Checkbox v-model="draft.useDefault" />关联 {{ candidate.name }} · {{ candidate.duty }}</label
            >
            <span v-else>暂未配置</span>
          </dd>
        </template>
      </dl>
      <div v-if="overlap.length" class="acb-box">
        <b>{{ personal ? '已有相关计划' : '已有相关工作' }}</b>
        <button v-for="t in overlap" :key="t.id" class="accent" @click="emit('open', t.id)">
          查看 #{{ t.number }} {{ t.title }} · {{ t.stage }}
          <small>{{ t.projects.join('、') }} · {{ t.scope?.version.slice(0,10) || '工程维护' }} · {{ t.attempts.length }} 次执行 · {{ t.proofs.length }} 条成果</small>
          <small v-if="t.proofs.length">最近组合 {{ t.proofs.at(-1)?.combination }}，请核实候选和分支后再决定是否续办</small>
        </button>
        <label class="acb-line"
          ><Checkbox v-model="independent" />{{ personal ? '仍然创建独立计划' : '独立登记，不沿用已有成果和签收' }}</label
        >
      </div>
    </template>
  </div>
  <footer class="intake-footer">
    <small role="status" :class="{ 'intake-error': hint && touched }">{{
      hint ||
      copied ||
      (brief
        ? '草稿只保留到本页刷新，复制不会发送消息'
        : personal
          ? '仅自己可见，创建后可在「我的待办」查看'
          : visibility + ' · 登记不会启动 Bot')
    }}</small>
    <div class="acb-line">
      <Button variant="ghost" :disabled="busy" @click="back">{{
        review ? '返回修改' : transferred ? '返回草稿' : brief ? '暂存关闭' : '取消'
      }}</Button>
      <span class="grow" />
      <template v-if="brief">
        <Button variant="outline" :disabled="!!issue" @click="copy"><Copy />复制</Button>
        <Button :disabled="!!issue" @click="transfer">转为交办<ArrowRight /></Button>
      </template>
      <Button v-else :disabled="busy || !!hint" @click="submit">{{ button }}<ArrowRight v-if="!review && !personal" /></Button>
    </div>
  </footer>
</template>
