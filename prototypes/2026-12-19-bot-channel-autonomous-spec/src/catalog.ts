export const people = [
  {
    name: 'Spec 需求与规格助手',
    short: '需求规格',
    repo: 'hello',
    about: '梳理业务规则，核对需求和验收依据',
  },
  { name: 'Java 后端研发助手', short: 'Java 后端', repo: 'hello-backend', about: '处理服务、接口与工程验证' },
  { name: '前端开发助手', short: '前端开发', repo: 'hello-frontend', about: '实现页面交互，验证用户操作' },
  { name: '测试验收助手', short: '测试验收', repo: 'hello', about: '独立验证前后端组合，保留失败与复验结果' },
  { name: 'Spec 推进助手', short: 'Spec 推进', repo: 'hello', about: '核对交付依赖和需要补充的决定' },
]
export const scenes = [
  ['delivered', '隔离交付'],
  ['start', '从一句交办开始'],
  ['matters', '协作事项'],
  ['settings', '精简频道设置'],
  ['bot', 'Bot 单聊'],
  ['handoff', '单聊转交'],
  ['conflict', '需要我决定'],
  ['offline', '中断后核对'],
  ['missing', '找回缺失成果'],
  ['parallel', '两件工作并行'],
  ['revision', '订阅与新版'],
] as const
export const initialAsk = '按登录 Spec 做完前后端开发并验收，及时反馈进度，先不要发布。'
export const transfer = '请按登录与密码重置第 3 版完成前后端开发和组合实测。仅交付隔离成果，不发布。'
export const specName = '登录与密码重置'
export const steps = ['核对已有工作', '前后端开发', '组合实测', '自动修复', '独立复验', '隔离交付']
export const actionText = [
  '正在核对已确认的规格、两个工程和已有改动。',
  '复用后端已有校验，补齐前端入口及接口响应。',
  '候选均已就绪，测试助手正在联调邮件停用时的重置流程。',
  '发现邮件停用后仍显示自助入口。已定位到前端，正在隔离版本中修正。',
  '前端已修正。测试助手正在用新的前后端组合复验。',
  '两端成果已准备好。原工程未改，未发布。',
]
export const states = {
  grant: '待授权',
  run: '进行中',
  paused: '已暂停',
  decision: '需要你决定',
  lost: '结果待核对',
  missing: '缺少后端成果',
  done: '已交付',
  stopped: '已停止',
  revoked: '授权已撤回',
  stopping: '正在核对退出',
  member: '缺少成员',
  hold: '已接管',
  blocked: '等待授权',
  recheck: '正在核对原执行',
}
export type State = keyof typeof states
export type Work = {
  id: number
  title: string
  version: number
  status: State
  stage: number
  request: string
  room: number
  from: number
  bg: boolean
  decision: boolean
  restored: boolean
  events: string[]
  notice: string
  quiet: boolean
  needs: number[]
  actorIds: number[]
  full: boolean
  approved: number[]
}
export type Channel = { title: string; project: string; team: number[]; quiet: boolean; changes: string[] }
export type Line = { mine: boolean; body: string }
export function channel(): Channel {
  return { title: 'hello · 研发协作', project: 'hello', team: [0, 1, 2, 3], quiet: false, changes: [] }
}
export function pair(t: Work) {
  const stem = t.version === 4 ? '4' : t.title === specName ? '3' : '1'
  return ['FE-' + stem + (t.stage >= 4 ? '.2' : '.1'), 'BE-' + stem + '.1']
}
export function tests(t: Pick<Work, 'title' | 'version'>) {
  if (t.title !== specName)
    return [
      ['AC-01', '搜索联系人', '输入姓名显示匹配结果'],
      ['AC-02', '清空检索条件', '恢复全部可见记录'],
    ]
  return [
    ['AC-01', '有效账号登录', '正确账号进入首页，登录态已建立。'],
    ['AC-02', '错误密码提示', '返回统一提示，没有建立会话。'],
    ['AC-03', '重置链接只能使用一次', '首次重置成功，重复打开提示链接已失效。'],
    ['AC-04', '关闭邮件后的引导', '自助入口已隐藏，页面显示联系管理员的说明。'],
    ...(t.version === 4 ? [['AC-05', '过期链接的恢复路径', '链接过期后可返回登录页。']] : []),
  ]
}
export function passed(t: Work) {
  return t.stage === 5 ? tests(t).length : t.stage === 3 && t.title === specName ? 3 : 0
}
export function canFetch(t: Work) {
  return t.status === 'done' && t.stage === 5 && t.full
}
export const membersMissing = (ids: number[]) => [0, 1, 2, 3].filter((i) => !ids.includes(i))
export function explain(t: Work): string {
  switch (t.status) {
    case 'grant':
      return '已确定工程与验收范围。确认本次所缺的许可后开始，原工程保持不变。'
    case 'blocked':
      return t.approved.length
        ? '已保存本次所选许可。其余范围仍待确认，尚未发起组合开发。'
        : '未获本次修改许可。已保留原请求，可以继续查阅，不会写入。'
    case 'member':
      return '缺少可以承担独立分工的成员。补齐成员后再核对本次许可。'
    case 'decision':
      return '第三版要求隐藏自助入口，补充说明要求保留。其他三项已测，只有这一项在等你决定。'
    case 'lost':
      return '上次结果还不确定。4 秒后自动核对原执行，也可以立即核对。'
    case 'recheck':
      return '正在查原执行与现有成果，没有重新派工。'
    case 'missing':
      return '组合实测已通过，但后端成果暂时无法取回。保留原有证据，找回对应版本后再交付。'
    case 'paused':
      return '已暂停后续执行。已有改动与实测记录保留，恢复时先核对原范围。'
    case 'hold':
      return '你已接管，自动推进已暂停。现有成果保持原样。'
    case 'stopping':
      return '已阻止新操作，正在核对在途工作是否退出。'
    case 'stopped':
      return '在途操作已退出，已有证据保留。后续需要重新交办。'
    case 'revoked':
      return '已撤回本次授权，相关操作已退出。旧授权不会自动恢复。'
    case 'done':
      return '两端成果可一起取回。原工程未改，未发布。'
    default:
      return t.title === specName ? actionText[t.stage] : '正在核对联系人搜索结果与清空条件后的恢复行为。'
  }
}

export const closed = (t: Work) => ['done', 'stopped', 'revoked'].includes(t.status)
export const needsMe = (t: Work) => ['decision', 'grant', 'blocked', 'member', 'missing'].includes(t.status)
export const canResume = (t: Work) => ['paused', 'hold'].includes(t.status)
export const matchesWork = (t: Work, q: string) =>
  [t.title, '第' + t.version + '版', states[t.status]]
    .join(' ')
    .replace(/\s/g, '')
    .includes(q.replace(/\s/g, ''))
export function nextStep(t: Work) {
  switch (t.status) {
    case 'grant':
    case 'blocked':
      return t.approved.length ? '补齐剩余许可' : '确认本次执行范围'
    case 'decision':
      return '确认邮件停用后是否保留入口'
    case 'member':
      return '补充' + t.needs.map((i) => people[i].short).join('、')
    case 'run':
      return t.version === 1 ? '验证搜索和清空条件' : steps[t.stage]
    case 'done':
      return tests(t).length + ' 项通过，可取回成果'
    case 'paused':
    case 'hold':
      return '停在' + steps[t.stage]
    case 'lost':
    case 'recheck':
      return '等待核对上次执行'
    case 'missing':
      return '找回对应版本后再交付'
    case 'stopping':
      return '正在核对在途操作'
    default:
      return '可查看原记录'
  }
}
