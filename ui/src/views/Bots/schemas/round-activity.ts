import type { BotRound } from '@/services/workbench-bots'
import { localTime } from '@/features/acceptance-board'
import type { BoardRound, Attempt } from '@/services/acceptance-board'
import type { FlowEvent } from '@/components/workflow/FlowPlayback.vue'

// Only shorten the workbench's read-only envelope for display. A title never
// establishes a task link; that still requires a verified conversation + job.
const envelope = /^【只读交办 [^\s】]+ (?:[\da-f]{32}|[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}) \d+】\r?\n([^\r\n]+)/i
export function runTitle(item: { kind: string; title: string }) {
  if (item.kind !== 'channel') return item.title
  const task = envelope.exec(item.title)
  return task?.[1]?.trim() || item.title
}

// Show the goal and the acceptance IDs before the transport metadata. Keep
// the complete, unchanged message available to the reader, search and copy.
export function handoffText(bot: BotRound['bot']) {
  if (!bot.topicAudience || bot.turnPolicy?.action !== 'preview' || bot.edit ||
      !envelope.test(bot.prompt) || !bot.prompt.endsWith('仅限本轮只读核对，交付结果后停止。')) return
  const lines = bot.prompt.split(/\r?\n/).slice(1)
  return lines.map(line => line.replace(/^.+? · ([\da-f]{64}) · (FR-[^\n]+)$/i,
    (_, version: string, scope: string) => scope + ' · 版本 ' + version.slice(0, 12))).join('\n')
}

export function roundLabel(round: Pick<BoardRound, 'ordinal' | 'verification'>) {
  const check = round.verification
  return check ? (check.structured ? '本机规则核对' : check.stage) : '第 ' + round.ordinal + ' 次执行'
}

export type RoundActivity = FlowEvent & { at: string }
type Inputs = Pick<BoardRound, 'ordinal' | 'observations' | 'decisions' | 'verification'> & {
  attempt: BoardRound['attempt'] & Pick<Attempt, 'candidate'>
}

// The timeline is newest-first; the player follows the opposite direction.
// Only use information already available to this reader and this attempt.
export function roundActivity(round?: Inputs, update?: { at: string; label: string }) {
  const events: RoundActivity[] = []
  function add(key: string, at: string | undefined, label: string, state?: FlowEvent['state'], detail?: string) {
    if (!at || !Number.isFinite(Date.parse(at))) return
    events.push({ key: [round?.attempt.job, key, at].join('/'), at, time: localTime(at), label, state, detail })
  }
  if (round) {
    const { attempt, observations, decisions } = round
    add('start', attempt.at, roundLabel(round) + '开始')
    for (const d of decisions) {
      const key = d.id + '/' + d.revision
      add(key, d.at, d.invalid ? '本轮问题已失效' : '提出本轮问题')
      add(key + '/answer', d.answeredAt, d.receivedAt || d.invalid || d.reuseAfterExit ? '答复已保存' : '已答复，待原端接收',
        !d.invalid && !d.receivedAt && !d.reuseAfterExit ? 'waiting' : undefined)
      add(key + '/receipt', d.receivedAt, '原端已接收', 'done')
    }
    for (const p of observations) {
      const caption = { passed:'通过', failed:'未通过', unverified:'未验证' }[p.result]
      add('proof/' + p.id, p.at, p.kind + ' · ' + p.scenario,
        p.result === 'failed' ? 'failed' : undefined, [p.kind, p.scenario, caption].join(' · '))
    }
    const candidate = attempt.candidate
    if (candidate) {
      candidate.checks.forEach((check, i) => {
        const caption = { passed:'通过', failed:'未通过', unavailable:'不可用' }[check.status]
        add('check/' + i, check.at, (i ? '第 ' + i + ' 轮返修' : '初次检查') + ' · ' + caption,
          check.status === 'failed' ? 'failed' : undefined)
      })
      if (candidate.written) add('written', candidate.writtenAt, '已留存写回回执', 'done')
    }
  }
  if (update) add('update', update.at, update.label)
  return events.sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
}
