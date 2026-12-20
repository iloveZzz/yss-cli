# YSS CLI 使用与命令参考

本指南适用于 [Rust YSS CLI 当前源码](../Cargo.toml)。先运行 `yss version` 和 `yss --help`，以实际命令、参数和内嵌模板为准。[发布说明与安装包](releases/README.md)

## 选择操作

| 场景 | 命令 | 目标 |
| --- | --- | --- |
| 离线查看 CLI 许可证 | `license` | 输出内嵌的许可全文，`--json` 模式下读取 `result.text` |
| 新建项目 | `init` | 不存在的目录或空目录 |
| 接入已有工程 | `attach` | 尚未接入 YSS 的已有目录 |
| 更新项目内资源 | `sync` | 已接入 YSS 的项目 |
| 查看或补装技能 | `skills list` / `skills ensure` | 已接入 YSS 的项目 |
| 新建 Java 后端骨架 | `scaffold catalog` / `scaffold ddd` / `scaffold mvc` | 新目录，或显式 `--into-empty` 指定的独立空目录 |
| 新建 Vue 前端骨架 | `scaffold frontend` | 已有父目录下的新目录，或显式 `--into-empty` 指定的独立空目录 |
| 排查差异或恢复 | `doctor` / `recover` | 受管项目目录或 CLI 工具目录 |
| 本机 Spec 与工程工作台 | `workbench` / `workbench instances` | 个人数据、查看运行中工作台实例、工程维护与历史成果接收 |
| 检索已登记的规格 | `workbench snapshot` / `query --entity spec` | 当前可读的工程与规格来源 |
| 查阅原文、Playbook 依据、需求与验收 | `workbench spec-reader` / `spec-source` / `clauses` | 按已登记编号或精确主文件查询 |
| 核对工程文件与已有决定 | `workbench local-scan` | 离线读取 `docs/spec/**` 和 `.yss/spec-ledger/` |
| 记录获得明确授权的仓库决定 | `workbench local-decide` | 工作台离线或工程未接入时的整稿或条款决定 |
| 登记或同步原件 | `workbench register` | `--refresh-only` 仅更新已有登记 |
| 在线查阅团队规格 | `workbench team` | 按当前账号和项目权限读取 |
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

### 查阅规格、Playbook 及需求与验收

先核对 `yss workbench --help`。新版读取和登记要求已连接的服务提供 `spec-reader` 能力。CLI 按 `--data-dir`、`YSS_WORKBENCH_DATA_DIR`、匹配的活跃实例、默认数据目录选择。匹配多个实例时显式指定同一个数据目录。工作台未运行时在线命令返回 `NOT_READY`，不会新建库或启动服务。浏览器入口可加 `--no-open` 仅显示一次性链接，勿转发该链接。

```sh
source=docs/spec/topic/topic-spec.md
yss workbench instances --root . --json
yss workbench project-list --json
yss workbench snapshot --json
yss workbench query --root . --entity spec --q "$keyword" --activity all --json
yss workbench spec-reader --root . --source "$source" --json
yss workbench spec-source --spec-id "$spec_id" --json
yss workbench clauses --spec-id "$spec_id" --json
yss workbench clauses --root . --dimension ac --q "$keyword" --limit 50 --json
```

- `query` 可用重复的 `--project` 和 `--spec` 筛选，用 `--activity active|inactive|all` 选择登记范围，`--source-problems` 查找来源异常。单份个人规格用 `--spec-id` 或 `--source` 二选一。路径相对 `--root`，省略工程根时使用当前 Git 根。指定根查询找不到匹配工程时返回错误，避免扩大查询范围。
- `spec-reader` 的 `result` 给出可读的 `text`、`version`、`frs`、`acs`、`evidence` 和 `notices`。按原件核对来源、版本、条款、条件、实际观察与限制。`spec-source` 单独查文本与摘要。`clauses` 按单份个人或团队规格（`--team-spec-id`）查询原有条款，或按 `--dimension fr|ac` 检索列表，`--offset` 与 `--limit` 分页。
- 旧收藏中的进度筛选不影响查询。旧规格流程、问题答复、状态建议、轮次上报及相关历史命令已停用，旧写入直接拒绝。独立的作业查询、停止、错误处理和安全控制仍按各自授权运行。

### 登记和刷新来源

```sh
yss workbench register --root . --source "$source" --json
yss workbench --if-running register --root . --source "$source" --refresh-only --json
```

第一条用于获准的登记。第二条只刷新启用的已有登记。沿用同一工程和主文件，先核实实际 ID，来源异常时保留原文件。读取不自动写入。可选保存同步见新版模板 `setup-yss-harness` 的 `references/spec-hooks.md`。宿主配置由工程所有者维护，升级技能不会直接改写这些配置，已启用的旧钩子需按授权迁移。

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

### 离线核对原件和仓库决定

```sh
source=docs/spec/topic/topic-spec.md
yss workbench local-scan --root . --json
yss workbench local-scan --root . --spec-path "$source" --json
```

扫描本地 Markdown 和已有仓库决定，无需工作台。新主文件可直接使用 `docs/spec/**/spec.md` 或 `*-spec.md`，按需声明唯一 `<!-- yss-spec {"schemaVersion":1,"scope":"具体范围","resources":[]} -->`。旧稿的流程字段留在原文，无需补齐、修改或清除。

单份的 `result.approval` 和列表每行的 `approval` 分别给出原稿摘要 `sourceDigest`、已有决定 `decisions`、范围 `scope`、材料及限制。`matchesEntireDocument` 只说明当前原件与整稿决定的对应关系。`adoptedScope` 仅涉及明确采用的条款。遇到版本、共用条件或依赖变化时，回到原文核对。不要从旧版同号条款推断新版本已经获准。

### 按授权保存明确的仓库决定

只有在核实决定人、真实答复、适用范围、版本和仓库写权后，才将以下格式的 JSON 通过标准输入交给 `yss workbench local-decide --root . --spec-path "$source" --json`。使用刚核实的 `approval.basis` 和稳定的来源标识。运行中的工作台已经登记该工程时不绕过原实例的保护。

```json
{
  "authority": "repository",
  "action": "confirm",
  "actor": "实际决定人",
  "requestId": "review-123",
  "basis": "本次核实的 approval.basis"
}
```

- `confirm` 仅用于完整主文档和必要材料均有明确依据的情形。局部采用改用 `adopt`，`clauses` 给出明确的 FR 标题或 AC 表格行编号，例如 `["FR-01","AC-01"]`，`materials` 列出已核实的材料目标。范围不明时在原会话澄清。按授权修订正文、交互和原型后再核对真实版本。
- 补记原有决定时须具备补记权且原决定仍适用。可用 `history` 提供 `decidedAt`（UTC，Z 结尾）、`recordedBy` 和 `stillEffective: true`。不得携带私密聊天、设备路径或凭据。
- 保存只涉及对应仓库决定，原文保持不变。响应丢失时先复查同一版本和原请求。材料或已有决定变化后，核对实际差异再处理。认可、研发、签收和对外分享各沿已有授权。

### 直接读取团队规格

在原数据目录配置私有的 `team-client.json`，详见[团队来源及权限](workbench.md#团队来源及权限)。每次向新版团队服务在线核对当前账号，不读取旧缓存。服务不可用、版本不支持或授权消失时停止读取。

```sh
yss workbench team projects --json
yss workbench team list --project "$project_id" --query "$keyword" --json
yss workbench team show --spec-id "$team_spec_id" --json
yss workbench team locate --input - --json < source.json
yss workbench team artifact --project "$project_id" --digest "$digest" --json
```

`locate` 按项目与精确来源定位。文件示例为 `{"projectId":"product","source":{"kind":"file","repository":"git.example.com/group/project","path":"docs/spec/topic/spec.md"}}`。查询结果在 `result.value`，原件需另有权限并核验摘要。个人工程的决定或观察不会自动成为团队可见材料。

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
