# YSS CLI

YSS CLI 是独立的 Rust 工程工具，可安装项目模板、同步技能、生成 Java / Vue 工程、更新自身、离线扫描 Spec，并作为本机工作台及团队服务的命令行客户端。工程命令不需要安装 Node.js 或桌面端。

除另有许可声明外，本仓库的原创内容采用 [MIT + NO CLAUDE 许可证（MITNC-1.0）](LICENSE)。协议第 2 条将 Anthropic 及条款定义的其他主体排除在授权范围之外。第三方内容和单独授权的组件沿用各自的许可。使用本版源码构建的程序可通过 `yss license` 离线查看全文。

当前源码版本见 [Cargo.toml](Cargo.toml)。内嵌 Bundle 支持 `spec`、`backend`、`frontend`、`test`、`deploy`、`maintain`、`review` 七种 Profile，均可选择 `project` 或 `skills` 安装范围。默认仅发行 macOS ARM64，Windows x86_64 按需构建，已安装程序支持的类型可查 `yss init --help`，发行产物以 GitHub Release 为准。旧 Go 安装请使用新目录安装 Rust 版本。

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

初始化、已有项目接入、技能、脚手架、升级及参数示例见[命令与输出](docs/cli-help.md)。写命令直接执行，`--dry-run` 只预览，不创建根目录、锁、缓存或保存计划。未知文件不接管，即使内容相同。受管文件本地修改与来源修改冲突时整次拒绝。事务中断后先用 `recover --dry-run` 核对，已提交事务只重试安全清理。复制过项目时，可按[迁移后的历史核对说明](docs/cli-help.md#迁移后核对历史)区分只读记录和待恢复事务。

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

`4.8.2` 修复通过符号链接运行 `yss upgrade` 时找不到安装收据的问题。在线和离线升级会定位真实安装目录并保留入口链接，显式指定的 `--tool-root` 优先。可用 `yss upgrade --dry-run --json` 核对 `result.root`。本版沿用 Template 5.35.0，提供 macOS ARM64 归档。见[升级说明](docs/cli-help.md#更新-cli诊断和恢复)。

`4.8.1` 修复项目迁移后历史事务阻塞同步的问题。对于已完整回滚的纯新增项目安装，`doctor` 和 `recover` 在确认同一原根、同一计划的重试已提交且私有材料已清理后，[只读保留配对历史](docs/cli-help.md#迁移后核对历史)。证据不全时继续阻止写入。本版沿用 Template 5.35.0，提供 macOS ARM64 归档。

`4.8.0` 配套 [Template 5.35.0](https://github.com/iloveZzz/yss-spec-project-template/releases/tag/v5.35.0)，固定提交 `0c334487`。离线扫描补充来源资源校验。配套工作台可查看模板和助手来源差异、恢复工程操作进度、定位未识别的验收编号与残缺关联，并按需选测、复验和记录体验。本版提供 macOS ARM64 归档。已安装的项目可用 `yss sync --dry-run` 预览变化。

`4.7.0` 配套 [Template 5.34.0](https://github.com/iloveZzz/yss-spec-project-template/releases/tag/v5.34.0)，固定提交 `74f24d66`。规格可按原验收编号追溯拆分后的条件。联调技能新增可选的工程实测索引工具，支持按构建依赖和运行记录核对已有实测。验收看板随工作台独立分发。此版提供 macOS ARM64 安装包，Windows x64 请继续使用 [4.4.3](https://github.com/iloveZzz/yss-cli/releases/tag/v4.4.3)。

`4.6.0` 配套 [Template 5.33.1](https://github.com/iloveZzz/yss-spec-project-template/releases/tag/v5.33.1)，固定提交 `dc484c36`。更新七类工程的 `AGENTS.md`、技能说明与按需引用，补齐选装依赖。规格与验收指引按需求组织可单独核实的结果。默认技能及可用范围保持不变。此版提供 macOS ARM64 安装包，Windows x64 请继续使用 [4.4.3](https://github.com/iloveZzz/yss-cli/releases/tag/v4.4.3)。

`4.5.0` 配套 [Template 5.32.0](https://github.com/iloveZzz/yss-spec-project-template/releases/tag/v5.32.0)，固定提交 `d65c2025`。工程同步和诊断支持工作台的 `.yss/spec-evidence` 交付证据目录，保留原文件。此版提供 macOS ARM64 安装包，Windows x64 请继续使用 [4.4.3](https://github.com/iloveZzz/yss-cli/releases/tag/v4.4.3)。

`4.4.5` 内嵌 Template 提交 `2102deb9`。Spec 模板在每项需求下列出验收条件，支持多项需求共享验收场景。离线扫描兼容新旧格式，改进静态原型识别，重复引用的同一路径只计一次容量。本版仅提供 macOS ARM64 安装包，Windows x64 请继续使用 [4.4.3](https://github.com/iloveZzz/yss-cli/releases/tag/v4.4.3)。

`4.4.4` 内嵌 Template 提交 `d40d5836`。`code-review` 补充合并基点、未跟踪文件和贡献指南的核对步骤。`tdd` 补充按实际依赖版本核对测试替身行为的要求。本版仅提供 macOS ARM64 安装包，Windows x64 请继续使用 [4.4.3](https://github.com/iloveZzz/yss-cli/releases/tag/v4.4.3)。

`4.4.3` 内嵌 Template 提交 `2bc88d5c`，更新 `setup-yss-harness` 双平台安装与同步指引。Java 脚手架默认候选配方采用 Spring Boot `4.2.1` 和 Java `17`。新建 Vue 工程使用 Vue `3.5.48` 和 pnpm `10.34.10`。既有应用沿用自身依赖。

`4.4.2` 内嵌 Template 提交 `136dac32`。新建 Vue 工程默认采用 Grok 浅色主题，支持切换强调色和主题效果。同步更新 OpenUI、A2UI、原型复核技能及 CLI 安装升级指引。

`4.4.1` 内嵌 Template 提交 `0f04b269`。新增 `yss scaffold ddd7` 生成带 ACL 模块的七模块工程，新增 `yss license` 离线查阅许可证。工作台命令调整为按规格原文、需求与验收及 Playbook 查阅，旧版进度及生命周期命令已移除。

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

工作台按“规格”“需求与验收”“Playbook”查阅个人及获准的团队原件和依据。主规格按授权同步。原文保留原始业务决定，缺少信息时在原会话澄清。

```text
yss workbench
yss workbench --no-open
yss workbench snapshot --json
yss workbench register --root /absolute/project --source docs/spec/users/spec.md --json
```

工程详情和“设置”提供工程维护。产品 Home 可导入原仓库地图并绑定本机工程。独立作业沿原入口核对实际授权、检出、变更和回执。

设置页可备份个人数据，并恢复到新的或空的个人数据目录。关闭浏览器、退出 CLI 或 DSH 不影响服务和活动作业。见[工作台说明](docs/workbench.md)。

当前源码使用 `workbench.sqlite3` 保存个人数据。尚处于旧 JSON v1/v2/v3 的目录先使用兼容的旧版 CLI 转为 SQLite，再由新版工作台显式接管。工作台接管及 WAL 升级均应保留独立备份。
