import { watch } from 'vue'
import { useWorkbench } from '@/hooks/useWorkbench'
import { useWorkbenchFeedback, useWorkbenchMotion, type WorkbenchFeedbackReceipt } from '@/hooks/useWorkbenchMotion'

type JobStatus = { id: string; status: string }

export function jobNeedsAttention(status: string) {
  return ['waitingInput', 'waitingApproval', 'failed', 'recoveryRequired'].includes(status)
}

export interface JobListChanges {
  receipt: WorkbenchFeedbackReceipt
  attention: string[]
  running: string[]
}

export function readJobListChanges(
  previous: JobStatus[],
  current: JobStatus[],
  receipt?: WorkbenchFeedbackReceipt,
  completePrevious = true
): JobListChanges | undefined {
  if (!receipt?.()) return
  const statuses = new Map(previous.map(job => [job.id, job.status]))
  // An item entering a truncated preview can be a previously hidden job.
  const changed = current.filter(job => (completePrevious || statuses.has(job.id)) && job.status !== statuses.get(job.id))
  const attention = changed.filter(job => jobNeedsAttention(job.status)).map(job => job.id)
  const running = changed.filter(job => job.status === 'running').map(job => job.id)
  if (attention.length || running.length) return { receipt, attention, running }
}

type Target = () => Element | null | undefined

export function useJobListMotion(list: Target, runningSummary: Target, attentionSummary: Target) {
  const feedback = useWorkbenchFeedback()
  const motion = useWorkbenchMotion(runningSummary)
  let animatedJob: string | undefined
  const { liveChangeConnection } = useWorkbench()
  watch(liveChangeConnection, (connection) => {
    if (!connection) {
      motion.stop()
      animatedJob = undefined
    }
  }, { flush: 'sync' })

  function render(jobs: JobStatus[], change: JobListChanges | undefined) {
    const running = new Set(jobs.filter(job => job.status === 'running').map(job => job.id))
    if (animatedJob && !running.has(animatedJob)) {
      motion.stop()
      animatedJob = undefined
    }
    if (!change?.receipt()) return
    const eligible = new Set(jobs.filter(job => jobNeedsAttention(job.status)).map(job => job.id))
    const attention = change.attention.filter(id => eligible.has(id))
    const fallback = attentionSummary()
    const first = attention[0]
    if (first && attention.length === 1) {
      const direct = list()?.querySelector(`[data-workbench-job="${CSS.escape(first)}"]`)
      feedback.highlight(change.receipt, direct, fallback)
    } else if (attention.length > 1) {
      feedback.highlight(change.receipt, fallback)
    }
    const next = change.running.find(id => running.has(id))
    if (next && !motion.playing.value) {
      motion.play('execution')
      if (motion.playing.value) animatedJob = next
    }
  }

  return { playing: motion.playing, render }
}
