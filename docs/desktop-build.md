# 桌面应用构建与发行

桌面候选由 `workbench-node/` 构建，与独立 `yss` CLI 分别安装。桌面通过随包 Node.js 启动工作台服务，工作台数据位于独立目录。

## 独立构建

GitHub Actions 不构建可视化桌面端。按下文在本地打包，核对 SHA256SUMS、签名、版本与目标平台。无需 Cargo 或 Rust CLI。详见[构建与安装](build-install.md)。

## Electron 本地候选

`workbench-node/` 构建独立的 Electron 桌面和 Node.js 工作台。macOS ARM64 候选从随包的 Node.js 启动本机服务，窗口和浏览器共用现有 Vue 工作台。构建目标为 macOS 13.5 及以上，并使用独立的候选应用身份。正式切换范围见[迁移规格](spec/2026-12-06-workbench-electron-migration/2026-12-06-workbench-electron-migration-spec.md)。

点击菜单栏的 Y 可打开概览。面板读取当前服务连接、工程数、本机已关联的 PR/MR 和 Spec 登记及历史记录。点击非零的 Spec 数字可以进入详情或筛选后的列表。按 Esc 或再次点击 Y 可收起面板。右键菜单提供打开工作台、桌面设置和退出。

「工程维护」按需调用本机兼容的 `yss` 和内嵌模板。可在启动桌面服务前用 `YSS_WORKBENCH_ENGINEERING_CLI` 指定候选 CLI 的绝对路径。未安装时仅影响需要工程工具的功能，基本查询、登记、备份及工作台启动独立可用。

桌面发行使用当前构建环境的 Node.js。界面和服务的兼容范围见各自的 `package.json`。在同一环境中安装依赖、编译原生锁组件并打包。切换 Node.js 后重新执行构建。

打包时自动从运行 electron-builder 的 `process.execPath` 复制 Node.js 和对应许可证到 `workbench-node/runtime/desktop-node/`。若本机安装没有附带许可证，可通过 `YSS_NODE_LICENSE` 指向同版本的许可证文件。macOS ARM64 基础包保留中英文 Electron 资源、核心服务、记忆和基础检索。检索模型与桌面控制驱动单独分发。

从仓库根目录构建本地候选。如需安装扩展，请先按下文准备扩展信任配置并导出 `YSS_EXTENSIONS_CONFIG`。

```text
pnpm --dir workbench-node install --frozen-lockfile
pnpm --dir ui install --frozen-lockfile
pnpm --dir ui build
MACOSX_DEPLOYMENT_TARGET=13.5 pnpm --dir workbench-node build
CSC_IDENTITY_AUTO_DISCOVERY=false pnpm --dir workbench-node run package --mac --arm64 --config.mac.identity=-
```

产物在 `workbench-node/release/`。校验基础 ZIP 的实际大小不超过 173,015,040 字节（165 MiB），分别计算 ZIP、DMG 与扩展的 SHA-256。使用 `unzip -tq` 和 `hdiutil verify` 检查归档，解压 ZIP 并只读挂载 DMG，分别核对应用签名、ARM64 架构、Node、原生锁、界面、许可及 `Contents/Resources/desktop-extensions.json`。确认资源目录没有 `claude-mem/` 或 `cua-driver/`。即使上次构建遗留模型和驱动，本次基础包也不会复制它们。

从原目录迁移前，先结束旧服务并处理未完作业。使用实际旧数据的隔离副本和独立的备份位置演练。

### 连接 iPhone

[公共中继与设备码规格](../docs/spec/2026-12-14-yss-public-relay-device-code/2026-12-14-yss-public-relay-device-code-spec.md) · [双端演练](../prototypes/2026-12-14-yss-public-relay-device-code/dist/index.html) · [中继运行说明](../mobile-relay/ops/README.md)

在桌面「本机设置 → 移动设备」选择直连或中继。管理操作仅限可信本机入口。普通浏览器打开工作台的链接无法修改这些选项。

- 同一 Wi-Fi 下，在「仅当前私网」核对网卡、地址和前缀，点「仅开启此网络」。桌面仅在明确选定且可识别的 IPv4 私网接收同子网连接。切换私网或地址改变后需重新选网。局域网接入点隔离、主机防火墙和系统本地网络权限仍可能阻止连接。
- 远程连接默认关闭。选择「YSS 公共中继」并开启「允许远程连接」后，本机使用自己的密钥经 WSS 接入 `124.222.97.51`。公共中继无需账号或共享口令。主机接入中继只代表当前路径已通，跨网是否可用请看 [iPhone 的连接实测和恢复说明](../mobile-app/README.md#iphone-配对与连接恢复)。证书异常、连接数或月流量达到限制时，可继续使用已授权的当前私网。
- 自托管用户在「主机别名、自定义中继、Tailscale 和推送设置」保存支持设备授权的 [YSS 中继](../mobile-relay/src/relay-server.ts) WSS 地址和口令，再选择「自定义中继」并开启远程连接。共享口令仅在主机配置，更换中继地址时需重新填写。关闭远程连接或切到公共中继会保留自定义配置。自定义中继须转发 `/relay/host` 和 `/relay/mobile`，手机可扫码或粘贴完整链接。旧中继需升级，已允许的直连可继续使用。
- 主动启用公共中继后，如果尚无配对设备且及时连通，页面会自动生成首次邀请。也可点击「生成 120 秒一次性邀请」。扫码或粘贴完整链接后，请在手机核对主机指纹。使用设备码时，请输入全部六位数字，包括开头的零。同一 Wi-Fi 下优先查找与桌面一致的 `YSS-XXXXXXXX` 临时标识。跨网需主动选择公共中继查找。逐一核对两端的四个词，仅在一致时勾选并允许。设备名由申请手机提供，不能单凭名称确认。关闭确认框即拒绝本次申请。生成新邀请、取消、到期或用完后，旧材料失效。
- 同网设备码依赖 macOS 原生模块，更新后请重新编译 `workbench_lock.node`。DNS-SD 只在已选择的私网接口临时发布 `_yss-pair._tcp`，不广播设备码。无本地网络权限或局域网隔离时可改用公共中继。如仅组播发现受限，可扫码或粘贴完整链接。
- 已登记设备换址时，从设备行选择「生成修复码」，在原手机的原主机上完成修复。修复保留名额和授权，满五台仍可使用。已吊销或丢失原凭据的设备不可继承授权。

### macOS 常驻与退出

在「本机设置 → 移动设备 → 服务与启动」核对当前归属。首次使用时常驻和登录恢复均关闭。关闭主窗口会退到托盘。随桌面运行时，彻底退出会断开手机连接，退出前可取消或先退托盘。

- 选择「开启常驻」后，若有执行中或待答任务，可先退托盘，或取消等待。工作台空闲时会在原进程内切换，复核数据目录、实例和主机身份。显示「常驻已生效」后，退出桌面仍能处理普通任务。窗口操作或人工接管需要重新打开桌面。Mac 仍需保持唤醒、本人已登录，手机也需要可用且已授权的网络路径。
- 安装版可另选「本人登录后自动恢复服务」。请在 macOS「系统设置 → 通用 → 登录项与扩展」核对授权。系统未批准时不会显示已启用。恢复仅针对选定的工作台，开发版和指定独立桌面配置目录时不设置登录项。
- 「停止本次服务」会断开连接，保留配对和长期设置。本次可手动启动，下次登录按偏好恢复。停止前逐项核对任务和设备，影响变化需重新确认。结果不明确时查「本机操作记录」，恢复不会重派已中断任务。
- 「关闭常驻及自启」取消两项偏好。运行中的服务改为随桌面退出，已停止的服务不会被启动。仍由旧版 CLI 管理的服务请回原入口操作，桌面不会接管或停止它。

### macOS 扩展组件构建与分发

在「本机设置 → 扩展组件」安装本地增强检索或桌面控制驱动。相同 macOS 账号的各工作台共用同版组件，独立保存启用状态和工程权限。首次使用缺失的组件时按提示安装，也可稍后导入。基础搜索仍可用。独立的外部 CuaDriver 兼容下限为 0.73.0，继续由用户管理。切换到独立驱动后需核对 CuaDriver 的辅助功能与屏幕录制权限。

**基础包信任配置。** 将环境变量 `YSS_EXTENSIONS_CONFIG` 指向构建机上的 JSON 文件绝对路径。文件含 `publicKey`（Ed25519 SPKI PEM 公钥字符串）和 `catalogUrl`（不带账号密码的 HTTPS 清单地址，离线候选可填空字符串）。每次构建只把这两个公开字段写入应用。省略环境变量会重置为空配置，基础服务仍可启动，客户端不信任任何扩展包。正式发行使用独立保管的长期签名密钥及可持续访问的版本清单，不在包中保存私钥、访问凭据或临时构建地址。

本地联调用以下命令生成一次性测试密钥和公钥配置。在同一终端执行上面的基础包构建后，再执行扩展构建。正式签名请使用发行环境提供的密钥。

```bash
test_root="$(mktemp -d)"
export YSS_EXTENSIONS_CONFIG="$test_root/desktop-extensions.json"
export YSS_EXTENSION_SIGNING_KEY="$test_root/signing.pem"
node --input-type=module <<'JS'
import { generateKeyPairSync } from 'node:crypto'
import { writeFileSync } from 'node:fs'
const { privateKey, publicKey } = generateKeyPairSync('ed25519')
writeFileSync(process.env.YSS_EXTENSION_SIGNING_KEY, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 })
writeFileSync(process.env.YSS_EXTENSIONS_CONFIG, JSON.stringify({
  publicKey: publicKey.export({ type: 'spki', format: 'pem' }), catalogUrl: ''
}))
JS
```

**扩展构建。** 在 macOS ARM64 上使用同一源码和 Node 环境，安装 `workbench-node` 的锁定依赖。将 `YSS_EXTENSION_SIGNING_KEY` 指向对应 Ed25519 私钥文件，`YSS_CUA_DRIVER_ARCHIVE` 指向 [Cua Driver 0.84.1](https://github.com/trycua/cua/releases/tag/cua-driver-rs-v0.84.1) 的官方归档。准备好归档后可直接从最后一条命令开始，输出目录须尚不存在。

```bash
version=0.84.1
archive="cua-driver-rs-${version}-darwin-universal.tar.gz"
export YSS_CUA_DRIVER_ARCHIVE="$(mktemp -d)/$archive"
curl --proto '=https' -fsSL "https://github.com/trycua/cua/releases/download/cua-driver-rs-v${version}/${archive}" -o "$YSS_CUA_DRIVER_ARCHIVE"
node workbench-node/scripts/build-desktop-extensions.mjs "$PWD/dist/extensions"
```

脚本校验官方归档摘要，完整保留驱动原签名、辅助程序和第三方声明。另行构建[本地增强检索](../workbench-node/claude-mem/README.md)，验证默认与旧版 CLS 两种检索模式。临时目录内完成两个扩展的准备、校验和签名，全部成功后再输出。基础构建不读取驱动归档，也不准备模型。GitLab 的桌面任务同样只生成基础包。

**分发与验收。** `extensions.json` 是签名清单，每个 `.yssext` 由一行签名清单项和其余的 gzip 压缩 tar 数据组成。签名覆盖组件、版本、平台、架构、最低工作台版本、文件名、压缩长度、压缩摘要及解包文件树摘要。在线安装时，将清单与两个同名版本文件放在同一 HTTPS 目录，先提供文件再更新清单。离线导入只需复制相应的 `.yssext`。两种途径均使用基础包内的公钥。切勿将临时测试私钥分发或提交。

在本机联调内网镜像时，可仅为本次桌面进程指定 `YSS_EXTENSIONS_CATALOG_URL`，指向同一公钥签署的 HTTPS 清单。该地址只覆盖下载来源，打包后的公钥仍取自签名应用。未配置来源时，设置页提供离线导入。本机管理操作由桌面主窗口代理，普通浏览器、移动端和只读会话不能提交安装操作。

同一用户的扩展位于 `~/Library/Application Support/com.ysstech.yss-workbench-extensions/`，按签名公钥指纹区分发布方。更新基础包时沿用正式扩展公钥才能复用已有安装。当前与上一可用版本的关联按工作台分别保存。修复损坏版本时重新导入同一签名内容，未能核实的旧文件保留在原位置。测试目录参数不会隔离用户级扩展、共享驱动或 macOS 系统权限。

独立核对驱动应用的 `codesign --verify --deep --strict`、`xcrun stapler validate`，在专用测试账号验证断网首次启动与授权。分别检查未装、在线安装、断网导入、损坏包和更新失败时的行为。本地候选采用临时应用签名，正式应用签名、公证和扩展签名各自核验。

### 停服维护

先核对原目录、数据库身份、备份位置和在途作业。停止对应工作台服务，保留目录锁检查。关窗或关闭浏览器未必停服，需在桌面确认常驻状态。下列命令分场景选择，在 macOS 应用资源目录中运行。路径以实际安装为准。Windows 在安装目录的 `resources` 下使用 `.\node-runtime\node.exe .\app\dist\cli.js` 和相同参数。

```sh
cd /Applications/yss-workbench.app/Contents/Resources
# 仅用于旧 Rust SQLite 的隔离副本和独立新备份目录
./node-runtime/node ./app/dist/cli.js adopt --data-dir /absolute/legacy-copy --backup-dir /absolute/rollback-copy
# 对已接管的库开启 WAL，需要独立冷备文件
./node-runtime/node ./app/dist/cli.js storage-upgrade-wal --data-dir /absolute/data --cold-backup /absolute/pre-wal.sqlite3
# 确需退回 DELETE 模式时单独执行
./node-runtime/node ./app/dist/cli.js storage-downgrade-delete --data-dir /absolute/data
```

维护失败保留原目录和备份。恢复后在桌面设置选择恢复目录，核对项目、Spec 与原轮回执。只有明确决定原样带入有待恢复的历史作业时，接管才附加 `--carry-recovery-required`。

候选按原目录的锁和数据库标识接管受支持的 SQLite。只存在原始 JSON 的工作台可先从旧入口完成 SQLite 转换，候选接管时核对并保留旧入口留下的原始 JSON 备份。已核对的备份可用相同参数重新检查。建议在独立检出里通过备份的副本演练旧版回退。已选目录缺失时，先恢复路径或在桌面菜单重新选择。新建隔离试用目录使用 `serve --initialize`，或者在桌面选择已建好的空目录。

Electron 首次启动会核对 Tauri 记住的目录及数据身份。没有选过自定义目录时，Electron、CLI 和候选 DSH 插件使用相同的本机默认目录。接入自定义目录时，CLI 使用 `--data-dir`，DSH 插件使用 `YSS_DSH_DATA_DIR` 指定同一已有目录。

CLI 和 DSH 只连接已核验的服务。开发时可独立运行 `node workbench-node/dist/cli.js serve --data-dir /absolute/test --assets /absolute/yss-cli/ui/dist --initialize`，仅使用授权的新测试目录。生产用户通过桌面启动服务。保留既有常驻偏好，插件卸载、关闭浏览器和 CLI 退出都不停止服务。

### 客户端联调

从桌面选择隔离目录后，运行 `yss workbench instances --json` 验证身份。用 `yss workbench --data-dir /absolute/test --no-open` 获取一次性链接，在桌面与浏览器核对相同记录。DSH 用相同数据目录连接，原生会话、审查及修改建议按平台和实际授权启用。工程维护需核对 Worker 的模板摘要与预览指纹。服务停止时 CLI 不启动新实例。

## 桌面发行与 CLI latest

Electron 开发候选使用 `electron-builder --publish never` 本地生成 DMG 和 ZIP。以前的 Tauri 构建及签名工作流随旧桌面源码退役，历史构建说明见 [CLI 3.25.0 桌面构建文档](https://github.com/iloveZzz/yss-cli/blob/v3.25.0/docs/desktop-build.md)。

CLI 在线升级从 `iloveZzz/yss-cli` 的 GitHub `/releases/latest` 读取正式 `v<SemVer>` 标签及 CLI 资产。以后独立发布桌面版时使用 `desktop-v<SemVer>` 标签并显式设置 `make_latest=false`，发行前后核对 CLI 的 `/releases/latest`。
