# Memvid（memvid/memvid）引入 YSS 工作台可行性调研

2026 年 12 月 25 日 · YSS 工作台技术选型调研 · 基于 `yss-cli@10c458f1`、`memvid-core@2.0.140` 与 `@memvid/sdk@2.0.160`

## 一、结论与建议

**结论：当前不建议将 `memvid/memvid`（无论 `@memvid/sdk` 还是 `memvid-core`）引入 YSS 工作台，既不用于替代现有 Bot 本机记忆检索，也不作为长会话上下文、产品知识库（LLM Wiki）或多格式文档预览的底层存储。**

原因不是 Memvid 概念缺乏价值，而是其核心架构（持久化 append-only 单文件二进制容器、英文优先的词法/本地向量默认栈、后置 ACL 过滤、50 MB 免费容量票据门禁、臃肿必装依赖及默认外发遥测）与 YSS 工作台已经落地的核心护栏直接冲突，且无法解决工作台当前最真实的质量瓶颈。

| 评估对象 | 建议判断 | 核心依据 |
|---|---|---|
| Bot 记忆检索（MEM3～MEM6.2） | **不引入、不替代** | 现有「YSS SQLite 原件权威 + 单工程内存态独立 Worker（`multilingual-e5-small` q8）+ 中文条件/属性/例外核验」已满足零落盘、权限预过滤、可核验撤回和 30 ms P95 热查；Memvid 既无中文分词与中文默认本地模型，又破坏零落盘与彻底撤回护栏 |
| 长会话上下文与人工交接 | **不引入** | 既有[长会话调研](2026-12-12-bot-context-management-research.md)已核实根因在于宿主静默压缩、交接输入截断和轮次选择，需依托 `workbench-node` SQLite WAL 与确认摘要治理，引入第二套持久化容器会放大失同步与撤回回流风险 |
| 产品知识库（LLM Wiki） | **不引入** | [产品知识库规格](../spec/2026-11-30-workbench-llm-wiki/2026-11-30-workbench-llm-wiki-spec.md)要求只读浏览 Git 仓内原生 Markdown、保留真实路径/章节锚点与跨仓绑定回源；灌入不透明 `.mv2` 容器会制造同步漂移与中文检索短板。未来若需语义检索，优先复用工作台已有内存态 E5 与 ICU 词法管线 |
| 多格式文档预览与解析 | **不引入** | [文档预览调研](2026-12-18-genoffice-preview-enhancement-analysis.md)已明确核心需求为隔离回环渲染、高保真预览、大纲定位与框选回填草稿，而非把附件封装进 `.mv2` RAG 文件 |
| 远期边缘场景：离线单文件加密知识胶囊 | **暂不立项，仅作观察** | 仅当未来明确出现“将大容量只读/归档参考资料打包成单个可加密、可跨机携带的文件分发给他人，且不涉及细粒度单条敏感擦除与多助手共享混查”的业务需求时，再重评其格式思路或自编译裁剪版 `memvid-core` |

**不引入代码依赖前提下，可直接借鉴的三项思路（推断与建议）**：
1. **坚持“保留原文 + 混合索引”而非黑盒摘要重写**：Memvid 在 LoCoMo 上的工程经验与 YSS MEM6.2 结论一致——保留含完整条件与例外的原文，优于依赖后台 LLM 自动提炼和图谱覆盖。
2. **时间点视角查询（`asOf` 语义）**：可在 MEM4 决策追溯与 Wiki 版本核对中，基于现有 SQLite 版本/替代链提供“截至某时点有效结论”的只读回看能力，无须引入新容器格式。
3. **存储自检与坏索引修复口径（`verify` / `doctor` 思路）**：沿用并补强工作台既有 SQLite 校验与 `worker.mjs --verify` 自检，保持单引擎运维复杂度。

---

## 二、Memvid 是什么（已核实事实）

调研核对对象为公开仓库 [`memvid/memvid`](https://github.com/memvid/memvid)、Rust crate `memvid-core@2.0.140` 源码包（crates.io）及 Node.js 包 `@memvid/sdk@2.0.160`、`@memvid/sdk-darwin-arm64@2.0.160`、`@memvid/sdk-win32-x64-msvc@2.0.160`（npm registry），核查日期为 2026 年 12 月 25 日。

### 2.1 技术演进与当前状态

- **已放弃早期 MP4/QR 方案**：2025 年初代“文本编码为 QR 码塞入 MP4 视频”的试验版已废弃，当前主干为 Rust 重写的 v2 单文件容器格式（`.mv2`）。
- **核心架构**：将 4 KiB 固定头、嵌入式环形 WAL、zstd/lz4 压缩的数据段（Smart Frames）、词法索引（Tantivy BM25）、向量索引（HNSW）、时间线索引与尾部 TOC 打包在同一文件中，支持本地无服务读写与可选加密封装（`.mv2e`）。
- **分发形态与许可**：仓库与发布包均标注 `Apache-2.0` 许可；Node.js 侧通过 `@memvid/sdk` 加载平台预编译 `napi-rs` 原生插件（`memvid_sdk.node`）。
- **仓库活跃度与发布停滞信号**：截至 2026-12-25，仓库约 17,500 stars、1,460 forks、45 个未关闭议题；但 `memvid-core@2.0.140` 与 `@memvid/sdk@2.0.160` 均发布于 **2026-05-27**，主分支最后一次实质代码提交为 `fa9efe51`（2026-05-27），`2026-07-14` 后再无提交（6 月后仅两次 `README.md` 更新）。**已连续 5 个多月无代码更新、近 7 个月无新发行版**。

### 2.2 核心源码事实清单

以下事实均从 `memvid-core@2.0.140` 与 `@memvid/sdk@2.0.160` 解包源码直接核实，而非转述宣传页：

| 维度 | 源码定位 | 已核实行为 |
|---|---|---|
| **免费容量与票据门禁** | `memvid-core/src/types/common.rs:79-84`、`src/memvid/lifecycle.rs:150-154`、`src/memvid/mutation.rs:2852-2868,3421-3428`、`src/constants.rs:42`、`src/memvid/ticket.rs:168-238` | 默认 `create()` 使用 `WAL_SIZE_TINY`（64 KiB），落入 `Tier::Free`，硬编码容量上限为 **50 MB**（`50 * 1024 * 1024`；注：`mutation.rs:2873` 注释仍误写为 1 GB）。写入超出即抛 `MV001 CapacityExceeded`。官方扩容路径要求绑定控制平面并用内置公钥 `MEMVID_TICKET_PUBKEY` 校验 `memvid.com` 签发的 Ed25519 票据（旧无签名 `apply_ticket` 已标 `deprecated`） |
| **中文词法检索** | `memvid-core/src/search/tantivy/schema.rs:7-14`、`src/lex.rs:416-430` | Tantivy 硬编码 `SimpleTokenizer + LowerCaser + Stemmer::new(Language::English)`；回退词法器 `lex.rs` 按 `!is_token_char` 切分，而 `char::is_alphanumeric()` 对全部汉字为 `true`。无空格连续中文会被整段索引为单个词元，直接搜索子词会漏召或零命中 |
| **本地向量模型** | `memvid-core/src/text_embed.rs:156-194`、`@memvid/sdk/dist/embeddings.js:50-79` | 内置 4 个本地 ONNX 模型（`bge-small-en-v1.5`、`bge-base-en-v1.5`、`nomic-embed-text-v1.5`、`gte-large`）均为英文优化模型，无中文/多语言默认模型；虽支持外部预计算向量传入（`put_with_embedding_and_options`、`search_vec`），但需调用方自备推理栈 |
| **规则抽取与时间解析** | `memvid-core/src/enrich/rules.rs:171-235`、`src/analysis/temporal.rs:135-290` | 记忆卡规则抽取（如 `I work at`、`my name is`）与相对时间解析（如 `yesterday`、`last friday`、`in N days`）均为英文正则 |
| **删除与物理残留** | `memvid-core/src/memvid/mutation.rs:3013-3073,3244-3305`、`src/io/wal.rs:164-174` | `delete_frame` 仅追加 `FrameWalOp::Tombstone`，不擦除数据段原字节。即使执行 `vacuum()` 重写活跃数据段并全量重建索引，其前置 `commit()` 调用的 `record_checkpoint` 仅推进 WAL 指针并写零哨兵头，**不清零嵌入式环形 WAL 区域中的历史载荷字节** |
| **ACL 过滤时机** | `memvid-core/src/memvid/acl.rs:97-133`、`src/memvid/search/api.rs:442-452`、`src/memvid/search/mod.rs:266-273` | `apply_acl_to_search_hits` 在向量搜索（已按 `top_k` `break` 截断）和词法搜索**之后**执行后置过滤。无权条目可先占满 `top_k` 名额并参与全库词频统计 |
| **默认外发遥测** | `@memvid/sdk/dist/analytics.js:52-195`、`dist/index.js:1251-2463` | 每次 `create`/`open`/`put`/`find`/`remove`/`stats` 默认异步向 `https://memvid.com/api/analytics/ingest` 上报含机器哈希（hostname + username + homedir）、文件路径哈希与命令名的事件，需显式设置 `MEMVID_TELEMETRY=0` 或 `false` 方可关闭 |
| **依赖与二进制体积** | `@memvid/sdk/package.json`、`@memvid/sdk-darwin-arm64@2.0.160`、`@memvid/sdk-win32-x64-msvc@2.0.160` | 必装 `dependencies` 捆绑 13 个重型包（含 `langchain`、`@langchain/langgraph`、`llamaindex`、`@llamaindex/core`、`ai`、`@ai-sdk/openai`、`@google/generative-ai`、`@gutenye/ocr-node`、`exceljs`、`officeparser`、`unpdf`）；原生二进制 `memvid_sdk.node` 在 macOS ARM64 为 **46.62 MB**、Windows x64 为 **21.09 MB**（不含模型权重） |
| **文件锁与临时目录** | `memvid-core/src/memvid/lifecycle.rs:144-145`、`src/search/tantivy/engine.rs:74-88` | 单文件排他锁，多进程写入易触发 `MV007 FileLocked`；Tantivy 在运行时需解压到系统临时目录 `TempDir`（而非纯内存） |

---

## 三、与 YSS 工作台现状及历史护栏的逐项对照

YSS 工作台当前架构基线为 `yss-cli@10c458f1`：本地服务端已收敛为单一 Node.js + SQLite WAL 引擎（[旧 Rust 工作台退役规格](../spec/2026-12-07-workbench-rust-retirement-and-wal/2026-12-07-workbench-rust-retirement-and-wal-spec.md)），`workbench-node/package.json` 仅保持 8 个直接依赖；桌面端按 `electron-builder.yml` 支持 macOS ARM64 与 Windows x64 构建；本机记忆检索在 MEM3～MEM6.2 已建立严格规范与独立验收闭环。

### 3.1 现状与差距对照表

| 关键维度 | YSS 工作台现行架构与硬约束（已核实） | 引入 Memvid 后的差距与冲突 |
|---|---|---|
| **检索质量瓶颈** | [中文记忆选型调研](2026-12-14-bot-chinese-memory-retrieval-selection.md)与[MEM6.2 验收摘要](2026-12-14-bot-chinese-memory-acceptance.md)显示：现有 `multilingual-e5-small` q8 在 24 问新题上前五召回已达 24/24，热查询 300 条 P95 仅 30 ms；质量决定项是 YSS 本机对中文身份、否定、属性、单位、跨段例外的交付前核验（MEM6.2 新题 E 已达 320/320 正确、0/100 误交付） | Memvid 无法替代 YSS 的中文条件与例外核验；其 Tantivy 英文分词和英文默认模型在中文场景反不如现有内存 FTS5 + ICU + E5-small 管线 |
| **零落盘与敏感撤回** | [MEM3 FR-06/07](../spec/2026-12-14-bot-claude-mem-search/2026-12-14-bot-claude-mem-search-spec.md)、[MEM4 FR-03](../spec/2026-12-14-bot-memory-evolution/2026-12-14-bot-memory-evolution-spec.md)、[`worker.mjs`](../../workbench-node/claude-mem/worker.mjs)与[`claude-mem-process.ts`](../../workbench-node/src/contexts/bot-cognition/application/search/claude-mem-process.ts)规定：检索副本与向量**永不落盘**，仅存于单工程子进程内存；单条撤回即刻 `fill(0)` 擦除向量；停用/休眠退出进程并核验锁目录无额外文件 | `.mv2` 天生落盘持久化且 Tantivy 使用临时目录；`delete_frame` 仅写墓碑，`vacuum()` 亦不擦除环形 WAL 旧载荷字节。若要满足 MEM3 AC-08/AC-10，每次敏感撤回几乎等价于物理删文件重建，完全丧失持久化索引的意义 |
| **多入口权限隔离** | [MEM3 FR-03](../spec/2026-12-14-bot-claude-mem-search/2026-12-14-bot-claude-mem-search-spec.md)与[`worker.mjs`](../../workbench-node/claude-mem/worker.mjs#L27-L66)要求在打分、排序与截断**之前**按当前授权键集合严格预过滤（覆盖工程、助手、频道与单聊临时忽略项），无权条目不得占名额或影响排序 | Memvid 的 ACL 属于后置过滤，无权条目会先挤占 `top_k` 并参与 BM25 词频统计；若按“工程 × 助手”拆分为多份 `.mv2` 文件，则必须重复存储共享事实并成倍增加锁管理与同步失效风险 |
| **离线、隐私与供应链** | [MEM3 FR-01/05](../spec/2026-12-14-bot-claude-mem-search/2026-12-14-bot-claude-mem-search-spec.md)与[`prepare.mjs`](../../workbench-node/claude-mem/prepare.mjs)要求干净机器断网可用、禁用远端模型与外部上报、SHA-256 校验构建产物、`--ignore-scripts` 安装依赖 | `@memvid/sdk` 默认向 `memvid.com` 发送遥测、必装依赖拉入整套 LangChain/LlamaIndex/云 SDK/OCR 栈、50 MB 扩容耦合 `memvid.com` 签名票据，且增加 46.6 MB（macOS）/ 21.1 MB（Windows）原生二进制 |
| **单引擎架构维护成本** | 工作台已刚完成旧 Rust 本地工作台退役，当前全部本地存储、事务、备份与并发均收敛在 `workbench-node` + SQLite WAL，仅保留轻量原生文件锁模块 `workbench_lock.node` | 引入预编译 `@memvid/sdk` 受制于 50 MB 限制与依赖污染；若为了绕开限制而自行 fork 编译 `memvid-core` Rust 源码并维护 N-API 绑定，则等于在工作台重新引入重型 Rust/C++ 原生工具链与双平台签名负担 |

### 3.2 关于“是否可用自定义多语言向量 + 仅用 `.mv2` 做存储”的反向检验

为防止草率否定，本调研额外检验了一种折中方案：**不采用 `@memvid/sdk` 与内置模型，仅裁剪 `memvid-core` 源码（去掉票据限制和遥测，接入工作台已有 `multilingual-e5-small` 预计算向量，并自行给 Tantivy 接中文分词或禁用词法层）**。

核查结论仍是**不划算**：
1. 工作台当前单工程有效记忆条目规模（共享事实 + 工程私用记忆）通常在百至数千条量级；按 384 维 Float32 估算，10,000 条向量仅占约 15 MB 内存，Node.js 内直接线性点积在毫秒级完成（MEM6.2 实测 300 条热查询含推理 P95 为 30 ms），尚不存在需要磁盘 HNSW 索引才能缓解的规模瓶颈。
2. 一旦自己维护 `memvid-core` fork（改容量限制、换中文分词、修 WAL 敏感字节清零、改 ACL 为前置过滤、维护 macOS ARM64 与 Windows x64 N-API 构建），其长期维护成本远高于在现有 `workbench-node` 内继续按需演进 SQLite + 内存检索。

---

## 四、针对 YSS 工作台的演进建议与重估触发条件

### 4.1 近期行动建议（不引入 Memvid）

1. **Bot 记忆检索**：保持现有 Claude-Mem 内存 Worker + `multilingual-e5-small` + YSS MEM6.2 规则核验不变，优先按[MEM6.2 验收摘要](2026-12-14-bot-chinese-memory-acceptance.md)收口旧样本中缺少环境/身份前提与地点表达造成的漏查，并补齐真实对话场景下的可引用性与模型采纳率观察。
2. **长会话与知识库**：长会话继续按[2026-12-12 调研](2026-12-12-bot-context-management-research.md)基于 SQLite 治理历史选择、大工具结果控制与人工交接；LLM Wiki 继续保持只读浏览原生 Markdown 与真实引用图谱，若未来立项 Wiki 语义检索，优先复用已有本机 E5 Worker 与 ICU 分词，不另起存储栈。
3. **吸收可迁移理念**：在后续 MEM4/Wiki/存储维护迭代中，按需吸收三点工程思路——保留完整条件原文优先于黑盒摘要、提供“按历史时点回看有效结论”视图、强化本机索引自检与可复核修复能力。

### 4.2 重新评估 Memvid（或同类单文件容器）的触发条件

只有当以下任一前置条件出现**可核实的产品需求或实测瓶颈**时，才建议重新立项评估单文件向量/知识容器（届时应将 `memvid-core` 与 `SQLite + sqlite-vec/FTS5`、纯 DuckDB/Parquet 等方案放在同一任务上横向实测）：

1. **出现明确的“单文件离线知识胶囊分发”产品需求**：例如需要将成百上千份只读规格、历史归档或客户交付材料打包为一个可加密、可跨设备/跨组织离线移交且免部署检索的独立文件（类似 `.mv2e` 场景），且业务接受该胶囊“整包签发/整包替换”，不承载 YSS 实时敏感单条撤回。
2. **实测证明内存态向量扫描成为瓶颈**：在真实授权样本中，单工程需在线语义检索的有效资料扩展至十万级片段以上（例如纳入整仓大文档/海量历史归档），实测显示现有纯内存向量扫描导致内存占用或查询 P95 不可接受。
3. **上游生态状态显著改善**：若重新考察 Memvid 本身，还需先核实其上游是否恢复持续维护、官方是否移除自托管容量票据限制、提供精简无遥测的核心包并补齐 CJK 分词支持。

---

## 五、证据边界与未执行事项

- **本地基线**：`yss-cli` 本地 `main` 提交 `10c458f1`（2026-12-25），查阅了既有记忆规格（MEM3、MEM4）、产品知识库规格、Rust 退役规格、三份既有调研报告及 `workbench-node/claude-mem/` 与 `bot-cognition/application/search/` 源码。
- **外部一手来源**：GitHub API 仓库元数据与近 12 条提交记录、crates.io `memvid-core@2.0.140` 源码归档、npm registry `@memvid/sdk@2.0.160`、`@memvid/sdk-darwin-arm64@2.0.160` 与 `@memvid/sdk-win32-x64-msvc@2.0.160` 元数据与解包代码。
- **通道限制与未执行验证**：
  - 本次以静态源码审计与架构/规格对照为主，**未在本机安装或执行 `@memvid/sdk` 运行时基准测试**，未直接实测其 `.mv2` 读写耗时、RAM 占用或 LoCoMo 论文复现分数（公开材料报道其 LoCoMo 约 85.65% 来自 Memvid 官方基准，未独立复现）。
  - GitHub 未认证 REST API 在查询 open issues 详情时触发了频率限制，未能逐条遍历全部 45 条开放议题正文；仅确认了开放数量、提交时间线与源码注释中提及的 `#194`/`#196`/`#215`/`#230` 等历史缺陷。
  - 本次仅新增本调研文档，未修改任何产品代码、规格、依赖或用户数据，未执行构建、提交、推送或发布。
