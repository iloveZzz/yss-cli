# 构建、发行包与安装

YSS CLI `4.8.2` 使用 Rust 构建，内嵌 [Template 5.35.0](https://github.com/iloveZzz/yss-spec-project-template/releases/tag/v5.35.0) 的提交 `0c334487`。本版仅发布 macOS ARM64 归档。Windows x64 请使用 [4.4.3](https://github.com/iloveZzz/yss-cli/releases/tag/v4.4.3)。新建 Backend 的默认候选配方采用 YSS `4.0.0-SNAPSHOT`、Boot `4.2.1` 和 Java `17`，支持显式版本选择。候选配方的组件快照需按目标环境核对，运行 `yss scaffold catalog --json` 可查看验证范围。实际发行产物和验证范围以 GitHub Release 为准。`scaffold frontend` 从 3.3.0 起支持，模板以构建记录中的真实来源为准。工具链为 Rust/Cargo 1.99.1，Cargo.lock 固定依赖。构建过程需要 Rust 工具链及目标平台链接工具。

CLI 编译和运行无需 Vue、Node.js、Electron、工作台归档或 SQLite。工作台由 [YSS Desktop](desktop-build.md) 独立提供。CLI 模板包含 Vue 脚手架源码，生成项目的依赖按目标工程安装。

## 本地构建

模板源必须是明确的 Git 工作树，生成器读取实际文件；支持未提交的修改和删除，记录 HEAD、工作树状态、内容摘要。源在生成过程中发生变化会拒绝本次构建；不要把旧标签指向工作树。

在 CLI 仓库根执行。下例构建 macOS ARM64。

```text
cargo run --locked --bin yss-bundle -- --source-root /absolute/yss-spec-project-template --out assets/bundle.tar.gz
cargo fmt --all -- --check
cargo clippy --locked --all-targets -- -D warnings
cargo build --locked --release --bin yss --target aarch64-apple-darwin
```

内部 `yss-bundle` 可以先编译，用户程序编译需要有效的模板 Bundle。工程维护 Worker 使用同一份 Bundle 和事务保护。CLI 构建记录中的源码摘要只覆盖 Rust 构建输入，真实 Git 提交、工作树状态和 Bundle 摘要另行记录。

## 打包

编译时将[仓库许可证](../LICENSE)计入源码摘要并嵌入程序。可用 `yss license` 核对全文。发行归档保持原有的两个文件，兼容已安装的升级器。

```text
cargo run --locked --bin yss-bundle -- package --binary target/aarch64-apple-darwin/release/yss --version 4.8.2 --target aarch64-apple-darwin --out /absolute/dist/yss_4.8.2_aarch64-apple-darwin.tar.gz
shasum -a 256 /absolute/dist/yss_4.8.2_aarch64-apple-darwin.tar.gz
```

输出父目录应存在，已有归档不会被覆盖。内部工具读取实际 ELF/Mach-O/PE 程序的专用构建记录，核对目标架构、版本、Bundle 和源码来源，不能通过参数伪造来源或执行外平台程序。压缩包只包含程序与 `release-manifest.json`；Windows 使用 ZIP。以真实归档生成统一 SHA256SUMS，完整归档和逐条载荷均校验 SHA-256、长度、路径与模式。

归档和累计解压上限均为 256 MiB，清单为 8 MiB。拒绝额外载荷、重复/别名路径、链接、设备、加密、尾随流和错误目标。对比体积时固定平台、模板摘要和打包方式，约 17 MiB 仅作估算。

## 安装和升级

首次安装由 Agent 下载、校验归档并在临时目录安全取得新程序，再使用它安装到独立目录：

```text
<已校验的新程序> upgrade --artifact /absolute/archive.tar.gz --sha256 <实测摘要> --tool-root /absolute/new-tool --dry-run --json
<已校验的新程序> upgrade --artifact /absolute/archive.tar.gz --sha256 <实测摘要> --tool-root /absolute/new-tool --json
/absolute/new-tool/yss doctor --root /absolute/new-tool --json
```

工具目录不能位于 Git 工作树内，不能兼作项目。初装仅允许显式指定新目录或空目录。现有 Go 工具目录只读拒绝，不修改旧程序或旧收据。确认新目录后，按用户的安装授权配置 PATH 或入口链接。

从 4.8.2 起，省略 `--tool-root` 时，CLI 先解析正在运行的可执行文件及其路径上的符号链接，再从实际程序所在目录读取 `.yss/tool.json`。例如 `~/.local/bin/yss` 链接到 `~/.local/share/yss-managed-cli/yss` 时，`yss upgrade --dry-run --json` 的 `result.root` 应指向 `~/.local/share/yss-managed-cli` 的绝对路径。实际升级保留链接。若真实目录缺少收据或程序与收据不符，升级停止，不会改用链接所在目录。显式传入的工具根仍须是符合原有路径限制的物理路径。

已有 Rust 安装可离线更新或运行 `yss upgrade --to <正式SemVer> --tool-root <目录>`。不允许降级；同版本且同归档、程序完整时 unchanged；同版本来源不同或受管程序已修改会拒绝。`--to` 只接受稳定版本，可带 v；本地开发包可省略 `--to`。预览不会创建目标、锁、事务材料、缓存或执行计划。

## 从 3.26.6 切换

1. 先在独立目录保留旧 CLI、安装收据和工作台备份。核对桌面端能按原目录启动或连接协议 v2 服务。需要 DSH 时安装对应的纯客户端插件，离线时按提示重连。
2. 按上文核实包、预览并升级 CLI。开发包使用离线归档，不指定 `--to`。核对 `yss version --json`、工具收据、Bundle 摘要与原工程的 `doctor`。升级不会接管业务库、删除旧缓存、停止已有服务或重派作业。
3. 用 `yss workbench instances --json` 找到目标实例。连接支持 `spec-reader` 的服务后，按[查阅命令](cli-help.md)核对主文件、条款和原始证据。独立作业仍按原请求号核对回执。原脚本可保留 `--if-running` 和 `--port 0`，移除非零端口、等待 CLI 常驻及杀进程的逻辑。无服务时在线命令返回 `NOT_READY`。停服维护见[桌面入口](desktop-build.md#停服维护)。
4. 回退先保全切换后新增的结果，再用独立旧安装和匹配备份在隔离目录核对。禁止用旧程序直接打开已改变的业务库，升级器拒绝降级。

在线默认使用 GitHub 固定仓库 `iloveZzz/yss-cli` 的公开正式 Release；`--source github|gitlab` 显式选源，不能与 `--artifact` 混用。GitHub 请求不读取或携带 GitLab 凭据，只允许已核验的同仓同版本下载地址跳转到 GitHub 资产 CDN，保留长度和摘要检查。

GitLab 次级来源固定为 `https://gitlab.yss.test:9443/yss/yss-cli`，需要显式 `YSS_GITLAB_CA_FILE` 与受限 PAT `YSS_GITLAB_TOKEN`。只信任指定 CA，保留主机校验，禁用隐式代理和自动重定向；逐跳核验同源同项目 URL 后才附令牌。在线预览仅元数据、SHA256SUMS 和 HEAD；真实下载受长度、摘要、取消及超时限制。不支持任意来源覆盖、自动跨来源回退或日常升级的 Job Token。

## 恢复

### 项目共享与本机资料

工程 Git 快照可保存完整受管资料和 `.yss/project.json`，存在生成收据 `.yss/scaffold.json` 时保留其来源；具体边界见[技能选择与所有权](skills-discovery.md)。工具收据 `.yss/tool.json` 属于独立工具安装目录，不混入项目仓。

项目的 `.yss/lock` 和 `.yss/transactions/` 是本机锁与恢复资料，新共享快照通过工程根 `.gitignore` 排除这两个路径，不整体忽略 `.yss/`。已跟踪的文件不会因新增忽略规则停止跟踪；不自动去跟踪或删除它们。已有 Frontend user-owned `.gitignore` 不由 sync 覆盖，需要按实际项目配置授权增量补足，保留定制。

共享前处理实际未完成事务，不能删除锁、事务或收据来绕过保护。新 clone 能继续诊断/同步与跨机器、跨平台恢复分别验证，不能由一次 doctor 成功推断全部成立。

### 事务恢复行为

所有已有根的更新共用安装锁和事务日志，收据最后写入。未提交事务完整预检后回滚，用户在中断后修改的未知状态会产生冲突；已提交事务不会回滚。`recover --dry-run` 只读。

迁移改变目录身份后，CLI 只读保留完整且无私有残留的 `committed` 事务。从 4.8.1 起，CLI 还会核对已完整回滚的纯新增项目安装和成功重试。两笔事务各自通过计划摘要、日志链、对象归属和清理核验后，按原根身份、操作序列、只读输入及内容清单配对。仅比较终态或文件名不能证明重试成功。

- 准备阶段取消时，已创建的目录和内容对象必须与准备顺序一致，并有逐项清理记录。
- 最后一个候选尚未发布时，须在原私有位置核实同一对象的身份、预期内容和清理结果。
- 已发布的每一项都要有逆序还原记录，包括来不及记下 `applied` 的最后一次写入。恢复可以分多次继续，重新进入回滚阶段不能代替缺失的还原记录。

配对结果随 `doctor` 和 `recover` 返回，见[迁移后的命令和结果](cli-help.md#迁移后核对历史)。检查不依赖 Git 历史，也不要求当前收据等于首次安装的旧收据。只读历史原地保留，不创建归档目录，不改写身份、阶段或收据。真实回滚和清理仍须绑定当前目录，写入前加锁并复查完整事务集合和元数据。同步继续执行文件所有权和冲突检查。

Windows 使用日志登记的候选、旧程序保留路径和发布步骤；当前进程仍可能是旧版本，磁盘目标与清理状态分别报告。旧 exe 仍被占用时可提交并报告 cleanup pending，之后执行 recover 重试清理。若中断导致主入口暂缺，使用从已核验归档取得的独立新程序执行 `recover --root <工具根>`。GitHub Windows 工作流按需执行工作台快照验证，每次发行的原生运行验证范围以其发行说明为准。

## CI 与平台证据

CI 镜像锁定 `rust:1.99.1-trixie@sha256:09027f873d45b8ecd1dc86f1fa13b7a62b875c961f017a0e331267b350430137`，摘要已从 registry 核验。保留固定 GitLab CA、`/api/v4/job` Job Token 身份核验；模板从 GitHub 固定公开仓库按完整提交读取；不向 CI 注入 PAT。

GitHub 构建默认使用 Template 提交 `0c334487cfd198493b67daf869615aa22f7e1ac2`。`docs/template-release.json` 记录正式版标签 `v5.35.0`，该标签与构建记录中的模板提交一致。GitLab 默认使用同一提交，也可通过 `YSS_TEMPLATE_COMMIT` 覆盖。两者均核对实际检出提交，构建产物记录实际模板来源。

GitHub 的 main 推送按路径触发独立工作流。按 headSha 查找匹配产物，分别核对 SHA256SUMS 和构建来源。模板重新固定时同步核对两套 CI、模板标签及对应提交，未提交的模板改动仅能用于本地候选。

| 入口 | 构建输入 | 产物 |
| --- | --- | --- |
| `rust-release.yml` | Rust、Cargo、工具链、模板固定版本 | `yss-cli-macos-arm64` |
| `dsh-plugin.yml` | 插件、共享工具栏类型、图标 | `yss-dsh-plugin` 下 ordinary 和 installation 两种 TGZ |

手动触发 `rust-release.yml` 时 `macos` 并行构建 CLI 和 DSH 插件，`cli` 或 `plugin` 仅构建对应一类。GitHub Actions 不构建可视化桌面端。GitLab 网页流水线可指定 `YSS_BUILD=cli|desktop|plugin|windows|all`。Windows 单独手动选择。CI 只构建，正式 CLI 使用 latest，桌面使用独立标签。

仅需 Windows x64 CLI 时手动选择 `windows`，下载 `yss-cli-windows-x64`。仅发布 Mac 的版本不提供 Windows 在线升级包，Windows 用户应继续使用有对应归档的版本。Windows 发行构建为指定 `--target` 的 Cargo build 设置 `RUSTFLAGS=-C target-feature=+crt-static`，静态链接 C 运行库。正式发行使用最终主分支提交的产物，仅为本次实际发布的 CLI 归档提供 SHA256SUMS。

现有 `yss-linux` 作业按 ARM64 原生主机校验。其他原生作业使用实际注册 runner 的变量 `YSS_RUNNER_LINUX_X86_64`、`YSS_RUNNER_MACOS_ARM64`、`YSS_RUNNER_MACOS_X86_64`、`YSS_RUNNER_WINDOWS_ARM64`、`YSS_RUNNER_WINDOWS_X86_64`；变量缺失意味着对应目标未验证，不代表整个矩阵完成。CI artifacts 不自动发布为正式 Release。

## 3.1.0 及此前的历史平台验证

以下记录属于 3.1.0 及此前开发阶段。当前版本的实际构建、运行及平台验证范围以对应发行记录为准。当时在 macOS ARM64 执行了项目、文件保护、恢复、离线安装和脚手架代表路径；DDD/MVC Maven 构建通过。网络使用临时 TLS 服务验证预览、身份、重定向、截断及取消。Linux ARM64 musl 在原生 ARM64 容器完成构建及 init/sync/doctor，修复了 cap-std 的 O_PATH 目录句柄无法 fsync 的问题。当时未执行 Windows 运行验证；Linux x86_64、macOS Intel、Windows ARM64 未验证。

## 历史源码快照的体积与运行实测

以下结果来自体积比较时的历史源码快照。当前版本的构建与运行结果以实际来源及对应发行记录为准。

同一 Rust 1.99.1、aarch64-apple-darwin、源码快照及 2,097,919 字节 Bundle，thin LTO、单 codegen unit、移除符号。下表为优化级别比较，时间是本机热启动中位数（version 30 次，catalog 7 次），包含进程启动；不能外推其他平台。

| opt-level | 代码段字节 | 裸程序字节 | tar.gz 字节 | version ms | catalog ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| 3 | 3,256,484 | 6,870,928 | 4,385,602 | 4.70 | 88.62 |
| s | 2,747,540 | 7,202,800 | 4,162,140 | 4.85 | 140.62 |
| z | 2,093,564 | 6,495,552 | 4,097,898 | 4.92 | 181.48 |

最终采用 `3`：catalog 用时约为 `z` 的一半，裸程序增加约 0.36 MiB，仍低于 15 MiB 目标。表中包摘要会随真实来源记录改变；最终交付包以 dist/SHA256SUMS 和对应清单为准。`cargo tree -e features` 已检查，代码段用系统 size 工具读取；未执行 cargo-bloat、machete、deny，不据此声称完成依赖安全审计。

实际宿主 macOS 27.0.1 ARM64。Mach-O 声明 minOS 11.0，未在 macOS 11 实机验证；动态依赖为系统库/Framework。Windows x64 平台原语类型检查已通过，完整 MSVC 构建由 GitHub 的 Windows runner 执行，不在 macOS 上交叉链接。

先前体积比较使用的开发包 `yss_4.0.0-dev_aarch64-apple-darwin.tar.gz`：裸程序 6,870,928 字节（6.55 MiB），压缩包 4,385,600 字节（4.18 MiB）。归档 SHA-256：`826b5c64761a8d8c00f58cffc942cd5c710218a12cc2acd5e685cb16b3ea3476`。该记录属于体积比较时的源码快照，不是当前提交的发行结果；新构建以实际清单及摘要为准。

在空 PATH 下已实际执行 help/version/catalog、init/attach/sync/skills/doctor/recover、DDD/MVC 生成、离线预览/初装/重复升级。输入和目标使用非 Git 临时目录，未调用 Go/Bun/Node/Python；涉及 Git 工作树的保护性操作仍需系统 Git，缺失时拒绝继续。Rust 程序本身不会启动解释器来完成这些流程；Maven 编译所需 JDK/Maven 环境另算。

当前桌面端的 Node 版本、Vue 构建和原生模块要求见[桌面构建说明](desktop-build.md)。
