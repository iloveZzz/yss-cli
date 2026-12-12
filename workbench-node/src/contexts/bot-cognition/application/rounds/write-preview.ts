// Only the waiting round owns the preview. Never copy source bytes to the job
// ledger, an event, a push payload, or a URL.
const previews = new Map<string, { job: string; patch: string }>()
export function pendingPatch(job: string, id: string) {
  const entry = previews.get(id)
  return entry?.job === job ? entry.patch : undefined
}
export function retainPatch(job: string, id: string, patch?: string) {
  if (patch) previews.set(id, { job, patch })
  return () => { previews.delete(id) }
}
