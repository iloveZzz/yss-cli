# YSS 工作台 OpenUI 整体演进——架构与分期实施设计

2026-12-10 · 架构与分期实施蓝图（配合主业务规格 [`2026-12-10-openui-workbench-evolution-spec.md`](2026-12-10-openui-workbench-evolution-spec.md) 使用，已落实 `OQ-OPENUI-01`～`OQ-OPENUI-09` 全部决策及独立只读审查 P0/P1/P2 修正，严格遵循 `workbench-node/scripts/check-arch.mjs` 全部 12 条静态架构门禁 R1–R12）

本文面向研发落地，提供三阶段（Phase 1 转正提质 → Phase 2 通用受控 OpenUI 编排内核 → Phase 3a 跨 Spec 态势问答台 / Phase 3b Bot 智能排障视图）的目标模块拓扑、单一源协议契约、最大权限模型执行与显式一键动作总线、NDJSON 真流式推送与直传 Props 渲染方案、`auth-gate.ts` 鉴权门禁清单、迁移期 `check:arch` 阻断点化解及分期验证计划。

---

## 一、现状架构诊断与目标拓扑

### 1.1 现役 `progress-pilot` 暴露的 6 项核心债项定位

| 编号 | 现役代码位置（`yss-cli@f43b56c`） | 问题根因 | 目标解法（归属阶段） |
| --- | --- | --- | --- |
| **TD-01** | `workbench-node/src/entrypoints/server.ts:215`、`ui/src/views/SpecDetail/progress-pilot/ProgressPilotPanel.vue:17` | `YSS_WORKBENCH_PROGRESS_PILOT === '1'` 默认关闭；前端硬编码 `mode = 'vue'`，未区分已达标本机通道与待补测 DSH 通道。 | 改为默认启用（仅 `=== '0'` 紧急熔断）；能力接口返回分通道 `defaultMode` 与缓存模型可用态；前端按通道分键持久化个人偏好（Phase 1）。 |
| **TD-02** | `workbench-node/src/entrypoints/progress-pilot/progress-pilot-model.ts:654,714` | 硬编码 `requireIsolated: true` 与 `readOnly: true`，将 OpenUI 锁死在“独立只读模型通道”，同时动作仅限只读跳转。 | 依 `OQ-OPENUI-09` 改为默认 `requireIsolated: false`、`readOnly: false`（默认授予最大可用模型与运行时权限），并接入受控显式一键本机动作执行通道（Phase 1 → Phase 2）。 |
| **TD-03** | `ui/src/views/SpecDetail/progress-pilot/useProgressPilot.ts:143-180`、`workbench-node/src/transport/http/routes/progress-pilot.ts:17-20` | 通过 `setTimeout(650ms)` 轮询既有 `GET /api/progress-pilot/:source/:id/requests/:requestId` 拉取 `preview`，严重拖慢首块可读时点。 | 新增 `GET /api/progress-pilot/:source/:id/requests/:requestId/stream` HTTP NDJSON 流端点实时推送 `preview` / `correcting` / `complete` / `failed` 帧；断线/刷新回退单次 `GET .../requests/:requestId` 查回（Phase 1 → Phase 2 泛化）。 |
| **TD-04** | `ui/src/views/SpecDetail/progress-pilot/ProgressPilotOpenUi.vue:166-195,231`、`progress-pilot-model.ts:268` | 三个业务原语忽略 OpenUI 解析 `props`，仅在 `current.value?.id` 变化后通过 `watch` 覆写 `provide(pilotView)` 导致流式预览参数失效；前后端各调一次 `mergeStatements`。 | 业务原语直接消费 OpenUI `props` 预设层 + 用户手工覆写层（`useLayeredFilters`）；仅后端执行一次 `mergeStatements` 与规范化序列化，前端直接渲染规范程序（Phase 1）。 |
| **TD-05** | `progress-pilot-model.ts:52-111`、`ProgressPilotOpenUi.vue:136-203`、`progress-pilot-local.ts:114`、`progress-pilot.ts:28` | 6 个组件 Zod Schema 双份手写；模块滞留 `entrypoints/` 未归位 DDD 上下文；存在直访 raw store extension（R7）与 `z.strictObject`（R11）及 `spec-clauses-service.ts` 既有 R7 违规。 | 将共享 Schema 收敛至 `protocol/openui/*`（**纯 Zod + 纯 TS，严禁引入 `@openuidev/lang-core`**）；补齐仓储封装与 `wireObject` 切换后归位 `spec-governance` 上下文（Phase 1–2）。 |
| **TD-06** | `ProgressPilotA2ui.vue`、`progress-pilot.ts:30`、`progress-pilot-model.ts:34-50,492-521,736,780`、`Bots/components/*.vue`、`docs/workbench.md:188` | 前端死组件、后端废弃 `a2ui` 模式与 `parseA2ui` 调用点、Bot 静态无效 `data-openui-surface` 属性及过期文档并存。 | Phase 1 一次性清理并同步更新文档与前端类型联合（Phase 1）。 |

### 1.2 目标目录拓扑（严格对齐 R1–R12 门禁）

严格遵循 `workbench-node/scripts/check-arch.mjs` 的全部 12 条规则（特别注意：`protocol/*` 零 `@openuidev/lang-core` 以兼容前端 pnpm 严格依赖；`kernel/openui/*` 通过 `kernel/ports/` 注入模型执行端口，避免 `kernel -> contexts` 反向依赖；路由层禁调 `bus.emit()` 且禁写 `host === 'pi' | 'dsh'` 分支）：

```text
workbench-node/src/
├── protocol/                                 # [R1 叶层：仅依赖 zod 与纯 TS，零 @openuidev/lang-core 与零服务端 IO]
│   ├── openui/
│   │   ├── core.ts                           # 通用 OpenUI 流帧、指标、原因码工具、锚点短句与行动建议校验 Schema
│   │   ├── spec-progress.ts                  # Phase 1: 单 Spec 进度研判原语 Schema (含 ClauseCoveragePanel 与一键续办动作)
│   │   ├── spec-portfolio.ts                 # Phase 3a: 跨 Spec 态势问答原语 Schema (含 Top-N 裁剪披露字段)
│   │   └── bot-trace-diagnosis.ts            # Phase 3b: Bot 智能排障原语 Schema (含强制 stepRefs 锚点与修复动作)
│   └── contracts/
│       └── openui-analysis.ts                # HTTP/NDJSON 请求响应契约 (统一使用 wireObject，遵守 R11 禁 .strict())
│
├── kernel/
│   ├── ports/
│   │   └── openui-ports.ts                   # [解耦端口] OpenUiModelExecutionPort（由 composition.ts 注入，避免 kernel 反向依赖 contexts）
│   ├── storage/
│   │   ├── record-ownership.ts               # [R7] 登记新持久化 kind：kernel 归属 workbenchOpenUiSettings；spec-governance 归属 personalSpecPortfolioAnalysis
│   │   └── openui-settings-repository.ts     # [R7] 全局 OpenUI 编排模型设置单写者仓储
│   └── openui/                               # [Phase 2 通用受控 OpenUI 编排内核 · 唯一持有 @openuidev/lang-core 解析器]
│       ├── scene-contract.ts                 # OpenUiSceneDefinition<Facts, Block, Action> 声明式接口
│       ├── validator.ts                      # 统一围栏剥离、纯赋值检查、@openuidev/lang-core 解析、分级正文/锚点门控
│       ├── orchestrator.ts                   # 幂等去重、流式 preview 广播、最多 1 次有界自纠错、指标累计、总超时控制
│       └── stream-hub.ts                     # 按 requestId 的 NDJSON 流管理器（并发上限、activeStream 鉴权保活、断连/关闭清理）
│
├── contexts/
│   ├── spec-governance/
│   │   ├── domain/openui/                    # [R6 纯函数] 单 Spec 与跨 Spec 匿名上下文投影、引用白名单校验、纯团队/无编号降级判定
│   │   ├── application/
│   │   │   ├── spec-clauses-service.ts       # [同步修复既有 R7 违规] 改经 SpecGovernanceRepository 读取数据
│   │   │   ├── spec-progress-analysis.ts     # Phase 1/2: 迁自 entrypoints/progress-pilot，融合 SpecClausesService 与本机一键接续动作
│   │   │   └── spec-portfolio-analysis.ts    # Phase 3a: 复用 SpecClausesService.queryGlobalClauses 做跨 Spec 态势投影与问答
│   │   └── index.ts                          # [R4] 唯一对外门面
│   │
│   └── bot-cognition/
│       ├── domain/openui/                    # [R6 纯函数] Trace 脱敏投影、stepIds/eventIds 锚点白名单校验、TraceActionSuggestions 过滤
│       ├── application/
│       │   └── bot-trace-diagnosis.ts        # Phase 3b: 经 bot-cognition 门面调用 buildBotRoundTrace(store, conversationId, jobId, viewer) + 一键发送修复轮次
│       └── index.ts                          # [R4] 唯一对外门面
│
├── transport/http/
│   ├── auth-gate.ts                          # [关键安全闸门] 统一登记三阶段 DSH 只读白名单、写动作 403 阻断与 stalled 503 门禁
│   └── routes/
│       ├── progress-pilot.ts                 # Phase 1: 兼容既有 /requests/:requestId + 新增 /requests/:requestId/stream 与显式动作端点
│       ├── openui-settings.ts                # Phase 1: GET/PUT /api/settings/openui-model
│       ├── spec-portfolio-analysis.ts        # Phase 3a: /api/specs/portfolio-analysis/*
│       └── bot-trace-diagnosis.ts            # Phase 3b: /api/bots/:id/rounds/:job/trace/diagnosis/*
│
└── entrypoints/
    └── composition.ts                        # 将 AgentRuntimeRegistry 适配为 OpenUiModelExecutionPort 注入 kernel/openui

ui/src/
├── components/openui/                        # [Phase 2 前端通用受控 OpenUI 容器层]
│   ├── OpenUiSceneHost.vue                   # 统一封装 <Renderer>、onErrorCaptured、流式预览不清空原区、无损回退插槽
│   ├── useOpenUiStream.ts                    # 统一 fetch ReadableStream NDJSON 消费、断线兜底单次 GET、去重与撤权清理
│   └── useLayeredFilters.ts                  # 模型预设层 + 用户手工覆写层的确定性合并 Composable
├── views/SpecDetail/progress-pilot/          # Phase 1 升级：接入 FR/AC 原语、流式与 Props 直传、显式一键接续、删除 ProgressPilotA2ui.vue
├── views/Settings/                           # Phase 1 增设：全局「OpenUI 编排模型」配置栏（含宿主归属）
├── views/Specs/portfolio-analysis/           # Phase 3a：规格管理「态势问答」子视图（与「Spec 列表」「FR / AC 索引与统计」并列）
└── views/Bots/components/trace/diagnosis/    # Phase 3b：BotTraceDialog 内嵌「智能诊断」分栏、锚点联动与一键修复/草稿按钮
```

---

## 二、Phase 1 详细技术设计（转正、最大权限、FR/AC 融合、真流式与清债）

### 2.1 分通道默认开放、偏好隔离与能力协商

1. **后端默认开启与通道判定**：
   - `workbench-node/src/entrypoints/server.ts` 将默认开关改为 `process.env.YSS_WORKBENCH_PROGRESS_PILOT !== '0'`（允许运维显式 `=0` 紧急熔断）。
   - `GET /api/progress-pilot` 向后兼容扩展响应结构（使用 `SessionView.kind === 'dsh'` 识别 DSH 会话，**不虚构** `CapabilityPolicy.isDshHostSession`，亦不在路由层写平台硬编码遵守 R10）：
     ```ts
     type ProgressPilotCapability = {
       enabled: boolean
       channel: 'local' | 'dsh'
       defaultMode: 'vue' | 'openui'
       modelAvailable: boolean
       activeModel?: { host: string; provider: string; id: string; source: 'env' | 'settings' | 'host_default' }
       channelPolicyReason?: string // 如 DSH 通道返回 "dsh_native_verification_pending"
     }
     ```
   - **非阻塞首屏探测**：`modelAvailable` 与 `activeModel` 仅读取 `AgentRuntimeRegistry` 的缓存探测快照（配合短超时兜底，不阻塞 Spec 详情页首次渲染）。
2. **前端分通道偏好隔离**：
   - `ProgressPilotPanel.vue` 使用按通道隔离的 `localStorage` 键：`yss.progress-pilot.preferred-mode.${capability.channel}`（即 `.local` 与 `.dsh` 独立存储），彻底杜绝 Electron/浏览器与同源 DSH 共享 `localStorage` 导致 DSH 被意外切为默认 OpenUI。
   - 渲染器异常或首次生成终态失败触发 `fallbackToVue()` 时，仅置内存态 `activeMode.value = 'vue'`，绝不覆写已保存偏好。

### 2.2 取消只读限制、全局「OpenUI 编排模型」设置与最大权限执行（`OQ-OPENUI-07`、`OQ-OPENUI-09`）

1. **模型与运行时权限放开**：
   - 移除 `progress-pilot-model.ts` 中硬编码的 `requireIsolated: true` 与 `readOnly: true`（改为 `requireIsolated: false`、`readOnly: false`），默认授予当前已就绪宿主可用的最大模型与运行时权限；不再把通用模型或非独立隔离通道拦截报错。
2. **全局设置存储与归属宿主调度**：
   - 在 `kernel/storage/record-ownership.ts` 的 `KERNEL_RECORD_KINDS` 登记 `workbenchOpenUiSettings`，经 `openui-settings-repository.ts` 读写：`{ host?: string; provider?: string; id?: string; updatedAt: string }`。
   - **优先级翻转修正**：修复现役 `progress-pilot-model.ts:649` 中 `options?.model ?? configuredPilotModel()` 导致的优先级倒挂，严格按 **`YSS_WORKBENCH_PROGRESS_PILOT_MODEL`（env） > `workbenchOpenUiSettings`（全局设置） > 宿主可用默认模型** 生效。
   - **按归属宿主精准路由（遵守 R9）**：当全局设置保存了 `{ host, provider, id }`（或由 `AgentRuntimeRegistry` 按各宿主模型目录反查支持该模型的宿主）时，由 `AgentRuntimeRegistry` 内部路由到对应宿主执行，不在 `contexts/agent-runtime/` 外部硬编码 `host === 'pi' | 'dsh'` 分支；首次尝试默认优先低思考档（`off` / `minimal` / `low`），自纠错尝试抬升至 `low` / `minimal` / `medium`。

### 2.3 FR/AC 条款投影融合（区分本机 Spec 与纯团队/无编号旧 Spec）

1. **后端复用真实条款服务**：
   - `spec-progress-analysis` 经 `spec-governance` 门面调用现役 `SpecClausesService.readSpecClauses(specId)`（本机）与 `SpecClausesService.readTeamSpecClauses(sharedId)`（团队），不把前端客户端函数名 `loadSpecClauses` 混为后端接口。
   - **纯团队 Spec 边界**：`readTeamSpecClauses()` 本身不虚构 FR/OQ（返回 `frs: []`、`line: null`、`driftState: 'none'`、`pendingOqs: []`）；当 `facts.clauses.hasSourceDocument === false` 或 `frs.length === 0` 时，不向模型注入 FR 索引、校验器禁止生成 `ClauseCoveragePanel` 且前端不渲染「定位正文」或「定位问题」按钮。
   - **本机含编号 Spec**：向 `buildModelContext(facts)` 增量注入极简索引 `{ frs: [{ id, acs, drift?, oq? }] }`（不含条款全文与受限路径）。
2. **新增原语与事件链对接**：
   - 在 `protocol/openui/spec-progress.ts` 新增 `ClauseCoveragePanel(frIds?, onlyUncovered?, onlyDrifted?, onlyOqBlocked?)`，在 `SummaryCallout` 增加 `uncovered_fr` / `clause_drift_pending_review` / `oq_blocking_clauses` 原因码，在 `AcEvidenceMatrix` 增加 `frId?: string`。
   - **前端定位事件链精确区分**：
     - 仅 `ui/src/views/SpecDetail/index.vue` 承载 `ContentPanel` 与待确认问题面板，因此 `ProgressPilotPanel` 向父级发出 `locateSource(clauseId)` 与 `openQuestion(questionId)`，由 `SpecDetail/index.vue` 复用既有正文行级高亮与问题定位逻辑；
     - `ui/src/views/SpecDetail/TeamDetail.vue` 无主规格正文组件，仅承接团队证据跳转（`@open-evidence`）与团队生命周期切页，绝不挂接无效的 `locateSource` 链。
3. **显式一键本机接续动作（`OQ-OPENUI-09`）**：
   - 在 `EngineeringHandoff` 中对已核验的同轮本机可恢复/可续办任务新增显式动作 `kind: 'execute_local_handoff'`（携带 `linkId` 与 `actionType`），点击后展示动作确认摘要并调用既有 `delivery-autonomy` / `bot-cognition` 应用服务执行，回执受理后重读当前轮事实；团队正式签收/退回继续保持 `kind: 'open'` 跳转原授权入口。

### 2.4 真流式传输（NDJSON）与消除半参数化

1. **对齐既有路由命名与新增流式端点**：
   - 严格沿用现役路由前缀 `/api/progress-pilot/:source/:id/requests` 与 `GET /api/progress-pilot/:source/:id/requests/:requestId`（不误造 `/runs/:id`）；
   - 新增 **`GET /api/progress-pilot/:source/:id/requests/:requestId/stream`**，返回 `Content-Type: application/x-ndjson`，帧结构使用 `wireObject` 定义：
     - `{ type: 'preview', requestId, basisKey, plan }`（50ms 防抖合并，只推已通过单模块白名单校验的规范片段）
     - `{ type: 'correcting', requestId, attempt: 2 }`（自纠错开始时通知前端撤回 attempt 1 未确立预览）
     - `{ type: 'complete', requestId, result }`
     - `{ type: 'failed', requestId, message, model? }`
   - 服务端流连接治理（对齐 `RealtimeHub`）：限制最大并发流连接数（如 32）、周期/每帧核验 `ctx.activeStream(auth, ...)` 鉴权存活、响应 `close` 与服务 shutdown 时立即取消订阅与清理定时器；路由层严禁手写 `bus.emit()`。
   - 客户端在 `submit()` 受理后经 `fetch` + `ReadableStream` 逐行消费 NDJSON；仅在断线重连或页面刷新从 `sessionStorage` 恢复 `pendingId` 时调用一次既有 `GET .../requests/:requestId` 兜底核对终态，彻底取消 650ms 周期轮询。
2. **消除半参数化与重复 `mergeStatements`**：
   - 后端校验阶段完成一次权威 `mergeStatements(previous.openui, raw)` 与规范化输出 `plan.openui`；前端 `ProgressPilotOpenUi.vue` 移除二次 `mergeStatements`，直接渲染后端规范程序。
   - 前端引入 `useLayeredFilters`：将 OpenUI 组件直传的 `props`（`onlyBlocked`、`frId`、`onlyDiff`、`onlyDrifted` 等）作为 `modelPreset` 层，用户手工交互作为 `userOverride` 层；有效展示值 = `userOverride[k] ?? modelPreset[k]`，且仅当新研判结果对键 `k` 给出显式不同值时清除 `userOverride[k]`。由此流式预览首帧即可即时呈现预设筛选态，且用户手工操作在重排与刷新后不丢失。

### 2.5 `auth-gate.ts` 三阶段鉴权与 `stalled` 门禁变更清单

| 端点 | 本机可办理 / DSH 可办理 | DSH 只读（`kind='dsh', readOnly=true`） | `stalled` 停滞态 |
| --- | --- | --- | --- |
| `GET /api/progress-pilot` & `GET /api/settings/openui-model` | 允许 | **白名单放行（只读）** | 允许（只读） |
| `PUT /api/settings/openui-model` | 允许 | **403 拒绝** | **503 拦截** |
| `GET /api/progress-pilot/:source/:id/requests/:requestId/stream` | 允许 | **白名单放行**（同既有 `GET .../requests/:requestId` 口径；`local` 源按业务层返 `unknown`） | 允许查已有终态 |
| `POST /api/progress-pilot/:source/:id/actions`（显式一键本机动作） | 允许（按当前权限与版本二次核验） | **403 拒绝** | **503 拦截** |
| `GET /api/specs/portfolio-analysis/*` & `POST .../requests`（Phase 3a） | 允许 | **白名单放行**（仅只读问答与流，按可见项目裁剪） | `GET` 允许 / `POST` **503 拦截** |
| `GET /api/bots/:id/rounds/:job/trace/diagnosis/*` & `POST .../requests`（Phase 3b） | 允许 | **白名单放行**（仅只读诊断与流，受 FR-15 脱敏与只读裁剪） | `GET` 允许 / `POST` **503 拦截** |
| Phase 3b 显式「一键发起修复轮次」 | 复用既有活跃会话发送链路（强校验活跃可写与占用锁） | **403 拒绝** | **503 拦截** |

### 2.6 迁移期 `check:arch` 既有违规与阻断点化解清单

1. **修复既有 R7 违规（实测存在于 `yss-cli@f43b56c`）**：将 `workbench-node/src/contexts/spec-governance/application/spec-clauses-service.ts` 中对 raw store extension 的直接调用下沉至 `SpecGovernanceRepository`。
2. **清理 `progress-pilot` 迁移阻断点**：
   - 将 `progress-pilot-local.ts:114` 的 `workbench.store.extensionById('lifecycleAcceptedCandidate', ...)` 收口至 `SpecGovernanceRepository`（化解 R7）；
   - 将 `progress-pilot.ts:28` 的 `z.strictObject(...)` 迁移为 `protocol/wire.ts` 的 `wireObject(...)`（化解 R11）；
   - 严格保证 `protocol/openui/*` 仅依赖 `zod` 与纯 TS（**禁止导入 `@openuidev/lang-core`**），由 `workbench-node/src/kernel/openui/` 独自持有 `@openuidev/lang-core` 解析器，确保 `ui/`（仅声明 `@openuidev/vue-lang`）在 pnpm 严格依赖模式下零构建报错。
3. **清理历史死代码清单**：
   - 删除 `ui/src/views/SpecDetail/progress-pilot/ProgressPilotA2ui.vue`；
   - 删除 `progress-pilot.ts:30`、前端类型 `PilotMode` 中的 `'a2ui'` 枚举，以及 `progress-pilot-model.ts:34-50, 492-521, 736, 780` 的 `jsonMessage` 与 `parseA2ui` 定义及全部调用点；
   - 删除 `ui/src/views/Bots/components/AssistantPreferences.vue`、`BotIterationWorkspace.vue` 中无效的 `data-openui-surface` 属性；
   - 更新 `docs/workbench.md:188` 过期说明。

---

## 三、Phase 2 通用受控 OpenUI 编排内核设计

### 3.1 端口反转与核心契约

为避免 `kernel/openui/` 反向依赖 `contexts/agent-runtime/`，在 `workbench-node/src/kernel/ports/openui-ports.ts` 定义最小注入端口，由 `entrypoints/composition.ts` 将 `AgentRuntimeRegistry` 适配注入：

```ts
export interface OpenUiModelExecutionPort {
  resolveModel(options?: {
    override?: { host?: string; provider: string; id: string }
    signal?: AbortSignal
  }): Promise<{
    host: string
    provider: string
    id: string
    thinkingLevels: readonly string[]
  } | null>

  runTurn(input: {
    host: string
    dataDir: string
    runId: string
    privateCwd: string
    model?: { provider: string; id: string }
    thinkingLevel?: string
    readOnly: boolean              // 按 OQ-OPENUI-09 默认 false（最大可用权限）
    prompt: string
    signal: AbortSignal
    onText: (chunk: string) => void
  }): Promise<{
    text: string
    stopReason: string
    model: { provider: string; id: string }
    tokensUsed?: number
    outputTokens?: number
    outputTokensReason?: string
  }>
}
```

各领域场景通过 `OpenUiSceneDefinition<TFacts, TBlock, TAction>` 向内核注册：
- `sceneId`: `'spec_progress' | 'spec_portfolio' | 'bot_trace_diagnosis'`
- `prosePolicy`: `'strict_zero_prose' | 'anchored_brief_prose'`
- `schemaSpec`: 来自 `protocol/openui/*` 的纯 Zod 组件表（后端据此实例化 `@openuidev/lang-core` `createLibrary` + `createParser`，前端据此绑定 Vue 组件）
- `buildMinimalContext(facts)` / `validateBlocks(root, facts, question, previous, partial)` / `sanitizeBlocks(blocks, latestFacts)` / `buildPrompt(...)`

### 3.2 内核统一护栏

1. **分级正文与建议校验（`validator.ts`）**：
   - `strict_zero_prose`（Phase 1、Phase 3a）：正文零自由文本；`FollowUpSuggestions` 经过长度 ≤ 60、纯文本禁 URL/脚本与可见引用过滤，单条违规仅剔除不拖垮整页。
   - `anchored_brief_prose`（Phase 3b）：`anchoredText` 字段强制纯文本、长度 ≤ 80、禁 URL/脚本且 `stepRefs` 非空并全部命中 `facts` 白名单；无锚点 `TraceActionSuggestions` 独立过长度 ≤ 100、纯文本与凭据脱敏过滤（单条违规仅剔除，工程受限时整条收起）。
2. **统一编排、有界自纠错与流推送（`orchestrator.ts` + `stream-hub.ts`）**：
   - 幂等去重、总超时 45s、首次校验失败发 `correcting` 帧并在依据与权限仍有效时携带前 6 条结构化错误静默重试最多 1 次；
   - 统一采集模型、累计耗时、最终视图首个可读时点、累计输出 token、自纠错与回退状态。
3. **前端通用宿主与动作总线（`OpenUiSceneHost.vue` + `useOpenUiStream.ts`）**：
   - 统一封装 `<Renderer>`、`onErrorCaptured` 崩溃回退、`crashedResultId` 防循环崩溃、流式预览与基础区隔离、以及键盘焦点恢复和无障碍状态播报。
   - 动作总线区分只读定位动作与显式一键本机动作（统一经后端实时验权并在 `401/403/404` 时立即清理私有态）。

---

## 四、Phase 3 新场景架构蓝图

### 4.1 Phase 3a：跨 Spec / 项目级研发态势问答台

- **入口与文案对齐**：在 `ui/src/views/Specs/index.vue` 的现役分段切换（「Spec 列表」|「FR / AC 索引与统计」）中新增第三项 **「态势问答」**，共享当前作用域筛选态；工作台总览页新增快捷提问入口带参跳转。
- **后端投影与 Top-N 裁剪**：
  - 复用 `SpecClausesService.queryGlobalClauses(...)`（严格继承同源去重、按项目权限过滤与离线防静默降级口径）；
  - 当可见 Spec > 40 份时，按阻塞/漂移/未决 OQ 活跃度排序取 Top-40 精简索引（`s1..s40`、`p1..pM`）及全局汇总实数桶送入模型，同时向前端透出 `{ analyzedCount, totalVisibleCount, truncated: boolean }`，在 `PortfolioSummaryCallout` 顶部显式披露裁剪范围。
- **受控原语集（`protocol/openui/spec-portfolio.ts` · `strict_zero_prose`）**：
  - `PortfolioBoard`、`PortfolioSummaryCallout`、`SpecRiskTable`、`GlobalFrGapList`、`ProjectBottleneckCards`、`FollowUpSuggestions`。
- **持久化归属（R7）**：在 `SPEC_GOVERNANCE_RECORD_KINDS` 登记 `personalSpecPortfolioAnalysis`，按当前账号隔离存储确定性结论与 Spec/项目引用，回看实时按当下权限重裁。
- **无损降级目标**：自动安全回退至同作用域下的固定「FR / AC 索引与统计」子视图。

### 4.2 Phase 3b：Bot 复杂长轮次智能排障视图

- **入口与同屏联动**：在 `ui/src/views/Bots/components/BotTraceDialog.vue` 顶栏增加「智能诊断」开关，展开后在大模态内以可切换分栏承载 `OpenUiSceneHost`（`<1024px` 退化为抽屉页签），与左侧时间轴瀑布和右侧原始 Inspector 同屏联动。
- **权威数据源与安全隔离**：
  - 经 `bot-cognition` 门面调用现役 `buildBotRoundTrace(store, conversationId, jobId, viewer)`，严格传入 `conversationId`（防跨会话越权，不匹配抛 404）与 `viewer: TraceViewerAccess`（落实 FR-15 凭据脱敏、DSH 只读路径脱敏及失权工程命令输出裁剪）；
  - 空步骤态（`steps.length === 0`）禁用诊断提交；运行中（live）轮次允许按当前快照诊断，后续新事件到达时比对步骤游标并标注「追踪已更新，可重新诊断」，绝不自动重跑；
  - 最小匿名上下文注入 `hostCapabilities`、汇总统计与按失败/耗时/关键里程碑裁剪的 `e1..eK` 脱敏步骤表（受硬字节上限约束）。
- **受控原语集（`protocol/openui/bot-trace-diagnosis.ts` · `anchored_brief_prose`）**：
  - `TraceDiagnosisBoard`、`TraceDiagnosisSummary(category, findings[{ text, stepRefs }])`、`CriticalPathSteps`、`ToolFailureCluster`、`ContextImpactCard`、`TraceActionSuggestions(items)`。
- **显式一键修复与草稿双动作（`OQ-OPENUI-09`）**：
  - 点击任意诊断步骤锚点触发 `locate_step(stepId)`，经权限核验后滚动高亮左侧时间轴对应轨并切换右侧 Inspector；
  - 在活跃可写且非 DSH 只读、非 `stalled` 会话中，每条修复建议同时提供「一键发起修复轮次」（显式点击后经确认摘要复用 `sendBotTurn` 派发）与「填入会话草稿」（复用 `BotComposerInput` 保留原文防覆盖追加）；非可写态仅展示复制脱敏摘要。

---

## 五、分期实施里程碑与验证计划

| 阶段 | 实施切片（建议按顺序推进） | 核心验证项（随阶段执行） |
| --- | --- | --- |
| **Phase 1a** | 修复 `spec-clauses-service.ts` 既有 R7 违规；默认启用进度研判 + `SessionView.kind === 'dsh'` 分通道 `defaultMode` + 分通道 `localStorage` 偏好；解除 `readOnly: true` / `requireIsolated: true` 硬约束；落地全局「OpenUI 编排模型」设置（`workbenchOpenUiSettings` + 归属宿主路由 + `env > settings > host_default`）+ `auth-gate.ts` 门禁更新；清理 `ProgressPilotA2ui.vue`、后端 `a2ui`/`parseA2ui` 死代码与 `data-openui-surface` + 更新 `docs/workbench.md`。 | `workbench-node`: `tsc --noEmit` + `npm run check:arch`（0 违规）；`ui`: `vue-tsc --noEmit` + `eslint` + `vite build`；端到端实测 AC-01、AC-02、AC-05。 |
| **Phase 1b** | 融合 `SpecClausesService.readSpecClauses` / `readTeamSpecClauses` + `ClauseCoveragePanel` 原语 + 本机正文行级定位（纯团队/无编号旧 Spec 降级）+ 本机显式一键接续动作；落地 `/requests/:requestId/stream` NDJSON 流端点 + `useOpenUiStream` 替换 650ms 轮询 + `useLayeredFilters` 消除半参数化与重复 `mergeStatements`。 | 真实本机（含编号 + 无编号）与纯团队 Spec 端到端实测 AC-03、AC-04、AC-06、AC-07；核查零轮询请求与流式首块可读提前。 |
| **Phase 1c（外部依赖解除后）** | 获取已签名 DSH 桌面端后补跑原生模型双组对照验收；达标后放开 DSH 通道 `defaultMode = 'openui'`。 | 原 `FR-E05.4` 三类核心任务双组对照实测记录回写。 |
| **Phase 2** | 落地 `protocol/openui/*`（零 `@openuidev/lang-core`）、`kernel/ports/openui-ports.ts`、`kernel/openui/*`、`ui/src/components/openui/*`；将 `progress-pilot` 化解 R7/R11 阻断后迁入 `contexts/spec-governance/application/` 并接入通用内核。 | `check:arch` 全部 R1–R12 门禁 0 违规；Phase 1 全部 AC 无退化回归；AC-08 双正文策略、`TraceActionSuggestions` 单条剔除与自纠错/回退全路径验证。 |
| **Phase 3a** | 落地「规格管理」第三个子视图「态势问答」、`queryGlobalClauses` 同源去重与 Top-40 裁剪披露投影器、6 类零自由正文原语、`personalSpecPortfolioAnalysis` 个人历史及 `auth-gate.ts` DSH 只读放行。 | 真实多项目多权限账号端到端实测 AC-09、AC-10、AC-14（含 Top-N 披露、撤权收起、离线防降级、固定视图无损回退）。 |
| **Phase 3b** | 落地 `BotTraceDialog` 内嵌「智能诊断」分栏、`buildBotRoundTrace(store, conversationId, jobId, viewer)` 脱敏投影器、`anchored_brief_prose` 锚点校验、空态/运行中 live 态处理、瀑布/Inspector 联动与显式「一键发起修复轮次 / 填入草稿」闭环。 | 真实多步失败 Pi 轮次、DSH 轮次、运行中轮次与失权工程样本实测 AC-11、AC-12、AC-13、AC-14。 |
