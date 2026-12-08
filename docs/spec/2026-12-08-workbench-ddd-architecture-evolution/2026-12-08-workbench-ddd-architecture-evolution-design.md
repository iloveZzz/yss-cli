# YSS 工作台 DDD 模块化单体与全栈实时架构演进——架构设计附文

2026-12-08 · 架构设计蓝图（配合主规格 [`2026-12-08-workbench-ddd-architecture-evolution-spec.md`](2026-12-08-workbench-ddd-architecture-evolution-spec.md) 使用；已同步落实独立只读正文审查全部 P0/P1/P2 修订）

本文面向研发落盘，沉淀 **Local-First DDD 模块化单体（Modular Monolith + Hexagonal + CQRS-lite）** 与 **前端 `realtime-topics-v2` WS 主题驱动 `@pinia/colada` 查询缓存** 的目标目录拓扑、全部 **82 类现役 `workbench_records.kind`** 仓储唯一归属矩阵、12 条全域 `check-arch.mjs` 静态门禁规则、三分法跨上下文协作模型、`AgentExecutionPort` 防腐契约以及 Phase 0–2 分阶段实施清单。

---

## 一、目标架构蓝图：从“薄壳厚核”到 7 大限界上下文模块化单体

### 1.1 `workbench-node/src/` 目标目录拓扑（单包内垂直切分）

保持单包构建与打包路径不变（延续 D-03 / Q4），将当前工作树平铺的 90 个根目录代码文件（50,084 LOC，占 `workbench-node/src/` 57,090 LOC 的 87.7%）按 7 大限界上下文与通用底座有序收口：

```text
workbench-node/src/
├── protocol/                         # [叶层·零服务端依赖] 全仓唯一 Zod v4 共享契约真源
│   ├── wire.ts                       # Append-Only wireObject + 双向高敏 Fail-Closed 门控
│   ├── session.ts                    # 冻结的 protocolVersion=2 发现文件与握手 Capabilities
│   ├── errors.ts                     # WorkbenchError 与标准错误码
│   ├── realtime.ts                   # WS /api/changes/ws (v1/v2) 主题与事件帧 Schema
│   ├── dsh-toolbar.ts                # 与 plugins/dsh-workbench (import type) & ui 共享工具栏模型
│   ├── progress-pilot.ts             # Progress Pilot 领域与 OpenUI Lang 协议
│   └── contracts/                    # 按上下文分组的 HTTP Request/Response DTO
│       ├── spec-governance.ts
│       ├── delivery-autonomy.ts
│       ├── bot-cognition.ts
│       └── team-forge.ts
│
├── kernel/                           # [7. 本地存储与内核底座 · Shared Kernel]
│   ├── storage/
│   │   ├── sqlite-engine.ts          # 连接、OS flock、inode/私有校验、v3↔v4 WAL、备份/adopt
│   │   ├── unit-of-work.ts           # 包装 commitEffects/mutate + 同事务 Port + 提交后事件派发
│   │   ├── record-ownership.ts       # 82 类现役 kind 唯一写归属静态清单（供 check:arch 核验）
│   │   └── job-ledger-repository.ts  # 统一收口 job/agentRun/agentRound/requestAck/jobRequest 等
│   ├── runtime/
│   │   ├── lifetime.ts               # LIFO 清理栅栏与超时未封闭落账 (onTimeout: accountUnclosedWriters)
│   │   ├── event-bus.ts              # 强类型 DomainEventBus（域间订阅 + RealtimeHub 双消费）
│   │   └── capability-policy.ts      # 平台/能力单一权威源（新增 realtime-topics-v2）
│   ├── client.ts                     # 受 LEAF_BOUNDARY 保护的轻量客户端连接与 HMAC 校验
│   ├── paths.ts                      # SafePath / isProtectedFileName / normalizeRelativePath / 锁路径
│   └── crypto.ts                     # HMAC / 摘要工具
│
├── contexts/                         # [6 大业务与支撑限界上下文 · 严格经 index.ts 通信]
│   ├── spec-governance/              # [1. Spec 治理与工程域 · 核心域]
│   │   ├── index.ts                  # 唯一对外门面 (OHS: SpecDigest / ProjectQuery / Commands)
│   │   ├── domain/                   # Project / Spec / Confirmation / SpecEdit 纯规则
│   │   ├── application/              # 登记、编辑两阶段预写、Progress Pilot 编排、Wiki/Home
│   │   └── infrastructure/           # SpecGovernanceRepository + FS/Wiki 适配
│   │
│   ├── delivery-autonomy/            # [2. 交付与有界自治域 · 核心域]
│   │   ├── index.ts                  # 唯一对外门面 + 注册事件订阅器
│   │   ├── domain/                   # 5 个纯状态机: delivery / mandate / coordinator / queue / l1-draft
│   │   ├── application/              # 交付用例、Mandate 执行、Coordinator DAG、UnifiedQueue、L1Draft
│   │   └── infrastructure/           # DeliveryRepository / MandateRepository / QueueRepository
│   │
│   ├── bot-cognition/                # [3. Bot 认知会话与记忆域 · 核心域]
│   │   ├── index.ts                  # 唯一对外门面 + BotOverviewReadModel (CQRS-lite)
│   │   ├── domain/                   # 2 个纯状态机: watcher / cognitive-review + 三层记忆预算/提案规则
│   │   ├── application/              # BotAdmin、BotRounds、MemoryContextCompiler、ConversationalSetup、Search
│   │   └── infrastructure/           # BotDirectoryRepo / BotMemoryRepo / BotSetupRepo
│   │
│   ├── team-forge/                   # [4. 团队与 Forge 集成域 · 支撑域 ACL]
│   │   ├── index.ts                  # 唯一对外门面 + 写前新鲜度 Query Port + FR-04.2 同事务写 Port
│   │   ├── domain/                   # 1 个纯状态机: mr-triage (TriageBindingStatus + TriageMrStatus) + Q8 规则
│   │   ├── application/              # TeamBridgeService、MrTriageService、CiCheckService
│   │   └── infrastructure/           # team-serve (team.sqlite3)、GitHub/GitLab Forge 适配、TeamForgeRepo
│   │
│   ├── agent-runtime/                # [5. Agent 运行时防腐域 · 支撑域 ACL]
│   │   ├── index.ts                  # AgentExecutionPort + AgentRuntimeRegistry
│   │   ├── shared/                   # StderrRingBuffer、EditServerHandle、DSH_SANDBOX_EXEC_PATH
│   │   ├── dsh/                      # DSH ACP Adapter (probe / session / tool-map / stream)
│   │   └── pi/                       # Pi RPC Adapter (probe / session / tool-map / stream)
│   │
│   └── execution-sandbox/            # [6. 沙箱与工作树执行域 · 支撑域]
│       ├── index.ts                  # WorktreePort + VerifierPort + OrphanGcService
│       ├── worktree/                 # Git Worktree CRUD、无损冻结 .patch、可观测清理
│       └── verifier/                 # ScopedVerifier (macOS Seatbelt 双重隔离) + SandboxLeaseRepo
│
├── transport/                        # [传输层 · 薄壳，禁止直连裸 store]
│   ├── http/
│   │   ├── auth-gate.ts              # 5 档身份 + stalledWriteGateMiddleware
│   │   ├── context.ts                # 仅注入各上下文门面/ReadModel，移除裸 store 暴露
│   │   ├── prototype-preview.ts      # 127.0.0.1:0 独立 Origin 四层隔离预览
│   │   └── routes/*.ts               # 纯鉴权 -> Zod 校验 -> UseCase -> 序列化（0 手写 bus.emit）
│   └── realtime/
│       └── hub.ts                    # /api/changes (coalescing) + WS v1/v2 (9 主题逐主题鉴权) + job events
│
└── entrypoints/                      # [入口层 · 极简装配]
    ├── composition.ts                # 组合根 (<250 行)：实例化底座 -> 7 上下文 -> 注册订阅 -> 启服务
    ├── serve.ts                      # Daemon 启动、信号与父流监听
    ├── cli.ts                        # 轻入口：常规子命令走 HTTP Client，serve/adopt 按需动态 import
    └── desktop/                      # Electron 主进程、Tray、MenuBar、Preload + 迁出的静态资产
        ├── main.ts
        ├── menu-bar.ts
        ├── preload-navigation.cts
        ├── preload-menu-bar.cts
        └── assets/                   # 迁自旧 desktop/: 32x32.png, 64x64.png, menuBarTemplate*.png, menu-bar.*
```

---

## 二、82 类现役 `workbench_records.kind` 唯一写归属矩阵（SQLite v3/v4 零变更）

基于 2026-12-08 源码全量核实，全部 **8 张业务核心表**、`workbench_meta`/系统表与 **82 种现役 `workbench_records.kind`**（另注明 `adopt` 只读拦截检查的 3 种旧租约：`piCommandRecovery`、`grokCleanupLease`、`idleAcpLease` 归 `kernel`）按限界上下文确立**唯一写仓储**；跨上下文读取须经拥有者 `index.ts` 暴露的只读 Query Port：

| 限界上下文 | 专属仓储 | 唯一写归属的 Core 表 / `workbench_records.kind` | 数量 | 现状热点纠偏说明 |
| --- | --- | --- | ---: | --- |
| **1. `spec-governance`** | `SpecGovernanceRepository` | **Core 8 张业务表**：`projects`, `specs`, `tasks`, `stage_records`, `saved_views`, `question_responses`, `confirmations`, `history`；<br>**Extension `kind`**：`confirmationSnapshot`, `draft`, `dshDraftLink`, `externalLink`, `homeBinding`, `homeImport`, `nodeSpecEdit`, `personalSpecProgressAnalysis`, `specDshProposal`, `specFileEdit`, `specFileEditUnaccepted`, `specMaterialReview`, `specReadOnlyReview`, `uiPreference`, `currentLifecycleGoal`, `issueLifecycleAdopted`, `issueLifecycleBinding`, `lifecycleAcceptedCandidate`, `lifecycleDecisionBasis`, `lifecycleGoal`, `lifecycleGoalCancellation`, `lifecycleGoalRound`, `lifecycleReportDetails`, `lifecycleSyncBinding`, `lifecycleSyncProjection` | **25** | 补齐此前遗漏的 `dshDraftLink`、`specFileEditUnaccepted`、`personalSpecProgressAnalysis`；消除 `workbench.ts ↔ spec-reads.ts` 环；6 个旧核心表低层写方法全部强制 `db.isTransaction` 守卫 |
| **2. `delivery-autonomy`** | `DeliveryRepository`<br>`MandateRepository`<br>`QueueRepository` | **Extension `kind`**：`botDelivery`, `botDeliveryAcceptanceRequest`, `botDeliveryCandidate`, `botDeliveryCycle`, `botDeliveryEvidenceBasis`, `botDeliveryFrozen`, `botDeliveryMandate`, `botDeliveryMandateReceipt`, `botDeliverySession`, `botCoordinatorMandate`, `botL1Draft`, `deliveryRequest`, `agentQueue`, `unifiedQueueItem`, `unifiedQueueMeta`, `unifiedQueueRequest`（冻结快照 `artifact_blobs` 经 `kernel` 受控写入口落盘） | **16** | 终结 `bot-delivery`、`bot-mandate`、`bot-memory-evolution`、`unified-queue` 跨文件裸读写；5 个状态机（`delivery`/`mandate`/`coordinator`/`queue`/`l1-draft`）全实装 |
| **3. `bot-cognition`** | `BotDirectoryRepository`<br>`BotMemoryRepository`<br>`BotSetupRepository` | **Extension `kind`**：`botAssistantOptions`, `botAttentionReviewed`, `botCatalog`, `botCognitiveReview`, `botConfigSnapshot`, `botConversation`, `botConversationSession`, `botCreation`, `botDistillRun`, `botEpisodicLog`, `botEvidence`, `botFirstRunShaping`, `botHandoffDraft`, `botMemoryJournal`, `botMemorySuppression`, `botMemoryTidyPlan`, `botProjectFact`, `botProjectFactJournal`, `botQueuedNote`, `botSetupGuide`, `botSetupProposal`, `botSetupReceipt`, `botStructuredInput`, `botWatcher` | **24** | 终结 `botCatalog` / `botAssistantOptions` / `botConversation` 跨 8 文件直写；个人记忆与本机事实仓储对 `team-forge` 物理不可见（受 R12 门禁保护） |
| **4. `team-forge`** | `TeamForgeRepository` | **Extension `kind`**：`mergeRequestSources`, `mrTriageBinding`, `mrTriageDraft`, `mrTriageItem`, `teamPendingReport`（另有独立 `team.sqlite3` 10 表封装在 `team-forge/infrastructure/team-server/`） | **5** | 补齐 `mergeRequestSources`；消除 `server.ts` 直写 `teamPendingReport`（改为 FR-04.2 同事务受控 Port）与 `bot-mandate.ts` 直读 `mrTriageItem` |
| **5. `execution-sandbox`** | `SandboxLeaseRepository` | **Extension `kind`**：`activeProcessLease`, `projectVerifiers`, `verifierCredential` | **3** | 统一托管 Seatbelt 验证器配置、凭据元数据与在途进程组租约 GC |
| **6. `kernel`（作业账本与容灾）** | `JobLedgerRepository`<br>`KernelMetaRepository` | **System 表**：`workbench_meta`, `node_receipts`, `job_events`, `artifact_blobs`；<br>**Extension `kind`**：`agentReviewAttempt`, `agentRound`, `agentRun`, `deletedJobRequest`, `engineeringPreview`, `job`, `jobRequest`, `mutationReceipt`, `requestAck`（另只读拦截 `adopt` 3 种旧租约：`piCommandRecovery`/`grokCleanupLease`/`idleAcpLease`） | **9** | 补齐 `engineeringPreview`、`jobRequest`、`deletedJobRequest`、`requestAck`；收口被 **20 文件**直写的 `job` 至 `JobLedgerRepository`；`saveReceipt` 与 `acknowledgeRequest` 5 处现役调用全部收口至单事务提交 |
| **合计** | — | **8 张业务核心表 + 4 张系统表 + 82 种现役 `workbench_records.kind`**（`25 + 16 + 24 + 5 + 3 + 9 = 82`） | **82** | 新增任何 `kind` 须在 `kernel/storage/record-ownership.ts` 登记唯一拥有者，否则被 R7 拦截 |

---

## 三、三分法跨上下文协作、`UnitOfWork` 与领域事件设计

### 3.1 严格区分三类跨上下文协作（不破坏强一致不变量）

1. **类型 A · 写前同步准入守卫与只读查询（同步 Port 依赖倒置，禁止事件化）**：
   - 包括队列恢复前守卫（原 `server.ts:145` `queue.setBeforeResumeHook`）、Triage 新鲜度校验（原 `server.ts:149` `mandates.setTriageFreshnessChecker`）、工程写锁占用核验。
   - 由目标上下文通过只读同步 Port 注入消费方，在事务写入前同步判定是否 409 拒绝，彻底打破循环依赖同时保留前置阻断语义。
2. **类型 B · 单事务强一致跨聚合状态翻转（经 `UnitOfWork` `TransactionScope` 同事务受控写 Port）**：
   - 典型场景：落实 Wave 2 `FR-04.2`（原 `server.ts:174–185`），当 `BotCoordinatorMandateService` 联标下游交付失效时，须在**同一次 SQLite `BEGIN IMMEDIATE` 事务内**通过 `team-forge` 暴露的 `TeamPendingReportTxPort.markReviewInTx(tx, ...)` 将关联 `saved` 态 `teamPendingReport` 原子翻转为 `review`，确保绝不存在提交后崩溃窗口导致过期待报被误提交。
3. **类型 C · 最终一致事务后强类型领域事件（`UnitOfWork` 提交后自动派发）**：

```ts
export interface DomainEventEnvelope<TType extends string = string, TPayload = unknown> {
  readonly eventId: string
  readonly type: TType
  readonly occurredAt: string
  readonly revision: number
  readonly aggregateId: string          // 强制非空精确聚合 ID，消除通配惊群
  readonly projectId?: string
  readonly payload: TPayload
}

export interface UnitOfWork {
  run<T>(
    work: (tx: TransactionScope) => T,
    options?: { idempotency?: IdempotencyKey; expectedRevision?: number }
  ): T
}
```

- **执行不变量**：`tx` 收集 `domainEvents` 并随 SQLite `COMMIT` 原子落库；**仅当 `COMMIT` 成功后**，`UnitOfWork` 才向 `DomainEventBus` 派发事件；回滚时零事件发出；任一订阅器抛错独立捕获并写诊断日志，不回滚已提交主状态。
- **配套启动对账增强（遵守“崩溃全暂停”红线）**：`startupReconcile()` 在保持非终态写入作业/节点强制 `paused`/`revoking_paused`、绝不静默重派新写入的前提下，补齐两类幂等只读收敛：① 回填已终态子 Mandate 的 `frozenOid` 关联到父 Coordinator 节点；② 将已归档/删除 Bot 下残留的活跃 Watcher 收敛为 `closed`。

### 3.2 `server.ts` 循环回调与胶水逻辑迁移映射表

| 原 `server.ts` 耦合点 | 归属协作类型 | 目标机制 | 涉及上下文 |
| --- | --- | --- | --- |
| `queue.setBeforeResumeHook` / `mandates.setTriageFreshnessChecker` | **类型 A（同步守卫）** | 注入 `BeforeResumePolicyPort` / `TriageFreshnessQueryPort` | `delivery-autonomy` ↔ `team-forge`（单向 Port） |
| `server.ts:174–185`（Coordinator 失效翻转 `teamPendingReport → review`） | **类型 B（同事务原子写）** | 经 `TransactionScope` 调用 `team-forge` `markReviewInTx(tx, ...)` | `delivery-autonomy` → `team-forge` |
| `UnifiedQueue ↔ BotMandate` 状态同步 / `Mandate ↔ Coordinator` 阶段推进 | **类型 C（事务后事件）** | `queue.item.transitioned` / `mandate.settled` / `delivery.frozen` | `delivery-autonomy` 内部订阅 + `RealtimeHub` |
| `MrTriage → L1Draft` / `TeamBridge → L1Draft` | **类型 C（事务后事件）** | `triage.out_of_spec.detected` / `team.goal.drifted` | `team-forge` → `delivery-autonomy` |
| `Delivery / Mandate → TeamBridge` 上报触发 | **类型 C（事务后事件）** | `delivery.frozen` / `delivery.accepted` | `delivery-autonomy` → `team-forge` |
| `LocalBotsAdmin → BotWatcher`（归档/删除停盯盘） | **类型 C（事务后事件）** | `bot.entity.archived` / `bot.entity.deleted` | `bot-cognition` 内部订阅 |
| `server.ts:166–364`（~180 行内联 Watcher/Team 差分与单聊校验） | 下沉至上下文用例 | 下沉为 `bot-cognition` Watcher 用例 + `team-forge` 只读差分 Port | `bot-cognition` / `team-forge` |
| 10 个路由文件 110 处手写 `ctx.bus.emit` | **类型 C（自动派发）** | 全部删除，由 `UnitOfWork` 提交后按事件自动推送 `RealtimeHub` 与 `BotOverviewReadModel` | 全上下文 → `transport/realtime/hub.ts` |

---

## 四、`AgentExecutionPort` 防腐层与三层记忆编译器设计

### 4.1 协议无关 `AgentExecutionPort`（14 个执行模块全收口）

```ts
export type AgentHostKind = 'pi' | 'dsh' // Phase 3 扩展: | 'acp-generic' | 'claude-code' | 'codex'

export interface AgentExecutionPort {
  readonly hostId: AgentHostKind
  probe(input: AgentProbeInput, signal?: AbortSignal): Promise<AgentProbeResult>
  listModels(input: AgentModelListInput, signal?: AbortSignal): Promise<AgentModelListResult>
  resolveDefaultModel(role: 'chat' | 'delivery' | 'triage' | 'review' | 'pilot' | 'setup'): string | undefined
  resolveToolName(canonicalTool: 'list_files' | 'read' | 'search' | 'grep'): string
  prepareSession(input: SessionPrepareInput): Promise<PreparedSessionHandle>
  runTurn(input: AgentTurnRequest, onEvent: (ev: NormalizedAgentEvent) => void, signal?: AbortSignal): Promise<AgentTurnResult>
}
```

- **全量覆盖 14 个执行模块**：`local-bot-rounds`、`bot-delivery`、`bot-mandate`、`bot-mandate-executors`、`bot-cognitive-review`、`bot-l1-draft`、`mr-triage`、`progress-pilot-model`、`local-bots-admin`、`bot-conversational-setup`、`local-settings`、`bot-handoff`、`bot-memory-evolution`、`bot-setup-guide`。
- **下沉共享工具切断其余 4 处耦合**：将 `StderrRingBuffer`、`EditServerHandle`、`DSH_SANDBOX_EXEC_PATH` 移至 `contexts/agent-runtime/shared/`，将 `isProtectedFileName`、`normalizeRelativePath` 移至 `kernel/paths.ts`，切断 `pi-runtime → dsh-acp` 及 `bot-delivery-worktree`/`scoped-verifier`/`bot-mandate-types` 对宿主实现文件的导入。

### 4.2 `Memory & Context Compiler` 三层记忆架构（`contexts/bot-cognition`）

与 [2026-12-08-bot-context-and-memory-evolution-spec.md](../2026-12-08-bot-context-and-memory-evolution/2026-12-08-bot-context-and-memory-evolution-spec.md) 对齐，从 `local-bot-rounds.ts` 抽离独立预算编排管线：
1. **Tier 1 · Core Memory**：Bot 角色设定、显式首轮塑形、分类 Delta 热同步块（强预算上限 + 禁用宿主静默压缩）。
2. **Tier 2 · Recall Memory**：48h 情景日志简报 + 三项受控只读检索工具接口 + 人工结构化交接摘要。
3. **Tier 3 · Archival Knowledge**：本机 `Project Shared Facts` + 随仓只读 `CONTEXT.md` / `docs/project-facts.md` 双源事实。
4. **数据主权硬隔离**：`BotMemoryRepository` 仅在 `contexts/bot-cognition` 内可见，由门禁 R12 拦截一切来自 `contexts/team-forge` 的可达导入路径。

---

## 五、升级版 `check-arch.mjs` 全域静态门禁规则（Rule 1–12 与分阶段激活）

| 规则 ID | 激活阶段 | 覆盖范围 | 强制拦截行为 |
| --- | :---: | --- | --- |
| `LEAF_BOUNDARY` (R1) | **Phase 0**（延续） | `protocol/**`, `kernel/client.ts`（及迁移前 `protocol.ts`, `client.ts`） | 严禁导入 `kernel/storage`、`contexts/`、`transport/`、`entrypoints/`、`express`、`ws`、`node:sqlite` |
| `ENTRY_ISOLATION` (R2) | **Phase 0**（延续） | `entrypoints/desktop/**`, `entrypoints/cli.ts`（迁移前 `desktop.ts`, `cli.ts`） | 桌面主进程禁止静态导入服务端；CLI 仅 `serve`/`adopt`/离线维护允许动态懒加载服务端 |
| `ROOT_FREEZE` (R3·新增) | **Phase 0** | `workbench-node/src/*.ts` | 根目录仅允许显式遗留白名单内的文件存在，**新增任何业务文件直接报错阻断**（白名单只减不增） |
| `NO_CIRCULAR_IMPORTS` (R5·新增) | **Phase 0** | `workbench-node/src/**` | 基于有向图 DFS 拦截全仓任意静态循环依赖（Phase 0 消除 `spec-reads ↔ workbench` 环） |
| `NO_ROUTE_PLATFORM_HARDCODE` (R10) | **Phase 0**（延续） | `transport/http/routes/**` | 禁止直接使用 `process.platform` / `process.arch`，统一查 `CapabilityPolicy` |
| `WIRE_SCHEMA_POLICY` (R11·扩域) | **Phase 0** | `protocol/contracts/**` + `transport/http/routes/**` | 常规读/事件 Schema 禁用 `.strict()`/`strictObject()`；高敏写路由须接入 `parseSecurityConstraintObject` / `assertMandatorySecurityConstraints` |
| `NO_DIRECT_AGENT_HOST` (R9·扩域) | **Phase 1** | 全仓除 `contexts/agent-runtime/` | 禁止导入 `dsh-acp` / `pi-runtime` 及在业务层出现 `runtimeHost === 'pi' | 'dsh'` 分支 |
| `MEMORY_SOVEREIGNTY` (R12·新增) | **Phase 1** | `contexts/team-forge/**` | 禁止直接或间接导入 `bot-cognition` 记忆仓储或 `botMemory*`/`botEpisodicLog`/`botProjectFact*` 标识 |
| `CONTEXT_BARREL_ONLY` (R4·新增) | **Phase 2** | `contexts/<bc>/**` | 上下文 A 导入上下文 B 仅允许指向 `contexts/<b-name>/index.ts`，禁止穿透内部子文件 |
| `DOMAIN_PURITY` (R6·扩域) | **Phase 2** | `contexts/*/domain/**` | 禁止导入 `node:fs`/`child_process`/`net`/`http`/`express`/`sqlite`、`kernel/storage`、`agent-runtime` 具体实现 |
| `SINGLE_WRITER_STORE` (R7·扩域) | **Phase 2** | 全仓除 `kernel/storage/` 与各上下文专属仓储 | 禁止裸调 `extensionRows`/`extensionById`/`writeExtension`/`saveExtension`/`deleteExtension`；校验 82 类 `kind` 仅出现在 `record-ownership.ts` 登记的唯一拥有者仓储中 |
| `NO_RAW_STORE_IN_TRANSPORT` (R8·新增) | **Phase 2** | `transport/**` | `transport/http/context.ts` 与全部路由禁止直接引用 `WorkbenchStore` 实例或执行记录读写 |

---

## 六、前端 `realtime-topics-v2` 实时化与 `@pinia/colada` 缓存蓝图

### 6.1 协议协商、认证首帧与 9 类 WS 主题 → Query Key 失效映射

- **首帧认证协议对齐**：`ui/src/services/realtime-client.ts` 建立单一 `WS /api/changes/ws` 连接后，**首帧发送纯会话 token 字符串**（严格对齐 `hub.ts:369–371` `credential = \`Bearer ${text}\``，切勿加 `Bearer ` 前缀）。
- **能力位协商与旧服降级**：握手读取 `/api/node-session` 的 `capabilities`：
  - 若包含 `realtime-topics-v2`：按激活路由动态订阅下表全部 9 类主题；
  - 若仅包含 `realtime-topics-v1`（旧服）：仅订阅 `v1` 4 类主题（`directory`/`queue`/`job:<id>`/`delivery:<id>`），其余视图退回复用 `/api/changes` 修订号驱动对应 Query Key 刷新，绝不向旧服发送 `v2` 主题触发 `INVALID_INPUT`。
- **双轨 Coalescing**：`hub.ts` 为 `/api/changes` 及 `v2` 状态修订主题均启用 50～100ms 折叠合并窗口，防止单次批处理写盘连续广播多帧。

| 路由 / 视图激活范围 | 自动订阅的 WS Topic（能力位） | 收到事件后精准失效的 Query Key | 淘汰的 11 处业务定时轮询 / 多源拼装 |
| --- | --- | --- | --- |
| 全局顶层 App Shell | `directory` (`v1`) | `['workbench', 'catalog']`、`['projects']` | 消除 `App.vue` 粗粒度 `/api/changes` 全量重拉 |
| `/specs/:specId` | `directory`, `spec:<specId>` (`v2`) | `['spec', specId]`、`['spec', specId, 'progress-pilot']`、`['spec', specId, 'team']` | 移除 `useSpecDetailWorkbench` 局部伪造 Snapshot、`useProgressPilot` (2.4s/650ms)、`TeamLifecyclePanel` (5s) |
| `/specs` | `directory`, `team` (`v2`) | `['specs']`、`['team', 'specs']` | 移除 `TeamSpecList` (5s) |
| `/projects/:projectId` | `directory`, `project:<projectId>` (`v2`) | `['project', projectId]`、`['external-links', projectId]` | 移除 `useProjectDetailWorkbench` 局部伪造 Snapshot、`ExternalLinks` 轮询 |
| `/bots` | `directory`, `bots:overview` (`v2`), `bots:setup` (`v2`), `queue` (`v1`) | `['bots', 'overview']`、`['bots', 'catalog']`、`['bots', 'setup']`、`['queue']` | 移除 `Bots/index.vue` (6s) 与 `BotSetupGuidePanel.vue` (2.5s) 轮询 |
| `/bots/deliveries/:deliveryId` | `delivery:<deliveryId>` (`v1`), `queue` (`v1`) | `['delivery', deliveryId]`、`['delivery', deliveryId, 'mandates']`、`['queue']` | 移除 `DeliveryPanel` (2.5s) 与 `DeliveryAutonomyPanel` (2.5s) 轮询 |
| `/jobs` & `/jobs/:jobId` | `queue` (`v1`), `job:<jobId>` (`v1`)（外加 `/api/jobs/:id/events` NDJSON 增量流） | `['jobs']`、`['job', jobId, 'activities']`、`['job', jobId, 'artifacts']` | 移除 `Jobs/index.vue` (5s)、`RunArtifacts`、`useWorkbenchVerification` 轮询 |

> **豁免项**：`BotTraceDialog.vue` 与 `ConversationReasoning.vue` 内的耗时显示为纯本地 UI 计时器（无网络请求），不属于业务轮询，予以保留。  
> **草稿与 `stalled` 保护**：未保存草稿、409 冲突合并缓冲区与乐观回执状态独立存储于 Pinia Draft Store，WS 重连 `resync` 或 `invalidateQueries` 绝不覆盖编辑态。

### 6.2 `ui/src/views/Bots/` 三大千行 SFC 拆解方向

- `Bots/index.vue`（1,663 行）→ 拆分为独立可测 composable `useBotDraftSync`（防抖保存 + 409 冲突合并 + 乐观回执 + `stalled` 503 保稿）、`useBotLifecycleActions`（归档/删除/作用域切换）与纯展示布局壳。
- `DeliveryPanel.vue`（1,179 行）→ 拆分为 `CandidateWorktreeCard`、`FreezeSnapshotActions`、`CiVerificationSection` 与 `useDeliveryActions`。
- `DeliveryAutonomyPanel.vue`（992 行）→ 拆分为 `MandateChainCard`、`CoordinatorDagPanel`、`BudgetGuardBadge` 与 `useAutonomyActions`。

---

## 七、Phase 0–2 分阶段实施与验证清单

### Phase 0 · 止血与立规（建议独立批次优先合入）
1. 与 2026-12-08 未提交工作树收口对齐基线。
2. 升级 `workbench-node/scripts/check-arch.mjs`：保留 R1（含 `client.ts`）、R2、R10、R11，新增启用 **R3 (`ROOT_FREEZE`)** 与 **R5 (`NO_CIRCULAR_IMPORTS`)**，消除 `spec-reads.ts ↔ workbench.ts` 循环依赖。
3. 接线 `mandate-state-machine.ts` 到 `bot-mandate.ts`，接线 `queue-state-machine.ts` 到 `unified-queue.ts`；在核心高敏写入口接入 `protocol/wire.ts` 双向 Fail-Closed 校验。
4. 修复 `store.ts` `close()` 的 `wal_checkpoint(TRUNCATE)` 强校验（受阻输出结构化诊断告警且继续 `db.close()` + 释放 OS 目录锁）；为 6 个旧核心表低层写方法补齐 `db.isTransaction` 守卫；将 `saveReceipt` 与 `acknowledgeRequest` 的 5 处现役事务外调用（`projects-specs.ts:329`、`local-backup-maintenance.ts:273,549,611`、`local-recovery-disposal.ts:127`）收口至单事务提交；删除 `server.ts:760` 重复 `mandates.close()` 注册（**保留 `writers` 栅栏的 `onTimeout: accountUnclosedWriters`**）。
5. 补齐 `src/workbench/node_runtime.rs` 对 `DshView`、`DshProposal`、`SpecReview` 以及带 `--dsh-session-id` 的 `SpecEdit`/`SpecEditResolve` 的转发（保持 `yss workbench team` 由 Rust `src/workbench/team.rs` 独立承接）；将 `32x32.png`、`64x64.png`、`menuBarTemplate.png`、`menuBarTemplate@2x.png` 与 `menu-bar.*` 迁出 `desktop/` 至 `workbench-node/src/entrypoints/desktop/assets/`，同步更新 `desktop.ts`、`workbench-node/electron-builder.yml` 与 `plugins/dsh-workbench/build.mjs`。

### Phase 1 · 内核解耦与防腐落真
1. 落盘 `contexts/agent-runtime/`（含 `shared/`、`dsh/`、`pi/` 与 `AgentExecutionPort`）并将路径安全工具下沉至 `kernel/paths.ts`，迁移全部 **14 个执行模块**，启用全仓门禁 **R9 (`NO_DIRECT_AGENT_HOST`)**。
2. 落盘 `kernel/storage/unit-of-work.ts` 与强类型 `DomainEventBus`（强制带精确聚合 ID），按“写前同步 Port / 同事务原子写 Port（FR-04.2）/ 事务后领域事件”三分法拆解 `server.ts` 15+ 条回调与 ~180 行内联胶水逻辑，删除 10 个路由 110 处手写 `ctx.bus.emit`，压缩 `composition.ts` 至 250 行以内；补齐 `startupReconcile` 只读回填与归档 Watcher 收敛。
3. 建立 `contexts/bot-cognition/`，抽离独立 `Memory & Context Compiler`，并拆解收编 `bot-conversational-setup.ts` 与记忆演进模块，启用门禁 **R12 (`MEMORY_SOVEREIGNTY`)**。

### Phase 2 · 限界上下文收口、共享契约与前端实时化
1. 完成 `spec-governance`、`delivery-autonomy`、`team-forge`、`execution-sandbox` 垂直收口、Top 6 上帝模块拆解与剩余 5 个纯状态机补齐（合计 8 个纯状态机），启用 **R4 (`CONTEXT_BARREL_ONLY`)** 与 **R6 (`DOMAIN_PURITY`)**。
2. 落地全部 **82 种现役 `kind`** 强类型仓储与 `JobLedgerRepository`，登记 `record-ownership.ts`，启用 **R7 (`SINGLE_WRITER_STORE`)** 与 **R8 (`NO_RAW_STORE_IN_TRANSPORT`)**；重构 `BotOverview` 为只读投影读模型；取消 Worktree 清理静默吞错并接入孤儿巡检。
3. 升级 `ui/` Zod 至 v4，建立 `workbench-node/src/protocol/contracts/` 共享契约真源并清退 `ui/src/services/` 350+ 手写重复 DTO（`plugins/dsh-workbench` 通过 `import type` 消费纯类型，保持零运行时 `zod` 依赖）。
4. 后端落地 `realtime-topics-v2`（9 主题、逐主题鉴权、50～100ms coalescing）；前端引入 Pinia + `@pinia/colada` 与全局 WS 主题订阅客户端（纯 token 首帧 + `v1` 旧服降级），移除 11 处业务定时轮询与局部伪造 Snapshot，拆解 `views/Bots/` 三大千行组件并独立验证 `useBotDraftSync`。
5. 运行全套验证：`workbench-node` typecheck + `check:arch`、`ui` typecheck/lint/build、`plugins/dsh-workbench` build、脱离 `desktop/` 的 Electron 生产打包验证、以及 AC-01～AC-12 全项回归核验。
