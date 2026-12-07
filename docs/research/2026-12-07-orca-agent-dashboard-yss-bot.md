# Orca 智能体仪表盘与 YSS Bot 总览分析结论报告

2026-12-07 · 面向 YSS 工作台产品与研发 · 已完成首版业务澄清

## 结论

**在独立的「Bot 工作区」增加总览，同时汇总普通 Bot 会话和基于 Spec 的工程交付。** 让操作者在同一入口发现需要答复、核对、恢复或验收的工作，再定位原问题、原工程任务或原 Spec 办理。总览同时提供进行中和近期结果，方便核对等待原因、执行宿主和交付进度。

首版范围和办理方式已由用户确认。普通问题点开原问题卡再答复。已绑定 MR 的 L0 只读分诊在工程卡片单列摘要，醒目的「待你处理」角标按需要人工办理的事项计数。典型场景中，一条 Mandate 正待答复，另一项工程新增一条尚未阻塞交付的 CI 分诊建议，角标计 **1**。

## 一、Orca 实测与调用链

### 本机观察

macOS 安装版为 **Orca 1.4.294**，对应源码标签 `v1.4.294`，提交 `da592e06`。用户截图中，左侧 Bots 显示「1 个需要你」，中央智能体仪表盘显示「共 0 个」，右侧阿里云事项 **#5** 显示已完成。随后在本机执行只读查询，得到以下结果。 [Orca v1.4.294](https://github.com/stablyai/orca/releases/tag/v1.4.294)

| 只读查询 | 同轮观察 |
| --- | --- |
| `orca agent list --json` | 7 条 `chat`，状态均为 `done`。 |
| `orca worktree list --json` | 0 个工作树。 |
| `orca bot item list --bot 'YSS Spec 规格工程师' --status needs-you --json` | 事项 **#2** 为 `needs_you`。 |
| `orca bot item show 5 --json` | 事项 **#5** 为 `done`，可追到完成标准、创建、评论和状态变更。截图同时显示用户答复与最终回报。 |

### 三个入口读取什么

| 入口 | 从哪里读取 | 用户动作与结果 |
| --- | --- | --- |
| **智能体仪表盘** | 终端状态、Agent Hook 和工作区内的原生聊天状态进入工作区会话索引。`buildDashboardSnapshot` 按工作区读取 `agentStatusByPaneKey.projection.list(worktreeId)`。`blocked/waiting` 显示为「需要你」，`working/monitoring` 显示为「工作中」，`done` 显示为「已完成」。空闲默认隐藏。 | 可按项目、工作区和 PR/MR 状态筛选。卡片定位原终端或原生聊天。窗内视图和独立窗口复用快照构造。 [快照构造](https://github.com/stablyai/orca/blob/da592e06dd8230636db21764c6914c3f3078da48/src/renderer/src/components/dashboard/snapshot/build-dashboard-snapshot.ts#L110-L136) · [分栏规则](https://github.com/stablyai/orca/blob/da592e06dd8230636db21764c6914c3f3078da48/src/renderer/src/components/dashboard/snapshot/dashboard-card-bucket.ts#L6-L18) · [卡片定位](https://github.com/stablyai/orca/blob/da592e06dd8230636db21764c6914c3f3078da48/src/renderer/src/components/dashboard/navigation/reveal-dashboard-agent.ts#L11-L45) |
| **Bot 主页事项** | 界面调用 `bots.items.owner.list/show`，CLI 调用 `bots.items.list/show`。Bot 所在主机的 `bot-items.sqlite` 保存事项当前状态和追加式事件。 | 事项可保存完成标准、反馈、原聊天、工作区或 PR 链接。会话结束后，事项仍能等待用户。答复校验当时的原问题，重试同一请求可读回已保存结果。主机先存答复，再异步投递给 Bot。 [界面 RPC](https://github.com/stablyai/orca/blob/da592e06dd8230636db21764c6914c3f3078da48/src/renderer/src/components/bots/items/use-bot-items.ts#L303-L331) · [事项存储](https://github.com/stablyai/orca/blob/da592e06dd8230636db21764c6914c3f3078da48/src/main/bots/bot-items-store.ts#L1-L2) · [答复校验](https://github.com/stablyai/orca/blob/da592e06dd8230636db21764c6914c3f3078da48/src/main/bots/bot-items-owner.ts#L74-L103) |
| **实验性活动收件箱** | 从 Agent 活动与各 Bot 的有效待答事项读取摘要，维护已读和清除标记。只有来自在线主机的最新读取能确认事项已离开待答。 | 跨 Bot 发现问题后可打开原事项。遇到离线或刷新失败时保留最后一次读取的问题。 [v1.4.283 发布说明](https://orca.dev/changelog/1-4-283) · [v1.4.288 发布说明](https://orca.dev/changelog/1-4-288) · [离线与有效性判断](https://github.com/stablyai/orca/blob/da592e06dd8230636db21764c6914c3f3078da48/src/renderer/src/components/activity/inbox/activity-inbox-bot-item-reads.ts#L69-L114) |

```mermaid
flowchart LR
    Sessions["工作区会话状态"] --> Dashboard["智能体仪表盘"]
    Sessions --> Inbox["活动收件箱"]
    Items["Bot 事项与问题事件"] --> Home["Bot 主页与事项详情"]
    Items --> Inbox
    Inbox --> Origin["原会话或原事项"]
```

截图中的差异符合这三条读取路径。旧看板汇总可见的工作区会话，Bot 左栏汇总持久事项。即使当前聊天都已结束，仍可能有一个业务决定等用户答复。Orca 有同类公开报告。官方把旧仪表盘保留给已启用的用户，并在活动收件箱新增跨 Bot 待答汇总。 [问题 #46232](https://github.com/stablyai/orca/issues/46232) · [会话仪表盘文档](https://orca.dev/docs/model/agents-sessions#agent-dashboard) · [活动收件箱更新](https://orca.dev/changelog/1-4-288)

## 二、YSS Bot 现状和可复用能力

对照 `yss-cli` 的 `dsh@8b7329d`。本机已安装 DSH 插件内的 CLI 版本为 `3.24.0`，自报构建来源为 `7c840fc` 工作树。下表的软件行为依据这个源码基线与现行规格，此次运行调用取证覆盖 Orca。YSS 的双入口场景需要在同一候选版本上验收。

| 现有入口 | 已有权威记录与可复用能力 | 总览应补足的内容 |
| --- | --- | --- |
| **普通 Bot 会话与「待处理」抽屉** | `GET /api/bots/attention` 聚合待答、停止核对与中断。界面合并当前浏览器保留的受理请求与停止核对标记。点击进入原会话和原轮，请求结果不明时按原 `requestId` 读回。 [待处理接口](../../workbench-node/src/local-bots.ts#L136) · [原轮定位](../../ui/src/views/Bots/index.vue#L390) · [受理回查](../../ui/src/views/Bots/hooks/useBots.ts#L301) | 摘要显示当前问题、接手 Bot、原轮状态以及下一步。页面重新连接后按服务器确认的原轮读回。本机待核对的操作意图带其来源与原请求标识。 |
| **Spec 工程任务** | `GET /api/bots/deliveries` 提供任务列表。工程任务持有来源 Spec、候选与冻结版本、实现轮和只读核对轮。证据和人工验收回执绑定验收项及冻结版本。 [交付读模型](../../workbench-node/src/bot-delivery.ts#L964) · [原 Spec 验收入口](../../ui/src/views/Bots/components/DeliveryPanel.vue#L644) | 明确当前在等证据、独立核对还是人工验收。用户从总览可到原 Spec 上对应的任务及当前冻结版。旧版本的回执仍可回查。 |
| **Mandate 与统一队列** | `GET /api/queue` 暴露工程、状态、原请求、关联任务与修订。Mandate 保存业务待答、越界、预算和撤权处置。写入任务遇重启时按原规则暂停并核对，撤权保留进程封闭依据。 [队列引用与状态](../../workbench-node/src/unified-queue.ts#L15) · [重启对账](../../workbench-node/src/unified-queue.ts#L600) · [挂起卡](../../ui/src/views/Bots/components/DeliveryAutonomyPanel.vue#L625) | 同一挂起同时在队列和任务详情可见时，总览只计一次。显示实际原因和原办理位置。排队、运行、受控验证、等待核对和撤权保留各自的状态。 |
| **绑定 MR/CI 的 L0 分诊** | 仅处理已显式绑定的 MR。逐条归因，按 Spec 范围分流。只有合规项可带入待审草稿，旧头提交或旧 Spec 的结果可回看。 [有界自治 FR-06](../spec/2026-12-07-bot-bounded-autonomy/2026-12-07-bot-bounded-autonomy-spec.md#fr-06-已绑定-mrci-的-l0-只读-observe-分诊与-spec-治理红线) | 在对应工程卡片提供当前分诊摘要、最近成功核对时间和原分诊入口。按实际交付状态表达暂停或验收条件。 |

显示执行宿主时读取本轮受理或执行记录。普通 Bot 和 Mandate 分别可走 Pi RPC 或 DSH ACP。手动工程派发的当前调用路径使用 DSH ACP。Bot 配置与运行记录均可供追溯，卡片筛选使用后者。 [普通轮次](../../workbench-node/src/local-bot-rounds.ts#L975) · [Mandate 执行](../../workbench-node/src/bot-mandate.ts) · [手动工程派发](../../workbench-node/src/bot-delivery.ts#L2079)

### 沿用的既有决定

- **产品入口。** Bot 是工作台中的独立模块，有自己的会话、频道和工程任务入口。工程协作沿用已确认的 `OQ-BOT-FUSION-01`，任务、授权和验收记录由 YSS 持有。 [Bot 路由](../../ui/src/router/index.ts#L61) · [工程协作规格与裁决](../spec/2026-12-06-bot-spec-delivery/2026-12-06-bot-spec-delivery-spec.md#L15)
- **原问题、原请求和原轮。** 普通待答回到原问题。结果未知时先核对原请求，已受理时定位同一轮。重连或刷新按可核对的记录显示，终态中断标记已核对仅关闭提醒。 [Bot 基础版 FR-28～FR-29](../spec/2026-12-02-workbench-bots/2026-12-02-workbench-bots-spec.md#fr-28-从待处理入口定位原轮)
- **原 Spec 与版本。** 人工验收回到原 Spec，逐项核对候选、证据和必需的只读核对。提交时核对权限及当前任务修订，回执链接当时采用的版本。 [工程协作 FR-06～FR-07](../spec/2026-12-06-bot-spec-delivery/2026-12-06-bot-spec-delivery-spec.md#fr-06-由人在原-spec-核对并记录结论)
- **有界自治。** 沿用逐轮只读默认和显式 Mandate，沿用已有撤权、重启、纯业务待答及 L0 分诊裁决。独立 Electron 桌面和 DSH 插件沿用同一工作台数据口径，首期验收基线为 macOS Apple 芯片。 [有界自治既有裁决 Q3、Q5～Q9、Q11](../spec/2026-12-07-bot-bounded-autonomy/2026-12-07-bot-bounded-autonomy-spec.md#澄清决定追溯表)

## 三、首版总览的产品规则

| 视图 | 覆盖与显示口径 | 点开后到哪里 |
| --- | --- | --- |
| **待你处理** | 普通 Bot 当前待答、受理或停止核对、需核对的中断。工程侧包含需要人处置的 Mandate 挂起、暂停或撤权核对，以及具备条件的人工验收。展示当前原因、相关 Bot 或工程和上次核对时间。 | 原问题卡、原回执、队列核对或工程任务详情。工程验收定位原 Spec 与当前候选。 |
| **进行中** | 正在排队、运行、受控验证或等独立核对的工作。保留实际子状态。同一工程任务的队列条目和执行轮归到同一任务摘要。分诊有独立入口和摘要。 | 原轮、工程任务、相关队列或分诊详情。 |
| **近期结果** | 普通会话按原轮显示已结束、失败、停止或中断。工程任务按生效回执显示已验收或已退回，并附当前或历史冻结版。 | 原回报、证据、冻结差异或验收回执。 |

总览角标和待处理列表采用同一范围与统计规则。同一来源的同一个办理事项即使出现在多个入口也只计一次。用户只打开总览或原记录时继续保存待处理状态，已有的「标记已核对」按原条件办理。L0 分诊建议显示为工程摘要。若工程任务后来真实进入挂起或验收核对，角标反映这个工程待办。

建议在 `workbench-node` 复用现有普通轮次、工程交付、Mandate、队列和分诊记录计算授权范围内的摘要。按原 ID 和原修订关联，使用现有实时修订通知触发刷新，断线后读回权威记录。聚合页与角标共享一次读回，摘要按权限显示，并在加载异常时注明最后成功核对的时间。正文、差异和完整日志由原详情页按需读取。 [实时状态订阅](../../workbench-node/src/transport/realtime/hub.ts#L331)

## 四、首版验收场景

| 场景 | 可观察结果 |
| --- | --- |
| **两类任务同时需要人** | 普通 Bot 有一条待答，另一项工程已具备人工验收条件。同一总览显示两项，角标为 2。分别点开原问题卡和原 Spec 的当前冻结版本。 |
| **原问题在另一入口已处理** | Electron 和 DSH 插件使用同一候选与数据目录。从总览定位普通问题时，若另一入口已提交，读回并显示现有答复。已经生效的原轮与答复保持同一身份。 |
| **同一挂起有多个入口** | 同一条 Mandate 业务问题能从任务详情及队列回查，总览只计一次。答复、核对或恢复时按原请求和当前修订处理。重启后按已有规则显示暂停或撤权待核对。 |
| **L0 分诊和人工待答同时出现** | 一条有效 CI 分诊建议出现在对应工程摘要，点开可见原分诊来源。另有一条 Mandate 待答时，总览角标为 1。交付后来真实挂起时，按新的工程待办显示和计数。 |
| **原轮结束，工程尚待核对** | Bot 执行轮已结束而必验凭证仍缺失，工程卡指出缺项。验收时链接当前冻结候选。候选换版后，旧回执仍指向各自的历史版本。 |
| **短时断线或视图刷新失败** | 有上次可见数据时保留最后核对结果和时间，明确待刷新。连通后按原对象读回。权限撤回后的受限分诊正文按既有规则收起。 |

首批试点可记录三项现象：从总览定位到可办理原对象的操作次数、有效待办漏显情况、同一请求是否产生重复记录。这些指标用于判断总览是否减少查找成本。

## 五、澄清结果与后续归属

| 决策 | 2026-12-07 用户确认 | 区分不同选择的场景 | 答复定位 |
| --- | --- | --- | --- |
| **BOT-OV-01 首版覆盖范围** | **同时汇总两类**。覆盖普通 Bot 会话与既有 Spec 工程交付。 | 一个普通待答和一个工程待验收同时发生时，两项都进入总览。 | 本聊天交互提问 `call_c67a244768854a7bac26616a369b3784` 第 1 项。 |
| **BOT-OV-02 总览内的办理动作** | **定位原问题卡**。首版在总览发现事项，在原位置办理。工程授权、写入恢复和验收沿用各自原入口。 | 从总览打开「按自然月还是账期」后，操作者在原会话问题卡提交答复。 | 本聊天交互提问 `call_66ed679681944507a878a4bc14248e75` 第 1 项。 |
| **BOT-OV-03 L0 分诊计数口径** | **分诊单列摘要，角标计 1**。分诊摘要可点击进入工程任务，待办角标计真实人工待办。 | 新增一条尚未造成挂起的 CI 建议，同时有一条 Mandate 待答。工程卡展示分诊，角标只计 Mandate 待答。 | 本聊天交互提问 `call_66ed679681944507a878a4bc14248e75` 第 2 项。 |

建议将「Bot 总览」的入口和导航规则归到《YSS 工作台 Bot 基础版》，引用工程协作与有界自治的原规则、版本和验收回执。事项时间线、总览内快捷答复和独立于 Spec 的跨会话长事项可用真实使用样本评估。协作角色扩展、跨设备提醒和独立弹窗列为后续候选。

既有裁决核对范围为目标仓当前 Spec、本聊天和模板词汇表。目标仓缺少业务 Issue Tracker 配置，本聊天也没有指定相关业务工单。报告使用上述已读取资料和本聊天实际答复。当前交付为分析报告与首版范围澄清，运行验收以同版本候选的实测为准。
