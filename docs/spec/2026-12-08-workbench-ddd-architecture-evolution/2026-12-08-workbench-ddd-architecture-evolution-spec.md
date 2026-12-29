# YSS 工作台 DDD 模块化单体与全栈实时架构演进

<!-- yss-spec
{
  "schemaVersion": 1,
  "scope": "以 Phase 0–2 为主验收范围，将 YSS 工作台从当前扁平单包演进为 Local-First DDD 模块化单体与全栈主题实时架构：收紧全域静态边界门禁并按阶段冻结 src 根目录、激活并补齐 8 个纯状态机与高敏写入双向 Fail-Closed 门控、按“写前同步 Port / 同事务原子写 Port / 事务后强类型领域事件”三分法拆解 server.ts 循环回调与路由手写广播、按 7 大限界上下文落实全部 82 种现役 workbench_records.kind 的“一聚合一仓储”数据主权（维持 SQLite Schema v3/v4 零表结构变更）、落真 DSH/Pi 双宿主 AgentExecutionPort 防腐层并收编 2026-12-08 Bot 认知记忆与对话创建、同仓单包统一 Zod v4 共享契约、以 realtime-topics-v2 能力位支撑前端全面切换 WS 主题订阅与 @pinia/colada 查询缓存消灭 11 处业务定时轮询、补齐 Rust CLI 真实漏转发项与桌面/插件全链路静态资源解耦并修补 WAL 停服校验与事务回执缺口；Phase 3（Schema v5 索引/Outbox、Rust 遗留与 Tauri 物理清场、第三运行时与 Shadow Git / MCP 出口）留待后续独立立项。",
  "contentStatus": "ready",
  "resources": [
    {
      "kind": "supplement",
      "label": "DDD 模块化单体与全栈实时架构设计附文",
      "targetType": "local",
      "target": "docs/spec/2026-12-08-workbench-ddd-architecture-evolution/2026-12-08-workbench-ddd-architecture-evolution-design.md"
    }
  ],
  "questions": []
}
-->

## 背景与目标

2026-12-08 · 业务与运行时架构规格（Q1–Q7 与本轮追加 Phase 3 收敛项已于 2026-12-08 经用户确认；Phase 0–2 与所选 4 项 Phase 3 演进已落地于本地 `dsh` 分支提交 `fc6f6fa`、`c79decd`、`6a6a3bd`，并于 2026-12-09 在 `dsh@b49159b` 工作树补齐 AC-08 / AC-09 / AC-10 / AC-11 全量端到端实测、修复 3 项实测检出缺陷并完成脱离 `desktop/` 的 macOS ARM64 Electron 重打包与冷启动闭环；纯架构与运行时治理规格，不改变既有产品页面视觉与交互流程，无需独立 UI 原型）

本规格衍生并演进自 [《YSS 工作台 Node 服务底层架构演进》](../2026-12-07-workbench-node-architecture-foundation/2026-12-07-workbench-node-architecture-foundation-spec.md)，全面承接 [《W2-DEF-01 旧 Rust 本地工作台退役与 SQLite WAL》](../2026-12-07-workbench-rust-retirement-and-wal/2026-12-07-workbench-rust-retirement-and-wal-spec.md)（含 FR-06.2 保留 Rust `yss workbench team` 独立团队客户端）、[《Bot 有界自治、受控验证与只读分诊》](../2026-12-07-bot-bounded-autonomy/2026-12-07-bot-bounded-autonomy-spec.md)、[《Wave 2 团队协作与 Bot 交付桥接》](../2026-12-07-bot-team-collaboration-bridge/2026-12-07-bot-team-collaboration-bridge-spec.md)（含 FR-04.2 离线待报原子失效与 Q8 签收权）、[《Wave 3 认知协同闭环》](../2026-12-08-bot-iteration-closure-and-cognitive-enhancement/2026-12-08-bot-iteration-closure-and-cognitive-enhancement-spec.md) 以及 2026-12-08 工作树中的 [《Bot 上下文与记忆演进》](../2026-12-08-bot-context-and-memory-evolution/2026-12-08-bot-context-and-memory-evolution-spec.md) 与 [《Bot 对话式创建》](../2026-12-08-bot-conversational-creation/2026-12-08-bot-conversational-creation-spec.md) 的全部业务与安全红线。本规格独立验收 DDD 限界上下文治理、域间协作解耦、双宿主防腐、前后端契约与实时化收敛及跨运行时收口结果，不弱化既有四端安全与容灾承诺。

对照 2026-12-07 架构底座目标与 2026-12-08 工作树磁盘快照的实证体检，工作台虽已完成外围 `transport/`、`runtime/` 与 `AsyncIoHealthProbe` 落地，但业务内核已暴露出七类结构性架构问题：

1. **架构门禁存在 87.7% 盲区，扁平巨文件持续蔓延**：`workbench-node/src/` 共 130 个代码文件（57,090 LOC），其中 90 个文件（50,084 LOC，占 87.7%）仍平铺在根目录，游离在 `check-arch.mjs` 规则 3～6 覆盖面之外；每轮新业务（如工作树新增的 2,330 行 `bot-conversational-setup.ts`）继续向根目录堆砌，导致 `check:arch` 持续“虚绿”。
2. **已有抽象被架空，状态机与高敏门控未入主链路**：`application/delivery/mandate-state-machine.ts` 全仓 0 调用，`queue-state-machine.ts` 未被 `unified-queue.ts` 使用（`transitionInternal()` 未做状态转移表校验）；`protocol/wire.ts` 中的双向高敏 Fail-Closed 门控全仓 0 调用，39 个扁平文件仍留存 195 处 `.strict()`/`strictObject()`。
3. **域间协作混杂且依赖循环回调网，事件总线退化为单一 UI 通知器**：`server.ts` 扇出达 66（内部模块 59），内联约 180 行跨领域胶水代码，并将“写前同步准入守卫”“同事务原子回退（Wave 2 FR-04.2）”与“异步域间通知”混杂在 15+ 条延迟闭包与 `setXxx()` 运行时双向循环网中；`DomainEventBus` 仅有 `RealtimeHub` 1 个订阅者，10 个 HTTP 路由文件散落 110 处手写脏检测 `ctx.bus.emit`，且多处事件缺少精确聚合 ID 引发通配唤醒。
4. **聚合与持久化边界失守**：64 个文件直接导入 `store.js`，`storage/repositories/` 仅 122 行；**82 种现役 `workbench_records.kind`**（外加 `adopt` 只读校验的 3 种旧租约）被跨模块混写（如 `job` 跨 20 个文件、`botCatalog`/`botAssistantOptions`/`botConversation` 各跨 8 个文件）；`bot-overview.ts` 构造器注入 13 个参数跨全系统拼装视图；`store.close()` 对 WAL `wal_checkpoint(TRUNCATE)` 返回值做 best-effort 吞错，与 W2-DEF-01 FR-05.3 口径不一致；`saveReceipt` 与 `acknowledgeRequest` 的 5 处现役调用位于事务之外，存在主状态与回执崩溃分裂窗口。
5. **Agent 宿主防腐层名存实亡**：`AgentRuntimeRegistry.runPrompt()` 全仓 0 调用（仅 1 个路由调过 `probe`/`listModels`），**14 个执行模块**绕过适配器直连 `dsh-acp.ts` 与 `pi-runtime.ts`，另有 3 个模块直接导入其内部共享工具/常量，7 个上层文件泄漏 25 处 `pi/dsh` 协议与工具名前缀分支，且 `pi-runtime.ts` 横向导入 `dsh-acp.ts` 内部类。
6. **前后端契约分裂、实时通道建而不用**：`ui/src/`（437 代码文件 / 64,054 LOC）与后端手写重复 350+ TS DTO，且前端 Zod v3.25.76 与后端 Zod v4.6.7 大版本分裂；后端已实现 `WS /api/changes/ws`（`realtime-topics-v1` 4 类主题），但前端 0 处使用 WebSocket，仍靠粗粒度 `/api/changes` 触发整接口重拉并叠加 **11 处业务定时轮询**，同时在多视图间靠 `provide/inject` 伪造局部 Snapshot 拼装 5 份状态副本，`views/Bots/` 堆积 3 个千行级 SFC（`Bots/index.vue` 1,663 行、`DeliveryPanel.vue` 1,179 行、`DeliveryAutonomyPanel.vue` 992 行）。
7. **跨运行时过渡债造成隐性断裂**：Rust `src/workbench/node_runtime.rs` 尚未转发 `src/cli.rs` 中已定义且 `workbench-node` 已承接的 `DshView`、`DshProposal`、`SpecReview` 以及携带 `--dsh-session-id` 的 `SpecEdit`/`SpecEditResolve`；`desktop.ts` 开发模式、`workbench-node/electron-builder.yml` 生产打包与 `plugins/dsh-workbench/build.mjs` 均仍硬编码依赖旧 Tauri `desktop/` 目录下的图标与菜单栏资源；SQLite WAL v4 事实上已使旧 Rust `check_projection_schema`（硬编码要求 v3/`delete`）不可用。

本规格的目标是在**完整守住既有五大历史护栏与 SQLite Schema v3/v4 零表结构变更**的前提下，通过 **Phase 0 → Phase 1 → Phase 2** 渐进演进，达成六项可观察治理结果：

- 静态架构门禁覆盖 `workbench-node/src/` 全仓并冻结根目录，按阶段逐步收紧 12 条边界规则，任何新业务代码必须归属 7 大 DDD 限界上下文，跨上下文仅通过显式公共门面通信；
- 核心 8 个领域状态机全部收口到零 I/O 纯函数并在主链路生效，高敏写入双向 Fail-Closed 门控在业务主链路真实生效；
- 跨上下文协作严格按“写前同步 Port / 同事务原子写 Port / `UnitOfWork` 事务后强类型领域事件”三分法解耦，彻底解散 `server.ts` 运行时循环回调网与路由层 110 处手写 `bus.emit`；
- 全部 **82 种现役 `workbench_records.kind`** 确立唯一限界上下文写归属，路由层彻底隔离裸 `store`，`BotOverview` 解耦为只读投影查询视图；
- 现役 `pi`/`dsh` 双宿主全部收口至协议无关的 `AgentExecutionPort`（14 个执行模块全迁移 + 共享工具下沉），2026-12-08 记忆演进与对话式创建收编进 `contexts/bot-cognition` 并抽离独立三层记忆/上下文编译器；
- 同仓单包统一 Zod v4 共享契约源；服务端通过 `realtime-topics-v2` 能力位扩展 WS 主题与逐主题鉴权并保持旧端/旧服降级兼容，前端全面切换 `WS /api/changes/ws` 主题订阅与 `@pinia/colada` 查询缓存失效，彻底移除 11 处业务定时轮询与伪造局部 Snapshot；补齐 Rust CLI 真实漏转发项、完成 Electron/插件全链路静态资源解耦并修补 WAL 停服校验与事务回执缺口。

> **功能验收与预期工程改善的区分**：本规格 AC-01～AC-12 核验上述边界门禁、8 个状态机与高敏门控生效、三分法域间解耦与崩溃对账、82 类仓储单一写归属、Agent 双宿主防腐、记忆编译器与数据主权、共享契约与 Zod v4 统一、前端 `realtime-topics-v2` WS 主题失效无轮询与降级、WAL 停服校验/事务回执/清理可观测/CLI 转发/资源解耦及五大护栏零退化。预期研发与运行改善（如单页并发下 DB 读放大下降、新增功能改动文件数减少、维护心智减轻）尚无实测基线，待 Phase 0–2 落地后基于实测数据复盘，不作为静态验收承诺。

## 需求与验收

> 同一操作可核对多条条件，按结果分别记录。旧记录请按[原验收编号对照](#原验收编号对照)查阅。

### FR-01 全域静态边界门禁与分阶段根目录冻结

维护者能在纯 Node.js 环境检查全部适用源码，独立定位根目录、客户端、上下文、领域、存储及循环依赖违规。规则按 FR-11 分阶段启用，根目录允许清单只减不增。

[查看完整规则与例外](#细则--全域静态边界门禁与分阶段根目录冻结)。

#### 验收条件

| 验收编号 | 对应需求 | 前提与操作 | 可观察结果及不变项 | 验收方式 | 场景 / 边界 |
| --- | --- | --- | --- | --- | --- |
| AC-01 静态分层边界 | FR-01 | 对完整工作台 Node 源码在纯 Node.js 环境执行 `check:arch`，核对实际扫描集合。 | 基线覆盖全仓适用源码，零违规，退出码为零。 | 实测 | 正常基线 |
| AC-ARC-01 根目录冻结 | FR-01、FR-11 | 从 Phase 0 起，在 `src/` 根目录新增未列入允许清单的业务 TypeScript 文件，单独执行架构检查。 | 按 R3 拒绝，标明新增文件并返回非零退出码。 | 实测 | Phase 0 |
| AC-ARC-02 客户端依赖边界 | FR-01 | 仅在 `client.ts` 引入工作台存储实现并检查。 | 按 R1 报出叶模块依赖违规，退出码非零。 | 实测 | 客户端 |
| AC-ARC-03 上下文公开入口 | FR-01、FR-11 | 完整启用分层规则后，从另一上下文直接导入内部文件而非公开的 `index.ts`。 | 按 R4 标出跨上下文违规，退出码非零。 | 实测 | Phase 2 |
| AC-ARC-04 领域层隔离 | FR-01、FR-11 | 在一个上下文的 `domain/` 中单独引入 `node:fs` 并检查。 | 按 R6 标出领域层 I/O 依赖，退出码非零。 | 实测 | Phase 2 |
| AC-ARC-05 存储访问边界 | FR-01、FR-11 | 分别在路由和用例层直接调用 `extensionRows`，每次只保留一种反例。 | 按生效的存储访问规则指出违规位置，两次退出码都非零。 | 实测 | Phase 2 |
| AC-ARC-06 循环依赖 | FR-01、FR-11 | 在原本独立的两个模块间引入静态循环依赖并检查。 | 按 R5 报出循环关系，退出码非零。 | 实测 | Phase 0 |
| AC-ARC-07 工具链独立 | FR-01 | 使 Cargo 与 rustc 不在可用工具路径内，依次检查干净基线和六类反例。 | 所有检查均可完成，正常和拒绝结论均不依赖 Rust 工具链。 | 实测 | 纯 Node.js |

### FR-02 8 个纯状态机收口与高敏写入双向 Fail-Closed 门控实装

1. **激活并补齐 8 个零 I/O 纯状态机**：① Phase 0 立即接线既有 `MandateStateMachine`（12 态：`queued`～`terminated`/`superseded`/`ready_accept`，注意 Mandate 本身无 `revoked` 态）到 `bot-mandate`，接线既有 `QueueStateMachine` 到 `unified-queue`（`transitionInternal` 强制校验转移表），保留已接线的 `CoordinatorStateMachine`（含 `revoked` 态），删除重复枚举；② Phase 2 补齐 `DeliveryTask`（9 态）、`L1Draft`（4 态）、`Watcher`（5 态）、`CognitiveReview` 与 `MrTriage`（覆盖 `TriageBindingStatus` 3 态与 `TriageMrStatus` 4 态）纯状态机。非法跃迁一律返回明确 409 状态冲突错误且持久状态零修改。
2. **实装 `protocol/wire.ts` 双向高敏 Fail-Closed 门控**：所有涉及文件写入、Spec 编辑、Mandate/Coordinator 授权签发、权限提升、队列恢复或幂等摘要的高敏写入路径，必须接入 `parseSecurityConstraintObject` / `assertMandatorySecurityConstraints` / `assertServerCapability`；清理常规跨进程读/事件路径上的脆弱 `.strict()`，冻结发现文件 `protocolVersion=2` 与本地私有严格配置白名单保持不变。

#### 验收条件

| 验收编号 | 对应需求 | 前提与操作 | 可观察结果及不变项 | 验收方式 | 场景 / 边界 |
| --- | --- | --- | --- | --- | --- |
| AC-02 状态迁移与写入约束 | FR-02 | 存在 `terminated` Mandate、`revoked` Coordinator、`completed` 队列项、合法 DeliveryTask/L1Draft/Watcher/CognitiveReview/MrTriage（含 `TriageBindingStatus` 与 `TriageMrStatus`）实例，以及新旧双向跨版本高敏写载荷<br>1. 对全部 8 个状态机分别执行合法与非法状态跃迁；<br>2. 提交含未知安全约束字段（新端→旧服）及缺失强制安全约束（旧端→新服）的高敏写请求；<br>3. 提交含未知附加字段的常规只读查询与事件报文 | 1. 全部 8 个纯状态机在主链路真实生效：合法跃迁通过，非法跃迁返回 409 且持久状态零修改；<br>2. 双向高敏写请求均 Fail-Closed 拒绝且文件/DB 零副作用；<br>3. 常规只读/事件兼容未知附加字段且发现文件 `protocolVersion=2` 字段集不变 | 实测 | 8 状态机实装 + 双向高敏 Fail-Closed |

### FR-03 三分法跨上下文协作、`UnitOfWork` 事务后领域事件与组合根瘦身

1. **严格区分三类跨上下文交互，禁止误用异步事件破坏强一致不变量**：
   - **写前同步准入守卫与只读查询**：如队列恢复前守卫（原 `setBeforeResumeHook`）、Triage 新鲜度校验（原 `setTriageFreshnessChecker`）与工程写锁占用核验，改以同步只读 Port 依赖倒置注入，在写入前同步裁决 409 拒绝；
   - **单事务强一致跨聚合状态翻转**：如落实 Wave 2 FR-04.2（Coordinator 联标旧时须原子将受影响的 `saved` 态 `teamPendingReport` 翻转为 `review` 防止误提交），通过 `UnitOfWork` 同事务 `TransactionScope` 调用 `team-forge` 受控写 Port，维持单次 SQLite `BEGIN IMMEDIATE` 原子性；
   - **最终一致事务后领域事件**：写侧经 `UnitOfWork`（包装 `store.commitEffects()`/`store.mutate()`）原子落库并收集强类型领域事件，**仅在 `COMMIT` 成功后**统一向 `DomainEventBus` 派发；事务回滚时零事件发出。
2. **事件载荷与组合根瘦身**：所有聚合事件强制携带精确资源标识（`jobId`/`deliveryId`/`mandateId`/`coordinatorId`/`specId`/`projectId`/`conversationId`/`setupId` 等）消除通配惊群；解散 `server.ts` 15+ 条跨服务 `setXxx()` 循环回调与 ~180 行内联胶水逻辑；清除 10 个路由文件内 110 处手写 `ctx.bus.emit`；删除 `server.ts` 重复的 `mandates.close()` 注册并保留 `writers` 栅栏的 `onTimeout: accountUnclosedWriters`。
3. **事件异常与崩溃对账边界（遵循 Q3）**：本轮不增 Outbox 轮询器；任一下游订阅器异常均隔离捕获并写入结构化诊断日志，不回滚已提交主状态；同步增强 `startupReconcile()` 对最终一致事件链的幂等收敛——在严守“崩溃全暂停、绝不自动派发新写入节点”红线前提下，允许重启对账只读回填已终态子 Mandate 的 `frozenOid` 关联、收敛已归档/删除 Bot 残留活跃 Watcher 为关闭态，并提示用户复核待处理 L1 草稿/待报项。

#### 验收条件

| 验收编号 | 对应需求 | 前提与操作 | 可观察结果及不变项 | 验收方式 | 场景 / 边界 |
| --- | --- | --- | --- | --- | --- |
| AC-03 跨上下文协作 | FR-03 | 已配置 Mandate + Coordinator 多仓 DAG + 关联 `saved` 态 `teamPendingReport` + 活跃实时订阅端<br>1. 核查 `server.ts`（`composition.ts`）与全部 10 个路由文件；<br>2. 触发未满足写前守卫的队列恢复；<br>3. 触发 Coordinator 上游变更联标旧；<br>4. 执行交付冻结成功路径与 409 回滚路径；<br>5. 注入下游事件订阅器异常并重启触发 `startupReconcile` | 1. `server.ts` 0 条跨服务 setter 环、无重复 `mandates.close()`（保留 `onTimeout: accountUnclosedWriters`），路由 0 处手写 `ctx.bus.emit`；<br>2. 写前守卫前置 409 拒绝；<br>3. Coordinator 联标旧在同事务内原子翻转 `teamPendingReport → review`；<br>4. 成功路径提交后发布带精确聚合 ID 的领域事件，回滚路径零事件发出；<br>5. 订阅器异常不破坏主状态并记诊断日志，重启对账在严守“崩溃全暂停”下幂等收敛只读关联与归档 Watcher | 实测 | 三分法域间解耦 + 原子不变量 + 异常恢复 |

### FR-04 7 大限界上下文切分与全部 82 类记录“一聚合一仓储”数据主权

1. 将 `workbench-node/src/` 按 7 大限界上下文垂直组织（`spec-governance`、`delivery-autonomy`、`bot-cognition`、`team-forge`、`agent-runtime`、`execution-sandbox` 及 `kernel`），并按“领域规则 / 应用用例 / 端口与适配 / 仓储”拆解 Top 6 上帝模块（`bot-delivery`、`bot-conversational-setup`、`bot-mandate`、`local-bots-admin`、`mr-triage`、`bot-team-bridge`）。
2. **维持 SQLite Schema v3/v4 零表结构变更**（遵循 Q1/Q2），在逻辑层为全部 8 张业务核心表、系统表与 **82 种现役 `workbench_records.kind`**（另注明 `adopt` 只读拦截的 3 种旧租约归 `kernel`）确立唯一写归属上下文与强类型仓储（详见配套设计附文归属矩阵），其中被 20 文件直写的 `job` 统一收口至 `kernel` `JobLedgerRepository` 并通过受控 `JobLedgerPort` 访问。Phase 2 开启静态门禁禁止在对应仓储外裸调扩展表，并禁止 `transport/http/context.ts` 向路由暴露裸 `store`。
3. **轻量 CQRS 读模型解耦**：`BotOverview` 重构为基于领域事件失效与只读 Query Port 的读模型聚合器，移除对 13 个构造参数/写服务的直接耦合。

#### 验收条件

| 验收编号 | 对应需求 | 前提与操作 | 可观察结果及不变项 | 验收方式 | 场景 / 边界 |
| --- | --- | --- | --- | --- | --- |
| AC-04 仓储归属 | FR-04 | `workbench-node` 全仓（SQLite Schema v3 或 v4，82 种现役 `workbench_records.kind`）<br>1. 核查 7 大限界上下文仓储注册表、Schema `sqlite_schema` DDL 与 `transport/http/context.ts`；<br>2. 跨多域执行 Spec、Delivery、Mandate、Bot、Team、Memory、Job 读写并拉取 `BotOverview`；<br>3. 尝试从非拥有仓储外裸写对方 `kind`（含 `job`） | 1. SQLite 表结构维持 v3/v4 零变更，82 种现役 `kind` 全部有唯一写归属仓储（`job` 收口至 `JobLedgerRepository`），`context.ts` 不暴露裸 `store`；<br>2. `BotOverview` 解耦写服务直接注入且视图与权威状态一致；<br>3. 跨边界裸写被静态门禁拦截 | 实测 | 7 上下文 + 82 类单一写仓储 + CQRS-lite |

### FR-05 `AgentExecutionPort` 彻底防腐隔离（DSH / Pi）

1. 将 `adapters/agent-runtime/` 升级为 `contexts/agent-runtime/`，定义协议无关的 `AgentExecutionPort`（探测、模型列表、角色默认模型解析、逻辑工具名映射、会话准备/恢复、流式轮次执行、取消中断与标准错误分类），彻底移除 `types.ts` 对 `dsh-acp.ts` 与 `pi-runtime.ts` 专有类型的反向依赖。
2. 下沉共享工具与常量（`StderrRingBuffer`、`EditServerHandle`、`isProtectedFileName`、`normalizeRelativePath`、`DSH_SANDBOX_EXEC_PATH`）至 `kernel/` 或 `contexts/agent-runtime/shared/`，切断 `pi-runtime.ts → dsh-acp.ts` 横向耦合及 `bot-delivery-worktree`/`scoped-verifier`/`bot-mandate-types` 对宿主实现文件的直接引用。
3. 全部 **14 个执行模块**（`local-bot-rounds`、`bot-delivery`、`bot-mandate`、`bot-mandate-executors`、`bot-cognitive-review`、`bot-l1-draft`、`mr-triage`、`progress-pilot-model`、`local-bots-admin`、`bot-conversational-setup`、`local-settings`、`bot-handoff`、`bot-memory-evolution`、`bot-setup-guide`）统一改经 `AgentExecutionPort` 调用，消灭业务层 25 处 `pi/dsh` 协议与工具名分支，Phase 1 开启 `NO_DIRECT_AGENT_HOST` 全仓拦截。
4. 覆盖现役 `pi` 与 `dsh` 两类宿主（历史 Grok 保持只读历史可查），端口契约保持协议无关以预留 Phase 3 第三运行时注册位。

#### 验收条件

| 验收编号 | 对应需求 | 前提与操作 | 可观察结果及不变项 | 验收方式 | 场景 / 边界 |
| --- | --- | --- | --- | --- | --- |
| AC-05 宿主运行和历史查询 | FR-05 | 本机可探测 `pi` 与 `dsh` 双宿主（含模拟取消、缺失与平台受限场景）及一条历史 Grok 只读记录<br>1. 检查全部 14 个执行模块与 3 个共享工具引用方对 `dsh-acp`/`pi-runtime` 的导入关系；<br>2. 分别经 `AgentExecutionPort` 在 `pi` 与 `dsh` 下执行探测、模型列举、轮次执行、工具映射与中途取消；<br>3. 查询历史 Grok 记录 | 1. 全仓除 `contexts/agent-runtime/` 外 0 处导入 `dsh-acp`/`pi-runtime`，业务层 0 处 `pi/dsh` 分支，`pi` 与 `dsh` 无横向耦合；<br>2. 两宿主状态流转、工具映射、取消（零孤儿进程）与错误分类行为一致；<br>3. 历史 Grok 记录仍只读可查 | 实测 | Agent 防腐层 + 14 模块全迁移 + 历史兼容 |

### FR-06 Bot 认知域收编与三层记忆/上下文编译器解耦

1. 将 2026-12-08 记忆演进与对话式创建能力统一收编至 `contexts/bot-cognition/`，拆解 2,330 行的 `bot-conversational-setup.ts` 为领域规则、引导用例、快照回滚与仓储子模块。
2. 抽离独立的 `Memory & Context Compiler` 领域服务，明确隔离 **Tier 1 Core（常驻强预算块与分类 Delta 同步）/ Tier 2 Recall（48h 情景日志与三项受控只读检索工具）/ Tier 3 Archival（双源只读项目事实含随仓 `CONTEXT.md`/`docs/project-facts.md`）**，从 `local-bot-rounds` 中剥离提示词与记忆拼装逻辑。
3. **数据主权硬红线**：个人单聊记忆、情景日志、交接摘要、抑重指纹与本机项目事实严格隔离在 `contexts/bot-cognition` 本地仓储内，静态门禁 `MEMORY_SOVEREIGNTY` 与运行时边界双重禁止经 `contexts/team-forge` 上送 `team-serve`；配置保存、提案暂不采用与引导切换严守零隐式模型运行红线。

#### 验收条件

| 验收编号 | 对应需求 | 前提与操作 | 可观察结果及不变项 | 验收方式 | 场景 / 边界 |
| --- | --- | --- | --- | --- | --- |
| AC-06 记忆与团队交付 | FR-06 | `contexts/bot-cognition` 已收编记忆演进与对话式创建；配置个人单聊记忆、48h 情景日志、本机项目事实（含随仓 `CONTEXT.md`）并连接 `team-serve`<br>1. 构造反例在 `contexts/team-forge/` 中尝试导入记忆仓储运行 `check:arch`；<br>2. 独立验证 `Memory & Context Compiler` 在预算上限内对三层记忆的确定性组装；<br>3. 执行对话式创建提案与配置保存/回滚；<br>4. 执行团队上报与交付物上传并检查全部外发载荷 | 1. 静态门禁 `MEMORY_SOVEREIGNTY` 阻断 `team-forge` 导入记忆仓储；<br>2. 三层记忆组装遵循预算与只读隔离，配置保存/暂不采用/切换引导零隐式模型运行；<br>3. 全部外发 `team-serve` 载荷中零个人记忆、零情景日志、零交接摘要、零本机项目事实 | 实测 | 认知域收编 + 静态/运行双隔离 + 三层记忆编译 |

### FR-07 同仓单包统一共享契约与全仓 Zod v4 对齐

1. 延续 D-03 轻构建原则（遵循 Q4），在 `workbench-node/src/protocol/` 按限界上下文建立唯一权威契约目录，覆盖 HTTP DTO、WS 主题事件帧、OpenUI/A2UI 协议与 DSH 工具栏模型。
2. 将 `ui/` 依赖的 Zod 从 v3 升级至与 `workbench-node/` 一致的 **Zod v4**，确保 `ui/` 与后端共享同一类型与运行时 Schema，逐步清除 `ui/src/services/` 中 350+ 手写重复 DTO；`plugins/dsh-workbench/` 保持零运行时 `zod` 外部依赖，仅通过 `import type` 消费纯共享类型定义。
3. 保持 `protocol/` 零服务端实现依赖（受 `LEAF_BOUNDARY` 保护），构建期校验前端与插件产物无服务端代码混入且 `ui/` 仅解析单一 Zod v4 实例。

#### 验收条件

| 验收编号 | 对应需求 | 前提与操作 | 可观察结果及不变项 | 验收方式 | 场景 / 边界 |
| --- | --- | --- | --- | --- | --- |
| AC-07 共享契约 | FR-07 | 完整 `workbench-node/`、`ui/` 与 `plugins/dsh-workbench/`<br>1. 核查 `workbench-node` 与 `ui` 的 `package.json` Zod 版本及 `plugins/dsh-workbench` 运行时依赖；<br>2. 核查 `ui/src/services/` 重复 DTO 清退结果，执行三端 typecheck 与构建并检查产物依赖树 | 1. `workbench-node` 与 `ui` 统一为单一 Zod v4，`plugins/dsh-workbench` 仅通过 `import type` 消费纯类型且保持零运行时 `zod` 外部依赖；<br>2. 三端 typecheck 与构建全部通过，前端与插件产物零服务端实现混入；<br>3. 未新增 `pnpm-workspace.yaml` 多包复杂度 | 实测 | 单一共享契约 + Zod v4 统一 + 插件零膨胀 |

### FR-08 `realtime-topics-v2` 主题实时化、逐主题鉴权与 `@pinia/colada` 前端收敛

1. **能力位协商与向后兼容**：后端在 `/api/node-session` 握手能力清单中新增 **`realtime-topics-v2`** 能力位，在既有 `v1` 4 类主题（`directory`、`queue`、`job:<id>`、`delivery:<id>`）基础上扩展 5 类主题（`spec:<specId>`、`project:<projectId>`、`bots:overview`、`bots:setup`、`team`），所有主题 ID 均做格式白名单校验；**状态修订主题帧与 `/api/changes` 均启用 50～100ms 短窗口 coalescing 折叠**，且推送载荷仅含修订号与聚合 ID，严禁泄露本机敏感路径。当新版前端连接仅声明 `realtime-topics-v1` 的旧服时，仅订阅 `v1` 主题并自动退回 `/api/changes` 修订信号驱动对应 Query 刷新（不向旧服发 `v2` 主题致 `INVALID_INPUT` 失活）。
2. **逐主题鉴权矩阵**：`WS /api/changes/ws` 认证首帧沿用现有纯会话 token 字符串（非 `Bearer ` 前缀），严格按 9 类主题 × 四档身份（`owner`/`local`/`dsh 可办理`/`dsh 只读`）独立鉴权（详见下文权限矩阵），未授权主题返回结构化拒绝且不断开既有合法订阅，继续执行单连接/全局主题上限与全通道背压隔离。
3. **前端缓存收敛与消灭 11 处业务轮询**：前端引入 Pinia + `@pinia/colada` 建立单一服务端异步读缓存层，废弃 `useSpecDetailWorkbench` / `useProjectDetailWorkbench` 以 `provide/inject` 伪造局部 Snapshot 拼装 5 份副本的模式；建立全局单例 WS 主题客户端随路由动态订阅并触发精准 `invalidateQueries`（保留单 Job `/api/jobs/:id/events` NDJSON 流式增量渲染），**彻底移除全仓 11 处业务定时轮询**（`Bots/index.vue`、`DeliveryPanel`、`DeliveryAutonomyPanel`、`BotSetupGuidePanel`、`Jobs/index.vue`、`useProgressPilot`、`TeamSpecList`、`TeamLifecyclePanel`、`ExternalLinks`、`RunArtifacts`、`useWorkbenchVerification`；纯本地 UI 计时器如 `BotTraceDialog`/`ConversationReasoning` 豁免）。
4. **拆解巨型 SFC**：拆解 `Bots/index.vue`（1,663 行）、`DeliveryPanel.vue`（1,179 行）、`DeliveryAutonomyPanel.vue`（992 行），将草稿防抖保存、409 冲突合并与乐观回执下沉为独立可测 composable 与 Pinia Draft Store，保证草稿编辑态独立于读缓存失效。

#### 验收条件

| 验收编号 | 对应需求 | 前提与操作 | 可观察结果及不变项 | 验收方式 | 场景 / 边界 |
| --- | --- | --- | --- | --- | --- |
| AC-08 双轨实时订阅 | FR-08 | 已启动支持 `realtime-topics-v2` 的本机服务，及模拟仅声明 `realtime-topics-v1` 的旧服；同时打开工作台、Spec 详情、Bots 总览、对话引导面板、Delivery/Autonomy 与活跃作业页<br>1. 核查 WS 首帧纯 token 认证、网络面板定时请求与 9 类主题订阅行为；<br>2. 触发单交付/单引导/单作业变更并观察其他页面是否冗余重拉，模拟突发写入校验 `/api/changes` 与主题帧 coalescing；<br>3. 用新版前端连接仅支持 `v1` 的旧服；<br>4. 断开 WS 后重连，校验缓存重同步与本地未保存草稿；<br>5. 模拟 DSH 只读会话订阅 `bots:setup` 及慢连接背压 | 1. 前端以单一 `WS /api/changes/ws` 驱动 `@pinia/colada` 精准 `invalidateQueries`，11 处业务定时轮询清零（纯本地 UI 计时器豁免），局部伪造 Snapshot 移除；<br>2. 突发写入正确折叠，无关页面零冗余重拉；<br>3. 连 `v1` 旧服时优雅降级无 `INVALID_INPUT` 失活；<br>4. 断线重连自动重同步且独立草稿编辑态零丢失；<br>5. DSH 只读越权主题被拒不断开合法订阅，慢连接隔离不影响健康端 | 实测 | `realtime-topics-v2` + 旧服降级 + 消 11 处轮询 |
| AC-09 视图与实时事件 | FR-08 | `ui/src/views/Bots/` 拆解后版本及抽离的 `useBotDraftSync` 等 composable<br>1. 脱离 SFC 独立运行确定性验证：测试 `useBotDraftSync` 防抖保存、并发修改触发 409 冲突合并、乐观回执与 `stalled` 503 草稿保留；<br>2. 回归验证 `Bots/index.vue`、`DeliveryPanel.vue`、`DeliveryAutonomyPanel.vue` 既有页面交互 | 1. 独立 composable 确定性验证全部通过（防抖、409 合并、503 零丢稿）；<br>2. 原三大千行组件已按子域拆解，既有交互流程与视觉表现零回退 | 实测 | 巨型 SFC 拆解 + Composable 确定性验证 |

### FR-09 存储容灾缺口修补、清理可观测性与跨运行时收口

1. **WAL 停服校验与事务守卫修补**：① 修复 `store.close()` 静默吞错问题，按 W2-DEF-01 FR-05.3 执行 `PRAGMA wal_checkpoint(TRUNCATE)` 并显式校验 `busy === 0 && log === checkpointed`；若受外部占用受阻，输出明确结构化诊断告警，**同时仍须执行 `db.close()` 并释放 OS 目录锁**（防止残留死锁；仅离线 `downgradeToDelete` 受阻时拒绝降级并保留原 WAL 库）；② 为 6 个旧核心表低层写方法（`saveProject`、`saveSpec`、`saveStageRecord`、`saveQuestionResponse`、`saveConfirmation`、`appendHistory`）补齐 `db.isTransaction` 强制守卫；③ 将 `saveReceipt` 与 `acknowledgeRequest` 的 5 处现役事务外调用（`projects-specs.ts:329`、`local-backup-maintenance.ts:273,549,611`、`local-recovery-disposal.ts:127`）统一收口至单事务提交后再强制 `db.isTransaction` 守卫，彻底消除主状态落盘与回执写盘之间的崩溃分裂窗口。
2. **跨介质清理可观测性**：取消 `bot-delivery-worktree` 等清理链路中的静默 `.catch(() => {})`，清理失败写入可观测诊断队列并在启动对账与维护动作中提供孤儿 Worktree / Session / `tmp/*` 巡检回收。
3. **Rust CLI 真实漏转发补齐与静态资源全链路解耦（遵循 Q2）**：① 补齐 `src/workbench/node_runtime.rs` 对 `DshView`、`DshProposal`、`SpecReview` 以及携带 `--dsh-session-id` 的 `SpecEdit`/`SpecEditResolve` 的转发，消除“已实现却报错未迁移”的断裂；**明确沿用 W2-DEF-01 FR-06.2 保留 Rust `yss workbench team` 独立团队客户端（10 个子命令不变）**；② 将全部桌面与插件依赖的静态资源（`32x32.png`、`menuBarTemplate.png`、`menuBarTemplate@2x.png`、`64x64.png`、`menu-bar.html/js/css`）迁出旧 Tauri `desktop/` 至 `workbench-node` 自有资产目录，同步切换 `desktop.ts`、`workbench-node/electron-builder.yml` 与 `plugins/dsh-workbench/build.mjs`，使 Electron 生产打包与 DSH 插件构建零依赖 `desktop/`；③ 正式声明放弃旧 Rust `read_node_projection` 对 Node SQLite 的直读兼容（旧 Rust 死代码与 `desktop/` 目录物理删除留待独立清理任务）。

#### 验收条件

| 验收编号 | 对应需求 | 前提与操作 | 可观察结果及不变项 | 验收方式 | 场景 / 边界 |
| --- | --- | --- | --- | --- | --- |
| AC-10 存储恢复和检出清理 | FR-09 | 启用 WAL v4 的数据目录；已编译含随包 Node 运行时的 Rust `yss` CLI；脱离 `desktop/` 目录的打包验证环境<br>1. 经 `yss workbench` 调用 `dsh-view`、`dsh-proposal`、`spec-review`、`spec-edit --dsh-session-id`、`spec-edit-resolve --dsh-session-id` 及 `team` 子命令；<br>2. 移除或隔离旧 `desktop/` 后分别执行 Electron 生产打包、菜单栏启动与 `plugins/dsh-workbench` 构建；<br>3. 模拟 WAL 正常停服与存在外部只读占用时的停服；<br>4. 验证 `recoveryRequired` 处置、备份/维护与 `/api/requests/:id/ack` 的单事务回执原子性；<br>5. 模拟 Worktree 清理失败并触发启动对账 | 1. 前 5 项 CLI 命令全部正确转发至 `workbench-node` 返回预期 JSON，`team` 继续由 Rust 独立执行无退化；<br>2. Electron 打包、菜单栏（含模板图标）与 DSH 插件构建零依赖 `desktop/` 全部成功；<br>3. WAL 正常停服校验通过，受阻时输出明确结构化告警且仍正常 `db.close()` 并释放 OS 目录锁；<br>4. 5 处现役回执调用全部在单事务内原子提交，无事务外抛错或分裂窗口；<br>5. Worktree 清理失败可观测并可在对账重试，不误删活跃目录 | 实测 | 真实 CLI 转发 + 全链路资源解耦 + WAL/回执/清理 |

### FR-10 五大历史护栏与进程外边界零退化

本轮全部重构必须 100% 保持以下既有红线零退化：① 单写者 OS 互斥锁（`workbench_lock.node`）、私有文件/inode 校验、SQLite Schema v3(`delete`) ↔ v4(`WAL`) 双向升降级、分裂态 409 `RECOVERY_REQUIRED` 与自包含在线备份/空目录校验还原；② `adopt` 严格终态白名单（含 `--carry-recovery-required` 不自动清锁）与统一 `recoveryRequired` 单事务原子处置；③ 五档身份边界（`owner`/`local`/`dsh 可办理`/`dsh 只读`/`delegatedBy`）、团队 Q8 逐 AC 签收权禁 DSH/受托账号与 `stalled` 停滞熔断（放行既有只读、视图建连与紧急止损，绝不自动杀进程）；④ Electron 零 Cargo/rustc 独立构建、主进程与私有 Node 24 分进程模型、`ServiceLifetime` LIFO 清理与写者超时未封闭落账；⑤ Bot 五层沙箱、Seatbelt 环境变量+文件双重凭据隔离+断网+源码副作用回滚、`.yss/` 禁写、崩溃全暂停、原型 4 层隔离预览，以及 `plugins/dsh-workbench` 进程外 HTTP/HMAC/Session 发现契约零破坏。

#### 验收条件

| 验收编号 | 对应需求 | 前提与操作 | 可观察结果及不变项 | 验收方式 | 场景 / 边界 |
| --- | --- | --- | --- | --- | --- |
| AC-11 旧行为与进程管理 | FR-10 | 完整覆盖五档身份（含 DSH 只读/可办理、团队受托）、`stalled` 探针触发、WAL v3↔v4 升降级、`adopt --carry-recovery-required`、`recoveryRequired` 处置、Seatbelt 验证与原型预览<br>逐项回归执行上述五大护栏及 `plugins/dsh-workbench` 嵌入联调 | 五大历史护栏 100% 保持原规格承诺（Q8 团队签收严禁 DSH/受托、`stalled` 503 阻断写放行止损、`adopt` 拒绝非法非终态、Seatbelt 双重隔离与副作用回滚、原型 4 层隔离）；DSH 插件经现有 HTTP/HMAC 协议零破坏正常嵌入 | 实测 | 五大护栏与插件契约零退化 |

### FR-11 分阶段演进门禁激活表与工作树衔接规则

Phase 0 → Phase 1 → Phase 2 按序推进且每阶段可独立验收交付，静态门禁按阶段递增激活：
- **Phase 0 必开**：既有 R1(`LEAF_BOUNDARY` 含 `client.ts`)、R2(`ENTRY_ISOLATION`)、R10(`NO_ROUTE_PLATFORM_HARDCODE`)、R11(`WIRE_SCHEMA_POLICY` 高敏入口实装)，新增 **R3(`ROOT_FREEZE`)** 与 **R5(`NO_CIRCULAR_IMPORTS`)**；
- **Phase 1 新增必开**：全仓 **R9(`NO_DIRECT_AGENT_HOST`)** 与 **R12(`MEMORY_SOVEREIGNTY`)**；
- **Phase 2 新增必开**：全仓 **R4(`CONTEXT_BARREL_ONLY`)**、**R6(`DOMAIN_PURITY`)**、**R7(`SINGLE_WRITER_STORE`)** 与 **R8(`NO_RAW_STORE_IN_TRANSPORT`)**。
Phase 0 须先与当前 2026-12-08 工作树基线对齐；任何阶段不得破坏独立 Electron 桌面、Rust CLI 随包与 DSH 插件既有打包链路。

**共享验收**　[AC-ARC-01、AC-ARC-03、AC-ARC-04、AC-ARC-05、AC-ARC-06](#fr-01-全域静态边界门禁与分阶段根目录冻结)。

#### 验收条件

| 验收编号 | 对应需求 | 前提与操作 | 可观察结果及不变项 | 验收方式 | 场景 / 边界 |
| --- | --- | --- | --- | --- | --- |
| AC-12 分阶段启用 | FR-11 | Phase 0、Phase 1、Phase 2 各阶段交付节点<br>按 Phase 0 → Phase 1 → Phase 2 逐阶段核验对应门禁激活清单，核查四端打包链路，并执行范围外反例检查（SQLite `sqlite_schema`/`user_version`、仓库根目录、Rust `src/workbench/` 与 `desktop/` 目录） | 1. 各阶段递增门禁与退出条件均可独立通过，四端打包链路零破坏；<br>2. `sqlite_schema` 与 `user_version` 严格维持 3/4；仓库根未新增 `pnpm-workspace.yaml`；未在本轮误删 `src/workbench/` 与 `desktop/` 或混入 Phase 3 范围外实现 | 实测 | 分阶段门禁递进 + 范围外反例核验 |

## 业务范围与约束

### 原验收编号对照

旧版决定与实测只说明当时的范围。查阅原场景时，需一并查看保留原号的条件和从中拆出的结果。相同编号不自动沿用旧结论。

- 原 AC-01 静态分层边界，另见 AC-ARC-01 至 AC-ARC-07。

### 业务规则细则

#### 细则 · 全域静态边界门禁与分阶段根目录冻结

对应 [FR-01](#fr-01-全域静态边界门禁与分阶段根目录冻结)。

1. 升级纯 Node.js 静态架构门禁（`check-arch.mjs`，零 Rust 工具链依赖），校验范围覆盖 `workbench-node/src/` 全仓（含根目录与全部 `contexts/*`、`kernel/*`、`protocol/*`、`transport/*`、`entrypoints/*`），并继续保护既有 `protocol/**` 与 `client.ts` 的零服务端依赖叶层边界（`LEAF_BOUNDARY`）。
2. **根目录冻结红线（Phase 0 即刻启用）**：维护显式遗留白名单，严禁在 `workbench-node/src/` 根目录新增任何业务源文件；随 Phase 1–2 迁移推进，白名单只减不增。
3. **DDD 依赖方向硬约束（按 FR-11 分阶段全开）**：① `protocol/**` 与 `client.ts` 零服务端依赖；② 各 `contexts/<bc>/domain/` 零 `node:fs`/`child_process`/`http`/`express`/`store`/外部运行时依赖；③ 跨上下文导入仅允许指向目标上下文根 `index.ts`；④ 全局零静态循环依赖（Phase 0 消除 `spec-reads.ts ↔ workbench.ts` 循环环）；⑤ 除 `entrypoints/cli` 的 `serve`/`adopt`/离线维护按需动态导入外，桌面与常规 CLI 入口禁止静态引入服务端实现。

### 采用版本与来源

| 材料 | 位置与采用范围 | 版本或读取时点 |
| --- | --- | --- |
| 前置架构底座主规格与附文 | [`2026-12-07-workbench-node-architecture-foundation-spec.md`](../2026-12-07-workbench-node-architecture-foundation/2026-12-07-workbench-node-architecture-foundation-spec.md)（FR-01～FR-10、D-03 单包约束）与 [`design.md`](../2026-12-07-workbench-node-architecture-foundation/2026-12-07-workbench-node-architecture-foundation-design.md) | `dsh@ef1d07f`（2026-12-08 读取） |
| 旧 Rust 退役与 SQLite WAL 规格 | [`2026-12-07-workbench-rust-retirement-and-wal-spec.md`](../2026-12-07-workbench-rust-retirement-and-wal/2026-12-07-workbench-rust-retirement-and-wal-spec.md)（FR-01～FR-06：`adopt` 严格白名单、统一 `recoveryRequired` 处置、WAL v3↔v4 升降级与停服 checkpoint 校验、FR-06.2 保留 Rust `yss workbench team`） | `dsh@ef1d07f`（2026-12-08 读取） |
| Bot 自治、团队桥接与认知演进规格 | [`bot-bounded-autonomy-spec.md`](../2026-12-07-bot-bounded-autonomy/2026-12-07-bot-bounded-autonomy-spec.md)、[`bot-team-collaboration-bridge-spec.md`](../2026-12-07-bot-team-collaboration-bridge/2026-12-07-bot-team-collaboration-bridge-spec.md)（FR-04.2、Q8 签收权、数据主权）、[`bot-context-and-memory-evolution-spec.md`](../2026-12-08-bot-context-and-memory-evolution/2026-12-08-bot-context-and-memory-evolution-spec.md) 与 [`bot-conversational-creation-spec.md`](../2026-12-08-bot-conversational-creation/2026-12-08-bot-conversational-creation-spec.md) | `dsh@ef1d07f` + 2026-12-08 工作树实查 |
| 全栈源码现状与耦合审计 | `workbench-node/src/`（130 代码文件 / 57,090 LOC，根目录 90 文件 / 50,084 LOC）、`ui/src/`（437 代码文件 / 64,054 LOC）、`src/workbench/`（113 文件 / 77,011 LOC）、`plugins/dsh-workbench/`、`workbench-node/scripts/check-arch.mjs` | 2026-12-08 本地磁盘快照实查（含工作树未提交变更） |
| 开源社区架构对标基线 | OpenHands（EventStream）、OpenCode（Client-Server Bus + SSE/WS）、Vibe Kanban（Worktree + 统一 Executor）、Superset/Paradev、Paperclip（Adapter + 有界自治）、Cline/Roo Code（显式 FSM）、OpenClaw + Letta（三层记忆 + 网关隔离）、Pi (`pi-mono`) 与 Zed ACP | 2026-12-08 公开文档与仓库调研（仅作范式借鉴，非外部运行时依赖） |
| 配套架构设计附文 | [`2026-12-08-workbench-ddd-architecture-evolution-design.md`](2026-12-08-workbench-ddd-architecture-evolution-design.md)（7 限界上下文蓝图、82 类现役 `workbench_records.kind` 归属表、12 条门禁规则、9 类 WS 主题鉴权与失效映射、Phase 0–2 演进清单） | 2026-12-08 随本规格同步修订 |
| 本轮决策澄清 | 会话 `/grill-me` 澄清 Q1–Q7（2026-12-08 用户逐项确认） | 见文末「本次确认与适用决定」 |

### 范围与非目标

#### 本次范围（Phase 0–2 纳入主验收）

1. **Phase 0 · 止血与立规**：
   - 升级 `workbench-node/scripts/check-arch.mjs`：覆盖全仓并启用 `ROOT_FREEZE`（根目录遗留白名单冻结，禁止新增业务文件）、`NO_CIRCULAR_IMPORTS`（消除 `spec-reads.ts ↔ workbench.ts` 循环依赖）及既有规则（含 `LEAF_BOUNDARY` 对 `protocol/**` 与 `client.ts` 的保护）；
   - 接线既有 `mandate-state-machine.ts` 与 `queue-state-machine.ts`，并在高敏写入口启用 `protocol/wire.ts` 双向 Fail-Closed 门控；
   - 修补 `store.close()` 对 WAL `wal_checkpoint(TRUNCATE)` 返回值的强校验（受阻时记录明确结构化诊断告警且继续 `db.close()` 与释放 OS 目录锁），为 6 个旧核心表低层写方法补齐 `db.isTransaction` 守卫，并将 `saveReceipt` 与 `acknowledgeRequest` 的 5 处现役事务外调用收口至单事务提交；删除 `server.ts` 重复的 `mandates.close()` 注册（保留 `writers` 栅栏的 `onTimeout: accountUnclosedWriters`）；
   - 补齐 Rust `src/workbench/node_runtime.rs` 对 `DshView`、`DshProposal`、`SpecReview` 以及带 `--dsh-session-id` 的 `SpecEdit`/`SpecEditResolve` 的转发（**继续保留 Rust `yss workbench team` 独立团队客户端**，遵循 W2-DEF-01 FR-06.2）；将菜单栏页面及全部图标资产（`32x32.png`、`menuBarTemplate.png`、`menuBarTemplate@2x.png`、`64x64.png`、`menu-bar.*`）迁出旧 Tauri `desktop/` 目录并同步切换 `desktop.ts`、`workbench-node/electron-builder.yml` 与 `plugins/dsh-workbench/build.mjs`；正式声明放弃旧 Rust `read_node_projection` 对 Node SQLite 的直读兼容。
2. **Phase 1 · 内核解耦与防腐落真**：
   - 落真 `contexts/agent-runtime` 的 `AgentExecutionPort` 防腐层，下沉共享工具/常量（`StderrRingBuffer`、`EditServerHandle`、`isProtectedFileName`、`normalizeRelativePath`、`DSH_SANDBOX_EXEC_PATH`），切断 `pi-runtime → dsh-acp` 横向依赖，迁移全部 **14 个执行模块**，消灭业务层 25 处 `pi/dsh` 协议与工具名分支并开启门禁 `NO_DIRECT_AGENT_HOST`；
   - 引入 `UnitOfWork` 包装 `store.commitEffects()` 与 `store.mutate()`，按“写前同步 Port / 同事务原子写 Port（含 Wave 2 FR-04.2 `teamPendingReport` 翻转）/ 事务后强类型领域事件”三分法拆解 `server.ts` 15+ 条循环回调与 ~180 行内联胶水逻辑，清除 10 个路由文件内 110 处手写 `ctx.bus.emit`；补齐受“崩溃全暂停”红线约束的幂等重启对账项；
   - 在 `contexts/bot-cognition` 中抽离独立的 `Memory & Context Compiler`（Core / Recall / Archival 三层预算编排），收编 2026-12-08 记忆演进与对话式创建模块（拆解 `bot-conversational-setup.ts`），开启门禁 `MEMORY_SOVEREIGNTY`。
3. **Phase 2 · 限界上下文收口、共享契约与前端实时化**：
   - 按 7 大限界上下文完成后端垂直模块化切分与 Top 6 上帝模块拆解；补齐 `DeliveryTask`、`L1Draft`、`Watcher`、`CognitiveReview`、`MrTriage`（覆盖 `TriageBindingStatus` 3 态与 `TriageMrStatus` 4 态）纯状态机（与既有 `Mandate`/`Queue`/`Coordinator` 共 **8 个纯状态机**），开启门禁 `CONTEXT_BARREL_ONLY` 与 `DOMAIN_PURITY`；
   - 在维持 **SQLite Schema v3/v4 零表结构变更** 前提下，确立全部 **82 种现役 `workbench_records.kind`** 的唯一写仓储归属（含 `JobLedgerRepository` 收口 `job` 跨 20 文件直写），路由层 `context.ts` 不再暴露裸 `store`，开启门禁 `SINGLE_WRITER_STORE` 与 `NO_RAW_STORE_IN_TRANSPORT`；将 `bot-overview` 重构为事件驱动/只读投影查询视图；取消 Worktree 清理静默吞错并纳入可观测巡检；
   - 延续 D-03 轻构建原则，在 `workbench-node/src/protocol/` 建立全仓单一 **Zod v4** 契约真源，前端同步升级至 Zod v4 并清退 `ui/src/services/` 350+ 手写重复 DTO；`plugins/dsh-workbench` 通过 `import type` 消费纯共享类型（保持零运行时 `zod` 外部依赖）；
   - 后端补齐 `/api/changes` 短窗口（50～100ms）coalescing 合并，并通过新握手能力位 **`realtime-topics-v2`** 开放完整 9 类 WS 主题、逐主题鉴权与状态修订主题帧合并；前端引入 Pinia + `@pinia/colada` 与统一 `WS /api/changes/ws` 主题订阅客户端（兼容仅支持 `v1` 的旧服降级），彻底移除全仓 **11 处业务定时轮询** 与 `provide/inject` 伪造局部 Snapshot 拼装，拆解 `views/Bots/` 三大千行级 SFC。

#### 明确非目标与范围外后续演进项（Phase 3 / 独立立项）

- **不升级 SQLite Schema v5（不做物理表/生成列索引或独立 Outbox 表 DDL 变更）**：本轮严格保持 Schema v3（`delete`）与 v4（`WAL`）零表结构变更及双向升降级、在线备份/恢复全兼容；高频表生成列索引与持久化 Event Outbox 表留待 Phase 3 独立立项。
- **不在本轮物理删除 Rust `src/workbench/`（7.7 万行）与旧 Tauri `desktop/` 目录**：本轮先完成 `node_runtime.rs` 真实漏转发补齐、静态资源全链路迁出与放弃旧 Rust 直读兼容声明；物理清场单独开清理任务执行，且继续保留 Rust `yss workbench team` 独立团队客户端（W2-DEF-01 FR-06.2）。
- **不引入根 `pnpm-workspace.yaml` 多包拆分（延续 D-03）**：共享契约以同仓单包契约目录 + 路径映射 + 静态门禁落盘，不改动当前 Electron、Rust CLI 随包与 DSH 插件的打包装配链路。
- **不在本轮新增第三 Agent 运行时实现（如标准 Zed ACP 泛化宿主、Claude Code CLI、Codex App-Server、OpenCode）**：仅在 `AgentExecutionPort` 端口契约层面保持协议无关并预留扩展注册点，实际第三运行时适配器留待 Phase 3。
- **不在本轮落地 Shadow Git 轻量 Checkpoint 或对外暴露 YSS MCP Server**：留待 Phase 3 结合安全授权独立立项。
- **不改变既有产品页面视觉风格与业务交互流程**，不涉及 `team-serve` 远端协议破坏性变更或独立拆仓，不改变 `plugins/dsh-workbench` 与 `workbench-node` 的进程外 HTTP/HMAC 边界契约。

### 使用者与场景

| 角色 / 入口 | 起点与前提 | 顺序动作与流转 | 终点 / 失败与恢复分支 | 关联规则 / AC |
| --- | --- | --- | --- | --- |
| 工作台架构与研发维护者 | 在 `workbench-node/` 新增业务能力、修改状态流转、调整持久化或更新前后端接口 | 在对应限界上下文内实现领域状态机/仓储/用例，在统一契约目录修改 Zod v4 Schema，运行类型检查与 `check:arch` | 若往根目录新增业务文件、跨上下文绕过 `index.ts` 导入内部文件、在 `domain/` 导入 I/O、在路由/用例层裸调 `store` 扩展表、直接 import `dsh-acp`/`pi-runtime` 或误用 `.strict()`，静态门禁立即拦截并指出违例规则 | FR-01, FR-02, FR-04, FR-05, FR-07 / AC-01, AC-04, AC-05, AC-07 |
| Bot 有界自治与跨仓交付操作者（桌面 / 浏览器 / DSH） | 已配置 Mandate / Coordinator DAG / Unified Queue / Delivery 候选与离线团队待报 | 发起队列恢复（校验前置守卫）、冻结交付候选、触发上游变更导致 Coordinator 联标旧与离线待报回退、或在高敏写入时模拟跨版本缺失安全约束、或注入下游事件异常并重启 | 非法状态跃迁、未通过写前同步守卫或缺失高敏安全约束的写入一律 Fail-Closed 拒绝；Coordinator 联标旧在同事务内原子翻转 `teamPendingReport` 为 `review`（防误报）；合法写入提交后触发带聚合 ID 的领域事件，若下游事件异常或进程崩溃，重启后 `startupReconcile` 在严守“崩溃全暂停”前提下幂等回填只读收敛项，绝不静默续写 | FR-02, FR-03, FR-10 / AC-02, AC-03, AC-11 |
| Bot 会话、记忆与对话式搭建操作者 | 在 `pi` 或 `dsh` 宿主下开展单聊/频道对话、触发记忆蒸馏/项目事实注入或使用对话式引导创建 | 分别在 `pi` 与 `dsh` 宿主切换运行同类轮次、上下文预算编译与配置提案；同时连接活跃团队共享轮次 | 两类宿主经 `AgentExecutionPort` 呈现一致的会话准备、工具映射、运行事件、取消与错误分类；三层记忆与上下文预算由独立编译器确定性组装；个人记忆、情景日志与本机项目事实在静态门禁与运行时双重隔离下绝不上送 `team-serve` | FR-05, FR-06, FR-10 / AC-05, AC-06, AC-11 |
| 多窗口并发用户（Electron + 浏览器 + DSH 插件） | 同时打开工作台总览、Spec 详情、Bots 总览、对话引导面板、Delivery/Autonomy 与活跃作业页；含连旧版 `v1` 服务与 `stalled` 场景 | 触发单个交付、作业、队列或引导变更；验证无关页面不重拉；断线重连；以新版前端连接仅支持 `realtime-topics-v1` 的旧服；在 `stalled` 态下继续编辑草稿 | 连 `v2` 服务时单一 `WS /api/changes/ws` 驱动 `@pinia/colada` 精准 `invalidateQueries`，11 处业务定时轮询清零；连旧版 `v1` 服务时按能力位优雅退回 `v1` 主题 + `/api/changes` 重同步不报 `INVALID_INPUT` 失活；未授权主题被拒且不断开合法订阅；`stalled` 下未保存草稿零丢失 | FR-08, FR-10 / AC-08, AC-09, AC-11 |
| 独立桌面与 CLI 运维用户 | 通过 Rust CLI `yss workbench` 调用 `dsh-view`/`dsh-proposal`/`spec-review`/`spec-edit --dsh-session-id`/`team`；在脱离 `desktop/` 旧资源的环境中打包启动 Electron 桌面与 DSH 插件；在 WAL v4 模式下执行备份/还原/停服 | 执行全部 CLI 子命令；执行 Electron 与 DSH 插件打包及菜单栏启动；模拟 WAL 正常停服与存在只读占用时的停服；模拟 Worktree 清理失败 | `dsh-view`/`dsh-proposal`/`spec-review` 及 `--dsh-session-id` 全部转发至随包 Node 运行时，`team` 继续由 Rust 独立承接；Electron 生产包与 DSH 插件零依赖 `desktop/` 目录；WAL 正常停服校验截断成功，受阻时输出明确诊断告警并继续关闭库释放 OS 锁；回执与主状态同事务原子落盘；Worktree 清理失败可观测并可在对账中重扫 | FR-09, FR-10, FR-11 / AC-10, AC-11, AC-12 |

### 领域上下文与核心概念

#### 7 大 DDD 限界上下文拓扑（Context Map）

```mermaid
flowchart TB
  subgraph Core["核心域 (Core Domains)"]
    BC1["1. Spec 治理与工程域<br/>contexts/spec-governance"]
    BC2["2. 交付与有界自治域<br/>contexts/delivery-autonomy"]
    BC3["3. Bot 认知会话与记忆域<br/>contexts/bot-cognition"]
  end

  subgraph Supporting["支撑域 (Supporting Domains)"]
    BC4["4. 团队与 Forge 集成域 (ACL)<br/>contexts/team-forge"]
    BC5["5. Agent 运行时防腐域 (ACL)<br/>contexts/agent-runtime"]
    BC6["6. 沙箱与工作树执行域<br/>contexts/execution-sandbox"]
  end

  subgraph Kernel["通用底座与传输 (Kernel & Transport)"]
    BC7["7. 本地存储与内核底座<br/>kernel/ + protocol/ + transport/"]
  end

  BC2 -->|"OHS 读 SpecDigest / 工程绑定"| BC1
  BC3 -->|"领域事件: DraftProposed / FactLearned"| BC2
  BC4 -->|"ACL 转换事件 + 写前新鲜度 Query Port"| BC2
  BC2 -->|"同事务受控 Port (FR-04.2) + 事务后事件"| BC4
  BC2 -->|"Port: AgentExecutionPort"| BC5
  BC3 -->|"Port: AgentExecutionPort"| BC5
  BC2 -->|"Port: WorktreePort / VerifierPort"| BC6
  BC1 --> BC7
  BC2 --> BC7
  BC3 --> BC7
  BC4 --> BC7
  BC5 --> BC7
  BC6 --> BC7
```

#### 核心架构概念与边界不变量

| 概念对象 | 业务与架构含义 | 归属与约束 | 不可变项 | 来源 |
| --- | --- | --- | --- | --- |
| **限界上下文门面（Context Facade）** | 每个限界上下文在 `contexts/<bc>/index.ts` 暴露的唯一公共入口（Command / Query / Sync Port / DomainEvent 类型） | 其他上下文、传输层与组合根仅允许导入 `index.ts`，禁止穿透内部 `domain`/`application`/`infrastructure` 文件 | 上下文之间零静态循环依赖；域内纯领域层零 `node:fs`/`child_process`/`store`/`express` 依赖 | Q1, 调研报告 §5 |
| **仓储单一写归属（Single-Writer Record Ownership）** | 在 SQLite Schema v3/v4 零表结构变更前提下，为全部 8 张业务核心表、`workbench_meta`/系统表与 **82 种现役 `workbench_records.kind`** 确立唯一拥有写权限的限界上下文仓储 | 他域读取须经拥有者暴露的只读 Query Port 或共享投影视图，严禁跨上下文直写对方 `kind`（`adopt` 只读拦截 3 种旧租约归 `kernel`） | 单写者 OS 互斥锁、事务乐观锁 `revision`、`node_receipts` 幂等与 Schema v3/v4 白名单校验保持不变 | Q2, P0-1 |
| **跨上下文三分法协作（Sync Guard / Same-Tx Port / Post-Commit Event）** | 严格区分：① 写前同步准入守卫与只读查询（同步 Port）；② 须单事务强一致翻转的跨聚合状态（经 `UnitOfWork` 同事务受控 Port）；③ 最终一致的域间通知与 UI 推送（事务提交后 `DomainEventBus`） | 禁止把写前准入守卫或 Wave 2 FR-04.2 强一致翻转降级为事务后异步事件 | 事务回滚时零事件泄露；下游事件订阅器异常不回滚已提交主状态；重启对账严守“崩溃全暂停、绝不静默重派新写入”红线 | Q3, P0-3 |
| **Agent 执行端口（AgentExecutionPort）** | 屏蔽底层外部 AI 宿主协议差异的统一防腐端口（覆盖现役 `pi` 与 `dsh`） | 封装探测、模型列表、角色默认模型解析、工具名前缀映射、会话文件/可用性准备、流式轮次执行与取消中断；共享文件/路径常量下沉至共享底座 | 14 个业务执行模块零直连 `dsh-acp`/`pi-runtime` 且零 `runtimeHost === 'pi' | 'dsh'` 协议分支；取消或退出后零孤儿进程；为 Phase 3 第三运行时预留注册点 | Q6, P1-2 |
| **三层记忆与上下文编译器（Memory & Context Compiler）** | 归属 `contexts/bot-cognition` 的纯预算编排服务，统一组装 Tier 1 Core / Tier 2 Recall / Tier 3 Archival | 与会话调度解耦，独立接收预算约束、分类 Delta 热同步规则与受控只读检索声明 | 严禁宿主静默压缩篡改真相；个人记忆、情景日志、交接摘要与本机项目事实严禁上送 `team-serve` | Q6, 2026-12-08 规格 |
| **同仓统一契约源（Shared Contracts）** | 位于 `workbench-node/src/protocol/` 的全仓唯一 Zod v4 契约目录，涵盖 HTTP DTO、WS 主题事件、OpenUI/A2UI 与 DSH 工具栏模型 | 零服务端依赖叶层；后端与 `ui` 共享类型与 Zod v4 Schema，`plugins/dsh-workbench` 通过 `import type` 消费纯类型（不引入运行时 `zod` 外部依赖） | 常规读/事件遵循 Append-Only；发现文件 `protocolVersion=2` 字段冻结；高敏写入严格执行双向 Fail-Closed | Q4, P1-5 |
| **前端主题失效缓存（Topic-Driven Query Cache）** | 前端以 Pinia + `@pinia/colada` 管理的唯一服务端读缓存层，由单一 `WS /api/changes/ws` 连接按路由动态订阅主题驱动 `invalidateQueries` | 通过 `realtime-topics-v2` 能力位协商 9 类主题，连旧版 `v1` 服务时优雅降级不失活；取代 11 处业务定时轮询与局部伪造 Snapshot | WS 首帧发送纯会话 token；严格执行逐主题鉴权与背压上限；本地未保存草稿独立于读缓存绝不丢失 | Q5, P0-4, P1-3 |

### 异常、权限与恢复边界

#### `WS /api/changes/ws` 9 类主题 × 四档身份逐主题鉴权矩阵（FR-08）

| WS 主题（含 ID 校验） | 所属能力位 | `owner` / `local` | `dsh` 可办理（个人本机） | `dsh` 只读（白名单视图） | 越权 / 载荷边界说明 |
| --- | --- | --- | --- | --- | --- |
| `directory` | `v1` | 允许 | 允许 | 允许 | 仅传目录修订号，不泄敏感本地路径 |
| `queue` | `v1` | 允许 | 允许 | 拒绝（结构化错误帧） | 只读会话不得观测写队列调度细节 |
| `job:<32hex>` | `v1` | 允许 | 仅允许授权范围内的作业 | 拒绝 | 按目标资源可见性逐条校验 |
| `delivery:<32hex>` | `v1` | 允许 | 仅允许个人本机授权交付 | 拒绝 | 团队共享轮次签收仍按 Q8 收敛至 `owner`/`local` |
| `spec:<specId>` | `v2` | 允许 | 允许已授权 Spec | 仅允许该视图白名单 Spec（载荷仅含 `specId` + `revision`） | 绝不随事件帧透出本机绝对路径或未授权诊断 |
| `project:<projectId>` | `v2` | 允许 | 允许已授权工程 | 仅允许该视图关联工程（仅传修订号） | 遵循既有工程可见范围 |
| `bots:overview` | `v2` | 允许 | 允许（按入口隔离过滤） | 拒绝 | 遵循既定跨入口隔离，不暴露私有本地管理态 |
| `bots:setup` | `v2` | 允许 | 允许可办理引导会话 | 拒绝 | 对话式创建引导仅限可办理会话 |
| `team` | `v2` | 允许 | 允许只读同步团队轮次修订 | 拒绝 | 仅推送轮次/待报修订号，不开放团队 Q8 签收写能力 |

#### 高风险规则组合与反例矩阵

| 场景组合 | 角色与前提 | 触发动作 | 预期可观察结果与保留不变项 | 关联规则 |
| --- | --- | --- | --- | --- |
| **跨上下文越权直写** | 研发在 `contexts/delivery-autonomy` 或某 HTTP 路由中直接调用 `store.writeExtension('botCatalog', ...)` 或导入 `contexts/bot-cognition/infrastructure/...` | 运行 `pnpm run check:arch` | 静态门禁直接失败退出（非零退出码），精准报告违例文件与规则名 | FR-01, FR-04 |
| **写前同步守卫 / 同事务回退 / 事务后事件异常** | 存在运行中 Coordinator DAG 与关联的 `saved` 态 `teamPendingReport` | 1. 尝试在写前守卫未满足时恢复队列；<br>2. 触发上游变更使 Coordinator 节点联标旧（检验 `teamPendingReport`）；<br>3. 交付冻结事务因 `expectedVersion` 409 回滚；<br>4. 主事务提交后下游事件订阅器抛错并重启服务 | 1. 同步守卫前置 409 阻断，零状态写入；<br>2. `teamPendingReport` 在**同一次 SQLite 事务内**原子翻转为 `review`（绝不存在崩溃窗口被误报）；<br>3. 回滚路径**零领域事件发出**；<br>4. 订阅器异常写入诊断日志而不破坏已提交主状态，重启 `startupReconcile` 在保持“崩溃全暂停”前提下幂等回填只读关联并关闭残留归档 Watcher | FR-03, FR-10 |
| **非法状态跃迁与旧端缺失高敏约束** | Mandate 处于 `terminated` 终态、Coordinator 处于 `revoked` 终态；或旧端提交缺失强制安全约束的高敏写请求 | 尝试将 `terminated` Mandate 或 `revoked` Coordinator 推回 `running`；或旧端提交不带强制约束字段的高敏写请求 | 纯状态机拒绝跃迁返回 409 且记录零改动；高敏写入网关 Fail-Closed 返回结构化“版本过旧需升级 / 未知安全约束拒绝”错误，文件与数据库零副作用 | FR-02, FR-10 |
| **新版前端连旧服（`v1`）与 DSH 只读越权订阅** | 新版前端连接仅声明 `realtime-topics-v1` 的旧服；或 DSH 只读会话向 `v2` 服务订阅 `queue`/`bots:setup` | 1. 新版前端打开 `/specs/:specId` 与 `/bots`；<br>2. DSH 只读会话先订阅合法 `directory`，再订阅 `bots:setup`；<br>3. 模拟慢消费触及高水位后重连 | 1. 连旧服时不发送 `v2` 主题，不触发 `INVALID_INPUT` 失活，自动降级为 `v1` 主题 + `/api/changes` 重同步；<br>2. `bots:setup` 返回结构化拒绝帧，原有 `directory` 订阅不受影响；<br>3. 仅断开慢连接并释放配额，重连后按主题自动重同步 | FR-08, FR-10 |
| **`stalled` 态下的前端草稿与查询缓存保护** | 用户在 Bots / Spec 详情页编辑未保存草稿，服务异步 I/O 进入 `stalled` | 尝试保存草稿并触发视图切换或重连 | 服务端返回 `503 SERVICE_STALLED` 拒绝落盘；前端 `@pinia/colada` 缓存失效或重同步**绝不覆盖**独立 Pinia Draft Store 中的未落盘草稿，明确展示停滞告警；可办理入口紧急止损仍可下发 | FR-08, FR-10 |
| **WAL 停服受阻、回执同事务与 Worktree 清理失败** | WAL v4 模式下存在外部只读占用；或备份/处置刚写主状态即模拟进程异常；或目标 Worktree 目录被占用 | 1. 执行优雅停服；<br>2. 模拟 `recoveryRequired` 处置或备份回执写盘；<br>3. 触发 Worktree 清理 | 1. `store.close()` 检出 `busy !== 0` 时输出明确结构化告警，**同时仍完成 `db.close()` 并释放 OS 目录锁**（不致死锁）；<br>2. 状态更新与 `node_receipts` 回执在同一事务内原子提交，无分裂态；<br>3. Worktree 清理失败进入可观测诊断日志并在后续对账重试，不误删活跃目录 | FR-09, FR-10 |
| **个人记忆与团队桥接隔离** | 本地已配置个人单聊记忆、48h 情景日志、本机项目事实，且绑定活跃 `team-serve` 共享轮次 | 运行静态门禁检查 `team-forge` 导入，并执行团队上报与交付物上传 | `MEMORY_SOVEREIGNTY` 拦截一切 `team-forge` 访问记忆仓储的路径；上送 `team-serve` 载荷零个人记忆、零情景日志、零交接摘要、零本机项目事实 | FR-06, FR-10 |

### 非功能约束

- **零行为与零安全回退**：既有 Electron 迁移、W2-DEF-01、Bot Wave 1/2/3 与 2026-12-08 记忆/对话创建规格中已确认的功能行为、五档权限矩阵、沙箱隔离与容灾语义 100% 保持通过。
- **构建与部署零膨胀**：Electron 桌面构建、运行与全仓 `check:arch` 静态门禁必须继续保持 **100% 零 Cargo/rustc 依赖**；不引入 `pnpm-workspace.yaml` 多包构建变动，Electron、Rust CLI 随包与 DSH 插件既有打包路径零破坏。
- **存储绝对兼容**：Phase 0–2 保持 `workbench.sqlite3` Schema v3（`delete`）与 v4（`WAL`）表结构 0 变更，既有备份归档、空目录校验还原、`adopt` 与双向 WAL 升降级完全可用。
- **可测性与确定性验证**：全部 8 个纯状态机、`UnitOfWork` 事务提交/回滚与同事务 Port 行为、`AgentExecutionPort` 适配归一化、`Memory & Context Compiler` 预算装配、前端 `useBotDraftSync` 防抖与 409 冲突合并、WS 主题鉴权/失效逻辑与 `check:arch` 12 条门禁均须支持无真实外部模型与无公网环境的确定性验证。

### 本次确认与适用决定

以下决定均在 2026-12-08 会话 `/grill-me` 访谈中由用户逐项明确确认，作为本规格与配套设计附文的直接权威依据：

| 编号 | 决策主题 | 已确认结论 | 影响范围 |
| --- | --- | --- | --- |
| **Q1** | 迭代范围与立项粒度 | **聚焦核心演进（Phase 0–2 纳入主验收，Phase 3 留作后续独立立项）**：覆盖全域门禁与根目录冻结、状态机/高敏门控接线、`AgentExecutionPort` 防腐层、`UnitOfWork` + 领域事件拆解 `server.ts`、7 大 DDD 限界上下文与一聚合一仓储、共享契约与前端 WS 实时化消轮询；Schema v5 索引/Outbox、第三运行时与 Shadow Git / MCP 出口留待下一期。 | 范围与非目标、FR-01～FR-11、AC-12 |
| **Q2** | 持久层边界与双代运行时收口 | **保持 SQLite Schema v3/v4 零表结构变更，本轮先补齐转发与资源解耦，物理清场留待独立收尾**：补齐 Rust `node_runtime.rs` 真实漏转发命令（保留 Rust `yss workbench team`）、把桌面与插件依赖的静态资源迁出 `desktop/`、以逻辑仓储收口全部 82 种现役 `kind` 归属并正式声明放弃旧 Rust 直读兼容；7.7 万行 Rust 死代码与 `desktop/` 目录物理删除单独执行。 | FR-04, FR-09, AC-04, AC-10 |
| **Q3** | 跨上下文协作与事件一致性 | **事务后进程内强类型领域事件 + 既有启动对账兜底（写前守卫与 FR-04.2 强一致翻转保持同步/同事务）**：`UnitOfWork` 在 `commitEffects` 原子提交后统一发布带精确聚合 ID 的领域事件，同时驱动下游上下文订阅与 `RealtimeHub` 精准推送；不新增 Outbox 轮询器，并补齐受“崩溃全暂停”红线约束的幂等对账项。 | FR-03, AC-03 |
| **Q4** | 前后端共享契约形态 | **同仓单包集中契约目录 + 全仓统一 Zod v4（延续 D-03 轻构建）**：在 `workbench-node/src/protocol/` 建立唯一契约真源，后端与 `ui` 统一使用 Zod v4，`plugins/dsh-workbench` 通过 `import type` 消费纯类型，不引入 `pnpm-workspace.yaml` 多包构建链路。 | FR-07, AC-07 |
| **Q5** | 前端异步状态与实时同步 | **全面切换 `WS /api/changes/ws` 主题订阅（经 `realtime-topics-v2` 协商与旧服降级）+ 引入 `@pinia/colada`（配 Pinia）做统一查询缓存与精准失效**：按资源 Key 精准 `invalidateQueries`，彻底消灭 11 处业务定时轮询与 `provide/inject` 局部伪造 Snapshot，断线重连自动按主题重同步。 | FR-08, AC-08, AC-09 |
| **Q6** | Agent 防腐层与 Bot 认知域收编范围 | **专注 DSH/Pi 双宿主彻底防腐隔离 + 将 2026-12-08 记忆与对话式创建收编进 `contexts/bot-cognition`**：消灭 14 个执行模块的 25 处 `pi/dsh` 分支与共享工具反向引用，抽离独立 `Memory & Context Compiler` 并拆解 `bot-conversational-setup`；第三运行时与 MCP 仅在端口契约预留扩展位，留待 Phase 3。 | FR-05, FR-06, AC-05, AC-06 |
| **Q7** | Spec 归属与产物形态 | **在 `yss-cli` 新建独立主规格 + 配套 DDD 架构设计附文（不新建 UI 原型）**：落盘至 `docs/spec/2026-12-08-workbench-ddd-architecture-evolution/`，承接并演进自 2026-12-07 架构底座规格，暂不自动执行工作台登记或生产代码改造。 | 文件落盘路径、元数据与交付边界 |

### 2026-12-08 确认、实施与实测状态回写

#### 确认与范围演进记录

- **Phase 0–2 确认落地**：Q1–Q7 已于 2026-12-08 经用户确认并陆续落地于 `dsh` 本地提交 `fc6f6fa`（后端 7 限界上下文、82 类单一写仓储与 WS `realtime-topics-v2`）、`c79decd`（统一 Zod v4 共享契约、Pinia Colada + WS 主题订阅并消灭 11 处业务轮询）以及 `6a6a3bd`（补齐 R7 `SINGLE_WRITER_STORE` 最后缺口并移除 `isTransitionalContextApp` 过渡豁免、删除冗余 `application/delivery/*-state-machine.ts` 垫片、拆解 `views/Bots/` 三大千行 SFC 为 9 个子组件与独立 Store/Composable）。
- **追加确认的 Phase 3 收敛项（同提交 `6a6a3bd` 落地）**：在 Phase 0–2 完成后，经用户进一步明确授权，本轮额外完成了原 Phase 3 中的 4 项治理工作：
  1. **物理删除零引用旧 Tauri `desktop/` 目录**，同步将 `ui/vite.terminal.config.ts` 中残留 `outDir` 调整为 `./dist-terminal`；
  2. **物理迁出 64 个 `workbench-node/src/` 根目录历史模块**至 `entrypoints/`、`protocol/`、`kernel/` 与 6 个限界上下文，`ROOT_LEGACY_ALLOWLIST` 由 86 收窄至 22（根目录代码文件下降 74.4%）；
  3. **升级 SQLite Schema v5**：在 `workbench-node/src/store.ts` 新增 6 个高频 JSON 表达式索引（`$.specId`、`$.projectId`、`$.status`、`$.bot.conversationId`、`$.requestId`、`$.deliveryId`）与持久化 `domain_event_outbox` 表及索引；`WorkbenchStore.open()` 支持新库直建 v5 与旧库 v3/v4 → v5 原地原子迁移并保持 `delete ↔ wal` 双向切换；`UnitOfWork` 在主事务内原子写 Outbox、提交后标记已派发，并于 `entrypoints/server.ts` `startupReconcile` 末尾接入 `replayPendingOutbox()` 崩溃补发；`local-backup-maintenance.ts` 备份清单允许的 `userVersion` 上限提升至 `5`；
  4. **清理 Rust `src/workbench/` 不可达死代码**：按 `src/cli.rs` 可达图审计后删除零引用的 `src/workbench/desktop_protocol.rs`（48 行）与 `src/workbench/progress_tracking.rs`（691 行），合计移除 739 行，保留 `node_runtime`、`team`、`engineering` 与现役 `src/cli.rs` 依赖链路。
- **仍暂缓项**：第三 Agent 运行时适配器按用户确认继续暂缓，未在本轮实现。

#### 实测版本与执行结果（基线 `dsh@6a6a3bd` · macOS ARM64）

以下全部命令均在 `6a6a3bd` 对应代码快照上实际运行并通过：

| 验证项 | 执行命令 / 场景 | 实际结果 |
| --- | --- | --- |
| 全域静态架构门禁 | `node workbench-node/scripts/check-arch.mjs` | **通过**（`177 files verified, 0 violations`，R1–R12 全开且 0 豁免，`ROOT_LEGACY_ALLOWLIST` 22 项） |
| 后端类型检查与编译 | `pnpm --dir workbench-node typecheck` & `pnpm --dir workbench-node build` | **通过**（0 类型错误，`workbench_lock.node` 与 `tsc` 产物生成通过） |
| SQLite Schema v5 隔离实测（8 项，临时目录已清理） | 独立临时数据目录运行 `WorkbenchStore` + `UnitOfWork` 全链路脚本 | **8/8 通过**：① 新库直建 `user_version=5`；② 事务内 `domain_event_outbox` 原子落库与提交后状态标记；③ 事务回滚零 Outbox / 零事件泄漏；④ `extensionRows('job', '$.specId', ...)` 精确命中；⑤ `EXPLAIN QUERY PLAN` 验证 `SEARCH workbench_records USING INDEX idx_workbench_records_spec_id`；⑥ v5 `delete → wal → delete` 双向往返与 `verifyDatabase()` 重开校验；⑦ 崩溃残留未派发 Outbox 经 `replayPendingOutbox()` 成功补发并标记完成 |
| 前端类型检查、静态规范与生产构建 | `pnpm --dir ui typecheck`、`pnpm --dir ui lint`、`pnpm --dir ui build` | **通过**（`vue-tsc` 0 错误、`eslint . --max-warnings 0` 0 告警、`vite build` 2.10s） |
| DSH 工作台插件构建 | `node plugins/dsh-workbench/build.mjs` | **通过**（退出码 0，脱离旧 `desktop/` 目录独立构建） |
| Rust 格式与全目标编译校验 | `cargo fmt --check`、`cargo check --locked --all-targets` | **通过**（格式一致，全目标 9.17s 零错误） |

#### 2026-12-09 补验闭环实测与缺陷修复（基线 `dsh@b49159b` + 本轮修复工作树 · macOS ARM64）

本轮针对上轮留存的欠项 ①（`AC-08` / `AC-11`）与欠项 ②（`AC-10`）执行了隔离端到端实测，检出并修复 **3 处真实缺陷**，所有临时脚本与隔离数据目录均已清理：

##### 实测检出并修复的缺陷（3 项）

1. **Electron 重打包隐式漏打原生锁模块（`workbench-node/electron-builder.yml`）**：`electron-builder` 默认 `directories.buildResources` 为 `build`，自动注入 `!build{,/**/*}` 过滤规则导致 `build/Release/workbench_lock.node` 未打入 `.app/Contents/Resources/app/`；已显式配置 `directories.buildResources: icons` 并重新打包核验通过。
2. **容灾还原到既有空目录抛 `ERR_FS_EISDIR`（`workbench-node/src/kernel/storage/local-backup-maintenance.ts`）**：`executeRestoreArchive` 移除既有空目标目录时原调用 `rmSync(target, { recursive: false })`，在 Node 24 下对空目录恒抛 `ERR_FS_EISDIR`（HTTP 500）；已修正为 `rmdirSync(target)` 并实测还原重开通过。
3. **前端实时客户端 `v1` 旧服回退流与无 token 竞态（`ui/src/services/realtime-client.ts`）**：`connect()` 在尚未写入 session token 时原会过早将 `negotiatedMode` 锁死为 `v1-fallback`，且单例 `getRealtimeClient()` 未接线 `/api/changes` NDJSON 回退流；已修正为无 token 早返回不锁态，并在 `v1-fallback` 下挂载 `/api/changes` 断线指数退避重连流驱动 `v2` 主题失效刷新（同时保留 `auth-gate.ts` / `views.ts` 对 DSH 只读 `/api/node-session` 的脱敏放行，使其正常协商 `realtime-topics-v2` 且零本机路径泄漏）。

##### 补验实测矩阵与结果

| 验收项 | 实测方式与隔离环境 | 实际结果 |
| --- | --- | --- |
| **AC-08 后端实时协议与 `stalled` 熔断** | 隔离 `startServer` + `ws` 客户端 + 可控 `AsyncIoHealthProbe` | **通过**：`/api/node-session` 声明 `v1`+`v2`；WS 首帧拒绝 `Bearer ` 前缀（`1008`）仅接受纯 64-hex token；`owner` 全量主题订阅与非法格式 `INVALID_INPUT`；DSH 只读白名单 `directory`/`spec:<A>`/`project:<A>` 放行、越权 `queue`/`bots:setup`/`bots:overview`/`team`/`spec:<B>`/`project:<B>`/`delivery` 均 `FORBIDDEN` 且不断连、载荷零 `dataDir`/`pid`/`runtimeHealth` 泄漏；6 次突发写折叠为 WS 1 帧与 `/api/changes` 1 帧；慢连接背压隔离不影响健康端；`stalled` 下常规写入与队列 `resume` 均 `503 SERVICE_STALLED`，只读与紧急止损（`setup-guide/stop`、`queue cancel/terminate`）放行，恢复需在途探针结束后经全新探针通过 |
| **AC-08 7 窗口真实 Electron 端到端** | Electron `44.12.1` + 随包 Node `v24.22.2` 分进程 + 4 个 `v2` 窗口（总览/Spec/Bots/Jobs）+ 2 个模拟 `v1` 旧服窗口 + 1 个 DSH 只读窗口 | **通过**：4 窗口同步加载 `console.error: 0`、单窗口单一 WS、首帧纯 64-hex token；3.5s 静置期 4 窗口业务轮询请求 **0 次**；触发 Bots 变更后 Bots 精准刷新、Spec 详情 **0 次**冗余重拉 `/detail`；Bots 编辑器未保存草稿经 `503 SERVICE_STALLED` + 强制断开全部 WS 自动重连（`3 → 6`）+ 恢复后 WS 推送均 **零丢失**；模拟 `v1` 旧服（剥离 `realtime-topics-v2` 并对 `v2` 主题回 `INVALID_INPUT`）下发送 `v2` 主题 **0 次**、`INVALID_INPUT` **0 次**、`/api/changes` 回退流生效并驱动 Bots 自动刷新；DSH 只读窗口正常协商 `v2` 并订阅白名单 `spec:<id>` 零报错 |
| **AC-09 `useBotDraftSync` 独立确定性验证** | `jiti` 脱离 SFC 直接运行 `useBotDraftSync` | **通过**：防抖保存与乐观回执、503 `SERVICE_STALLED` 草稿保留、脏态免疫 `syncFromServer` 覆盖、409 冲突检测与 3 路合并（`merge`）及洁态同步全部通过 |
| **AC-11 五大历史护栏与 DSH 插件契约** | 隔离临时数据目录 + 真实 `startServer` + 真实 `startTeamServer` + 真实 legacy Rust v3 SQLite 夹具 + `plugins/dsh-workbench/build.mjs` | **通过**：① 单写者 OS 锁（二次打开 `LOCKED`）、Schema v5 `delete ↔ wal` 双向往返、自包含在线备份→预检→空目录还原重开通过；② `adopt` 拒绝含 `running` 作业与未带 `--carry-recovery-required` 的 `recoveryRequired` 作业，带参数接管 legacy v3 并保留 `recoveryRequired`，`resolve-recovery` 单事务处置与同 `requestId` 幂等回放通过；③ 五档身份边界验证通过，`team-serve` Q8 签收（`decision`）对 DSH 可办理与 `delegatedBy` 账号均返回 `403`，`stalled` 下 DSH 只读调用止损仍 `403`（零提权）；④ `ServiceLifetime` 严格 LIFO 清理与 `onTimeout` 落账通过；⑤ 原型 4 层隔离预览（独立回环端口、无 Cookie `401`、`/__open/<token>` `303` + `HttpOnly; SameSite=Strict`、`sandbox` + `frame-ancestors` CSP、穿越 `404`）、`/api/desktop-challenge` HMAC 校验、macOS ARM64 Seatbelt 探测（`ready: true`）与 `.yss` 保护通过；DSH 插件脱离 `desktop/` 独立构建通过且零运行时 `zod` 依赖 |
| **AC-10 脱离 `desktop/` 重打包 macOS ARM64 Electron 候选与冷启动** | 无 `desktop/` 仓库快照，输出至隔离目录 `workbench-node/release/ddd-closure-2026-12-09/` | **通过**：<br>- DMG：`/Users/zhudaoming/Projects/yss-cli/workbench-node/release/ddd-closure-2026-12-09/YSS Workbench Candidate-0.1.0-arm64.dmg`（SHA-256：`4ba3ea077eb60650ae047c8000123bd43f282b3aca31063f9347c30909b58da4`），`hdiutil verify` **VALID**<br>- ZIP：`/Users/zhudaoming/Projects/yss-cli/workbench-node/release/ddd-closure-2026-12-09/YSS Workbench Candidate-0.1.0-arm64-mac.zip`（SHA-256：`fcaff567408766c75ffea746b3e1981e1356d8f603119880def0a2d2fd0c4e0c`），`ditto` 解压核验通过<br>- 版本 `0.1.0` / Bundle ID `com.ysstech.yss-workbench.electron-candidate` / `LSMinimumSystemVersion=13.5` / `codesign` 为未签名 `adhoc` 开发候选；`lipo -archs` 核对 Electron 主程序、随包 Node `v24.22.2`（SHA-256 `b6fb419f...a70e4a`）与 `workbench_lock.node` 均为 `arm64`；全部 13 项资源（含 `workbench-icon.png` 与 `workbench-menu-bar/*` 模板图标）字节一致；随包 Node 试跑 `serve`/`inspect` 通过<br>- **真实 `.app` 冷启动**：以隔离 `--data-dir --initialize-data-dir --user-data-dir` 冷启动 `yss-workbench.app`，自动拉起随包 Node 后端、`/api/desktop/overview` 返回 `200 healthy`、主 `BrowserWindow` 渲染「YSS · 个人 Spec 工作台」正常、`SIGTERM` 优雅退出码 `0` 且 OS 目录锁完整释放 |
| **AC-10 Rust CLI 转发、WAL 停服校验、事务守卫与清理可观测** | `cargo build --locked --bin yss` + `YSS_WORKBENCH_NODE_ROOT` + 隔离 SQLite WAL / `OrphanGcService` | **通过**：`yss workbench` 5 项新转发子命令（`dsh-view`、`dsh-proposal`、`spec-review`、`spec-edit --dsh-session-id`、`spec-edit-resolve --dsh-session-id`）全部正确路由至 `workbench-node`（零 `NOT_IMPLEMENTED`），`yss workbench team` 10 个子命令继续由 Rust 原生承接；`/api/receipts/:id/ack` 单事务提交通过；`saveReceipt`/`acknowledgeRequest`/`appendHistory` 事务外调用均被 `db.isTransaction` 守卫阻断；WAL 正常停服 `ok: true, busy: 0`，存在外部只读事务占用时检出 `ok: false, busy: 1, log: 9, checkpointed: 0` 输出 `wal_checkpoint_blocked` 告警且仍关闭 DB 并释放 OS 目录锁；`OrphanGcService` 回收孤儿临时目录、保留活跃目录并将权限受阻删除记录进 `failures` 与 `recentFailures()` |
| **全栈最终回归门禁** | `check:arch`、`workbench-node typecheck`、`ui typecheck/lint/build`、`plugins/dsh-workbench build`、`cargo fmt --check`、`cargo check --locked --all-targets` | **全部通过**（`check:arch` 177 files / 0 violations，`vue-tsc` 0 错，`eslint` 0 告警，`vite build` 1.57s，`cargo check` 3.99s） |

#### 补充对照 · AC-01～AC-12 对照与闭环边界说明

- **全部主验收项（AC-01～AC-12）已完成代码落地与端到端闭环验证**：
  - `AC-01`、`AC-04`、`AC-05`、`AC-06`、`AC-07`：静态门禁 R1–R12 全开 177 文件 0 违例、7 限界上下文与 82 类单一写仓储、Agent 防腐层、认知记忆主权与 Zod v4 统一三端构建全部通过。
  - `AC-02`、`AC-03`、`AC-09`：8 个纯状态机、`UnitOfWork` + Schema v5 持久化 Outbox、`views/Bots/` 拆解及 `useBotDraftSync` 独立确定性验证全部通过。
  - `AC-08`、`AC-10`、`AC-11`：已于 2026-12-09 补齐 7 窗口 Electron 实测、`v1` 旧服降级、`stalled` 503 草稿零丢失、五大历史护栏（含 `team-serve` Q8 `delegatedBy` 与 legacy v3 `adopt`）、脱离 `desktop/` 的 macOS ARM64 Electron 重打包与 `.app` 冷启动、Rust CLI 5 项转发 + 原生 `team`、WAL 正常/受阻停服校验与 `OrphanGcService` 清理可观测性闭环。
  - `AC-12` 说明：原 Phase 0–2 要求维持 Schema v3/v4 且不删 `desktop/`；因在 Phase 0–2 完成后经用户显式授权追加执行 Phase 3 收敛项，当前基线已合法演进至 Schema v5 并物理移除零引用旧 `desktop/` 目录，仍保持零 `pnpm-workspace.yaml` 与保留 `src/workbench/` 现役 Rust 依赖。

#### 按规划延后项与未执行动作

- `workbench-node/src/` 根目录剩余 **22 个文件**（8 个核心入口/协议契约文件 + 14 个重度跨上下文历史文件，继续受 R3 `ROOT_FREEZE` 保护按规划延后下沉）。
- `src/workbench/` 仍保留约 7.6 万行经由 `src/cli.rs` 旧回退分支可达的代码；后续若需彻底移除，须先将 `src/cli.rs` 对应回退分支改为转发至 `node_runtime`（同时继续保留 `team` / `engineering` / `node_runtime`）。
- 第三 Agent 运行时适配器与 Shadow Git / MCP 出口按规划延后，留待后续独立立项。
- 本轮 3 项修复与文档回写已完成本地 `git commit`；尚未执行远程推送（`origin` / `yss`），亦未执行 Apple Developer ID 正式签名/公证、Windows x64 候选构建或正式 Release 发布（需对应动作明确授权）。
