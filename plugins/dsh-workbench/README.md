# YSS 工作台 DSH 插件

当前候选以 macOS Apple 芯片上的 DeepSeek Harness `0.2.3-alpha.4` 源码构建为宿主目标，对应提交 `da0d9842537f4ce472691d53ad9467eaa5a0b0a8`。启用后，从宿主的「YSS 工作台」入口查阅原工作台中的 Spec、正文、采用版本及历史写入记录。面板标注「仅查阅」。当前版本已采用、且 DSH 已打开对应的登记工程目录时，可在规格详情选择「在 DSH 中继续」，核对版本与检出后打开本地草稿。草稿只带入工程和规格引用，发送与工具执行保持禁用。同一工作区仍有仅在当前窗口保存的附件时，YSS 会保留原稿并暂停切换。独立 CLI 可在已采用的 Spec 下编辑指定文本文件，DSH 可查阅当时的检出、授权文件、前后内容和回执。

插件读取 Rust CLI 的 `workbench project-list`、`query`、`spec-status`、`spec-source`、`spec-checkout` 和 `spec-runs` 结果。请求经 DSH 自带的所有者鉴权与桌面 IPC 转发。工程入口可以按登记标识查看该工程的规格。工程页、Spec 详情和原生会话均能核对登记目录与当前 DSH 工作区。Rust 保留项目文件路径检查、数据目录与 SQLite 身份核验。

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

启动同一源码版本构建的 DSH Desktop。将产物解包到一个保留的本地目录，在宿主的「插件 → 添加插件」填入该目录的绝对路径，按界面提示安装与启用。源码树 CLI 的 `desktop` profile 由 Electron 管理。

```sh
mkdir -p dist/dsh-workbench-local
tar -xzf dist/dsh-plugin-yss-workbench-0.1.11.tgz -C dist/dsh-workbench-local --strip-components=1
```

插件默认使用随包的 YSS CLI 和该账号的默认工作台目录。测试或自选目录可在启动 DSH Desktop 的环境传入绝对路径 `YSS_DSH_DATA_DIR`。用外部构建排查时，可通过 `YSS_DSH_CLI` 显式指定本机 YSS 可执行文件。包内没有运行组件时可查找已安装的 CLI，完整体验要求 CLI 支持上述工作台命令。

在宿主的插件页面移除 YSS。工作台记录保存在原 YSS 数据目录中，可从原工作台查看。

## 本机编辑验证

使用隔离的 DSH profile 和脱敏工程启动原版桌面，给桌面进程设置 `YSS_DSH_LOCAL_EDIT=1`。从已采用的 Spec 打开原生草稿，在会话中选择「核对本地编辑」。输入已有 UTF-8 文本文件的相对路径及完整新内容，核对检出和前后差异，再选择「授权并写入此文件」。写入由与独立 CLI 共用的 Rust 组件办理，按原生会话和本轮请求标识查询回执。此入口只供本机验收。正常启动为「仅查阅」。

本地编辑使用用户提供的完整新内容。要验证原生模型，在同一隔离环境给桌面进程设置 `YSS_DSH_MODEL_REVIEW=1`，从原生会话的「准备只读核对」输入指令，按需选择 `.md` 或 `.txt` 文件，核对发送范围后明确发送。查看所用端点收到的实际请求和原生会话答复。只读验证提交仅使用明确核对的文本，附带日志和工具行为在目标适配器上验证。

提交断开时选择「核对原轮回执」。如果核实未受理，旧请求随后到达也会被拒绝。运行中可请求停止，再按原轮查到停止或已完成的实际结果。在原生会话中选择「执行回执」可查看该会话发起的历史编辑，以及正常完成的原生只读核对及其零写入回执。

## 恢复旧工作台

打开「恢复旧工作台」可核对原数据目录、在途或中断作业、旧队列状态和桌面 Pi 草稿的编辑器标识。需要恢复队列时，先在原工作台核对原请求，再由用户明确继续。旧桌面无法打开时，可用独立 CLI 取回同一数据目录下已保存的桌面 Pi 草稿。Bot 草稿在旧工作台的原助手及原会话查阅。[本地取回命令](../../docs/cli-help.md)

## 当前实测

- `0.1.4` 在 `0.2.3-alpha.4` 源码构建的 macOS Desktop 上通过宿主插件管理器安装。在脱敏工程授权写入后丢弃响应，冷启动后由插件和独立 CLI 读回同一轮、差异和唯一回执。随后归档原会话，采用新版本并打开同名工作区，仍能定位旧回执和原检出。
- `0.1.5` 在同一源码宿主上用两个真实原生请求验证附件移除和显式选入。两份发送到本地测试端点的请求均排除旧草稿原文、工具声明和会话日志，第二份请求含选入的文本。端点返回模拟模型答复。当前附件入口是本机文件选择，原稿中的临时附件仍保留在原会话。编辑试点以主规格的组合验收为准。
- `0.1.6` 在同一宿主复验了原稿的文本和临时附件在切换会话后保留。两次实际模型请求只含该轮明确指令及选入的文本，包含宿主的模型选项与插件版本信息。另使用隔离文件实测旧请求未受理后的拒绝，以及文件替换后请求停止、事务回滚和独立 CLI 读回停止回执。

此前在 macOS Apple 芯片的 DSH Desktop `0.2.2-rc.5` 和插件 `0.1.2` 上，隔离验证覆盖旧附件留在原稿、取消、独立草稿切换及重开读回。对照会话通过宿主向本地测试模型端点发出请求，捕获到会话日志字段。YSS 草稿的送测请求进入宿主原生队列后在模型请求前被拦住。源码候选按当前目标版本重新验收。附件选择后的真实模型请求、官方签名安装包的自带组件与升级均需分别验证。[主规格](../../docs/spec/2026-12-05-dsh-workbench-integration/2026-12-05-dsh-workbench-integration-spec.md)
