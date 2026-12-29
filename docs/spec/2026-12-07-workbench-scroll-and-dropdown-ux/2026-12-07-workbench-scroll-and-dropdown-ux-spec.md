# YSS 工作台页面滚动条、下拉查询与提醒交互优化方案

## 背景与目标

- **状态**：方案已通过 `/grill-me` 决策收敛，待按阶段实施
- **目标范围**：`yss-cli/ui/` 全量 11 个路由页面、共享壳层导航与全站下拉/滚动基础设施（覆盖独立工作台、Electron 桌面端及 DSH 嵌入式工作台面板）
- **设计基线**：[ui/DESIGN.md](../../../ui/DESIGN.md)（浅色毛玻璃质感、`#F5F5F6` 铺底、`#3E6AE1` 主色、`prefers-reduced-motion` / `prefers-reduced-transparency` / `forced-colors` 兼容）

## 需求与验收

本次交付为优化方案。以下验收条件供分阶段实施后核对，不代表页面改造已经完成。

先列出共享控件与导航规则，再按路由逐一盘点工作台全部 **11 个页面（含子路由）**，最后说明嵌入式面板。

### FR-UX-01 滚动条与系统偏好

#### 2.1 全局滚动条 Token 与毛玻璃样式基线（`ui/src/styles/tokens.css` & `ui/src/styles/main.css`）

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

**共享验收**　[AC-UX-09](#fr-ux-06-跨页表格与业务面板)，[AC-UX-33](#fr-ux-18-嵌入面板终端分屏和辅助显示)。

#### 验收条件

| 验收编号 | 对应需求 | 前提与操作 | 可观察结果及不变项 | 验收方式 |
| --- | --- | --- | --- | --- |
| AC-UX-01 滚动条出现和消失 | FR-UX-01 | 在同一纵向容器切换短列表和长列表，再悬停、拖动滚动条 | 列宽与相邻内容位置稳定。默认细条清晰可辨，悬停或拖动时加深。纯横滚区无需预留纵向空白。 | 实测 |

### FR-UX-02 识别滚动方向并返回阅读位置

#### 2.2 共享可复用滚动交互与提醒组件 / Composable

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

**共享验收**　[AC-UX-07](#fr-ux-04-短窗口中的主导航)，[AC-UX-08](#fr-ux-05-工程快捷栏的横纵切换)，[AC-UX-09](#fr-ux-06-跨页表格与业务面板)，[AC-UX-11](#fr-ux-07-首页待办与完整列表)，[AC-UX-13](#fr-ux-08-产品工程搜索与映射)，[AC-UX-15](#fr-ux-09-工程详情和导入候选)，[AC-UX-18](#fr-ux-11-规格详情目录和历史)，[AC-UX-20](#fr-ux-12-知识库分栏阅读和节点查找)，[AC-UX-23](#fr-ux-13-合并请求的仓库表格和详情)，[AC-UX-25](#fr-ux-14-工单来源与长正文)，[AC-UX-26](#fr-ux-15-会话新消息和交付选择)，[AC-UX-28](#fr-ux-16-执行队列列表和日志)，[AC-UX-30](#fr-ux-17-设置页签与诊断内容)，[AC-UX-33](#fr-ux-18-嵌入面板终端分屏和辅助显示)。

#### 验收条件

| 验收编号 | 对应需求 | 前提与操作 | 可观察结果及不变项 | 验收方式 |
| --- | --- | --- | --- | --- |
| AC-UX-02 滚动到边缘 | FR-UX-02 | 在无溢出、单轴和双轴溢出时依次滚到起点、中间和终点 | 渐隐只出现在还有内容的方向，到达相应边界即消失，无溢出时不提示。 | 实测 |
| AC-UX-03 长文返回 | FR-UX-02 | 从首屏向下阅读长文档，使用回到顶部 | 离开首屏后可见返回入口，操作后定位到当前阅读区顶部。 | 实测 |

### FR-UX-03 按选项数量提供检索与定位

#### 2.3 全站下拉查询与展示控件升级规划

##### (1) `SingleSelect.vue` & `SelectContent.vue`（单选下拉）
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

##### (2) `FilterPopover.vue`（`Specs` 多选筛选浮层）
- **滚动条与边缘渐隐**：`.popover-body` 应用 `.workbench-scroll` + `useScrollEdges` 上下渐隐遮罩，并在顶部标题右侧稳定显示 `已选 M / 共 N 项`。
- **渐进搜索与「已选优先」**：
  - 当选项 `>= 8` 项（如「工程」筛选）时，在 `.popover-heading` 下方吸顶呈现内嵌搜索框（不随选项列表滚走）与「仅看已选 / 定位已选」切换；
  - 打开浮层时支持将已勾选项默认折叠置顶分组（「已选」+「全部/其余」），解决工程较多时无法快速核对已选条件的痛点。

##### (3) `DropdownMenuContent.vue`（菜单与来源切换下拉）
- **细滚动条与渐隐**：为 `DropdownMenuContent` 增加 `.workbench-scroll` 与上下可滚渐隐提示（特别是 `Issues` 的 `.source-menu` 与 `WorkbenchProjectRail` 的 Home 切换菜单）。
- **长来源菜单增强**：当菜单承担「列表选择器」职责且条目 `>= 8` 项（如 `IssueSourcePicker.vue`、`WorkbenchProjectRail.vue` Home 菜单）时，支持顶部吸顶搜索过滤框（按工程名/仓库 slug/host 筛选）与打开时将当前选中项滚入可视区。

**共享验收**　[AC-UX-08](#fr-ux-05-工程快捷栏的横纵切换)，[AC-UX-14](#fr-ux-09-工程详情和导入候选)，[AC-UX-16](#fr-ux-10-规格筛选与列表位置)，[AC-UX-19](#fr-ux-11-规格详情目录和历史)，[AC-UX-21](#fr-ux-12-知识库分栏阅读和节点查找)，[AC-UX-22](#fr-ux-13-合并请求的仓库表格和详情)，[AC-UX-24](#fr-ux-14-工单来源与长正文)，[AC-UX-27](#fr-ux-15-会话新消息和交付选择)，[AC-UX-32](#fr-ux-18-嵌入面板终端分屏和辅助显示)。

#### 验收条件

| 验收编号 | 对应需求 | 前提与操作 | 可观察结果及不变项 | 验收方式 |
| --- | --- | --- | --- | --- |
| AC-UX-04 选中项定位 | FR-UX-03 | 选中末项后重开下拉，再上下滚动 | 当前项自动进入可见区，只有选项区滚动，边缘提示随可滚方向变化。 | 实测 |
| AC-UX-05 搜索阈值和无结果 | FR-UX-03 | 不显式启用搜索，分别打开 7 项和 8 项列表，输入名称、描述和无匹配词，再清除 | 7 项保持短列表，8 项出现固定搜索框。输入不引起误跳转或关闭，匹配数正确，无匹配时可清除恢复。 | 实测 |
| AC-UX-06 统一选择入口 | FR-UX-03 | 逐处查看交付、生命周期、图谱和知识库仓库切换入口 | 原 15 处原生选择及仓库切换均采用统一控件，具备相同的滚动、选项定位及长列表检索行为。 | 实测 |

### FR-UX-04 短窗口中的主导航

#### 3.1 左侧主导航栏（`ui/src/components/WorkbenchRail.vue`）

- **现状**：固定左侧 `62px`/`168px`，`overflow-y: auto; scrollbar-width: thin;`；下方操作区（终端、桌面设置、本机设置、本机用户 `DropdownMenu`、展开/收起按钮）`margin-block-start: auto`。
- **问题**：短窗口（如 DSH 内嵌侧栏或矮屏）下导航溢出时无上下可滚提醒；用户菜单 `.workbench-rail-user-menu` 无明确最大高度限制保护。
- **优化**：
  - 接入 `useScrollEdges` 上下边缘渐隐（提示导航上方/下方仍有入口）；
  - 为 `.workbench-rail-user-menu` 补充 `max-block-size: min(320px, var(--reka-dropdown-menu-content-available-height))` 与 `.workbench-scroll`。

#### 验收条件

| 验收编号 | 对应需求 | 前提与操作 | 可观察结果及不变项 | 验收方式 |
| --- | --- | --- | --- | --- |
| AC-UX-07 短窗导航 | FR-UX-04、FR-UX-02 | 缩短窗口使导航溢出，滚至末项并打开用户菜单 | 上下提示随位置变化。菜单高度受 320px 和实际可用高度共同限制，末项可达。 | 实测 |

### FR-UX-05 工程快捷栏的横纵切换

#### 3.2 工程快捷栏（`ui/src/components/WorkbenchProjectRail.vue`）

- **现状**：`>= 720px` 为纵向 `64px` 栏（`overflow: hidden auto; scrollbar-width: thin`），`< 720px` 转为内容区上方横向滚动（`overflow: auto hidden`），已有选中项 `scrollBy` 横向自动定位，Home 切换器使用 `DropdownMenu`。
- **问题**：
  - 横向/纵向工程图标超出可视区时无左右/上下渐隐提醒，用户易漏看第 6 个或末尾工程；
  - Home 列表较多时，`DropdownMenuContent` 无搜索和滚动定位。
- **优化**：
  - 接入 `useScrollEdges`（宽屏显示上下渐隐、窄屏显示左右渐隐）；
  - 当 `homes.length >= 8` 时，Home 切换 `DropdownMenu` 启用顶部搜索与当前 Home 自动滚入可视区。

#### 验收条件

| 验收编号 | 对应需求 | 前提与操作 | 可观察结果及不变项 | 验收方式 |
| --- | --- | --- | --- | --- |
| AC-UX-08 工程栏方向切换 | FR-UX-05、FR-UX-02、FR-UX-03 | 分别在 719px 和 720px 下查看溢出的工程栏，打开含 8 个 Home 的菜单 | 窄屏左右提示、宽屏上下提示。菜单可搜索，当前 Home 自动进入可见区。 | 实测 |

### FR-UX-06 跨页表格与业务面板

#### 3.3 共享表格与业务面板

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

**共享验收**　[AC-UX-10](#fr-ux-07-首页待办与完整列表)，[AC-UX-17](#fr-ux-10-规格筛选与列表位置)，[AC-UX-29](#fr-ux-16-执行队列列表和日志)，[AC-UX-30](#fr-ux-17-设置页签与诊断内容)，[AC-UX-31](#fr-ux-18-嵌入面板终端分屏和辅助显示)。

#### 验收条件

| 验收编号 | 对应需求 | 前提与操作 | 可观察结果及不变项 | 验收方式 |
| --- | --- | --- | --- | --- |
| AC-UX-09 共用面板溢出 | FR-UX-06、FR-UX-01、FR-UX-02 | 在工程详情和设置页加载长变更表、技能状态、结果明细与代码块 | 溢出内容可在各自区域滚动。表格显示方向提示，长变更表滚动时表头可见。 | 实测 |

### FR-UX-07 首页待办与完整列表

#### 页面 1：工作台首页（`/workbench`）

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

#### 验收条件

| 验收编号 | 对应需求 | 前提与操作 | 可观察结果及不变项 | 验收方式 |
| --- | --- | --- | --- | --- |
| AC-UX-10 首页拦截项与完整列表 | FR-UX-07、FR-UX-06 | 在待办超过 5 条时查看首页并从截断处进入完整列表 | 首页保持最多 5 条的紧凑布局，入口显示总数，打开对应筛选列表。 | 实测 |
| AC-UX-11 窄屏首页 | FR-UX-07、FR-UX-02 | 切换首页页签并横向滚动三处宽表，再向下滚动单栏长页 | 页签与地址一致，可滚边缘有提示，长页可返回顶部。 | 实测 |

### FR-UX-08 产品工程搜索与映射

#### 页面 2：产品工程（`/projects`）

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

#### 验收条件

| 验收编号 | 对应需求 | 前提与操作 | 可观察结果及不变项 | 验收方式 |
| --- | --- | --- | --- | --- |
| AC-UX-12 工程搜索和清除 | FR-UX-08 | 输入仅匹配部分工程的条件，核对数量后清空 | 命中数和总数可区分。清空后恢复对应工程集合。 | 实测 |
| AC-UX-13 长映射表 | FR-UX-08、FR-UX-02 | 给待核对与绑定表分别准备 8 行和 9 行并横向滚动长路径 | 超过 8 行时高度有界，表头保持可见，左右提示与实际可滚方向一致。 | 实测 |

### FR-UX-09 工程详情和导入候选

#### 页面 3：工程详情（`/projects/:projectId`）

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

#### 验收条件

| 验收编号 | 对应需求 | 前提与操作 | 可观察结果及不变项 | 验收方式 |
| --- | --- | --- | --- | --- |
| AC-UX-14 筛选候选规格 | FR-UX-09、FR-UX-03 | 扫描多份候选文件，勾选部分后按关键词过滤，检查列表与状态条 | 显示已选数和总数，候选列表可独立滚动并提示上下余量。长选项支持检索和定位。 | 实测 |
| AC-UX-15 工程详情分页 | FR-UX-09、FR-UX-02 | 在窄窗中查看页签与表格，滚到列表末尾后主动加载下一批 | 横向溢出有提示，加载按钮和剩余数明确，长页提供回到顶部。 | 实测 |

### FR-UX-10 规格筛选与列表位置

#### 页面 4：规格管理（`/specs`）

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

#### 验收条件

| 验收编号 | 对应需求 | 前提与操作 | 可观察结果及不变项 | 验收方式 |
| --- | --- | --- | --- | --- |
| AC-UX-16 多选条件复核 | FR-UX-10、FR-UX-03 | 从至少 8 个工程中选择多项，重开筛选并定位已选，滚动列表 | 可检索、集中查看已选内容并核对已选和总数，搜索框不随列表滚走。 | 实测 |
| AC-UX-17 加载更多与返回 | FR-UX-10、FR-UX-06 | 在规格列表加载多页，横纵滚动，再进入详情并返回 | 表头和首列可辨，余量与实际行数一致，列表保留原锚点，长页可回到顶部。 | 实测 |

### FR-UX-11 规格详情、目录和历史

#### 页面 5：Spec 详情（`/specs/:specId`）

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

#### 验收条件

| 验收编号 | 对应需求 | 前提与操作 | 可观察结果及不变项 | 验收方式 |
| --- | --- | --- | --- | --- |
| AC-UX-18 页签、大纲和正文 | FR-UX-11、FR-UX-02 | 在窄窗浏览页签、阶段轨道、宽表与长大纲，沿大纲跳转 | 溢出方向可辨，选中章节可定位，长正文能回顶部。 | 实测 |
| AC-UX-19 选择与变更历史 | FR-UX-11、FR-UX-03 | 从生命周期与交付选择较后选项，重开后查看长历史并加载更多 | 选择项可定位，历史可回顶部，新增内容由显式操作加载，显示已载入数和总数。 | 实测 |

### FR-UX-12 知识库分栏阅读和节点查找

#### 页面 6：知识库目录与阅读器（`/wiki`、`/wiki/projects/:projectId`、`/projects/homes/:homeId/wiki`）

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

#### 验收条件

| 验收编号 | 对应需求 | 前提与操作 | 可观察结果及不变项 | 验收方式 |
| --- | --- | --- | --- | --- |
| AC-UX-20 分栏及单栏位置 | FR-UX-12、FR-UX-02 | 分别滚动目录、正文和引用，切到低于 960px 的单栏往返切换，再回到文档顶部 | 每栏保留自己的位置和方向提示。正文回顶不移动引用栏，目录搜索命中仍能定位高亮。 | 实测 |
| AC-UX-21 图谱长列表 | FR-UX-12、FR-UX-03 | 在节点多于 8 个的图谱里搜索起点和终点，重新打开仓库选择 | 图谱节点可过滤，仓库选择使用统一控件并定位当前项。 | 实测 |

### FR-UX-13 合并请求的仓库、表格和详情

#### 页面 7：PR/MR（`/merge-requests`）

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

#### 验收条件

| 验收编号 | 对应需求 | 前提与操作 | 可观察结果及不变项 | 验收方式 |
| --- | --- | --- | --- | --- |
| AC-UX-22 仓库检索与覆盖进度 | FR-UX-13、FR-UX-03 | 在多仓库列表切换来源、翻页并继续读取 | 可按仓库筛选并定位选中项，显示已读取与总仓库数，分页和继续读取由用户触发。 | 实测 |
| AC-UX-23 合并请求详情 | FR-UX-13、FR-UX-02 | 在长表格中横纵滚动，再打开长详情并使用回到详情顶部 | 表头、标题列和可滚边缘可辨。详情能独立返回顶部。 | 实测 |

### FR-UX-14 工单来源与长正文

#### 页面 8：Issues（`/issues`）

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

#### 验收条件

| 验收编号 | 对应需求 | 前提与操作 | 可观察结果及不变项 | 验收方式 |
| --- | --- | --- | --- | --- |
| AC-UX-24 工单来源 | FR-UX-14、FR-UX-03 | 在 8 个来源之间查找并重开菜单，查看部分结果后翻页 | 搜索框保持可见，当前来源可定位，部分结果或收起的不可用条目有明确提示。 | 实测 |
| AC-UX-25 工单标题与正文 | FR-UX-14、FR-UX-02 | 打开含多行标题、标签和长正文的工单，分别滚动两个区域 | 各区独立显示剩余方向，正文可回到顶部，列表保留有界滚动和表头提示。 | 实测 |

### FR-UX-15 会话新消息和交付选择

#### 页面 9：Bot 工作区与交付面板（`/bots`、`/bots/deliveries/:deliveryId?`）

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

#### 验收条件

| 验收编号 | 对应需求 | 前提与操作 | 可观察结果及不变项 | 验收方式 |
| --- | --- | --- | --- | --- |
| AC-UX-26 回读时收到新消息 | FR-UX-15、FR-UX-02 | 上滚阅读旧消息，加载更早轮次，再收到多条新动态并点击回到最新 | 补载后阅读锚点稳定，新动态有计数，点击后回到最新并恢复跟随。 | 实测 |
| AC-UX-27 交付表单和追踪 | FR-UX-15、FR-UX-03 | 逐一打开交付相关的 10 处原生选择迁移入口，缩窄追踪窗口 | 可按选项数量搜索并定位当前项，追踪时间轴溢出时可横向浏览。 | 实测 |

### FR-UX-16 执行队列、列表和日志

#### 页面 10：执行记录与详情（`/jobs`、`/jobs/:jobId`）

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

#### 验收条件

| 验收编号 | 对应需求 | 前提与操作 | 可观察结果及不变项 | 验收方式 |
| --- | --- | --- | --- | --- |
| AC-UX-28 新日志提醒 | FR-UX-16、FR-UX-02 | 上滚冻结日志后接收新内容，再点击回到最新 | 阅读位置不被抢走。出现新活动提示，点击后回到底部并恢复实时跟随。 | 实测 |
| AC-UX-29 队列增长与列表恢复 | FR-UX-16、FR-UX-06 | 将队列从 6 项增至 7 项，在记录列表滚动后进入详情再返回 | 超过 6 项时队列有界并提示滚动方向，主表可达，返回恢复列表位置。 | 实测 |

### FR-UX-17 设置页签与诊断内容

#### 页面 11：本机设置（`/settings`）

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

#### 验收条件

| 验收编号 | 对应需求 | 前提与操作 | 可观察结果及不变项 | 验收方式 |
| --- | --- | --- | --- | --- |
| AC-UX-30 设置与诊断 | FR-UX-17、FR-UX-02、FR-UX-06 | 窄屏横向浏览设置页签和两张诊断表，查看长诊断数据与备份差异 | 横纵提示对应各自内容，长表单或诊断页可回到顶部，工程面板的选择控件行为一致。 | 实测 |

### FR-UX-18 嵌入面板、终端分屏和辅助显示

#### 五、DSH 嵌入式面板与响应式窄屏适配专章

1. **视口紧凑度适配（`< 720px` 与 DSH 侧栏/终端分屏）**：
   - 当检测到窄视口（`< 720px`）或可用视口高度受限（`max-height < 640px`，常见于终端开启时的上/下分屏）：
     - 长表格（`Specs`、`MergeRequests`、`Issues`、`Jobs`）的有界高度由 `min(72dvh, 720px)` 自适应降级为 `max(260px, 60dvh)`，防止表格本身被压缩到仅剩 1~2 行可视；
     - `SelectContent`、`DropdownMenuContent`、`FilterPopover` 严格使用 `--reka-*-content-available-height` 与 `collision-padding: 8/12`，内嵌搜索框在高度极小时保持 `flex: none` 吸顶不被滚走，仅列表视口收缩滚动。
2. **终端与工作台并排模式（`App.vue` `terminalOpen`）**：
   - `App.vue` 中 `reportRail()` 上报侧栏宽度不受滚动条影响，因为全站侧栏与主内嵌纵滚区均严格采用 `scrollbar-gutter: stable` 或细条滚动条，不会在内容切换时引发宽度抖动或反复重排。
3. **无障碍与偏好设置**：
   - `prefers-reduced-motion: reduce`：所有「回到顶部」「回到最新」「选中项定位」均使用 `behavior: 'instant'`，禁用浮标滑入动画，仅做透明度/显隐切换。
   - `prefers-reduced-transparency: reduce` / `forced-colors: active`：浮标按钮、粘滞表头、边缘渐隐自动切换至实色边框与系统高对比高亮。

#### 验收条件

| 验收编号 | 对应需求 | 前提与操作 | 可观察结果及不变项 | 验收方式 |
| --- | --- | --- | --- | --- |
| AC-UX-31 分屏高度 | FR-UX-18、FR-UX-06 | 比较 1440px、900px 和低于 720px 的视口，再打开终端使可用高度低于 640px | 四类长表常规高度上限为 `min(72dvh, 720px)`，受限时按 `max(260px, 60dvh)` 调整，侧栏宽度不随滚动条变化。 | 实测 |
| AC-UX-32 嵌入面板弹层 | FR-UX-18、FR-UX-03 | 在 DSH 短窗口或终端分屏内打开长下拉、菜单和筛选，滚至末项 | 浮层受可用高度约束，搜索框固定，仅列表收缩并可滚动，末项可操作。 | 实测 |
| AC-UX-33 系统偏好 | FR-UX-18、FR-UX-01、FR-UX-02 | 分别启用减少动态效果、减少透明度和强制颜色，再定位、回顶与回到最新 | 减少动态效果时直接定位。减少透明度或强制颜色下关键浮层和表头保持可读，强制颜色下使用系统滚动条。 | 实测 |

## 业务范围与约束

### 一、已确认设计决策总览（`/grill-me` 决策收敛）

| 决策维度 | 最终选定方案 | 影响范围 |
| --- | --- | --- |
| **Q1 交付边界** | 输出可落地的逐页优化规划文档并给出逐页总览，暂不直接修改 `ui/` 源码 | 本次仅交付规划规格文档 |
| **Q2 滚动条视觉与稳态** | 统一细条毛玻璃质感滚动条（默认低对比半透明细条、悬停/拖动加深）；内嵌独立纵滚容器启用 `scrollbar-gutter: stable`（纯横向表格区按需省略垂直留白）；高对比/强制颜色模式回退系统原生 | `tokens.css`、`main.css` 及各视图滚动容器 |
| **Q3 滚动交互与提醒** | **三层统一提醒**：① 横/纵可滚容器用边缘渐隐阴影提示可滚动方向；② 流式对话/日志上滚冻结时提供「新消息/日志计数 + 回到最新」浮标按钮（对齐 `MessageScrollerButton`）；③ 长页/长文档滚离首屏后右下角按需显示轻量「回到顶部」按钮 | `table-scroll`、横向 Tabs/轨道、流式对话/日志、长阅读页 |
| **Q4 下拉查询与检索** | **渐进增强**：① 统一细滚动条 + 上下可滚渐隐 + 打开自动把当前选中项 `scrollIntoView`（修复 `SelectContent` 与 `SelectViewport` 双重滚动）；② 选项 `>= 8` 项时自动出现内嵌关键词搜索框及「共 N 项 / 已选 M 项」提示；③ `FilterPopover` 支持「已选优先展示 / 一键跳至已选」 | `SingleSelect`、`FilterPopover`、`DropdownMenuContent` |
| **Q5 列表/表格架构** | 保留「9 个常规页整页滚动 + Wiki/Bot 双三栏 `100dvh` 独立滚动」；增强 `.table-scroll` 边缘渐隐与首列粘滞；保持 `Specs` 锚点与 `JobList` 滚动恢复；保持显式「加载更多 / 翻页」+ 余量状态条 | 全站表格页与分页/追加列表 |
| **Q6 长表格粘滞与 DSH 适配** | **双模式适配**：长表格（`Specs`、`MergeRequests`、`Issues`、`Jobs`）采用有界高度滚动区（`max-height: min(72dvh, 720px)`）+ 内部 `thead` 与首列双粘滞（实色底）+ 边缘阴影，避免 `overflow: auto` 导致 window 级 `sticky` 失效；小屏/DSH 侧栏自动收窄或折叠筛选区 | `WorkItemRows`、`MergeRequestTable`、`IssueTable`、`JobList` |
| **Q7 原生下拉收口** | 全部收口到升级后的 `SingleSelect`（同步迁移 `DeliveryDraftForm`、`DeliveryPanel`、`DeliveryAutonomyPanel`、`LifecycleIssue`、`WikiGraph` 合计 15 处原生 `<select>` 及 `HomeWiki` 裸 `<Select>`），实现全站 100% 统一下拉样式、细滚动条与检索能力 | `Bots`、`SpecDetail`、`HomeWiki` |

### 六、分阶段实施路径与验证建议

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
