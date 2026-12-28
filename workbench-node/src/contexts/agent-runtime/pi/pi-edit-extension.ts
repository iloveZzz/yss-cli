import { installContextProjection } from './context-projection.js'
import { installContextControl, type PiContextControl } from './context-control.js'
import { homeWorkspaceDefinition, projectWikiDescription } from '../shared/file-tool-definitions.js'
import { skillInteractionToolSchema } from '../../../protocol/bot-skill-interaction.js'
import type { EditServerHandle } from '../shared/edit-server.js'

/** Generate a Pi extension module bridging workspace file tools and interactive Bot tools into `EditServer`. */
export function buildPiEditExtensionSource(
  port: number,
  token: string,
  options: {
    retryHook: string
    reviewSchema?: Record<string,unknown>
    control?: PiContextControl
    legacyProjection: boolean
    contextTools?: EditServerHandle['contextTools']
    searchFileTools?: boolean
    readOnly: boolean
    allowFileTools: boolean
    interactiveTools: boolean
    structuredInputTools?: boolean
    setupTools?: boolean
    verifierTools: boolean
    homeWorkspaceTools?: boolean
    workspaceFileTools?: boolean
    readonlyRetrievalTools?: boolean
    wordDocumentTools?: boolean
    cuaTools?: ReadonlyArray<{ name: string; description: string; inputSchema: Record<string, unknown> }>
    delegationTools?: ReadonlyArray<{ name: string; description: string; inputSchema: Record<string, unknown> }>
    subagentTools?: EditServerHandle['subagentTools']
    gitTools?: EditServerHandle['gitTools']
    ocrTools?: ReadonlyArray<{ name: string; description: string; inputSchema: Record<string, unknown> }>
  },
): string {
  const home = homeWorkspaceDefinition({ readOnly: options.readOnly, filesOnly: options.workspaceFileTools })
  const contextTools = options.control ? (options.contextTools ?? []).filter(t =>
    t.name === 'retrieve' || t.name === 'record_progress') : []
  return `import { Type } from "typebox";
import { createHash } from "node:crypto";
import { request } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";

const endpoint = "http://127.0.0.1:${port}/mcp";
const headers = {
  "Content-Type": "application/json",
  "Authorization": ${JSON.stringify(`Bearer ${token}`)}
};

let captureResult;
const validId = id => typeof id === "string" && /^[!-~]{1,128}$/.test(id);
function requestQuestion(body, signal, extraHeaders = {}, limit = Infinity) {
  // A human answer can take longer than fetch's response headers timeout.
  return new Promise((resolve, reject) => {
    const req = request(endpoint, { method: "POST", headers: { ...headers, ...extraHeaders }, signal, agent: false }, res => {
      let reply = "";
      res.setEncoding("utf8");
      res.on("data", chunk => {
        reply += chunk;
        if (reply.length > limit) res.destroy(new Error("Oversize control reply"));
      });
      res.once("error", reject);
      res.once("end", () => resolve({ status: res.statusCode, reply }));
    });
    req.once("error", reject);
    req.end(body);
  });
}

function toolError(text, code) {
  return { content: [{ type: "text", text }], isError: true, details: { yssErrorCode: code } };
}

async function callMcp(name, args, signal, longRunning = false, toolCallId = undefined) {
  const body = JSON.stringify({
    jsonrpc: "2.0",
    id: Date.now(),
    method: "tools/call",
    params: { name, arguments: args }
  });
  const callHeaders = validId(toolCallId) ? { "X-Yss-Tool-Call-Id": toolCallId } : {};
  try {
    let response;
    if (longRunning || name === "ask_bot_question" || name === "ask_structured_input" || name === "edit" || name === "write") {
      const { status, reply } = await requestQuestion(body, signal, callHeaders);
      if (status !== 200) return toolError("MCP HTTP " + status, "tool_unavailable");
      response = JSON.parse(reply);
    } else {
      const res = await fetch(endpoint, { method: "POST", headers: { ...headers, ...callHeaders }, body, signal });
      if (!res.ok) return toolError("MCP HTTP " + res.status, "tool_unavailable");
      response = await res.json();
    }
    if (response.error) return toolError(response.error.message || "MCP error", "tool_unavailable");
    const result = response.result;
    captureResult?.(toolCallId, name, result);
    if (result.isError) return { ...result, details: { yssErrorCode: result.structuredContent?.errorCode } };
    return result;
  } catch (error) {
    if (signal?.aborted) throw error;
    return toolError("工作台工具连接中断。", "tool_connection_lost");
  }
}

export default function yssEditBridge(pi) {
  ${options.retryHook}
  ${options.reviewSchema ? `
  pi.on("before_provider_request", ({payload}, ctx) => {
    const model=ctx.model;
    if (!model || !payload || typeof payload !== "object" ||
        !["openai","magpie"].includes(model.provider)) return;
    const format={name:"yss_precheck", strict:true, schema:${JSON.stringify(options.reviewSchema)}};
    if (model.api==="openai-completions" && Array.isArray(payload.messages) && !payload.response_format)
      return {...payload,response_format:{type:"json_schema",json_schema:format}};
    if (model.api==="openai-responses" && Array.isArray(payload.input) && !payload.text?.format)
      return {...payload,text:{...payload.text,format:{type:"json_schema",...format}}};
  });` : ''}
  ${options.control ? installContextControl(options.control) : options.legacyProjection ? installContextProjection : ''}
  ${options.allowFileTools ? `
  pi.registerTool({
    name: "list_files",
    label: "列出文件",
    description: "列出工作区允许读取范围内的普通文件路径（最多 200 条）。",
    parameters: Type.Object({ dir: Type.Optional(Type.String()), inventory: Type.Optional(Type.Boolean({description: "盘点规格时按清单逐份核对本版状态"})) }),
    async execute(_id, args, signal) { return callMcp("list_files", args, signal, false, _id); }
  });
  ${options.searchFileTools ? `
  pi.registerTool({
    name: "search_files",
    label: "搜索文件",
    description: "在允许读取的文件中精确查找单行文本。结果仅供定位，编辑前请用 read 核对原文。",
    parameters: Type.Object({ query: Type.String({ minLength: 1, maxLength: 256 }), dir: Type.Optional(Type.String()) }),
    async execute(_id, args, signal) { return callMcp("search_files", args, signal, false, _id); }
  });` : ''}
  pi.registerTool({
    name: "read",
    label: "读取文件",
    description: ${JSON.stringify('首次传 path。续读时原样传入上段的 offset 和完整 digest。' +
      (options.searchFileTools ? '可用 maxChars 限制读取长度。跳读单独传 locationRef，不传 offset、digest。确需核对原文时传 verify=true。' : ''))},
    parameters: Type.Object({
      path: ${options.searchFileTools ? 'Type.Optional(Type.String())' : 'Type.String()'},
      offset: Type.Optional(Type.Integer({ minimum: 0 })),
      digest: Type.Optional(Type.String({ pattern: "^[a-f0-9]{64}$" })),
      ${options.searchFileTools ? `
      locationRef: Type.Optional(Type.String()),
      maxChars: Type.Optional(Type.Integer({ minimum: 1, maximum: 524288 })),
      verify: Type.Optional(Type.Boolean()),` : ''}
    }),
    async execute(_id, args, signal) { return callMcp("read", args, signal, false, _id); }
  });${options.readOnly ? '' : `
  pi.registerTool({
    name: "edit",
    label: "编辑文件",
    description: "替换允许范围内工程文件中的唯一匹配文本。",
    parameters: Type.Object({ path: Type.String(), oldText: Type.String(), newText: Type.String() }),
    async execute(_id, args, signal) { return callMcp("edit", args, signal, false, _id); }
  });
  pi.registerTool({
    name: "write",
    label: "写入文件",
    description: "创建或写入允许范围内的工程文本文件。",
    parameters: Type.Object({ path: Type.String(), content: Type.String() }),
    async execute(_id, args, signal) { return callMcp("write", args, signal, false, _id); }
  });`}` : ''}
  ${options.interactiveTools ? `
  pi.registerTool({
    name: "ask_bot_question",
    label: "询问用户",
    description: "任务必须由用户决定时，在本轮询问并等待答复。可用自然语言给出建议和可选答复（最多 5 项）。",
    parameters: Type.Object({
      prompt: Type.String({ description: "需要用户回答的具体问题" }),
      reason: Type.String({ description: "这个决定如何影响原任务" }),
      options: Type.Optional(Type.Array(Type.String({ description: "一种可选答复" }), { maxItems: 5 })),
    }),
    async execute(_id, args, signal) { return callMcp("ask_bot_question", args, signal, false, _id); }
  });
  pi.registerTool({
    name: "update_plan",
    label: "更新计划",
    description: ${JSON.stringify('仅在复杂多步骤任务中汇报本轮实际步骤；简单单步任务无需调用；若调用失败请勿反复重试，直接继续主任务。每次提交完整字符串数组，每项可用 [进行中]/[已完成]/[待办] 前缀标明状态（如 ["[进行中] 读取目标页", "[待办] 验证删除功能"]）。')},
    parameters: Type.Object({
      steps: Type.Array(
        Type.String({ minLength: 1, maxLength: 512, description: "单步标题，支持 [进行中]/[已完成]/[待办] 或 [inProgress]/[completed]/[pending] 前缀，默认 pending" }),
        { minItems: 1, maxItems: 20 },
      ),
    }),
    async execute(_id, args, signal) { return callMcp("update_plan", args, signal, false, _id); }
  });` : ''}
  ${options.structuredInputTools ? `
  pi.registerTool({
    name: "ask_structured_input",
    label: "结构化收集卡",
    description: "发起结构化交互收集卡（choice 单/多选、form 最多 6 字段短表单、draft 可编辑草稿、confirm 简单确认）；严禁索取密码、私钥或凭据。",
    parameters: Type.Object({
      cardType: Type.Union([Type.Literal("choice"), Type.Literal("form"), Type.Literal("draft"), Type.Literal("confirm")]),
      title: Type.String(),
      reason: Type.Optional(Type.String()),
      interaction: Type.Optional(${JSON.stringify(skillInteractionToolSchema(options.allowFileTools))}),
      multiSelect: Type.Optional(Type.Boolean()),
      options: Type.Optional(Type.Array(Type.Object({ label: Type.String(), description: Type.Optional(Type.String()) }))),
      fields: Type.Optional(Type.Array(Type.Object({
        id: Type.String(),
        label: Type.String(),
        type: Type.Union([Type.Literal("text"), Type.Literal("textarea"), Type.Literal("select"), Type.Literal("date"), Type.Literal("multi"), Type.Literal("object")]),
        section: Type.Optional(Type.String()), previousValue: Type.Optional(Type.String()),
        visibleWhen: Type.Optional(Type.Object({field:Type.String(), equals:Type.String()})),
        required: Type.Optional(Type.Boolean()),
        placeholder: Type.Optional(Type.String()),
        options: Type.Optional(Type.Array(Type.String())),
        defaultValue: Type.Optional(Type.String()),
      }), { maxItems: 6 })),
      draftLabel: Type.Optional(Type.String()),
      draftContent: Type.Optional(Type.String()),
      confirmPreview: Type.Optional(Type.String()),
      confirmActions: Type.Optional(Type.Array(Type.String(), { minItems: 2, maxItems: 3 })),
    }),
    async execute(_id, args, signal) { return callMcp("ask_structured_input", args, signal, false, _id); }
  });` : ''}
  ${options.setupTools ? `
  pi.registerTool({
    name: "inspect_bot_setup",
    label: "盘点配置",
    description: "受控只读盘点当前工作台内置 Profile、就绪宿主模型、在用助手与频道（含稳定 ID）、文件夹与具权工程/已发现技能；不含私有记忆原文与凭据。",
    parameters: Type.Object({
      scope: Type.Optional(Type.Union([Type.Literal("overview"), Type.Literal("assistant"), Type.Literal("channel")])),
      id: Type.Optional(Type.String()),
      name: Type.Optional(Type.String()),
    }),
    async execute(_id, args, signal) { return callMcp("inspect_bot_setup", args, signal, false, _id); }
  });
  pi.registerTool({
    name: "propose_bot_setup",
    label: "提交配置提案",
    description: "提交声明式批量配置变更提案（最多 10 项：create_assistant/update_assistant/create_channel/update_channel/create_folder；严禁归档或删除）；已有对象用稳定 ID 引用，同批新建按名向前引用；服务端干跑校验通过后呈现提案卡供用户人工确认。",
    parameters: Type.Object({
      summary: Type.String(),
      operations: Type.Array(Type.Record(Type.String(), Type.Unknown()), { minItems: 1, maxItems: 10 }),
    }),
    async execute(_id, args, signal) { return callMcp("propose_bot_setup", args, signal, false, _id); }
  });` : ''}
  ${options.homeWorkspaceTools || options.workspaceFileTools ? `
  pi.registerTool({
    name: "home_workspace",
    label: "Home 工程与规格",
    description: ${JSON.stringify(home.description)},
    parameters: ${JSON.stringify(home.inputSchema)},
    async execute(_id, args, signal) { return callMcp("home_workspace", args, signal, args.action === "select" || args.action === "run", _id); }
  });` : ''}
  ${options.verifierTools ? `
  pi.registerTool({
    name: "run_verifier",
    label: "运行受控验证",
    description: "运行当前 Mandate 已锁定的受控验证项（在隔离沙箱与凭据剥离环境下执行），返回退出码与日志摘要。",
    parameters: Type.Object({
      verifierId: Type.String({ description: "当前 Mandate 锁定的验证项 ID" }),
      target: Type.Optional(Type.String({ description: "可选结构化测试目标筛选参数" })),
    }),
    async execute(_id, args, signal) { return callMcp("run_verifier", args, signal, false, _id); }
  });` : ''}
  ${options.readonlyRetrievalTools ? `
  pi.registerTool({
    name: "search_memory_and_history",
    label: "检索历史与记忆",
    description: "在当前会话合法权限作用域内只读检索历史问答、情景日志、已确认记忆/项目事实与交付验收摘要。",
    parameters: Type.Object({
      query: Type.Optional(Type.String({ description: "中英文关键词或多词空格交集检索词" })),
      scope: Type.Optional(Type.String({ description: "可选类型过滤" })),
      since: Type.Optional(Type.String({ description: "可选 ISO 起始时间" })),
      cursor: Type.Optional(Type.String({ description: "可选本会话翻页游标（15 分钟有效）" })),
    }),
    async execute(_id, args, signal) { return callMcp("search_memory_and_history", args, signal, true, _id); }
  });
  pi.registerTool({
    name: "read_project_wiki",
    label: "读取项目 Wiki",
    description: ${JSON.stringify(projectWikiDescription)},
    parameters: Type.Object({
      action: Type.Union([Type.Literal("list"), Type.Literal("search"), Type.Literal("read")]),
      target: Type.Optional(Type.Union([Type.Literal("project"), Type.Literal("home")])),
      path: Type.Optional(Type.String()),
      query: Type.Optional(Type.String()),
    }),
    async execute(_id, args, signal) { return callMcp("read_project_wiki", args, signal, false, _id); }
  });
  pi.registerTool({
    name: "read_skill",
    label: "读取启用技能",
    description: "读取已启用或本轮手选的技能正文及其允许的引用。",
    parameters: Type.Object({
      skillId: Type.String({ description: "本轮索引中的完整技能 ID。用 @index/1 分页查阅本轮可读 ID，按 next 续查。" }),
      reference: Type.Optional(Type.String({ description: "正文声明的 references/ 下 Markdown 相对路径。仅可读取该技能当前绑定来源中已校验的文档。" })),
    }),
    async execute(_id, args, signal) { return callMcp("read_skill", args, signal, false, _id); }
  });` : ''}
  ${options.wordDocumentTools ? `
  pi.registerTool({
    name: "read_word_document",
    label: "读取 Word 文档",
    description: "受控只读解析工作区、本轮下载目录或本轮暂存目录内的 Word (.docx) 文档，将标题、段落、表格、页眉页脚、批注与 {{占位符}} 提取为结构化 Markdown 供分析。",
    parameters: Type.Object({
      path: Type.String({ description: "工程工作区相对路径，或本轮下载/暂存目录内的 .docx 绝对路径" }),
      max_chars: Type.Optional(Type.Integer({ minimum: 1000, maximum: 60000, description: "可选最大返回字符数（默认 16000）" })),
      include_headers_footers: Type.Optional(Type.Boolean({ description: "是否包含页眉页脚（默认 true）" })),
      include_comments: Type.Optional(Type.Boolean({ description: "是否包含文档批注（默认 true）" })),
    }),
    async execute(_id, args, signal) { return callMcp("read_word_document", args, signal, false, _id); }
  });
  pi.registerTool({
    name: "write_word_document",
    label: "生成 Word 文档",
    description: ${JSON.stringify('基于 .docx 模板（保留原样式/页眉页脚/表格，按段落替换 {{占位符}} 或追加 Markdown 内容）或从零生成标准 Word (.docx) 文档。支持写入工作区（output_target:"workspace"）或本轮隔离暂存目录（output_target:"staging"，可直接传给 cua_browser_set_input_files 上传且轮次结束自动清理）。')},
    parameters: Type.Object({
      output_path: Type.String({ description: "输出文件名（staging 如 report.docx）或工作区相对路径（workspace 如 docs/report.docx）" }),
      output_target: Type.Optional(Type.Union([Type.Literal("staging"), Type.Literal("workspace")])),
      template_path: Type.Optional(Type.String({ description: "可选源 .docx 模板路径（来自工作区或本轮下载目录）" })),
      replacements_json: Type.Optional(Type.String({ description: ${JSON.stringify('可选占位符替换映射 JSON 字符串，如 {"{{客户名称}}":"测试医院"}')} })),
      content_markdown: Type.Optional(Type.String({ description: "从零生成时的 Markdown 正文（支持 # 标题、列表与 | 表格 |）" })),
      append_markdown: Type.Optional(Type.String({ description: "基于模板时在文末追加的 Markdown 内容" })),
      title: Type.Optional(Type.String({ description: "从零生成时的文档标题元数据" })),
    }),
    async execute(_id, args, signal) { return callMcp("write_word_document", args, signal, true, _id); }
  });` : ''}
  ${options.cuaTools?.length ? options.cuaTools.map(tool => `
  pi.registerTool({
    name: ${JSON.stringify(tool.name)},
    label: ${JSON.stringify(`桌面控制 · ${tool.name}`)},
    description: ${JSON.stringify(tool.description)},
    parameters: ${JSON.stringify(
      tool.inputSchema && typeof tool.inputSchema === 'object'
        ? tool.inputSchema
        : { type: 'object', properties: {}, additionalProperties: true },
    )},
    async execute(toolCallId, args, signal) { return callMcp(${JSON.stringify(tool.name)}, args ?? {}, signal, true, toolCallId); }
  });`).join('\n') : ''}
  ${[...contextTools.map(t => ({ t, label: t.name === 'retrieve' ? '取回原文' : '记录工作进度', lr: false })),
      ...(options.subagentTools ?? []).map(t => ({ t, label: '只读子代理', lr: true })), ...(options.delegationTools ?? []).map(t => ({ t, label: t.name === 'channel_home' ? '频道工程' : `跨 Bot 委派 · ${t.name}`, lr: true })), ...(options.gitTools ?? []).map(t => ({ t, label: '话题 Git · ' + t.name, lr: t.name === 'git_commit' || t.name === 'git_push' })), ...(options.ocrTools ?? []).map(t => ({ t, label: `只读代码审查 · ${t.name}`, lr: t.name === 'ocr_review' }))].map(({ t, label, lr }) => `
  pi.registerTool({
    name: ${JSON.stringify(t.name)}, label: ${JSON.stringify(label)}, description: ${JSON.stringify(t.description)},
    parameters: ${JSON.stringify(t.inputSchema && typeof t.inputSchema === 'object' ? t.inputSchema : { type: 'object', properties: {}, additionalProperties: true })},
    async execute(toolCallId, args, signal) { return callMcp(${JSON.stringify(t.name)}, args ?? {}, signal, ${lr}, toolCallId); }
  });`).join('\n')}
}
`
}
