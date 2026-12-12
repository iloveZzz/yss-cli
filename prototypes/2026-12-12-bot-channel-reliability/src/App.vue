<script setup lang="ts">
import { computed, ref, nextTick, reactive, watch } from 'vue'
import { useMediaQuery } from '@vueuse/core'
import {
  Hash,
  RotateCcw,
  Boxes,
  CircleCheck,
  CircleAlert,
  History,
  FileCheck,
  Shield,
  Users,
  Clock3,
  ListChecks,
  Layers,
  Hand,
  Play,
  ArrowUp,
  LayoutGrid,
  ListTodo,
  Search,
  X,
  PanelLeft,
  PauseCircle,
  ChevronDown,
  FlaskConical,
  Plus,
  AtSign,
} from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { Input } from '@/components/ui/input'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
  DialogHeader,
} from '@/components/ui/dialog'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import BotMatterComposer from './components/BotMatterComposer.vue'
import { scenes, steps } from './scenarios'
import host from './assets/grape.webp'
import fe from './assets/orange.webp'
import be from './assets/mint.webp'
import qa from './assets/honey.webp'
const members = [host, fe, be, qa].map((avatar, i) => ({
  id: String(i),
  settings: {
    avatar,
    name: ['协作助手', '前端助手', '后端助手', '测试助手'][i]!,
  },
}))
const names = [
  '筛选后第二页丢条件',
  '分页参数排查',
  '导出失败',
  '定位导出失败原因',
  '分页筛选失效',
  '只读定位分页缺陷',
  'CRM 客户列表分页',
  '接口参数核对',
  '前端翻页修复',
  '核对分页契约',
]
const samples: Record<string, string> = {
  ask: '请研发和 QA 分头查一下这个缺陷，明天把两份结果汇给我',
  draft: '修复导出格式错误',
  cause: '接着修复导出失败并复验',
  locked: '接着修好并复验',
  required: '这次只要原因，不修了',
}
const checks = [
  '第二页请求保留筛选条件',
  '返回记录均符合筛选',
  '清空后回首页并移除筛选',
  '空结果展示正常',
]
const facts = [
  '对比两页请求，均携带 status=active。',
  '第二页返回 20 行，状态全部为 active。',
  '页码重置为 1，请求中没有 status。',
  '空数据样本显示空态，不依赖后端。',
]
function init(i: number, auto = false) {
  const key = scenes[i]![3]!
  return {
    key,
    auto,
    received: false,
    done: false,
    held: false,
    version: 'B1',
    adopted: 'B1',
    fault: '',
    returned: [] as number[],
    reason: '',
    history:
      i === 0
        ? [
            auto ? '只读核查' : '前端修改 list/page.ts · A1',
            '测试提交一份联合证明 · A1 × B1',
          ]
        : ([] as string[]),
    text: samples[key] || '',
    newMatter: false,
    recipients: i === 2 ? ['1'] : ([] as string[]),
    resolved: false,
    sent: '',
    hidden: false,
  }
}
const data = reactive([
  ...scenes.map((_, i) => init(i)),
  { ...init(2), key: 'unused' },
  { ...init(2), key: 'unused' },
])
const manualGoal = ref(''),
  manualChecks = ref(''),
  manualRead = ref(false)
function create() {
  if (!manualGoal.value.trim()) {
    error.value = '请填写事项的具体目标。'
    return
  }
  const v = data[11]!
  names[11] = manualGoal.value.trim()
  v.key = 'created'
  v.text = ''
  v.recipients = []
  v.history = [
    manualRead.value ? '限定只读，不申请修改' : '未授予写权',
    manualChecks.value.trim() || '待补充验收条件',
  ]
  visit(11)
}
const index = ref(0),
  m = computed(() => data[index.value]!),
  key = computed(() => m.value.key),
  step = computed(() => steps[key.value]!),
  proof = computed(() => key.value === 'proof')
const dialog = ref(''),
  drawer = ref(false),
  query = ref(''),
  mention = ref(false),
  selection = ref<string[]>(),
  message = ref(''),
  tick = ref(false),
  reason = ref(''),
  chosen = ref<number[]>([]),
  error = ref(''),
  nav = ref(false),
  hide = ref(false)
const wide = useMediaQuery('(min-width: 1121px)'),
  compact = useMediaQuery('(max-width: 959px)')
const closed = (v: ReturnType<typeof init>) =>
  v.done ||
  ['exportDone', 'readDone', 'causeDone', 'stop', 'reports'].includes(v.key)
const hasCard = computed(
  () => !['ask', 'query'].includes(key.value) && !m.value.hidden,
)
const live = computed(() => !closed(m.value))
const directory = computed(() =>
  data
    .map((v, i) => ({
      id: String(i + 21),
      goal: goal(i),
      status: label(v),
      hostId: '0',
      i,
    }))
    .filter((row) => !['ask', 'query', 'unused'].includes(data[row.i]!.key)),
)
const current = computed(() => directory.value.find((a) => a.i === index.value))
function goal(i: number) {
  const k = data[i]!.key
  if (
    [
      'added',
      'exportBlocked',
      'exportRun',
      'exportReady',
      'exportDone',
    ].includes(k)
  )
    return '定位、修复并复验导出失败'
  if (k === 'newIssue' || k === 'same') return '修复导出格式错误'
  if (k === 'shop') return '商城订单分页失效'
  if (k === 'causeDone' || k === 'heldCause') return '仅完成定位，未修复'
  if (k === 'proof' || k === 'phase' || k === 'run')
    return i === 0 ? names[0]! : '修复并复验分页筛选'
  return names[i]!
}
function label(v: ReturnType<typeof init>) {
  if (v.key === 'created') return '待处理'
  if (v.key === 'stop') return '已终止'
  if (closed(v)) return '已办结'
  if (v.held) return '已接管'
  if (v.key === 'proof')
    return v.fault === 'lost'
      ? '受阻'
      : v.fault
        ? '待复验'
        : v.auto
          ? '待汇总'
          : '待签收'
  if (['added', 'phase', 'optional', 'match'].includes(v.key)) return '待确认'
  if (
    [
      'exportBlocked',
      'conflict',
      'required',
      'manual',
      'rejected',
      'heldWithdrawn',
      'hold',
    ].includes(v.key)
  )
    return '受阻'
  if (v.key === 'exportReady') return '待签收'
  return '执行中'
}
const status = computed(() => label(m.value))
const affected = (i: number) =>
  m.value.fault === 'return'
    ? m.value.returned.includes(i)
    : !!m.value.fault && i !== 3
const count = computed(() => checks.filter((_, i) => affected(i)).length)
const lost = computed(() => m.value.fault === 'lost')
const proposed = computed(() =>
  ['phase', 'optional', 'added', 'exportBlocked'].includes(key.value),
)
const progress = computed(() =>
  !live.value
    ? 4
    : proposed.value
      ? 0
      : status.value === '待签收' || status.value === '待汇总'
        ? 3
        : proof.value
          ? 2
          : 1,
)
const proofRows = computed(() =>
  checks.map((title, i) => ({
    title,
    basis:
      i === 3 ? '前端 A1 · 固定空样本' : '前端 A1 × 后端 ' + m.value.adopted,
    result: affected(i)
      ? lost.value
        ? '暂无法核对'
        : m.value.fault === 'return'
          ? '待复验'
          : '旧版'
      : '已通过',
  })),
)
const request = computed(() =>
  index.value === 11
    ? '手动建立 · ' + manualGoal.value
    : index.value === 10
      ? '修复导出格式错误'
      : m.value.auto
        ? '请只读核查当前版本的翻页结果。'
        : key.value === 'shop'
          ? '请前后端跟进商城订单的分页失效修复。'
          : index.value === 2
            ? '请前端修复导出失败。'
            : scenes[index.value]![2],
)
const note = computed(() => {
  const v = m.value
  if (v.hidden) return '已返回频道消息。选择协作事项可回到原卡。'
  if (!proof.value) {
    if (key.value === 'created')
      return '仅建立事项，尚未派发。' + v.history.join(' · ')
    if (key.value === 'linked' && v.held) return steps.linkedHold![2]
    if (key.value === 'conflict') return steps.conflict![2]
    if (key.value === 'taken') return steps.taken![2]
    if (key.value === 'heldCause')
      return '仅保留定位，未修复。接管中不自动报结。'
    if (key.value === 'draft')
      return '旧许可只覆盖原缺陷，下一条消息需先核对归属。'
    if (key.value === 'newIssue')
      return '已另建，原事项不变。新事项须单独申请 export/ 的修改权限。'
    if (key.value === 'optional')
      return '接口实测通过。另有一项写文档申请，不影响接口核对。'
    return step.value[2]
  }
  if (v.done)
    return v.auto
      ? '已按证据自动报结，未写入。'
      : '已签收前端修改，四项检查通过。未触发发布。'
  if (lost.value) return '后端来源暂无法核对。三项等待核对，独立空结果仍有效。'
  if (v.fault === 'return')
    return '已退回 ' + count.value + ' 项。原因 · ' + v.reason
  if (count.value)
    return (
      (v.fault === 'edit'
        ? '筛选文件内容已变，提交号未变。'
        : '后端 ' + v.adopted + ' → ' + v.version + '。') +
      '3 项需复验，1 项保留。旧签收不生效。'
    )
  return v.auto
    ? '四项检查通过，等待最后一份必要回执。'
    : '四项验收条件已通过。请核对变更、证据及未覆盖范围后签收。'
})
const dialogTitles: Record<string, string> = {
  proof: '查看证据',
  trace: '事项追踪',
  sign: '核对并签收',
  return: '退回复验',
  approve: '确认工程和动作',
  take: '接管事项',
  resume: '恢复主持',
  recheck: '登记实测证据',
  match: '关联正式交付',
  compare: '核对独立目标',
  decision: '补充处理决定',
  reduce: '调整验收目标',
  unlock: '解除全程只读',
  withdraw: '撤回非必要动作',
  source: '登记采用版本',
  apply: '申请修改范围',
  stop: '终止事项',
  switch: '切换协作事项',
  overview: '协作事项',
  jobs: '工程任务',
  create: '另建事项',
  finish: '手动收尾',
}
function open(id: string) {
  if (id === 'create') {
    manualGoal.value = ''
    manualChecks.value = ''
    manualRead.value = false
  }
  dialog.value = id
  tick.value = false
  chosen.value = []
  reason.value = ''
  error.value = ''
  message.value = ''
}
function close() {
  dialog.value = ''
  error.value = ''
}
function visit(i: number) {
  close()
  drawer.value = false
  nav.value = false
  hide.value = false
  selection.value = undefined
  message.value = ''
  index.value = i
  m.value.hidden = false
  query.value = ''
}
function reset(auto = false) {
  if (index.value === 10) visit(2)
  if (index.value === 11) {
    data[11]!.key = 'unused'
    visit(0)
    return
  }
  if (index.value === 2) data[10]!.key = 'unused'
  data[index.value] = init(index.value, auto)
  visit(index.value)
}
function log(text: string) {
  m.value.history.push(text)
}
function go(next: string, text: string) {
  log(text)
  m.value.key = next
  close()
  drawer.value = false
  message.value = ''
}
function receive() {
  m.value.received = true
  log('必要回执已处理')
  checkClose()
}
function channel() {
  m.value.hidden = true
  drawer.value = false
  close()
}
function reduce() {
  m.value.text = ''
  go(m.value.held ? 'heldCause' : 'causeDone', '确认取消修复和复验，仅保留定位')
}
function send() {
  const v = m.value,
    k = v.key
  if (!v.text.trim()) return
  if (
    v.hidden ||
    (v.held && v.recipients.length > 1) ||
    samples[k] !== v.text.trim() ||
    (v.newMatter && k !== 'draft')
  ) {
    message.value = '离线演练仅处理预置样例，草稿已保留。'
    return
  }
  if (k === 'draft' && !v.resolved) {
    selection.value = ['23']
    return
  }
  if (k === 'draft' && v.newMatter) {
    data[10] = {
      ...init(2),
      key: 'newIssue',
      recipients: [...v.recipients],
      text: '',
      history: ['另建事项，原许可未继承'],
    }
    v.newMatter = false
    v.text = ''
    v.resolved = false
    visit(10)
    return
  } else if (k === 'draft') go('same', '用户确认同一缺陷，已复核原范围')
  else if (k === 'required') {
    open('reduce')
    return
  } else if (k === 'locked') {
    go('conflict', '收到追加修复要求，保持全程只读')
    open('unlock')
  } else if (k === 'cause') go('added', '同一事项追加修复和复验')
  else if (k === 'ask') go('split', '主持分工，等待两份结果')
  else return
  v.sent = v.text
  v.text = ''
  v.newMatter = false
}
function resolve(id: string, create: boolean, text: string, ids: string[]) {
  const v = m.value
  if (id && id !== String(index.value + 21)) {
    message.value = '此演练不跨样例投递。'
    return
  }
  v.resolved = !!id || create
  v.newMatter = create
  v.text = text
  v.recipients = ids
  message.value = '归属已选，消息尚未发送。'
}
function change(kind: string) {
  const v = m.value
  v.fault = kind
  if (kind === 'version') v.version = 'B2'
  log(note.value)
  if (dialog.value === 'sign') {
    close()
    message.value = '事项已变化。请重新核对后再确认。'
  }
}
function checkClose() {
  const v = m.value
  if (v.done || v.fault || v.held || (v.auto && !v.received)) return
  v.done = true
  log(note.value)
  close()
}
function repair() {
  const v = m.value
  log(
    lost.value
      ? '来源恢复，内容一致，原结果复用'
      : '已补验 ' + count.value + ' 项，其余结果保留',
  )
  v.adopted = v.version
  v.fault = ''
  close()
  if (v.auto) checkClose()
}
function confirmReturn() {
  if (!chosen.value.length || !reason.value.trim()) {
    error.value = '请选择需要复验的项目并填写退回原因。'
    return
  }
  m.value.reason = reason.value.trim()
  m.value.returned = [...chosen.value]
  change('return')
  close()
}
function hold() {
  const v = m.value
  if (
    v.held &&
    [
      'required',
      'rejected',
      'phase',
      'exportBlocked',
      'added',
      'optional',
      'conflict',
    ].includes(v.key)
  ) {
    error.value = '仍有修改范围待处理，保持接管。'
    return
  }
  v.held = !v.held
  log(v.held ? '接管事项' : '恢复主持')
  close()
  if (!v.held && key.value === 'taken')
    go('readDone', '只剩判断收尾，未启动新轮次')
  if (!v.held && key.value === 'heldCause')
    go('causeDone', '恢复后按定位目标收尾')
  if (!v.held && proof.value && v.auto) checkClose()
}
function withdraw() {
  log(
    '本机用户 · ' +
      new Date().toLocaleTimeString('zh-CN') +
      ' · 仅撤回 docs/paging.md',
  )
  go(
    m.value.held ? 'taken' : 'readDone',
    '已拒绝并撤回文档写入 · 不属于接口验收条件',
  )
}
function approve() {
  if (key.value === 'optional') return withdraw()
  go(
    key.value.startsWith('export') || key.value === 'added'
      ? 'exportRun'
      : 'run',
    '批准所列修改，未扩大其他权限',
  )
}
const tools = computed(
  () =>
    step.value
      ?.slice(3)
      .filter((a) => typeof a !== 'string' && a[0].startsWith('模拟')) as
      [string, string][] | undefined,
)
const spent = computed(() =>
  index.value === 7 && m.value.history.includes('接管事项') ? 12 : 4,
)
const tasks = computed(() =>
  proof.value
    ? [
        [fe, '前端助手', m.value.auto ? '核对翻页参数' : '修正翻页参数', 'A1'],
        [be, '后端助手', '核对分页契约', m.value.adopted],
        [qa, '测试助手', '联合复验', ''],
      ]
    : [],
)
const srcId = computed(() =>
  m.value.key === 'newIssue' ? '31' : String(index.value + 21),
)
watch(compact, () => (nav.value = false))
watch(wide, () => (drawer.value = false))
watch([index, key], () =>
  nextTick(() => {
    const el = document.querySelector('.messages')
    if (el) el.scrollTop = el.scrollHeight
  }),
)
</script>
<template>
  <div class="layout">
    <header class="top row">
      <Button variant="ghost" aria-label="助手与频道" @click="nav = !nav"
        ><PanelLeft
      /></Button>
      <div class="topic row"><img :src="host" alt="" />研发协作频道</div>
      <span class="grow"></span><span class="subtle">工作台 · 本机</span>
    </header>
    <div class="workspace">
      <div class="scrim" v-if="nav && compact" @click="nav = false" />
      <nav v-show="compact ? nav : !nav" aria-label="助手与频道导航">
        <div class="row">
          <h2>助手与频道</h2>
          <Button
            v-if="compact"
            variant="ghost"
            aria-label="关闭导航"
            @click="nav = false"
            ><X
          /></Button>
        </div>
        <Button variant="ghost" @click="open('overview')"
          ><LayoutGrid />总览</Button
        >
        <Button variant="ghost" @click="open('jobs')"
          ><ListTodo />工程任务</Button
        >
        <div class="search">
          <Search /><Input
            v-model="query"
            placeholder="搜索助手与频道"
            aria-label="搜索助手与频道"
          />
        </div>
        <div class="matter-directory" v-if="!query.trim()">
          <div class="row">
            <b
              >协作事项 ·
              {{ directory.filter((a) => !closed(data[a.i]!)).length }} 未结</b
            ><Button
              variant="ghost"
              aria-label="新建事项"
              @click="open('create')"
              ><Plus
            /></Button>
          </div>
          <Button
            v-for="r in directory"
            :key="r.id"
            variant="ghost"
            class="matter-entry"
            :aria-current="hasCard && index === r.i ? 'true' : undefined"
            @click="visit(r.i)"
          >
            <CircleCheck v-if="r.status === '已办结'" class="ok" /><PauseCircle
              v-else
              class="wait"
            />
            <span
              ><strong>{{ r.goal }}</strong
              ><small>{{ r.status }} · #{{ r.id }}</small></span
            >
          </Button>
        </div>
        <Button
          v-if="'研发协作频道'.includes(query)"
          variant="ghost"
          @click="visit(1)"
          ><Hash />研发协作频道</Button
        >
        <div
          class="row member"
          v-for="person in members.filter((a) =>
            a.settings.name.includes(query),
          )"
          :key="person.id"
        >
          <img :src="person.settings.avatar" alt="" />{{ person.settings.name }}
        </div>
      </nav>
      <main class="bot-stage">
        <div class="matter-channel-bar row">
          <Button variant="ghost" @click="channel"><Hash />研发协作频道</Button>
          <Button
            variant="ghost"
            aria-label="切换协作事项"
            @click="open('switch')"
            ><Layers /><span class="truncate">{{
              hasCard ? goal(index) : '协作事项'
            }}</span
            ><ChevronDown
          /></Button>
          <span class="grow" />
          <Button
            v-if="hasCard && (!wide || hide)"
            variant="outline"
            @click="wide ? (hide = false) : (drawer = true)"
            >详情</Button
          >
          <Button
            variant="ghost"
            aria-label="新建协作事项"
            @click="open('create')"
            ><Plus
          /></Button>
          <Button
            variant="ghost"
            aria-label="刷新频道事项"
            @click="message = '已核对本次演练状态，未重发请求。'"
            ><RotateCcw
          /></Button>
        </div>
        <div class="messages">
          <div class="bubble">{{ request }}</div>
          <div class="row by"><img :src="host" alt="" /><b>协作助手</b></div>
          <p class="reply">
            {{
              proof
                ? m.auto
                  ? '已核对测试回报。'
                  : '前端已修正翻页参数，后端契约无需修改。测试助手提交了一份联合证明。'
                : key === 'ask'
                  ? note
                  : key === 'draft'
                    ? '已收到原导出失败任务。'
                    : m.hidden
                      ? note
                      : '已核对当前工作范围。'
            }}
          </p>
          <div class="bubble" v-if="m.sent">{{ m.sent }}</div>
          <article v-if="hasCard" class="matter-card" aria-label="当前协作事项">
            <div class="row">
              <h1>{{ goal(index) }}</h1>
              <span
                role="status"
                class="matter-status"
                :class="
                  !live ? 'good' : status === '执行中' ? 'working' : 'caution'
                "
                ><CircleCheck v-if="!live" /><PauseCircle v-else />{{
                  status
                }}</span
              >
            </div>
            <ol class="matter-steps" v-if="key !== 'stop'">
              <li
                v-for="(name, i) in [
                  '确认范围',
                  m.auto || key === 'locked' ? '只读核查' : '分工协作',
                  '复验',
                  '报结',
                ]"
                :key="i"
                :class="{ done: i < progress, active: i === progress }"
              >
                <CircleCheck v-if="i < progress" /><span v-else>{{
                  i + 1
                }}</span
                >{{ name }}
              </li>
            </ol>
            <div v-if="proof">
              <div
                class="task-line"
                v-for="[avatar, name, action, ver] in tasks"
                :key="name"
              >
                <img :src="avatar" alt="" /><strong>{{ name }}</strong
                ><span>{{ action }} · {{ ver || 'A1 × ' + m.adopted }}</span
                ><small>本次已回报</small>
              </div>
            </div>
            <p v-else class="subtle">
              协作助手主持 · CRM · {{ key === 'split' ? '2' : '0' }} 轮在途
            </p>
            <p v-if="m.held" class="caution">
              暂停新派发、再派和自动汇总。已启动的轮次仍可回报。
            </p>
            <p
              aria-live="polite"
              :class="{ caution: count || status === '受阻' }"
            >
              {{ note }}
            </p>
            <div class="row wrap">
              <template v-if="live">
                <Button v-if="status === '待签收'" @click="open('sign')"
                  >核对并签收</Button
                >
                <Button
                  v-if="proof && status === '待签收'"
                  variant="outline"
                  @click="open('return')"
                  >退回复验</Button
                >
                <Button v-if="proof && count && !lost" @click="open('recheck')"
                  >核对版本并复验</Button
                >
                <Button v-if="proof && lost" @click="open('proof')"
                  >核对来源</Button
                >
                <Button v-if="proposed" @click="open('approve')"
                  >确认工程和动作</Button
                >
                <Button
                  v-if="['match', 'hold'].includes(key)"
                  @click="open('match')"
                  >选择原交付</Button
                >
                <Button
                  v-if="['rejected', 'required', 'conflict'].includes(key)"
                  @click="open('decision')"
                  >补充决定</Button
                >
                <Button v-if="key === 'manual'" @click="open('source')"
                  >核实契约版本</Button
                >
                <Button v-if="key === 'taken'" @click="open('finish')"
                  >手动收尾</Button
                >
                <Button
                  variant="outline"
                  @click="open(m.held ? 'resume' : 'take')"
                  ><Play v-if="m.held" /><Hand v-else />{{
                    m.held ? '恢复主持' : '接管'
                  }}</Button
                >
              </template>
              <span class="grow" /><Button
                variant="ghost"
                @click="open('proof')"
                ><FileCheck />证据{{
                  proof ? ' ' + (4 - count) + '/4' : ''
                }}</Button
              >
              <Button variant="ghost" @click="open('trace')"
                ><History />追踪</Button
              >
            </div>
          </article>
          <p v-else-if="key === 'query'">{{ note }}</p>
        </div>
        <footer>
          <p role="status" class="notice" v-if="message">{{ message }}</p>
          <BotMatterComposer
            v-if="!m.hidden"
            :key="index"
            v-model:mention="mention"
            v-model:selection="selection"
            :source-id="hasCard ? srcId : ''"
            :draft="m"
            :recipient-ids="m.recipients"
            :members="members"
            host-id="0"
            default-id="0"
            :target="hasCard && !m.newMatter ? current : undefined"
            :invalid="[]"
            :candidates="directory.filter((a) => a.i === index && !closed(m))"
            @select="m.recipients = $event"
            @resolve="resolve"
          />
          <div v-else class="row">
            <Layers />频道消息<Button variant="link" @click="m.hidden = false"
              >返回原处</Button
            >
          </div>
          <div class="input" v-if="!m.hidden">
            <span v-if="key === 'draft' && m.text" class="attachment"
              >导出错误截图.png</span
            >
            <Textarea
              id="bot-draft"
              v-model="m.text"
              aria-label="消息草稿"
              placeholder="输入消息，@ 点名成员"
              @keydown.enter.exact.prevent="send"
            />
            <div class="row">
              <Button
                variant="ghost"
                aria-label="选择助手"
                @click="mention = true"
                ><AtSign /></Button
              ><span class="subtle">CRM · 本机工程</span
              ><span class="grow" /><Button
                aria-label="发送"
                :disabled="!m.text.trim()"
                @click="send"
                ><ArrowUp
              /></Button>
            </div>
          </div>
          <div class="row foot">
            <span>● 本机演练</span><span class="grow" />Enter 发送 · Shift+Enter
            换行
          </div>
        </footer>
      </main>
      <div class="scrim" v-if="drawer && !wide" @click="drawer = false" />
      <aside
        v-if="hasCard && (wide ? !hide : drawer)"
        class="matter-detail"
        aria-label="事项详情"
      >
        <div class="row">
          <h2>事项详情</h2>
          <span class="grow" />#{{ srcId
          }}<Button
            variant="ghost"
            aria-label="收起事项详情"
            @click="wide ? (hide = true) : (drawer = false)"
            ><X
          /></Button>
        </div>
        <section>
          <h4><Users />协作范围</h4>
          <div class="row">
            <img :src="host" alt="" /><b>协作助手</b><span class="grow" />{{
              m.held ? '已由你接管' : '主持'
            }}
          </div>
          <div class="row">
            <Boxes />{{ key === 'shop' ? 'shop-web' : 'crm-web'
            }}<span class="grow" />{{
              (proof && !m.auto) ||
              [
                'run',
                'exportRun',
                'exportReady',
                'exportDone',
                'same',
                'draft',
              ].includes(key)
                ? '限定修改'
                : '只读'
            }}
          </div>
          <div v-if="proof" class="row">
            <Boxes />crm-api<span class="grow" />只读
          </div>
          <Button v-if="proposed" variant="link" @click="open('approve')"
            >核对待确认范围</Button
          >
          <Button
            v-if="key === 'required'"
            variant="link"
            @click="open('apply')"
            ><Shield />申请修改范围</Button
          >
          <Button
            v-if="key === 'rejected'"
            variant="link"
            @click="open('withdraw')"
            >撤回非必要动作</Button
          >
        </section>
        <section>
          <h4><ListChecks />验收条件</h4>
          <template v-if="proof">
            <p class="subtle">
              当前版本 · 前端 A1 × 后端 {{ lost ? '待核对' : m.version }}
            </p>
            <div v-for="(c, i) in proofRows" :key="i" class="checkline">
              <CircleAlert class="wait" v-if="affected(i)" /><CircleCheck
                v-else
                class="ok"
              />
              <div>
                {{ c.title }}<small>{{ c.result }} · {{ c.basis }}</small>
              </div>
            </div>
          </template>
          <p v-else>{{ note }}</p>
          <div class="row wrap">
            <Button variant="link" @click="open('proof')"
              ><FileCheck />查看证据</Button
            >
            <Button
              v-if="proof && live && !count && !m.held"
              variant="link"
              @click="open('return')"
              >退回复验</Button
            >
            <Button
              v-if="key === 'manual'"
              variant="link"
              @click="open('source')"
              >登记版本</Button
            >
          </div>
          <p>只读自动，写后人工签收</p>
        </section>
        <section>
          <h4><Clock3 />自动预算</h4>
          <label
            >自动轮次<span>{{ spent }} / 12 轮</span></label
          ><progress :value="spent" max="12" /><label
            >累计活跃<span>9 / 30 分钟</span></label
          ><progress value="9" max="30" />
        </section>
        <section v-if="index === 6">
          <h4><Boxes />独立交付</h4>
          <p v-if="key === 'linked'">{{ note }}</p>
          <Button
            v-else-if="key !== 'shop'"
            variant="link"
            @click="open('match')"
            >关联正式交付</Button
          >
        </section>
        <Button
          v-if="key === 'required'"
          variant="outline"
          @click="open('stop')"
          >终止事项</Button
        >
      </aside>
    </div>
    <div class="lab row" aria-label="演练工具">
      <FlaskConical /><b>离线演练</b>
      <Select
        :model-value="index >= 10 ? undefined : String(index)"
        @update:model-value="(v) => visit(Number(v))"
        ><SelectTrigger aria-label="演练场景"
          ><SelectValue placeholder="切换演练场景" /></SelectTrigger
        ><SelectContent
          ><SelectItem v-for="(s, i) in scenes" :key="i" :value="String(i)"
            >{{ s[0] }} · {{ s[1] }}</SelectItem
          ></SelectContent
        ></Select
      >
      <Button variant="outline" @click="reset()"><RotateCcw />重置本例</Button>
      <template v-if="proof && live">
        <template v-if="!count">
          <Button
            variant="outline"
            v-if="m.version === 'B1'"
            @click="change('version')"
            >仅后端换为 B2</Button
          >
          <Button variant="outline" @click="change('lost')">来源失联</Button>
          <Button variant="outline" @click="change('edit')"
            >改文件不换版</Button
          >
        </template>
        <template v-if="lost"
          ><Button variant="outline" @click="repair">恢复原来源</Button
          ><Button variant="outline" @click="change('version')"
            >恢复后为 B2</Button
          ></template
        >
        <Button v-if="m.auto && !m.received" variant="outline" @click="receive"
          >模拟回执收齐</Button
        >
      </template>
      <Button v-if="index === 0" variant="link" @click="reset(!m.auto)"
        >重演{{ m.auto ? '写后签收' : '只读报结' }}</Button
      >
      <Button
        v-if="key === 'match'"
        variant="outline"
        @click="go('shop', '切换为商城订单')"
        >换为商城订单</Button
      >
      <Button
        v-for="[label, next] in tools"
        :disabled="m.held"
        :key="next"
        variant="outline"
        @click="go(next, label)"
        >{{ label }}</Button
      >
    </div>
  </div>
  <Dialog
    :open="!!dialog"
    @update:open="
      (v) => {
        if (!v) close()
      }
    "
  >
    <DialogContent class="max-h-[90dvh] overflow-y-auto">
      <DialogHeader
        ><DialogTitle>{{ dialogTitles[dialog] }}</DialogTitle
        ><DialogDescription>{{
          ['overview', 'switch', 'jobs', 'create'].includes(dialog)
            ? '研发协作频道'
            : '当前事项 · #' + srcId + ' · ' + goal(index)
        }}</DialogDescription></DialogHeader
      >
      <template v-if="dialog === 'switch' || dialog === 'overview'">
        <Button v-if="dialog === 'switch'" variant="ghost" @click="channel"
          >返回频道消息</Button
        >
        <Button
          v-for="r in directory.filter(
            (a) => dialog === 'switch' || !closed(data[a.i]!),
          )"
          :key="r.id"
          variant="outline"
          @click="visit(r.i)"
          >{{ r.goal }} · {{ r.status }}</Button
        >
      </template>
      <template v-if="dialog === 'jobs'"
        ><p>CRM-82 · 客户列表分页失效修复 · 待验收</p>
        <Button @click="visit(6)">查看关联样例</Button></template
      >
      <template v-if="dialog === 'create'"
        ><p v-if="data[11]!.key !== 'unused'">
          本次演练已建立一件自填事项。重置该例后可以重新建立。
        </p>
        <template v-else
          ><label>事项目标<Textarea v-model="manualGoal" /></label
          ><label class="row"
            ><Checkbox v-model="manualRead" />限定只读，不申请修改</label
          >
          <p>仅建立事项。之后可在原事项发起工作，现有草稿保持原样。</p>
          <label
            >验收条件（可稍后补充）<Textarea
              v-model="manualChecks"
              placeholder="每行写一条预期结果" /></label
          ><Button @click="create">建立事项</Button></template
        ></template
      >
      <template v-if="dialog === 'trace'">
        <p>原始要求 · {{ request }}</p>
        <p v-for="(event, i) in m.history" :key="i">
          {{ i + 1 }} · {{ event }}
        </p>
      </template>
      <template
        v-if="dialog === 'sign' || dialog === 'proof' || dialog === 'recheck'"
      >
        <template v-if="proof"
          ><p>测试助手 · 本机 Chrome · 联合验收记录</p>
          <p>
            {{
              m.auto ? '本次只读，未写入' : '前端修改 list/page.ts，后端只读'
            }}。未覆盖手机和生产环境。
          </p>
          <div v-for="(c, i) in proofRows" :key="i" class="proofrow">
            <b>{{ i + 1 }} · {{ c.title }}　{{ c.result }}</b
            ><small
              >取证 · {{ c.basis }} ·
              {{ i === 3 ? '独立验证' : '联合证明' }}</small
            >{{ facts[i] }}
          </div>
          <p v-if="count" class="caution">{{ note }}</p>
        </template>
        <p v-else>{{ note }}</p>
        <template v-if="dialog === 'sign'">
          <p>
            签收前会重新核对证据、版本、回执与独立交付。此次签收只针对本事项，不触发发布。
          </p>
          <Button
            v-if="proof && m.version === 'B1'"
            variant="outline"
            @click="change('version')"
            >演练 · 签收前将后端换为 B2</Button
          >
          <Button @click="proof ? checkClose() : go('exportDone', '确认签收')"
            >确认签收</Button
          >
        </template>
        <Button v-if="dialog === 'recheck'" @click="repair"
          >模拟登记 {{ count }} 项复验通过</Button
        >
      </template>
      <template v-if="dialog === 'return'">
        <b>选择需要复验的项目</b>
        <label v-for="(c, i) in checks" :key="i" class="row"
          ><Checkbox
            :model-value="chosen.includes(i)"
            @update:model-value="
              (v) =>
                (chosen = v ? [...chosen, i] : chosen.filter((x) => x !== i))
            "
          />{{ c }}</label
        >
        <label>退回原因<Textarea v-model="reason" /></label
        ><Button @click="confirmReturn">确认退回</Button>
      </template>
      <template v-if="dialog === 'take' || dialog === 'resume'">
        <p>
          {{
            m.held
              ? '只接续未完成且有权的工作，保留已有结果和预算。缺少必要条件时维持暂停。'
              : '暂停排队、派发、重试和自动汇总。已启动的轮次可以继续，原专项审批仍独立办理。独立交付继续运行。'
          }}
        </p>
        <p>{{ note }}</p>
        <Button @click="hold">{{ m.held ? '确认恢复' : '确认接管' }}</Button>
      </template>
      <template v-if="dialog === 'apply'"
        ><p>{{ steps.plan![2] }}</p>
        <p>提交申请后仍需确认范围，本轮文件审批单独办理。</p>
        <Button @click="go('phase', '已重新申请前端修改范围')"
          >提交申请</Button
        ></template
      >
      <template v-if="dialog === 'approve'">
        <b>仅处理勾选的工程和动作</b>
        <label class="row"
          ><Checkbox v-model="tick" />{{
            key === 'optional'
              ? '接口助手 · docs/paging.md · 仅补写说明，接口已核对通过'
              : key.startsWith('export') || key === 'added'
                ? steps.exportPlan![2]
                : steps.plan![2]
          }}</label
        >
        <p>轻量事项签收方式 · 只读自动，写后人工签收。仍须遵守本轮文件审批。</p>
        <Button :disabled="!tick" @click="approve">{{
          key === 'optional'
            ? '拒绝并撤回此动作'
            : key === 'phase'
              ? '确认方案并批准所列修改'
              : '确认所选范围'
        }}</Button>
        <Button
          variant="outline"
          :disabled="!tick"
          @click="
            go(
              key === 'optional'
                ? 'rejected'
                : key.startsWith('export') || key === 'added'
                  ? 'exportBlocked'
                  : 'required',
              '拒绝所选申请',
            )
          "
          >拒绝所选申请</Button
        >
      </template>
      <template v-if="dialog === 'decision'"
        ><p>{{ note }}</p>
        <Button v-if="key === 'rejected'" @click="open('withdraw')"
          >撤回非必要动作</Button
        >
        <Button v-if="key === 'required'" @click="open('reduce')"
          >调整目标</Button
        >
        <Button
          v-if="key === 'required'"
          variant="outline"
          @click="open('apply')"
          >补充授权</Button
        >
        <Button v-if="key === 'conflict'" @click="open('unlock')"
          >核对只读限制</Button
        >
      </template>
      <template v-if="dialog === 'unlock'"
        ><p>{{ steps.conflict![2] }}</p>
        <Button @click="go('phase', '解除全程只读并升级，尚未授予写权')"
          >解除全程只读并确认升级</Button
        ><Button variant="outline" @click="open('reduce')"
          >维持只读，放弃修复</Button
        ></template
      >
      <template v-if="dialog === 'reduce'"
        ><p>{{ steps.reduce![2] }}</p>
        <Button @click="reduce">确认只保留定位</Button></template
      >
      <template v-if="dialog === 'finish'"
        ><p>{{ note }}</p>
        <Button @click="go('readDone', '手动按现有证据收尾')"
          >确认收尾</Button
        ></template
      >
      <template v-if="dialog === 'withdraw'"
        ><p>
          docs/paging.md
          不属于接口核对的验收条件。撤回后保留禁止写入和原拒绝记录。
        </p>
        <Button @click="withdraw">确认撤回</Button></template
      >
      <template v-if="dialog === 'stop'"
        ><p>结束当前事项，保留定位结果，未验收。</p>
        <Button variant="destructive" @click="go('stop', '终止事项')"
          >确认终止</Button
        ></template
      >
      <template v-if="dialog === 'match'">
        <p>{{ steps.match![2] }}</p>
        <Button @click="go('linked', '用户确认关联 CRM-82')"
          >关联 CRM-82</Button
        >
        <Button variant="outline" @click="go('query', '仅查询原交付')"
          >仅查询</Button
        ><Button variant="outline" @click="open('compare')"
          >确认独立目标</Button
        >
      </template>
      <template v-if="dialog === 'compare'"
        ><p>{{ steps.compare![2] }}</p>
        <Button @click="go('shop', '已核对独立商城订单目标')"
          >换为商城订单分页失效</Button
        ></template
      >
      <template v-if="dialog === 'source'"
        ><p>{{ steps.source![2] }}</p>
        <Button
          @click="
            go(
              'verified',
              '本机用户 · ' +
                new Date().toLocaleTimeString('zh-CN') +
                ' · 接口手册第 6 页 v2 · E1、E3',
            )
          "
          >确认版本与适用项</Button
        ></template
      >
      <p v-if="error" role="alert" class="caution">{{ error }}</p>
      <Button variant="outline" @click="close">{{
        ['proof', 'trace', 'overview', 'switch', 'jobs'].includes(dialog)
          ? '关闭'
          : '取消'
      }}</Button>
    </DialogContent>
  </Dialog>
</template>
