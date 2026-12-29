# 工作台实例发现防串库与 Spec 自然路径寻址

<!-- yss-spec
{
  "schemaVersion": 1,
  "scope": "在不向 Spec Markdown 正文头部写入唯一 ID 的前提下，通过本机运行中工作台实例发现与防串库路由、单 Spec CLI 读写命令支持 --source/--root 自然路径寻址、统一返回与界面/续办透传 dataDir，以及 yss-spec-progress 技能与非阻断 Hooks 联动，消除多数据目录找不到原 Spec ID 与误写分库问题",
  "contentStatus": "ready",
  "resources": [],
  "questions": []
}
-->

## 背景与目标

2026-12-09 · 业务规格就绪稿（已完成 Q1–Q6 澄清与独立只读正文审查及修订，待用户确认）

### 问题与目标

当本机存在多个 YSS 工作台数据目录（例如日常默认目录 `com.ysstech.yss-workbench` 与手动/自定义 `--data-dir` 目录并存）时，当前工作台与 CLI 之间存在四类相互叠加的断点，导致 Agent 与用户频繁遇到“眼前工作台能看到 21 条 Spec，但终端默认工作台找不到原始 Spec ID，既不敢刷新又怕写进另一份工作台”：

1. **运行中工作台不可发现**：Node.js 工作台仅把运行会话写入各自 `dataDir` 内部，本机缺少跨目录的活跃实例索引；未传 `--data-dir` 的 `yss workbench` 命令（以及未显式配置 `YSS_WORKBENCH_DATA_DIR` 的 Hook）直接硬编码落向默认目录，既看不到眼前正在运行的非默认工作台，也无法在多实例并存时发出防串库拦截。
2. **CLI 强依赖本机随机行 ID**：本机 SQLite 中的 `spec.id` 是在各库独立登记时随机生成的本地行主键（[workbench.ts](../../../workbench-node/src/contexts/spec-governance/infrastructure/workbench.ts)），跨数据目录或重建库后必然改变；除 `register` 外，其余单 Spec CLI 读写命令均仅接受 `--spec-id`（或 `lifecycle` 的 `--spec`），不支持直接按仓库与主 Spec 相对路径定位。
3. **响应与续办文本缺失 `dataDir` 透传**：实测 Node.js 工作台 `requestMaterial`（`/api/specs/:id/request`）未返回 `dataDir` 字段，致使前端 [workbench-content.ts](../../../ui/src/services/workbench-content.ts) 的答复续办模板虽然预留了 `--data-dir` 提示行却实际落空，`AgentRequestPreview` 完整续办文本与单 Spec 查询/列表返回也未稳定暴露当前真实 `dataDir`。
4. **“往 `.md` 头部写 ID”不能治本且引入高危反例**：即便在 Spec 正文头部写入全局唯一 ID，CLI 连错 `dataDir` 依然无法读出原库的历史、阶段记录与快照，反而更容易在错库静默写入“同 ID 分身”；同时还会引入复制旧 Spec 起新稿撞 ID 劫持历史、击穿存量已确认摘要、与 `.yss/spec-ledger/` 双轨冲突三类副作用。

本规格的目标是：
- **维持单一跨机身份模型**：明确**不**往 Spec `.md` 头部写入唯一 ID，继续沿用「Git 仓库 + 主 Spec 相对路径（`sourcePath`）+ `.yss/spec-ledger/` 不可变 `renameSpec` 更名映射链」。
- **建立安全防串库的本机实例发现与路由**：让未显式传 `--data-dir` 的 CLI 与 Hook 能自动识别唯一命中的运行中工作台、在多实例冲突或未登记新仓遇非默认运行实例时硬拦截并列出清晰候选，绝不静默写进错库。
- **补齐 CLI 自然路径寻址**：让全部现役单 Spec 读写 CLI 命令支持 `--source`（+ 可选 `--root`）与 `--spec-id` 二选一互斥定位，找不到已登记记录时只报错提示，不自动建重复档；同时为全局只读查询命令补充可选 `--root` 参数。
- **打通 `dataDir` 全链路可见性**：CLI 响应、UI 状态与全部「复制给 Agent / 续办」文本一律清晰透传当前真实 `dataDir` 与主规格路径，配合 `yss-spec-progress` 技能与多宿主非阻断 Hooks 形成闭环。

#### 关联原规格与现状来源

- 既有跨主机身份与仓库账本规则：[Spec 状态多主机同步与存量进度恢复](../2026-12-09-spec-state-sync-and-ledger/2026-12-09-spec-state-sync-and-ledger-spec.md)（Q2、Q5、Q11、FR-04、FR-05）
- 既有日常 Spec 进度技能与多宿主非阻断 Hooks：[Spec 进度查询、客观状态同步与非阻断 Hooks](../2026-12-09-spec-progress-skills-hooks/2026-12-09-spec-progress-skills-hooks-spec.md)（FR-01、FR-02、FR-06、FR-07）
- 既有桌面端与默认数据目录规则：[app-paths.ts](../../../workbench-node/src/kernel/app-paths.ts)、[desktop-selection.ts](../../../workbench-node/src/entrypoints/desktop/desktop-selection.ts)、[workbench.ts](../../../workbench-node/src/contexts/spec-governance/infrastructure/workbench.ts)、[projects-specs.ts](../../../workbench-node/src/transport/http/routes/projects-specs.ts)、[views.ts](../../../workbench-node/src/transport/http/routes/views.ts)、[workbench-content.ts](../../../ui/src/services/workbench-content.ts)、[cli.rs](../../../src/cli.rs)、[error.rs](../../../src/error.rs)

#### 范围与显式非目标

| 类别 | 明确边界 |
| --- | --- |
| **本期包含** | ① 本机运行中工作台实例索引与安全校验（含 `instances` 发现入口与僵尸条目安全清理）；② CLI 未传 `--data-dir` 时的分层解析优先级、按仓库/按 `--spec-id` 唯一匹配与多实例/未登记新仓防串库硬拦截（`AMBIGUOUS_WORKBENCH`）；③ 全部现役单 Spec 读写 CLI 命令支持 `--source`（+ 可选 `--root`）与 `--spec-id` 二选一互斥寻址，以及 `query` / `project-list` / `snapshot` 补充可选 `--root`；④ CLI 查询/详情/续办输出统一携带 `dataDir`（及 `databaseId`）；⑤ 工作台前端轻量 UI 展示当前 `dataDir`（含按平台安全转义的一键复制 `--data-dir` 片段）并补齐全部「复制给 Agent / 续办 / 复制取件 CLI」文本中的 `--data-dir` 与 `sourcePath`；⑥ `yss-spec-progress` 技能与多宿主非阻断 Hooks 适配防串库发现与 `AMBIGUOUS_WORKBENCH` 非阻断提示。 |
| **明确非目标（本期不做）** | ① **不在 Spec `.md` 正文或 `yss-spec` 元数据块中新增唯一 `specId` 字段**；② 不改变本机默认数据目录路径（macOS `~/Library/Application Support/com.ysstech.yss-workbench`、Windows `%LOCALAPPDATA%/ysstech/yss-workbench/data`、Linux `$XDG_DATA_HOME/yss-workbench`）；③ 离线状态下 CLI 不自动沿用桌面端上次记忆目录（`workbench.json`），避免桌面临时打开测试目录导致离线终端静默跟随；④ 不做跨机器/跨局域网工作台实例发现，仅限当前操作系统用户本机回环实例；⑤ 不在无匹配记录时借 `--source` 隐式自动登记新 Spec，不自动合并两份不同 SQLite 数据库；⑥ 不新增独立管理页面或视觉改版，UI 改动仅限轻量状态展示与复制文案补齐；⑦ 不放宽 DSH 只读会话既有的本机路径隐藏策略（见 FR-04 第 3 条）。 |

## 需求与验收

### FR-01 本机运行中工作台实例索引与安全核验

1. **启动登记、退出注销与审慎清理**：
   - 任意本机工作台服务（无论由桌面端、`yss workbench` 还是手动 `serve --data-dir <目录>` 启动）在成功绑定回环端口并发布自身 `dataDir` 会话文件后，向当前用户的本机活跃实例索引登记一条记录（含规范化 `dataDir`、`databaseId`、`pid`、回环端口、启动时间、是否默认目录及启动来源类型 `desktop` / `cli` / `manual`）。
   - 正常退出时主动移除自身条目。
   - **区分“确认失活”与“瞬时超时”**：后续发现或登记操作仅在确认目标进程已退出、回环连接被拒绝（如 `ECONNREFUSED`）、目标 `dataDir` 会话文件缺失，或 `databaseId`/挑战身份明确不符时，才按原条目身份校验后清理失效条目（避免误删同目录已重建的新进程条目）；对高负载或启动瞬间的短暂超时仅跳过该条目并提示，不删除索引。
2. **零凭据暴露与零盲信**：
   - 活跃实例索引文件**绝不保存**任何会话密钥、挑战响应、登录态、已登记工程路径或 Spec 内容。
   - CLI 从索引读取到候选 `dataDir` 后，必须像显式传入 `--data-dir` 一样，独立读取该 `dataDir` 内私有会话文件并完成回环挑战与 `databaseId` 核验；凡无法通过私有权限校验或回环挑战的条目一律视为无效/不可信，不得连接也不得绕过权限检查。
3. **只读实例发现命令**：
   - 新增只读子命令 `yss workbench instances [--root <工程目录>] [--json]`，列出当前本机全部经挑战核验存活的工作台实例，每项至少包含：`dataDir`、`databaseId`、`isDefault`、`port`、`pid`、`startedAt`、`sourceKind`，以及经挑战鉴权后实时读取的动态字段 `projectCount`、`specCount` 和（当传入 `--root` 或处于 Git 仓时）是否已登记当前仓库/同 Home（`matchesCurrentRepo`）。
   - 该命令**绝不冷启动**任何工作台实例；本机无运行中工作台时正常返回空列表并注明默认数据目录路径。

**共享验收**　[AC-01](#fr-04-全链路-datadir-与实例身份回显)。

#### 验收条件

| 验收编号 | 对应需求 | 前提与操作 | 可观察结果及不变项 | 验收方式 |
| --- | --- | --- | --- | --- |
| AC-02 多实例并存 | FR-01、FR-02 | 同时运行两份工作台（实例 A 与自定义实例 B），两份实例均登记了演示仓 `repo-shared`；另在 A 仅登记 `repo-A`、在 B 仅登记 `repo-B`。<br>① 在 `repo-shared` 执行未传 `--data-dir` 的 `spec-status --source ...` 与 `spec-advance --source ...`；<br>② 在 `repo-B` 执行不带 `--data-dir` 的 `query --entity spec --json`；<br>③ 分别用 `--data-dir <A>`、`YSS_WORKBENCH_DATA_DIR=<B>`、两者同传（验证优先级）及 `YSS_WORKBENCH_DATA_DIR=/nonexistent/bad` 复测。 | ① `repo-shared` 未指定目录时读/写均返回 `AMBIGUOUS_WORKBENCH`（退出码 `1`，含两实例结构化候选），两库零写入；<br>② `repo-B` 内查询唯一命中实例 B 并回显 `dataDir = B`（不被 A 打断）；<br>③ `--data-dir` 优先于 `YSS_WORKBENCH_DATA_DIR`，非法/不存在的 `YSS_WORKBENCH_DATA_DIR` 明确报错且不静默回退默认目录、不自动初始化空库。 | 实测 |
| AC-06 实例失效与恢复 | FR-01、FR-02 | 安全与故障恢复验证：① 检查本机活跃实例索引目录及文件权限与内容；<br>② `SIGKILL` 强杀某运行中工作台进程后立即执行 `instances --json` 与 `--if-running query --json`；<br>③ 注入伪造 `databaseId`/不存在端口条目，以及模拟另一健康实例短暂超时。 | ① 索引为当前用户私有权限（Unix `0700`/`0600`）且零密钥/Token/项目清单字段；<br>② 确认失活与身份不符的条目自动清理且不阻塞正常发现；<br>③ 短暂超时条目被跳过提示而不误删健康实例记录。 | 实测 |

### FR-02 未显式传 `--data-dir` 时的目标解析与防串库规则

1. **命令适用边界（避免误伤无关子命令）**：
   - **适用本节实例发现与防串库路由的命令**：依赖本地工作台运行会话的查询与读写子命令（含 `query`、`project-list`、`snapshot`、`register`、`recovery-inventory`、`queue`、`delivery`、`mandates`、`mandate`、`verifier-credential`、`delivery-frozen`、`triage`，以及 FR-03 所列全部单 Spec 读写命令）。
   - **明确排除出跨实例自动路由的命令**：
     - `local-scan`（纯离线本地扫描，不依赖 `dataDir`）；
     - `team ...`（独立团队 CLI 数据目录，不经由本地 Node 工作台服务）；
     - `adopt` / `storage-upgrade-wal` / `storage-downgrade-delete`（离线目录维护，继续要求显式 `--data-dir`）；
     - 无子命令的界面启动入口 `yss workbench [--no-open] [--port N]`（仅遵循 `--data-dir` > `YSS_WORKBENCH_DATA_DIR` > 默认目录，不因本机运行着临时测试工作台而阻断用户启动默认工作台）。
2. **四级显式优先解析顺序**：
   - **第 1 优先级**：命令行显式 `--data-dir <绝对路径>`（原样直连该目录，不触发跨实例自动切换）。
   - **第 2 优先级**：环境变量 `YSS_WORKBENCH_DATA_DIR`（非空时视为显式指定，与 `--data-dir` 保持同一路径合法性与未初始化目录校验语义——路径非法或指向不存在/未初始化目录时明确报错，**绝不静默回退默认目录或自动初始化空库**）。
   - **第 3 优先级**：未显式指定时，读取并核验本机活跃实例索引，按本次命令的目标绑定类型执行确定性路由（见第 3–5 条）。
   - **第 4 优先级**：无符合自动路由条件的活跃实例时，按既有行为使用默认数据目录（带 `--if-running` 时不冷启动，离线返回 `NOT_READY`）。
3. **绑定仓库或 `--source` 的命令（含 `register`、`--source` 读写、传 `--root` 或在 Git 仓内执行的 `query`/`project-list`/`snapshot`）**：
   - **匹配范围**：
     - 对**只读命令**及非新建刷新（`register --refresh-only`）：筛选已登记当前仓库**启用工程（`active: true`）**或同本机 Home（`.yss/home-local.json`）启用工程的存活工作台实例；若未命中启用工程但显式通过 `--source` 查询/操作且仅唯一一个存活实例包含该仓的停用记录，则定位至该实例以交由 FR-03 准确返回 `CONFLICT`。
     - 对**新建写入命令**（不带 `--refresh-only` 的 `register`）：仅按**当前仓库自身根目录直接登记**匹配存活实例，**不得**仅因 `.yss/home-local.json` 间接关联而把未登记新仓自动写入非默认运行实例。
   - **路由结果**：
     - **唯一命中 1 个实例**：自动连接该实例（无论其是否为默认目录），并在输出中显式回显实际 `dataDir` 与 `databaseId`。
     - **命中 >= 2 个实例**：**强制阻断**，返回新增错误码 `AMBIGUOUS_WORKBENCH`（退出码 `1`，JSON 错误体携带结构化候选列表：`dataDir`、`databaseId`、`specCount`、`port`、`isDefault` 及可直接复制的 `--data-dir` 示例），**严禁静默选其中一个读或写**。
     - **命中 0 个实例**：
       - 若为**会创建新记录的写操作**（如不带 `--refresh-only` 的 `register`）且本机存在 >= 1 个**非默认目录**的存活工作台，**强制阻断**并返回 `AMBIGUOUS_WORKBENCH`，同时列出「默认数据目录」与全部「运行中非默认工作台（附 `dataDir` 与 `specCount`）」，要求显式传 `--data-dir`（防误写入 `/tmp` 测试库，也防以为写入眼前界面却落进默认空库）；
       - 若为 **`register --refresh-only`**（纯刷新不新建语义）：未命中任何运行中实例时按默认目录处理（`--if-running` 且默认库离线则返回 `NOT_READY`；默认库在线但未登记则返回 `registered: false`），不因无关测试库在线而误报 `AMBIGUOUS_WORKBENCH`；
       - 若为**不带显式 `--root` 的全局只读命令**（`query` / `project-list` / `snapshot`）在未登记 Git 仓内执行：转入第 5 条全局只读规则判定；
       - 其余情形（包括本机无非默认运行实例）退回默认数据目录。
4. **仅按 `--spec-id`（或 `lifecycle --spec`）寻址的命令（未传 `--data-dir` 与 `--root`）**：
   - 在本机存活工作台实例中检索包含该 `specId` 的实例：
     - **唯一命中 1 个存活实例**：自动连接该实例并回显实际 `dataDir`（直接解决“从 21 条 Spec 界面复制 `specId` 到终端找不到”的故障）。
     - **命中 >= 2 个实例**：返回 `AMBIGUOUS_WORKBENCH` 并列出全部候选实例。
     - **所有存活实例均未命中该 `specId`**：退回默认数据目录核查；若默认目录仍未命中（返回 `NOT_FOUND`）或带 `--if-running` 且默认目录离线（返回 `NOT_READY`），且本机存在其他存活工作台实例，则在错误信息与上下文中附带当前存活实例摘要（`dataDir`、`specCount`）与 `yss workbench instances --json` 排查指引。
5. **无仓库归属的全局纯只读命令（在仓库外执行，或未登记 Git 仓内不带 `--root` 执行 `query` / `project-list` / `snapshot`）**：
   - 本机恰好仅有 **1 个** 存活工作台实例在线（无论默认还是自定义目录）时，自动连接该实例并在返回中显式回显 `dataDir`；
   - 本机同时有 **>= 2 个** 存活工作台实例在线时，强制返回 `AMBIGUOUS_WORKBENCH` 并列出全部在线实例（不静默择一）；
   - 本机无存活实例时退回默认数据目录（带 `--if-running` 时不冷启动，直接返回 `NOT_READY`）。
6. **非冷启动与既有保护不变量**：
   - 活跃实例发现与冲突检测**绝不冷启动**任何离线工作台 Node 进程；
   - 任何命令在命中只读会话、工程占锁（`LOCKED`）或 `AMBIGUOUS_WORKBENCH` 时，均不得绕过原有写入权限或并发保护。

**共享验收**　[AC-01](#fr-04-全链路-datadir-与实例身份回显)，[AC-02、AC-06](#fr-01-本机运行中工作台实例索引与安全核验)。

#### 验收条件

| 验收编号 | 对应需求 | 前提与操作 | 可观察结果及不变项 | 验收方式 |
| --- | --- | --- | --- | --- |
| AC-03 默认发现规则 | FR-02 | 保持非默认自定义工作台 B 在线（仅登记 `repo-B`，未登记新仓 `repo-new`），默认目录离线。<br>① 在 `repo-new` 执行未传 `--data-dir` 的 `yss workbench register --root . --source <主Spec> --json`；<br>② 在 `repo-new` 执行未传 `--data-dir` 的 `yss workbench --if-running register --root . --source <主Spec> --refresh-only --json`；<br>③ 显式传 `--data-dir <目录>` 执行 `register`。 | ① 普通 `register` 返回 `AMBIGUOUS_WORKBENCH`（列出默认目录与运行中 B），B 与默认目录均零写入；<br>② `--refresh-only` 不误报 `AMBIGUOUS_WORKBENCH`（默认库离线返回 `NOT_READY`，默认库在线返回 `registered: false`），零新建记录；<br>③ 显式 `--data-dir` 成功登记并返回真实 `dataDir`。 | 实测 |
| AC-04 默认目录离线 | FR-02 | 默认目录离线，本机仅 1 个自定义工作台 B 在线（含 21 条 Spec）；随后加启工作台 C。在仓库外任意目录分别执行不带 `--data-dir` 与 `--root` 的 `yss workbench --if-running query --entity spec --json`；再于两实例在线时分别执行无子命令启动与 `local-scan`。 | ① 仅 B 在线时自动连接 B 返回全部记录并回显 `dataDir = B`；<br>② B 与 C 同时在线且无仓库归属时返回 `AMBIGUOUS_WORKBENCH` 并列出 B 与 C；<br>③ `local-scan` 与无子命令默认工作台启动不受其他自定义运行实例阻断。 | 实测 |

### FR-03 全部现役单 Spec CLI 命令支持 `--source` / `--root` 自然路径寻址，全局查询支持 `--root`

1. **适用命令清单（严格对齐 `src/cli.rs` 现役命令，不虚构未存在子命令）**：
   - **单 Spec 只读命令（9 项）**：`spec-status`、`recommend-status`、`lifecycle-status`、`lifecycle`、`lifecycle-issue`、`request`、`spec-source`、`spec-checkout`、`spec-runs`；
   - **单 Spec 写入命令（8 项）**：`spec-advance`、`respond`、`confirm-content`、`ledger-export`、`ledger-retry`、`spec-edit`（`--source` 定位主 Spec，与 `--path` 定位单次编辑目标文件互不冲突）、`spec-edit-resolve`、`spec-review`。
   - 上述 17 项命令统一支持 `--source <主Spec相对路径>`（配合可选 `--root <工程根目录>`）与原有 `--spec-id <SpecID>`（`lifecycle` 为 `--spec <SpecID>`）**二选一互斥**。
   - **参数校验错误码**：同时传入 `--spec-id`（或 `--spec`）与 `--source`，或两者均未传入时，由参数解析层直接返回既有 `ARGUMENT`（退出码 `2`），与 `yss-cli` 全仓 CLI 参数约定一致。
   - **全局只读查询补充 `--root`**：为 `query`、`project-list`、`snapshot` 增加可选 `--root <工程根目录>` 参数，用于显式声明本次查询归属的工程根，既可驱动 FR-02 第 3 条按仓库精准定位运行中实例（也供多宿主 Hook 在任意子目录或 `.agents/` 下显式传入 `repoRoot`），又便于后续按项目过滤。
2. **路径规范化与安全基线（对齐 `app-paths.ts` `projectFile`）**：
   - **显式传入 `--root <目录>` 时**：对 `--root` 做 `realpath` 规范化后原样作为工程根（支持 monorepo 子工程独立登记，不自动上溯父 Git 根）；`--root` 本身必须存在且为普通目录，拒绝路径上的符号链接越界；`--source` 仅相对该 `--root`（或作为位于该 `--root` 内的绝对路径）解析。
   - **省略 `--root` 时**：自动以当前工作目录所属 Git 仓库根（非 Git 目录时为当前工作目录）作为工程根；若当前位于仓库子目录且 `--source` 为相对路径：
     - 优先检查将其作为**仓库根相对路径**时是否匹配已有登记或仓库内文件；若未命中，再将其作为**当前子目录相对路径**归一为仓库根相对路径；
     - 若上述两种解释同时指向仓库内两个**不同的已存在文件或已登记记录**，拒绝猜测，返回 `INVALID_INPUT` 提示改传明确路径或显式 `--root`。
   - **源文件已删除仍可诊断**：支持对目标主 Spec 文件已从磁盘移除的已登记记录执行纯词法安全路径归一（仅校验已存在的父目录段无符号链接），确保 `spec-status` / `recommend-status` 仍可通过 `--source` 查出 `sourceHealth: missing` 诊断。
   - **统一安全红线**：严格拒绝任何包含 `..` 路径段、`.git` 路径段、空字节、非法冒号/反斜杠越界，以及路径上任意存在的符号链接（仓内仓外一并拒绝），违规一律返回 `UNSAFE_PATH`。
3. **只定位已有登记，绝不静默新建或混淆改名**：
   - 按规范化 `(rootPath, sourcePath)` 在目标工作台查找已登记 Spec（遵循既有 Unicode 规范化与大小写一致性规则）；
   - **未找到已登记记录时**：返回新增的外层统一错误码 `NOT_FOUND`（退出码 `1`），**绝不自动创建新 Spec 记录**；错误说明明确区分“新建主 Spec 请先执行 `yss workbench register`；主 Spec 改名请先按原记录在工作台修改路径后再刷新”，且若本机存在其他存活运行中工作台命中该路径，同时提示对应 `--data-dir`。
   - **对应记录已停用（`active: false`）时**：沿用既有 `CONFLICT` 语义（提示先从原入口恢复），不静默覆盖或重建。
   - **幂等与修订保护不变**：使用 `--source` 解析出目标 `specId` 后，后续的 `--request-id`、`--expected-revision`、`--artifact-digest`、`--question-digest` 校验与单事务原子语义与使用 `--spec-id` 时 100% 一致。

#### 验收条件

| 验收编号 | 对应需求 | 前提与操作 | 可观察结果及不变项 | 验收方式 |
| --- | --- | --- | --- | --- |
| AC-05 按主稿路径定位 | FR-03、FR-04 | 在已登记主 Spec 的仓库内：① 用 `--source <主Spec相对路径>`（不传 `--root` 和 `--spec-id`）执行只读（`spec-status`、`recommend-status`、`lifecycle-status`、`lifecycle`、`request`、`spec-source`、`spec-checkout`）与写入（`spec-advance`、`respond`、`confirm-content`、`ledger-export`、`spec-edit --dry-run`）；<br>② 在子目录分别测试仓库根相对路径与子目录相对路径，以及同名双文件歧义反例；<br>③ 测试显式 `--root <monorepo子目录>`、已删除源文件用 `--source` 查 `spec-status`、已停用记录（`active: false`）用 `--source` 访问；<br>④ 反例测试：同时传 `--spec-id`（或 `lifecycle --spec`）与 `--source`；传 `../outside.md` 或仓内/仓外符号链接；传未登记路径。 | ① 全部读写命令结果与传 `--spec-id` 一致，stdout 为纯净 JSON 且携带 `dataDir` 与真实 `specId`；<br>② 显式 `--root` 不上溯父 Git 根，子目录同名双文件报 `INVALID_INPUT` 歧义；<br>③ 已删源文件仍可通过 `--source` 查出 `sourceHealth: missing`，停用记录报 `CONFLICT`；<br>④ 互斥/缺参报 `ARGUMENT`（退出码 `2`）、`..` 或任意符号链接报 `UNSAFE_PATH`、未登记路径报 `NOT_FOUND`（退出码 `1`）且绝不新建重复 Spec。 | 实测 |

### FR-04 全链路 `dataDir` 与实例身份回显

1. **CLI 输出统一透传 `dataDir` 且保护 stdout 纯净**：
   - FR-02 第 1 条所列全部依赖工作台数据目录的 CLI 命令（含 `query`、`project-list`、`snapshot`、`register`、`recovery-inventory`、`queue`、`delivery`、`mandates`、`mandate`、`verifier-credential`、`delivery-frozen`、`triage` 及 FR-03 全部 17 项单 Spec 命令），其 stdout JSON 输出对象统一携带 `dataDir`（规范化真实绝对路径）及 `databaseId`（工作台在线或可核对时）；
   - **严禁破坏既有 stdout JSON 契约**：由于省略 `--json` 时 `yss workbench <子命令>` 默认仍向 stdout 输出格式化 JSON，任何面向人类的额外提示（如“已自动命中运行中的自定义工作台 <dataDir>”）仅允许写入 **stderr**，不得污染 stdout。
2. **服务端续办接口始终补齐 `dataDir`**：
   - `requestMaterial`（`/api/specs/:id/request`）返回体**始终**包含真实 `dataDir`（规范化绝对路径）与 `databaseId`，并在其生成的纯文本 `text` 中始终包含：`项目根目录`、`主规格（sourcePath）`、`Spec ID` 与 `工作台数据目录（--data-dir）`（非默认目录时醒目标注需沿用该 `--data-dir`），彻底修复当前 `AgentRequest.dataDir` 恒为空的断点。
3. **DSH 只读会话最小暴露边界保持不变**：
   - 遵循 [views.ts](../../../workbench-node/src/transport/http/routes/views.ts) 既有安全策略，DSH 只读会话视图继续不向外暴露宿主机绝对 `dataDir`、`pid` 与 `databaseId`；上述 `dataDir` 透传仅面向具备本机工作台访问权的本机 CLI 与本机桌面/浏览器界面会话。

**共享验收**　[AC-05](#fr-03-全部现役单-spec-cli-命令支持---source----root-自然路径寻址全局查询支持---root)，[AC-07](#fr-05-工作台前端轻量-ui-展示与续办复制闭环)。

#### 验收条件

| 验收编号 | 对应需求 | 前提与操作 | 可观察结果及不变项 | 验收方式 |
| --- | --- | --- | --- | --- |
| AC-01 自选数据目录 | FR-04、FR-01、FR-02 | 启动自定义 `--data-dir /private/tmp/.../custom-wb` 的工作台并登记演示仓与多条 Spec，默认目录不运行且不含该记录。<br>① 在演示仓内执行不带 `--data-dir` 的 `yss workbench --if-running query --entity spec --json` 与 `yss workbench spec-status --spec-id <自定义库SpecID> --json`；<br>② 在仓库外执行不带 `--data-dir` 的 `yss workbench spec-status --spec-id <自定义库SpecID> --json`、`yss workbench spec-status --spec-id <不存在ID> --json` 与 `yss workbench instances --root <演示仓> --json`。 | ① 已存在记录的查询均自动命中 `custom-wb`，stdout JSON 显式包含 `dataDir = .../custom-wb` 与对应 `databaseId`；<br>② 未知 `specId` 返回 `NOT_FOUND`（`--if-running` 且默认库离线返回 `NOT_READY`），并在错误中附带 `custom-wb` 摘要与 `instances` 排查指引；<br>③ `instances --root <演示仓>` 准确列出 `dataDir`、`port`、`specCount`、`isDefault: false` 与 `matchesCurrentRepo: true`；<br>④ 默认目录未被冷启动。 | 实测 |

### FR-05 工作台前端轻量 UI 展示与续办复制闭环

1. **当前工作台 `dataDir` 常驻可见与跨平台一键复制**：
   - 在本机工作台界面现有位置（如侧栏底部/顶栏工作台身份徽标或设置摘要区，不新建复杂页面；DSH 只读会话按 FR-04 第 3 条不展示）清晰展示当前连接工作台的真实 `dataDir`（明确区分「默认目录」与「自定义目录」徽标），并提供一键复制按钮，复制按当前操作系统平台安全转义的 `--data-dir <路径>` 参数片段（兼容 macOS/Linux POSIX 引号与 Windows PowerShell/CMD 引号）。
2. **全部「复制给 Agent / 续办 / 复制 CLI」入口统一带齐定位信息**：
   - `ContentPanel`（复制已保存有效答复）、`AgentRequestPreview`（查看/复制完整 Agent 续办文本）、Spec 详情页其他「复制给 Agent」入口，以及 `DeliveryPanel`（复制 `delivery-frozen` CLI 取件命令），在具备本机 `dataDir` 上下文时统一补齐定位信息：
     - 续办类文案始终包含：`项目根目录`、`主规格（sourcePath）`、`Spec ID`、`工作台数据目录（--data-dir）`（非默认目录时醒目标注）；
     - CLI 命令类复制（如取件命令）在非默认目录时自动在 `yss workbench` 后附带 `--data-dir <平台转义路径>`。

#### 验收条件

| 验收编号 | 对应需求 | 前提与操作 | 可观察结果及不变项 | 验收方式 |
| --- | --- | --- | --- | --- |
| AC-07 数据目录贯通 | FR-05、FR-04 | 启动自定义 `--data-dir` 工作台并打开本机 Web/桌面 UI 查看一条含有效答复的 Spec（另对照 DSH 只读会话）：① 检查本机 UI 的 `dataDir` 展示与一键复制 `--data-dir` 片段；<br>② 点击「复制有效答复」「查看/复制 Agent 续办文本」及 `DeliveryPanel` 取件命令复制；<br>③ 调用 `/api/specs/:id/request` 核对 JSON 字段与 `text`；<br>④ 检查 DSH 只读会话响应。 | ① 本机 UI 清晰展示真实 `dataDir`（标注自定义目录）并可一键复制当前平台安全转义片段；<br>② 所有续办与取件复制文本均携带真实 `--data-dir` 与 `sourcePath`/`specId`/`projectRoot`；<br>③ `/api/specs/:id/request` 返回非空 `dataDir`、`databaseId` 并在 `text` 中包含 `--data-dir`；<br>④ DSH 只读会话仍隐藏本机 `dataDir`、`pid`、`databaseId`。 | 实测 |

### FR-06 `yss-spec-progress` 技能与多宿主非阻断 Hooks 联动

1. **技能指引升级（`yss-spec-progress`）**：
   - 模式 A/B/C 在未拿到 `--data-dir` 或遇到 `AMBIGUOUS_WORKBENCH` 时，优先执行 `yss workbench instances --root "<工程根目录>" --json` 定位本机运行中工作台；唯一命中当前仓时自动复用，多实例冲突时向用户列出候选目录与 Spec 数量请其确认，绝不自行写入另一份工作台。
   - 日常单 Spec 查询与同步优先采用 `--source <主Spec相对路径>`（配合 `--root`），减少手工抄写本地随机 `specId` 的出错面。
2. **多宿主非阻断 Hooks 联动（Claude Code / Codex / Antigravity / Pi）**：
   - 模板仓库的 `.agents/skills/yss-spec-progress/scripts/spec-hook.mjs`（位于 `yss-spec-project-template` 共享技能源）调用在线查询时显式传入 `--root <repoRoot>`（同步消除 Antigravity 在 `.agents/` 子目录运行时的工作目录偏差）并复用 CLI 的运行中实例发现能力（仍严格携带 `--if-running`，绝不冷启动）：
     - 本机唯一运行中非默认工作台已登记当前仓库时，即使终端未手动设置 `YSS_WORKBENCH_DATA_DIR`，`SessionStart`、`PostToolUse`、`Stop` 也能自动命中该运行中工作台，并在 `SessionStart` 摘要中标出当前命中的非默认 `dataDir`（紧凑展示）；
     - 遇到 `AMBIGUOUS_WORKBENCH`（例如默认库与测试库同时运行且均登记了当前仓库）时，Hook **严格区分于离线模式**，且全程保持 **fail-open（exit 0，不阻断）**：
       - `PostToolUse` 静默跳过在线刷新（绝不猜库写入）；
       - `SessionStart` 与 `Stop` 给出单行非阻断冲突提示（告知存在多个运行中工作台、可通过 `YSS_WORKBENCH_DATA_DIR` 或 `--data-dir` 指定目标），**不得**误报为「工作台未运行（离线模式）」。

#### 验收条件

| 验收编号 | 对应需求 | 前提与操作 | 可观察结果及不变项 | 验收方式 |
| --- | --- | --- | --- | --- |
| AC-08 真实宿主同步 | FR-06 | 在真实宿主（Pi / Codex / Antigravity）隔离测试仓中，**不设置** `YSS_WORKBENCH_DATA_DIR`：① 仅启动 1 个已登记该仓的自定义 `--data-dir` 工作台，执行编辑主 Spec H1 标题的会话；<br>② 再同时启动第 2 个也登记了该仓的工作台复测一次会话。 | ① 单实例命中时，`SessionStart` 注入在线摘要（含紧凑非默认 `dataDir` 标注）、`PostToolUse` 实时刷新该自定义库中的 Spec 标题、`Stop` 正常发出单次非阻断同步提醒；<br>② 双实例冲突时，三点 Hook 全程 `exit 0` fail-open 不阻断编辑或结束，`PostToolUse` 不误写任一库，`SessionStart` 与 `Stop` 均输出单行冲突指引且**不**误报为「工作台未运行（离线模式）」。 | 实测 |

## 业务范围与约束

### 已采纳业务决定

以下决定来源于 2026-12-09 会话三轮澄清（Q1–Q6）的用户显式确认：

| 题号 | 决策主题 | 已采纳结论 | 落点 |
| --- | --- | --- | --- |
| Q1 | Spec 身份策略 | 不往 Spec `.md` 头部写入唯一 ID；坚持「仓库 + `sourcePath` + `.yss/spec-ledger/` 改名链」单一身份体系，治本解决多工作台实例发现防串库与 CLI 自然路径寻址。 | 非目标、FR-01 至 FR-05 |
| Q2 | 未传 `--data-dir` 定位规则 | 显式优先（`--data-dir` > `YSS_WORKBENCH_DATA_DIR`），未指定时通过本机活跃运行实例索引按当前仓库/目标自动匹配；唯一命中即直连并回显 `dataDir`，多实例冲突时强制报错列候选，绝不静默写错库。 | FR-01、FR-02、AC-01 至 AC-04 |
| Q3 | CLI 自然路径寻址范围 | 全部现役单 Spec 读写 CLI 命令统一支持 `--source`（配合可选 `--root`，默认当前 Git 根）与 `--spec-id` 二选一互斥；返回值统一携带 `dataDir`。 | FR-03、FR-04、AC-05、AC-06 |
| Q4 | 交付方式 | 先在 `yss-cli/docs/spec/` 起草紧凑正式业务规格，经用户审阅确认后再进入编码实现。 | 当前文档定位 |
| Q5 | 未登记新仓遇非默认运行实例 | 未在任何运行中实例登记的新仓库执行会创建新记录的写入（如不带 `--refresh-only` 的 `register`）且本机存在非默认运行中工作台时，拒绝静默落盘并返回 `AMBIGUOUS_WORKBENCH` 列出默认目录与运行中自定义目录；不绑定仓库的全局纯只读命令在无仓库唯一归属且本机恰好唯一一个运行中实例在线时自动连接并回显 `dataDir`。 | FR-02、AC-03、AC-04 |
| Q6 | 前端 UI 范围 | 纳入轻量 UI 增强：界面可见当前工作台真实 `dataDir`（可一键复制），且全部「复制给 Agent / 续办」文本统一携带 `--data-dir` 与 `sourcePath`。 | FR-05、AC-07 |

### 核心概念与定位路由全景

```mermaid
flowchart TD
    Start["CLI / Hook 发起适用工作台子命令"] --> HasFlag{"是否显式传入 --data-dir?"}
    HasFlag -->|"是"| UseFlag["直连指定 dataDir（最高优先级）"]
    HasFlag -->|"否"| HasEnv{"是否设置 YSS_WORKBENCH_DATA_DIR?"}
    HasEnv -->|"是"| UseEnv["校验合法后直连环境变量 dataDir"]
    HasEnv -->|"否"| Scan["扫描本机活跃工作台索引并逐个核验存活与私有挑战"]
    Scan --> Scope{"命令目标绑定类型"}

    Scope -->|"显式传 --root / --source，或在 Git 仓执行只读查询"| MatchRepo["筛选已登记该仓库（只读含同 Home）的运行中实例"]
    MatchRepo -->|"唯一命中 1 个"| UseMatched["直连该实例并在返回中回显 dataDir"]
    MatchRepo -->|"命中 >= 2 个"| ErrAmb["阻断：AMBIGUOUS_WORKBENCH（列出全部候选）"]
    MatchRepo -->|"命中 0 个"| ZeroHit{"当前命令性质?"}
    ZeroHit -->|"新建写入（register 非 refresh-only）且存在非默认运行实例"| ErrAmbNew["阻断：AMBIGUOUS_WORKBENCH（列出默认目录与运行中自定义目录）"]
    ZeroHit -->|"全局只读（query / project-list / snapshot）且未显式限定 --root"| GlobalFallback["按无仓库归属全局只读规则判定"]
    ZeroHit -->|"其他（如 refresh-only / 单 Spec 读写 / 无非默认运行实例）"| UseDefault["退回默认目录（--if-running 时不冷启动）"]

    Scope -->|"仅绑定 --spec-id / --spec"| MatchSpec["筛选包含该 specId 的运行中实例"]
    MatchSpec -->|"唯一命中 1 个"| UseMatched
    MatchSpec -->|"命中 >= 2 个"| ErrAmb
    MatchSpec -->|"命中 0 个"| UseDefaultHint["退回默认目录（离线或未命中时附带其他运行实例提示）"]

    Scope -->|"仓库外全局纯只读（query / project-list / snapshot）"| GlobalFallback
    GlobalFallback -->|"本机运行中实例 == 1 个"| UseMatched
    GlobalFallback -->|"本机运行中实例 >= 2 个"| ErrAmb
    GlobalFallback -->|"本机运行中实例 == 0 个"| UseDefault
```

| 概念 | 业务含义与边界 | 隐私与安全约束 |
| --- | --- | --- |
| **工作台数据目录（`dataDir`）** | 单个本机工作台 SQLite、快照与私有运行会话的根目录；规范化为真实绝对路径（`realpath`）后唯一标识一个工作台库实例。 | 不写入仓库 `.yss/spec-ledger/` 或 Spec 正文；仅存在于本机操作、CLI 返回、本机运行索引与面向当前用户的本机续办文案中；DSH 只读会话维持隐藏。 |
| **本机活跃实例索引** | 当前操作系统用户私有目录下记录本机正在运行工作台实例的轻量索引（按 `dataDir` 归并，仅保存 `dataDir`、`databaseId`、`pid`、回环端口、启动时间、是否默认目录、启动来源类型）。 | **严禁**存入任何会话密钥、Cookie、认证 Token、项目路径清单或 Spec 业务内容；索引目录与条目文件仅限当前用户读写（Unix `0700`/`0600`，Windows 同等私有 ACL），拒绝符号链接越界；发现端必须独立走目标 `dataDir` 私有会话文件与回环挑战校验真实身份后方可查询动态统计或连接。 |
| **自然路径寻址键（`root` + `source`）** | 工程真实根目录绝对路径与仓库内主 Spec 安全相对路径（POSIX `/` 分隔）；与既有 `register` 及 `.yss/spec-ledger/` 保持同一自然身份。 | 拒绝任何 `..` 路径段、`.git` 路径段与任何符号链接（仓内仓外一并拒绝）；仅用于定位**已登记**记录，绝不静默新建或改名。 |

### 状态与异常结果表达

| 场景 | 触发条件 | CLI / Hook 必须产生的可观察结果 | 不变项 |
| --- | --- | --- | --- |
| **唯一命中运行中自定义工作台** | 未传 `--data-dir` 与 `YSS_WORKBENCH_DATA_DIR`；仅 1 个自定义工作台在线且已登记当前仓（或持有目标 `specId`） | 自动连接该工作台完成读/写，stdout JSON 显式携带该自定义 `dataDir` 与 `databaseId`；Hook 正常刷新并提醒 | 不冷启动默认目录，不创建第二份记录 |
| **多运行中工作台命中同一仓** | 默认库与自定义测试库同时在线，且都登记了当前仓；用户执行未传 `--data-dir` 的 CLI 或 Hook | CLI 返回 `AMBIGUOUS_WORKBENCH`（退出码 `1`，含结构化候选列表）；Hook fail-open（`exit 0`）不写入并输出单行冲突提示（不误报离线） | 两份 SQLite 均零写入、零串库 |
| **新仓新建写入遇非默认运行工作台** | 当前仓未在任何运行中实例登记，本机存在 1 个非默认运行中工作台；用户执行未传 `--data-dir` 的 `register`（非 `--refresh-only`） | CLI 返回 `AMBIGUOUS_WORKBENCH`，同时列出默认目录与运行中自定义目录要求显式 `--data-dir` | 不误写入 `/tmp` 测试库，也不静默写进默认库 |
| **未登记新仓触发 `register --refresh-only`** | 本机开着无关项目 B 的自定义工作台，用户在未登记仓 C 编辑主 Spec 触发 `PostToolUse` | 按默认目录非新建处理（默认库离线返回 `NOT_READY`，在线返回 `registered: false`），不因无关测试库误报 `AMBIGUOUS_WORKBENCH` | 任一工作台均零新建记录 |
| **全局纯只读遇唯一在线实例** | 仓库外（或未登记仓内不带 `--root`）执行 `query` / `project-list` / `snapshot`；本机仅有 1 个自定义工作台在线 | 自动连接该唯一运行实例返回其 21 条 Spec，并显式输出该 `dataDir` | 不冷启动默认目录 |
| **不同仓库分属两个在线工作台** | 默认库在线（仅登记 `repo-A`），自定义库 B 在线（仅登记 `repo-B`）；在 `repo-B` 内或传 `--root repo-B` 执行 `query` | 按 `repo-B` 唯一命中自定义库 B 并回显 `dataDir = B`；在仓库外无归属执行 `query` 则报 `AMBIGUOUS_WORKBENCH` | 不被无关 `repo-A` 工作台打断 |
| **`--source` 定位未登记主 Spec** | 执行 `spec-status --source docs/spec/new/new-spec.md` 且目标库未登记该路径 | 返回 `NOT_FOUND`（退出码 `1`）并提示先 `register` 或核对改名（若其他运行中实例命中该路径则附带提示其 `dataDir`） | 绝不自动建档或制造重复 Spec |
| **僵尸条目与瞬时超时** | 进程被 `SIGKILL` 强杀留有过期条目，或另一健康实例短暂高负载超时 | 确认失活/拒绝连接/身份不符的条目自动清理；短暂超时条目跳过不误删 | 不阻塞其他健康工作台发现与连接 |

### 业务质量约束

- **零正文侵入**：全流程不修改任何 Spec `.md` 正文或 `yss-spec` 元数据格式，不触发存量已确认 Spec 的 `artifactDigest` 失效。
- **零凭据泄露与权限最小化**：本机活跃实例索引不存放任何密钥/Token/项目敏感内容；严格私有权限与无符号链接校验，发现后仍必须经由各 `dataDir` 私有会话文件完成回环身份挑战；DSH 只读会话继续隐藏 `dataDir`。
- **严格防串库与非冷启动**：任何存在目标歧义的写操作一律阻断（`AMBIGUOUS_WORKBENCH`），绝不静默回退写入另一份工作台；`instances`、`--if-running` 与全部 Hook 绝不冷启动离线工作台进程。
- **兼容性与显式变更声明**：显式传入 `--data-dir`、使用既有 `--spec-id` 及既有 stdout JSON 输出格式均保持向后兼容；本次新增外层错误码 `AMBIGUOUS_WORKBENCH`（退出码 `1`）与 `NOT_FOUND`（退出码 `1`，将此前未知 `--spec-id` 折叠为 `INVALID_INPUT` 的情形细化为明确 `NOT_FOUND`，便于脚本与技能区分“参数语法错误”与“目标记录未找到”），参数互斥/缺失维持 `ARGUMENT`（退出码 `2`）。
