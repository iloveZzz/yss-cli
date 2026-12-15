# YSS 工作台 Electron 架构方案

2026-12-15 修订 · 桌面统一提供运行时，CLI、桌面、插件独立交付。

[业务规格与验收](2026-12-06-workbench-electron-migration-spec.md)定义替换范围。桌面端以 Electron 和 TypeScript 交付，随包提供 Node.js 工作台服务。现有 Vue 页面通过客户端访问服务，Rust CLI 保留工程命令和工作台命令入口。目标是桌面构建、安装和日常工作台运行均不依赖 Cargo、rustc 或 YSS 的 Rust 二进制。

## 基线与选型

YSS 源码基线为 `yss-cli` 的 `dsh@09b39b87c6f95aba725ef1d9650979206f483bbb` 及 2026-12-06 该工作树中读到的 DSH 插件实现。正式 CLI 基线为 `v3.24.0`。当时的 Tauri 打包随附 `yss`，Axum 服务和 Vue 构建产物由 Rust CLI 提供。当时的 DSH 插件也借助 `yss` 启动工作台。 [桌面构建](../../desktop-build.md) · [CLI 入口](../../../src/bin/yss.rs) · [DSH 启动适配](../../../plugins/dsh-workbench/src/host.ts) · [原 CLI 发行](https://github.com/iloveZzz/yss-cli/releases/tag/v3.24.0)

对照 Paseo 源码 `757b1b89a036c413d5dfa9f0e169c8d3f4f7b812`。该快照的 Electron 入口管理独立的本机服务进程，服务使用 Node.js、TypeScript、Express 和 `ws`，桌面包使用 electron-builder 和 electron-updater。协议、客户端、服务及桌面分别组织。 [Paseo 架构](https://github.com/getpaseo/paseo/blob/757b1b89a036c413d5dfa9f0e169c8d3f4f7b812/docs/architecture.md) · [服务依赖](https://github.com/getpaseo/paseo/blob/757b1b89a036c413d5dfa9f0e169c8d3f4f7b812/packages/server/package.json) · [桌面依赖](https://github.com/getpaseo/paseo/blob/757b1b89a036c413d5dfa9f0e169c8d3f4f7b812/packages/desktop/package.json)

| 部分 | YSS 目标 |
| --- | --- |
| 桌面宿主 | Electron main 管理窗口、菜单与托盘、通知、登录启动、文件选择、桌面更新和自身启动的服务。preload 向可信工作台页面提供粒度明确的原生操作。 |
| 工作台服务 | TypeScript 配合 Node.js 24 LTS。Express 提供本机会话、静态资源和现有 HTTP 操作，`ws` 用于统一客户端的实时事件。Zod 校验进程边界输入。运行、权限、队列、回执和存储由服务负责。 |
| 工作台客户端 | Vue 3、Vite 和 pnpm 沿用现有工程。复用 `ui/src/services` 的调用入口，将桌面、浏览器和 DSH 的宿主差异收敛到适配处。CLI 保留现有命令及机器可读输出。 |
| 数据与终端 | SQLite 继续保存权威工作台记录。以现有存储及事务行为作为兼容依据，SQLite 驱动由目标平台兼容验证选定。终端延用 xterm，Node.js 服务以 `node-pty` 管理受限的本机终端会话。 |
| 构建与更新 | 使用 electron-builder 和 electron-updater。选用发布时仍受维护且通过最低系统验证的 Electron 版本，锁定依赖。桌面流程独立生成 Vue、Node.js 服务和安装包，Rust CLI 只构建工程命令、模板 Bundle 与工作台客户端，独立生成发行清单。 |

桌面端携带与目标架构匹配的私有 Node.js 24 运行时、原生锁和生产依赖。按同一 ABI 构建和验证原生模块。CLI 和插件只使用协议 v2 的本机服务。 [Paseo 进程启动](https://github.com/getpaseo/paseo/blob/757b1b89a036c413d5dfa9f0e169c8d3f4f7b812/packages/desktop/src/daemon/node-entrypoint-launcher.ts) · [Electron 原生模块兼容](https://www.electronjs.org/docs/latest/tutorial/using-native-node-modules)

协议定义现有工作台命令、事件、能力和版本的跨进程含义。TypeScript 客户端承接会话、调用和续读，业务页面通过该客户端访问服务。服务内按现有业务边界迁入工程与 Spec、生命周期、作业与队列、Bot、证据与回执，集中执行授权和事务。服务端分别适配 SQLite、Git、平台 CLI、Agent 宿主和 PTY。Rust CLI 消费同一协议，工程工具和模板资源继续由原 CLI 模块办理。 [现有 Vue 服务入口](../../../ui/src/services/workbench.ts) · [现有工作台服务入口](../../../workbench-node/src/entrypoints/server.ts)

## 平台与兼容性

Apple 芯片 macOS 13.5 是桌面及随包工作台的共同下限。Paseo 对照版本的 Electron 44 支持 macOS 13 起，Node.js 24 官方独立二进制目标为 macOS 13.5 起。Electron 候选版本和随包原生模块仍须在 13.5 上实际装载验证。DSH 插件还须满足上游宿主的系统要求。 [Electron 44](https://www.electronjs.org/blog/electron-44-0) · [Node.js 24 平台与二进制](https://github.com/nodejs/node/blob/v24.x/BUILDING.md#platform-list)

桌面安装包和更新入口公开同一最低系统要求，CLI 连接前核对协议、服务身份和能力。Windows x64 分别验证 Windows 10 22H2 和 Windows 11。较旧系统保留匹配的既有入口及备份。Rust CLI 的工程命令按自身平台支持范围运行。对应验收见主规格 AC-01、AC-03 和 AC-10。

## 进程与权限

```mermaid
flowchart LR
  App["Electron 主进程"] -->|"管理自身启动的服务"| Service["Node.js 工作台服务"]
  App <-->|"限定 IPC"| Desktop["Vue 桌面业务页"]
  Desktop --> Client["工作台客户端"]
  Web["Vue 浏览器业务页"] --> Client
  DSH["DSH 插件主面板"] -->|"node-client.ts"| Service
  CLI["Rust CLI 工作台命令"] -->|"发现、核验及 HTTP 调用"| Service
  Client -->|"会话 HTTP 与实时事件"| Service
  Service --> Store["本机 SQLite 与成果文件"]
  Service --> Tools["受权工程操作、Agent 适配与 PTY"]
  Service -->|"工程维护"| Worker["CLI Worker 与模板 Bundle"]
  DSH --- Session["DSH 原生会话"]
```

- 发现服务时核对数据目录的真实身份、实例归属、协议版本及能力。同一目录的路径别名复用同一身份。只有在确认无可用实例、取得写入权且完成存储检查后才公布服务地址。占用结果未知、身份冲突或服务不兼容时，将诊断交给调用方，保持原实例和目录。
- 桌面负责服务启动、可选常驻和停止。关闭窗口与退出分别处理。升级和切换目录时按原实例协调作业与队列，旧响应仍归原实例。CLI 与插件退出不影响服务。
- 服务默认监听回环地址，HTTP 和 WebSocket 均校验本机会话、允许的来源及各操作的权限。Electron 业务页启用上下文隔离与沙箱，通过限定的 preload 接口调用原生能力。IPC 验证发送页和参数。外部预览使用独立权限范围。工作台凭证仅在授权连接范围内传递，应用之间只传当前业务操作所需信息。 [既有本机会话行为](../../workbench.md#个人-spec-工作台) · [Electron 安全建议](https://www.electronjs.org/docs/latest/tutorial/security)
- DSH 插件通过公开机制连接已运行的桌面服务，离线提示启动桌面后重连。原生会话、模型调用和宿主历史归 DSH。已核实可编辑的组合下，用户确认差异后由 Node.js 服务复核原轮与文件基线，办理写入并记录回执。仅查阅组合禁止派发文件写入。 [DSH 集成原验收](../2026-12-05-dsh-workbench-integration/2026-12-05-dsh-workbench-integration-spec.md#验收场景)

## 兼容与接管

1. **命令及事件契约。** 沿用现行 `yss workbench` 的查询、登记、进度、编辑等现役命令及其参数、JSON 信封和退出语义。CLI 经回环 HTTP 调用现有服务，离线返回 NOT_READY。浏览器使用一次性授权。接管与 WAL 切换由桌面随包入口停服执行。Vue 的 HTTP 调用及所需 NDJSON 兼容入口继续消费原业务语义。WebSocket 和兼容入口共用已提交事件、游标与续读规则。断线后补读缺失段，再继续实时订阅。 [现有 CLI 命令](../../cli-help.md#个人-spec-工作台) · [现有工作台事件入口](../../../workbench-node/src/transport/realtime)
2. **确认迁移来源。** 按既有桌面配置和入口显式传入的数据目录定位仓库外的原工作台数据，核对存储身份和工程检出。默认目录可能已有另一份工作台。自选路径不可用、身份冲突或配置损坏时，提示用户核对当前路径或选择对应备份。完整保留旧 JSON 或 SQLite、存储标记、成果引用和已保存记录。现有宿主独有的草稿记录其原位置及取回方式。 [旧桌面目录配置](https://github.com/iloveZzz/yss-cli/blob/09b39b87c6f95aba725ef1d9650979206f483bbb/desktop/src/connection/config.rs) · [个人数据与恢复](../../workbench.md#数据与恢复)
3. **转移写入权。** 旧服务在数据目录上持有操作系统文件锁。先处置在途作业、核对待定结果并保留暂停队列，再确认旧服务、开机启动项和可离线写入的旧工作台入口已受控。旧数据在其写入受控后取得一致备份。新服务若能使用经实测与旧版互斥的锁，可接管原目录。需要迁到新目录时，明确切换所有业务入口，并验证旧默认启动、插件重开及 CLI 离线模式无法再经旧工作台写入同一现用检出。候选目录仅供迁移验证，无法证明旧写权已解除时停止正式切换。 [现有存储锁](../../../workbench-node/src/store.ts) · [文件锁实现](../../../workbench-node/src/kernel/app-paths.ts)
4. **恢复与回退。** 切换前校验独立备份中的记录和对象引用。切换意图、成功状态与对应数据身份可核对，中途失败时按已证实的位置恢复，重复运行沿用同一迁移结果。回退读取升级前备份并保全新版新增记录。演练旧版写入时通过隔离检出验证。恢复业务办理前重新核对当前写入者、工作区和授权。 [现有备份与恢复约定](../../workbench.md#数据与恢复) · [历史数据库设计](../../superpowers/specs/2026-11-14-workbench-sqlite-storage-design.md)
5. **重试与结果核对。** 请求身份、原始操作及范围与受理记录一起持久化。重复请求先查原轮，同标识输入变化则报告冲突。结果暂不能确认时保留待核对状态，查持久记录和磁盘差异。连接失败或重启时不得以其他运行组件重新派发原请求。已确认未受理时按用户明确指示续办。 [运行可靠性原验收](../2026-12-03-workbench-runtime-reliability/2026-12-03-workbench-runtime-reliability-spec.md#验收)

## 构建、切换与发行

| 发行物 | 装配与核对 |
| --- | --- |
| 独立桌面 | 同一源码快照独立构建 Vue、Node.js 服务和 Electron。在无 Rust 工具链及无 YSS Rust 产物的 runner 上生成并检查候选。macOS 交付签名并公证的 DMG，同时为 Electron 更新提供 ZIP 及对应清单。Windows 使用完整 NSIS 安装器及代码签名。运行组件按实际启动的 Node.js 版本及架构验证。 |
| Rust CLI | 工程 Bundle、Rust 源码和发行清单记录实际来源、版本及摘要。工程 Worker 复用事务、文件保护和预览指纹。CLI 更新保留安装收据和失败恢复机制，独立于 UI 与服务发布。 |
| DSH 插件 | 普通包和宿主集成包使用同一个直连客户端和共享类型，均无需原生 CLI。按宿主版本、平台和服务能力核对仅查阅与授权编辑边界。 |

现行 CLI 更新器以 GitHub `/releases/latest` 发现 CLI 正式版，并且只接受清单和一个 CLI 程序载荷。附带 Node.js 组件的新归档无法直接交给该版本安装。候选路径可采用兼容的过渡版本，或从原有入口提供可验证的一次性安装指引。选定的路径须从实际现行 CLI 演练正常升级、安装中断、受管文件保护和恢复。桌面发布维持原 CLI 的正式版发现。 [CLI 更新与安装说明](../../build-install.md#安装和升级) · [归档验证](../../../src/updater/release.rs)

旧 Tauri 的发现逻辑先选最高 `desktop-v*`，再寻找 Tauri 的 `latest.json`。Electron 更新走独立可辨认的发现路径，过渡期旧 Tauri 使用原格式或经核验的迁移指引。Electron 候选需验明更新来源、平台架构、最低系统、版本与载荷绑定及系统签名。在隔离发行环境让旧 Tauri、Electron 与正式 CLI 同时检查更新，核对各自的选择及拒绝结果。 [旧桌面渠道](../../desktop-build.md#桌面发行与-cli-latest) · [Tauri 发现实现](https://github.com/iloveZzz/yss-cli/blob/09b39b87c6f95aba725ef1d9650979206f483bbb/desktop/src/update.rs) · [electron-builder v26 更新资产](https://www.electron.build/v26/docs/features/auto-update/)

先在脱敏数据上验证服务发现、原轮受理、写入后的回执核对与旧写权交接，再用各入口和真实平台候选覆盖主规格的代表操作。签名、旧入口切换、升级与故障恢复分别按实际产物核对。以相应平台通过的范围决定正式替换。

## 研发验证重点

- 以现用服务的可观察行为建立对照，覆盖同名工程不同检出、路径别名并发启动、写入后应答丢失、断线续读及结果待核对。每次核对对应到同一轮、同一文件差异及同一持久回执。
- 用默认和自选数据目录演练迁移、中断恢复和隔离回退。验证旧入口重启后对现用检出的写入隔离。保留原备份与升级后新增记录。
- 在真实目标系统验证窗口、通知、托盘、自启动、目录选择、中文终端、工作台预览、升级与卸载。分开记录开发运行、无签名候选和真实签名产物的证据。
- SQLite 驱动及跨版本锁兼容、Node 原生模块、CLI 发行迁移、安装体积和冷启动数据以实际候选验证为准。本设计依据源码与文档拟定。
