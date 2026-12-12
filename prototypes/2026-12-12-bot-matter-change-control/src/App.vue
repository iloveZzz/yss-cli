<script setup lang="ts">
import { ref, computed, nextTick, watch, onMounted } from 'vue'
import { useMediaQuery } from '@vueuse/core'
import {
  PanelLeft,
  Hash,
  RotateCcw,
  ChevronDown,
  Layers,
  ListTodo,
  LayoutGrid,
  Search,
  X,
  ArrowUp,
  Shield,
  CircleCheck,
  CircleAlert,
  History,
  FileCheck,
  Clock3,
  Users,
  Hand,
  Play,
  PauseCircle,
  FlaskConical,
  ListChecks,
  PanelRight,
  Check,
  ArrowRight,
  SquarePen,
  MessagesSquare,
  Info,
} from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog'
import {
  fresh,
  entry,
  people,
  names,
  ids,
  dialogs,
  samples,
  scenarios,
  checks,
  reasons,
  type Scene,
  type Defect,
  type Panel,
} from './model'

const start = entry(new URLSearchParams(location.search).get('scene') || '')
const store = ref(
  Object.fromEntries(scenarios.map(([s]) => [s, fresh(s)])) as Record<Scene, ReturnType<typeof fresh>>,
)
const scene = ref<Scene>(start)
const m = computed(() => store.value[scene.value])
const mode = computed(() => scenarios.find((r) => r[0] === scene.value)!)
const panel = ref<Panel | null>(null)
const wide = useMediaQuery('(min-width: 1121px)'),
  desktop = useMediaQuery('(min-width: 940px)')
const sidebar = ref(true),
  detail = ref(true),
  query = ref(''),
  checked = ref(false),
  error = ref('')
const scrollBox = ref<HTMLElement>(),
  cardEl = ref<HTMLElement>()
const scopeChoice = ref([true, false]),
  selectedEvidence = ref(1)
const pause = computed(() => (scene.value === 'pause' || scene.value === 'scope') && !m.value.proof)
const goal = computed(() => scene.value === 'goal' && !m.value.proof)
const route = computed(() => scene.value === 'route')
const automatic = computed(() => scene.value === 'auto')
const hold = computed(() => m.value.holds[m.value.index])
const count = computed(() => m.value.verified.filter((v, i) => v && (!m.value.offline || i === 3)).length)
const ready = computed(
  () =>
    m.value.proof &&
    count.value === 4 &&
    !m.value.receiptPending &&
    !m.value.pendingMigration &&
    !m.value.closed,
)
const idx = computed(() => m.value.index)

const left = computed(() => 10 - m.value.done)
const nextFile = computed(() => m.value.done + 1)
const completedFiles = computed(() =>
  [
    'Page.vue',
    'Filter.vue',
    'Pager.vue',
    'query.ts',
    'region.ts',
    'params.ts',
    'pageSize.ts',
    'list.ts',
    'reset.ts',
    'result.ts',
  ]
    .slice(0, m.value.done)
    .join('、'),
)
const front = computed(() => (m.value.changed ? 'A2' : 'A1'))
const issue = computed(() =>
  m.value.failure === 'returned'
    ? 'E2 已退回。' + m.value.returnReason
    : m.value.failure
      ? reasons[m.value.failure].replace('B2', m.value.basis).replace('A1', front.value)
      : '',
)
const title = computed(() => {
  const a = m.value
  if (route.value)
    return {
      answer: '频道问答',
      split: '分页请求与后端日志核对',
      people: '验收标准与工作量评估',
      reference: 'CRM 客户列表分页慢',
      pick: '导出格式错误',
      chosen: '导出格式错误',
      new: '导出格式错误',
      same: '导出失败',
    }[a.routeState]
  if (goal.value && ['question', 'diagnosis'].includes(a.goalState)) return '定位导出失败的原因'
  return names[idx.value]
})
const code = computed(() =>
  route.value
    ? {
        answer: '',
        split: 'P-205',
        people: 'P-206',
        reference: '仅参考',
        pick: '待选择',
        chosen: '待发送',
        new: 'E-088',
        same: 'E-087',
      }[m.value.routeState]
    : ids[idx.value],
)
const state = computed(() => {
  const a = m.value
  if (a.closed) return '已办结'
  if (a.proof)
    return a.pendingMigration
      ? '待确认来源'
      : a.offline
        ? '来源待核对'
        : a.receiptPending && count.value === 4
          ? '回执待处理'
          : ready.value
            ? a.taken
              ? '待手动收尾'
              : '待签收'
            : '待复验'
  if (goal.value)
    return {
      question: '待确认目标',
      diagnosis: '待签收',
      repair: '待批准修改',
      approved: '待复验',
      verified: '待签收',
    }[a.goalState]
  if (route.value)
    return {
      answer: '已答复',
      split: '已分工',
      people: '待补成员',
      reference: '未关联',
      pick: '待选择',
      chosen: '待发送',
      new: '待申请许可',
      same: '待核对范围',
    }[a.routeState]
  if (a.uncertain) return '停写待核对'
  if (a.ambiguous) return '范围待核对'
  if (a.revoked && idx.value === 0) return '许可已撤销'
  if (hold.value) return '前端已停写'
  return a.taken ? '已接管' : '协作中'
})
const summary = computed(() => {
  const a = m.value
  if (a.closed)
    return a.proof
      ? automatic.value && a.taken
        ? '已手动核对并办结。仅核查，未写入。'
        : automatic.value
          ? '四项核查通过，已按只读约定自动报结。'
          : '已签收本事项。四项证据与当前版本一致，未合并或发布。'
      : a.goalState === 'verified'
        ? '已签收修复结果，列映射回归通过。'
        : '已签收定位结论。本次未修复。'
  if (a.proof)
    return a.pendingMigration
      ? '已提出更换后端来源。确认前仍按 B 核对，测试样本不能替代联调。'
      : a.offline
        ? '后端来源暂不可读。已保留原证据，恢复后重新核对。'
        : a.receiptPending && count.value === 4
          ? '四项结果齐全。测试助手的回执已接收，仍待主持处理。'
          : ready.value
            ? a.taken
              ? '证据已齐全，接管中暂不自动收尾。'
              : '四项证据已齐全。原签收已失效，请按当前内容核对。'
            : a.failure
              ? issue.value
              : (a.migrationDone && a.basis === 'C1'
                  ? '已确认由工程 C 承接分页服务。'
                  : '后端 ' + a.previous + ' → ' + a.basis + '。') +
                '需复验 ' +
                (4 - count.value) +
                ' 项，保留 ' +
                count.value +
                ' 项。'
  if (goal.value)
    return {
      question: '已查明导出模板列映射有误。请确认是否追加修复，确认前暂停收尾。',
      diagnosis: '仅回答可行性，原目标不变。尚未修改代码。',
      repair: '查因已完成，新增修复和复验两项。确认方案前仅可读取。',
      approved: '已修正导出模板列映射，等待测试按原步骤复验。',
      verified: '查因、修复和复验已完成，等待人工签收。',
    }[a.goalState]
  if (route.value)
    return {
      answer: '前端发送页码和每页条数，后端将它们换算为查询偏移量和条数。本次只解释参数。',
      split: '已建一件事项。前端抓包、后端核对日志，各交一份结果，由主持汇总。',
      people: '研发助手已负责估算。缺少产品角色，验收标准仍待补，不自动邀请外部成员。',
      reference: 'CRM-82 是翻页跳回首页，与本次分页慢有差异。只读参考，未关联，不借用原许可。',
      pick: '“导出失败”已有同路径许可，仍需核对是否为同一缺陷。',
      chosen: '已带回草稿，发送后才受理。尚未派发，未动用旧许可。',
      new: '已另建 E-088。E-087 的修改许可未带入，需另行申请。',
      same: '已续办 E-087。原许可仅可写诊断日志，修复格式仍须申请。',
    }[a.routeState]
  if (a.uncertain) return '已拦住前端后续写入。正在核对第 ' + nextFile.value + ' 个文件是否改动，后端继续。'
  if (a.ambiguous) return '两件事的前端都已暂停。关闭核对窗口不会恢复修改。'
  if (a.revoked && idx.value === 0)
    return '原许可已撤销，不能直接恢复。已修改内容保留，继续修复需要重新申请。'
  if (hold.value)
    return idx.value === 0
      ? '前端已暂停，已改 ' + a.done + ' 个文件。恢复后只接续剩余 ' + left.value + ' 个。'
      : '导出任务尚未开始写入，已暂停前端修改。'
  return idx.value === 0
    ? '已保留 ' + a.done + ' 个文件的修改，仅接续剩余 ' + left.value + ' 个文件。'
    : '已恢复本项前端修改，不影响分页事项。'
})
const statusClass = computed(() =>
  m.value.closed ? 'good' : /待|暂停|撤销|停写/.test(state.value) ? 'caution' : 'working',
)
const lines = computed(() => {
  const a = m.value
  if (route.value)
    return a.routeState === 'split'
      ? [
          [1, '抓取第二页请求', '待回报'],
          [2, '核对服务端日志', '待回报'],
        ]
      : []
  if (goal.value && ['diagnosis', 'question'].includes(a.goalState))
    return [[1, '已定位导出列映射错误', '查因完成']]
  if (goal.value)
    return [
      [1, '修正模板列映射 · export.ts', a.goalState === 'repair' ? '待授权' : '已修正'],
      [
        3,
        '按原导出步骤核对内容',
        a.goalState === 'verified' ? '已通过' : a.goalState === 'approved' ? '待复验' : '未启动',
      ],
    ]
  if (a.proof)
    return [
      [1, front.value + ' · 翻页请求及空样本', '已回报'],
      [2, a.basis + ' · 分页接口与契约', a.offline ? '待核对' : '未单独上报'],
      [
        3,
        front.value + ' × ' + a.basis + ' · 联合复验',
        count.value === 4 ? '已通过' : count.value + '/4 有效',
      ],
    ]
  if (idx.value === 1)
    return [
      [1, '导出映射 · export.ts', hold.value ? '已停写' : '执行中'],
      [3, '核对导出文件', '等待修复'],
    ]
  return [
    [
      1,
      'A · 分页组件 · 已改 ' + a.done + ' / 10',
      a.uncertain
        ? '等待停止'
        : a.revoked
          ? '已撤权'
          : hold.value
            ? '已停写'
            : '接续 ' + left.value + ' 个文件',
    ],
    [2, 'B · 核对分页契约', a.uncertain ? '执行中' : '已回报'],
    [3, '校验第二页与清空筛选', '等待修复'],
  ]
})
const headline = '确认范围|分工协作|复验|报结'
const step = computed(() =>
  m.value.closed
    ? 4
    : state.value === '待签收'
      ? 3
      : m.value.proof || state.value === '待复验'
        ? 2
        : route.value && m.value.routeState !== 'split'
          ? 0
          : 1,
)
const guide = computed(() =>
  m.value.closed
    ? '可查看记录，或从顶部切换其他演练。'
    : m.value.taken
      ? '已接管，自动续办与汇总暂停。'
      : m.value.proof
        ? '只有前端上报联合证据，后端无需重复提交。'
        : route.value
          ? '可用下方示例对照问答、协作与交付归属。'
          : goal.value
            ? '已保留查因结论和原来的一份证据。'
            : '原修复与复验目标保留，独立工作不受影响。',
)
const shouldShowCard = computed(() => !route.value || m.value.routeState !== 'answer')
const prompt = computed(() => m.value.request)
let trigger: HTMLElement | null = null
function open(p: Panel) {
  if (!panel.value) trigger = document.activeElement as HTMLElement
  panel.value = p
  error.value = ''
  checked.value = false
  if (p === 'extent') scopeChoice.value = [true, true]
  if (p === 'proof') selectedEvidence.value = 1
}
function close() {
  panel.value = null
  error.value = ''
}
function dismiss(e: Event) {
  e.preventDefault()
  nextTick(() => {
    if (!panel.value) {
      if (trigger?.isConnected && !trigger.matches(':disabled')) trigger.focus({ preventScroll: true })
      else (cardEl.value || document.querySelector<HTMLElement>('.picker'))?.focus({ preventScroll: true })
    }
  })
}
function show(s: Scene, reset = false) {
  if (reset) store.value[s] = fresh(s)
  scene.value = s
  query.value = ''
  close()
  nextTick(() => scrollBox.value?.scrollTo(0, 0))
}
function log(text: string) {
  const a = m.value
  a.events.push(text)
  a.note = text
}
function finish(text: string) {
  log(text)
  close()
}
function visit(i: number) {
  if (scene.value !== 'scope') {
    close()
    return
  }
  if (i !== idx.value) {
    const a = m.value
    const previous = a.taken
    a.taken = a.otherTaken
    a.otherTaken = previous
    a.index = i
  }
  close()
  nextTick(() => scrollBox.value?.scrollTo(0, 0))
}
function action(p: Panel) {
  const a = m.value
  if (p === 'takeover' || p === 'returnHost') {
    a.taken = p === 'takeover'
    finish(a.taken ? '已接管。原有停写和权限范围保持不变。' : '主持已恢复，仍保留停写及审批限制。')
    autoClose()
    return
  }
  if (p === 'extent') {
    if (a.otherTaken && !scopeChoice.value[1 - a.index]) {
      error.value = '另一事项已接管，仍须保留该项停写或先回原卡恢复主持。'
      return
    }
    if (a.revoked && !scopeChoice.value[0]) {
      error.value = '分页许可已撤销。请保留该项停写，另行申请。'
      return
    }
    a.holds = [...scopeChoice.value]
    a.ambiguous = false
    visit(!a.holds[0] && a.holds[1] ? 1 : 0)
    finish(
      !a.holds.some(Boolean)
        ? '前端两项许可已分别核对，各自仅接续未完成部分。'
        : a.holds.every(Boolean)
          ? '已确认两项均停写。'
          : a.holds[0]
            ? '分页保持停写，导出已复核并恢复。'
            : '导出保持停写，分页已复核并接续 7 个文件。',
    )
    return
  }
  if (p === 'stop') {
    a.uncertain = false
    finish(
      '执行端已确认安全停止。第 ' + nextFile.value + ' 个文件尚未修改，' + a.done + ' 项已完成。后端已回报。',
    )
    return
  }
  if (p === 'revoke') {
    a.revoked = true
    a.holds[0] = true
    finish('已撤销本事项前端修改许可。既有结果保留。')
    return
  }
  if (p === 'resume' || p === 'change') {
    if (a.taken || a.uncertain || a.ambiguous) {
      error.value = '仍有接管或待核对结果，暂不能自动接续。'
      return
    }
    if (p === 'resume' && a.revoked) {
      close()
      open('change')
      return
    }
    if (p === 'change' && !checked.value) {
      error.value = '请勾选本次要批准的修改范围。'
      return
    }
    if (p === 'change') a.revoked = false
    a.holds[a.index] = false
    finish(
      (p === 'change' ? '已批准新范围。' : '原许可已复核。') +
        (a.index ? '接续导出任务。' : '仅接续剩余 ' + left.value + ' 个文件，未重写已完成内容。'),
    )
    return
  }
  if (p === 'approve') {
    if (!checked.value) {
      error.value = '请勾选允许修改的工程和文件。'
      return
    }
    if (a.taken) {
      error.value = '请先恢复主持。'
      return
    }
    a.goalState = 'approved'
    finish('方案已确认。模拟前端已按范围修正 export.ts，尚未通过复验。')
    return
  }
  if (p === 'migration') {
    if (!checked.value) {
      error.value = '请先核对迁移依据和受影响的验收条件。'
      return
    }
    a.previous = a.basis
    a.basis = 'C1'
    a.migrationDone = true
    a.pendingMigration = false
    a.failure = ''
    a.offline = false
    a.verified = [false, false, false, true]
    a.oldClick = false
    finish('你已确认分页服务由 B 迁至 C。仅 E1 至 E3 需要新实测，不授予 C 写权。')
    return
  }
  if (p === 'returnCheck') {
    if (!a.returnReason.trim()) {
      error.value = '请说明 E2 需要复验的原因。'
      return
    }
    if (!ready.value) {
      error.value = '内容已变化，请重新核对。'
      return
    }
    a.verified[1] = false
    a.failure = 'returned'
    finish('E2 已退回。' + a.returnReason.trim() + '。其他 3 项保留。')
    return
  }
  if (p === 'sign') {
    if (
      a.closed ||
      (a.proof && !ready.value) ||
      (!a.proof && !['diagnosis', 'verified'].includes(a.goalState))
    ) {
      error.value = '事项已变化，原签收不能生效。'
      return
    }
    a.closed = true
    finish(
      a.proof && automatic.value
        ? '接管人已手动核对只读结果，未启动新工作。'
        : a.proof
          ? '已按当前证据签收，未触发发布。'
          : a.goalState === 'verified'
            ? '已按导出样本签收修复和复验结果。'
            : '已签收定位结果，未修复。',
    )
  }
}
function autoClose() {
  if (ready.value && automatic.value && !m.value.taken) {
    m.value.closed = true
    log('全部证据与回执已核清，只读核查已自动报结一次。')
  }
}
function submitProof(type: Defect | 'valid') {
  const a = m.value
  if (a.closed || a.pendingMigration || a.offline || a.taken) return
  a.verified = [true, type === 'valid', true, true]
  a.failure = type === 'valid' ? '' : type
  finish(type === 'valid' ? '四项均已核对。独立空样本仍沿用原证据。' : 'E2 待补证。' + issue.value)
  autoClose()
}
function changeVersion() {
  const a = m.value
  a.previous = a.basis
  a.basis = a.basis[0] + String(Number(a.basis.slice(1)) + 1)
  a.verified = [false, false, false, true]
  a.failure = ''
  a.oldClick = true
  finish('确认期间后端已换版。旧签收无效，独立 E4 保留。')
}
function decide(upgrade: boolean) {
  m.value.goalState = upgrade ? 'repair' : 'diagnosis'
  finish(
    upgrade
      ? '已更新原卡。查因结论沿用，旧签收失效，未批准任何写入。'
      : '仅回答可行性。可以修正模板映射，本次仍只验收定位。',
  )
}
function pick(value: string) {
  const a = m.value
  a.selected = value
  a.routeState = 'chosen'
  a.text = a.pendingDraft
  finish('选择已带回输入区。请核对原文和附件，再发送。')
}
function send() {
  const a = m.value
  const s = a.text.trim()
  if (!s || a.closed) return
  const list = samples[a.proof && !automatic.value ? 'proof' : scene.value]
  const i = list.findIndex((x) => x.replace(/[。，？\s]/g, '') === s.replace(/[。，？\s]/g, ''))
  if (i < 0) {
    a.note = '演练只识别示例消息。草稿已保留，可点“示例消息”选择。'
    return
  }
  a.request = s
  a.text = ''
  if (pause.value) {
    if (i === 1) {
      log('普通“继续”不能恢复修改，请在原卡核对所列修改。')
      return
    }
    if (i === 2) {
      log('这是日志中的引文，不改变当前许可。')
      return
    }
    if (scene.value === 'pause' && a.revoked) {
      log('原许可已撤销，未恢复任何动作。')
      return
    }
    if (scene.value === 'scope') {
      a.ambiguous = true
      a.holds = [true, true]
      log('两张卡的前端均已临时停写。')
      open('extent')
    } else if (!hold.value) {
      a.holds[0] = true
      a.uncertain = true
      log('已请求前端安全停止。')
    } else log('停写仍有效，没有重复启动。')
    return
  }
  if (a.proof) {
    a.note = summary.value
    return
  }
  if (goal.value) {
    if (i === 3) {
      log('原因是导出列映射错误。原目标与批准状态不变。')
      return
    }
    if (['approved', 'repair', 'verified'].includes(a.goalState)) {
      log('修复和复验已列入本卡，不重复申请。')
      return
    }
    if (i === 0) {
      a.goalState = 'question'
      open('goal')
    } else decide(true)
    return
  }
  if (i === 3) {
    if (a.routeState === 'chosen' && a.pendingDraft === s) {
      a.routeState = a.selected === 'new' ? 'new' : 'same'
      log(summary.value)
      a.selected = ''
      return
    }
    a.pendingDraft = s
    a.text = s
    a.routeState = 'pick'
    a.selected = ''
    open('pick')
    return
  }
  a.routeState = i === 0 ? 'answer' : i === 1 ? 'split' : i === 2 ? 'reference' : 'people'
  a.selected = ''
  log(summary.value)
}
function focusDraft() {
  nextTick(() => document.getElementById('draft')?.focus())
}
function selectText(s: string) {
  m.value.text = s
  close()
  setTimeout(focusDraft, 170)
}
const proofStatus = (i: number) =>
  i === 3
    ? '独立保留'
    : m.value.offline
      ? '待核对'
      : m.value.verified[i]
        ? '已通过'
        : i === 1 && m.value.failure === 'returned'
          ? '已退回'
          : i === 1 && m.value.failure
            ? '待补证'
            : '待复验'
const basisFor = (i: number) => (i === 3 ? front.value + ' + 空样本' : front.value + ' + ' + m.value.basis)
const used = (i: number) =>
  i === 3
    ? basisFor(3)
    : m.value.verified[i]
      ? basisFor(i)
      : i === 1 && m.value.failure
        ? {
            returned: '原结果待复验',
            missing: '仅 ' + front.value,
            wrong: front.value + ' + 测试 C',
            file: front.value + ' + 无关文件',
            offline: '暂不可读',
          }[m.value.failure]
        : front.value + ' + ' + m.value.previous + '（旧）'
const scopeLabel = computed(() => (idx.value === 1 ? '前端 A · src/export.ts' : '前端 A · src/paging/'))
const track = computed(() => [...m.value.events].reverse())
const work = computed(() =>
  m.value.index ? '核对导出格式' : '完成剩余 ' + left.value + ' 个文件，再按原步骤复验',
)
const directory = computed(() =>
  scenarios.filter(([s, name]) =>
    (name + ' ' + (s === 'goal' ? '导出失败' : s === 'route' ? '消息归属' : '筛选后第二页丢条件')).includes(
      query.value,
    ),
  ),
)
watch(desktop, () => {
  sidebar.value = true
})
onMounted(() => {
  document.title = 'YSS Bot · 事项变更与可信验收'
})
</script>
<template>
  <div class="layout">
    <header class="top row">
      <Button
        variant="ghost"
        class="icon"
        aria-label="助手与频道"
        @click="desktop ? (sidebar = !sidebar) : open('nav')"
        ><PanelLeft
      /></Button>
      <span class="topic row"><img :src="people[0].avatar" alt="" />研发协作频道</span>
      <span class="grow"></span>
      <span class="desktop-only muted">本机 · 模拟演练</span>
      <Button variant="outline" class="picker" aria-label="切换演练场景" @click="open('scenes')"
        ><FlaskConical />{{ mode[1] }}<ChevronDown
      /></Button>
      <Button
        variant="ghost"
        class="icon"
        title="重置当前演练"
        aria-label="重置当前演练"
        @click="open('reset')"
        ><RotateCcw
      /></Button>
    </header>
    <div class="workspace">
      <nav v-if="desktop && sidebar" aria-label="助手与频道">
        <h2>助手与频道</h2>
        <Button variant="ghost" @click="open('overview')"><LayoutGrid />总览</Button>
        <Button variant="ghost" @click="open('jobs')"><ListTodo />工程任务</Button>
        <div class="search">
          <Search /><Input aria-label="搜索助手与频道" placeholder="搜索助手与频道" v-model="query" />
        </div>
        <h3>{{ route ? '当前会话' : '协作事项' }}</h3>
        <template v-if="!query">
          <Button v-if="route" variant="ghost" class="entry" @click="open('presets')"
            ><MessagesSquare /><span
              >{{ title }}<small>{{ state }} · 选择消息</small></span
            ></Button
          >
          <Button
            v-for="(name, i) in names"
            v-show="!route && (scene === 'scope' || i === idx)"
            :key="name"
            variant="ghost"
            class="entry"
            :aria-current="!route && idx === i ? 'true' : undefined"
            @click="visit(i)"
          >
            <CircleCheck v-if="idx === i && m.closed" class="ok" /><PauseCircle
              v-else-if="pause && m.holds[i]"
              class="wait"
            /><Layers v-else />
            <span
              >{{ name
              }}<small
                >#{{ ids[i] }} ·
                {{
                  !route && idx === i
                    ? state
                    : !i && m.revoked
                      ? '许可已撤销'
                      : m.otherTaken
                        ? '已接管'
                        : m.holds[i]
                          ? m.ambiguous
                            ? '范围待核对'
                            : '前端已停写'
                          : '协作中'
                }}</small
              ></span
            >
          </Button>
        </template>
        <template v-else
          ><Button v-for="[s, n] in directory" :key="s" variant="ghost" @click="show(s)"
            ><Layers />{{ n }}</Button
          ></template
        >
        <h3>频道与成员</h3>
        <div class="channel row" v-if="'研发协作频道'.includes(query)"><Hash />研发协作频道</div>
        <div
          v-for="person in people.filter((p) => p.name.includes(query))"
          :key="person.name"
          class="member row"
        >
          <img :src="person.avatar" alt="" />
          <div>
            {{ person.name
            }}<small>{{ m.migrationDone && person.label === '后端 B' ? '后端 C' : person.label }}</small>
          </div>
        </div>
        <p
          v-if="
            query &&
            !directory.length &&
            !people.some((p) => p.name.includes(query)) &&
            !'研发协作频道'.includes(query)
          "
          class="muted"
        >
          没有匹配项
        </p>
      </nav>
      <main>
        <div class="bar row">
          <span class="row channel-label"><Hash />研发协作频道</span>
          <Button
            variant="ghost"
            class="switch"
            aria-label="切换协作事项"
            @click="open(scene === 'scope' ? 'cards' : 'overview')"
            ><Layers /><span>{{ title }}</span
            ><ChevronDown
          /></Button>
          <span class="grow"></span>
          <Button variant="ghost" aria-label="事项详情" @click="wide ? (detail = !detail) : open('details')"
            ><PanelRight />详情</Button
          >
        </div>
        <div ref="scrollBox" class="messages">
          <div class="stream">
            <div class="bubble">{{ prompt }}</div>
            <div class="row by"><img :src="people[0].avatar" alt="" /><b>协作助手</b><small>主持</small></div>
            <p class="reply">{{ shouldShowCard ? guide : summary }}</p>
            <article
              v-if="shouldShowCard"
              class="matter-card"
              tabindex="-1"
              ref="cardEl"
              aria-label="当前协作事项"
            >
              <div class="row cardhead">
                <h1>{{ title }}</h1>
                <span class="matter-status" :class="statusClass"
                  ><CircleCheck v-if="m.closed" /><CircleAlert v-else-if="statusClass === 'caution'" /><Clock3
                    v-else
                  />{{ state }}</span
                >
              </div>
              <ol v-if="!route" class="matter-steps">
                <li
                  v-for="(label, i) in headline.split('|')"
                  :key="label"
                  :class="i < step ? 'done' : i === step ? 'active' : ''"
                >
                  <CircleCheck v-if="i < step" /><span v-else>{{ i + 1 }}</span
                  >{{ label }}
                </li>
              </ol>
              <div v-if="lines.length">
                <div v-for="line in lines" :key="line[0]" class="task-line">
                  <img :src="people[+line[0]].avatar" alt="" /><b>{{ people[+line[0]].name }}</b
                  ><span>{{ line[1] }}</span
                  ><small>{{ line[2] }}</small>
                </div>
              </div>
              <div :class="statusClass" class="explain">{{ summary }}</div>
              <p v-if="m.taken && !m.closed" class="caution">
                你已接管。排队、再派、自动续办和自动报结暂停，已启动的工作仍可回报。
              </p>
              <div class="row wrap actions">
                <template v-if="!m.closed">
                  <template v-if="pause">
                    <Button v-if="m.uncertain" @click="open('stop')"><ListChecks />核对在途结果</Button>
                    <Button v-else-if="m.ambiguous" :disabled="m.taken" @click="open('extent')"
                      >核对停写范围</Button
                    >
                    <Button v-else-if="m.revoked && idx === 0" :disabled="m.taken" @click="open('change')"
                      >重新申请许可</Button
                    >
                    <Button v-else-if="hold" :disabled="m.taken" @click="open('resume')"
                      ><Play />核对恢复范围</Button
                    >
                    <Button v-else-if="scene === 'scope'" @click="visit(idx ? 0 : 1)">{{
                      idx ? '查看分页事项' : '查看导出事项'
                    }}</Button>
                    <Button v-else-if="idx === 0" :disabled="m.taken" @click="open('start')"
                      >查看接续结果</Button
                    >
                    <Button v-else @click="visit(0)">回到分页事项</Button>
                    <Button
                      v-if="hold && !m.uncertain && !m.ambiguous && idx === 0 && !m.revoked"
                      variant="outline"
                      @click="open('revoke')"
                      >撤销许可</Button
                    >
                  </template>
                  <template v-if="goal">
                    <Button v-if="m.goalState === 'question'" @click="open('goal')">确认本次目标</Button>
                    <Button v-if="m.goalState === 'repair'" :disabled="m.taken" @click="open('approve')"
                      >确认工程和动作</Button
                    >
                    <Button
                      v-if="m.goalState === 'approved'"
                      :disabled="m.taken"
                      @click="
                        () => {
                          m.goalState = 'verified'
                          log('已用原导出样本复验，表头与列值一致。')
                        }
                      "
                      >模拟测试回报</Button
                    >
                  </template>
                  <template v-if="m.proof">
                    <Button v-if="m.pendingMigration" @click="open('migration')">核对来源迁移</Button>
                    <Button v-else-if="m.offline" @click="open('proof')">重新核对来源</Button>
                    <Button v-else-if="m.receiptPending && count === 4" @click="open('receipt')"
                      >核对回执</Button
                    >
                    <Button v-else-if="!ready" :disabled="m.taken" @click="open('supplement')"
                      ><FileCheck />{{ m.failure ? '补充后端证据' : '核对版本并复验' }}</Button
                    >
                  </template>
                  <Button
                    v-if="
                      (!automatic || m.taken) &&
                      (ready || (goal && ['diagnosis', 'verified'].includes(m.goalState)))
                    "
                    @click="open('sign')"
                    >{{ m.taken ? '手动收尾' : '核对并签收' }}</Button
                  >
                  <Button
                    v-if="ready && !automatic"
                    variant="outline"
                    @click="
                      () => {
                        m.returnReason = ''
                        open('returnCheck')
                      }
                    "
                    >退回复验</Button
                  >
                  <Button v-if="route && m.routeState === 'pick'" @click="open('pick')">选择消息归属</Button>
                  <Button v-if="route" variant="outline" @click="open('presets')">换一条消息</Button>
                  <Button v-if="!route" variant="outline" @click="open(m.taken ? 'returnHost' : 'takeover')"
                    ><Hand />{{ m.taken ? '恢复主持' : '接管' }}</Button
                  >
                </template>
                <span class="grow"></span>
                <Button v-if="m.proof" variant="ghost" @click="open('proof')"
                  ><FileCheck />证据 {{ count }}/4</Button
                >
                <Button variant="ghost" @click="open('history')"><History />追踪</Button>
              </div>
            </article>
            <div v-else class="row msg-options">
              <Button variant="outline" @click="open('presets')">试试多人委托</Button
              ><Button variant="ghost" @click="open('history')"><History />追踪</Button>
            </div>
            <p class="notice" v-if="m.note" role="status"><Info />{{ m.note }}</p>
          </div>
        </div>
        <footer>
          <div class="stream">
            <div class="input">
              <Textarea
                id="draft"
                aria-label="输入频道消息"
                v-model="m.text"
                :disabled="m.closed"
                :placeholder="m.closed ? '事项已办结，可切换演练。' : '补充要求，或从示例消息中选择…'"
                @keydown.enter.exact="
                  ($event: KeyboardEvent) => {
                    if (!$event.isComposing) {
                      $event.preventDefault()
                      send()
                    }
                  }
                "
              />
              <div class="row inputbar">
                <Button v-if="!m.closed" variant="ghost" @click="open('presets')"
                  ><MessagesSquare />示例消息</Button
                >
                <span class="current"
                  ><Layers />{{
                    route && m.selected
                      ? m.selected === 'new'
                        ? '另建事项'
                        : '续办 E-087'
                      : code
                        ? '#' + code
                        : '频道'
                  }}</span
                >
                <small v-if="route && m.pendingDraft && ['pick', 'chosen'].includes(m.routeState)"
                  >已附 样本.csv · @前端</small
                >
                <span class="grow"></span>
                <Button class="send" :disabled="!m.text.trim() || m.closed" @click="send" aria-label="发送"
                  ><ArrowUp
                /></Button>
              </div>
            </div>
            <div class="row foot">
              <span><Shield />本机模拟 · 不执行真实修改</span><span class="grow"></span
              ><span class="desktop-only">Enter 发送　Shift + Enter 换行</span>
            </div>
          </div>
        </footer>
      </main>
      <aside v-if="wide && detail" aria-label="事项详情栏">
        <div class="row">
          <h2>事项详情</h2>
          <span class="grow"></span
          ><Button class="icon" variant="ghost" aria-label="收起详情" @click="detail = false"><X /></Button>
        </div>
        <div class="key">{{ code ? '#' + code : '普通问答' }} · {{ state }}</div>
        <h2>{{ title }}</h2>
        <section>
          <h3><Users />协作范围</h3>
          <b>协作助手 · 主持</b>
          <p v-if="pause">{{ scopeLabel }}</p>
          <p v-if="pause" :class="hold ? 'wait' : 'ok'">
            {{ m.revoked && idx === 0 ? '原许可已撤销' : hold ? '禁止后续写入' : '允许原范围内修改' }}
          </p>
          <p v-if="pause">后端 B · {{ idx ? '独立回报' : '分页契约' }} · 不受影响</p>
          <p v-else>
            {{
              m.proof
                ? automatic
                  ? '仅核查 · 未写入'
                  : m.closed
                    ? '前端已修复 · 已签收'
                    : '前端已修复 · 待核对验收'
                : goal
                  ? '前端 A · 导出模板'
                  : '频道内可见成员'
            }}
          </p>
          <Button
            v-if="pause && hold && !m.ambiguous && !m.uncertain && idx === 0 && !m.revoked"
            variant="link"
            @click="open('revoke')"
            >撤销许可</Button
          >
        </section>
        <section>
          <h3>
            <ListChecks />{{ route ? '办理结果' : '验收条件' }}<span class="grow"></span
            ><span v-if="m.proof" class="key">{{ count }}/4</span>
          </h3>
          <template v-if="m.proof">
            <div class="meter">
              <i
                v-for="(_, i) in checks"
                :key="i"
                :class="{ valid: i === 3 || (m.verified[i] && !m.offline) }"
              ></i>
            </div>
            <Button
              class="itemlink"
              variant="ghost"
              v-for="(c, i) in checks"
              :key="i"
              @click="
                () => {
                  open('proof')
                  selectedEvidence = i
                }
              "
              ><CircleCheck v-if="i === 3 || (m.verified[i] && !m.offline)" class="ok" /><CircleAlert
                v-else
                class="wait"
              /><span
                >{{ c[0] }}<small>{{ basisFor(i) }} · {{ proofStatus(i) }}</small></span
              ></Button
            >
            <Button variant="link" @click="open('proof')">查看证据与来源</Button>
          </template>
          <template v-else-if="route"
            ><p>{{ summary }}</p></template
          >
          <template v-else>
            <p class="row"><CircleCheck class="ok" />定位故障原因</p>
            <template v-if="!goal || !['question', 'diagnosis'].includes(m.goalState)">
              <p class="row">
                <CircleCheck
                  v-if="goal && ['approved', 'verified'].includes(m.goalState)"
                  class="ok"
                /><Clock3 v-else />{{ goal ? '修正模板列映射' : idx ? '修复导出失败' : '修复翻页丢条件' }}
              </p>
              <p class="row">
                <CircleCheck v-if="goal && m.goalState === 'verified'" class="ok" /><Clock3
                  v-else
                />按原步骤复验
              </p>
            </template>
            <p v-else-if="m.goalState === 'question'" class="wait">目标未定，暂停收尾</p>
          </template>
        </section>
        <section>
          <h3><History />最近变更</h3>
          <p v-for="(x, i) in track.slice(0, 2)" :key="i">{{ x }}</p>
          <Button variant="link" @click="open('history')">查看完整追踪</Button>
        </section>
        <section>
          <h3><Clock3 />自动执行预算</h3>
          <p>已用 4 / 12 轮 · 活跃 12 / 30 分钟</p>
          <small>本次无同因连续受阻</small>
        </section>
      </aside>
    </div>
  </div>

  <Dialog
    :open="panel !== null"
    @update:open="
      (v) => {
        if (!v) close()
      }
    "
  >
    <DialogContent class="work-dialog" :class="{ broad: panel === 'proof' }" @close-auto-focus="dismiss">
      <DialogHeader>
        <DialogTitle>{{
          panel === 'sign' && m.taken ? '手动收尾' : panel ? dialogs[panel] : ''
        }}</DialogTitle>
        <DialogDescription>{{
          panel === 'scenes'
            ? '本机模拟 · 每个演练单独保留操作和草稿，刷新页面后重置。'
            : panel === 'presets'
              ? '选择只填入输入区，点击发送才处理。'
              : panel === 'nav' || panel === 'overview'
                ? '研发协作频道 · 选择对应演练'
                : (code ? '#' + code + ' · ' : '') + title
        }}</DialogDescription>
      </DialogHeader>
      <div class="body">
        <template v-if="panel === 'scenes' || panel === 'overview' || panel === 'nav'">
          <Button
            v-for="([s, n, h], i) in scenarios"
            :key="s"
            class="option"
            variant="outline"
            :aria-current="s === scene ? 'true' : undefined"
            @click="show(s)"
          >
            <span class="number">0{{ i + 1 }}</span
            ><span
              >{{ n }}<small>{{ h }}</small></span
            ><Check v-if="s === scene" /><ArrowRight v-else />
          </Button>
        </template>
        <template v-else-if="panel === 'cards'">
          <Button
            v-for="(n, i) in names"
            :key="n"
            variant="outline"
            class="option"
            :aria-current="i === idx ? 'true' : undefined"
            @click="visit(i)"
          >
            <Layers /><span
              >{{ n
              }}<small
                >{{ ids[i] }} ·
                {{
                  i === idx
                    ? state
                    : !i && m.revoked
                      ? '许可已撤销'
                      : m.otherTaken
                        ? '已接管'
                        : m.holds[i]
                          ? m.ambiguous
                            ? '范围待核对'
                            : '前端已停写'
                          : '协作中'
                }}</small
              ></span
            ><ArrowRight />
          </Button>
        </template>
        <template v-else-if="panel === 'presets'">
          <Button
            v-for="s in samples[m.proof && !automatic ? 'proof' : scene]"
            :key="s"
            class="option"
            variant="outline"
            @click="selectText(s)"
            ><SquarePen /><span>{{ s }}</span
            ><ArrowRight
          /></Button>
        </template>
        <template v-else-if="panel === 'reset'">
          <p>清空“{{ mode[1] }}”的演练动作与草稿，回到初始状态。其他演练不受影响。</p>
        </template>
        <template v-else-if="panel === 'jobs'">
          <p>当前演练的独立交付</p>
          <div class="tile">
            <b>CRM-82 · 客户列表翻页跳回首页</b>
            <p>后端研发组 · CRM 服务 · 范围 2 · 待验收</p>
            <small>独立办理。未因频道内引用、接管或停止而变更状态。</small>
          </div>
        </template>
        <template v-else-if="panel === 'details'">
          <div class="tile">
            <b>{{ state }}</b>
            <p>{{ summary }}</p>
            <small>{{ guide }}</small>
          </div>
          <p v-if="pause">{{ scopeLabel }} · {{ hold ? '禁止后续写入' : '可按原范围继续' }}</p>
          <p v-if="goal">
            {{
              ['diagnosis', 'question'].includes(m.goalState)
                ? '仅查因 · 证据已保留'
                : '查因、修复、复验 · ' + state
            }}
          </p>
          <Button v-if="m.proof" variant="outline" @click="open('proof')"
            >查看证据与来源 {{ count }}/4</Button
          >
          <Button variant="outline" @click="open('history')">查看变更与回报</Button>
          <small>自动执行已用 4 / 12 轮 · 活跃 12 / 30 分钟</small>
        </template>
        <template v-else-if="panel === 'history'">
          <ol class="history">
            <li v-for="(e, i) in track" :key="i">
              <b>第 {{ track.length - i }} 条记录</b>
              <p>{{ e }}</p>
            </li>
          </ol>
          <small>仅演示本场景的决定与回报。按最近发生的记录在前排列。</small>
        </template>
        <template v-else-if="panel === 'extent'">
          <p>已临时停下两项前端修改。勾选要<b>保持停写</b>的事项，未勾选项将在复核通过后恢复。后端继续。</p>
          <label class="tile choose" v-for="(name, i) in names" :key="i"
            ><Checkbox v-model="scopeChoice[i]" :aria-label="name" />
            <span
              ><b>{{ name }}</b> · {{ scopeChoice[i] ? '保持停写' : '复核后恢复'
              }}<small>{{
                i ? 'E-087 · src/export.ts · 未启动' : 'P-204 · src/paging/ · 已改 3 个，剩余 7 个'
              }}</small></span
            >
          </label>
          <div class="working">前端助手 · 工程 A · main / A1 · 仅原列范围。关闭窗口，两项均保持停写。</div>
        </template>
        <template v-else-if="panel === 'stop'">
          <p>
            前端已收到停止请求。正在写第 {{ nextFile }} 个文件，尚未确认是否写入。新写入、恢复和签收均已拦住。
          </p>
          <div class="tile">
            <b>已完成 {{ m.done }} / 10</b>
            <p>{{ completedFiles }}</p>
            <small>待核对　第 {{ nextFile }} 个及后续 {{ left - 1 }} 个文件</small>
          </div>
          <p class="caution">执行端在安全位置停下，已发生的修改不会自动撤回。</p>
          <Button
            v-if="m.done === 3"
            variant="outline"
            @click="
              () => {
                m.done = 4
                m.uncertain = false
                finish('执行端在第 4 个文件写完后停止，已核实 query.ts 的修改。只剩 6 个文件。')
              }
            "
            >模拟第 4 个文件已写完</Button
          >
          <Button variant="outline" @click="finish('执行端尚未返回。仍在等待核对，不重试写入。')"
            >模拟暂时无回执</Button
          >
          <Button variant="outline" @click="finish('旧审批已拦截。刷新后仍显示停写，不能批准原申请。')"
            >模拟刷新并重批旧申请</Button
          >
        </template>
        <template v-else-if="panel === 'resume' || panel === 'change'">
          <p>
            {{
              panel === 'resume'
                ? '核对仍有效的许可及实际进度，只继续以下工作。'
                : '仅申请并批准当前所列范围，原许可不恢复。'
            }}
          </p>
          <div class="tile">
            <b>{{ scopeLabel }}</b>
            <p>
              前端助手 · {{ m.changed ? 'release / A2' : 'main / A1' }} · 修复{{
                idx ? '导出格式' : '翻页参数'
              }}
            </p>
            <p v-if="!idx">已改 {{ completedFiles }}，不重复修改。</p>
            <small>{{ work }} · 写后待人工签收</small>
          </div>
          <div v-if="panel === 'resume'" class="good">
            已核对执行人、检出、目录、动作和剩余范围，未增加权限。
          </div>
          <Button
            v-if="panel === 'resume' && scene === 'pause' && !m.changed"
            variant="outline"
            @click="
              () => {
                m.changed = true
                m.revoked = true
                log('检出从 A1 变为 A2，旧恢复失效。')
                open('change')
              }
            "
            >模拟确认前切换检出</Button
          >
          <template v-if="panel === 'change'">
            <div class="caution">
              {{
                m.changed
                  ? '检出已从 main / A1 变为 release / A2，已核对保留的 ' + m.done + ' 项修改。'
                  : '前端许可已撤销。'
              }}
              原授权无法沿用。
            </div>
            <label class="choose"
              ><Checkbox
                v-model="checked"
                aria-label="批准新的修改范围"
              />申请并批准以上范围，保留本轮专项审批</label
            >
          </template>
        </template>
        <template v-else-if="panel === 'revoke'">
          <p>{{ scopeLabel }} · 前端助手</p>
          <div class="caution">
            撤销后不能通过恢复操作重新取得许可。已改的 {{ m.done }} 个文件保留，修复与复验仍需完成。
          </div>
        </template>
        <template v-else-if="panel === 'start'">
          <div class="tile">
            <b>剩余 {{ left }} 个文件已完成</b>
            <p>原 {{ m.done }} 个文件未重复写入。后端契约已核对，前端已交 {{ front }} 与 B1 的联合结果。</p>
          </div>
          <p>下一步模拟签收前后端换版，复核全部相关证据。保留本卡追踪。</p>
        </template>
        <template v-else-if="panel === 'goal'">
          <p>原目标仅为查因。导出模板列映射有误，现有证据仍有效。请选择本次要办到哪一步。</p>
          <Button variant="outline" class="option" @click="decide(false)"
            ><MessagesSquare /><span>只问可行性，保留原目标<small>说明可行性，只签收定位结果。</small></span
            ><ArrowRight
          /></Button>
          <Button variant="outline" class="option" @click="decide(true)"
            ><ListChecks /><span>追加修复与复验<small>原卡增加两项缺口，旧签收失效，写入另核对。</small></span
            ><ArrowRight
          /></Button>
          <small>关闭后仍待决定，不自动报结。</small>
        </template>
        <template v-else-if="panel === 'approve'">
          <div class="tile">
            <b>查因已完成 · 导出模板列顺序错误</b>
            <p>方案为修正列映射，沿用原失败样本验证导出表头与列值。仅影响 CRM 的导出模板。</p>
          </div>
          <label class="tile choose"
            ><Checkbox v-model="checked" aria-label="允许前端修改导出映射" /><span
              >前端助手 · 工程 A · main / A1<small
                >仅修正 src/export.ts · 后端只读 · 写后人工签收</small
              ></span
            ></label
          >
        </template>
        <template v-else-if="panel === 'takeover' || panel === 'returnHost'">
          <p>
            {{
              panel === 'takeover'
                ? '暂停本事项新增、排队启动、再派、自动汇总和自动报结。已启动的工作可在有效权限内回报。'
                : '只接续当前仍有权且未完成的工作。临时停写、撤销许可与必要审批保持有效。'
            }}
          </p>
          <div class="tile">{{ summary }}<small>已用 4 轮 · 活跃 12 分钟 · 预算不重置</small></div>
          <p>不会改变独立交付状态。</p>
        </template>
        <template v-else-if="panel === 'proof'">
          <div class="row wrap">
            <b>有效证据 {{ count }}/4</b><span class="grow"></span
            ><small>当前 {{ front }} + {{ m.basis }} · 前端联合上报</small>
          </div>
          <div class="prooflist">
            <Button
              variant="ghost"
              v-for="(c, i) in checks"
              :key="i"
              :aria-pressed="selectedEvidence === i"
              @click="selectedEvidence = i"
            >
              <span>E{{ i + 1 }}</span
              ><span
                >{{ c[0] }}<small>需要 {{ basisFor(i) }}　采用 {{ used(i) }}</small></span
              >
              <span :class="i === 3 || (m.verified[i] && !m.offline) ? 'ok' : 'wait'">{{
                proofStatus(i)
              }}</span>
            </Button>
          </div>
          <div class="tile" aria-live="polite">
            <b>E{{ selectedEvidence + 1 }} · {{ checks[selectedEvidence][1].replace('A1', front) }}</b>
            <p>
              {{
                selectedEvidence === 3
                  ? '独立样本，不请求后端。'
                  : selectedEvidence === 1
                    ? '需要实际请求与响应、后端 filter.js 和对应版本。'
                    : '通过分页契约间接依赖后端，契约版本须与当前服务一致。'
              }}
            </p>
            <small>联调环境 · 客户列表 · 华东筛选 · 每页 20 条</small>
            <p v-if="selectedEvidence === 1 && m.failure" class="caution">{{ issue }}</p>
            <p>
              {{
                m.verified[selectedEvidence] && (!m.offline || selectedEvidence === 3)
                  ? '实测'
                  : '历史实测，仅供回看'
              }}
              · {{ checks[selectedEvidence][2] }}
            </p>
          </div>
          <div class="row wrap" v-if="!m.closed && !m.pendingMigration">
            <Button
              v-if="!m.offline"
              variant="outline"
              @click="
                () => {
                  m.offline = true
                  finish('后端检出失联，三项待核对。')
                }
              "
              >模拟后端失联</Button
            >
            <template v-else>
              <Button
                @click="
                  () => {
                    m.offline = false
                    finish('来源恢复，重核内容一致。保留有效证据，原已失效项仍需复验。')
                    autoClose()
                  }
                "
                >恢复原版本与内容</Button
              >
              <Button
                variant="outline"
                @click="
                  () => {
                    m.offline = false
                    changeVersion()
                  }
                "
                >恢复时发现换版</Button
              >
            </template>
            <Button
              v-if="!m.offline && !m.migrationDone"
              variant="outline"
              @click="
                () => {
                  m.pendingMigration = true
                  log('已提出来源迁移，待你核对。')
                  open('migration')
                }
              "
              >提出来源迁移</Button
            >
          </div>
        </template>
        <template v-else-if="panel === 'receipt'">
          <div class="tile">
            <b>测试助手 · 本次联调复验</b>
            <p>接收人　协作助手 · 原主持</p>
            <small>已接收，尚未处理。原复验已退出，当前不需要再次执行。</small>
          </div>
          <Button variant="outline" @click="finish('同一回执已接收，未重复派发，仍需原主持处理。')"
            >模拟收到重复回执</Button
          >
          <Button variant="outline" @click="finish('上一次尝试的旧回报已归回原记录，未替代本次回执。')"
            >模拟收到旧尝试回报</Button
          >
          <Button
            :disabled="m.taken"
            @click="
              () => {
                m.receiptPending = false
                finish('原主持已核对并采纳本次回执，未重跑原工作。')
                autoClose()
              }
            "
            >模拟主持处理回执</Button
          >
          <small v-if="m.taken">接管中，主持暂不能自动处理。</small>
        </template>
        <template v-else-if="panel === 'supplement'">
          <p>
            模拟前端助手补交。{{
              m.failure ? 'E1、E3 已核清，仅补验 E2。' : 'E1、E3 按新契约复验，以下选择仅改变 E2 来源。'
            }}E4 继续沿用。
          </p>
          <Button
            v-for="opt in m.migrationDone
              ? [
                  ['missing', '仅提交前端 ' + front],
                  ['file', '提交同仓无关文件'],
                ]
              : [
                  ['missing', '仅提交前端 ' + front],
                  ['wrong', '用测试工程 C 替代 B'],
                  ['file', '提交同仓无关文件'],
                ]"
            :key="opt[0]"
            class="option"
            variant="outline"
            @click="submitProof(opt[0] as Defect)"
            ><FlaskConical /><span>{{ opt[1] }}</span
            ><ArrowRight
          /></Button>
          <Button
            v-if="!m.receiptPending"
            variant="outline"
            class="option"
            @click="
              () => {
                m.receiptPending = true
                submitProof('valid')
              }
            "
            ><Clock3 /><span>实测齐全，回执尚未处理<small>检查证据已齐但不能收尾的情形。</small></span
            ><ArrowRight
          /></Button>
          <Button class="option" variant="outline" @click="submitProof('valid')"
            ><FileCheck /><span
              >补齐 {{ front }} 与 {{ m.basis }} 的实测<small
                >采用分页契约、筛选逻辑及实际请求与响应。</small
              ></span
            ><ArrowRight
          /></Button>
        </template>
        <template v-else-if="panel === 'migration'">
          <p>原工程 B 的分页服务拟迁入 C。仅测试样本不足以替换原后端。</p>
          <div class="tile">
            <b>迁移依据 · CRM 分页服务交接单 M-12</b>
            <p>
              已核对服务交接计划、C1 联调记录与接口映射。新来源为 C1 的分页实现和契约，工程 C
              中的测试样本仍不可替代。
            </p>
            <small>变更 E1、E2、E3 · E4 继续有效 · 不扩大修改许可</small>
          </div>
          <label class="choose"
            ><Checkbox
              v-model="checked"
              aria-label="核对迁移依据"
            />已核对交接依据及受影响的三项验收条件</label
          >
          <Button
            variant="outline"
            @click="
              () => {
                m.pendingMigration = false
                finish('已保留原验收来源，未改为 C。')
                autoClose()
              }
            "
            >保留原来源</Button
          >
        </template>
        <template v-else-if="panel === 'returnCheck'">
          <div class="tile">
            <b>E2 · 第二页返回行逐条符合筛选条件</b>
            <p>仅退回本项。保留 E1、E3、E4 和原始证据。</p>
          </div>
          <label for="reason">复验原因</label>
          <Textarea id="reason" v-model="m.returnReason" placeholder="请说明需要重新核对的内容" />
        </template>
        <template v-else-if="panel === 'sign'">
          <template v-if="m.proof">
            <div class="good">
              当前 {{ front }} + {{ m.basis }} · 4/4 已核对 · 回执已处理 · 无在途或未决审批
            </div>
            <p>
              {{
                automatic ? '本次仅核查，未写入。' : '前端 A 修改了分页参数传递逻辑。'
              }}按华东筛选翻至第二页，对照请求和实际响应，清空后回到第一页。固定空样本独立保留。
            </p>
            <p>仅覆盖联调环境。未验证生产数据，不涉及正式交付签收、合并或发布。</p>
            <Button variant="outline" @click="changeVersion">模拟确认前后端再次换版</Button>
          </template>
          <p v-else>
            {{
              m.goalState === 'verified'
                ? '导出模板 src/export.ts 已修正。以原样本核对列名和列值，结果一致。未覆盖其他模板。'
                : '仅签收原因定位。未修复导出失败，也未产生文件修改。'
            }}
          </p>
        </template>
        <template v-else-if="panel === 'pick'">
          <p>“导出格式错误”和“导出失败”是否是同一缺陷？原许可仅覆盖写诊断日志。</p>
          <Button variant="outline" class="option" @click="pick('same')"
            ><Layers /><span>同一缺陷，继续办理<small>回到 E-087，仍需确认修复范围。</small></span
            ><ArrowRight
          /></Button>
          <Button variant="outline" class="option" @click="pick('new')"
            ><SquarePen /><span>另建事项<small>独立授权和验收，原卡不变。</small></span
            ><ArrowRight
          /></Button>
          <small>保留原文、样本.csv 和已选前端。选择不会直接发送。</small>
        </template>
        <p v-if="error" role="alert" class="caution">{{ error }}</p>
      </div>
      <div class="dialog-foot row wrap">
        <Button variant="outline" @click="close">{{
          ['proof', 'history', 'details', 'jobs', 'cards', 'overview', 'nav', 'scenes'].includes(panel || '')
            ? '关闭'
            : '取消'
        }}</Button>
        <Button v-if="panel === 'reset'" @click="show(scene, true)">确认重置</Button>
        <Button v-if="panel === 'extent'" @click="action('extent')">{{
          !scopeChoice.some(Boolean)
            ? '恢复两项所列修改'
            : scopeChoice.every(Boolean)
              ? '两项保持停写'
              : scopeChoice[0]
                ? '只停分页，恢复导出'
                : '只停导出，恢复分页'
        }}</Button>
        <Button v-if="panel === 'stop'" @click="action('stop')">模拟收到安全停止回执</Button>
        <Button v-if="panel === 'resume'" @click="action('resume')">恢复并继续所列修改</Button>
        <Button v-if="panel === 'revoke'" @click="action('revoke')">确认撤销许可</Button>
        <Button v-if="panel === 'change'" @click="action('change')">批准新范围并继续</Button>
        <Button
          v-if="panel === 'start'"
          @click="
            () => {
              m.proof = true
              m.request = '请前后端完成修改，让测试复验后交给我签收。'
              finish(front + ' 和 B1 联合结果已到。签收前 B1 变为 B2，E4 保留。')
            }
          "
          >模拟后端换版</Button
        >
        <Button v-if="panel === 'approve'" @click="action('approve')">确认方案并批准所列修改</Button>
        <Button v-if="panel === 'takeover'" @click="action('takeover')">确认接管</Button>
        <Button v-if="panel === 'returnHost'" @click="action('returnHost')">确认恢复主持</Button>
        <Button v-if="panel === 'migration'" @click="action('migration')">确认替换并重新核对</Button>
        <Button
          v-if="panel === 'proof' && !m.closed && !m.taken && !m.offline && !m.pendingMigration && count < 4"
          @click="open('supplement')"
          >补交联合证据</Button
        >
        <Button v-if="panel === 'returnCheck'" @click="action('returnCheck')">确认退回 E2</Button>
        <Button v-if="panel === 'sign'" @click="action('sign')">{{
          automatic ? '确认手动收尾' : '确认签收'
        }}</Button>
      </div>
    </DialogContent>
  </Dialog>
</template>
