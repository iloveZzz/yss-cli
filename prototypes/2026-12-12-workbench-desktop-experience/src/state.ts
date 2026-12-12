import { computed, reactive, ref } from 'vue'
import peak from '@/assets/project-icons/peak.png'
import bean from '@/assets/project-icons/bean.png'
import arch from '@/assets/project-icons/arch.png'
import moon from '@/assets/project-icons/moon.png'
import cloud from '@/assets/project-icons/cloud.png'
import diamond from '@/assets/project-icons/diamond.png'
import folder from '@/assets/project-icons/folder.png'

export const savedModel = ref('跟随工作台')
export const projects = reactive(
  [
    ['客户协作平台', 'collaboration', peak],
    ['交易中心', 'trade-center', bean],
    ['移动工作台', 'mobile', arch],
    ['数据中台', 'insights', moon],
    ['设计系统', 'design-system', cloud],
    ['服务网关', 'gateway', diamond],
    ['运营后台', 'operations', folder],
  ].map(([name, slug, icon], id) => ({
    id,
    name,
    slug,
    icon,
    root: '/Users/demo/Projects/' + slug,
    branch: 'main',
    archived: id === 6,
    active: true,
    missing: id === 5,
  })),
)
export const projectRecords = computed(() =>
  projects.map((p) => ({
    id: String(p.id),
    name: p.name,
    rootPath: p.root,
    active: p.active,
    createdAt: '',
    updatedAt: '',
  })),
)
export const reminders = ['待你决定', '待补充', '需要复查', '待回写', '可确认']
export const groups = ['进展提醒', '需要解除阻塞', '进行中', '来源异常']
function spec(
  id: number,
  project: number,
  title: string,
  goal: string,
  question: string,
  category: number,
  progress: number,
  group: number,
  time: string,
  team = false,
) {
  return {
    id,
    project,
    title,
    goal,
    question,
    category,
    progress,
    group,
    time,
    team,
    answer: '',
    draft: '',
    confirmed: false,
  }
}
export const specs = reactive([
  spec(
    0,
    0,
    '联系人批量分配',
    '在联系人列表中批量分配负责人，逐条反馈处理结果。',
    '部分联系人无法分配时，是否继续处理其余记录？',
    0,
    75,
    0,
    '14:08',
  ),
  spec(
    1,
    1,
    '订单退款与对账',
    '按支付流水核对退款，减少跨日重复入账。',
    '跨日退款按申请日还是到账日对账？',
    0,
    50,
    1,
    '13:49',
  ),
  spec(
    2,
    2,
    '消息中心与未读提醒',
    '统一多端未读状态，点击通知可返回原会话。',
    '手机已读后，桌面端是否同步清除角标？',
    0,
    60,
    0,
    '13:16',
  ),
  spec(
    3,
    3,
    '客户分析报表导出',
    '按可见范围导出筛选后的客户数据。',
    '需要补充导出文件的列名和排列顺序。',
    1,
    40,
    0,
    '12:52',
    true,
  ),
  spec(
    4,
    0,
    '客户跟进记录',
    '在客户详情中按时间查看沟通记录。',
    '时间线默认展示最近一个月的记录。',
    4,
    90,
    0,
    '11:32',
  ),
  spec(
    5,
    4,
    '表单反馈与校验',
    '统一必填提示和键盘焦点行为。',
    '错误信息与输入项逐一关联。',
    3,
    80,
    2,
    '10:41',
  ),
  spec(
    6,
    1,
    '订单列表组合筛选',
    '按渠道、状态和日期筛选订单。',
    '保存筛选时是否保留相对日期？',
    1,
    35,
    2,
    '10:07',
  ),
  spec(
    7,
    0,
    '团队可见范围',
    '明确不同角色对客户资料的可见范围。',
    '请核对跨团队协作时的可见范围。',
    2,
    50,
    1,
    '昨天',
  ),
  spec(
    8,
    5,
    '接口访问日志',
    '按请求标识定位网关访问记录。',
    '工程目录暂不可用，请核对来源。',
    -1,
    0,
    3,
    '昨天',
  ),
  spec(
    9,
    2,
    '离线草稿恢复',
    '重新打开编辑页时恢复未提交内容。',
    '离线保存仅保留最后一份草稿。',
    -1,
    100,
    2,
    '周四',
  ),
])
export const jobs = reactive([
  { id: 0, spec: 0, name: '核对批量分配验收条件', status: '待接收', host: 'Pi', time: '14:08' },
  { id: 1, spec: 2, name: '整理多端消息同步规则', status: '执行中', host: 'MiniMax Code', time: '13:58' },
  { id: 2, spec: 1, name: '检查退款边界条件', status: '需核对', host: 'DeepSeek Harness', time: '13:49' },
  { id: 3, spec: 3, name: '汇总导出字段差异', status: '已完成', host: 'Pi', time: '12:52' },
  { id: 4, spec: 4, name: '补齐跟进记录示例', status: '已完成', host: 'Pi', time: '11:32' },
])
export const nav = [
  ['workbench', '工作台', 'workbench'],
  ['projects', '产品工程', 'projects'],
  ['specs', '规格管理', 'specs'],
  ['wiki', '知识库', 'wiki'],
  ['merge-requests', 'PR/MR', 'changes'],
  ['issues', 'Issues', 'issues'],
  ['bots', 'Bot 工作区', 'bot'],
] as const
export type Place = (typeof nav)[number][0] | 'settings' | 'jobs' | 'components'
export const routes = [
  ...nav,
  ['settings', '本机设置', 'settings'],
  ['jobs', '执行记录', 'terminal'],
  ['components', '组件预览', 'desktop'],
] as const
export const view = reactive({ page: 'workbench' as Place, id: -1, tab: '', scope: -1 })
export const current = computed(() => routes.find((r) => r[0] === view.page)!)
export const activeProject = computed(() => projects[view.scope])
export const scoped = computed(() => specs.filter((s) => view.scope === -1 || s.project === view.scope))
export const recentJobs = computed(() =>
  jobs.filter((j) => view.scope === -1 || specs[j.spec].project === view.scope),
)
export const filters = reactive({
  projectGroup: '当前工程',
  projectSearch: '',
  jobSearch: '',
  group: '',
  category: '',
  search: '',
  order: '最近更新',
  home: reminders[0],
  progress: groups[0],
})
export const matches = (text: string, q: string) => text.toLowerCase().includes(q.trim().toLowerCase())
export const options = (labels: string[]) => labels.map((label) => ({ label, value: label }))
export const toast = ref('')
let noteTimer = 0
export function notify(message: string) {
  toast.value = message
  clearTimeout(noteTimer)
  noteTimer = window.setTimeout(() => {
    toast.value = ''
  }, 2600)
}

// Store just the visible navigation state in the fragment. Data edits stay in memory.
function parseRoute() {
  const [page, rawId, rawTab, rawScope] = location.hash.slice(1).split('/')
  const to = routes.find((r) => r[0] === page && r[0] !== 'bots')?.[0] ?? 'workbench'
  const records =
    to === 'specs' ? specs : to === 'jobs' ? jobs : ['projects', 'wiki'].includes(to) ? projects : []
  const id = records[Number(rawId)] ? Number(rawId) : -1
  let tab = ''
  try {
    tab = decodeURIComponent(rawTab || '')
  } catch {
    /* use the first tab */
  }
  Object.assign(view, { page: to, id, tab, scope: projects[Number(rawScope)] ? Number(rawScope) : -1 })
}
parseRoute()
window.addEventListener('hashchange', parseRoute)
export function go(page: Place, id = -1, tab = '', scope = view.scope, replace = false) {
  const hash = '#' + [page, id, encodeURIComponent(tab), scope].join('/')
  if (replace) {
    history.replaceState(history.state, '', hash)
    parseRoute()
  } else location.hash = hash
}
export function setTab(tab: string) {
  go(view.page, view.id, tab, view.scope, true)
}
export function list(group = '', category = '') {
  Object.assign(filters, { group, category, search: '', order: '最近更新' })
  go('specs')
}
export const busy = ref(false)
export const readAt = ref('14:10')
export function refresh() {
  if (busy.value) return
  busy.value = true
  window.setTimeout(() => {
    readAt.value = new Date().toTimeString().slice(0, 5)
    busy.value = false
    notify('已重新读取示例数据')
  }, 650)
}
