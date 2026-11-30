# 跨设备续办原型来源

- shadcn-vue 使用 YSS `yss-design-ui` 作者资产的 New York v4 固定快照。采用的文件、上游提交、SHA-256 和许可证随原型保存。原样组件由 Vite 和 TypeScript 的路径别名定位。 [文件清单](shadcn-vue.json) · [MIT 许可证](SHADCN-LICENSE.txt)
- Vue、Reka UI、Vite 与单文件构建工具沿用本仓 [Pi 工作区原型](../../2026-11-25-pi-agent-workspace/package.json)的固定依赖及锁文件。单文件构建支持直接打开和工作台预览。 [依赖定义](../package.json) · [构建工具许可证](VITE-PLUGIN-SINGLEFILE-LICENSE.txt)
- 全局主题变量来自本仓工作台 [tokens.css](../../../ui/src/styles/tokens.css) 和 [theme.css](../../../ui/src/styles/theme.css)。导航、控件密度和反馈采用 [工作台设计](../../../ui/DESIGN.md)所述当前界面。
- 页面数据、归档、权限、路径和两端同步均在浏览器内模拟。关闭或重置后可从已知初始状态重新演练。
