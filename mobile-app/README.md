# YSS Bot 移动应用

[衍生 Spec](../docs/spec/2026-12-12-yss-bot-mobile-experience/2026-12-12-yss-bot-mobile-experience-spec.md) · [四屏原型](../prototypes/2026-12-12-yss-bot-mobile-experience/dist/index.html) · [逐项验收与运行边界](../docs/spec/2026-12-12-yss-bot-mobile-experience/2026-12-12-yss-bot-mobile-experience-interaction.md#本轮实施与验收)

## 从源码构建

在 yss-cli 根目录执行。通信包以本地文件依赖提供，先构建它再安装 App 依赖。原型和 App 共用 [src/ui](./src/ui/)，保留各自的锁文件和入口。

```sh
pnpm --dir mobile-e2ee install --frozen-lockfile
pnpm --dir mobile-e2ee run build
pnpm --dir mobile-app install --frozen-lockfile
pnpm --dir mobile-app run typecheck
pnpm --dir mobile-app run build
pnpm --dir mobile-app exec cap sync
pnpm --dir prototypes/2026-12-12-yss-bot-mobile-experience install --frozen-lockfile
pnpm --dir prototypes/2026-12-12-yss-bot-mobile-experience run typecheck
pnpm --dir prototypes/2026-12-12-yss-bot-mobile-experience run build
```

Android 使用 JDK 21 和 Android SDK。进入 [android](./android/) 后运行 `./gradlew assembleDebug`，产物位于 `app/build/outputs/apk/debug/app-debug.apk`。调试签名只用于本地验证。

iOS 使用完整 Xcode。同步后打开 [App.xcodeproj](./ios/App/App.xcodeproj/)，由 Swift Package Manager 解析 Capacitor 与插件依赖。真机调试需配置有效开发团队和签名。静态解析通过仍需完成编译和设备验证。

## 运行边界

- 通过工作台生成的配对信息连接主机。正式包要求安全存储及原生身份验证，无浏览器替代核验。深链接只携带定位标识，打开后先解锁并核对主机。应用退到后台时清除 L2 核验窗。
- [mobile-hub.ts](./src/stores/mobile-hub.ts) 协调主机、生命周期和会话。[mobile-data.ts](./src/stores/mobile-data.ts) 解析主机身份与原卡。[dispatch.ts](./src/stores/dispatch.ts) 维护发单请求与回查。[delivery.ts](./src/stores/delivery.ts) 管理交付草稿、工作区、预览与派发。[mandates.ts](./src/stores/mandates.ts) 处理签发和挂起。
- 工作台仅为待处理写入保留内存差异。主机缺少差异、差异不可读或超出预览上限时，手机可拒绝写入，不能批准。派发预览缺失或权限变化需要重新核对。正式签收留在工作台。
- 通信优先使用 WebCrypto。Android 测试 WebView 对 X25519 返回 `NotSupportedError`，此时使用本地 `@noble/curves` 的同算法实现。指纹比对、协议版本、密钥派生和报文加密方式保持一致。
- 真实设备联调使用隔离工程，分别检查系统返回、输入法、安全区、语音、锁定、配对、单主机 L2 与逐笔 L3，关联主机记录核对受理次数和实际执行结果。浏览器原型只用于演练。

## 本地交付摘要

2026-12-12 构建的 SHA-256 摘要。重新生成调试签名或资源后摘要会变化。

| 文件 | SHA-256 |
| --- | --- |
| 上一版毛毡快照 | `d1e0fde904ed7558bb28f1036e6162d3ba5881382f28a3588f56a8bab4b7b33e` |
| 四屏原型 | `48ebcf1c753b36ab2b1d11729d2020985fc4e3e6730c852ff210a6e1e5ab2a1e` |
| Android 调试包 | `6270e283acbd588d21731ec834b33689ee035b15b787d689329182385cb4b052` |
