# Bot 统一输入与消息排队 · 交互原型

打开 [本地单文件](dist/index.html)。本版以工作台现行 Bot 工作区和本机设置为画面基准。[业务规格](../../docs/spec/2026-12-18-bot-composer-queue/2026-12-18-bot-composer-queue-spec.md)中的 FR 与 AC 编号保持不变。以下入口与截图对应本版原型。

![当前输入区](preview/composer.png)

## 体验路径

| 入口 | 操作与预期 | 对应规则 |
| --- | --- | --- |
| [频道](dist/index.html#channel) · [画面](preview/channel.png) | 直接输入补充文字，按 Enter 追加给本轮执行者。改选「排队发送」后再发一条，上方出现「待发送 1」。下一条恢复默认追加。停止按钮独立保留。 | FR-01、04、08 |
| [有两条待发](dist/index.html#queued) · [画面](preview/queued.png) | 展开摘要，编辑、排序或撤回。另写一条未点名的普通消息，直接追加给当前助手，已有消息继续排队。 | FR-03、04 |
| [输入与发送](dist/index.html#settings) · [深色](preview/settings.png) · [浅色](preview/settings-light.png) | 也可从发送菜单或输入框右下的快捷键进入。调整运行中发送方式和发送快捷键，点「返回对话」或按 Esc。原草稿与待发消息保留。 | FR-02、08 |
| [单聊](dist/index.html#direct) · [等待审批](dist/index.html#waiting) | 对比单聊、频道和待审批时的动作。等待审批时回到原卡作答。选择「中止当前任务并发送」需要再次确认。 | FR-03、05、06 |
| [不支持追加](dist/index.html#unsupported) | 按 Enter 后消息排队，模拟本轮完成后仍等待本人确认。 | FR-03、07 |
| [已停止](dist/index.html#failed) · [接收待核对](dist/index.html#unknown) | 检查停止后保留的消息和待核对回执。核对前同一请求不能重发。 | FR-05、06、07 |

右上角烧瓶菜单提供演示场景、模拟完成或失败、明暗切换及重置。该菜单仅供原型验证。频道顶部「设置」仍是频道设置。本机设置中的「输入与发送」是本次增加的分组。其他设置分组只呈现布局。

## 与工作台的关系

- 从同仓库的 `ui/src` 直接引入 BotSidebar、BotTopicTabs、BotChannelMembers、BotAvatar、WorkbenchRailIcon 及工作台的 shadcn-vue 控件。原型目录内初版组件清单记录初版来源，当前运行时的组件指向见 `vite.config.ts`。
- `src/main.ts` 加载工作台基础、外观、Pi 和 Bot 样式。顶栏、侧栏、本机设置等外框沿用工作台的结构与样式，数据改用演示样本。默认使用 Vercel 深色。预览没有启动工作台路由和服务。
- 仅模拟发送、追加、排队、权限、接收回执与任务结束。演示支持一位接收人和一张小于 950 KB 的图片。草稿、场景及偏好存在浏览器本地。其他工程、管理功能和真实运行时未接入。

## 本地查看与验证

离线查看只需 `dist/index.html`。开发构建需要保留同仓库的 `ui` 与 `workbench-node` 目录，先在 `ui` 和本原型目录各执行一次 `pnpm install --frozen-lockfile`。在本目录使用 `pnpm run dev --port 5179`、`pnpm run typecheck` 和 `pnpm run build`。

2026-12-18 在 macOS Chrome 对单文件做了断网自查，覆盖发送与排队、点名和另建事项、编辑与排序、停止与改向、审批与待核对、偏好切换和键盘返回。检查了 1440×900、1280×800、1024×640、820×480、390×740 和 360×640 窗口，并核对常规和减弱动效下的分段控件。未连接真实服务，未进行独立评审或用户验收。
