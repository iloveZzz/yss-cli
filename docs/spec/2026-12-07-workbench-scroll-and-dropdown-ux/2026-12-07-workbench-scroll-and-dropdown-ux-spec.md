# YSS 工作台页面滚动条、下拉查询与提醒交互优化方案

- **状态**：方案已通过 `/grill-me` 决策收敛，待按阶段实施
- **目标范围**：`yss-cli/ui/` 全量 11 个路由页面、共享壳层导航与全站下拉/滚动基础设施（覆盖独立工作台、Electron 桌面端及 DSH 嵌入式工作台面板）
- **设计基线**：[ui/DESIGN.md](../../../ui/DESIGN.md)（浅色毛玻璃质感、`#F5F5F6` 铺底、`#3E6AE1` 主色、`prefers-reduced-motion` / `prefers-reduced-transparency` / `forced-colors` 兼容）

---

## 一、已确认设计决策总览（`/grill-me` 决策收敛）

| 决策维度 | 最终选定方案 | 影响范围 |
| --- | --- | --- |
| **Q1 交付边界** | 输出可落地的逐页优化规划文档并给出逐页总览，暂不直接修改 `ui/` 源码 | 本次仅交付规划规格文档 |
| **Q2 滚动条视觉与稳态** | 统一细条毛玻璃质感滚动条（默认低对比半透明细条、悬停/拖动加深）；内嵌独立纵滚容器启用 `scrollbar-gutter: stable`（纯横向表格区按需省略垂直留白）；高对比/强制颜色模式回退系统原生 | `tokens.css`、`main.css` 及各视图滚动容器 |
| **Q3 滚动交互与提醒** | **三层统一提醒**：① 横/纵可滚容器用边缘渐隐阴影提示可滚动方向；② 流式对话/日志上滚冻结时提供「新消息/日志计数 + 回到最新」浮标按钮（对齐 `MessageScrollerButton`）；③ 长页/长文档滚离首屏后右下角按需显示轻量「回到顶部」按钮 | `table-scroll`、横向 Tabs/轨道、流式对话/日志、长阅读页 |
| **Q4 下拉查询与检索** | **渐进增强**：① 统一细滚动条 + 上下可滚渐隐 + 打开自动把当前选中项 `scrollIntoView`（修复 `SelectContent` 与 `SelectViewport` 双重滚动）；② 选项 `>= 8` 项时自动出现内嵌关键词搜索框及「共 N 项 / 已选 M 项」提示；③ `FilterPopover` 支持「已选优先展示 / 一键跳至已选」 | `SingleSelect`、`FilterPopover`、`DropdownMenuContent` |
| **Q5 列表/表格架构** | 保留「9 个常规页整页滚动 + Wiki/Bot 双三栏 `100dvh` 独立滚动」；增强 `.table-scroll` 边缘渐隐与首列粘滞；保持 `Specs` 锚点与 `JobList` 滚动恢复；保持显式「加载更多 / 翻页」+ 余量状态条 | 全站表格页与分页/追加列表 |
| **Q6 长表格粘滞与 DSH 适配** | **双模式适配**：长表格（`Specs`、`MergeRequests`、`Issues`、`Jobs`）采用有界高度滚动区（`max-height: min(72dvh, 720px)`）+ 内部 `thead` 与首列双粘滞（实色底）+ 边缘阴影，避免 `overflow: auto` 导致 window 级 `sticky` 失效；小屏/DSH 侧栏自动收窄或折叠筛选区 | `WorkItemRows`、`MergeRequestTable`、`IssueTable`、`JobList` |
| **Q7 原生下拉收口** | 全部收口到升级后的 `SingleSelect`（同步迁移 `DeliveryDraftForm`、`DeliveryPanel`、`DeliveryAutonomyPanel`、`LifecycleIssue`、`WikiGraph` 合计 15 处原生 `<select>` 及 `HomeWiki` 裸 `<Select>`），实现全站 100% 统一下拉样式、细滚动条与检索能力 | `Bots`、`SpecDetail`、`HomeWiki` |

---

## 二、全站共享基础设施改造规划

### 2.1 全局滚动条 Token 与毛玻璃样式基线（`ui/src/styles/tokens.css` & `ui/src/styles/main.css`）

1. **新增滚动条设计 Token**（`tokens.css`）：
   - `--workbench-scrollbar-size: 6px`（桌面指针） / `8px`（触控或粗指针 `@media (pointer: coarse)`）
   - `--workbench-scrollbar-thumb: rgb(37 48 63 / 18%)`
   - `--workbench-scrollbar-thumb-hover: rgb(37 48 63 / 36%)`
   - `--workbench-scrollbar-thumb-active: rgb(62 106 225 / 55%)`
   - `--workbench-scrollbar-track: transparent`
   - `--workbench-scroll-fade-color: var(--workbench-glass-pane)`（随毛玻璃卡片/实色表底局部覆写）
2. **统一细条滚动条类 `.workbench-scroll` 与全局应用**：
   - 标准属性：`scrollbar-width: thin; scrollbar-color: var(--workbench-scrollbar-thumb) var(--workbench-scrollbar-track);`
   - Chromium / Electron WebKit 伪元素：`::-webkit-scrollbar`（宽/高 `6px`）、`::-webkit-scrollbar-track`（透明）、`::-webkit-scrollbar-thumb`（圆角 `999px`，默认 `18%` 透明度，`:hover` `36%`，`:active` 主色蓝）。
   - **稳态规则**：
     - 独立纵向滚动容器（如弹窗、侧栏、大纲、Wiki 三栏、Bot 对话与设置、日志区、下拉视口）开启 `scrollbar-gutter: stable`，避免内容加载前后水平抖动。
     - 纯横向滚动区（如 `.tabs`、`.lifecycle-track`、未限高表格 `.table-scroll`）**不设置** `scrollbar-gutter: stable` 垂直预留，防止右侧出现无意义的空白带。
   - **无障碍与回退**：在 `@media (forced-colors: active), (prefers-contrast: more)` 下恢复 `scrollbar-width: auto; scrollbar-color: auto;`，取消自定义渐隐遮罩或改用 `1px solid CanvasText` 边界提示。

### 2.2 共享可复用滚动交互与提醒组件 / Composable

1. **`useScrollEdges` Composable（`ui/src/hooks/useScrollEdges.ts`）**：
   - 基于 `ResizeObserver` + `scroll`（passive）+ 子节点变化，实时输出容器四个布尔状态：`canScrollLeft`、`canScrollRight`、`canScrollUp`、`canScrollDown`（阈值 `1px` 容差），绑定为 `data-scroll-left` / `data-scroll-right` / `data-scroll-top` / `data-scroll-bottom` 属性。
   - 配套 CSS 边缘渐隐阴影（`scroll-fade-x` / `scroll-fade-y`）：
     - 当 `data-scroll-left="true"` 时左侧渲染 `16px` 渐隐阴影（`linear-gradient(90deg, ...)`）；
     - 当 `data-scroll-right="true"` 时右侧渲染 `16px` 渐隐阴影；
     - 纵向溢出同理在上下边缘显示 `12px` 渐隐阴影，且可与 `sticky thead` 协同（上渐隐出现在 `thead` 下沿而非遮挡表头文字）。
2. **`ScrollToTopButton`（`ui/src/components/ScrollToTopButton.vue`）**：
   - 监听页面 `window.scrollY`（或指定长文档容器 `scrollTop`），当滚动超过 `min(480px, 0.8 * innerHeight)` 时在内容区右下角浮现轻量毛玻璃「回到顶部」按钮（支持键盘聚焦、不遮挡底栏翻页操作、尊重 `prefers-reduced-motion` 使用 `instant` 滚动）。
3. **流式「回到最新 + 未读计数」浮标（`MessageScroller` 对齐改造）**：
   - 复用/扩展 `ui/src/components/ui/message-scroller/` 的 `MessageScrollerButton` 语义：当用户向上翻阅历史导致自动跟随暂停时，浮标显示 **「有 N 条新消息/日志 · 回到最新 ↓」**（若无新增则显示「回到最新 ↓」），点击回到底部并恢复跟随。

### 2.3 全站下拉查询与展示控件升级规划

#### (1) `SingleSelect.vue` & `SelectContent.vue`（单选下拉）
- **修复当前结构问题**：
  - `ui/src/components/ui/select/SelectContent.vue` 当前在外层 `SelectContent` 设了 `overflow-y-auto` 同时内部又包了 `SelectViewport`，且 `main.css` 再写 `overflow: hidden`，存在双重滚动层风险。统一将滚动职责完全交给 `SelectViewport`（应用 `.workbench-scroll` + `scrollbar-gutter: stable`）。
- **视觉与溢出提醒**：
  - `SelectScrollUpButton` / `SelectScrollDownButton` 从“仅小箭头”增强为**顶部/底部渐变遮罩 + 箭头提示条**（仅当对应方向仍有选项时显现），并与细滚动条互补。
- **打开自动定位选中项**：
  - 打开菜单后在 `nextTick` 检查当前 `[data-state="checked"]` 选项，若不在可视区则执行 `scrollIntoView({ block: 'nearest' })`。
- **长列表渐进搜索（阈值 `>= 8` 项）**：
  - 当 `options.length >= 8`（或显式 `searchable`）时，在 `SelectViewport` 顶部固定渲染吸顶搜索栏（匹配 `label` 与 `description`，支持拼音/大小写不敏感子串匹配）和状态提示 `共 X 项`（过滤后显示 `匹配 Y / X 项`），无匹配时显示轻量空状态「无匹配项 · 清除搜索」。
  - 需处理 Reka `Select` 的 `typeahead` 与输入框键盘输入隔离，避免输入关键词时意外触发焦点跳转或关闭菜单。
- **原生 `<select>` 全部收口**：
  - 下述 **15 处原生 `<select>`** 与 **1 处裸 `<Select>`** 全部替换为 `SingleSelect`（保留原有的 `required` 校验能力——`SingleSelect.vue` 已内置隐藏校验兼容逻辑）：
    - `ui/src/views/Bots/components/DeliveryDraftForm.vue`（4 处：实现 Bot、实现工程、核对 Bot、核对工程）
    - `ui/src/views/Bots/components/DeliveryPanel.vue`（4 处：本轮办理、验收项、来源轮次、人工验收决定）
    - `ui/src/views/Bots/components/DeliveryAutonomyPanel.vue`（2 处：挂起上下文模式、绑定平台）
    - `ui/src/views/SpecDetail/components/LifecycleIssue.vue`（2 处：工程来源、目标类型）
    - `ui/src/views/HomeWiki/components/WikiGraph.vue`（3 处：溯源起点、溯源终点、引用位置）
    - `ui/src/views/HomeWiki/index.vue`（1 处裸 `<Select>`：Wiki 仓库切换 `#wiki-repo`）

#### (2) `FilterPopover.vue`（`Specs` 多选筛选浮层）
- **滚动条与边缘渐隐**：`.popover-body` 应用 `.workbench-scroll` + `useScrollEdges` 上下渐隐遮罩，并在顶部标题右侧稳定显示 `已选 M / 共 N 项`。
- **渐进搜索与「已选优先」**：
  - 当选项 `>= 8` 项（如「工程」筛选）时，在 `.popover-heading` 下方吸顶呈现内嵌搜索框（不随选项列表滚走）与「仅看已选 / 定位已选」切换；
  - 打开浮层时支持将已勾选项默认折叠置顶分组（「已选」+「全部/其余」），解决工程较多时无法快速核对已选条件的痛点。

#### (3) `DropdownMenuContent.vue`（菜单与来源切换下拉）
- **细滚动条与渐隐**：为 `DropdownMenuContent` 增加 `.workbench-scroll` 与上下可滚渐隐提示（特别是 `Issues` 的 `.source-menu` 与 `WorkbenchProjectRail` 的 Home 切换菜单）。
- **长来源菜单增强**：当菜单承担「列表选择器」职责且条目 `>= 8` 项（如 `IssueSourcePicker.vue`、`WorkbenchProjectRail.vue` Home 菜单）时，支持顶部吸顶搜索过滤框（按工程名/仓库 slug/host 筛选）与打开时将当前选中项滚入可视区。

---

## 三、全站共享壳层与跨页组件盘点与优化

### 3.1 左侧主导航栏（`ui/src/components/WorkbenchRail.vue`）
- **现状**：固定左侧 `62px`/`168px`，`overflow-y: auto; scrollbar-width: thin;`；下方操作区（终端、桌面设置、本机设置、本机用户 `DropdownMenu`、展开/收起按钮）`margin-block-start: auto`。
- **问题**：短窗口（如 DSH 内嵌侧栏或矮屏）下导航溢出时无上下可滚提醒；用户菜单 `.workbench-rail-user-menu` 无明确最大高度限制保护。
- **优化**：
  - 接入 `useScrollEdges` 上下边缘渐隐（提示导航上方/下方仍有入口）；
  - 为 `.workbench-rail-user-menu` 补充 `max-block-size: min(320px, var(--reka-dropdown-menu-content-available-height))` 与 `.workbench-scroll`。

### 3.2 工程快捷栏（`ui/src/components/WorkbenchProjectRail.vue`）
- **现状**：`>= 720px` 为纵向 `64px` 栏（`overflow: hidden auto; scrollbar-width: thin`），`< 720px` 转为内容区上方横向滚动（`overflow: auto hidden`），已有选中项 `scrollBy` 横向自动定位，Home 切换器使用 `DropdownMenu`。
- **问题**：
  - 横向/纵向工程图标超出可视区时无左右/上下渐隐提醒，用户易漏看第 6 个或末尾工程；
  - Home 列表较多时，`DropdownMenuContent` 无搜索和滚动定位。
- **优化**：
  - 接入 `useScrollEdges`（宽屏显示上下渐隐、窄屏显示左右渐隐）；
  - 当 `homes.length >= 8` 时，Home 切换 `DropdownMenu` 启用顶部搜索与当前 Home 自动滚入可视区。

### 3.3 共享表格与业务面板
- **`WorkItemRows.vue`（工作台首页 & Specs 共用）**：
  - **现状**：`.work-items-scroll` 使用 `.table-scroll`，`.work-items` `min-width: 840px`，已实现首列（Spec/工程）左粘滞（`#f7f8fa`/`#fff` 实色底）。但无左右溢出渐隐提示，且在 `Specs` 长列表场景下 `thead` 不吸顶。
  - **优化**：
    - 接入 `useScrollEdges` 横向边缘阴影提示（尤其当首列左粘滞后，右侧滚动区边界增加 `1px` 分隔与向右可滚阴影）；
    - 新增 `bounded` 模式（供 `Specs` 使用，工作台首页 `max 5` 条保持紧凑展开）：启用 `max-height: min(72dvh, 720px)` 纵向+横向双轴滚动、`thead` 顶部吸顶（`z-index: 2`）、左上角交叉单元格 `thead th:first-child` 提升至 `z-index: 3` 防穿帮。
- **`EngineeringPanel.vue`（工程详情 & 本机设置共用）**：
  - **现状**：包含 4 个 `SingleSelect`（操作、工程/目标、配方、发行平台）以及多张 `.table-scroll` 表格（技能安装状态、`.change-table`、`max-height: 420px` 结果明细）。
  - **优化**：所有 `.table-scroll` 接入统一细滚动条与边缘渐隐；`.change-table` 若行数较多启用 `thead` 吸顶；`<pre>` 块统一细滚动条。
- **`Table.vue`（`ui/src/components/ui/table/Table.vue`）**：
  - 当 `scrollable` 为 `true` 时默认挂载 `.workbench-scroll` 与边缘可滚提示能力，统一所有 shadcn 表格容器基线。

---

## 四、逐个页面详细分析与优化方案

> 以下按路由逐一盘点工作台全部 **11 个页面（含子路由）**。

---

### 页面 1：工作台首页（`/workbench`）
- **对应源码**：[Workbench/index.vue](../../../ui/src/views/Workbench/index.vue)、[ActiveJobs.vue](../../../ui/src/views/Workbench/components/ActiveJobs.vue)、[ContentAttention.vue](../../../ui/src/views/Workbench/components/ContentAttention.vue)
- **页面布局与现状**：
  - **整页滚动**：主文档流垂直排列：页头 -> `.home-inbox`（待办提醒 `ContentAttention` + 执行与待处理 `ActiveJobs`）-> `.home-layout`（左侧 `Spec 推进` 面板 + 右侧 `最近更新的规格 / 最近操作` 侧栏）。
  - **内嵌滚动区**：`ContentAttention` 的 `.attention-table`、`ActiveJobs` 的 `.active-jobs`、`Spec 推进` 的 `WorkItemRows`（均使用 `.table-scroll`）；无独立查询下拉，使用 2 组 `TabsList`（`.attention-filters`、`.progress-filters`）。
  - **展示与提醒现状**：待办/Spec 推进每个页签最多 5 条，末尾有静态文本 `已显示 X / Y 个 Spec`；`最近更新的规格` 与 `最近操作` 各最多 5 条。
- **痛点诊断**：
  1. 窄屏或 DSH 侧栏中，`.work-items`（`min-width: 840px`）与 `.attention-table`、`.active-jobs` 横向溢出时缺乏左侧/右侧渐变阴影提醒，用户不易察觉右侧还有「内容与待办 / 下一步与阻塞 / 更新时间」列。
  2. `.home-tabs` 在紧凑宽度下若发生分行或横向挤压时边界提示不够直观；`已显示 5 / N 个 Spec` 仅做静态灰色提示，与顶部「查看筛选列表 →」距离较远。
- **优化方案**：
  - **滚动条**：各 `.table-scroll`（`.attention-table`、`.active-jobs`、`.work-items-scroll`）应用统一细水平滚动条（不预留垂直 gutter），维持最大 5 条的紧凑展平，**不限制**表体 `max-height`。
  - **下拉与筛选**：本页无下拉控件；`ContentAttention` 与 `Spec 推进` 页签保持现有切换方式（Tab + URL `focus` 同步）。
  - **交互与提醒**：
    - 为三处 `.table-scroll` 接入 `useScrollEdges` 左右边缘阴影提醒（`WorkItemRows` 首列左粘滞时仅在右侧和首列右边界展示阴影）；
    - 在 `Spec 推进` 底部 `已显示 X / Y 个 Spec` 处补充直达筛选列表的操作链接（「在规格管理中查看全部 Y 项 →」），增强截断余量提醒与引导；
    - 全页长内容（窄屏单栏堆叠时）接入共享右下角「回到顶部」浮标。

---

### 页面 2：产品工程（`/projects`）
- **对应源码**：[Projects/index.vue](../../../ui/src/views/Projects/index.vue)、[HomeManager.vue](../../../ui/src/views/Projects/components/HomeManager.vue)、[ProjectForm.vue](../../../ui/src/views/Projects/components/ProjectForm.vue)
- **页面布局与现状**：
  - **整页滚动**：上方为产品 Home 管理区（`HomeManager`），下方为搜索工具栏 + 1~4 列工程卡片网格（`.project-list-grid`）。
  - **内嵌滚动区**：`HomeManager` 中 `.home-member-list`、`.home-review`、`.home-bindings` 三处 `.table-scroll`；`ProjectForm` / 删除确认使用 `.workbench-dialog` 弹窗滚动。
  - **下拉与查询现状**：顶部工程筛选栏含搜索框 `#project-search`、工程状态 `SingleSelect`（`当前工程` / `已归档` / `已移除`）、复选框「显示停用工程」；每张工程卡片右上角有「更多操作」`DropdownMenu`（归档/恢复/移除/删除）。
- **痛点诊断**：
  1. `HomeManager` 中的 `.home-bindings`（Home 目录绑定表）和 `.home-review`（待核对映射表）列较多、路径长，当前 `.table-scroll` 无左右可滚提示，也无表头吸顶；Home 数量较多时卡片展开高度长，易把下方「本机工程」挤出首屏。
  2. 工程列表搜索或切换状态后无「清空搜索 / 重置状态」的快捷提醒（仅空态有文字），且当工程总数较多时向下浏览后缺乏回到顶部检索栏的入口。
- **优化方案**：
  - **滚动条**：`HomeManager` 三张 `.table-scroll`（`.home-member-list`、`.home-review`、`.home-bindings`）应用统一细滚动条；`.home-review` 与 `.home-bindings` 在条目超过 8 行时启用有界高度（如 `max-height: 420px`）+ `thead` 吸顶，避免挤压下方本机工程列表。
  - **下拉与查询**：`disposition` `SingleSelect` 与卡片 `DropdownMenu` 继承统一的细滚动条和焦点/位置保持；搜索框支持标准一键清空按钮与当前过滤命中数对比提醒（如「匹配 X / 共 Y 项」）。
  - **交互与提醒**：
    - `HomeManager` 横向表格接入 `useScrollEdges` 左右阴影提醒；
    - 工程卡片网格超过首屏时启用右下角轻量「回到顶部」浮标，方便快速回到顶部搜索栏或 Home 管理区。

---

### 页面 3：工程详情（`/projects/:projectId`）
- **对应源码**：[ProjectDetail/index.vue](../../../ui/src/views/ProjectDetail/index.vue)、[ProjectSpecs.vue](../../../ui/src/views/ProjectDetail/components/ProjectSpecs.vue)、[DiscoverSpecs.vue](../../../ui/src/views/ProjectDetail/components/DiscoverSpecs.vue)、[ProjectVerifiersPanel.vue](../../../ui/src/views/ProjectDetail/components/ProjectVerifiersPanel.vue)、[EngineeringPanel.vue](../../../ui/src/components/EngineeringPanel.vue)、[ExternalLinks.vue](../../../ui/src/components/ExternalLinks.vue)
- **页面布局与现状**：
  - **整页滚动**：页头面包屑 + 路径 + 4 个分组页签 `.detail-navigation`（`Spec 与文件` / `工程维护` / `受控验证器` / `研发关联`）。
  - **内嵌滚动区**：
    - `.detail-navigation` 横向滚动（`overflow-x: auto`）；
    - `DiscoverSpecs` 的 `.candidate-list.table-scroll`（`max-height: 320px; overflow: auto;`）与「逐项关联结果」`.table-scroll`；
    - `ProjectSpecs` 的已关联 Spec 列表（支持 `loadMore()` 追加）；
    - `EngineeringPanel` 内的技能安装状态表、`.change-table`（`max-height: 420px`）。
  - **下拉现状**：`EngineeringPanel` 包含 4 个 `SingleSelect`（操作、目标/工程、配方、发行平台）。
- **痛点诊断**：
  1. `.detail-navigation` 在窄屏或 DSH 侧栏溢出时没有任何左右可滚提醒；
  2. `DiscoverSpecs` 的 `.candidate-list` 固定 `max-height: 320px`，扫描出几十个 Markdown 候选文件时，默认粗滚动条且没有上下渐隐提醒，也无法快速检索或了解「已勾选 X / 共 Y 个候选」的汇总定位；
  3. `EngineeringPanel` 的配方/平台 `SingleSelect` 随列表增长缺少自动定位选中项和细滚动条。
- **优化方案**：
  - **滚动条**：`.detail-navigation`、`.candidate-list`、`.table-scroll` 及 `EngineeringPanel` 内部滚动区全部接入统一细条滚动条；`.candidate-list` 开启 `scrollbar-gutter: stable`。
  - **下拉与查询**：`EngineeringPanel` 4 个 `SingleSelect` 同步获得细滚动条、选中项定位与长列表检索能力；在 `DiscoverSpecs` 的 `.candidate-list` 上方增设轻量关键词过滤与「已选 X / 共 Y 项」状态条。
  - **交互与提醒**：
    - `.detail-navigation` 与表格区接入 `useScrollEdges` 左右边缘阴影提醒；
    - `.candidate-list` 接入上下 `scroll-fade` 渐隐提示；
    - `ProjectSpecs` 维持显式 `loadMore` 按钮并标注剩余数量，长页面滚动接入「回到顶部」浮标。

---

### 页面 4：规格管理（`/specs`）
- **对应源码**：[Specs/index.vue](../../../ui/src/views/Specs/index.vue)、[WorkFilters.vue](../../../ui/src/views/Specs/components/WorkFilters.vue)、[FilterPopover.vue](../../../ui/src/views/Specs/components/FilterPopover.vue)、[SavedViews.vue](../../../ui/src/views/Specs/components/SavedViews.vue)
- **页面布局与现状**：
  - **查询区（`.spec-query`）**：
    - 第一行工具条：视图收藏 `SavedViews`（`SingleSelect` + `已调整` 徽标 + `保存视图` + `管理视图 DropdownMenu`）+ 排序 `SingleSelect`（最近更新 / 标题顺序）；
    - 第二行 `WorkFilters`：关键词搜索框 + 6 个 `FilterPopover` 多选下拉（进展提醒、工程、阶段、状态、内容状态、内容待办）+ 「更多条件」`FilterPopover`（RadioGroup + Checkbox）+ 已选条件 Chips + 「条件实时生效」提示。
  - **结果展示区**：结果统计条（`N 项结果 · 已显示 M 项`）+ `WorkItemRows` 表格 + 底部「加载更多（已显示 X / total）」按钮 + 底部可折叠「纳管范围」。
  - **现有滚动恢复机制**：`Specs/index.vue` 已通过 `displays` Map 按筛选组合保存 `window.scrollY` 与首条可见 `[data-spec-id]` 行锚点。
- **痛点诊断**：
  1. **下拉最密集、痛点最集中**：
     - 「工程」`FilterPopover` 在纳管工程较多时（超过 10 个工程）滚动区（`max-height: 320px`）**没有搜索框**、没有细滚动条和上下渐隐提示，勾选或取消靠后的工程非常费力；
     - `SavedViews` 的视图下拉超过 8 条收藏视图时无法检索，且当前视图被修改后（`已调整`）无醒目的滚动/保存提醒；
     - 其他多选 Popover 打开后若已选项在下半部分，不会提示已选分布。
  2. **表格表头不吸顶**：当通过「加载更多」加载超过 20~50 条 Spec 时，表头（Spec/工程、自动进度、内容与待办、下一步与阻塞、最近更新）会滚出视口，左右横滑时更难对齐列语义。
  3. **横向溢出缺提醒**：窄屏下 `.work-items`（`min-width: 840px`）首列粘滞，但右侧滚动边界缺少阴影提醒。
- **优化方案**：
  - **滚动条**：`.popover-body`、视图 `SingleSelect`、管理视图 `DropdownMenu` 及 `WorkItemRows` 全部接入统一细条滚动条；`.popover-body` 开启 `scrollbar-gutter: stable`。
  - **下拉与查询**：
    - 升级 `FilterPopover`：选项 `>= 8` 项（主要是「工程」）自动在顶部吸顶展示关键词搜索框；支持「已选项置顶分组」或一键定位已选；顶部稳定展示 `已选 M / 共 N 项`；
    - 升级 `SavedViews` `SingleSelect`：支持检索、打开时自动滚动定位当前视图、修复双重滚动；
    - 保留 `<720px` 窄屏折叠 `Collapsible` 筛选抽屉，优化窄屏和 DSH 侧栏下的首屏占用。
  - **交互与提醒**：
    - `WorkItemRows` 在 `Specs` 页面开启 **bounded 双粘滞模式**（`max-height: min(72dvh, 720px)`，内部 `thead` 吸顶 `z-index: 2`，首列左粘滞 `z-index: 1`，左上交叉角 `z-index: 3`），同时同步升级 `Specs/index.vue` 的锚点恢复逻辑，兼容表格内 `scrollTop` 与 `window.scrollY` 协同恢复；
    - 为表格容器增加四向 `useScrollEdges` 边缘渐隐阴影，提示左右还有列、上下还有行；
    - 底部保留「加载更多（已显示 X / total）」显式按钮与状态提醒，当页面滚离顶部且加载多页后启用「回到顶部」浮标。

---

### 页面 5：Spec 详情（`/specs/:specId`）
- **对应源码**：[SpecDetail/index.vue](../../../ui/src/views/SpecDetail/index.vue)、[SourcePreview.vue](../../../ui/src/views/SpecDetail/components/SourcePreview.vue)、[DocumentOutline.vue](../../../ui/src/views/SpecDetail/components/DocumentOutline.vue)、[ContentPanel.vue](../../../ui/src/views/SpecDetail/components/ContentPanel.vue)、[LifecyclePanel.vue](../../../ui/src/views/SpecDetail/components/LifecyclePanel.vue)、[LifecycleGoalForm.vue](../../../ui/src/views/SpecDetail/components/LifecycleGoalForm.vue)、[LifecycleIssue.vue](../../../ui/src/views/SpecDetail/components/LifecycleIssue.vue)、[ResourceList.vue](../../../ui/src/views/SpecDetail/components/ResourceList.vue)、[ResourceEditor.vue](../../../ui/src/views/SpecDetail/components/ResourceEditor.vue)、[PagedHistory.vue](../../../ui/src/views/SpecDetail/components/PagedHistory.vue)、[QuestionList.vue](../../../ui/src/views/SpecDetail/components/QuestionList.vue)
- **页面布局与现状**：
  - **整页滚动**，顶部含面包屑、元信息、进度卡、以及 **8 个横向页签**（`规格`、`待确认事项`、`生命周期`、`关联资源`、`研发关联`、`Bot 工程任务`、`变更历史`、`设置`）。
  - **各 Tab 滚动与下拉分布**：
    1. `规格` Tab：`SourcePreview`（含内部 Markdown 表格 `.document-table-scroll`、`<pre>` 代码块）+ 右栏 `DocumentOutline`（`>= 900px` 为 `sticky` 且 `.outline-list` `max-block-size: min(33rem, 71dvh)` 独立滚动，`< 900px` 折叠下拉目录）。
    2. `待确认事项` Tab：分类 `SingleSelect`（6 项）+「显示已解决」复选框 + `QuestionList`（折叠背景与答复表单滚动区）。
    3. `生命周期` Tab：`.lifecycle-track` 横向滚动阶段轨道 + `.stage-table-wrap` 表格 + `LifecycleGoalForm` 3 个 `SingleSelect` + `LifecycleIssue` 2 个原生 `<select>`。
    4. `关联资源` Tab：`.resource-table-wrap` 表格 + `ResourceEditor` 2 个 `SingleSelect` + `ResourceViewer` 预览弹窗。
    5. `Bot 工程任务` Tab：复用 `DeliveryPanel`（含原生 `<select>`）。
    6. `变更历史` Tab：`PagedHistory`（`加载更多历史（X / total）`）。
- **痛点诊断**：
  1. 8 个页签的 `.tabs` 和生命周期 `.lifecycle-track` 在中窄屏/DSH 侧栏中极易横向溢出，当前**无任何左右边缘渐隐提示**，用户可能看不到右侧「变更历史 / 设置」或后半程阶段节点。
  2. `DocumentOutline` `.outline-list` 较长时虽然会自动将 `[aria-current="location"]` 滚入视口，但缺少细滚动条和上下渐隐阴影，看不出大纲上方/下方还有多少章节；长 Spec 文档向下阅读后，切回页签或返回顶部成本高。
  3. `LifecycleIssue`（2 处）与嵌套的 `DeliveryPanel`（4 处）仍在使用系统原生 `<select>`，工程或验收项较多时无法检索且风格割裂。
  4. `SourcePreview` 内的宽 Markdown 表格（`.document-table-scroll`）虽已维护 `data-overflow-x` 属性，但尚未统一配合边缘渐隐阴影与细滚动条视觉。
- **优化方案**：
  - **滚动条**：`.tabs`、`.lifecycle-track`、`.outline-list`、`.document-table-scroll`、`.stage-table-wrap`、`.resource-table-wrap`、`SourcePreview` `<pre>` 与 `QuestionList` 内滚动区全部统一为细条滚动条；`.outline-list` 启用 `scrollbar-gutter: stable`。
  - **下拉与查询**：
    - `LifecycleIssue`（2 处原生 `<select>`）及内嵌 `DeliveryPanel` 原生 `<select>` 全部收口至 `SingleSelect`；
    - 分类、阶段、资源类型等 `SingleSelect` 统一细滚动条与选中项定位。
  - **交互与提醒**：
    - 为 8 个 Tab 的 `.tabs`、`.lifecycle-track`、`.document-table-scroll`、`.stage-table-wrap`、`.resource-table-wrap` 接入 `useScrollEdges` 左右边缘渐隐提示；
    - `DocumentOutline` `.outline-list` 接入上下渐隐提示，并在大纲顶部/底部提示当前进度或提供快速「回到文档顶部」动作；
    - 长 Spec 正文与长变更历史页面滚离首屏后激活右下角「回到顶部」浮标；`PagedHistory` 维持显式「加载更多历史（X / total）」余量提醒。

---

### 页面 6：知识库目录与阅读器（`/wiki`、`/wiki/projects/:projectId`、`/projects/homes/:homeId/wiki`）
- **对应源码**：[LibraryDirectory.vue](../../../ui/src/views/HomeWiki/LibraryDirectory.vue)、[HomeWiki/index.vue](../../../ui/src/views/HomeWiki/index.vue)、[wiki.css](../../../ui/src/views/HomeWiki/wiki.css)、[WikiTree.vue](../../../ui/src/views/HomeWiki/components/WikiTree.vue)、[WikiGraph.vue](../../../ui/src/views/HomeWiki/components/WikiGraph.vue)
- **页面布局与现状**：
  - **目录页（`/wiki`）**：整页滚动，响应式网格卡片选择知识库（位置路径文本截断 + Tooltip）。
  - **阅读器（`HomeWiki/index.vue`）**：全站唯二采用 **`100dvh` 视口锁定布局** 的页面之一（`App.vue` `.main-wiki` 隐藏外层滚动）。通过 `SplitterGroup`（`>= 960px` 可拖拽）分为三栏各自独立滚动（`.wiki-scroll`，已设 `scrollbar-gutter: stable`）：
    - 左栏 `.wiki-directory`：搜索输入框 + 目录树 `WikiTree`；
    - 中栏 `.wiki-document-scroll`：面包屑、元信息、`SourcePreview` 正文或 `WikiGraph` 知识图谱；
    - 右栏 `.wiki-references`：Tabs（`目录` / `引用`）+ 章节列表与入站/出站链接。
  - **下拉现状**：
    - 顶部设置库展开面板中 `#wiki-repo` 使用了裸 `<Select>`（未用 `SingleSelect`）；
    - `WikiGraph.vue` 中溯源起点 `#wiki-graph-trace-start`、溯源终点 `#wiki-graph-trace-target`、引用位置 `#wiki-graph-citation-position` 使用了 **3 处原生 `<select>`**。
- **痛点诊断**：
  1. `.wiki-scroll` 虽然开了 `scrollbar-gutter: stable`，但未设细滚动条样式，且左栏目录树、中栏长文档、右栏长引用列表**没有上下边缘渐隐提醒**。
  2. `WikiGraph` 溯源起止点是知识图谱的全部页面节点，Wiki 页面一多时原生 `<select>` 会弹出超长系统菜单且**无法输入关键词查找页面**！
  3. `#wiki-repo` 裸 `<Select>` 未复用 `SingleSelect` 的定位与校验规范；中栏长文档滚动阅读后没有回到文档顶部的快捷浮标。
- **优化方案**：
  - **滚动条**：`.wiki-scroll`（左、中、右三栏）统一启用 `.workbench-scroll`（细条 + 悬停加深 + 保留 `scrollbar-gutter: stable`）。
  - **下拉与查询**：
    - `#wiki-repo` 及 `WikiGraph` 3 处原生 `<select>` 全部收口至 `SingleSelect`；节点超过 8 个时 `WikiGraph` 起止点下拉自动开启搜索过滤，解决几十上百个 Wiki 页面找节点困难的问题。
  - **交互与提醒**：
    - 三栏 `.wiki-scroll` 接入 `useScrollEdges` 上下边缘渐隐（提示目录树/正文/引用列表上方或下方仍有内容）；
    - 中栏 `.wiki-document-scroll` 滚离顶部后在阅读区右下角显示轻量「回到文档顶部」浮标（不影响右侧参考栏）；
    - `< 960px` 切换单栏 Tab（`页面` / `正文` / `引用`）时保留各自滚动位置，切换或目录搜索命中跳转保持现有精准定位与高亮反馈。

---

### 页面 7：PR/MR（`/merge-requests`）
- **对应源码**：[MergeRequests/index.vue](../../../ui/src/views/MergeRequests/index.vue)、[MergeRequestTable.vue](../../../ui/src/views/MergeRequests/components/MergeRequestTable.vue)、[MergeRequestDetails.vue](../../../ui/src/views/MergeRequests/components/MergeRequestDetails.vue)、[RepositorySources.vue](../../../ui/src/views/MergeRequests/components/RepositorySources.vue)
- **页面布局与现状**：
  - **整页滚动**，核心面板为 `.requests-panel`：
    - 顶部控制区：状态 `TabsList`（`打开中` / `已合并` / `已关闭` / `全部`，带计数徽标）+ 查询筛选条（搜索框 `#merge-request-search` + 平台 `SingleSelect` + **仓库 `SingleSelect`** + 排序 `SingleSelect` + 清除筛选）；
    - 结果区：`MergeRequestTable`（`.table-scroll`）+ 分页底栏（`footerText` 状态 + 分页按钮）；
    - 侧滑详情抽屉：`MergeRequestDetails`（`.detail-body` 独立滚动，切换请求时 `scrollTo({ top: 0 })`）；
    - 仓库来源配置弹窗：`RepositorySources`（`.workbench-dialog`）。
- **痛点诊断**：
  1. **仓库下拉痛点突出**：纳管多工程时，`repositoryOptions` 往往超过 10~30 个仓库，当前 `SingleSelect` 没有搜索框、没有自动定位选中项、没有总量提示，查找目标仓库效率低。
  2. **表格无粘滞与横滑提醒**：`MergeRequestTable` 在中窄屏或 DSH 面板横向溢出时无边缘渐隐提示；一页条数较多时向下翻看表格表头滚出视口。
  3. **跨页状态提醒**：部分仓库失败时上方 `.repository-issues` 占篇幅较长，且 `MergeRequestDetails` 抽屉长正文阅读时无上下渐隐与回到顶部提醒。
- **优化方案**：
  - **滚动条**：`MergeRequestTable` 的 `.table-scroll`、`MergeRequestDetails` 的 `.detail-body`、仓库/平台/排序 `SingleSelect` 与 `RepositorySources` 弹窗列表统一细条滚动条；`.detail-body` 开启 `scrollbar-gutter: stable`。
  - **下拉与查询**：
    - 仓库 `SingleSelect` 在仓库数 `>= 8` 时自动呈现搜索框（匹配仓库 slug/名称）与「共 N 个仓库」提示，打开时自动定位已选仓库；
    - 平台、排序 `SingleSelect` 同步统一样式与焦点恢复。
  - **交互与提醒**：
    - `MergeRequestTable` 升级为 **有界高度双粘滞表格**（`max-height: min(72dvh, 720px)` + `thead` 顶部粘滞 + 标题列按宽屏/窄屏协同 + `useScrollEdges` 四向渐隐阴影）；
    - `MergeRequestDetails` `.detail-body` 接入上下边缘渐隐并在长内容区支持「回到详情顶部」；
    - 底部分页栏维持显式「上一页 / 下一页 / 继续读取」及覆盖进度提示（`已读取 X / Y 个仓库`）。

---

### 页面 8：Issues（`/issues`）
- **对应源码**：[Issues/index.vue](../../../ui/src/views/Issues/index.vue)、[IssueSourcePicker.vue](../../../ui/src/views/Issues/components/IssueSourcePicker.vue)、[IssueTable.vue](../../../ui/src/views/Issues/components/IssueTable.vue)、[IssueReader.vue](../../../ui/src/views/Issues/components/IssueReader.vue)
- **页面布局与现状**：
  - **整页滚动**，主面板 `.issues-panel` 包含：
    - 顶部来源选择器 `IssueSourcePicker`（「切换来源」`DropdownMenu`，菜单 `.source-menu` 展示每个仓库的 `slug`、平台/host/工程名、来源类型，3 行卡片式项）；
    - 状态 `TabsList` + 搜索框 `#issue-search` + 排序说明（最近更新）；
    - 结果区：`IssueTable`（`.table-scroll`）+ 分页底栏（`上一页` / `第 N 页` / `下一页`，换页自动 `results.scrollIntoView`）；
    - 详情抽屉：`IssueReader`（上方 `.reader-heading` `max-height: 42dvh; overflow-y: auto;`，下方正文区独立滚动）。
- **痛点诊断**：
  1. **来源切换菜单 `.source-menu` 易失控**：每个选项高度 `>= 44px`（3 行文本），一旦登记 8 个以上工程，`.source-menu` 虽有 `overflow-y: auto` 但使用默认粗滚动条、无渐隐提示、无搜索框、也无法快速把当前已选来源定位到可视区。
  2. **`IssueReader` 双滚动区无边界提示**：标题区限高 `42dvh` 内部滚动，当标题和标签很多时，若没有下边缘渐隐和细滚动条，用户看不出标签/元信息下面被折叠了；正文区长 Issue 讨论缺乏回到顶部入口。
  3. **`IssueTable` 表格区**：与 `MergeRequests` 类似，缺乏 `thead` 吸顶与横向可滚边缘渐隐。
- **优化方案**：
  - **滚动条**：`.source-menu`、`IssueTable` `.table-scroll`、`IssueReader` 的 `.reader-heading`、正文滚动区及 `.issue-markdown-table` 全部接入统一细滚动条；`.reader-heading` 与正文区开启 `scrollbar-gutter: stable`。
  - **下拉与查询**：
    - `IssueSourcePicker` 的 `.source-menu` 升级为受控可检索来源菜单：当仓库来源 `>= 8` 个时顶部吸顶展示关键词搜索框（按 `slug` / 工程名 / host 筛选）与「共 N 个来源」提示，打开时自动将当前来源 `scrollIntoView`。
  - **交互与提醒**：
    - `IssueTable` 采用有界高度双粘滞表格（`max-height: min(72dvh, 720px)` + `thead` 吸顶 + `useScrollEdges` 四向边缘阴影）；
    - `IssueReader` 的 `.reader-heading` 与正文区接入上下 `scroll-fade` 渐隐阴影，提示标题/标签区可下滑、长正文可继续阅读，长正文支持回到抽屉顶部；
    - 保留显式分页与「部分结果 / 不可用条目收起」提醒。

---

### 页面 9：Bot 工作区与交付面板（`/bots`、`/bots/deliveries/:deliveryId?`）
- **对应源码**：[Bots/index.vue](../../../ui/src/views/Bots/index.vue)、[Bots/workspace.css](../../../ui/src/views/Bots/workspace.css)、[BotSidebar.vue](../../../ui/src/views/Bots/components/BotSidebar.vue)、[DeliveryPanel.vue](../../../ui/src/views/Bots/components/DeliveryPanel.vue)、[DeliveryDraftForm.vue](../../../ui/src/views/Bots/components/DeliveryDraftForm.vue)、[DeliveryAutonomyPanel.vue](../../../ui/src/views/Bots/components/DeliveryAutonomyPanel.vue)
- **页面布局与现状**：
  - **Bot 工作区（`/bots`）**：全站第二个 **`100dvh` 视口锁定三栏布局**（`App.vue` `conversationWorkspace` 模式）：
    - 左栏 `.bot-navigation` -> `.bot-entries` 独立滚动（支持文件夹分组、Bot/频道、Archived 会话）；
    - 中栏 `.bot-conversation` 独立滚动（`scrollbar-width: thin`，手动 `followLatest` 状态与 `loadEarlier()` 锚点保持，下方固定 `.bot-composer` 输入区与 `@` 提及/模型/权限工具栏）；
    - 右栏 `.bot-settings` -> `.bot-settings-body` 独立滚动；
    - Trace 回放弹窗 `.bot-trace-dialog` -> `.bot-trace-list`（`max-height: 59dvh` + `sticky` 时间轴 `.bot-trace-axis`）。
  - **交付面板（`/bots/deliveries/:deliveryId?` 及 Spec 详情内嵌）**：含多组表单、工作区交付列表、证据核验与自治队列面板。
  - **下拉现状**：工作区内有 `Select` / `DropdownMenu`，而 `DeliveryDraftForm`（4 处）、`DeliveryPanel`（4 处）、`DeliveryAutonomyPanel`（2 处）共有 **10 处原生 `<select>`**。
- **痛点诊断**：
  1. **中栏对话缺失「回到最新 / 新消息提醒」**：对比 `Jobs` 的 `JobConversation` 已有 `MessageScrollerButton`，`Bot 工作区` 在用户上滚阅读历史时仅静默把 `followLatest = false`，流式输出新轮次或成员回复时**没有任何浮动提醒按钮与新消息计数**！
  2. **多栏滚动条与边缘提示不统一**：`.bot-entries`、`.bot-settings`、`.bot-members`、`.bot-trace-list` 没有统一样式的细滚动条与 `scrollbar-gutter: stable`（对话长内容开关折叠时易引发轻微跳动），也缺少上下可滚渐隐。
  3. **Trace 弹窗横向/纵向滚动**：`.bot-trace-columns` 在中窄宽度下右侧时间轴泳道易拥挤或溢出，无明显边界提醒。
  4. **交付表单 10 处原生 `<select>`**：选择 Bot、工程、验收项、来源轮次时使用系统原生弹窗，列表长时不可搜索、视觉与毛玻璃割裂。
- **优化方案**：
  - **滚动条**：`.bot-entries`、`.bot-conversation`、`.bot-settings`、`.bot-members`、`.bot-trace-list`、`.bot-file-diff pre`、`.bot-dialog` 统一应用 `.workbench-scroll` + `scrollbar-gutter: stable`。
  - **下拉与查询**：
    - `DeliveryDraftForm`（4 处）、`DeliveryPanel`（4 处）、`DeliveryAutonomyPanel`（2 处）共 **10 处原生 `<select>` 全部迁移至 `SingleSelect`**（Bot/工程/验收项/来源轮次 `>= 8` 项自动开启搜索过滤）；
    - 工作区成员/模型 `Select` 与顶部菜单继承统一下拉规范。
  - **交互与提醒**：
    - 中栏 `.bot-conversation` 对齐 `MessageScroller` 交互模型：当 `followLatest === false` 时，在输入框上方居中悬浮显示毛玻璃胶囊按钮 **「回到最新 ↓」**（流式新增消息/轮次时显示 **「有 N 条新动态 · 回到最新 ↓」**），点击平滑或即时回到底部并恢复自动跟随；
    - 保留并强化 `loadEarlier()` 向上加载更早轮次的锚点补偿，加载触发区加顶部渐隐与余量提示；
    - 左栏 `.bot-entries`、右栏 `.bot-settings`、Trace `.bot-trace-list` 接入 `useScrollEdges` 上下渐隐；Trace 弹窗时间轴在窄宽度下提供横向细滚动与左右提示。

---

### 页面 10：执行记录与详情（`/jobs`、`/jobs/:jobId`）
- **对应源码**：[Jobs/index.vue](../../../ui/src/views/Jobs/index.vue)、[JobList.vue](../../../ui/src/views/Jobs/components/JobList.vue)、[JobConversation.vue](../../../ui/src/views/Jobs/components/JobConversation.vue)、[JobActivity.vue](../../../ui/src/views/Jobs/components/JobActivity.vue)、[RawJobEvents.vue](../../../ui/src/views/Jobs/components/RawJobEvents.vue)、[PendingRequests.vue](../../../ui/src/views/Jobs/components/PendingRequests.vue)、[UnifiedQueuePanel.vue](../../../ui/src/views/Jobs/components/UnifiedQueuePanel.vue)、[PiWorkspace/workspace.css](../../../ui/src/views/PiWorkspace/workspace.css)
- **页面布局与现状**：
  - **列表页（`/jobs`）**：`UnifiedQueuePanel` + `JobList`（搜索框 `#job-search`、状态 `SingleSelect`、类型 `SingleSelect`、`请求历史` 弹窗 `PendingRequests`）；`.jobs-table-scroll` 已是全站唯一先行的有界双粘滞表格（`max-height: 70vh` + `thead` 吸顶 + 首列左粘滞 + 位置保存恢复）。
  - **详情页（`/jobs/:jobId`）**：页签（`执行对话` / `执行日志` / `产物与文件`）：
    - `JobConversation`：已采用 `MessageScrollerProvider` + `MessageScrollerViewport`（已具 `scroll-fade-b scrollbar-thin scrollbar-gutter-stable`）+ `MessageScrollerButton`（`回到最新`）；
    - `JobActivity`：`.job-log`（`max-height: 560px; overflow: auto;`）在用户上滚超过 `24px` 时自动进入 `frozen` 冻结跟随，上方有分页栏；
    - `RawJobEvents`：`.raw-events`（`max-height: 480px`）+ `加载更早事件`；
    - `PendingRequests` 弹窗：`.receipts.table-scroll`（`max-height: 60vh`）。
- **痛点诊断**：
  1. `JobActivity`（`.job-log`）上滚冻结后，**没有像 `JobConversation` 那样的「新日志计数 + 回到最新日志」浮动按钮**，用户很难感知后台仍在持续产出新步骤，也不知道如何一键恢复跟随最新；
  2. `JobList` `.jobs-table-scroll` 虽然实现了双粘滞，但缺少统一的细滚动条视觉与四向 `useScrollEdges` 阴影提醒（特别是首列粘滞右侧与表头下沿缺乏动态分割阴影）；
  3. `UnifiedQueuePanel` 队列项较多时无有界容器或位置保护；`RawJobEvents` 仅默认滚动条无上下渐隐。
- **优化方案**：
  - **滚动条**：`.jobs-table-scroll`、`.job-log`、`.raw-events`、`.receipts` 统一升级为 `.workbench-scroll`（`JobActivity`、`.raw-events` 开启 `scrollbar-gutter: stable`），并把 `JobConversation` 的 `scrollbar-thin` 与全站 Token 对齐。
  - **下拉与查询**：`JobList` 状态、类型 `SingleSelect` 统一细滚动条、选中项定位与类型较多时自动检索；保留 `saved` 对象（`search/filter/kind/top/left/windowY`）的往返恢复。
  - **交互与提醒**：
    - `JobActivity`（`.job-log`）接入与 `MessageScrollerButton` 视觉一致的 **「回到最新日志」浮标**（当 `frozen` 冻结且有新日志到达时显示「有新活动 · 回到最新 ↓」），点击清空 `frozen`/`history` 并跳至底部恢复实时跟随；
    - `.jobs-table-scroll` 与 `PendingRequests` `.receipts` 接入 `useScrollEdges` 四向渐隐阴影，明确提示表格左右可滚、上下有更多记录；
    - `UnifiedQueuePanel` 当队列超过 6 项时采用有界滚动区（`max-height: 360px`）+ 边缘渐隐，避免把下方的 `JobList` 主表挤出首屏。

---

### 页面 11：本机设置（`/settings`）
- **对应源码**：[Settings/index.vue](../../../ui/src/views/Settings/index.vue)、[BackupForms.vue](../../../ui/src/views/Settings/components/BackupForms.vue)、[RestoreBackupForm.vue](../../../ui/src/views/Settings/components/RestoreBackupForm.vue)、[StorageMaintenance.vue](../../../ui/src/views/Settings/components/StorageMaintenance.vue)
- **页面布局与现状**：
  - **整页滚动**，顶部 5 个分组页签 `.settings-navigation`（`本机与诊断` / `备份与恢复` / `存储维护` / `工程维护` / `研发关联`，`overflow-x: auto`）。
  - **内嵌滚动区**：本机运行信息表 `.table-scroll`、本机工具状态表 `.table-scroll`、可折叠原始诊断数据 `<pre>`（`max-height: 36rem; overflow: auto`）、`EngineeringPanel`（见共享组件）及 `ExternalLinks`。
- **痛点诊断**：
  1. `.settings-navigation`（5 个页签）在 `< 720px` 或 DSH 窄侧栏中横向溢出时无左右可滚提醒；
  2. 「本机运行信息」与「本机工具状态」两张 `.table-scroll` 表在窄视口横向溢出时无左右边缘渐隐；原始诊断数据 JSON `<pre>`（`max-height: 36rem`）滚动条样式原生且无上下可滚提示。
- **优化方案**：
  - **滚动条**：`.settings-navigation`、`.table-scroll`、`details pre` 统一 `.workbench-scroll`；诊断 `<pre>` 开启 `scrollbar-gutter: stable`。
  - **下拉与查询**：`工程维护` 分组内的 `EngineeringPanel` 4 个 `SingleSelect` 同步享受全站统一升级。
  - **交互与提醒**：
    - `.settings-navigation` 与两张诊断表格接入 `useScrollEdges` 左右阴影渐隐；
    - 诊断数据 `<pre>` 与恢复备份差异预览区接入上下渐隐提醒；长表单/诊断内容滚离首屏后显示右下角「回到顶部」浮标。

---

## 五、DSH 嵌入式面板与响应式窄屏适配专章

1. **视口紧凑度适配（`< 720px` 与 DSH 侧栏/终端分屏）**：
   - 当检测到窄视口（`< 720px`）或可用视口高度受限（`max-height < 640px`，常见于终端开启时的上/下分屏）：
     - 长表格（`Specs`、`MergeRequests`、`Issues`、`Jobs`）的有界高度由 `min(72dvh, 720px)` 自适应降级为 `max(260px, 60dvh)`，防止表格本身被压缩到仅剩 1~2 行可视；
     - `SelectContent`、`DropdownMenuContent`、`FilterPopover` 严格使用 `--reka-*-content-available-height` 与 `collision-padding: 8/12`，内嵌搜索框在高度极小时保持 `flex: none` 吸顶不被滚走，仅列表视口收缩滚动。
2. **终端与工作台并排模式（`App.vue` `terminalOpen`）**：
   - `App.vue` 中 `reportRail()` 上报侧栏宽度不受滚动条影响，因为全站侧栏与主内嵌纵滚区均严格采用 `scrollbar-gutter: stable` 或细条滚动条，不会在内容切换时引发宽度抖动或反复重排。
3. **无障碍与偏好设置**：
   - `prefers-reduced-motion: reduce`：所有「回到顶部」「回到最新」「选中项定位」均使用 `behavior: 'instant'`，禁用浮标滑入动画，仅做透明度/显隐切换。
   - `prefers-reduced-transparency: reduce` / `forced-colors: active`：浮标按钮、粘滞表头、边缘渐隐自动切换至实色边框与系统高对比高亮。

---

## 六、分阶段实施路径与验证建议

1. **Phase 1：全局滚动底座与提醒原语**
   - 更新 `ui/src/styles/tokens.css`、`ui/src/styles/main.css`（定义统一细条滚动条 Token 与 `.workbench-scroll` / 边缘渐隐 CSS）；
   - 新增 `ui/src/hooks/useScrollEdges.ts` 与 `ui/src/components/ScrollToTopButton.vue`；
   - 接入 `Table.vue`、`WorkbenchRail.vue`、`WorkbenchProjectRail.vue`、`App.vue`。
2. **Phase 2：全站下拉体系统一与检索增强**
   - 升级 `SelectContent.vue` + `SingleSelect.vue`（修复双重滚动、增加渐隐提示、打开定位选中项、`>= 8` 项内嵌搜索）；
   - 升级 `FilterPopover.vue`（吸顶搜索、已选计数与已选置顶/定位、细滚动条与渐隐）；
   - 升级 `DropdownMenuContent.vue` 与 `IssueSourcePicker.vue` / `WorkbenchProjectRail.vue` 长菜单支持；
   - 将 15 处原生 `<select>`（`DeliveryDraftForm`、`DeliveryPanel`、`DeliveryAutonomyPanel`、`LifecycleIssue`、`WikiGraph`）与 `HomeWiki` 裸 `<Select>` 全部收口到 `SingleSelect`。
3. **Phase 3：高价值列表与双工作区专项改造**
   - 改造 `WorkItemRows.vue`（`bounded` 双粘滞模式）与 `Specs/index.vue`（锚点协同恢复）；
   - 改造 `MergeRequestTable.vue`、`IssueTable.vue`、`UnifiedQueuePanel.vue`；
   - 为 `Bots/index.vue`（`.bot-conversation`）与 `Jobs/components/JobActivity.vue`（`.job-log`）补齐「新消息/日志计数 + 回到最新」浮标提醒。
4. **Phase 4：全页收口与跨端回归验收**
   - 完成 `Workbench`、`Projects`、`ProjectDetail`、`SpecDetail`、`HomeWiki`、`Settings` 的边缘渐隐、`DocumentOutline` 上下渐隐与「回到顶部」接入；
   - 在 `ui/` 下执行类型检查与构建（`pnpm build`），并在宽屏（`1440px`）、中屏（`900px`）、窄屏/DSH 侧栏（`< 720px`）与 `forced-colors` / `reduced-motion` 下逐页验收。
