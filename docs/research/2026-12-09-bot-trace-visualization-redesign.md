# YSS Workbench Bot「执行追踪」可视化重设计调研报告

- **日期**：2026-12-09
- **范围**：`/Users/zhudaoming/Projects/yss-cli`（前端 `ui/` 与节点服务 `workbench-node/`）现有 Bot「执行追踪」现状与根因诊断、Google 与社区追踪可视化标杆比较、经两轮 `/grilling` 收口的产品取舍结论，以及覆盖**能力、信息、交互、动效**四维度的重设计建议蓝图。
- **读者**：产品设计与研发团队，用于支撑下一阶段 `/yss-build-spec`、`/yss-design-ui` 及前后端协同实现。
- **证据纪律**：正文严格区分**已核实事实**、**历史约束与反向证据**、**推断与建议**和**未知/通道限制**；不将竞品功能默认等同于本项目需求，不宣称未执行验证的收益。

---

## 1. 核心结论与待支撑决定

当前 YSS Workbench 的「执行追踪」弹窗（`BotTraceDialog.vue`）处于**信息密度失衡、样式变量作用域断层、错误提取失真、以及后端已有遥测未打通**的四重瓶颈。直接修补零散样式无法支撑复杂多步 Bot 轮次的排障体验；但全量照搬重型分布式 APM 或新增原始 Payload 全量持久化也会带来存储与脱敏风险。

结合本次事实调研与两轮澄清（见第 5 节决策摘要），推荐的重设计方向为：

1. **前后端协同增量增强（非纯前端补丁、非全量 OTel 重写）**：前端全面重构交互与信息架构；`workbench-node` 补齐 Pi 宿主 `piUsage` 落盘、将 SQLite `job_events` 中**已持久采集**的思考过程、工具元数据、审批/输入等待和配置信息接入 `/trace`，并修复 `extractPiToolError` 截断为 `{` 的根因。
2. **双栏工作区级大模态（可切换全屏）**：保留从 `BotRoundCard` 进入的模态路径，重构为「顶部精简指标与注入摘要 + 左侧交互式时间轴瀑布与 Minimap + 右侧固定 Inspector 检查器」双栏布局（对标 Langfuse Trace Detail 与 Chrome DevTools）。
3. **聚焦排障高频场景，克制范围**：优先做实**上下文注入透明化收口**与**分型富结构 Inspector**（模型、思考、工具、等待、Home 命令、错误诊断），**暂缓**执行拓扑图（Agent Graph）、对话轨迹视图（Trajectory）与跨轮 Run Diff / OTel 导出。
4. **双宿主能力自适应 + 结构化脱敏 + Material 3 Standard 动效**：遵循 `DESIGN.md` 与 `motion.css`（130–300ms、无过冲、完整降级动效），按 Pi / DSH 实际能力自适应显隐指标以消除整排「未上报」噪音，在 FR-15 安全护栏下提供可展开、可复制的结构化脱敏诊断信息。

---

## 2. 现有实现事实与问题根因（已核实事实）

### 2.1 当前组件与技术栈基线

| 维度 | 已核实事实与定位 |
| --- | --- |
| 核心弹窗组件 | `yss-cli/ui/src/views/Bots/components/BotTraceDialog.vue`（237 行），由 `BotRoundCard.vue`（L21, L220–298, L340–353, L402, L473, L535–536）通过 `defineAsyncComponent` 懒加载，经 A2UI 1.0 `openTrace` 动作触发（`schemas/bot-round.ts:66,88,163`）。 |
| 样式文件 | `yss-cli/ui/src/views/Bots/workspace.css:725-786`（无 scoped style，由 `Bots/index.vue:58-59` 引入）。 |
| 前端技术栈 | Vue 3.5.40、TypeScript 5.9.3、Tailwind CSS v4.3.3、`reka-ui` 2.11.0（shadcn-vue）、`@vueuse/core` 15.0.0、`@lucide/vue` 1.28.0；已安装但尚未用于追踪组件的可视化/高亮库包括 `@unovis/vue` 1.8.1、`shiki` 4.6.0、`markdown-it` 15.0.3、`mermaid` 12.3.0。 |
| 已有但未复用原语 | `ui/src/components/ui/trace/*`（7 个组件）目前仅服务主对话流内折叠步骤（`ConversationTool.vue`、`ConversationReasoning.vue`、`PiPlan.vue`），未被 `BotTraceDialog.vue` 复用。 |
| 数据获取与实时性 | `GET /api/bots/:id/rounds/:job/trace`（`workbench-node/src/transport/http/routes/bots-deliveries.ts:169-171`），由 `buildBotRoundTrace`（`workbench-node/src/contexts/bot-cognition/application/local-bot-trace.ts:8-305`）顺序重放 SQLite `job_events` 构建。运行中经 `/api/jobs/:id/events` NDJSON 触发 **320ms 防抖全量重拉 `/trace`**（`BotRoundCard.vue:220-297`），非增量推送。 |

### 2.2 截图可见缺陷的精确代码根因

对照当前运行截图（执行追踪弹窗，32.6 秒、7 次模型调用、10 次工具调用、3 次错误），4 类显性缺陷均已定位到确切代码行：

1. **表头「步骤 / 只看失败」与首行重叠，边框及 25% 网格线全部消失**
   - **根因**：`ui/src/views/PiWorkspace/workspace.css:1-13` 仅在 `.pi-workspace, .pi-sheet, .pi-review-dialog` 下定义了 `--muted`、`--border`、`--muted-foreground`；全局 `ui/src/styles/theme.css:1-22` 在 `@theme inline` 定义的是 `--color-muted`、`--color-border`、`--color-muted-foreground`，`:root` 不存在 `--muted` 与 `--border`。
   - `ui/src/components/ui/dialog/DialogContent.vue:30-32` 使用 `<DialogPortal>` 将 `.bot-trace-dialog` 挂载至 `<body>` 顶层（脱离 `.pi-workspace` 作用域），且 `.bot-trace-dialog` 未加入变量作用域选择器。
   - **后果**：`.bot-trace-axis`（`Bots/workspace.css:734`）的 `background: var(--muted)` 失效回退为透明，配合 `position: sticky; top: 0; z-index: 2` 滚动时与步骤行文字直接重叠；`.bot-trace-detail` 背景透明；所有 `var(--border)` 分隔线与 `.bot-trace-lane`（`L742`）的 25% 时间轴竖线网格全部不可见。
   - **次生布局挤压**：`.bot-trace-dialog`（`L725`）写死 4 行 `grid-template-rows: auto auto minmax(0, 1fr) auto`，当顶部错误提示条（`BotTraceDialog.vue:135`）出现时子元素变为 5 个；且 2026-12-08 新增的上下文注入与受控只读检索信息块直接插入 `.bot-trace-stats-wrap`，大幅拉高顶部区域并挤压 `.bot-trace-list`（`max-height: 59dvh`）。

2. **左侧步骤长标题多行折行并挤压右侧时间列（如「15.9 / 秒 / 171 / 毫秒」）**
   - **根因**：`BotTraceDialog.vue:195-200` 与 `Bots/workspace.css:739-741` 中，`.bot-trace-step` 设置了 `white-space: normal` 且被子元素继承；`.bot-trace-step-label` 内的左侧标题 `<span>` 缺少 `min-w-0 flex-1` 与单/双行截断策略，右侧时间 `<span class="text-right">` 缺少 `shrink-0 whitespace-nowrap`。当 `pi-runtime.ts:94-224` 拼接的长路径/命令标题进入左列（`minmax(245px, 36%)`）时，时间数值被挤压强制换行。

3. **展开错误步骤仅显示单个 `{` 字符**
   - **根因**：`workbench-node/src/contexts/bot-cognition/application/home-workspace.ts:397,400` 在命令退出码非 0 时返回 `{ text: JSON.stringify(result, null, 2), isError: true }`；随后 `workbench-node/src/contexts/agent-runtime/pi/pi-runtime.ts:1659` 调用 `extractPiToolError`（`L226-244`），第 230 行执行 `value.split(/\r?\n/).map(item => item.trim()).find(Boolean)`，机械提取第一行非空文本——对 pretty-printed JSON 而言，第一行恰好是 `{`。该 `{` 经 `piTool` 入库后，不仅导致详情区只显示 `{`，还污染了重复失败聚合项 `repeatedFailures`。

4. **交互反馈缺失与低效展示**
   - 「只看失败」按钮（`BotTraceDialog.vue:183`）仅绑定 `aria-pressed="failedOnly"`，但 `workspace.css` 缺少 `[aria-pressed="true"]` 激活态样式，用户无法分辨当前是否处于筛选态。
   - 点击正常完成步骤展开后，仅重复输出 `<p>{{ row.error || row.state }}</p>`（即「已完成」三个字），无任何额外诊断价值。
   - 700px–719px 视口宽度区间存在断点错位：`main.css:59` 在 `<720px` 强制 `[data-slot='button'] { height: 44px; }`，而 `workspace.css:771` 仅在 `<700px` 调整 trace 行样式，可能压扁多行步骤按钮。

### 2.3 后端遥测三层数据缺口（已核实事实）

```mermaid
flowchart LR
    subgraph Runtime["运行时事件采集 (Pi / DSH)"]
        R1["Pi msg.usage (未发射 piUsage)"]
        R2["piReasoning / piTool 元数据 / acpConfiguration"]
        R3["home-workspace JSON 错误 -> 截断为 {"]
        R4["DSH ACP (总耗时 + contextUsage)"]
    end

    subgraph Storage["SQLite job_events & /trace 聚合"]
        S1["已落盘但 /trace 未抽取"]
        S2["/trace 已返回但 UI 未展示"]
        S3["/trace 已返回且 UI 已展示"]
    end

    subgraph UI["BotTraceDialog.vue"]
        U1["7 项统计 (费用/Token/缓存恒为未上报)"]
        U2["顶栏堆叠上下文注入 & 只读工具"]
        U3["扁平时间轴 + 单行纯文本展开"]
    end

    R1 -. "链路断裂" .-> U1
    R2 --> S1
    R3 --> S3
    R4 --> S2
    S2 -. "前端未消费" .-> U3
    S3 --> U2
    S3 --> U3
```

| 缺口层级 | 具体字段 / 事件 | 权威来源位置 | 影响 |
| --- | --- | --- | --- |
| **层级 A：`/trace` 已返回，前端未展示** | `contextUsage`（`used`/`size`/`ratio`）、`model`（`provider`/`id`）、`homeCommands`（`argv`/`code`/`output`/`at`）、`contextInjection.hasHandoffSummary`、`readOnlyToolCalls[].at`、`plan`、`questions`、`job.bot`（宿主/权限模式/工程） | `local-bot-trace.ts:143-151, 202-247, 288-304`；`ui/src/services/workbench-bots.ts:232-271` | 前端无需改接口即可立即补全模型身份、上下文窗口水位、Home 命令执行记录与只读检索时间锚点。 |
| **层级 B：SQLite `job_events` 已落盘，`/trace` 未提取** | `piReasoning`（思考过程 delta 与完成态）、`piTool` 的 `source`（`workbench\|builtin\|extension`）/`durationMs`/`operation`/`displayPath`/`message`/`errorCode`、`acpConfiguration`（`host`/`version`/`thinkingLevel`/`readOnly`/`sandboxMode`/`extensionPolicy`）、`agentFileRead`/`Written`/`WriteFailed`、`bot/askStructuredInput` 与 `bot/requestWrite` 审批等待、`piExtensionUiNotice`/`Blocked`、`homeProjectSelected`/`Restored` | `pi-runtime.ts:1512-1673`；`dsh-acp.ts:1442-1461`；`local-bot-rounds.ts:1316-2182`；`home-workspace.ts:278-333` | 只需扩展 `buildBotRoundTrace` 聚合逻辑，即可解锁思考轨迹、完整人工等待区间（含结构化输入与写审批）、工具来源分类和运行时安全环境信息，**且历史轮次也可回溯生效**。 |
| **层级 C：运行期当前未落盘或宿主协议受限** | ① **费用/Token/缓存恒为「未上报」**：`workbench-node` 迁出旧 Rust 实现后全仓从未发射 `piUsage`（尽管 `pi-runtime.ts:1565-1581` 在 `message_end` 已拿到 `totalTokens`/`input`/`output`/`cacheRead`/`cacheWrite`）；② **错误提取截断**：`extractPiToolError` 仅截首行且未保留结构化摘要；③ **DSH 协议限制**：`dsh-acp.ts:1487-1657` 仅返回整轮 1 次 `botModelCall`、`acpContextUsage` 与最小工具状态（无独立输出 token、无费用/缓存、无工具参数摘要与错误原文）；④ **无父子 Span/Subagent 树**。 | `pi-runtime.ts:226-244, 1565-1581`；`dsh-acp.ts:1487-1657`；旧 Rust 对照 `src/workbench/pi/mod.rs:944-946` | 必须修复 `piUsage` 发射与 `extractPiToolError` 逻辑；对 DSH 宿主协议限制需通过前端「能力自适应降级」消化。 |

### 2.4 历史动机与不可破坏的业务护栏（已核实事实）

追溯 Git 历史与历史规格文档，现役设计中存在 3 项明确业务护栏，重构必须承接而不能无意删除：

1. **只读与脱敏安全护栏（FR-15，2026-12-03，`86fb547`）**：`docs/spec/2026-12-02-workbench-bots/2026-12-02-workbench-bots-spec.md` 规定追踪页仅用于只读诊断，公开摘要与错误提示须去除凭据与敏感参数；同时保留「未上报 / 已保留部分记录 / 结果待核对」容错语义，兼容旧轮与中断轮。
2. **上下文注入透明化与宿主压缩防线（FR-01.4 / FR-02 / FR-04.2，2026-12-08，`2bccedd`）**：`docs/spec/2026-12-08-bot-context-and-memory-evolution/2026-12-08-bot-context-and-memory-evolution-spec.md` 要求暴露冷启动/原生续接状态、`coldRebuildReason`、6 类注入计数、`deltaSummary`、`topicHitReasons`、宿主压缩告警（`hostCompacted`）以及受控只读检索工具（`search_memory_and_history`/`read_project_wiki`/`read_skill`）的命中与 403 拒访审计。**问题不在内容多余，而在当前粗暴平铺在顶栏导致空间挤压**。
3. **统一设计系统与无障碍约束（`DESIGN.md` & `motion.css`）**：亮色 `YSS Tesla Light` 体系（主色 `#3e6ae1`、错误 `#bf2626`/`#feeaea`、警告 `#805500`/`#fff7e8`、成功 `#2d7a10`/`#eefae7`）；普通文本对比度 `>= 4.5:1`，图形线索 `>= 3:1`；数字必须 `tabular-nums` 右对齐；状态不得仅靠颜色编码；需完整支持键盘导航、焦点陷阱、Escape 关闭、`prefers-reduced-motion` 与 `prefers-reduced-transparency`。

---

## 3. Google 与社区追踪可视化标杆调研

调研截至日期 **2026-12-09**，围绕同一用户任务——**「单轮多步 AI Bot/Agent 执行的实时观察、耗时瓶颈定位、错误归因与上下文/工具调用审查」**——横向比较 Google 官方生态与开源/商业社区主流实践。

### 3.1 标杆能力对照矩阵

| 参考对象（来源） | 承载与布局范式 | 时间轴 / 视图能力 | 详情检查器（Inspector） | 实时态与回放 | 动效与交互亮点 | 对 YSS 的直接借鉴与代价 |
| --- | --- | --- | --- | --- | --- | --- |
| **Google ADK Web**（`google/adk-web`、`adk.dev`） | 与对话并列的右侧多 Tab 面板（Events / Trace / State / Artifacts）+ 底部详情栏 | OTel 语义瀑布时间轴；ADK 2.0 支持容器节点（Sequential/Parallel/Loop）与 State Diff、拓扑图实时高亮 | 展示不可变 Event 流、`functionCall`/`functionResponse`、原始请求与状态变更 | SSE/WebSocket 实时流式高亮执行路径；侧重事件回溯，无媒体式倍速播放器 | 节点执行期实时高亮、对话事件与 Trace 双向锚定 | **借鉴**：事件驱动结构化分型（LLM/Tool/State/Error）、运行期高亮；**代价**：常驻分屏挤压主对话区（本次 Q2 明确暂不采用常驻停靠）。 |
| **Google Cloud Trace / Vertex AI Agent Engine**（`cloud.google.com`） | 全屏控制台工作区（顶部汇总 + 中部瀑布甘特 + 右侧属性抽屉） | 严格遵循 OTel GenAI 语义的层级 Span 树与甘特瀑布；重点识别循环暴走与延迟瓶颈 | 自动归类系统/用户提示、模型参数、Token 用量与错误事件 | 生产事后分析为主，非流式动画 | 克制、高信息密度、数值对齐严谨 | **借鉴**：OTel GenAI 指标语义（输入/输出/缓存读写/思考 Token 分离，避免缓存重复计入总 Token）；**代价**：云控制台偏重运维态，缺少本地交互回放温度。 |
| **Firebase Genkit Developer UI**（`genkit.dev`） | 独立本地开发页，左 Span 树/瀑布 + 右 Inspector 双栏 | Flow → Sub-flow → Retriever → Model → Tool 层级时间轴 | 分 Tab 展示 Input/Output 格式化 JSON、Token、延迟、状态码 | 本地零配置直连查看历史与实时运行 | 简洁直观、开箱即用 | **借鉴**：本地工作台双栏信息密度平衡，Inspector 以 Input/Output/Metadata 分区降低视觉噪音。 |
| **Perfetto UI & Chrome DevTools Performance**（`perfetto.dev`、`developer.chrome.com`） | 全屏/大面板，顶部全局 Minimap + 中部泳道瀑布 + 底部/右侧检查器 | **顶部 Minimap 缩略图刷选缩放**、标尺区间框选（$\Delta t$ 局部耗时统计）、悬停跨轨垂直时间标线（Scrubbing）、非匹配项降暗保上下文（Outlier Dimming） | 选中任意切片即显示自耗时 vs 总耗时、调用归属与关联事件 | 静态分析与实时录制均支持 | 60fps 游标联动、关键路径高亮、键盘快捷键导航（`/` 搜索、`W/A/S/D` 或方向键） | **借鉴**：**Minimap 时间窗刷选 + 悬停同步竖线 + 搜索高亮降暗（不破坏时间上下文） + 区间耗时统计**，直接解决当前 32.6 秒里 171ms 工具条小到点不中的痛点！ |
| **Google Material Design 3 Motion**（`m3.material.io`） | 通用动效体系 | Standard（精密工具、无过冲）与 Expressive（弹簧表现力）双方案；拆分 Spatial（350–750ms）与 Effects（150–300ms）令牌 | 容器展开、状态切换平滑过渡、Skeleton 占位防抖动 | 强调渐进呈现与筛选状态平滑迁移 | 强制要求 `prefers-reduced-motion` 自动退化为透明度淡入淡出 | **借鉴**：采用 **Standard** 方案并与 `motion.css`（130/210/300ms、`cubic-bezier(.16,1,.3,1)`）对齐，保证工具专业感与零晕动症。 |
| **Langfuse**（`langfuse.com`） | 全屏双栏（左 Tree/Timeline/Agent Graph + 右 Observation Inspector） | Tree / Timeline / Agent Graph / Trace Log 四视图；聚合模式折叠重复循环（如 `llm.chat (3/3)`） | 展示格式化/Raw 切换、Token & 费用明细、Tool Call 卡片、Metadata 标签与全文搜索 | 事后查看为主，近实时刷新 | 现代高精致度 UI、单节点耗时占比条、极佳的 JSON/Markdown 预览排版 | **借鉴**：左列「紧凑树/步骤清单 + 迷你耗时占比 + 右侧富结构 Observation Inspector」是当前社区体验天花板；重复失败/循环的聚合折叠值得沿用并升级。 |
| **LangSmith**（`langchain.com`） | 左 Run Tree 瀑布 + 右分栏 Inspector | 瀑布图 + 关键路径识别 + Trajectory（对话流）/ Details 切换 + Run Diff 对比 | **Token 细分悬浮卡**（Input 含缓存读、Output 含思考 Token）、Tool Call 状态区分（成功/工具错误/超时/策略拦截） | 支持运行中增量刷新 | 清晰区分策略拦截（Policy Block）与工具报错 | **借鉴**：受控只读检索 403 拒访与命令报错可借鉴其「策略拦截 vs 执行错误」双语义标签；Token 悬浮拆解卡（输入/输出/缓存读/写）。 |
| **Arize Phoenix & Pydantic Logfire**（`arize.com`、`pydantic.dev`） | 双栏瀑布与实时流列表 | OTel / OpenInference 原生瀑布；Logfire 提供 **Live View 实时流式瀑布** | 结构化异常栈、SQL/过滤查询、Token 与耗时实时跳动 | **Logfire Live View** 实时看到运行中的 Span 正在拉长并捕捉卡死循环 | 运行态条带实时生长（Live Growth Bar）与即时错误标红 | **借鉴**：运行中步骤的「生长态瀑布条 + 柔和脉动指示 + 自动跟随开关（Auto-follow）」大幅提升等待期掌控感。 |
| **OpenHands / SWE-agent / Devin**（开源与商业 Coding Agent） | 轨迹播放器 + 终端/文件变更同步 | 思考（Thought）→ 动作（Action/Tool）→ 观察（Observation）三段式步进回放 | 结合命令输出、文件 Diff、退出码与失败因果链 | 强交互式时间轴回放（步进、倍速、键盘前进/后退） | 播放时高亮当前激活步骤并自动同步右侧详情检查器 | **借鉴**：保留并升华 YSS 独有的**时间回放能力**——将当前只动进度条的「空回放」升级为「播放/拖拽时自动聚焦当前活动步骤 + 右侧 Inspector 随时间联动预览」。 |

### 3.2 反向证据与避坑信号

1. **避免大而全的多视图堆砌**：Langfuse / ADK Web 的 Agent Graph 拓扑图主要用于复杂多 Agent DAG 路由与状态机调试；当前 YSS Bot 单轮追踪以**单代理串行/少量并发工具调用**为主且后端无父子 Span 树，强行画拓扑图会沦为一条长直线，投入产出比低（亦印证 Q3 暂缓多视图的判断）。
2. **避免把「超短工具调用」画成无法点击的 1px 圆点**：观察用户截图可见，`171ms / 32.6s` 在全宽时间轴上仅占 0.5%，沦为一个极小圆点。社区成熟方案（Chrome DevTools / Langfuse）均采用**最小可见视觉宽度（如 `min-width: 6px`）+ 整行点击热区 + Minimap 局部缩放**来解决长短悬殊（30 秒 vs 100 毫秒）的交互难题。
3. **避免缓存 Token 重复计入总量**：OpenTelemetry GenAI Semantic Conventions（`opentelemetry.io`）明确警示，不同模型商的 `input_tokens` 对 `cache_read` 的包含口径存在差异，UI 在呈现 Token 拆解与缓存命中率时必须基于统一归一化口径（例如明确标注「总输入 / 其中缓存命中 X% / 输出」）。

---

## 4. 澄清决策摘要（两轮 `/grilling` 收口）

| 题号 | 决策主题 | 最终选定方案 | 明确否决 / 延期项 | 对下游规格与实现的影响 |
| --- | --- | --- | --- | --- |
| **Q1** | 改造边界 | **前后端协同增强**：前端全面重构 + `workbench-node` 补齐 `piUsage`、抽取 SQLite 已有事件（思考/工具元数据/审批等待/配置）及修复错误提取。 | 否决「仅改前端不动后端」；暂缓「全量工具原始入参/出参落盘与完整 OTel 导出」。 | 后端改动集中在 `pi-runtime.ts`、`local-bot-trace.ts` 及对应 TS 类型，无破坏性存储迁移；旧轮次也能受益于聚合层增强。 |
| **Q2** | 承载形态 | **工作区级大模态（支持一键切换全屏）+ 左时间轴与右侧固定 Inspector 双栏**。 | 暂缓「主工作台右侧常驻停靠联动面板」；否决「轻弹窗上下分栏」。 | 保持 `BotRoundCard` 入口零侵入；桌面端大视口信息密度翻倍；窄屏自动退化为全屏抽屉或步骤→详情抽屉切换。 |
| **Q3** | 核心能力增量 | **瀑布时间轴升级（含 Minimap 缩放/区间统计）+ 上下文与检索透明化收口 + 分型富结构 Inspector**。 | 暂缓「Agent Graph 执行拓扑图 / Trajectory 视图」与「多轮 Run Diff / OTel JSON 导出」。 | 聚焦单轮排障效率闭环，研发工作量可控。 |
| **Q4** | 信息披露与脱敏 | **结构化脱敏展示**：默认展示完整报错、脱敏参数/命令、可控截断输出与相对路径，自动掩码凭据并支持按需展开与一键复制。 | 否决「全量无截断暴露」与「只留状态文字的严格摘要」。 | 维持 FR-15 安全底线同时根治排障盲区；需统一后端脱敏/截断规则与前端「展开全文 / 复制」交互。 |
| **Q5** | 动效与运行态 | **Material 3 Standard 精密工具风**：对齐 `DESIGN.md` / `motion.css`（130–300ms 无过冲），强化运行态生长条/脉动、时间轴平滑缩放与游标追踪、Inspector 过渡及降级动效。 | 否决过度回弹的 Expressive 风格与纯静态零动效方案。 | 保持 YSS Tesla Light 桌面工具克制气质，同时显著提升操作手感与运行中掌控感。 |
| **Q6** | Pi / DSH 双宿主差异 | **按宿主能力自适应显隐 + 精确降级标注**：DSH 未提供的费用/缓存不占主 KPI 黄金位，折叠为宿主能力说明提示；Pi 补齐后完整展示。 | 否决「两类宿主固定 7 格并长期显示大片未上报」。 | 消除视觉噪音；需在 `/trace` 协议中显式提供宿主标识与能力元信息（如 `capabilities` 或由 `host` 派生）。 |
| **Q7** | 报告交付 | 写入仓库 `yss-cli/docs/research/2026-12-09-bot-trace-visualization-redesign.md` 并在对话输出摘要。 | — | 可直接作为后续 Spec 与原型设计的权威调研输入。 |

---

## 5. 四维度重设计蓝图（建议方案）

> 以下章节均为基于已核实事实与 Q1–Q7 决策的**设计建议**，具体字段协议、交互细节与验收标准需在后续 `/yss-build-spec` 与 `/yss-design-ui` 中冻结。

### 5.1 信息架构与承载布局（信息维度）

将原有「平铺堆砌 + 行内单行展开」改造为**四区双栏工作区模态**（默认宽 `min(1280px, 94vw)`、高 `min(840px, 90dvh)`，右上角提供「全屏切换」按钮，并将弹窗根容器纳入完整设计令牌作用域或全部切换为 `:root` 既有 `--brand-*`/`--yss-*` 变量）：

```mermaid
flowchart TD
    Top["1. 紧凑顶栏：助手名 / 宿主与模型徽章 (Pi·claude-xxx 或 DSH) / 会话与Job短ID / 状态标签 / 搜索框(⌘F) / 全屏 / 关闭"]
    KPI["2. 自适应指标与上下文摘要条：动态 KPI 卡片 + 上下文窗口水位条 + 折叠态「上下文注入与只读检索」胶囊入口（异常/冷重建/压缩/拒访时自动亮出徽章）"]
    subgraph Body["3. 主工作区（可拖拽分隔条，默认左 58% / 右 42%）"]
        Left["左侧：Minimap 全局时间刷选条 + 粘性筛选工具栏（全部 / 模型 / 思考 / 工具 / 等待 / 仅失败） + 瀑布时间轴泳道（支持局部缩放、关键路径标记、悬停竖线、重复失败折叠）"]
        Right["右侧：固定 Inspector 检查器（未选中步骤时显示「本轮总览 & 上下文注入/检索/Home命令」；选中步骤时按类型切换分型诊断面板）"]
    end
    Footer["4. 底部回放与状态控制栏：播放/暂停、上一步/下一步、倍速(0.5x~10x)、自定义精细时间轴滑块（带错误红点刻度）、运行态「自动跟随」开关、类型图例"]

    Top --> KPI --> Body --> Footer
```

#### 信息维度 5 项核心增强
1. **顶栏身份补全**：补入 `/trace` 已有但未展示的 `model (provider/id)`、宿主环境（`Pi` / `DSH`）、权限模式（`只读` / `可写` / `沙箱`）及 `partial`（部分记录）清晰徽章。
2. **KPI 自适应矩阵（解决 Q6）**：
   - **共性黄金位（Pi & DSH 均有）**：总耗时（附耗时构成微条：模型 vs 工具 vs 等待）、上下文窗口水位（`used / size` + 百分比进度条 + 接近上限预警）、步骤计数（模型/工具/错误）。
   - **能力扩展位（Pi 补齐 `piUsage` 后展示，DSH 折叠为「DSH 宿主未上报」轻提示）**：Token 总量（悬停展开拆解卡：`输入 / 缓存读取(命中率%) / 缓存写入 / 输出`）、估算费用（若运行期可获得；未上报则仅单格柔和隐藏而非红/黑粗体大字占位）。
3. **上下文注入与只读检索透明化收口（保留 FR-02 全部信息、释放 80%+ 顶栏空间）**：
   - 顶栏仅保留一行紧凑摘要胶囊：`原生续接` 或 `冷启动 · 原因徽章` + `注入摘要 (记忆/事实/技能数)` + `只读检索 N 次 (含拒访告警徽章)` + `宿主压缩告警(如有)`。
   - 点击任意胶囊（或右侧 Inspector 切到「上下文与检索」Tab）即在右侧展开结构化面板：完整呈现冷重建原因、6 类计数条形分布、`deltaSummary`、`topicHitReasons`、`hasHandoffSummary`、`readOnlyToolCalls` 时间线表（带 `at` 相对时间、工具、scope、query/target、命中数与 403 拒访原因）及点击跳转到时间轴对应时刻。
4. **瀑布行信息重构（根治折行挤压）**：
   - **左列（固定防挤压结构）**：类型图标（兼顾非颜色编码）+ 单行截断标题（`min-w-0 flex-1 truncate`，Hover 显示完整路径/命令 Tooltip）+ 轻量来源/状态副标（如 `工具 · workbench · 失败`）+ 右侧 `shrink-0 whitespace-nowrap tabular-nums` 的相对起点与耗时（毫秒/秒精度统一）。
   - **右列（时间轴泳道）**：保留清晰可见的 25% 网格竖线；色条设最小视觉宽度 `6px` 并附极短耗时标签（空间足够时在条右侧标注如 `3.0s`）；等待态采用斜纹 + 图标；失败态红条 + 末端菱形/圆点告警标记；当同一轮存在耗时占比最高的步骤（Top Bottleneck）时给出柔和标记。
5. **右侧分型 Inspector（解决 `{` 与「只显示已完成」的空洞）**：
   - **未选中任何步骤（本轮总览 Tab）**：执行耗时占比分解条（模型 / 思考 / 工具 / 人工等待 / 其他空闲）、错误汇总与重复失败归因跳转、上下文注入与只读检索明细、Home 命令执行清单（`homeCommands` 的 `project`、`branch`、`argv`、`code`、`output`）与计划步骤（`plan`）。
   - **模型调用（`model`）**：模型名称、起止时间、耗时与占本轮百分比、本轮归属 Token/缓存（若后端细化到步则显示，否则标注轮次级汇总）、关联的思考过程摘要（若有）。
   - **思考过程（`reasoning`）**：新增独立步骤类型或挂接在模型调用下（建议优先作为可折叠/筛选的一级步骤或在模型详情内嵌，视时间连续性定），默认折叠长文、支持展开结构化脱敏思考摘要与复制。
   - **工具调用（`tool`）**：工具名、来源徽章（`workbench` / `builtin` / `extension`）、操作类型（读/写/命令/检索）、目标路径或脱敏命令（等宽代码框 + 复制）、耗时与占比、状态/错误码；**失败时展示结构化错误诊断卡**（主错因一句摘要 + 退出码/错误码徽章 + 格式化脱敏错误详情代码块，利用已安装的 `shiki` 或等宽语法高亮 + 一键复制）。
   - **等待人工（`wait`）**：覆盖原 `bot/askQuestion` 及新增的 `bot/askStructuredInput`、`bot/requestWrite` 审批等待，展示等待类型、等待耗时、关联问题/审批摘要，并保留「跳转原问题卡」按钮。

---

### 5.2 能力维度增强（前后端协同清单）

#### 后端 `workbench-node` 增量改造清单（对应 Q1）
1. **修复错误提取（高优 Bug 修复）**：重写 `pi-runtime.ts:226-244` 的 `extractPiToolError`——先尝试解析 JSON 错误对象（优先提取 `error` / `message` / `stderr` / `reason` / `code` 字段组成人类可读首行摘要），同时返回脱敏、长度受控（如上限 4KB）的 `errorDetail` 字段，彻底消灭 `{`。
2. **补齐 Pi `piUsage` 落盘（高优缺失修复）**：在 `pi-runtime.ts:1565-1581` 的 `message_end` 拿到 `msg.usage` 后，落盘结构化 `piUsage` 事件（含 `inputTokens`、`outputTokens`、`totalTokens`、`cacheRead`、`cacheWrite`、以及上游若返回则透传的 `costUsd`），在 `local-bot-trace.ts` 汇总输出清晰口径的 `usage` 对象（兼容历史单字段 `tokens`）。
3. **抽取 SQLite 已落盘事件至 `/trace`（低成本高回报）**：
   - 将 `piReasoning` 事件聚合成时间轴步骤或关联片段（记录起止时间、字符量与脱敏摘要/正文）。
   - `piTool` 透传 `source`、`operation`、`durationMs`、`displayPath`、`message`、`errorCode`、`errorDetail` 结构化字段，不再把所有信息揉成单一 `title` 字符串。
   - 补齐 `bot/askStructuredInput` 与 `bot/requestWrite`（及对应 `inputResolved`/`botWriteApproval`）为 `wait` 步骤，并区分等待子类型（提问 / 表单输入 / 写入审批）。
   - 从 `acpConfiguration` 提取 `host`、`version`、`thinkingLevel`、`readOnly`、`sandboxMode`、`extensionPolicy` 写入 `/trace` 顶层 `runtime` 元数据，支撑前端按宿主自适应显隐（Q6）。
   - 将 `readOnlyToolCalls` 的 `at` 补齐至前端 TS 类型并支持映射到时间轴微标记（Marker）。
4. **安全脱敏统一守卫（对应 Q4 / FR-15）**：在 `local-bot-trace.ts` 输出前统一过一遍密钥/Token/鉴权头正则掩码与最大字节截断，返回 `truncated: boolean` 标记，前端据此决定是否显示「已脱敏/已截断」提示。

#### 前端新增核心能力清单
1. **Minimap 时间窗缩放与局部区间统计**：在瀑布顶部增加 36px 高度的全局时间缩略条（按颜色绘制全部步骤分布 + 红色错误刻度），支持拖动左右手柄缩放到任意毫秒区间（例如放大查看 15.9s 附近的 3 次密集文件读取），并实时显示当前视窗 $\Delta t$ 及窗口内步骤统计；双击或点击「重置缩放」恢复全览。
2. **精准多维过滤 + 匹配高亮降暗**：支持快捷类型筛选芯片（全部 / 模型 / 思考 / 工具 / 等待 / 仅失败，带数量角标与明确激活态）、关键词搜索（`⌘F`/`/`）；提供「过滤隐藏」与「高亮定位（其余行降暗保留时间上下文，对标 Perfetto）」无缝切换。
3. **联动式时间回放（升级现有回放）**：
   - 进度条轨道上方绘制微型事件热力点与失败红点，拖拽前即知故障发生时刻。
   - 支持 `0.5× / 1× / 2× / 5× / 10×`、单步前进/后退（`←`/`→` 或按钮）、跳转到下一个错误（`E` 键 / 「定位下个错误」快捷按钮）。
   - 回放推进时，**自动高亮当前时间点正在执行的步骤，并同步更新右侧 Inspector 与顶部累计指标**（可选开关「回放联动详情」，避免打断用户手动查看某一步）。
4. **运行态增强**：运行中除 320ms 防抖拉取外，为当前 `end === null` 的进行中步骤提供平滑本地实时延伸，并在底部提供「自动跟随最新步骤（Auto-follow）」切换；用户手动向上滚回看历史步骤时自动暂停跟随，不强行抢滚动条。

---

### 5.3 交互维度增强

| 交互场景 | 现状痛点 | 增强设计（对标 Chrome DevTools / Langfuse / ADK） |
| --- | --- | --- |
| **查看步骤详情** | 点击行内手风琴展开，挤动列表，且仅 1 行纯文本 | 点击整行（或时间轴色条）在**右侧固定 Inspector** 展示，左侧列表零跳动；支持 `↑` / `↓` 键盘逐行切换，`Esc` 先取消选中/清搜索再关闭弹窗。 |
| **定位短耗时工具** | `171ms` 色条小到点不中，无法看清先后并发关系 | 整行点击热区 + 色条最小宽度 `6px` + **悬停跨行垂直时间标线（Scrubbing Line）**显示精确时间戳 Tooltip + **Minimap 刷选局部放大**。 |
| **排查报错** | 需人工滚动找红点，点开只看到 `{` | 顶部错误 KPI 卡片可点击直达首个错误；工具栏提供「仅失败」高亮激活态与「上/下一个错误」跳转；重复失败折叠卡片点击可高亮全部同类失败行。 |
| **运行中观察** | 仅底部一行文字「实时读取」，无直观活跃感 | 活跃步骤带柔和运行状态点 + 右端实时生长的瀑布条；用户滚动时自动暂停跟随并浮现「回到底部最新步骤」轻胶囊。 |
| **复制与二次排查** | 无法复制命令、路径或报错信息 | Inspector 内路径、脱敏命令、报错详情、只读检索 query 均提供一键复制（带 `已复制` 瞬态反馈），满足 `DESIGN.md` 只读可复制要求。 |
| **窄屏 / 移动端适配** | `<700px` 隐藏时间轴，700–719px 按钮高度冲突 | 修复 700–719px 断点缺口；`<900px` 下右侧 Inspector 自动转为底部/右侧滑出抽屉，保持触控热区 `>= 44px`。 |

---

### 5.4 动效维度增强（遵循 Material 3 Standard & `motion.css`）

全部动效严格对齐 `ui/src/styles/motion.css` 令牌（`fast: 130ms`、`panel: 210ms`、`drawer: 300ms`、`ease: cubic-bezier(.16, 1, .3, 1)`），**仅对 `transform`、`opacity`、`width`（或 `scaleX`）等低开销属性做动画**，杜绝触发布局抖动：

1. **容器入场与全屏切换（Spatial · 210ms–300ms）**：弹窗打开与全屏/窗口化切换采用平滑尺寸与淡入过渡；加载骨架屏（Skeleton）呈现稳定双栏结构，避免异步拉取 `/trace` 后的内容跳变。
2. **运行态「活感」表达（Functional Live Motion）**：
   - 进行中步骤（`end === null`）的瀑布条右端采用柔和流动微光（subtle shimmer）与基于 `requestAnimationFrame` 的平滑 `scaleX` 延伸（替代生硬的 500ms 阶跃跳变），步骤完成瞬间以 `130ms` 平滑定格并收起微光。
   - 运行中状态指示点采用低频呼吸脉动（2s 周期，克制不刺眼）。
3. **时间轴缩放与游标追踪（Direct Manipulation · 60fps）**：
   - Minimap 拖动刷选、滚轮/按钮缩放时间窗时，瀑布条采用平滑插值过渡（拖动过程中 0ms 即时跟手，点击快捷缩放/重置时 `210ms` 缓动过渡）。
   - 悬停时间标线（Scrubbing Line）与回放游标（Playhead）使用 `transform: translateX(...)` 硬件加速驱动；回放进入某一步骤区间时，对应行左侧边缘激活条与色条外环以 `130ms` 亮起，离开时柔和回落。
4. **Inspector 切换与错误定位（Effects · 130ms–180ms）**：
   - 切换选中步骤时，右侧 Inspector 内容采用极轻微的 `opacity`（`130ms`）交叉淡入，保持标题框架稳固不闪烁。
   - 点击「跳转下一个错误」或从重复失败卡片跳转时，列表平滑滚动定位（`scrollIntoView({ behavior: 'smooth', block: 'center' })`）并触发一次性的柔和背景高亮脉冲（`600ms` 淡出）。
5. **无障碍降级（强制要求）**：在 `@media (prefers-reduced-motion: reduce)` 下，自动关闭呼吸脉动、流动微光、缩放缓动与平滑滚动，退化为瞬态切换或纯 `opacity` 淡入；在 `@media (prefers-reduced-transparency: reduce)` 下，磨砂玻璃底面退化为不透明实体表面。

---

## 6. 未知事项、通道限制与下一步建议

### 6.1 已知不确定性与待验证项
1. **Pi RPC `usage.cost` 实际结构尚未实测**：本调研未启动真实 Pi CLI 子进程抓包，尚不确定当前安装的 `@mariozechner/pi-coding-agent` 在 `message_end` 的 `msg.usage` 中是否已携带 `cost.total`，抑或需像旧 Rust 版本（`src/workbench/pi/mod.rs:944`）那样通过 `get_session_stats` RPC 差值获取。实施前需在 `workbench-node` 做一次真实 Pi 会话日志核验。
2. **DSH 协议未来升级节奏未知**：当前基于 `dsh-acp.ts` 源码确认 DSH 仅上报整轮单次模型调用与上下文水位；若后续 DSH ACP 协议新增逐次 LLM 调用或 `usage` 细项，本蓝图的「能力自适应显隐」可平滑自动升级为全量展示，无需二次改 UI 架构。
3. **超大步骤量（> 300 步）性能阈值未实测**：长程自驱轮次可能产生数百条工具与思考事件；重构时若单轮步骤常超过 200 行，建议对左侧瀑布列表启用虚拟滚动（`@vueuse/core` 的 `useVirtualList`），具体阈值需在实现阶段用代表性长轮次实测确认。
4. **通道限制**：本次调研未读取生产用户真实使用录屏或工单统计，现状缺陷结论全部基于代码静态核验与用户提供的单张运行截图，不代表全量故障分布比例。

### 6.2 推荐的下一阶段推进路径
1. **编制正式规格与交互说明（`/yss-build-spec` + `/yss-design-ui`）**：基于本报告第 4、5 节，冻结 `/trace` 扩展响应 Schema（向后兼容旧数据）、结构化脱敏截断规则、双栏各状态交互细节及高保真原型。
2. **分两步落地开发**：
   - **Step A（数据与根因先行）**：修复 `extractPiToolError` `{` 截断、补齐 Pi `piUsage` 落盘、扩展 `buildBotRoundTrace` 抽取已落盘事件并补齐宿主能力元数据。
   - **Step B（可视化重设计）**：修复 Portal 样式令牌作用域、落地双栏工作区大模态、Minimap 瀑布图、分型 Inspector、上下文收口面板与 Standard 动效体系。
