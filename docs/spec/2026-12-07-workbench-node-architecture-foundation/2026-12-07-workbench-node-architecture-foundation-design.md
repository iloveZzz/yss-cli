# YSS 工作台 Node 服务底层架构演进——架构设计附文

2026-12-07 · 架构设计参考（配合主规格 [`2026-12-07-workbench-node-architecture-foundation-spec.md`](2026-12-07-workbench-node-architecture-foundation-spec.md) 使用）

本文沉淀基于 **Orca (`stablyai/orca`)** 与 **Paseo (`getpaseo/paseo`)** 深度架构调研形成的 `workbench-node` 底层技术架构、分层蓝图、核心模块解耦设计与分阶段落地路线图，作为研发落实主规格 FR-01～FR-10 的参考方案。

---

## 一、现状架构诊断（`dsh@e0ebe0c` 基线）

对 `workbench-node/src/` 全部 45 个 TS/CTS 文件（21,104 LOC）做依赖拓扑与职责体检，暴露出五类核心结构债：

1. **扁平无分层与上帝组合文件**：45 个文件全部平铺在 `workbench-node/src/`；`server.ts`（1,093 行，Fan-Out = 31）在一个函数闭包中同时揉合了 HTTP 中间件、权限网关、90+ 路由解析、Zod 校验、变更推送、启动对账与关闭清理；前 6 个超千行巨型文件（`bot-delivery.ts` 2,205 行、`dsh-acp.ts` 2,202 行、`bot-mandate.ts` 1,911 行、`local-bot-rounds.ts` 1,512 行、`scoped-verifier.ts` 1,252 行、`pi-runtime.ts` 1,134 行）占总代码近一半。
2. **协议跨版本脆弱点**：`protocol.ts` 仅 57 行，绝大多数跨进程 Zod Schema 散落各文件并默认使用 `.strict()` / `z.strictObject()`，在 Electron / CLI / DSH 独立升级时极易因新增字段触发 400 拒绝。
3. **循环依赖与裸事件惊群**：`server.ts` 靠 `let botRounds; let delivery; let mandates;` 延迟闭包回调打破循环依赖；5 个核心服务共用一个无主题的 `changes.emit('change')`，任何微小写入都会惊醒全部 SSE/WS 连接与作业流，且 `/api/jobs/:id/events` 仍靠 400ms `setTimeout` 轮询兜底。
4. **弱类型持久化泄露**：`store.ts`（Fan-In = 28）向 28 个上层模块暴露裸 `extensionRows(kind, ...)` 与 `ModelRow = Record<string, unknown>`，业务层各自硬编码 `kind` 字符串与读写一致性逻辑。
5. **双套硬编码 Agent 宿主与平台策略散落**：`dsh-acp.ts` 与 `pi-runtime.ts` 无统一抽象接口；`process.platform === 'darwin' && process.arch === 'arm64'` 策略散落在 `server.ts` 多处路由。

---

## 二、Orca 与 Paseo 架构借鉴与显式裁剪

| 来源 | 核心吸收模式 | 在 `workbench-node` 中的落点 | 明确不照搬（避免过度工程） |
| --- | --- | --- | --- |
| **Paseo** | `protocol` 零依赖叶层 + Append-Only 协议（禁用常规 wire `.strict()` + 能力位门控） | `src/protocol/` + `src/transport/http/capability-policy.ts`（叠加 YSS 高敏写入 Fail-Closed 红线） | 不照搬 React Native / Expo UI、Noise-NK Relay 及客户端 IndexedDB 32MiB Replica |
| **Paseo** | Store Surface Rule（原子操作与并发边界封装在 Store/Repository 背后） | `src/storage/repositories/*` 收口所有 `workbench_records` 与事务逻辑 | 不照搬 JSON 文件存项目/工作区注册表（坚守 YSS SQLite 强事务） |
| **Paseo** | 统一 `AgentClient` 抽象 + 归一化生命周期状态机与事件 | `src/adapters/agent-runtime/` 统一封装 `dsh-acp` 与 `pi-runtime` | 不照搬开放式非沙箱第三方插件运行时 |
| **Paseo** | 主题化订阅（`owned_subscriptions`）与实体级游标增量同步 | `src/transport/realtime/hub.ts`（与既有 NDJSON/WS 双轨共存） | 独立 `terminal-worker`（`node-pty`）显式延期至 D-02 |
| **Orca** | `BackendServiceLifetime` 统一组合根与 LIFO 逆序清理栅栏 | `src/application/runtime/lifetime.ts` + `composition.ts` | 不照搬多套 Rust Sidecar（`orca-sidecar` / `orca-terminal-host`），守住 Electron 独立于 Rust 工具链红线 |
| **Orca** | `DaemonAsyncIoProbe` 异步 I/O 停滞检测 + “未知 ≠ 死亡”不变量 | `src/adapters/health/async-io-probe.ts` + 停滞态告警与阻断新派发 | 不做静默自动重启 |
| **Orca** | Core Backend 与 Desktop Adapter 分离（`backend/` vs `backend-desktop/`） | `src/entrypoints/desktop/` 仅依赖 `client/` + `protocol/` + 轻量启动器 | 不在单包内混入重量级桌面专用模块到服务端启动路径 |

---

## 三、目标 6 层架构蓝图（单包内目录分层）

本轮遵循 Q4，在 `workbench-node/src/` 内建立严格单向依赖的 6 层目录结构，不改变 `electron-builder.yml`、`dist/cli.js` 与 DSH 插件的既有打包路径：

```mermaid
flowchart TB
  subgraph L6["Layer 6 · entrypoints/ (入口与宿主壳层)"]
    E_Desk["entrypoints/desktop/ (Electron Main, Tray, MenuBar, Preload)"]
    E_Cli["entrypoints/cli/ (CLI 子命令与 JSON 信封)"]
    E_Serve["entrypoints/serve.ts (Daemon 启动与父流监听)"]
  end

  subgraph L5["Layer 5 · transport/ (传输与实时推送层)"]
    T_Auth["transport/auth/ (Owner/Local/DSH 会话视图鉴权)"]
    T_Http["transport/http/routes/*.ts (按业务域拆分 Express Router)"]
    T_Rt["transport/realtime/hub.ts (主题化事件中心 + 双轨兼容 + 背压)"]
  end

  subgraph L4["Layer 4 · application/ (组合根、领域编排与状态机)"]
    A_Rt["application/runtime/ (ServiceLifetime, Composition, DomainEventBus, CapabilityPolicy)"]
    A_Spec["application/spec/ (Spec 生命周期、内容确认、编辑提案)"]
    A_Bot["application/bots/ (Bot 会话、目录、轮次编排)"]
    A_Del["application/delivery/ (Delivery + Mandate 纯状态机 / 执行器 / 视图投影)"]
    A_Q["application/queue/ (UnifiedQueue 工程写锁与调度)"]
    A_Misc["application/wiki/ · home/ · forge/"]
  end

  subgraph L3["Layer 3 · adapters/ (外部能力适配层)"]
    P_Ag["adapters/agent-runtime/ (AgentRuntimeAdapter + dsh-acp/ + pi-rpc/)"]
    P_Git["adapters/git/ (Worktree 生命周期、Checkout 校验、Diff)"]
    P_Fg["adapters/forge/ (GitHub gh / GitLab glab CLI 适配)"]
    P_Vf["adapters/verifier/ (ScopedVerifier 沙箱与进程租约)"]
    P_Hl["adapters/health/ (AsyncIoHealthProbe 单飞探针)"]
  end

  subgraph L2["Layer 2 · storage/ (类型化持久化边界)"]
    S_Eng["storage/sqlite-engine.ts (连接、OS锁、delete 模式校验、事务、迁移)"]
    S_Rep["storage/repositories/*.ts (Spec / Job / Delivery / Mandate / Queue / Receipt Repo)"]
  end

  subgraph L1["Layer 1 · protocol/ · client/ · shared/ (零服务端依赖叶层)"]
    K_Pr["protocol/ (Wire Schemas, Capabilities, Error Codes, HMAC)"]
    K_Cl["client/ (Typed WorkbenchClient, Connect, Ready Handshake)"]
    K_Sh["shared/ (SafePath, Crypto, Branded IDs)"]
  end

  E_Desk --> K_Cl
  E_Desk --> K_Pr
  E_Cli --> K_Cl
  E_Cli --> K_Pr
  E_Serve --> L5
  L5 --> L4
  L4 --> L3
  L4 --> L2
  L3 --> L1
  L2 --> L1
  L5 --> L1
```

### 自动化依赖方向门禁（对应 FR-10 / AC-10）

通过轻量静态 AST/import 校验脚本（集成至 `pnpm run typecheck` 或新增 `pnpm run check:arch`），在纯 Node.js 环境下强制执行以下不可违背规则：

1. `protocol/`、`client/`、`shared/` 不得导入 `storage/`、`adapters/`、`application/`、`transport/` 或 `express` / `node:sqlite`。
2. `entrypoints/desktop/` 与 `entrypoints/cli/`（除 `serve` 及离线 `adopt` 入口按需懒加载外）不得静态导入 `transport/`、`application/` 或 `storage/`，防止 Electron 主进程与常规 CLI 子命令拉起整套服务端模块。
3. 除 `storage/repositories/` 外，任何 `application/` 或 `transport/` 模块不得直接调用底层 `extensionRows` / `writeExtension` / `deleteExtension` 裸接口。
4. `transport/http/routes/` 不得直接包含 `process.platform` / `process.arch` 能力判断，必须统一查询 `CapabilityPolicy`。
5. 常规跨进程读/事件 Zod Schema 文件禁止使用 `.strict()` / `z.strictObject()`；高敏写入与本地配置文件的严格校验集中声明在显式白名单模块中，受测试审计保护。

---

## 四、核心子系统重构设计要点

### 4.1 协议分级与能力位协商（对应 FR-01、FR-02）
- **常规跨进程 Schema**：使用非严格 `z.object(...)`（默认 strip 未知字段），纯声明无隐式 `.transform()`；所有新字段 `.optional()`。
- **高敏写入双向 Fail-Closed 保护**：
  - 定义 `SecurityConstraintSchema`（覆盖文件路径范围、授权令牌、Mandate 预算与白名单、幂等 `requestId` 与摘要对象），要求新端发起带新约束的请求前先核对 `/api/node-session` 返回的 `capabilities`；
  - 服务端作为最终权威：一方面对高敏载荷中无法识别的安全约束字段显式拒收（防新端→旧服 Fail-Open），另一方面对新引入的强制安全约束明确拒绝未满足该约束的旧端写入并提示升级客户端（防旧端→新服 Fail-Open）。
- **发现文件字段冻结**：`protocolVersion = 2` 下 `workbench-node.session.json` 保持字段冻结，所有可扩展能力与运行元信息一律经 `/api/node-session` 握手返回；纯单端本地配置继续使用严格校验。
- **单一 `CapabilityPolicy`**：集中计算平台与运行环境能力位（如 `protocol-append-only`、`realtime-topics-v1`、`async-io-health-v1`、`spec-file-edit`、`bot-delivery`、`bot-mandate`），由 `/api/node-session`、权限网关与作业可见性共用。

### 4.2 `ServiceLifetime` 组合根与 `DomainEventBus`（对应 FR-08）
- 参考 Orca `BackendServiceLifetime`：
  - `WorkbenchRuntime` 按顺序组装：`SqliteEngine` → `Repositories` → `DomainEventBus` → `Adapters` → `Application Services` → `Startup Reconcile` → `HTTP/WS Server` → `Publish Session`。
  - 每激活一项资源即调用 `lifetime.add(cleanup)`；启动失败或退出时调用 `lifetime.stop()`，按 **LIFO 逆序**执行全部清理并聚合 `AggregateError`（每步设有界超时，单步失败不阻断其余安全清理）。
  - **超时落账栅栏**：若受管写者子进程在清理时限内仍未证实退出，释锁前须先将对应作业/Mandate/队列项及残留进程租约持久化标为“需核对写入封闭的暂停态”；落账失败则以非零状态退出并记录诊断；全部清理与落账完成后核验 `instanceId` 匹配再摘除自身会话文件并释放 `workbench_lock`。
- 引入强类型 `DomainEventBus`（如 `spec:mutated`、`job:event`、`queue:changed`、`delivery:changed`、`mandate:changed`、`preference:changed`），彻底消除 `server.ts` 中靠 `let` 变量和闭包回调打破的循环引用。

### 4.3 `AsyncIoHealthProbe` 异步 I/O 停滞自检（对应 FR-03、FR-04）
- 参考 Orca `DaemonAsyncIoProbe`：
  - 周期探测（如每 30 秒，或在 `/api/system` 请求时复用缓存）：对 `process.execPath` 发起一次异步 `fs.promises.stat`，设立 5 秒判定阈值。
  - **单飞复用（Single-Flight）**：若前一次异步 `stat` 尚未完成，后续所有定时与外部查询直接复用同一个在途 Promise，不追加新的 libuv 线程池任务。
  - 状态与拦截策略：
    - 写状态迁移日志（`async-io-stalled` / `async-io-recovered`），原超时探测结束后须再完成一次新鲜探针成功方可恢复 `healthy`；
    - 在 `/api/system`、`/api/desktop/overview` 与 `sourceState()`（含 DSH 只读白名单视图可读的状态字段）中透出 `runtimeHealth: 'healthy' | 'stalled' | 'unverifiable'`，绝不因 `stalled` 放大 DSH 只读会话权限；
    - `stalled` 态下：放行既有权限内只读查询、内存态视图建连控制面（`local-view`/`dsh-view` grant/open）与紧急止损入口（作业取消、Mandate 撤权、队列暂停；止损落账受阻时明确提示待重启核对）；对其余新写入、新派发与服务端草稿落盘统一返回 `503 SERVICE_STALLED`，绝不自动退出或重启；
    - `unverifiable` 态下：透出告警但不阻断既有读写，亦不触发目录接管。

### 4.4 `RealtimeHub` 双轨精准推送（对应 FR-05、FR-06）
- **主题映射**：订阅 `DomainEventBus`，按 `topic` 精确维护订阅者集合（`directory`、`job:<id>`、`queue`、`delivery:<id>`）。
- **两类主题同步语义（保持 Schema v3 零变更）**：
  - 持久化事件流主题（`job:<id>`）：依托既有 `job_events` 持久化单调游标实现断线无损补读；
  - 状态修订通知主题（`directory`、`queue`、`delivery:<id>`）：按权威修订号/版本折叠通知，断线、重启或游标失效时下发“快照重同步”信号，由客户端拉取最新权威快照后继续监听。
- **旧端点零破坏提速与全通道背压**：
  - `/api/jobs/:id/events` 改为监听 `job:<id>` 主题唤醒，移除 400ms 定时轮询；修改 `wikiReaderLayout` 等偏好只发 `preference:changed`，绝不惊醒作业流。
  - `/api/changes` 与 `/api/changes/ws` 保持原输出结构，内部合并短窗口内突发变更（coalescing）；**所有 HTTP 流式端点（`/api/changes`、`/api/jobs/:id/events`）与 WS 连接统一纳入高水位背压断开保护**，消除慢 HTTP 消费者无限 `drain` 占槽。
- **新版 WS 主题订阅（能力位 `realtime-topics-v1`）**：在既有鉴权帧之后支持 `{ op: 'subscribe' | 'unsubscribe', topic, after? }`；每次订阅按当前会话身份（Owner / Local / DSH 只读）与目标资源可见性独立鉴权并校验单连接/全局主题配额，未授权或超限返回结构化拒绝帧且不断开合法订阅；超背压高水位仅关闭该慢连接并清理登记。

### 4.5 统一 `AgentRuntimeAdapter`（对应 FR-07）
- 定义统一抽象接口：
  ```ts
  export interface AgentRuntimeAdapter {
    readonly hostId: 'pi' | 'dsh'
    probe(input: ProbeRequest, signal?: AbortSignal): Promise<RuntimeProbeResult>
    listModels(input: ModelListRequest, signal?: AbortSignal): Promise<ModelListResult>
    startTurn(input: TurnRequest, sink: NormalizedEventSink): Promise<ActiveTurnHandle>
  }
  ```
- 将 `dsh-acp.ts`（2,202 行）拆分为 `adapters/agent-runtime/dsh/{probe,edit-server,acp-session,config-overlay}.ts`；将 `pi-runtime.ts`（1,134 行）拆分为 `adapters/agent-runtime/pi/{probe,rpc-session,tools}.ts`。
- 统一由 `AgentRuntimeRegistry` 管理宿主实例与进程租约结算，上层 `BotRoundsService` / `BotDeliveryService` / `BotMandateService` 不再按宿主硬编码分支。

### 4.6 桌面冷启动就绪握手（对应 FR-09）
- `cli.js serve` 监听就绪并写入会话文件后，沿用现有 stdout 输出单行 `workbench.serve` JSON；
- `entrypoints/desktop/launcher.ts` 改为事件驱动监听 `child.stdout` 收到 `workbench.serve` 就绪行后**立即**执行一次 `connect()` HMAC 挑战核验，不再空等 75ms 固定轮询；仅当检测到 `LOCKED`（表示另一个入口正在并发启动）时才进入有界短退避等待对方发布会话。

---

## 五、分阶段低风险落地计划

与 [接口盘点](../../workbench-node-api-audit.md) 中尚未收尾的其余 Rust 工作台接口迁移（其中 Bot 交付等已在 `e0ebe0c` 陆续迁入）并行推进，每阶段均可独立验证合入，不冻结业务交付：

| 阶段 | 核心内容 | 对应验收 |
| --- | --- | --- |
| **Phase 1：骨架、生命周期与安全边界** | 建立 6 层目录与静态导入门禁；引入 `ServiceLifetime`、`DomainEventBus`、`CapabilityPolicy`；拆解 `server.ts` 路由；落地协议分级兼容（常规宽进 + 高敏 Fail-Closed）与 `AsyncIoHealthProbe` | AC-01, AC-02, AC-03, AC-04, AC-08, AC-10 |
| **Phase 2：存储收口与核心域/宿主拆解** | 建立 `storage/repositories/*` 收口裸扩展表；落地 `AgentRuntimeAdapter` 拆分 `dsh-acp` 与 `pi-runtime`；将 `bot-delivery`、`bot-mandate`、`local-bot-rounds` 拆分为“纯状态机 / 执行器 / 视图投影” | AC-07, AC-10, AC-11 |
| **Phase 3：双轨实时推送与冷启动提速** | 落地 `RealtimeHub` 主题精准唤醒、慢连接背压隔离与 WS 能力位订阅；改造桌面端 stdout 事件驱动就绪握手；完成全量四端零回退与无 Rust 工具链打包复核 | AC-05, AC-06, AC-09, AC-11 |

---

## 六、研发验证重点

- **协议演进回归集**：覆盖“新端→旧服”“旧端→新服”双向附加未知字段，重点覆盖高敏写入含未知安全约束的 Fail-Closed 反例。
- **异步 I/O 停滞注入测试**：参考 Orca 故障注入思路，通过受控阻塞验证单飞探针、`stalled` 告警、阻断新派发、禁止自动重启与恢复后不自动补发。
- **事件流与背压测试**：验证无关偏好写入零惊醒作业流、多订阅端并行下单个慢消费者触发高水位断开不影响健康消费者与事件落盘。
- **启停竞态与所有权测试**：覆盖启动半失败回滚、并发双端拉起同一目录收敛、以及旧实例退出不误删新实例会话文件。
- **四端与无 Rust 构建复核**：在无 Cargo/rustc 环境下完成 `workbench-node` 构建、边界检查与 Electron 独立装配，复核 SQLite `delete` 模式与既有备份恢复链路零回归。
