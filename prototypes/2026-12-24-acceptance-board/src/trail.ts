import { computed, type Ref } from 'vue'
import type { FlowEvent } from '../../../ui/src/components/workflow/FlowPlayback.vue'
import { order, skills, type Pilot } from './pilot'
import { type Task, status } from './model'
import { lead } from './team'

export type BotTab = '会话' | '工作记录' | '调研与成果' | '协作记录'
export type Candidate = 'M1' | 'M2' | 'M3'
export const delivery = (n: number) => n >= 50 && n <= 53
export const topicFor = (n: number) =>
  delivery(n) ? '取消后补建的日期归属' : n === 27 ? '取消刷新后能否继续登记' : ''
export const chatId = (id: number, who: string) => id + ':' + who
export const clearedFor = (p: Pilot, t: Task) => p.trail.cleared.includes(chatId(t.id, t.owner))
export function cited(p: Pilot) {
  const link = p.trail.citation
  return (
    link?.finding === 'R52-1' && link.by === 'R51-2' && link.output === 'M2' && order.indexOf(p.step) >= 4
  )
}
export const adopted = (p: Pilot) => cited(p) && (p.trail.corrections.at(-1)?.adopted ?? true)
export const canRead = (p: Pilot) => p.member === 'engineer' || (p.shared && p.trail.published)
export type Run = {
  task: Task
  who: string
  ref: string
  title: string
  result: string
  detail: string[]
  skill: string
  version?: Candidate
}

// The compact activity rail and the record dialog must agree on visibility.
export function taskRecords(task: Task, p: Pilot): FlowEvent[] {
  return taskLog(task, p).map((line, index) => ({
    key: 'line-' + index, label: line.split(' · ').at(-1) ?? line, detail: line,
    state: line === firstFailure ? 'failed' : line === retested ? 'done' : undefined,
  }))
}
const firstFailure = '首测失败 · 次日查不到补建计划'
const retested = '复测通过 · 原用例按次日查回 1 条'
function taskLog(task: Task, p: Pilot): string[] {
  if (task.id === 32) return p.checkpoints.filter(v => p.member === 'engineer' || !v.includes('原端已执行'))
  if (task.work) return task.work.log
  if (p.member !== 'engineer') return task.bot?.result ? [task.bot.result] : []
  if (!task.bot || !delivery(task.id)) return []
  const n = order.indexOf(p.step)
  switch (task.id) {
    case 50:
      return ['林舟显式选择持续推进 · 交付至本地', '分配实现、独立审查和跨仓联调', ...p.history]
    case 51:
      return [
        'implement · 生成移动端候选 M1',
        '组件自检通过 · 仅核对本地状态',
        ...(n >= 3 ? ['接收审查发现 · 原实现续办'] : []),
        ...(n >= 4 ? ['diagnosing-bugs · 定位旧日期复用', 'implement · 修正并生成 M2，单仓检查通过'] : []),
      ]
    case 52:
      return ['匹配职责 · 移动端只读审查', ...p.history.filter((x) => !x.includes('已引用 #53'))]
    default:
      return [
        'yss-integration-testing · M1 × B7',
        firstFailure,
        ...(n >= 4 ? ['接收复测候选 M2 · 仍使用 B7'] : []),
        ...(n === 6 ? [retested] : []),
      ]
  }
}

export function visibleRuns(task: Task, p: Pilot) {
  if (p.member !== 'engineer') return []
  return runsFor(task, p).filter(r => r.who !== '林舟' && !p.trail.cleared.includes(chatId(task.id, r.who)))
}

export function runsFor(t: Task, p: Pilot): Run[] {
  if (!t.bot || t.owner === '未配置') return []
  const n = order.indexOf(p.step)
  const runs: Run[] = []
  const add = (
    index: number,
    title: string,
    result: string,
    detail: string[],
    version?: Candidate,
    who = t.owner,
  ) => {
    runs.push({
      task: t,
      who,
      ref: 'R' + t.id + '-' + index,
      title,
      result,
      detail,
      skill: skills[t.id] || '',
      version,
    })
  }
  switch (t.id) {
    case 50:
      add(1, '组织本地候选交付', t.bot.result, [
        '用户明确指定持续推进，终点为本地交付',
        '委派实现、审查和组合验证',
        ...p.history,
      ])
      break
    case 51:
      add(
        1,
        '生成移动端候选 M1',
        '已生成移动端候选 M1，组件自检通过。',
        ['读取 AC-MUI-19、AC-MUI-33', 'implement · 生成候选 M1', '组件自检通过，尚未证明跨日查询正确'],
        'M1',
      )
      if (n === 3)
        add(
          2,
          '核实审查发现',
          '修复中，尚无修复成果',
          ['接收 #52 的 M1 审查回执', 'diagnosing-bugs · 对照原提醒和新计划的日期'],
          'M2',
        )
      if (n >= 4)
        add(
          2,
          '修复跨日补建',
          '生成候选 M2，单仓检查通过',
          [
            ...(cited(p) ? ['引用 #52 · R52-1 的日期归属发现'] : []),
            'diagnosing-bugs · 比较原提醒日期与新选日期',
            'implement · 改用新计划日期，生成 M2',
            '本地检查通过，未提交或发布',
          ],
          'M2',
        )
      break
    case 52:
      if (n >= 2)
        add(
          1,
          '独立审查 M1',
          n === 2 ? '只读派发，等待回执' : '发现跨日查询使用了原提醒日期',
          [
            '只读审查 · 委派 D52-1',
            ...(n >= 3
              ? ['code-review · 核对 M1 日期来源与次日查询', '返回发现给协调 Bot，等待原实现修复']
              : []),
          ],
          'M1',
          p.firstReviewer,
        )
      if (n >= 5)
        add(
          2,
          '独立复审 M2',
          '日期归属已修正',
          ['核对本次只读范围', 'code-review · M2 改用新选日期', '返回独立复审意见，不代替联调'],
          'M2',
        )
      break
    case 53:
      add(
        1,
        '跨工程首测',
        '次日查询为 0 条，补建计划出现在旧日期',
        ['yss-integration-testing · M1 × B7', '取消 A9 后补建次日计划', 'E53-1 · 预期 1 条，实见 0 条'],
        'M1',
      )
      if (n === 6)
        add(
          2,
          '原场景复测',
          '次日查回 1 条，旧 A9 保持取消',
          [
            'yss-integration-testing · M2 × B7',
            '使用同一场景，按两天分别查询',
            'E53-2 · 预期 1 条，实见 1 条',
          ],
          'M2',
        )
      break
    case 21:
      t.bot.attempts?.forEach((a, i) =>
        add(i + 1, i ? '环境核对重试' : '首次检查', a, [a, '未取得有效结果，不能判定验收通过']),
      )
      if (p.incident === 'repair') add(3, '恢复后修复', t.bot.result, ['林舟核实原执行退出并确认启动'])
      break
    default:
      if (t.work) {
        for (const [i, r] of t.work.rounds.entries())
          add(i + 1, r.action, r.result, [r.action, r.result], undefined, r.who)
      } else add(1, t.title, t.bot.result, t.id === 32 ? p.checkpoints : [t.next, t.bot.result])
  }
  return runs
}

// A handover changes the active executor, not the author of earlier attempts.
export function useParticipants(tasks: Ref<Task[]>, pilot: Ref<Pilot>) {
  return computed(() =>
    tasks.value.flatMap((task) => {
      if (!task.bot || task.owner === '未配置') return []
      const all = runsFor(task, pilot.value)
      return [...new Set([task.owner, ...all.map((x) => x.who)])]
        .filter((who) => who !== '林舟')
        .map((who) => {
          const runs = all.filter((x) => x.who === who)
          const current = who === task.owner
          return {
            task,
            who,
            runs,
            current,
            state: current ? status(task) : '已交接',
            search: [
              who,
              task.title,
              task.bot?.project,
              lead(task),
              '#' + task.id,
              ...task.ids,
              skills[task.id],
              ...(pilot.value.member === 'engineer' ? runs.map((r) => r.ref) : []),
            ].join(' '),
          }
        })
    }),
  )
}
