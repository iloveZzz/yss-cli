<script setup lang="ts">
import { computed, ref, shallowRef, watch, nextTick, onMounted } from 'vue'
import { Bot, ChevronRight, Layers, ListChecks, BookOpen, ArrowRight, Clock } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import SingleSelect from '@/components/SingleSelect.vue'
import { supersedes, type BoardSnapshot, type Work, type BoardAction, type Attempt, type Decision } from '@/services/acceptance-board'
import { readSpec, type Reader } from '@/services/spec-reader'
import { BoardReply, BoardStatus, actionable, canManage, decisionKey, draftKey, localTime, receipt } from '@/features/acceptance-board'
import BoardMember from './BoardMember.vue'
import { person, executor, choices, fromEvidence } from '../schemas/board'
const props = defineProps<{ board: BoardSnapshot; task: Work; busy: boolean; team: string; targetRequest: string; replies: Record<string, { answer: string; reason: string }> }>()
const emit = defineEmits<{
  refresh: []
  reload: []
  draft: [key: string, value: { answer: string; reason: string }]
  run: [action: BoardAction]
  open: [id: string]
  child: []
  clause: [id: string]
  source: [id: string, clause?: string, fact?: string]
  bot: [mode: string, attempt?: Attempt]
  rebind: []
}>()
const t = computed(() => props.task)
const kids = computed(() => props.board.tasks.filter((c) => c.parent === t.value.id))
const parent = computed(() => props.board.tasks.find((c) => c.id === t.value.parent))
const channel = computed(() => props.board.channels.find((c) => c.id === t.value.channel))
const manage = computed(() => canManage(t.value, props.board))
const scroller = ref<HTMLElement>()
const selectedRequest = computed(() => t.value.decisions.find(d => decisionKey(d) === props.targetRequest))
const missing = computed(() => {
  if (!props.targetRequest) return false
  if (props.targetRequest === 'handoff' || props.targetRequest === 'delivery')
    return !manage.value || t.value.stage === '已结束' || (props.targetRequest === 'handoff' && t.value.personal)
  return !selectedRequest.value || !!selectedRequest.value.invalid
})
async function locateRequest() {
  if (!props.targetRequest) return
  await nextTick()
  const items = scroller.value?.querySelectorAll<HTMLElement>('[data-request]')
  const item = Array.from(items ?? []).find(el => el.dataset.request === (missing.value ? 'missing' : props.targetRequest))
  if (!item) return
  if (item instanceof HTMLDetailsElement) item.open = true
  item.focus({ preventScroll: true })
  item.scrollIntoView({ block: 'nearest' })
}
onMounted(locateRequest)
watch(() => props.targetRequest, locateRequest)
const ended = computed(() => t.value.stage === '已结束')
const last = computed(() => t.value.attempts.at(-1))
const source = shallowRef<Reader>()
const problem = ref('')
const reason = ref('')
const handoff = ref('')
const reviewer = ref('')
const redirects = ref<Record<string, string>>({})
function displayRevision(d: Decision) {
  if (!d.review) return d.revision
  return (
    t.value.decisions
      .filter((row) => row.review?.branch === d.review?.branch && row.review?.version === d.review?.version)
      .indexOf(d) + 1
  )
}
const recipient = ref('')
const question = ref('')
const forward = ref(false)
const options = ref('')
const branch = ref('')
const supplement = ref('')
const uncovered = ref('')
const candidate = ref('')
const destination = ref('')
const corrections = ref<Record<string, string>>({})
const reviewAction = ref('')
const stale = ref(false)
const revision = ref(props.task.revision)
watch(
  () => props.task.revision,
  (v) => {
    if (v !== revision.value) stale.value = true
  },
)
watch(
  () => props.board,
  async (_, prior, onCleanup) => {
    const id = t.value.scope?.spec
    if (!prior || !id || source.value?.specId !== id) source.value = undefined
    problem.value = ''
    if (!id) return
    const c = new AbortController()
    onCleanup(() => c.abort())
    try {
      const view = await readSpec(id, !!props.team, c.signal)
      if (!c.signal.aborted) source.value = view
    } catch {
      if (!c.signal.aborted) {
        source.value = undefined
        problem.value = '当前无法读取原件'
      }
    }
  },
  { immediate: true },
)
const mayRead = computed(() => source.value && source.value.version === t.value.scope?.version)
const observations = computed(() =>
  mayRead.value
    ? source.value!.evidence.flatMap((f) => {
        const proof = fromEvidence(f, t.value)
        return proof && !t.value.proofs.some((p) => p.id === f.id) ? [proof] : []
      })
    : [],
)
const proofs = computed(() =>
  [...new Map([t.value, ...kids.value].flatMap((w) => w.proofs.map((p) => [p.id, p] as const))).values()].sort((a, b) =>
    b.at.localeCompare(a.at),
  ),
)
const eligible = computed(() =>
  proofs.value.filter(
    (p) =>
      p.result === 'passed' &&
      ['实测', '联调', '复验'].includes(p.kind) &&
      p.version === t.value.scope?.version &&
      !source.value?.evidence.some((record) => supersedes(record, p)) &&
      !proofs.value.some((other) => supersedes(other, p)),
  ),
)
const target = computed(() => eligible.value.find((p) => p.id === branch.value))
const reviewers = computed(() =>
  props.board.members.filter((m) => m.roles.includes('accept')).map((m) => ({ value: m.id, label: m.id })),
)
const deciders = computed(() =>
  props.board.members.filter((m) => m.roles.includes('decide')).map((m) => ({ value: m.id, label: person(m.id) })),
)
const choicesForBot = computed(
  () =>
    channel.value?.members.map((m) => {
      const missing =
        t.value.responsibility === '独立审查'
          ? props.board.tasks.some(
              (w) =>
                w.parent === t.value.parent &&
                w.responsibility === '实现' &&
                (w.executor === m.id || w.attempts.some((r) => r.bot === m.id)),
            )
            ? '本轮实现者'
            : !m.skills.includes('code-review')
              ? '缺少 code-review'
              : ''
          : ''
      const why =
        missing ||
        (!m.available ? m.blocked || '运行时或委派不可用' : !props.team && !t.value.projects.includes(m.project) ? '工程不匹配' : '')
      return {
        value: m.id,
        label: m.name + (why ? ' · ' + why : ''),
        description: [m.duty, m.runtime, props.board.localProjects?.find((p) => p.id === m.project)?.name, m.skills.join('、')]
          .filter(Boolean)
          .join(' · '),
        disabled: !!why,
      }
    }) ?? [],
)
function run(a: BoardAction) {
  if (!stale.value && !props.busy) emit('run', a)
}
function ask() {
  if (forward.value && t.value.question) {
    run({ kind: 'ask', id: t.value.question.input, to: recipient.value, ...t.value.question })
    return
  }
  const id = crypto.randomUUID()
  run({
    kind: 'ask',
    id,
    to: recipient.value,
    question: question.value,
    options: options.value
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean),
  })
}
function sendReview() {
  if (target.value)
    run({
      kind: 'submit',
      to: reviewer.value,
      proof: target.value.id,
      branch: target.value.scenario,
      uncovered: uncovered.value,
      supplement: supplement.value,
    })
}
</script>
<template>
  <div ref="scroller" class="acb-scroll">
    <p v-if="missing" data-request="missing" tabindex="-1" role="alert">指定问题已失效或不可见，请核对原请求。</p>
    <button v-if="parent" class="accent" @click="emit('open', parent.id)">上级 #{{ parent.number }} · {{ parent.title }}</button>
    <div v-if="t.scope" class="accent"><Layers /> {{ t.scope.primary }} · {{ t.scope.version.slice(0, 12) }}</div>
    <details v-if="t.title.length > 60">
      <summary>{{ t.title.slice(0, 46) }}… · 查看全文</summary>
      <p>{{ t.title }}</p>
    </details>
    <h3 v-else>{{ t.title }}</h3>
    <small
      >{{ t.projects.map((id) => board.projects.find((p) => p.id === id)?.name).join('、') }} ·
      {{ executor(t, board) }}</small
    >
    <p>{{ t.product }}</p>
    <BoardStatus :task="t">
      <span v-if="t.comparison">{{ t.comparison }}</span>
      <span v-if="t.delivered">工程交付 · {{ new Date(t.delivered).toLocaleString() }}</span>
      <small v-if="t.remoteOrigin && t.creator === board.actor">执行与转问请回到原工作台</small>
      <small v-if="t.hidden">已撤回共享</small>
    </BoardStatus>
    <div v-if="stale" role="alert">工作已更新，请核对当前内容。<Button variant="outline" @click="emit('reload')">重新核对</Button></div>
    <fieldset :disabled="busy || stale">
      <div v-if="manage && t.unavailableReview" class="acb-box">
        <b>送验材料暂不可核实</b>
        <p>请检查原件和查看权限，或撤回本次送验后重新提交。</p>
        <Button variant="outline" @click="run({ kind: 'redirect', id: t.unavailableReview, to: '' })">撤回送验</Button>
      </div>
      <div v-for="d in [...t.decisions].reverse()" :key="decisionKey(d)" class="acb-box"
        :data-request="decisionKey(d)" :class="{ 'request-focus': selectedRequest === d && !missing }" tabindex="-1">
        <b>{{ d.review ? '业务验收' : d.invalid ? '已失效' : d.answer ? '已答复' : '待答问题' }} · {{ person(d.to) }} · 第 {{ displayRevision(d) }} 版</b>
        <p>{{ d.question }}</p>
        <template v-if="d.review">
          <strong>{{ d.review.branch }} · {{ d.review.combination }} · {{ d.review.clauses.join('、') }}</strong>
          <p>未覆盖 · {{ d.review.uncovered }}</p>
          <p v-if="d.review.supplement">增补 · {{ d.review.supplement }}</p>
          <p>{{ proofs.find((p) => p.id === d.review?.proof)?.observation || '证据受限或已失效' }}</p>
        </template>
        <p v-if="d.invalid">{{ d.invalid }}</p>
        <p v-if="d.answer">
          {{ d.answer }}{{ d.reason ? ' · ' + d.reason : '' }} · {{ d.answeredAt && localTime(d.answeredAt) }} <small v-if="!d.review">{{ receipt(d) }}</small>
        </p>
        <BoardReply
          v-if="actionable(t, d, board)"
          :model-value="replies[draftKey(t, d)]" :request="d" :busy="busy || stale"
          @update:model-value="(value) => value && emit('draft', draftKey(t, d), value)"
          @submit="run"
        />
        <div v-if="manage && !d.receivedAt && !d.invalid" class="acb-line">
          <SingleSelect
            v-if="!d.review"
            v-model="redirects[decisionKey(d)]"
            aria-label="改派成员"
            placeholder="选择成员"
            :options="deciders"
          />
          <Button
            v-if="!d.review"
            variant="outline"
            :disabled="!redirects[decisionKey(d)]"
            @click="run({ kind: 'redirect', id: d.id, to: redirects[decisionKey(d)] })"
            >改派</Button
          >
          <Button variant="ghost" @click="run({ kind: 'redirect', id: d.id, to: '' })">{{ d.review ? '撤回送验' : '撤回' }}</Button>
        </div>
      </div>
      <template v-if="manage && !ended">
        <details v-if="!t.personal" data-request="handoff" tabindex="-1" :open="!t.executor || targetRequest === 'handoff'">
          <summary>配置与派发</summary>
          <div class="acb-box">
            <SingleSelect
              v-model="candidate"
              aria-label="推荐助手"
              placeholder="查看推荐助手"
              :options="[...choicesForBot, { value: 'human', label: '人工接管' }]"
            />
            <small>{{
              choicesForBot.find((m) => m.value === candidate)?.description || '仅关联执行者，派发时重新核对原话题和权限。'
            }}</small>
            <Input v-model="handoff" aria-label="交接说明" placeholder="交接说明、退出依据与剩余工作" />
            <Button
              v-if="last?.status === 'interrupted'"
              :disabled="!handoff.trim()"
              @click="run({ kind: 'verifyExit', job: last.job, reason: handoff })"
              >已核实退出和原结果</Button
            >
            <Button :disabled="!candidate || !handoff.trim()" @click="run({ kind: 'assign', executor: candidate, reason: handoff })"
              >确认关联</Button
            >
            <Button
              v-if="t.executor && t.executor !== 'human' && channel && !t.remoteOrigin"
              :disabled="!!t.blocked"
              @click="emit('bot', 'dispatch')"
              >核对本次授权，前往原频道 <ArrowRight
            /></Button>
            <BoardMember
              v-if="channel && !t.blocked"
              :task="t"
              :team="team"
              :board="board"
              @changed="
                (id) => {
                  candidate = id
                  emit('refresh')
                }
              "
            />
            <RouterLink v-if="channel" class="accent" :to="{ path: '/bots', query: { conversation: channel.conversation } }"
              >管理频道与助手</RouterLink
            >
          </div>
        </details>
        <details data-request="delivery" tabindex="-1" :open="targetRequest === 'delivery'">
          <summary>交付与状态</summary>
          <div class="acb-box">
            <SingleSelect
              v-model="reviewAction"
              aria-label="目标状态"
              placeholder="选择状态"
              :options="choices(['进行中', '等待中', '待确认', '成功', '取消', '未达成'])"
            />
            <Textarea v-model="reason" aria-label="状态说明" placeholder="下一步、交接成果或结束原因" />
            <Button
              :disabled="!reason.trim() || !reviewAction"
              @click="
                run(
                  ['进行中', '等待中', '待确认'].includes(reviewAction)
                    ? { kind: 'stage', stage: reviewAction as '进行中' | '等待中' | '待确认', reason }
                    : { kind: 'stage', stage: '已结束', result: reviewAction as '成功' | '取消' | '未达成', reason },
                )
              "
              >确认更新</Button
            >
          </div>
        </details>
        <details v-if="!t.personal && team && !t.remoteOrigin && t.creator === board.actor">
          <summary>转问成员</summary>
          <div class="acb-box">
            <button v-if="t.question" class="accent" @click="forward = !forward">
              {{ forward ? '改为独立问题' : '转问原轮次问题' }}
            </button>
            <template v-if="t.question && forward"
              ><b>{{ t.question.question }}</b>
              <p>{{ t.question.options.join('、') }}</p>
              <small>仅回到原作业，不授予其他权限。</small></template
            >
            <Input v-else v-model="question" aria-label="转问问题" placeholder="需要决定的问题、影响和后果" />
            <Textarea v-if="!forward" v-model="options" aria-label="转问选项" placeholder="每行一个选项，至少两项" />
            <SingleSelect v-model="recipient" aria-label="答复人" placeholder="指定成员" :options="deciders" />
            <Button :disabled="(!forward && !question.trim()) || !recipient" @click="ask">转问</Button>
          </div>
        </details>
        <details v-if="t.personal">
          <summary>调整上级</summary>
          <SingleSelect
            v-model="destination"
            aria-label="新上级"
            :options="[
              { value: '', label: '移至顶层' },
              ...board.tasks.filter((w) => w.personal && w.id !== t.id).map((w) => ({ value: w.id, label: w.title })),
            ]"
          />
          <Button @click="run({ kind: 'move', parent: destination })">移动子树</Button>
        </details>
      </template>
      <div v-if="kids.length">
        <b><ListChecks /> 子任务 {{ kids.filter((c) => c.result === '成功').length }} / {{ kids.length }} 完成</b>
        <div class="acb-line"><i v-for="k in kids" :key="k.id" :class="{ success: k.result === '成功' }" /></div>
        <button v-for="k in kids" :key="k.id" class="acb-jump" @click="emit('open', k.id)">
          #{{ k.number }} {{ k.title }} <span>{{ k.result || k.next }}</span><ChevronRight />
        </button>
      </div>
      <Button v-if="manage && !ended" variant="outline" @click="emit('child')">添加子任务</Button>
      <template v-if="t.scope">
        <b>关联验收 · {{ t.scope.clauses.length }} 条</b>
        <button v-for="id in t.scope.clauses" :key="id" class="acb-jump" @click="emit('clause', id)">
          {{ id }} {{ mayRead ? source?.acs.find((c) => c.id === id)?.title : '原版本待核实' }}<ChevronRight />
        </button>
        <details :open="!!proofs.length">
          <summary>联调证据与调研成果 · {{ proofs.length + (t.excerpts?.length ?? 0) }}</summary>
          <div v-for="p in proofs" :key="p.id" class="acb-box">
            <b>{{ p.kind }} · {{ p.scenario }} · {{ p.actor }}</b
            >{{ p.combination }}
            <p>{{ p.action }} · {{ p.observation }}</p>
            <small>{{ p.at }} · {{ p.limits || '仅限记录范围' }}</small>
            <button v-if="mayRead" class="accent" @click="emit('source', t.scope.spec, p.clauses[0], p.id)">在 Playbook 查证</button>
          </div>
          <p v-for="excerpt in t.excerpts" :key="excerpt.id">
            {{ excerpt.kind }} · {{ excerpt.combination }} · {{ excerpt.observation }} · 仅限共享摘要
          </p>
          <p v-if="!proofs.length && !t.excerpts?.length">{{ problem || '尚无可核实的实测记录' }}</p>
          <button
            v-for="p in observations"
            v-show="manage && !t.personal"
            :key="p.id"
            class="acb-jump"
            @click="run({ kind: 'evidence', proof: p })"
          >
            关联 {{ p.scenario }} · {{ p.observation }}
          </button>
        </details>
        <details v-if="manage && !t.personal && team && (!ended || t.result === '成功')">
          <summary>送验指定分支</summary>
          <div class="acb-box">
            <small v-if="!eligible.length">缺少本版实测通过记录，请先核实证据。</small>
            <SingleSelect
              v-model="branch"
              aria-label="实测分支"
              placeholder="选择实测分支"
              :options="eligible.map((p) => ({ value: p.id, label: p.scenario + ' · ' + p.combination }))"
            />
            <SingleSelect v-model="reviewer" aria-label="业务验收人" placeholder="指定业务验收人" :options="reviewers" />
            <Input v-model="uncovered" aria-label="未覆盖项" placeholder="未覆盖项" />
            <Textarea v-model="supplement" aria-label="增补材料" placeholder="增补材料" />
            <Button :disabled="!target || !uncovered.trim() || !reviewer || !!t.blocked" @click="sendReview">请验收此分支</Button>
          </div>
        </details>
        <details>
          <summary>规格依据 · {{ t.scope.path }}</summary>
          <p>{{ t.scope.version }}</p>
          <small v-for="c in t.scope.lines" :key="c.id">{{ c.id }} · 第 {{ c.line }} 行 {{ c.frRefs?.join('、') }}</small>
          <button v-if="mayRead" class="accent" @click="emit('source', t.scope.spec, t.scope.primary)">阅读原文</button>
          <Button v-if="manage && !ended && !t.personal" variant="outline" @click="emit('rebind')">更正范围</Button>
        </details>
      </template>
      <div v-if="last?.conversation && !last.cleared" class="acb-line">
        <button class="accent" @click="emit('bot', 'chat', last)"><Bot /> {{ last.actor }} · 原话题</button>
        <button class="accent" @click="emit('bot', 'record', last)"><Clock /> 工作记录</button>
        <button class="accent" @click="emit('bot', 'research', last)"><BookOpen /> 调研与成果</button>
      </div>
      <small v-else-if="last">{{ last.cleared ? '原会话已清空或不可读' : '原件受限' }}，仅展示当前可查记录。</small>
      <div v-for="link in t.links" :key="link.finding + link.product" class="acb-box">
        <b>{{ link.active ? '已采用' : '已解除' }} · {{ link.finding.slice(0, 12) }} → {{ link.product.slice(0, 12) }}</b>
        <small v-for="(change, i) in link.changes" :key="i">{{ change.by }} · {{ change.at }} · {{ change.reason }}</small>
        <template v-if="t.owner === board.actor">
          <Input v-model="corrections[link.product + link.finding]" aria-label="更正依据" placeholder="更正依据" />
          <Button
            variant="outline"
            :disabled="!corrections[link.product + link.finding]?.trim()"
            @click="
              run({
                kind: 'correct',
                finding: link.finding,
                job: link.job,
                product: link.product,
                active: !link.active,
                reason: corrections[link.product + link.finding],
              })
            "
            >{{ link.active ? '解除采用' : '恢复采用' }}</Button
          >
        </template>
      </div>
      <details>
        <summary>技能与执行记录 · {{ t.attempts.length }} 次尝试</summary>
        <div v-for="a in t.attempts" :key="a.job" class="acb-box">
          <b>{{ a.actor }} · {{ a.status }}</b
          >{{ a.at }} · {{ a.permission }}
          <small v-for="s in a.skills" :key="s">{{ s }}</small>
          <small>技能执行须查原始回执</small>
          <button v-if="a.conversation && !a.cleared" class="accent" @click="emit('bot', 'record', a)">
            定位原轮次 · {{ a.job.slice(0, 10) }}
          </button>
          <span v-else>{{ a.cleared ? '原会话已清空或不可读' : '原件受限' }}</span>
        </div>
        <p v-for="(log, i) in t.log" :key="i">
          {{ log.by }} · {{ log.label }} <small>{{ log.at }} {{ log.scope?.version }}</small>
        </p>
      </details>
      <template v-if="ended && manage && last?.status === 'interrupted'">
        <Input v-model="handoff" aria-label="退出依据" placeholder="退出依据与剩余工作" />
        <Button :disabled="!handoff.trim()" @click="run({ kind: 'verifyExit', job: last.job, reason: handoff })"
          >已核实退出和原结果</Button
        >
      </template>
      <Button v-if="ended && manage" variant="outline" @click="run({ kind: 'stage', stage: '待开始', reason: '明确续办原目标' })"
        >续办原目标</Button
      >
      <Button
        v-if="team && !t.personal && t.creator === board.actor"
        variant="outline"
        @click="run({ kind: 'share', visible: !!t.hidden })"
        >{{ t.hidden ? '恢复共享' : '撤回共享' }}</Button
      >
    </fieldset>
  </div>
</template>
