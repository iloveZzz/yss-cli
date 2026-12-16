/**
 * Runs inside the per-turn Pi bridge. Only project the outgoing request.
 * Never touch the native session, tool arguments, current results or human answers.
 */
export const installContextProjection = String.raw`
  const projected = new Map();
  if (typeof pi.on === "function") pi.on("context", async (event, ctx) => {
    const messages = event.messages;
    const last = messages.findLastIndex(m => m.role === "assistant");
    if (last < 0) return;
    const usage = messages[last].usage;
    const size = ctx.getContextUsage?.()?.contextWindow;
    const used = usage?.totalTokens ?? (usage?.input + usage?.output + (usage?.cacheRead ?? 0) + (usage?.cacheWrite ?? 0));
    const ratio = Number.isFinite(size) && size > 0 && Number.isFinite(used) ? used / size : 0;
    if (ratio < 0.7 && !projected.size) return;
    const eligible = new Map();
    const calls = new Set();
    let changed = 0;
    let removed = 0;
    let applied = false;
    const next = messages.map((message, index) => {
      if (index >= last) return message;
      if (message.role === "assistant" && Array.isArray(message.content)) {
        for (const call of message.content) {
          if (call.type !== "toolCall" || !call.id) continue;
          calls.add(call.id);
          const args = call.arguments || {};
          const action = call.name === "home_workspace" ? args.action : call.name;
          // A compact inventory contains decisions and versioned gaps, not replaceable raw output.
          if (args.inventory === true) continue;
          if (["read", "list_files", "git_diff", "git_status"].includes(call.name) ||
              (call.name === "home_workspace" && ["list", "search", "read"].includes(action))) {
            if (!/(^|\/)AGENTS\.md$/.test(args.path ?? "")) eligible.set(call.id, action);
          }
        }
        return message;
      }
      const id = message.toolCallId;
      if (message.role !== "toolResult" || !calls.delete(id) || !eligible.has(id) || message.isError ||
          message.content?.length !== 1 || message.content[0].type !== "text") return message;
      const original = message.content[0].text;
      if (typeof original !== "string") return message;
      const previous = projected.get(id);
      if (!previous && (ratio < 0.7 || original.length <= (ratio < 0.8 ? 4000 : 1400))) return message;
      const header = original.startsWith("[文件片段 ") ? original.split("\n", 1)[0].slice(0, 480) + "\n" : "";
      const text = previous ?? header + "〔工作台已收起早先的 " + eligible.get(id) + " 返回，共 " + original.length +
        " 字符。仅保留原调用定位，不代表已读全文。需要时按当前权限和原版本重查，不重放写入。〕";
      if (!previous) {
        projected.set(id, text);
        changed++;
        removed += original.length - text.length;
      }
      applied = true;
      return { ...message, content: [{ type: "text", text }] };
    });
    if (!applied) return;
    if (changed) {
      await requestQuestion(JSON.stringify({ jsonrpc: "2.0", method: "notifications/yss/context-reduced",
        params: { changed, removed, used, size } }), AbortSignal.timeout(1000)).catch(() => {});
    }
    return { messages: next };
  });
`
