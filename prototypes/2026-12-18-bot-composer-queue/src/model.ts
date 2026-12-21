import { computed, nextTick, reactive, ref, watch } from 'vue'

export const scenes = [
  ['channel', '频道运行中'],
  ['queued', '两条待发送'],
  ['direct', '单聊追加'],
  ['handoff', '生成任务待核权'],
  ['waiting', '等待审批'],
  ['unsupported', '不支持追加'],
  ['unknown', '追加待核对'],
  ['failed', '已停止，消息保留'],
  ['legacy', '旧版只读补充'],
  ['reject', '接收失败'],
  ['partial', '中止后新任务失败'],
  ['idle', '空闲'],
] as const
export const people = [
  { name: 'Java 后端', host: 'OpenCode', title: '订单列表性能排查', hint: '核对慢查询与索引' },
  { name: '前端开发', host: 'Pi', title: '订单筛选交互', hint: '检查筛选项与页码联动' },
  {
    name: '测试验收',
    host: 'MiniMax Code',
    title: '订单列表回归',
    hint: '补充翻页和空状态用例',
  },
  {
    name: '需求分析',
    host: 'DeepSeek Harness',
    title: '订单查询范围',
    hint: '整理订单状态的筛选规则',
  },
]
export const mod = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl'
export type Mode = 'queue' | 'steer' | 'interrupt'
export interface Payload {
  text: string
  target: number
  pic: string
  quote: string
  skill: string
  newMatter?: boolean
  delivery?: string
}
export interface Entry extends Payload {
  id: number
  auto: boolean
  kept: boolean
  legacy: boolean
}
export interface Event {
  kind: 'out' | 'info' | 'bad'
  label: string
  text: string
  pic?: string
}
export const blank = (): Payload => ({ text: '', target: -1, pic: '', quote: '', skill: '' })
const item = (id: number, text: string, target = 0): Entry => ({
  ...blank(),
  target,
  text,
  id,
  auto: false,
  kept: false,
  legacy: false,
})
function conversation(id: number) {
  const who = Math.max(0, id)
  return {
    channel: id < 0,
    who,
    original: who,
    approvalFile: 'docs/query-review.md',
    title: people[who].title,
    host: people[who].host,
    state: 'running' as 'running' | 'waiting' | 'idle',
    autoRound: false,
    started: false,
    draft: blank(),
    mode: null as Mode | null,
    once: false,
    locked: false,
    entries: [] as Entry[],
    log: [] as Event[],
    error: '',
    pending: null as Entry | null,
    issue: '' as '' | 'partial' | 'reject',
    expanded: false,
    seq: 10,
  }
}
function initial(scene: string) {
  const rooms = [-1, 0, 1, 2, 3].map(conversation)
  const active = ['direct', 'legacy'].includes(scene) ? 1 : scene === 'unsupported' ? 4 : 0
  const room = rooms[active]
  const a = item(1, '核对订单号搜索框是否重复发起请求。', 1)
  const b = item(2, '补一组 10 万条订单下的分页回归用例。', 2)
  if (scene === 'queued') room.entries = [a, b]
  if (scene === 'handoff') {
    room.entries = [item(5, '请在订单列表生成分页控件，保留现有查询条件。', 1)]
    room.expanded = true
    room.draft.text = '另外核对导出功能。'
  }
  if (scene === 'waiting') room.state = 'waiting'
  if (scene === 'unknown') room.pending = item(3, '仅查看最近七天的查询记录。')
  if (scene === 'failed') {
    room.state = 'idle'
    room.entries = [{ ...a, kept: true }]
    room.expanded = true
    room.log.push({ kind: 'bad', label: '任务已停止', text: '待发送消息已保留，不会自动执行。' })
  }
  if (scene === 'legacy') {
    room.entries = [{ ...item(4, '补充说明查询计划中的回表次数。'), legacy: true }]
    room.draft.text = '这条新草稿不会随旧补充一起发出。'
  }
  if (scene === 'reject' || scene === 'partial') room.issue = scene
  if (scene === 'idle') room.state = 'idle'
  if (scene === 'direct' || scene === 'unsupported') room.draft.text = '请只核对查询计划，先给我结论。'
  if (scene === 'partial') {
    room.mode = 'interrupt'
    room.draft.text = '先分析分页排序是否稳定。'
  }
  return { rooms, active }
}
const prefix = 'yss.prototype.input.20261218.'
export const storageError = ref(false)
function read<T>(id: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(prefix + id)
    return raw ? JSON.parse(raw) : fallback
  } catch {
    return fallback
  }
}
function save(id: string, val: unknown) {
  try {
    localStorage.setItem(prefix + id, JSON.stringify(val))
    storageError.value = false
  } catch {
    storageError.value = true
  }
}
export const hash = () => location.hash.slice(1) || 'channel'
export const route = ref(hash())
export const valid = computed(() => route.value === 'settings' || scenes.some(([id]) => id === route.value))
export const prefs = reactive(read('prefs', { dark: true, append: true, modifier: false }))
watch(
  prefs,
  () => {
    save('prefs', prefs)
  },
  { immediate: true },
)
export const lab = ref(read('scene-' + route.value, initial(route.value)))
watch(
  lab,
  () => {
    if (valid.value) save('scene-' + route.value, lab.value)
  },
  { deep: true },
)
export const room = computed(() => lab.value.rooms[lab.value.active])
export const busy = computed(() => room.value.state !== 'idle')
export const who = computed(() => people[room.value.who])
export const setting = ref(route.value === 'settings')
export const blocked = computed(() => room.value.state === 'waiting' || !!room.value.pending)
export const canSteer = computed(() => busy.value && !blocked.value && room.value.host !== 'DeepSeek Harness')
export const sendKey = computed(() => (prefs.modifier ? mod + ' + Enter' : 'Enter'))
export const field = () => document.querySelector<HTMLTextAreaElement>('#bot-draft')
export const focusDraft = () => nextTick(() => field()?.focus({ preventScroll: true }))
export const confirm = ref<'interrupt' | 'run' | 'reset' | ''>('')
export const selected = ref<Entry>()
export const changeId = ref(0)
export const details = ref(false)
export function switchRoom(i: number) {
  lab.value.active = i
  changeId.value++
}
export function openScene(name: string, reset = false) {
  selected.value = undefined
  confirm.value = ''
  setting.value = name === 'settings'
  details.value = false
  route.value = name
  if (reset) Object.assign(prefs, { dark: true, append: true, modifier: false })
  lab.value = reset ? initial(name) : read('scene-' + name, initial(name))
  changeId.value++
}
window.addEventListener('hashchange', () => openScene(hash()))
export function chooseScene(name: string) {
  if (hash() !== name) location.hash = name
  else openScene(name)
}
export function recipient(data: Payload) {
  if (!room.value.channel) return room.value.who
  const named = people.findIndex((p) => data.text.includes('@' + p.name))
  return named >= 0 ? named : data.target
}
export function toName(data: Payload) {
  const id = recipient(data)
  return id < 0 ? '频道分配' : people[id].name
}
export function rich(data: Payload) {
  return !!(data.pic || data.quote || data.skill || data.newMatter || data.delivery)
}
// Illustrates the sample task only. This is not a production intent classifier.
export function writing(data: Payload) {
  return (
    /生成分页控件|初始化前端工程|修改订单列表|生成页面/.test(data.text) && !('legacy' in data && data.legacy)
  )
}
export function eligible(data: Payload) {
  const r = room.value,
    id = recipient(data)
  return !writing(data) && !rich(data) && (!r.channel || id < 0 || r.who === id)
}
export const control = computed(() =>
  /^(请)?(停止修改文件|停止写入|停写)[。！! ]*$/.test(room.value.draft.text.trim()),
)
export const mode = computed<Mode>(() => {
  const r = room.value
  if (!busy.value || r.pending) return 'queue'
  if (r.mode === 'interrupt') return 'interrupt'
  if (!canSteer.value || !eligible(r.draft)) return 'queue'
  if (r.mode) return r.mode
  return prefs.append ? 'steer' : 'queue'
})
export const allowAuto = computed(
  () =>
    busy.value &&
    canSteer.value &&
    !room.value.autoRound &&
    !room.value.locked &&
    !room.value.entries.length &&
    !room.value.channel &&
    !blocked.value &&
    !rich(room.value.draft) &&
    !writing(room.value.draft) &&
    mode.value === 'queue' &&
    !control.value,
)
export const ready = computed(
  () => !!(room.value.draft.text.trim() || room.value.draft.pic || room.value.draft.skill),
)
export const action = computed(() =>
  control.value
    ? '立即停写'
    : !busy.value
      ? '发送'
      : mode.value === 'steer'
        ? '追加给 ' + who.value.name
        : mode.value === 'interrupt'
          ? '中止并发送'
          : '排队待确认',
)
export function describe(data: Payload) {
  return [
    data.quote ? '引用「' + data.quote + '」' : '',
    data.newMatter ? '新事项' : '',
    data.delivery ? '交付要求 · ' + data.delivery : '',
    data.skill,
    data.text.trim(),
    data.pic ? '[图片]' : '',
  ]
    .filter(Boolean)
    .join('  ')
}
export function notify(label: string, text: string, kind: Event['kind'] = 'info', pic = '') {
  room.value.log.push({ kind, label, text, pic })
}
function clear() {
  const r = room.value
  r.draft = blank()
  r.once = false
  r.mode = null
  r.error = ''
}
function validTarget(data: Payload) {
  const names = people.filter((p) => data.text.includes('@' + p.name))
  if (names.length > 1 || (names.length && data.target >= 0 && names[0] !== people[data.target])) {
    room.value.error = '此演示仅支持一位接收人，请核对点名。原文已保留。'
    return false
  }
  return true
}
function start(data: Payload, reason: string, auto = false) {
  const r = room.value
  const dest = recipient(data)
  if (dest >= 0) {
    r.who = dest
    r.host = who.value.host
  } else {
    r.who = 0
    r.host = people[0].host
  }
  r.state = writing(data) ? 'waiting' : 'running'
  if (writing(data)) r.approvalFile = 'src/views/OrderList.vue'
  r.started = true
  r.locked = false
  r.autoRound = auto
  notify(reason + ' · ' + who.value.name, describe(data), 'out', data.pic)
  r.expanded = false
}
export function append(data: Payload, entry?: Entry) {
  const r = room.value
  if (!canSteer.value || !eligible(data) || !validTarget(data)) return
  if (entry && !r.entries.includes(entry)) return
  if (!data.text.trim() || data.text.trim().length > 2000) {
    r.error = '本轮追加限 1 至 2000 字，请修改后再试。'
    return
  }
  notify('本轮已接收 · ' + who.value.name, data.text.trim(), 'out')
  if (entry) remove(entry)
  else clear()
  focusDraft()
}
export function submit() {
  const r = room.value,
    d = r.draft
  if (!ready.value || !validTarget(d) || confirm.value) return
  if (control.value) {
    r.locked = true
    notify('写入已暂停', '本次控制已单独处理，其他待发送消息保持原状。')
    d.text = ''
    r.mode = null
    r.once = false
    r.error = ''
    return
  }
  if (r.issue === 'reject') {
    r.error = '工作台未接收，草稿已保留。请重试。'
    r.issue = ''
    return
  }
  if (busy.value && eligible(d) && d.text.trim().length > 2000) {
    r.error = '补充最多 2000 字，请缩短后发送。'
    return
  }
  if (r.pending && (!busy.value || !r.channel || d.text.trim() === r.pending.text)) {
    r.error = '请先核对原请求，避免重复发送。'
    return
  }
  if (!busy.value) {
    start(d, '已受理')
    clear()
  } else if (mode.value === 'interrupt') {
    request('interrupt')
    return
  } else if (mode.value === 'steer') {
    append(d)
    return
  } else {
    r.entries.push({ ...d, ...(eligible(d) && { target: r.who }), id: r.seq++, auto: r.once && allowAuto.value, kept: false, legacy: false })
    clear()
  }
  focusDraft()
}
export function finish(outcome: 'ok' | 'stop' | 'fail') {
  const r = room.value
  if (!busy.value || (r.pending && outcome !== 'stop') || (outcome === 'ok' && blocked.value)) return
  r.state = 'idle'
  r.mode = null
  r.once = false
  r.error = ''
  notify(
    outcome === 'ok' ? '本轮已完成' : outcome === 'fail' ? '本轮失败' : '本轮已停止',
    outcome === 'ok'
      ? '已完成本轮检查。'
      : r.entries.length
        ? '未发送的消息已保留。'
        : '已完成的操作仍然有效。',
    outcome === 'ok' ? 'info' : 'bad',
  )
  if (!r.entries.length) return
  const first = r.entries[0]
  r.expanded = true
  const auto = outcome === 'ok' && !r.channel && first.auto && !first.kept && !r.locked
  for (const x of r.entries) {
    x.auto = false
    if (outcome !== 'ok') x.kept = true
  }
  if (auto) {
    r.entries.shift()
    start(first, '自动接续 · 只读', true)
  }
}
export function remove(x: Entry) {
  const r = room.value
  r.entries = r.entries.filter((e) => e.id !== x.id)
  if (!r.entries.length) r.expanded = false
}
export function request(type: 'run' | 'interrupt', entry?: Entry) {
  selected.value = entry
  confirm.value = type
}
export function accept() {
  const r = room.value,
    x = selected.value,
    data = x ?? r.draft,
    type = confirm.value
  confirm.value = ''
  if (type === 'reset') {
    openScene(route.value, true)
    return
  }
  if (!validTarget(data) || r.pending || (x && !r.entries.includes(x))) return
  if (type === 'interrupt' && busy.value) {
    finish('stop')
    if (r.issue === 'partial') {
      r.issue = ''
      r.error = '原轮已停止，新任务未受理。请核对原文后重新发送。'
      focusDraft()
      return
    }
  } else if (type !== 'run' || !x || busy.value) return
  const resolved = type === 'interrupt' && recipient(data) < 0 ? { ...data, target: r.who } : data
  start(resolved, x?.legacy ? '已确认 · 只读' : type === 'interrupt' ? '改向已受理' : '已确认并继续')
  if (x) remove(x)
  else clear()
  focusDraft()
}
