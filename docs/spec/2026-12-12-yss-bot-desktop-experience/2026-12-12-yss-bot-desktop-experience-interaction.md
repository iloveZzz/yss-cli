# 桌面端交互说明

[打开原型](../../../prototypes/2026-12-12-yss-bot-desktop-experience/dist/index.html)　·　[同尺寸对照](./visuals/comparison.png)　·　[设计说明](./2026-12-12-yss-bot-desktop-experience-design.md)

## 先看图形在页面里的变化

- 打开[写入确认](../../../prototypes/2026-12-12-yss-bot-desktop-experience/dist/index.html#inbox/order)，对照左栏、顶栏话题和回复里的橙色菱形。进入右上角「助手设置」，点击头像，左边预览最终角色，右边保留[人物款式和配色](./visuals/picker.png)。其他助手使用同款时提示姓名，用户仍可应用。
- 点「应用」后，当前助手在侧栏、话题、消息、频道组合和总览中的头像会一起变化。[搜索结果](./visuals/search.png)中也沿用该助手的头像。点「取消」放弃这次选择。刷新后恢复示例数据。
- 按住助手或话题，头像轻微倾斜。等待处理、收到回执或任务完成时，当前助手短暂回应一次。回看已经打开过的待办或回执不会循环播放。系统开启减少动态效果后保持静止。
- 图形原件与[移动端](../2026-12-12-yss-bot-mobile-experience/2026-12-12-yss-bot-mobile-experience-design.md)一致。桌面端直接列出审批信息，右侧插画没有独立点击动作。

## 从评审对照图复现

[评审前原型](../../../prototypes/2026-12-12-yss-bot-desktop-experience/reference/before-review.html)保留了上一版的完整操作。下列链接分别打开优化后的离线样例。切换场景会重置演练数据。

| 演练 | 操作与预期 |
| --- | --- |
| [八条排队](../../../prototypes/2026-12-12-yss-bot-desktop-experience/dist/index.html?scene=queue#inbox/print) | 窗口设为 1280 × 720。展开底部补充队列，队列独立滚动，可编辑或撤回。按 Esc 收起，显示总数和最新一条。[展开效果](./visuals/queue.png) · [折叠效果](./visuals/queue-closed.png) |
| [总览](../../../prototypes/2026-12-12-yss-bot-desktop-experience/dist/index.html) | 959 至 1040 px 保留三栏。960 px 起可以手动展开左栏，若看板变为单列，可直接点「进行中」或「近期结果」定位。手动收起或展开的选择保留到刷新 |
| [长会话](../../../prototypes/2026-12-12-yss-bot-desktop-experience/dist/index.html?scene=history#inbox/sync) | 初始显示最新内容。向上阅读，回到总览再进入「核对订单同步异常」，停留在原位置。点「回到最新」回到末尾 |
| [频道草稿](../../../prototypes/2026-12-12-yss-bot-desktop-experience/dist/index.html#inbox/bill) | 选择「运行分析」，分别填写答复、未入队的补充和下一轮草稿。切到总览再返回，同一话题的接手助手和三份文字一起恢复。[折叠预览](./visuals/drafts.png) |
| [停止与再发送](../../../prototypes/2026-12-12-yss-bot-desktop-experience/dist/index.html#inbox/order) | 允许本轮写入后停止。重新输入并发送，新轮从只读开始，上一轮保留自己的决定和范围。[新旧轮次](./visuals/newturn.png) |
| [延迟并停止](../../../prototypes/2026-12-12-yss-bot-desktop-experience/dist/index.html?scene=delay#inbox/order) | 点击批准后立即停止，可以继续打字，核对结束前不能发送新任务。原回执返回或点「重新核对」后，再手动发送。切走或回来不会重发决定。[核对中](./visuals/delay.png) |
| [提交失败](../../../prototypes/2026-12-12-yss-bot-desktop-experience/dist/index.html?scene=failed#inbox/order) | 第一次提交明确未送达。红色提示说明原因，待办保留，确认范围后重新选择。待核对的未知结果只允许核对原请求 |

## 从总览进入话题

1. 在「助手与频道」选择「总览」。筛选项、三栏看板和近期结果归档按钮沿用原组件。整张卡片和底部动作链接指向同一条记录。
2. 选择「确认账单空值的展示方式」，在原话题中点击「留空」。[选项文字带入答复框](./visuals/answer-chosen.png)，可继续编辑。输入自定义文字后再点快捷选项，点[撤销替换](./visuals/undo.png)即可恢复。空白提交时焦点回到答复框，错误与输入框关联。
3. 提交后，[答复原位显示](./visuals/receipt.png)，左栏和顶栏的待办计数同时减少。回到总览，原话题移到「进行中」。后续任务结果另行更新。选「下一条待办」时按当前筛选范围继续处理，移出输入框后也可按 **Option + J** 或 **Alt + J**。不自动跳转或替用户提交。
4. 切换话题沿用顶栏标签，左侧选择助手或频道。切回总览保留筛选，来源卡片仍可见时恢复到原位置。侧栏可折叠或拖动，自动展开时默认为 260 px，可在 200 至 420 px 之间调整。宽度小于 960 px 时通过顶栏按钮打开导航抽屉。

## 核对范围和结果

| 原型入口 | 可验证的交互 |
| --- | --- |
| [写入确认](../../../prototypes/2026-12-12-yss-bot-desktop-experience/dist/index.html#inbox/order) | 原卡分别列出「当前已知改动」和「本轮可写目录」。允许后，本轮可在核对过的目录内继续修改，超出目录需停止。点「拒绝写入」即生效，[原卡显示只读回执](./visuals/declined.png)，助手继续只读分析 |
| [切前台审批](../../../prototypes/2026-12-12-yss-bot-desktop-experience/dist/index.html#inbox/print) | 核对应用、窗口与单步动作，拒绝时保持后台，批准仅限本次 |
| [手机先处理](../../../prototypes/2026-12-12-yss-bot-desktop-experience/dist/index.html?scene=race#inbox/order) | 点「拒绝写入」，查看[手机先批准的回执](./visuals/conflict.png)。不覆盖已生效的决定 |
| [回执延迟](../../../prototypes/2026-12-12-yss-bot-desktop-experience/dist/index.html?scene=delay#inbox/order) | 提交后原卡进入核对状态，隐藏重复提交按钮，返回本次模拟请求的结果 |
| [断线](../../../prototypes/2026-12-12-yss-bot-desktop-experience/dist/index.html?scene=offline#inbox/bill) | 缓存内容仍可读，恢复连接前不能提交。恢复后由用户继续操作 |
| [人工接管](../../../prototypes/2026-12-12-yss-bot-desktop-experience/dist/index.html?scene=manual#inbox/print) | 模拟人工完成检查并交还助手，不调用真实窗口 |
| [下轮补充](../../../prototypes/2026-12-12-yss-bot-desktop-experience/dist/index.html#inbox/sync) | 点「添加补充」，填写指令，加入下轮队列、编辑或撤回。当前轮次停止时保留尚未消费的内容 |
| [移动设备](../../../prototypes/2026-12-12-yss-bot-desktop-experience/dist/index.html#devices) | 在原设置面板查看配对、授信和吊销确认。示例配对码和设备没有真实连接能力 |

## 评审方式与限制

- 直接打开原型即可使用。移出输入框后按 **Option + V** 或 **Alt + V**，可在毛毡版与工作台原有配色之间切换，两者共用新版交互，保留当前进度和草稿。[早期浅蓝稿](../../../prototypes/2026-12-12-yss-bot-desktop-experience/reference/before-felt.html)另存为独立文件。也可从顶栏搜索进入「原型演练」，切换场景会重置示例数据。原型中的搜索范围仅含演示话题、助手和工程。
- 点击顶栏铃铛打开[系统提醒](./visuals/reminders.png)。原型沿用原话题的查看追踪、停止运行和新建话题入口。业务动作只更新本页内存。
- 已在离线 Chrome 中演练答复校验与草稿、筛选返回、审批和话题切换、队列与新话题、跨端冲突、回执延迟、断线恢复、人工接管、导航与样式切换、配对与吊销、窄窗口导航、近期结果归档恢复。原型类型检查及单文件构建通过。另检查了 48 组头像预览、取消与应用、减少动态效果、等待与回执动效及话题回看。
- 此次没有改动正式 ui。工作台首页、工程任务详情及侧面板只保留评审所需的入口或摘要。目录范围只做界面演示。未覆盖真实服务、设备通信、文件写入、模型运行、浏览器控制、生产授权或 Electron 窗口行为。
