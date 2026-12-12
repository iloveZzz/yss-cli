# YSS Bot 桌面原型

直接打开 [总览](./dist/index.html)、[写入确认](./dist/index.html#inbox/order) 或 [单次切前台](./dist/index.html#inbox/print)。在写入确认页面点右上角「助手设置」，再点头像，可以试换毛毡角色。

[评审前原型](./reference/before-review.html) · [同尺寸对照](../../docs/spec/2026-12-12-yss-bot-desktop-experience/visuals/comparison.png) · [图标与插画](../../docs/spec/2026-12-12-yss-bot-desktop-experience/visuals/felt.png) · [设计说明](../../docs/spec/2026-12-12-yss-bot-desktop-experience/2026-12-12-yss-bot-desktop-experience-design.md) · [交互说明](../../docs/spec/2026-12-12-yss-bot-desktop-experience/2026-12-12-yss-bot-desktop-experience-interaction.md)

## 快速演练

- [账单答复](./dist/index.html#inbox/bill)可以试手写、快捷选项、撤销替换，提交后用「下一条待办」或 Option / Alt + J 继续。
- [多条补充](./dist/index.html?scene=queue#inbox/print)已放入八条演练内容，点底部的「展开」查看。[长会话](./dist/index.html?scene=history#inbox/sync)可上滚、回总览再返回，检查阅读位置。
- [手机先批准](./dist/index.html?scene=race#inbox/order)、[回执延迟](./dist/index.html?scene=delay#inbox/order)和[首次提交失败](./dist/index.html?scene=failed#inbox/order)可分别核对冲突、原请求恢复和明确未送达后的重试。

## 样式对照

- 当前文件默认展示毛毡版。点击空白处后按 **Option + V**（Windows 为 **Alt + V**），可以对照工作台配色。两种外观共用本次优化后的行为和布局。切换时保留筛选、草稿和进度。也可以从顶栏搜索进入「原型演练」切换。
- [早期浅蓝稿](./reference/before-felt.html)和[早期布局探索](./reference/exploration.html)均为独立快照。

## 修改范围

- [refinements.css](./src/refinements.css)调整总览密度、范围字号和队列高度。[AnswerCard.vue](./src/AnswerCard.vue)和[QueueShelf.vue](./src/QueueShelf.vue)管理输入与队列。[ApprovalCard.vue](./src/ApprovalCard.vue)和[decisions.ts](./src/decisions.ts)演示审批及回执。会话切换时使用 Vue KeepAlive 保存当前表单与阅读位置。

- [桌面样式](./src/desktop-refresh.css)控制背景、表面和状态色。[图形样式](./src/felt.css)使用[移动端同款原图](./src/art/)。[FeltAvatar.vue](./src/FeltAvatar.vue)包装现有 BotAvatar，用[造型与颜色](./src/felt.ts)选择角色。[AvatarSettings.vue](./src/AvatarSettings.vue)复用桌面头像选择器。
- [App.vue](./src/App.vue)、[Toolbar.vue](./src/Toolbar.vue) 和 [Thread.vue](./src/Thread.vue) 组装原型。工作台组件及原有样式从同仓库 [ui](../../ui/) 引入。外观切换、演练和头像映射仅在本原型生效。
- [offline.ts](./src/offline.ts)、[catalog.ts](./src/catalog.ts) 和 [devices.ts](./src/devices.ts) 提供内存数据。演练不访问工作台服务，不派发任务、不操作文件或设备。刷新后恢复示例数据。
- 本稿演示浅色桌面端。工作台首页、工程任务独立页、完整助手配置、浏览器、附件及知识提炼只保留演练所需的入口或摘要。

## 本地编辑

[单文件](./dist/index.html)可以直接离线打开。重新构建时保留本目录与同仓库 ui、workbench-node 的相对位置，并使用已安装依赖的 ui。本次使用 Node 24 与 pnpm 10。

```sh
pnpm install --frozen-lockfile
pnpm run typecheck
pnpm run build
```

本地开发使用 `pnpm dev`。
