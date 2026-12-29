# YSS 工作台深度模块化架构与防反弹治理

<!-- yss-spec
{
  "schemaVersion": 1,
  "scope": "以 Phase A–C 核心深化三期闭环（含 BotOverview 真 SQL 只读投影与 TS AST 级 R1–R15 防反弹门禁）为本轮主验收范围，将 workbench-node 从“目录已 DDD 化但内核半迁移、部分抽象空转”的现状收口为真正的深度模块化单体（Deep Modular Monolith + Functional Core / Imperative Shell）：修补 composition.ts:727 'botMandate' 漏检缺陷与 record-ownership.ts 统计/仓储遗漏、清理 1 行过渡壳与构建脏产物、以泛型强类型集合仓储（写严读宽 + 坏行隔离，写前加载与高敏/核心账本 Fail-Closed）收口全部 93 类现役 workbench_records.kind 并补齐 store.ts 漏接的 $.projectId / $.status 索引以全量接通 6 条 Schema v5 表达索引、坐实 UnitOfWork.run() 事务内 domain_event_outbox（含 live/replay 派发隔离守住崩溃全暂停、修复 DomainEventBus 吞异常与 store.changeExtension 漏写 Outbox、清除业务写旁路与死常量）、以分上下文显式构造注入消灭 composition.ts 39 处实例 setXxx() 与 botRoundsRef 循环网及窄化 57 属性 ServerContext、新增无库表主权的独立支撑上下文 contexts/capability-tools（7 → 8 限界上下文）统一收编 ToolRegistry / 声明式 ToolPolicyEngine / Office 文档工具与统一 ArtifactStore、拆解 Top 6 巨文件与 14 项根目录业务遗留并按分层安全合并 team/（含 sanitize.ts 下沉 kernel 与 team-server 独立入口）、收窄 Deep Context Facades、重构 BotOverview 为真 SQL 只读投影（覆盖 job 与全部 Bot 总览记录失效及坏 JSON 容错），并升级 check-arch.mjs 为 TypeScript Compiler API AST 级 R1–R15 门禁；worker_threads CPU 卸载、第三 Agent 运行时、Shadow Git / MCP 出口与 Rust src/workbench/ 旧回退物理清场留作后续独立立项。",
  "contentStatus": "ready",
  "resources": [
    {
      "kind": "supplement",
      "label": "深度模块化架构与防反弹治理设计附文",
      "targetType": "local",
      "target": "docs/spec/2026-12-10-workbench-deep-modular-architecture/2026-12-10-workbench-deep-modular-architecture-design.md"
    }
  ],
  "questions": []
}
-->

## 背景与目标

2026-12-10 · 业务与运行时架构规格（衍生并演进自已完成 Phase 0–3 闭环的 [`2026-12-08-workbench-ddd-architecture-evolution-spec.md`](../2026-12-08-workbench-ddd-architecture-evolution/2026-12-08-workbench-ddd-architecture-evolution-spec.md)；Q1–Q6 已于 2026-12-10 经 `/grilling` 逐项确认，并已落实独立只读上下文正文审查全部 4 项 P0、6 项 P1 与 4 项 P2 修订；纯架构与运行时治理规格，不改变既有产品页面视觉风格与业务交互流程，无需独立 UI 原型）

本规格衍生并演进自已完成 Phase 0–3 实测闭环的 [《YSS 工作台 DDD 模块化单体与全栈实时架构演进》](../2026-12-08-workbench-ddd-architecture-evolution/2026-12-08-workbench-ddd-architecture-evolution-spec.md)，承接 2026-12-09 至 2026-12-10 期间新增的 Bot 对话可视化、Bot 家庭工作区、Pi 运行设置与扩展、Spec 进度钩子、CUA 受控桌面/浏览器控制（[CUA GUI 控制规格](../2026-12-10-bot-cua-gui-control/2026-12-10-bot-cua-gui-control-spec.md)）、Bot 多 Agent 委派（[多 Agent 委派规格](../2026-12-10-bot-multi-agent-delegation/2026-12-10-bot-multi-agent-delegation-spec.md)）、Bot 多模态图片（[多模态图片规格](../2026-12-10-bot-multimodal-images/2026-12-10-bot-multimodal-images-spec.md)）与全会话 Word/XLSX 受控工具的全部业务、安全与容灾红线。本规格独立验收深度模块化收敛、强类型仓储与索引实装、真 Outbox 闭环（含重启全暂停隔离）、工具与策略平台收口、巨文件拆解与 AST 级防反弹门禁结果，不弱化任何既有四端安全与容灾承诺。

对照 2026-12-08 基线（130 文件 / 57,090 LOC）与 2026-12-10 实证快照（**244 文件 / 97,891 LOC**），`workbench-node` 在短短两天内规模近乎翻倍。虽然静态门禁 `check-arch.mjs` 持续返回 `0 violations`，且前期建立的 `AgentExecutionPort`、OS 单写锁、WAL v5 容灾、`ServiceLifetime`、`AsyncIoHealthProbe` 与 `RealtimeHub` 等底层资产保持稳健，但业务内核已暴露出八类“空转抽象 + 架构反弹”结构性问题：

1. **弱类型 EAV 与空壳仓储已引发实锤现网缺陷**：`store.ts` 被 **89 / 244 个文件（36.5%）**直接导入（较 12-08 的 64 个反升 39%），54 个文件存在 **171 次** `extensionRows(...)` 调用；`BotMemoryRepository`、`MandateRepository`、`QueueRepository` 在业务层 0 调用，`DeliveryRepository` 仅 3 处零散调用（`composition.ts` 1 处 + `progress-pilot-delivery.ts` 2 处），且均是接收 `kind: string`、返回无类型 `ModelRow` 的薄壳；`record-ownership.ts` 实际登记 **93 类现役 `kind`**（旧注释停留在 82/83），其中 `botOverviewDisposition`、3 类 delegation kind（`botDelegationBatch`/`botDelegationGuardrails`/`botDelegationTask`）及 `botSetupGuide` 尚未纳入任何仓储类；更直接地，[composition.ts](../../../workbench-node/src/entrypoints/composition.ts) 第 727 行硬编码 `store.extensionRows('botMandate')`，而实际持久化 kind 为 `'botDeliveryMandate'`（`'botMandate'` 仅是 `QueueItemKind`），导致 `hasBlockingPiBotJobs()` 永远漏检运行中 Mandate。
2. **Schema v5 表达索引接线不全，持久化 Outbox 空转且存在并发/重放底座缺陷**：
   - Schema v5 已建 6 个 `json_extract` 索引，但 `store.ts:500-514` 的 `indexedSql` 仅接线了 4 条（`$.specId`、`$.requestId`、`$.bot.conversationId`、`$.deliveryId`），**完全漏接 `$.projectId` 与 `$.status`**；全仓 171 次 `extensionRows()` 中，27 次命中该 4 条索引、3 次传未索引路径（`$.basis.specId`/`$.goal.specId`）、**141 次为无索引全 kind 主线程同步扫描 + 全量 `JSON.parse()`**。
   - `unitOfWork.run()` 与 `unitOfWork.commitEffects()` 全仓 **0 调用**，全部 7 处跨上下文事件均经 `composition.ts` 中的 `unitOfWork.publishNow()` 脱离 SQLite 事务派发（另 `botDelegation` 在 `composition.ts:532` 手写 `bus.emit` 旁路），`domain_event_outbox` 从未被写入；同时底层存在三项高危隐患：① `store.changeExtension()` 未落盘 staged Outbox；② `DomainEventBus.publishDomainEvent()` 吞掉同步与异步异常导致 `markOutboxError()` 永远不可达；③ `replayPendingOutbox()` 与在线派发共用同一订阅器，直接复播 `MANDATE_SETTLED` 会触发 `dispatchReadyChildren()` 击穿“崩溃全暂停”红线。
3. **根目录 21.7% 巨无霸形成门禁“特区”**：`ROOT_LEGACY_ALLOWLIST` 中除 8 个入口/协议/声明文件外，仍滞留 **14 个核心业务文件**（合计 ~18.2k LOC，含 `local-bot-rounds.ts` 3,312、`bot-delivery.ts` 2,897、`bot-mandate.ts` 2,654、`mr-triage.ts` 1,614、`bot-team-bridge.ts` 1,578、`bot-memory-evolution.ts` 1,328、`bot-overview.ts` 1,183、`bot-handoff.ts` 974 等），向外发起 95 次对 6 个上下文的导入并被根目录/`entrypoints`/`transport` 引用 52 次，且完全游离于 R7/R12 静态保护之外。
4. **“贫血领域 + 肥胖基建”与 DDD 后巨文件失控反弹**：全仓已有 **32 个 ≥800 LOC 文件、21 个 ≥1,000 LOC 文件、8 个 ≥2,000 LOC 文件**；4 个上下文的 `domain/` 占比仅 4.3%–14.2%，而 `infrastructure/` 高达 56.1%–92.4%。DDD 落地后新增的 `gui-control-service.ts`（**3,518 LOC**，全仓最大）与 `bot-delegation-service.ts`（**2,582 LOC**）直接堆积于 `infrastructure/`，证明纯目录分层无法阻止上帝类再生。
5. **组合根 39 处实例 `setXxx()` 循环网与 57 属性 `ServerContext` 上帝对象**：原 `server.ts` 循环回调搬入 `entrypoints/composition.ts`（825 LOC）后反而增至 **39 处服务实例 `setXxx()` + 1 处全局注册**（仅 `local-bot-rounds` 单类就有 13 个 setter）及 `let botRoundsRef` 前向闭包，还内联了 ~180 行 `git` 子进程与领域投影逻辑；`transport/http/context.ts` 的 `ServerContext` 向全部 18 个路由文件暴露 **57 个 readonly 属性 + 9 个方法**，破坏最小权限与模块局部性。
6. **横切工具能力错配、媒体存储分裂，缺乏统一 Tool Runtime 与 Policy Engine**：Word（`word-document.ts` 685 LOC）、XLSX（`spreadsheet-fixture.ts` 577 LOC）与 OOXML（`ooxml-zip.ts` 199 LOC）共 **1,461 LOC** 办公文档工具寄生于 `contexts/execution-sandbox`；媒体存储分裂为 `ChatMediaStore` 与 `GuiMediaStore`；只读工具、办公文档工具、GUI 工具与委派工具各自实现注册、参数校验、脱敏与审批，导致每次新增能力都迫使 `local-bot-rounds` 与 `gui-control-service` 同步膨胀。
7. **胖桶文件（Fat Barrels）、浅层读模型与双轨残留稀释模块深度**：`contexts/bot-cognition/index.ts`（260 LOC / 34 条 export）、`delivery-autonomy/index.ts`（224 LOC）与 `spec-governance/index.ts`（194 LOC）全量透传 `infrastructure/*` 内部实现与存储常量，使 R4 `CONTEXT_BARREL_ONLY` 沦为名义过门；`BotOverviewReadModel` 仅是 44 行薄缓存壳，底层仍耦合 13 参数 `BotOverviewService` 且 `bus.onAny` 每次写入即全量失效；此外还残留 `adapters/agent-runtime/`、`storage/repositories/`、`kernel/runtime/event-bus.ts` 等过渡空壳、`team/` 与 `contexts/team-forge/` 双轨及 `dist/` 旧文件未清理问题。
8. **正则静态门禁盲区**：当前 `check-arch.mjs` 仅基于正则表达式扫描静态字面量，无法拦截变量传参 `kind`、动态 `import()`、Barrel 透传 `infrastructure/*`、新建巨文件、0 调用空壳仓储及 `publishNow()` 旁路。

本规格的目标是在**100% 守住既有五大历史护栏、SQLite Schema v3/v4/v5 零 DDL 破坏、单包轻构建（零 `pnpm-workspace.yaml`）与四端打包零退化**的前提下，按 **Phase A → Phase B → Phase C** 渐进收敛，达成七项可观察治理结果：

- 立即修复 `'botMandate'` 漏检缺陷与仓储归属遗漏，清退历史 1 行过渡壳、`storage/repositories/` 与 `dist/` 残留旧产物；
- 补齐 `store.ts` 漏接的 `$.projectId` 与 `$.status` 索引原语，以泛型强类型集合仓储统一接管全部 **93 类现役 `workbench_records.kind`**（只读列表写严读宽 + 坏行隔离；写前加载、高敏写与核心账本严格 Fail-Closed），将高频扫描全面收口至 6 条 Schema v5 `json_extract` 索引；
- 修复 Outbox 底座三项缺陷（`live`/`replay` 派发隔离、`DomainEventBus` 显式错误回传、`store.changeExtension` 补齐 Outbox 落盘），将 7 类核心跨上下文写事件迁入 `UnitOfWork.run()`，彻底移除 `publishNow()` 与 `botDelegation` 手写 `bus.emit` 旁路（保留 Type B 同事务手工配置快照并清理死常量 `BOT_CONFIG_MANUAL_SNAPSHOT`）；
- 以分上下文显式构造装配（`bootstrap.ts`）消灭 `composition.ts` 39 处实例 `setXxx()`、`botRoundsRef` 前向闭包与内联业务逻辑，将 57 属性 `ServerContext` 窄化为按路由域隔离的上下文接口；
- 新增无 SQLite 表主权的独立支撑上下文 **`contexts/capability-tools`**（7 → 8 限界上下文），统一收编 `ToolRegistry`、声明式 `ToolPolicyEngine`（`allow`/`deny`/`ask_user`）、从 `execution-sandbox` 迁出的 Office 文档工具与合并后的统一 `ArtifactStore`（兼容存量磁盘目录）；
- 拆解 Top 6 巨文件与根目录其余 5 个 >800 LOC 迁出文件，清零根目录全部 **14 项业务遗留**（仅保留 8 个稳定入口/协议/声明文件），分层合并 `team/` 至 `contexts/team-forge/`（`sanitize.ts` 下沉 `kernel/`、`team-server` 独立至 `entrypoints/team-server.ts`），并将所有上下文 `index.ts` 收窄为禁止透传基建实现的 Deep Context Facades；
- 将 `BotOverview` 重构为基于 SQLite 索引的真只读投影（精准覆盖 `job` 及全部 Bot 总览记录主题失效，并支持畸形 JSON 分级容错），并将 `check-arch.mjs` 升级为基于 **TypeScript Compiler API 的 AST 级 R1–R15 防反弹门禁**。

> **功能验收与预期工程改善的区分**：本规格 AC-01～AC-09 核验上述缺陷修复、强类型仓储与 6 类索引命中、真 Outbox 原子闭环与重启全暂停、无循环构造装配、独立 `capability-tools` 上下文与策略/制品收敛、巨文件拆解与根目录业务清零、真 SQL 读模型、TS AST 级 R1–R15 门禁及五大护栏零退化。预期运行性能与研发效率改善（如大库下主线程 P99 延迟下降、新增受控工具改动文件数减少）尚无基线数据，待实施后按实测复盘，不作为静态验收承诺。

## 需求与验收

### FR-01 实锤缺陷修复、历史残壳清退与构建产物卫生

1. **立即修复 Mandate 漏检缺陷**：将 `hasBlockingPiBotJobs()`（原 `entrypoints/composition.ts:727`）中误写的 `'botMandate'` 修正为权威持久化类型 `BOT_MANDATE_KIND`（`'botDeliveryMandate'`），并迁入 `delivery-autonomy` 查询端口，确保存在 `running` 或 `pausing` Mandate 时准确阻塞破坏性 Pi 运行时变更，且终态 Mandate 不误阻塞。
2. **对齐 93 类现役记录登记**：修订 `kernel/storage/record-ownership.ts` 中过期的分域计数注释，核对全部 **93 类现役 `workbench_records.kind`**（27 + 16 + 32 + 5 + 3 + 10，外加 3 类 `adopt` 旧租约）唯一归属，为尚未入仓储的 `botOverviewDisposition`、`botDelegationBatch`、`botDelegationGuardrails`、`botDelegationTask`、`botSetupGuide` 补齐强类型仓储归属。
3. **清退过渡残壳与构建脏文件**：物理移除 1 行过渡壳 `src/adapters/agent-runtime/*`、`src/kernel/runtime/event-bus.ts` 以及滞留的 `src/storage/repositories/*`（126 LOC），将全部引用统一指向 `contexts/` 与 `kernel/`；在 `workbench-node/package.json` 的 `build` 脚本增加编译前清理 `dist/` 步骤，消灭 `dist/spec-edit.js` 等残留旧产物。

#### 验收条件

| 验收编号 | 对应需求 | 前提与操作 | 可观察结果及不变项 | 验收方式 | 场景 / 边界 |
| --- | --- | --- | --- | --- | --- |
| AC-01 存量缺陷和构建产物 | FR-01 | 隔离数据库（分别置入 `running`、`pausing` 与终态 `botDeliveryMandate`）；完整 `workbench-node/` 源码与构建目录<br>1. 分别触发 `hasBlockingPiBotJobs()` 校验；<br>2. 核查 `record-ownership.ts` 93 类现役 kind 归属与 3 处过渡残壳目录；<br>3. 在 `dist/` 放入幽灵旧文件后执行 `pnpm --dir workbench-node build` | 1. `running`/`pausing` Mandate 均返回 `blocked: true` 且计数准确，终态 Mandate 返回 `blocked: false`；<br>2. `adapters/agent-runtime/`、`kernel/runtime/event-bus.ts`、`storage/repositories/` 已清零，93 类现役 kind 均有唯一强类型仓储归属；<br>3. `build` 自动清除幽灵旧产物并编出干净 `dist/` | 实测 | 缺陷修复 + 残壳清退 + 构建卫生 |

### FR-02 泛型强类型集合仓储、读写分级容错与 6 类 Schema v5 索引全接线

1. **补齐 `store.ts` 漏接索引原语**：在 `store.ts` 底层索引查询映射中补齐此前遗漏的 **`$.projectId`** 与 **`$.status`** 两条 literal `json_extract` SQL，使全部 **6 条 Schema v5 索引**（`$.specId`、`$.projectId`、`$.status`、`$.bot.conversationId`、`$.requestId`、`$.deliveryId`）均可经 `EXPLAIN QUERY PLAN` 命中 `USING INDEX`。
2. **强类型集合仓储底座**：在 `kernel/storage/typed-collection.ts` 建立 `createTypedCollection<TKind, TRecord, TIndexPath>` 泛型工厂，绑定编译期 `RegisteredRecordKind`、Zod v4 读写 Schema 与索引白名单；替换现有弱类型 `ModelRow` 壳仓储，覆盖全部 93 类 kind，仓储外部禁止传递 `kind: string` 或裸 `ModelRow`，业务应用层与路由层清零裸 `store.extensionRows()` 调用。
3. **写严读宽 + 坏行隔离 + RMW Fail-Closed（遵循 Q5）**：
   - **写入路径（Write-Strict）**：所有写入一律经 `writeSchema` 强校验拒绝非法数据；普通业务记录更新遵循 R11 不使用 `.strict()` 并保留兼容未知历史字段，高敏写入继续叠加 `protocol/wire.ts` 双向 Fail-Closed；
   - **只读列表/查询路径（Read-Tolerant + 坏行隔离）**：宽容未知旧字段（Append-Only）；单条非核心历史记录解析失败时输出结构化诊断告警并隔离跳过该行，不致整个列表页崩溃；**严禁基于隔离过滤后的列表结果执行整集合覆盖写**；
   - **写前加载（RMW `findByIdForWrite`）与核心账本读取（严格 Fail-Closed）**：任意写前加载遇坏行，以及 `workbench_meta`、`node_receipts`、`saved_views`、活跃 `botDeliveryMandate`/`botCoordinatorMandate`/`unifiedQueueItem`、`activeProcessLease` 读取遇畸形，均严格 Fail-Closed 抛 `UNSUPPORTED_FORMAT` / `RECOVERY_REQUIRED`，绝不降级覆盖原数据。

#### 验收条件

| 验收编号 | 对应需求 | 前提与操作 | 可观察结果及不变项 | 验收方式 | 场景 / 边界 |
| --- | --- | --- | --- | --- | --- |
| AC-02 集合读写与数据版本 | FR-02 | Schema v5 数据目录（含多项目/多 Spec/多对话记录、1 条带未知旧字段合法行、1 条畸形非核心行、1 条畸形核心 Mandate 行）<br>1. 核查全仓 `store.ts` 导入分布与弱类型 `ModelRow` 仓储清退；<br>2. 对 `$.specId`/`$.projectId`/`$.status`/`$.bot.conversationId`/`$.requestId`/`$.deliveryId` 全部 6 类高频查询运行 `EXPLAIN QUERY PLAN`；<br>3. 依次执行非法写、带未知字段行局部更新、高敏缺约束写、含坏行常规列表读、坏行写前加载（RMW）与畸形核心 Mandate 读 | 1. 业务应用层与路由层 0 处裸 `store.extensionRows()`，全部 93 类 kind 经强类型集合仓储访问；<br>2. 6 类高频查询 `EXPLAIN QUERY PLAN` 全部命中对应 `USING INDEX idx_workbench_records_*`；<br>3. 非法写与高敏缺约束写被拒、合法更新保留未知兼容字段、常规列表隔离坏行记告警不崩溃、坏行 RMW 与畸形核心 Mandate 均严格 Fail-Closed 报错 | 实测 | 6 类索引全命中 + 强类型仓储 + 读写分级容错 |

### FR-03 坐实事务内 `UnitOfWork` 与 `domain_event_outbox`（含重启全暂停隔离与错误回传修复）

1. **修复 Outbox 底座三项前置缺陷**：① 为 `DomainEventBus` 与 `UnitOfWork` 引入 `deliveryMode: 'live' | 'replay'`，注册订阅器显式区分在线行为与重启只读补发行为，确保 `replay` 模式下 `MANDATE_SETTLED` **仅幂等回填 `frozenOid`/终态、严禁调用 `dispatchReadyChildren()`**，且其他事件在 `replay` 模式下绝不触发新写入/队列/模型执行；② 改造 `DomainEventBus.publishDomainEvent` 返回同步与异步失败汇总结果（不再静默吞错），使 `UnitOfWork` 仅在全部订阅成功时回写 `dispatched_at`，任一订阅失败时准确写入 `dispatch_error` 且不回滚已提交主状态；③ 为 `store.changeExtension()` 补齐 `persistStagedOutboxInTx`（或所有业务写事务统一走 `UnitOfWork.run()`/`commitEffects()`），并将原在事务前触发回调的生产者（如 `local-bots-admin.ts`）迁入 SQLite 事务内 `tx.emit()`。
2. **7 类核心跨上下文事件全量入事务（遵循 Q2）**：将 `QUEUE_ITEM_TRANSITIONED`、`MANDATE_SETTLED`、`BOT_CONVERSATION_INVALIDATED`、`BOT_PROJECT_INVALIDATED`、`BOT_PROJECT_FACT_CHANGED`、`BOT_CONTEXT_MUTATED`、`BOT_ENTITY_LIFECYCLE` 全部迁入 `UnitOfWork.run()` 与主状态同事务原子落盘 `domain_event_outbox`；手工配置快照继续沿用 **Type B 同事务构造 Port**（严禁降级为异步事件），同步删除 0 引用的死常量 `DOMAIN_EVENT_TYPES.BOT_CONFIG_MANUAL_SNAPSHOT`。
3. **消除写旁路与豁免纯内存信号**：移除 `UnitOfWork.publishNow()` 方法并收口 `composition.ts:532` `botDelegation` 的手动 `bus.emit` 旁路；明确豁免非 DB 事务纯内存信号（`health` 探针、`piManager` 内存运维作业、`server` 启动/投影信号）继续直接走 `bus.emit`。

#### 验收条件

| 验收编号 | 对应需求 | 前提与操作 | 可观察结果及不变项 | 验收方式 | 场景 / 边界 |
| --- | --- | --- | --- | --- | --- |
| AC-03 事务回滚和子任务 | FR-03 | Schema v5 隔离服务实例，配置含可解锁下游子仓的 Coordinator DAG、Bot 删除与项目事实变更场景<br>1. 核查全仓 `publishNow()` 残留、7 类事件事务落盘路径、`BOT_CONFIG_MANUAL_SNAPSHOT` 清理与 `botDelegation` 旁路清理；<br>2. 触发 409 回滚事务；<br>3. 分别注入同步与 `async` 订阅器异常；<br>4. 上游子 Mandate 结算写 Outbox 后模拟崩溃重启执行 `replayPendingOutbox()` | 1. `UnitOfWork.publishNow()` 已移除，7 类核心事件均经事务写入 `domain_event_outbox`（手工配置快照保持 Type B 同事务原子写）；<br>2. 回滚时 Outbox 0 新增、0 事件发出；<br>3. 同步与异步订阅失败均准确写入 `dispatch_error` 且不打 `dispatched_at`，主状态零回滚；<br>4. 重启 `replay` 幂等回填 `frozenOid`/终态且 **`childDispatcher` 调用次数 === 0** | 实测 | 真 Outbox + 同步/异步错误回传 + 重启全暂停 |

### FR-04 分上下文显式构造装配、消灭 39 处实例 `setXxx()` 与窄化路由上下文

1. **剥离组合根内联业务逻辑**：将 `entrypoints/composition.ts` 中内联的 `createTeamProgressResolver`、`listLocalDeliveriesForSpec` 与 `hasBlockingPiBotJobs` 迁回 `team-forge` 与 `delivery-autonomy` 查询门面。
2. **7 上下文 `bootstrap.ts` 与构造器注入**：为全部 7 个业务与支撑上下文（含 `agent-runtime`）提供显式 `create<Context>Context(deps)` 工厂，全部依赖经不可变构造接口注入；彻底消灭 `composition.ts` 的 **39 处服务实例 `setXxx()`**（及全局单例注册 `setDefaultAgentRuntimeRegistry` 依赖，改为显式传入 `AgentRuntimeRegistry`）、`let botRoundsRef` 前向闭包与多向循环依赖，使 `composition.ts` 瘦身为纯粹薄装配器（**≤250 LOC**）。
3. **拆分 57 属性 `ServerContext`**：将 `transport/http/context.ts` 拆分为 `SharedHttpContext`（鉴权/活跃检查/流控）+ 按路由域裁剪的 6 组窄 Context 接口，全部 18 个 HTTP 路由模块仅声明其归属域门面依赖。

#### 验收条件

| 验收编号 | 对应需求 | 前提与操作 | 可观察结果及不变项 | 验收方式 | 场景 / 边界 |
| --- | --- | --- | --- | --- | --- |
| AC-04 独立组件构造 | FR-04 | 重构后的 `entrypoints/composition.ts`、7 个上下文 `bootstrap.ts` 与 `transport/http/context.ts`<br>1. 审计 `composition.ts` 行数、内联业务逻辑、服务实例 `setXxx()` 与 `botRoundsRef` 前向闭包；<br>2. 核查全部 18 个路由文件接收的窄 Context 接口；<br>3. 脱离完整 HTTP 服务独立通过 `bootstrap.ts` 实例化单个核心上下文 | 1. `composition.ts` ≤250 LOC、0 处实例 `setXxx()`、0 处 `botRoundsRef` 闭包、0 处内联 `git`/投影逻辑；<br>2. 18 个路由仅接收归属域窄 Context，不再共享 57 属性上帝对象；<br>3. 单个上下文可独立构造运行，无隐式初始化顺序依赖 | 实测 | 构造注入去循环 + 窄化路由上下文 |

### FR-05 新增无库表主权独立支撑上下文 `contexts/capability-tools`（7 → 8 限界上下文）

1. **统一 `ToolRegistry` 与声明式 `ToolPolicyEngine`（遵循 Q4）**：新增第 8 限界上下文 `contexts/capability-tools`，定义统一 `ToolDescriptor` 契约与纯函数声明式优先级策略引擎，统一输出 `allow` / `deny` / `ask_user` 三态裁决；将 Bot 只读工具、Word/XLSX 文档工具、CUA GUI 工具与委派工具统一接入注册、参数校验、敏感路径红线、脱敏与 HITL 审批管线。
2. **严格边界隔离**：`contexts/capability-tools`（同 `contexts/agent-runtime`）**不拥有任何 SQLite `workbench_records.kind`**，`BoundedContextOwner` 维持 6 域 93 类不变；静态门禁禁止 `capability-tools` 直接导入 `store.ts` 且禁止反向导入 `bot-cognition`（Bot 只读/检索工具由 `bot-cognition` 实现并单向向 `ToolRegistry` 注册，杜绝 R12 间接绕过）。
3. **剥离办公文档工具与统一 `ArtifactStore`**：将 `word-document.ts`（685）、`spreadsheet-fixture.ts`（577）与 `ooxml-zip.ts`（199）共 1,461 LOC 从 `execution-sandbox` 迁入 `capability-tools`；合并 `ChatMediaStore` 与 `GuiMediaStore` 为统一 `ArtifactStore`（保持各自配额/保留期并**零迁移兼容存量 `<dataDir>/chat-media/` 与 `<dataDir>/gui-media/` 目录**），确保会话、频道、助手删除时经单点接口级联清理关联媒体制品。

#### 验收条件

| 验收编号 | 对应需求 | 前提与操作 | 可观察结果及不变项 | 验收方式 | 场景 / 边界 |
| --- | --- | --- | --- | --- | --- |
| AC-05 上下文依赖边界 | FR-05 | 完整 8 限界上下文结构；含存量 `<dataDir>/chat-media/` 与 `<dataDir>/gui-media/` 文件的目录；含只读检索、Word/XLSX、CUA 动作与图片附件的会话<br>1. 核查 `execution-sandbox` Office 文件迁出与 `capability-tools` 零 `store.ts`/零 `bot-cognition` 依赖；<br>2. 验证存量媒体目录兼容读取及 `ToolPolicyEngine` `allow`/`deny`/`ask_user` 三态裁决；<br>3. 依次测试删除会话、频道与助手 | 1. `execution-sandbox` 0 个 Office/OOXML 文件，`capability-tools` 0 `store.ts` 与 0 `bot-cognition` 导入；<br>2. 存量媒体目录零迁移可读，三态裁决与既有安全红线、审批流 100% 一致；<br>3. 删除会话、频道、助手均经统一 `ArtifactStore` 级联清空聊天与 GUI 媒体，磁盘零孤儿 | 实测 | 第 8 上下文 + 策略引擎 + 存量兼容与三级清理 |

### FR-06 拆解大文件、清零根目录 14 项业务遗留、分层合并 `team/` 与收窄深门面

1. **大文件深度拆解（≤800 LOC）**：将 **Top 6 巨文件**（`gui-control-service.ts` 3,518、`local-bot-rounds.ts` 3,312、`bot-delivery.ts` 2,897、`bot-mandate.ts` 2,654、`local-bots-admin.ts` 2,650、`bot-delegation-service.ts` 2,582）以及根目录迁出清单中**其余 5 个 >800 LOC 文件**（`mr-triage.ts` 1,614、`bot-team-bridge.ts` 1,578、`bot-memory-evolution.ts` 1,328、`bot-overview.ts` 1,183、`bot-handoff.ts` 974）全部拆解为高内聚深模块，拆解后单文件严格 **≤800 LOC**。
2. **根目录业务清零（22 → 8）**：将 `ROOT_LEGACY_ALLOWLIST` 中全部 **14 项遗留业务文件**迁入对应上下文并删除根目录原文件，根目录永久收窄为 **8 个稳定入口/协议/声明文件**（`cli.ts`、`client.ts`、`desktop.ts`、`protocol.ts`、`store.ts`、`menu-bar-preload.cts`、`workbench-navigation-preload.cts`、`js-yaml.d.ts`）。
3. **分层安全合并 `team/`**：消除 `team/` 与 `contexts/team-forge/` 双轨，同时严防循环依赖与 R2/R4/R13 冲突：① 纯函数零 I/O 凭据扫描 `team/sanitize.ts` 下沉至 `kernel/security/sanitize.ts`（供 `kernel/runtime/memory-security.ts`、`team-forge` 与 `capability-tools` 单向共享）；② `team/protocol.ts` 归入 `contexts/team-forge/domain/`，`team/device.ts` 与 `team/local-source.ts` 归入 `contexts/team-forge/application/` 并经 `contexts/team-forge/index.ts` 合法服务 `routes/team.ts`、`progress-pilot` 与 `spec-clauses-service`；③ `team/server.ts` 实现归入 `contexts/team-forge/infrastructure/team-serve/`，并在 `entrypoints/team-server.ts` 暴露独立启动入口供 `cli.ts` 按 R2 懒加载豁免调用。
4. **收窄 Deep Context Facades**：重构全部业务/支撑上下文 `index.ts`，移除自动堆砌的基建实现与 `*_KIND` 存储常量导出，仅暴露稳定 Command/Query 用例门面、Port 接口、DTO/DomainEvent 类型与 `bootstrap` 工厂。

#### 验收条件

| 验收编号 | 对应需求 | 前提与操作 | 可观察结果及不变项 | 验收方式 | 场景 / 边界 |
| --- | --- | --- | --- | --- | --- |
| AC-06 大文件和类型约束 | FR-06 | 重构后的 `workbench-node/src/` 全仓<br>1. 核查 `workbench-node/src/` 根目录文件清单与 `team/` 分层合并路径（`kernel/security/sanitize.ts`、`entrypoints/team-server.ts`、`contexts/team-forge/`）；<br>2. 核查 Top 6 巨文件 + 根目录其余 5 个 >800 LOC 迁出文件拆解后最大单文件行数；<br>3. 核查全部上下文 `index.ts` 导出列表 | 1. 根目录 14 项业务遗留全部清零，仅保留 8 个稳定文件；`team/` 分层合并无循环且 `cli.ts`/`routes/team.ts`/`progress-pilot`/`spec-clauses-service` 全部正常编译；<br>2. Top 6 与全部 14 项迁出文件拆解后单文件均 ≤800 LOC；<br>3. 所有上下文 `index.ts` 0 处基建实现或 `*_KIND` 常量泄漏 | 实测 | 巨文件拆解 + 根目录清零 + `team/` 安全合并 + 深门面 |

### FR-07 `BotOverview` 真 SQL 只读投影、全量相关主题失效与坏 JSON 容错

1. **解除 13 参数写服务耦合**：以基于 SQLite 索引的只读投影查询 `contexts/bot-cognition/queries/bot-overview-query.ts` 取代原 `bot-overview.ts` 对 13 个写服务的直接构造注入，读模型零依赖任何写服务实例。
2. **精准全覆盖主题失效**：扩展 `UnitOfWork` 变更事件携带细粒度 `recordKind` / 主题标签，使 `BotOverviewReadModel` 退订 `bus.onAny` 并精准订阅 `job`、`delivery`、`mandate`、`queue`、`triage` 以及全部总览相关 Bot 记录（`botCatalog`/`botConversation`/`botWatcher`/`botCognitiveReview`/`botQueuedNote`/`botMemoryJournal`/`botProjectFact`/`botOverviewDisposition`/`botAttentionReviewed`/`botDelegation*`），确保既不漏刷任何总览数据源，又彻底屏蔽 `uiPreference`/`spec`/`stageRecord` 等无关写入引发的缓存抖动；保留 `workbench`/`dsh` 跨入口隔离与临时 `teamContext` 覆盖。
3. **坏 JSON 行分级容错**：SQL 投影利用 `json_valid(payload)` 与分级校验隔离单条非核心损坏行（记结构化告警不炸毁总览查询），遇损坏核心 Mandate/Queue 行时显式暴露恢复异常而非静默隐藏。

#### 验收条件

| 验收编号 | 对应需求 | 前提与操作 | 可观察结果及不变项 | 验收方式 | 场景 / 边界 |
| --- | --- | --- | --- | --- | --- |
| AC-07 多交付总览 | FR-07 | 含多交付、多 Mandate、多队列、Bot `job`、`botOverviewDisposition` 的数据目录，同时验证 `workbench`/`dsh` 双入口与坏 JSON 注入<br>1. 核查 `BotOverview` 构造依赖与 SQL 投影实现；<br>2. 触发 `uiPreference`/无关 `spec` 写入，再触发 Bot `job`、`botOverviewDisposition`、`unifiedQueueItem` 写入并核对缓存失效与快照一致性；<br>3. 分别注入 1 条损坏非核心 JSON 行与 1 条损坏核心 Mandate 行读取总览 | 1. `BotOverview` 0 写服务依赖，底层走 SQLite 索引只读查询；<br>2. 无关写入 0 次失效，Bot `job`/`botOverviewDisposition`/队列写入精准失效且数据一致，`workbench`/`dsh` 隔离与 `teamContext` 覆盖零退化；<br>3. 非核心坏行隔离记告警不炸毁查询，核心 Mandate 坏行显式暴露恢复异常 | 实测 | 真 SQL 投影 + 全量总览失效 + 坏 JSON 容错 |

### FR-08 TS AST 级防反弹门禁升级（R1–R15）

1. **升级 AST 引擎**：复用既有开发依赖 `typescript`（`ts.createSourceFile`，零新外部依赖、零 Cargo/rustc）重写 `workbench-node/scripts/check-arch.mjs`，精确解析静态 `import`/`export`、动态 `import()`、re-export 链与调用表达式。
2. **补洞与既有规则校准**：① R7/R12 覆盖根目录全部剩余文件并追踪模块内 `const *_KIND = '...'` 标识符绑定；② R2 显式延续 `cli.ts` 在 `serve`/`team-serve`/`adopt`/`storage-*` 分支动态懒加载 `entrypoints/*`（含 `entrypoints/team-server.ts`）与 `store.ts` 的受控豁免；③ 禁止 `contexts/capability-tools` 导入 `store.ts` 或反向导入 `bot-cognition`。
3. **新增三条防反弹硬门禁（遵循 Q6）**：
   - **R13 `NO_INFRA_BARREL_LEAK`**：禁止 `contexts/<bc>/index.ts` 导出 `./infrastructure/**`、`agent-runtime/{dsh,pi}/**` 具体实现或 `*_KIND` 存储常量，禁止 `export *` 穿透与经 `application/` 间接转导出基建仓储实现；明确白名单放行 `export { create<Context>Context } from './bootstrap.js'`；
   - **R14 `FILE_SIZE_BUDGET`**：所有新源文件硬上限 **≤800 LOC**；Phase A 建立存量 >800 LOC 文件的冻结棘轮表（只降不升）；Phase C 验收时 Top 6 巨文件、14 项根目录迁出文件与 `composition.ts`（≤250 LOC）全部移出棘轮并达标，其余 20 个存量 >800 LOC 文件（含 `conversational-setup-service.ts` 2,235、`pi-runtime.ts` 2,048、`pi-manager.ts` 1,840、`workbench.ts` 1,762、`spec-clauses-service.ts` 1,721、`dsh-acp.ts` 1,691、`store.ts` 1,649、`gui-control-policy.ts` 1,624、`spec-portfolio-analysis.ts` 805 等）保持在冻结棘轮表只降不升；
   - **R15 `NO_DEAD_REPOSITORY_OR_UOW_BYPASS`**：直接扫描 `contexts/*/infrastructure/**` 与 `kernel/storage/**` 中导出的 `*Repository` / `TypedCollection` 符号（不依赖 Barrel 导出以免与 R13 互抵），全仓除 `bootstrap`/`composition`/自身定义外 **0 业务调用即判违例**；同时禁止业务代码调用 `unitOfWork.publishNow()`（并校验纯内存 `bus.emit` 仅限白名单非 DB 信号）。

#### 验收条件

| 验收编号 | 对应需求 | 前提与操作 | 可观察结果及不变项 | 验收方式 | 场景 / 边界 |
| --- | --- | --- | --- | --- | --- |
| AC-08 依赖规则回归 | FR-08 | 纯 Node.js 环境（无 Cargo/rustc）下的完整 `workbench-node/` 代码库<br>1. 正常基线运行 `node workbench-node/scripts/check-arch.mjs`；<br>2. 依次构造 9 类反例（新建 850 LOC 文件、存量棘轮文件增 1 行、Barrel 导出 `infrastructure/*` 或 `agent-runtime/pi/*`、0 调用仓储、写路径调 `publishNow()`、常量间接跨写 `kind`、动态 `import()` 越权、`capability-tools` 导入 `store.ts`/`bot-cognition`、根目录文件跨写）并核验 `index.ts` 导出 `./bootstrap.js` | 1. 基线 0 违例通过且零 Cargo/rustc 依赖；<br>2. 全部 9 类反例被 TS AST 级门禁按精确规则 ID（R1–R15）非零拦截；`index.ts` 导出 `./bootstrap.js` 合法通过无误报 | 实测 | TS AST 级 R1–R15 防反弹门禁 |

### FR-09 五大历史护栏与四端交付链路零退化

全部重构必须 100% 保持既有护栏零退化：① OS 互斥锁（`workbench_lock.node`）、私有文件/inode 校验、SQLite Schema v3/v4/v5 零新增 DDL 与 `delete ↔ wal` 双向升降级、在线备份与空目录校验还原；② `adopt` 严格白名单与单事务 `recoveryRequired` 处置；③ 五档身份边界（`owner`/`local`/`dsh 可办理`/`dsh 只读`/`delegatedBy`）、团队 Q8 签收权与 `stalled` 熔断降级（保草稿、放行紧急止损）；④ Electron 零 Cargo 独立构建、主进程与私有 Node 24 分进程模型、`ServiceLifetime` LIFO 清理与超时落账、`plugins/dsh-workbench` 零运行时 `zod` 依赖与进程外 HTTP/HMAC 契约；⑤ Bot 五层沙箱、Seatbelt 双重隔离与副作用回滚、`.yss/` 禁写、崩溃全暂停、原型 4 层隔离预览与 `yss workbench team` Rust 独立客户端及合并后 `team-serve` 契约零退化。

#### 验收条件

| 验收编号 | 对应需求 | 前提与操作 | 可观察结果及不变项 | 验收方式 | 场景 / 边界 |
| --- | --- | --- | --- | --- | --- |
| AC-09 既有行为与构建 | FR-09 | 覆盖五大历史护栏、Electron 构建、DSH 插件构建、Rust CLI 与 `team-serve` 的全栈环境<br>1. 回归五大历史护栏与 CUA/委派/多模态既有能力；<br>2. 对 Rust `yss workbench team` 与合并后的 `workbench-node` `team-serve` 执行联调冒烟；<br>3. 执行 `workbench-node` typecheck/build、`ui` typecheck/lint/build、`plugins/dsh-workbench` build 与 `cargo check --locked --all-targets` | 1. 五大历史护栏与既有业务 100% 零退化，SQLite `user_version` 仍为 5（零新 DDL）；<br>2. Rust `team` 客户端与合并后 `team-serve` 冒烟通过；<br>3. 四端构建全通过，`plugins/dsh-workbench` 零运行时 `zod` 依赖，未新增 `pnpm-workspace.yaml` | 实测 | 五大护栏 + `team` 回归 + 全栈构建零退化 |

## 业务范围与约束

### 采用版本与来源

| 材料 | 位置与采用范围 | 版本或读取时点 |
| --- | --- | --- |
| 上一期 DDD 架构演进主规格与附文 | [`2026-12-08-workbench-ddd-architecture-evolution-spec.md`](../2026-12-08-workbench-ddd-architecture-evolution/2026-12-08-workbench-ddd-architecture-evolution-spec.md)（Q1–Q7、FR-01～FR-11、五大历史护栏与 Phase 3 Schema v5 落地记录）与 [`design.md`](../2026-12-08-workbench-ddd-architecture-evolution/2026-12-08-workbench-ddd-architecture-evolution-design.md) | `main@96a4c4d + 2026-12-10 未提交工作树快照` |
| 2026-12-10 新接入业务规格基线 | `2026-12-10-bot-cua-gui-control-spec.md`、`2026-12-10-bot-multi-agent-delegation-spec.md`、`2026-12-10-bot-multimodal-images-spec.md`、`2026-12-10-openui-workbench-evolution-spec.md` | `main@96a4c4d + 2026-12-10 未提交工作树快照` |
| `workbench-node` 源码实证体检快照 | `workbench-node/src/`（**244 个 `.ts/.cts` 文件 / 97,891 LOC**（`wc -l`）；根目录遗留 22 文件 / ~21.2k LOC 占 21.7%）、`scripts/check-arch.mjs`（实测 244 files / 0 violations）、`ui/src/` 与 `plugins/dsh-workbench/` 引用边界核验 | `main@96a4c4d + 2026-12-10 未提交工作树快照` |
| 外部高质量参考架构调研 | Google Gemini CLI（Tool Registry + 声明式 Policy Engine）、Google ADK（Runner / Session / Memory / Artifact / Plugin 正交分层）、Google AIP（资源导向 + LRO + AST/Schema 自动化 Linter）、Microsoft VS Code（单向分层 + Token 化构造注入 + `IDisposable`）、OpenCode / OpenHands（Headless Client-Server + 强类型 EventStream）、Deep Modules & Functional Core / Imperative Shell | 2026-12-10 公开文档与仓库调研（仅作架构范式借鉴，不引入外部运行时重依赖） |
| 配套架构设计附文 | [`2026-12-10-workbench-deep-modular-architecture-design.md`](2026-12-10-workbench-deep-modular-architecture-design.md)（8 大限界上下文蓝图、14 项根目录遗留与 `team/` 分层归口表、93 类现役 kind 强类型仓储矩阵、39+1 处 setter 解环表、`capability-tools` 蓝图、Top 6 + 5 迁出大文件拆解清单、AST R1–R15 规则与存量棘轮基线） | 2026-12-10 同步修订 |
| 本轮决策澄清与独立审查 | 2026-12-10 `/grilling` 两轮访谈确认 Q1–Q6；独立只读上下文审查检出 4 P0 / 6 P1 / 4 P2 均已闭环修复 | 见文末「本次确认与适用决定」与审查记录 |

### 范围与非目标

#### 本次范围（Phase A–C 纳入主验收，按阶段独立验证）

1. **Phase A · 止血修缺口、清残壳与门禁补洞**：
   - 修复 `hasBlockingPiBotJobs()`（原 `composition.ts:727`）`'botMandate'` → `BOT_MANDATE_KIND`（`'botDeliveryMandate'`）漏检缺陷；对齐 `record-ownership.ts` 93 类现役 kind 精确清单与计数，补齐 5 类未入仓储 kind 的归属；
   - 物理删除 1 行过渡壳目录 `adapters/agent-runtime/`、`kernel/runtime/event-bus.ts` 与滞留 `storage/repositories/`（126 LOC），并在 `workbench-node/package.json` `build` 脚本增加 `dist/` 预清理；
   - 将 `check-arch.mjs` 升级至 TypeScript Compiler API AST 分析引擎，激活根目录特区补洞（对遗留文件实施 R7/R12 约束）与 **R14 文件体积预算棘轮**（新文件 ≤800 LOC，全部存量 >800 LOC 文件锁定只降不升基线）。
2. **Phase B · 强类型仓储与 6 类索引、真 Outbox 闭环与组合根去循环**：
   - 补齐 `store.ts` 对 `$.projectId` 与 `$.status` 两条 Schema v5 `json_extract` 索引的底层查询原语；建设 `createTypedCollection` 泛型强类型仓储底座，落实“只读列表写严读宽 + 坏行隔离；写前加载（RMW）、高敏写与核心账本严格 Fail-Closed”策略，替换全部弱类型 `ModelRow` 壳仓储，覆盖 93 类现役 `workbench_records.kind` 并接通全部 6 条 v5 索引；
   - 修复 Outbox 底座三项缺陷：① 为 `DomainEventBus`/`UnitOfWork` 区分 `deliveryMode: 'live' | 'replay'`，确保 `replayPendingOutbox()` 严守“崩溃全暂停”（`MANDATE_SETTLED` 仅幂等回填 `frozenOid`/终态、绝不调用 `dispatchReadyChildren()`）；② 改造 `DomainEventBus.publishDomainEvent` 显式上报同步与异步失败，使 `UnitOfWork` 准确写入 `dispatch_error` 且不误标 `dispatched_at`；③ 补齐 `store.changeExtension()` 的 staged Outbox 落盘，将 7 类核心跨上下文事件迁入 SQLite 事务内 `UnitOfWork.run()`（保留 Type B 同事务手工配置快照并删除死常量 `BOT_CONFIG_MANUAL_SNAPSHOT`），移除 `UnitOfWork.publishNow()` 方法与 `botDelegation` 手写 `bus.emit` 旁路（豁免 `health`/`piManager`/`server` 纯内存非 DB 信号），开启 **R15** 门禁；
   - 剥离 `composition.ts` 中的 `createTeamProgressResolver`、`listLocalDeliveriesForSpec`、`hasBlockingPiBotJobs` 回对应上下文；为全部 7 个业务/支撑上下文建立显式构造注入 `bootstrap.ts`，彻底消灭 39 处实例 `setXxx()` 与 `let botRoundsRef` 前向闭包，并将 57 属性 `ServerContext` 拆分为按路由域裁剪的窄 Context 接口。
3. **Phase C · 统一 `capability-tools` 平台、拆解大文件、清零根目录业务与真读模型**：
   - 新增第 8 个限界上下文 **`contexts/capability-tools`**（支撑域，无 SQLite `workbench_records.kind` 主权，禁止导入 `store.ts` 与反向导入 `bot-cognition`），收编统一 `ToolRegistry`、声明式 `ToolPolicyEngine`（优先级 + `allow`/`deny`/`ask_user` 三态裁决）、从 `execution-sandbox` 迁出的 Office 文档工具（`word-document`/`spreadsheet-fixture`/`ooxml-zip` 共 1,461 LOC）以及合并 `ChatMediaStore` 与 `GuiMediaStore` 配额域的统一 `ArtifactStore`（零迁移兼容存量 `<dataDir>/chat-media/` 与 `<dataDir>/gui-media/` 目录）；
   - 拆解 Top 6 巨文件（`gui-control-service.ts` 3,518、`local-bot-rounds.ts` 3,312、`bot-delivery.ts` 2,897、`bot-mandate.ts` 2,654、`local-bots-admin.ts` 2,650、`bot-delegation-service.ts` 2,582）以及根目录迁出清单中其余 5 个 >800 LOC 文件（`mr-triage.ts` 1,614、`bot-team-bridge.ts` 1,578、`bot-memory-evolution.ts` 1,328、`bot-overview.ts` 1,183、`bot-handoff.ts` 974）至 **≤800 LOC**；
   - 清零根目录全部 **14 项遗留业务文件**（`ROOT_LEGACY_ALLOWLIST` 从 22 收窄至 8 个稳定入口/协议/声明文件）；分层合并 `team/` 至 `contexts/team-forge/`（纯函数 `team/sanitize.ts` 下沉至 `kernel/security/sanitize.ts`，`team/server.ts` 启动入口拆出 `entrypoints/team-server.ts`，`team/protocol.ts` 与 `device`/`local-source` 分别归入 `team-forge/domain` 与 `application` 并经 `index.ts` 合法导出）；
   - 收窄全部业务/支撑上下文 `index.ts` 为 Deep Context Facades，开启 **R13（`NO_INFRA_BARREL_LEAK`）** 门禁；
   - 将 `BotOverview` 重构为基于 SQLite 索引的真只读 SQL 投影（覆盖 `job` 及全部 Bot 总览记录精准失效，并支持 `json_valid(payload)` 分级畸形行容错），删除 13 参数 `BotOverviewService` 写服务耦合。

#### 明确非目标与后续独立立项项

- **不在本轮实施 `worker_threads` CPU 卸载**：Word/XLSX 解析、大图缩放与大仓检索的多线程下沉留待后续根据真实 `AsyncIoHealthProbe` 事件循环尖峰基线再单独立项，本轮保持单服务进程 + 单写者 SQLite 模型零改动。
- **不破坏 SQLite Schema v3/v4/v5 兼容（零新增 DDL / 零 Schema v6）**：完全复用现有 Schema v5 的 6 个 `json_extract` 索引与 `domain_event_outbox` 表结构，保持 `delete ↔ wal` 双向切换、在线备份与空目录校验还原全兼容。
- **不引入重型外部框架与多包构建**：不引入 Prisma/TypeORM/MikroORM、不引入 InversifyJS/TSyringe 反射 DI 容器、不新增 `pnpm-workspace.yaml`、不拆微服务、不新增持久测试套件或包装脚本（遵循 `yss-cli/AGENTS.md`）。
- **不在本轮实施第三 Agent 运行时、Shadow Git / MCP 出口或 Rust `src/workbench/` 旧回退物理清场**：继续按既定路线留待后续独立立项，继续保留 Rust `yss workbench team` 独立团队客户端。
- **不改变既有产品页面视觉、交互流程与 `plugins/dsh-workbench` HTTP/HMAC 进程外契约**；本轮任务严格止步于 Spec 与设计附文落盘及独立审查定稿，**不修改生产代码**（待用户确认后再另行授权实施）。

### 使用者与场景

| 角色 / 入口 | 起点与前提 | 顺序动作与流转 | 终点 / 失败与恢复分支 | 关联规则 / AC |
| --- | --- | --- | --- | --- |
| 工作台架构与研发维护者 | 在 `workbench-node/` 新增受控工具、修改持久化查询或扩展业务上下文 | 在归属上下文通过 `createTypedCollection` 读写记录、经 `UnitOfWork.run()` 发射领域事件、经 `capability-tools` 注册新工具，运行 `typecheck` 与 AST 级 `check:arch` | 若误写不存在 kind、新增 >800 LOC 文件、使存量棘轮文件行数回涨、经 Barrel 导出基建实现/适配器/`*_KIND`、残留 0 调用空壳仓储、调用 `publishNow()` 或跨上下文越权访问，编译期或 AST 门禁立即非零失败拦截 | FR-01, FR-02, FR-03, FR-05, FR-08 / AC-01, AC-02, AC-03, AC-08 |
| Pi 运行时维护与 Bot 自治操作者 | 本机存在 `running`/`pausing` 或终态 `botDeliveryMandate`；或存在含可解锁下游子仓的 Coordinator DAG + 未派发 `MANDATE_SETTLED` Outbox 记录 | 1. 触发 Pi 运行时重装/切换独占检查；<br>2. 模拟上游子 Mandate 结算提交后崩溃并重启触发 `replayPendingOutbox()` | 1. `running`/`pausing` Mandate 准确阻塞，终态 Mandate 不误阻塞；<br>2. 重启补发以 `deliveryMode: 'replay'` 执行，仅幂等回填 `frozenOid`/终态，**`childDispatcher` 调用次数严格为 0**（严守崩溃全暂停） | FR-01, FR-03, FR-09 / AC-01, AC-03, AC-09 |
| 升级旧版数据目录的本地用户 | 本地 `workbench.sqlite3` 存在带未知旧字段的历史行、1 条畸形非核心记录（如历史情景日志）与 1 条畸形核心记录（如 Mandate） | 1. 拉取常规列表页；<br>2. 对该畸形普通记录发起写前加载（RMW）；<br>3. 写入合法/非法记录及缺失安全约束的高敏写；<br>4. 读取畸形核心 Mandate | 1. 常规列表兼容未知旧字段、隔离单条坏行并记告警不崩整页；<br>2. 写前加载（RMW）遇坏行严格 Fail-Closed 拒绝覆盖；<br>3. 非法写与缺失约束高敏写一律拒盘，合法更新保留兼容字段；<br>4. 畸形核心 Mandate 严格 Fail-Closed 报错 | FR-02, FR-09 / AC-02, AC-09 |
| Bot 对话、Office 文档与 GUI 控制操作者 | 存量目录已有历史 `<dataDir>/chat-media/` 与 `<dataDir>/gui-media/`；Bot 在会话中调用只读检索、Word/XLSX 生成、图片附件与 CUA 受控桌面动作 | 所有工具调用均经 `capability-tools` 的 `ToolRegistry` 与 `ToolPolicyEngine` 评估，媒体经统一 `ArtifactStore` 存取；随后分别删除会话、频道与助手 | 存量媒体目录零迁移直接可读；`PolicyEngine` 确定返回 `allow`/`deny`/`ask_user`；删除会话、频道与助手时经统一 `ArtifactStore` 级联清空所有关联媒体文件与索引，磁盘零孤儿 | FR-05, FR-06, FR-09 / AC-05, AC-06, AC-09 |
| 高频写入下的工作台总览操作者 | 本地积累大量 Spec、Job、Delivery、Bot 会话与卡片处置记录，同时打开 Bots 总览页 | 依次触发无关域写入（`uiPreference`/`spec`）与总览相关写入（Bot `job`、`botOverviewDisposition`、`unifiedQueueItem`、`botDeliveryMandate`），并模拟表内存在 1 条损坏 JSON 行 | 无关域写入 0 次触发总览失效；`job` 与全部 Bot 总览记录变更精准触发失效并返一致快照；损坏非核心 JSON 行隔离跳过并记告警不炸毁 SQL 投影，损坏核心 Mandate/Queue 行显式暴露恢复异常 | FR-02, FR-07 / AC-02, AC-07 |

### 领域上下文与核心概念

#### 8 大限界上下文目标拓扑（Context Map，7 → 8 演进）

```mermaid
flowchart TB
  subgraph Transport["传输与入口层（窄 Route Context + 分层 Bootstrap）"]
    TR["transport/http (窄化路由上下文) + realtime/hub"]
    ENT["entrypoints/composition (薄装配器, 0 实例 setXxx) + team-server"]
  end

  subgraph Core["核心域 (Core Domains · 富纯函数内核 + 强类型仓储)"]
    BC1["1. Spec 治理与工程域\ncontexts/spec-governance"]
    BC2["2. 交付与有界自治域\ncontexts/delivery-autonomy"]
    BC3["3. Bot 认知会话与记忆域\ncontexts/bot-cognition"]
  end

  subgraph Supporting["支撑域 (Supporting Domains · Deep Facade / ACL / 能力平台)"]
    BC4["4. 团队与 Forge 集成域 (分层合并 team/)\ncontexts/team-forge"]
    BC5["5. Agent 运行时防腐域 (ACL · 无库表)\ncontexts/agent-runtime"]
    BC6["6. 沙箱与工作树执行域\ncontexts/execution-sandbox"]
    BC8["8. 统一工具、策略与制品域 (新增 · 无库表)\ncontexts/capability-tools"]
  end

  subgraph Kernel["通用底座 (Shared Kernel · 小内核)"]
    BC7["7. 本地存储与内核底座\nkernel/ (TypedCollection + UoW Outbox + sanitize + Lifetime) + protocol/"]
  end

  ENT --> BC1
  ENT --> BC2
  ENT --> BC3
  ENT --> BC4
  ENT --> BC5
  ENT --> BC6
  ENT --> BC8
  TR --> BC1
  TR --> BC2
  TR --> BC3
  TR --> BC4
  TR --> BC5
  TR --> BC6
  TR --> BC8

  BC2 -->|"OHS 读 SpecDigest / 工程绑定"| BC1
  BC3 -->|"向 ToolRegistry 注册只读工具 / 消费 PolicyEngine & ArtifactStore"| BC8
  BC6 -->|"向 ToolRegistry 注册 CUA 工具包 / 消费 ArtifactStore"| BC8
  BC2 -->|"UnitOfWork Outbox 事件 + 同事务 Port"| BC4
  BC2 -->|"AgentExecutionPort"| BC5
  BC3 -->|"AgentExecutionPort"| BC5
  BC2 -->|"WorktreePort / VerifierPort"| BC6
  BC1 --> BC7
  BC2 --> BC7
  BC3 --> BC7
  BC4 --> BC7
  BC5 --> BC7
  BC6 --> BC7
  BC8 --> BC7
```

#### 核心架构概念与边界不变量

| 概念对象 | 架构含义 | 归属与约束 | 不可变项 | 来源 |
| --- | --- | --- | --- | --- |
| **强类型集合仓储（`TypedCollection`）** | 封装单一 `workbench_records.kind` 的编译期键名、Zod v4 读写 Schema、Schema v5 6 类索引查询与分级容错的泛型仓储单元 | 仅由归属上下文 `infrastructure/` 实例化并封装为业务语义方法；禁止对外暴露 `kind: string` 或无类型 `ModelRow` | 写入强制强校验（高敏叠加双向 Fail-Closed）；只读列表宽容未知字段并隔离坏行；写前加载（RMW）与核心账本读畸形一律 Fail-Closed | Q5, FR-02 |
| **真事务内 Outbox（`UnitOfWork`）** | 将聚合写入与跨上下文领域事件封装在同一次 SQLite `BEGIN IMMEDIATE` 事务内落盘 `domain_event_outbox`，提交后按 `deliveryMode: 'live' \| 'replay'` 派发并基于显式派发结果回写 `dispatched_at` 或 `dispatch_error` | 7 类核心跨上下文写事件必须经 `UnitOfWork.run()` / `commitEffects()` 提交；移除 `publishNow()` 写旁路；Type B 强一致跨聚合写入（含手工配置快照、FR-04.2）保持同事务 Port | 回滚零 Outbox、零事件；`replay` 模式下绝不触发新写入/队列/子 Mandate 派发（守住崩溃全暂停）；任一订阅器失败绝不误标 `dispatched_at` | Q2, FR-03 |
| **统一工具与制品域（`contexts/capability-tools`）** | 第 8 限界上下文（支撑域），承载 `ToolRegistry`、声明式 `ToolPolicyEngine`、办公文档工具（Word/XLSX/OOXML）与统一 `ArtifactStore` | **无 SQLite `workbench_records.kind` 主权**，禁止导入 `store.ts` 且禁止反向导入 `bot-cognition`（防 R12 间接绕过）；业务域工具包单向向其注册 | 保持既有五层沙箱、敏感路径红线、HITL 审批与存量 `chat-media`/`gui-media` 目录零迁移兼容；严禁绕过 `PolicyEngine` 直接执行受控工具 | Q4, FR-05 |
| **深上下文门面（`Deep Context Facade`）** | 每个上下文 `index.ts` 暴露的极小公共表面，仅包含 Command/Query 用例门面、跨上下文 Port 接口、DTO/DomainEvent 类型与 `bootstrap` 工厂 | AST 门禁 R13 严格禁止导出 `./infrastructure/**`、`agent-runtime/{dsh,pi}/**` 具体实现与 `*_KIND` 存储常量，禁止 `export *` 穿透 | 隐藏持久化与外部协议细节，确保调用杠杆与修改局部性 | Q6, FR-06, FR-08 |
| **窄化路由上下文（`Scoped Route Context`）** | 共享 HTTP 基础能力子集 + 按业务路由域裁剪的最小只读接口子集 | 取代 57 属性 + 9 方法上帝对象 `ServerContext`；每个路由模块仅声明归属域门面依赖 | 路由层继续保持 0 裸 `store`（R8）、0 手写 `bus.emit`、0 平台硬编码（R10） | Q1, FR-04 |
| **文件体积预算棘轮（`File Size Ratchet`）** | 由 AST 门禁 R14 强制执行的单文件代码行数红线机制 | 新文件硬上限 **≤800 LOC**；Phase C 拆解目标（Top 6 + 根目录 14 项迁出 + `composition.ts` ≤250 LOC）全部 ≤800 LOC；其余存量 >800 LOC 文件锁入冻结棘轮表只降不升 | 防止演进后在“门禁全绿”掩护下再次长出 2,000–3,500 LOC 上帝类 | Q6, FR-08 |

### 异常、权限与恢复边界

#### 强类型集合仓储读写校验与容错判定矩阵（FR-02 / Q5）

| 数据分类 | 代表记录 / 表 | 写入路径行为 | 只读列表/查询读路径行为 | 写前加载（RMW `findByIdForWrite`）行为 |
| --- | --- | --- | --- | --- |
| **核心容灾与权限账本（严格 Fail-Closed）** | `workbench_meta`、`node_receipts`、`saved_views`、活跃 `botDeliveryMandate`/`botCoordinatorMandate`/`unifiedQueueItem`、`activeProcessLease` | `writeSchema` 强校验 + 高敏写叠加 `protocol/wire.ts` 双向 Fail-Closed；不合法直接拒盘 | 任意核心记录畸形均 Fail-Closed 抛 `UNSUPPORTED_FORMAT` / `RECOVERY_REQUIRED`（不静默跳过） | 同左，严格阻断 |
| **普通业务主记录（写严读宽 + 坏行隔离；RMW Fail-Closed）** | `botConversation`、`botCatalog`、`botAssistantOptions`、`botMemoryJournal`、`botEpisodicLog`、`botDelegationTask`、`personalSpecProgressAnalysis` 等 | `writeSchema` 强校验拒非法写入（遵循 R11 不使用 `.strict()`，合法更新保留兼容历史未知字段） | 宽容未知旧字段（Append-Only）；单条历史坏行输出结构化告警并隔离跳过，其余正常记录完整返回；**禁止基于隔离列表整集合回写** | **严格 Fail-Closed** 抛 `UNSUPPORTED_FORMAT` 阻断写入，绝不降级覆盖销毁原数据 |
| **只读历史兼容记录** | 历史 Grok 记录、`ADOPT_LEGACY_LEASE_KINDS`（3 类旧租约） | 禁止新写入（只读） | 按既有只读兼容投影展示或 `adopt` 白名单拦截 | 不可写，严禁静默删除 |

#### 高风险规则组合与反例矩阵

| 场景组合 | 角色与前提 | 触发动作 | 预期可观察结果与保留不变项 | 关联规则 |
| --- | --- | --- | --- | --- |
| **运行中 / 暂停中 vs 终态 Mandate 对 Pi 变更的裁决** | 数据库分别存在 `running`、`pausing` 与 `completed`/`terminated` 状态的 `botDeliveryMandate` | 依次触发需要独占检查的 Pi 运行时重装/切换操作 | `running` 与 `pausing` 态均命中 `$.status` 索引并准确阻塞；仅剩终态 Mandate 时不误阻塞 | FR-01, FR-02 |
| **旧库坏行隔离 vs 写前加载保护 vs 核心账本 Fail-Closed** | 老库存在 1 条带未知旧字段合法行、1 条畸形 `botEpisodicLog` 与 1 条畸形 `botDeliveryMandate` | 1. 拉取情景日志列表；<br>2. 对畸形 `botEpisodicLog` 发起更新前加载（RMW）；<br>3. 对带未知旧字段的合法行做局部更新并写入；<br>4. 提交缺失安全约束的高敏写；<br>5. 读取畸形 Mandate | 1. 列表页不崩溃，隔离坏行并记告警；<br>2. RMW 写前加载严格 Fail-Closed 拒写、原行保留；<br>3. 合法更新成功且未知兼容字段无静默丢失；<br>4. 高敏写双向 Fail-Closed 拒绝；<br>5. 畸形核心 Mandate Fail-Closed 报错 | FR-02, FR-09 |
| **Outbox 事务回滚、订阅失败与崩溃重启 `replay` 严守全暂停** | 存在含可解锁下游子仓的 Coordinator DAG，以及正常/异常订阅器 | 1. 模拟 409 回滚事务；<br>2. 注入同步与异步 `async` 订阅器异常；<br>3. 上游子 Mandate 结算提交写入 `MANDATE_SETTLED` Outbox 后在派发前模拟崩溃并重启执行 `replayPendingOutbox()` | 1. 回滚路径 `domain_event_outbox` 0 行写入、0 事件发出；<br>2. 同步或异步订阅失败均准确写入 `dispatch_error` 且**不打 `dispatched_at`**，已提交主状态零回滚；<br>3. 重启 `replay` 模式下仅幂等回填 `frozenOid`/终态，**`childDispatcher` 调用次数 === 0**（绝不自动派发新下游子 Mandate） | FR-03, FR-09 |
| **统一 `PolicyEngine`、`ArtifactStore` 存量兼容与三类删除级联** | 存量 `<dataDir>/chat-media/` 与 `<dataDir>/gui-media/` 已有旧文件；当前会话同时调用受控 Word、敏感路径读与 CUA 写动作 | 1. 读取存量目录媒体；<br>2. 分别触发红线阻断（`deny`）与桌面写确认（`ask_user`）；<br>3. 分别测试删除会话、频道与助手 | 1. 存量目录零迁移直接可读；<br>2. `PolicyEngine` 准确返回 `deny`/`ask_user` 并留痕；<br>3. 删除会话、频道、助手均经统一 `ArtifactStore` 清空所有对应聊天与 GUI 媒体，磁盘零孤儿 | FR-05, FR-09 |
| **`BotOverview` 精准失效与坏 JSON 行容错** | 总览缓存已热，表内存在 `job`、`botOverviewDisposition` 及 1 条人为损坏非核心 JSON 行与 1 条损坏 Mandate 行 | 1. 写入 `uiPreference` 与无关 `spec`；<br>2. 更新 Bot `job` 与 `botOverviewDisposition`；<br>3. 分别在仅含非核心坏行与含核心 Mandate 坏行下读取总览 | 1. 无关写入 0 次失效缓存；<br>2. `job` 与 `botOverviewDisposition` 精准触发失效并返回最新数据；<br>3. 非核心坏行被 `json_valid` 隔离并记告警不炸毁查询，核心 Mandate 坏行显式暴露恢复异常 | FR-07, FR-02 |
| **AST 门禁防反弹反例矩阵** | 研发尝试突破边界 | 构造 9 类反例：新建 850 LOC 文件、存量棘轮文件增 1 行、Barrel 导出 `infrastructure/*` 或 `agent-runtime/pi/*`、0 调用仓储、写路径调 `publishNow()`、常量间接跨上下文写 `kind`、动态 `import()` 越权、`capability-tools` 导入 `store.ts` 或 `bot-cognition`、根目录文件跨写；并校验 `index.ts` 导出 `bootstrap.ts` | 9 类反例全部被 AST 门禁按对应规则 ID（R1–R15）非零拦截；`index.ts` 导出 `./bootstrap.js` 合法放行零误报 | FR-08 |

### 非功能约束

- **零行为与零安全回退**：既有 Electron 迁移、W2-DEF-01、Bot Wave 1–3、2026-12-08 DDD 演进及 2026-12-10 CUA GUI 控制 / 多 Agent 委派 / 多模态图片 / OpenUI 规格中已确认的功能行为、权限矩阵与容灾语义 100% 保持通过。
- **存储与构建零膨胀**：严格保持 SQLite Schema v5 零新增 DDL（兼容 v3/v4 自动升级与 `delete ↔ wal` 双向切换）；`check:arch` 仅复用既有 `typescript` 开发依赖，保持 **100% 零 Cargo/rustc 依赖**且全仓执行耗时控制在数秒内；不引入 `pnpm-workspace.yaml`、ORM 或反射 DI 库。
- **遵循仓库验证约定**：遵循 `yss-cli/AGENTS.md`，不向仓库新增持久测试套件或包装脚本；各项纯内核、仓储、Outbox、索引与门禁验收在实施期以临时隔离验证脚本实测并清理，保留真实执行记录。

### 本次确认与适用决定

以下决定均在 2026-12-10 会话 `/grilling` 两轮访谈中由用户逐项明确确认，作为本规格与配套架构设计附文的直接权威依据：

| 编号 | 决策主题 | 已确认结论 | 影响范围 |
| --- | --- | --- | --- |
| **Q1** | 本轮目标范围与分期验收边界 | **核心深化三期闭环（Phase A–C + `BotOverview` 真读模型 + TS AST 门禁）纳入主验收；`worker_threads` CPU 卸载暂缓留待实测水位触发独立立项**。 | 范围与非目标、FR-01～FR-09、AC-01～AC-09 |
| **Q2** | `UnitOfWork` 与 Schema v5 `domain_event_outbox` 一致性路线 | **坐实事务内 Outbox**：将 7 类核心跨上下文事件接入 `unitOfWork.run()` 同事务落盘，彻底消灭业务写路径 `publishNow()` 旁路；崩溃重启由 `replayPendingOutbox()` 以只读 `replay` 模式幂等补发，严守“崩溃全暂停”。 | FR-03, FR-08(R15), AC-03, AC-08 |
| **Q3** | Spec 归属位置与产物形态 | **在 `yss-cli` 新建独立主规格 + 配套架构设计附文（`docs/spec/2026-12-10-workbench-deep-modular-architecture/`），无 UI 原型**，明确衍生自已闭环的 2026-12-08 DDD 演进规格，不扰动原闭环验收记录。 | 保存路径、元数据与独立 FR/AC 编号 |
| **Q4** | 统一工具运行时、Office 文档工具与 `ArtifactStore` 归属 | **新增无库表主权的独立支撑上下文 `contexts/capability-tools`（7 → 8 限界上下文）**，统一收编 `ToolRegistry`、声明式 `ToolPolicyEngine`、从 `execution-sandbox` 迁出的 Word/XLSX/OOXML 工具及合并后的统一 `ArtifactStore`。 | 领域拓扑、FR-05, AC-05 |
| **Q5** | 强类型集合仓储面对旧库历史 JSON 行的校验容错口径 | **写严读宽 + 坏行隔离；写前加载（RMW）、高敏写与核心账本仍 Fail-Closed**：写入一律强校验拒绝非法落盘；只读列表宽容未知旧字段并隔离单条畸形历史行记告警不崩整页；写前加载与核心账本读畸形仍 Fail-Closed。 | FR-02, 异常矩阵, AC-02 |
| **Q6** | TS AST 级防反弹门禁红线阈值与本轮交付边界 | **严格 AST 红线（新文件 ≤800 LOC、存量大文件只降不升棘轮、R13 禁 Barrel 透传基建实现、R15 禁 0 调用死仓储与 `publishNow` 旁路）；本轮止步于落盘 Spec 与设计附文并完成独立审查定稿，待用户确认后再另行授权生产代码改造**。 | FR-06, FR-08, AC-06, AC-08, 本轮动作终点 |

### 2026-12-10 独立只读正文审查与修订记录

- **审查方式**：使用独立只读上下文子代理（仅输入 Q1–Q6 决策摘要、候选 Spec/Design、12-08 上游规格与 `workbench-node/` 源码，无前序对话上下文）执行双向核对与源码实证审查；读取基线为 `main@96a4c4d + 2026-12-10 未提交工作树快照`。
- **检出与闭环结果**：共检出 4 项 P0（`replayPendingOutbox` 复播 `MANDATE_SETTLED` 击穿崩溃全暂停、`DomainEventBus` 吞异常 + `store.changeExtension` 漏写 Outbox、`team/` 整体迁移与 `kernel/runtime/memory-security.ts` & `cli.ts` 冲突、索引统计失实 + `store.ts` 漏接 `$.projectId`/`$.status` + 根目录导入方向纠偏）、6 项 P1（`BOT_CONFIG_MANUAL_SNAPSHOT` 保持 Type B、`findByIdForWrite` RMW Fail-Closed、`BotOverview` 补 `job`/全部 Bot 记录失效与 `json_valid` 容错、`capability-tools` 零库表/防 R12 绕过、R13/R14/R15 口径统一与防互抵、`team/` 4 处外部导入分层拆分）及 4 项 P2（基线版本、统计微差、`bootstrap.ts` 计数与 AC 边界补全），**已全部回写修订至主规格与配套设计附文**。
- **未决项与当前状态**：范围内 Q1–Q6 已全部清空（`questions: []`），`contentStatus: "ready"`，已获用户明确审批并完成 Phase A–C 生产代码实施与本地回归验证。

### 2026-12-10 实施与验证记录（Phase A–C 全量闭环）

- **实施范围**：在 `/Users/zhudaoming/Projects/yss-cli/workbench-node` 完成 Phase A（线上 `botMandate`→`botDeliveryMandate` 修复、93 活跃 `kind` 归属核定、过渡空壳删除、干净 `dist/` 构建、TS AST 门禁切换）、Phase B（6 个 Schema v5 索引全接入、`TypedCollection` 写严读宽/坏行隔离/RMW 与核心台账 Fail-Closed、真实事务内 Outbox + `live`/`replay` 隔离、7 个上下文 `bootstrap.ts` + `composition.ts` 收敛至 188 LOC / 0 Setter / 0 `botRoundsRef` + 6 个分域 HTTP 路由上下文）、Phase C（新增 0 库表 `contexts/capability-tools` 含 `ToolRegistry`/`ToolPolicyEngine`/`ArtifactStore`/Office 工具迁移、`src/team/` 分层并入 `kernel/security/` + `contexts/team-forge/` + `entrypoints/team-server.ts`、14 个根业务文件全迁移至仅剩 8 个永久根文件、11 个超大单文件全拆分至 ≤731 LOC、`BotOverviewQuery` 真 SQL 只读投影与细粒度事件失效、7 个上下文 `index.ts` 收口并通过 `R13`）。
- **已实际执行并通过的验证**：
  - `node workbench-node/scripts/check-arch.mjs`：通过（`306 files verified, 0 violations, gates=R1-R12(AST)+R14(ratchet)+R15+R13`），且 9 类负面反例（R13 直出/传递透传/`*_KIND` 导出、R14 新文件 >800 LOC 与棘轮超限、R15 `publishNow()` 旁路与 0 调用死仓储、R7 `capability-tools` 导入 `store.ts`、R12 `capability-tools` 反向导入 `bot-cognition`）均按精确规则 ID 拦截。
  - AC-01～AC-09 动态验证（使用隔离临时数据目录与临时脚本运行并已事后清理）：
    - AC-01：`MandateRepository.countActiveMandates()` 在 `running`/`pausing` 返回 2、`completed`/`terminated` 返回 0；`OWNER_OF_RECORD_KIND.size === 93`；`dist/` 无历史幽灵目录/文件。
    - AC-02：`EXPLAIN QUERY PLAN` 核验全部 6 个 v5 索引（`$.specId`、`$.projectId`、`$.status`、`$.bot.conversationId`、`$.requestId`、`$.deliveryId`）均命中 `USING INDEX idx_workbench_records_*`；Write-Strict 拒写、未知旧字段透传、非核心坏行隔离告警、`findByIdForWrite` 与核心 `botDeliveryMandate` Fail-Closed 均实测通过。
    - AC-03：事务回滚产生 0 条 Outbox 与 0 次事件；同步与 `async` 订阅异常均落盘 `dispatch_error` 且 `dispatched_at IS NULL`；`replayPendingOutbox()` 复播挂起 `MANDATE_SETTLED` 回填上游 `frozenOid` 且 `childDispatcherCalls === 0`（严守崩溃全暂停）。
    - AC-04：`composition.ts` 188 LOC（≤250）、0 个 `setXxx()`、0 处 `botRoundsRef`。
    - AC-05：`execution-sandbox` 0 个 Office 文件；`evaluateToolPolicy` 验证 `allow`/`deny`/`ask_user`；`ToolRegistry.invoke` 拦截非法路径且不执行回调；`ArtifactStore` 保留 `<dataDir>/chat-media/` 与 GUI 媒体布局并验证 `deleteByOwner` 级联清理。
    - AC-06：`workbench-node/src/` 根仅存 8 个永久文件，`src/team/` 已删除，11 个大文件拆分产物均 ≤731 LOC。
    - AC-07：`BotOverviewQuery` 0 写服务依赖；`uiPreference`/`spec` 写入不触发失效，`botOverviewDisposition` 精准触发失效；损坏非核心 `botWatcher` 行隔离告警不崩总览；损坏核心 `botDeliveryMandate` 行触发 `RECOVERY_REQUIRED` (409) Fail-Closed。
    - AC-09 四端回归构建全通过：`pnpm --dir workbench-node typecheck`、`pnpm --dir workbench-node build`、`pnpm --dir ui typecheck && lint && build`、`plugins/dsh-workbench node build.mjs`、`cargo check --locked --all-targets`，且 `dist/entrypoints/team-server.js` 正常导出 `startTeamServer`。
- **2026-12-10 实施后独立代码审核与修复记录**：
  - **审核方式**：启动 2 路独立只读审查子代理（核心持久层/Outbox/门禁审查 + 拆分模块语义等价与边界审查）全量核查本轮改造，确认并修复 **5 项 P0、7 项 P1、1 项 P2** 真实缺陷：
    - **P0 修复（5 项）**：① `mandate-issuance-service.ts` `suspendRunningForProjectCategoryB` 修复嵌套 `implement.projectId` 过滤（避免 Category B 撤回漏停在途 Mandate）；② `delivery-autonomy/bootstrap.ts` 为 `QUEUE_ITEM_TRANSITIONED` 订阅显式设置 `allowReplay: false`，防止冷重启 Outbox 复播将崩溃暂停 Mandate 翻回 `queued`；③ `store.ts` `extensionRowsRaw()` 修复畸形 JSON 回退 SQL 拼接语法错误；④ `BotOverviewQuery` 修复 `projectVerifiers` 复数 `kind` 与容器解包、`ciResult`/`manualObservation` 依据枚举及 96 KiB 上限、`closedAt` 租约判活、`revisionNo`/`seq` 排序等价性；⑤ `entrypoints/server.ts` 调整 LIFO 停机顺序，确保先停 `writers`/`queue` 并等待 `unitOfWork.drainPendingSettlements()` 后再关闭 `realtime`/总线与 `store`。
    - **P1/P2 修复（8 项）**：⑥ `delegation-executor.ts` 为 `pumpWriteWaiters` 增加按项目重入锁与 `await` 后队首/状态校验，彻底消除取消竞态导致的写锁泄漏与次席挂死；⑦ `routes/bot-delegation.ts` 补齐 `x-yss-delegated-by` 请求头识别与写操作（`/cancel`、`/cancel-all`、`/retry`、`/retry-interrupted`）对 `delegatedBy`/`readOnly` 的 403 拦截；⑧ `conversation-mutation-service.ts` 修复 `setRunSettings` 队列锁校验字段（`targetKind`/`targetId` + `queued`/`readyToSend`/`unconsumed_retained`）；⑨ `bot-cognition-repositories.ts` 将无内嵌 `id` 的 `botExternalRequest` 纳入 `looseKinds`；⑩ 在真实 RMW 写路径（`local-bots.ts`、`bot-context-sync.ts`、`bot-setup-guide.ts`、`assistant-config-service.ts`、`conversation-mutation-service.ts`、`catalog-lifecycle-service.ts`）接入 `findForWrite()` Fail-Closed，并将 `TeamForgeRepository` 与 `UnifiedQueueService` 全量接入 `TypedCollection` / `QueueRepository`；⑪ `tool-policy-engine.ts` 修复相对路径敏感目录校验（`../`、`.yss/`、`.ssh/`），并在 `capability-tools/bootstrap.ts` 注册 4 个内置 Office 工具（`word_inspect`、`word_write`、`spreadsheet_inspect`、`spreadsheet_write`）；⑫ `gui-control-service.ts` 将 `ensureRoundDir` 与 `createGuiRoundBroker` 纳入 `try/catch` 以消除初始化失败时的租约/预览服务泄漏；⑬ 加固 `scripts/check-arch.mjs`（R12 禁 `capability-tools → execution-sandbox`，R15 过滤 import/export 节点与 `transport/http/context.ts` 防止 `import type` 掩盖死仓储并实施全局 `bus.emit` 白名单）。
  - **修复后复验结果**：`pnpm --dir workbench-node typecheck`、`node workbench-node/scripts/check-arch.mjs`（`306 files verified, 0 violations, gates=R1-R12(AST)+R14(ratchet)+R15+R13`）、`pnpm --dir workbench-node build`、`pnpm --dir ui typecheck && lint && build`、`plugins/dsh-workbench node build.mjs`、`cargo check --locked --all-targets` 及 8 组定向运行时回归验证全部通过（临时验证脚本已清理）。
  - **记录留待后续演进的非阻塞 P2**：`getDefaultAgentRuntimeRegistry()` 全局单例仍跨 22 个文件直接调用，维持现役兼容以避免无谓大面积扰动，后续可结合运行时插件化统一收口为构造函数注入。
- **未执行 / 留待后续授权事项**：未执行 `git commit`、`git push`、正式发行打包（Electron DMG / CLI 发布），亦未启动 `worker_threads` CPU 卸载（依 Q1 延后至实测水位触发独立立项）。
