# YSS 工作台融入 DeepSeek Harness 桌面生态的调研记录

记录日期为 2026-12-05。产品方向来自本次讨论，YSS 作为 DeepSeek Harness（DSH）的生态集成，用户最终在 DSH Desktop 内使用工作台，独立 YSS 桌面应用退出发行。此次调查核对了插件在原版宿主内能做什么、既有用户能否安全切换，以及谁有权把它交付到官方安装包。产品决定和验收见[主规格](../spec/2026-12-05-dsh-workbench-integration/2026-12-05-dsh-workbench-integration-spec.md)。

## 判断

| 问题 | 判断 | 会改变判断的证据 |
|---|---|---|
| 原生工作台可行吗 | 值得试点。DSH 已有可扩展的主面板、工作区与会话草稿。YSS 已有独立本机服务和业务数据。最大的不确定性在于第三方插件能否在正式桌面版内约束实际写入、取回可靠回执。 | 原版 DSH 上，一个插件经过关闭重开，仍能从一份真实脱敏 Spec 回到原会话、正确检出和实际文件差异。如果同一轮能绕过授权，编辑场景就不能开放。 |
| 值得去掉独立桌面吗 | 最有价值的是让人从同一份 Spec 进入执行、再回到工程结果，省去跨窗口复制上下文和猜测写到了哪里。只迁移导航图标，价值有限。独立桌面的签名和更新成本可望下降，同时会新增插件兼容和上游变更处理成本。 | 用同一类真实任务对照现有入口和插件，记录手工复制次数、找回原会话与结果的用时、需回到旧入口的原因及两端维护投入。当前没有对照基线、收益数字或用户采用率。 |
| 能否与官方桌面一同发行 | 生态试点由 YSS 可控，进入官方目录或安装包取决于上游。公开材料说明了发行机制，尚无 YSS 获得接纳、排期、品牌或签名授权的证据。 | 上游明确维护责任、分发方式、适用平台和版本，且从该版本官方安装源能复现所约定的用户体验。 |

## 采用的版本与证据

| 对象 | 本次采用的事实 | 核查入口 |
|---|---|---|
| YSS | 产品仓 `main@fbbbe2f`。本机发布版 CLI 为 `3.24.0@99e4786`，已安装的 YSS 工作台为 `0.1.3`。仓库当前能力与安装版区分取证。 | [固定修订的工作台说明](https://github.com/iloveZzz/yss-cli/blob/fbbbe2f026a264907d3056a49ff0af6970307226/docs/workbench.md) · [本仓桌面说明](../desktop-build.md) |
| DSH | 本机 CLI 和官方 macOS ARM64、Windows x64 稳定桌面更新源均指向 `0.2.2-rc.5`。GitHub 的 `0.2.3-alpha.3` 另作发展方向参考。 | [官方下载](https://www.deepseek.com/harness/) · [macOS 更新源](https://download.deepseek.com/dsh-desk/feeds/mac-arm64/stable-mac.yml) · [Windows 更新源](https://download.deepseek.com/dsh-desk/feeds/win-x64/stable.yml) · [alpha 标签](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.2.3-alpha.3) |
| 历史验证 | 旧方向由 YSS 启动 DSH ACP。2026-12-02 的隔离候选记录过授权写入、读回、受保护路径拒绝及持久事件回放，原始运行记录来自当日本机调研会话。该证据只适用于当时的候选和执行方向。当前源码在 macOS ARM64 有 DSH 适配，Windows 原生会话中的受控写入仍缺实机证据。 | [当时的 YSS 热修](https://github.com/iloveZzz/yss-cli/commit/6e435353af4552b664f10ea293e6751ae4970db6) · [既有会话规格](../spec/2026-12-02-agent-ai-sdk-ui/2026-12-02-agent-ai-sdk-ui-spec.md) · [现行 DSH 适配](../../src/workbench/dsh/macos.rs) · [DSH ACP 接口说明](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/acp/acp/README.md) |

## 宿主可以承接什么

1. **工作台入口与原生会话。** 插件可为左栏注册入口，并按相同标识在主区挂载面板。工作区支持在选定目录打开带提示词的会话草稿。会话侧栏可承载所选 Spec、检出与回执的上下文。社区在 Windows 上报告过侧栏、主页面和宿主端扩展协同的实例。这支持开展原生试点，YSS 的页面、权限和回执仍需在原版客户端实测。[DSH 主面板插槽](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/client/ui-sidebar/README.md#global-panel-entries) · [工作区和草稿](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/client/ui-workspace/README.md) · [会话右栏](https://deepseek-harness.github.io/deepseek-harness/en/reference/subsystems/sidebar-right) · [社区作者实测](https://github.com/deepseek-ai/deepseek-harness/discussions/14870)
2. **YSS 可保留的业务能力。** Tauri 目前连接已有工作台服务，或启动随包的 `yss`。浏览器共用其业务界面。工程绑定、Spec、工作台历史及结果已有权威来源。旧页面设置了禁止被其他页面嵌入的策略，接口还校验本机会话和来源。建议借 DSH 自身的客户端及宿主扩展承载交互，在本机调用限定的 YSS 能力。需用独立插件验证宿主可发现的方法、授权和兼容版本。[现有连接逻辑](../../desktop/src/connection/service.rs) · [工作台页面及请求保护](../../src/workbench/server.rs) · [DSH 宿主接口示例](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/docs/cookbook/adding-a-remote-api.md)
3. **写入、隐私与证据。** 原 ACP 适配显式收窄工具权限。进入 DSH 原生会话后，同样的保护须覆盖该轮所有可写途径并核对实际差异。现行 YSS DSH 工具事件使用 `toolCallId`，Bot 时间线的一条读取路径取 `id`，据此存在工具步骤漏显的可能。用户判断工程结果应以实际回执为准。另据 DSH 源码，基础组合挂载的会话日志插件默认启用，可在适用的 DeepSeek 模型请求中附带增量会话日志。此次未抓包，无法据此断言某条用户资料已经发出。原生试点先用脱敏材料核对发送内容、可控范围及用户看到的告知。[现行工具事件](../../src/workbench/dsh/macos.rs) · [Bot 时间线](../../src/workbench/bots/trace.rs) · [DSH 基础组合](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/bundle/base/cordis.patch.yml) · [会话日志插件](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/session/session-log-deepseek/README.md)

## 已确定的技术分工

2026-12-05，用户在技术分工侧聊（会话标识 `01a24684-d73d-78e3-ab36-88d01b91a6e5`）确认以下方向，并要求写回本规格。此处记录首版的实现方向和待验证假设。用户随后明确，试点与正式随版都只使用原版 DSH 向插件开放的扩展点，YSS 不改动 DSH 内核。下表中的 Rust 组件归属 YSS，由工作台插件和独立 CLI 共用。两者在原版 DSH 上的联调仍待实施。

| 范围 | 首版分工 | 对维护和用户体验的影响 |
|---|---|---|
| YSS 插件内的 DSH 适配 | TypeScript 适配代码随 YSS 插件交付，通过目标宿主开放的接口接入面板、工作区、会话草稿及会话身份。用户从 Spec 进入草稿时带入所选工程与版本，返回时依据原会话标识定位。 | DSH 升级后，由 YSS 在插件侧适配接口变化。工作区的显示名称不能替代 YSS 的工程与检出绑定。 |
| YSS 本地业务内核（插件和独立 CLI 共用） | 保留 Rust，负责既有数据、工程及检出绑定、逐轮写入权限校验、作业恢复和文件回执。两个入口对同一份 Spec 使用同一历史和回执。同一数据目录由单一写入者管理。插件通过 YSS 业务操作查询或提交，禁止插件直写数据库，授权和恢复规则集中在 Rust 中。 | 无需全量重写 Rust，也无需新增独立 Node.js 服务。已有数据与在途作业可沿用既有处理逻辑。需要实测切换入口、断开重开并读取原轮时是否出现重复派发或重复写入。[现有数据目录与写入锁](../../src/workbench/store.rs) · [现有作业恢复](../../src/workbench/jobs.rs) |
| 官方安装与升级 | 正式随版由 DSH 上游在发行组合中收录 YSS 插件和配套的平台二进制。工作台继续使用同一插件入口。插件办理不依赖系统预装 Node.js、全局 yss CLI 或其他 YSS 运行组件。 | 上游是否接纳这些二进制进入官方签名、安装与升级仍待确认。获接纳后还要核验各平台安装包的实际内容，以及升级后读取原数据和回执的能力。 |

如果目标版本的插件接口无法完整约束本轮写入，YSS 在该版本仅提供可安全办理的本地查阅，并记录缺少哪项扩展能力。待上游正式提供相应接口，再通过插件复验受控编辑。

试点与正式随版用两种设备条件回答不同问题。在 macOS Apple 芯片试点机上，以插件授权编辑一个文件。写入后断开并重开 DSH，让插件和独立 CLI 分别读取原轮，与磁盘差异核对，要求同一回执、一次写入。正式随版时另用无外置依赖的干净设备完成首次编辑和官方升级后的读回。这两项分别对应 AC-14 和 AC-13，均待实测。每个可编辑的平台与宿主、插件版本组合还须分别复验拒绝越权、材料发送及未知结果恢复（AC-05～07、12）。仅能查阅的版本按实际能力说明。[验收原文](../spec/2026-12-05-dsh-workbench-integration/2026-12-05-dsh-workbench-integration-spec.md#验收场景)

## 全产品改造范围

本次按命令、工作台业务和桌面职责盘点。现状依据为产品仓源码及已安装 CLI 的命令帮助。下表给出各项的改动判断和验证方法。原型、既有 ACP 测试和源码盘点均不能代替原版 DSH 插件的真机结果。

| 现有能力与代码依据 | 复用、解耦或宿主承接 | 如何验证与处理缺口 |
|---|---|---|
| 独立 CLI 的 `init`、`attach`、`sync`、`skills`、`scaffold`、`doctor`、`recover`、`upgrade`、`version`。[命令分派](../../src/cli.rs) · [命令说明](../cli-help.md) | 保留独立入口、模板、脚手架与原有事务。CLI 升级继续按 CLI 自身渠道处理。只有发现某个独立操作实际要求桌面或宿主时，才改它的依赖。 | 在未安装 DSH 的环境走 AC-15，先验证独立项目命令，再由 CLI 实际办理已有 Spec、核对磁盘差异和回执。完成后才接入插件读回原轮。另用既有项目验证 attach、用未完成事务样本验证 recover，按原 CLI 渠道验证升级。 |
| 工作台首页、Home、Spec 和生命周期的页面查询。[页面读取](../../ui/src/services/workbench-read.ts) · [Rust 查询视图](../../src/workbench/read_model.rs) | 保留 Rust 对项目范围、状态和历史的计算。插件面板沿用 YSS 原型，由插件适配读取结果。浏览器页面路由、请求来源保护与业务读取分开处理，插件不自行拼装另一份可写状态。 | 同一工程、采用版本和在途作业，从插件与 CLI 查阅应一致。检查同名工程和空数据目录。页面接入受限时保留独立 CLI 查询入口。 |
| 工作区、工程目录和检出选择。[工程导航](../../ui/src/router/project-navigation.ts) · [检出识别](../../src/workbench/checkout.rs) | DSH 提供当前工作区，TypeScript 插件将选择交给 YSS 核对。工程绑定、检出标识与授权归 Rust，用户切换宿主标签页不能沿用旧检出的写权限。 | 用同名目录和同一仓库的两个工作树运行 AC-02。工程页、规格详情和会话必须一致显示绑定检出与当前实际检出。无法取得可核实的检出时，仅提供本地查阅和重新选择。 |
| 原生草稿、会话映射、旧 ACP 和 Bot 历史。[现行 DSH 适配](../../src/workbench/dsh/macos.rs) · [Bot 运行](../../src/workbench/bots/runtime.rs) | TypeScript 插件对接原版 DSH 的会话标识、草稿与返回入口，Rust 按原 Spec 和轮次保留办理历史。旧宿主会话和 Bot 频道保留其来源和可见范围。 | 公开工作区接口支持复用空白会话，目标草稿的附件会保留。按 AC-03、06 给另一份 Spec 的原文和附件加不同标记，验证选入、移除和重开后的实际请求及附带日志。无法隔离时仅在本地保留草稿。[固定版本的 DSH 草稿语义](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/client/ui-workspace/README.md)不能原生续接的旧会话给出原入口；用另一 Bot 身份核实私聊记录不可见。见 AC-03、08、11。 |
| 逐轮授权、数据目录、写入和文件回执。[存储与锁](../../src/workbench/store.rs) · [作业记录](../../src/workbench/jobs.rs) | 复用 YSS 的单写入者及权限检查。识别宿主实际提供的写入途径并逐一验证。插件读取结果或发起已授权操作，文件差异与回执由共享业务层产生。 | AC-05 分别验证越界拒绝和连续编辑轮次。插件首轮授权 A、CLI 次轮仅授权 B 时，第二轮只能写 B。AC-14 核对断线后两个入口读到同一轮和回执。缺少约束写入的扩展点时，该版本仅提供能安全使用的查阅。 |
| 本机服务进程、锁、退出和作业队列。[旧桌面连接与进程管理](../../desktop/src/connection/service.rs) · [队列恢复](../../src/workbench/agent/queue.rs) | 旧桌面负责发现、连接或启动随包服务。插件需从窗口生命周期中解开服务连接，区分复用的进程与自身启动的组件。关闭插件面板、退出 DSH 和业务作业结束是不同事件。 | 分别演练关面板、退出 DSH、服务实际重启和旧入口并存。检查单一写入者、已有结果和暂停队列；核对未确认结果时不重复派发。见 AC-09、10、14。 |
| 知识库、Issue、PR/MR、工程关联及 Bot 业务。[知识库](../../src/workbench/wiki.rs) · [Issue](../../src/workbench/issues.rs) · [PR/MR](../../src/workbench/merge_requests.rs) · [Bot](../../src/workbench/bots/mod.rs) | 复用 YSS 已登记的来源、权限与业务记录。各模块的工作台页面按需接入插件；原生会话身份不能代替远端账号或 Bot 身份。 | 按 AC-11 分模块做已有用户的代表任务。标清未接入的模块、受影响人群及可达原入口，再判断该人群的桌面退役条件。 |
| 原桌面窗口、终端、托盘、通知、开机启动、工具发现和更新。[桌面功能与平台差异](../desktop-build.md) · [终端入口](../../desktop/src/terminal.rs) | 桌面窗口和正式桌面更新由 DSH 承接。其他动作逐项核对目标平台的公开扩展点。插件缺少入口时，检查可用的系统终端、独立 CLI 或过渡期旧桌面。 | 从通知回到正确作业，在正确检出打开终端，核实实际可见的工具。逐项记录宿主版本、受影响动作及实测可用的替代。对拟退役人群，在隔离设备卸载旧桌面并冷启动 DSH，核对实际服务来源、旧回执和新一轮的读写（AC-16）。仍依赖旧桌面的人群保留旧入口。 |
| 桌面打包与交付。[现有桌面构建](../desktop-build.md) | 试点交付适配原版 DSH 的插件和 YSS 配套组件。正式随版由 DSH 上游接纳并负责官方打包、签名和更新。 | AC-01 验证官方原版中安装插件，AC-13 核对官方签名和包内对应架构的成分，阻断运行组件下载后验证首次办理及官方升级读回。 |

## 谁能交付哪一种桌面体验

| 用户实际看到的结果 | 交付责任和依赖 |
|---|---|
| 在原版 DSH 安装 YSS 社区插件 | YSS 可以独立维护和分发，验证指定宿主版本。用户可从 npm 或 Git 安装，也可主动添加社区索引。稳定版没有预置外部索引。 |
| 干净安装官方 DSH 后，可在官方目录找到 YSS 并按需安装 | DSH 维护者须收录元数据并安排匹配的运行包。用户首次使用仍需下载安装。 |
| 干净安装官方 DSH 后，启用随包的 YSS 即可使用 | 上游须把所需内容纳入发布组合，由官方签名与更新渠道交付。还要实测未安装 Node.js、YSS CLI 或其他 YSS 运行组件的新设备能否直接办理。 |

DSH 在所查稳定版和 alpha 标签上均说明暂不接受外部 PR，公开参与渠道包括 Discussions 和插件分享。源码许可与官方商标、安装包签名、发布权限各有归属。尚未查到由外部独立维护的 YSS 类插件经公开承诺流程进入官方安装包的先例。[社区分发说明](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/docs/user/guide/plugin-market.md) · [官方 bundle 清单语义](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/util/official-bundles/README.md) · [上游贡献说明](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.3-alpha.3/CONTRIBUTING.zh.md) · [桌面发布流程](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/apps/desktop/publishing/ci/README.md)

## 老用户切换的真实成本

| 现有资产 | 迁移或退出旧桌面前，需要看到什么 |
|---|---|
| 默认或自选数据目录、Spec、答复和确认 | 打开原数据目录，按原身份找到已有记录。并行打开旧入口时只使用一个数据写入者，目录不可用时不冒充空白新用户。[数据目录与锁](../../src/workbench/store.rs) · [桌面位置设置](../../desktop/src/connection/config.rs) |
| 已保存历史、未发送草稿与待核对回执 | 工作台备份覆盖其标识的工作台文件。原生会话日志、工程源码、凭证需按实际来源核对。部分编辑器草稿和 Bot 状态属于旧客户端。要逐项恢复或提示从原入口取回。[备份范围](../../src/workbench/backup.rs) · [编辑器草稿](../../ui/src/services/desktop-storage.ts) · [Bot 本地状态](../../ui/src/views/Bots/hooks/useBots.ts) |
| 正在运行的作业和队列 | 附着现有服务时核对原作业。如果实际发生服务重启，区分已完成、中断、待核对和暂停队列。未知结果先查原回执，避免重复派发。[作业恢复](../../src/workbench/jobs.rs) · [队列恢复](../../src/workbench/agent/queue.rs) |
| 桌面专有能力与设备 | 盘点终端、通知跳转、托盘、开机启动、目录选择及受管 Git 工具。逐项确认 DSH、CLI 或其他可达入口。DSH 官方 macOS 当前面向 Apple 芯片，旧桌面的最低系统与宿主覆盖存在差异。[旧桌面功能与发布范围](../desktop-build.md) · [DSH 平台说明](https://www.deepseek.com/harness/) |

## 未来发展与复查触发点

- **先验证一个真实任务。** 从已登记的脱敏 Spec 进入 DSH，选对工程，检查待发送材料，完成一次授权编辑。写入后断开并重开 DSH，从插件和独立 CLI 核对原 Spec、同一轮回执及真实文件差异，确认未重复执行。再以同样材料跑只读、错误检出和结果未知三个反例。现场记录哪些操作仍要跨窗口。
- **再扩大业务覆盖。** 将试点中反复需要的 Home 多工程、问题答复、Issue、PR/MR、知识库与独立 Bot 逐项接回原业务语义。若两个入口维护同一份可编辑状态、升级后反复丢失会话绑定，或实际仍要旧桌面才能完成多数任务，优先修复这些缺口再扩大范围。[Home 规则](../spec/2026-12-03-workbench-home-scope/2026-12-03-workbench-home-scope-spec.md) · [Bot 规格](../spec/2026-12-02-workbench-bots/2026-12-02-workbench-bots-spec.md)
- **最后核验正式随版和退役。** 上游是否接纳、官方安装与更新的责任方、支持平台和版本变更如何处理，须取得合作方事实。即使进入目录，旧数据恢复、在途工作和迁移人群仍各自验收。试点入口、正式随版和退役条件见主规格。

本轮采用了公开文档、固定标签源码、社区作者报告、本机版本与 YSS 源码。外部报告的插件没有在本机复跑。YSS 原生插件、跨平台联调、迁移和联合发行仍待后续实证。
