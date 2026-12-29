# 旧 Rust 工作台侧车退役、SQLite WAL 切换与日常库安全迁移规划（W2-DEF-01）

<!-- yss-spec
{
  "schemaVersion": 1,
  "scope": "按极简退役路线完成 YSS 本地工作台从旧 Rust 侧车到随包 Node.js 工作台服务的最终收口：将容灾备份归档/独立空目录映射还原/存储维护写入（reclaim 与 archive）与 progress-pilot 本地只读生命周期（含派生校验口径与跳转目标可读）迁入 Node.js 以解除反向子进程依赖，将旧 /api/agent/* 与旧单机生命周期写入转为历史只读归档（保留现役只读接口）并提供 Node 统一 recoveryRequired 终态处置（联动释放工程占用与 Bot dispatchUncertain 收口）；支持显式确认参数的 adopt 白名单门禁原样带入 recoveryRequired 历史作业并具备重跑幂等；在旧 Rust 本地写入口停写后将 SQLite 升级至 user_version 4 / WAL 模式（含两步分裂态恢复与冷备）并提供显式离线降级回 delete 命令；保留独立工程 CLI 与团队远程 CLI 客户端。",
  "contentStatus": "ready",
  "resources": [],
  "questions": []
}
-->

## 背景与目标

2026-12-07 建档 · 2026-12-08 澄清定稿（基于 `R1～R4` 澄清裁决编制，对应 Wave 2 延期项 `W2-DEF-01` 与底层架构演进延期项 `D-01`；纯运行时、迁移与数据安全治理规格，不新增独立界面原型；已通过独立只读上下文初审与定点复查放行 `ready`，待用户正式确认）

### 2. 问题、现状事实与目标

#### 2.1 已核实的现状瓶颈

截至 `dsh@4ee40fa`（含工作树 `progress-pilot`），`workbench-node` 已承接 165 条 HTTP 路由与 19 个 CLI 转发命令，但仍存在三处收口断点：
1. **残留 Rust 本地库读写面与反向子进程依赖**：
   - 容灾备份归档创建、独立目录还原预览/执行、存储维护写入（`reclaim` 与 `archive`）尚未在 Node.js 闭环；
   - `progress-pilot-local.ts` 读取本地 Spec 生命周期及其派生校验口径时仍通过子进程回调 Rust CLI（`yss workbench lifecycle --spec <id> --json`）；
   - 约 24 条历史 `/api/agent/*` 写入接口与旧单机生命周期写入（`lifecycle-sync`、`quality-loop`、`research-sources`、`impact`）仍停留在 Rust。
2. **老用户日常库接管摩擦**：现行 `adopt` 门禁将所有已停滞的历史 `recoveryRequired` 作业视作未收敛拦截，迫使用户折返旧入口逐条收口后才可接管。
3. **双引擎兼容锁死 SQLite `delete` 模式**：现役 `workbench-node` 与 Rust `sqlite.rs` 均硬性校验 `user_version = 3` 与 `journal_mode = delete`，制约多端高频并发读写吞吐。

#### 2.2 业务目标

在不丢失历史数据、不破坏既有备份归档兼容、不静默清除未核实工程占用、不破坏独立工程 CLI 与团队远程 CLI 的前提下，达成四项可观察结果：
1. **极简完成本地工作台向 Node.js 的单引擎收敛**：容灾维护与本地生命周期只读聚合（含跳转详情页只读闭环）并入 Node.js，彻底解除 `Node → Rust` 反向子进程依赖；旧 `/api/agent/*` 与旧单机生命周期写入冻结为历史只读归档并提供 Node 统一 `recoveryRequired` 终态处置；
2. **老库低摩擦安全接管**：支持在显式确认参数下经严格白名单门禁将纯 `recoveryRequired` 历史作业原样带入并在新 Node 入口核实收口，同时继续硬拦截一切真实在途或未核对写任务；
3. **安全切换 SQLite `WAL`（`user_version = 4`）并保留可逆退路**：阻断旧版 Rust 与旧版 v3 Node 误开 v4 WAL 库，具备两步切换分裂态恢复能力，提供升级前自包含冷备与显式离线降级回 `delete`（不丢升级期间新数据）；
4. **移除当前主干中冗余的旧 Rust 本地工作台服务端源码**：仅保留随包 Node 引导器、独立工程 CLI 与团队远程 CLI 客户端。

## 需求与验收

### FR-01 容灾备份归档、独立空目录映射还原与存储维护迁入 Node.js

1. **权限与停滞门禁**：严格按 4.1 节权限矩阵执行（仅 `owner` 与本机浏览器 `local` 允许；DSH 会话返回 403；`stalled` 态返回 503 且零写入）。
2. **沿用现役容灾归档契约与前后兼容（对齐 Electron 迁移 FR-08 / 底层架构 AC-11）**：
   - 创建备份须在持目录独占锁条件下导出**自包含一致 SQLite 快照**（即使源库处于 `WAL` 模式，快照文件亦须脱离原 `-wal`/`-shm` 独立通过 `integrity_check`），并与 `state.json`、必要历史元数据及清单文件（含平台、版本、各工程路径/提交信息与文件 SHA-256 清单）共同封装为私有归档，拒绝覆盖已有目标文件，支持 `requestId` 幂等回执；
   - 创建备份前若检测到未核对的 `piCommandRecovery`、`grokCleanupLease`、`idleAcpLease` 或在途写入阻塞项，必须拒绝创建并给出明确原因；
   - 还原预览与还原执行须**同时兼容读取既有旧 Rust v3 备份归档与新版 Node v3/v4 备份归档**。
3. **独立新目录/空目录映射还原（严禁原地覆盖运行中数据目录）**：
   - 执行还原前必须先完成还原预览，核验归档完整性、清单摘要与各登记工程路径映射并产出预览确认摘要（`checkedDigest`）；
   - 还原目标**必须为不存在的新目录或空目录**（且不得位于任何 Git 工作树或当前运行数据目录内），严禁原地覆盖当前运行目录，完整保全当前目录的新写入；
   - 还原发布至目标目录时，归档内非终态作业按既有容灾规则安全标为 `interrupted`（不静默恢复旧进程），发布完成前目标不可见，失败时自动清理半成品。
4. **存储维护写入（`reclaim` 与 `archive`）**：
   - 完整承接 `reclaim`（孤儿事件/大对象回收与可选压缩）与 `archive`（按 UTC 截止日期先导出归档文件并校验摘要，成功后再原子删除已归档历史记录）；
   - 写入必须核对 `previewDigest` 乐观锁（自预览后数据库发生变更则返回 409 拒绝并要求重新预览），校验 `requestId` 幂等，且存在在途运行作业或未核对恢复租约时返回冲突/占用拒绝（409/423），失败时原库零损坏。

#### 验收条件

| 验收编号 | 对应需求 | 前提与操作 | 可观察结果及不变项 | 验收方式 |
| --- | --- | --- | --- | --- |
| AC-01 独立目录备份恢复 | FR-01 | 隔离 Node 工作台目录 `D1`（含 1 项目、2 份 Spec）及 1 份既有旧 Rust v3 备份归档 `B_old`；另准备空目标目录 `D2` 与含 `running` 作业场景。<br>① `owner` 与本机浏览器 `local` 分别创建备份归档并预览 `B_old`；<br>② 将 `D1` 写入 1 条新记录后，凭先前预览将备份还原至空目录 `D2`；<br>③ 尝试原地还原至运行中 `D1`；<br>④ 预览存储维护后先写入 1 条新记录再用旧 `previewDigest` 执行 `reclaim` / `archive`，并在存在 `running` 作业时再次触发存储维护；<br>⑤ 分别用 DSH 可办理/只读会话及 `stalled` 态触发备份/还原/维护。 | ① `owner`/`local` 均成功，备份归档含清单与独立通过 `integrity_check` 的私有快照，`B_old` 可正常预览还原；<br>② `D2` 精确还原备份点 `revision` 且 `D1` 新写入零丢失；<br>③ 原地覆盖 `D1` 被拒绝且 `D1` 无损；<br>④ 过期 `previewDigest` 返回 409 拒绝，重新预览后 `archive` 先落盘归档文件再删历史，存在 `running` 作业时触发维护返回 409/423 占用拒绝且零写入；<br>⑤ DSH（可办理与只读）均返回 403，`stalled` 态返回 503 零写入。 | 实测 |

### FR-02 本地生命周期只读聚合与跳转详情并入 Node.js（解除反向子进程依赖）

1. **单进程内聚合**：`progress-pilot` 读取本地 Spec 的项目可见性、当前目标、阶段/进展历史及本地工单关联摘要时，直接在 Node.js 存储与本地只读工作区层完成计算，**禁止**启动任何 `yss workbench lifecycle` Rust 子进程。
2. **派生校验口径不变项（对齐 `progress-pilot` FR-01/02/07）**：
   - 必须完整保留 `sourceHealth`、`adoptedSourceCurrent`（当前源文件与已采用正文摘要是否一致）与 `conflicts` 派生判定，准确区分 `unopened`、`conflict` 与正常已开启状态；
   - 参与工程目录不可用/未登记可见时，关联凭证必须降级为 `restricted`（隐藏本地路径，仅输出脱敏标签）；
   - 当前源文件较已采用正文发生漂移时，不得误报已通过覆盖率（保持覆盖待核对）；
   - DSH 只读会话下本地生命周期依然隔离返回 `unknown` 且不泄露本地路径/正文。
3. **跳转目标闭环可读**：`progress-pilot` 生成的「查看原生命周期 / 查看原进展报告」跳转目标（含对应只读详情接口）须在完全无 Rust 工作台进程的情况下由 Node.js 独立闭环提供，不得成为死链。

#### 验收条件

| 验收编号 | 对应需求 | 前提与操作 | 可观察结果及不变项 | 验收方式 |
| --- | --- | --- | --- | --- |
| AC-02 生命周期只读汇总 | FR-02 | 隔离目录已登记含本地进展历史、参与工程（其中 1 个目录不可见）与可编辑源文件的 Spec；运行环境中**彻底禁用**外部 Rust `yss` 二进制。<br>① 本地 `owner` 与 DSH 可办理读取 `progress-pilot` 本地事实、分析结果，并点击返回的「查看原进展报告」跳转目标；<br>② 修改 Spec 源文件使其与已采用正文摘要漂移后复读；<br>③ 用 DSH 只读会话复读。 | ① 无外部 Rust 子进程即完整返回目标、阶段与证据，不可见参与工程凭证降级为 `restricted` 且不泄路径，跳转目标页面/详情接口闭环可读无 404/501；<br>② 源文件漂移后不再误报通过覆盖率；<br>③ DSH 只读隔离返回 `unknown` 不泄本地路径。 | 实测 |

### FR-03 历史旧接口只读归档与统一 `recoveryRequired` 终态处置

1. **退役写入端点与保留只读清单**：
   - 旧 `/api/agent/*` 写入入口（`start`/`test-model`/`local-tasks`/`queue` 增删改与恢复/`respond`/`rebind`/`verify-acceptance`/`accept` 等）及旧单机生命周期写入入口（`lifecycle-sync`、`lifecycle-issue` 写、`quality-loop` 写、`research-sources` 写等）一律返回结构化 **HTTP `410 Gone`** 业务拒绝，提示已退役并指引改用新 Bot 或团队协作入口；
   - 明确**继续保留**现役 UI/Bot 依赖的只读查询接口（如 `GET /api/agent/runtime`、`GET /api/agent/models`、`GET /api/agent/:run/queue`）以及历史已落库旧 `agent` 作业、事件摘要、成果回执与历史生命周期记录的只读查看，保证历史审计不断链。
2. **统一 `recoveryRequired` 终态处置**：
   - Node.js 为 `owner` 与本机浏览器 `local` 提供统一的历史 `recoveryRequired` 作业处置入口，同时覆盖历史 `kind = "agent"` 与现役 `kind = "bot"` 两类停滞作业（权限与 `stalled` 行为见 4.1 节）；
   - **收口前锁闭不变项**：处于 `recoveryRequired` 的作业（含带入的历史 `agent` 与 `bot`）在收口前持续占用对应工程锁，阻断冲突的工程路径修改、Spec 停用及互斥新交付派发（409）；
   - **单事务原子联动收口**：操作者显式核实目标工程无残留进程并选择终态（`interrupted` 或 `failed`）后，在单事务内原子更新作业状态、写入处置原因与时间戳、推进数据库 `revision`、释放工程占用锁，并同步收口关联 `bot` `dispatchUncertain` 交付尝试态与待核对提醒标记（使其允许后续正常新建交付）；
   - **严禁误处置与静默批量清空**：对非 `recoveryRequired` 状态（如 `running`、`completed`、`failed`）调用该入口一律返回 409 拒绝且零写入；不允许无清单隐式批量清空；同一请求重放按幂等回执返回已收敛终态。

#### 验收条件

| 验收编号 | 对应需求 | 前提与操作 | 可观察结果及不变项 | 验收方式 |
| --- | --- | --- | --- | --- |
| AC-03 旧接口历史归档 | FR-03 | 库中含 1 条历史 `agent` `recoveryRequired`（占项目 A）、1 条 `bot` `dispatchUncertain` `recoveryRequired`（占项目 B）、1 条 `completed` 与 1 条 `running` 作业。<br>① 调用旧 `/api/agent/start` 与旧 `lifecycle-sync` 写入；<br>② 读取历史 `agent` 详情与 `GET /api/agent/models`；<br>③ 收口前尝试修改项目 A 路径及向项目 B 派发新 Bot 交付；<br>④ 用 DSH 可办理/只读与 `stalled` 态尝试处置；<br>⑤ 对 `completed` 与 `running` 作业调用处置入口；<br>⑥ 用 `owner`/`local` 逐条收口项目 A/B 作业为 `interrupted` 并重放请求，随后向项目 B 发起新交付。 | ① 退役写入明确返回 `410 Gone`；<br>② 历史详情与保留只读接口正常 200；<br>③ 收口前修改项目 A 与向项目 B 派发均被 409 拦截；<br>④ DSH 返回 403、`stalled` 返回 503；<br>⑤ 非 `recoveryRequired` 作业返回 409 零写入；<br>⑥ 收口后原子释放 A/B 占用并同步收敛 B 的 `dispatchUncertain` 提醒态，重放返回同一幂等回执，随后 B 可正常新派发。 | 实测 |

### FR-04 `adopt` 严格白名单门禁增强（显式带入 `recoveryRequired` 与幂等恢复）

1. **默认行为不变**：不携带显式带入参数运行 `adopt` 时，保持现行严格白名单门禁——仅允许既有已收敛终态集合（`completed`、`failed`、`canceled`、`interrupted`、`stopped`），发现任意 `recoveryRequired` 或其他未收敛记录一律以 `RECOVERY_REQUIRED`（409）拒接管并原样保留源目录。
2. **显式带入模式（严格白名单，绝不使用黑名单）**：
   - 仅当调用方显式指定带入参数（如 `--carry-recovery-required`）时，允许旧库中状态**严格为 `recoveryRequired`** 的 `job` 记录通过门禁原样带入；
   - **零漏拦红线**：除上述已收敛终态与（带参时）`recoveryRequired` 外的**一切其他非终态 `job`**（包括但不限于 `running`、`queued`、`dispatching`、`preparing`、`waitingInput`、`canceling` 及任何未知状态）、未暂停或含 `dispatching = true` 的 `agentQueue`、未收敛 `specFileEdit`、未决 `specDshProposal`、以及未清理的 `piCommandRecovery` / `grokCleanupLease` / `idleAcpLease`，**即便携带该参数也必须 409 严格拒绝接管**；
   - **不变项**：带入后 `recoveryRequired` 作业必须保持 `recoveryRequired` 状态与原工程占用锁，绝不静默改写；迁移回执（`workbench-migration.json`）须显式记录被带入的作业 ID 排序清单与计数。
3. **备份前置、幂等重跑与 `preparing` 中断续跑**：
   - 仍须先生成独立备份目录的离线备份并校验 SHA-256，备份失败或备份后源库变更即中止且不修改 `state.json`；
   - **幂等重跑与中断恢复**：若 `adopt` 在 `preparing` 阶段中断或已完成 `active` 接管，使用**同一数据目录与同一已核验备份目录**再次执行 `adopt`（无论是否重传 `--carry-recovery-required`），须在校验迁移回执（含带入 ID 清单）与备份一致后幂等续跑完成或返回原接管结果；若已接管后更换备份目录或备份被篡改，一律返回 409 `RECOVERY_REQUIRED` 拒绝。

#### 验收条件

| 验收编号 | 对应需求 | 前提与操作 | 可观察结果及不变项 | 验收方式 |
| --- | --- | --- | --- | --- |
| AC-04 旧库接管范围 | FR-04 | 准备 3 份旧库副本：`S_rec`（旧 `state.json` + v3 `delete`，含 3 条 `recoveryRequired`，其余队列/编辑/租约为 0）、`S_wait`（含 1 条 `waitingInput` 作业）、`S_lease`（含 1 条未清理 `idleAcpLease`）。<br>① 对 `S_rec` 不带参数跑 `adopt`；<br>② 带 `--carry-recovery-required` 对 `S_rec` 跑 `adopt`，再以同一备份目录重跑一次，再换新备份目录重跑一次；<br>③ 分别带同一参数对 `S_wait` 与 `S_lease` 跑 `adopt`。 | ① 无参数返 `RECOVERY_REQUIRED`（409）且源库未改；<br>② 首次带参接管成功、回执列出全部 3 条 ID、3 条作业保持 `recoveryRequired` 与原项目占用；同备份目录重跑幂等成功；换备份目录返 409；<br>③ `S_wait` 与 `S_lease` 虽带参数仍被 409 硬拦截且源库未改。 | 实测 |

### FR-05 SQLite `delete → WAL` 升级、分裂态恢复与显式离线降级契约

```mermaid
stateDiagram-v2
    [*] --> LegacyV3Delete : 旧 Rust 标记 + SQLite v3 (delete)
    LegacyV3Delete --> NodeV3Delete : adopt (冷备核验 / 可选白名单带入 recoveryRequired)
    NodeV3Delete --> SplitV3Wal : 升级中途崩溃 (WAL已设 / v4未写)
    SplitV3Wal --> NodeV4Wal : 复核完整性后幂等续跑 WAL 升级
    NodeV3Delete --> NodeV4Wal : 显式离线 WAL 升级 (冷备 → WAL → v4)
    NodeV4Wal --> SplitV4Delete : 降级中途崩溃 (delete已设 / v3未写)
    SplitV4Delete --> NodeV3Delete : 复核完整性后幂等续跑离线降级
    NodeV4Wal --> NodeV3Delete : 显式离线降级命令 (停服持锁 → checkpoint TRUNCATE → delete → v3)
    NodeV4Wal --> OldClientBlocked : 旧版 Rust 或旧版 v3 Node 尝试打开
    OldClientBlocked --> [*] : UNSUPPORTED_FORMAT / 标记拒绝 (主库数据零修改)
```

1. **升级前置与冷备安全路径**：
   - 仅已完成 `adopt`（`format = "yss.workbench.node", phase = "active"`）、通过 `integrity_check` 且在停服独占持锁（服务运行中调用返回 `LOCKED`）下的数据库允许执行 WAL 升级；
   - 升级前须向**位于数据目录及所有已登记工程目录之外、非符号链接且不存在的目标路径**生成一份 `delete` 模式自包含冷备并核验 SHA-256；冷备失败则中止升级且原库保持 v3 `delete` 完好可用。
2. **两步切换与中断分裂态恢复**：
   - 因 SQLite 的 `PRAGMA journal_mode` 切换不可在显式事务内与 `PRAGMA user_version` 原子合并，升级顺序固定为「校验并冷备 → 切 `journal_mode = WAL` → 写 `user_version = 4`」；降级顺序固定为「强校验 `wal_checkpoint(TRUNCATE)` 无未合并帧 → 切 `journal_mode = delete` 并确认无残留 `-wal`/`-shm` → 写 `user_version = 3`」；
   - 若因进程被强杀停留在 `(v3, wal)` 或 `(v4, delete)` 任一分裂态，常规服务启动必须拒绝接管并明确返回 `RECOVERY_REQUIRED`（零写入，提示执行对应升级/降级续跑命令）；升级与离线降级子命令在复核 `integrity_check` 与库身份一致后，允许对对应分裂态**幂等续跑完成剩余步骤**。
3. **运行期保护、在线备份与兼容性边界**：
   - 运行期按 4.2 节跨平台口径持续校验主库与 `-wal`/`-shm` 私有文件安全；
   - **在线备份 vs 停服/降级 checkpoint 分界**：优雅停服与离线降级必须执行 `PRAGMA wal_checkpoint(TRUNCATE)` 并强校验 `busy = 0` 且无未合并帧（离线降级若受阻必须拒绝并保留原 WAL 库）；在线备份则以在锁内产出脱离 `-wal`/`-shm`、独立通过 `integrity_check` 的一致快照为不变项（可尽力 checkpoint 但不因并发读误失败），且归档清单标明内部库 `user_version`；
   - **旧客户端拦截与降级受众界定**：v4 WAL 库对旧版 Rust（目录级 `state.json` 与文件级 `user_version = 4`/`journal_mode = wal` 双重阻断）及旧版 v3 Node.js（`UNSUPPORTED_FORMAT`）均拒开且主库数据零修改；降级回 `v3 delete` 后目录仍保持 Node 归属（保留 Node `state.json` 与 `node_receipts`），用于回退至旧版 v3 Node.js 运行时及单文件 `delete` 兼容工具，而非回退旧 Rust 写入口。
4. **显式离线降级结构守卫（`R3`）**：
   - 离线降级前须校验 `sqlite_schema` 仅包含 v3 允许的既定表/索引集合及 `node_receipts`，若发现任何新增未知表、索引、触发器或视图，必须拒绝降级（`UNSUPPORTED_FORMAT`）并指引通过迁移前冷备恢复；
   - 降级后，在 v4 WAL 期间新增的全部业务数据（项目、Spec、交付、作业与回执）必须完整无损保留。

#### 验收条件

| 验收编号 | 对应需求 | 前提与操作 | 可观察结果及不变项 | 验收方式 |
| --- | --- | --- | --- | --- |
| AC-05 目标路径与增量导出 | FR-05 | 已完成 `adopt` 的 Node v3 `delete` 库。<br>① 先向已存在路径或数据目录内路径发起 WAL 升级验证冷备拒写；<br>② 正常升级至 v4 WAL 并在升级后新增 1 份 Spec 与 1 条交付，核验跨平台私有权限与旧版 v3 Node/Rust 拒开；<br>③ 人工构造 `(v3, wal)` 与 `(v4, delete)` 分裂态，验证常规启动报 `RECOVERY_REQUIRED` 且续跑升级/降级幂等恢复；<br>④ 运行中调用降级被 `LOCKED` 拒；停服后先注入未知扩展表验证拒降，移除未知表后执行离线降级回 `v3 delete`。 | ① 非法冷备路径中止且原库仍 v3 `delete`；<br>② 升级后 `user_version = 4`、`journal_mode = wal`，私有文件校验通过，旧版 v3 Node 与旧版 Rust 打开均报 `UNSUPPORTED_FORMAT`/拒开且主库零修改；<br>③ 两种分裂态常规启动拒开零写入，对应命令幂等续跑恢复；<br>④ 含未知表拒降提示用冷备，正常降级后 `user_version = 3`、`journal_mode = delete`、无残留 `-wal`/`-shm` 且 v4 新增数据全量无损保留。 | 实测 |
| AC-06 并发读取和增量处理 | FR-05 | 运行中的 v4 `WAL` Node 工作台，存在并发只读连接与未 checkpoint 新事务。<br>① 并发读期间执行在线备份归档，将归档内库拷贝至全新隔离目录核验；<br>② 发送优雅停服信号后核验 `-wal` 截断与重启数据一致性。 | ① 在线备份不因并发读误失败，导出快照脱离原 `-wal`/`-shm` 独立通过 `integrity_check` 并含最新已提交记录；<br>② 优雅停服完成 `TRUNCATE` 检查点，冷启零数据丢失。 | 实测 |

### FR-06 当前主干旧 Rust 本地工作台服务端源码退役与 CLI 保留边界

1. **退役范围**：在 FR-01～FR-05 全部完成并验收通过后，从当前主干源码移除仅服务旧本地工作台 HTTP 服务端与旧桌面 Tauri 进程控制/通知的冗余 Rust 模块，不影响已发行旧版 Tauri 在 macOS < 13.5 上的独立运行与迁移退路。
2. **必须保留的 Rust 能力**：
   - 随包 Node.js 运行时解压、摘要核验、实例发现与 `workbench` CLI 转发（含 `adopt --carry-recovery-required`、WAL 升级与离线降级子命令入口）；
   - 独立工程 CLI：`init`、`attach`、`sync`、`scaffold`、`version`；
   - 团队远程客户端：`yss workbench team` 全套子命令（含 Wave 2 `artifact` 受控原件下载）。

#### 验收条件

| 验收编号 | 对应需求 | 前提与操作 | 可观察结果及不变项 | 验收方式 |
| --- | --- | --- | --- | --- |
| AC-07 移除旧侧车后的运行 | FR-06 | 移除旧 Rust 本地工作台服务端源码后重新构建的 `yss` 二进制（零环境变量隔离运行）。<br>依次执行 `yss version --json`、`yss scaffold catalog --json`、在临时目录执行 `yss init --dry-run` / `yss sync --dry-run`、`yss workbench team list --json`（校验参数与远程客户端路径可达）、`yss workbench snapshot --json` 以及通过 `yss workbench` 转发调用 `adopt`/WAL 升级与降级帮助/参数校验。 | 全部独立工程 CLI、团队远程 CLI 与随包 Node 转发入口正常可用；源码及二进制不再包含已退役旧 Rust 本地工作台 HTTP 服务端路径。 | 实测 |

## 业务范围与约束

### 1. 采用版本与上游来源

本规格承接 [《YSS 工作台 Node 服务底层架构演进》](../2026-12-07-workbench-node-architecture-foundation/2026-12-07-workbench-node-architecture-foundation-spec.md)（`Q3`/`D-01`：SQLite `WAL` 留待旧 Rust 入口彻底退役后立项；`AC-11`：既有备份可正常核对与恢复）、[《YSS 工作台 Electron 迁移规格》](../2026-12-06-workbench-electron-migration/2026-12-06-workbench-electron-migration-spec.md)（阶段二整体迁入后统一替换 Rust 侧车，回退使用可核验备份与隔离目录，双平台支持 macOS ARM64 与 Windows x64）及 [《团队 Spec 协作 × Bot 工程交付桥接》](../2026-12-07-bot-team-collaboration-bridge/2026-12-07-bot-team-collaboration-bridge-spec.md)（`W2-DEF-01`），确立旧 Rust 本地工作台退役边界、历史库低摩擦接管与 `delete → WAL` 切换的可验收行为承诺。

| 上游材料 | 位置与采用范围 | 版本或读取时点 |
| --- | --- | --- |
| 底层架构演进规格 | [`2026-12-07-workbench-node-architecture-foundation-spec.md`](../2026-12-07-workbench-node-architecture-foundation/2026-12-07-workbench-node-architecture-foundation-spec.md)（`Q3`/`D-01` 约束、FR-04 `stalled` 权限与止损红线、AC-11 既有备份兼容） | `dsh@4ee40fa`（2026-12-07 读取） |
| Electron 迁移主规格 | [`2026-12-06-workbench-electron-migration-spec.md`](../2026-12-06-workbench-electron-migration/2026-12-06-workbench-electron-migration-spec.md)（FR-08/AC-05/AC-10 隔离备份恢复与 macOS < 13.5 既有旧版退路、macOS ARM64 / Windows x64 双平台基线） | `dsh@4ee40fa`（2026-12-07 读取） |
| 团队协作桥接规格 | [`2026-12-07-bot-team-collaboration-bridge-spec.md`](../2026-12-07-bot-team-collaboration-bridge/2026-12-07-bot-team-collaboration-bridge-spec.md)（`W2-DEF-01` 独立后续收尾边界与团队远程 CLI `artifact` 基线） | `dsh@4ee40fa`（2026-12-07 读取） |
| 运行可靠性规格 | [`2026-12-03-workbench-runtime-reliability-spec.md`](../2026-12-03-workbench-runtime-reliability/2026-12-03-workbench-runtime-reliability-spec.md)（作业终态、禁止静默清除占用与幂等回执基线） | `dsh@4ee40fa`（2026-12-07 读取） |
| Spec 进度研判与 Bot 联动试点规格 | [`2026-12-07-spec-progress-analysis-pilot-spec.md`](../2026-12-07-spec-progress-analysis-pilot/2026-12-07-spec-progress-analysis-pilot-spec.md)（FR-01/FR-02/FR-07 本地生命周期只读聚合、脱敏降级与跳转目标） | 工作树（2026-12-07 实查） |
| 现役源码与容灾基线事实 | `src/cli.rs`、`src/workbench/{api,sqlite,backup,storage_maintenance,storage_migration}.rs`、`workbench-node/src/{store,workbench,progress-pilot-local,bot-delivery}.ts` 与 `transport/http/auth-gate.ts`（仅作现状事实依据） | `dsh@4ee40fa` + 工作树（2026-12-08 实查） |
| 本轮业务澄清裁决 | `R1`（同步收敛 `R2`）、`R3`、`R4`（2026-12-08 会话确认） | 见第 7 节「澄清裁决追溯表」 |

### 3. 范围与非目标

#### 3.1 本次范围
- **FR-01**：容灾备份归档、独立空目录映射还原预览/执行与存储维护写入（`reclaim` / `archive`）迁入 Node.js；
- **FR-02**：`progress-pilot` 所需本地 Spec 生命周期只读聚合（含派生口径）及跳转目标历史详情只读闭环并入 Node.js，解除对 Rust `lifecycle` 子进程的依赖；
- **FR-03**：旧 `/api/agent/*` 与旧单机生命周期写入退役（保留现役只读接口与历史只读归档），并在 Node.js 提供统一的 `recoveryRequired` 历史作业终态处置（覆盖历史 `agent` 与 `bot`，原子释放工程占用并同步收口 Bot `dispatchUncertain`）；
- **FR-04**：`adopt` 严格白名单门禁增强——显式参数原样带入 `recoveryRequired` 历史作业，支持重跑幂等与 `preparing` 中断恢复，继续硬拦截其余全部非终态与未结写入/租约；
- **FR-05**：SQLite `delete → WAL` 分阶段升级（`user_version: 3 → 4`）、两步切换分裂态恢复、跨平台私有文件安全校验、在线快照与停服/降级 checkpoint、以及显式离线降级回 `delete` 子命令；
- **FR-06**：当前主干中旧 Rust 本地工作台服务端与旧 Tauri 控制模块源码退役，保留独立工程 CLI 与 `yss workbench team` 远程客户端。

#### 3.2 明确非目标（范围外）
1. **不迁移旧单机生命周期写入流与旧 Agent 派发器**：不将 `lifecycle-sync`、`quality-loop`、`research-sources`、`impact` 写入端或旧 `/api/agent/*` 任务派发迁入 Node.js（多成员协作由 `team-serve` 承接，Bot 编排由新 Bot 体系承接）。
2. **不改动独立工程 CLI 与团队远程 CLI**：`init` / `attach` / `sync` / `scaffold` / `version` 及 `yss workbench team` 保持原命令语义与独立可用性。
3. **不撤销已发行旧版对 macOS < 13.5 的退路**：移除当前主干源码中的旧服务端/Tauri 模块不影响既有已发行旧版程序的独立运行与备份迁移路径（沿用 Electron 迁移规格 FR-08 / AC-10）。
4. **不自动篡改或后台静默升级用户日常目录**：`adopt`、终态处置与 WAL 升级均须经用户显式动作与冷备确认，绝不在启动时自动抹除 `recoveryRequired` 状态。
5. **不引入多写者并发架构**：切换 `WAL` 后仍严守单目录 OS 独占写锁，不开放跨进程并发写同一 SQLite 文件。

### 4. 四类会话权限矩阵与跨平台私有文件基线

#### 4.1 四类会话权限矩阵（对齐现役 `owner` / `local` / `dsh` 可办理 / `dsh` 只读 模型）

| 能力 / 动作 | `owner`（Electron 桌面 / 本地 CLI） | `local`（本机浏览器 `/api/local-view/open`） | `dsh` 可办理（`readOnly: false`） | `dsh` 只读（`readOnly: true`） | `stalled` 异步停滞态 |
| --- | --- | --- | --- | --- | --- |
| 容灾备份、还原预览/执行、存储维护写入（FR-01） | 允许 | 允许 | 拒绝（403） | 拒绝（403） | 全部拒绝（503，零写入） |
| `progress-pilot` 本地生命周期只读聚合与跳转查看（FR-02） | 允许 | 允许 | 允许 | 隔离返回 `unknown`（不泄本地路径） | 既有权限只读放行 |
| 历史旧 `agent`/生命周期只读查回（FR-03） | 允许 | 允许 | 允许（只读） | 遵循既有只读白名单 | 既有权限只读放行 |
| 统一 `recoveryRequired` 终态处置（FR-03） | 允许 | 允许 | 拒绝（403，收敛至桌面/浏览器本地治理入口） | 拒绝（403） | 拒绝（503，属持久化写非在途进程紧急止损） |
| 离线迁移 `adopt` / WAL 升级 / 离线降级（FR-04, FR-05） | 仅停服本地 CLI 独占持锁执行 | 不适用（运行中服务拒绝） | 不适用 | 不适用 | 运行中一律 `LOCKED` 拒绝 |

> 注：以上对 `dsh` 可办理会话在 FR-01 容灾维护与 FR-03 历史 `recoveryRequired` 终态处置采用保守收敛策略（统一收口至本地 `owner`/`local` 入口，避免在 IDE 侧栏误操作高危库级治理）。

#### 4.2 跨平台私有文件安全校验口径（覆盖 macOS ARM64 与 Windows x64）
- **macOS / Unix**：主库、备份归档及 `-wal`/`-shm`/`-journal` 伴生文件须为当前账号所属普通文件，拒绝符号链接、硬链接（`nlink > 1`）及任何组/其他用户权限位（`0600` 私有文件，`0700` 私有目录）。
- **Windows x64**：须为普通文件，拒绝符号链接与重解析点（reparse point），并限定位于当前账号私有数据/备份目录内，不要求 POSIX `0600` 模式位。

### 7. 澄清裁决追溯表

| 编号 | 决策议题 | 2026-12-08 已确认结论 | 已否决方案 | 对应落点 |
| --- | --- | --- | --- | --- |
| **R1 / R2** | 剩余旧 Rust 本地工作台接口退役路线与 `progress-pilot-local` 反向依赖 | 极简退役：迁入容灾备份归档/独立空目录还原/维护写入（`reclaim`/`archive`）+ `progress-pilot` 本地只读聚合与跳转详情闭环（彻底解除 Rust 子进程调用）；旧 `/api/agent/*` 与旧单机生命周期写入转为 `410` 退役归档（保留现役只读接口）+ Node 统一 `recoveryRequired` 终态处置；保留独立工程 CLI 与 `yss workbench team` | 全量平替旧单机 `lifecycle-sync`/`quality-loop`/`research-sources`；或暂缓退役继续保持 `delete` | FR-01～03, FR-06 / AC-01～03, AC-07 |
| **R3** | SQLite `WAL`（`user_version 3 → 4`）回滚契约 | 升级前强制生成合法独立路径的自包含 `delete` 冷备 + 提供停服持锁运行的显式离线降级回 `delete` 子命令（支持分裂态续跑、结构白名单守卫且保留升级期间新写入） | 单向不可逆升级（仅靠迁移前冷备回滚） | FR-05 / AC-05, AC-06 |
| **R4** | `adopt` 面对历史 `recoveryRequired` 作业的策略 | 允许在显式确认参数下经严格白名单门禁原样带入 `recoveryRequired`（保持状态与工程占用锁，迁移回执留痕且支持幂等重跑），接管后在新 Node UI 原子联动收口；一切其余非终态与未结写入/租约仍严格 409 硬拦截 | 强制退回旧版 Rust 入口逐条收口后才允许 `adopt` | FR-04 / AC-04 |

### 8. 独立正文审查与修订记录（2026-12-08）

- **初审方式**：独立只读子上下文（隔离起草过程），对照 `spec-workflow.md`、上游权威规格与现役 Rust/Node 源码完成全量三项审查。
- **初审闭环（4 项 P0、4 项 P1、3 项 P2 全部修订）**：
  - `P0-1`：FR-01 / AC-01 对齐现役容灾归档契约（兼容旧 Rust v3 与新 Node v3/v4 归档）及独立新目录/空目录映射还原（严禁原地覆盖运行中目录），补齐 `reclaim`/`archive`、`previewDigest` 过期 409 与未核对租约拦截；
  - `P0-2`：FR-05 / AC-05 补齐 `(v3, wal)` 与 `(v4, delete)` 两步非原子崩溃分裂态恢复规则，澄清 v4 WAL 同时阻断旧 Rust 与旧 v3 Node，且降级回 `v3 delete` 面向旧 v3 Node 与单文件兼容链路；
  - `P0-3`：新增第 4.1 节四类会话（`owner`/`local`/`dsh` 可办理/`dsh` 只读）权限矩阵，消除浏览器 `local` 矛盾并明确 `stalled` 态拒绝 FR-03 写入（503）；
  - `P0-4`：FR-04 改为严格终态白名单（覆盖 `preparing`/`waitingInput`/`canceling` 与三类恢复租约）并补 `adopt` 幂等重跑/`preparing` 续跑；FR-03 补收口前锁闭、单事务原子联动 Bot `dispatchUncertain` 及非 `recoveryRequired` 409 拦截；
  - `P1-1～P1-4` & `P2-1～P2-3`：补齐跨平台私有文件口径（macOS + Windows x64）、`410 Gone` 与现役保留只读清单、`progress-pilot` 派生口径与跳转闭环、WAL 冷备路径/在线备份 checkpoint 分界/降级结构白名单守卫、上游表补全与附录化标注。
- **定点复查放行（2026-12-08）**：原独立只读审查上下文复读修订版，确认全部 4 项 P0、4 项 P1 与 3 项 P2 均已彻底闭环且未引入新矛盾；顺手采纳 2 处非阻塞措辞微调（FR-03 移除 `confirm-content` 误举例以免混淆现役 `confirmContent`；AC-01 补齐 `running` 作业占用拒绝步骤）后正式标为 `ready`。

### 附录：参考日常库实查快照与安全迁移演练手册（非通用硬编码契约，仅用户授权后执行）

- **只读实查快照（2026-12-07）**：`~/Library/Application Support/com.ysstech.yss-workbench`（`163.8 MB`、`database_id = c0027eccad5ae1a6c52a5a8fae048a9c`、`user_version = 3`、`journal_mode = delete`、`revision = 2857`、6 项目、43 份 Spec、`agentQueue = 0`、`specFileEdit = 0`、`specDshProposal = 0`），仅存在 3 条 `recoveryRequired` 历史作业：`7e27c5c970177f8df65e3bd17fed094b`（`agent`，2026-11-28）、`f528a506ae97981e093d1bd9b13db675`（`bot` `dispatchUncertain`，2026-12-06）、`f5a2d4884e229bee9252dc7e099fcd15`（`bot` `dispatchUncertain`，2026-12-06）。
- **四步安全迁移演练流程**：
  1. 确认所有桌面与 CLI 进程退出后，复制完整目录至独立带时间戳冷备目录并校验 `workbench.sqlite3` SHA-256 与 `integrity_check`；
  2. 在冷备副本目录上按 FR-04 带 `--carry-recovery-required` 并指定**独立临时 `--backup-dir`**（不复用正式冷备目录）干跑 `adopt`，核验 6 项目 / 43 Spec 与 3 条 `recoveryRequired` 完整可读；
  3. 副本验证无误后，对日常目录执行正式 `adopt`，随后在新版工作台桌面/浏览器中按 FR-03 核实工程无残留进程并逐条将 3 条作业收口至终态；
  4. 稳定运行确认无异常后，再显式执行 FR-05 的 `WAL` 升级（自动保留独立 v3 冷备并支持按需离线降级回 `delete`）。
