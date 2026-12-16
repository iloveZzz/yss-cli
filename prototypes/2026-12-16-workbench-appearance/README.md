# YSS 工作台与 Bot 外观设置原型

[离线打开](dist/index.html) · [业务规格](../../docs/spec/2026-12-16-workbench-appearance/2026-12-16-workbench-appearance-spec.md) · [演练与自检记录](../../docs/spec/2026-12-16-workbench-appearance/2026-12-16-workbench-appearance-interaction.md)

在本目录使用 Node 26.15.0 和 pnpm 10.32.1。依赖和版本见 [package.json](package.json) 与 [pnpm-lock.yaml](pnpm-lock.yaml)。

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm build
pnpm dev
```

构建生成可离线打开的单文件。预览以终端打印的回环地址为准。在两个标签页打开同一地址，可观察临时预览和保存同步。右上角「演示环境」可切换模拟目录、入口、只读、系统偏好和保存结果。模拟设置仅写入浏览器的本原型独立键名，重置演示不会操作真实工作台。

[组件来源与摘要](component-sources.json)对应 shadcn-vue 的 Button、Input、Popover、Dialog 四组固定快照，保留[上游许可](SHADCN-LICENSE.txt)。基础变量、色板、背景与助手图标来自本仓 `ui/src/styles` 和 `ui/src/assets/bot`。布局基线和组件语义映射取自模板仓 yss-design-ui，具体适配在本目录 `src/style.css`、`src/palettes.ts` 和演示组件中。所有示例仅为原型，不调用真实 Bot 或工作台服务。
