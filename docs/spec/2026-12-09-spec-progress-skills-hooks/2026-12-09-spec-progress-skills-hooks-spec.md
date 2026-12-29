# Spec 进度查询、状态自动推进技能与多宿主可选钩子

<!-- yss-spec
{
  "schemaVersion": 1,
  "scope": "双仓协同打通 YSS CLI 3.25.x Node 工作台侧 Spec 统一只读查询、分层状态推进与显式人工决定写入入口，在模板仓新增三 Profile 默认预装的统一轻量日常技能（拟名 yss-spec-progress）并对齐既有工作台进度指引，同时修订模板钩子治理口径以提供面向 Claude Code、Codex 与 Antigravity 的三点非阻断可选钩子（SessionStart / PostToolUse / Stop）及零冲突防泄露分发边界",
  "contentStatus": "ready",
  "resources": [],
  "questions": []
}
-->

## 背景与目标

2026-12-09 · 业务规格就绪稿（已完成 Q1–Q7 两轮澄清、独立只读正文初审与定点复查放行，待用户确认）

### 问题与目标

#### 现状问题（已核实事实）

在 `yss-cli 3.25.x` 切换为随包 Node.js 工作台并退役旧 Rust 本地服务端（`W2-DEF-01`）后，终端与多宿主编码 Agent 在日常推进和查询 Spec 进程时存在四类实际断层：

1. **CLI 3.25.2 路由断层与文档失配**：`yss 3.25.2` 正式版将非 `team` 工作台命令统一转入 Node.js 运行时，但仅接线了 `snapshot`、`project-list`、`register`、`spec-status` 等有限命令；`query`、`lifecycle`、`lifecycle-status`、`recommend-status`、`request`、`confirm-content`、`respond` 等均直接返回 `NOT_READY（该命令尚未迁移到 Node.js 工作台候选）`。同时 `register` 对已登记路径仅返回未变化且不刷新变更后的标题/索引元信息，而对未命中路径直接新建独立 Spec。Node 服务端已具备 `POST /api/work-items`（FR-03 三级进度投影）、`GET /api/specs/:id/lifecycle`、`POST /api/commands`（个人阶段/工作态、内容确认、问题答复与账本操作）等底层能力。`yss-cli/docs/cli-help.md` 以及模板仓的 `workbench-progress.md` 与 `yss-spec-autopilot` 仍引导 Agent 调用上述报 `NOT_READY` 或已退役的旧命令。
2. **缺少日常轻量「Spec 查询 + 客观状态推进」技能入口**：现有 `yss-spec-autopilot` 定位为显式触发的重型长程自治研发与验收闭环，不适用于“快速查看当前工程所有 Spec 卡点/待确认项”或“基于刚完成的工作同步推进阶段状态”的高频日常操作；`backend` 与 `frontend` 研发仓也缺少默认预装的统一进度查询与上报入口。
3. **缺少可控、低摩擦的多宿主生命周期感知钩子**：日常编码或修订 Spec 时，Agent 容易遗漏刷新登记、写坏 &lt;!-- yss-spec {JSON} --&gt; 元数据、在会话开始时不知道当前工程活跃 Spec 的待确认/冲突状态，或在回合收尾遗忘同步阶段进度。同时，既有模板规定禁止自动钩子，`yss init/attach/sync` 对文件做整文件校验而不做 JSON 合并，且现行 `bundle-profile.json` 未显式排除宿主配置文件，维护者本地测试时容易造成配置文件泄露进 Bundle 引发下游 `CONFLICT`。
4. **Hook 同步调用的延迟风险**：本机实测 `yss workbench snapshot --json` 即使在工作台已常驻时单次仍耗时约 4.7 秒（每次均全量校验内嵌运行时文件摘要，离线时还会拉起并销毁临时 Node 服务），而 Claude Code、Codex、Antigravity 的 Hook 均同步执行，若不区分非冷启动快路径与本地离线降级，会直接拖慢日常编辑与对话体验。

#### 业务目标

- **打通 3.25.x 真实可用的 Spec 查询与分层状态推进 CLI**：在遵循 `W2-DEF-01` 与三层真相源边界的前提下，消除 `yss-cli` Node 侧查询与状态推进断层，使单机个人工作流与 Team Server 团队协作均有一致、可回读、幂等且带防呆校验的 CLI 入口。
- **建立日常轻量技能与重型自治技能的清晰分工**：新增三 Profile 默认预装的统一轻量日常技能（拟名 `yss-spec-progress`），承接只读查询、客观状态同步与可选 Hook 引导；收口双仓过时命令文档与 `yss-spec-autopilot` 的单机/团队双模承接。
- **落地非阻断、可选启用、零冲突且防泄露的多宿主 Hooks**：在守住“无强制门禁、不自动确认、不自动 Git 提交、不造重复 Spec”红线的前提下，为 Claude Code、Codex、Antigravity 提供 `SessionStart` / `PostToolUse` / `Stop` 三点精准感知与同步能力，离线可降级、异常必放行、升级无冲突。

## 需求与验收

> 这份稿记录 2026-12-09 的进度方案。仅按当时的命令、技能和宿主版本复核原行为。现行版本以[命令说明](../../cli-help.md)和工程实际启用的保存同步为准。旧流程、问题答复、状态建议和轮次上报已停用，不据本稿恢复旧入口、默认安装或自动推进。 [原验收编号对照](#原验收编号对照)。

本次范围涉及终端 CLI、技能文档与宿主非阻断钩子，**无需独立界面原型**（沿用现有终端与工作台界面）。分别核对成功、拒绝、边界、降级与恢复。

### FR-01 `yss-cli` Node 侧 Spec 统一只读查询与推荐

1. **解除 Node 运行时只读查询断层**：在正式发行版（随包 Node.js 工作台启用）下，下列只读查询能力均须可用并返回统一 JSON 信封，不得再返回 `NOT_READY（该命令尚未迁移到 Node.js 工作台候选）`：
   - **多维筛选查询（`query --entity spec`）**：支持按关键词、工程、Spec 标识、阶段、工作状态、启用状态、包含终态、内容状态、提醒类型、需重新确认及关注项筛选，并严格区分双口径：
     - `--progress-basis effective`：严格遵循 [2026-12-09 规格 FR-03](../2026-12-09-spec-state-sync-and-ledger/2026-12-09-spec-state-sync-and-ledger-spec.md) 三级优先投影（团队轮次 > 本地历史只读归档 > 未设本轮目标；仅来源异常、团队无缓存失败或归档损坏时为「待核实」），**绝不**将本机个人阶段标记混入 `effective` 结果；
     - `--progress-basis personal`：按本机个人 `stage`/`status` 与八阶段记录筛选。
     - 旧单机任务实体查询（`query --entity task`）与旧单机关联影响分析（`impact`）不在本期 Node 迁移范围，调用时须返回明确范围/退役提示，不得静默返回伪空结果。
   - **单 Spec 综合状态（`spec-status`）**：返回登记身份、来源健康、内容状态（含存量 `specMaterialReview` 读时恢复标识与 `historyUnavailable` 重签提示）、问题列表、材料变更、账本健康摘要（待落盘计数 `pendingFlushCount`、单文件异常、改名歧义、并发冲突与篡改隔离），并**分字段明确区分**「有效进度投影（`effective`）」与「本机个人态（`personal`：关注阶段、工作状态、八阶段记录、`nextAction`、`blocker`）」。
   - **生命周期与历史只读视图（`lifecycle` / `lifecycle-status` / `lifecycle-issue` 只读模式）**：只读返回当前有效进度来源（团队轮次或本地历史只读归档）、个人八阶段记录与历史归档验收覆盖；对无 `--input` 的 `lifecycle-issue` 保持只读查阅既有本机工单轮次记录。
   - **下一步行动推荐（`recommend-status`）**：只读输出当前观察状态与确定性推荐下一步动作，当多项提醒或状态同时存在时严格遵循以下**确定性优先级**：
     1. 登记停用 / 来源不可读 / 主 Spec 元数据语法或约束错误（`restoreRegistration` / `checkSource` / `reviewContent`）；
     2. 账本同 ID 篡改隔离 / 改名歧义 / 问题离线并发冲突 `needsReview`（`reviewEvidence`：先人工核查或裁决冲突）；
     3. 阻塞型未决问题（`open` / 未排除范围的 `deferred`）或问题答复待回写（`pendingWriteback`）（`reviewContent`）；
     4. 内容就绪待用户确认（`ready`）、`needsReconfirmation` 或存量 `specMaterialReview` 基线不可核对开放重签（`awaitingUserConfirm`：明示需用户本人确认，绝不自动确认）；
     5. 存在本机账本待落盘事件（`retryLedgerFlush`：提示重试落盘后再提交 Git）；
     6. 已关联在办团队轮次：按团队轮次实际状态提示处理退回/阻塞（`resolveBlocker`）、继续推进剩余步骤（`continue`）或已结案完成（`complete`）；
     7. 无在办团队轮次：优先参考本地历史归档状态（已人工验收完成的归档保持完成提示；未结案按现态提示），否则按本机个人阶段推进现状给出下一步建议（`continue` / `complete` / `startPersonalProgress`）。
   - **续办上下文读取（`request`）**：只读返回供 Agent 或人员接续的当前 Spec 文本上下文、采用摘要、未决与待回写问题清单（含未落盘账本醒目警示）。
2. **只读零副作用与异常处理不变量**：所有只读查询命令严禁创建或修改项目登记、Spec 状态、远程工单或账本文件；未知/未登记 Spec ID 必须返回明确错误；已登记 Spec 源文件缺失或不可读时保留登记记录并返回明确来源诊断，不得崩溃或丢失历史。
3. **在线复用与非冷启动快路径约束**：
   - 当本机已存在已核验的运行中工作台服务时，CLI 查询直接附着复用，不重复拉起额外实例；
   - CLI 须为 Hook 与脚本场景提供明确的**非冷启动模式**：仅探测并复用当前已在线的已核验工作台服务（避免每次触发全量随包运行时解包与逐文件全量校验），当工作台未运行时立即返回明确未在线信号或执行纯本地仓库元数据 + `.yss/spec-ledger/` 只读解析，**绝不**拉起临时 Node 工作台服务。

#### 验收条件

| 验收编号 | 对应需求 | 前提与操作 | 可观察结果及不变项 | 验收方式 |
| --- | --- | --- | --- | --- |
| AC-01 在线命令和本地服务 | FR-01 | 已安装含随包 Node 工作台的 `yss-cli`，准备 4 条已登记 Spec：A（关联有效团队轮次）、B（无团队轮次但含本地历史只读归档）、C（无团队轮次且无归档，含本机个人 `doing` 标记、未决问题与待落盘账本）、D（源文件已删除，来源缺失）；另备一个未知 Spec ID 及工作台未运行态。<br>① 在线执行 `query --entity spec`（分别测 `--progress-basis effective` 与 `personal`）、`spec-status`、`lifecycle`、`lifecycle-status`、`recommend-status`、`request`、`lifecycle-issue`（无 `--input` 只读）；<br>② 测 `query --entity task`、`impact`、未知 Spec ID 与缺失源文件 D；<br>③ 停止工作台后以非冷启动模式执行只读查询；<br>④ 核对查询前后数据库修订号与工作树。 | ① 全部现役只读查询均返回统一 JSON 信封，**不再报 `NOT_READY`**；<br>② `effective` 严守三层投影（C 不因个人 `doing` 混入 `effective`），`personal` 可筛选 C 的个人标记，`spec-status` 分字段展示 `effective` 与 `personal` 且含账本摘要；<br>③ `recommend-status` 按 FR-01 确定性优先级排序；<br>④ `--entity task`/`impact` 返回明确范围/退役提示，未知 ID 报错，D 保留登记并报来源缺失诊断；<br>⑤ 非冷启动模式离线时**未拉起**临时 Node 进程，直接返回未在线信号或纯本地解析结果；<br>⑥ 数据库修订号与工作树零变化。 | 实测 |

### FR-02 `yss-cli` 分层 Spec 状态推进与显式人工决定写入

在原版支持范围内，个人记录与团队主进度分开保存。涉及答复、确认或导出时核对决定人和版本，重试复用原记录。没有授权时不得代为确认或签收。

[查看完整规则与例外](#细则--yss-cli-分层-spec-状态推进与显式人工决定写入)。

#### 验收条件

| 验收编号 | 对应需求 | 前提与操作 | 可观察结果及不变项 | 验收方式 | 验证范围 |
| --- | --- | --- | --- | --- | --- |
| AC-02 单机登记刷新 | FR-02 | 原版单机未接 Team Server，修改已登记主稿标题后用 `register` 刷新。 | 沿用原 `specId`，标题与索引元信息同步更新。 | 实测 | 真实服务 |
| AC-03 团队进度回读 | FR-02 | 原版已有在办团队轮次，A 有查看及上报权。在线查询并上报带实测观察的 `doing` 和 `done`，再次读取。 | 共享主进度始终来源于团队轮次。上报结果可回读，满足 `autoClose` 时仅按服务端规则结案。 | 实测 | 真实服务 |
| AC-SPG-01 个人态回读 | FR-02 | 在支持该版个人态的环境中更新关注阶段、状态、具体阶段、下一步和阻塞说明，分别回读 `spec-status` 与 `lifecycle`。 | 两处均按写入内容显示，并明确属于本机个人态。 | 实测 | 真实服务 |
| AC-SPG-02 阻塞与跳过说明 | FR-02 | 分别提交无 `blocker` 的阻塞状态，以及无 `note` 的阻塞或跳过阶段。 | 缺少对应说明时拒绝保存，原记录保持不变。 | 实测 | 真实服务 |
| AC-SPG-03 重试与冲突 | FR-02 | 重复提交同一 `requestId` 和载荷，再更换载荷或使用过期修订号。 | 相同重试只生效一次。异载荷冲突及过期修订被拒，均不覆盖原态。 | 实测 | 真实服务 |
| AC-SPG-06 离线补交 | FR-02 | AC-03 的上报人 A 断网时用原版 `--save-only` 暂存，恢复联网后提交并查回执。 | 离线记录不冒充已提交。补交后可查到对应的团队回执。 | 实测 | 真实服务 |
| AC-SPG-09 个人和团队分离 | FR-02、FR-06 | 同一 Spec 已有在办团队轮次，再按原版保存个人态。 | 仅保存私有记录，明确提醒存在团队轮次，团队主进度不变。 | 实测 | 真实服务 |
| AC-SPG-10 决定与正文对齐 | FR-02 | 在原版就绪稿上按授权答复、延期并裁决 `needsReview`，先保持正文未同步，再对齐 `appliedDecisionId` 并核清阻塞后确认。 | 裁决待回写时为 `pendingWriteback`。对齐后的原决定和确认可从 `.yss/spec-ledger/` 回读，未暂存、提交或推送 Git。 | 实测 | 真实服务 |
| AC-SPG-11 落盘重试 | FR-02 | 将原版账本目录设为只读并记录决定，恢复可写后重试落盘。 | 先标记待落盘，再用原事件 ID 幂等保存，不产生重复决定。 | 实测 | 真实服务 |
| AC-SPG-12 导出适用版本 | FR-02 | 分别对纯本机已确认匹配记录重复导出两次，以及对 `frozenLegacyConfirmed` 失配记录请求导出。 | 匹配记录输出一致，不重复追加。冻结失配记录拒绝导出。 | 实测 | 真实服务 |
| AC-SPG-13 存量记录重签 | FR-02 | 原主稿就绪且无阻塞，历史 `specMaterialReview` 带非空 `bindings`。依授权按原版重签。 | 新记录回到 `confirmed`，旧异常记录作为被替代版本归档。 | 实测 | 真实服务 |

### FR-03 统一轻量日常技能（`yss-spec-progress`）与现有技能分工及分发

原版日常技能帮助规格、后端和前端工程查到对应主稿，说明进度来源和下一步。查阅不启动编码或长程执行，没有关联时说明原因，未决事项只暂停相关操作。

[查看完整规则与例外](#细则--统一轻量日常技能yss-spec-progress与现有技能分工及分发)。

#### 验收条件

| 验收编号 | 对应需求 | 前提与操作 | 可观察结果及不变项 | 验收方式 |
| --- | --- | --- | --- | --- |
| AC-05 角色技能默认集合 | FR-03 | 核对原方案下 spec、backend、frontend 的初始化与同步清单，以及 .agents、.claude、.workbuddy 三处技能副本。 | 仅在原方案对应版本中核对 `yss-spec-progress` 的默认预装与副本字节一致性。 | 实测 |
| AC-SPG-16 纯查询定位 | FR-03 | 三类工程分别查询，后端已关联主稿，前端分别有关联和无关联。 | 已关联的工程指向原 Spec，无关联时解释原因。查询不写入也不启动编码。 | 实测 |
| AC-SPG-17 进度来源选择 | FR-03 | 在原方案中分别对在办团队轮次和单机工程请求同步当前阶段。 | 有团队轮次时按原团队上报路径处理。单机只更新个人态并提示待用户确认的事项。 | 实测 |
| AC-SPG-19 长程技能不误触 | FR-03、FR-06 | 核对原版 `yss-spec-autopilot` 声明及 `openai.yaml`，分别做日常查询和进度操作。 | `disable-model-invocation: true` 与宿主声明一致，日常操作不隐式启动长程技能。单机及团队指引不包含当时已退役的命令。 | 实测 |
| AC-SPG-26 双仓资料一致 | FR-03 | 对照原版 CLI 帮助、模板及后端入口、README、Git 流程、进度说明、长程技能和入口技能计数。 | 资料与对应版本的命令和分发集合一致，不推荐该版本已退役或不可用的命令。 | 实测 |

### FR-04 模板钩子治理口径修订与多宿主可选分发防泄露边界

1. **治理口径修订**：更新模板仓 `AGENTS.md`、`profiles/backend/AGENTS.md`、`README.md` 及 `.template-spec/process/git-workflow.md` 中相关表述：
   - **继续严格保留**：不设置统一开工/交付阶段门禁、不设置 Git 提交钩子或 CI 强制门禁、不新增安装包装脚本或常驻测试套件、不自动替用户确认或提交推送；
   - **明确允许**：在技能目录内提供**非阻断、可选启用（Opt-in）的宿主生命周期同步钩子**，用于主 Spec 元数据诊断、在线已登记索引刷新、状态上下文注入与未同步提醒。
2. **三宿主适配范围与能力差异说明**：同时提供以下三类宿主的原生 Hook 协议适配，并在技能文档中如实标注各宿主实测能力边界，不虚构未支持事件：
   - **Claude Code**：`.claude/settings.json` 的 `hooks` 字段（`SessionStart`、`PostToolUse` 匹配文件编辑工具、`Stop`）；
   - **Codex**：`.codex/hooks.json`（`SessionStart`、`PostToolUse`、`Stop`；须明确说明项目级 Hook 需信任仓库并经 `/hooks` 或客户端设置显式信任后生效，且当某版本或通过 Shell 写入未触发结构化 `PostToolUse` 时由 `Stop` 兜底校验与提醒）；
   - **Antigravity**：`.agents/hooks.json`（严格遵守 camelCase protojson 契约与 `SessionStart`、`PostToolUse` 匹配文件编辑工具、`Stop` 输入输出结构）。
3. **零冲突分发、打包防泄露与安全增量启停**：
   - Hook 确定性执行脚本及各宿主配置模板/片段**全部存放于受管技能目录内**（`.agents/skills/yss-spec-progress/` 下），随 `yss init/attach/sync` 跨三 Profile 自动分发与升级；
   - **打包源头硬排除**：三份 `bundle-profile.json` 的 `excludePaths`（并核对模板仓 `.gitignore`）必须显式排除 `.claude/settings.json`、`.claude/settings.local.json`、`.codex/hooks.json`、`.agents/hooks.json`，确保即便维护者在模板仓本地启用或测试 Hook 后构建 `assets/bundle.tar.gz`，上述宿主配置文件也绝不会被扫入 Bundle 导致下游工程 `CONFLICT`；
   - **安全增量合并与卸载**：启用时仅按明确命名/标识（如 `yss-spec-progress`）增量写入受管条目并**严格保留**用户原有的其他 hooks、permissions 与无关配置；重复执行启用保持幂等、不制造重复条目；若目标宿主 JSON 文件已存在但语法损坏，**必须拒绝覆写**并原样保留原文件且报告精确解析位置；卸载时仅移除对应受管条目，无损保留其余配置。

#### 验收条件

| 验收编号 | 对应需求 | 前提与操作 | 可观察结果及不变项 | 验收方式 |
| --- | --- | --- | --- | --- |
| AC-06 既有自定义钩子 | FR-04 | 已有工程预置自定义 `.claude/settings.json`（含既有 `permissions` 与自定义 hook）、`.codex/hooks.json` 与 `.agents/hooks.json`；另备一个语法损坏的宿主配置文件与模板仓本地启用了 Hook 的构建现场。<br>① 在模板仓本地留存三宿主配置文件的情况下构建 `assets/bundle.tar.gz` 并检查 manifest；<br>② 对预置自定义配置的工程执行 `yss attach` / `yss sync`；<br>③ 按技能引导对三宿主增量启用（对 Codex 按指引记录信任前提），再重复执行一次启用；<br>④ 对损坏 JSON 配置文件尝试启用；<br>⑤ 再次 `yss sync` 模拟升级脚本，最后执行卸载。 | ① 构建出的 Bundle manifest **完全不含** `.claude/settings.json`、`.claude/settings.local.json`、`.codex/hooks.json`、`.agents/hooks.json`；<br>② `attach`/`sync` 全程**零 `CONFLICT`**，用户原配置字节不变；<br>③ 增量启用保留用户既有配置，重复启用幂等不造重复条目；<br>④ 损坏 JSON 被拒绝覆写并原样保留原文件且报解析位置；<br>⑤ 升级只更新技能目录内脚本，卸载仅移除受管条目、原配置无损。 | 实测 |
| AC-SPG-24 工程路径限制 | FR-04、FR-05 | 在非 Git 目录或收到越出工程范围的普通路径与符号链接时触发钩子。 | 不访问范围外的内容或写入其他工程，也不阻断宿主。 | 实测 |
| AC-SPG-25 日志脱敏 | FR-04 | 用无真实秘密的团队配置样例触发三个时点，检查输出和日志。 | 不泄露本机鉴权信息或团队令牌。 | 实测 |

### FR-05 三点非阻断 Hook 行为契约与安全降级

| 触发事件 | 触发条件与精确过滤规则 | 允许执行动作 | 禁止动作与失败降级 |
| --- | --- | --- | --- |
| **`SessionStart`** | 每次新会话启动触发一次 | ① 通过非冷启动快路径检查工作台是否已在线：在线时复用已核验服务读取当前仓（含跨仓已登记工程/Home 关联）活跃 Spec 摘要；离线时直接降级扫描本地 `docs/spec/**` 的 &lt;!-- yss-spec --&gt; 与 `.yss/spec-ledger/`（无本地 `docs/spec/` 且无法在线关联时静默退出）；② 仅当存在活跃 Spec 或待办（草稿/新版待确认/未决或冲突问题/待回写/账本异常或待落盘）时注入紧凑上下文摘要，并标明来源（在线工作台 / 本地仓库降级）；③ 记录本会话初始工作树基线快照，供 `Stop` 区分既有脏文件与本轮改动 | **严禁**冷启动 Node 工作台服务或触发全量运行时解包校验；**严禁**写入任何仓库/工作台业务状态；**严禁**在无 Spec 且无关联工程的仓库注入冗余噪音；异常或超时静默放行 |
| **`PostToolUse`** | 仅当宿主载荷能解析出位于当前仓内的 `.md`/`.markdown` 文件路径时继续；非 Markdown 文件或路径不在仓内立即 0 开销放行。进一步区分：① **主 Spec 文件**（含 &lt;!-- yss-spec 块，或位于 `docs/spec/**` 的 `*-spec.md` / `spec.md`）；② **附属文档**（如 `*-interaction.md`、`*-design.md`）；③ 普通说明文档（如 `docs/spec/README.md`，无元数据块直接放行） | ① **命中主 Spec**：本地快速校验 &lt;!-- yss-spec {JSON} --&gt; 语法、schema 版本、必填字段、合法枚举及参考资料约束（主 Spec 自身不可标 `reference`、`web` 未标参考资料提醒确认受阻），有错时输出非阻断定位诊断；元数据合法且工作台在线时，仅对**已在工作台登记的原路径**执行非冷启动索引刷新（更新标题/摘要缓存），对首次出现的未登记新路径（可能是新建或主 Spec 改名）仅输出非阻断提示引导通过技能核对登记或按改名规则处理；② **命中附属交互/设计文档**：绝不校验主 Spec 元数据、绝不以该路径独立登记，仅在工作台在线且能唯一匹配同目录已登记主 Spec 时刷新主 Spec 索引，否则静默放行 | **严禁**返回硬阻断退出码或拒绝编辑保存；**严禁**将 `*-interaction.md`、`docs/spec/README.md` 或疑似改名新路径自动登记为新 Spec 制造重复记录；工作台离线时**严禁**冷启动服务，仅做本地校验后静默放行；无法从载荷取得路径（如 Shell 重定向或未覆盖 `apply_patch` 的 Codex 版本）时交由 `Stop` 兜底校验，不在此处全盘扫描 |
| **`Stop`** | 仅当本轮正常收尾（若宿主传入 `stop_hook_active` / `continuationActive` 为真则立即静默跳过防循环）且**本轮实际新增改动**命中以下任一条件时触发（与 `SessionStart` 初始基线或本轮工具触达记录比对，**排除会话前既有未提交脏文件**，并**排除 `.yss/spec-ledger/**` 账本文件自身的新增**）：① 改动了主 Spec / 关联文档；② 当前仓已关联活跃 Spec（本地仓或在线关联的 `backend`/`frontend` 仓）且改动了工程源码 | ① 若本轮通过 Shell 或未覆盖 `PostToolUse` 的方式修改了主 Spec，先补做本地 &lt;!-- yss-spec --&gt; 元数据校验并在有错时给出非阻断提示；② **工作台在线时**：结合工作台最近登记/更新、本机账本 `pendingFlushCount`、以及团队 CLI 最近受理/暂存记录（或本会话同步记录）核对是否已同步，仅在确有未同步改动或待落盘账本时输出单次简短同步建议；③ **工作台离线时**：仅基于本地 Spec 改动与元数据事实输出最小提示，并明示“工作台未运行，未核对登记态与待落盘账本”；无本轮相关改动、无关联 Spec 或已同步时静默退出 | **严禁**阻断会话停止（不返回 `continue`/`block` 或阻断退出码）；**严禁**拉起 `yss-spec-autopilot` 续跑；**严禁**凭文件路径猜测自动写入阶段 `doing`/`done` 或业务结论；无本地 Spec 且未关联任何工作台/Home Spec 的仓一律静默退出 |

**跨三点统一约束**：
1. **统一开关与覆盖变量**：约定以环境变量 `YSS_SPEC_HOOK=off` 作为一键关闭开关（置为 `off` 后三点 Hook 均在入口零副作用静默退出），以 `YSS_BIN` 作为显式指定 `yss` 二进制路径的可选覆盖变量。
2. **严格 fail-open 与安全边界**：`yss` 缺失、旧版 CLI 不支持新参数、工作台离线、账本含个别损坏文件、非 Git 目录、跨平台路径差异或执行超时，一律温和降级或静默放行，绝不阻断宿主正常操作；严格拒绝处理仓外路径、`../` 越界与符号链接逃逸；严禁在 Hook 输出、日志或临时缓存中回显认证令牌、Token 或本机私密凭据。

**共享验收**　[AC-SPG-24](#fr-04-模板钩子治理口径修订与多宿主可选分发防泄露边界)。

#### 验收条件

| 验收编号 | 对应需求 | 前提与操作 | 可观察结果及不变项 | 验收方式 |
| --- | --- | --- | --- | --- |
| AC-07 三宿主会话启动 | FR-05 | 准备 4 类场景：① 有活跃 Spec（含待确认/冲突与 `.yss/spec-ledger/`），工作台**未运行**；<br>② 同工程工作台**已在线**；<br>③ 已在线关联 Spec 的 `backend` 仓（无本地 `docs/spec/`）；<br>④ 无本地 Spec 且无任何关联的普通工程。<br>分别在三宿主启动新会话触发 `SessionStart` Hook，观察注入内容、是否拉起工作台进程及超时行为。 | ① 场景①**未触发**全量运行时解包校验或临时 Node 进程启动，在有界超时内直接读取本地元数据与账本并注入紧凑摘要（明示离线降级）；<br>② 场景②③复用在线工作台注入含工作台/团队摘要；<br>③ 场景④静默退出、零冗余噪音。 | 实测 |
| AC-08 编辑后按需同步 | FR-05 | 已启用 Hook 的工程（分别测工作台在线与离线，并按 Claude Code / Antigravity / Codex 分别核验）。<br>① 编辑普通非 Markdown 源码与无元数据的 `docs/spec/README.md`；<br>② 编辑已登记主 Spec 同目录的 `*-interaction.md`；<br>③ 编辑主 Spec 写入损坏 &lt;!-- yss-spec --&gt; JSON 或非法 `usage`；<br>④ 修正为合法元数据并保存已登记主 Spec（在线与离线各测）；<br>⑤ 在新路径保存未登记主 Spec（模拟改名或新建）；<br>⑥ 在 Codex 无结构化 `PostToolUse` 或 Shell 重定向编辑主 Spec 后触发 `Stop`。 | ① 普通源码与 `README.md` 零开销跳过且不登记；<br>② `*-interaction.md` 不误报缺元数据、**绝不**新建独立 Spec（在线且唯一归属时仅刷新主 Spec 索引）；<br>③ 非法元数据输出非阻断定位诊断，**绝不阻断保存/编辑**；<br>④ 已登记主 Spec 在线自动刷新索引，离线不冷启动不阻断；<br>⑤ 未登记新路径**不自动造重复 Spec**，仅非阻断提示引导登记或按改名规则处理；<br>⑥ 未触发结构化 `PostToolUse` 的编辑路径在 `Stop` 兜底完成元数据校验与提醒。 | 实测 |
| AC-09 停止不代办 | FR-05、FR-06 | 已启用原版 Stop 钩子，覆盖无改动、仅账本、业务改动、已同步、防循环及离线六种结束情形。 | 均正常结束，不阻止停止，不启动长程技能，也不自动写入阶段状态。 | 实测 |
| AC-10 关闭钩子 | FR-05 | 设置 `YSS_SPEC_HOOK=off`，触发原版会话开始、编辑后和停止三个时点。 | 三处均静默跳过，无副作用。 | 实测 |
| AC-SPG-20 无需提示的结束 | FR-05 | 会话前已有未提交文件。本轮分别无修改、只按授权保存账本、修改后已在单机或团队同步、带有 `stop_hook_active` 或 `continuationActive` 标记。 | 全部静默退出，不把既有改动、已处理内容或防循环调用当成本轮待办。 | 实测 |
| AC-SPG-21 未同步改动 | FR-05 | 在线时本轮修改主稿或已关联源码，尚未同步就结束。 | 按原版约定只给一次简短同步提示，不主动推进。 | 实测 |
| AC-SPG-22 离线结束 | FR-05 | 工作台离线，本轮修改主稿后结束。 | 仅报告本地修改，说明未核实登记状态与待落盘账本。 | 实测 |
| AC-SPG-23 非阻断降级 | FR-05 | 在三个时点分别模拟 CLI 缺失、旧版不兼容、单个账本 JSON 损坏和超时。 | 各自安全跳过或明确降级，宿主仍能启动、编辑和结束。 | 实测 |

### FR-06 不可逾越的红线与权限隔离

命令、技能和可选钩子共同遵守用户决定、工程归属与读写权限。缺少授权或依据时不写入，不把查看、编辑或结束会话当成确认、签收或完成。

[查看完整规则与例外](#细则--不可逾越的红线与权限隔离)。

**共享验收**　[AC-SPG-09](#fr-02-yss-cli-分层-spec-状态推进与显式人工决定写入)，[AC-SPG-19](#fr-03-统一轻量日常技能yss-spec-progress与现有技能分工及分发)，[AC-09](#fr-05-三点非阻断-hook-行为契约与安全降级)。

#### 验收条件

| 验收编号 | 对应需求 | 前提与操作 | 可观察结果及不变项 | 验收方式 | 验证范围 |
| --- | --- | --- | --- | --- | --- |
| AC-04 自动推进边界 | FR-06 | 没有用户确认授权时，只请求状态推进。 | 不触发 `confirm-content`，不产生代为确认的决定。 | 实测 | 真实服务 |
| AC-SPG-04 失效对象不可写 | FR-06 | 分别对停用的 Spec 和被 `recoveryRequired` 作业占锁的工程执行状态推进。 | 两者均拒绝更新，说明对应原因。 | 实测 | 真实服务 |
| AC-SPG-05 旧写入拒绝 | FR-06 | 按原版兼容清单逐项核对旧单机 `progress set-goal`、`report`、`begin`、`review-materials`、`lifecycle-confirm`、`lifecycle-auto-confirm` 和 `lifecycle-issue --input`。 | 每个旧写入均有明确的退役与替代说明，不恢复旧单机轮次写入。 | 实测 | 真实服务 |
| AC-SPG-07 开轮和签收权限 | FR-06 | AC-03 的上报人 A 尝试在命令行绕过工作台开轮或逐项签收。 | 没有此入口或明确拒绝，查询和上报权不授予签收权。 | 实测 | 真实服务 |
| AC-SPG-08 团队读写范围 | FR-06 | 仅有查看权的 B 尝试上报，无本工程权限的 C 尝试查询和上报。 | B 无法上报。C 无法查询或上报，拒绝信息不含受限数据。 | 实测 | 真实服务 |
| AC-SPG-14 依据不足拒写 | FR-06 | 分别提交未决阻塞、未标参考的网络资源、账本同号异文、摘要失配或空范围。 | 每一种均明确拒绝写入，不以其他正常材料补足缺失依据。 | 实测 | 真实服务 |
| AC-SPG-15 运行状态拒写 | FR-06 | 分别在只读会话、工程占锁及服务停滞时尝试写入。 | 每一种均拒绝写入，不改变原记录。 | 实测 | 真实服务 |
| AC-SPG-18 未决事项隔离 | FR-06 | 稿中存在未决问题或冲突，尝试推进依赖它的阶段。 | 只暂停受影响的推进，列出需用户裁决的选项。 | 实测 | — |

## 业务范围与约束

### 原验收编号对照

旧版决定与实测只说明当时的范围。查阅原场景时，需一并查看保留原号的条件和从中拆出的结果。相同编号不自动沿用旧结论。

- 原 AC-02 单机进度查询，另见 AC-SPG-01 至 AC-SPG-05。
- 原 AC-03 团队视图和权限，另见 AC-SPG-06 至 AC-SPG-09。
- 原 AC-04 变更授权，另见 AC-SPG-10 至 AC-SPG-15。
- 原 AC-05 角色技能默认集合，另见 AC-SPG-16 至 AC-SPG-19。
- 原 AC-09 会话结束同步，另见 AC-SPG-20 至 AC-SPG-22。
- 原 AC-10 非阻断异常处理，另见 AC-SPG-23 至 AC-SPG-26。

### 业务规则细则

#### 细则 · `yss-cli` 分层 Spec 状态推进与显式人工决定写入

对应 [FR-02](#fr-02-yss-cli-分层-spec-状态推进与显式人工决定写入)。

1. **严守 `W2-DEF-01` 退役边界与完整退役清单**：
   - 严禁复活旧单机生命周期写入流，完整退役写入范围包括：`lifecycle-sync` 写入、`lifecycle-issue` 写入（带 `--input`；保留无 `--input` 只读查询）、`quality-loop` 写入、`research-sources` 写入、`review-materials`、`lifecycle-confirm`、`lifecycle-auto-confirm`，以及旧单机 `progress` 写入子命令（`begin`、`set-goal`、`cancel-goal`、`reopen-goal`、`report`、`confirm`、`reconcile`、`observe-inputs`）。
   - 用户或旧脚本调用上述已退役命令时，须返回清晰明确的退役提示并指引改用新分层状态推进入口或 `yss workbench team`，不再笼统返回“尚未迁移”。
2. **登记索引刷新与客观状态推进入口（分层承接）**：
   - **已登记索引刷新语义（`register`）**：当 `(projectId, sourcePath)` 已登记且主文件标题或可观察索引元信息发生变化时，`register` 须复用原 `specId` 刷新登记元信息并返回更新后的记录；仍严禁对非主 Spec 路径或疑似改名新路径静默制造重复 Spec。
   - **单机个人状态推进**：在 `yss-cli` 提供面向 Node 工作台的受控状态推进命令（封装工作台已有 Spec 登记属性更新与八阶段进度记录能力），允许更新指定 Spec 的关注阶段（`unmarked` 或八阶段之一）、整体工作状态（`unmarked`/`todo`/`doing`/`blocked`/`done`/`canceled`）、单个阶段的进展标记（`unmarked`/`doing`/`blocked`/`done`/`skipped`）与说明，以及 `nextAction` 与 `blocker`。
     - **必填说明防呆**：将整体工作状态置为 `blocked` 时必须提供非空 `blocker`；将具体阶段置为 `blocked` 或 `skipped` 时必须提供非空说明，空值直接拒绝。
     - **单机/团队共存策略**：单机推进响应须明确标注其归属本机个人设备态（不跨机同步）。若该 Spec 已存在在办团队轮次，允许用户/脚本显式更新本机个人备注或个人阶段，但响应必须显式警示“当前 Spec 存在在办团队轮次，本机个人态不影响团队主进度”；日常技能 `yss-spec-progress` 检测到在办团队轮次时默认将推进动作路由至 `yss workbench team report`。
   - **团队轮次推进**：当 Spec 已关联当前账号有权访问的团队轮次时，沿用现役 `yss workbench team`（`projects` / `list` / `locate` / `show` / `report` / `pending` / `submit` / `receipt` / `bind` / `artifact`，含断网 `--save-only` 本地暂存与联网 `submit` 重试基线）查询与上报步骤状态与验收证据；团队轮次的开轮、目标调整、逐项人工签收/退回及人工结案继续由工作台办理，CLI 不可越权绕过。
3. **显式人工决定与账本管理入口（严禁自动触发）**：
   - 在 `yss-cli` 接通 Node 工作台已有的文档与账本写入口：
     - `confirm-content`：记录用户明确给出的覆盖当前范围与摘要的内容确认（包含对存量异常 `specMaterialReview`——如旧 `bindings` 非空或快照缺失且主 Spec 为 `ready` 无阻塞——的授权重签解锁，确认后自动替代归档旧记录）；
     - `respond`：保存用户明确给出的问题答复、延期（含排除范围与复查日期/条件）或离线并发冲突裁决（裁决生成新事件引用全部并行叶节点，且当正文 `appliedDecisionId` 未对齐新裁决 ID 时转入 `pendingWriteback`）；
     - 单 Spec 账本导出与待落盘重试入口：显式将当前工作区仍匹配的本机有效确认与答复导出到 `.yss/spec-ledger/`，或对落盘失败的 `specLedgerPending` 幂等重试落盘（复用原事件 ID）。
   - **全写入通用安全与并发校验**：
     - 全部写入入口（含补齐参数后的 `respond`）均须支持稳定 `requestId` 幂等校验（同 ID 同载荷返回原回执，同 ID 不同载荷拒绝冲突）与修订号/目标版本乐观锁校验（对象变化拒绝并发覆写）；
     - 工程或 Spec 已停用（`active = false`）、工程存在在途或未收口 `recoveryRequired` 作业（`LOCKED`）、工作台处于只读会话（如 DSH 只读会话）或异步停滞态（`stalled`）时，对应写入必须明确拒绝并保留现场；
     - `confirm-content` 面对非 `ready` 状态、空范围、摘要不匹配、存在未决阻塞/未回写/并发冲突问题、存在同 ID 账本篡改记录或未标参考资料的外部 `web` 资源时必须拒绝；
     - 账本显式导出严格遵循 [2026-12-09 规格 FR-01/FR-05](../2026-12-09-spec-state-sync-and-ledger/2026-12-09-spec-state-sync-and-ledger-spec.md)，对仅靠旧冻结快照维持 `confirmed` 且当前工作区共用材料已失配的 Spec（`frozenLegacyConfirmed`）拒绝直接导出（含该 Spec 上关联的纯本机问题记录，直至通过参考资料声明或核对最新材料重签解除冻结），重复导出幂等不制造假冲突；
     - 所有账本写入严禁自动执行 `git add`、`git commit` 或 `git push`。

#### 细则 · 统一轻量日常技能（`yss-spec-progress`）与现有技能分工及分发

对应 [FR-03](#fr-03-统一轻量日常技能yss-spec-progress与现有技能分工及分发)。

1. **技能定位与三大职责**：在 `yss-spec-project-template/.agents/skills/` 新增 1 个统一共享技能（拟名 `yss-spec-progress`，允许按自然语言查询/进度同步请求触发，也支持显式点名），整合三项高频能力：
   - **Spec 状态查询（只读）**：按用户意图查询全工程、指定关键词/文件、跨仓 Home 关联仓或团队轮次的 Spec 进度（区分有效投影与个人态）、待确认项、未决/冲突/待回写问题、账本待落盘项与推荐下一步；纯查询严禁执行任何状态写入或触发开发流程。
   - **客观状态自动推进（受控写入）**：核对目标 Spec 身份、采用版本及当前阻塞/冲突项 → 若存在未决阻塞 OQ 或账本冲突则暂停受影响推进并交回用户 → 无阻塞时按分层规则刷新已登记索引、优先向在办团队轮次提交 `team report`（无团队轮次时更新本机个人阶段/工作状态及 `nextAction`/`blocker`）→ 回读新状态并向用户报告实际变化、剩余缺口与待用户确认事项。
   - **多宿主可选 Hook 管理引导**：按用户选定宿主（Claude Code / Codex / Antigravity）检查、增量启用、验证或卸载 Spec 同步钩子，不覆写用户无关宿主配置；对 Codex 明确指引完成仓库信任与 `/hooks` 审查激活步骤。
2. **与现有技能的清晰分工及双模承接**：
   - **与 `yss-spec-autopilot`**：`yss-spec-progress` 仅承接查询、客观状态同步与 Hook 引导，**绝不**隐式启动业务编码、独立验收循环、故障检修或 PR/MR 创建；`yss-spec-autopilot` 维持仅由用户显式调用（同步补齐 `SKILL.md` frontmatter `disable-model-invocation: true`，与 `agents/openai.yaml` 一致）。
   - **`yss-spec-autopilot` 与 `workbench-progress.md` 的单机/团队双模承接**：
     - **已接入在办团队轮次**：通过 `yss workbench team show` 读取目标与必验项，通过 `yss workbench team report`（附候选 SHA、步骤与逐项实测证据）上报并回读；
     - **纯单机无 Team Server**：通过本期新只读 CLI 核对内容确认与问题状态、通过单机状态推进命令同步个人阶段/说明与 `nextAction`/`blocker`，同时在当前任务/交付摘要中按原 FR/AC 编号留存逐项实测观察、`HEAD` 提交号与工作树摘要，不再调用已退役的旧单机 `progress set-goal / report / observe-inputs / reconcile`。
   - **与 `yss-build-spec` / `implement`**：编制规格、原型设计与研发实现仍由各自技能承担，涉及工作台登记、查询与状态推进时统一引用对齐后的工作台指南。
3. **三 Profile 默认预装与跨仓能力**：
   - 在 `spec`、`backend`、`frontend` 三个 Profile 均列入默认预装技能集合，同步维护 `.claude/skills` 软链、`.workbuddy/skills` 副本、三份 `bundle-profile.json`（含 `skillReferences`）、三份 `skills-lock.json`（含 Backend `effectiveHash`）、`yss-public-skills.json`、`yss-skill-registry.yaml`、`profile-skills.md` 及入口文件中的默认/可用技能计数（含 `spec-skills-AGENTS.md`、`backend-skills-AGENTS.md`、`README.md`、`tutorial-spec.md` 等）。
   - 在 `backend` / `frontend` 仓中调用时，遵循 `.template-spec/agents/home-repo-navigation.md`、工作台工程登记或 Team Server 项目映射定位关联 Spec；无本地 `docs/spec/` 且未关联任何工作台/Home/团队项目时温和说明未关联，不报错、不虚构 Spec。
4. **双仓过时命令文档收口**：同步更新 `yss-cli/docs/cli-help.md` 以及模板仓 `.template-spec/agents/workbench-progress.md`、`.agents/skills/yss-spec-autopilot/`、`.agents/skills/yss-build-spec/references/spec-workbench.md` 等受影响文档，消除指向 3.25.x 已退役或报错 `NOT_READY` 命令的漂移。

#### 细则 · 不可逾越的红线与权限隔离

对应 [FR-06](#fr-06-不可逾越的红线与权限隔离)。

以下四条红线同时约束 `yss-cli` 命令层、技能指令层与 Hook 执行层，任何一层均不得绕过：

| 红线 | 具体规则 | 拒绝/违规时的预期行为 |
| --- | --- | --- |
| **不替代用户业务确认** | 绝不因编辑保存、元数据标 `ready`、测试通过、Hook 触发或技能调用而自动执行 `confirm-content` 或伪造业务验收签收。 | 仅报告“内容已具备确认条件 / 验收证据已齐全，待用户确认”，等待用户真实答复。 |
| **不替业务拍板** | 存在未决 `open` 问题、未排除范围的 `deferred` 问题、账本并发冲突 `needsReview`、篡改异常或规格歧义时，不得静默解决或强行推进依赖该决定的阶段。 | 显式列出阻塞项、冲突双方或影响范围，暂停受影响推进并交回用户决定。 |
| **不越权执行 Git 写操作** | CLI 账本落盘、技能状态同步及 Hooks 运行全程严禁自动执行 `git add`、`git commit`、`git push` 或切换分支。 | 保留用户原有工作树、暂存区与分支，仅在需要同步账本时提示用户按日常流程提交。 |
| **不绕过团队项目权限与工作台安全状态** | Team Server 的项目可见范围、上报权限（`report`）、验收权限（`accept`）与管理权限（`manage`），以及本机工作台的只读会话、`LOCKED` 作业占锁与 `stalled` 保护继续强制校验。 | 无权访问/无权操作、只读会话、停用记录、作业占锁或 `stalled` 态下的写入均明确拒绝，不借本机个人态或账本绕过。 |

### 采用版本与来源

| 材料 | 位置与采用范围 | 版本或读取时点 |
| --- | --- | --- |
| Spec 状态多主机同步与存量进度恢复 | [2026-12-09-spec-state-sync-and-ledger-spec.md](../2026-12-09-spec-state-sync-and-ledger/2026-12-09-spec-state-sync-and-ledger-spec.md)（FR-01 至 FR-08：三层真相源分治、FR-03 三级优先进度投影、存量 `specMaterialReview` 读时恢复与重签替代、`.yss/spec-ledger/` 安全与不自动 Git 提交红线） | `yss-cli@9140726`（2026-12-09 读取） |
| 旧 Rust 工作台侧车退役与 WAL 规划（W2-DEF-01） | [2026-12-07-workbench-rust-retirement-and-wal-spec.md](../2026-12-07-workbench-rust-retirement-and-wal/2026-12-07-workbench-rust-retirement-and-wal-spec.md)（FR-03、非目标 1：不迁回旧单机生命周期写入流与内置 Spec AI Agent 派发；`recoveryRequired` 占锁与 `stalled` 保护边界） | `yss-cli@9140726`（2026-12-09 读取） |
| Spec 生命周期团队协作 | [2026-12-07-spec-lifecycle-team-collaboration-spec.md](../2026-12-07-spec-lifecycle-team-collaboration/2026-12-07-spec-lifecycle-team-collaboration-spec.md)（团队轮次权限模型、CLI 上报/待提交边界与工作台开轮/签收分工） | `yss-cli@9140726`（2026-12-09 读取） |
| `yss-cli` 现役命令与 Node 工作台实现 | `docs/cli-help.md`、`src/cli.rs`、`src/workbench/node_runtime.rs`、`src/workbench/team.rs`、`src/project/plan.rs`、`src/bundle/build.rs`、`workbench-node/src/transport/http/routes/projects-specs.ts`、`workbench-node/src/contexts/spec-governance/application/spec-reads.ts`、`workbench-node/src/contexts/spec-governance/infrastructure/workbench.ts`、`workbench-node/src/team/round.ts`（仅作现状事实依据） | `yss-cli@9140726` + 本机 `yss 3.25.2` 实测（2026-12-09） |
| `yss-spec-project-template` 现役技能、分发与规范 | `AGENTS.md`、`README.md`、`profiles/backend/AGENTS.md`、`.template-spec/process/git-workflow.md`、`.template-spec/agents/workbench-progress.md`、`.template-spec/agents/profile-skills.md`、`.agents/skills/yss-spec-autopilot/`、`.agents/skills/yss-build-spec/references/spec-workbench.md`、三份 `bundle-profile.json` 与分发入口文件（仅作现状事实依据） | `yss-spec-project-template@f35f3f25` / `v5.25.2`（2026-12-09 读取） |
| 本轮业务澄清裁决 | Q1–Q7 两轮用户显式确认结论 | 2026-12-09 会话确认（见下方「已采纳业务决定」） |

### 范围与非目标

| 类别 | 明确边界 |
| --- | --- |
| **本期包含（`yss-cli` 侧）** | ① 补齐 Node 工作台侧 Spec 统一只读查询（`query --entity spec`、`spec-status`、`lifecycle` / `lifecycle-status`、`recommend-status`、`request` 及 `lifecycle-issue` 只读模式），严格对齐 FR-03 三层投影并提供非冷启动快路径；② 补齐遵循 `W2-DEF-01` 的分层状态推进 CLI（单机推进个人 `stage`/`status`/八阶段记录/`nextAction`/`blocker`，团队衔接现役 `yss workbench team`），完善 `register` 对已登记 Spec 索引刷新语义与退役旧写入命令的清晰提示；③ 接通仅在用户明确授权时使用的文档与账本写入口（`confirm-content`、`respond` 含答复/延期/冲突裁决、单 Spec 账本导出与待落盘重试，补齐幂等 `requestId` 与并发/锁/停用/只读/`stalled` 校验）；④ 优化工作台运行时附着与轻量路径以避免 Hook 触发全量解包或冷启动；⑤ 同步收口 `yss-cli/docs/cli-help.md` 现役命令说明。 |
| **本期包含（`yss-spec-project-template` 侧）** | ⑥ 新增共享日常轻量技能（拟名 `yss-spec-progress`），在 `spec` / `backend` / `frontend` 三 Profile 默认预装并同步平台副本、分发清单与入口计数；⑦ 修订 `AGENTS.md`、`profiles/backend/AGENTS.md`、`README.md`、`git-workflow.md` 中关于钩子的口径（禁止强制门禁型钩子，允许非阻断可选 Spec 同步钩子），并在三份 `bundle-profile.json` 显式排除三宿主配置文件防止打包泄露；⑧ 在技能目录内提供确定性 Hook 执行脚本与 Claude Code / Codex / Antigravity 三宿主可选配置模板、增量启用/卸载指引及各宿主能力边界说明；⑨ 同步修复 `workbench-progress.md`、`yss-spec-autopilot`（含单机/团队双模承接与 frontmatter `disable-model-invocation: true`）、`yss-build-spec` 等文档的 3.25.x 命令漂移。 |
| **明确非目标（本期不做）** | ① **不恢复** `W2-DEF-01` 已退役的旧单机生命周期写入流（`lifecycle-sync`、`lifecycle-issue` 写入、`quality-loop`、`research-sources`、`review-materials`、`lifecycle-confirm`、`lifecycle-auto-confirm`、`progress begin/set-goal/cancel-goal/reopen-goal/report/confirm/reconcile/observe-inputs`）与旧内置 Spec AI Agent 派发；② **不迁移**旧单机任务实体筛选（`query --entity task`）与旧单机关联影响分析（`impact`）至 Node 侧；③ **不自动执行**用户业务确认（`confirm-content`）、团队逐项验收签收/开轮/结案、业务拍板或 `git add` / `commit` / `push`；④ **不改造** `Stop` Hook 拦截会话停止或自动拉起 `yss-spec-autopilot` 长程写代码循环；⑤ **不默认覆写**或强管用户的 `.claude/settings.json`、`.codex/hooks.json`、`.agents/hooks.json`，也不新增 Git 提交钩子或 CI 门禁；⑥ **不新增**独立工作台 UI 页面改版（沿用现有界面，本次范围无需独立界面原型）；⑦ DSH 插件原生钩子、Pi 扩展与 WorkBuddy 宿主钩子不在本期范围。 |

### 已采纳业务决定

以下决定来源于 2026-12-09 会话两轮澄清（Q1–Q7）的用户显式确认，全文规则与验收严格继承以下结论，淘汰已否决方案：

| 题号 | 决策主题 | 已采纳结论 | 明确否决项 | 落点 |
| --- | --- | --- | --- | --- |
| Q1 | 改仓范围与状态载体 | 双仓协同：补齐 `yss-cli` Node 侧 Spec 查询与状态推进命令 + 模板仓新增 Skills 与 Hooks，并同步修复双仓旧文档断层。 | 仅改模板仓绕过 CLI；仅围绕 Team Server 放弃单机查询推进。 | FR-01、FR-02、FR-03 |
| Q2 | 自动推进的自动化边界 | 自动同步客观状态与进展（刷新已登记索引、推进个人阶段/工作状态或团队步骤报告 + 证据），严守人工确认与 Git 外发红线。 | 由 `Stop` Hook 强拉长程编码/验收闭环；仅只读不推进任何状态。 | FR-02、FR-03、FR-05、FR-06 |
| Q3 | Hooks 宿主范围与分发 | 多宿主可选启用（Claude Code + Codex + Antigravity），执行脚本随技能目录分发，不强管宿主配置文件且在打包清单显式排除以杜绝 `yss sync` 冲突，同步修订模板“不新增自动钩子”口径。 | 随模板默认写入强启宿主配置文件；仅做单一宿主。 | FR-04、FR-05 |
| Q4 | 单机无 Team Server 写入模型 | 遵循 `W2-DEF-01` 分层复用现有 Node 模型：单机推进个人 `stage`/`status`/八阶段记录/`nextAction`/`blocker` + 刷新登记；团队走 `yss workbench team report`；并接通人工授权的文档/账本写入口。 | 单机不写个人阶段仅改 `draft→ready`；推翻 `W2-DEF-01` 在 Node 重建旧单机生命周期轮次写入。 | FR-01、FR-02 |
| Q5 | Skills 拆分与 Profile 预装 | 新增 1 个统一日常轻量技能（拟名 `yss-spec-progress`，含查询、状态推进与 Hook 引导），与显式触发的重型 `yss-spec-autopilot` 明确分工；`spec`/`backend`/`frontend` 三 Profile 均默认预装。 | 拆为只读与写入 2 个独立技能；仅在 `spec` Profile 预装。 | FR-03 |
| Q6 | Hooks 触发点与动作深度 | 3 点非阻断精准联动：`SessionStart` 轻量注入摘要 + `PostToolUse`（仅命中主 Spec 等受控 Markdown 路径）校验元数据并在线刷新已登记索引 + `Stop`（本轮有未同步改动时）输出单次提醒，不阻断不猜阶段。 | `Stop` Hook 由脚本按路径规则直接写入 `doing`/`done`；去掉 `Stop` 仅保留 2 点。 | FR-05 |
| Q7 | 澄清后交付动作 | 先产出正式 Spec 规格文档供用户确认，确认后再推进 `yss-cli` 与 `yss-spec-project-template` 双仓代码落地。 | 未确认 Spec 直接修改双仓代码；仅口头蓝图不落盘。 | 本规格交付边界 |

### 核心概念与三层联动架构

```mermaid
flowchart TB
    subgraph Hosts["多宿主入口（Claude Code / Codex / Antigravity）"]
        Skill["轻量日常技能 yss-spec-progress\n（查询 / 客观状态推进 / Hook 引导）"]
        Auto["重型显式技能 yss-spec-autopilot\n（实现 → 独立验收 → 检修 → PR）"]
        Hooks["三点可选非阻断 Hooks\nSessionStart · PostToolUse(Spec) · Stop"]
    end

    subgraph CLI["yss-cli 3.25.x（统一契约与快速降级）"]
        ReadCLI["只读查询与推荐\nquery(spec) / spec-status / lifecycle / recommend-status / request / lifecycle-issue(read)"]
        LocalWrite["单机状态与显式决定写入\nregister / 个人阶段推进 / confirm-content / respond / ledger"]
        TeamCLI["团队协作通道（现役）\nyss workbench team list|show|report|pending|submit|bind"]
        FastLocal["本地只读快路径（非冷启动）\n直读 docs/spec 元数据 + .yss/spec-ledger/"]
    end

    subgraph Truth["三层真相源（沿用 2026-12-09 分治边界）"]
        Git["Git 仓库\n主 Spec + .yss/spec-ledger/（不自动 commit/push）"]
        Team["YSS Team Server\n团队轮次、步骤进度、逐项签收与权限"]
        SQLite["本机 SQLite（Node 工作台）\n可重建投影 + 个人阶段/状态 + 历史只读归档"]
    end

    Skill --> ReadCLI & LocalWrite & TeamCLI
    Auto --> ReadCLI & LocalWrite & TeamCLI
    Hooks -->|"工作台在线复用"| ReadCLI & LocalWrite
    Hooks -->|"工作台离线降级"| FastLocal
    ReadCLI <--> SQLite
    LocalWrite --> SQLite
    LocalWrite -->|"仅账本事件，无 Git 写"| Git
    FastLocal --> Git
    TeamCLI <--> Team
    SQLite -.只读同步投影.-> Team
```

| 业务概念 | 含义与归属 | 谁可以读写 | 跨主机与持久化约束 |
| --- | --- | --- | --- |
| **Spec 客观状态** | 包含两类：① 单机个人关注阶段、整体工作状态、八阶段标记（`unmarked`/`doing`/`blocked`/`done`/`skipped`）与说明、`nextAction`、`blocker`；② 团队轮次中的步骤状态（`doing`/`done`/`blocked`）与实测证据。 | 技能与 Agent 可基于已核实工作事实推进；Hooks 仅可刷新已登记索引与输出提醒，不得猜测并写入阶段进度。 | 个人阶段归属本机 SQLite（不跨机同步）；团队步骤归属 Team Server（按账号项目权限共享）。 |
| **Spec 人工确认与裁决** | 主 Spec 内容确认（`confirm-content`）、业务问题答复/延期/冲突裁决（`respond`）、团队轮次逐项业务签收/退回与人工结案。 | **仅限有权用户本人明确给出决定**；Agent 仅在用户明确授权且核对原范围与摘要后代为记录。 | 文档确认与问题决定写入 `.yss/spec-ledger/` 随正常 Git 工作流同步；团队签收归属 Team Server。 |
| **双口径进度（有效投影 vs 个人态）** | ① **有效进度投影（`effective`）** 严守 [2026-12-09 规格 FR-03](../2026-12-09-spec-state-sync-and-ledger/2026-12-09-spec-state-sync-and-ledger-spec.md)：团队轮次 > 本地历史只读归档 > 未设置本轮目标（绝不混入个人阶段标记）；② **个人设备态（`personal`）** 独立反映本机手工/技能推进的个人 `stage`/`status` 与八阶段标记。 | CLI 只读查询与技能分字段呈现，严禁混算两套口径。 | 有效投影可随团队服务与历史归档重建；个人态仅存本机 SQLite。 |
| **可选非阻断钩子** | 挂接在宿主生命周期事件上的轻量脚本，执行主 Spec 元数据校验、在线已登记索引刷新、状态上下文注入与未同步提醒。 | 用户显式选择启用，可随时通过开关关闭或卸载；运行异常、离线或超时一律 fail-open。 | 脚本随受管技能目录分发；宿主配置文件归用户所有且在打包清单显式排除，仅增量合并、不整文件接管。 |

### 使用者与核心场景

| 角色与场景 | 起点与前提 | 顺序动作 | 终点与失败/拒绝分支 | 对应规则 / AC |
| --- | --- | --- | --- | --- |
| **产品/研发 · 一句话查 Spec 全貌或卡点** | 位于 `spec`、`backend` 或 `frontend` 任意工程仓，需要了解当前 Spec 列表、阻塞、待确认或验收覆盖 | 唤起日常轻量技能（或直接运行查询 CLI）→ 按当前工程/关键词/关注项拉取有效投影、个人态与团队轮次（跨仓按 Home 地图或工作台登记定位关联 Spec）→ 返回结构化状态、阻塞项与确定性推荐下一步 | 零写入直接输出；工作台离线或团队离线时降级展示本地 Spec 与账本事实并明示数据来源与缺口，不静默报错或伪造进度 | FR-01、FR-03 / AC-01、AC-05 |
| **研发/产品 · 完成阶段工作后同步推进状态** | 刚完成调研、分析、规格编写、编码或验证，有可核实的改动或检查观察 | 唤起日常轻量技能 → 先只读核对当前 Spec 版本、是否已接入团队轮次及未决/冲突项 → 团队轮次优先走 `team report`（支持离线暂存与回读），单机项目推进个人阶段/工作状态与 `nextAction`/`blocker` → 回读确认新状态 | 仅写入与事实对应的客观状态；遇到未决 OQ、账本冲突、空阻塞说明、版本乐观锁冲突、工程占锁、停用记录或缺少团队 `report` 权限时明确拒绝并暂停受影响写入，绝不自动确认或 Git 提交 | FR-02、FR-03、FR-06 / AC-02、AC-03、AC-04、AC-05 |
| **用户 · 明确确认 Spec、答复/延期/裁决问题或导出账本** | 用户已在对话中明确给出覆盖当前范围的确认决定、问题答复/延期/冲突裁决，或明确要求导出本机记录/重试落盘 | Agent 先读取当前 `scope`、有效摘要与问题状态核对无变化 → 在用户授权下调用文档/账本写入口落盘 `.yss/spec-ledger/` → 回读确认版本、答复 ID 或落盘状态 | 存在未解决阻塞问题、账本冲突/篡改、冻结失配（导出）、摘要变化、工程占锁、只读会话或无用户明确决定时拒绝写入；写入账本后仅提示随正常 Git 流程提交，严禁自动 `git add/commit/push` | FR-02、FR-06 / AC-04 |
| **开发者 · 启用多宿主可选 Hooks 辅助日常开发** | 工程已接入 YSS，用户使用 Claude Code、Codex 或 Antigravity，且项目可能已有自有宿主配置 | 按技能引导选择目标宿主 → 增量合并受管 Hook 条目至宿主配置文件（保留用户全部既有配置；Codex 提示完成仓库与 `/hooks` 信任）→ 日常使用中自动获得 `SessionStart` 摘要、`PostToolUse` 写主 Spec 校验/刷新与 `Stop` 本轮未同步提醒 | `yss sync` 升级技能脚本时不与宿主配置文件冲突；坏 JSON 拒绝覆写；关闭 `YSS_SPEC_HOOK=off`、CLI 未安装、工作台离线或遇到异常时静默放行，不阻断编辑或对话 | FR-04、FR-05 / AC-06、AC-07、AC-08、AC-09、AC-10 |

### 异常、状态与恢复约束

| 异常场景 | 影响范围 | 系统可观察行为与恢复路径 |
| --- | --- | --- |
| **工作台服务未运行** | 查询、状态推进与三点 Hook | ① Hook 与显式非冷启动查询全部走本地直读快路径或静默降级，不冷启动 Node 服务、不触发全量解包校验；② 显式查询/推进命令按常规 CLI 规则附着或按需启动工作台；离线降级结果必须清晰标明“工作台未运行，未核对登记态与待落盘账本”。 |
| **旧版 CLI（未升级至本期版本）配合新版模板** | 技能与 Hook | 技能先核实 CLI 实际能力，缺失新命令时降级采用可用命令并明确提示需升级 CLI 版本；Hook 探测到不支持的参数时静默放行，不破坏宿主使用。 |
| **并发写入 / 版本乐观锁 / 作业占锁 / `stalled` 拒绝** | 单机状态推进、人工确认、问题答复与账本导出 | 返回明确冲突、占锁或停滞错误，保留原状态不覆写；重读最新状态或解除占锁/恢复服务后，新请求用新 `requestId` 提交；相同 `requestId` + 相同载荷重试幂等返回原回执。 |
| **`.yss/spec-ledger/` 单文件损坏、待落盘、改名歧义或并发冲突** | 查询、推荐、确认与 Hook 摘要 | 承接 [2026-12-09 规格 FR-04/FR-06/FR-08](../2026-12-09-spec-state-sync-and-ledger/2026-12-09-spec-state-sync-and-ledger-spec.md)：仅隔离异常文件不影响其他 Spec；查询、推荐与 `SessionStart` 摘要显式标出账本告警与未落盘提醒；冲突/篡改解除前阻断自动解决与整份确认；待落盘事件修复权限后通过 CLI 重试落盘（复用原事件 ID）。 |
| **非 Spec 工程或跨仓无本地 `docs/spec/`** | Backend/Frontend 仓中的技能与 Hook | ① 技能按 Home 导航、工作台工程登记或 Team Server 定位关联 Spec，无任何关联时温和说明并正常结束；② 未关联任何 Spec 时，三点 Hook 一律静默零噪音放行；已在线关联或可解析 Home Spec 时，`SessionStart` 汇总关联活跃 Spec、`Stop` 仅在本轮新增关联实现改动未同步时提醒。 |

### 非功能与质量约束

- **低摩擦与非冷启动边界**：Hooks 在无关非 Markdown 文件编辑、无关联 Spec 工程或工作台离线场景下，严禁触发工作台 Node 运行时全量解包校验或临时进程冷启动；在线工作台复用与本地直读均须受限于有界超时并在超时时 fail-open，具体默认超时值由研发按三宿主实测基线定值并在文档中明示可配置项。
- **跨平台与轻量运行前提**：Hook 执行脚本须同时兼容 macOS 与 Windows 路径分隔及行尾约定（与 2026-12-09 跨平台文本等效核验基线一致），不得要求用户额外部署重量级外部服务，所需本机运行条件在启用文档中明确说明。
- **可审计与可回读**：所有由 CLI/技能产生的状态推进与决定写入均可回读核对（含请求幂等回执、版本依据与有效投影/个人态来源区分），严禁只口头汇报“已同步”而不回读验证。

### 未决项与显式延期

本轮两轮澄清已收敛全部影响本期范围与验收的业务决策，当前**无阻塞本期确认的未决项**；以下事项显式留白或延期至后续迭代：

| 事项 | 当前处理 | 说明 |
| --- | --- | --- |
| DSH 插件原生钩子 / Pi 扩展 / WorkBuddy 钩子 | 显式延期（非本期范围） | 本期 Hooks 聚焦 Claude Code、Codex、Antigravity 三宿主；其余宿主待各自稳定钩子/扩展契约核实后按需增量接入。 |
| Hook 具体默认超时数值与 CLI 缓存校验优化实现 | 留给研发技术设计 | 本规格约束“工作台离线不冷启动、不触发全量解包校验、超时必 fail-open、非 Markdown 文件零开销跳过”的可观察结果，具体默认超时阈值、缓存标记与 CLI 精确子命令旗标由研发阶段定稿并随实测验证。 |
| 旧单机任务查询（`query --entity task`）与关联影响分析（`impact`） | 显式排除（不在本期） | Node 侧暂不迁移旧单机任务与影响分析，调用返回明确提示。 |
| 旧单机历史生命周期轮次批量迁移导入 Team Server | 显式延期 | 沿用 [2026-12-09 规格](../2026-12-09-spec-state-sync-and-ledger/2026-12-09-spec-state-sync-and-ledger-spec.md) Phase 3 规划，不在本期引入。 |

### 本次确认与适用决定

| 确认事项 | 范围与明确排除项 | 采用材料及可还原版本 | 用户确认及原始答复出处 |
| --- | --- | --- | --- |
| 业务规格与验收 | 本规格全文 FR-01 至 FR-06、AC-01 至 AC-10，明确排除旧单机生命周期写入复活、旧单机任务/`impact` 迁移、自动业务确认/签收、自动 Git 提交推送、强制门禁钩子及 DSH/Pi/WorkBuddy 钩子 | `docs/spec/2026-12-09-spec-progress-skills-hooks/2026-12-09-spec-progress-skills-hooks-spec.md`（工作树就绪稿 `contentStatus: "ready"`，已通过独立只读初审与定点复查） | 待用户确认 |
| 原型与交互说明（按需） | 本次为终端 CLI、Agent 技能与非阻断钩子规格，沿用现有工作台页面，无需独立界面原型 | 不适用 | 不适用 |
