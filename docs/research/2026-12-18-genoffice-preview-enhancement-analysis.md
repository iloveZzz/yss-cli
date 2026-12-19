# 借力 `genspark-ai/genoffice` 优化与增强 YSS 工作台多文档预览能力：深度分析与落地建议

2026 年 12 月 18 日 · 源码级深度调研与架构建议 · 承接首轮 `genoffice` 集成可行性事实调研

- **核查版本基线**：
  - **YSS 工作台（`yss-cli`）**：`main` 分支 [`832d4916`](../../Cargo.toml)（tag `v4.4.0`，Node `24.14.1`，Electron `44.12.1`，Vue `3.5.40`，Rust Edition `2024`）。
  - **GenOffice（`genspark-ai/genoffice`）**：`main` 快照 [`38b276e6`](https://github.com/genspark-ai/genoffice/commit/38b276e6e3c382d5edb445e49c11b267372e647f)（2026-12-18，最新发行版 `v0.14.1121`，Apache-2.0，共 8,533 文件）。
- **文档用途**：在首轮「能否直接引入 GenOffice」可行性结论之上，进一步下钻至双方源码与工程边界，围绕**「按价值与可借鉴能力优化、增强 YSS 工作台多文档预览体系」**给出分级借鉴清单、目标架构蓝图、合规与包体治理策略及分阶段落地路径。本文严格区分**已核实事实**、**推断与建议**与**未知及待验证项**；本文为调研与建议产物，不构成最终架构拍板或实现授权。

---

## 核心结论与战略判断

**核心判断：YSS 不应引入 GenOffice 的任何 GUI 应用层（React 19 + Electron 43），但应系统吸收其「底层无界面引擎」与「面向大文档与 AI 协作的预览工程模式」，将 YSS 工作台的预览体系从“仅支持 Markdown 与静态原型的零散阅读器”升级为“多格式、全端一致、可与 Bot 双向联动的文档验收工作台”。**

本次源码级深挖除印证首轮结论外，形成 **4 项改变技术路线判断的关键新发现与纠偏**：

1. **对 Univer Core 的关键纠偏（已核实）**：首轮结论曾假设 Univer Open Source Core 可无负担直接挂入 Vue 3；本次核查 GenOffice `package-lock.json` 证实，`@univerjs/preset-sheets-core@0.25.1` 与 `@univerjs/ui@0.25.1` 的 `peerDependencies` **显式声明依赖 `react`、`react-dom` 与 `rxjs`**。因此首期表格只读预览**不宜**在 Vue 3 主工程直接引入 Univer UI，更优解是「后端分窗结构化数据 + 前端零 React 的 Vue 3 虚拟表格」，仅在二期确需重度在线编辑时再以异步独立分包或隔离预览源接入 Univer。
2. **`@genoffice/pptx-render` 的架构反转机会（已核实）**：实查源码证实 `pptx-render`（21 文件 / 18,742 LOC / 744 KB）**零 `node:`、零 React、零 WASM**，输出纯数据 `RenderTree`（含 EMU→px 坐标、渐变与图案填充、预设几何、2D/3D 图表、OMML 公式、`opentype.js` 折行与 `durableId` 锚点）；`pptx-engine` 仅 4 处使用 `node:crypto`/`node:zlib`。若将两包部署在 `workbench-node`（Node 24）后端算 `RenderTree`、前端 Vue 3 仅写薄 Canvas/SVG 绘制层，既可**避免前端包体膨胀**，又能调用本机与内置度量字体，还能同步解锁 **Bot 幻灯片排版溢出/重叠自动审查（`auditDeck`）**。
3. **Rust Edition 2024 工具链天然同构（已核实）**：[`yss-cli/Cargo.toml`](../../Cargo.toml) 与 GenOffice 的 `apps/sheets/native/xlsx-engine/Cargo.toml` 同为 **Rust Edition 2024**，共用 `zip = "9"`、`serde`、`serde_json`。`xlsx-sidecar` 仅依赖 11 个宽松许可 crate（`calamine` MIT、`ironcalc` MIT/Apache-2.0 等），其 `progressive` 打开、`ReadRange` 视口分窗、Rust 侧 `FindCells`/`FilterRows`、`Cancel` 优先插队与独立 `RecalcWorker` 架构，为 YSS 后续攻克大 Excel、`.xls`/`.ods` 及公式重算提供了零异构工具链的现成范本。
4. **合规雷点可 2 行代码彻底清零（已核实）**：首轮发现的弱传染许可目录 `packages/pptx-engine/src/vendor/mtx/`（MPL-2.0 + Monotype MTX 声明）在全仓**仅有一处调用点**（`packages/pptx-engine/src/embedded-fonts.ts:9,43`，仅用于解压罕见的 MicroType Express 压缩 EOT 嵌入字体）。抽取时删除该目录并将该分支返回 `null` 回退至系统/度量替换字体，即可使抽取的引擎代码 **100% 保持纯 Apache-2.0 许可**。

| 演进维度 | 当前 YSS 现状 | 借力 GenOffice 后的增强目标 | 首选实现策略 |
| :--- | :--- | :--- | :--- |
| **预览入口一致性** | Wiki / Spec 资源 / Bot 附件三处割裂，非 Markdown 强制下载或报错，DSH 连下载也拦截 | 全工作台统一预览壳（桌面 / 浏览器 / DSH / 移动端行为一致） | 自建统一 Vue `DocumentViewer` 注册表，复用已有安全校验与 `ReaderFind` |
| **大文件传输与安全** | `wiki.original()` 整读限 16 MiB；`ooxml-zip.ts` 全量解压入内存，限 512 条目且无伪造头部检测 | 支持 HTTP `Range` 206 分片读取 + `mtimeMs` 变更检测 + 计量防炸弹 ZIP 门禁 + 媒体惰性直出 | 借鉴 `open-document.ts`、`zip-gate`（371 LOC）与 `lazy-media.ts`（99 LOC） |
| **多格式渲染保真** | 仅 Markdown / 代码 / Diff / 图片 / 静态 HTML 原型；PDF / DOCX / XLSX / PPTX / VSDX 均缺失 | P0 补齐 PDF；P1 补齐 PPTX / XLSX / CSV / DOCX；P2 扩展 VSDX 与旧版格式归一化 | 原生 Vue + `pdfjs-dist`（P0）；后端 `pptx-render` / 分窗表格 / `docx-engine`（P1）；`vsdx-reader` 与转换器（P2） |
| **AI 协作与验收价值** | 仅 Bot 画布支持 `yssCanvas.discuss` 回填草稿；Spec 仅支持 Markdown 条款高亮 | **框选区域/划词直连 Bot 草稿**、多格式锚点跳转、**预览内文档健康体检角标**、跨版本差异对比 | 借鉴 `AiRegionLayer`、`AiAskPopover`、`heading-outline`、`docs/xlsx/slides` 体检与 `compare` 引擎 |

---

## 一、YSS 现有预览体系深度诊断：强底座与四大短板

在评估外部可借鉴能力前，必须先厘清 YSS 工作台自身已有的高价值资产与真实瓶颈，避免重复造轮子或破坏既有安全护栏。

### 1.1 YSS 已具备的 6 项可复用预览底座（已核实）

| 现有底座 | 源码定位 | 已验证能力 | 对多文档预览增强的直接复用价值 |
| :--- | :--- | :--- | :--- |
| **隔离回环预览服务** | [`prototype-preview.ts`](../../workbench-node/src/transport/http/prototype-preview.ts#L9-L100) + [`auth-gate.ts`](../../workbench-node/src/transport/http/auth-gate.ts#L8-L13) | 独立 `127.0.0.1:0/__open/<token>` 源、`HttpOnly; SameSite=Strict` Cookie、`frame-ancestors` 限制、32 会话 LRU 淘汰；主 CSP 已放行 `frame-src 'self' http://127.0.0.1:*` 与 `worker-src 'self' blob:` | **无需放宽主站 `script-src 'self'`**，即可泛化为 `DocumentPreviewHost`，安全托管需要 `'wasm-unsafe-eval'` 的渲染器（如 `pdfjs-dist@6` WASM 解码器、远期 PDFium 或隔离版 Univer） |
| **文档阅读器与条款定位** | [`SourcePreview.vue`](../../ui/src/features/document-viewer/ui/SourcePreview.vue#L112-L440) + [`PageOutline.vue`](../../ui/src/features/document-viewer/ui/PageOutline.vue) | 平滑标题跳转、阅读位置回传、非纯色轮廓条款高亮（`jumpToClause`）、条款失配优雅回退横幅、Preview/Source 切换 | 作为统一预览器的「大纲栏 + 锚点高亮 + 降级提示」交互标准，直接承接 PDF 自动大纲、DOCX 标题/批注、PPTX 幻灯片目录 |
| **全局阅读器查找框架** | [`ReaderFind.vue`](../../ui/src/components/ReaderFind.vue) + [`reader-find.ts`](../../ui/src/lib/reader-find.ts#L1-L160) | 通过 `[data-reader-find]` / `[data-reader-find-content]` 统一拦截 `Ctrl+F / ⌘F`，支持表格粘性表头裁切与跨节点 Range 高亮 | 所有 DOM/文本层型预览器（Markdown、DOCX 语义视图、CSV/XLSX 视图、PDF 文本层）可直接挂接统一查找体验 |
| **Bot 侧栏检视与草稿回填桥** | [`BotCanvasPane.vue`](../../ui/src/features/assistant-conversation/ui/BotCanvasPane.vue#L198-L298)、[`canvas-sandbox.ts`](../../ui/src/features/assistant-conversation/model/canvas-sandbox.ts#L163-L250)、[`BotDiagramViewerPane.vue`](../../ui/src/features/assistant-conversation/ui/BotDiagramViewerPane.vue#L57-L160) | 侧栏停靠/全屏切换、版本对比（Preview/Source/Diff）、缩放工具栏（50%–250%）、带用户手势校验与频控（500ms 间隔 / 10s 5 次）的 `yssCanvas.discuss` 回填 Bot 草稿机制 | 可直接推广为所有文档预览器的「划词/框选 → 回填 Bot 草稿」安全协议，天然继承只读/归档/DSH 门禁 |
| **工作区路径安全守卫** | [`bot-media.ts`](../../workbench-node/src/transport/http/routes/bot-media.ts#L65-L145) | 单次 URL 解码、拦截二次编码穿越（`%2e`/`%2f`）、逐段 `lstatSync` 拒绝符号链接、禁止读取工作台数据目录与 `.env`/`.git`/`.pem`/`.key` 凭据黑名单 | 统一抽为工作区只读文件预览守卫，同时消除 Markdown 无法加载本地受控图片的断层 |
| **多主题与原件保真规范** | [`2026-12-16-workbench-appearance-research.md`](2026-12-16-workbench-appearance-research.md#L38)（Q13） | 明确约定「YSS 自绘内容换肤，原件保真；深色外框中的浅色文稿加边界，不向不受控内容强行注入反色样式」 | 为 PDF / DOCX / PPTX 页面呈现定下清晰视觉契约，避免盲目整页反色破坏医疗影像、印章与品牌图表 |

### 1.2 现有预览体系的 4 项结构性短板（已核实）

1. **预览入口高度碎片化，非 Markdown 资料体验断层**：
   - **HomeWiki**：[`HomeWiki/index.vue`](../../ui/src/views/HomeWiki/index.vue#L460-L464) 对所有非 Markdown、非静态原型文件统一渲染空状态卡片（`文件类型 PDF。打开原件可保存到本机。`）；在 DSH 面板中点击「打开原件」更直接报错拦截（[`HomeWiki/index.vue`](../../ui/src/views/HomeWiki/index.vue#L220-L222)）。
   - **Spec 关联资源**：[`ResourceList.vue`](../../ui/src/views/SpecDetail/components/ResourceList.vue#L71-L78) 点击「查看内容」后进入 [`ResourceViewer.vue`](../../ui/src/features/document-viewer/ui/ResourceViewer.vue#L27-L68)，后者仅判断 `/\.(md|markdown)$/i`，其余所有后缀均发往 `/api/specs/:id/preview`（只接受静态 HTML 原型产物），导致关联的 PDF 规范、Word 模板、Excel 字段表、PPT 汇报稿均无法在线预览。
   - **Bot 对话与交付**：[`Bots/index.vue`](../../ui/src/views/Bots/index.vue#L1212-L1221) 拖入附件仅放行 PNG/JPEG/WebP/GIF 四种位图，直接拒收 PDF/Office 文件；Bot 通过 `word-document.ts` / `spreadsheet-fixture.ts` 生成的 `.docx`/`.xlsx` 交付物缺乏对话内/侧栏直接预览。
2. **文件读取缺 `Range` 分片与变更检测，大文档受 16 MiB 硬上限卡死**：
   - [`wiki.ts`](../../workbench-node/src/contexts/spec-governance/application/wiki.ts#L356-L373) 的 `original()` 将整个文件一次读入 `Buffer` 并设置 16 MiB 上限；[`projects-specs.ts`](../../workbench-node/src/transport/http/routes/projects-specs.ts#L56-L58) 的 `sendArtifact()` 强设 `Content-Disposition: attachment`。这种模式既无法支撑 30–100 MB 的设计稿/规范 PDF 按页加载，也无法在 Bot 更新文件后通知前端刷新分片缓存。
3. **现有 OOXML 解析器存在内存、条目数与安全边界缺口**：
   - [`ooxml-zip.ts`](../../workbench-node/src/contexts/capability-tools/infrastructure/ooxml-zip.ts#L3-L105) 虽已为 `inflateRawSync` 传入 `maxOutputLength: 24 MiB`，但存在三处短板：① `readZipEntries()` **一次性将 ZIP 内所有条目（含全部大图）解压到内存**；② `MAX_ZIP_ENTRIES = 512` 偏低，会误拒正常的企业级 PPTX 或多图表 DOCX；③ 仅校验 Central Directory 声明大小，**未校对实际解压字节是否超过声明值（伪造头部炸弹）**，也未显式拦截加密标志（`flag & 0x1`）、ZIP64 或条目路径 `..` 穿越。
   - [`word-document.ts`](../../workbench-node/src/contexts/capability-tools/infrastructure/word-document.ts#L32-L227) 与 [`spreadsheet-fixture.ts`](../../workbench-node/src/contexts/capability-tools/infrastructure/spreadsheet-fixture.ts#L35-L163) 基于正则提取 XML，缺失样式继承、合并单元格、公式求值、日期/数字格式码（`numFmt`）、文本框、批注定位与修订渲染。
4. **Markdown 本地相对图片仍处于禁用状态**：
   - [`SourcePreview.vue`](../../ui/src/features/document-viewer/ui/SourcePreview.vue#L540-L556) 目前明确禁用图片自动加载，而 `bot-media.ts` 已经实现严格的工作区相对图片安全通道。对于含大量架构图、界面截图的 Spec 与 Wiki 文档，打通受控本地图片是投入极小、收益立竿见影的预览补强。

### 1.3 YSS 工程与合规硬约束（决定架构选型边界）

- **前端基线与包体**：`ui` 为纯 Vue 3.5 + Vite 8 + Tailwind v4 + `reka-ui`，当前构建产物 `ui/dist` 总计 **16 MB**（实测），[`ui/vite.config.ts`](../../ui/vite.config.ts#L83) 明确禁止内联 `.woff2`/`.ttf` 字体以配合同源 CSP。
- **后端依赖克制与 DDD 门禁**：[`workbench-node/package.json`](../../workbench-node/package.json) 仅有 **7 个运行时依赖**；源码受 [`check-arch.mjs`](../../workbench-node/scripts/check-arch.mjs#L1-L46) 的 **R1–R15 静态 AST 门禁**强制约束——文档解析与预览转换须归属 `contexts/capability-tools`（零 SQLite 主权，R7/R12），经 `index.ts` 公开门面暴露（R4/R13），新增单文件严格 **≤ 800 LOC**（R14）。
- **多端与权限一致性**：任何新增只读预览路由都必须同步审视 [`auth-gate.ts`](../../workbench-node/src/transport/http/auth-gate.ts#L65-L93) 的 `DSH_READONLY_PATTERNS` 与 `mobile-auth-policy.ts`，确保桌面端、本地浏览器、DSH 只读面板和移动端安全策略一致且不越权泄露。

---

## 二、GenOffice 预览与底层引擎源码级深度拆解

本次将 GenOffice `38b276e6` 完整源码按「GUI 应用层 (`apps/*`)」与「无界面引擎层 (`packages/*` + Rust Sidecar)」分别计量与核验，精准锁定**哪里重、哪里轻、哪里可安全复刻或抽取**。

### 2.1 代码规模与抽取可行性量化总览（已核实）

| 层次 / 模块 | 文件数 | 源码行数 (LOC) | 源码体积 | 框架/运行时耦合 | 许可证核查 | 对 YSS 预览的定位 |
| :--- | ---: | ---: | ---: | :--- | :--- | :--- |
| `apps/docs` | 754 | 322,907 | — | React 19 + Tiptap + Electron IPC | Apache-2.0 + OFL/Apache 字体 | **不抽取代码**；仅借鉴其离线度量字体策略 |
| `apps/slides` | 461 | 198,231 | — | React 19 + `react-konva` + Electron IPC | Apache-2.0 | **不抽取壳**；参考 `SlideThumb.tsx`（72 行）写 Vue 薄绘层 |
| `apps/sheets` | 441 | 188,120 | — | React 19 + Univer 0.25 + Electron IPC | Apache-2.0 | **不抽取壳**；借鉴其与 Rust sidecar 的渐进分窗协议 |
| `apps/pdf` | 154 | 78,623 | — | React 19 + `pdfjs-dist` + PDFium IPC | Apache-2.0 | **不抽取壳**；直接复刻 5 个独立小模块的预览算法 |
| `apps/shell` / `html` / `markdown` / `whiteboard` | 931 | 151,221 | — | React 19 + Electron 43 | Apache-2.0 | **不引入**（与 YSS 现有能力重叠） |
| **`packages/zip-gate`** | **2** | **371** | **20 KB** | **零 Node、零框架（纯 Web Streams）** | **Apache-2.0** | **强烈推荐直接借鉴/移植**（加固 `ooxml-zip.ts`） |
| **`packages/font-metrics`** | **8** | **1,701** | **76 KB** | Node 系统字体探测 + SFNT/WOFF2 解析 | **Apache-2.0** | **推荐按需抽取**（支撑后端精确文本度量） |
| **`packages/file-parse`** | **11** | **1,890** | **92 KB** | Node（整合 PDF/Office 文本提取） | **Apache-2.0** | **推荐借鉴**（统一 Bot 多格式附件解析） |
| **`packages/vsdx-reader`** | **12** | **3,277** | **136 KB** | 纯 TS（`jszip` + `fast-xml-parser`） | **Apache-2.0** | **高性价比惊喜资产**（Visio 流程图矢量预览） |
| **`packages/pptx-render`** | **21** | **18,742** | **744 KB** | **零 `node:`、零 React、零 WASM** | **Apache-2.0** | **最高价值核心复用包**（后端产出 `RenderTree`） |
| **`packages/pptx-engine`** | **108** | **52,299** | **2.3 MB** | 仅 4 处 `node:crypto`/`node:zlib` + 1 处常量 | **Apache-2.0**（剔除 `vendor/mtx` 后） | **与 `pptx-render` 成对抽取至后端** |
| **`packages/docx-engine`** | **96** | **64,157** | **3.3 MB** | 仅 `./zip-splice` 用 Node；主入口跨端 | **Apache-2.0** | **按需抽取**（语义解析/批注/红线对比/惰性媒体） |
| **`packages/xlsx-gateway`** | **67** | **31,564** | **1.4 MB** | Node（`jszip` + `numfmt` + `zod`） | **Apache-2.0** | **参考/抽取**（OOXML 表格写回、样式与 `xlsx-check`） |
| **`apps/sheets/native/xlsx-engine` (Rust)** | ~36 | — | 2.7 MB | **Rust Edition 2024**，11 个 crate | **Apache-2.0**（crate 全 MIT/Apache-2.0） | **中长期大表格与公式求值终极底座** |
| `doc2docx` / `ppt2pptx` / `odf2ooxml` | 44 | 18,345 | — | 纯 Node TS（`cfb` + `jszip`） | **Apache-2.0** | **P2 格式归一化转换器**（`.doc`/`.ppt`/`.odf` → OOXML） |

### 2.2 四大核心文档格式引擎深度剖析

#### 1. PDF 预览：不搬 React 壳，直接吸收 6 项高密度工程算法

核查 GenOffice `apps/pdf/src/renderer/` 后发现，其真正决定 PDF 阅读质感、大文件稳定性与 AI 联动体验的并非 538 KB 的 `App.tsx`，而是 **6 个高度解耦、代码极其精炼的独立模块**：

- **① 字节分片按需读取与文件过期感知（`open-document.ts`，115 LOC）**：
  - 继承 `pdfjs-dist` 的 `PDFDataRangeTransport`，配合 `rangeChunkSize: 64 * 1024`、`disableAutoFetch: true`、`disableStream: true`，只读取当前可视页与交叉引用表所需的字节范围。
  - 每次读取均校验 `fileSize` 与 `mtimeMs`，一旦磁盘文件被外部或 Bot 覆盖修改，立即触发 `onStale()` 中止旧文档读取，杜绝跨版本字节错位损坏。
- **② 无书签 PDF 自动大纲生成（`heading-outline.ts`，258 LOC）**：
  - 许多企业规范、医疗临床指南、招标文件与 Confluence 导出的 PDF **不含 `/Outlines` 书签**。该模块基于 `pdfjs-dist` 文本项提取基线行与主导字号，以总字数权重确定正文字号 `body`，将满足 `size >= body + 1 && size >= body * 1.12` 且符合标题形态（排除句号结尾、纯数字统计、旋转装饰字）的文本合并为标题，**自动过滤在 ≥3 页重复出现的页眉页脚**，再按字号分档映射为最多 4 级嵌套目录。
  - 这 258 行纯 TS 可直接接入 YSS 现有的 [`PageOutline.vue`](../../ui/src/features/document-viewer/ui/PageOutline.vue)，让没有书签的 PDF 也具备与 Markdown Spec 一致的目录导航体验。
- **③ 视口渲染稳定性与防 OOM 机制（`PdfPage.tsx` 471 LOC + `render-turns.ts` 129 LOC + `view-config.ts` 71 LOC）**：
  - **双缓冲无白闪重绘**：缩放、旋转或重载时保留旧 `<canvas>` 可见直至新页面绘制完毕再替换，消除缩放闪烁。
  - **离屏主动回收显存**：通过 `IntersectionObserver` 跟踪可视集合，离屏后立即置零 `canvas.width = canvas.height = 0` 并调用 `page.cleanup()` 释放 `pdfjs-dist` 内部操作符列表与位图缓存。
  - **优先级串行渲染队列（`renderTurn`）**：单页绘制强制串行，避免快速滚动并发创建数十个矢量画布撑爆内存；可视正文页优先级（`PAGE_TURN = 0`）高于缩略图（`BACKGROUND_TURN = 1`）；设置单页像素预算 `MAX_PAGE_RENDER_PIXELS = 48_000_000` 与重型矢量页阈值 `HEAVY_PAGE_OPERATORS = 200_000`。
  - **扫描件高清平滑放大（`smoothPageImageUpscaling`）**：修补 `pdfjs-dist` 在高倍缩放未标 `/Interpolate` 扫描图时关闭双线性插值导致的锯齿问题。
- **④ 深色模式「原图不反色」双画布叠层（`night-image-overlay.ts`，335 LOC）**：
  - 通过分析 `RenderTask` 的 `operatorList`，构造仅保留光栅图操作（`paintImageXObject` 等）同时维持裁剪路径与透明度组的过滤掩码，在护眼暗色阅读模式下保持嵌入式照片、医疗影像和彩色图表不被反色破坏。
  - 对 YSS 的启示：默认严格遵循 [Q13](2026-12-16-workbench-appearance-research.md#L38)「外框随主题、文档原件保真」；若后续为用户提供可选的「PDF 夜间护眼阅读开关」，该方案可避免医疗/设计插图失真。
- **⑤ 框选区域与划词直连 AI（`AiRegionLayer.tsx` 94 LOC + `AiAskPopover.tsx` 168 LOC）**：
  - `AiRegionLayer` 支持用户在 PDF 页面直接拖拽框选图表/扫描表格/印章区（精确转换为 PDF 用户坐标，最小阈值 6 pt 防误点），将选区截图与页码坐标交由 AI 分析；`AiAskPopover` 在划选文字后弹出锚定浮层并带 **CJK 输入法 IME Enter 防误触**与快捷提示芯片（解释 / 翻译 / 摘要）。
- **⑥ 轻量逐页文本对比（`compare-text.ts` 159 LOC + `ComparePanel.tsx` 84 LOC）**：
  - 按页号对齐提取标准化文本行做 LCS 差异统计，内置单页 `MAX_DIFF_LINES = 4000` 熔断防 O(n²) 卡死，在只读侧栏列出变更页及增删行数并一键跳转。

> **离线资产与 CSP 核实**：查 `apps/pdf/vite.renderer.config.ts` 证实，离线运行 `pdfjs-dist@6.2.108` 须随包拷贝 `cmaps/`（中文编码必备）、`standard_fonts/` 与 `wasm/`（OpenJPEG/JBIG2/QCMS 解码器）。由于 YSS 主工作台 CSP 锁定 `script-src 'self'` 未开放 `'wasm-unsafe-eval'`，建议通过 YSS 既有的 `127.0.0.1:0` 隔离回环预览源承载 PDF 预览帧（仅对该隔离源精准开放 `'wasm-unsafe-eval'`），或在主站验证关闭 WASM 解码器后的扫描 PDF 兼容性再决定托管位置。

#### 2. PPTX 预览：最具杠杆效应的「后端算 RenderTree + 前端 Vue 薄绘」方案

社区纯前端 PPTX 预览库普遍在母版继承、表格单元格边框、预设几何（Preset Geometry）、图表、渐变与中文折行上保真度极低。GenOffice 在 PPTX 上做了极干净的**数据驱动分层**：

- **纯数据渲染树（`@genoffice/pptx-render`，21 文件 / 18,742 LOC）**：
  - 将解析后的幻灯片转换为像素坐标系下的纯 JSON 节点树 `RenderTree`（支持 `shape`、`picture`、`text`、`group`、`table`、`chart`、`placeholder-chip` 七类节点）。
  - 覆盖范围极深：`build-chart.ts`（252 KB）覆盖 2D/3D 图表，`text-layout.ts`（94 KB）基于 `opentype.js` + `bidi-js` 实现精确折行、字号自适应（autofit）、竖排与上下标，`scene3d.ts`（87 KB）与 `preset-geometry.ts`（57 KB）处理 OOXML 预设路径与 3D 变换，`equation.ts`（40 KB）处理 OMML 公式。
  - 每个渲染节点保留 `sourceId` 与稳定跨重排标识 **`durableId`**（源自 `a16:creationId` / `cNvPr`），支持精确元素定位与批注/诊断高亮。
- **架构反转：不要把 `pptx-engine` + `pptx-render` 塞进前端浏览器**！
  - 源码核查证实：`pptx-engine` 仅 4 处使用 `node:crypto`/`node:zlib`（`zip.ts`、`sections.ts`、`chart-workbook-read.ts`、`media-insert.ts`），1 处引用 `@genoffice/agent-core/redact-range` 的 3 个 XML 常量，以及 1 处引用 MPL-2.0 的 `vendor/mtx`（`embedded-fonts.ts:9,43`，移除后优雅回退）。
  - 若放在 **`workbench-node`（Node 24）后端**运行 `openPptx` + `buildRenderSlide`（配合 `packages/font-metrics` 读取本机与精选替换字体），并经惰性媒体接口分发图片：
    1. **前端增量极小**：Vue 3 只需实现一个只读 Canvas/SVG 绘制器（参考 `apps/slides/src/renderer/SlideThumb.tsx` 72 行与 `NodeBody.tsx` 只读子集，不引入 React/Konva/opentype.js，即可渲染 95% 以上常规商务/技术汇报元素，首期可把冷门 3D 透视投影作为二期渐进增强）；
    2. **多端一致且零 CSP 变更**：桌面、浏览器、DSH、iOS 共享同一 `RenderTree` JSON；
    3. **一鱼三吃解锁 Bot 排版体检**：直接复用 `packages/pipelines/src/slides/audit-deck.ts`（69 LOC）的 `auditDeck()`，在预览侧栏直接标注**文本溢出（`overflowPx`）、元素越界、内容重叠与图片拉伸畸变（`distortion_pct`）**，点击即高亮对应 `durableId` 元素。

#### 3. XLSX / CSV / ODS 预览：纠偏 Univer 依赖，借鉴 Rust `xlsx-sidecar` 分窗协议

- **重要纠偏（实查 `package-lock.json`）**：
  - `@univerjs/core@0.25.1` 仅 peer 依赖 `rxjs`；
  - 但真正提供表格画布与交互界面的 **`@univerjs/preset-sheets-core@0.25.1` 与 `@univerjs/ui@0.25.1` 均将 `react`、`react-dom` 与 `rxjs` 列为 `peerDependencies`**。
  - 这意味着在 Vue 3 主应用中直接引入 Univer UI 并非“零框架侵入”，还会引入一整套与工作台风格异构的 React 工具栏组件与较大的前端 bundle 增量。
- **真正值得深度借鉴的架构：`apps/sheets/native/xlsx-engine`（Rust `xlsx-sidecar`）协议设计**：
  - 核查 `protocol.rs` 与 `main.rs` 发现，GenOffice 解决大 Excel 预览卡顿的核心不是前端黑魔法，而是后端的**有状态渐进分窗服务**：
    - `Open { progressive: true }`：先秒级返回工作簿元数据、Sheet 列表、冻结行列与首屏视口，后台增量建索引；
    - `ReadRange { sessionId, sheetId, range, mode }`：前端虚拟滚动时按视口窗口按需拉取单元格（含展示文本、原始公式、数字格式、合并区间、填充/字体样式）；
    - `FindCells` / `FilterRows`：查找与筛选下沉至 Rust 引擎执行，避免把 10 万行传到浏览器内存；
    - `Cancel { targetRequestId }`：通过独立 `xlsx-reader` 线程让取消指令**插队**并设置 `InFlightRequest` 原子取消标志，快速翻页/切换 Sheet 时不排队卡死；
    - `RecalcWorker`：独立后台重算线程，注释明确指出 *“cold IronCalc import of a formula-heavy workbook takes minutes, and running it inline starved every interactive read_range”*——这是极有价值的踩坑经验；
    - `ConvertWorkbook`：通过 `calamine` + `cfb` + `odf.rs` 离线读取旧版 `.xls`/`.xlsb`/`.ods`。
- **对 YSS 预览的两阶段务实落地**：
  - **P1（快速高质只读预览）**：后端 `capability-tools` 提供统一的「分窗表格预览协议」（与 `xlsx-sidecar` 概念同构，首期可先由 Node 基于 `jszip`/`numfmt` 解析常规 `.xlsx`/`.csv`/`.tsv` 的多 Sheet、合并单元格、数字/日期格式、公式原文、单元格样式与列宽，同步接入 `packages/cli/src/formats/xlsx-check.ts` 的 8 项表格体检）；前端采用 **纯 Vue 3 零 React 虚拟表格组件**（复用现有 Tailwind/shadcn-vue 主题），支持多 Sheet 切换、冻结表头、公式栏只读查看、选区引用复制/直发 Bot（`Sheet1!B2:D15`）与 `ReaderFind` 查找。
  - **P2（大工作簿 + 旧格式 + 公式重算）**：利用 `yss-cli` 本身就是 **Rust Edition 2024** 工程的天然优势，在需要处理十万行大表、`.xls`/`.ods` 或无缓存 `<v>` 的动态公式重算时，引入 `calamine` + `ironcalc` 能力（作为独立子命令或 sidecar），前端虚拟表格协议保持完全不变。

#### 4. DOCX 预览：为何绕开 322k LOC `apps/docs`，转向双层务实方案

- **事实边界**：GenOffice 的 `@genoffice/docx-engine`（96 文件 / 64,157 LOC）负责把 `.docx` 解析为带 `docxIndex` 锚点的结构化块树、样式/编号/表宽继承解析、批注、修订（`w:ins`/`w:del`/`w:moveFrom`）、OMML 数学公式（`math.ts`）、EMF/WMF 图元转换（`metafile.ts`）、惰性媒体（`lazy-media.ts`）以及语义红线对比（`compare.ts` 82 KB）；但**精确分页排版全部位于 `apps/docs`（754 文件 / 322,907 LOC）且与 React/Tiptap/Electron 深度耦合**。
- **面向 YSS 预览的两条务实路线对比**：

| 维度 | 方案 A：抽取 `docx-engine`（后端）+ Vue 3 语义流式预览器（推荐主线） | 方案 B：前端引入社区 `docx-preview`（如 `docx-preview@0.3.x`） |
| :--- | :--- | :--- |
| **版式还原度** | 中～高（准确还原标题层级、样式继承、合并单元格表格、列表编号、图片、页眉页脚摘要、OMML 公式；流式阅读不强行模拟精确 Word 分页符） | 较高（模拟纸张页边距与基础分节；但对复杂浮动文本框、中文字体度量、修订批注和嵌套样式仍有偏差） |
| **AI 验收与 YSS 深度联动** | **极强**：天然拥有 `docxIndex` 稳定块锚点（对齐 `SourcePreview` 的 `jumpToClause`）、**红线修订显示/隐藏切换**、**右侧批注边栏**、**`docx-check` 10 项体检**（未替换 `{{占位符}}`、断链图片、目录过期、未解决批注/修订）以及 **`compare.ts` 双版本红线 Diff** | **弱**：输出黑盒 HTML DOM，缺少稳定块索引、修订语义开关、批注结构化提取和双版本红线对比 |
| **安全与大文件性能** | 后端经 `zip-gate` + `lazy-media` 惰性出图，DOM 严格由 Vue 模板安全渲染（零不受控 `v-html`），大文档可按块虚拟化 | 整个 `.docx` 须完整传输到前端内存解析并注入 DOM/CSS，大文档易卡顿且需额外沙箱隔离防样式污染 |
| **与后续 Bot 改稿的衔接** | 同一 `docx-engine` 直接升级替换 YSS 现有简陋的正则 `word-document.ts`，实现读/预览/验收/字节级改稿一套模型 | 预览与后端解析完全两套实现，无法赋能 Bot 工具 |

> **推断与建议**：对 YSS 而言，Spec 配套材料、项目方案、招投标模板和 Bot 产出的 Word 文档，用户最核心的诉求是**「清晰可读 + 快速核对表格/条款/批注/修订 + 发现占位符遗漏 + 划词问 Bot」**，而非 100% 像素级模拟印刷分页。因此推荐以 **方案 A（`docx-engine` 语义块树 + Vue 3 高保真流式预览 + 精选度量替换字体）为主线**；对少数要求印刷级分页核对的正式定稿，则提供「一键调用系统默认应用 / 本机 GenOffice 打开」逃生舱。

### 2.3 五项高性价比“小而美”独立资产（极易忽略，价值极高）

1. **`packages/zip-gate`（2 文件 / 371 LOC / 20 KB，纯 Web Streams）**：通过边解压边计量、在 `declared + 1` 字节处立即取消流，彻底堵死伪造 Central Directory 的 ZIP 炸弹（GenOffice `#759` 曾实测亚 MB 恶意包撑出 3.12 GB RSS）；另有 `inflateRawWithinCap()` 供单文件惰性读取使用。可直接移植强化 YSS 的 [`ooxml-zip.ts`](../../workbench-node/src/contexts/capability-tools/infrastructure/ooxml-zip.ts)。
2. **`packages/vsdx-reader`（12 文件 / 3,277 LOC / 136 KB，零 React/Electron）**：将 Visio `.vsdx` 解析为包含页面、母版继承、形状、路径、连线路由与文本样式的中性 CSS px 图表模型。企业级项目与医疗系统架构中大量流程图以 `.vsdx` 沉淀，仅需极薄的 Vue SVG 渲染层即可补齐高价值盲区（配合已有 [`BotDiagramViewerPane.vue`](../../ui/src/features/assistant-conversation/ui/BotDiagramViewerPane.vue) 的缩放与大图查看）。
3. **精选离线度量兼容字体栈（`apps/docs/src/renderer/fonts/README.md`）**：
   - GenOffice 全量字体约 16.6 MB（含韩/日/泰/泰米尔/孟加拉/阿拉伯等语种）。对以中文与英语为主的 YSS，**仅需精选核心子集**：
     - 拉丁核心：Carlito GO（Calibri 替身，2.6 MB）、Caladea（Cambria，236 KB）、Aptos GO（307 KB）、Liberation Sans/Serif/Mono（Arial/Times/Courier，4.2 MB）及 312 B 的 `GenOfficePUABlank.woff2`（消除 AI 残留私用区字符豆腐块），合计约 **7.4 MB**（若进一步转 WOFF2 压缩可更小，待实测）；
     - 中文回退：macOS/Windows 已预装 PingFang/Songti/微软雅黑/宋体，仅在跨平台严格一致或无中文字体环境才需引入 GB2312 子集化的 `NotoSansCJKsc`/`NotoSerifCJKsc` woff2（实测 2.0 MB + 2.7 MB）。
   - 同时可借鉴其 **TrueType (`glyf`) 轮廓规范**，避免未来导出 PDF 时因 CFF 字体退化为不可选中的 Type3 矢量路径。
4. **`packages/file-parse`（11 文件 / 1,890 LOC / 92 KB）**：统一的附件转纯文本/多模态分诊层（PDF / DOCX / DOC / XLSX / PPTX / PPT / 纯文本），适合作为打通 Bot 聊天窗口支持非图片文档上传的参考结构。
5. **旧版与开放格式归一化转换器（`doc2docx` / `ppt2pptx` / `odf2ooxml`）**：均为纯 Node TS（基于 `cfb` + `jszip`），无 LibreOffice/Electron 依赖，可在 P2 阶段将 `.doc` / `.ppt` / `.odt` / `.odp` 透明转为内存/临时 OOXML 后直接复用同一套现代预览管线。

---

## 三、按「价值 × 成本 × 风险」分级的能力借鉴清单

### 3.1 综合借鉴决策矩阵

| 优先级 | 能力项 | 借鉴方式 | GenOffice 对应资产 | 对 YSS 预览的核心价值 | 工程成本与主要约束 |
| :---: | :--- | :--- | :--- | :--- | :--- |
| **P0** | 统一多入口文档预览壳 + 受控本地图片打通 | **自主架构整合** | —（补齐 YSS 自身断层） | 彻底消除 Wiki / Spec 资源 / Bot / DSH 四处割裂，修复 Markdown 禁图痛点 | **低**；严格复用 `bot-media.ts` 路径黑名单与 `auth-gate.ts` DSH 权限策略 |
| **P0** | HTTP `Range` 206 流式读取 + `mtimeMs` 过期校验 | **模式借鉴** | `apps/pdf/.../open-document.ts` | 突破 16 MiB 限制，大 PDF 首屏秒开，感知 Bot 实时改写自动重载 | **低**；须校验范围边界、禁符号链接、防跨修订读取 |
| **P0** | 计量防炸弹 ZIP 门禁 + 惰性媒体按需直出 | **源码移植/改写** | `packages/zip-gate` + `docx-engine/lazy-media.ts` | 阻断伪造头部 ZIP 炸弹，取消大文档媒体全量进内存 | **极低**（<500 LOC）；纯 Apache-2.0 |
| **P0** | 离线 PDF 高质量预览（含无书签自动大纲、无闪重绘、显存回收、串行渲染队列） | **算法借鉴 + 原生 Vue** | `pdfjs-dist` + `heading-outline.ts` + `PdfPage.tsx` + `render-turns.ts` | 覆盖最高频非 Markdown 文档类型，无缝接入 `PageOutline` 与 `ReaderFind` | **中低**；须离线拷贝 CMap/标准字体，按需用隔离回环源解决 WASM CSP |
| **P0** | 预览内「划词 / 框选区域 → 回填 Bot 草稿」 | **交互模式借鉴** | `AiRegionLayer.tsx` + `AiAskPopover.tsx` | **YSS 核心差异化价值**：把被动看文档变成 AI 审查与追问入口 | **低**；直接复用 `BotCanvasPane` `fill-draft` 频控与现有位图附件通道 |
| **P1** | PPTX 高保真预览 + 排版健康体检（后端 `RenderTree` + Vue 薄绘） | **引擎抽取 + Vue 自绘** | `pptx-engine` + `pptx-render` + `audit-deck.ts` | 极低前端体积获得高保真 PPT 预览，同时赋能 Bot 幻灯片溢出/重叠自检 | **中**；须剥离 2 行 `vendor/mtx`（去 MPL-2.0）并解耦 3 个 redact 常量 |
| **P1** | XLSX / CSV / TSV 虚拟分窗预览 + 表格健康体检 | **协议借鉴 + Vue 虚拟表** | `xlsx-sidecar` 协议 + `xlsx-gateway` + `xlsx-check.ts` | 零 React 依赖实现多 Sheet / 合并单元格 / `numfmt` / 公式栏查看 / `#REF!` 体检 | **中**；避开 Univer 的 React peerDeps，保持纯 Vue 3 与多端一致 |
| **P1** | DOCX 语义高保真流式预览 + 批注/修订/健康体检 | **引擎抽取 + Vue 自绘** | `docx-engine` + `docx-check.ts` | 支持 `docxIndex` 锚点定位、红线修订开关、批注边栏与模板占位符扫描，同时升级 Bot Word 工具 | **中高**；按块渲染，不追求印刷级分页（精确分页交外部打开） |
| **P1** | 本机 GenOffice 可选外部协同（`open` / `mcp`） | **外部协议集成** | `genoffice open` / `genoffice mcp` | 零包体增量为重度编辑与复杂排版提供逃生舱，快速验证 Bot 字节级改稿 | **低**；须明确探测降级、提示官方版 GA4 遥测与 GUI 并发锁（`file_open_in_gui`） |
| **P2** | 精选离线度量替换字体栈 | **资产复用** | `apps/docs/.../fonts/`（Carlito/Liberation/Aptos GO） | 解决 macOS/内网离线环境下 Office 缺字导致的表格折行错位与 PUA 豆腐块 | **低**；注意保留 SIL OFL 1.1 / Apache-2.0 声明与重命名合规 |
| **P2** | Visio `.vsdx` 流程图矢量预览 | **引擎抽取 + Vue SVG** | `packages/vsdx-reader` | 仅 3.2k LOC 补齐企业/医疗架构流程图预览空白 | **低**；可复用 `BotDiagramViewerPane` 缩放与全屏壳 |
| **P2** | 跨版本文档可视化 Diff（PDF 逐页 / DOCX 红线） | **引擎抽取/算法借鉴** | `compare-text.ts` + `docx-engine/compare.ts` | 接入 `ConfirmationDiff` 与 Bot 交付物对比，从纯文本 Diff 升级为文档级差异审阅 | **中**；带单页 4,000 行熔断防卡死 |
| **P2** | Rust `xlsx-sidecar` 升级 + 旧格式归一化（`.doc`/`.xls`/`.ppt`/`.odf`） | **Rust 同构集成 + 转换器抽取** | `native/xlsx-engine` + `doc2docx`/`ppt2pptx`/`odf2ooxml` | 彻底攻克十万行大表、动态公式重算（IronCalc）与历史遗留格式 | **中高**；沿 `yss-cli` Rust 2024 构建链按平台编译验证 |
| **红线** | 嵌入 `apps/*` React/Electron 壳、搬入 `apps/docs` 分页引擎、用无头 Electron 做日常实时预览、触碰 `ee/` | **明确不引入** | `apps/*`、`--headless-export`、`ee/` | 避免 +204 MB 双 Electron、破坏 DSH/浏览器端、踩坑上游私有镜像断裂与商业条款 | — |

### 3.2 四项最具差异化的「AI-Native 预览增强」设计建议

单纯把文件“显示出来”只是追平浏览器插件；结合 YSS 的 **Spec 治理 + 知识库 Wiki + Bot 协作交付** 定位，以下 4 项借力 GenOffice 思路的增强能带来最高业务溢价：

1. **统一「划词 / 框选 → 问 Bot」预览闭环**：
   - 在 PDF（页面坐标框选截图 + 划词）、PPTX（选中元素 `durableId` 或区域）、XLSX（选中单元格区间 `Sheet1!B2:D12`）、DOCX（选中段落 `docxIndex`）中，均提供悬浮操作「引用到 Bot 讨论」。
   - 沿用 [`BotCanvasPane.vue`](../../ui/src/features/assistant-conversation/ui/BotCanvasPane.vue#L293-L298) 的安全交互约定：**仅回填草稿箱并由用户手动发送**，不自动触发模型扣费；带频控与 DSH 只读门禁；图像区域复走现有 Bot 位图附件上传，文字/表格区间附带结构化来源锚点（如 `[docs/rfp.pdf#page=12]`、`[budget.xlsx#Sheet1!C4:E10]`）。
2. **多格式双向锚点定位（把 `jumpToClause` 泛化到全格式）**：
   - 当 Bot 在回答、评审报告或 Spec 关联来源中引用某份资料的特定位置时，点击引用链接直接打开统一预览器并定位高亮：
     - Markdown → `#heading` / `clause=FR-01`（已有）；
     - PDF → `#page=12&rect=...` 或搜索高亮定位；
     - DOCX → `#block=<docxIndex>` / `#comment=<id>`；
     - PPTX → `#slide=4&el=<durableId>`；
     - XLSX → `#sheet=营收汇总&range=B12:D20`。
3. **预览内「文档健康体检角标」（面向交付验收）**：
   - 当预览 Word / Excel / PPT 文件（尤其是 Bot 生成的交付物或 Spec 关联稿）时，在预览顶栏展示可折叠的轻量诊断胶囊（例如 `2 项提示`），汇总来自 `docx-check` / `xlsx-check` / `audit-deck` 的静态规则检查：
     - Word：遗留占位符 `{{...}}`、未解决批注、未接受修订、断链图片、跳级标题、过期目录页码；
     - Excel：公式错误（`#REF!` / `#NAME?` / `#DIV/0!`）、未求值公式、断链图表/名称引用、数字列宽溢出（`###`）；
     - PPT：文本框溢出、元素出界/互相遮挡、图片比例拉伸畸变。
   - 点击任意诊断项，预览画布立即滚动并高亮对应元素（沿用非纯色轮廓高亮，保证可访问性）；用户还可一键点击「发给 Bot 修复此项」。
4. **文档级对比审阅与 Agent 视觉自检**：
   - 在 Spec 确认差分（`ConfirmationDiff.vue`）和 Bot 迭代产物中，对 PDF 启用逐页文本 Diff（`compare-text.ts`）、对 DOCX 启用语义红线对比（`docx-engine/compare.ts`），让版本验收不再停留在「二进制文件已变更，无法查看差异」。
   - 远期若需让多模态 Bot 自检其产出的 PDF/PPT 排版质量，可按需引入 `@embedpdf/pdfium`（逐页流式光栅化，单页释放内存，借鉴 `forEachRasterizedPage`）或结合后端 `auditDeck` 几何校验先筛后看。

---

## 四、YSS 多文档预览增强目标架构与工程蓝图

为确保上述增强严丝合缝融入 `yss-cli` 现有工程，下面给出面向 `ui` + `workbench-node` + `yss-cli`（Rust）的统一架构蓝图。

### 4.1 整体分层架构

```mermaid
flowchart TB
    subgraph Surfaces["YSS 四大工作台消费入口 (Desktop · Browser · DSH · Mobile)"]
        S1["HomeWiki 知识库阅读"]
        S2["SpecDetail 关联资源与差分"]
        S3["Bots 对话附件与交付物侧栏"]
    end

    subgraph ViewerShell["Vue 3 统一文档预览壳 UnifiedDocumentViewer"]
        Toolbar["统一顶栏: 格式徽章 · 缩放 · 视图切换 · 健康体检角标 · 下载/外跳编辑"]
        Side["统一侧栏: PageOutline 大纲 / 缩略图 / 批注 / 诊断列表"]
        Bridge["公共交互能力: ReaderFind 全局查找 · 双向锚点定位 · 划词/框选回填 Bot 草稿"]
        subgraph RenderTrack["渲染与安全隔离双轨"]
            Inline["主站纯 Vue 渲染器 (零 WASM · 零 React)\nMarkdown(+受控图) · Code/Diff · PPTX Canvas\nVue 虚拟表格 · DOCX 语义视图 · VSDX SVG"]
            Isolated["独立回环隔离预览帧 (127.0.0.1:0)\n静态 HTML 原型 · PDF(pdfjs-dist WASM)\n远期按需: Univer 表格编辑 / PDFium"]
        end
    end

    subgraph Backend["workbench-node (Node 24 · 严格遵循 check-arch.mjs R1-R15)"]
        Http["transport/http\nRange 206 文件流 + mtimeMs 校验\nDocumentPreviewHost 隔离源 + auth-gate 权限"]
        Cap["contexts/capability-tools (零 SQLite 主权)\nzip-gate 安全门禁 + lazy-media 惰性出图\npptx-engine/render · docx-engine · 表格分窗 · 体检引擎"]
    end

    subgraph Optional["按需扩展层 (P1 可选 / P2 演进)"]
        Rust["yss-cli Rust 2024 扩展\nxlsx-sidecar (calamine + ironcalc)"]
        Ext["本机可选 GenOffice 外部协同\ngenoffice open / genoffice mcp"]
    end

    S1 --> ViewerShell
    S2 --> ViewerShell
    S3 --> ViewerShell
    Inline --> Http
    Isolated --> Http
    Http --> Cap
    Cap -.->|"P2 大表/旧格式/重算"| Rust
    Toolbar -.->|"P1 逃生舱 (已装时可见)"| Ext
```

### 4.2 关键工程设计要点

1. **统一预览注册表与单入口收口（前端 `ui/src/features/document-viewer/`）**：
   - 将当前仅支持 Markdown 与原型的 `ResourceViewer.vue` 演进为按 `mime / magic / extension` 分发的 `UnifiedDocumentViewer`（可嵌入 HomeWiki 主阅读区、也可挂载在 `DockedModalDialog` 或 Bot 右侧停靠栏）。
   - 所有具体格式渲染器（`PdfViewer.vue`、`PptxViewer.vue`、`SpreadsheetViewer.vue`、`DocxViewer.vue`、`VsdxViewer.vue`）均通过 Vue **`defineAsyncComponent` 懒加载**，打开普通 Markdown Spec 或纯聊天页时**零额外 JS 加载开销**。
   - 统一定义标准预览器接口协议：`DocumentOutlineItem[]`（对接 `PageOutline`）、`DocumentDiagnosticItem[]`（对接顶栏健康体检）、`jumpToAnchor(anchor)`（对接双向定位）与 `emit('fill-draft', citation)`（对接 Bot 草稿回填）。
2. **CSP 与沙箱双轨零妥协（安全边界）**：
   - **主工作台 origin** 保持 [`auth-gate.ts`](../../workbench-node/src/transport/http/auth-gate.ts#L8-L13) 当前的 `script-src 'self'`、`object-src 'none'`、`connect-src 'self'` **不变**。
   - **独立回环隔离预览源（泛化 [`PrototypePreview`](../../workbench-node/src/transport/http/prototype-preview.ts#L9-L100)）**：为需要 WASM 解码器（如 `pdfjs-dist@6` 的 OpenJPEG/JBIG2/QCMS）或未来重型第三方编辑器（如隔离版 Univer）的预览帧提供独立 `127.0.0.1:<ephemeralPort>` origin，仅在该隔离源 CSP 精准放行 `script-src 'self' 'wasm-unsafe-eval'` + `worker-src 'self' blob:`，且继续锁定 `connect-src 'self'`（仅访问该隔离源受控文件 Range 端点，不可触碰主工作台 `/api`）、`frame-ancestors <workbenchOrigin>`、`HttpOnly; SameSite=Strict` 会话 Cookie。
   - 主站与隔离预览帧之间沿用 [`canvas-sandbox.ts`](../../ui/src/features/assistant-conversation/model/canvas-sandbox.ts#L54-L206) 的随机 `bridgeToken` + 用户手势校验 + 速率限制机制交换大纲、页码、选区截图与跳转指令。
3. **后端 DDD 归属与 API 契约（`workbench-node`）**：
   - **权限与文件句柄层（`transport/http/`）**：抽取统一的工作区文件只读解析守卫（统一整合 `bot-media.ts` 的符号链接/敏感黑名单与 `wiki.ts` 的根路径绑定），新增支持 `Accept-Ranges: bytes`、`206 Partial Content`、`ETag`/`Last-Modified`（`mtimeMs`）与 `If-Range` 校验的流式文件端点，同时支持 Wiki / Spec 关联资源 / Bot 交付物三类作用域。
   - **DSH 与移动端显式治理**：评估将只读预览端点（不含高危下载或原始工作区遍历）按作用域显式纳入 `DSH_READONLY_PATTERNS` 与 `mobile-auth-policy.ts`，消除当前 DSH 下非 Markdown 文档完全不可读的断层，同时坚守「只读 DSH 严禁写回与越权访问受托原图」护栏。
   - **解析与渲染服务层（`contexts/capability-tools/`）**：新增 `preview/` 子目录承载 `zip-gate`、惰性媒体读取、`pptx-render` 适配、分窗表格读取、`docx-engine` 适配与健康体检器；严格遵守 `check-arch.mjs` 的 R4/R7/R12/R13/R14（零 SQLite 依赖、不导入 `bot-cognition`、仅经 `capability-tools/index.ts` 暴露聚合接口、单文件 ≤ 800 LOC）。
4. **外观换肤与视觉保真一致性（落实 Q13）**：
   - 顶栏、侧栏大纲、缩略图轨道、健康体检胶囊、表格表头/网格线与空/错状态全部绑定 YSS 主题语义变量，随 6 套主题 12 种配色切换；
   - PDF 页面、PPTX 幻灯片、DOCX 纸张区默认保持**原件色彩保真**，在深色主题下于阅读画布底色上增加微弱边界与阴影层次，不强行全局 CSS 反色；PDF 可选提供受用户主动开启的「护眼夜间模式」，采用 `night-image-overlay` 保证插图不反色。
5. **包体预算、许可证合规与防上游漂移治理**：
   - **包体基线与预算控制**：当前 `ui/dist` 为 **16 MB**（实测）。P0 仅引入 `pdfjs-dist` 离线包（JS/worker/packed CMap/standard fonts/wasm，需通过真实构建实测压缩后增量）；P1 将 `pptx-engine` + `pptx-render`（源码合计 ~3 MB，编译后更小）和表格/Word 引擎留在 `workbench-node` 后端，前端仅增少量纯 Vue 渲染代码；核心度量替换字体仅挑拉丁核心与按需中文字集，绝不整包搬运 GenOffice 全语种 16.6 MB 字体目录。
   - **许可证与隐私零污染**：
     - 抽取的任何 GenOffice 包必须固定单一 commit SHA（如 `38b276e6`），集中存放在受控 `third_party/genoffice/` 并保留上游 `LICENSE` 与 `NOTICE`；
     - 抽取 `pptx-engine` 时**必须删除 `src/vendor/mtx/` 目录**并把 `embedded-fonts.ts:43` 的压缩 EOT 分支改为返回 `null`，彻底清除 MPL-2.0 与 Monotype MTX 声明；
     - 若引入 Carlito GO / Liberation / Aptos GO 等字体，须保留 `LICENSE-OFL.txt` / Apache-2.0 声明并维持上游已重命名后的家族名（遵守 OFL 1.1 Reserved Font Name 条款）；
     - 绝不引入 `ee/` 目录任何内容；源码抽取天然不含 `GENOFFICE_GA4_*` 遥测代码；若启用外部已装 GenOffice 协同，在设置说明中如实提示「官方预编译版默认开启匿名遥测，可在 GenOffice 设置中关闭」。
   - **防上游高频漂移策略**：鉴于 GenOffice 私有开发仓以压缩快照形式高频同步（无公开 npm 包），严禁做“全仓 Fork 长期追合并”；仅抽取**接口稳定、无 GUI 耦合的底层引擎子包**，并在 YSS 侧包一层薄适配接口（Adapter）隔离上游内部类型变化，按季度/按缺陷需要低频人工升级，而非跟随每次上游快照。

---

## 五、分阶段落地建议（先收益最大、再深水区）

> 注：以下阶段划分按依赖顺序与投入产出比组织，**不预设固定工期**；具体排期须结合后续业务范围拍板与验证实验结果评估。

### 阶段 P0：统一预览底座 + PDF 满血体验 + 现有预览补强（高确定性、最高 ROI）

- **目标**：打通全工作台统一预览壳，一次性补齐最高频的 PDF 预览，并修复 Markdown 本地图片与 OOXML 安全短板。
- **核心交付**：
  1. 后端统一安全文件范围服务（HTTP `Range` 206 + `mtimeMs` 过期校验 + 复用 `bot-media.ts` 路径黑名单）与 `zip-gate` 计量防炸弹门禁加固 `ooxml-zip.ts`；
  2. 打通 Spec / Wiki Markdown 的受控工作区相对路径图片预览；
  3. 前端落地 `UnifiedDocumentViewer` 壳，打通 `HomeWiki`、`SpecDetail/ResourceViewer` 与 `Bots` 侧栏；
  4. 落地原生离线 PDF 预览器（`pdfjs-dist` + `FileRangeTransport` + `heading-outline` 自动大纲 + 双缓冲无闪/显存回收/串行渲染队列 + 对齐 Q13 外框换肤）；
  5. 落地「PDF 框选区域 / 划词 → 回填 Bot 草稿」MVP。
- **明确不做**：此阶段不抽取任何大型 Office 引擎，不引入 React/Univer，不涉及在线编辑。

### 阶段 P1：PPTX / XLSX / DOCX 三大办公格式预览 + 文档健康体检 + 外部协同逃生舱

- **目标**：补齐完整 Office 三件套离线只读预览，形成「预览 + 体检 + 锚点定位 + AI 讨论 + 外部专业编辑」完整闭环。
- **核心交付**：
  1. **PPTX**：后端 `capability-tools` 抽取纯 Apache-2.0 的 `pptx-engine`（已剔除 `vendor/mtx`）+ `pptx-render` 输出 `RenderTree` JSON 与惰性媒体；前端 Vue 3 薄 Canvas/SVG 绘制器 + 缩略图栏 + `auditDeck` 排版溢出/重叠健康诊断；
  2. **XLSX / CSV / TSV**：后端提供类 `xlsx-sidecar` 协议的分窗数据读取与 `xlsx-check` 8 项体检；前端落地零 React 的 Vue 3 虚拟表格预览器（多 Sheet、合并单元格、`numfmt` 格式化、公式栏只读查看、选区引用直发 Bot）；
  3. **DOCX**：后端抽取 `docx-engine`（替换当前正则 `word-document.ts`）提供语义块树、惰性媒体、批注、修订与 `docx-check` 10 项体检；前端落地 Vue 3 语义流式预览器（支持红线修订开关、批注边栏与 `docxIndex` 锚点高亮）；
  4. **外部协同逃生舱**：新增本机 GenOffice 探测；已装时在预览顶栏提供「在 GenOffice 中编辑」，并允许用户在设置中按需启用 `genoffice mcp` 增强 Bot 改稿能力。
- **明确不做**：不引入在线 Word/PPT 编辑器，不引入 Univer UI，不把无头 Electron 转 PDF 接入实时预览主链路。

### 阶段 P2：差异化增强、Rust 大表升级与长尾格式归一化（按真实使用数据触发）

- **目标**：在 P0/P1 跑通并采集真实业务痛点后，按需开启高阶能力。
- **按需扩展项**：
  1. **字体保真增强**：引入精选核心拉丁（Carlito GO / Caladea / Aptos GO / Liberation）与按需中文子集字体；
  2. **流程图预览**：抽取 `vsdx-reader`（3.2k LOC）落地 Visio `.vsdx` 矢量预览；
  3. **跨版本文档 Diff**：在 `ConfirmationDiff` 与 Bot 交付物面板接入 PDF `compare-text` 逐页差异与 DOCX `docx-engine/compare` 红线对比；
  4. **大表格与旧格式攻克**：若出现十万行大表、动态公式重算或 `.xls`/`.ods` 强诉求，利用 `yss-cli` Rust Edition 2024 工程集成 `calamine` + `ironcalc` 引擎；按需抽取 `doc2docx`/`ppt2pptx`/`odf2ooxml` 与 `file-parse` 统一旧格式与 Bot 附件上传；
  5. **在线编辑审慎评估**：仅在验证出强编辑诉求的单一格式上局部开放（优先顺序：表格 Univer 隔离源 > PDF `@embedpdf/pdfium` 批注/编辑 > 其余保持外跳编辑）。

---

## 六、未知项、通道局限与进入 Spec 前的验证建议

### 6.1 本次未执行的实测与通道局限

- **未实机编译与压测抽取子包**：本次为只读源码审计，尚未在 `yss-cli` 工程内执行实测编译，以下量化指标目前仍为**未知**：
  1. `pdfjs-dist@6.2.108` 全套离线资源（含 `cmaps/`、`standard_fonts/`、`wasm/`）打入 `yss-cli` 安装包后的精确压缩增量，以及在主工作台严禁 `'wasm-unsafe-eval'` 时关闭 WASM 解码器对真实扫描 PDF（JBIG2/JPEG2000）的渲染退化率；
  2. `pptx-engine` + `pptx-render` 剥离 `vendor/mtx` 与 3 个 redact 常量后，在 `workbench-node`（Node 24）实测解析 50 页含复杂图表/中文母版 PPTX 的耗时与内存峰值；
  3. `docx-engine` 语义流式预览器面对医疗/政企复杂多级嵌套表格、公文红头、浮动文本框文档时的视觉可接受度；
  4. `xlsx-sidecar` 按 `yss-cli` Rust 2024 工具链在 macOS ARM64 与 Windows x64 编译后的精确二进制体积与大表 `IronCalc` 内存峰值。
- **未评估企业内部合规审批**：未接入公司法务或安全团队通道，暂无法确认离线分发 SIL OFL 1.1 衍生字体与允许终端安装第三方 Genspark 应用的内部合规边界。

### 6.2 建议在写 Spec 前先跑的 3 个最小验证实验（均可在 1–2 天内低成本收口）

1. **实验 A（PDF CSP 与包体实测）**：在隔离分支测算 `pdfjs-dist@6` 离线资源体积，并用 5–10 份真实业务 PDF（含扫描件、无书签长规范、中文表格 PDF）分别在「主站无 WASM」与「`127.0.0.1:0` 隔离源开 `'wasm-unsafe-eval'`」下对比渲染成功率与加载耗时，最终敲定 PDF 托管轨道。
2. **实验 B（PPTX `RenderTree` 最小原型）**：将 `pptx-engine`（删 `vendor/mtx`）+ `pptx-render` 跑通一个 Node 24 脚本，对 5 份典型真实 PPTX 生成 `RenderTree` JSON 并用 ~300 行 Vue Canvas 原型绘制，直观看效果、测耗时，验证 `auditDeck` 体检准确率。
3. **实验 C（DOCX 语义流式 vs `docx-preview` 真实样张盲测）**：选取 5 份典型项目 Word 文档（含 Spec/招投标模板/多合并单元格表格/批注修订），对比 `docx-engine` 语义渲染与 `docx-preview` 的阅读保真度和批注/修订实用性，由产品与业务方直观拍板主线路线。

### 6.3 需业务/产品明确的 5 项决策（影响后续 `yss-build-spec` 范围）

1. **首期覆盖入口与端别**：P0 统一预览是否同步开放给 **DSH 只读面板**与**移动端（iOS）**，还是桌面/本地浏览器优先、DSH 只读同步、移动端延后？
2. **格式优先级与旧格式口径**：首期是否聚焦「PDF + DOCX + XLSX/CSV + PPTX」现代格式，将 `.doc`/`.xls`/`.ppt`/`.odf` 与 Visio `.vsdx` 明确放入 P2？
3. **DOCX 预览保真取舍**：是否接受「工作台内流式语义高保真（强批注/修订/占位符体检/锚点跳转）+ 印刷级分页外跳系统应用或 GenOffice」的务实取舍？
4. **Bot 附件上传与预览联动范围**：是否在本期同步解除 Bot 对话框仅允许上传 4 种位图的限制，允许直接拖入 PDF/Office 文件并在侧栏预览与框选追问？
5. **外部 GenOffice 协同定位**：是否希望在设置与预览顶栏提供「本机 GenOffice 自动探测与一键外跳编辑 / 可选 MCP 接入」，还是优先保持纯内网零外部软件依赖体验？
