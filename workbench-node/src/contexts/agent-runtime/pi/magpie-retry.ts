// Installed only in the workbench bridge for local Magpie. Pi owns the retry
// count and backoff. Wait only for the remaining cooldown on its next request.
export function magpieRetryHook(retry: unknown): string {
  const settings = retry as { enabled?: unknown, maxAgentDelayMs?: unknown } | undefined
  if (settings?.enabled === false) return ''
  const cap = settings?.maxAgentDelayMs
  const maxWait = typeof cap === 'number' && Number.isSafeInteger(cap) ? Math.min(cap, 60_000) : 60_000
  if (maxWait <= 0) return ''
  return String.raw`
  let retryAt = 0;
  pi.on("message_end", ({ message }) => {
    if (message.role !== "assistant") return;
    retryAt = 0;
    if (message.stopReason !== "error" || typeof message.errorMessage !== "string") return;
    const hint = /overloaded: not asked again before ([01]\d|2[0-3]):([0-5]\d) UTC([+-](?:1[0-4]|\d))\b/i.exec(message.errorMessage);
    if (!hint) return;
    const now = Date.now();
    const local = now + Number(hint[3]) * 3600000;
    const minute = (Number(hint[1]) * 60 + Number(hint[2])) * 60000;
    // A clock without a date can cross midnight. Ignore stale or distant hints.
    const remaining = (minute - local % 86400000 + 86400000) % 86400000;
    if (remaining <= 60000) retryAt = now + Math.min(remaining, ${maxWait});
  });
  pi.on("before_provider_request", async (_event, ctx) => {
    const remaining = retryAt - Date.now();
    retryAt = 0;
    if (remaining > 0) {
      await sleep(remaining, undefined, { signal: ctx.signal }).catch(err => {
        if (err.name !== "AbortError") throw err;
      });
    }
  });
  `
}
