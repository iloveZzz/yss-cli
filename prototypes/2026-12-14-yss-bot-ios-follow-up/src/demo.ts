import { computed, reactive } from 'vue'
import brand from '@mobile/art/felt/blue.webp'
import dev from '@mobile/art/felt/lagoon.webp'
import audit from '@mobile/art/felt/orange.webp'
import qa from '@mobile/art/felt/grape.webp'
import self from '@mobile/art/felt/lilac.webp'
import review from '@mobile/art/felt/review-files.webp'
export { brand, dev, audit, qa, self, review }
export const scenes = [
  ['inbox', '离桌答复', '从手机打开「导出哪些记录？」并答复，再到 Mac 查看执行结果。'],
  ['notice', '打开提醒', '从锁屏进入原问题。也可以先在 Mac 答复，再从旧提醒查看原回执。'],
  ['result', '成果续办', '在手机选择证据、标记回电脑核对，然后在 Mac 打开个人续办。'],
  ['push', '通知诊断', '在 Mac 选择网关，在手机订阅，定向测试后点开手机提醒。'],
  ['upload', '弱网传图', '开始发送后切换网络。上传途中可以先处理另一项待答。'],
] as const
export const evidence = [
  ['测试失败', '十万行导出超时', '耗时 34 秒，超出 30 秒的目标。', 'export-volume.spec.ts · 117 行'],
  ['变更文件', '筛选条件随请求传递', '新增已选记录校验，空选时保留现有提示。', 'ExportPanel.vue · 86 行'],
  ['原型摘要', '导出范围确认', '提交前展示已勾选的记录数量。', '导出弹窗 · 静态摘要'],
  ['成果段落', '验证结论', '小批量验证通过。十万行导出仍需优化。', '测试结论 · 第 2 段'],
]
export type Page =
  | 'inbox'
  | 'answer'
  | 'receipt'
  | 'lock'
  | 'results'
  | 'mark'
  | 'saved'
  | 'diagnostics'
  | 'upload'
  | 'tasks'
  | 'chats'
  | 'other'
  | 'held'
  | 'format'
  | 'verify'
  | 'draft'
  | 'missing'
export type Alert = 'waiting' | 'done' | 'failure' | 'suspend' | 'test'
export type Desk = 'work' | 'review' | 'settings' | 'sync' | 'other'
export const choices = ['仅导出勾选项', '全部筛选结果']
export const gateway = ['关闭', '官方试点', '自托管']
function initial() {
  return {
    scene: 0,
    page: 'inbox' as Page,
    desk: 'work' as Desk,
    device: 0,
    online: true,
    choice: 0,
    answer: '',
    by: '',
    uncertain: false,
    lose: false,
    second: false,
    editingVersion: 3,
    ended: false,
    failed: false,
    alert: 'waiting' as Alert,
    version: 3,
    read: false,
    followed: true,
    selected: 0,
    note: '',
    draft: '',
    mark: null as null | {
      version: number
      index: number
      note: string
      synced: boolean
      opened: boolean
      checked: boolean
    },
    provider: 1,
    permit: true,
    subscribed: true,
    registered: true,
    unreachable: false,
    test: 0,
    revoked: false,
    uploading: false,
    segments: 0,
    wasUploading: false,
    uploaded: false,
    uploadPending: false,
    checked: false,
    kept: false,
    hint: '',
    otherSeen: false,
    filter: false,
  }
}
export const s = reactive(initial())
export const mine = computed(() => !s.revoked && !s.device)
export const connected = computed(() => s.online && mine.value)
export const allowTest = computed(
  () => !s.revoked && s.provider > 0 && s.permit && s.subscribed && s.registered && !s.unreachable,
)
export const hasNote = computed(() => !!s.mark?.synced && !s.revoked)
export const stale = computed(() => s.mark && s.mark.version !== s.version)
export const fresh = computed(() => s.followed && s.ended && !s.read && mine.value)
export const pending = computed(() => (!s.answer && !s.uncertain) || s.second)
export const disabled = computed(() =>
  s.revoked
    ? '设备已撤销'
    : !s.provider
      ? '未配置网关'
      : s.unreachable
        ? '网关不可达'
        : !s.permit
          ? '系统未允许'
          : !s.registered
            ? '设备未注册'
            : !s.subscribed
              ? '此手机未订阅'
              : '',
)
export const tests = [
  '尚未测试',
  '网关已受理，等待 Apple 响应',
  'Apple 已受理，待手机打开',
  '此手机已打开 · 09:43',
]
export const pushText = computed(() => disabled.value || tests[s.test])
export const phase = computed(() =>
  !s.answer ? '等待答复' : s.ended ? (s.failed ? '任务中断' : '本轮已完成') : '正在验证',
)
let timer: number | undefined
let toastTimer: number | undefined
export function say(text: string) {
  clearTimeout(toastTimer)
  s.hint = text
  toastTimer = window.setTimeout(() => (s.hint = ''), 3500)
}
export function open(page: Page) {
  s.hint = ''
  if (page === 'mark') s.editingVersion = s.version
  s.page = s.revoked && page !== 'diagnostics' ? 'missing' : page
  if (s.page === 'other' && connected.value) s.otherSeen = true
  if (s.page === 'results' && connected.value) s.read = true
}
export function reset(index: number) {
  clearInterval(timer)
  clearTimeout(toastTimer)
  const i = index >= 0 && index < scenes.length ? index : 0
  Object.assign(s, initial(), { scene: i })
  if (i === 1) open('lock')
  if (i === 2) {
    s.answer = choices[0]
    s.by = 'iPhone'
    s.ended = true
    s.desk = 'work'
    open('results')
  }
  if (i === 3) {
    s.provider = 0
    s.subscribed = false
    s.desk = 'settings'
    open('diagnostics')
  }
  if (i === 4) {
    s.desk = 'sync'
    open('upload')
  }
  history.replaceState(null, '', '#' + scenes[i][0])
}
export function reply(desktop = false) {
  if (s.answer || (!desktop && !connected.value)) return
  s.answer = choices[desktop ? 1 : s.choice]
  s.by = desktop ? 'Mac' : 'iPhone'
  s.second = desktop
  if (!desktop) {
    s.uncertain = s.lose
    if (s.uncertain) s.online = false
    open(s.uncertain ? 'verify' : 'receipt')
  }
}
export function finish(failed = false) {
  s.ended = true
  s.failed = failed
  s.second = false
  s.read = false
}
export function test() {
  if (!allowTest.value) return
  s.test = 1
}
export function sendAlert(kind: Alert) {
  if (kind === 'test' && s.test !== 2) return
  s.alert = kind
  open('lock')
}
export function unlock() {
  if (!connected.value || (s.alert === 'test' && !allowTest.value)) {
    open('missing')
    return
  }
  if (s.alert === 'test') {
    if (s.test === 2) s.test = 3
    else if (s.test !== 3) {
      open('missing')
      return
    }
    open('diagnostics')
  } else if (s.alert === 'waiting') open(s.answer ? 'receipt' : 'answer')
  else if (s.alert === 'suspend') open('held')
  else open(s.ended ? 'results' : 'missing')
}
export function selectProvider(i: number) {
  if (i === s.provider) return
  s.test = 0
  s.subscribed = false
  s.provider = i
}
export function save() {
  if (!mine.value || s.editingVersion !== s.version) return
  s.mark = {
    version: s.version,
    index: s.selected,
    note: s.note.trim(),
    synced: s.online,
    opened: false,
    checked: false,
  }
  open('saved')
}
export function viewNote() {
  if (!hasNote.value || !s.mark) return
  s.desk = 'review'
  if (!stale.value) s.mark.opened = true
}
export function quote() {
  s.draft += [
    s.draft ? '\n' : '',
    '引用 v' + s.version + ' · ',
    evidence[s.selected][1],
    '\n',
    evidence[s.selected][2],
  ].join('')
  open('draft')
}
export function revoke() {
  s.revoked = true
  s.subscribed = false
  s.test = 0
  s.mark = null
  s.draft = ''
  s.followed = false
  s.note = ''
  clearInterval(timer)
  s.uploading = false
  s.segments = 0
  s.wasUploading = false
  s.uploadPending = false
  open('missing')
}
export function start() {
  if (!connected.value || s.uploading || s.uploadPending || s.uploaded) return
  s.uploading = true
  s.wasUploading = true
  s.kept = false
  timer = window.setInterval(() => {
    if (!connected.value) return
    if (s.segments < 8) {
      s.segments++
      return
    }
    clearInterval(timer)
    s.uploading = false
    s.uploadPending = true
  }, 1100)
}
export function stop() {
  clearInterval(timer)
  s.uploading = false
  s.wasUploading = false
  s.segments = 0
  s.kept = true
}
export function toggleNetwork() {
  s.online = !s.online
  if (s.online && s.uploading) say('已核对原主机，从第 ' + Math.min(8, s.segments + 1) + ' 段继续')
}
export function dispose() {
  clearInterval(timer)
  clearTimeout(toastTimer)
}
