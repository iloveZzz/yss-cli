# YSS 工作台 DSH 插件

当前候选以本机指定的 DeepSeek Harness `0.2.3-alpha.4` 源码构建为宿主，对应提交 `da0d9842537f4ce472691d53ad9467eaa5a0b0a8`。在 DSH 左侧选择「YSS 工作台」，主面板直接显示现有 Vue 首页及 YSS 菜单，并在面板顶部提供与当前页面联动的返回按钮及主/次操作工具栏（窄宽时自动收纳至溢出菜单）。筛选列表、Spec 详情、工程管理、Bot 工程任务和执行记录沿用 YSS 的数据和页面，并在同一面板内打开。若旧服务暂时无法建立连接，在原入口处理在途工作并退出旧服务，再在插件中选择「重新连接」。

从规格页选择「在 DSH 中继续」，在插件中核对登记工程、检出和采用版本后打开原生草稿。草稿带入必要的规格和工程引用。原会话存在仅在本窗口保存的附件时，插件保留原稿并暂停切换。原生会话的「返回关联 Spec」将原记录打开在主面板，可从规格页的「执行回执」查询历史和打开原会话。独立 CLI 使用同一数据目录读取相同回执。DSH 重开时，先核实并接回该数据目录原有的 Rust 服务，原进程在关闭宿主窗口后继续处理既有本机任务。

## 本地构建和打包

在仓库根目录构建本机 YSS CLI。前端及模板 Bundle 准备方式见[构建与安装](../../docs/build-install.md)。

```sh
cargo build --locked --release --bin yss
pnpm --dir plugins/dsh-workbench install --frozen-lockfile
pnpm --dir plugins/dsh-workbench run typecheck
pnpm --dir plugins/dsh-workbench run build
mkdir -p plugins/dsh-workbench/bin/darwin-arm64
cp target/release/yss plugins/dsh-workbench/bin/darwin-arm64/yss
mkdir -p dist
pnpm --dir plugins/dsh-workbench pack --pack-destination "$PWD/dist"
```

## 试点包安装与升级

首版使用 DSH `0.2.3-alpha.4` 的本地源码宿主和 YSS `0.1.33` 普通插件。在受邀的 Apple 芯片 Mac 上按 AC-12 核对安装、升级、旧入口恢复和编辑能力。试点包默认「仅查阅」。编辑验收期间由维护者在隔离的 DSH 进程中开启本机编辑能力。只有该宿主与插件组合的四项实证齐全，才为相同组合的受邀用户开放编辑（本地试点包、校验值与现场说明存放在本机构建产物目录 `dist/dsh-macos-mvp-0.1.33/README.md`，不纳入仓库跟踪）。

使用上述源码版本构建的 macOS Apple 芯片 DSH Desktop。在「插件 → 添加插件」填入本地试点包的 `.tgz` 绝对路径，按界面提示安装并启用「YSS 工作台」。DSH 会把包装入自己的 profile。已归档的 `0.1.33` 试点包从会话中的「打开现有 YSS 工作台」进入，含主面板的后续候选从 DSH 左侧「YSS 工作台」直接进入。默认的「YSS · 仅查阅」入口允许核对规格和历史回执。

从旧试点包升级时，先在「执行回执」核对在途操作，再从插件管理器卸载旧插件，添加新版本的压缩包。按界面提示重开 DSH，从原 Spec 查回原轮和回执。保留原工作台数据目录与旧桌面恢复入口。

`0.1.29 → 0.1.33` 已在指定的 Apple 芯片源码宿主上按上述方式实测。两个版本都从本地压缩包安装并启用，分别移走下载件后冷重开。新版从 DSH 自身 profile 运行，默认显示「仅查阅」，原规格和回执可读。受邀设备上依照主规格核对同一宿主与插件组合的编辑能力（升级证据记录于本机产物 `dist/dsh-macos-local-0.1.33/pilot-tarball-upgrade-evidence.json`，不纳入仓库跟踪）。

需要调试本地解包产物时，也可以把插件解包到长期保留的目录，在「添加插件」填写目录的绝对路径。

```sh
mkdir -p dist/dsh-workbench-local
plugin_version="$(node -p 'require("./plugins/dsh-workbench/package.json").version')"
tar -xzf "dist/dsh-plugin-yss-workbench-$plugin_version.tgz" -C dist/dsh-workbench-local --strip-components=1
```

插件默认使用随包的 YSS CLI 和该账号的默认工作台目录。测试或自选目录可在启动 DSH Desktop 的环境传入绝对路径 `YSS_DSH_DATA_DIR`。用外部构建排查时，可通过 `YSS_DSH_CLI` 显式指定本机 YSS 可执行文件。验证 Node.js 统一内核候选时，可传入绝对路径 `YSS_DSH_NODE_RUNTIME_ROOT` 指向构建好的 `workbench-node` 目录；团队轮次在「规格管理 → Spec 详情 → 生命周期」接续。项目授权允许上报时，可从此保存报告和核对回执。逐项签收、退回和其他团队决定在 Electron 或浏览器办理。团队连接方式见[团队 Spec 生命周期](../../docs/workbench.md#团队-spec-生命周期)。包内没有运行组件时可查找已安装的 CLI，完整体验要求 CLI 支持上述工作台命令。

在宿主的插件页面移除 YSS。工作台记录保存在原 YSS 数据目录中，可从原工作台查看。

## 为 DSH 安装包准备 YSS

按上节准备 macOS Apple 芯片的 YSS CLI 后，在仓库根执行以下命令。产物供 DSH 的打包端添加到安装包，普通试点继续使用上节的插件安装方式。

```sh
bundle_dir="$(mktemp -d)"
pnpm --dir plugins/dsh-workbench run build --installation "$bundle_dir/yss-workbench"
npm pack "$bundle_dir/yss-workbench" --pack-destination "$bundle_dir" --offline --ignore-scripts
```

包保留原 bundle 名称和工作台入口标识，在 bundle 中声明并携带独立的 `dsh-plugin-yss-workbench-runtime`。宿主按随包 bundle 声明加载该模块，已启用试点用户可保留原插件来源和配置。包提供工作台原图标和中、英文显示元信息，供 DSH 插件管理器读取。

初次安装后的启用入口由 DSH 发行方登记。该版本在 `OPTIONAL_BUNDLES` 登记随包可选插件，并通过宿主运行时依赖携带插件。默认 profile 不预选 YSS。打包时将该模块的本机二进制放入 `app.asar.unpacked`，随应用签名和升级。当前候选在 macOS Apple 芯片上从安装包内加载时，用户启用后可直接使用原生核对及修改建议，无需设置环境变量。普通本地安装沿用默认仅查阅。

## 本机编辑验证

使用隔离的 DSH profile 和脱敏工程启动本机源码构建，给桌面进程设置 `YSS_DSH_LOCAL_EDIT=1` 与 `YSS_DSH_MODEL_REVIEW=1`。从当前采用的 Spec 打开原生草稿，点击会话内的「YSS」并选择「准备修改建议」，指定已有 UTF-8 文件和本轮指令。核对将发送的文本后再明确发送。DSH 返回建议后核对原轮状态，打开对应差异。明确确认后，写入由与独立 CLI 共用的 Rust 组件办理。默认关闭面向试点的原生模型和文件编辑入口，原生会话入口标为「YSS · 仅查阅」。

从「准备只读核对」可以输入单独的指令，按需选择 `.md` 或 `.txt` 文件，核对发送范围后明确发送。查看所用端点收到的实际请求和原生会话答复。附带日志和工具行为按目标适配器核对。

提交断开时选择「核对原轮回执」。如果核实未受理，旧请求随后到达也会被拒绝。运行中可请求停止，再按原轮查到停止或已完成的实际结果。在原生会话中选择「执行回执」可查看该会话发起的历史编辑，以及正常完成的原生只读核对及其零写入回执。

## 当前实测

- `0.1.33` 及后续主面板候选在 `0.2.3-alpha.4` 源码构建的 macOS Apple 芯片 Desktop 上完成主面板直达首页、顶部工具栏联动、Bot 工程交付隔离工作区（AC-13）及 `0.1.29 → 0.1.33` 升级恢复（AC-15、AC-16）验证；完整实测记录见 [Bot 工程协作规格](../../docs/spec/2026-12-06-bot-spec-delivery/2026-12-06-bot-spec-delivery-spec.md#实测结果)。
- `0.1.4` 在 `0.2.3-alpha.4` 源码构建的 macOS Desktop 上通过宿主插件管理器安装。在脱敏工程授权写入后丢弃响应，冷启动后由插件和独立 CLI 读回同一轮、差异和唯一回执。随后归档原会话，采用新版本并打开同名工作区，仍能定位旧回执和原检出。
- `0.1.5` 在同一源码宿主上用两个真实原生请求验证附件移除和显式选入。两份发送到本地测试端点的请求均排除旧草稿原文、工具声明和会话日志，第二份请求含选入的文本。端点返回模拟模型答复。当前附件入口是本机文件选择，原稿中的临时附件仍保留在原会话。编辑试点以主规格的组合验收为准。
- `0.1.6` 在同一宿主复验了原稿的文本和临时附件在切换会话后保留。两次实际模型请求只含该轮明确指令及选入的文本，包含宿主的模型选项与插件版本信息。另使用隔离文件实测旧请求未受理后的拒绝，以及文件替换后请求停止、事务回滚和独立 CLI 读回停止回执。

此前在 macOS Apple 芯片的 DSH Desktop `0.2.2-rc.5` 和插件 `0.1.2` 上，隔离验证覆盖旧附件留在原稿、取消、独立草稿切换及重开读回。对照会话通过宿主向本地测试模型端点发出请求，捕获到会话日志字段。YSS 草稿的送测请求进入宿主原生队列后在模型请求前被拦住。源码候选按当前目标版本重新验收。附件选择后的真实模型请求、官方签名安装包的自带组件与升级均需分别验证。[主规格](../../docs/spec/2026-12-05-dsh-workbench-integration/2026-12-05-dsh-workbench-integration-spec.md)
