# YSS CLI

YSS 使用 Rust 安装项目模板、按需补装 Skills、生成 Java / Vue 空骨架和更新自身。CLI 命令与工作台界面由单个 `yss`（Windows 为 `yss.exe`）提供，无需 Go、Bun、Node 或 Python；当前源码的 Pi Agent 作业另需本机 Pi 及其运行环境，由工作台探测实际可用性。处理 Git 工作树时需要 Git；生成 Java 工程不执行 Maven，实际构建需要对应 JDK。

当前源码版本为 Rust `3.26.3`。内嵌 Bundle 支持 `spec`、`backend`、`frontend`、`test`、`deploy`、`maintain`、`review` 七种 Profile，均可选择 `project` 或 `skills` 安装范围。发行目标为 macOS ARM64 与 Windows x86_64，已安装程序支持的类型可查 `yss init --help`，发行产物以 GitHub Release 为准。旧 Go 安装请使用新目录安装 Rust 版本。

独立 Electron 桌面应用位于 `workbench-node/`，与 CLI 分别安装，并通过随包的 Node.js 启动工作台服务。候选的签名、公证及平台验证以实际产物为准。[桌面应用构建与发行](docs/desktop-build.md)

## 快速开始

先查看当前程序版本、命令和初始化参数。新项目使用 `init`，已有工程使用 `attach`；先加 `--dry-run` 预览，确认后去掉该参数执行。

```text
yss version
yss --help
yss help init
yss init --root ./my-project --profile spec --dry-run
yss init --root ./my-project --profile spec
yss skills list --root ./my-project
yss sync --root ./my-project --dry-run
```

初始化、已有项目接入、技能、脚手架、升级及参数示例见[命令与输出](docs/cli-help.md)。写命令直接执行；`--dry-run` 只预览，不创建根目录、锁、缓存或保存计划。未知文件不接管，即使内容相同；受管文件本地修改与来源修改冲突时整次拒绝。事务中断后先 `recover`，已提交事务只重试安全清理。

```text
pnpm --dir workbench-node install --frozen-lockfile --ignore-scripts
pnpm --dir ui install --frozen-lockfile
pnpm --dir ui typecheck
pnpm --dir ui lint
pnpm --dir ui build
cargo run --locked --bin yss-bundle -- --source-root /absolute/template --out assets/bundle.tar.gz
cargo run --locked --bin yss-bundle -- workbench-runtime --source-root /absolute/workbench-staging --out /absolute/workbench-runtime.tar.gz
YSS_WORKBENCH_NODE_ARCHIVE=/absolute/workbench-runtime.tar.gz cargo build --locked --release --bin yss
```

Rust 工具链锁定在 `rust-toolchain.toml`。Bundle 来自实际模板内容并随程序内嵌，必须先生成。发行构建还需要暂存本机工作台组件。只分发用户程序，内部 `yss-bundle` 用于构建和打包。

- [命令与输出](docs/cli-help.md)
- [构建、发行包与安装](docs/build-install.md)
- [格式与平台范围](docs/compatibility.md)
- [技能选择与所有权](docs/skills-discovery.md)
- [Java / Frontend 脚手架](docs/scaffold.md)

源码构建工作台资源需要 Node 24（^24.14.1）和 pnpm 10.15.0；浏览器界面内嵌到用户程序，Pi 作业使用本机 Pi 的运行环境。内部 `yss-bundle` 可在没有 `ui/dist` 时构建；`yss` 和 `cargo clippy --all-targets` 必须先构建 UI。

## 最近两个版本

`3.26.3` 内嵌 Template `5.26.3`。新增独立代码审查（`review`）工程 Profile、工作台默认只读审查助手与受控只读 OCR 工具链（`ocr_health`/`ocr_delegate_preview`/`ocr_delegate_rule`/`ocr_git_diff`/`ocr_review`），落地 `mr_watcher` 待审批 MR 审查草稿与防盲发审批外发闭环，并重构 Spec 详情页头与规则验收主从双栏、修复嵌套弹窗死锁与旧版 `botDelivery` 兼容读校验。

`3.26.2` 内嵌 Template `5.26.2`。工作台新增跨 Bot 委派编排、调用树抽屉与完整授权链路，落地 OpenUI 智能视图与全仓紧凑下拉框、多模态图片与受控 Word/XLSX/CSV 工具、深度 DDD 模块化架构门禁，并优化 CUA 浏览器附着与全局辅助入口交互。

[发布说明与安装包](docs/releases/README.md)

## 个人 Spec 工作台

已有 Rust 工作台 SQLite 数据须在停服后通过 `workbench adopt` 显式接管和备份。

工作台提供自动生命周期汇总、主 Spec 登记、关联文档与原型阅读、草稿问题提醒、答复与延期、Agent 回写及范围版本确认。三个 Profile 均可取得所需设计模板。来源声明与个人工作标记分别保存，草稿始终可阅读。

```text
yss workbench
yss workbench --no-open
yss workbench snapshot --json
yss workbench register --root /absolute/project --source docs/spec/users/spec.md --json
```

工程详情和“设置”提供工程维护，“项目”页可导入原仓库地图并绑定本机工程。在 macOS ARM64 和 Windows x64 上，可从 Spec 详情使用本机 Pi 在所选原工程运行。Pi 版本用于诊断，运行前检查实际可用性，并可按需测试模型连接。支持本机直接执行时，普通手动运行默认允许编辑主工程和在本机运行命令，本轮权限可在发送前调整。文件写入立即生效，可在执行详情审阅变化、答复问题、停止或续接。历史隔离成果仍可逐文件接收。

问题答复保存后显示待回写，可复制要求或授权 Pi 在原工程更新规格与原型。支持草稿的表单显示本机保存与冲突恢复入口，新确认版本保存正文与资源快照，旧确认缺少正文时明确提示。设置页可在线备份个人数据，并恢复到新的或空的个人数据目录。关闭浏览器后作业继续，退出 CLI 会中断活动作业。工作台说明列出完整操作与旧版离线备份的适用步骤。[工作台说明](docs/workbench.md)

当前源码使用 `workbench.sqlite3` 保存个人数据。尚处于旧 JSON v1/v2/v3 的目录先使用兼容的旧版 CLI 转为 SQLite，再由新版工作台显式接管。工作台接管及 WAL 升级均应保留独立备份。
