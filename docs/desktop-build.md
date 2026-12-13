# 桌面应用构建与发行

桌面候选由 `workbench-node/` 构建，与独立 `yss` CLI 分别安装。桌面通过随包 Node.js 启动工作台服务，工作台数据位于独立目录。

## GitHub 联合构建

优先取同一提交的 `yss-macos-arm64` 产物，详见[构建与安装](build-install.md)。UI、Node 服务和锁模块各编译一次。Electron 和 CLI 共享生产依赖，CLI 直接使用签名前的原生模块和已核验的官方 Node。桌面使用 ad-hoc 签名，仅作预发布候选。Windows 手动任务仅构建 CLI。

## Electron 本地候选

`workbench-node/` 构建独立的 Electron 桌面和 Node.js 工作台。macOS ARM64 候选从随包的 Node.js 24 启动本机服务，窗口和浏览器共用现有 Vue 工作台。构建目标为 macOS 13.5 及以上，并使用独立的候选应用身份。正式切换范围见[迁移规格](spec/2026-12-06-workbench-electron-migration/2026-12-06-workbench-electron-migration-spec.md)。

点击菜单栏的 Y 可打开概览。面板读取当前服务连接、工程数、本机已关联的 PR/MR 和 Spec 登记及历史记录。点击非零的 Spec 数字可以进入详情或筛选后的列表。按 Esc 或再次点击 Y 可收起面板。右键菜单提供打开工作台、桌面设置和退出。

「工程维护」使用本机兼容的 `yss` CLI 及其内嵌 Bundle。由 `yss workbench` 启动服务时使用发起启动的 CLI。开发验证可在启动工作台前用 `YSS_WORKBENCH_ENGINEERING_CLI` 指定候选 CLI 的绝对路径。单独安装 Electron 后可使用基础工作台，工程维护缺少兼容 CLI 时会提示安装或升级。

将已核对官方 SHA256 的 Node.js 24.14.1 ARM64 二进制及许可证分别放入 `workbench-node/runtime/node` 和 `workbench-node/runtime/LICENSE`。从仓库根目录构建 macOS ARM64 本地候选。

```text
pnpm --dir workbench-node install --frozen-lockfile
pnpm --dir ui install --frozen-lockfile
pnpm --dir ui build
MACOSX_DEPLOYMENT_TARGET=13.5 pnpm --dir workbench-node build
CSC_IDENTITY_AUTO_DISCOVERY=false pnpm --dir workbench-node run package --mac --arm64 --config.mac.identity=-
```

产物在 `workbench-node/release/`。在从原目录迁移前，先结束旧服务并处理未完作业。使用实际旧数据的隔离副本和独立的备份位置演练。

### 可选内置桌面控制驱动（`cua-driver`）

`workbench-node/electron-builder.yml` 已配置 `extraResources` 自动可选打入 `workbench-node/runtime/cua-driver`（以及可选许可证 `CUA-LICENSE`）到应用资源 `Contents/Resources/cua-driver/`，并已配置 macOS Hardened Runtime entitlements（`workbench-node/icons/entitlements.mac*.plist`）：

- **精简构建（默认）**：`workbench-node/runtime/` 下不放 `cua-driver` 时正常打包，产物不增加体积，运行时使用本机独立 `CuaDriver.app`（`standalone`）。
- **随包内置构建（Apple Silicon ARM64）**：可从官方已校验发行包抽取单架构二进制放入 `workbench-node/runtime/cua-driver` 后执行同样的打包命令：

```bash
lipo -thin arm64 /Applications/CuaDriver.app/Contents/MacOS/cua-driver -output workbench-node/runtime/cua-driver
codesign --force --sign - workbench-node/runtime/cua-driver
```

- **签名与默认模式策略**：
  - 本地无 Developer ID 证书且需要测试嵌入式 TCC 权限时，**不要跳过 codesign**（跳过会残留 Electron 默认的 `Identifier=Electron` + `Info.plist=not bound`，导致 macOS TCC 无法匹配已勾选的授权）。应显式执行绑定 Bundle ID 的 ad-hoc 签名（打包时传 `--config.mac.identity=-`，或对 `.app` 执行 `codesign --force --deep --sign -`）。
  - 未正式签名（`adhoc`）的本地开发候选即使内置驱动也默认保持 `standalone`，避免每次重打包后 CDHash 变化导致 macOS TCC 权限失效；可在设置页显式切换测试 `embedded`。
  - 使用正式 Developer ID 签名并通过 Apple 公证的桌面发行包（移除 `CSC_IDENTITY_AUTO_DISCOVERY=false` 并提供签名凭据），`desktop.ts` 会自动识别正式签名并在首次无配置时默认启用 `embedded` 模式，权限主体直接归属应用本身。
  - 下方的「离线 CLI 候选」仅装配 `node-runtime/` 与 `workbench-ui/`，不包含 `cua-driver`。

```text
workbench-node/runtime/node workbench-node/dist/cli.js adopt --data-dir /absolute/legacy-copy --backup-dir /absolute/rollback-copy
workbench-node/runtime/node workbench-node/dist/cli.js serve --data-dir /absolute/legacy-copy --assets /absolute/yss-cli/ui/dist
```

候选按原目录的锁和数据库标识接管受支持的 SQLite。只存在原始 JSON 的工作台可先从旧入口完成 SQLite 转换，候选接管时核对并保留旧入口留下的原始 JSON 备份。已核对的备份可用相同参数重新检查。建议在独立检出里通过备份的副本演练旧版回退。已选目录缺失时，先恢复路径或在桌面菜单重新选择。新建隔离试用目录使用 `serve --initialize`，或者在桌面选择已建好的空目录。

Electron 首次启动会核对 Tauri 记住的目录及数据身份。没有选过自定义目录时，Electron、CLI 和候选 DSH 插件使用相同的本机默认目录。接入自定义目录时，CLI 使用 `--data-dir`，DSH 插件使用 `YSS_DSH_DATA_DIR` 指定同一已有目录。

本地 CLI 和 DSH 插件测试均使用同一份候选组件。将当前 Vue 构建产物复制到 `workbench-node/runtime/ui/`。在 Rust CLI 测试进程设置 `YSS_WORKBENCH_NODE_ROOT` 为 `workbench-node/` 的绝对路径。DSH 插件宿主进程使用 `YSS_DSH_NODE_RUNTIME_ROOT` 指定同一组件。更新已安装的早期 Electron 候选前，从其启动入口正常停止使用旧握手协议的服务。

候选支持登记工程和规格、查看历史、在 Apple 芯片 macOS 上预览并提交单一 UTF-8 文本文件的授权修改。当前采用版本需能由候选重新核对。DSH 候选提供只读入口。业务作业执行和签名桌面替换仍需完成。

### 离线 CLI 候选

从同一应用包装配 CLI 运行组件。使用应用资源下 `app/` 的 `package.json`、`dist/`、`node_modules/` 与 `build/Release/workbench_lock.node`。将 `node-runtime/` 放入暂存目录的 `runtime/`，再将 `workbench-ui/` 放入该目录的 `runtime/ui/`。先从锁定模板构建 CLI 使用的 `assets/bundle.tar.gz`，再从仓库根目录执行以下命令。下列路径应指向已生成的本机组件及输出位置。

```text
cargo run --locked --bin yss-bundle -- workbench-runtime --source-root /absolute/workbench-staging --out /absolute/workbench-runtime.tar.gz
YSS_WORKBENCH_NODE_ARCHIVE=/absolute/workbench-runtime.tar.gz cargo build --locked --release --bin yss
```

工作台归档随 `yss` 可执行文件进入现行单文件 CLI 归档格式。安装后的首次 `yss workbench` 从内嵌内容装配经过文件校验的本机组件。工程命令独立运行。已内嵌组件的试用 CLI 可设置 `YSS_WORKBENCH_NODE_CACHE` 选择独立的私有缓存目录。正式旧版本升级和跨平台安装仍需使用对应发行产物核验。

## 桌面发行与 CLI latest

Electron 开发候选使用 `electron-builder --publish never` 本地生成 DMG 和 ZIP。以前的 Tauri 构建及签名工作流随旧桌面源码退役，历史构建说明见 [CLI 3.25.0 桌面构建文档](https://github.com/iloveZzz/yss-cli/blob/v3.25.0/docs/desktop-build.md)。

CLI 在线升级从 `iloveZzz/yss-cli` 的 GitHub `/releases/latest` 读取正式 `v<SemVer>` 标签及 CLI 资产。以后独立发布桌面版时使用 `desktop-v<SemVer>` 标签并显式设置 `make_latest=false`，发行前后核对 CLI 的 `/releases/latest`。
