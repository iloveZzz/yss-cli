# YSS CLI 使用与命令参考

本指南适用于 Rust YSS CLI `4.3.0` 源码。先运行 `yss version` 和 `yss --help`，以实际命令、参数和内嵌模板为准。[发布说明与安装包](releases/README.md)

## 选择操作

| 场景 | 命令 | 目标 |
| --- | --- | --- |
| 新建项目 | `init` | 不存在的目录或空目录 |
| 接入已有工程 | `attach` | 尚未接入 YSS 的已有目录 |
| 更新项目内资源 | `sync` | 已接入 YSS 的项目 |
| 查看或补装技能 | `skills list` / `skills ensure` | 已接入 YSS 的项目 |
| 新建 Java 后端骨架 | `scaffold catalog` / `scaffold ddd` / `scaffold mvc` | 新目录，或显式 `--into-empty` 指定的独立空目录 |
| 新建 Vue 前端骨架 | `scaffold frontend` | 已有父目录下的新目录，或显式 `--into-empty` 指定的独立空目录 |
| 排查差异或恢复 | `doctor` / `recover` | 受管项目目录或 CLI 工具目录 |
| 本机 Spec 与工程工作台 | `workbench` / `workbench instances` | 个人数据、查看运行中工作台实例、工程维护与历史成果接收 |
| 查询 Spec 与生命周期 | `workbench snapshot` / `query --entity spec` / `lifecycle` / `lifecycle-status` | 已纳管 Spec 记录（支持 `--root` 与单 Spec `--source` 寻址） |
| 核实单个 Spec 状态与下一步建议 | `workbench spec-status` / `recommend-status` / `request` | 登记来源、内容确认、有效/个人双视图、推荐动作与续办包 |
| 记录已获授权的仓库决定 | `workbench local-decide` | 工作台离线或工程未接入时，按已核实版本保存整稿、条款或单题决定 |
| 纯离线扫描本地 Spec 与账本 | `workbench local-scan` | 无需运行工作台的本地 `docs/spec/**` 元数据与 `.yss/spec-ledger/` 核对 |
| 刷新登记与推进个人客观进度 | `workbench register --refresh-only` / `spec-advance` | 刷新已登记标题与材料、更新单机个人阶段/状态/下一步 |
| 记录已明确的内容确认与问题答复 | `workbench confirm-content` / `respond` / `ledger-export` / `ledger-retry` | 用户明确决定后的版本确认、答复落盘与账本重试 |
| 查询和上报团队轮次 | `workbench team` | 按项目授权查询、保存报告及核对实际受理 |
| 只读查看远程工单关联 | `workbench lifecycle-issue` | 只读核对已登记 Spec 关联的共享轮次/工单状态 |
| 只读查看自驱队列、Mandate、验证凭据与分诊 | `workbench queue` / `mandates` / `mandate` / `verifier-capability` / `verifier-credential` / `delivery` / `delivery-frozen` / `triage` | Node.js 工作台运行时只读诊断 |
| 更新 CLI 本身 | `upgrade` | CLI 工具目录，与项目同步分开执行 |

`yss help <命令>` 或 `yss <命令> --help` 查看命令帮助，例如 `yss skills ensure --help`。确认子命令帮助列出 `--dry-run` 后，可加该参数预览。查看结果后去掉该参数执行。预览不创建目标、锁或可保存的执行计划。在线升级预览仍会访问发行信息。使用独立的 `yss version --json` 核对正在运行的程序及内嵌 Bundle。

## 初始化或接入项目

首次使用先确定两个选项：

| 选项 | 值 | 内容 |
| --- | --- | --- |
| `--profile` | `spec` | 业务规格、产品设计与产品 Home 工程会话入口 |
| `--profile` | `backend` | Java 后端研发 |
| `--profile` | `frontend` | Vue 3 前端研发 |
| `--profile` | `test` / `deploy` / `maintain` | 跨仓测试验收、指定环境发布、服务运行维护 |
| `--profile` | `review` | 代码审查专项工程（集成 `code-review` 与 `open-code-review*`，`project` 模式生成 `user-owned` `.opencodereview/rule.json`） |
| `--installation` | `project` | 技能与必要项目资料；新安装默认值 |
| `--installation` | `skills` | 技能、宿主入口及必要引用资源；仍属于项目内安装，不是全局安装 |

初始化新项目：

```sh
yss init --root ./my-spec --profile spec --dry-run
yss init --root ./my-spec --profile spec
```

`init` 的目标必须不存在或为空；目标不存在时，其父目录必须已经存在。接入普通已有项目改用 `attach`，例如：

```sh
yss attach --root ./existing-service --profile backend --installation skills --dry-run
yss attach --root ./existing-service --profile backend --installation skills
```

已有 YSS 安装不能再次 `init` 或 `attach`；改用 `sync`。未知文件不会自动接管，遇到冲突应查看诊断并保留用户文件。

这些命令负责安装文件与技能，完整工程接入由 Agent 按已安装的 `setup-yss-harness/references/project-onboarding.md` 协同完成。仅安装、升级 CLI 或补装技能，不自动初始化 Git、配置远程或设置 Issue tracker，也不能把安装成功报告成工程协作已就绪。

用户要求完整工程初始化或接入时，依次核实以下事项；已有信息与有效配置直接复用：

1. 检查真实 Git 根、worktree/submodule、当前改动和 fetch/push remote。目标目录没有 `.git` 不代表不属于父仓；monorepo 子工程不另建嵌套仓。
2. 已知远程先核实项目身份、访问情况与是否已有内容。非空远程先复用 checkout 或按请求 clone，再 attach/sync；访问失败不能按空仓生成。新的独立空工程可先 init，或先 scaffold 再 attach，然后按授权建立本地仓；已有本地仓直接复用。先执行 `git init` 会让目录不再满足 init 的空目录要求。若要生成源码，核验独立空仓后可用 `scaffold … --into-empty`，只需接入资料时使用 attach。
3. 核实并按授权配置远程。已有不同地址、多个 remote 或 fetch/push 目标不同时先明确选择，不静默覆盖；配置本地 remote 不等于托管项目已创建或可访问。完整接入不自动包含提交、推送或创建远程项目。
4. 配置目标工程的 Issue tracker，按下文规则保留既有选择或采用可核实的首次默认；分别报告项目、Issues 功能及访问能力。
5. 按需复用或补齐 Home 地图与入口，链接稳定工程身份和实际配置入口；没有 Home 时无需补造关系。

Issue tracker 位于消费工程 `.template-spec/agents/issue-tracker.md`，与 Git remote 分别维护。已有有效 tracker（含集中项目、Local Markdown、root、历史字段与用户正文）继续沿用，除非用户明确要求更改。尚无已确认 tracker 时优先使用本次明确选择；仅对完整新工程、且已核实唯一 GitHub/GitLab 代码托管项目的情况，默认采用该项目 Issues，并向用户明确报告实例与项目。模板占位、登录默认仓、CLI 发行仓和模板仓不构成业务目标；多候选、集中管理意图或平台不明时说明缺口，不猜测、不因远程失败自动改用 Local Markdown。后续票据操作读取目标工程的 `.template-spec/agents/issue-tracker-operations.md`；配置文件和共享方法是否可安装，以实际 CLI 内嵌 Bundle 为准。

### 项目参数

| 参数 | 说明 |
| --- | --- |
| `--root <目录>` | `init`、`attach` 必填；`sync`、`skills` 和 `doctor` 默认当前目录 `.`。`recover` 也默认 `.` |
| `--profile` | 本地候选支持 `spec`、`backend`、`frontend`、`test`、`deploy`、`maintain`、`review`。`init`、`attach` 须选择类型。对已安装工程指定此参数时须与收据一致。 |
| `--installation project\|skills` | `init`、`attach` 新安装默认 `project`；`sync` 默认沿用原范围，显式指定时切换范围 |
| `--project-name <名称>` | `init`、`attach`、`sync` 的模板变量；新安装默认使用目标目录名 |
| `--business-domain <领域>` | 同上，模板中的业务领域；新安装默认 `待补充` |
| `--team-size <规模>` | 同上，模板中的团队规模；新安装默认 `待补充` |
| `--dry-run` | `init`、`attach`、`sync` 和 `skills ensure` 可用，只预览本次操作 |

已有安装的项目变量默认沿用原值；传入变量参数才更新对应值。项目变量不能为空，不能包含控制字符或模板占位符。带空格的值请按当前 Shell 的规则引用。

## 查看技能和同步

```sh
yss skills list --root ./my-spec
yss skills ensure setup-yss-harness --root ./my-spec --dry-run
yss skills ensure setup-yss-harness --root ./my-spec
yss sync --root ./my-spec --dry-run
yss sync --root ./my-spec
```

`skills list` 和 `skills ensure` 的 `--root` 指向已接入的项目。`skills list --json` 返回当前 Profile 可选技能 `result.available`，以及按技能名索引的受管状态 `result.installed`。受管状态按项目 `.agents/skills/<名称>/SKILL.md` 的安装收据和现场文件判断，工作台使用同一结果。

| 工程现场 | CLI 状态 | 工作台 |
| --- | --- | --- |
| 收据没有登记入口，工程也没有可核实的普通入口文件，包括只有借用资料的情况 | `not-installed` | 未安装 |
| 入口由工程自行维护，收据只登记了借用资料或没有登记此目录的文件 | `unmanaged` | 工程自行维护 |
| 受管入口及其目录内的受管文件齐全，与收据匹配 | `installed` | 已安装 |
| 受管入口或该技能的一份受管文件缺失，或相应位置被目录、链接等占用 | `missing` | 文件缺失 |
| 受管文件齐全，其中有本地修订 | `modified` | 本地定制 |

查询只核实工程中的普通文件，保留并跳过链接指向的内容。需要定位收据差异时，可用 `yss doctor --root <工程> --json`。例如入口文件被同名目录替换，技能状态为 `missing`，doctor 会将这个仍被占用的路径列为 `modified`。要给出点名写法，还需确认目标宿主启用的入口及其来源。宿主通过链接或个人目录发现的技能，可以与工程的安装状态不同。`skills ensure <名称...>` 可以一次补装一个或多个技能及其所需依赖和资源。

退役技能目录由链接占用时，`result.diagnostics[].paths` 会指出链接本身的位置。查询保留这个现场，同时列出其他技能的状态。

`sync --dry-run` 预览当前 CLI **内嵌**的模板和技能会给项目带来的变更。`result.changes` 列出计划动作，`result.status` 为 `unchanged` 时无需同步。要改变安装范围，可先运行 `yss sync --root ./my-spec --installation skills --dry-run`，检查移出新范围的旧受管文件是否会删除，再按预期执行。受管文件发生冲突时按诊断逐项核实并保留项目定制。

## 生成 Java 工程

先使用 `yss scaffold catalog` 查看内嵌默认配方、平台和证据。MVC 与 DDD 共用参数补全规则。简短命令只需五项工程参数，工程自己的版本继续显式指定。DDD 会生成 `*-client` 契约模块及其 POM，Application 和 Web 通过项目自身版本引用该模块。

```sh
yss scaffold mvc --project-name sample-app --base-package com.example.sample --output-dir . --group-id com.example --project-version 1.0.0-SNAPSHOT --dry-run
yss scaffold ddd --project-name sample-app --base-package com.example.sample --output-dir . --group-id com.example --project-version 1.0.0-SNAPSHOT --yss-components-version 3.2.0-SNAPSHOT --dry-run
```

第二条命令选用当前唯一的 Parent3.2 / Boot3.5.16 / Java17 配方。将 `ddd` 与 `mvc` 互换可选择工程结构。完整自定义示例同样适用。

```sh
yss scaffold ddd --project-name sample-app --base-package com.example.sample --output-dir . --group-id com.example --project-version 1.0.0-SNAPSHOT --platform-profile spring-boot-3.5-jdk17 --spring-boot-version 3.5.16 --java-version 17 --parent-group-id com.example --parent-artifact-id custom-parent --parent-version 1.0.0 --yss-components-version 3.2.0-SNAPSHOT --dry-run
```

实际生成时输出父目录必须存在，默认拒绝任何已有的 `<输出父目录>/<工程名>`。DDD、MVC、Frontend 均可显式加 `--into-empty`，在已存在的独立空目录中只新增文件，保留系统元数据和安全的空 Git 仓库。具体限制与中断恢复见[原地生成](scaffold.md#在既有空目录中生成)。生成不自动运行 Maven。

```sh
yss scaffold mvc --project-name sample-app --base-package com.example.sample --output-dir /absolute/output --group-id com.example --project-version 1.0.0-SNAPSHOT --into-empty --dry-run
```

| 参数 | 说明 |
| --- | --- |
| `--project-name` | 必填，工程名使用小写 kebab-case，也用于目标目录名 |
| `--base-package` | 必填，Java 基础包名，例如 `com.example.sample` |
| `--output-dir` | 必填，输出父目录，实际生成时须已存在 |
| `--into-empty` | 可选，要求同名目录已存在且通过空目录及 Git 边界核验。先查看所用 CLI 的子命令帮助确认支持 |
| `--group-id` / `--project-version` | 必填，工程自己的 Maven groupId 和版本 |
| `--platform-profile` | 可选，`scaffold catalog` 中的平台标识 |
| `--spring-boot-version` | 可选，与所选平台匹配的精确 Spring Boot 版本 |
| `--java-version` | 可选，与所选平台匹配的整数 Java 主版本，如 `17` |
| `--parent-group-id` / `--parent-artifact-id` / `--parent-version` | 可选，父 POM 的 Maven 坐标和精确版本 |
| `--yss-components-version` | 可选，YSS 组件 BOM 的精确版本 |
| `--dry-run` | 只预览，不创建输出目录或工程 |

七项技术参数按显式值共同约束。默认配方满足约束时补齐，否则只接受唯一的完整配置。多个候选会列出可区分参数和值。只给 Boot3 平台时需进一步选择 3.0 或 3.2。没有匹配配方时，自定义 Parent G/A/V、BOM 版本须完整，并用显式平台、Boot、Java 约束唯一定位平台。完整显式旧命令继续保留原值，包括 Boot4.1.1。拒绝空技术值、版本范围、占位符及平台/Java 不匹配。

catalog 的 `defaultRecipeId` 可为 `null`，旧目录按唯一匹配补全。`requiredFlags` 只有五项工程参数。生成及 dry-run 的 `result.input` 和实际生成收据的 `input` 展示完整解析值。普通报告和 `--json` 相同。

catalog 的 recipe 返回 `verificationScope`，旧记录缺少范围时为 `{}`，`evidenceStatus` 和 `blockers` 保持原值。生成报告按 Parent 完整 GAV、`com.yss.cloud:yss-components-bom:<版本>`、平台标识和 Boot 精确版本匹配记录。只有匹配记录为 `verified` 且范围非空时省略 `warnings`。其他合法组合会收到状态/范围限制、跨平台未验证或没有登记记录的非阻断提示，仍可生成。新 4.0 配方仍为 `candidate`。本地源码构件的 MVC/DDD 构建、启动监听及代表性 H2/PostgreSQL 消费已验证。DDD 缺失路由返回 500/A0101，仅计监听观察。远程构件发布与解析、Windows 原生运行仍未验证。

普通报告和 `--json` 包含相同诊断信息，`warnings` 为空时省略。它仅说明历史 catalog 证据，不证明当前 SNAPSHOT 字节或本次目标工程构建与运行通过。`nextSteps` 保留后续行动指引，dry-run 时仍为 `[]`。

## 更新 CLI、诊断和恢复

在线升级默认使用 GitHub 正式发行；`--source gitlab` 可显式选择固定的 GitLab 来源。GitLab 需要配置 `YSS_GITLAB_CA_FILE` 和有读取权限的 `YSS_GITLAB_TOKEN`，失败后不会自动切换来源。以下尖括号内容需替换为实际值：

```text
yss upgrade --to <正式版本> --tool-root <工具目录> --dry-run
yss upgrade --artifact <发行归档> --sha256 <归档摘要> --tool-root <工具目录> --dry-run
yss doctor --root <项目或工具目录>
yss recover --root <项目或工具目录> --dry-run
```

| 参数 | 说明 |
| --- | --- |
| `upgrade --source github\|gitlab` | 在线来源，默认 `github`；不能与 `--artifact` 同用 |
| `upgrade --to <版本>` | 指定正式版本；在线省略时查询来源的 latest 发行并校验是否为正式版本，不符合时须显式指定版本；离线时如果指定则须与归档版本一致 |
| `upgrade --tool-root <目录>` | CLI 工具目录；省略时使用当前程序所在目录，该目录须已有 Rust 安装收据；首次安装须显式指定新目录或已有空目录 |
| `upgrade --artifact <归档>` | 本地发行归档；须与 `--sha256` 一起提供 |
| `upgrade --sha256 <摘要>` | 本地归档的 64 位小写 SHA-256 |
| `upgrade --dry-run` | 在线查询发行信息或离线校验归档，不安装程序 |
| `doctor --root <目录>` | 检查项目或工具安装及本地差异；默认当前目录 |
| `recover --root <目录> --dry-run` | 预览项目或工具的事务恢复；默认当前目录，去掉 `--dry-run` 执行 |

工具目录不能位于 Git 工作树内，也不能兼作项目目录。首次安装应使用已核验的新程序和发行归档，明确指定新目录或已有空目录作为工具目录；旧 Go 安装与 Rust 格式不兼容。升级 CLI 后，项目只有另行执行 `sync` 才会使用新程序内嵌的资源。

项目的 `doctor --json` 对照安装收据和当前文件，返回 `result.installation`、`result.differences` 和 `result.transactions.pending`。`installation` 为 `null` 表示没有项目安装收据，`status: ok` 表示诊断命令执行成功。要判断当前 Bundle 会更新哪些文件，使用 `sync --dry-run`。

先用 `doctor` 核对待恢复事务，再用 `recover --dry-run` 查看拟恢复的操作。`recover` 处理未提交事务，对已提交事务只重试安全清理。中断后用户若又修改了相关文件，按实际冲突诊断处理并保留现场。

3.6.0 支持保留目录身份变化后的已提交历史：事务元数据须完整有效，私有材料须全部清理。`doctor` 的事务状态新增 `retainedHistory` ID 数组，历史仍列在 `transactions`，不进入 `pending`；没有历史时输出 `[]`。仅有这类历史时，`recover` 返回 unchanged，不创建锁、不写日志、不清理原材料。身份不匹配的未完成或 rolled-back 事务、有残留或损坏的记录仍拒绝处理。

保留历史不代表项目文件可覆盖。`sync`、`skills ensure` 和工具升级仍执行原有收据、摘要、文件所有权及冲突检查；本地定制与新模板冲突时仍返回 `CONFLICT`。

## 安装结果与完整工程接入指引

3.6.0 在 init/attach 和三种 scaffold 的成功报告中首次新增 `nextSteps`。当前源码细化了完整工程接入提示；旧安装程序不会因模板文档更新获得新文案或新资源，须核对实际版本、帮助与内嵌 Bundle。

init/attach 的成功提示指向 `setup-yss-harness` 的 `references/project-onboarding.md`，说明真实 Git 边界、本地仓复用或创建、远程核实、Issue tracker 和按需 Home 的接续工作。仅安装 CLI/skills 不自动进入完整接入。现有 `configure-home`、`review-repository-role`、`review-upstream` ID 保留，新增 `complete-project-onboarding` 与 `configure-issue-tracker` 文字指引；Spec project 按实际职责核实 Home，Spec skills 保持原仓职责，Backend/Frontend 复用已知上游入口。init/attach 的后续指引由 Agent 按实际工程继续处理。工作台“产品 Home”可读取已有地图并保存本机绑定，地图内容由项目继续维护。

scaffold 仅生成源码，需要技能时建议显式 `attach --profile backend|frontend --installation skills`，随后按同一工程接入参考继续已授权工作。原 `attach-skills` ID 与可解析命令保留，并附加上述两条接入文字指引。返回的 `command` 包含 `program` 和独立字符串数组 `args`，不应拼接为 shell 字符串；program 是调用名，Agent 应沿用本次已核验的二进制绝对路径执行 args。非 UTF-8 路径省略 command，保留文字指引。生成成功后 attach 失败时保留源码与原入口，按实际冲突处理。

dry-run 与 sync 的 `nextSteps` 为 `[]`；`skills ensure` 在常规补装时返回 `[]`，当补装 `open-code-review` 或 `open-code-review-delegate` 时返回 `verify-ocr-cli` 核验指引（`review` Profile 的 `init`/`attach` 亦附带该指引）。错误或取消仍返回原错误，无成功指引。普通报告与 JSON 的 result 含相同字段，外层 `yss.output` 仍为版本 1。新安装仍默认 project，范围切换需显式指定；skills 也会安装宿主入口，可能与已有规则冲突。

## 通用选项与输出

| 参数 | 说明 |
| --- | --- |
| `-h` / `--help` | 查看当前命令帮助 |
| `-V` / `--version` | 显示版本、目标平台、CLI 源码来源和内嵌 Bundle 摘要；建议单独运行 `yss --version` 或 `yss version`，带子命令时仍会先校验其必填项 |
| `--json` | 返回统一 JSON 信封；`--json=false` 关闭该格式 |

例如 `yss --json help init` 或 `yss init --help --json` 返回的 `result.help` 是帮助文本。JSON 信封的格式为：

```json
{"format":"yss.output","formatVersion":1,"command":"version","status":"ok","result":{},"error":null}
```

失败时 `status` 为 `error`、`result` 为 `null`；`error` 包含错误码、中文消息及可用的路径和上下文。未启用 `--json` 时，普通错误写入 stderr。成功退出码为 0，参数错误为 2，其他失败及取消为 1。

命令行参数解析失败时，`ARGUMENT` 提示缺失、冲突或不合法的公开参数信息。`error.context.helpCommand` 指向对应命令的帮助。普通错误正文也提示该命令。

常见错误码：`ARGUMENT`、`UNSUPPORTED_FORMAT`、`INVALID_INPUT`、`NOT_FOUND`、`AMBIGUOUS_WORKBENCH`、`SKILL_RETIRED`、`CONFLICT`、`UNSAFE_PATH`、`LOCKED`、`CONCURRENT_CHANGE`、`RECOVERY_REQUIRED`、`CANCELLED`、`NETWORK`、`NOT_READY`、`DIGEST_MISMATCH`、`UNSUPPORTED_PLATFORM`、`VERSION_CONFLICT`、`IO`。网络错误不会回显令牌、任意远程 URL 或远程错误正文。

遇到不支持的参数先核对版本和帮助；遇到文件、路径或摘要冲突时保留现场。旧插件、`plan/apply` 和通用回滚接口不属于该版本的命令范围。

CLI `3.3.0` 新增 `yss scaffold frontend --project-name my-frontend --output-dir .`，先核对实际 `yss scaffold frontend --help`。若帮助中列出 `--into-empty`，可显式选择已有的独立空目录原地生成。它生成最小 Vue 工程，不安装依赖。`init/attach --profile frontend` 仍只安装技能及资料。生成与运行边界见 [脚手架说明](scaffold.md)。

## 个人 Spec 工作台

本机在线功能需要启动 YSS Desktop 并选定数据目录。CLI 仅连接已核验的协议 v2 服务。工程命令、`local-scan`、`local-decide` 和团队远程客户端不依赖该服务。旧 Rust SQLite 接管和 WAL 切换请用[桌面停服维护入口](desktop-build.md#停服维护)，原 `adopt`、`storage-*` 只提供迁移提示。

**轻量 CLI 的工作台能力**
- **现役只读查询**：`instances`（查看本机全部存活工作台实例，不冷启动）、`snapshot`、`project-list`、`query --entity spec`、`clauses`（与界面共享同一 FR/AC 解析与 9 互斥状态桶统计口径，支持 `--source` / `--spec-id` / `--team-spec-id` 单 Spec 查询及按 `--root` 跨 Spec 汇总查询）、`spec-status`、`spec-source`、`spec-checkout`、`spec-runs`、`lifecycle`、`lifecycle-status`、`recommend-status`、`request`、`lifecycle-issue`（纯只读），以及无需 Node 工作台的纯离线 `local-scan`。
- **现役单机与账本写入**：`register`（支持 `--refresh-only` 仅刷新已登记启用项，不新建重复条目）、`spec-advance`（推进单机个人 8 阶段记录与 `stage`/`status`/`nextAction`/`blocker`）、`confirm-content`（仅限用户明确确认后，支持 `--expected-revision`）、`respond`（仅限用户真实答复/延期后，支持 `--request-id` 与 `--expected-revision`）、`ledger-export`、`ledger-retry`、`spec-change`、`spec-edit`、`spec-edit-resolve`、`spec-review`。
- **单 Spec 自然路径寻址（`--source` / `--root`）**：现役单 Spec 读写命令均支持 `--source <主Spec相对路径>`（配合可选 `--root <工程目录>`）与原有 `--spec-id <SpecID>`（`lifecycle` 为 `--spec <SpecID>`）二选一互斥；同时传入或均未传入返回 `ARGUMENT`（退出码 `2`）。未登记路径返回 `NOT_FOUND`（退出码 `1`，绝不自动新建重复 Spec），停用记录返回 `CONFLICT`，包含 `..`/`.git`/符号链接返回 `UNSAFE_PATH`；主 Spec 文件已删除时仍可通过 `--source` 查询 `spec-status` 获得 `sourceHealth: missing` 诊断。
- **数据目录解析优先级与活跃实例自动发现**：CLI 依次按「① 显式 `--data-dir` > ② 环境变量 `YSS_WORKBENCH_DATA_DIR` > ③ 本机已核验的活跃运行中工作台实例（按 `--root`/当前仓、按 `--spec-id`、或仓库外唯一在线只读实例）> ④ 默认工作台数据目录」定位目标实例。命中多个候选或新仓执行新建 `register` 时存在非默认运行中实例，统一阻断并返回 `AMBIGUOUS_WORKBENCH`（退出码 `1`，附结构化 `details.candidates` 列表），绝不静默串库。全部依赖数据目录的 CLI 命令均在 stdout JSON 中回显 `dataDir`（及 `databaseId`）；非默认实例自动命中的人类提示仅输出到 stderr，不污染 stdout JSON。
- **现役团队协作**：`yss workbench team`（`projects`/`list`/`show`/`locate`/`report`/`submit`/`pending`/`receipt`/`bind`）。
- **在线命令** 默认只复用已运行会话，兼容 `--if-running`。离线返回 `NOT_READY`，不创建库、不启动进程、不安装组件。结果未知先按原请求号与原目录核对回执，禁止自行换库或重复写入。
- **已从 Node.js 3.25.x 退役的单机旧入口（按 W2-DEF-01 拒绝并返回清晰指引）**：`query --entity task`、`impact`、`progress *`（`set-goal`/`report`/`confirm`/`reconcile`/`begin`/`cancel-goal`/`reopen-goal`/`observe-inputs`/`quality`/`research-sources`）、`review-materials`、`lifecycle-confirm`、`lifecycle-auto-confirm` 及带 `--input` 的 `lifecycle-issue` 写入。团队轮次推进改用 `yss workbench team report`，单机个人进度改用 `yss workbench spec-advance`，人工业务验收决定在团队工作台页面办理。

`yss workbench` 取得一次性授权并打开浏览器后立即退出。`--no-open` 只在终端显示一次性链接，不要转发。链接用过或过期需重新获取。浏览器入口不接受 `--json`，脚本使用 `snapshot --json` 等子命令。`--port 0` 仅为兼容参数，指定非零端口返回参数错误。关闭 CLI、浏览器或插件不停止桌面服务。

```sh
yss workbench instances --root . --json
yss workbench snapshot --root . --json
yss workbench --if-running query --root . --entity spec --progress-basis effective --q "$YSS_SPEC_TITLE" --activity all --include-closed --json
yss workbench query --entity spec --progress-basis personal --activity active --json
yss workbench query --entity spec --content-status ready --reminder ready --json
yss workbench query --entity spec --needs-reconfirmation --json
yss workbench query --entity spec --progress-basis effective --attention needsReview --json
yss workbench spec-status --source docs/spec/topic/topic-spec.md --json
yss workbench clauses --source docs/spec/topic/topic-spec.md --root . --json
yss workbench --if-running clauses --root . --dimension ac --bucket failedOrReturned --json
yss workbench lifecycle --spec <SpecID> --json
yss workbench local-scan --root /absolute/project --json
```

`query` 现役仅支持 `--entity spec`（`--entity task` 返回明确的退役错误），支持 `--q`、可重复的 `--project` / `--spec` / `--stage` / `--status`、`--activity active|inactive|all`、`--include-closed`、`--source-problems`、`--sort updatedDesc|titleAsc`，以及可重复的 `--content-status unmarked|draft|ready|confirmed`、`--reminder decision|research|overdue|writeback|ready|signoff` 和布尔参数 `--needs-reconfirmation`。`--progress-basis effective` 按「活跃团队轮次 > 个人/归档证据 > 个人标记」三层投影汇总有效进度；缺省 `personal` 仅使用个人标记。`--attention` 可重复传入 `awaitingConfirmation`、`unverified`、`needsReview`、`conflict`。默认启用记录、隐藏终态、最近更新排序；显式选择 done/canceled 时会包含终态。参数完整枚举以 `yss workbench query --help` 为准。

`snapshot`、`query`、`lifecycle`、`spec-status`、`lifecycle-status`、`recommend-status`、`request` 与 `lifecycle-issue`（不带 `--input`）均为只读查询；工作台已运行时直接复用运行中的本机 HTTP 会话。

`YSS_SPEC_TITLE` 使用要定位的规格名称。`query` 从 `result.items[]` 读取匹配的 `specId`、`projectId` 和 `sourcePath`，同名时核对实际工程根与路径。`spec-status` 与 `lifecycle` 将有效进度（`effective` / `progress`）与个人阶段标记（`personal` / `stageRecords`）严格分离返回，互不覆盖。

首次登记时，`register --root` 指定工程根，`--source` 使用相对该根的主 Spec 路径；加上 `--refresh-only` 时仅刷新已登记启用项的来源元数据与 H1 标题，对未登记路径返回 `registered: false` 而不新建重复 Spec（停用项返回 `CONFLICT`）。接续时使用 `workbench request --spec-id "$YSS_PROGRESS_SPEC_ID" --json`。`result.text` 供 Agent 或人员直接阅读，`result.projectRoot`、`result.sourcePath` 和 `result.questions` 可供结构化处理。使用自定义工作台目录的所有命令沿用同一 `--data-dir`。

### 调用普通 Bot

先启动对应的本机工作台。多个实例同时在线时，可用 `workbench --data-dir <目录> bot` 明确目标。首次交办用已登记的助手、工程、任务和稳定请求号，回执包含 `requestId`、`conversationId` 和 `jobId`。

```sh
yss workbench bot run --assistant "验收助手" --project "导出演练" --task "核对导出规则" --request-id export-check-01 --json
yss workbench bot status --request-id export-check-01 --wait 30 --json
# 首轮完成后，conversation_id 取首次回执中的 conversationId
yss workbench bot run --conversation "$conversation_id" --task "按上轮结论补充用例" --request-id export-case-02 --json
yss workbench bot result --request-id export-case-02 --json
# 需要提前结束时使用
yss workbench bot stop --request-id export-case-02 --json
```

每个独立任务默认新开会话。原请求断线时使用 `status` 回查，再次提交相同指令须沿用原号。同号改任务返回 `requestMismatch`。新请求指定忙碌的会话时返回 `conversationBusy` 和未受理状态，待原轮终结后可用该指令原号再次交办。空闲会话的人工草稿和所选资料会保留。

`status` 分别返回受理状态和作业状态，等待到期见 `waitExpired`，待答复问题见 `pendingInputIds`。`result` 返回公开答复、文件证据及按作业关联的正式验收回执。答复不完整时，`replyIncompleteReason` 给出原因。已留存的单条活动超过长度上限时为 `activityTextTruncated`。文件证据未采集完整时，`evidence.changeCount` 为 `null`。查询成功的退出码表明查询操作成功，业务结果应读取答复及原验收回执。`stop` 后用 `status` 核对实际终态。

#### 使用 MiniMax Code 助手

在 Apple 芯片 Mac 的工作台中打开助手设置，选择 **MiniMax Code**。首版适配本机已安装的 `mcode 0.8.8`。使用 Magpie 等第三方服务无需登录 MiniMax 官方账号。在 Magpie 中为 MiniMax Code 启用模型后，点击「重新检测」，选择接收任务的服务与模型（例如 `Magpie` 下的 `group~yss`），确认后保存。

YSS 可从工作台主机的 `~/.minimax/config.yaml` 识别使用标准本机配置的 Magpie，以及无需密钥的本机回环网关。同名服务优先采用 YSS 专用配置。其他需要密钥的服务和官方模型请按「查看安装和专用配置指引」单独配置。可用「测试连接」发送固定内容，可能消耗服务额度。请勿将密钥写进任务正文。

使用上面的 `bot run` 命令指定该助手即可。单聊续办沿用原接收方。服务地址、账号或模型变化时，请核对专用配置，需要切换时另开会话。只使用 YSS 受控工具，完全访问也仅能修改授权范围内的文件。需要确认的文件修改回到工作台原问题卡处理。首版不提供终端、桌面和浏览器操控、Home 跨仓、跨 Bot 委派及自动交付。

#### 使用 OpenCode 助手

在执行工作台的 Apple 芯片 Mac 上按 [OpenCode 官方说明](https://opencode.ai/docs/) 安装 2.5.1。工作台优先寻找 `~/.opencode/bin/opencode`，也支持通过工作台进程的 `YSS_OPENCODE_EXECUTABLE` 指定绝对路径。当前版本需要 macOS 的 `sandbox-exec`，无法建立隔离时会停止。助手设置选择 **OpenCode → 重新检测**。免登录目录仅展示本版已配置兼容路线且本机 OpenCode 仍列出的模型。免登录消息和所选材料也会发送至 `opencode.ai`。

YSS 不读取个人终端的登录、插件、工程配置或环境密钥。要使用已授权的 OpenCode 服务或自配 OpenAI 兼容服务，在「安装与专用配置」显示的工作台数据目录下编辑 `opencode/providers.json`。文件归执行用户所有，权限设为 `600`，不要把它加入项目或发到对话。以下为格式示例，使用前删除不用的服务，替换示例值。

```json
{
  "free": true,
  "providers": [
    {
      "name": "Team",
      "apiKey": "替换为专用的OpenCode密钥",
      "models": [{ "id": "team-model-id" }]
    },
    {
      "name": "Local",
      "baseURL": "http://127.0.0.1:8080/v1",
      "models": [{ "id": "local-vision", "image": true, "imageLimits": { "maxPerMessage": 4, "minEdge": 16, "maxAspectRatio": 100 }, "levels": ["low", "high"] }]
    }
  ]
}
```

- `free` 默认为 `true`，设为 `false` 隐藏免登录选项。`name` 使用不同的非敏感账号别名，最长 28 个字符，限英文字母、数字、下划线和短横线，首字符为字母或数字。保留 `OpenCode-Free` 给免登录服务。
- 省略 `baseURL` 时使用 OpenCode 官方 OpenAI 兼容接口，需专用 `apiKey`。自配服务使用 HTTPS 或本机回环 HTTP 地址，工作台在地址末尾追加 `/chat/completions`，按服务要求设置 `apiKey`。只支持流式对话接口，服务需支持工具调用。不能在地址里嵌入凭据或查询参数。
- 仅在服务明确支持时声明 `image` 和 `levels`。未声明图片能力时只能发文字。档位须与服务支持的推理强度一致，省略时使用模型默认。目录识别只代表完成配置，实际授权及模型响应以试连为准。
- 图片模型可按服务要求填写 `imageLimits`。示例中的 `maxPerMessage` 表示单条最多 4 张，`minEdge` 表示短边至少 16 像素，`maxAspectRatio` 表示长边最多是短边的 100 倍。未设置时仍受工作台本身的限制。
- 保存文件后重新检测，核对服务来源、模型和档位。测试连接仅发送固定测试消息，可能消耗额度。首轮受理后单聊沿用原目标。更换密钥、地址或模型后要重新选择并新开话题。请勿在会话中发送密钥。
- 手工新建的普通 OpenCode 助手默认「完全访问」。工作台和 CLI 均可直接读写已绑定工程允许目录及子目录内的普通文件，无需首次或逐文件确认。受保护文件和目录外路径仍不可写。主动降为「先询问」时才需回工作台确认本轮写入，降为「仅工作区」后只读。
- 上述 `bot run` 命令同样适用，CLI 只提交文字。工作台支持带图、轮中引导、原轮问答和批准。每轮从工作台当前获准的记录恢复上下文，不重放历史原图。完全访问也只开放 YSS 受控文件操作，不提供原生终端、插件、设备操控、跨仓、委派或自动交付。

### 推进单机个人进度与纯离线扫描

单机模式（未绑定活跃团队共享轮次）使用 `spec-advance` 推进工作台中的个人阶段与客观状态；写入时校验 `requestId` 幂等（同 ID 同载荷返回原结果，同 ID 异载荷拒绝）与可选 `--expected-revision` 乐观锁，且项目存在活动/待恢复作业时返回 `LOCKED`、停用 Spec 拒绝更新：

```sh
yss workbench spec-advance \
  --spec-id "$YSS_SPEC_ID" \
  --stage implementation \
  --stage-progress doing \
  --stage-note "已完成核心接口与校验" \
  --status doing \
  --next-action "补充端到端验证" \
  --request-id "adv-20261209-01" \
  --json
```

若该 Spec 存在活跃团队共享轮次，`spec-advance` 仅更新个人视图并返回 `scope: "personal"` 与提醒，不会覆盖团队共享状态；团队轮次推进请使用 `yss workbench team report`。清空阻碍或阶段说明请分别使用 `--clear-blocker` / `--clear-stage-note`（直接传空字符串会被拒绝）。

当工作台未运行或处于离线环境时，可用纯 Rust `local-scan` 核对项目内的主 Spec、附属文档（`*-interaction.md` / `*-design.md`）、`<!-- yss-spec {JSON} -->` 元数据及 `.yss/spec-ledger/` 账本状态（零冷启动、零写入）：

```sh
yss workbench local-scan --root /absolute/project --json
yss workbench local-scan --root /absolute/project --spec-path docs/spec/topic/topic-spec.md --json
```

单项的 `result.approval` 与清单中每行的 `approval` 使用同一判定。`contentStatus` 只表达内容完整性。核对 `state`、`decision`、`adoptedDigest`、`adoptedScope`、`questionIssues` 和 `materialIssues`。只有 `confirmed` 表示整稿匹配。`partial` 和 `partialNeedsReview` 只对应已采用条款，后者需要核实缺件或变化。`changed` 保留原采用版，`needsReview` 列出依据缺口。历史记录数量不能证明当前稿通过。仓库模式不读取本机私有进度或未落盘记录。

### 工作台离线时记录明确决定

仅在核实用户决定权、目标仓库写权、材料版本和适用限制后使用。确认与执行各有范围。直接要求执行唯一已审阅的规格即认可对应内容。单独批准不发起研发，查询与 Hook 不调用写入口。运行中的原工作台已登记工程时，按原实例的 `respond`、`spec-change`、`confirm-content` 入口办理，不绕过停用、只读、受管差异确认或作业锁。

先核对单文件扫描中的 `sourceDigest` 和必要材料是否与用户所见相同。从该次结果取 `basis` 原值。向 `yss workbench local-decide --root /absolute/project --spec-path docs/spec/topic/topic-spec.md --json` 的标准输入传一份 JSON。以下仅展示字段，不能直接作为真实决定。

```json
{
  "authority": "repository",
  "action": "confirm",
  "actor": "实际决定人",
  "requestId": "review-123",
  "basis": "本次核实的 approval.basis",
  "answers": {"Q1": {"answer": "已看过并采纳的明确结论"}},
  "complete": true
}
```

- `authority` 表达调用者已核对仓库写入授权，不能授予新权限。用可共享的稳定来源 ID，只传必要结论。不得包含私密聊天、机器路径或凭据。
- `confirm` 只用于全稿及必要材料已明确覆盖的情形。`answer` 只回写对应题目。`adopt` 需给出 `clauses`，例如 `["FR-01","AC-01"]`，列全共用条件与原验收。用 `materials` 列出实际展示并采用的材料目标。离线使用明确的 FR 标题和 AC 表格行；复杂条款或范围不明确时保留原件，按原工作台解析结果核实。
- 正文、验收和交互先按决定落实，清理失效的当前提示，再核对本次差异。无需答题时省略 `answers`。只在整稿齐备时传 `complete: true`。已有关联可在对应题目给出 `reuse`，明确裁决才传 `supersedes`（本题全部当前答复 ID 数组）。没有历史依据时不能从题目推荐项推断答复。
- 仅在原决定仍有效、同版且有补记权时附 `history` 对象，分别给出 `decidedAt`（UTC，Z 结尾）、`recordedBy` 和 `stillEffective: true`。集中修复逐份核对及调用，受阻项独立保留。历史修复不会重发研发指令。
- 答复先落账，正文关联后再确认最终版。中断或回执丢失先复查，原版本和授权仍有效才用原请求重试。变更冲突先核实差异，不换摘要盲重试。回读单项与清单。工作台恢复后在原工程查 `spec-status` 和 `request` 核对差异。不会自动暂存、提交、推送、启用工程、派工或写团队进度。

### 账本导出与落盘重试

仅在用户明确完成内容确认或问题决定并要求同步仓库账本时使用：

```sh
yss workbench ledger-export --spec-id "$YSS_SPEC_ID" --request-id "export-001" --json
yss workbench ledger-retry --spec-id "$YSS_SPEC_ID" --json
```

`ledger-export` 将当前有效账本状态幂等导出至 `.yss/spec-ledger/`（对已冻结旧确认拒绝覆盖）；因目录只读等原因导致账本挂起（`pendingFlushCount > 0`）时，修复目录权限后执行 `ledger-retry` 复用原记录 ID 完成补落盘。两条命令均只写文件，不执行任何 `git` 命令。

### 核实单个 Spec 状态

当前源码提供 `spec-status`。先运行 `yss workbench spec-status --help` 核对已安装程序是否支持。命令按已登记的 Spec ID 精确读取，涵盖停用、已完成和已取消的记录。只知道标题时，先在同一数据目录执行 `query` 搜索关键字，将匹配项的 `specId` 作为 `YSS_SPEC_ID`。

```sh
yss workbench query --entity spec --q "$YSS_SPEC_TITLE" --activity all --include-closed --json
yss workbench spec-status --spec-id "$YSS_SPEC_ID" --json
yss workbench --data-dir /absolute/personal-data spec-status --spec-id "$YSS_SPEC_ID" --json
```

省略 `--json` 时直接打印格式化的状态对象。使用 `--json` 时从 `yss.output` 信封的 `result` 取同一对象，`command` 为 `workbench.spec-status`。

| 输出字段 | 用途 |
| --- | --- |
| `revision`、`readAt`、`specId`、`projectId`、`title`、`active` | 核对记录身份、数据修订号和读取时间。项目与 Spec 均启用时 `active` 为 `true`。 |
| `projectRoot`、`sourcePath`、`sourceHealth`、`sourceMessage`、`sourceModifiedAt` | 核对登记工程、相对来源路径及本次读取诊断。 |
| `content.status`、`content.scope`、`content.canConfirm`、`content.blockers`、`content.metadataError` | 核对内容状态、确认范围、当前确认条件及对应阻塞原因。 |
| `content.artifactDigest`、`content.observedArtifactDigest`、`content.confirmedVersion` | 分别核对当前采用的产物摘要、原工程当前可观察的产物摘要及已有确认版本。 |
| `content.materialReviewDigest`、`content.materialChanges`、`content.needsReconfirmation` | 查看材料核实摘要、材料变化及当前范围是否已就绪并需重新确认。 |
| `content.questions` | 按 `id`、`title`、`state`、`blocking` 查看问题及处理状态。 |
| `effective`、`personal`、`stageRecords` | `effective` 为有效进度三层投影（`team`/`archive`/`personal`），`personal` 为个人当前阶段/状态/下一步/阻碍，`stageRecords` 为 8 阶段个人记录。三者互不覆盖。 |
| `progress` | 汇总有效进度的 `status`、`primaryStage`、`activeStages`、`validity` 和 `attention`，以及 `goalVersion`、`goalSpecDigest`、`lastVerifiedAt`、`blocker`、`nextAction` 和 `currentVersions`。 |

未知 ID 返回命令错误。已登记的 Spec 来源缺失或不可读时，命令仍返回该记录及 `sourceHealth`、`sourceMessage` 等诊断。成功退出表示状态读取完成，内容能否确认与目标是否已验收须查看各自字段及记录。

### 记录已取得的内容确认

用户确认采用具体规格与关联材料后，用 `spec-status` 核对当前 `result.content.scope`、`artifactDigest` 和确认条件。命令复用桌面和浏览器工作台的内容确认操作与材料快照。确认过的版本可从 `result.content.confirmedVersion` 回读。生命周期阶段验收继续使用其实际范围与证据。

```sh
yss workbench confirm-content --spec-id "$YSS_SPEC_ID" --scope "$YSS_CONFIRMED_SCOPE" \
  --artifact-digest "$YSS_CONFIRMED_DIGEST" --request-id "$YSS_REQUEST_ID" \
  --expected-revision "$YSS_REVISION" --json
```

`--expected-revision` 可选，传入时校验工作台当前修订号避免并发覆盖。

### 核实生命周期状态

```sh
yss workbench lifecycle-status --help
yss workbench lifecycle-status --spec-id "$YSS_SPEC_ID" --json
```

`lifecycle-status` 按登记的 Spec ID 读取当前生命周期，沿用原工作台的数据目录。JSON 信封的 `command` 为 `workbench.lifecycle-status`。在 `result` 查看 `sourceHealth`、`sourceMessage` 和 `contentStatus`，在 `result.progress` 查看目标 `goal`、目标版本 `goalVersion`、整体状态 `status`、证据适用性 `validity`、提醒 `attention` 和证据摘要 `evidenceDigest`。各 `stages` 项提供阶段范围、进度、证据及确认记录。存在可自动确认的阶段时，`autoConfirmableStages` 会列出这些阶段。通过 `lifecycle --spec <SpecID> --json` 可查看完整任务、阶段记录和历史。

### 查询和上报团队轮次

先按[团队 Spec 生命周期](workbench.md#团队-spec-生命周期)为本机团队 CLI 数据目录配置账号。`--spec-id` 使用团队 Spec ID。可在团队工作台的详情地址或 `team list` 输出中取得。详情返回同轮的采用版本、候选、共享修订、必验覆盖、历史与签收定位 `workbenchPath`。

```sh
yss workbench --data-dir "$YSS_TEAM_CLI_DIR" team projects --json
yss workbench --data-dir "$YSS_TEAM_CLI_DIR" team list --project product --query 规格 --json
yss workbench --data-dir "$YSS_TEAM_CLI_DIR" team show --spec-id "$YSS_TEAM_SPEC" --json
yss workbench --data-dir "$YSS_TEAM_CLI_DIR" team report --spec-id "$YSS_TEAM_SPEC" --input report.json --save-only --json
yss workbench --data-dir "$YSS_TEAM_CLI_DIR" team submit --project product --spec-id "$YSS_TEAM_SPEC" --operation-id "$YSS_TEAM_OPERATION" --json
```

`team locate --input` 接受项目与来源，文件来源填写 `kind: file`、仓库身份与 Git 根相对路径。工单来源填写 `kind: issue`、仓库身份与工单编号。`team report --input` 接受 `kind: report`、`operationId`、`projectId`、`roundId`、`goalVersion`、`candidate`、`step`、`state` 与 `summary`。`state` 可用 `doing`、`done` 或 `blocked`。逐项凭证在 `evidence` 中填写适用条款、实际检查、观察、结果和出处。运行中的作业可用 `team bind --input` 绑定，使用返回的 `recordId` 作为原轮上报的 `bindingId`。

`team pending` 从本机读回已保存报告，`team receipt` 从共享端核对一次实际受理。重试保留原操作标识和原内容。有权管理成员和验收人从工作台的规格详情办理开轮和决定。

### 通过远程工单管理生命周期

在「规格管理 → Spec 详情 → 生命周期」设置本轮目标，从已配置的工单仓库预览范围并关联现有工单。没有合适工单时，可明确新建并关联。工单绑定读回成功后，该轮的共享结果从工单读取，切换前的 Git 分支同步记录可在历史中查阅。未绑定轮次继续使用本机进展和已有 Git 同步。

使用工作台现有的 `gh` 或 `glab` 登录。拥有工单管理权限的账号可绑定和更新，读取权限决定可见的工单和记录。需要同步项目现有阶段标签时，在项目 `.template-spec/agents/issue-tracker.md` 的 `tracker.lifecycleLabels` 按阶段配置实际标签名称。例如 `implementation: yss:implementation`。工作台在绑定预览中显示这些标签，以便核对共享范围。

```sh
yss workbench lifecycle-issue --spec-id "$YSS_SPEC_ID" --help
yss workbench lifecycle-issue --spec-id "$YSS_SPEC_ID" --json
yss workbench lifecycle-issue --spec-id "$YSS_SPEC_ID" --round "$YSS_ROUND" --json
```

带 `--input` 时可查询 `sources`、预览 `preview`、绑定 `bind`、明确建票 `previewCreate` 与 `create`，或在已结束轮次使用 `previewNext` 与 `openNext` 选择另一条工单。预览返回的 `token` 带入相应提交。人工决定和重新核实使用读回的 `version`。写入中断时沿用原 `requestId` 和原输入，或使用 `resumePending`。

已绑定轮次沿用 `lifecycle-confirm` 或 `progress cancel-goal` 时，通过 `--expected-remote-version` 提交做决定前核对的版本。通过 `progress confirm` 上报时使用 JSON 字段 `expectedRemoteVersion`。退回时填写明确可共享的原因，分别使用 `--shared-reason` 或 `sharedReason`。

个人进度用 `workbench spec-advance`，团队轮次用 `workbench team report`。旧单机进展写入命令已退役。

阶段进展可根据现有实现、工单和已记录的检查结论直接上报，摘要说明本次判断的依据与未完成范围。工程版本、检查输入和证据只在需要定位适用范围或记录实际候选时补充。已有结果仍适用时可以复用。

### 自动获取生命周期状态建议

```sh
yss workbench recommend-status --help
yss workbench recommend-status --spec-id "$YSS_SPEC_ID" --json
```

`recommend-status` 适用于脚本中的只读、非交互核实，按严格优先级（1. 停用记录 `restoreRegistration` → 2. 来源缺失/不可读 `checkSource` → 3. 元数据损坏/账本篡改或改名歧义/阻塞问题/待回写 `reviewContent` → 4. 活跃团队共享轮次 → 5. 有效进度阻塞 `resolveBlocker` → 6. 内容 `ready`/需重新确认 `reviewContent` → 7. 按个人阶段给出 `continue`/`complete`）返回确定性建议。JSON 信封的 `command` 为 `workbench.recommend-status`，不返回自动内容确认或自动业务验收动作。

| `recommendedAction` | 处理事项 |
| --- | --- |
| `restoreRegistration` / `checkSource` / `reviewContent` | 恢复登记，核实来源文件、元数据或账本冲突，或请用户在工作台确认内容版本。 |
| `resolveBlocker` | 查看并处理当前阻塞项或待澄清问题。 |
| `continue` / `complete` | 按当前个人阶段或团队轮次继续推进，或确认全部阶段已完成。 |

### 历史 Rust 单机工作台退役命令说明（W2-DEF-01）

以下单机生命周期写入与任务查询入口已在 Node.js `3.25.x` 工作台中退役，调用将直接返回明确指引错误：
- `workbench query --entity task`、`workbench impact`
- `workbench progress *`（含 `begin` / `set-goal` / `report` / `confirm` / `reconcile` / `cancel-goal` / `reopen-goal` / `observe-inputs` / `quality` / `research-sources`）
- `workbench review-materials`、`workbench lifecycle-confirm`、`workbench lifecycle-auto-confirm`
- `workbench lifecycle-issue --input ...`（不带 `--input` 的只读查询继续支持）

历史说明（仅用于查阅 `3.24.x` 及更早 Rust 单机版旧记录）保留如下：

### 核查关联 Spec

`workbench impact` 读取本轮 Spec 所属和参与工程的已登记材料、阶段证据及现有提醒，包含已完成的 Spec。执行前可保存返回的 `result.baseline`，收尾时传入实际变更。每个 `--change` 写成工程 ID 与工程相对路径，以半角冒号分隔。被 Git 忽略但已登记的原型产物也可传入。

```sh
yss workbench impact --spec-id "$YSS_IMPACT_SPEC_ID" --json | jq '.result.baseline' > before.json
yss workbench impact --spec-id "$YSS_IMPACT_SPEC_ID" --change "$YSS_IMPACT_PROJECT_ID:prototypes/example/dist/index.html" --baseline before.json --json
```

结果列出路径交集、关联阶段、报告 ID、验收引用及下一步。已有提醒为 `existing`，可比基线之后新增且命中变更的提醒为 `new`，归属待核实为 `unknown`。路径交集用于定位候选，由执行者按原条款和验收核实。核实结果沿用 `review-materials`、`progress report` 及 `progress reconcile` 保存和回读。

### 自动核实并确认生命周期

`progress set-goal`、`progress report` 和 `progress reconcile` 在同一写入事务内核对当前目标和实际进展，依次记录达到条件的规格、验证和最终目标确认。对已保存的进展，可直接运行以下命令，效果与 `progress reconcile` 相同。

```sh
yss workbench lifecycle-auto-confirm --help
yss workbench lifecycle-auto-confirm --spec-id "$YSS_SPEC_ID" \
  --request-id "$YSS_AUTO_CONFIRM_REQUEST_ID" --json
```

沿用原 `--data-dir`。命令返回写入回执，阶段状态和证据提示通过 `lifecycle-status` 查看。自动记录的 `origin` 为 `automatic`，`source` 为 `YSS 自动核实`。旧记录和人工决定可省略 `origin`。对同一目标版本明确作出的退回优先于自动确认。响应不确定时用同一 `--request-id` 和原参数重试。

各阶段和步骤继续按实际工作完成。自动核实还需本轮采用的必验项都有适用依据，已安排的定向审查有结果，并达到实际终点。可从 `lifecycle` 或 `lifecycle-status` 的 `result.progress.acceptance` 查看通过数、分母和逐项结果。分母未知时显示「覆盖待核对」。合并终点绑定实际目标分支及候选，指定环境终点记录对应环境和候选。旧版结案可从历史查阅原依据。

### 记录生命周期的人工决定

```sh
yss workbench lifecycle-confirm --help
yss workbench lifecycle-confirm --spec-id "$YSS_SPEC_ID" \
  --goal-version "$YSS_GOAL_VERSION" --stage verification \
  --scope="$YSS_GOAL_SCOPE" --evidence-digest "$YSS_EVIDENCE_DIGEST" \
  --source="$YSS_DECISION_SOURCE" --decision confirm \
  --request-id "$YSS_CONFIRM_REQUEST_ID" --json
```

用户对实际范围与版本另有明确决定时，可使用 `lifecycle-confirm` 记录。阶段可选 `spec`、`verification`、`delivery`，分别对应规格、业务验收、最终目标。`--decision` 按真实决定传入 `confirm` 或 `reject`，`--source` 填实际确认人或决定出处。

在同一数据目录用 `lifecycle-status --json` 读取 `result.specId`、`result.progress.goalVersion`、`result.progress.goal.scope` 和 `result.progress.evidenceDigest`，分别传给 `--spec-id`、`--goal-version`、`--scope` 和 `--evidence-digest`。范围原样传入。摘要由工作台生成，用于核对决定所采用的进展快照。写入时会核对当前目标、范围、证据和阶段条件，变化后重新核实用户决定适用的版本。

JSON 信封的 `command` 为 `workbench.lifecycle-confirm`。响应不确定时，可在同一数据目录沿用原参数和 `--request-id` 重试。原请求已提交时返回原回执，同 ID 参数变化时返回冲突。新决定使用新的请求 ID。生命周期确认绑定目标及阶段证据，主 Spec 的内容确认入口见 [工作台说明](workbench.md#主-spec-与内容确认)。

### 从项目工单共享推进 Spec

`workbench lifecycle-issue --spec-id "$YSS_SPEC_ID" --json` 读取已配置 tracker 的当前工单、采用版本、执行计划和经核对的步骤状态。查看和登记无需创建工单。

需要写入时使用 `--input` 并沿用相同数据目录。首次授权推进使用 `start`，提供稳定的 `requestId` 及带 `steps` 的 `goal`。 自动复用已有工单时按正文单独一行的 `Spec: <源仓库身份>/<仓库相对路径>` 核对，发现多个匹配时保留候选供核对。每步指定稳定标识、阶段、标题、前置步骤与验收引用，可指定负责工程。接手已共享的轮次时可省略 `goal`。回执待核对时沿用原请求标识，或提交 `resumePending` 查找已生效结果。

目标明确后，用返回的 `version` 和 `setTarget` 补录待明确的终点。通过 `updatePlan` 保存范围内调整后的步骤。同一阶段同一工程有多个步骤时，在 `scopeRefs` 中用 `step:<标识>` 绑定所报步骤。验收引用、工程版本和凭据可按需附上。仅交接的轮次使用 `handoff` 终点，并记录实际交接完成。再次委托独立研发时使用新目标和新轮次。

已获共享授权的 Pi 作业可用 `spec_lifecycle` 读取并接手当前轮次。工单决策沿用回读的 `version`，报告沿用 `start` 返回的 `goalVersion` 与 `specDigest`。需要保留检查输入时，可在执行前调用 `observeInputs`，提供 `projectId` 及工程内相对 `paths`。将返回的 `inputs`、`version` 分别放入报告的 `inputPaths`、`versions` 数组。采集凭据不写入工单。同阶段、同工程的多个步骤采用相同凭据时，可在一条报告的 `scopeRefs` 里列出多个 `step:<标识>`。

### 上报生命周期进展

`3.12.0` 新增以下入口，安装程序须先核实 `yss workbench progress --help`。

```sh
yss workbench --data-dir /absolute/personal-data progress set-goal --input /absolute/goal.json --request-id goal-request-001 --json
yss workbench --data-dir /absolute/personal-data progress report --input /absolute/report.json --request-id report-request-001 --json
yss workbench --data-dir /absolute/personal-data progress confirm --input /absolute/confirmation.json --request-id confirm-request-001 --json
yss workbench --data-dir /absolute/personal-data progress reconcile --spec-id <SpecID> --request-id reconcile-request-001 --json
```

`--input -` 从标准输入读取 JSON，最大 1 MiB。本节仅记录旧版 `progress` 接口。轻量 CLI 已退役此写入入口，个人阶段请向同一目录的在线服务提交 `spec-advance`。`--request-id` 标识一次逻辑操作，重试沿用原 ID 和原载荷。同 ID 不同内容返回冲突。响应不确定时先查询回执，命令错误中的 `requestId` 可用于核对。每次成功响应返回统一信封和事务 revision。

没有轮次也可查阅、审批和做已授权的独立工作。首次记录进展时可用 `progress begin --input` 提交 `specId`、实际采用的 `specDigest` 和本次 `stage`。交付终点暂不明确时沿原轮补齐事后取得的结果。用户明确委托到本地验收通过时，可在同一输入填入 `localAcceptance: true` 采用该终点。

`set-goal` 的 JSON 示例见对应 `--help`。在办目标调整通过 `--base-goal-version` 提交原编辑版本。使用 `result.spec.content.artifactDigest` 作为新目标的 `specDigest`。选择至少一个适用阶段，目标类型为 `environment` 时填写 `target.reference`。上报前对同一数据目录运行 `yss workbench lifecycle --spec "$YSS_PROGRESS_SPEC_ID" --json`，`YSS_PROGRESS_SPEC_ID` 使用已登记的 Spec ID。从 `result.spec.record.id`、`result.progress.goalVersion` 和 `result.progress.goal.specDigest` 分别取得报告的 `specId`、`goalVersion` 和目标采用的 `specDigest`。

用 `progress quality --spec-id` 查询本机委托与预算。调整时补充 `--goal-version` 和 `--input`，提交 `pause`、`resume`、`revoke`、`setRoundLimit`、`setProjectLimit` 或 `setPriority` 操作。撤销时填写 `projectId`，额度使用 `limit` 或 `null` 沿用上级。修复顺序使用 `references` 列出用户明确指定的验收或发现编号。

新验收引用可以沿用旧的 `specDigest` 保存为待采用项。明确采用当前 Spec 版本后，再按实际授权用 `{"kind":"authorizeAcceptance","references":["AC-03"]}` 启用相应项的自动续修。授权沿用本轮原工程写权与额度。

已明确允许备用工具时，`setBackup` 的 `backup` 提供实际核对的 `host`（`grok` 或 `dsh`）、`model`、`runtimeIdentity`、原主工程的 `projectId`、`repositoryKey` 和 `checkout`，记录 `shareSpecContext` 及 `edit` 的真实授权。填 `null` 撤销备用工具。能确认原作业未派发，或原作业已结束并已核对现有改动和新续修依据时，才选择备用。结果待核对期间保留原额度占用。原委托包含命令权限时，备用工具可由工作台在工程只读的离线沙箱复验。本轮上报保留和原反例的关联，原作业可在 `attempts[].resumedFrom` 回查。

`progress research-sources --project-id` 查本机调研来源。记录使用 `kind=record` 和稳定的 `id`、`title`、`reference`、`session`，有唯一明确归属时可填实际 `specId`。归属未知时可在原 Spec 详情认领，或按实际用户选择提交 `kind=claim`、`id` 和 `specId`。保存原出处及同一关联，不改变验收进度。

以下 `report.json` 示例用于目标范围内的规格阶段。替换占位值并按实际进展填写。`id` 标识一份报告，重试使用原报告 `id`、`--request-id` 和原 JSON，新报告使用新的 `id` 和 `--request-id`。

```json
{
  "id": "<本次报告的稳定 ID>",
  "specId": "<实际 Spec ID>",
  "goalVersion": "<实际目标版本>",
  "specDigest": "<目标采用的 Spec 摘要>",
  "stage": "spec",
  "role": "spec",
  "progress": "doing",
  "summary": "<已取得的实际进展>"
}
```

`role` 为 `spec` 时可省略 `projectId`，`backend`、`frontend` 和 `integration` 须填目标中与该角色匹配的实际工程 ID。按实际情况附 `scopeRefs`、`versions` 和 `evidence`。`validity` 默认 `current`，结果未知时显式填 `unverified`。每个证据项填写 `kind`、`label`、`reference` 和可选的 `outcome`。`versions` 可从 `result.progress.currentVersions` 选择本次采用的工程版本，提交记录候选的基准，工作树摘要覆盖相对该提交的 Git diff 与未忽略的未跟踪文件。干净工作树可只填完整 commit，含未提交修改时同时填写 commit 和摘要。

逐项实测写入实际候选的 `versions`。例如 `{"kind":"acceptance","reference":"AC-02","label":"保存失败后仍显示原草稿","replay":"提交时断开测试服务，再重新打开草稿","outcome":"passed"}`。已有测试记录用可回读的工程相对路径或 HTTP(S) 地址作为 `reference`，用 `acceptanceRefs` 标明实际覆盖项。规则明确要求业务签收时，该项实测后显示「待业务方签收」。本机目标可在 `set-goal` 输入中用 `acceptanceSignoffs` 明确登记适用编号。业务方可在验证阶段记录逐项签收，或由获授权的执行者依据实际答复用 `progress confirm` 提交 `acceptanceRefs` 和 `source`。也可用 `lifecycle-confirm --acceptance-ref <验收编号>`。

本机验证阶段可用相同的 `acceptanceRefs` 逐项退回，填写 `decision: reject`、实际决定出处 `source` 和退回原因 `sharedReason`。终端使用 `lifecycle-confirm --decision reject --acceptance-ref <验收编号> --shared-reason <实际原因>`，同时传入当前目标和证据。相同验收条件下，新的实测通过记录仍需由有权人确认所选验收项，才能解除退回。

失败记录持续适用，直到处置原反例。在凭证的 `resolvesFailures` 中记录 `reportId`、`disposition` 和 `reason`。选择 `repaired` 时，提供修复候选、原样重放的步骤和通过结果。已查明旧失败不属于本轮约定条件时，选择 `inapplicable`，留存排除依据和核对过程。

遇到明确的共用行为影响，执行者可在发起定向审查前上报 `targetedReview`，例如 `{"id":"review-importer","entries":["旧模板导入"],"state":"pending"}`。上报绑定受测候选。审查结果沿同一审查标识、入口及工程范围，按实际填写 `clear`、`needsAttribution`、`regression` 或 `unrelated`，在 `observation` 留下复验或归因依据。若需纠正已证实的回归为「与本轮无关」，用 `correctsReportId` 指向原回归报告并提供对照依据。结果可查 `result.progress.targetedReviews`。

局部报告可追加 `inputPaths`。执行检查前使用 `yss workbench progress observe-inputs --project <工程ID> --path <工程相对路径> --json`，可重复指定 `--path`。将输出的 `result.inputs` 和 `result.version` 分别加入 `inputPaths` 和 `versions` 数组。核实检查前后采用的是同一份输入，保留检查前采集的 `observedDigest`。输入覆盖实际共享代码、配置及生成输入，包括被 Git 忽略的文件。保存报告时会校验摘要，变化后需要重新检查。联调、合并和环境结果继续核对精确版本组合。

`progress confirm` 可用 JSON 记录明确的人工决定，示例见对应 `--help`。从同一状态响应取 `result.progress.goalVersion`、原样 `result.progress.goal.scope` 和 `result.progress.evidenceDigest`，`source` 填实际出处。阶段证据、目标或版本变化后重新核实适用性。人工更正在页面填写原因、绑定当前版本，可恢复自动判定。

详细 JSON 约定随模板分发到 `.template-spec/agents/workbench-progress.md`。工作台生成的 Agent 请求也携带当前身份和实际上报程序路径。能力缺失或报告失败时继续原已授权工作，记录待同步材料后核实补报。

### 取消目标和开启新一轮

先用 `lifecycle-status` 核对当前 `result.progress.goalVersion`。取消适用于当前尚未结束的目标，记录原因及操作来源。运行中的 Agent、CI 和工单继续由各自入口管理。取消或重开均须提供稳定的请求 ID，以便核对原回执。

```sh
yss workbench progress cancel-goal --spec-id "$YSS_SPEC_ID" --goal-version "$YSS_GOAL_VERSION" \
  --reason "$YSS_CANCEL_REASON" --request-id "$YSS_CANCEL_REQUEST_ID" --json
yss workbench progress reopen-goal --input /absolute/reopen.json --request-id "$YSS_REOPEN_REQUEST_ID" --json
```

`reopen.json` 包含当前已完成或已取消轮次的 `specId`、`goalVersion` 和本轮采用的 `goal`。`goal` 与 `set-goal` 的 JSON 输入同结构，`specId` 与外层一致。即使目标范围与原轮完全相同，`reopen-goal` 也会生成独立目标版本。回执中的 `result.goalVersion` 对应原操作，读取当前轮次仍使用状态查询。沿用自定义数据目录。超时时使用原输入及原 `--request-id` 核对结果。

已绑定作业和远端关联的迟到结果保留原轮归属。用 `lifecycle` 查看取消原因、轮次关系及迟到报告的核实限制。`progress.roundId` 表示本轮，普通目标编辑可以生成新的 `goalVersion`。写入仍使用实际采用的 `goalVersion`。

在新轮引用旧证据时，先核对当前验收范围、采用版本、实际输入及环境，再在本轮报告的实际证据之外添加 `kind: other`、`reference: "report:<原报告 ID>"` 和说明核实依据的 `label`。覆盖不足或已过期的证据仍显示待核实。合并和环境交付在交付阶段记录所选终点的实际结果。可附候选版本、合并链接、环境验收记录或运行日志。

### 核实一个 Spec 的关联材料

```sh
yss workbench review-materials --input /absolute/material-review.json --request-id material-review-001 --json
```

先对同一数据目录运行 `yss workbench lifecycle --spec "$YSS_PROGRESS_SPEC_ID" --json`。`specId` 取 `result.spec.record.id`，`observedDigest` 取 `result.spec.content.materialReviewDigest`。该摘要覆盖当前来源、已确认版本和已有材料绑定。绑定或来源发生变化时重新读取并核实。材料目标路径取 `result.spec.resources` 各项的 `record.target`，或 `result.spec.content.materialChanges` 各项的 `target`。

以下 `material-review.json` 示例记录一项采用新版的材料核实。替换占位值，`reason` 写本次具体核实依据。相同写入重试沿用 `--request-id` 和原 JSON。

```json
{
  "specId": "<实际 Spec ID>",
  "observedDigest": "<当前材料核实摘要>",
  "reason": "<具体核实依据>",
  "adoptLatest": ["<已关联且当前可读的本地材料路径>"]
}
```

- `adoptLatest` 填本次采用的新版材料路径，材料须已关联且当前可读。`keepConfirmed` 填仍采用原确认版本的共用资料或依赖的路径，须有原确认且当前材料可核对。每个路径只选一种处理方式。
- 普通核实省略 `bindings`，沿用已有绑定。调整绑定时传入完整显式绑定列表，每项填当前已关联的 `target` 和 `usage`。可选值为 `reference`（普通参考）、`follow`（整项属于本 Spec 的确认材料）和 `dependency`（实际依赖）。`dependency` 填可核对的 `scopeRef`，文本可另填 `section`，其 `start` 和 `end` 使用唯一完整行。候选对比和确认快照采用该选区，包含起止行。

该命令记录适用性和材料采用依据。新版内容确认仍在工作台由用户完成。已有确认、交付决定和问题答复继续按各自版本读取。`progress set-goal`、`progress report`、`progress confirm` 和 `review-materials` 的字段格式错误会提示对应的 `--help`，缺少顶层必填字段时会列出字段名。

轻量 CLI 不接触 SQLite。旧版数据接管、备份及存储维护见[桌面停服维护](desktop-build.md#停服维护)。

### 当前源码的浏览器操作

- 工程详情和“设置”的“工程维护”提供诊断、技能、接入、同步、脚手架、恢复和升级。先查看执行内容，核对后执行，作业在“执行记录”中查看或停止。根、Bundle、参数或文件变化时重新预览。
- “项目 → 产品 Home”导入现有 `REPOSITORIES.md` 或等价 README，核对字段后绑定本机工程。识别有歧义时使用字段映射或人工核对，仓库关系继续在原地图维护。地图变更后重新导入、核对并保存绑定。已独立核对身份和检出的本机工程也可从已登记工程添加。
- 在 DSH 打开「YSS 工作台」，进入对应 Spec 后选择「在 DSH 中继续」。在原生会话中核对采用版本和检出范围。 [在 DSH 办理 Spec](workbench.md#在-dsh-办理-spec)
- 从「全部执行记录」打开旧作业，查看当轮要求、日志和差异。已有隔离成果经核对后可接收。 [查看旧执行与接收成果](workbench.md#查看旧执行与接收成果)
- Spec 信息、问题答复和阶段进度可恢复已保存的本机草稿，并发修改按字段核对合并。内容区提供确认版本差异，旧记录缺少正文基线时保留其原确认历史。
- “设置 → 备份与恢复”生成一致备份。恢复到新的或空的数据目录后，复制目录路径，在桌面设置中选择并核对。

Bot 工作区继续提供助手和频道。独立 CLI 的 Spec 文件编辑与审阅命令沿用原有授权。远端关联读取采用 gh/glab 的已有认证。 [工作台说明](workbench.md)

### 主 Spec、问题回复与确认（3.4.1 起）

```text
yss workbench register --root /absolute/project --source docs/spec/2026-11-14-user-batch-import/2026-11-14-user-batch-import-spec.md --json
yss workbench register --root /absolute/project --source docs/spec/2026-11-14-user-batch-import/2026-11-14-user-batch-import-spec.md --refresh-only --json
yss workbench request --spec-id <SpecID> --json
yss workbench respond --spec-id <SpecID> --question-id OQ-01 --question-digest <SHA256> --kind answer --answer "用户已明确给出的答复" --request-id "resp-001" --json
yss workbench respond --spec-id <SpecID> --question-id OQ-02 --question-digest <SHA256> --kind defer --reason "等待外部方案" --impact "本期不提供导入" --excluded-scope "批量导入" --review-at 2026-12-01 --review-utc-offset-minutes 480 --request-id "resp-002" --json
```

上述示例使用默认个人数据目录；若桌面使用自选目录，所有查询和写入命令都须沿用相同目录，例如 `yss workbench --data-dir /absolute/personal-data register ...`。Agent 应直接沿用工作台生成的更新要求中的目录，不另选默认库。

`register` 按项目与主文件路径复用登记，保留启用状态并更新来源资源。新需求无约定时用固定创建日期与具体英文主题组成 key，主文件为 `docs/spec/<key>/<key>-spec.md`；旧 `docs/spec/topic/spec.md` 等合法路径继续支持。本次源码只归并无自身元数据的同目录同 key `-interaction.md` / `-design.md`，且要求主文档 resources 明确本地引用，kind 分别为 interaction / supplement 或 other。旧 `interaction.md → spec.md` 保留无元数据推断；旧主文件有元数据时须明确引用该本地路径，兼容原 kind。自身有有效元数据的文件、其他参考资料不因被引用而归并。个人资源和正文链接不代表新附件归属；旧无元数据文件仍可据链接推断阅读资源。

发现扫描遇识别错误会告警并跳过该候选；主文件 register/refresh 停用符合归属条件的旧附件记录，刷新附件本身不合并，个人备注、答复、确认和历史不删除。改名先核实新路径未被启用/停用记录占用，更新文件与资源链接，再编辑原 Spec 的主路径，最后 register 新路径并核对原 ID；不新增登记后再合并。编辑改路径指向已归属附件会拒绝。路径变化会使旧确认不再匹配，历史仍保留；详情见[工作台说明](workbench.md)。这些识别规则是本次源码行为，不能仅凭帮助中有同名命令就推断旧安装版本支持。

`respond` 只能记录用户真实答复或已同意的延期，不能代作业务决定；要求当前问题摘要，返回 `result.responseId`。延期须有原因、影响、排除范围，以及 `--review-at YYYY-MM-DD` 或 `--review-when 条件`；日期按 `--review-utc-offset-minutes`（默认 UTC）解释，关键问题须完整排除其受影响范围。`request` 的 `result.text` 保留当前问题数组。按 `question.id`、`digest` 和用途定位有效的 `response.id`，按本次授权回写尚未采纳的有效答复或延期。已采纳的决定供引用。若本次授权修订规则且业务前提确有变化，保留受影响的原问题 ID 并更新题意或影响，复读适用性后继续。变更、被替换或到期的记录单列历史原文和复查原因。工作台中选择「沿用原答复」后，仍需点击「保存答复」才产生当前问题的新答复 ID。

运行中的工作台通过个人目录中私有 `session.json` 调用既有本地鉴权接口写入，保持单进程锁与 revision 校验；服务未运行才直接打开 Store。不要分享该会话文件。内容确认仅由工作台用户明确操作，绑定范围和产物摘要，不能从个人 Status=done 推断。

这些能力从 3.4.1 起提供，未升级的旧版不会自动拥有；先以实际 `yss workbench --help` 核对。


### 按条款调整并采用 Spec

本节适用于声明 `spec-change` 能力的本机服务和配套 CLI。先核对 `yss workbench spec-change --help`。自定义数据目录时，在每个 `workbench` 后带同一个 `--data-dir`。查询不会登记新规格。下例假设主文中「可清空标签」和「清空后内容为空」各自唯一，分别属于 FR-01、AC-01。

```sh
status="$(yss workbench spec-change status --spec-id "$spec_id" --json)"
change="$(printf '%s' "$status" | jq -c --arg op "$operation_id" --arg decision "$decision_id" '
  .result | {operationId:$op, decisionId:$decision, baseDigest, sourceDigest, checkoutDigest,
    groups:[{id:"labels",clauses:["FR-01","AC-01"],edits:[
      {path:.sourcePath,before:"可清空标签",after:"清空标签后回焦"},
      {path:.sourcePath,before:"清空后内容为空",after:"清空后内容为空且焦点返回输入框"}
    ]}]}')"
printf '%s' "$change" | yss workbench spec-change preview --spec-id "$spec_id" --json
```

由原会话提供真实决定标识 `decision_id` 和稳定的请求标识 `operation_id`。首次采用的 `baseDigest` 为 null。正文支持 2 MiB 以内的 UTF-8 文件，命令从标准输入接收最多 256 KiB 的局部修改 JSON。每个 `before` 必须在应用前一片段后仍唯一。新增可将原定位片段连同新增文字放入 `after`。删除片段需说明 `reason`，删除已采用条款还要在同组 `exclude` 中给出 `id` 和获准排除的理由。只核对外部工具已保存的修改时可省略 `edits`。

同一组一起采用，只有可独立生效的变化才分组。每组可带 `answers`，按 `questionId`、`responseId` 引用已有答复。关联材料默认取本规格的本地非参考资源。通过 `materials` 指明对应的 `path`，原型可附 `inputs` 列出实际使用的页面源码路径。原型修改指向源码，生成文件由构建产生。预览不启动构建，也不写入采用记录。

已有写权的直接会话可提交原请求。需核对差异的入口同时传入预览返回的 `authorization`，版本或材料变化后先重新核对。检查各组 `state` 和 `impact`，仅 `adopted` 表示本机已采用。

```sh
printf '%s' "$change" | yss workbench spec-change apply --spec-id "$spec_id" --json
yss workbench spec-change status --spec-id "$spec_id" --operation-id "$operation_id" --json
```

断线先查原回执。修复所列缺口后可重送同一命令，或给 `apply` 传入仅含原 `operationId` 和 `"resume":true` 的对象。请求标识相同但内容不同会被拒绝。账本待落盘时沿用 `ledger-retry`。普通查询用 `request` 查看已采用正文、未纳入条款和团队进度，`query --reminder signoff` 可筛选待本人签收事项。

**提交团队变更**需要独立的明确共享指令。给同一 `preview` 或 `apply` 传入 `kind` 为 `declareChange` 的团队动作。使用单独的 `operationId`，将 `request` 的 `progress.teamProjectId`、`roundId`、`goalVersion`、`teamRevision` 分别填入 `projectId`、`roundId`、`goalVersion`、`revision`。只带获准共享的 `reason`、决定来源 `source`、受影响步骤 `steps` 及按需限定的 `items`。本机补丁和私人草稿均留在原处。结果不明时用 `yss workbench spec-change status --spec-id "$spec_id" --team --operation-id "$team_op" --json` 核对团队回执。收到声明和正式纳入目标分别记录。

### 从独立 CLI 编辑 Spec 指定文件

`workbench spec-edit` 从标准输入读取完整的新内容，适用于已采用 Spec 所属 Git 工作树中的已有 UTF-8 文本文件。文件上限为 2 MiB。传入工作台实际使用的数据目录时，在每条命令的 `workbench` 后加同一个 `--data-dir`。

```sh
yss workbench spec-edit --spec-id "$spec_id" --path docs/example.md --dry-run --json < revised.md
yss workbench spec-edit --spec-id "$spec_id" --path docs/example.md \
  --authorization "$reviewed_authorization" --request-id "$request_id" --json < revised.md
yss workbench spec-runs --spec-id "$spec_id" --json
```

已知请求 ID 时，可用 `workbench spec-runs --spec-id "$spec_id" --request-id "$request_id" --json` 直接查询该轮。由 DSH 发起的本地编辑回执另外显示原生会话标识。提交响应丢失时先查原轮。事务结果仍待核对时，沿用同一轮并检查原工程的恢复状态。

只读核对先用 `workbench spec-checkout --spec-id "$spec_id" --json` 取得采用版本和检出摘要。使用 `workbench spec-review --spec-id "$spec_id" --spec-digest "$spec_digest" --checkout-digest "$checkout_digest" --request-id "$request_id" --json` 核实二者仍相符，并为本地只读轮保存零写入回执。该命令只核实本机登记、版本和检出。独立 CLI 不发起模型请求。只读轮的请求 ID 无法提交编辑。

`workbench project-list --json` 只读列出启用的登记工程。工程名称相同时，可按返回的工程 ID 和本机根目录区分，再用 `workbench query --entity spec --project <工程ID>` 查询对应规格。

独立 CLI 提交结果未知且查询尚无记录时，可执行 `workbench spec-edit-resolve --spec-id "$spec_id" --request-id "$request_id" --json`。如果确认未受理，同一请求 ID 后续到达时会被拒绝。需要继续办理时，重新预览并为新一轮明确授权。

预览给出采用版本、当前检出、目标文件和前后内容。核对后，在第二条命令填入预览返回的 `authorization`，为本次提交分配一个稳定的请求 ID。变更目标、版本、检出、原文件或拟写内容时需重新预览。相同请求 ID 和授权用于查询原回执，未知结果保留待核对状态。提交需要拿到同一数据目录的写入锁，已有工作台服务持锁时可退出该服务后提交，历史查询可继续使用。

DSH 插件通过同一数据目录读取本地编辑回执，显示本轮授权文件和已保存的前后内容。

### 核对旧作业和恢复草稿

旧版 `recovery-inventory` 和 `recover-desktop-draft` 仅供原版本在隔离备份上取回历史作业和 Pi 草稿。轻量 CLI 不直接访问数据库。新作业按原请求号在桌面工作台核对。
