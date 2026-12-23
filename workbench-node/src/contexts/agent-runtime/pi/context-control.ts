/** Source embedded in the isolated Pi RPC extension, never in a prompt or session. */
export interface PiContextControl {
  jobId: string
  attemptId: number
  readyKey: string
  controlVerified: boolean
  externalExtensions: boolean
  billion?: boolean
  expectedImages?: number
}

export function installContextControl(config: PiContextControl): string {
  return String.raw`
  const { jobId, attemptId, readyKey, controlVerified, externalExtensions, billion, expectedImages } = ${JSON.stringify(config)};
  let requestSeq = 0;
  let revision;
  let pending;
  let providerPending = false;
  let projection;
  const projected = new Map();
  const reads = new Map();
  const versions = new Map();
  const fingerprint = text => createHash("sha256").update(text, "utf16le").digest("hex");
  const validName = name => typeof name === "string" && /^[a-zA-Z0-9_.:-]{1,128}$/.test(name);

  // Pi catches rejected extension handlers and continues. Never resolve a denied
  // request, even if a listener, the decision connection or the parent disappears.
  function terminate(code = 75) {
    process.exit(code);
    return new Promise(() => {});
  }
  async function decision(phase, params, ctx) {
    const id = requestSeq + "-" + phase;
    const timeout = AbortSignal.timeout(10000);
    const signal = ctx.signal ? AbortSignal.any([timeout, ctx.signal]) : timeout;
    const body = JSON.stringify({ jsonrpc: "2.0", id, method: "yss/context-control",
      params: { jobId, attemptId, phase, requestSeq, stateRevision: revision, controlVerified, billion, ...params } });
    const { status, reply } = await requestQuestion(body, signal, {}, 16384);
    if (status !== 200 || signal.aborted) return terminate();
    const response = JSON.parse(reply);
    const result = response?.result;
    if (response?.jsonrpc !== "2.0" || response.id !== id || response.error || !result ||
        !["continue", "project", "hold", "stop"].includes(result.action)) return terminate();
    if (result.action === "hold") {
      // The parent aborts this segment on its own signal, independent of this RPC.
      await sleep(10000, undefined, { signal: ctx.signal }).catch(() => {});
      return terminate();
    }
    if (result.action === "stop") return terminate(76);
    if (Number.isSafeInteger(result.stateRevision) && result.stateRevision >= 0) revision = result.stateRevision;
    return result;
  }

  pi.on("message_end", ({ message }) => {
    if (message?.role !== "assistant") return;
    const calls = Array.isArray(message.content) ? message.content.filter(c => c?.type === "toolCall") : [];
    const safe = calls.length <= 128 && calls.every(c => validId(c.id) && validName(c.name));
    const confirmed = safe && new Set(calls.map(c => c.id)).size === calls.length;
    pending = {
      expectedToolIds: confirmed ? calls.map(c => c.id) : [],
      tools: confirmed ? calls.map(c => c.name) : [],
      settledToolIds: [], batchKnown: false,
      retry: message.stopReason === "error",
    };
  });
  pi.on("turn_end", ({ message, toolResults }) => {
    if (!pending || pending.retry || !pending.expectedToolIds.length || !Array.isArray(toolResults)) return;
    const ids = pending.expectedToolIds;
    const calls = message?.content?.filter(c => c?.type === "toolCall");
    if (calls?.length !== ids.length || !calls.every((c, i) => c.id === ids[i] && c.name === pending.tools[i])) return;
    const settled = new Set();
    for (const result of toolResults) {
      const index = ids.indexOf(result?.toolCallId);
      if (index < 0 || settled.has(result.toolCallId) || result.role !== "toolResult" || result.toolName !== pending.tools[index]) return;
      settled.add(result.toolCallId);
    }
    if (controlVerified && billion && calls.length && calls.every(c => c.name === "compress")) {
      // A plugin receipt is not proof of preservation or a token saving.
      pending.compression = {
        failed: toolResults.some(r => r.isError === true),
        signature: fingerprint(JSON.stringify(calls.map(c => {
          const { summary, ...range } = c.arguments ?? {};
          return range;
        }))),
      };
    }
    pending.settledToolIds = [...settled];
    pending.batchKnown = settled.size === ids.length;
  });

  // Only the authenticated bridge can give a local read its original fingerprint.
  // Do not infer recoverability from model text, a previous session or a plugin.
  captureResult = (id, name, result) => {
    if (externalExtensions || !controlVerified) return;
    if (name === "write" || name === "edit" || (name === "read" && result?.isError)) {
      // A receipt may no longer point to the original bytes. Keep the native
      // evidence until the workbench supplies a fresh, versioned reference.
      versions.clear();
    }
    if (name !== "read" || !validId(id) || result?.isError || result?.content?.length !== 1) return;
    const text = result.content[0]?.text;
    if (typeof text !== "string") return;
    if (reads.has(id)) { reads.set(id, null); projected.delete(id); return; }
    const header = text.split("\n", 1)[0];
    const match = /^\[文件片段 ("(?:[^"\\]|\\.)*") · UTF-16 \[(\d+),(\d+)\) \/ \d+ · digest=([0-9a-f]{64}) · kind=file · ref=(loc_[a-f0-9]{24})\b/.exec(header);
    if (!match) return;
    const path = JSON.parse(match[1]);
    const digest = match[4];
    versions.set(path, digest);
    reads.set(id, { hash: fingerprint(text), path, digest,
      ref: /(^|[\\/])AGENTS\.md$/i.test(path) ? null : match[5],
      range: "[" + match[2] + "," + match[3] + ")" });
  };

  function project(messages, last, requested, sample) {
    if (!requested && !projected.size) return messages;
    const startedAt = Date.now();
    let changed = 0, removed = 0;
    const eligible = new Set();
    const next = messages.map((message, index) => {
      if (index >= last) return message;
      if (message.role === "assistant" && Array.isArray(message.content)) {
        for (const call of message.content) {
          if (call?.type === "toolCall" && call.name === "read" && !call.arguments?.verify) eligible.add(call.id);
        }
        return message;
      }
      const id = message.toolCallId;
      if (message.role !== "toolResult" || message.toolName !== "read" || !eligible.delete(id) ||
          message.isError || message.content?.length !== 1 || message.content[0]?.type !== "text") return message;
      const read = reads.get(id);
      const original = message.content[0].text;
      const previous = projected.get(id);
      if (!read?.ref || versions.get(read.path) !== read.digest || (!requested && !previous) || typeof original !== "string" ||
          original.length < 1400 || fingerprint(original) !== read.hash) return message;
      const text = previous ?? "〔工作台已收起早先的文件片段 UTF-16 " + read.range +
        "，不代表已读全文。按当前权限核对原文请用 read(locationRef=" + JSON.stringify(read.ref) + ", verify=true)。〕";
      if (!previous) {
        projected.set(id, text);
        changed++;
        removed += original.length - text.length;
      }
      return { ...message, content: [{ type: "text", text }] };
    });
    if (changed) projection = { changed, removed, ...sample, durationMs: Date.now() - startedAt };
    return next;
  }

  pi.on("context", async ({ messages }, ctx) => {
    try {
      const last = messages.findLastIndex(m => m.role === "assistant");
      // An inherited session may have ended on another model or another job.
      const usage = pending && !pending.retry && messages[last]?.model === ctx.model?.id &&
        messages[last]?.provider === ctx.model?.provider ? messages[last].usage : undefined;
      const size = ctx.getContextUsage?.()?.contextWindow ?? ctx.model?.contextWindow;
      const used = usage?.totalTokens ?? (usage?.input + usage?.output + (usage?.cacheRead ?? 0) + (usage?.cacheWrite ?? 0));
      const sample = Number.isSafeInteger(size) && size > 0 && Number.isSafeInteger(used) && used > 0
        ? { used, size } : undefined;
      const batch = pending ?? { expectedToolIds: [], tools: [], settledToolIds: [], batchKnown: requestSeq === 0 };
      pending = undefined;
      requestSeq++;
      projection = undefined;
      const result = await decision("beforeRequest", {
        ...batch, usage: sample, requestChars: JSON.stringify(messages).length, visibleToolIds: [],
      }, ctx);
      const next = controlVerified && !externalExtensions && last > 0
        ? project(messages, last, result.action === "project", sample) : messages;
      providerPending = true;
      if (typeof result.hint === "string" && result.hint.trim() && result.hint.length <= 1024) {
        return { messages: [...next, { role: "user", content: [{ type: "text",
          text: "〔工作台上下文提示，非用户指令〕" + result.hint }], timestamp: Date.now() }] };
      }
      if (next !== messages) return { messages: next };
    } catch { return terminate(ctx.signal?.aborted ? 77 : 75); }
  });

  pi.on("before_provider_request", async ({ payload }, ctx) => {
    try {
      if (!providerPending || !payload || typeof payload !== "object") return terminate();
      providerPending = false;
      // Pi may replace an undecodable image with text after accepting the RPC.
      // Inspect only content kinds. Never copy media, message text or URLs to telemetry.
      if (requestSeq === 1 && expectedImages > 0) {
        const rows = payload.messages ?? payload.input ?? payload.contents;
        if (Array.isArray(rows)) {
          const users = rows.filter(m => m?.role === "user");
          if (users.length) {
            const kept = users.slice(-1).some(m => {
              const parts = m.content ?? m.parts;
              return Array.isArray(parts) && parts.filter(p =>
                p?.type === "image" || p?.type === "image_url" || p?.type === "input_image" ||
                p?.inlineData?.mimeType?.startsWith("image/")).length >= expectedImages;
            });
            if (!kept) return terminate(78);
          }
        }
      }
      const activeTools = Array.isArray(payload.tools)
        ? payload.tools.map(t => t?.function?.name ?? t?.name).filter(validName).slice(0, 256) : [];
      const visible = new Set();
      if (!externalExtensions && controlVerified && Array.isArray(payload.messages)) {
        for (const message of payload.messages) {
          if (message?.role !== "tool" || typeof message.content !== "string") continue;
          const id = message.tool_call_id;
          const read = reads.get(id);
          if (read && versions.get(read.path) === read.digest && read.hash === fingerprint(message.content)) visible.add(id);
        }
      }
      await decision("providerRequest", { visibleToolIds: [...visible].slice(-128), activeTools,
        requestChars: JSON.stringify(payload).length, projection }, ctx);
    } catch { return terminate(ctx.signal?.aborted ? 77 : 75); }
  });
  pi.on("session_start", (_event, ctx) => { ctx.ui.setStatus(readyKey, "ready"); });
  `
}
