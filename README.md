# YSS CLI

YSS CLI 是独立的 Rust 工程工具，可安装项目模板、同步技能、生成 Java / Vue 工程、更新自身、离线扫描 Spec，并作为本机工作台及团队服务的命令行客户端。工程命令不需要安装 Node.js 或桌面端。

当前源码版本为 Rust `4.4.0`。内嵌 Bundle 支持 `spec`、`backend`、`frontend`、`test`、`deploy`、`maintain`、`review` 七种 Profile，均可选择 `project` 或 `skills` 安装范围。默认仅发行 macOS ARM64，Windows x86_64 按需构建，已安装程序支持的类型可查 `yss init --help`，发行产物以 GitHub Release 为准。旧 Go 安装请使用新目录安装 Rust 版本。

[YSS Desktop](docs/desktop-build.md) 独立安装，随包提供 Node.js、工作台服务和 Vue UI。桌面、浏览器、DSH 插件与 CLI 通过同一个已核验实例访问个人数据。基础工作台独立运行，工程维护按需调用本机兼容的 CLI。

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
cargo run --locked --bin yss-bundle -- --source-root /absolute/template --out assets/bundle.tar.gz
cargo build --locked --release --bin yss
```

工具链锁定在 `rust-toolchain.toml`。先从实际模板来源生成 Bundle。用户程序只内嵌模板和技能，内部打包工具 `yss-bundle` 不分发。

- [命令与输出](docs/cli-help.md)
- [构建、发行包与安装](docs/build-install.md)
- [格式与平台范围](docs/compatibility.md)
- [技能选择与所有权](docs/skills-discovery.md)
- [Java / Frontend 脚手架](docs/scaffold.md)

CLI 构建只读 Rust 源码和模板 Bundle。UI、桌面服务和 [DSH 插件](plugins/dsh-workbench/README.md) 具有独立的构建与更新入口。

## 近期版本

`4.4.0` 内嵌 Template `5.31.0`，支持用 `--into-empty` 在独立空目录生成 Java 和 Vue 工程，支持离线记录 Spec 批准决定。前端和测试工程默认安装原型复核技能。

`4.3.0` 内嵌 Template `5.30.0`，新增 OpenUI 业务原型技能，支持声明式字段改稿。

`4.2.0` 内嵌 Template `5.29.0`，工程技能目录支持读取技能声明的 Markdown 参考资料。

`4.1.0` 内嵌 Template `5.28.0`，更新已确认范围内的规格维护与研发接续技能。桌面工作台独立构建和安装。

`4.0.0` 内嵌 Template `5.27.0`，从 CLI 移除工作台运行时和旧 Rust 服务。由 3.26.6 升级时，请先阅读[迁移说明](docs/build-install.md#从-3266-切换)。

`3.26.6` 内嵌 Template `5.26.6`。工作台新增频道协调员和依赖编排、OpenCode ACP 运行时，改进记忆检索、浏览器协作和报告展示。

`3.26.5` 内嵌 Template `5.26.5`。工作台完善 Bot 话题导航、长会话恢复、记忆隔离和 MiniMax Code 配置，支持独立工作树并行委派，模板新增工作台实时调试技能。

[发布说明与安装包](docs/releases/README.md)

## 个人 Spec 工作台

先启动 YSS Desktop 并选择原数据目录。`yss workbench` 打开一次性链接后退出，`--no-open` 只显示链接。服务离线时可运行 `yss workbench local-scan --root . --json`。旧 Rust SQLite 由[桌面随包维护组件](docs/desktop-build.md#停服维护)接管。

工作台提供自动生命周期汇总、主 Spec 登记、关联文档与原型阅读、草稿问题提醒、答复与延期、Agent 回写及范围版本确认。三个 Profile 均可取得所需设计模板。来源声明与个人工作标记分别保存，草稿始终可阅读。

```text
yss workbench
yss workbench --no-open
yss workbench snapshot --json
yss workbench register --root /absolute/project --source docs/spec/users/spec.md --json
```

工程详情和“设置”提供工程维护，“项目”页可导入原仓库地图并绑定本机工程。在 macOS ARM64 和 Windows x64 上，可从 Spec 详情使用本机 Pi 在所选原工程运行。Pi 版本用于诊断，运行前检查实际可用性，并可按需测试模型连接。支持本机直接执行时，普通手动运行默认允许编辑主工程和在本机运行命令，本轮权限可在发送前调整。文件写入立即生效，可在执行详情审阅变化、答复问题、停止或续接。历史隔离成果仍可逐文件接收。

问题答复保存后显示待回写，可复制要求或授权 Pi 在原工程更新规格与原型。支持草稿的表单显示本机保存与冲突恢复入口，新确认版本保存正文与资源快照，旧确认缺少正文时明确提示。设置页可在线备份个人数据，并恢复到新的或空的个人数据目录。关闭浏览器、退出 CLI 或 DSH 不影响服务和活动作业。工作台说明列出完整操作与旧版离线备份的适用步骤。[工作台说明](docs/workbench.md)

当前源码使用 `workbench.sqlite3` 保存个人数据。尚处于旧 JSON v1/v2/v3 的目录先使用兼容的旧版 CLI 转为 SQLite，再由新版工作台显式接管。工作台接管及 WAL 升级均应保留独立备份。
