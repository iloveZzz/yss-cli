import type { ModelRow } from '../../store.js'

// Recheck old records too. A failed job may already have changed the target,
// and dismissing or manually closing a reminder does not establish rollback.
export function engineeringNeedsReview(job: ModelRow) {
  const fault = job.error as ModelRow | undefined
  const context = fault?.context as ModelRow | undefined
  const result = job.result as ModelRow | undefined
  const transaction = result?.transaction as ModelRow | undefined
  return job.status === 'recoveryRequired' || job.resolvedRecoveryAt !== undefined ||
    ((job.status === 'failed' || job.status === 'canceled') && result != null) ||
    fault?.code === 'RECOVERY_REQUIRED' || fault?.code === 'ENGINEERING_RESULT_UNKNOWN' ||
    context?.transaction === 'committed' || context?.cleanup === 'pending' ||
    context?.phase === 'published' || (context?.renameApplied === 'true' && context.rollback !== 'rolled-back') ||
    result?.cleanup === 'pending' || transaction?.cleanup === 'pending'
}
