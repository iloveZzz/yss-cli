# YSS Bot 桌面工作台 · 毛毡版

[打开总览](../../../prototypes/2026-12-12-yss-bot-desktop-experience/dist/index.html)　·　[查看写入确认](../../../prototypes/2026-12-12-yss-bot-desktop-experience/dist/index.html#inbox/order)　·　[单次切前台](../../../prototypes/2026-12-12-yss-bot-desktop-experience/dist/index.html#inbox/print)　·　[评审前原型](../../../prototypes/2026-12-12-yss-bot-desktop-experience/reference/before-review.html)　·　[交互说明](./2026-12-12-yss-bot-desktop-experience-interaction.md)

延续[工作台 Bot 基础版](../2026-12-02-workbench-bots/2026-12-02-workbench-bots-spec.md)和 [ui/DESIGN.md](../../../ui/DESIGN.md) 的页面结构。用户依旧从左栏选助手，从三栏总览找待办，在原话题答复或审批。与[新版移动工作台](../2026-12-12-yss-bot-mobile-experience/2026-12-12-yss-bot-mobile-experience-design.md)共用蓝色气泡、九个角色、工作台图标、两张审批插画和背景图。

![相同尺寸下的队列与总览。左侧为评审前，右侧为本次优化](./visuals/comparison.png)

## 保留原操作，减少相互干扰

| 当前任务 | 这一版的处理 |
| --- | --- |
| 浏览待办 | 顶栏统一显示全部待办数。标题下不重复计数，未筛选时只显示一行筛选控件。[筛选后](./visuals/filtered.png)展示匹配数量和清除按钮 |
| 调整窗口 | 在默认侧栏宽度下，窗口达到 1041 px 才自动展开左栏。960 至 1040 px [默认保留三栏](./visuals/medium.png)。手动展开后若内容空间不足，[快捷定位](./visuals/manual-columns.png)可直达三个分区。低于 960 px 用抽屉打开左栏 |
| 等待处理 | 答复或审批是当前任务。底部明确标为下一轮草稿，保持可编辑。排队内容默认折叠为一行，显示数量和最新内容。展开后队列独立滚动，保留停止入口 |
| 收到回执 | 以图标、明确文案和颜色区分[已批准](./visuals/allowed.png)、[继续只读](./visuals/declined.png)、[核对中](./visuals/checking.png)、[跨端冲突](./visuals/conflict.png)和[未送达](./visuals/failed.png)。决定与执行结果分开，回执属于产生它的轮次 |
| 继续处理 | 按现有筛选条件显示下一条待办标题。由用户主动打开，筛选范围内已处理完时回总览。长会话保留阅读位置，可[回到最新](./visuals/history.png) |

## 图形的位置与含义

![九个助手头像、常用入口图标和两张审批插画](./visuals/felt.png)

[下载原图和头像对应表](./visuals/YSS-Bot-desktop-felt.zip)　·　[移动端原图](../../../prototypes/2026-12-12-yss-bot-mobile-experience/src/art/felt/)　·　[桌面端图形样式](../../../prototypes/2026-12-12-yss-bot-desktop-experience/src/felt.css)

| 场景 | 本次更新 | 沿用的桌面操作 |
| --- | --- | --- |
| [总览](./visuals/overview.png) | 顶栏用蓝色气泡。左栏、待处理、进行中和近期结果使用工作台毛毡图标。浅色玻璃面板上保留白色任务卡 | 托管在原工作台顶栏和左栏中，保留三项筛选、三栏看板、计数和整卡跳转 |
| [账单答复](./visuals/bill.png) | 话题、成员列表、搜索和消息沿用同一张脸。频道叠放实际成员的头像 | 选项带入答复框，编辑后提交，下轮队列与输入区留在原位置 |
| [写入确认](./visuals/write.png) | 文件和放大镜位于右侧。将「编辑目标」「拟批准范围」分别写为「当前已知改动」「本轮可写目录」。拒绝动作明确写为「拒绝写入」，旁边说明会继续只读分析 | 保留检出信息、目录和两个按钮的原顺序。原卡一次选择并显示回执 |
| [单次切前台](./visuals/print.png) | 前后叠放的窗口表示一次切换。插画只用于识别操作类型 | 核对目标应用、精确窗口及单步动作，继续在原卡批准或拒绝 |
| [工程任务](./visuals/delivery.png)与[移动设备](./visuals/devices.png) | 工程任务入口和抽屉使用显示器，近期结果保留勾选文档。设备设置沿用表单与状态文字 | 仍从左栏打开工程任务，从本机设置进入移动设备 |

审批卡内容宽度小于 595 px 时隐藏插画。目录和文件路径使用 12.5 px 等宽字，目录分行显示，可一起复制。范围信息直接显示，无需点击图片展开。返回、搜索、停止、权限等操作保留线性图标与已有名称。文字明确说明状态和权限，头像只辅助辨认助手。

## 如何选择助手头像

[助手设置](./visuals/settings.png)　·　[更换 Bot 头像](./visuals/picker.png)　·　[应用后](./visuals/swapped.png)

沿用[桌面头像选择与历史回退](../2026-12-08-bot-avatar/2026-12-08-bot-avatar-spec.md)。打开选择器后，主预览直接显示最终的毛毡角色。切换原有造型与颜色时，若其他助手使用相同角色，预览下显示[同款提示](./visuals/duplicate.png)，仍允许应用。点「应用」后，本次演练里的侧栏、当前话题、频道组合和总览共同更新。点「取消」保留原头像。

示例中后端研发使用橙色菱形，前端验收用薄荷绿方块，运行分析用青色半圆。「订单协作频道」由后端研发和运行分析组成。角色取决于造型和配色，与名称、职位和列表顺序无关。

[原型映射表](../../../prototypes/2026-12-12-yss-bot-desktop-experience/src/felt.ts)让 6 种造型和 8 种配色共享 9 张原图，多个组合可能对应同一张脸。48 组的具体分配是本次设计建议。助手身份继续以原记录为准。原型不保存真实设置，未连接手机或同步服务。

## 工程复用和验证

- [桌面样式](../../../prototypes/2026-12-12-yss-bot-desktop-experience/src/desktop-refresh.css)使用主色 `#365FD5`，在[背景图](../../../prototypes/2026-12-12-yss-bot-desktop-experience/src/art/tide.svg)上叠加暖杏色与浅紫色。支持背景模糊时启用半透明表面，其他环境使用浅色实底。系统设置减少动态效果时，角色不播放回应动效。
- 沿用 [WorkbenchTopBar](../../../ui/src/components/WorkbenchTopBar.vue)、[BotSidebar](../../../ui/src/views/Bots/components/BotSidebar.vue)、[BotOverviewPanel](../../../ui/src/views/Bots/components/BotOverviewPanel.vue)、[BotTopicTabs](../../../ui/src/views/Bots/components/BotTopicTabs.vue)、[BotAvatarPicker](../../../ui/src/views/Bots/components/BotAvatarPicker.vue)、[BotQuestionCard](../../../ui/src/views/Bots/components/BotQuestionCard.vue)、[BotQueuedNotesBar](../../../ui/src/features/bot-delivery/ui/BotQueuedNotesBar.vue)、[BotComposerInput](../../../ui/src/views/Bots/components/BotComposerInput.vue) 和 [MobileDevicesSettingsPanel](../../../ui/src/views/Settings/components/MobileDevicesSettingsPanel.vue)。
- [原型会话](../../../prototypes/2026-12-12-yss-bot-desktop-experience/src/Thread.vue)按 [BotRoundCard](../../../ui/src/views/Bots/components/BotRoundCard.vue) 和 [Bots/index.vue](../../../ui/src/views/Bots/index.vue) 组装会话轮次、审批卡和底部工具。待答阶段由原型的 [AnswerCard](../../../prototypes/2026-12-12-yss-bot-desktop-experience/src/AnswerCard.vue) 使用同一组桌面基础控件，答复后回到原问题卡。[队列](../../../prototypes/2026-12-12-yss-bot-desktop-experience/src/QueueShelf.vue)复用原有排队组件。[审批卡](../../../prototypes/2026-12-12-yss-bot-desktop-experience/src/ApprovalCard.vue)和轮次状态使用离线数据。正式 ui 未改动。
- 离线 Chrome 实测 720 × 540、800 × 600、900 × 640、960 × 640、1024 × 768、1280 × 720、1366 × 768、1440 × 900、1536 × 864 共 9 组窗口。总览、答复、写入和切前台共 36 个画面，所查布局区域无横向溢出。默认队列折叠时，答复、审批和停止按钮都在可见区。
- 另检查 959、960、1024、1040、1041、1120、1366 px 下的总览、手动侧栏和分区定位。在 1280 × 720 的打印预览中，[排队八条并展开](./visuals/queue.png)时对话区为 350 px，收起后为 515 px。900 × 640 下分别为 288 和 435 px。这些数字来自离线样例，未测试真实服务的排队上限。

按 Option / Alt + V 只切换视觉主题，保留改进后的操作。要比较旧行为，请打开页首的评审前快照。

[工作台原样式总览](./visuals/current-overview.png)　·　[原样式答复](./visuals/current-bill.png)　·　[窄窗口](./visuals/compact.png)　·　[评审前截图](./visuals/before-review/overview.png)　·　[初版探索](../../../prototypes/2026-12-12-yss-bot-desktop-experience/reference/exploration.html)
