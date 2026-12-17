# YSS Bot 频道工作区交互原型

用 Chrome 打开 [dist/index.html](dist/index.html)。[体验步骤](../../docs/spec/2026-12-16-bot-channel-workspace/2026-12-16-bot-channel-workspace-interaction.md)包含场景与模拟边界。默认 #signoff，另支持 [#handoff](dist/index.html#handoff)、#approval、#running、#blocked。仅在内存演练，刷新清空。复制回复会调用本机剪贴板。

点击顶部“接力”，在进度页播放五个模拟状态，或直接选“待批”“回执”“复验”。点本事项成员定位分工，点图或列表中的节点查看申请、任务和回执。右侧分工区由 [HandoffGraph.vue](src/HandoffGraph.vue) 和 [handoff.css](src/handoff.css) 表达。播放模拟预设的外部事件，实际不产生写入、授权或签收。

使用 Node 26.15.0、pnpm 10.32.1 进行本次构建。安装与运行均在当前目录执行。

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm build
pnpm dev
```

- 页面组件与场景在 [src](src/)。[model.ts](src/model.ts)负责示例状态，Side 和 Direct 负责左栏与单聊，Conversation 负责频道，Panel、Proof 与 Dialogs 负责核对和确认。
- [组件来源和原始摘要](component-sources.json)逐文件核对了 yss-design-ui 随附的 shadcn-vue 快照，版本 67c9a3926dc0a854507b325c6337ff2210d16379。保留[原许可](SHADCN-LICENSE.txt)。PopoverClose 由 Reka UI 提供。
- 沿用[频道协调员原型](../2026-12-14-bot-channel-coordinator/)的固定构建配置、包与锁、毛毡头像、图标及基础变量。使用设计技能的布局与语义映射，按[现有工作台](../../ui/DESIGN.md)在 style.css 局部调整。单文件构建内嵌依赖和图片，无外部数据请求。

### 弹层交互

成员列表、成员详情、默认答复与新事项协调在同一弹窗内切换，可从详情或选择页返回成员列表。搜索、事项管理和消息归属也按各自入口保持外框稳定。矮窗口内滚动正文查看其余内容。

弹窗与抽屉在最终位置与遮罩同步淡入，关闭同时移除。菜单直接显示。开启系统减少动态效果后立即切换。可用 Esc 逐层退出，焦点返回可见入口。样式由共享原型主题和本页布局提供，保留固定组件源码。

### 侧栏归档与右键操作

用 Chrome 直接打开[侧栏交互演示](sidebar/dist/index.html)。右键点击助手、频道或常用头像，悬停「移动到文件夹」或用方向键选择目标。点「清理」可预览 3 个归档助手和 2 个归档频道，其中 1 个助手受阻。可演练分类勾选、删除、查看跳过原因和重置演示数据。底部滑杆可调整侧栏宽度至 200–420px，缩窄窗口或使用触控可体验移动弹窗。

演示复用工作台的侧栏、菜单和清理弹窗。目录与删除结果由本地示例数据模拟，常用和紧凑偏好由浏览器保存。新建、配置等无关操作仅提示，不访问工作台服务。在本目录和仓库的 `ui` 目录安装各自依赖后，可在本目录运行 `pnpm exec vite build sidebar` 重新生成单文件。
