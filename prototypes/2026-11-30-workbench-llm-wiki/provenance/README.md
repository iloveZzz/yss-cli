# 原型来源与许可

- Button、Input、Badge、Tabs、Collapsible、Select 和 `cn` 沿用工作台 `4726185` 中的组件代码。 [组件位置](../../../ui/src/components/ui/) · [原始组件说明](../../../ui/provenance/README.md) · [shadcn-vue 许可](SHADCN-LICENSE.txt)
- 采用工作台的界面尺寸、色彩和控件样式。 [工作台设计](../../../ui/DESIGN.md)
- 依赖与锁文件沿用跨设备续办原型。Vite 构建将运行所需的代码和样式写入一个 HTML。 [依赖定义](../package.json) · [单文件插件许可](VITE-PLUGIN-SINGLEFILE-LICENSE.txt)
- 精简演示资料据 SCRM `pd-spec@937517b` 的 Wiki 组织。失败、绑定和交接视图在浏览器中模拟。 [交互说明](../../../docs/spec/2026-11-30-workbench-llm-wiki/2026-11-30-workbench-llm-wiki-interaction.md)
- 关系图的目录连接来自同一份主题分组。实线与路径来自演示资料中可定位的正文引用。画布、过滤与路径追溯在本地运行。 [关系图入口](../dist/index.html#page=index&view=graph)
- 三视图使用 d3-force 计算静态布局。新增的密集网络为演示数据，15 个页面与 64 对正文关联用于验证显示密度，具体文章间连接不代表业务结论。单文件内含的 D3 组件许可见 [D3 许可](D3-LICENSE.txt)。
