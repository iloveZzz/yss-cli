# YSS Bot iOS 怎样连接主机与桌面端

**Paseo、T3 Code、Orca 对照调研与 YSS 隔离验证**　｜　2026-12-14　｜　供产品与研发决策

[连接拓扑](#topology) · [十组实验](#evidence) · [竞品对照](#competitors) · [建议方案](#solution) · [iOS 与隐私](#ios) · [实施与验证](#validation)

## 1. 结论与优先级

**让 iPhone 配对持有会话的工作台服务。** 桌面和手机都向这台主机读取同一轮任务、同一张待办卡和同一笔回执。桌面负责本机授权和需要图形环境的操作。桌面自己启动并持有服务时，彻底退出桌面会连带切断这条服务链路。中继解决两端如何相遇，不能让休眠的电脑继续执行任务。

建议保留现有 Vue 3、Capacitor、Electron、Node 工作台和双路端到端加密协议。**本轮优先做“扫到的码能用，离开 Wi‑Fi 后能恢复，点过的审批能查到结果”。** 暂缓建设官方账号云、公共多租户中继和手机远程桌面。这个取舍符合现有 [移动端规格 FR-01、FR-02](../spec/2026-12-12-yss-bot-mobile/2026-12-12-yss-bot-mobile-spec.md) 和 [iOS 协作规格 FR-09～12](../spec/2026-12-13-yss-bot-ios-collaboration/2026-12-13-yss-bot-ios-collaboration-spec.md)。以下设计为建议，未修改规格或产品代码。

| 使用情境 | 建议连接方式 | 关键前提 |
| --- | --- | --- |
| 离开工位，Mac 仍开着，还要看内置浏览器 | 主窗退托盘。近端走获准的私网直连，跨网走自托管 WSS 中继 | Mac 保持唤醒，桌面宿主和目标工作台仍在运行 |
| 下班合盖，任务还要跑 | 在常开主机先启动独立工作台服务，任务从该主机发起，手机直接配对它 | 代码、工具、权限、会话在目标机上。另一台电脑已有的任务不会自动迁过去 |
| 企业已有 VPN 或 Tailscale | 仅给移动桥分配稳定的私网入口，可禁用中继 | 手机已获网络访问权，私网路由、端口、证书可用 |
| 手机常走蜂窝，主机禁止公网入站 | 手机和主机分别向企业自管中继发起 WSS。可达时再择优使用私网直连 | 中继域名在两张网络上均可达，允许长连接和 WebSocket 升级 |
| 断外网、无推送的内网 | 私网直连，前台拉取原卡并核对回执 | 失去后台提醒能力时明确提示，仍可手动查看 |

**最值得借鉴的三件事**是 Orca 的“先验证路径、再换凭据”和切网迁移，T3 Code 的每台主机统一管理重连与回执，Paseo 的多路径质量判断和服务归属管理。YSS 应保留新设备默认关闭高权、逐主机授信、业务正文端到端加密及草稿人工确认。详见 [竞品对照](#competitors)。

**本次验证最能改变优先级的结果。** 全新工作台能生成手机拒绝的无地址邀请。默认直连在重启后可能换端口。人为让直连不应答、中继正常，一次配对和建连合计等待 14.061 秒。相反，两台同名主机共用本地 WSS 中继时逐台撤销正常。现有中继和设备隔离值得保留，首要工作是改善默认配置和恢复。

### 按现有实现，今天怎样试连

1. 先在持有目标会话的电脑进入「设置 → 移动设备」，核对主机名、公钥指纹和托管方式。仅关闭主窗口可退到托盘。需要内置浏览器时保持 Electron 运行。
2. 有企业中继时填写完整的 WSS 主机入口，保存并确认主机已注册。仅使用私网时，先确认已提供指向移动桥的稳定可达地址。最初开关默认只监听回环，单改公布地址不能打通网络。没有可用入口先完成部署，重新扫码不会解决可达性问题。
3. 生成 120 秒一次性码。iPhone 在「主机 → 配对主机」扫码或粘贴，核对桌面指纹。中继设置口令时需另行提供。完成后核对「直连 / 中继」、权限和同一张待办。切蜂窝前，确认邀请里包括手机可以访问的跨网路径。
4. 如果已登记但不可达，先在手机点「重新连接」，同时检查工作台是否退出、地址是否变化、中继是否重新注册。指纹变化时停止并回可信主机核对。当前手机页面没有通用的已配对路由编辑入口，地址变更优先恢复原入口。需要重配时先核对未决回执和草稿，解绑将清理该主机的手机资料。

以上是当前源码的操作路径，尚未在真实蜂窝网络验收。[桌面设置](../../ui/src/views/Settings/components/MobileDevicesSettingsPanel.vue#L281-L410) · [手机主机页](../../mobile-app/src/views/HostsSecurityView.vue#L100-L208)

### 证据与适用范围

- **YSS** 读取 `yss-cli` 主工作树，基准 `ba6a91bd2c8e32beb6034a271b631b117d620834`，包含本地未提交的 V1.2.1（13）移动端和主机改动。iOS 最低 18.0。[工程配置](../../mobile-app/ios/App/App.xcodeproj/project.pbxproj#L304-L335) · [移动端说明](../../mobile-app/README.md)
- **时间差**。[12 月 12 日调研](2026-12-12-yss-bot-mobile-remote-control-research.md) 以 `aac3e6b` 为基线。随后 `fe2866da` 等提交已加入主机配对、移动中继和管理入口。旧文中“无中继、无设备配对、关窗即停服”等描述不能用于判断当前版本。本报告保留旧文作为历史资料。
- **竞品** 按同一任务比较官方文档、公开源码快照和美区商店记录。“oraca”依据 [Orca IDE](https://github.com/stablyai/orca)、[Agent Dashboard](https://orca.dev/docs/model/agents-sessions#agent-dashboard) 和项目旧调研识别为 Stably AI 的 Orca。本机桌面安装版本分别为 Paseo 0.19.2、T3 Code Beta 0.1.15、Orca 1.4.304，仅查版本，未对竞品做真机跑测。商店、主干和本机版本分别取证。
- **验证分层**。下文“实测”限本次隔离的真实 Node 工作台、移动通信库及中继。没有连接个人 iPhone、生产工作台、企业网或第三方推送服务。旧记录中 [V1.2 真机通过 USB 配对和答复，V1.2.1 两台模拟器通过交互回归](../spec/2026-12-13-yss-bot-ios-collaboration/验收记录-V1.1-V1.2.md#L7-L29)。这些证据均不能证明真实 Wi‑Fi、蜂窝切换或 APNs 已通过。

<a id="topology"></a>

## 2. 谁持有任务，谁负责连接

下图为当前工程的逻辑关系。两条手机路径汇入同一个移动桥，推送单独发送。图中的直连需要额外配置可达入口。

```mermaid
flowchart LR
  I["iPhone · YSS Bot<br/>每台主机独立的密钥与状态"]
  R["自托管中继<br/>按主机和设备转发"]
  A["推送网关 → APNs"]
  subgraph H["会话所属主机"]
    E["Electron 桌面<br/>管理设备 / 桌面专属能力"]
    B["移动桥<br/>直连监听 / 出站中继连接"]
    N["workbench-node<br/>核心 API 仅监听回环"]
    S["工作台数据、Bot 轮次、事件与回执"]
    E <-->|"本机会话"| N
    B <-->|"本机 mobile 身份"| N
    N <--> S
  end
  I <-->|"路径一 · 私网加密直连"| B
  I -->|"路径二 · 出站 WSS"| R
  B -->|"出站 WSS · 双向传输"| R
  N -.->|"脱敏提醒和定位信息"| A
  A -.->|"点开后回主机核对"| I
```

**这里的主机是工作台实例的身份。** 主机密钥、`hostId` 和设备登记保存在工作台数据中。换 IP 不应换身份。换数据目录可能变成另一台逻辑主机。两台同名电脑不能按别名合并，克隆含密钥的数据目录也不能当作新增主机。手机以主机 ID 分组，重名时附短指纹。[主机初始化](../../workbench-node/src/kernel/mobile/mobile-control-service.ts#L105-L141) · [存储](../../workbench-node/src/kernel/storage/mobile-device-repository.ts#L24-L56) · [手机按主机聚合](../../mobile-app/src/stores/mobile-hub.ts#L317-L345)

### 2.1 桌面先开、服务先开，结果不同

| 实际启动顺序 | 关主窗 | 彻底退出 Electron | 手机该看到什么 |
| --- | --- | --- | --- |
| 桌面先开，找不到现有实例，派生 `serve --parent-stream` | 隐藏到托盘，主窗仍在 | 桌面结束其子进程的输入流，服务随之关闭 | “由桌面托管，退出后断开” |
| 同数据目录先启动独立 daemon，桌面后开 | 桌面附着既有会话 | 桌面没有该子进程的所有权，独立服务可继续 | “独立服务运行中”，按实际能力启用动作 |
| 桌面已在运行，再调用 Node 的 daemon 入口 | 沿用现有服务 | 本次调用没有接管旧进程 | 仍按实际桌面归属展示，不能宣告已转常驻 |
| 主机休眠、掉电或失联 | 两种模式都可能失去服务 | 中继无法代为运行工作台 | 显示最后同步时间，保留草稿和待核对回执 |

启动与退出依据见 [查找现有实例并启动服务](../../workbench-node/src/desktop.ts#L67-L110)、[窗口与退出提示](../../workbench-node/src/entrypoints/desktop/tray-keepalive.ts#L13-L55)、[桌面退出](../../workbench-node/src/desktop.ts#L765-L787)、[Node daemon 复用及父进程退出](../../workbench-node/src/cli.ts#L124-L194)。表中手机文案为建议。现有桌面附着证据限**本机同一数据目录**，没有据此认定另一台电脑的 Electron 已能附着远端主机。

**使用边界。** 本机 `yss 3.26.5` 的 `yss workbench --help` 未列 `daemon` 或 `mobile-*`。本次验证直接调用 [Node 入口](../../workbench-node/src/cli.ts#L10-L20)。独立启动、操作系统登录自启、崩溃拉起、退出后继续运行是四件事。当前不能把规格中的 `yss workbench daemon` 当作已交付给用户的一键常驻命令。即使后台服务在跑，内置浏览器、前台窗口操作和系统权限弹窗仍须单独核对桌面能力。

### 2.2 从扫描到能操作原卡

1. **本机授权**。只有本机 `owner` 管理面能配置路由、生成邀请、授予高权和吊销。主机生成默认 120 秒、单次使用的邀请，新码让旧未用码失效，每台主机最多五台有效设备。二维码带主机身份、公钥、指纹、期限、一次性码和可选地址。扫码与粘贴使用同一载荷，展示给用户核对的指纹应来自可信桌面。[管理路由](../../workbench-node/src/transport/http/routes/mobile.ts#L23-L75) · [签发和兑换](../../workbench-node/src/kernel/mobile/mobile-control-service.ts#L248-L387)
2. **登记设备**。手机核对二维码中的公钥与指纹，生成本次配对专属设备密钥，将一次性码和设备信息密封给主机。主机消费邀请、登记设备、默认关闭 L3，再将响应密封给设备。二维码内部自洽只能验证字段匹配，用户仍需核对目标电脑。iOS 通过原生插件将配对资料存入本机解锁后可读的 Keychain。[手机配对](../../mobile-e2ee/src/client.ts#L87-L232) · [确认界面](../../mobile-app/src/views/HostsSecurityView.vue#L177-L208) · [安全存储](../../mobile-app/ios/App/App/YssNativeSecurity.swift#L156-L201)
3. **建立业务连接**。配对连接会关闭。客户端重新选路，用长期和临时 X25519 密钥、随机数及握手记录派生方向密钥，双方通过 HMAC 核对持钥证明，业务帧使用 AES-256-GCM。直连和中继共用这套业务加密。主机桥将请求转给回环 API，并按 `mobile` 身份校验。手机不持有桌面管理员令牌。[密码实现](../../mobile-e2ee/src/crypto.ts#L354-L494) · [主机握手](../../workbench-node/src/transport/mobile/mobile-bridge.ts#L323-L418) · [回环转发](../../workbench-node/src/transport/mobile/mobile-bridge.ts#L509-L558)
4. **核对可操作状态**。手机收到连接就绪后读取 `/api/mobile/self/status`、收件箱等数据，订阅变化并恢复当前轮次。手机的“已配对”、隧道“在线”、工作台“可执行”、原卡“仍可批准”分别发生在不同阶段。推送、桌面截图和历史卡片均不能替代当前授权与原卡版本。[状态及能力](../../workbench-node/src/transport/http/routes/mobile.ts#L111-L147) · [连接回调](../../mobile-app/src/stores/mobile-hub.ts#L631-L672) · [刷新逻辑](../../mobile-app/src/stores/mobile-hub.ts#L775-L849)

<a id="evidence"></a>

## 3. 隔离实验发现了什么

**方法。** 将工作树中 `workbench-node`、`mobile-e2ee`、`mobile-relay` 的源码复制到临时目录，使用现有依赖和 TypeScript 编译，Node 24.22.2 运行。每组使用新数据目录、独立本地凭据，全部只监听回环。使用真实 `executeE2eePairing`、`MobileHostTunnelClient` 和主机自查接口。桌面模式模拟父进程的标准输入流，未点击 Electron 界面。WSS 组用临时 TLS 终止层和仅实验进程信任的证书，不修改系统信任。未启动真实模型任务。

| 编号 | 操作与观测 | 对实际使用的意义 |
| --- | --- | --- |
| E1 | 空配置、无中继环境变量。主机生成配对链接成功，移动库拒绝，提示“配对载荷未包含可用的中继或直连地址。” | 扫码前就应拦下无地址邀请，提示先选连接方式 |
| E2 | 仅启用直连，公布 `ws://127.0.0.1:55935/direct`。同机实验客户端读状态 200，普通设备无高权，同一码再次兑换被拒 | 同机可用。真机上的回环指向手机自己，不能证明局域网可达 |
| E3 | 桌面模式运行时再请求 daemon，返回 `alreadyRunning=true`，实际管理状态仍为 `desktop`。父输入流结束，子进程退出码 0 | 后发的启动命令没有把桌面服务转换为独立服务 |
| E4 | 同目录重启成 daemon，主机 ID 未变，直连端口由 55935 变 55966。旧资料重连落入 `host_offline`。对照组设定固定端口，重启后原配对读状态 200 | 端口变化足以让已配对主机失联，重扫并非首选修复 |
| E5 | 按设置页回填逻辑，把已解析的监听 URL 连同别名写回。实际端口从 56690 变 56695，下一枚二维码仍写 56690 | 管理面混用了“配置值”和“运行时值”。此组经配置接口重现，未操作图形界面 |
| E6 | 保持直连在线，仅修改别名。2 秒后保存仍未结束，主动断开客户端后在约 2.01 秒时返回，监听端口已变 | 配置更新可能等待旧连接关闭。别名和通知设置不应重启网络监听 |
| E7 | 双路都通时选直连。旧直连端口已关闭时，带口令的自托管中继完成配对和建连，自查 200 | 直连快速失败时回退有效 |
| E8 | 直连测试端只接受 TCP，不完成 WebSocket 握手。中继正常。配对耗时 8,037 ms，正式连接又耗时 6,024 ms，合计 **14,061 ms** 后在线，自查 200 | 两阶段各自从直连重试。只要记录配对成功路径，第二段重复等待就有机会消除 |
| E9 | 中继保持启动，关闭主机。客户端进入 `host_offline`。主机重启重新注册后观察 4.7 秒仍离线，显式连接后通过中继读状态 200 | 主机回来时，手机可能没有任何网络变化事件。需专门的恢复触发 |
| E10 | 两个同名 daemon、同一自托管中继、仅 WSS。主机 ID 和手机侧两组公钥均不同，两路均 200。撤销 A 后 A 进入 `host_revoked`，B 继续 200。在 B 注入手机断网再恢复信号，自动回到在线，读取 200 | 撤销隔离和手机网络状态变化路径有效。未实测 iOS 系统切网、钥匙串清理或在途任务急停 |

**如何复核。** 使用隔离目录下的 [Node 管理入口](../../workbench-node/src/cli.ts#L441-L495)，按空配置生成邀请、启用移动桥、从状态读取真实监听、用移动库解析和兑换、建连后查询自身状态的顺序执行。对照主机 ID、路由和端口。重启组保留同一数据目录与原配对资料。超时组分别计时 `executeE2eePairing` 和 `connect()`，不要把用户扫码时间计入。多主机组使用不同数据目录，两端指向同一个中继的 `/relay/host` 与 `/relay/mobile`。仅记录状态与时间，禁止记录完整邀请和口令。

<details>
<summary>本次编译使用的源码快照摘要</summary>

以下只覆盖本次隔离编译的三个包，用于识别未提交工作树。按仓库相对路径排序，对每个源码文件拼接“路径、NUL、文件 SHA-256 小写十六进制、LF”，再整体取 SHA-256。未将测试数据、密钥或临时脚本写入仓库。

| 目录 | 文件数 | SHA-256 |
| --- | ---: | --- |
| <code>workbench-node/src</code> | 430 | <code>40386f282a566de173d4b94c9f68a4bea3f82430acd820bc1430ca3ab9f855f4</code> |
| <code>mobile-e2ee/src</code> | 4 | <code>1869afb995883208c90f1a6c79f002e57a67f3bf8baa5a3c6815dfe62c3f8ee6</code> |
| <code>mobile-relay/src</code> | 2 | <code>72c2cff090a2f2135a95ff65d7f0d96059f240875b800620b96f73b1820e0ab0</code> |

</details>

这些是**定向功能实验和单次计时**。E8 特意制造无响应，不能当成用户平均等待时间。E9 的 4.7 秒是观察窗口，不能据此声称永远不恢复。E6 另有一次同步实验驱动超时，表中采用独立异步调用并主动断开后的观测，未把驱动超时计作产品耗时。

### 3.1 为什么扫出了码，却连不上

| 层次 | 当前事实 | 应区分的诊断 |
| --- | --- | --- |
| 核心 API | [工作台服务](../../workbench-node/src/entrypoints/server.ts#L326-L354) 始终绑定 `127.0.0.1` | 保持现状。不要把工作台网页地址作为手机地址 |
| 移动桥监听 | [默认配置](../../workbench-node/src/kernel/mobile/mobile-control-service.ts#L113-L132) 为直连关闭、回环、端口 0；[监听实现](../../workbench-node/src/transport/mobile/mobile-bridge.ts#L217-L268) 使用独立 WS 服务 | “监听在何处”与“手机拨哪里”必须分别显示。端口 0 只表示由系统动态分配 |
| 对外公布 | [管理状态](../../workbench-node/src/kernel/mobile/mobile-control-service.ts#L201-L218) 优先返回设置地址，否则返回监听地址；[桌面](../../ui/src/views/Settings/components/MobileDevicesSettingsPanel.vue#L78-L87) 把它填进输入框再[保存](../../ui/src/views/Settings/components/MobileDevicesSettingsPanel.vue#L130-L155) | 只填一个 LAN 或 Tailscale IP 不会改变实际监听。现有桌面表单没有直接配置绑定网卡和端口。反向代理场景允许监听和公布不同 |
| 出码 | [生成按钮](../../ui/src/views/Settings/components/MobileDevicesSettingsPanel.vue#L394-L409) 仅按数量和加载状态禁用；[手机解析](../../mobile-e2ee/src/protocol.ts#L259-L291) 要求至少一条路由 | 服务端与 UI 都要检查候选地址。主机自检后仍须手机实测到达、验明身份 |
| 改配置 | [保存触发钩子](../../workbench-node/src/kernel/mobile/mobile-control-service.ts#L159-L173) → [重建两条连接](../../workbench-node/src/transport/mobile/mobile-bridge.ts#L127-L141) → [等待旧监听关闭](../../workbench-node/src/transport/mobile/mobile-bridge.ts#L261-L268) | 非网络字段热更新。网络变更校验新端点、迁移并限时排空旧连接，失败保留可用配置 |

**中继部署也有两个地址。** 本次验证用 `wss://relay.example.org/relay/host` 这一形式，示例域名需换成企业实际入口。主机出站注册，二维码将结尾改为 `/relay/mobile`，手机出站绑定。[主机规范化逻辑](../../workbench-node/src/transport/mobile/mobile-bridge.ts#L159-L189) 与 [二维码转换逻辑](../../workbench-node/src/kernel/mobile/mobile-control-service.ts#L275-L294) 各自处理 URL。仅填裸域名时主机可能补路径，手机仍得到原地址。建议统一解析、校验并分别展示两个最终地址。中继进程本身默认在 `127.0.0.1:8787` 提供 HTTP/WS，生产 WSS 还需可信 TLS 入口。`/healthz` 正常仅说明中继服务可响应。[中继监听与路由](../../mobile-relay/src/relay-server.ts#L70-L99) · [升级处理](../../mobile-relay/src/relay-server.ts#L300-L331)

### 3.2 为什么有中继，切网时仍会卡住

- [配对](../../mobile-e2ee/src/client.ts#L116-L159) 依次尝试直连、中继，每条默认 8 秒；[正式建连](../../mobile-e2ee/src/client.ts#L287-L330) 默认又从直连开始，每条 [6 秒](../../mobile-e2ee/src/client.ts#L452-L475)。配对结果未返回获胜路径给 [App 的初次连接](../../mobile-app/src/stores/mobile-hub.ts#L947-L965)。E8 的两个等待窗口吻合这条调用链。
- 已经建立的 WebSocket 意外关闭会在 1.5 秒后尝试重连。但 [中继明确报告主机离线](../../mobile-e2ee/src/client.ts#L490-L545) 会先销毁 socket，进入 `host_offline`。此时手机也失去了接收中继后续上线通知的连接。[手机网络恢复](../../mobile-e2ee/src/client.ts#L278-L285) 只主动恢复 `client_offline`。两种离线不能共用一个“等网络恢复”策略。
- [中继每 25 秒发 ping](../../mobile-relay/src/relay-server.ts#L326-L331)，状态依据注册表和 socket 关闭更新。该循环未按连续漏答清退。[手机最后在线时间](../../mobile-app/src/stores/mobile-hub.ts#L644-L655) 在进入在线时和[自查成功时](../../mobile-app/src/stores/mobile-hub.ts#L852-L870)更新。注册、业务心跳、最后同步是三种不同证据，不能把注册成功当作任务可操作。
- 现有 [游标与重订阅](../../mobile-e2ee/src/client.ts#L597-L659) 支持单进程内恢复；[主机流](../../workbench-node/src/transport/mobile/mobile-bridge.ts#L572-L628) 只下发部分事件，事件 ID 跳号不必然表示丢失。客户端游标放在内存，主动退订还会删除。进程被系统清理后，应重新取权威快照，不能据此承诺跨冷启动无损续传。

<a id="competitors"></a>

## 4. 三款产品怎样完成同一件事

假设用户在电脑开始一轮工作，拿手机离开办公室，途中处理一张待答卡，再回到电脑。矩阵中的“直连”指应用直接连接主机地址，底层 VPN 是否转发流量是另一层问题。每列的证据在下方对应小节。

| 环节 | Paseo | T3 Code | Orca |
| --- | --- | --- | --- |
| 工作归属 | daemon 运行 Agent，桌面和手机都是客户端 | 每台环境服务持有状态，多端共用客户端运行时 | 可选桌面运行时或 Remote Orca Server，手机配对目标运行时 |
| 首次连接 | 显式启用 Relay 后扫码，也可手工添加 Tailscale | 直连一次性码，或两端登录 Connect 选择环境 | 桌面选目标主机，选择仅本地或 Relay，可同时带近端路径 |
| 跨网数据经过谁 | 双端经中继转发应用密文 | 通常经托管隧道域名，可信引导服务不在常规业务数据路径上 | 双端出站到区域转发节点，应用层加密 |
| 身份和授权 | 主机公钥，普通准入可使用共享口令 | 设备持钥证明、作用域和会话，云路径可要求设备批准 | 主机公钥、授权票据、设备凭据，按版本协商签名能力 |
| 从蜂窝回 Wi‑Fi | 比较延迟，多次显著改善才迁移 | 按环境管理多条路径，恢复时同时检验旧连接与替代连接 | 可用直连和 Relay 竞争，先认证新连接再移交订阅 |
| 丢失手机 | 核验版本未见与 YSS 等价的逐机吊销模型 | 可撤销设备密钥关联授权 | 主机逐设备撤销，跨离线主机清理另行同步 |
| 锁屏提醒 | Expo 推送可含工作摘要 | 需 Connect 活动发布与通知授权 | 独立推送网关，可按主机关闭 |
| 最适合 YSS 借鉴 | 连接质量和宿主归属 | 环境身份、连接恢复、状态与游标一致 | 一次配对体验、路径迁移和故障解释 |

### 4.1 Paseo 让一个 daemon 拥有多条可选路径

**证据基线。** [GitHub v0.21.3](https://github.com/getpaseo/paseo/releases/tag/v0.21.3) 对应 `78ce8ef3`，检索时[美区 iOS 商店](https://apps.apple.com/us/app/paseo-remote-coding-agents/id6758887924)显示 0.21.2。以下是所引源码和文档中的行为。

- **如何连上。** 新装默认关闭 Relay。启用后，手机扫码或粘贴的 v2 邀请包含 `serverId`、daemon 公钥、Relay 地址和可选保护要求。该结构未见每台手机独立的一次性码和过期时间。Tailscale 直连可以另加到同一主机。官方将 SSH 接入列为桌面和 CLI 的能力。[连接说明](https://paseo.sh/docs/connectivity.md) · [生成邀请](https://github.com/getpaseo/paseo/blob/78ce8ef31e010c3aaa8045b946b644d2a57e6db1/packages/server/src/server/connection-offer.ts#L30-L52) · [新主机和变更确认](https://github.com/getpaseo/paseo/blob/78ce8ef31e010c3aaa8045b946b644d2a57e6db1/packages/app/src/runtime/host-runtime.ts#L2486-L2589)
- **谁能读数据。** daemon 建立出站控制连接，来连接时另开数据通道。受保护中继默认使用 Noise NK，手机用二维码中的长期公钥认证主机，握手含临时密钥。旧 NaCl 兼容受配置限制。直连采用 WS 或 WSS，不能把中继的加密属性套到普通直连。[官方安全模型](https://paseo.sh/docs/security.md) · [中继传输](https://github.com/getpaseo/paseo/blob/78ce8ef31e010c3aaa8045b946b644d2a57e6db1/packages/server/src/server/relay-transport.ts#L306-L355) · [直连配置](https://github.com/getpaseo/paseo/blob/78ce8ef31e010c3aaa8045b946b644d2a57e6db1/packages/app/src/runtime/host-runtime.ts#L700-L724)
- **谁有操作权。** 该版普通连接在无口令或通过共享口令校验时以 `owner` 准入。移除本机保存的主机条目、切换共享密码和单独撤销遗失手机的权限是三种操作。前两者有实现，未将其推断为第三种。[会话准入](https://github.com/getpaseo/paseo/blob/78ce8ef31e010c3aaa8045b946b644d2a57e6db1/packages/server/src/server/session-admission-auth.ts#L11-L74) · [移除主机](https://github.com/getpaseo/paseo/blob/78ce8ef31e010c3aaa8045b946b644d2a57e6db1/packages/app/src/runtime/host-runtime.ts#L2730-L2737) · [更改口令](https://github.com/getpaseo/paseo/blob/78ce8ef31e010c3aaa8045b946b644d2a57e6db1/packages/server/src/server/websocket-server.ts#L2860-L2889)
- **怎样保持稳定。** 初次并行探测，先用可用路径。活动路径失效时另选，健康时用新样本比较，连续三次改善至少 `max(40 ms, 当前 RTT × 35%)` 才切换。回前台主动验活。服务端对普通连接保留逻辑会话宽限期，客户端重建订阅，Agent 寿命与 socket 分离。[路由算法](https://github.com/getpaseo/paseo/blob/78ce8ef31e010c3aaa8045b946b644d2a57e6db1/packages/app/src/runtime/host-runtime.ts#L1192-L1376) · [回到前台](https://github.com/getpaseo/paseo/blob/78ce8ef31e010c3aaa8045b946b644d2a57e6db1/packages/app/src/runtime/host-runtime.ts#L3188-L3197) · [会话恢复](https://github.com/getpaseo/paseo/blob/78ce8ef31e010c3aaa8045b946b644d2a57e6db1/packages/server/src/server/websocket-server.ts#L2290-L2305)
- **何时会离线。** 桌面退出时默认不保留自己启动的 daemon，可选退出后继续运行；独立启动的服务有不同归属。后台通知经 Expo，可带权限摘要或回复预览。[默认配置](https://github.com/getpaseo/paseo/blob/78ce8ef31e010c3aaa8045b946b644d2a57e6db1/packages/desktop/src/settings/desktop-settings.ts#L44-L50) · [退出归属](https://github.com/getpaseo/paseo/blob/78ce8ef31e010c3aaa8045b946b644d2a57e6db1/packages/desktop/src/daemon/daemon-manager.ts#L336-L387) · [通知内容](https://github.com/getpaseo/paseo/blob/78ce8ef31e010c3aaa8045b946b644d2a57e6db1/packages/protocol/src/agent-attention-notification.ts#L187-L221) · [发送路径](https://github.com/getpaseo/paseo/blob/78ce8ef31e010c3aaa8045b946b644d2a57e6db1/packages/server/src/server/push/push-service.ts#L47-L82)

**对 YSS 的取舍。** 保留同一主机下的多条路径和持续改善才切换的做法。沿用 YSS 的逐设备授权与双路径业务加密。Paseo 的阈值可作实验对照，手机功耗、企业 VPN 和地理延迟不同，不能直接定成验收值。

### 4.2 T3 Code 把账号发现、凭据签发和数据传输拆开

**证据基线。** [美区 iOS 2.5.0](https://apps.apple.com/us/app/t3-code-remote-claude-more/id6787819824) 对照[生产构建源码](https://github.com/pingdotgg/t3code/commit/276d1ee5fa90b8f0d46ef42049aca2ce6325aa91)，主机对照 [v0.1.16](https://github.com/pingdotgg/t3code/releases/tag/v0.1.16) 的 `64fe9a63`。手机已有 [React Native / Expo 客户端](https://github.com/pingdotgg/t3code/blob/276d1ee5fa90b8f0d46ef42049aca2ce6325aa91/apps/mobile/package.json#L86-L128)。另一个 [Nitro 工程](https://github.com/pingdotgg/t3code/blob/64fe9a63cd58b36bf61ef950796c1a2f7fcfcbff/apps/mobile-nitro/README.md#L1-L6) 属于试验实现。商店实际 OTA 内容未验证。

**路径 A，LAN / 私网。** 主机默认回环，显式开启网络访问。手机扫码填入地址和码，再由用户提交。客户端先读取环境描述，已知预期环境 ID 时在消费票据前核对。主机普通配对码默认 5 分钟，数据库条件更新只允许兑换一次。支持时用 DPoP 把令牌绑定到设备持有的密钥，旧端兼容路径另计。普通 DPoP 访问令牌约 1 小时，配对可滚动续期，30 天不活跃需重配。标准权限很宽，涵盖主机文件及命令执行。[主机开关](https://t3.codes/docs/background-service) · [扫码](https://github.com/pingdotgg/t3code/blob/276d1ee5fa90b8f0d46ef42049aca2ce6325aa91/apps/mobile/src/features/connection/ConnectionsNewRouteScreen.tsx#L155-L190) · [身份预检](https://github.com/pingdotgg/t3code/blob/276d1ee5fa90b8f0d46ef42049aca2ce6325aa91/packages/client-runtime/src/connection/onboarding.ts#L123-L208) · [配对码](https://github.com/pingdotgg/t3code/blob/64fe9a63cd58b36bf61ef950796c1a2f7fcfcbff/apps/server/src/cli/pair.ts#L481-L510) · [单次消费](https://github.com/pingdotgg/t3code/blob/64fe9a63cd58b36bf61ef950796c1a2f7fcfcbff/apps/server/src/persistence/AuthPairingLinks.ts#L240-L272) · [会话](https://github.com/pingdotgg/t3code/blob/64fe9a63cd58b36bf61ef950796c1a2f7fcfcbff/apps/server/src/auth/EnvironmentAuth.ts#L1195-L1222) · [权限边界](https://github.com/pingdotgg/t3code/blob/64fe9a63cd58b36bf61ef950796c1a2f7fcfcbff/SECURITY.md#L29-L37)

**路径 B，T3 Connect。** 用户用 Clerk 登录，可信引导服务维护环境关系并分配隧道。主机签发绑定手机公钥的短期引导凭据，手机向目标环境换取会话，再用短票建立 WebSocket。常规 HTTP/WS 经 Cloudflare Tunnel 对应域名，不经引导 Worker；自动化 webhook 是例外。这里依赖逐跳 TLS，持钥证明限制令牌使用者，不能提供业务正文端到端加密。Connect 会话到期后须再经引导服务。默认同账号即可连接，主机可选择要求新设备审批，审批码有效 10 分钟，可按设备公钥撤销。[官方信任模型](https://github.com/pingdotgg/t3code/blob/64fe9a63cd58b36bf61ef950796c1a2f7fcfcbff/docs/internals/06_t3-connect.md#L3-L53) · [会话换取](https://github.com/pingdotgg/t3code/blob/276d1ee5fa90b8f0d46ef42049aca2ce6325aa91/packages/client-runtime/src/authorization/service.ts#L371-L457) · [WS 建连](https://github.com/pingdotgg/t3code/blob/276d1ee5fa90b8f0d46ef42049aca2ce6325aa91/packages/client-runtime/src/authorization/remote.ts#L329-L374) · [授权与撤销](https://github.com/pingdotgg/t3code/blob/64fe9a63cd58b36bf61ef950796c1a2f7fcfcbff/apps/server/src/auth/EnvironmentAuth.ts#L1343-L1409) · [DPoP 定义](https://www.rfc-editor.org/rfc/rfc9449.html)

**容易误判的地方。** 用 Connect 添加主机后，自动发现的 LAN 路径仍可能依赖云端鉴权。当前文档提供 `Pair directly`，支持的版本可另做私网配对；[iOS 2.5.0 基础源码](https://github.com/pingdotgg/t3code/blob/276d1ee5fa90b8f0d46ef42049aca2ce6325aa91/apps/mobile/src/connection/onboarding.ts#L1-L55) 与[后续版本](https://github.com/pingdotgg/t3code/blob/64fe9a63cd58b36bf61ef950796c1a2f7fcfcbff/apps/mobile/src/connection/onboarding.ts#L52-L63) 有差异。不能仅凭界面显示“LAN”就承诺断云可用。[官方多路由说明](https://github.com/pingdotgg/t3code/blob/64fe9a63cd58b36bf61ef950796c1a2f7fcfcbff/docs/user/remote-access.md#L37-L48)

**恢复机制最值得借鉴。** 每个环境有一个负责连接的组件，页面只订阅状态。移动端回前台先探测老连接，约 150 ms 未应答就并行准备替代连接，任何一方先验证成功即可用。离线保留数据，订阅和缓存分别管理，状态与回放游标在应用更新后一起提交。通用连接层不重发业务写入。后台推送要求两端登录 Connect、主机发布活动和手机授权，可能涉及项目和线程标题。[手机恢复参数](https://github.com/pingdotgg/t3code/blob/276d1ee5fa90b8f0d46ef42049aca2ce6325aa91/packages/client-runtime/src/connection/supervisor.ts#L65-L80) · [连接运行时](https://github.com/pingdotgg/t3code/blob/64fe9a63cd58b36bf61ef950796c1a2f7fcfcbff/docs/internals/09_connection-runtime.md#L3-L79) · [推送条件](https://t3.codes/docs/mobile-notifications) · [隐私说明](https://t3.codes/privacy-policy)

**对 YSS 的取舍。** 可以独立采用身份预检、短票、统一重连和状态对账。保留内网断云后可独立配对与恢复的能力，不把第三方账号可用性变成私网工作的前置条件。

### 4.3 Orca 将配对目标、访问路径和订阅迁移分别管理

**证据基线。** [美区 Orca IDE](https://apps.apple.com/us/app/orca-ide/id6766130217) 静态简介仍侧重同一局域网，0.0.77 的更新、[移动端文档](https://orca.dev/docs/mobile) 与[公开代码快照](https://github.com/stablyai/orca/commit/275d5ad757abdd28969aa29db4e22a3a63ad3b77) 可见跨网中继。以下以具体功能文档和固定源码说明实现，不推定全部版本支持同一组合。

- **先选谁执行。** 可在桌面选择本机或已管理的远端 Server，再为目标生成手机邀请。即使二维码显示在笔记本上，手机也能直接配对远端 Server。桌面本身充当主机时退出就断连，重开可恢复。长期运行可选 `orca serve`。[连接故障说明](https://orca.dev/docs/mobile#common-issues) · [无头服务](https://orca.dev/docs/remote-servers#mobile-from-a-headless-server)
- **再选怎么到达。** 仅本地模式用 LAN 或 Tailscale，默认监听端口 6768。中继要求目标主机登录，双方经出站 TCP 443 连接，调度服务分配区域转发节点，节点按连接转发。可保留局域网快路。同一主机换地址无需新建身份。[网络要求](https://orca.dev/docs/mobile#firewalls-and-orca-relay) · [区域分配和转发](https://github.com/stablyai/orca/blob/275d5ad757abdd28969aa29db4e22a3a63ad3b77/cloud/README.md#L1-L7) · [邀请字段](https://github.com/stablyai/orca/blob/275d5ad757abdd28969aa29db4e22a3a63ad3b77/src/main/runtime/rpc/server/pairing/mobile-pairing-offer-mint.ts#L247-L262)
- **确认设备。** 桌面 UI 的手机邀请期限为 10 分钟，已配对授权持续至撤销。支持票据交换时将扫码票换成手机生成的令牌，恢复日志帮助处理中断。旧版本和无头邀请规则可能不同。按能力另注册 Ed25519 设备密钥，iOS 使用仅限本设备的 Keychain。V2 应用层加密基于握手摘要、双方随机数和 HKDF 派生方向密钥。主机撤销立即影响本机授权，跨离线主机清理有同步时差。[配对与撤销](https://orca.dev/docs/mobile#access-and-trust) · [交换票据](https://github.com/stablyai/orca/blob/275d5ad757abdd28969aa29db4e22a3a63ad3b77/mobile/src/pairing/pairing-ticket-exchange.ts#L28-L70) · [设备注册](https://github.com/stablyai/orca/blob/275d5ad757abdd28969aa29db4e22a3a63ad3b77/mobile/src/pairing/mobile-device-key-registration.ts#L51-L82) · [Keychain](https://github.com/stablyai/orca/blob/275d5ad757abdd28969aa29db4e22a3a63ad3b77/mobile/src/host-credentials/pairing-keychain.ts#L1-L8) · [密钥派生](https://github.com/stablyai/orca/blob/275d5ad757abdd28969aa29db4e22a3a63ad3b77/src/shared/remote-runtime/e2ee/paired-e2ee-v2-key-schedule.ts#L9-L28)
- **切路不断业务。** 初配候选并发请求主机状态，近乎同时成功时直连优先。中继可用时，通常要直连连续三次更快且跨至少 10 秒才回切，新 Wi‑Fi 可缩至两次、至少 3 秒。先认证新连接，再迁移订阅，用连接代次挡住旧回调，最后释放旧连接。后台暂停直连重试，前台立即重拨。[竞速](https://github.com/stablyai/orca/blob/275d5ad757abdd28969aa29db4e22a3a63ad3b77/mobile/src/pairing/pairing-candidate-race.ts#L42-L79) · [回切条件](https://github.com/stablyai/orca/blob/275d5ad757abdd28969aa29db4e22a3a63ad3b77/mobile/src/transport/connection/mobile-endpoint-hysteresis.ts#L1-L17) · [订阅迁移](https://github.com/stablyai/orca/blob/275d5ad757abdd28969aa29db4e22a3a63ad3b77/mobile/src/transport/connection/stable-logical-rpc-client.ts#L233-L276) · [退避](https://github.com/stablyai/orca/blob/275d5ad757abdd28969aa29db4e22a3a63ad3b77/mobile/src/transport/rpc/rpc-client-reconnect-schedule.ts#L61-L96)
- **断线后知道消息去哪了。** 结构化聊天可用会话 ID 和客户端消息 ID 查询主机是否已记录。聊天队列恢复不等于可以自动重放终端输入或高权审批。推送另经网关和 APNs/FCM，可按主机关闭，通知内容需单独评估。[发送记录核对](https://github.com/stablyai/orca/blob/275d5ad757abdd28969aa29db4e22a3a63ad3b77/mobile/src/session/native-chat/composer/delivery/mobile-structured-send-recorded-read.ts#L11-L32) · [推送架构](https://github.com/stablyai/orca/blob/275d5ad757abdd28969aa29db4e22a3a63ad3b77/cloud/README.md#L35-L48) · [通知设置](https://orca.dev/docs/notifications#disable-mobile-push-from-a-host)

**对 YSS 的取舍。** 优先学习“在电脑选目标、在手机验主机、切换地址不丢授权”。如果未来支持从桌面管理另一台常开机，二维码必须由目标机授权签发并标明目标，桌面仅展示获准的邀请。按现有规则先保持目标主机本机授权，不开放跨主机代签。

<a id="solution"></a>

## 5. YSS 建议方案

### 5.1 先把首次连接做成一个能完成的任务

**桌面设置页先选使用场景，再生成邀请。** 默认保留核心服务回环监听。管理员预配了企业中继时，优先展示已就绪的跨网方案；只有私网时，展示可用的私网方案。未配置任何方案时展示两个入口，不生成空码。不自动开启对外监听，不自动注册第三方云账号。

| 用户选择 | 桌面检查并展示 | iPhone 验证 |
| --- | --- | --- |
| 仅在公司网络或 VPN 使用 | 选择明确网卡和稳定端口，或从回环移动桥通过已批准的私网 TLS 入口转发。显示监听地址、手机访问地址、访问范围 | 核对指纹、实际到达对应主机、读取自查状态。离开私网后提示需要 VPN |
| 离开公司网络也要用 | 校验中继证书、主机注册和移动路径，标出需独立提供的中继准入信息 | 在蜂窝网络完成一次真实端到端自查，成功后显示“已验证跨网连接” |
| 两种都用 | 两个候选归同一主机，列出各自最后成功时间和失败原因 | 扫一次，选择通过身份验证的可用路径，后续切路沿用同一设备授权 |

对直连设置，分别展示**用户配置**与**实际监听结果**，只持久化用户配置。“自动公布”保持为空值或明确的自动标记，禁止将动态探测结果回写成手工配置。`127.0.0.1`、`localhost`、`0.0.0.0`、未指定的 IPv6 地址不能作为正常真机邀请的目标。允许显式代理映射，不能仅凭两个端口不同就拒绝；应检查映射关系，并让手机最终验证。私网可评估 [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve) 或现有企业网关，仅代理移动桥。需实测 WebSocket 升级、证书与访问策略。

**手机页面分三步反馈。** “已识别主机”时展示主机名和指纹；“正在验证”时分别说明私网与中继进度；“已连接”以加密自查成功为准。若主机已登记、但正式握手或本机保存未完成，明确提示“设备已登记，连接待恢复”，提供恢复或在主机清理该登记的入口。不要诱导用户连续重扫，耗尽五台名额。

### 5.2 先探路，只兑换一次

短期可先让配对结果带回本次成功路由，首次 `connect(preferredRoute)` 沿用它。现有 [建连方法](../../mobile-e2ee/src/client.ts#L287-L310) 已接受优先路由。这样能避开 E8 中重复尝试同一坏地址的机会，但首次配对仍可能等待。下一步再加入无副作用的并发探测。

```mermaid
sequenceDiagram
    participant U as 用户
    participant D as 目标主机管理面
    participant M as iPhone
    participant R as 自托管中继
    participant H as 主机移动桥
    D->>H: 检查路由并签发限时邀请
    D-->>U: 展示目标名称、指纹和二维码
    U->>M: 扫码并核对目标
    M->>M: 保存待完成的配对记录及设备密钥
    par 直连候选
        M->>H: 无副作用探测，验证目标持钥
    and 中继候选
        M->>R: 打开受限路由
        R->>H: 转发同类探测
    end
    M->>M: 选一个已验证候选，其他路径不发起兑换
    M->>H: 仅经获胜路径兑换一次性码
    H-->>M: 返回设备登记回执
    M->>H: 沿获胜路径完成正式双向握手
    M->>H: 取自身权限、能力、收件箱及未决回执
    M-->>U: 显示已连接及可执行范围
```

图中探测之后的箭头表示逻辑端到端消息，走中继时仍通过中继转发。**不能并行调用两次现有 `executeE2eePairing`。** 现有主机在应答前消费一次性码。两条路径同时兑换或登记成功后应答丢失，都可能造成手机只收到“旧码失效”。

建议让一次配对尝试拥有稳定的操作 ID 和设备公钥。主机把兑换结果与二者绑定，手机以同一设备的持钥证明查询原结果。换设备、换主机或换请求内容必须重新授权。仅在凭据安全写入和自查完成后结束恢复记录。新旧主机通过能力协商过渡；旧主机无查询能力时只引导检查设备列表，不自动二次兑换。

### 5.3 每台主机一个连接管理器，页面只订阅

保留 [现有按主机持有客户端的结构](../../mobile-app/src/stores/mobile-hub.ts#L604-L655)。把重试时钟、候选探测、连接切换、订阅恢复放在通信层统一维护，避免前台事件、网络插件、用户点击重试各自启动新连接。

| 触发 | 建议行为 | 不允许发生 |
| --- | --- | --- |
| 前台首次进入 | 最近成功路径先试，私网优先策略下给直连短暂先机，必要时并发启动中继。只在策略允许的路径间选择 | 无论网络环境如何都等待两个完整直连超时 |
| Wi‑Fi 切蜂窝，网络始终是“已连接” | 记住网络类型变化，主动探测已有加密连接。慢响应时并行建立备选，完成认证和自查再移交 | 单靠 `online/offline` 布尔值判断旧连接仍然可用 |
| 从蜂窝回公司 | 活动路径健康时要求多次新鲜样本证明直连更好，加入冷却和失败退避；活动路径失效时立即切可用线路 | 一次低延迟就断掉当前连接，造成来回切换 |
| 主机离线后恢复 | 前台以带抖动的有上限退避重试，或保留低成本主机状态订阅。主动重试、重新入前台和网络变化均可唤醒 | 仅等待手机自己断一次网。其他健康主机也不应被拖住 |
| 主机连接通但服务停滞 | 只保留主机明确允许的读取和应急动作，标注最后成功同步时间 | 将旧快照当作当前状态，显示“空闲”或继续审批 |
| 主机公钥不符、已确认吊销 | 停止普通重试。公钥变化需可信桌面重新核验，吊销仅清理目标主机 | 失败后自动换信任根，或把身份失败伪装为网络超时 |

**切换顺序建议。** 新连接先验证同一 `hostId`、主机公钥、设备授权和能力。按最后已应用的游标续订。切换一个连接代次号，让旧响应不能再修改页面。写操作始终只走一个活动连接。关闭旧连接并清理旧订阅。对主机端，按设备与会话及时回收断开的中继会话，设握手超时、连续漏答失效和连接上限。中继在线只表示路由可用。

**恢复顺序建议。** 先验主机和设备，再读取当前卡片、任务与能力，随后按原请求 ID 核对未决操作，最后启用写操作。流式正文合并与游标提交保持一致。遇到版本变化、游标过期或内容缺口，回到权威快照。多主机首页先显示已就绪主机，异常主机单列。

### 5.4 断线时保护已经点过的操作

当前 [移动端回执](../../mobile-app/src/stores/operation-receipts.ts#L56-L156) 和 [主机操作记录](../../workbench-node/src/transport/http/mobile-operations.ts#L28-L78) 已有可复用的机制。后者按设备与请求 ID 查重，校验路径和内容摘要，覆盖特定的答复、澄清、停止和授权恢复路径。其他写入需要逐项确认自己的回查机制，不能从该中间件推出所有业务均有相同保证。

| 断开时刻 | 恢复后用户应看到 | 主机与手机的规则 |
| --- | --- | --- |
| 尚未按发送 | “本机草稿，待确认” | 不自动发送，恢复后重新核对收件人和权限 |
| 点过答复，主机可能已受理 | “结果待核实”，保留原操作 | 只查原请求，查询暂时无记录也不能立刻再次发送 |
| 桌面已批准或换了版本 | 原卡只读回执或“内容已更新” | 校验主机、会话、轮次、请求与卡片版本，不能把旧答案移到新卡 |
| 急停或撤销时勾选了停止任务 | 分别显示授权已撤销、停止已请求、实际停止结果 | [主机吊销](../../workbench-node/src/kernel/mobile/mobile-control-service.ts#L445-L479) 与 [尝试中止](../../workbench-node/src/transport/mobile/mobile-bridge.ts#L661-L688) 分开核验，不以断开连接证明作业已停 |

一个具体例子是手机点击“批准写入”后立即进入电梯，桌面随后也处理同一张卡。回到前台先查原请求和原卡。若桌面先处理，手机显示实际处理者和版本；若手机已被受理，只恢复其回执；结果不明时继续待核实。新连接没有重新执行批准的权力。

<a id="ios"></a>

## 6. iOS、身份与隐私边界

### 6.1 前台保持实时，退后台允许断开

- **前台。** 保持活跃主机的实时连接。其他已配对主机只同步聚合待办和必要状态，按活动度退避探测。当前 [刷新一次并发读取七类数据](../../mobile-app/src/stores/mobile-hub.ts#L775-L805)，全部主机、全部事件都刷新完整目录可能放大弱网和耗电问题。建议先测每次唤醒的请求数、流量与可交互时间，再按变化类型合并刷新。
- **退后台。** 当前 [App 锁定](../../mobile-app/src/stores/mobile-hub.ts#L497-L530) 已保存草稿、清除 L2 核验窗、遮蔽敏感内容。建议停止无谓重拨并保存必要的恢复信息。iOS 可以挂起应用，不能承诺后台 WebSocket 或 JS 定时器长期可用。[Apple 后台执行说明](https://developer.apple.com/documentation/uikit/about-the-background-execution-sequence)
- **回前台。** 当前 [Capacitor 的 resume 回调](../../mobile-app/src/native/capacitor-bridge.ts#L199-L245) 主要刷新推送注册，网络插件只把 `connected` 传给上层。解锁会刷新数据，但已处于 `host_offline` 的主机不满足读取条件。建议对每个目标验活或触发重连，解锁前不呈现业务内容。锁屏十分钟、进程被系统终止、用户主动退出要分别测试。静默推送可能延迟、被合并或未送达，不能用来保证恢复。[Apple 后台通知](https://developer.apple.com/documentation/usernotifications/pushing-background-updates-to-your-app)
- **局域网权限与传输安全。** 当前由 [Capacitor](../../mobile-app/capacitor.config.ts) 内的 [WebSocket](../../mobile-e2ee/src/client.ts#L65-L73) 发起连接，[Info.plist](../../mobile-app/ios/App/App/Info.plist) 有本地网络用途声明。Apple 明确列出 WKWebView 流量的本地网络隐私例外。若增加原生 Network.framework 探测、Bonjour 或原生 TCP，则应单独处理权限和服务声明。ATS、证书信任、混合内容与本地网络授权也要分开诊断。不能据“没弹权限”或“有用途声明”断定某个 `ws://IP` 一定失败或成功。[Apple TN3179](https://developer.apple.com/documentation/technotes/tn3179-understanding-local-network-privacy?changes=__3) · [ATS 本地网络规则](https://developer.apple.com/documentation/bundleresources/information-property-list/nsapptransportsecurity/nsallowslocalnetworking?changes=_5)

**建议保留现有 iOS 容器。** E1、E4、E5、E8、E9 都可在无 iOS UI 的环境中重现。先解决共同协议和主机生命周期。只有在真机上确认 WebView 不能满足证书、切网观测或密钥保护需求时，再把对应传输或签名能力下沉到 Swift，避免两套连接状态同时重试。

### 6.2 哪些内容会离开设备

| 边界 | 当前源码能确认的事实 | 建议 |
| --- | --- | --- |
| 中继 | 业务 RPC 与事件是密文，但中继可见路由标识、时间、大小、握手公钥等。外层 `handshake_ready` 还含主机别名、授信标记、能力和运行模式，`revoked` 含原因 | 对外准确表述“业务正文端到端加密”。将别名、详细原因和授权信息放入受认证的加密消息，路由只保留必要字段 |
| 中继准入 | 当前自托管服务支持共享口令。配对和业务连接构造参数时均未按模式隔离口令，直连候选也会带上。URL 查询字段可能进入代理访问日志 | 优先分离主机注册、设备连接和临时邀请的凭据。直连绝不携带中继口令。避免长期口令进入 URL、日志、二维码；生产使用 WSS，短期票据限定主机、角色和期限 |
| 设备撤销 | 主机撤销后清除推送绑定、作废隧道凭据，手机收到撤销会清理该主机资料。客户端也处理外层状态帧 | 业务授权以主机已认证状态为准。中继的离线提示只能降级可用性；永久清理设备资料须依据可验证的主机撤销，离线期间不能保证手机即时擦除 |
| 推送 | 主机向配置的网关提交设备令牌、通用标题、主机显示名、短指纹、计数、类别和原卡定位链接，业务正文、图片、答案不在该构造器中 | 默认锁屏可只显示“有待处理事项”。敏感部署用无业务含义的短期定位标识，主机别名也不要透露客户或工程。网关凭据、日志和撤销独立治理 |
| 高权操作 | iOS 调用 LocalAuthentication。L2 窗口主要由客户端维护。L3 还查逐设备授信，手机返回随机核验 ID，主机在内存去重 | 当前证据支持本机核验与重复 ID 检查。若要求主机独立验证逐笔授权，增加主机挑战、受生物识别保护的设备签名和业务内容绑定 |

核验入口见 [外层握手字段](../../workbench-node/src/transport/mobile/mobile-bridge.ts#L399-L418)、[撤销通知](../../workbench-node/src/transport/mobile/mobile-bridge.ts#L661-L680)、[手机清理](../../mobile-app/src/stores/mobile-hub.ts#L736-L773)、[配对路由参数](../../mobile-e2ee/src/client.ts#L124-L157)、[建连路由参数](../../mobile-e2ee/src/client.ts#L452-L515)、[主机注册](../../workbench-node/src/transport/mobile/mobile-bridge.ts#L159-L189)、[中继准入](../../mobile-relay/src/relay-server.ts#L209-L261) 和 [OWASP WebSocket 指南](https://cheatsheetseries.owasp.org/cheatsheets/WebSocket_Security_Cheat_Sheet.html)。以上是数据流和防护建议，未开展攻击测试或独立密码学审计。

**高权核验的具体取舍。** 保留 L2 每主机固定十分钟、退后台即失效和 L3 逐笔核验。若支持远程高权，建议将独立签名密钥留在原生安全边界里，签名绑定主机、设备、动作、目标、参数摘要、版本、随机挑战和期限。主机校验权限后原子消费挑战，权限变更后重新核对。旧主机不能验证所需证明时保留查看和低风险动作，敏感操作留桌面。现有 X25519 通信密钥和授权签名密钥用途不同，不宜混用。[手机核验](../../mobile-app/src/stores/mobile-hub.ts#L546-L601) · [原生返回值](../../mobile-app/ios/App/App/YssNativeSecurity.swift#L221-L252) · [主机策略](../../workbench-node/src/transport/http/mobile-auth-policy.ts#L20-L132) · [去重逻辑](../../workbench-node/src/kernel/mobile/mobile-control-service.ts#L579-L594) · [Apple 密钥保护](https://developer.apple.com/documentation/security/protecting-keys-with-the-secure-enclave)

### 6.3 推送单独验证，连接不依赖它

当前可以追到 [设备注册回调](../../mobile-app/ios/App/App/AppDelegate.swift#L12-L46)、[逐主机绑定](../../mobile-app/src/stores/mobile-hub.ts#L895-L946)、[主机事件监听](../../workbench-node/src/transport/mobile/mobile-bridge.ts#L87-L96)、[脱敏载荷](../../workbench-node/src/protocol/mobile-e2ee.ts#L439-L477) 和 [网关请求](../../workbench-node/src/transport/mobile/mobile-push-dispatcher.ts#L70-L108)。仓库 [App.entitlements](../../mobile-app/ios/App/App/App.entitlements) 声明开发环境。实际发布签名、推送网关到 APNs、设备投递和冷启动恢复仍需完整验证。

建议把“通知已开启”拆为系统允许、令牌取得、目标主机绑定成功、网关已配置四项可诊断状态。网关接受请求不代表手机已收到。通知被禁、过期、重复或乱序时，用户仍能从前台进入同一事项。点开先解锁，核对主机和原卡，已处理就显示回执。禁止在锁屏直接批准。

<a id="validation"></a>

## 7. 建议实施顺序与验证标准

以下优先级是本报告建议，未估算工期，也不代表新增研发任务已经获批。

| 顺序 | 改动范围 | 可以据此判断完成的结果 |
| --- | --- | --- |
| P0 首次连接 | 主机配置、桌面设置、配对解析。拆开监听与公布，稳定端口，统一中继路径，非网络设置不重建连接 | E1 无路由时不签发。E4 重启沿用原设备。E5、E6 改别名后不改端口、不等手机退出。真实手机首次连接能读到预期主机 |
| P0 恢复和身份 | 配对成功路径复用，网络变化和前台恢复统一调度，身份异常停止，分离中继口令和敏感外层信息 | E8 首连不再重复等待坏路径。E9 主机回来后前台自动恢复。直连不带中继口令，错误公钥不能回退为成功 |
| P1 迁移与对账 | 探测与兑换解耦、一次配对恢复记录、连接代次、订阅迁移、按原请求核对写入 | 双路都快也只登记一次。切网不发生两次批准。卡片更新能显示真实处理方，正文不完整不能放行 |
| P1 常驻、推送与核验 | 明确服务归属，补齐用户可用的常驻入口与桌面附着提示。分别验证 APNs 与设备高权证明 | 退托盘、彻底退出、登出、重启、睡眠分别有准确状态。提醒无敏感正文，撤销后停止发送，高权证明可独立核验 |
| P2 按实测演进 | 根据数据决定原生传输、路由优化、托管发现或跨机管理 | 只有当既有方案在真实部署中持续无法满足目标，且能说明新增信任、成本和维护责任时再扩展 |

### 第一轮真实环境验证

**最小有价值试点**建议使用一台常开 Mac、一台 iPhone、一个隔离工作台和一个已授权的自托管 WSS 入口。第一目标是从公司 Wi‑Fi 带着同一张待答卡走到蜂窝网络，在手机答复一次，回到桌面能核实同一笔结果。先做普通权限，另组验证受信设备。无需真实客户材料或生产凭据。

| 场景 | 动作 | 应看到的证据 |
| --- | --- | --- |
| 首扫与重启 | 新装从无路由开始，启用私网或企业中继，扫码后重启同目录主机 | 不出空码，标明实际连接路径；同一台设备在该主机只占一个名额，重启不换身份 |
| 切网与回切 | 先连 Wi‑Fi，再切蜂窝，回到 Wi‑Fi，并分别模拟直连拒绝和不响应 | 获胜路径、开始到首次自查耗时、迁移次数、订阅恢复点。稳定路线不反复切换 |
| 前后台 | 锁屏、切 App、杀进程、点击通知冷启动，分别测试拒绝通知和网络始终在线 | 解锁前无正文，解锁后取回当前卡片；不依赖推送或旧 socket 才能恢复 |
| 在途写入 | 点击批准后立即断网，桌面并发处理同一张卡，再恢复 | 按主机审计和原请求查到唯一业务结果；未知时不自动重发，过期卡不再可批 |
| 主机归属 | 退托盘、彻底退出、独立服务先启再开桌面、主机睡眠并唤醒 | 界面准确解释哪个服务仍运行、何时需唤醒；GUI 不可用不会误报为核心服务全断 |
| 多机和遗失 | 两个同名工作台分别配对。A 离线期间撤销其设备，再让手机重连 | A 拒绝访问并按可信撤销清理，B 的密钥、草稿、授权和推送保持独立 |
| 企业网络 | VPN 断开、TLS 证书异常、中继不可用、仅私网可用、内网无外部账号服务 | 诊断区分策略、证书、路由、主机和授权。禁用中继时无外连尝试，私网授权可独立完成 |

采集时按网络类型区分首次连接、热恢复、冷启动。记录分阶段耗时、配对成功数与尝试数、回退原因、每次切网的迁移次数、主机重复受理数、未决回执收敛情况。日志只存短期关联号、阶段、结果类别和耗时。样本充足后再制定延迟目标，当前单次 14.061 秒不能用作 P95。

**最终建议。** 下一轮先用 E1、E4、E5、E8、E9 检验连接改动，再做上述 Wi‑Fi → 蜂窝 → 桌面原卡的完整试点。只有“主机可达、身份可信、操作结果可核对”三项同时成立，才适合把“离开电脑仍能继续工作”作为用户承诺。
