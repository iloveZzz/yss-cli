# YSS 需求与验收看板

## P4 双看板联动

**先打开[现有工作区增强](dist/workbench.html)**。沿用 App.vue、BotSpace、TaskTree、原有表单和同一套模拟工作，按需切到[任务看板](dist/workbench.html#board)、[Bot 运行看板](dist/workbench.html#bots)、[规格查阅](dist/workbench.html#spec)和[个人事项](dist/workbench.html#mine)。用 `pnpm build:workbench` 构建，不覆盖原有 P3 归档。

[任务看板](dist/workbench.html#board)默认收起工程、负责人和工作来源，点「更多筛选」展开。选择后再收起，已选条件应保留。缩窄窗口后从页头的「…」打开普通交办。执行记录的「工作明细」保留层级和列表。运行看板的「…」汇集协作记录、会话补充和工作树管理，补充只演示空态。

从[多 Bot 协作](dist/workbench.html#collaborations)打开 #53 的协作详情，回放首测记录，查原任务和两条验收。用「更多 → 协作记录」搜索 #51 或切换发起与接手助手。旧书签 [#delegations](dist/workbench.html#delegations) 直达记录抽屉。[两题回执 #42](dist/linked.html#collaborations) 在同一运行看板按参与者筛选。原型只演示保留的样例，工作树清单不操作本机文件。

### 设置与任务详情

- [助手设置](dist/workbench.html#assistant-settings)直接进入后端 Bot。试着关闭主动委派，返回看草稿，再进去保存。对照控制档位、上下文和历史。恢复前可以取消。样例仅保留在这次原型会话，不连接真实助手。
- [任务看板](dist/workbench.html#board)打开 #53，点「执行过程」，在本版步骤与任务记录之间切换。回放后按 Esc 逐层退出。宽屏点「展开详情」，左栏定位分工和验收，右栏仅保留最近三条动态。展开「验收依据」，核对 AC-MUI-19、联调证据和原文位置。#21 可查两个不同轮次。
- 工作台与原型复用设置直达区、过程入口、过程弹窗和流程回放。原型样例的修订与步骤仅供体验。服务端权限、实际送验及原件访问以工作台为准。

### 与现行工作台对照

| 原入口 | 可直接打开的主原型场景 |
| --- | --- |
| 需求与验收 | [按需求分组（默认）](dist/workbench.html) · [12 项需求双栏](dist/workbench.html#requirements) · [63 条验收看板](dist/workbench.html#acceptance) · [多选与交办](dist/workbench.html#guide) |
| 任务工作区 | [本版五阶段](dist/workbench.html#board) · [本版进展](dist/workbench.html#activity) · [层级](dist/workbench.html#tree) · [列表](dist/workbench.html#list) · [待我决定](dist/workbench.html#inbox) · [我的工作](dist/workbench.html#mine) |
| 规格与依据 | [原型摘录与关联工作](dist/workbench.html#spec) · [完整阅读专项](../2026-12-19-spec-playbook/dist/index.html) |
| Bot | [总览与本轮](dist/workbench.html#bots) · [助手会话与设置](dist/workbench.html#bot) · [调研](dist/workbench.html#research) · [助手配置专项](../2026-12-02-workbench-bots/dist/index.html) |

窗口、侧栏和标签按工作台现状绘制。窗口系统按钮只作位置参照。沿用任务与 Bot 的工作区样式，复用分栏、步骤、记录回放与动效组件。按键盘方向键选择步骤，Esc 收起。未授权、无记录、等待接收或已移出的内容不能通过回放补造。构建请先按现有方式准备本目录和 `../../ui` 的依赖，`pnpm build` 只更新两个 P4 单文件，保留历史原型。


### 两题与接收回执专项（另一组模拟工作）

[Bot 总览](dist/linked.html#bots) · [任务看板](dist/linked.html#board) · [我的事项](dist/linked.html#inbox) · [需求与验收](dist/linked.html#scope) · [规格](dist/linked.html#spec) · [操作说明](../../docs/spec/2026-12-24-acceptance-board/2026-12-24-acceptance-board-interaction.md#双看板与本版依据)

离线单文件，入口为 `linked.html`，源码在 `src/linked`。使用 `pnpm build:linked` 独立构建，保留已有主原型。答复和模拟回执仅在页面内存中生效。

## P2.2 与 P3 专项场景

直接打开 [离线交互原型](dist/index.html)。首次进入为 SCRM 研发群的林舟。右上角可以切换为产品苏晴或测试顾言。刷新或「重置」会还原演示。正式工作台、频道与 SCRM 工程不受影响。

[团队任务预览](previews/team.png) · [执行交接预览](previews/handover.png) · [验收范围预览](previews/coverage.png)

## 从我的工作开始

1. [待我处理](dist/index.html#mine)是默认首页。切到「个人计划」打开 #41，点「添加子任务」，只填名称，或带着名称调整范围和说明。[首页](previews/p22-home.png) · [原地加子项](previews/p22-child.png)
2. 在[需求进展](dist/index.html#scope)勾选两条，再从一行的「…」操作，比较本条和批量入口。用[已选示例](dist/index.html#guide)查看相关计划、复制草稿或转为交办。
3. 核对交办时比较无关联、普通相关和高度重复的确认方式。独立登记不会沿用原成果。切回[团队任务](dist/index.html#board)查看结果。

单文件模拟工作流，角色、历史数据和按钮位置与工作台可能不同。「我交办的」仅使用有创建人记录的示例。完整 Spec 阅读器、跨成员授权、剪贴板权限和网络重试在工作台核对。[操作对照与对应验收](../../docs/spec/2026-12-24-acceptance-board/2026-12-24-acceptance-board-interaction.md#从已选验收到下一步)

## 工作台 UI 对照（P2.1 历史材料）

以下保留旧图与既有场景。「我的待办」现为「我的工作」。默认入口和分级确认以上述 P2.2 操作为准。

在 `yss-cli` 的 `5a5bfbf0` 版本构建任务页，用相同的 AC-MUI-19 和 AC-MUI-33 对照 Chrome 中的渲染。两边都是模拟数据。原型保留身份切换、重置和更多任务分支，任务数及默认文案会有差异。

| 当前 UI | P2.1 原型 |
| --- | --- |
| [需求进展 · 已选两条](previews/ui-guide.png) | [展开引导](previews/guide.png) · [收起引导](previews/compact-guide.png) |
| [建个人计划](previews/ui-plan.png) | [核对范围和已有计划](previews/plan.png) · [添加子任务](previews/child.png) · [调整上级](previews/picker.png) |
| [准备 Bot 草稿](previews/ui-brief.png) | [四种用途与实时预览](previews/brief.png) |
| [交办任务](previews/ui-intake.png) | [填写](previews/intake.png) · [交付安排](previews/arrange.png) · [确认登记](previews/confirm.png) |
| [窄屏 · 390 × 820](previews/ui-narrow.png) | [相同视口](previews/guide-390.png) · [320 像素宽的上级选择](previews/pick320.png) |

看板直接复用任务模块的表格、状态、范围和表单样式。桌面抽屉宽 510 像素，窄于抽屉时用满窗口。小于 820 像素时收纳筛选项，小于 720 像素时工程栏移到顶部。P2.1 保留三条操作的结果说明、逐层返回和移动后路径预览，涉及 FR-ACB-21 至 FR-ACB-27、AC-ACB-58 至 AC-ACB-73。这些交互由原型演示。

## P2.1 从已选条款体验（历史）

[直接打开已选样例](dist/index.html#guide) · [已选操作区](previews/guide.png) · [窄屏](previews/selected.png)

1. 打开[建个人计划](previews/plan.png)，核对主需求和工程。点范围相交的 [#41](previews/detail.png)，输入[未提交说明](previews/note.png)，再[添加子任务](previews/child.png)。点“返回计划 #41”或 Esc 回去。重新进入只选 19，核对并独立创建，查看新增行。
2. 从新子项[调整上级](previews/picker.png)。按 FR-MUI-09 搜索，比较 #24 与 #30，检查路径再移动。原位置不可重复提交。右上关闭退出整个详情。
3. 重开已选样例，切换四种草稿用途，核对完整预览后转入交办。另试直接交办，在[交付安排](previews/arrange.png)选择暂不关联或业务确认，核对登记后零次执行。[逐步操作与限制](../../docs/spec/2026-12-24-acceptance-board/2026-12-24-acceptance-board-interaction.md#从已选验收到下一步)

## 按工作进入

[团队看板](dist/index.html#board) · [需求进展](dist/index.html#scope) · [我的工作](dist/index.html#mine) · [复测记录](dist/index.html#research)

- 在[看板](previews/task-board.png)先看任务和下一步，在[列表](previews/task-list.png)查上级编号。任务进度只统计直接子项，需求分组中的已关联数量只统计有团队工作的条款。
- 从[频道设置](previews/channel.png)核对工程和默认执行者。#52 的空位要经用户确认才关联助手，保存配置不会派发任务。
- 从[窄屏待办](previews/inbox-narrow.png)查看筛选分布。打开 [#32](previews/question.png)，模拟研发端离线后切换到产品经理提交答复，[等待接收](previews/answer-offline.png)与接续完成分别显示。
- [版本对照](previews/spec-diff.png)只统计条款行差异。进入 [#53 复测证据](previews/retest.png)，按原日期和次日核对结果，另外查看业务验收意见。

## 快速查看交付和验收

在团队任务点 [#50 交付目标](previews/detail-goal.png)，通过「配置执行 Bot」进入 [#52 独立审查](previews/detail-review.png)。点击 [AC-MUI-19](previews/detail-clause.png) 查看次日应有几条计划、实际查到几条，再从团队交付回到对应任务。未配置的岗位显示空位，点击「查看推荐助手」后才出现候选。关联和派发分别确认。

[窄屏详情](previews/detail-mobile.png) · [复测后](previews/detail-retested.png)

## P2.0 从会话查证

[助手会话](previews/chat.png) · [频道](previews/bot-channel.png) · [总览](previews/bot-overview.png) · [P3 历史截图 · 原委派页签](previews/bot-delegations.png) · [窄屏目录](previews/bot-catalog.png)

左上箭头返回看板。搜索 #40 可进入频道原话题，搜索 #16 可查看[个人单聊](previews/bot-direct.png)。总览支持按 Bot、工程和记录类型筛选。仅 #50 至 #53 有交付画布样例。桌面分隔线支持拖动及双击复位。右上角头像展开演示身份与重置。创建、多选删除、图片上传和真实模型调用不在演示范围内。


[前端与原型对照截图](../../docs/spec/2026-12-24-acceptance-board/2026-12-24-acceptance-board-interaction.md#前端效果对照) · [进入 Bot 话题](dist/index.html#bot) · [直接体验复测样例](dist/index.html#research) · [跨助手预览](previews/evidence.png) · [回看首测](previews/round.png)

- 在团队任务点 #51 的移动端 Bot 进入话题。任务详情中的「Bot 工作记录」展开轮次，「调研与成果」打开当前组合。助手列表和顶部话题可切换，点「委派」看交付路径、关联范围与共享设置。
- 先在 #51 写一条未发送的草稿，打开画布，选择「验收范围」。点会话中的 E53-1，先看 #53 的证据，再点「定位原轮次 · R53-1」。点「返回 #51 → 返回画布」，核对输入和画布视图。窄屏一次只展示一个面板。
- 点输入区的键盘图标，进入「技能」填写参数后打开工作记录。取消应留在原处。保存后可临时查看记录，一键返回技能。会话发送、画布、技能和清空均为本地模拟。

## 工作台布局

按当前工作台浏览器端的默认 Grok 浅色、绿色、柔和效果展示。桌面点击左侧[工程图标](previews/projects.png)筛选团队任务，再点同一工程恢复全部。小屏可在顶部工程栏或[筛选](previews/mobile-filters.png)选择工程。使用顶栏[搜索](previews/search.png)或 ⌘K / Ctrl+K 打开当前身份可见的任务或条款。后退、前进只在本页签历史内移动。铃铛打开我的待办。右上角的说明与重置只作用于原型。

## 试一次从草稿到交办

1. 在「需求进展」勾选 AC-MUI-01、AC-MUI-02，打开[准备 Bot 草稿](previews/brief.png)。切换用途，改写说明和预期成果，在实时预览核对引用。复制或返回均不登记任务。
2. 选择「只读复验 → 转为交办」，或从已选栏直接[交办任务](previews/intake.png)。核对两条验收共同关联的 FR-MUI-01，选择执行工程。单选 AC-MUI-19 可试[多个主需求候选](previews/primary.png)。
3. 点「核对交办」，检查[确认页](previews/confirm.png)的执行 Bot、负责人和共享范围。模拟登记后打开原任务，执行次数为 0。重放相同交办将回到原编号。

[窄屏草稿](previews/draft-narrow.png)可滚动查看全文。未登记内容仅在本页暂存，切换身份、刷新或重置会清除。再次从已修改的草稿转入时以最新草稿为准。

## 三个工作视图

- [团队任务](previews/team.png)默认展示层级。按顾言筛选，核对四个匹配项和 #50 的 1/3 整体进度。搜索 #52 可精确定位，路径里的上级单独显示。
- [需求进展](previews/coverage.png)按 FR 分组，支持切换[验收看板](previews/acceptance-board.png)。选中 AC-MUI-19 再搜索 AC-MUI-23，点击「查看已选」核对实际交办范围。
- [我的待办](previews/inbox.png)可按类型、状态或编号筛选，已处理默认折叠。使用个人提醒左侧复选框办结，展开「已处理」可恢复。
- 窄屏点搜索框旁的筛选图标展开条件。页签间独立保留查询和筛选。身份切换与重置清空选择和筛选。

## 先看一条结论去了哪里

用林舟身份选「Bot → 载入复测样例 → 确认载入」，也可[直接打开复测样例](dist/index.html#research)。样例推进 #50 至本地交付，未申请业务验收。默认打开文件仍从待配置的 #52 开始。带标记的链接在初次加载时生效。

![Bot 工作区的复测结论和采用关系](previews/research.png)

1. 看「历史演进与版本对比」，在 M1、M2、假设 M3 间切换。展开 E53-1、E53-2 回查两轮联调。M3 无本次证据。
2. 从「发现与采用」分别查 R52-1、R51-2、R52-2。点击执行下的主题回到结论。两位审查助手共用 #52，轮次各自署名。试着解除并恢复关联。
3. 在顶栏话题下拉中点「清空会话」，再切换苏晴看共享成果。切回林舟，在「委派」底部撤回调研共享，再以顾言查看。重置后从 #51 的「Bot 工作记录」进入，试用「返回原位置」。

[会话回放](previews/chat.png) · [首审追踪](previews/trace.png) · [组合对比](previews/comparison.png) · [窄屏](previews/narrow.png)

主题和执行记录为预设样例，采用判定读取模拟修复回执的引用和成果。清空、可见范围与撤回只改变当前页面的演示状态。单文件包含样例数据，不提供真实数据隔离、持久删除或生产鉴权。请勿输入真实敏感信息。

## 审查修复复测

- [旧版多条](previews/version.png)　从「交办任务」选「旧版多条」，核对 19 和 33，确认采用 93315c1 后登记。仅采样该版两行，旧版工作不计入本版。
- [异常待办](previews/incident.png)　林舟从「我的待办」核实 #21，等待环境，模拟恢复，确认开始修复。两次尝试仍可追溯。
- [追加送验](previews/delivery.png)　#50 本地交付时间与业务送验分开显示。#52 的技能推荐、选用和模拟回执分别可见。#32 接续前复核派发权限。

## 建议试用顺序

| 想验证什么 | 演示操作 | 观察结果 |
| --- | --- | --- |
| 在频道说一次 | 「交办任务」依次试「四仓核对」「单项复验」「继续原任务」「只查询」 | 工程维护无需 Spec。简单任务只生成一项，重复消息可以回原工作。查询不建卡。登记和授予本次执行权限分开 |
| 任务和委派分开 | 从 #54 改派给运维 Bot，确认只读执行，停止并核对退出，再交给林舟接管 | 保留 #54 编号、每次尝试和交接记录。执行中不允许直接换人。频道设置中的默认维护助手用于新工作 |
| 按职责拆分 | 在 #52 配置审查 Bot 并只读派发，模拟审查回执，回 #51 生成 M2，再到 #52 独立复审，可在复审前换助手。去 #53 复测 | #50 始终三个交付子项。M1 审查和 M2 复审同属 #52。#53 的首测失败与复测成功都能查到 |
| 人工验收 | 从 #53 回 #50 邀请苏晴，切到苏晴的「我的待办」，退回补充。林舟补充再送审，由苏晴确认 | 验收只覆盖 M2 × B7 的取消后补建分支，不代替其他分支、权限检查或整条 AC 的结论 |
| 异步答复 | 打开 #32，试改派给顾言，研发端离线，切换成员提交答复。重连后重放回执 | 只有当次指定成员可答复。答复决定复测顺序，不授权工程写入；重复投递不重复接续 |
| 中断与恢复 | 重置后重复离线答复，改选「模拟原端重启」或「模拟进程退出未知」，切回林舟 | 普通重连与进程中断分开。未知时先核对原进程退出，中断后确认续办，接续已发生时仅补回执 |
| 规格变化 | 「需求进展 → 版本对照」查看两份采样快照。在 #32 离线答复后分别模拟无关条款、失权条件变化、原稿不可用 | 无关变化正常接续，受影响分支暂停。核实条件后重新转问，旧答复留在历史。#27 和 #50 不跟着重跑 |
| 团队统计 | 在「需求进展」查 AC-MUI-33，切换角色。林舟回到团队任务，把工作来源切为「个人与本机」，可在 #41 下加子任务 | 共享交付、个人工作、试验结果和业务意见分别呈现。个人计划和单聊不参与团队统计 |

## 体验边界

- 当前为本地演示。样例使用移动端 MVP 的条款目录与摘录，版本对照固定于采样时。身份、授权、技能执行、服务保存、重启、验收与证据均为模拟。没有调用真实模型、团队服务或 Git 操作。
- 交办按示例关键词和所选条款匹配，支持只读演示。同一可见范围下，按目标、用途、成果、执行工程、负责人、职责、初始执行者、交付终点及分支、版本、主需求及条款集合识别本页重复交办。未实现通用语义识别、后台自动调度、多设备持久化、真实版本扫描或签收。
- 三个页签复用同一组本地状态。关闭自动同步时隐藏其他成员的团队入口，关闭期间新登记的工作仅在本机显示。身份切换只演示可见范围。任务和 Bot 可切换，其余主导航仅示意所在位置。
- [主规格评审稿](../../docs/spec/2026-12-24-acceptance-board/2026-12-24-acceptance-board-spec.md) · [方案与审查](../../docs/spec/2026-12-24-acceptance-board/2026-12-24-acceptance-board-design.md) · [P2.1 走查与差异](../../docs/spec/2026-12-24-acceptance-board/2026-12-24-acceptance-board-interaction.md)。交互说明中的 514b8bc8c5a6 对应上一轮走查。当前样式对齐版的单文件 SHA-256 为 `eb675ba58569678247a2ca98f283565978d72c7fc4f0108aeb5f1becca70e96a`。

## 本地构建

使用 pnpm 10.32.1，执行 pnpm install --frozen-lockfile、pnpm typecheck、pnpm build。开发预览用 pnpm dev。沿用仓内 2026-12-19-spec-playbook 的 Vue、Vite、TypeScript 和单文件构建配置及依赖锁。shadcn-vue 源码、许可与逐文件摘要见 component-sources.json 和 SHADCN-LICENSE.txt。构建时直接复用同仓 ui/workbench-styles.ts、ui/src/styles/appearance.css、[任务看板样式](../../ui/src/views/Tasks/components/board.css)、ui/src/views/Bots 的四份样式与 ui/src/assets，请保留同仓路径。成品 dist/index.html 已将样式和图片内联。原型语义映射、焦点和浮层规则取自 yss-design-ui。局部样式仅对本原型生效。
