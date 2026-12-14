# YSS Bot 移动应用

iOS 移动协作中心 V1.3.0 使用 iOS 18.0 及以上系统。[离桌协作规格](../docs/spec/2026-12-14-yss-bot-ios-follow-up/2026-12-14-yss-bot-ios-follow-up-spec.md) 说明通知、关注、个人续办和图片续传的行为。[实施对照与真机补验](../docs/spec/2026-12-13-yss-bot-ios-collaboration/验收记录-V1.1-V1.2.md) 记录了两阶段产物、签名条件和分层验收结果。

[iOS 移动协作中心规格](../docs/spec/2026-12-13-yss-bot-ios-collaboration/2026-12-13-yss-bot-ios-collaboration-spec.md) · [交互说明](../docs/spec/2026-12-13-yss-bot-ios-collaboration/2026-12-13-yss-bot-ios-collaboration-interaction.md) · [四屏原型](../prototypes/2026-12-13-yss-bot-ios-collaboration/dist/index.html)

已配对的设备默认打开收件箱。会话、任务和通知可定位原话题。未配对时先进入主机页。手机按每台主机返回的能力显示可用动作，旧主机不能核对的高风险操作保持禁用。

## 离桌协作

- 从通知进入时先解锁，等待原主机核对。已办理的问题显示原卡回执，完成与异常直接定位原轮成果。离线时可取消等待。
- 从单聊关注原轮，从频道关注事项。收件箱显示本机关注的变化。选择成果证据可追加到原话题草稿，或填写个人备注。离线稿需回到收件箱手动确认，原 Mac 在 Bot 总览的「个人续办」打开。个人核对不会写回或签收。
- 一轮最多六张图片，单张原图不超过 10 MiB，编码后的数据 URL 合计不超过 896 KiB。支持分段的主机临时保存 15 分钟，断线后在原话题核对并继续。上传中可以切到其他事项。已提交后只查原请求，旧主机沿用整包传输。
- 原生通知默认关闭。Mac 在「本机设置 → 移动设备」选择自托管或[官方隔离试点](../mobile-push/README.md)，手机按主机单独订阅。更换服务后需要重新确认。测试只投递给所选设备。模拟网关不联系 Apple。

## iPhone 配对与连接恢复

[公共中继与设备码规格](../docs/spec/2026-12-14-yss-public-relay-device-code/2026-12-14-yss-public-relay-device-code-spec.md) · [双端演练](../prototypes/2026-12-14-yss-public-relay-device-code/dist/index.html) · [中继运行说明](../mobile-relay/ops/README.md)

[连接与常驻 V1.0.1](../docs/spec/2026-12-14-yss-bot-ios-connectivity/2026-12-14-yss-bot-ios-connectivity-spec.md) · [双端交互](../docs/spec/2026-12-14-yss-bot-ios-connectivity/2026-12-14-yss-bot-ios-connectivity-interaction.md)

1. 在可信 Mac 打开「本机设置 → 移动设备」。可选择当前私网，或主动开启「允许远程连接」并选择 YSS 公共中继或自定义中继。远程默认关闭。生成一次性邀请，在 iPhone「主机 → 配对主机」选择以下任一方式。手机只接收本设备的中继授权。
   - 扫描二维码或粘贴完整链接。核对主机别名、指纹和路径，再确认配对。旧版自定义中继继续使用原扫码流程。
   - 输入或粘贴六位数字设备码，保留开头的零。同一 Wi-Fi 下自动查找。出现多个候选时，选择 Mac 上同名的临时标识。蜂窝网络或查找失败时，可主动点「通过远程中继查找」，需要 Mac 选择公共中继。仅输入数字不会触发远程查找。
   - 使用设备码时，按顺序核对四个提示词。全部一致时，在 iPhone 点「四个词一致」，在 Mac 允许本次申请。任一端不一致都应取消。设备码有效期 120 秒，配对后同批二维码、链接和设备码同时失效。
2. 如果显示「配对待核实」，选择「查询原登记」。手机会用原设备密钥核对授权，不会再次兑换。若仍无法确认，先在 Mac 核对设备列表并处理残留登记。
3. 「主机」页分别显示当前路径、最近同步和上次跨网实测。在公司的 Wi‑Fi 选择「验证中继」，可核对中继是否能连回原主机。切换至蜂窝并重新读到主机状态后自动记录跨网实测。应用目前无法确认不同 Wi‑Fi 的网络归属，按待实测处理。中继中断、主机重启或路径改变后，旧记录仅供回看。
4. 如旧地址均失效，在 Mac 为原设备生成专用修复码。从 iPhone 原会话、收件箱或主机页进入「修复连接」，扫码、输入六位修复码或粘贴修复链接。核实新路径后保留身份、授权上限、草稿和原回执。指纹变化时停止连接，请回可信桌面核对。丢失原手机密钥时需重新登记。
5. 切网或解锁后，应用自动查询原请求。查不到记录时继续显示待核实。仅在主机明确未受理且原卡、版本和权限仍有效时，才能手动按原请求号重试原内容。另写的新稿会独立保留。

## 从源码构建

在 yss-cli 根目录执行。通信包以本地文件依赖提供，先构建它再安装 App 依赖。App 的 TypeScript 和 Vite 均解析同一工作树下的 `mobile-e2ee/src`，避免使用安装时缓存的旧协议。原型和 App 各有独立的构建入口。

```sh
pnpm --dir mobile-e2ee install --frozen-lockfile
pnpm --dir mobile-e2ee run build
pnpm --dir mobile-app install --frozen-lockfile
pnpm --dir mobile-app run typecheck
pnpm --dir mobile-app run build
pnpm --dir mobile-app exec cap sync
pnpm --dir prototypes/2026-12-13-yss-bot-ios-collaboration install --frozen-lockfile
pnpm --dir prototypes/2026-12-13-yss-bot-ios-collaboration run typecheck
pnpm --dir prototypes/2026-12-13-yss-bot-ios-collaboration run build
```

Android 使用 JDK 21 和 Android SDK。进入 [android](./android/) 后运行 `./gradlew assembleDebug`，产物位于 `app/build/outputs/apk/debug/app-debug.apk`。调试签名只用于本地验证。

### iOS

模拟器运行时请保留 Xcode 本地运行签名。仅做无签名编译时，无法据此验证 Keychain 读写。逐笔高权核验仍需符合下文要求的真机。

最低支持 iOS 18.0，Debug 和 Release 配置一致。使用完整 Xcode 打开 [App.xcodeproj](./ios/App/App.xcodeproj/)，选择 App 方案和 iPhone 模拟器。协议名称 yssbot 用于通知定位。只修改网页内容时，可在移动端构建后单独执行以下命令更新内嵌资源。

```sh
pnpm --dir mobile-app exec cap copy ios
xcodebuild -project mobile-app/ios/App/App.xcodeproj -scheme App -configuration Debug -destination 'generic/platform=iOS Simulator' build
```

Capacitor CLI 7.4.3 的 [Swift 包生成补丁](./patches/@capacitor__cli@7.4.3.patch) 通过 pnpm 安装。同步时从 Xcode 工程读取部署版本，并用 Swift 5.9 支持的 `.iOS("18.0")` 写入清单，避免生成要求 Swift 6 的 `.v18`。升级 CLI 时可重新核对是否仍需该补丁。

真机调试需要为 `com.yss.bot.mobile` 配置开发团队、签名及推送能力。在目标工作台生成一次性邀请，按上方配对步骤核实主机身份。真机直连使用手机可达的主机地址。真实推送还需核对签名团队、推送环境和提供方凭据。拒绝通知后仍可在前台刷新。

同网配对可在没有互联网时使用。请允许系统「本地网络」权限，并确保两端处于同一 IPv4 私网、路由器允许 Bonjour 组播及设备互访。iPhone 通过 NWBrowser 查找 `_yss-pair._tcp`，只解析支持的临时服务，设备码和核对词仅在当前配对页面使用。离开应用或切网会取消未完成的核对。公共查找固定使用 `wss://124.222.97.51/relay/pair`，个人会话通过端到端加密传输。

iOS 的回归重点是通过真机核对相机、设备端听写、生物识别、通知冷启动和吊销清理。用一台普通设备和一台受信设备，分别核对原轮、分支和整会话的停止范围。权限提升、追加预算、工作树写回和正式签收仍在桌面办理。

### iPhone 逐笔高权核验

仅限桌面已授信的设备首次接手原有完全访问会话，或批准已获授权应用本次切前台。切前台还需要工作台桌面在线，核对助手、应用、窗口和动作。窗口或权限发生变化时本次决定失效。

- 签名团队须为 `com.yss.bot.mobile` 启用 [App Attest](https://developer.apple.com/documentation/devicecheck/establishing-your-app-s-integrity)。[应用授权文件](./ios/App/App/App.entitlements) 使用生产环境，签名描述文件须包含相应权限。主机仅接受生产证明。
- 在**实际运行工作台服务的进程**中设置 `YSS_MOBILE_APPLE_TEAM_ID`，值为该应用受信的十位 Apple 团队标识。桌面、独立服务和登录项各自使用启动环境。主机未配置、签名不匹配或模拟器不支持此能力时，保留桌面原卡入口。能核实原轮、权限和回执的普通待答仍可办理。
- 首次高权核验需让 iPhone 联网取得 Apple 的应用证明，主机按[应用证明校验规则](https://developer.apple.com/documentation/devicecheck/validating-apps-that-connect-to-your-server)核实绑定了本次挑战和公钥的证明。后续本机用 Secure Enclave 私钥逐笔签名，主机可离线验签。每笔挑战限时 90 秒，同一设备新挑战替换旧挑战。切后台、切换主机或撤权后需重新核验。
- 设备密码、L2 窗口、旧凭据和其他操作的签名均不能代替本笔核验。[生物识别登记发生变化](https://developer.apple.com/documentation/security/secaccesscontrolcreateflags/biometrycurrentset)会使原密钥失效，需回到可信桌面核对并重新授信。验收时使用独立测试设备核对主机回执及真实执行结果，模拟器构建无法证明签名和生物识别可用。

## 运行边界

- 通过工作台生成的配对信息连接主机。正式包要求安全存储及原生身份验证，无浏览器替代核验。深链接只携带定位标识，打开后先解锁并核对主机。应用退到后台时清除 L2 核验窗。
- [mobile-hub.ts](./src/stores/mobile-hub.ts) 协调主机、生命周期和会话。[mobile-data.ts](./src/stores/mobile-data.ts) 解析主机身份与原卡。[dispatch.ts](./src/stores/dispatch.ts) 维护发单请求与回查。[delivery.ts](./src/stores/delivery.ts) 管理交付草稿、只读预览与派发。[mandates.ts](./src/stores/mandates.ts) 查看授权草稿和答复已授权的纯业务挂起。
- 工作台仅为待处理写入保留内存差异。主机缺少差异、差异不可读或超出预览上限时，手机可拒绝写入，不能批准。派发预览缺失或权限变化需要重新核对。正式签收留在工作台。
- 通信优先使用 WebCrypto。Android 测试 WebView 对 X25519 返回 `NotSupportedError`，此时使用本地 `@noble/curves` 的同算法实现。指纹比对、协议版本、密钥派生和报文加密方式保持一致。
- 真实设备联调使用隔离工程，分别检查系统返回、输入法、安全区、语音、锁定、配对、单主机 L2 与逐笔 L3，关联主机记录核对受理次数和实际执行结果。浏览器原型只用于演练。

- 选图和主动粘贴保留在手机草稿中。每轮至多 6 张，每张原图不超过 10 MiB。手机先转成静态 JPEG 去除原文件元数据，动图只取静态画面。编码后整组在加密通道内限 896 KiB，超过时需减少张数或裁剪。接收者变化或模型不支持看图时整条保留。
- 成果按原轮读取可见正文、图表和执行证据。复杂画布提供文字预览。文件受限、正文或差异超限时，在桌面核对原始记录。

## 旧版构建摘要

2026-12-12 构建的 SHA-256 摘要。重新生成调试签名或资源后摘要会变化。

| 文件 | SHA-256 |
| --- | --- |
| 上一版毛毡快照 | `d1e0fde904ed7558bb28f1036e6162d3ba5881382f28a3588f56a8bab4b7b33e` |
| 四屏原型 | `48ebcf1c753b36ab2b1d11729d2020985fc4e3e6730c852ff210a6e1e5ab2a1e` |
| Android 调试包 | `6270e283acbd588d21731ec834b33689ee035b15b787d689329182385cb4b052` |
