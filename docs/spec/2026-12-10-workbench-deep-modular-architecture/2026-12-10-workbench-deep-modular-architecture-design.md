# YSS 工作台深度模块化架构与防反弹治理——架构设计附文

2026-12-10 · 架构设计蓝图（配合主规格 [`2026-12-10-workbench-deep-modular-architecture-spec.md`](2026-12-10-workbench-deep-modular-architecture-spec.md) 使用；衍生自 [`2026-12-08-workbench-ddd-architecture-evolution-design.md`](../2026-12-08-workbench-ddd-architecture-evolution/2026-12-08-workbench-ddd-architecture-evolution-design.md)，已同步落实独立只读正文审查全部 P0/P1/P2 修订）

本文面向研发实施，将主规格中已确认的 Q1–Q6 与 FR-01～FR-09 细化为可落盘的工程设计蓝图：包括 **8 大限界上下文目标拓扑**、**14 项根目录遗留与 `team/` 分层归口映射表**、**泛型强类型集合仓储（`TypedCollection`）与 93 类现役 `kind` 归属矩阵**、**`UnitOfWork` 事务内 Outbox（含 `live`/`replay` 隔离与错误回传修复）设计**、**39 处实例 `setXxx()` 解环与窄化 `RouteContext` 清单**、**无库表主权 `contexts/capability-tools` 能力平台设计**、**Top 6 + 5 迁出大文件拆解与 20 项存量棘轮表**、**`BotOverview` 真 SQL 只读投影**以及 **TS AST 级 R1–R15 门禁规格与 Phase A–C 实施清单**。

---

## 一、8 大限界上下文目标目录拓扑（7 → 8 演进）

保持单包轻构建与既有 `dist/cli.js`、`dist/desktop.js`、`protocol/**` 叶层路径零破坏（延续 D-03），将 `workbench-node/src/` 收口为 8 大限界上下文与 8 个稳定根目录入口/叶层文件：

```text
workbench-node/src/
├── cli.ts                            # [稳定根入口 1/8] 轻 CLI 入口（常规走 client，serve/team-serve/adopt 懒加载）
├── client.ts                         # [稳定根入口 2/8] 受 LEAF_BOUNDARY 保护的 HTTP 客户端
├── desktop.ts                        # [稳定根入口 3/8] Electron 主进程入口（package.json main）
├── protocol.ts                       # [稳定根入口 4/8] 共享协议根入口
├── store.ts                          # [稳定根入口 5/8] SQLite 引擎核心（补齐 $.projectId / $.status 索引原语）
├── menu-bar-preload.cts              # [稳定根入口 6/8] 菜单栏 Preload
├── workbench-navigation-preload.cts  # [稳定根入口 7/8] 导航 Preload
├── js-yaml.d.ts                      # [稳定根入口 8/8] 第三方类型声明
│
├── protocol/                         # [叶层·零服务端依赖] 全仓唯一 Zod v4 共享契约源
├── runtime/                          # [运行支撑] capability-policy.ts / event-bus.ts（live/replay + 错误回传） / lifetime.ts
│
├── kernel/                           # [7. 本地存储与内核底座 · 小内核]
│   ├── security/
│   │   └── sanitize.ts               # [下沉自 team/sanitize.ts] 零 I/O 凭据扫描内核，供 memory-security / team-forge / capability-tools 共享
│   ├── storage/
│   │   ├── typed-collection.ts       # [新增] 泛型强类型集合仓储底座（写严读宽 + 坏行隔离 + RMW Fail-Closed + 6 类 v5 索引）
│   │   ├── record-ownership.ts       # 93 类现役 kind + 3 类 adopt 旧租约单一权威归属表（6 个 BoundedContextOwner）
│   │   ├── unit-of-work.ts           # 事务内 Outbox 落盘 + 提交后 live 派发 + 启动 replay 补发（无 publishNow()）
│   │   ├── job-ledger-repository.ts  # 强类型 Job 账本仓储
│   │   ├── engineering-worker.ts     # [迁自根 engineering.ts] 工程维护 worker 桥接
│   │   └── ...                       # history / backup / recovery / openui-settings
│   └── ...                           # app-paths / paths / instance-registry / image-processor
│
├── contexts/                         # [7 大业务与支撑限界上下文 · 严格 Deep Facade 通信]
│   ├── spec-governance/              # [1. 核心域] Spec 治理、条款解析、Portfolio、Wiki、ExternalLink
│   │   ├── index.ts                  # Deep Facade（导出门面/Port/DTO/Event + bootstrap，0 infrastructure/* 泄漏）
│   │   ├── bootstrap.ts              # 显式构造注入工厂（1/7）
│   │   ├── domain/                   # 纯函数条款解析、状态与推荐规则
│   │   ├── application/              # 用例编排、SpecReadModel、SpecClauses、ExternalLink
│   │   └── infrastructure/           # 强类型 SpecGovernanceRepository、SpecEdit、HomeMaps
│   │
│   ├── delivery-autonomy/            # [2. 核心域] 交付候选、Mandate、Coordinator DAG、UnifiedQueue、L1Draft
│   │   ├── index.ts                  # Deep Facade
│   │   ├── bootstrap.ts              # 显式构造注入工厂（2/7）
│   │   ├── domain/                   # 5 个纯状态机（delivery/mandate/coordinator/queue/l1-draft）
│   │   ├── application/              # 拆解后的 Delivery、Mandate 调度/执行/验收、Queue、L1Draft、活跃查询
│   │   └── infrastructure/           # 强类型 Delivery/Mandate/Queue 集合仓储
│   │
│   ├── bot-cognition/                # [3. 核心域] 对话 Runner、三层记忆、对话式引导、多 Agent 委派、总览读模型
│   │   ├── index.ts                  # Deep Facade
│   │   ├── bootstrap.ts              # 显式构造注入工厂（3/7）
│   │   ├── domain/                   # Watcher/CognitiveReview/Delegation 纯状态机 + 记忆安全/Schema
│   │   ├── application/              # 拆解后的 RoundRunner、TurnContextAssembler、MemoryCompiler、Setup、Delegation
│   │   ├── queries/                  # [新增] bot-overview-query.ts（真 SQL 只读投影，0 写服务依赖）
│   │   └── infrastructure/           # 强类型 BotDirectory/BotMemory/BotDelegation/BotSetup 仓储
│   │
│   ├── team-forge/                   # [4. 支撑域 ACL] 分层合并原 team/ + bot-team-bridge + mr-triage
│   │   ├── index.ts                  # Deep Facade（含 TeamDevice/localIdentity/协议 Schema + 写前新鲜度 Query Port + FR-04.2 同事务写 Port）
│   │   ├── bootstrap.ts              # 显式构造注入工厂（4/7）
│   │   ├── domain/                   # MrTriage 纯状态机 + Q8 签收规则 + team-protocol.ts（迁自 team/protocol.ts）
│   │   ├── application/              # TeamBridge、MrTriage、TeamProgressResolver、team-device/local-source 门面
│   │   └── infrastructure/           # team-serve HTTP/存储实现（原 team/server,round）+ ForgeReads + TeamForgeRepo
│   │
│   ├── agent-runtime/                # [5. 支撑域 ACL · 无库表主权] AgentExecutionPort（Pi / DSH 双宿主隔离）
│   │   ├── index.ts                  # AgentExecutionPort + AgentRuntimeRegistry + PiRuntimeManager 门面（禁导出 dsh/pi 具体类）
│   │   ├── bootstrap.ts              # 显式构造注入工厂（5/7，装配 AgentRuntimeRegistry 与 PiRuntimeManager，移除全局单例）
│   │   ├── shared/                   # EditServer / StderrRingBuffer / constants
│   │   ├── dsh/
│   │   └── pi/
│   │
│   ├── execution-sandbox/            # [6. 支撑域] 纯粹的 Worktree / Verifier / CUA 隔离执行域（已剥离 Office）
│   │   ├── index.ts                  # Deep Facade（WorktreePort / VerifierPort / CuaControlFacade / OrphanGc）
│   │   ├── bootstrap.ts              # 显式构造注入工厂（6/7）
│   │   ├── domain/                   # gui-control-policy（红线/域名/上传策略）
│   │   ├── application/              # GuiApprovalBroker / GuiPermissionManager / GuiSessionCoordinator
│   │   ├── worktree/                 # Git Worktree CRUD 与可观测回收
│   │   └── infrastructure/           # ScopedVerifier / CuaDriverClient / CuaConfig / PrototypePreview / GuiToolPack
│   │
│   └── capability-tools/             # [8. 新增支撑域 · Q4 · 无库表主权，禁 import store.ts 与 bot-cognition]
│       ├── index.ts                  # Deep Facade（ToolRegistry / ToolPolicyEngine / ArtifactStore / DocumentTools）
│       ├── bootstrap.ts              # 显式构造注入工厂（7/7）
│       ├── domain/                   # ToolDescriptor 契约、PolicyRule 优先级与 allow/deny/ask_user 纯裁决内核
│       ├── application/              # ToolRegistry、ToolExecutionPipeline、ArtifactQuotaService
│       └── infrastructure/           # ArtifactStore（兼容存量 chat-media + gui-media）、word-document、spreadsheet-fixture、ooxml-zip
│
├── transport/                        # [传输层] 薄壳：窄化 RouteContext + RealtimeHub
│   ├── http/
│   │   ├── auth-gate.ts
│   │   ├── context.ts                # SharedHttpContext + 6 组按域窄化的 Scoped RouteContext 接口
│   │   └── routes/*.ts               # 18 个路由仅依赖归属域窄 Context
│   └── realtime/hub.ts
│
└── entrypoints/
    ├── composition.ts                # 薄组合根（≤250 LOC，调用 7 个 bootstrap.ts，0 处实例 setXxx()）
    ├── server.ts
    ├── team-server.ts                # [新增独立入口] 封装 startTeamServer 供 cli.ts 按 R2 懒加载豁免调用
    ├── desktop/
    └── progress-pilot/
```

---

## 二、根目录 14 项遗留业务文件清零、`team/` 分层合并与残壳清理表

| 现路径（`workbench-node/src/`） | 现行数 | 处置动作 | 目标归属路径 | 说明 |
| --- | ---: | --- | --- | --- |
| `local-bot-rounds.ts` | 3,312 | 拆解并迁出 | `contexts/bot-cognition/application/rounds/*` | 拆为 4 个 ≤700 LOC 模块 |
| `bot-delivery.ts` | 2,897 | 拆解并迁出 | `contexts/delivery-autonomy/application/delivery/*` | 拆为 4 个 ≤700 LOC 模块 |
| `bot-mandate.ts` | 2,654 | 拆解并迁出 | `contexts/delivery-autonomy/application/mandate/*` | 拆为 3 个 ≤700 LOC 模块 |
| `mr-triage.ts` | 1,614 | 拆解并迁出 | `contexts/team-forge/application/triage/*` | 拆为 ≤700 LOC 模块，保留只读分析器与新鲜度 Port |
| `bot-team-bridge.ts` | 1,578 | 拆解并迁出 | `contexts/team-forge/application/bridge/*` | 拆为 ≤700 LOC 模块，受 R12 严格隔离 |
| `bot-memory-evolution.ts` | 1,328 | 拆解并迁出 | `contexts/bot-cognition/application/memory/*` | 拆为蒸馏管线与整理计划（各 ≤700 LOC） |
| `bot-overview.ts` | 1,183 | 重构替换 | `contexts/bot-cognition/queries/bot-overview-query.ts` | 废弃 13 参数写服务，改真 SQL 只读投影（≤600 LOC） |
| `bot-handoff.ts` | 974 | 拆解并迁出 | `contexts/bot-cognition/application/handoff/*` | 拆离纯格式化核与交接草稿用例（各 ≤600 LOC） |
| `bot-setup-guide.ts` | 619 | 迁出 | `contexts/bot-cognition/application/setup-guide-service.ts` | 统一接入强类型 `BotSetupRepository` |
| `local-bots.ts` | 590 | 迁出 | `contexts/bot-cognition/application/bot-conversation-service.ts` | 消除 `bots ↔ botRounds` 闭环引用 |
| `bot-search.ts` | 563 | 迁出 | `contexts/bot-cognition/application/bot-search-service.ts` | 复用强类型仓储索引查询 |
| `bot-context-sync.ts` | 437 | 迁出 | `contexts/bot-cognition/application/bot-context-sync-service.ts` | 失效事件接入 `UnitOfWork.run()` |
| `engineering.ts` | 266 | 迁出 | `kernel/storage/engineering-worker.ts` | 归口 `engineeringPreview` 归属域 `kernel` |
| `local-external.ts` | 187 | 迁出 | `contexts/spec-governance/application/external-links-service.ts` | 归口 `externalLink` 归属域 `spec-governance` |
| `team/sanitize.ts` | — | **下沉内核** | `kernel/security/sanitize.ts` | 消除 `kernel/runtime/memory-security.ts` 反向依赖 `team-forge` 的循环风险 |
| `team/protocol.ts` | — | 迁入领域层 | `contexts/team-forge/domain/team-protocol.ts` | 经 `contexts/team-forge/index.ts` 合法导出供 `routes/team.ts`、`progress-pilot`、`spec-clauses` 消费 |
| `team/device.ts`、`team/local-source.ts` | — | 迁入应用层 | `contexts/team-forge/application/team-{device,local-source}.ts` | 经 `contexts/team-forge/index.ts` 暴露 `TeamDevice`/`TeamTarget`/`localIdentity` 门面，满足 R4/R13 |
| `team/server.ts`、`team/round.ts` | — | 迁入基建 + 独立入口 | `contexts/team-forge/infrastructure/team-serve/*` + `entrypoints/team-server.ts` | `cli.ts:96` 改为懒加载 `entrypoints/team-server.js`（受 R2 显式白名单豁免） |
| `adapters/agent-runtime/*` | 3 | 物理删除 | 统一改为 `contexts/agent-runtime/index.ts` | 清除 1 行过渡垫片 |
| `kernel/runtime/event-bus.ts` | 1 | 物理删除 | 统一改为 `runtime/event-bus.ts` | 清除 1 行过渡垫片 |
| `storage/repositories/*` | 126 | 物理删除 | 收口至 `kernel/storage/` 与各上下文强类型仓储 | 清除停滞的旧仓储壳 |

---

## 三、强类型集合仓储（`TypedCollection`）与 6 类 Schema v5 索引接入设计

### 3.1 `store.ts` 补齐 2 条漏接索引 + `kernel/storage/typed-collection.ts` 契约

1. **先补齐 `store.ts:500-514` 底层 `indexedSql` 映射**：在现有 4 条 literal `json_extract` 索引（`$.specId`、`$.requestId`、`$.bot.conversationId`、`$.deliveryId`）基础上，补齐 Schema v5 已建表索引但此前漏接的 **`$.projectId`** 与 **`$.status`**，形成完整 6 索引常量联合类型 `IndexedJsonPath`。
2. **泛型强类型集合仓储契约（零外部 ORM 依赖，严格区分只读展示读与写前 RMW 读）**：

```ts
export type IndexedJsonPath =
  | '$.specId'
  | '$.projectId'
  | '$.status'
  | '$.bot.conversationId'
  | '$.requestId'
  | '$.deliveryId'

export type ReadFailurePolicy = 'fail-closed' | 'quarantine-and-warn'

export interface TypedCollectionSpec<
  TKind extends RegisteredRecordKind,
  TRecord extends Record<string, unknown>,
  TIndexPath extends IndexedJsonPath = never,
> {
  readonly owner: BoundedContextOwner
  readonly kind: TKind
  readonly writeSchema: z.ZodType<TRecord>      // 写入路径强校验（普通记录遵循 R11 保留未知兼容字段；高敏叠加 wire.ts Fail-Closed）
  readonly readSchema: z.ZodType<TRecord>       // 读路径宽容未知附加字段（Append-Only）
  readonly readFailurePolicy: ReadFailurePolicy // 核心账本='fail-closed'；常规记录='quarantine-and-warn'（仅作用于只读列表）
  readonly indexedPaths?: readonly TIndexPath[] // 编译期约束仅允许访问该 kind 已建的 v5 索引路径
}

export interface TypedCollection<TRecord, TIndexPath extends IndexedJsonPath = never> {
  /** 只读单条展示查询（遵循 readFailurePolicy） */
  findById(id: string): TRecord | null
  /** 写前加载（Read-Modify-Write）：无论是否核心账本，遇畸形坏行一律 Fail-Closed 抛 UNSUPPORTED_FORMAT */
  findByIdForWrite(id: string): TRecord | null
  /** 只读全量列表（常规记录单条坏行隔离记告警不崩整页；核心账本遇坏行 Fail-Closed） */
  listAll(): readonly TRecord[]
  /** 索引查询（编译期强约束仅允许声明的 IndexedJsonPath，命中 EXPLAIN QUERY PLAN USING INDEX） */
  listByIndex(path: TIndexPath, value: string): readonly TRecord[]
  /** 写入前强制 writeSchema.parse + 单一写归属校验 */
  save(id: string, record: TRecord): TRecord
  delete(id: string): void
}
```

### 3.2 93 类现役 `workbench_records.kind` 精确归属（6 域不变）

`BoundedContextOwner` 维持 6 个拥有 SQLite 表主权的上下文不变（`agent-runtime` 与新增 `capability-tools` 均无 SQLite 记录主权，禁止导入 `store.ts`）：
- `spec-governance`：**27 类**（按 `$.specId`、`$.projectId` 绑定索引）
- `delivery-autonomy`：**16 类**（按 `$.deliveryId`、`$.projectId`、`$.status`、`$.requestId` 绑定索引）
- `bot-cognition`：**32 类**（现有独立子仓储 `BotCanvasSnapshotRepository`、`BotHomeWorkspaceRepository`、`BotSetupRepository`、`BotExternalRequests` 同步迁移至 `createTypedCollection`；为此前尚未入仓储的 **5 类**——`botOverviewDisposition`、`botDelegationBatch`、`botDelegationGuardrails`、`botDelegationTask`、`botSetupGuide`——补建强类型仓储；按 `$.bot.conversationId`、`$.projectId`、`$.status` 绑定索引）
- `team-forge`：**5 类**（按 `$.deliveryId`、`$.projectId` 绑定索引）
- `execution-sandbox`：**3 类**（`activeProcessLease`、`projectVerifiers`、`verifierCredential`）
- `kernel`：**10 类**（`job` 按 `$.specId`、`$.projectId`、`$.status`、`$.bot.conversationId`、`$.requestId` 全面走 v5 索引）
- **合计**：**93 类现役 kind** + 3 类 `ADOPT_LEGACY_LEASE_KINDS`（只读拦截）。

> **实锤缺陷根治**：`hasBlockingPiBotJobs()` 迁入 `delivery-autonomy` 查询端口，经 `MandateCollection.listByIndex('$.status', 'running')` 与 `'pausing'` 直接查询 `'botDeliveryMandate'`，彻底消灭 `'botMandate'` 拼写漏检与全表扫描。

---

## 四、`UnitOfWork` 事务内 Outbox 与 39 处实例 `setXxx()` 解环蓝图

### 4.1 Outbox 底座修复与 7 类核心事件清单

**底座三项必改**：
1. **`deliveryMode: 'live' | 'replay'` 强隔离（防 P0-1 击穿崩溃全暂停）**：
   - `DomainEventBus.subscribeDomainEvent(type, handler, { allowReplay?: boolean, replayHandler?: ... })` 区分在线处理与重启补发处理；`replayPendingOutbox()` 仅以 `deliveryMode: 'replay'` 投递，凡未显式声明幂等只读 `replayHandler` 的副作用订阅器在重启阶段一律跳过或仅跑只读收敛分支。
   - `MANDATE_SETTLED` 在 `live` 模式下执行 `syncFromChildMandate`（含 `dispatchReadyChildren`），在 `replay` 模式下**仅执行 `recordChildFrozen`/`recordChildFailed` 幂等回填 `frozenOid`/终态，严禁调用 `dispatchReadyChildren()`**。
2. **显式错误回传（防 P0-2 `dispatch_error` 成为死代码）**：
   - `DomainEventBus.publishDomainEvent` 改为返回 `{ ok: boolean, syncErrors: Error[], pendingAsync?: Promise<Error[]> }`（不再静默吞错）；`UnitOfWork` 仅当同步与异步订阅均零失败时才调用 `store.markOutboxDispatched()`，任一失败精确写入 `store.markOutboxError(eventId, msg)` 且不回滚已提交主状态。
3. **补齐 `store.changeExtension()` 与事务边界**：
   - `store.changeExtension()` 同步补齐 `persistStagedOutboxInTx(nextRev)`，原在提交事务前即触发的回调（如 `local-bots-admin.ts:1080-1088`）统一迁入 `UnitOfWork.run()` SQLite 事务内 `tx.emit()`；手工配置快照保持 **Type B 同事务构造 Port**，删除死常量 `DOMAIN_EVENT_TYPES.BOT_CONFIG_MANUAL_SNAPSHOT`；彻底移除 `UnitOfWork.publishNow()` 方法并清理 `composition.ts:532` `botDelegation` 手动 `bus.emit` 旁路。

| 领域事件（`DOMAIN_EVENT_TYPES`） | 目标写事务边界（`UnitOfWork.run()`） | `live` 模式行为 | `replay` 模式行为（严守崩溃全暂停） |
| --- | --- | --- | --- |
| `queue.item.transitioned` | `UnifiedQueueService` 跃迁事务内 `tx.emit` | 同步 Mandate 队列状态 + 总览失效 | 仅幂等同步只读状态镜像与总览失效（不重派队列） |
| `mandate.settled` | `MandateService` 结算终态事务内 `tx.emit` | `syncFromChildMandate`（含解锁下游子仓） | **仅 `recordChildFrozen`/`Failed` 回填 `frozenOid`，禁止 `dispatchReadyChildren()`** |
| `bot.conversation.invalidated` | `BotContextSyncService` 标旧事务内 `tx.emit` | 取消队列便签、关 Watcher、标旧交接/委派、排除情景简报 | 同左（全部为幂等收敛/只读标旧，零新执行派发） |
| `bot.project.invalidated` | `BotContextSyncService` 工程标旧事务内 `tx.emit` | 失效已备尝试、暂停受影响 Mandate | 同左（仅失效与暂停，零新执行派发） |
| `bot.project_fact.changed` | `BotMemoryFactsService` B 类事实变更事务内 `tx.emit` | 触发工程绑定上下文失效 | 同左（幂等标旧） |
| `bot.context.mutated` | `LocalBotsAdmin` 配置/技能变更事务内 `tx.emit` | 触发个人/频道失效与技能变更同步 | 同左（幂等标旧） |
| `bot.entity.lifecycle` | `LocalBotsAdmin` 归档/删除事务内 `tx.emit` | 关 Watcher 并经 `ArtifactStore`/记忆仓储级联清理 | 同左（幂等清理孤儿文件与记录） |

### 4.2 消灭 39 处实例 `setXxx()` + 1 处全局注册的解环映射

| 原循环耦合链（`composition.ts` 现状） | 解环手法（VS Code / Hexagonal 构造注入） | 结果 |
| --- | --- | --- |
| `bots ↔ botRounds`（`let botRoundsRef` 前向闭包 + 2 处 setter） | 抽取只读接口 `InFlightRequestQuery` 挂在共享运行态表，双方仅构造注入只读句柄 | 消除前向闭包与双向引用 |
| `botRounds` 13 个 `setXxx()` | 聚合为 3 个正交构造端口（借鉴 Google ADK）：`MemoryContextPort`、`CapabilityToolsPort`、`SessionCoordinationPort` | 13 个 setter 归零 |
| `botDelegation ↔ botRounds ↔ botsAdmin` 三向循环 | 抽离 `RoundLauncherPort` 仅由 `RoundRunner` 实现；`botsAdmin` 只依赖无状态 `DelegationGuardQuery`（直查 `DelegationCollection`） | 拆断为有向无环图（DAG） |
| `delivery ↔ mandates ↔ queue ↔ triage ↔ l1Drafts ↔ teamBridge` 多向 setter | 写前守卫（`BeforeResumePolicyPort`/`TriageFreshnessQueryPort`/`ProjectWriteClaimPort`）与单向 `L1DraftSinkPort` 构造注入；状态收敛走 `UnitOfWork` 领域事件；手工配置快照走 Type B 构造 Port | 15+ 条跨服务 setter 归零 |
| `setDefaultAgentRuntimeRegistry` 全局隐式单例 + 内联 180 行逻辑 | `AgentRuntimeRegistry` 经 `contexts/agent-runtime/bootstrap.ts` 创建并显式注入消费者；`TeamProgressResolver`/`listLocalDeliveriesForSpec`/`hasBlockingPiBotJobs` 迁回对应上下文 | `composition.ts` ≤250 LOC、0 setter |

---

## 五、第 8 限界上下文 `contexts/capability-tools` 设计（借鉴 Google Gemini CLI & ADK）

- **单向依赖红线**：`capability-tools` 仅依赖 `protocol/`、`kernel/`（含 `kernel/security/sanitize.ts` 与 `kernel/image-processor.ts`），**禁止导入 `store.ts`、禁止反向导入 `bot-cognition` 或 `execution-sandbox`**；各业务域工具包单向向 `ToolRegistry` 注册。
- **统一 `ToolRegistry`**：所有受控工具（只读仓工具、Word `.docx`、XLSX/CSV 表格、CUA GUI 动作、委派工具）统一以 `ToolDescriptor` 注册（`name`、`namespace`、`inputSchema`、`riskTier`、`redactionPolicy`、`execute`）。
- **声明式 `ToolPolicyEngine`（纯函数内核，零 I/O）**：按数值优先级评估规则链，统一输出 `allow` / `deny`（带稳定 `redlineCode` 与审计留痕） / `ask_user`（带结构化 `ApprovalPromptPayload` 交外层 `ApprovalBroker`）。
- **统一 `ArtifactStore`（合并 `ChatMediaStore` 与 `GuiMediaStore`）**：统一二进制读写、SHA-256 去重、位图安全校验、路径穿越阻断、脱敏与按 `(ownerKind, ownerId)` 的级联清理；**保留 `<dataDir>/chat-media/` 与 `<dataDir>/gui-media/` 原目录路径与各自配额/保留期，实现老数据零迁移无缝兼容**。

---

## 六、大文件拆解清单（≤800 LOC）与 18 项存量棘轮基线

### 6.1 本轮 Phase C 必须拆至 ≤800 LOC 的 11 个大文件（Top 6 + 根目录 5 项 >800 LOC 迁出文件）

| 原文件 | 现 LOC | 目标拆解模块（按深模块接缝划分） | 单文件目标上限 |
| --- | ---: | --- | :---: |
| `execution-sandbox/infrastructure/gui-control-service.ts` | 3,518 | `gui-session-coordinator` / `gui-approval-broker` / `gui-permission-manager` / `gui-tool-pack`（Office/媒体迁至 `capability-tools`） | ≤650 LOC |
| `local-bot-rounds.ts` | 3,312 | `rounds/round-runner` / `turn-context-assembler` / `round-job-coordinator` / `round-tool-bridge` | ≤700 LOC |
| `bot-delivery.ts` | 2,897 | `delivery/delivery-lifecycle-service` / `delivery-freeze-service` / `delivery-acceptance-service` / `delivery-runner` | ≤700 LOC |
| `bot-mandate.ts` | 2,654 | `mandate/mandate-issuance-service` / `mandate-cycle-executor` / `mandate-auto-review` | ≤700 LOC |
| `bot-cognition/infrastructure/local-bots-admin.ts` | 2,650 | `admin/assistant-admin-service` / `channel-admin-service` / `skill-discovery-service` | ≤700 LOC |
| `bot-cognition/infrastructure/bot-delegation-service.ts` | 2,582 | `delegation/delegation-batch-service` / `delegation-executor` / `delegation-tool-pack` | ≤700 LOC |
| `mr-triage.ts`（根目录迁出） | 1,614 | `team-forge/application/triage/{triage-binding-service,triage-analyzer,triage-draft-service}.ts` | ≤700 LOC |
| `bot-team-bridge.ts`（根目录迁出） | 1,578 | `team-forge/application/bridge/{team-round-sync,team-delivery-report,team-bridge-facade}.ts` | ≤700 LOC |
| `bot-memory-evolution.ts`（根目录迁出） | 1,328 | `bot-cognition/application/memory/{memory-distill-service,memory-tidy-plan-service}.ts` | ≤700 LOC |
| `bot-overview.ts`（根目录迁出） | 1,183 | 重构替换为 `bot-cognition/queries/bot-overview-query.ts`（真 SQL 投影） | ≤600 LOC |
| `bot-handoff.ts`（根目录迁出） | 974 | `bot-cognition/application/handoff/{handoff-formatter,handoff-draft-service}.ts` | ≤600 LOC |

### 6.2 其余存量 >800 LOC 文件的冻结棘轮表（Phase A 起锁死天花板，只降不升）

以下 20 个已在正确上下文/内核/入口层的存量 >800 LOC 文件（按 `wc -l` 计：`conversational-setup-service.ts` 2,235、`pi-runtime.ts` 2,048、`pi-manager.ts` 1,840、`workbench.ts` 1,762、`spec-clauses-service.ts` 1,721、`dsh-acp.ts` 1,691、`store.ts` 1,649、`gui-control-policy.ts` 1,624、`scoped-verifier.ts` 1,372、`edit-server.ts` 1,371、`cua-client.ts` 1,164、`local-bot-trace.ts` 974、`bot-coordinator-mandate.ts` 969、`unified-queue.ts` 963、`delivery-worktree.ts` 921、`spec-clauses-parser.ts` 877、`bot-memory-facts.ts` 842、`progress-pilot.ts` 839、`bot-l1-draft.ts` 826、`spec-portfolio-analysis.ts` 805；全仓 32 个 ≥800 LOC 文件扣除 11 项 Phase C 拆解目标与 Phase B 压缩至 ≤250 LOC 的 `composition.ts` 后恰余 20 个）自 Phase A 起写入 `check-arch.mjs` 棘轮基线表，任何提交禁止净增超过各自当前行数的天花板。

---

## 七、`BotOverview` 真 SQL 只读投影设计（FR-07）

- **读写分离**：`contexts/bot-cognition/queries/bot-overview-query.ts` 仅接收只读 SQLite 查询句柄与可选 `teamContext` 快照，**零依赖** 13 个写服务。
- **全覆盖精准主题失效**：扩展 `UnitOfWork` 变更事件携带 `recordKind`（或细粒度失效域标签），`BotOverviewReadModel` 精准订阅 `job`、`delivery`、`mandate`、`queue`、`triage` 及全部总览相关 Bot 记录（`botCatalog`/`botConversation`/`botWatcher`/`botCognitiveReview`/`botQueuedNote`/`botMemoryJournal`/`botProjectFact`/`botOverviewDisposition`/`botAttentionReviewed`/`botDelegation*`），完全屏蔽 `uiPreference`/`spec`/`stageRecord` 等无关写入。
- **坏 JSON 分级容错**：SQL 查询显式结合 `json_valid(payload)` 过滤/检测——非核心 Bot 记录中若出现单条畸形 JSON，由只读投影隔离跳过并记录结构化诊断告警，不抛 SQLite `malformed JSON` 炸毁整个总览；若核心 `botDeliveryMandate`/`unifiedQueueItem` 存在坏行，显式抛出恢复异常而非静默隐瞒。

---

## 八、TS AST 级 `check-arch.mjs` 规则清单（R1–R15）

复用 `typescript`（`ts.createSourceFile`）解析全仓静态 `import`/`export`、动态 `import()`、re-export 链与调用表达式：

| 规则编号 | 规则名 | 启用阶段 | AST 检测口径 |
| :---: | --- | :---: | --- |
| **R1–R12** | 既有 12 条全域边界规则（升级 AST） | Phase A | 覆盖动态 `import()` 与 re-export 链；**R7/R12 同步覆盖根目录剩余文件**并解析模块内 `const *_KIND = '...'` 标识符；R2 延续 `cli.ts` 懒加载 `entrypoints/*`（含 `entrypoints/team-server.ts`）与 `store.ts` 的受控豁免；新增约束禁止 `contexts/capability-tools` 导入 `store.ts` 或 `bot-cognition` |
| **R13** | `NO_INFRA_BARREL_LEAK` | Phase C | 扫描全部 `contexts/<bc>/index.ts` 的 `ExportDeclaration`，禁止导出 `./infrastructure/**`、`agent-runtime/{dsh,pi}/**` 具体实现与 `*_KIND` 存储常量，禁止 `export *` 穿透与经 `application/` 间接转导出基建仓储实现；显式白名单放行 `export { create<Context>Context } from './bootstrap.js'` |
| **R14** | `FILE_SIZE_BUDGET` | Phase A 启棘轮 / Phase C 收口 11 大文件 | 新源文件硬上限 **≤800 LOC**；冻结存量 >800 LOC 文件棘轮天花板（只降不升）；Phase C 验收时 Top 6、14 项根目录迁出文件与 `composition.ts`（≤250 LOC）全部移出棘轮并达标 |
| **R15** | `NO_DEAD_REPOSITORY_OR_UOW_BYPASS` | Phase B | ① 直接扫描 `contexts/*/infrastructure/**` 与 `kernel/storage/**` 中导出的 `*Repository` / `TypedCollection` 符号（不依赖 `index.ts`，避免与 R13 互抵），除 `bootstrap`/`composition`/自身外 **0 业务调用判违例**；② 禁止业务代码调用 `unitOfWork.publishNow()`；③ 校验 `bus.emit` 仅限 `unit-of-work.ts` 与白名单非 DB 纯内存信号（`health`/`piManager`/`server`） |

---

## 九、Phase A → B → C 分阶段实施与验证清单

| 阶段 | 核心交付物 | 阶段退出门禁与隔离验证 |
| --- | --- | --- |
| **Phase A（止血与立规）** | 修复 `'botMandate'` 漏检（覆盖 `running`/`pausing`/终态）；对齐 93 类 `record-ownership.ts`；删 3 处过渡残壳；`build` 清 `dist/`；`check-arch.mjs` 升级 TS AST 并启用 R7/R12 根目录补洞 + R14 棘轮 | `check:arch` 0 违例；`typecheck` + `build` 干净通过；隔离脚本验证 `running`/`pausing` Mandate 阻塞 Pi 变更且终态不误阻塞 |
| **Phase B（存储/Outbox/组合根做实）** | 补齐 `store.ts` `$.projectId`/`$.status` 索引原语；落地 `createTypedCollection`（只读列表坏行隔离 + RMW/核心账本 Fail-Closed）；93 类 kind 全量迁入并接通 6 类 v5 索引；修复 `live`/`replay` 派发隔离、`DomainEventBus` 显式错误回传与 `store.changeExtension` Outbox；7 类事件迁入 `UnitOfWork.run()` 并移除 `publishNow()` 与死常量；7 个 `bootstrap.ts` 消灭 39 处实例 `setXxx()`、`botRoundsRef` 与 57 属性 `ServerContext`；开启 R15 | `EXPLAIN QUERY PLAN` 6 类索引全命中；坏行列表隔离 + RMW/核心账本 Fail-Closed 实测通过；回滚 0 Outbox + 同步/异步订阅异常写 `dispatch_error` 不标 `dispatched_at` + 重启 `replay` 时 `childDispatcher === 0`；`composition.ts` ≤250 LOC & 0 实例 setter |
| **Phase C（能力平台/拆大文件/真读模型）** | 新增无库表 `contexts/capability-tools`（`ToolRegistry` + `ToolPolicyEngine` + Office 工具 + 兼容存量目录的统一 `ArtifactStore`）；拆解 Top 6 + 5 项根目录 >800 LOC 文件至 ≤800 LOC；清零根目录 14 项业务并分层合并 `team/`（`kernel/security/sanitize.ts` + `entrypoints/team-server.ts` + `contexts/team-forge/`）；收窄 Deep Facades 开启 R13；重构 `BotOverview` 真 SQL 投影（覆盖 `job` + 全部 Bot 记录失效 + `json_valid` 容错） | `check:arch`（R1–R15 全开）0 违例 + 9 类反例精准拦截 + `bootstrap.ts` 导出无误报；根目录仅留 8 文件；`execution-sandbox` 0 Office 文件；`BotOverview` 0 写服务依赖、精准失效与坏行容错通过；Rust `team` + `team-serve` 冒烟、四端构建与五大历史护栏完整回归 |
