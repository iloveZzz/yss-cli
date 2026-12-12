// All actions change local demonstration data only. No service or persistent storage.
export type Step =
  | 'scope'
  | 'approve'
  | 'back'
  | 'front'
  | 'check'
  | 'read'
  | 'collect'
  | 'sign'
  | 'closed'
  | 'stopping'
  | 'stopped'
export type Member = '后端助手' | '前端助手' | '测试助手' | '林晓'
export const members: Member[] = ['后端助手', '前端助手', '测试助手', '林晓']
export const checks = [
  '翻至第二页仍携带筛选值',
  '返回行全部符合筛选条件',
  '清空筛选后回到第一页',
  '无数据时显示空结果',
]
// Only the first three checks depend on the contract in the sample.
export const contractChecks = [0, 1, 2]
export const duties: Record<Member, string> = {
  后端助手: '核对接口约定',
  前端助手: '核对页面行为',
  测试助手: '核对复现步骤',
  林晓: '整理核对结论',
}
type Message = { author: string; body: string }
export function makeMatter(id: number, title: string, goal: string, step: Step, people: Member[], test: string) {
  return {
    id,
    title,
    goal,
    step,
    people: [...people],
    readers: [] as Member[],
    reported: [] as Member[],
    test,
    repair: step === 'scope',
    taken: false,
    active: false,
    manual: false,
    direct: false,
    approvalDenied: false,
    refused: false,
    back: false,
    front: false,
    backAuth: false,
    frontAuth: false,
    auto: step !== 'scope',
    invited: false,
    shared: false,
    stale: false,
    recovered: false,
    version: 1,
    verified: 0,
    checkVersions: checks.map(() => 0),
    pendingChecks: checks.map((_, i) => i),
    checked: false,
    returned: '',
    rounds: 0,
    limit: 12,
    minutes: 0,
    timeLimit: 30,
    logs: [] as string[],
    messages: [] as Message[],
    draft: '',
    recipients: [] as Member[],
    final: '',
  }
}
export type Matter = ReturnType<typeof makeMatter>
export function sample() {
  const repair = makeMatter(
    21,
    '分页筛选失效',
    '筛选后翻到第二页就丢了条件。请前后端查清并修好，让测试复验。',
    'scope',
    members.slice(0, 3),
    '',
  )
  Object.assign(repair, {
    rounds: 3,
    minutes: 6,
    logs: [
      '林晓已采纳三份只读回报，等待确认修改范围。',
      '前端助手 · 翻页后请求未携带筛选值。',
      '后端助手 · 缺少筛选值时返回未筛选结果。',
      '测试助手 · 页面 F0 × 服务 S0，第二页出现 3 条未支付订单。',
    ],
  })
  const lookup = makeMatter(
    22,
    '导出失败排查',
    '查清导出为什么失败，只读定位，先别改代码。',
    'read',
    [members[0]],
    '给出一条失败记录、失败原因和受影响范围',
  )
  Object.assign(lookup, {
    active: true,
    readers: [...lookup.people],
    rounds: 1,
    logs: ['后端助手已开始只读查询，未申请写入。'],
  })
  const pending = makeMatter(
    23,
    '核对权限提示',
    '核对只读成员的权限提示与访问限制是否一致。',
    'collect',
    [members[1], members[2]],
    '页面提示和接口均拒绝只读成员修改',
  )
  Object.assign(pending, {
    rounds: 12,
    minutes: 21,
    reported: [...pending.people],
    checked: true,
    verified: 1,
    recovered: true,
    logs: [
      '重启后发现两份回执待处理，自动额度已用完。',
      '测试助手 · 修改请求被拒绝，原内容保留。',
      '前端助手 · 页面显示“仅可查看”。',
    ],
  })
  return [repair, lookup, pending]
}
export function checkState(m: Matter, index: number) {
  if (!m.repair) return m.checked ? '已通过' : m.verified ? '待复验' : '待检查'
  if (!m.checkVersions[index]) return '待检查'
  if (contractChecks.includes(index) && m.checkVersions[index] !== m.version) return '已过期'
  if (m.pendingChecks.includes(index)) return '待复验'
  return contractChecks.includes(index) ? '已通过' : '独立通过'
}
export function returnedForReview(m: Matter, reason: string, selected: number[]) {
  if (m.step !== 'sign' || !reason.trim() || (m.repair && !selected.length)) return
  m.returned = reason.trim()
  m.checked = false
  if (m.repair) m.pendingChecks = [...selected]
  else m.reported = []
  const scope = m.repair ? ' · ' + selected.map((i) => checks[i]).join('、') : ''
  record(m, '退回复验 · ' + m.returned + scope)
  m.step = m.repair ? 'check' : 'read'
  start(m)
}
export const ended = (m: Matter) => ['closed', 'stopped'].includes(m.step)
export const full = (m: Matter) => m.rounds >= m.limit || m.minutes >= m.timeLimit
export const record = (m: Matter, event: string) => m.logs.unshift(event)
export const needsScope = (m: Matter) => m.step === 'scope' || (m.step === 'front' && !m.frontAuth)
export const pendingWork = (m: Matter) =>
  !ended(m) && !m.active && !needsScope(m) && !['sign', 'stopping'].includes(m.step)
export const work: Record<Step, string> = {
  scope: '确认范围',
  approve: '后端写入',
  back: '后端修复',
  front: '前端适配',
  check: '测试复验',
  read: '只读核查',
  collect: '主持汇总',
  sign: '人工签收',
  closed: '已办结',
  stopping: '核对退出',
  stopped: '已终止',
}
export function status(m: Matter) {
  if (ended(m)) return work[m.step]
  if (m.step === 'stopping') return '停止待核对'
  if (m.taken) return '已接管'
  if (needsScope(m)) return m.refused ? '授权被拒' : '待授权'
  if (m.step === 'sign') return '待签收'
  if (m.step === 'approve' && m.active) return '待写审批'
  if (full(m) && !m.active) return '预算已用完'
  if (m.stale && !m.active) return '待复验'
  if (m.step === 'collect' && !m.active) return '待汇总'
  return m.active ? '执行中' : '待继续'
}
export function describe(m: Matter): string {
  if (ended(m)) return m.final
  if (m.step === 'stopping') return '已请求中止，等待确认进程退出。保留写入保护和已发生的变更。'
  if (needsScope(m))
    return (
      (m.refused ? '已拒绝未授权的修改。' : '') +
      (m.back
        ? '后端已交付，前端仍只读。请确认前端修改范围。'
        : m.frontAuth
          ? '前端需先等后端交付，请确认后端修改范围。'
          : '只读排查发现翻页请求缺少筛选值。首次写入前，请确认两个工程的修改范围。')
    )
  if (m.step === 'sign')
    return m.taken && m.auto
      ? '证据齐备。接管期间不自动报结，可在本机签收，或恢复主持后按约定报结。'
      : '必要回执已处理，当前版本的证据齐备。请核对变更与验证范围，再决定是否签收。'
  if (!m.active) {
    const reason = m.approvalDenied
      ? '上次文件审批被拒，本次须另行申请。'
      : m.stale
        ? '上游已换版，三项检查需复验。'
        : m.recovered
          ? '重启后保留了两份回执。'
          : ''
    return (
      reason +
      (full(m) ? '自动预算已用完，保留已有结果。' : m.taken ? '后续自动工作暂停。' : '') +
      '下一步为' +
      work[m.step] +
      '。'
    )
  }
  switch (m.step) {
    case 'approve':
      return '后端本轮已启动，仍需单独批准文件修改。前端正在等契约和写入机会。'
    case 'back':
      return '后端正在修改分页契约，前端尚未启动。'
    case 'front':
      return '前端已采用契约 v' + m.version + '，正在修复翻页参数。后端不会重复写入。'
    case 'check':
      return (
        '测试正在本机样例环境复验契约 v' +
        m.version +
        ' 与页面 F1 的组合。' +
        (m.pendingChecks.length < checks.length ? '本轮只补验 ' + m.pendingChecks.length + ' 项。' : '')
      )
    case 'collect':
      return '林晓正在核对回执和证据。此轮只汇总，不重跑成员任务。'
    case 'read':
      return m.direct ? '由点名成员直接核查并回复，主持只跟踪。' : '仅在现有读取权限内核查，回报后交给主持核对。'
    default:
      return '等待处理'
  }
}
export function start(m: Matter, manual = false) {
  if (!pendingWork(m) || (!manual && (m.taken || full(m) || m.recovered || m.stale))) return
  if (m.step === 'read') {
    // Each reader consumes one round at actual start, including on retries.
    const slots = manual ? 1 : m.limit - m.rounds
    m.readers = m.people.filter((who) => !m.reported.includes(who)).slice(0, slots)
    if (!m.readers.length) return
  }
  m.active = true
  m.manual = manual
  const cost = m.step === 'read' ? m.readers.length : 1
  const first = m.rounds + 1
  if (!manual) m.rounds += cost
  const origin = manual ? '用户指定本步' : '自动第 ' + (cost > 1 ? first + ' 至 ' : '') + m.rounds + ' 轮'
  const targets = m.step === 'read' ? ' · ' + m.readers.join('、') : ''
  record(m, origin + ' · ' + work[m.step] + '已启动' + targets)
}
export function finish(m: Matter, signature = false) {
  if (
    m.step !== 'sign' ||
    !m.checked ||
    m.verified !== m.version ||
    (m.repair ? m.pendingChecks.length > 0 : m.people.some((p) => !m.reported.includes(p))) ||
    m.active ||
    (!signature && (m.taken || !m.auto))
  )
    return
  m.step = 'closed'
  m.taken = m.invited = m.shared = false
  m.final =
    (signature ? '用户已签收。' : '已按约定自动报结。') +
    (m.repair
      ? '后端与前端已修改，契约 v' + m.version + ' × 页面 F1 在本机样例中四项通过。未验证生产环境，未发布。'
      : proof(m) + '。本事项无写入。')
  record(m, m.final)
}
export function resume(m: Matter) {
  if (ended(m) || m.step === 'stopping' || needsScope(m) || (full(m) && pendingWork(m))) return
  m.taken = false
  record(m, '已恢复主持，复核当前权限、版本及剩余额度。')
  if (m.step === 'sign') finish(m)
  else if (!m.approvalDenied) start(m)
}
export function grant(m: Matter, b: boolean, f: boolean, auto: boolean) {
  if (!needsScope(m)) return
  m.backAuth ||= b
  m.frontAuth ||= f
  m.auto = auto
  m.refused = false
  record(
    m,
    '事项授权 · ' +
      [m.backAuth ? '订单服务' : '', m.frontAuth ? '运营台' : ''].filter(Boolean).join('、') +
      '，' +
      (auto ? '齐证自动报结' : '写后人工签收'),
  )
  if (m.step === 'scope' && m.backAuth) m.step = 'approve'
  start(m)
}
export function advance(m: Matter) {
  if (m.step === 'stopping') {
    m.taken = m.active = false
    m.step = 'stopped'
    m.final = '已核实退出，事项终止。保留实际变更与回报，未验收。'
    record(m, m.final)
    return
  }
  if (!m.active || ended(m) || m.step === 'approve') return
  m.active = false
  if (!m.manual) m.minutes += m.step === 'collect' ? 1 : m.step === 'read' ? m.readers.length * 3 : 3
  m.manual = false
  switch (m.step) {
    case 'back':
      m.back = true
      m.step = 'front'
      record(m, '后端助手 → 林晓 · 返回契约 v1，订单服务已修改。')
      break
    case 'front':
      m.front = true
      m.step = 'check'
      record(m, '前端助手 → 林晓 · 采用契约 v1，交付页面 F1。')
      break
    case 'read':
    case 'check':
      if (m.step === 'read') {
        m.reported.push(...m.readers)
        record(m, m.readers.join('、') + ' · 已返回只读核查结果')
        m.readers = []
        if (m.people.some((who) => !m.reported.includes(who))) break
      } else {
        for (const i of m.pendingChecks) m.checkVersions[i] = m.version
        record(m, '测试助手 · 复验通过 · ' + m.pendingChecks.map((i) => checks[i]).join('、'))
        m.pendingChecks = []
      }
      m.checked = true
      m.verified = m.version
      if (m.direct) {
        m.step = 'sign'
        record(m, '直接回报已登记 · ' + proof(m))
        finish(m)
        return
      }
      m.step = 'collect'
      record(m, '回执待主持处理 · ' + proof(m))
      break
    case 'collect':
      m.step = 'sign'
      record(m, '林晓已处理所有必要回执，当前证据齐备。')
      finish(m)
      return
  }
  start(m)
}
export function proof(m: Matter) {
  if (m.repair) return '契约 v' + m.verified + ' × 页面 F1 · 四项通过'
  if (m.id === 22) return '订单服务 E42 · 样例任务 308 缺少导出权限，仅影响只读账号'
  if (m.id === 23) return '运营台 F2 × 订单服务 S3 · 只读提示与修改被拒相符'
  return m.people.map((p) => p + '已反馈「' + duties[p] + '」').join('，')
}

export function tasks(m: Matter) {
  const progress = (done: boolean, step: Step, running = m.active) =>
    done
      ? '已回报'
      : m.step === 'stopped'
        ? '已终止'
        : m.step === 'stopping'
          ? '待核对'
          : m.step === step && running
            ? '执行中'
            : m.taken
              ? '已暂停'
              : '未启动'
  if (!m.repair)
    return m.people.map((p) => ({
      who: p,
      detail:
        m.id === 22
          ? '订单服务 · 查看失败记录'
          : m.id === 23
            ? p === '测试助手'
              ? '核对访问限制'
              : '查看只读提示'
            : duties[p],
      state: progress(m.reported.includes(p), 'read', m.active && m.readers.includes(p)),
    }))
  return [
    {
      who: '后端助手',
      detail: '订单服务 · ' + (m.back ? '已交付契约 v' + m.version : '补齐筛选参数约定'),
      state: m.step === 'approve' && m.active ? '待写审批' : progress(m.back, 'back'),
    },
    {
      who: '前端助手',
      detail:
        '运营台 · ' +
        (m.front
          ? '已交付页面 F1'
          : m.back
            ? (m.active && m.step === 'front' ? '采用' : '待采用') + '契约 v' + m.version
            : '翻页时保留筛选条件'),
      state: progress(m.front, 'front'),
    },
    {
      who: '测试助手',
      detail: '联调环境 · ' + (m.version > 1 ? '按新契约复验' : '核对四项验收条件'),
      state: m.stale && !ended(m) ? '待复验' : progress(m.checked && m.verified === m.version, 'check'),
    },
  ]
}
