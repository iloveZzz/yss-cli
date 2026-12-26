<script setup lang="ts">
import { ref, computed, watch, nextTick } from 'vue'
import { Textarea } from '@/components/ui/textarea'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import {
  ArrowRight,
  ChevronRight,
  CircleCheck,
  TriangleAlert,
  ShieldCheck,
  ArrowLeft,
  FolderGit2,
  FlaskConical,
  History,
  Search,
  Archive,
  Check,
} from '@lucide/vue'
import BotRoute from './BotRoute.vue'
import { presets, simpleTask, sharedTask } from './team'
import { active, digest, fr, type Task, status } from './model'
import type { Pilot } from './pilot'
import Choice from './Choice.vue'
import ClauseScope from './ClauseScope.vue'
import { inspectScope, sameIds, prior } from './intakeScope'
import { templates, unsafeIntent, type IntakeForm } from './compose'
const props = defineProps<{ p: Pilot; tasks: Task[]; nextId: number; selected: string[] }>()
const form = defineModel<IntakeForm>({ required: true })
const emit = defineEmits<{ open: [id: number]; create: [task: Task]; mine: []; close: [] }>()
const text = computed(() => form.value.goal.trim())
const output = computed(() => form.value.output.trim())
const selected = computed(() => props.selected.length > 0)
const body = ref<HTMLElement>()
const review = computed({ get: () => form.value.review, set: (v: boolean) => (form.value.review = v) })
const confirmed = ref(false)
const sent = ref(false)
function stage(next: boolean, anchor = '') {
  if (!next) form.value.direct = false
  review.value = next
  nextTick(() => {
    body.value?.scrollTo(0, 0)
    body.value?.focus({ preventScroll: true })
    const field = anchor && body.value?.querySelector<HTMLElement>(anchor)
    if (field) {
      field.focus({ preventScroll: true })
      field.scrollIntoView({ block: 'center' })
    }
  })
}
function preset(s: string) {
  form.value.goal = s
  form.value.endpoint = '工程交付'
  form.value.branch = ''
  form.value.output = ''
  form.value.project = ''
  form.value.primary = ''
}
const scope = computed(() => {
  const message = [text.value, output.value].join(' ')
  if (!selected.value && /(?:AC|FR)-/i.test(output.value)) {
    const target = inspectScope(text.value, [])
    const resultScope = inspectScope(output.value, [])
    if (resultScope.tokens.some((id) => !target.tokens.includes(id))) {
      return { ...target, error: '预期成果含目标以外的编号。请先在交付目标中明确范围。' }
    }
  }
  const attach = selected.value && !/AC-/i.test(message)
  return inspectScope(attach ? '核对 ' + props.selected.join('、') + ' ' + message : message, props.selected)
})
const queryOnly = computed(() => /^(查询|仅查询|只查询|问进度|现在|查看|请问|有哪些)|[?？]$/.test(text.value))
const kind = computed(() => {
  if (!selected.value && queryOnly.value && !scope.value.tokens.length) return 'query'
  if (scope.value.error) return 'ambiguous'
  if (scope.value.historical && !confirmed.value) return 'version'
  if (scope.value.tokens.length) return 'clauses'
  if (/继续.*(?:取消后.*补建|#50\b)|^#50$/.test(text.value)) return 'existing'
  if (/重复补建/i.test(text.value)) return 'needsId'
  return 'ops'
})
const ids = computed(() => scope.value.ids)
const spec = computed(() => kind.value === 'clauses')
const options = computed(() => (scope.value.common.length ? scope.value.common : scope.value.frs))
const sampleVerify = computed(() => !selected.value && text.value === presets[1] && !scope.value.historical)
const suggested = computed(
  () =>
    scope.value.explicit ||
    (sampleVerify.value ? 'FR-MUI-09' : scope.value.common.length === 1 ? scope.value.common[0] : ''),
)
const primary = computed(
  () => suggested.value || (options.value.includes(form.value.primary) ? form.value.primary : ''),
)
const counts = (f: string) =>
  (scope.value.historical ? prior.clauses : active).filter(
    (a) => ids.value.includes(a.id) && a.fr.includes(f),
  ).length
const frOptions = computed(() =>
  Object.fromEntries(
    options.value.map((f) => [f, f + ' · ' + fr[f] + '（' + counts(f) + '/' + ids.value.length + '）']),
  ),
)
watch(
  [text, output],
  () => {
    confirmed.value = false
  },
  { flush: 'sync' },
)
watch(
  () => [...ids.value].sort().join() + scope.value.historical,
  () => {
    form.value.primary = ''
  },
)
const maintenance = computed(() => text.value === presets[0])
const goal = computed(() =>
  maintenance.value
    ? '汇总四个 SCRM 仓库的未提交改动'
    : text.value === presets[1]
      ? '复验重复补建拦截'
      : text.value,
)
const project = computed({
  get: () =>
    maintenance.value
      ? 'SCRM · 四仓'
      : form.value.project || (spec.value ? 'scrm-frontend-mobile' : 'scrm-frontend'),
  set: (value: string) => {
    form.value.project = value
  },
})
const purpose = computed(() =>
  !spec.value ? '工程维护' : selected.value ? templates[form.value.purpose].label : '只读复验',
)
const result = computed(
  () =>
    output.value ||
    (selected.value
      ? ''
      : spec.value
        ? templates.verify.output
        : maintenance.value
          ? '汇总四个仓库的工作区状态和未提交改动清单。'
          : '返回核对结论、依据及需要跟进的问题。'),
)
const bot = computed(() => (form.value.deferBot ? '未配置' : spec.value ? '测试 Bot' : props.p.defaultOps))
const version = computed(() =>
  !spec.value ? '' : scope.value.historical ? '旧版 ' + prior.revision : '本版 ' + digest,
)
const issue = computed(() => {
  if (!text.value) return '请填写交付目标。'
  if (kind.value === 'existing' && !props.tasks.some((t) => t.id === 50)) return '原任务不可见，请核实来源。'
  if (kind.value === 'query' || kind.value === 'existing') return ''
  if (kind.value === 'needsId') return '请补充要复验的条款编号，或选择「单项复验」核对示例。'
  if (kind.value === 'ambiguous') return scope.value.error
  if (kind.value === 'version') return '请先核实旧版条款并确认版本。'
  if (unsafeIntent(text.value + '。' + output.value))
    return '本次仅支持只读工作。请移除实施、写入、提交或发布指令。'
  if (queryOnly.value) return '这段内容是询问。请改为明确的交付目标，或仅复制草稿。'
  if (selected.value && /^(?:AC|FR)-[A-Za-z0-9、,，\s-]+$/.test(text.value))
    return '仅有编号，请补充交付目标。'
  if (selected.value && !result.value) return '请填写预期成果。'
  if (spec.value && form.value.endpoint === '业务确认' && unsafeIntent(form.value.branch))
    return '请移除确认分支中的越权指令。'
  if (
    spec.value &&
    form.value.endpoint === '业务确认' &&
    (form.value.branch.toUpperCase().match(/(?:FR|AC)-[A-Z0-9-]+/g) || []).some(
      (id) => !ids.value.includes(id) && !scope.value.frs.includes(id),
    )
  )
    return '确认分支包含范围以外的编号。'
  if (form.value.endpoint === '业务确认' && spec.value && (!ids.value.length || !form.value.branch.trim()))
    return '请明确需要业务确认的验收条款和分支。'
  if (spec.value && !primary.value) return '请选择主需求，确定任务在层级中的位置。'
  return ''
})
const previous = computed(() => {
  if (issue.value || kind.value === 'query') return
  if (kind.value === 'existing') return props.tasks.find((t) => t.id === 50)
  return props.tasks.find(
    (t) =>
      t.work &&
      t.bot?.project === project.value &&
      t.work.prompt === text.value &&
      !!t.local === !props.p.shared &&
      t.primary === (spec.value ? primary.value : '') &&
      !!t.bot.archivedIds === scope.value.historical &&
      sameIds(t.bot.archivedIds ?? t.ids, ids.value) &&
      (!t.work.order ||
        (t.work.order.output === result.value &&
          t.work.order.purpose === purpose.value &&
          t.work.order.executor === bot.value &&
          t.lead === form.value.lead &&
          t.work.order.duty === form.value.duty &&
          t.work.order.endpoint === (spec.value ? form.value.endpoint : '工程交付') &&
          t.work.order.branch ===
            (spec.value && form.value.endpoint === '业务确认' ? form.value.branch.trim() : '') &&
          t.work.order.version === version.value)),
  )
})
const orderTitle = computed(() => selected.value && goal.value === templates[form.value.purpose].goal
  ? purpose.value + ' · ' + ids.value.slice(0, 2).join('、') + (ids.value.length > 2 ? ' 等 ' + ids.value.length + ' 条' : '')
  : goal.value)
const related = computed(() =>
  previous.value
    ? []
    : props.tasks.filter(
        (t) =>
          (!t.bot && spec.value && !scope.value.historical && t.ids.some(id=>ids.value.includes(id))) ||
          t.bot &&
          !t.parent &&
          (props.p.shared ? sharedTask(t) : t.local) &&
          t.bot.project === project.value &&
          (t.title.trim() === orderTitle.value || (spec.value && !!t.bot.archivedIds === scope.value.historical &&
          (ids.value.length
            ? (t.bot.archivedIds ?? t.ids).some((id) => ids.value.includes(id))
            : t.primary === primary.value))),
      ),
)
const showAll = ref(false)
const independent = ref(false)
const duplicate = computed(() => related.value.find(t => t.stage !== 3 && (t.title.trim() === orderTitle.value ||
  (t.primary === primary.value && ids.value.length && ids.value.every(id => (t.bot?.archivedIds ?? t.ids).includes(id))))))
watch([review, duplicate, project, primary, text, output], () => { independent.value = false })
const locked = computed(
  () => !!issue.value || sent.value || (!props.p.online && !previous.value && kind.value !== 'query'),
)
function proceed() {
  if ((review.value && duplicate.value && !independent.value) || locked.value || props.p.member !== 'engineer') return
  if (kind.value === 'query') {
    emit('mine')
    return
  }
  if (previous.value) {
    emit('open', previous.value.id)
    return
  }
  if (!review.value) {
    stage(true)
    return
  }
  sent.value = true
  const title = orderTitle.value
  const t = simpleTask(
    props.nextId,
    title.length > 58 ? title.slice(0, 55) + '…' : title,
    project.value,
    bot.value,
    scope.value.historical ? [] : [...ids.value],
    spec.value ? primary.value : '',
    !props.p.shared,
  )
  if (scope.value.historical) {
    t.bot!.scope = '旧版'
    t.bot!.archivedIds = [...ids.value]
    t.work!.log.push('林舟确认旧版 ' + prior.revision + ' · ' + ids.value.join('、'))
  } else if (spec.value) t.bot!.scope = '本版明确'
  t.lead = form.value.lead
  if (form.value.deferBot) {
    t.bot!.result = '待负责人关联执行助手或安排人工接管'
    t.work!.log[0] = '已登记 · 暂不关联执行助手'
  }
  t.work!.prompt = text.value
  t.work!.order = {
    executor: bot.value,
    duty: form.value.duty,
    endpoint: spec.value ? form.value.endpoint : '工程交付',
    branch: spec.value && form.value.endpoint === '业务确认' ? form.value.branch.trim() : '',
    purpose: purpose.value,
    output: result.value,
    version: version.value,
    source: form.value.draftSource ? '来自 Bot 草稿' : '频道交办',
  }
  if (maintenance.value) t.work!.result = '四仓已核对 · 移动端和后端有未提交改动，其余两仓干净'
  if (text.value === presets[1]) t.work!.result = '模拟第二次提交被拦截 · 仅覆盖重复补建分支'
  emit('create', t)
}
</script>
<template>
  <div class="acb-scroll intake compose-body" ref="body" tabindex="-1">
    <div class="acb-line intake-steps" aria-label="交办步骤">
      <span :class="{ accent: !review }">填写任务</span><ChevronRight /><span :class="{ accent: review }"
        >确认安排</span
      >
    </div>
    <template v-if="!review">
      <div v-if="!selected" class="quickmsgs">
        <Button
          v-for="(s, i) in presets"
          :key="s"
          variant="outline"
          :aria-pressed="text === s"
          @click="preset(s)"
          ><component :is="[FolderGit2, FlaskConical, History, Search, Archive][i]" />{{
            ['四仓核对', '单项复验', '继续原任务', '只查询', '旧版多条'][i]
          }}</Button
        >
      </div>
      <ClauseScope
        v-if="selected || (spec && ids.length) || kind === 'version'"
        id="order-range"
        tabindex="-1"
        :ids="selected ? props.selected : ids"
        :primary="primary"
        :historical="!selected && scope.historical"
      >
        <template #default v-if="spec && !suggested">
          <Label>主需求</Label>
          <Choice label="主需求" v-model="form.primary" :options="frOptions" />
          <small>{{
            scope.common.length
              ? '多个需求同时匹配，选择任务的主归属。'
              : '没有共同需求。选择一个归属仅用于分组，各条款保留原始映射。'
          }}</small>
        </template>
      </ClauseScope>
      <b>要做什么</b>
      <div class="field18">
        <Label for="intent"
          >交付目标<small
            >{{ form.draftSource ? '草稿 · ' + purpose + ' · ' : '' }}{{ text.length }} / 1200</small
          ></Label
        >
        <Textarea
          id="intent"
          v-model="form.goal"
          maxlength="1200"
          rows="2"
          placeholder="说明希望协调 Bot 完成的具体工作"
        />
      </div>
      <div v-if="selected" class="field18">
        <Label for="order-result">预期成果</Label>
        <Textarea
          id="order-result"
          v-model="form.output"
          rows="2"
          maxlength="500"
          placeholder="说明交付物和判断依据"
        />
      </div>
      <div class="notice18" v-if="kind === 'version'">
        <b>请确认采用版本</b>
        <p>只关联所列旧版条款，不计入本版。</p>
        <Button variant="outline" @click="confirmed = true">确认旧版 {{ prior.revision }}</Button>
      </div>
      <div v-else-if="kind === 'ambiguous'" class="notice18">
        <b>需要确认条款</b>
        <p>{{ scope.tokens.join('、') }}</p>
        <small v-if="selected">已选 {{ props.selected.join('、') }}</small>
      </div>
      <div v-if="spec && !ids.length" class="field18">
        <Label>主需求</Label>
        <div v-if="suggested">{{ primary }} · {{ fr[primary] }}，未指定验收条件</div>
        <Choice v-else v-model="form.primary" label="主需求" :options="frOptions" />
      </div>
      <Button v-if="spec && scope.historical" class="link18" variant="ghost" @click="confirmed = false"
        >重新核对版本</Button
      >
      <div v-if="kind === 'query'" class="compose-hint">仅查看我的待办。查询不会创建任务或发起执行。</div>
      <template v-else-if="kind === 'ops' || spec">
        <div class="field18">
          <b>交给谁</b>
          <Label id="order-project" tabindex="-1"
            >交办频道<small>{{ p.shared ? '按当前频道共享摘要' : '同步关闭 · 仅本机可见' }}</small></Label
          >
          <div class="primary18">{{ p.shared ? 'SCRM 研发群' : '仅在本机登记' }}</div>
          <Label>执行工程</Label>
          <Choice
            v-if="!maintenance"
            v-model="project"
            label="目标工程"
            :options="{
              'scrm-frontend-mobile': 'scrm-frontend-mobile',
              'scrm-frontend': 'scrm-frontend',
              'scrm-backend': 'scrm-backend',
              'pd-spec': 'pd-spec',
            }"
          />
          <b v-else>{{ project }}</b>
          <small v-if="maintenance">pd-spec、scrm-frontend、scrm-backend、scrm-frontend-mobile</small>
          <details v-if="p.shared && p.online && p.member==='engineer'"><summary>更多设置 · 负责人 {{form.lead}}</summary>
            <div>
              <Label>指定负责人</Label
              ><Choice
                v-model="form.lead"
                label="交付负责人"
                :options="p.shared ? { 林舟: '林舟 · 研发', 顾言: '顾言 · 测试' } : { 林舟: '林舟 · 研发' }"
              />
            </div>
          </details>
          <details><summary>更多执行设置 · {{ form.duty }} · {{ form.deferBot ? '暂不关联助手' : bot }}</summary>
            <div>
              <Label>交付职责</Label
              ><Choice
                v-model="form.duty"
                label="交付职责"
                :options="{ 联调验证: '联调验证', 工程核对: '工程核对', 材料审查: '材料审查' }"
              />
            </div>
          <Label>执行助手<small>确认后启动 · 仅模拟</small></Label>
          <div class="purpose18">
            <Button variant="ghost" :aria-pressed="!form.deferBot" @click="form.deferBot = false">{{
              spec ? '测试 Bot' : p.defaultOps
            }}</Button>
            <Button variant="ghost" :aria-pressed="form.deferBot" @click="form.deferBot = true"
              >暂不关联</Button
            >
          </div>
          <small v-if="form.deferBot">后续由负责人配置助手或安排人工接管。</small>
          <BotRoute v-else :bot="bot" :purpose="purpose" />
          </details>
          <template v-if="spec">
            <Label id="order-stop" tabindex="-1">怎样算完成</Label>
            <div class="purpose18">
              <Button
                v-for="name in ['工程交付', '业务确认']"
                :key="name"
                variant="ghost"
                :aria-pressed="form.endpoint === name"
                @click="form.endpoint = name"
                >{{ name }}</Button
              >
            </div>
            <Textarea
              v-if="form.endpoint === '业务确认'"
              aria-label="业务确认分支"
              v-model="form.branch"
              rows="2"
              maxlength="300"
              placeholder="例如，仅确认取消后补建分支，其他场景另验"
            />
            <small>{{
              form.endpoint === '工程交付'
                ? '工程交付后可结束，验收结论保持不变。'
                : '工程交付后等待有权人核实该分支，不能自动签收。'
            }}</small>
          </template>
        </div>
      </template>
      <div v-if="!selected && (kind === 'ops' || spec || form.output.length)" class="field18">
        <Label for="order-result">预期成果<small>可修改默认交付要求</small></Label>
        <Textarea id="order-result" v-model="form.output" rows="2" maxlength="500" :placeholder="result" />
      </div>
      <div v-if="previous" class="notice18 same18">
        <b>找到已有工作 · #{{ previous.id }}</b>
        <p>{{ previous.title }}</p>
        <small>继续查看原任务，保留进展与执行记录，不重复登记。</small>
      </div>
      <div v-else-if="related.length" class="field18">
        <Label
          >{{ '范围有交集的可见工作'
          }}<small>打开核对或独立登记</small></Label
        >
        <Button v-if="related.length > 2" variant="ghost" @click="showAll = !showAll">{{ showAll ? '收起' : '查看全部 · ' + related.length }}</Button>
        <Button v-for="t in showAll ? related : related.slice(0,2)"  :key="t.id" variant="outline" class="match18" @click="emit('open', t.id)"
          ><span>#{{ t.id }} {{ t.title }}</span
          ><small>{{ status(t) }}</small
          ><ChevronRight
        /></Button>
      </div>
    </template>
    <template v-else>
      <div class="compose-hint">
        <ShieldCheck />{{
          p.shared ? '在 SCRM 研发群登记，团队可见工作摘要。' : '频道同步已关闭，本次只在研发端登记。'
        }}
      </div>
      <div class="field18">
        <Label
          >交付目标<Button
            class="edit23"
            aria-label="修改交付目标"
            variant="ghost"
            @click="stage(false, '#intent')"
            >修改</Button
          ></Label
        >
        <p class="read18">{{ goal }}</p>
      </div>
      <div class="field18">
        <Label
          >预期成果<Button
            class="edit23"
            aria-label="修改预期成果"
            variant="ghost"
            @click="stage(false, '#order-result')"
            >修改</Button
          ></Label
        >
        <p class="read18">{{ result }}</p>
      </div>
      <div v-if="spec" class="field18">
        <Label
          >验收范围<Button
            class="edit23"
            aria-label="核对验收范围"
            variant="ghost"
            @click="stage(false, selected ? '#order-range' : '#intent')"
            >核对范围</Button
          ></Label
        >
        <ClauseScope v-if="ids.length" :ids="ids" :primary="primary" :historical="scope.historical" review />
      </div>
      <div class="field18">
        <Label
          >交付安排<Button
            class="edit23"
            aria-label="修改交付安排"
            variant="ghost"
            @click="stage(false, '#order-project')"
            >修改</Button
          ></Label
        >
      </div>
      <dl class="facts18">
        <template v-if="spec"
          ><dt>来源规格</dt>
          <dd>pd-spec · 移动端 MVP · {{ version }}</dd>
          <dt>主需求</dt>
          <dd>{{ primary }} · {{ fr[primary] }}</dd></template
        >
        <dt>执行工程</dt>
        <dd>{{ project }}</dd>
        <dt>交付负责人</dt>
        <dd>{{ form.lead }} · {{ form.duty }}</dd>
        <dt>交付终点</dt>
        <dd>
          {{ spec ? form.endpoint : '工程交付'
          }}{{ spec && form.endpoint === '业务确认' ? ' · ' + form.branch : ''
          }}<Button
            v-if="spec"
            class="edit23"
            variant="ghost"
            aria-label="修改交付终点"
            @click="stage(false, '#order-stop')"
            >修改</Button
          >
        </dd>
        <dt>执行安排</dt>
        <dd>
          <span v-if="form.deferBot">暂不关联 · 后续单独配置</span
          ><BotRoute v-else :bot="bot" :purpose="purpose" />
        </dd>
        <dt>登记后</dt>
        <dd>{{p.enabled && !form.deferBot?'启动一次只读执行 · 不代替业务验收':'仅登记 · 暂不启动'}}</dd>
      </dl>
      <div v-if="related.length" class="field18">
        <Label>已有相关工作，优先继续原任务</Label>
        <Button v-for="item in related" :key="item.id" variant="outline" class="match18" @click="emit('open',item.id)">
          <span>#{{item.id}} {{item.title}}</span><small>{{status(item)}}</small><ChevronRight />
        </Button>
      </div>
      <Label v-if="duplicate" class="notice18">
        <Checkbox v-model="independent" /> #{{ duplicate.id }} 同名或已覆盖全部范围，仍要独立登记
      </Label>
      <p v-if="related.length" class="notice18">
        独立登记不继承已有 {{ related.length }} 项工作的成果或签收。
      </p>
    </template>
  </div>
  <footer class="compose-foot intake-footer">
    <div class="footnote18" aria-live="polite" :class="{ warn18: locked }">
      <TriangleAlert v-if="locked" />
      {{
        issue ||
        (locked
          ? '研发端离线，已保留本页输入。'
          : kind === 'query'
            ? '只查看，不登记。'
            : previous
              ? '不会创建新任务。'
              : !p.enabled
                ? '频道派发已关闭，可登记，不能启动 Bot。'
                : review
                  ? '核对执行范围后确认。仅模拟，不访问真实工程。'
                  : (p.shared ? '团队共享摘要' : '仅研发端可见') + ' · 确认前不会启动。')
      }}
    </div>
    <div class="footactions18">
      <Button v-if="review" variant="outline" @click="stage(false)"><ArrowLeft />{{form.direct?'修改安排':'返回修改'}}</Button>
      <Button v-else variant="ghost" @click="emit('close')">取消</Button><span class="grow" />
      <Button :disabled="locked || (review && !!duplicate && !independent)" @click="proceed"
        >{{
          issue
            ? '待确认范围'
            : locked
              ? '研发端离线'
              : kind === 'query'
                ? '查看我的工作'
                : previous
                  ? '继续已有任务'
                  : !review
                    ? '核对交办'
                    : p.enabled && !form.deferBot ? '确认并开始执行' : related.length
                      ? '确认独立登记'
                      : p.shared
                        ? '确认登记团队任务'
                        : '仅登记到本机'
        }}<ArrowRight
      /></Button>
    </div>
  </footer>
</template>
