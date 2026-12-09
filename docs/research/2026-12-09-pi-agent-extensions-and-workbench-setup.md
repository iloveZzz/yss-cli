# Pi Agent 扩展插件能力、去默认安全沙箱架构调整与 YSS 工作台安装体系深度调研

> **调研基准日**：2026-12-09  
> **研究范围与一手证据源**：
> - **Pi Agent 本体与官方文档**：本机已装 `@earendil-works/pi-coding-agent@1.8.0`（`~/.npm-global/lib/node_modules/@earendil-works/pi-coding-agent/`，`package.json`、`docs/{cli,settings,codemode,mcp,packages,rpc-extension-ui,security}.md`）及 2026-12-09 npm Registry 实查元数据
> - **本机 Pi 用户配置与已装扩展源码**：`~/.pi/agent/settings.json`、`~/.pi/agent/npm/package.json`、`~/.pi/agent/extensions/` 与 `node_modules/` 中 `pi-web-access@0.48.0`、`pi-subagents@0.90.0`、`pi-mcp-adapter@7.0.1`、`betterwright@2.9.1`、`@plannotator/pi-extension@0.29.26`、`@narumitw/pi-btw@0.65.0`（npm 最新 `0.66.0`）源码核验，以及 npm 实查 `@ian-pascoe/pi-lsp@0.15.6`、`pi-lens@4.6.0`、`pi-context-view@0.9.1`、`@nredd/pi-plan-mode@0.59.3-nredd.6`、`pi-fff@0.1.14`
> - **YSS 工作台现状与历史裁决**：本仓 `/Users/zhudaoming/Projects/yss-cli`（`HEAD=9140726` / `v3.25.2`），核查 `workbench-node/src/`、`ui/src/`、`src/workbench/managed_pi.rs`、`workbench-node/electron-builder.yml`、`docs/{workbench,desktop-build,workbench-node-api-audit}.md`、相关 `docs/spec/` 及 Git 提交历史（`6a6a3bd`、`fe1bbe5`、`1e067c3`、`e0ebe0c`）
>
> **方法纪律**：本文严格区分 **已核实事实**、**历史护栏与反向证据**、**已确认业务裁决**、**推断与方案建议** 及 **未知与待验证限制**；作为后续新建主规格《Pi Agent 去默认沙箱运行与扩展安装管理》的上游事实基线。

---

## 1. 核心结论与已确认业务裁决

### 1.1 调研核心结论

1. **当前 Pi 现状存在「运行态强隔离屏蔽」与「安装体系断层」两大缺口（已核实事实）**：
   - 本机及 npm 最新版 `@earendil-works/pi-coding-agent@1.8.0` 已原生内置 `builtin:mcp`、`builtin:codemode`、`builtin:tool-search`、`builtin:llama.cpp`，不再是早期仅有基础四工具的裸壳；
   - YSS 工作台现役 `workbench-node` 运行 Pi 时强制套用 macOS `/usr/bin/sandbox-exec` + `--no-builtin-tools --no-extensions --no-mcp --offline` + 空目录 `privateCwd`，导致本机已安装的 Pi 扩展在工作台内完全失效，同时硬阻断非 macOS 平台；
   - Electron 迁移并在 `6a6a3bd` 物理清理旧 Tauri `desktop/` 后，工作台失去受管 Pi 安装/更新能力，[Settings/index.vue](../../ui/src/views/Settings/index.vue#L85-L95) 仍依赖已失效的 `window.__YSS_DESKTOP_SETTINGS_URL__`，且实查 [electron-builder.yml](../../workbench-node/electron-builder.yml#L16-L18) 证实 Electron 仅随包 `node`（24.14.1）而**未随包 `npm` CLI**。
2. **是否需要默认安装 Pi 扩展插件（裁决与选型结论）**：
   - **需要，采用「Pi 1.8 原生内置底座 + 按研发角色一键预设套件 + 推荐目录按需加装」三层结构**。
   - 去掉默认 OS 安全沙箱并共用 `~/.pi/agent` 后，所有**工具型扩展**（`pi-web-access`、`pi-subagents`、`@ian-pascoe/pi-lsp`/`pi-lens`、`betterwright`、`builtin:mcp`/`pi-mcp-adapter`、`builtin:codemode`）均可在工作台 Bot 与终端 Pi 中双向直接生效；唯独强依赖 `ctx.ui.custom()` 的纯终端 TUI 扩展（如 `@narumitw/pi-btw`、`pi-context-view`、`pi-interactive-shell`）受 RPC 协议本身限制，仍仅在终端 Pi 生效。

### 1.2 2026-12-09 会话已确认的业务与架构裁决

以下 5 项方向已在 2026-12-09 调研澄清中获用户确认，作为后续编制 Spec 的上位依据：

| 编号 | 裁决主题 | 已确认方向 |
| --- | --- | --- |
| **前置架构调整** | 安全沙箱定位 | **除非特别指定，不要上安全沙箱**。OS 级 `sandbox-exec` 从默认强制/Fail-Closed 转为显式按需指定（opt-in）。 |
| **A1** | 权限与运行模式 | **保留逻辑权限 + 去默认 OS 沙箱**：默认直跑不套 `sandbox-exec`，继续由工作台 `EditServer` 承接三档文件权限（`仅工作区`/`先询问`/`完全访问`）并按开关挂载扩展/MCP，仅在特别指定时启用 OS 沙箱。 |
| **A2** | 扩展配置作用域 | **与本机终端共用同一份 `~/.pi/agent` 配置**：不拆分双作用域，工作台与终端共享同一套扩展清单（`~/.pi/agent/settings.json` 与 `~/.pi/agent/npm/`）。 |
| **A3** | 默认安装尺度 | **按研发角色提供一键预设套件**：安装向导默认预选组合包（如联网 + 子代理等），接受前置依赖体检与较长首装耗时。 |
| **A4** | Pi 本体安装归属 | **本机已有兼容 Pi 优先复用 + 缺失或用户自选走工作台受管安装**：支持镜像源与代理配置，离线 `.tgz` 导入作为高级项规划。 |

---

## 2. 现状深度核查（已核实事实）

### 2.1 Pi Agent 1.8.0 本体能力与协议硬边界

| 维度 | 已核实事实（2026-12-09） | 证据来源 |
| --- | --- | --- |
| **版本与基线差距** | `@earendil-works/pi-coding-agent` 本机与 npm `latest` 均为 `1.8.0`，要求 `node >= 22.19.0`，入口为 `dist/bundle/cli.js`；本仓旧 Rust 代码基线 `BASELINE` 仍为 `1.6.1`。 | `~/.npm-global/.../pi-coding-agent/package.json`、[managed_pi.rs](../../src/workbench/managed_pi.rs#L11-L14) |
| **内置工具（8 个）** | `read`、`bash`、`powershell`、`edit`、`write`、`grep`、`find`、`ls`（默认开启前 4 个，支持 `defaultTools` / `--tools` 增删，支持 `--no-builtin-tools` 全关）。 | `~/.npm-global/.../docs/settings.md`（L41-L63） |
| **内置扩展（4 个）** | `builtin:mcp`、`builtin:codemode`、`builtin:tool-search`、`builtin:llama.cpp`。默认加载，可在 `settings.json` 通过 `extensions: ["-builtin:<name>"]` 关闭；即使传 `--no-extensions`，仍支持 `-e builtin:<name>` 白名单加载。 | `~/.npm-global/.../docs/settings.md`（L167）、`docs/cli.md`（L198-L207） |
| **原生 Codemode** | 内置 QuickJS WASI 沙箱（无 Node API、无文件系统、无网络），模型写异步 JS 并行调用当前会话已注册工具并裁剪大结果，支持 `store/load` 与非 LLM 模型调用。 | `~/.npm-global/.../docs/codemode.md`（L1-L65） |
| **原生 MCP** | 支持 stdio 与 Streamable HTTP、OAuth、`codemode`/`deferred`/`direct`/`hidden` 工具暴露档位与 MCP Resources；MCP 工具调用经 Pi `tool_call` 管道。 | `~/.npm-global/.../docs/mcp.md` |
| **RPC 扩展 UI 硬边界** | `--mode rpc` 下 `ctx.mode === "rpc"` 但 **`ctx.hasUI === true`**。对话类方法（`select`/`confirm`/`input`/`editor`）发出 `extension_ui_request` 并**阻塞等待客户端回发 `extension_ui_response`**；火后即忘类（`notify`/`setStatus`/`setWidget`/`setTitle`）无需应答；**`ctx.ui.custom()` 返回 `undefined`**，Footer/Header/Theme/自定义编辑器为 no-op。**该限制属于 RPC 协议边界，去掉 OS 沙箱后依然存在。** | `~/.npm-global/.../docs/rpc-extension-ui.md`（L1-L26） |
| **包管理与依赖机制** | `pi install/remove/update/list/config` 维护 `~/.pi/agent/settings.json` 与 `~/.pi/agent/npm/`，支持 `npm:`、`git:`、URL 与本地路径；调用 `settings.json` 的 `npmCommand`（默认 `npm`）拉取 npm 包。宿主向扩展注入 `@earendil-works/pi-{ai,agent-core,coding-agent,tui}` 与 `typebox`（1.x）。 | `~/.npm-global/.../docs/packages.md`（L7-L116）、`docs/settings.md`（L147） |
| **官方安全模型** | Pi 官方明确声明：扩展、包安装器、语言服务器及子进程与 Pi 进程拥有同等 OS 账户权限；项目信任（`defaultProjectTrust` / `trust.json`）在 RPC 非交互模式下无弹窗，`ask`/`never` 跳过项目受保护资源，`--approve`/`--no-approve` 覆盖。 | `~/.npm-global/.../docs/security.md`（L3-L82） |
| **本机 `~/.pi/agent` 实况** | `settings.json` 含 `extensions: ["-builtin:mcp"]`、`defaultProjectTrust: "never"`；已装 6 个 npm 包：`pi-mcp-adapter@7.0.1`、`pi-web-access@0.48.0`、`pi-subagents@0.90.0`、`@plannotator/pi-extension@0.29.26`、`@narumitw/pi-btw@0.65.0`、`betterwright@2.9.1`；`extensions/` 下另有 4 个本地脚本：`magpie.ts`、`orca-agent-status.ts`、`orca-prefill.ts`、`orca-titlebar-spinner.ts`。 | `~/.pi/agent/settings.json`、`~/.pi/agent/npm/package.json`、`~/.pi/agent/extensions/` |

### 2.2 YSS 工作台（`yss-cli@3.25.2`）运行与安装现状

1. **三处强制 OS 安全沙箱（`/usr/bin/sandbox-exec`）落点**：
   - **Pi 运行器**：[pi-runtime.ts](../../workbench-node/src/contexts/agent-runtime/pi/pi-runtime.ts#L30-L42) 固定注入 `--mode rpc --offline --no-builtin-tools --no-extensions --no-mcp --no-approve --no-prompt-templates --no-context-files --no-themes --no-skills`；[L919-L1035](../../workbench-node/src/contexts/agent-runtime/pi/pi-runtime.ts#L919-L1035) 创建临时配置目录仅拷贝 `~/.pi/agent/*.json`（不含 `npm/` 与 `extensions/`），以空目录 `privateCwd` 启动并强制包裹 macOS `sandbox-exec`（缺 `sandbox-exec` 时 503 Fail-Closed）；[pi-adapter.ts](../../workbench-node/src/contexts/agent-runtime/pi/pi-adapter.ts#L95-L97) 的 `isIsolatedReady` 要求 `probe.status.sandboxReady === true`。
   - **DSH ACP 运行器**：[dsh-acp.ts](../../workbench-node/src/contexts/agent-runtime/dsh/dsh-acp.ts#L782-L811) 同样强制包裹 `sandbox-exec`，并基于 `DELIVERY_DISABLED_PLUGINS`（21 项）和 `KNOWN_DSH_PLUGINS`（105 项）写隔离 `cordis.patch.yml` 禁用宿主工具插件。
   - **Mandate 受控验证器**：[scoped-verifier.ts](../../workbench-node/src/contexts/execution-sandbox/infrastructure/scoped-verifier.ts#L788-L824) 与 [L1075](../../workbench-node/src/contexts/execution-sandbox/infrastructure/scoped-verifier.ts#L1075) 在断网与凭据剥离的 `sandbox-exec` 中执行 `run_verifier` 验证命令。
2. **受控工具桥与 RPC 事件处理现状**：
   - [edit-server.ts](../../workbench-node/src/contexts/agent-runtime/shared/edit-server.ts) 暴露 13 个受控工具（文件 4：`list_files`/`read`/`edit`/`write`；交互计划 2：`ask_bot_question`/`update_plan`；对话搭建 3：`ask_structured_input`/`inspect_bot_setup`/`propose_bot_setup`；受控验证 1：`run_verifier`；只读检索 3：`search_memory_and_history`/`read_project_wiki`/`read_skill`），经 [pi-runtime.ts](../../workbench-node/src/contexts/agent-runtime/pi/pi-runtime.ts#L617-L836) 生成临时 `yss-edit-ext.mjs` 1:1 桥接；
   - [pi-runtime.ts](../../workbench-node/src/contexts/agent-runtime/pi/pi-runtime.ts#L1187-L1375) **未处理 `extension_ui_request`**，任何扩展发出阻塞对话框都会导致该轮挂起。
3. **Electron 迁移后的安装体系断层与随包运行时实况**：
   - [2026-12-06-workbench-electron-migration-spec.md](../spec/2026-12-06-workbench-electron-migration/2026-12-06-workbench-electron-migration-spec.md#L36-L56) 仅将「本机工具诊断」纳入迁移范围，未对旧 Tauri 的本机工具安装、受管 Pi 安装/更新或 `__YSS_DESKTOP_SETTINGS_URL__` 作出迁入或废弃裁决；提交 `6a6a3bd` 物理清理了整个 `desktop/`（含旧 `pi_macos.rs`/`pi_staging.rs`/`pi_windows.rs`/`updates.rs`）；
   - [2026-12-07-workbench-rust-retirement-and-wal-spec.md](../spec/2026-12-07-workbench-rust-retirement-and-wal/2026-12-07-workbench-rust-retirement-and-wal-spec.md#L159-L160) 已定稿退役旧 Rust 本地工作台服务端（提交 `fe1bbe5` 已删旧 Rust HTTP 服务，`src/workbench/managed_pi.rs` 与 `src/workbench/pi/` 仅因旧回退分支暂留代码树，现役 `workbench-node` 不读取它们）；
   - 新 Electron 主进程 [desktop.ts](../../workbench-node/src/desktop.ts#L340-L357) 仅提供基础「桌面设置」信息弹窗，未注入 `__YSS_DESKTOP_SETTINGS_URL__`；[pi-environment.ts](../../workbench-node/src/contexts/agent-runtime/pi/pi-environment.ts#L110-L169) 仅查 `YSS_PI_EXECUTABLE` 与 `PATH`/常见目录；[system-jobs.ts](../../workbench-node/src/transport/http/routes/system-jobs.ts#L34-L41) 只有只读 `/api/system`；
   - **关键实查事实**：[electron-builder.yml](../../workbench-node/electron-builder.yml#L16-L18)、[desktop-build.md](../desktop-build.md#L13) 及磁盘 `workbench-node/runtime/` 证实，Electron 仅随包单个 `node` 二进制（24.14.1 ARM64）和 `LICENSE`，**并未随包 `npm` CLI**。
4. **现役前端 Pi 引导缺失与刷新缺陷**：
   - [Settings/index.vue](../../ui/src/views/Settings/index.vue#L85-L95) 仅在 `window.__YSS_DESKTOP_SETTINGS_URL__` 存在时渲染安装按钮，当前 Electron / 浏览器 / DSH 下恒隐藏；
   - `ui/src/views/Bots/` 下（`index.vue`、`BotRuntimeFields.vue`、`BotScopeDialog.vue`、`BotSetupGuidePanel.vue`、`ChannelFields.vue`）无任何 Pi 安装入口或跳转链接；
   - **刷新透传 Bug**：[workbench-bots.ts](../../ui/src/services/workbench-bots.ts#L21-L27) 与 [workbench-agent.ts](../../ui/src/services/workbench-agent.ts#L184-L203) 在 `host === 'pi'` 时丢弃了 `refresh=1`，导致 Bots 页点「重新检测 / 重试读取」无法强制穿透后端 20s `piCache` 与 60s `loginCache`（目前只有「本机设置」的 `GET /api/system?refresh=1` 真正传 `force = true`）。

---

## 3. 历史护栏与反向证据

放松默认安全沙箱并共用 `~/.pi/agent` 扩展，与既往部分规格护栏存在明确张力，必须在后续 Spec 中显式界定、不得静默覆盖：

1. **既往「5 层运行封闭 / 禁外链 / 禁黑盒子代理」红线**：
   - [2026-12-08-workbench-ddd-architecture-evolution-spec.md](../spec/2026-12-08-workbench-ddd-architecture-evolution/2026-12-08-workbench-ddd-architecture-evolution-spec.md#L159)（FR-10 护栏⑤）、[2026-12-06-bot-spec-delivery-spec.md](../spec/2026-12-06-bot-spec-delivery/2026-12-06-bot-spec-delivery-spec.md#L68-L70) 及 [2026-12-07-bot-bounded-autonomy-spec.md](../spec/2026-12-07-bot-bounded-autonomy/2026-12-07-bot-bounded-autonomy-spec.md#L116-L189) 曾规定禁 Shell/第三方扩展/MCP、L0/L1/Advisor 零外链抓取与 OS Seatbelt 隔离；
   - 因此去默认沙箱后，**零工具纯分析链路**（L0 MR 分诊、L1-Draft、Advisor/Committee、记忆整理）仍须保持零工具与零外链扩展；**工作台凭据隔离**（`cleanPiEnvironment` 不传 `session.token`）仍须强制保持。
2. **「保留三档逻辑权限（A1）」与有副作用扩展的绕过风险**：
   - [2026-12-09-bot-runtime-settings-spec.md](../spec/2026-12-09-bot-runtime-settings/2026-12-09-bot-runtime-settings-spec.md#L56-L75) 承诺「仅工作区」零写盘、「先询问」首次写入前暂停确认；
   - 去 OS 沙箱后，若在「仅工作区」或「先询问」档位直接加载会派生独立子 `pi` 进程（带原生 `bash`/`write`）的 `pi-subagents` 或写盘型 MCP，将从逻辑上绕过 `EditServer` 闸门，必须明确权限档位与扩展放行的联动规则。
3. **`pi-web-access@0.48.0` 源码实查的隐蔽行为**：
   - `index.ts:1479` 用 `ctx?.hasUI !== false` 判断是否可启动 Curator 交互审核页，而 RPC 模式下 `ctx.hasUI` 为 `true`——若 `web-search.json` 将 `workflow` 配为 `summary-review`，会在工作台后台启本地 HTTP 并尝试弹出浏览器；
   - `gemini-web-config.ts`、`github-extract.ts`、`video-extract.ts` 分别包含浏览器 Cookie 读取（默认 `allowBrowserCookies: false`）、GitHub 仓库克隆到临时目录、本地视频分析能力，工作台向导/配置面板需提供可见开关与安全默认值（`autoOpenBrowser: false`、`allowBrowserCookies: false`）。
4. **共用 `~/.pi/agent` 带来的配置互扰**：
   - 本机 `extensions/` 中含终端宿主专属脚本（`orca-*.ts`、`magpie.ts`）；`pi-mcp-adapter` 与 `builtin:mcp` 互斥；工作台关闭宿主自动压缩不得直接改写用户 `~/.pi/agent/settings.json`，应改走 RPC `set_auto_compaction(false)`。

---

## 4. 插件全景评估与按研发角色一键预设套件（2026-12-09 核实）

### 4.1 四套按研发角色的一键预设套件（建议）

| 预设套件 | 包含能力（均已核实 2026-12-09 npm 版本） | 前置依赖与耗时 | 工作台 & 终端生效面 |
| --- | --- | --- | --- |
| **标准研发套件（向导默认选中）** | **内置**：`builtin:codemode`、`builtin:mcp`、`builtin:tool-search`<br>**扩展**：`pi-web-access@0.48.0` + `pi-subagents@0.90.0` | 零外部二进制前置依赖（仅需 Node ≥ 22.19） | 工作台 + 终端双可用（`pi-subagents` 随权限档位受控） |
| **深度代码工程套件** | 标准研发套件 + **`@ian-pascoe/pi-lsp@0.15.6`**（备选 `pi-lens@4.6.0`） | 需本机已装对应语言服务器（`tsserver`/`jdtls`/`pyright`/`rust-analyzer`/`gopls`），向导前置体检 | 工作台（绑定项目且使用项目 `cwd` 时）+ 终端双可用 |
| **前端与 E2E 验收套件** | 标准研发套件 + **`betterwright@2.9.1`** | 需 **Bun ≥ 1.4.0** + 首次执行 `betterwright setup` 下载 BetterChromium（耗时较长） | 工作台 + 终端双可用 |
| **轻量纯净底座** | 仅 Pi `1.8.0` 本体 + 内置 `builtin:codemode` / `builtin:mcp` / `builtin:tool-search` | 最快，零第三方包 | 工作台 + 终端双可用 |

### 4.2 社区扩展分级矩阵（已核实版本与兼容性）

| 分级 | 扩展 / 能力 | 核实版本 | 兼容 Pi 1.8 | 生效范围 | 评估依据与注意事项 |
| --- | --- | --- | --- | --- | --- |
| **原生底座** | `builtin:codemode` / `builtin:mcp` / `builtin:tool-search` | Pi `1.8.0` 内置 | 是 | 工作台 + 终端 | 零外部安装，优先启用。 |
| **默认预设** | `pi-web-access` | `0.48.0` | 是（Node ≥ 22.19） | 工作台 + 终端 | 联网检索、网页/PDF 抽取、来源核验；免 Key 可用 Exa/DDG，支持 Codex/Kimi 登录与内网 SearXNG；需防 RPC 下误触发 Curator 弹窗。 |
| **默认预设** | `pi-subagents` | `0.90.0` | 是（`pi-ai >= 1.2`） | 工作台 + 终端 | `scout`/`reviewer`/`worker`/`researcher` 多子代理并行分工；须与工作台三档文件权限联动。 |
| **角色预设** | `@ian-pascoe/pi-lsp` / `pi-lens` | `0.15.6` / `4.6.0` | 是（`typebox >= 1`） | 工作台（绑定项目）+ 终端 | 语义跳转与改后诊断；要求 Pi 在真实项目检出 `cwd` 下运行并依赖本机语言服务器。 |
| **角色预设** | `betterwright` | `2.9.1` | 是（需 `bun >= 1.4`） | 工作台 + 终端 | 持久化浏览器、截图取证 `browser_evidence`；需在向导做 Bun 前置检查与下载耗时提示。 |
| **进阶可选** | `pi-mcp-adapter` | `7.0.1` | 是（`^1.0.0`） | 工作台 + 终端 | 懒启动、闲置回收、OS Keychain、语义工具搜索；**与 `builtin:mcp` 互斥**，安装须同步写 `-builtin:mcp`。 |
| **终端可选** | `@narumitw/pi-btw`、`pi-context-view`、`@nredd/pi-plan-mode`、`@plannotator/pi-extension` | `0.66.0` / `0.9.1` / `0.59.3-nredd.6` / `0.29.26` | 是 | **仅终端 TUI / 独立评审** | 前三者强依赖 `ctx.ui.custom()`，RPC 无效；`plannotator` 弹独立 Web UI 与工作台审阅重叠。界面须清晰标注「仅终端生效」。 |
| **不推荐** | `pi-fff` | `0.1.14` | **旧依赖** | — | `peerDependencies` 仍依赖旧 `@sinclair/typebox`。 |
| **不推荐** | `pi-interactive-shell` | `0.18.0` | 是 | — | 强 TUI Overlay 绑定且与工作台 PTY 终端重叠。 |
| **不推荐** | `@gotgenes/pi-permission-system`、`cc-safety-net` | `47.0.0` / `2.9.2` | 是 | — | 阻塞型 `ctx.ui.confirm` 与工作台 `EditServer` 权限机制重叠且在 RPC 下易触发自动取消。 |

---

## 5. 架构调整、安装方式与界面方案建议（推断与建议）

### 5.1 运行时架构调整要点

1. **OS 安全沙箱改为显式 opt-in**：默认不包裹 `/usr/bin/sandbox-exec`，解除非 macOS 硬阻断；仅在会话/助手/任务特别指定「启用安全沙箱」时进入 Seatbelt 强隔离。
2. **直跑下保留 `EditServer` 逻辑权限与项目 `cwd`**：保留 `--no-builtin-tools` 与 `yss-edit-ext.mjs` 承接三档文件权限及 YSS 交互/计划/Wiki 工具；取消默认 `--no-extensions --no-mcp`，直接复用 `~/.pi/agent`；绑定项目检出且处于允许档位时以项目检出作为 Pi `cwd`，独立单聊沿用临时空目录。
3. **非侵入关闭宿主自动压缩 + `extension_ui_request` Fail-Safe**：通过 RPC `set_auto_compaction(false)` 关闭本轮压缩，不污染用户 `settings.json`；在 `pi-runtime.ts` 补齐 `extension_ui_request` 处理（通知类入追踪流，阻塞对话框在未桥接前自动回复 `cancelled: true` 并告警）。
4. **工作台 RPC 运行期跳过名单 + 修复前端 `refresh=1`**：提供不影响 `~/.pi/agent/settings.json` 的工作台跳过列表（用于忽略 `orca-*.ts` 等终端专属脚本），并修复 `workbench-bots.ts` / `workbench-agent.ts` 丢失 `refresh=1` 的缺陷。

### 5.2 安装方式要点

1. **解决 Electron 无随包 `npm` CLI 缺口**：优先检测复用本机 `npm`/`pnpm`，在零开发环境机器上提供随包精简包安装能力（或受验便携安装器），支撑 Pi 本体与 `pi install` 扩展装包。
2. **外部优先复用 + 缺失/自选受管安装**：探测优先级为 `YSS_PI_EXECUTABLE` → 本机兼容外部 Pi（`>=1.8.0`）→ 工作台受管目录 `tools/pi-active.json`。受管安装沿用隔离暂存（`--ignore-scripts`）、清单校验、版本与 RPC/工具握手、无在途作业原子切换与一键回滚，支持镜像源、代理与高级离线 `.tgz` 导入。
3. **共享扩展生命周期**：统一经激活 Pi 维护 `~/.pi/agent/settings.json` 与 `npm/`；内置套件前置依赖自检（Bun、语言服务器）、`builtin:mcp` vs `pi-mcp-adapter` 互斥提示、以及本地手工 `.ts` 脚本只读保护。

### 5.3 统一安装界面要点（Vue 3 + shadcn-vue）

- **主管理页**：在「本机设置」新增 **`Pi 与扩展`** Tab，取代已失效的 `__YSS_DESKTOP_SETTINGS_URL__`，集中展示 Pi 运行时状态与来源切换、默认运行模式、4 个内置能力开关、角色预设套件卡片、已安装清单（附「工作台+终端 / 仅终端 TUI / 本地宿主脚本」徽章与工作台跳过开关）以及自定义安装入口。
- **首次安装三步向导（居中 Dialog）**：Step 1 探测/选择 Pi 来源与网络（镜像源/代理/离线 `.tgz`）→ Step 2 选择研发角色预设套件并实时展示前置依赖体检与 `pi-web-access` 安全默认项 → Step 3 实时安装日志、握手校验与模型 `/login` 引导。
- **场景触发入口**：在「Bot 工作区」缺省/未就绪提示中直达安装向导或 `/login` 引导；在「运行设置弹窗」(`BotScopeDialog.vue`) 呈现当前默认直跑模式、特别指定安全沙箱开关与生效扩展摘要。

---

## 6. 未知、局限与待实机验证项

1. **未执行实机运行验证**：本文基于源码、文档、本机配置与 npm 元数据核查，尚未在实机验证：① Windows x64 下非沙箱启动 Pi `1.8.0` RPC 与 `yss-edit-ext.mjs`；② 不改写 `settings.json` 仅靠 RPC `set_auto_compaction(false)` 在 Pi `1.8.0` 长会话中的实际生效情况；③ `pi-subagents@0.90.0` 与 `@ian-pascoe/pi-lsp@0.15.6` 在 `--no-builtin-tools` + 外部 `yss-edit-ext.mjs` RPC 模式下的工具共存表现。
2. **待进入 Spec 前澄清的业务细节**：①「去默认沙箱」是否仅覆盖 Pi 运行时，还是同步调整 DSH ACP 与 Mandate `Scoped Verifier`；②「仅工作区 / 先询问」档位下遇到写盘型扩展（如 `pi-subagents`）的联动规则；③ 多入口（桌面 / 浏览器 / DSH）的写操作权限边界及 Windows x64 是否纳入本期同步验收；④ 本次 Spec 是否同步产出交互说明与独立高保真原型。
