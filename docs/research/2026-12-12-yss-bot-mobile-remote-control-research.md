# YSS Bot 移动端远程连接、操控与引导深度调研报告

> **调研基准日**：2026-12-12 · **状态**：已完成社区调研、源码与双宿主协议核查，以及全部 18 项核心决策澄清（`MOB-01`–`MOB-18`，含独立 Spec 审查增量澄清）\
> **面向对象**：YSS 工作台产品、架构与客户端研发\
> **研究范围与一手证据源**：
> - **YSS Bot 桌面端现状**：`/Users/zhudaoming/Projects/yss-cli`（分支 `main`，`HEAD=aac3e6b` 含当前工作树源码审计：`workbench-node/src/`、`ui/src/`、`docs/workbench.md` 及既往 3 份 Bot 调研报告 `2026-12-07` / `2026-12-08` / `2026-12-10`）
> - **用户指定社区产品（截至 2026-12 公开资料与本机已装技能/文档交叉核实）**：
>   1. **Orca**（`stablyai/orca` / `orca.dev`：Orca Desktop、Orca Mobile、Remote Orca Server、Orca Bots）
>   2. **Paseo**（`getpaseo/paseo` / `paseo.sh` + `getpaseo/paseo-relay` + 官方生态插件 `@oliexe/paseo-bots`）
>   3. **OpenBot**（`nightly-labs/openbot` / `openbot.run` / `useopenbot.com`：Desktop、Mobile Connect、Expo Mobile App、noVNC Computer）
>   4. **Grok Bot**（xAI `grok.com`：Persistent Cloud Computer、Live Preview、Teach a Task、Mobile Companion）
> - **社区对照标杆**：**Happy / Happier**（`happy.engineering` / `happier.dev`）、**Claude Code Remote Control**（`/rc`）、**OpenClaw**（原 Clawdbot，含安全事故反例）
>
> **方法纪律**：严格遵循 `yss-research`、`grilling` 与 `yss-write-docs` 规范，正文显式区分 **已核实事实**、**历史约束与反向证据**、**已确认澄清决定（`MOB-01`–`MOB-10`）** 及 **未知与通道限制**；本文作为下游《YSS Bot 移动端》产品 Spec 与架构设计的上游权威依据。

---

## 一、核心结论与顶层建议

**结论 1：YSS Bot 具备极佳的「前后端解耦底座」，无需推倒重来，但必须补齐 4 块远程基础设施。**
源码实查确认（`yss-cli@aac3e6b`），YSS Bot 的全部业务控制面（对话、单轮事件流、总览、待答、写审批、结构化收集卡、下轮补充队列、中止/撤权、委派树、图片上传）均承载于独立 Node 24 服务 **`workbench-node` 的 HTTP + WebSocket/NDJSON API**，**不依赖 Electron IPC**。但现状存在 4 个阻断移动端接入的硬缺口：① 强锁定 `127.0.0.1` 回环与同源校验，无跨网穿透或中继；② 纯内存 8 小时会话令牌且随服务重启失效，无设备扫码配对、独立吊销与端到端加密（E2EE）；③ 无后台推送通道（仅有拉取式 `desktopNotificationPage`）；④ Electron 以 `--parent-stream` 绑定拉起 `workbench-node`，关闭桌面窗口或休眠会级联终止进程，且重启导致运行中轮次中断、内存审批等待队列丢失。

**结论 2：移动端定位为「本人受信任主设备的远程高权指挥舱（High-Privilege Mobile Console）」，而非桌面三栏的等比缩放。**
社区实践（Orca / Paseo / OpenBot / Grok Bot / Happy）的共同收敛方向是：**桌面/常驻主机承担重执行、代码沙箱与凭证驻留，手机承担「异步推送感知 → 快速审批与高权接管 → 实时轮中引导（`steer`）/排队/改向 → 轻量进度、Diff 与截图观测」**。结合首版澄清决定（`MOB-05` / `MOB-05a`），YSS 移动端将在严守 **5 层封闭沙箱与 Spec 账本护栏** 的前提下，采用「**按设备在桌面端显式勾选解锁 L3 高权 + 生物识别二次核验（10 分钟短时提权窗）+ 元配置留桌面 + 全量 `deviceId` 审计与一键吊销**」机制，兼顾主手机完整操控能力与防误触/防失窃纵深防御。

**结论 3：社区四类产品给出了清晰的架构取舍镜鉴——「学 Paseo 的 Daemon/E2EE 中继、三态引导与多机联邦、学 Orca 的常驻无头服务与持久收件箱、学 Happy 的零知识推送与审批防误触、学 Grok Bot 的画面投影观测与高危门控、坚决避开 OpenBot 的纯 WebRTC 穿墙坑与 OpenClaw 的裸奔 WebSocket RCE 坑」。**

**结论 4：经首版 10 项核心决策澄清（见第七章 `MOB-01`–`MOB-10`），已收敛出确定性的三阶段落地蓝图。**
- **网络与常驻底座（`MOB-01` / `MOB-04`）**：保持 `workbench-node` 监听 `127.0.0.1` 不变，支持 **桌面托盘保活 + 独立无头 `yss workbench daemon`**，移动端原生按 **多主机（`hosts[]`）** 建模；网络走 **「出站自托管零知识 E2EE Relay（X25519 + AES-256-GCM）+ 局域网/Tailscale 直连」双模协议**，单条多路复用 WebSocket + `job_events.id` 游标续传。
- **引导与观测体验（`MOB-06` / `MOB-07` / `MOB-08` / `MOB-10`）**：首版即改造 `AgentExecutionPort` 与 Pi/DSH 协议，上线带审计与防丢兜底的完整三态引导（**`steer` / `queue` / `interrupt`**）；复用既有 `embedded-browser/projection` 与 `cua-driver` 截屏实现**轻量实时截图帧投影**；内置端侧原生 **按住说话转文字（ASR）** 核对发送；桌面与手机**草稿按端隔离互不阻塞**，主机离线仅存本地草稿、重连核对后手动发送。
- **载体、推送与首发节奏（`MOB-02` / `MOB-03` / `MOB-09`）**：采用 **Capacitor 封装专属精简 Vue 3 移动视图**构建独立 App（协议与加密层抽离为平台无关 TS 包）；推送采用 **iOS 原生 APNs + 可选企微/飞书脱敏通知桥 Deep Link 拉起 App（Android 可选配 FCM）** 的零明文双通道；首版以 **iOS（TestFlight）+ Android（直装 APK）双端同步内测首发**，公开商店上架留作后续阶段。

---

## 二、YSS Bot 桌面端现状深度盘点（已核实事实）

> 核查基线：`/Users/zhudaoming/Projects/yss-cli`，分支 `main`，最新提交 `aac3e6b`（静态源码只读核查，未启动运行态压测）。

### 2.1 现有运行拓扑与进程边界

当前桌面工作台已全面迁移至 **Electron 44 壳 + 独立 `workbench-node`（Node 24 + Express + `ws` + SQLite v5）+ Vue 3 SPA**，Rust `yss` CLI 退居分发包装与直连代理入口：

```mermaid
flowchart LR
    subgraph Desktop["本机桌面与宿主环境 (macOS / Windows)"]
        Electron["Electron 桌面壳 (desktop.ts)"]
        CLI["Rust CLI (yss workbench / yss bot)"]
        DSH["DSH 插件宿主 (plugins/dsh-workbench)"]
        UI["Vue 3 SPA (ui/dist)"]
        Node["workbench-node 核心服务 (仅监听 127.0.0.1 随机端口)"]
        SQLite[("workbench.sqlite3 v5 (job_events / node_receipts)")]
        EditSrv["每轮临时 EditServer (127.0.0.1 HTTP MCP)"]
        Runner["外部 Agent 宿主子进程 (Pi RPC / DSH ACP · Seatbelt 沙箱)"]
        Cua["桌面专属能力 (cua-driver / EmbeddedBrowser)"]
    end

    Electron -->|"spawn (--parent-stream)"| Node
    Electron -->|"加载 127.0.0.1/#connect=grant"| UI
    Electron -.->|"仅桌面原生 IPC"| Cua
    UI -->|"HTTP REST + WS + NDJSON"| Node
    CLI -->|"DirectNodeSession HTTP"| Node
    DSH -->|"HTTP + WS (dsh token)"| Node
    Node --> SQLite
    Node -->|"按轮拉起受控工具桥"| EditSrv
    Node -->|"stdin/stdout RPC / ACP"| Runner
    Runner -->|"Bearer MCP 调用受控工具"| EditSrv
```

### 2.2 面向移动端接入的「可复用核心资产」

| 能力面 | 现状实现（源码定位） | 移动端复用价值 |
| --- | --- | --- |
| **Bot 全量控制面 API** | `workbench-node/src/entrypoints/server.ts:230-248`：覆盖目录、会话、发轮次（`POST /api/bots/:id/rounds`）、总览（`GET /api/bots/overview`）、待处理（`GET /api/bots/attention`）、问答/写审批（`POST /api/jobs/:id/input`）、结构化收集卡（`/api/bots/structured-inputs/:id/*`）、下轮补充队列（`/api/bots/queued-notes`）、中止与撤权（`/api/jobs/:id/cancel`、`/api/mandates/:id/revoke`）、委派树观测与中止、图片上传（`/api/bots/:id/media/upload`，11 MiB） | **极高**：所有 Bot 业务控制原语均不依赖 Electron IPC，移动端可直接复用同一套领域服务与业务契约 |
| **游标增量事件流与防重放** | `workbench-node/src/store.ts:993-1000`：`job_events(id AUTOINCREMENT)` 支持按 `after=<eventId>` 精确续读；写接口统一带 `requestId` + `node_receipts` 幂等回执与 `version`/`draftVersion` 乐观锁（`ui/src/services/workbench.ts:289-340`） | **极高**：天然契合移动弱网、地铁切基站、App 后台唤醒后的断线无损补齐与防重复提交 |
| **多主题 WebSocket Hub** | `workbench-node/src/transport/realtime/hub.ts:38-450`：已支持 `job:<id>`（`event-log` 游标模式）及 `bots:overview`、`queue`、`delivery:<id>`、`bots:setup` 等 8 个 `state-revision` 合并推送主题（60ms 折叠窗口） | **高**：已有成熟主题订阅协议，改造为移动端单一多路复用长连接成本可控 |
| **待通知事件源原型** | `workbench-node/src/store.ts:1013-1045`：`desktopNotificationPage(after)` 已从 `job_events` 提炼 `inputRequested`（待答/待审）与 `finished`（完成）关键事件 | **高**：可直接升级为移动 Push 通知事件总线（Event → Push Dispatcher） |
| **四级权限裁剪框架** | `auth-gate.ts:13-201` + `dsh-views.ts:7-85`：已实现 `owner` / `local` / `dsh-write` / `dsh-readonly` 分级鉴权、敏感管理路径拦截与图片/截图脱敏 | **高**：可直接横向扩展第 5 级 `mobile` 设备会话与风险策略矩阵，不必另起安全体系 |
| **受控浏览器投影基础** | `GET /api/bots/:id/embedded-browser/projection` 与 `cua-driver` 前后截图归档（`botEvidence`） | **中高**：为移动端查看桌面 GUI/浏览器执行画面提供了轻量无视频流基础 |
| **移动端基础样式线索** | `ui/src/views/Bots/workspace.css:620-728,4470-4475` 已具备 `<720px`/`<600px`/`(pointer: coarse)` 触控热区（44px）与折叠侧栏断点 | **中**：若采用 Vue 3 + Capacitor/Mobile Web，可复用底层组件与部分响应式基础，但仍须重构面向手机单手交互的信息架构 |

### 2.3 现有硬约束、历史红线与关键缺口

**一、不可动摇的既有历史红线（来自 `2026-12-08` 调研与既有规格）**：
1. **5 层运行封闭**：Pi/DSH 禁内置工具与 Shell，所有受控操作经 `EditServer` 审批与白名单管控，绝不向运行器传递工作台令牌。
2. **默认只读与单轮显式授权**：新建/切换检出默认只读；写入权限须逐轮或经不可变 `Mandate` 显式授予；保存配置绝不自动触发模型运行。
3. **刻意禁用易失性轮中 `steer`**：现役设计选用持久化 **`botQueuedNote`（下轮生效队列，单目标 ≤5 条、每条 ≤2000 字）**，配合个人单聊可选单次严格只读续跑（`autoContinueReadOnly`），避免运行中注入状态不可审计或中断丢失。
4. **单写入内核与停滞态保护**：Electron / 浏览器 / DSH 共用单写入内核；异步 I/O 停滞态（`stalled`）拒绝一切新写与新派发（503），但**放行应急中止与撤权路由**（`auth-gate.ts:110-131`）。
5. **高危本机界面控制收敛**：`gui-pause-handoff`、Origin 临时放行、`cua-driver` 重启与目录白名单变更当前严格收敛在 `owner`/`local` 本机入口。

**二、阻断移动端直接接入的 7 大技术缺口（源码实查）**：

| 序号 | 缺口维度 | 现状代码证据 | 对移动端接入的直接影响 |
| --- | --- | --- | --- |
| **G1** | **严格本地回环与同源封锁** | `server.ts:292` 硬监听 `127.0.0.1:0`；`protocol.ts:21` 正则锁死 `^http://127\.0\.0\.1:[0-9]{1,5}$`；`auth-gate.ts:152-159` 与 `hub.ts:169-175` 强验 `Host`/`Origin`/`Sec-Fetch-Site` | 手机在局域网或公网均完全无法直连，无中继/穿透层则架构不可达 |
| **G2** | **无持久化设备配对与加密传输** | `server.ts:312` 启动随机内存 `owner` 令牌；`local` 令牌仅存内存 8 小时（`dsh-views.ts:7-8`），服务重启全失效；无 TLS/E2EE、无设备表与单设备吊销 | 移动端每次重连都会掉线失权；跨网传输若无 E2EE 会导致企业代码/对话裸奔 |
| **G3** | **无后台推送与离线唤醒** | `docs/workbench.md:246` 明确「没有后台推送」；`store.ts:1013-1045` 仅支持轮询拉取 | 手机锁屏或退后台后，无法第一时间获知 Bot 阻塞等待审批（`waitingInput` / `suspended`）或完成 |
| **G4** | **桌面常驻生命周期耦合** | Electron 以 `--parent-stream` 拉起 `workbench-node`（`desktop.ts:107,778`）；进程重启后内存 `activeJobs` 与 `waiters` 丢失，未终态轮次全部变 `interrupted`（`round-job-coordinator.ts:130-193`） | 开发者合上笔记本或退出桌面窗口后，移动端立即失联且长任务中断 |
| **G5** | **流式连接模型与弱网背压** | 当前单轮前端 `useBotRoundLiveStream.ts:340` 走独立 HTTP NDJSON 长连接而非复用单条 WS；WS 侧 `wsHighWaterBytes = 64 KiB`（`hub.ts:34,324`） | 移动弱网/蜂窝切 Wi-Fi 下多连接耗电、易撞 64 KiB 高水位触发 `Subscriber lag` 强断 |
| **G6** | **多端草稿并发冲突** | 草稿依赖浏览器 `localStorage` 与发送时严格 `draftVersion` 相等校验（`round-start-dispatcher.ts:160-179`、`useBots.ts:69-118`） | 桌面端保留未发草稿时，移动端向同一会话发消息极易触发 `CONCURRENT_CHANGE` 冲突 |
| **G7** | **强本机绑定能力降级缺失** | Electron `WebContentsView`、`cua-driver` 原生桌面操作与 macOS TCC 引导强依赖桌面进程 | 移动端无法直接操作本机 GUI 弹窗/登录，需降级为受控截图投影或人工接管流程 |

---

## 三、社区标杆产品深度调研（已核实事实与反向证据）

为覆盖完整设计空间，本次调研围绕「**移动端连接、操控、引导、执行桌面/常驻 Bot**」同一用户任务，深度拆解用户指定的 **Orca、Paseo、OpenBot、Grok Bot** 四款代表产品，并引入 **Happy / Happier、Claude Code Remote Control、OpenClaw** 作为协议、极简方案与安全反例对照组。

社区产品在 2026 年清晰分化为 **三大架构范式**：
1. **Local-First Daemon + E2EE 盲中继 / 私网直连范式**（代表：**Paseo、Orca、Happy**）：代码与凭据永不出本机，手机通过零知识中继或 Tailscale 遥控本地守护进程。
2. **Local-First P2P WebRTC + 沙箱计算机范式**（代表：**OpenBot**）：桌面托管团队与隔离浏览器，手机经信令+WebRTC/TURN 穿透直连并可看 noVNC 画面。
3. **Cloud-First 持久云主机范式**（代表：**Grok Bot**）与 **出站轮询 / IM 网关范式**（代表：**Claude Code `/rc`、OpenClaw**）：分别以「云端 24/7 在线」或「零安装/零端口」换取接入便利，但在企业代码本地驻留与安全边界上存在显著代偿。

---

### 3.1 Orca（`stablyai/orca` / `orca.dev`）

- **产品定位与许可**：MIT 开源 ADE（Agent Development Environment），核心围绕 Git Worktree 并行调度用户既有 CLI 订阅（Claude Code / Codex / OpenCode / Grok 等），不内置模型也不收 Token 加价。
- **进程与远程拓扑**：
  - **桌面端**：Electron + React（TypeScript）。
  - **Remote Orca Server（关键亮点）**：支持将主引擎剥离为无头常驻服务（`orca-ide serve service install`，可部署于常开的 Mac mini、Linux 研发机或云主机），彻底解决「笔记本合盖导致远程 Bot 掉线」的头号痛点。
  - **移动端（Orca Mobile）**：**React Native** 原生 iOS/Android 伴侣应用，支持实时终端/会话镜像、辅助键（Ctrl/Alt/Tab）输入、代码 Diff 审阅、审批回复与推送通知。
- **连接与安全**：桌面端生成一次性配对密钥 QR 码扫码建立 **E2EE 加密连接**；跨网支持 **Orca Relay**（免 VPN 穿透）或 **Tailscale** 私有网格。
- **常驻 Bot 与总览交互（对 YSS 最具参考价值）**：
  - **Orca Bots**：存储在 `~/.orca/bots`，具备独立人设、本地 Markdown 记忆（`SOUL.md` 等）与定时/外部事件触发（Slack、GitHub PR、Linear），收到任务后自动派生隔离 Worktree Worker 执行，仅在需要决策或合并授权时升级找人。
  - **持久事项（`bot-items.sqlite`）+ 活动收件箱（Activity Inbox）**：（已于 `2026-12-07` 本仓实测 `v1.4.294` 核实）即使底层聊天会话已结束，待人工决策的事项仍持久化等待答复；答复前校验原问题，先落盘再异步投递给 Bot，且离线或刷新失败时保留最后一次已知问题状态并标注未刷新。
- **反向证据与局限**：
  - 默认部署仍依赖本机电源与唤醒，非默认 24/7 云运行；
  - Bot 与代理默认权限常偏向 `Full access`，安全约束主要靠 Prompt 软护栏（`## Never`），缺乏 YSS 级别的 OS 沙箱、不可变 Mandate 与受控验证器硬门控。

### 3.2 Paseo（`getpaseo/paseo` / `paseo.sh` + `@oliexe/paseo-bots`）

- **产品定位与许可**：Apache-2.0 开源本地优先 Agent 编排环境。需要精准区分分层（已于本仓 `2026-12-08` 核实）：Paseo 核心（`v0.19.2+`）提供跨设备 Daemon 编排、ACP/多 Provider 适配、Git Worktree 隔离、Schedules/Heartbeats 与插件体系；侧边栏 Personal Bots、团队协作、声明式批量提案（`propose_changes`）与通用交互卡（`show_card`）则由官方生态插件 **`@oliexe/paseo-bots`** 提供。
- **进程与远程拓扑（Docker-like Daemon-Client 标杆）**：
  - **独立常驻 Daemon（`paseo daemon`）**：TypeScript 编写，既可随 Electron 桌面内置托管，也可通过 npm CLI 或 Docker 独立运行；全部客户端（Desktop、Web `app.paseo.sh`、CLI、**React Native + Expo 移动 App**）一律作为平等 WebSocket 客户端接入 Daemon。
  - **多 Host 联邦路由**：同一移动端可同时连接多台主机（如办公室 Mac + 家中主机 + 云构建机），用 `{ serverId, agentId }` 元组跨机创建工作区、派发 Agent、汇总状态。
- **连接与零知识 E2EE 安全（社区工程最佳实践）**：
  - **默认关闭远程中继（Privacy by Default）**，需用户在桌面设置或执行 `paseo daemon pair --relay` 显式开启；也可完全绕开中继走局域网 TCP、Tailscale 或 SSH 隧道。
  - **开源零知识中继（`getpaseo/paseo-relay`）**：基于 Elixir/OTP + Cloudflare Durable Objects 实现，配对扫码交换 **Curve25519** 公钥并使用 **NaCl** 封装端到端加密载荷；中继服务端仅可见 IP、连接时序、包体积与 Session ID，**无法解密代码、提示词与输出**，且支持私有自托管。
- **操控、引导与 UI 同步亮点**：
  - **三态运行中引导语义（`activeTurnBehavior`，源自本机 `paseo` 技能一手文档）**：
    - `steer`（默认）：在 Agent 下一步读取指令并继续工作；若底层 Provider 不支持轮中 steer，自动降级为等本轮结束，**且文档明确警示：若在 Agent 读取前发生中断或结束，未读 steer 会连同附带消息一起丢失**；
    - `queue`：稳健排队，等待当前轮次完成后送达（确保不丢消息）；
    - `interrupt`：立即中止当前轮次并以新消息开启下一轮。
  - **服务端驱动插件 UI 自动同步移动端**：插件运行在 Daemon 侧，声明式扩展面板/时间线/交互卡（`show_card`）后自动渲染到桌面、Web 与 iOS/Android，大幅降低移动端双端重复开发成本。
  - **离线/免提语音工作流**：内置基于本地模型（如 NVIDIA Parakeet / Kokoro）的语音听写与朗读支持，适配走动/通勤场景。
- **反向证据与社区痛点**：
  - GitHub Issue 与用户反馈显示：iOS/Android 深度休眠或切网时，经 Relay 的 WebSocket 易出现重连抖动；
  - 早期版本中 Push 通知偏重任务完成（`Agent finished`），部分终端交互式确认弹窗（如 `ctx.ui.select()`）仍停留在 App 内弹窗而未全部转为高优先级推送；
  - 依赖底层第三方 CLI 的错误处理，Host Daemon 重启仍可能引起会话状态丢失。

### 3.3 OpenBot（`nightly-labs/openbot` / `openbot.run` / `useopenbot.com`）

- **产品定位与许可**：由 Nightly Labs 维护的本地优先持久 AI 团队工作区，支持 BYO 订阅（Claude Code / Codex / Gemini / Grok / 本地 Ollama 与 ACP）。**重要合规注意**：其源码采用 **PolyForm Noncommercial License 1.0.0**（个人与研究免费，**商用需另购商业许可**），不可直接照搬代码用于商业产品。
- **架构与移动端工程实践**：
  - 桌面端为 React/Vite + Hono API + Drizzle/PostgreSQL + 隔离沙箱计算机（`agent-computer`，内置浏览器自动化与快照）；
  - 移动端（`apps/mobile/src`）采用 **Expo / React Native（Expo Router 抽屉式导航而非传统底栏）**，遵循严格的 **Client-Only 边界**：手机端无本地数据库与本地 Worker，直接复用 monorepo 的 `packages/api` 契约与 `packages/chat-core` 聊天核心逻辑，内置聊天流、**noVNC 远程电脑画面查看器**、应用锁（App Lock）、密钥保险库与推送模块。
- **连接机制（WebRTC P2P + TURN，极具警示意义的对照组）**：
  - 桌面端 **Settings → Mobile Connect** 生成 2 分钟短时效配对 QR 码，移动端扫码后签发 `credential_kind: app-token` 落盘本机 PostgreSQL 并全程纳入操作审计日志。
  - 跨网通过账号服务（`api.openbot.run`）+ 信令服务（`signal.openbot.run`）协商 **WebRTC P2P** 直连，穿透失败时回退 **TURN 中继（`turn-sg.openbot.run`）**；官方也提供 Cloudflare Worker + Signal + `coturn` 整套自托管方案。
- **移动端交互亮点**：
  - 支持 **APNs 推送 + iOS Live Activities（锁屏/灵动岛实时任务进度条）**，在长连接断开时仍可持续感知队列进展；
  - 内置 **noVNC 查看器**，手机可直接观看本地沙箱电脑/浏览器的实时操作画面。
- **反向证据与工程踩坑**：
  - **WebRTC 在企业内网与 Tailscale 下摩擦显著**：公开 Issue 显示，其「Private network（仅允许局域网或 `100.64.0.0/10` Tailnet）」模式容易与 WebRTC mDNS（`.local`）候选地址解析及公网信令/TURN 依赖发生冲突，导致企业防火墙或对称 NAT 环境下连接不稳定；
  - 同时运行多个带隔离浏览器的 Agent 计算机资源占用高（CPU/RAM 开销大）；Linux 桌面串流受限 X11/Wayland 差异。

### 3.4 Grok Bot（xAI `grok.com`）

- **产品定位与商业模式**：xAI 推出的闭源商业「自主 AI 同事」平台（非免费，绑定 Grok 订阅层级：**Premium \$30/月、Super \$100/月、Ultra \$200/月**，按周重置用量池）。*注：本仓 `yss-cli` 历史文档中的 `Grok Build` 是已停用的旧执行宿主配置，与 xAI 2026 年推出的 Grok Bot 云端代理平台属不同事物。*
- **架构定位（Cloud-First 持久云主机）**：
  - 每个用户拥有一台 24/7 常驻云端虚拟电脑（内置桌面、浏览器、终端、文件管理器），即使合上个人电脑，任务和定时 Routine 依然全天候运行。
  - 桌面端（macOS/Windows）、Web 端与移动端（iOS 及扩展中的 Android）全状态实时同步。
- **对移动端交互最具启发的三大范式**：
  1. **Live Preview + 一键人工接管（Take Over）**：手机不是拿来写代码的，而是随时拉起 Bot 工作区实时预览画面，遇到登录、2FA、CAPTCHA 或页面异常时一键接管操作后再交还给 Bot；
  2. **高危动作默认 Human-in-the-Loop 强门控**：发外部邮件、支付、删文件、发布内容、触发核心敏感 API 默认强制暂停并推送到手机审批；
  3. **Teach a Task（示范录制 Routine）**：人工手把手操作一遍，Bot 自动提炼为可重复执行的自动化流程。
- **反向证据与局限（为何不适合 YSS 照搬云架构）**：
  - **严重的多 Bot 隔离缺陷**：单用户账号下的所有 Bot 共享**同一台云主机、浏览器 Cookie 与凭证库**，不同职责 Bot 之间不存在安全隔离边界；
  - **企业私有研发环境不可达**：难以直接访问企业内网 GitLab、私服 Nexus、内网测试环境与本地未推送工作树；
  - 按周重置的共享额度池在重度自动化场景易提前耗尽，成本不可预期；基于浏览器 UI 自动化的 Routine 易因页面改版失效。

### 3.5 三大关键社区对照组（补全架构谱系）

| 对照产品 | 核心技术路线 | 最值得 YSS 借鉴的点 | 核心短板与反面警示 |
| --- | --- | --- | --- |
| **Happy / Happier**（开源 E2EE 移动端伴侣） | 本地包装 CLI + 开源零知识中继（`happy-server`）+ **X25519 + AES-256-GCM** + 原生移动端 | ① **真正零知识端到端加密**（中继仅见 `{ t: "encrypted" }` 密文块）；② **通知栏原生 Allow / Deny 快捷审批**；③ **实时语音通话指挥 Coding Agent**（通勤解放双手）；④ 移动端聚焦 Diff 审阅 | 强依赖包装底层 CLI/tmux，无法像 YSS 这样原生产出 Spec 冻结快照与受控验证凭证 |
| **Claude Code Remote Control (`/rc`)**（Anthropic 官方） | 本地终端向官方云端发起**纯出站 HTTPS 轮询** + 扫码/URL 远程接管 | ① **零入站端口**，天然穿透几乎所有企业 NAT/防火墙；② 零第三方部署、断网自动重连 | ① **非 E2EE**（云端明文终止，代码/输出对云厂商可见）；② Session URL/Token 泄露即等同移交本地权限；③ 绑定单厂商订阅；④ 复杂嵌套终端下推送偶发失活 |
| **OpenClaw**（原 Clawdbot，开源 Gateway + Node） | 本地/服务器 Gateway + **IM 渠道（Telegram / 飞书 / WhatsApp）** + 移动端注册为能力节点（`role: "node"`） | ① **反向 Node 能力模型**：手机可把麦克风/语音唤醒/相机/通知作为能力反向暴露给桌面 Bot；② **飞书/企微等 IM 零安装高到达率触达** | **2026 年最惨痛安全教训**：① 早期默认弱鉴权暴露网关遭全网扫描；② 跨站 WebSocket 劫持一键 RCE（`CVE-2026-25253`）；③ 提示注入读取 `.env`/SSH 密钥；④ 群聊未做 `dmScope` 隔离导致代码串流泄露；⑤ **移动端审批疲劳（Prompt Fatigue）** 导致用户盲点 Approve |

---

## 四、全景横向对比矩阵（围绕「移动端操控桌面 Bot」核心任务）

> 单元格口径：**支持** / **部分支持** / **不支持** / **未知**（截至 2026-12-12 公开资料与本仓源码核实）。

| 比较维度 | 当前 YSS Bot (`aac3e6b`) | Orca (`stablyai/orca`) | Paseo (`getpaseo/paseo` + `paseo-bots`) | OpenBot (`nightly-labs/openbot`) | Grok Bot (`xAI`) | Happy / Happier | OpenClaw |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **执行重心与代码驻留** | 本地桌面（代码/凭据全在本地） | 本地桌面 + 可选 `orca serve` 自管远端机 | 本地 Daemon + 可选多 Host / Docker | 本地桌面 / 自管 VPS | **纯云端常驻电脑**（代码需同步） | 本地桌面 / 终端 | 本地 / 自管 Gateway |
| **开源与商用许可** | 自研项目 | **MIT** | **Apache-2.0** | **PolyForm Noncommercial 1.0.0**（商用受限） | 闭源商业 SaaS（\$30–\$200/月） | 开源 | 开源 |
| **移动端载体** | **不支持**（仅有基础窄屏 CSS） | **支持**（React Native iOS/Android） | **支持**（React Native/Expo + Web） | **支持**（React Native/Expo + Web） | **支持**（iOS 原生 / 扩展 Android） | **支持**（原生 iOS/Android） | **支持**（伴侣 App + Telegram/飞书 IM） |
| **跨网穿透机制** | **不支持**（硬锁 `127.0.0.1`） | QR 配对 + Orca Relay / Tailscale | QR 配对 + 开源 E2EE Relay（默认关）/ Tailscale / LAN | QR 配对 + **WebRTC P2P + Signal + TURN** | 云端直连（无需穿透） | QR 配对 + 开源 E2EE Relay | 局域网 / Tailscale / 公网 IM Webhook |
| **端到端加密（E2EE）** | **不支持** | **支持**（QR 一次性密钥 E2EE） | **支持**（Curve25519 + NaCl 零知识中继） | **支持**（WebRTC 加密通道 + App Token） | **不支持**（云端明文运行） | **支持**（X25519 + AES-256-GCM 零知识） | **部分支持**（App 可走加密/VPN；IM 经公网明文中转） |
| **脱离桌面窗口常驻** | **不支持**（Electron `--parent-stream` 级联退出） | **支持**（`orca serve` 无头常驻） | **支持**（独立 `paseo daemon` / Docker） | **支持**（可自托管服务端） | **支持**（24/7 云主机） | **部分支持**（依赖宿主终端/tmux 在线） | **支持**（常驻 Gateway 服务） |
| **运行中引导（Steer / Queue / Interrupt）** | **部分支持**（持久化 `botQueuedNote` 下轮队列 + `cancel`；刻意禁易失 `steer`） | **支持**（实时终端镜像输入 + 持久事项回复） | **支持**（显式三态：`steer` / `queue` / `interrupt`） | **支持**（FIFO 消息队列 + 频道协作） | **支持**（聊天引导 + 暂停接管） | **支持**（会话追问 + 中断） | **支持**（多通道指令追问） |
| **阻塞审批与结构化交互** | **支持**（问答、写审批、GUI 审批、4 类结构化收集卡、Mandate 升级单，**缺手机推送**） | **支持**（待答事项 + 终端确认 + Push） | **支持**（`show_card` 交互卡 + Push；部分终端弹窗推送待补齐） | **支持**（三档权限 + 审批流 + Push） | **支持**（高危 HITL 强制暂停推送审批） | **支持**（**通知栏 Allow/Deny 快捷审批**） | **支持**（存在审批疲劳风险） |
| **后台推送与锁屏感知** | **不支持**（仅有 `desktopNotificationPage` 轮询） | **支持**（APNs/FCM 推送） | **支持**（Expo Push，偏完成通知） | **支持**（Push + **iOS Live Activities**） | **支持**（移动端实时推送） | **支持**（E2EE 加密推送） | **支持**（App Push + IM 原生推送） |
| **桌面画面 / GUI 观测与接管** | **部分支持**（本机 `cua-driver` + `projection` 接口，无移动端界面） | **不支持**（偏终端与代码 Diff） | **不支持**（偏终端与内置浏览器桌面） | **支持**（手机内嵌 **noVNC** 查看沙箱桌面） | **支持**（**Live Preview + 一键接管**） | **不支持** | **部分支持**（截图回传） |
| **语音指挥交互** | **不支持** | 未知（公开资料未见原生语音通话主打） | **支持**（本地语音听写/朗读） | 未知（公开资料未突出语音模式） | **支持**（Grok 语音生态） | **支持**（**实时语音通话模式**） | **支持**（Talk Mode / Voice Wake） |
| **企业工程硬隔离与治理** | **强支持**（5 层封闭、Seatbelt、Spec 账本、不可变 Mandate、逐 AC 签收） | **部分支持**（Worktree 隔离，权限偏松） | **部分支持**（Worktree 隔离，无工程沙箱验收） | **部分支持**（容器沙箱 + 审计日志，无 Spec 治理） | **弱**（同账号多 Bot 共享云电脑与凭证库） | **不支持**（仅透传底层 CLI 权限） | **弱**（强依赖人工硬化，曾爆严重 RCE） |

---

## 五、对 YSS Bot 移动端的 6 大核心启示（推断与建议）

> 以下结论基于前文已核实事实推导，明确标注取舍前提；具体方案采纳需结合团队资源与合规边界确认。

### 启示 1：不要为了移动端「打开本地端口」——走「出站零知识 E2EE 中继 + 内网直连」双轨制

- **痛点与教训**：
  - OpenClaw 的 `CVE-2026-25253` 证明：**任何让本地高权 Agent 网关直接暴露在公网或放宽 `Origin`/`Host` 校验的做法，都会把浏览器访问的任意恶意网页变成一键 RCE 入口**。
  - OpenBot 的实践证明：**WebRTC P2P + TURN 在企业内网防火墙、对称 NAT 与 Tailscale 混用场景下排障成本极高**（mDNS `.local` 冲突、UDP 封锁、信令不可达即失效）。
  - Claude Code `/rc` 虽免开端口，但**明文经过第三方云端**，与企业私有代码零泄露底线冲突。
- **给 YSS 的建议**：
  - **保持 `workbench-node` 默认监听 `127.0.0.1` 不变**，不破坏现有强回环 CSRF 护栏；
  - 在 `workbench-node` 内新增独立的 **Remote Bridge Client 模块**：由本机主动向 **YSS Relay**（轻量无状态 WSS 转发服务，可极简单容器自托管部署于公司内网 DMZ 或私有云）发起**纯出站 WSS 长连接**；
  - 移动端扫码配对后，双方基于 **X25519/Curve25519 密钥交换 + AES-256-GCM（或 NaCl box）** 在应用层完成端到端加密。Relay 只见路由 ID 与密文帧，即便中继节点被攻破或托管于公有云，也无法窃取任何源码、Diff、提问内容或凭证；
  - 同步提供 **直连模式（企业内网固定 HTTPS 网关 / Tailscale / 同局域网 mDNS + 自签/配对证书钉扎）**，满足严格禁止外网的金融/政企内网场景。

```mermaid
sequenceDiagram
    autonumber
    participant Mobile as 移动端 App (私钥存 Keychain)
    participant Relay as YSS Relay (零知识盲中继 / 可自托管)
    participant Node as 桌面 workbench-node (127.0.0.1 不变)

    Note over Node,Mobile: 阶段 1：一次性扫码配对 (有效期 120s)
    Node->>Node: 生成配对会话 + 临时配对 Token + Host X25519 公钥
    Mobile->>Node: 扫描桌面端 QR 码 (含 Relay URL + Host ID + 公钥指纹 + 一次性码)
    Node->>Relay: 出站建立 WSS 隧道 (Host 身份签名认证)
    Mobile->>Relay: 建立 WSS 连接，发送加密配对请求 (附 Device 公钥)
    Relay-->>Node: 盲转发密文帧
    Node->>Node: 校验一次性码 → 写入 paired_devices 表 → 签发长期设备凭证
    Node-->>Mobile: 经 E2EE 信道返回确认回执 (协商会话密钥)

    Note over Node,Mobile: 阶段 2：日常控制与弱网续传
    Mobile->>Relay: 发送 E2EE 封装请求 (订阅 bots:overview / job:<id>?after=N)
    Relay-->>Node: 盲转发密文帧
    Node->>Node: 解密 → 经 auth-gate (role=mobile) 鉴权 → 执行并增量推送事件
    Node-->>Mobile: 经 E2EE 返回流式事件 + 最新 eventId 游标

    Note over Node,Mobile: 阶段 3：退后台异步唤醒 (零知识推送)
    Node->>Node: 检测到 inputRequested / suspended / finished
    Node->>Relay: 触发脱敏/密文推送信号 (仅含设备 Push Token + 密文/事件类型)
    Relay->>Mobile: 经 APNs / 厂商推送 / 企业 IM 推送唤醒
    Mobile->>Mobile: 本地解密或点开拉取 E2EE 详情 → 用户确认审批
```

### 启示 2：将「Daemon 常驻化」作为移动端可用性的第一前置条件

- **现实制约**：源码已核实 Electron 当前用 `--parent-stream` 拉起 `workbench-node`，关掉桌面窗口就会杀掉服务；且笔记本合盖休眠后一切远端控制均失效。Orca 推出 `orca serve`、Paseo 坚持 Docker-like 独立 `paseo daemon`，本质都是为了解开 **「桌面 UI 生命周期 ≠ Bot 运行时生命周期」** 这个死结。
- **给 YSS 的建议**：
  1. 为 `workbench-node` 增加 **常驻守护模式（`yss workbench daemon` / 桌面设置「关闭主窗口保留后台服务」）**：托盘驻留或注册系统守护（macOS `launchd` / Linux `systemd`），Electron 桌面窗口退化为「与移动端地位平等的本地高权客户端」，关闭窗口不再中断运行中的 Bot 轮次。
  2. 支持 **多主机（Multi-Host）配对架构**（借鉴 Paseo `{ serverId, agentId }` 与 Orca Remote Server）：允许用户一台手机同时绑定「本机笔记本」和「办公室常开 Mac mini / 研发构建机」，在移动端顶部切换 Host，真正实现下班离桌后由常开研发机持续跑完长周期 Spec 工程交付与验证。
  3. 明确休眠/重启可观测状态：桌面进入休眠或断连时，Relay 立即向移动端反馈 **「主机离线（最后心跳时间）」**，保留上次已读缓存快照（参考 Orca Activity Inbox 规范），并支持离线缓存用户的下轮补充指令待主机唤醒后再确认发送（绝不静默重放造成误执行）。

### 启示 3：融合 Paseo 三态引导与 YSS 审计护栏——构建「带落库防丢兜底的 `steer / queue / interrupt`」（已确认 `MOB-06`）

- **对比洞察与历史调整**：Paseo 的三态引导（`steer` / `queue` / `interrupt`）直观契合远程边看边纠偏的核心诉求，但其官方亦坦诚指出易失性 `steer` 的风险——*「若在 Agent 读到前本轮停止或中断，未读 `steer` 及其附带消息会丢失」*，且不同底层宿主支持程度不一。YSS 现有源码（`pi-runtime.ts:1729`、`dsh-acp.ts:1621`）目前仅接入了 `prompt` / `abort` 与持久化 `botQueuedNote` 下轮队列。经 `MOB-06` 澄清确认，**首版即显式调整原有「禁用轮中 `steer`」的历史假设，同步改造 `AgentExecutionPort` 与 Pi/DSH 双宿主协议，上线完整三态引导，并用 YSS 级事务与审计机制补齐 Paseo 的易失性短板**。
- **落地状态机与防丢护栏**：

```mermaid
stateDiagram-v2
    state "空闲 (idle)" as idle
    state "运行中 (running)" as running
    state "等待人工输入/审批 (waitingInput / suspended)" as waiting
    state "已中止/待核对 (stopping / interrupted)" as stopped

    idle --> running: 移动端发起新任务
    running --> running: steer 轮中注入 (落库审计；不支持宿主降级 queue)
    running --> running: queue 下轮排队 (写入持久化 botQueuedNote)
    running --> waiting: 触发提问 / 收集卡 / 写审批 / GUI 审批 / Mandate 挂起 (发 Push 唤醒)
    waiting --> running: 移动端答复 / 生物识别审批通过 / 解决挂起
    waiting --> stopped: 移动端拒绝并中止 / 撤权
    running --> stopped: interrupt 一键中止 (紧急放行，含 stalled 态；未消费 steer 自动回退队列)
    stopped --> running: interrupt 改向重发 (带入修订提示词沿同会话开新轮)
    running --> idle: 本轮正常结束 (发完成 Push；未消费 steer 提示转草稿/下轮)
```

- **核心工程底线（避免重蹈易失性 `steer` 覆辙）**：
  1. **先落库、再投递**：每条 `steer` 指令均附带 `requestId` 与 `deviceId` 写入 `job_events` 审计轨迹，绝不走无痕内存通道；
  2. **宿主能力探测与优雅降级**：若当前宿主/版本不支持运行中注入，接口明确返回降级回执并自动转入 `botQueuedNote`（`queue`），在移动端气泡中透明提示「当前宿主将在本轮结束后执行」；
  3. **中断/结束防丢回退**：若本轮在 Agent 消费 `steer` 前意外中断或结束，系统自动把未消费的 `steer` 正文无损转回该会话的持久化队列或移动待发草稿，确保用户指令永不静默蒸发。

### 启示 4：高权设备显式授权 + 生物识别提权窗的纵深权限矩阵（已确认 `MOB-05` / `MOB-05a`）

- **安全教训与定位取舍**：OpenClaw 社区反复暴露 **Prompt Fatigue（审批疲劳）**——通勤途中习惯性盲点通知栏 `Approve` 导致危险命令放行。结合 `MOB-05` / `MOB-05a` 用户确认，YSS 移动端定位为**受信任主手机的高权远程控制台**（对标 Orca/Paseo 的完整掌控力），但绝不能退化为裸奔全权，而应在 `auth-gate.ts` 扩展第 5 级角色 **`mobile`**，实行 **「按设备显式勾选解锁 L3 + 生物识别二次核验（10 分钟提权窗）+ 元配置留桌面 + 全量 `deviceId` 审计」** 的四层纵深防线：

| 操作风险等级 | 典型动作 | 移动端策略（已确认） | 强制风控与交互护栏 |
| --- | --- | --- | --- |
| **L0 只读观测与应急熔断** | 查看总览/会话流/Trace/Diff/轻量实时截图投影；**一键中止轮次、撤销 Mandate、取消委派** | **默认开放（所有已配对设备）** | 即使服务处于 `stalled` 停滞态仍保证应急中止路由可达 |
| **L1 业务引导与低风险执行** | 发起只读对话；发送 `steer`/`queue`/`interrupt`；回答业务提问；提交结构化收集卡；按住说话 ASR 转写 | **默认开放（所有已配对设备）** | 复用 `requestId` 幂等回执与独立移动端草稿槽；打开 App 需通过生物识别 App Lock |
| **L2 受控写入与工程审批** | 批准单次文件写请求（`bot/requestWrite`）；签发/解决受控 Mandate 挂起；启用受控 `L1-Draft` | **默认开放 + 强二次核验** | **严禁通知栏一键盲批！** 须进入详情页展示目标文件路径/命令/Diff 摘要，经 **Face ID/指纹二次核验（10 分钟短时提权窗内可复用）** 后放行 |
| **L3 桌面高权操控（受控放开）** | 远程切换 `fullAccess` 会话/单轮模式；远程批准本机切前台 GUI 操控（`G3`）与 Origin 放行；发起 Spec 工程交付 | **仅对桌面端显式勾选「授予桌面高权」的指定设备开放**（修订既有本机收敛红线） | 默认关闭，备用机/平板不继承；须在 10 分钟生物识别提权窗内查看完整风险卡（含截图帧投影）确认；全量记入带 `deviceId` 的审计日志并支持桌面一键吊销 |
| **元配置与 OS 物理边界** | **新增设备配对**、修改工程目录白名单与全局安全策略、管理 Relay 信任根；**macOS 系统级 TCC 授权弹窗** | **严格保留在桌面本机（禁止移动端执行）** | 防止单台失窃手机横向绑定攻击者设备或篡改全局安全底线；TCC 弹窗受 macOS 物理限制仅本机可点 |

### 启示 5：零知识加密推送 + 中国本土/企业生态的双通道现实解法

- **平台硬约束**：
  - 国际通行的 APNs + FCM 方案，在**中国大陆 Android 手机上因缺少 GMS 几乎不可用**；
  - 纯 PWA（Web Push）在 iOS 上要求用户手动「添加到主屏幕」且后台保活、静音唤醒和推送到达率远逊于原生应用；
  - 若把代码片段、提问正文直接明文发给 APNs/FCM/厂商推送或第三方公网 IM，会违反企业数据不出域要求。
- **给 YSS 的分层推送设计**：
  1. **零知识推送载荷规范（两条路线按载体选用）**：
     - **极简脱敏唤醒（最稳妥、跨平台一致）**：推送通道仅传递**不含任何业务/代码明文的事件类型与匿名 ID**（例如：“`YSS Bot：有 1 项待你处理（业务提问）`”），用户点开移动端 App 后，再经 E2EE 通道向桌面拉取完整正文。零密文解密失败风险，合规审查最易通过！
     - **端侧扩展解密（进阶体验，仅原生 App 可选）**：iOS 通过 `UNNotificationServiceExtension`（`mutable-content: 1`）、Android 通过 `Data Message` + 本地通知服务，在系统弹窗前用 Keychain 私钥解密密文，展示具体 Bot 名与脱敏摘要。
  2. **推送通道适配中国研发环境**：
     - 若做独立原生/跨端 App：iOS 走 **APNs**；Android 根据目标用户选择 **FCM（海外/外企）** 或 **国产厂商统一推送通道 / 私有化推送网关**；
     - **高性价比企业副通道（可选插件）**：针对已使用 **企业微信 / 飞书** 的研发团队，可提供一个可选的 **脱敏提醒桥接器**（在 `workbench-node` 或内网 Relay 侧触发企微/飞书自建应用卡片）——只发脱敏待办提醒（绝不外发源码/差异原文）并附深链一键拉起移动端 App 或内网 H5 办理页！

### 启示 6：协议瘦身与移动端专属交互重构（避免把桌面痛点搬上手机）

1. **统一流式信道与自适应背压**：
   - 现状 `useBotRoundLiveStream` 走独立 HTTP NDJSON，WS `wsHighWaterBytes = 64 KiB`。面向移动端弱网，建议统一收敛为 **单条 E2EE 多路复用 WebSocket**（控制命令 + `bots:overview` + 当前打开的 `job:<id>` 均复用同一连接），并：
     - 将服务端输出块按 100–150ms 合并节流，防止密集 Token delta 撑爆弱网缓冲区；
     - 放宽或分层管理移动端连接的高水位阈值，一旦发生慢消费丢包或断连，移动端自动基于最后已确认的 `job_events.id` 发起 `after=<lastId>` 无损补齐，而不是黑屏卡死。
2. **移动端专属 4 屏极简信息架构（而非桌面三栏）**：
   - **Tab 1 — 收件箱 / 总览（默认首屏，复用 `GET /api/bots/overview`）**：顶部置顶「待你处理」红点卡片（待答提问、写审批、结构化收集卡、Mandate 挂起，支持按时间与阻塞等级排序），下方折展「进行中」与「近期结果」。
   - **Tab 2 — 助手与会话列表**：按主机（Host）与置顶会话快速切换，一眼可见每个 Bot 的当前宿主（Pi/DSH）、绑定工程与权限档位徽标（只读/可写）。
   - **Tab 3 — 单会话指挥舱**：顶部极简状态条（运行态/宿主/耗时/一键中止按钮），中间按卡片流展示思考摘要、工具调用折叠卡、代码 Diff 精简视图（支持文件级折叠与按需展开）、**轻量实时截图帧投影卡（复用 `embedded-browser/projection` 与 `cua-driver` 截屏，只看不反控，`MOB-07`）**；底部为**端侧原生按住说话转文字 ASR（核对后发送，`MOB-08`）+ 文字输入 + 三态引导切换（`steer` / `queue` / `interrupt`，`MOB-06`）**。
   - **Tab 4 — 设备与连接状态**：多主机切换（`MOB-04`）、连接方式（自托管 Relay / 局域网 / Tailscale）、E2EE 公钥指纹核验、当前设备高权提权窗倒计时与一键断开。
3. **多端并发草稿与主机离线规则（已确认 `MOB-10`）**：
   - **草稿按端隔离互不阻塞**：桌面端保留 `localStorage` 草稿，移动端拥有独立设备草稿槽，手机发单或发 `steer` 不校验也不覆盖桌面未发草稿的 `draftVersion`，彻底消除 `CONCURRENT_CHANGE` 跨端冲突；
   - **主机离线严禁静默自动补发**：主机休眠或断连时，移动端保留最后已知状态快照并明确标注「主机离线（最后心跳时间）」；用户在离线期间输入的指令仅存为手机本地待发草稿，待主机重连刷新最新状态后，**由用户手动确认发送**，杜绝主机数小时后唤醒误执行过时指令。

---

## 六、移动端载体技术路线对比与分期演进建议

### 6.1 四种移动端载体方案客观对比

> 评判前提：YSS 现有前端技术栈为 **Vue 3 + TypeScript + Vite + shadcn-vue**，后端为 **Node 24 (`workbench-node`)**，目标用户为使用 YSS 工作台的研发工程师与团队。

| 评估维度 | 路线 A：纯 Mobile Web / PWA（复用 Vue 3） | 路线 B：企业微信 / 飞书卡片 + 内嵌 H5 | 路线 C：Capacitor 封装专用 Vue 3 Mobile View | 路线 D：React Native / Expo 原生伴侣 App（Orca / Paseo / OpenBot / Happy 共同选择） |
| --- | --- | --- | --- | --- |
| **复用 YSS 现有代码与团队栈** | **极高**（100% 复用 Vue 3 / TS / API 客户端） | **高**（H5 复用 Vue 3，需开发 IM Bot 适配） | **高**（业务逻辑、加密/WS 层与精简 Vue 视图直接复用） | **低–中**（可复用 TS 协议类型，UI/状态层须引入 RN 独立工程） |
| **原生推送与离线唤醒** | **弱**（iOS 限制极严，国内 Android 基本不可用） | **强**（天然借道企微/飞书原生推送，国内到达率最高） | **强**（可接入 APNs + 国产厂商推送/FCM 原生插件） | **极强**（支持 APNs/FCM、`UNNotificationServiceExtension` E2EE 解密、**iOS Live Activities 灵动岛**） |
| **端到端加密（E2EE）与密钥安全** | **中**（仅 WebCrypto + IndexedDB，弱于系统密钥链） | **弱–中**（卡片正文经 IM 云端，须严格脱敏仅作提醒跳转） | **强**（调用原生 Keychain / Keystore + 生物识别 + 扫码） | **极强**（完整原生安全 enclave 与系统级锁定） |
| **弱网保活、Diff 阅读与语音交互** | **中**（Web 音频与切后台恢复较脆弱） | **弱**（复杂流式输出与代码 Diff 在聊天窗内体验差） | **中–高**（WebView 渲染 Diff/Markdown 表现好，长列表和键盘细节需调优） | **极强**（原生手势、原生键盘辅助条、语音通话与终端体验上限最高） |
| **分发与迭代成本** | **极低**（免商店审核，随服务端即时更新） | **低**（企业工作台内分发，免个人安装） | **中**（需维护 iOS/Android 打包、签名、TestFlight/企业分发） | **高**（独立跨端技术栈 + 双端原生构建/审核长期维护） |
| **最适用场景** | 内网快速 POC 验证、零安装临时救火 | 中国企业研发团队**极速上线提醒与轻量审批** | **Vue 团队主导、追求高性价比独立 App 落地** | **长期对标 Orca/Paseo/Happy 打造独立标杆移动产品** |

### 6.2 已收敛的分期实施路线图（对齐 `MOB-01`–`MOB-10` 澄清决定）

结合首版 10 项已定决策，按 **「常驻与 E2EE 三态底座 → Capacitor 双端内测闭环 → 高阶远程反控与语音生态」** 三阶段推进：

```mermaid
flowchart LR
    P1["Phase 1: 常驻 Daemon + 自托管 E2EE Relay + 双宿主三态引导底座"]
    P2["Phase 2: Capacitor Vue 3 双端内测 App (iOS TestFlight + Android APK)"]
    P3["Phase 3: 交互式画面反控 / 全双工语音通话 / Live Activities / 公开上架"]

    P1 --> P2 --> P3
```

- **Phase 1 — 底座、协议与双宿主三态引导改造（`MOB-01` / `MOB-04` / `MOB-05a` / `MOB-06` / `MOB-10`）**：
  1. **常驻 Daemon 与多主机底座**：解耦 Electron `--parent-stream`（桌面关闭窗口默认托盘驻留），新增独立无头 `yss workbench daemon`（支持 `launchd`/`systemd`）；服务端记录主机身份与休眠/离线心跳事件。
  2. **设备配对台账与分级 `mobile` 鉴权**：SQLite 新增 `paired_devices` 表（含 `allowDesktopHighPrivilege` 显式授权开关与设备独立吊销）；桌面端提供 120 秒一次性 QR 配对与元配置管理；`auth-gate.ts` 落地 `mobile` L0–L3 权限策略与 `deviceId` 全量审计。
  3. **出站零知识 E2EE Relay + 直连双模**：实现极简可自托管 `yss-relay`（单容器盲转发 + 限流），`workbench-node` 出站建立 WSS，应用层 X25519 + AES-256-GCM 加密；同步支持局域网/Tailscale 直连；协议与加密客户端抽离为平台无关独立 TS 包。
  4. **单连接 WS 续传、推送总线与草稿隔离**：统一移动端走单条多路复用 WS + `job_events.id` 游标续传 + 输出折叠节流；将 `desktopNotificationPage` 升级为零明文脱敏推送总线（对接 iOS APNs + 可选企微/飞书提醒桥 + Android 可选 FCM）；解除桌面 `draftVersion` 对移动端的阻塞。
  5. **双宿主三态引导协议（`MOB-06`）**：改造 `AgentExecutionPort` 及 Pi RPC / DSH ACP 适配层，支持带落库审计、宿主不支持降级为 `queue`、以及中断/结束未消费自动回退防丢的 `steer` / `queue` / `interrupt` 完整三态能力。
- **Phase 2 — 首版双端内测 App 完整闭环（`MOB-02` / `MOB-03` / `MOB-07` / `MOB-08` / `MOB-09`）**：
  - **载体与分发**：基于现有 `ui` 抽离专属精简 Vue 3 移动视图，通过 **Capacitor** 打包独立 App，以 **iOS（TestFlight）+ Android（直装 APK）** 双端同步内测首发。
  - **首版核心交付范围**：
    1. **多 Host 切换与总览收件箱**：顶部切换多台配对主机，默认呈现「待你处理 / 进行中 / 近期结果」；
    2. **单会话指挥舱与三态引导**：流式观看、Trace 摘要、文件级折叠 Diff、底部内置端侧原生 **按住说话转文字（ASR）** + `steer`/`queue`/`interrupt` 切换；
    3. **分级高权审批与防误触**：App Lock 生物识别 + L2/L3 动作摘要展示与 **10 分钟生物识别短时提权窗**（授权主手机可远程批文件写、解 Mandate 挂起、切 `fullAccess` 与批本机切前台 GUI）；
    4. **轻量实时截图帧投影**：复用 `embedded-browser/projection` 与 `cua-driver` 截屏，在移动端弱网实时观摩桌面/浏览器进度并配合审批与 `steer`；
    5. **双通道脱敏唤醒与离线安全兜底**：iOS APNs + 可选企微/飞书脱敏通知桥 Deep Link 拉起 App；主机离线展示最后心跳并仅保存手机本地草稿，重连核对后再手动发送。
- **Phase 3 — 进阶体验与生态演进（显式延期项，视内测数据排期）**：
  - **交互式远程画面反控桌面**（低延迟画面流 + 手机触控/键鼠远程处理登录/2FA/CAPTCHA）；
  - **全双工实时语音通话指挥**（ASR + VAD + TTS 语音播报回复）；
  - **iOS Live Activities 锁屏/灵动岛实时进度**与原生通知扩展端侧解密；
  - **官方公网多租户托管 Relay** 与 **App Store / 公开应用商店合规上架**；若未来需要突破 WebView 原生手感上限，可复用 Phase 1 独立 TS 协议包平滑演进至 React Native / Expo。

---

## 七、2026-12-12 首版需求澄清决定追溯表（`MOB-01`–`MOB-10`）

经 `/grill-me` 逐层决策树访谈，以下 10 项核心产品与架构边界已由用户正式确认，构成下游 `yss-analyze-business` 与 `yss-build-spec` 的锁定输入：

| 决策 ID | 主题 | 用户确认方案 | 已否决选项 | 关键区分场景与对下游规格/红线的影响 |
| --- | --- | --- | --- | --- |
| **`MOB-01`** | 网络与部署边界 | **双模协议，首版落地「自托管 E2EE Relay + 局域网/Tailscale 直连」** | 首版建公网官方多租户云中继；仅限局域网不做 Relay | 保留未来扩展公网 Relay 的协议兼容，首版零公网云运维负担且满足企业数据不出域；保持 `workbench-node` 绑定 `127.0.0.1` 不开入站端口 |
| **`MOB-02`** | 首版移动端载体 | **Capacitor 封装专属 Vue 3 移动视图（独立 iOS/Android App）** | 首版新开 React Native (Expo) 栈；纯 Mobile Web / PWA 不打包原生壳 | 最大化复用 `yss-cli/ui` 既有 Vue 3/TS 研发资产，同时获得原生 Keychain/扫码/生物识别/推送；E2EE 通信与状态层抽为独立 TS 包以便未来平滑换壳 |
| **`MOB-03`** | 后台推送与触达 | **双通道脱敏唤醒：iOS 原生 APNs + 可选企微/飞书脱敏通知桥 Deep Link 拉起 App（Android 可选配 FCM）** | 纯原生 APNs+FCM（放弃国内无 GMS Android）；首版完全不做原生推送 | 严格坚持「推送零代码/零业务明文」，点开后经 E2EE 信道拉正文；无需自托管方单独接 5 家国产厂商推送 SDK 即可覆盖国内 Android/内网团队 |
| **`MOB-04`** | 常驻形态与多主机 | **解耦常驻 + 原生多主机：桌面托盘保活 + 无头 `yss workbench daemon` + 手机支持多 Host 配对切换** | 仅托盘保活+单主机；保持现有 Electron `--parent-stream` 绑定 | 解决合上笔记本即断联痛点，支持连接常开 Mac mini / 研发机；注：Spec 工程交付仍受既定 `darwin/arm64` 平台基线约束，普通 Pi Bot 跨平台可用 |
| **`MOB-05`** | 移动端操控权限级别 | **移动端对等桌面高权（放开部分 L3，含远程切 `fullAccess`、批准本机切前台 GUI 等）** | 仅放开到 L2（L3 全禁）；首版严守 L0/L1 只读决策 | **显式修订既有「本机高危操作收敛桌面」历史红线**，使受信任主手机可真正完整驾驭桌面 Bot；下游 Spec 须同步更新 `auth-gate.ts` 权限契约 |
| **`MOB-05a`** | L3 高权边界与防失控护栏 | **按设备在桌面端显式勾选解锁 L3 + 生物识别二次核验（10 分钟短时提权窗）+ 元配置留桌面 + 全量 `deviceId` 审计与一键吊销** | 所有已配对设备默认 L3；仅靠 App 启动锁+普通弹窗 | 严禁通知栏盲批；新增配对/目录白名单/全局安全策略及物理受限的 macOS TCC 弹窗严格留本机；备用机/平板默认不授 L3 |
| **`MOB-06`** | 运行中引导（Steering） | **首版即改造双宿主协议，上线完整三态引导（`steer` / `queue` / `interrupt`）** | 首版仅做持久化队列+中止改向，将 `steer` 留二期；仅中止重发 | **显式调整既有「禁用易失性轮中 `steer`」历史决定**；须在 Spec 中定义 `steer` 落库审计、宿主不支持时降级为 `queue` 提示、中断时未消费自动回退防丢规则 |
| **`MOB-07`** | 桌面/浏览器画面观测 | **轻量实时截图帧投影（复用 `embedded-browser/projection` + `cua-driver` 截屏，只观摩+发 `steer`/审批）** | 首版即做交互式远程画面/noVNC 反控桌面；纯文本不做画面投影 | 低带宽、自托管 Relay 友好，配合 `MOB-05` 消除远程批 GUI 时的盲批风险；实时触控反控登录/2FA 显式顺延至 Phase 3 |
| **`MOB-08`** | 语音交互深度 | **首版内置端侧原生 ASR「按住说话转文字」进入输入框核对发送** | 首版即做全双工实时语音通话（ASR+TTS）；仅靠系统输入法听写 | 兼顾走动单手效率与高权/技术专有名词发前核对，零云端语音泄密与费用；全双工语音通话顺延至 Phase 3 |
| **`MOB-09`** | 平台验收与分发节奏 | **iOS（TestFlight）+ Android（直装 APK）双端同步内测首发** | 仅 iOS 单端先行；首版即筹备 App Store 等公开商店上架 | 避免首版卡死在公开商店合规审核周期，快速在 iPhone 与国内 Android 研发用户中完成双端真实闭环验收 |
| **`MOB-10`** | 多端草稿与离线规则 | **草稿按端隔离互不阻塞 + 主机离线仅存手机本地草稿，主机重连刷新后再手动确认发送** | 离线允许只读指令自动静默补发；全端强同步单草稿+离线禁用输入 | 彻底解除桌面 `draftVersion` 锁冲突；在已开放 L3 高权前提下杜绝主机休眠数小时唤醒后静默执行过时指令的风险 |
| **`MOB-11`** | 设备数量与吊销规则 | **单主机最多配对 5 台设备（逐台独立授权与吊销）；吊销立即踢断连接并清空手机缓存，弹窗默认保留该设备发起的在途轮次并支持勾选同步急停** | 吊销强制一律急停所有在途轮次；单主机限绑 1 台设备 | 兼顾主手机+备用设备灵活管理与应急风控选择权，避免误吊销或更换手机时打断正在跑的耗时任务 |
| **`MOB-12`** | 三态引导默认动作与防丢兜底 | **运行中主发送默认为 `steer`（Pi 1.9.1 原生直通，DSH 暂不支持时明示降级为 `queue`），同栏一键切换 `queue` / `interrupt`；中断或结束时未消费 `steer` 自动退回手机本地输入框草稿并高亮提示重发** | 未消费 `steer` 自动转入持久化队列；主发送默认为 `queue` | 贴合“边看边插话纠偏”的直觉心智，同时防止轮次意外终止后过时 `steer` 在用户未察觉时自动排入下一轮 |
| **`MOB-13`** | 多主机总览视角与 Bot 管理范围 | **总览收件箱默认跨全部已配对主机聚合汇总（带主机徽标、顶部可按单机筛选）；移动端支持既有 Bot/频道下新开会话及切换模型/权限，新建或删除 Bot/频道留桌面** | 移动端支持新建/编辑/删除 Bot；总览仅单主机隔离视角 | 离桌时一屏收齐笔记本与常开研发机的全部待处理阻塞，同时保持移动端交互聚焦“指挥与办理” |
| **`MOB-14`** | L2/L3 生物识别核验粒度 | **L2（文件写审批/Mandate 恢复）复用 10 分钟生物识别提权窗（支持手动一键锁定）；L3（切 `fullAccess` / 批本机切前台 GUI）永远强制单次生物识别核验，不复用 L2 窗口** | L2 与 L3 共用 10 分钟窗口；L2 也每笔强刷脸 | 既避免连续审批多个文件时反复刷脸造成阻力，又为最危险的 L3 提权与切前台操作守住独立硬确认门控 |
| **`MOB-15`** | 工程交付办理深度与视觉基线 | **手机端支持 Mandate 挂起处理、冻结 Diff 核对、委派树监控与一键中止，原 Spec 逐条 AC 正式人工验收签收留回桌面；视觉延续工作台浅色毛玻璃（`#F5F5F6` + `#3E6AE1`）并适配移动手势与 44px 触控热区** | 手机端开放原 Spec 正式签收；首版不接入 Mandate/委派树 | 保持与桌面工作台同一视觉家族并完整覆盖工程阻塞解阻，同时把严肃的多条目最终签收留在桌面大屏 |
| **`MOB-16`** | 存量 `fullAccess` 会话发单门控（独立审查增量） | **非 L3 设备用默认 `fullAccess` 助手新开会话自动降档为「先询问」且禁向存量 `fullAccess` 会话发单；L3 主手机切入或首次接手存量 `fullAccess` 会话做 1 次单次生物识别，同会话后续轮次可直接续发（本机取消授信即刻阻断）** | L3 主手机每次发单均强制刷脸；非 L3 设备允许借默认助手绕过审批 | 彻底堵住非 L3 备用设备借默认 `fullAccess` 助手绕过 L2/L3 写审批的安全漏口，兼顾主手机连续对话流畅度 |
| **`MOB-17`** | 桌面关闭主窗与内置浏览器保活统一（独立审查增量） | **显式局部修订《内置受控浏览器》FR-01.3：桌面关闭主窗改为隐藏主窗至托盘（保留隐藏窗口与内置浏览器视图及在途轮次存活不中断），仅彻底退出/崩溃/切数据目录时弹窗确认并中止** | 保留关闭主窗弹窗中止内置浏览器轮次 | 消除本规格与《内置受控浏览器》的规则冲突，真正兑现离桌随手关窗不断联 |
| **`MOB-18`** | V1 移动端新建 Spec 工程交付与 `L1-Draft` 签发归属（独立审查增量） | **V1 同步补齐「移动端新建发起 Spec 工程交付」「从 `L1-Draft` 签发不可变 Mandate」与「Mandate 越界/加预算升版」完整流程，统一归入 L3 单次生物识别核验（非 `darwin/arm64` 主机硬拒），并在原型补全入口** | 将新建 Spec 交付留回桌面；将 `L1-Draft` 签发误放 L2 造成权限倒挂 | 消除 L2/L3 权限倒挂与承诺空壳，使离桌主手机具备从发起受控交付到解阻恢复的完整闭环（正式逐 AC 签收仍留桌面） |

### 显式非目标与顺延范围（首版不做）
- 不在首版建设和运营官方公网多租户云中继集群（预留协议兼容）；
- 不在首版支持移动端新建/删除 Bot 或频道，及原 Spec 逐条 AC 正式人工验收签收；
- 不在首版实现远程触控/键鼠反控桌面（noVNC / 实时视频流接管）；
- 不在首版实现全双工实时语音通话（TTS 播报 + VAD 对讲）；
- 不在首版推进 App Store / 国内应用商店公开上架与 5 家国产 Android 厂商原生推送 SDK 接入；
- 不允许移动端执行新增设备配对、修改工程目录白名单、篡改全局安全策略与点击 macOS 系统级 TCC 弹窗。

---

## 八、未知项、双宿主实查结果与通道限制

1. **双宿主运行中 `steer` 能力实查结论（已于 2026-12-12 本地核实）**：
   - **Pi 宿主（本机 `@earendil-works/pi-coding-agent@1.9.1`）**：实查其 `dist/modes/rpc/rpc-types.d.ts` 与 `CHANGELOG.md` 确认**原生支持**运行中 RPC 指令 `{ type: "steer", message, images? }` 与 `{ type: "follow_up", message, images? }`，并返回按输入细分的 `disposition` 回执，可直接打通运行中轮中注入；
   - **DSH 宿主（本机 `/usr/local/bin/dsh` `0.2.2-rc.5`）**：经 ACP stdio 运行，当前工作台仅接入标准 `session/prompt` 与取消通知，未见原生运行中 `steer` 协议帧。因此首版必须将「运行时探测宿主 `steer` 能力、不支持时明确返回降级回执并转入 `queue`」作为核心规格条款，后续 DSH 升级支持 ACP 轮中注入后即可无感解锁直通。
2. **外部闭源/未实机压测部分**：Grok Bot 为闭源商业服务，其云主机调度与移动端底层通信协议基于 2026 年公开产品文档与社区评述整理，未获取内部接口抓包；Orca、Paseo、OpenBot 的最新移动端内部源码未在本地拉取编译，弱网重连表现与推送局限依据公开 GitHub 仓库文档、Issue 讨论及本机已装版本技能资料交叉核实。
3. **动态实测边界**：本轮对 `yss-cli@aac3e6b` 开展的是静态源码与既有规格审计，未启动 Electron / `workbench-node` 运行网络压测，未读取用户本机 `~/.orca/`、`~/.paseo/` 中的个人数据与凭据。
4. **易变商业与版本信息**：社区产品迭代极快（尤其是开源 ADE 与 xAI 订阅政策），本报告所述版本、许可证（如 OpenBot PolyForm 1.0.0）及 Grok Bot 定价（\$30/\$100/\$200/月）均以 **2026-12-12** 检索到的公开资料为时点基线，正式立项前如涉及依赖引入或商用借鉴须再次核验最新许可条款。

---

## 九、主要参考来源与源码索引

### 9.1 本仓内部一手证据（`yss-cli@aac3e6b`）

- 桌面进程与启动拓扑：[desktop.ts](../../workbench-node/src/desktop.ts)、[server.ts](../../workbench-node/src/entrypoints/server.ts)、[protocol.ts](../../workbench-node/src/protocol.ts)
- 实时通道与多主题订阅：[hub.ts](../../workbench-node/src/transport/realtime/hub.ts)、[realtime.ts](../../workbench-node/src/protocol/realtime.ts)、[useBotRoundLiveStream.ts](../../ui/src/views/Bots/hooks/useBotRoundLiveStream.ts)
- 存储、游标事件与通知源：[store.ts](../../workbench-node/src/store.ts)、[workbench.md](../workbench.md)
- 既有 Bot 调研与治理红线：[2026-12-07-orca-agent-dashboard-yss-bot.md](2026-12-07-orca-agent-dashboard-yss-bot.md)、[2026-12-08-bot-conversational-creation-research.md](2026-12-08-bot-conversational-creation-research.md)、[2026-12-10-cua-driver-bot-integration.md](2026-12-10-cua-driver-bot-integration.md)

### 9.2 社区产品公开参考来源（截至 2026-12-12）

- **Orca**：官方站点 https://orca.dev 、GitHub 开源仓库 https://github.com/stablyai/orca （含 `docs/site/content/docs/mobile.mdx`、Remote Orca Server 与 Orca Bots 架构文档）
- **Paseo**：官方站点与文档索引 https://paseo.sh 、https://paseo.sh/llms.txt 、GitHub 仓库 https://github.com/getpaseo/paseo 、开源中继 https://github.com/getpaseo/paseo-relay 、官方 Bot 插件 https://github.com/oliexe/paseo-bots
- **OpenBot**：官方站点 https://openbot.run 、https://useopenbot.com 、GitHub 仓库 https://github.com/nightly-labs/openbot （PolyForm Noncommercial License 1.0.0）
- **Grok Bot**：xAI 官方站点 https://grok.com 与 2026 年公开产品定价及评测文档
- **对照组标杆**：Happy / Happier（https://happy.engineering 、https://happier.dev ）、OpenClaw（https://openclaw.ai 及 2026 年 CVE-2026-25253 公开安全披露）、Anthropic Claude Code Remote Control 官方文档与社区架构分析
