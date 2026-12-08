# YSS Bot 现状深度调研、三方对比（Orca / Paseo）与「对话中创建 Bot」规划研究

> **调研基准日**：2026-12-08  
> **研究范围与一手证据源**：
> - **当前 YSS Bot**：本仓 `/Users/zhudaoming/Projects/yss-cli`（分支 `dsh`，`HEAD=ef1d07f` + 2026-12-08 工作树 33 处修改与 7 项未跟踪新增，含 `docs/spec/` 全部 7 份 Bot 规格、2 份调研文档、前端 `ui/src/views/Bots/` 与后端 `workbench-node/src/` 只读审计）
> - **Orca Bot**：本机已装 `/Applications/Orca.app`（`v1.4.298`）与 `orca` CLI 帮助输出 + GitHub `stablyai/orca@main` 官方文档（`docs/site/content/docs/bots/*.mdx`）及源码（`src/cli/bots/bot-create.ts`、`src/main/bots/bot-offer-creation.ts`、`src/main/bots/bot-preamble.ts`、`src/main/bots/bot-home.ts`、`src/shared/bots/bot-proposal.ts`、`src/renderer/src/components/native-chat/NativeChatBotCreateOfferCard.tsx`、`src/renderer/src/components/bots/BotFirstScreen.tsx`、`NewBotDialog.tsx`）
> - **Paseo Bot**：本机已装 `/Applications/Paseo.app` / `paseo` CLI（`v0.19.2`）+ `paseo.sh` 官方文档（`schedules-chat.md`、`agent-profiles.md`、`hub/concepts.md`）+ 本机已装官方生态插件 `~/.paseo/plugins/paseo-bots`（`@oliexe/paseo-bots v0.3.1`，GitHub `oliexe/paseo-bots@main` 源码：`OVERVIEW.md`、`README.md`、`server/tools/setup.ts`、`server/proposals.ts`、`server/tools/interactions.ts`、`shared/changes.ts`、`shared/bot.ts`、`shared/bot-tools.ts`、`shared/interaction.ts`、`client/chat/stream/ProposalCard.tsx`）
>
> **方法纪律**：严格区分 **已核实事实**、**历史约束与反向证据**、**推断与规划建议** 及 **未知与通道限制**；本研究为 [`2026-12-08-bot-conversational-creation-spec.md`](../spec/2026-12-08-bot-conversational-creation/2026-12-08-bot-conversational-creation-spec.md) 的上游事实依据。

---

## 1. 核心发现摘要

1. **「Paseo Bot」的实际产品分层（已核实事实）**：Paseo 核心（`v0.19.2`）是跨端编码 Agent 编排器，提供 Agent Profiles（含供编排器阅读的 `When to use` 路由说明）、对话建 Schedule/Heartbeat 与 Paseo Hub（`.paseo/triggers/*.yml` 事件触发器）；真正提供侧边栏 Personal Bots、团队（Chief of Staff）、`MEMORY.md`、Playbooks、共享能力库及「对话中批量创建/修改 Bot」的是本机已安装的官方生态插件 **`@oliexe/paseo-bots`（v0.3.1）**。
2. **YSS Bot 的差异化壁垒与核心短板（已核实事实）**：
   - **壁垒**：Spec 权威账本绑定 + 不可变 `Mandate`（强制非空写白名单 + ≥1 必跑受控验证项）+ macOS Seatbelt 凭据隔离/断网/副作用自动回滚 `Scoped Verifier` + 无损 `.patch` 冻结快照 + 多仓 DAG `Coordinator Mandate` + 团队逐 AC 签收治理与 5 层封闭隔离。Orca 与 Paseo 均不具备同等级别的工程交付硬护栏。
   - **短板**：① 运行中 Bot 在 5 层完全封闭，无任何只读盘点或「提案式创建/修改 Bot 与频道」工具；② 建后冷启动仅提供静态示例句，无渐进式首轮塑形；③ 对话内交互仅支持单题单文本框 `ask_bot_question`，正文 ` ```a2ui ` 围栏未接通 `appendAssistantUi` 实际呈只读；④ 源码实查发现 4 处 Wave 3 前后端断链与 2 处实现缺陷。
3. **Orca 与 Paseo Bots 在「对话中创建 Bot」上的互补范式（已核实事实）**：
   - **Orca Bot** 强在「单 Bot 提案卡（`orca bot create --offer`）支持一键直建 + 铅笔 Edit 回填表单微调 + 跨设备幂等与失败自动重开 + `SOUL.md` 自动写只读 `## Never` 护栏」与「零表单建壳 + 一次性 `BOT_FIRST_RUN_RULES` 首轮塑形（先做一小块真实只读工作再固化规则）」；短板是单卡只建 1 个 Bot、无结构化改旧配置提案、安全偏 Prompt 软约束。
   - **Paseo Bots** 强在「`get_setup` + `propose_changes` 声明式批量提案引擎（16 类操作/最多 50 步、同批按名向前引用）+ 服务端前置 Dry-Run 校验报错交模型自纠 + `changeWarnings` 风险警示条 + 两阶段回执与配置快照 `History` 回滚 + 通用交互卡 `show_card` + `/learn` 技能提炼」；短板是提案卡只读不可在应用前点开微调、无首轮塑形与工程沙箱验收。

---

## 2. 当前 YSS Bot 现状、历史动机与代码实查发现

### 2.1 历史演进与写死的治理红线（已核实事实）

对照 7 份既有规格（[`2026-12-02-workbench-bots-spec.md`](../spec/2026-12-02-workbench-bots/2026-12-02-workbench-bots-spec.md) 至 [`2026-12-08-bot-avatar-spec.md`](../spec/2026-12-08-bot-avatar/2026-12-08-bot-avatar-spec.md)）：

- **「在对话中创建 Bot」的历史留口**：`2026-12-02-workbench-bots-spec.md` 第 491 行明确记录了对比 YSSBot/sourcebot 后的取舍——*「将来如增加自然语言入口，优先生成可编辑草稿，分别由用户确认实际配置与首条任务，再评估安装、授权和运行的可见边界」*；第 504 行写明重评条件为反复跨工作台搭建角色或从口头职责组队时验收来源、版本、人工采用、权限与密钥排除。
- **既有不可动摇红线**：
  1. **保存配置绝不自动触发模型运行（`FR-01`、`FR-25`）**，首条任务必须由用户显式发送；
  2. **5 层运行封闭**：`workbench-node/src/dsh-acp-edit-server.ts` 工具上限仅 7 个（`list_files`/`read`/`edit`/`write`/`ask_bot_question`/`update_plan`/`run_verifier`），Pi/DSH 禁 Shell 与内置工具，Seatbelt 仅放行本地 `EditServer` 端口，不向运行器传递工作台 `session.token`；
  3. **配置复用严守隔离（`FR-25`）**：不复制私有记忆、历史会话、凭据、工程关联与本轮授权，较严目录限制在核对保存前默认关闭；
  4. **单写入内核与双主入口权限一致**：Electron 与 DSH 共用 `workbench-node` 单写入内核，DSH 只读会话与受托账号 `delegatedBy` 严禁越权写配置或读他人单聊，团队签收收敛至 Electron/浏览器，`stalled` 停滞态拒一切新写新派发（503）；
  5. **默认只读起步、禁易失运行时 `steer`、频道显式 `@` 单次派发、记忆人工审核入库与凭据扫描 Fail-Closed**。

### 2.2 源码实查确认的 4 处 Wave 3 断链与 2 处实现缺陷（已核实事实）

| 编号 | 问题摘要 | 源码定位（`dsh@ef1d07f` + 2026-12-08 工作树） | 业务影响 |
| --- | --- | --- | --- |
| **G1** | Bot 总览原地签发 `L1-Draft` 漏传必跑受控验证项，必被后端 400 拦截 | `ui/src/views/Bots/components/BotOverviewPanel.vue` L155-162 vs `workbench-node/src/bot-l1-draft.ts` L748-766 | 违背 `2026-12-08` 优化迭代 Spec `FR-03.1` / `FR-01.1`，总览原地签发链路实际不可用 |
| **G2** | `BotWatcherService` 未注入真实外部检查与 Heartbeat 执行回调 | `workbench-node/src/server.ts` L219-262 vs `workbench-node/src/bot-watchers.ts` L394-423 | 违背 `FR-02.3`，MR/团队盯盘恒返 `no_change`，Heartbeat 只出静态占位文案，无法真实联动 `L1-Draft` |
| **G3** | 迭代工作台前端缺少新建/入队/发起入口 | `ui/src/services/workbench-bots.ts` L492-540 零组件调用；`BotIterationWorkspace.vue` L1-500 仅含列表管理 | 用户无法在界面创建 Watcher/Heartbeat、Coordinator Mandate、提交下轮 `Queued Note` 或发起 `Advisor/Committee` |
| **G4** | 个人记忆前端 UI 未接入专题、预算预警与 LIFO Undo | 后端 `workbench-node/src/local-bots-admin.ts` L1571-1696 已实现；前端 `AssistantPreferences.vue` L150-185 仍为平面旧版 | 违背 `FR-06.1`，用户看不到 200 行/24 KiB 预算与回滚流水 |
| **G5** | `onAskQuestion` 重复调用 `proposeMemoryCandidate` | `workbench-node/src/local-bot-rounds.ts` L777-785 与 L1013-1021 | 轮次未结束提问尚未答复即提前重复提议记忆候选 |
| **G6** | 工程目录配置展开子目录失效 + ` ```a2ui ` 围栏回调未接线 | `workbench-node/src/local-bots-admin.ts` L1460-1468 忽略 `query.path`；`BotRoundCard.vue` L382-383 未传 `append-assistant-ui` | 工程文件夹权限无法选子目录；正文 ` ```a2ui ` 按钮实际全禁用 |

---

## 3. 三方横向对比矩阵（围绕「对话中创建与演化 Bot」核心任务）

> 单元格口径：**支持** / **部分支持** / **不支持**（截至 2026-12-08）。

| 比较维度 | 当前 YSS Bot | Orca Bot (`v1.4.298`) | Paseo Bot (`v0.19.2` + `paseo-bots v0.3.1`) |
| --- | --- | --- | --- |
| 表单 / 模板创建 | **支持**（4 套 Profile、48 种避重头像、幂等回执、脱敏配置复用） | **支持**（目的选填极简表 + 24 套模板含可勾选技能包） | **支持**（空白 + 5 套角色模板 + 自定义 Preset + Defaults） |
| 对话中派生单个新 Bot | **不支持**（5 层封闭零工具） | **支持**（`orca bot create --offer` 提案卡；CLI 硬禁直建） | **支持**（`get_setup` + `propose_changes(create_bot)`） |
| 对话中一次建多 Bot + 团队/频道 | **不支持** | **不支持**（单卡仅 1 个 Bot） | **支持**（单批最多 50 步、16 种操作、批次内按名向前引用） |
| 对话中提案修改已有 Bot/频道 | **不支持** | **部分支持**（直接编辑目录 `SOUL.md`，无结构化审批卡） | **支持**（`update_bot`/`update_team` 全走提案卡 + 20 份 `History` 回滚） |
| 服务端前置干跑校验与风险警示 | **不支持** | **部分支持**（实时主机/Agent 探活、重名切 Rename、默认 `SOUL.md` 只读底线） | **支持**（Dry-Run 报错交模型自纠 + `changeWarnings` 黄色风险警示条） |
| 确认前微调提案内容 | **不支持** | **支持**（铅笔按钮拉起预填 `NewBotDialog`，提交仍归属同 `offerId`） | **不支持**（只读清单，仅全盘 Apply / Dismiss） |
| 跨设备幂等与回执重试 | 表单创建有幂等回执，无对话提案 | **支持**（`acceptedOffers` 原子锁定、失败自动 `reopen()`、`claim/release` 隐藏回执） | **支持**（`proposalDecisions` 两阶段回执 + `waiting` 排队 + `Retry notification`） |
| 建后冷启动首轮塑形 | **部分支持**（静态可编辑示例句，零隐式运行） | **支持**（`BotFirstScreen` 进度与环境修复 + 一次性 `BOT_FIRST_RUN_RULES`） | **不支持** |
| 对话内多字段表单 / 草稿收集卡 | **部分支持**（单题单框 `ask_bot_question`；` ```a2ui ` 仅 4 组件且只读） | **部分支持**（`bot item --ask/--option` 多问快速选项 + 专用向导卡） | **支持**（`show_card` 覆盖 `confirm`/`choice`/`form`/`draft`，禁采密钥） |
| 工程交付硬隔离与团队治理 | **支持**（Spec/Mandate/Seatbelt 验证器/无损冻结/多仓 DAG/团队签收） | **部分支持**（独立 Worktree Worker，但默认 `Full access`、安全偏软规则） | **不支持**（依赖底层 CLI 原生审批模式，无工程沙箱验证与 Spec 账本） |

---

## 4. 规划融合策略（推断与建议）

1. **绝不破开 5 层沙箱隔离**：复用现有本地受控 MCP 桥扩展极简只读盘点与声明式批量提案工具，零 Shell、零工作台主端口直连、零 `session.token` 外泄。
2. **融合双强补齐双短**：吸收 Paseo Bots 的「只读盘点 + 批量原子提案 + 服务端前置干跑 + 黄色风险警示条 + 配置快照一键回滚 + 通用结构化收集卡 + Prompt/能力边界透明」与 Orca Bot 的「一键应用 / 表单微调双路径同卡幂等 + 默认只读起步 + 首轮真实任务后一次性固化塑形」，同时严守 YSS「零隐式模型执行、不删不归档、目录核对前默认关闭、双主入口同权与团队只读禁写」红线。
3. **分阶段演进**：先收口 P0 现存 4 处断链与 2 处小缺陷，同步交付 P1 对话建 Bot 与轻量增强闭环；将自定义 Preset/默认值、Playbooks、`/learn` 技能提炼、脱敏配置包互导与受控跨 Bot 提问卡作为 P2 明确顺延项，避免单轮范围失控。

---

## 5. 未知与通道限制

- 本机 Paseo Daemon 未启动（`DAEMON_NOT_RUNNING`），按只读研究纪律未启动外部应用或改动外部进程，Orca 与 Paseo 的机制均以本机版本帮助、官方文档与 2026-12-08 开源 `main` 源码交叉核实；未做实机录屏压测。
- 严格遵循隐私边界，未读取本机 `~/.orca/bots/`、`~/.paseo/paseo.db` 及 `~/.paseo/plugin-data/` 中的任何用户个人会话与凭据。
