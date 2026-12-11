# YSS Workbench UI 工程架构约定（Tier 2）

本目录遵循 YSS 前端务实 DDD 架构（原位平滑升档 Tier 2），保留既有 `src/{components,hooks,lib,services,styles}` 原位作为共享底座层，按业务域与跨页能力组织新增与共享代码：

## 分层与单向依赖

`main.ts` / `App.vue` / `router/` → `views/` → `features/` · `stores/` → `domains/` → 原位共享底座（`components/`、`hooks/`、`lib/`、`styles/`；`services/` 为存量收敛过渡层）

- **`src/views/<Page>/`**：路由薄装配层与页面独享三目录（`components/`、`hooks/`、`schemas/`）。页内私有引用一律使用相对路径；严禁跨视图直接导入另一页面的私有文件或入口。
- **`src/features/<name>/`**：跨页面复用的交互能力与复合业务区块（当前含 `assistant-conversation`、`bot-delivery`、`document-viewer`、`job-monitor`、`pi-runtime`、`project-management`）。外部调用方**只能经根 `index.ts` Public API 导入**，内部子组件与异步分包保持私有封装。
- **`src/domains/<name>/`**：纯 TypeScript 核心业务域（当前含 `bot`、`markdown`、`spec`），零 Vue 组件依赖，严禁反向依赖 `features/`、`stores/` 或 `views/`；外部调用方只能经根 `index.ts` 导入。
- **`src/stores/`**：与 `@pinia/colada` 服务端查询缓存物理隔离的独立客户端/草稿状态层（如 `bot-draft.ts` 复用 `@/domains/bot` 语义状态守卫，非 `clean` 态绝不被后台刷新或 WS `resync` 覆盖）。

## 静态边界门禁

[eslint.config.mjs](eslint.config.mjs) 已内置零新增依赖的边界检查，通过 `pnpm lint` 自动阻断：
1. 非豁免入口（除 `src/App.vue`、`src/router/**` 与测试文件）静态导入或重导出 `@/views/**` 及进入 `views/` 的相对路径；
2. 视图内 1–2 级跨页私有目录/入口相对逃逸；
3. 绕过 Public API 深导 `@/domains/<name>/*` 或 `@/features/<name>/*` 内部文件；
4. `src/domains/**` 反向导入 `@/features/**` 或 `@/stores/**`。

注：当前 `src/views/Bots/index.vue` 中仅保留 1 处受控基线豁免（`@/views/PiWorkspace/workspace.css`），待该样式文件活跃改动合入后统一下沉至 `src/styles/`。
