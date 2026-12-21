# YSS 工作台前端

由 YSS CLI Frontend starter 生成，复用本地 Button/Input、Vue 3、Tailwind 4 与 Reka。默认使用 Grok 浅色主题，可在「本机设置 → 外观」调整主题颜色和主题效果，详见 [DESIGN.md](./DESIGN.md)。

按[桌面构建说明](../docs/desktop-build.md)安装工作台和 UI 依赖，执行 typecheck、lint、build。桌面随包服务提供 `ui/dist` 与 API。联调使用独立测试目录启动桌面或开发服务，`yss workbench --no-open` 可获取已有服务的一次性链接。单独启动 Vite 没有工作台会话及 API。

共享协议使用 Zod 4，`@a2ui/web_core` 在运行时读取 Zod 3 的 schema 结构。让两个依赖按各自的锁定版本解析，避免在 Vite 中全局合并 `zod`。修改依赖版本或解析配置后，使用 `pnpm --dir ui build` 的产物验证 Bot 普通消息、待答复卡片的填写与提交，以及查看追踪。卡片渲染失败时，核对正文、答复和追踪入口仍可使用。

页面通过同源服务读写个人数据，来源项目只读。共享快照和请求生命周期归 useWorkbench；编辑草稿持有打开时 revision，后台刷新不覆盖输入。来源预览单独取消旧请求。无远程字体、图片、CDN 或持久测试套件。

主规格与关联 Markdown 文档的“预览”支持 `mermaid` 代码块，例如：

```mermaid
flowchart LR
  A[提交需求] --> B{信息完整？}
  B -->|是| C[编写规格]
  B -->|否| D[补充信息]
  D --> B
```

Mermaid 资源随桌面工作台 UI 分发，按需加载，可离线预览；图内跳转和图片不启用。语法错误会显示提示并保留该图源码；切换“Markdown 原文”可查看包含 Mermaid 代码块的完整文档。
