import { computed, ref, watch, type Ref } from 'vue'
import { newRequest, delivery, answerRequest, type Actor, type Answer } from './handoff'
import { members, requests, sharedTask } from './team'
import type { Task } from './model'

export const skills: Record<number, string> = {
  50: 'yss-spec-autopilot',
  51: 'implement',
  52: 'code-review',
  53: 'yss-integration-testing',
  40: '协调分工',
  36: 'yss-integration-testing',
  32: 'yss-integration-testing',
  27: 'prototype-review',
  18: '原文整理',
  28: 'implement',
  21: 'implement',
  16: '原文核对',
}
export const teamSeed: Task[] = (
  [
    [50, '交付取消提醒后的补建流程', '协调 Bot', 'pd-spec', '统筹实现、只读审查与组合复测，交付至本地候选。'],
    [
      51,
      '实现跨日补建与旧计划保留',
      '移动端 Bot',
      'scrm-frontend-mobile',
      '旧计划保持已取消，新计划按所选日期展示。',
    ],
    [52, '独立审查补建逻辑', '未配置', 'scrm-frontend-mobile', '只读审查日期归属和取消后的权限边界。'],
    [
      53,
      '联调取消后补建与按日查询',
      '测试 Bot',
      'scrm-backend',
      '核对旧计划状态及次日查询结果，保留失败和复测原件。',
    ],
  ] as const
).map(([id, title, owner, project, next]) => ({
  id,
  title,
  owner,
  next,
  primary: 'FR-MUI-09',
  parent: id === 50 ? undefined : 50,
  ids: ['AC-MUI-19', 'AC-MUI-33'],
  stage: 1,
  kind: '团队',
  when: '刚刚',
  bot: { kind: id === 50 ? '频道话题' : '成员委派', project, scope: '本版明确', state: '', result: '' },
}))
export type Step = 'vacant' | 'ready' | 'running' | 'findings' | 'fixed' | 'reviewed' | 'done'
export const order: Step[] = ['vacant', 'ready', 'running', 'findings', 'fixed', 'reviewed', 'done']
export function traceState() {
  return {
    cleared: [] as string[],
    citation: null as null | { finding: string; by: string; output: string },
    published: true,
    corrections: [] as { adopted: boolean; reason: string; at: string }[],
  }
}
export type Trail = ReturnType<typeof traceState>
export function initialPilot() {
  return {
    step: 'vacant' as Step,
    reviewer: '',
    defaultReviewer: '',
    firstReviewer: '',
    defaultOps: '工程 Bot',
    reviewed: false,
    trail: traceState(),
    incident: 'review' as 'review' | 'waiting' | 'ready' | 'repair',
    deliveredAt: '',
    recovery: '' as '' | 'unknown' | 'interrupted',
    sign: 'none' as 'none' | 'pending' | 'accepted' | 'returned',
    feedback: [] as string[],
    created: false,
    shared: true,
    enabled: true,
    member: 'engineer' as Actor,
    online: true,
    request: newRequest(),
    applied: null as null | string,
    runs: 0,
    receiptLost: false,
    replays: 0,
    history: [] as string[],
    checkpoints: ['#40 转问产品经理 · 等待答复'],
  }
}
export type Pilot = ReturnType<typeof initialPilot>
export function usePilot(all: Ref<Task[]>, notify: (s: string) => void) {
  const pilot = ref(initialPilot())
  const isProduct = computed(() => pilot.value.member !== 'engineer')
  const tasks = computed(() =>
    all.value.filter((t) => !isProduct.value || (pilot.value.shared && sharedTask(t))),
  )
  const permitted = computed(() => !isProduct.value || pilot.value.shared)
  function item(id: number) {
    return all.value.find((t) => t.id === id)!
  }
  function sync() {
    const p = pilot.value,
      q = p.request
    const i = order.indexOf(p.step)
    function set(id: number, state: string, stage: number, result: string) {
      const t = item(id)
      t.stage = stage
      Object.assign(t.bot!, { state, result })
    }
    set(
      50,
      i === 6
        ? p.sign === 'pending'
          ? '待验收'
          : p.sign === 'returned'
            ? '已退回'
            : '已完成'
        : i === 0
          ? '等待配置'
          : i === 1
            ? '等待派发'
            : '协调中',
      i === 6 ? (p.sign === 'pending' || p.sign === 'returned' ? 2 : 3) : 1,
      [
        '等待为独立审查配置执行成员。联调发现次日查询缺项。',
        '审查成员已关联，尚未获得本次派发授权。',
        '独立审查进行中，原联调记录已保留。',
        '已确认缺陷，按原授权交回 #51 修复。',
        'M2 修复就绪，等待 #52 独立复审。',
        '复审通过，等待 #53 原场景复测。',
        {
          none: '已交付本地候选，尚未申请业务验收',
          pending: '工程已交付，待苏晴确认补建分支',
          accepted: '苏晴已确认补建分支，其他分支仍须核对',
          returned: '工程已交付，待林舟补充材料',
        }[p.sign],
      ][i],
    )
    set(
      51,
      i === 3 ? '修复中' : '已完成',
      i === 3 ? 1 : 3,
      i >= 4
        ? '已修正日期归属，单仓检查通过。候选 M2。'
        : i === 3
          ? '接收 #52 的日期偏移发现，继续原实现任务。'
          : '候选 M1 已生成，组件自检通过。组合联调发现问题。',
    )
    item(52).owner = p.reviewer || '未配置'
    item(52).bot!.kind = i < 2 ? '待派发工作' : '成员委派'
    set(
      52,
      ['待配置 Bot', '待派发', '审查中', '已完成', '待复核', '已完成', '已完成'][i],
      i < 2 || i === 4 ? 2 : i === 2 ? 1 : 3,
      [
        '目标工程已确定，尚无执行成员。未创建委派。',
        '配置已保存，尚未启动。请核对本次范围与授权。',
        '仅查看移动端候选 M1，不修改工程。',
        '发现跨日查询使用了原提醒日期，已交回 #51。',
        'M1 已审，等待核对修复后的 M2，尚未执行复审。',
        '复审 M2 确认日期取值已修正。',
        '复审 M2 确认日期取值已修正。',
      ][i],
    )
    set(
      53,
      i === 6 ? '已完成' : i === 5 ? '待复测' : i === 4 ? '等待复审' : '首测失败',
      i === 6 ? 3 : 2,
      i === 6
        ? 'M2 × B7 复测通过，保留 M1 × B7 首测失败记录。'
        : 'M1 × B7 · 补建后按次日查询，新计划未出现。' + (i >= 4 ? '候选 M2 已就绪。' : '等待修复后复测。'),
    )
    const incidents = {
      review: ['执行失败', 2, '两次尝试未取得有效回执，待林舟核对'],
      waiting: ['等待环境', 2, '已核实原执行退出，等待测试环境恢复'],
      ready: ['待人工确认', 2, '测试环境已恢复，待林舟确认修复'],
      repair: ['修复中', 1, '环境已恢复，后端 Bot 正在修复，尚未复测'],
    } as const
    const [issueState, issueStage, issueNote] = incidents[p.incident]
    set(21, issueState, issueStage, issueNote)
    item(40).bot!.result = '等待 #36 汇总 · #21 ' + issueState
    item(28).bot!.result = p.reviewed ? '林舟已审阅，保留隔离候选，未写回。' : '候选未写回，等待林舟审阅'
    item(36).bot!.result = q.acknowledged
      ? '已收到' + members[q.assignee] + '答复，等待 #32 复测结果。'
      : item(36).ids.length
        ? '已人工确认分步恢复范围，等待下级回执。'
        : '等待下级回执。仅提及分步恢复，不能由下级反推本级覆盖。'
    const result = delivery(q, p.applied)
    let state = q.assignee === 'tester' ? '待测试答复' : '待产品答复',
      stage = 2,
      desc = '等待' + members[q.assignee] + '确认复测顺序'
    if (result === 'cancelled') {
      state = '已取消'
      stage = 3
      desc = '原任务已取消，历史答复不会再次启动执行。'
    } else if (result === 'restricted' || result === 'stale') {
      state = '已暂停'
      desc = '答复人授权或指派已变化，停止投递。'
    } else if (q.acknowledged) {
      state = '执行中'
      stage = 1
      desc = '已接续原任务，尚无新增实测。'
    } else if (q.receipt) {
      if (!p.online) {
        state = '等待接收'
        desc = '答复已保存。研发工作台离线，等待重新连接。'
      } else if (!p.enabled && !p.applied) {
        state = '待复核'
        desc = '频道派发权限已关闭，暂停接续。请核对授权。'
      } else if (p.recovery && !p.applied) {
        state = '中断待核对'
        desc = '原执行已中断或退出未知，等待林舟核对。'
      } else if (p.receiptLost && p.applied) {
        state = '回执待核'
        desc = '团队端尚未收到接续回执。请查询原执行结果。'
      } else if (result === 'resume') {
        state = '待接续'
        desc = '原答复已保存，等待重新核对适用范围。'
      } else if (result === 'review') {
        state = '待复核'
        desc =
          q.change === 'affected'
            ? 'AC-MUI-63 的失权条件已修订。暂停本分支，请核对适用版本。'
            : '无法取得原稿，暂停本分支。'
      }
    }
    set(32, state, stage, desc)
    for (const t of all.value.filter((t) => t.bot)) {
      const todo = requests([t], p).find((r) => r.who === members[p.member] && !r.done)
      t.todo = todo?.label
      t.handled = false
    }
  }
  watch(pilot, sync, { deep: true, immediate: true, flush: 'sync' })
  function deliver() {
    const p = pilot.value,
      q = p.request
    if (!p.online || !q.receipt || (p.recovery && !p.applied)) return
    const action = delivery(q, p.applied)
    if (action === 'resume') {
      if (!p.enabled) {
        notify('频道派发已停用，未接续原委派')
        return
      }
      p.applied = q.receipt.id
      p.runs++
      if (p.receiptLost) {
        p.checkpoints.push('原端已执行 · 模拟回执丢失')
        return
      }
      q.acknowledged = true
      p.checkpoints.push('已接续一次 · #40 → #36 → #32')
    } else if (action === 'replay') {
      p.receiptLost = false
      q.acknowledged = true
      p.replays++
      p.checkpoints.push('命中原接续记录 · 仅返回回执')
      notify('已核对原回执，未重复执行')
    } else if (action === 'review') p.checkpoints.push('版本依据发生变化 · 已暂停 #32')
  }
  function answer(value: Answer) {
    const p = pilot.value,
      q = p.request
    if (!p.shared || q.receipt) return
    try {
      answerRequest(q, p.member, q.revision, value)
    } catch {
      notify('当前请求已失效')
      return
    }
    p.checkpoints.push('第 ' + q.revision + ' 版 · ' + members[p.member] + '已答复 · ' + value)
    deliver()
  }
  function assign(to?: 'product' | 'tester') {
    const p = pilot.value,
      q = p.request
    if (isProduct.value || !q.open || p.applied || !p.shared) return
    if (q.permitted && !to) {
      q.permitted = false
      p.checkpoints.push('研发撤回指派 · 原答复停止投递')
    } else {
      q.revision++
      q.assignee = to || 'product'
      q.receipt = null
      q.permitted = true
      p.checkpoints.push('重新指派给' + members[q.assignee] + ' · 第 ' + q.revision + ' 版待办')
    }
  }
  function connect() {
    const p = pilot.value
    p.online = !p.online
    p.checkpoints.push(p.online ? '研发工作台已重连' : '研发工作台离线')
    if (p.online) deliver()
  }
  function configure(name: string, create: boolean) {
    const p = pilot.value
    if (isProduct.value || p.step !== 'vacant' || !name.trim()) return
    p.defaultReviewer = p.reviewer = name.trim()
    p.created = create
    p.step = 'ready'
    p.history.push((create ? '新建' : '复用') + ' · ' + p.reviewer + '，仅限只读')
  }
  function replaceReviewer(name: string) {
    const p = pilot.value
    if (
      isProduct.value ||
      !['ready', 'fixed'].includes(p.step) ||
      !p.online ||
      !p.enabled ||
      p.reviewer === name ||
      ![p.defaultReviewer, '质量审查 Bot', '独立复核 Bot'].includes(name)
    )
      return
    p.history.push('只读审查改派 · ' + p.reviewer + ' → ' + name + '，未启动新轮次')
    p.reviewer = name
  }
  function advance() {
    const p = pilot.value,
      i = order.indexOf(p.step)
    if (isProduct.value || i === 0 || i === 6 || !p.enabled || !p.online) return
    if (i === 1) p.firstReviewer = p.reviewer
    // This fixture models the explicit citation in the repair receipt.
    if (i === 3) p.trail.citation = { finding: 'R52-1', by: 'R51-2', output: 'M2' }
    if (i === 5) p.deliveredAt = new Date().toLocaleTimeString('zh-CN', { hour12: false })
    p.step = order[i + 1]
    p.history.push(
      [
        '',
        '新轮派发成功 · 委派 D52-1',
        p.firstReviewer + ' · 审查 M1 · 跨日查询使用了旧日期',
        '原任务 #51 修复 · M2 待独立复审',
        p.reviewer + ' · 第 2 次审查 · M2 日期归属已修正',
        '已引用 #53 复测结果 · 本地交付 ' + p.deliveredAt,
      ][i],
    )
    for (const id of [50, 51, 52, 53]) item(id).when = '刚刚'
  }
  return {
    pilot,
    tasks,
    isProduct,
    permitted,
    assign,
    sync,
    deliver,
    connect,
    answer,
    configure,
    replaceReviewer,
    advance,
  }
}
