import { getBotTrace, type BotTraceUsageSnapshot } from '@/services/workbench-bots'
import { getConversationDelegations, getDelegationTrace, type DelegationTreeNodeView } from '@/services/workbench-delegation'
import type { Attempt } from '@/services/acceptance-board'

type Source = Pick<Attempt, 'job' | 'conversation' | 'bot'>
type Sample = { job: string; usage?: BotTraceUsageSnapshot | null }
// Each trace is cumulative. Never sum its timeline or add managed explorations again.
export function reportedUsage(rows: Sample[]) {
  const latest = new Map<string, Sample['usage']>()
  for (const { job, usage } of rows) {
    if (!latest.has(job) || (usage && usage.reportedAt >= (latest.get(job)?.reportedAt ?? 0))) latest.set(job, usage)
  }
  function sum(key: 'tokens' | 'costUsd') {
    const values = [...latest.values()].flatMap((row) => {
      const n = row?.[key]
      return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? [n] : []
    })
    return { total: values.length ? values.reduce((a, b) => a + b, 0) : null, count: values.length }
  }
  return { jobs: latest.size, tokens: sum('tokens'), cost: sum('costUsd') }
}

export async function readUsage(attempts: Attempt[], signal: AbortSignal) {
  const jobs = new Map<string, Source>()
  const delegations = new Set<string>()
  const roots = new Map<string, string>()
  const samples: Sample[] = []
  let incomplete = false
  for (const a of attempts) {
    if (a.conversation && !a.cleared) {
      jobs.set(a.job, a)
      roots.set(a.job, a.conversation)
    }
  }
  function visit(node: DelegationTreeNodeView) {
    const t = node.task
    if (node.maskedUnauthorized || !node.canViewTrace || !t.calleeConversationId || roots.get(t.rootJobId) !== t.rootConversationId)
      return
    delegations.add(t.id)
    for (const attempt of t.attempts) {
      if (attempt.jobId)
        jobs.set(attempt.jobId, { job: attempt.jobId, conversation: t.calleeConversationId, bot: t.calleeAssistantId })
    }
    node.children.forEach(visit)
  }
  const traces = new Set<string>()
  for (const id of new Set(roots.values())) {
    signal.throwIfAborted()
    try {
      const { items } = await getConversationDelegations(id, signal)
      for (const node of items) {
        if (!node.maskedUnauthorized && node.canViewTrace && roots.get(node.task.rootJobId) === id) traces.add(node.task.traceId)
      }
    } catch {
      incomplete = true
    }
  }
  for (const id of traces) {
    signal.throwIfAborted()
    try {
      ;(await getDelegationTrace(id, signal)).roots.forEach(visit)
    } catch {
      incomplete = true
    }
  }
  for (const { conversation, job, bot } of jobs.values()) {
    signal.throwIfAborted()
    try {
      const tr = await getBotTrace(conversation, job, signal)
      if (
        tr.viewerAccess?.restricted ||
        tr.job.id !== job ||
        tr.job.bot.conversationId !== conversation ||
        tr.job.bot.assistantId !== bot
      ) {
        incomplete = true
        continue
      }
      samples.push({ job, usage: tr.usage })
      if (tr.partial || !tr.terminal) incomplete = true
    } catch {
      incomplete = true
    }
  }
  return { ...reportedUsage(samples), delegations: delegations.size, incomplete }
}
