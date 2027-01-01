# Rust CLI · 工程变更与事务设计

[返回架构总览](README.md) · 适用 `init`、`attach`、`sync`、`skills ensure` 及工作台中的同类操作。升级与恢复同步收紧执行意图和目标绑定。`doctor`、`skills list`、脚手架仅调整共享查询、编排或事务边界。

**设计目标**　只凭一份预览报告无法启动写入。对于同一个现场和请求，CLI、工作台应得到相同的文件处置、收据和冲突依据，同时保留各自的交互协议。

## 1. 外部接口与内部模块

从 [CLI 分派](../../../src/cli.rs#L907) 和 [Worker 请求](../../../src/workbench/engineering.rs#L1052) 两个实际入口向内收敛。保留 [库入口](../../../src/lib.rs)、命令名、参数、退出码、JSON 信封、错误上下文、公共函数和现有路径。下表的新增名称为建议，均在当前 crate 内实现。

| 位置 | 对外职责 | 从现有实现迁入或保留的内容 |
|---|---|---|
| `src/cli.rs` 及私有 `cli/` 子模块 | 参数到用例请求，结果到文本或 JSON | 拆开命令定义、请求转换、参数错误、输出。保留 clap 名称、别名、帮助、`--json` 和信号处理 |
| `project/mod.rs` | 稳定门面 | 保留 `plan/execute/list_skills/doctor` 及请求类型。只向 crate 内提供工程预览和复核能力 |
| `project/plan.rs`、`project/intent.rs` | 解析安装意图、采集快照 | 用请求变体替代八元组，校验根身份、既有收据、安装范围、变量、显式技能和未完成事务 |
| `project/render.rs` | 生成目标文件及描述符 | 保留变量渲染、产品 Home、相邻工程、控制目录保护及平台可观察文件模式 |
| `project/decision.rs` | 逐路径决策和整批约束 | 输入不可变事实，输出动作、收据、冲突。没有磁盘、CLI、JSON 或工作台依赖 |
| `project/materialize.rs`、`project/report.rs` | 实际写入载荷和外部投影 | 同一决策分别生成事务或新树、显示结果、稳定摘要及后续指引 |
| `workbench/engineering.rs` 及私有子模块 | 外部 Worker 适配 | 拆为目录与技能读取、工程请求转换、预览证据、动作分派。移除对 `project::Action` 的匹配 |
| `transaction`、`fs` | 唯一的文件提交与恢复路径 | 复用现有根句柄、锁、文件操作、日志和平台防护，保留脚手架与工具升级的专有约束 |

### 1.1 让执行意图独立于报告

以下为内部接口草图，省略生命周期和错误类型细节。`PreparedChange` 及 `VerifiedChange` 字段私有，不能由 JSON 反序列化、复制或通过公共构造器创建。`VerifiedChange` 封装本次调用中经复核并允许执行的变更，不提供额外权限，也不作为跨进程凭证。

```rust
enum RunMode { Preview, Apply }
enum PathAction { Create, Replace, Delete, Keep, Unchanged, Conflict }
struct PathDecision {
    action: PathAction,
    next: Option<ManagedFile>,
}
enum PreparedAction {
    Unchanged,
    Publish { parent: RootIdentity, name: RelPath, tree: RenderedTree },
    Commit(ChangeSet),
}

fn decide_path(input: PathFacts<'_>) -> PathDecision
fn prepare(bundle: &Bundle, intent: InstallIntent) -> Result<PreparedChange>
fn preview(change: &PreparedChange) -> ProjectReport
fn apply(verified: VerifiedChange, cancel: &Cancellation) -> Result<ProjectReport>

```

- CLI 从原始请求确定 `RunMode`。预览仅投影，不调用写入器。直接执行时在本次调用内构造写入分支，消费本次准备结果。最终指引由同一投影函数按操作和运行模式生成。
- Worker 预览只输出已有 `EngineeringPreview`。执行请求重新采集现场、生成预览投影、复核全部证据，成功后才在同一调用内进入写入分支。复核结论与对应变更由同一个私有对象承载，禁止以 A 的核对结果提交 B。
- 由私有构造器消费刚复核的 `PreparedChange` 生成 `VerifiedChange`，`apply` 只接收这个对象和取消信号。对无副作用的逐路径规则无需 trait 或仓储层。
- 兼容 [ProjectPlan](../../../src/project/mod.rs#L46) 公开的 `root/report`，内部保留不可变原根、执行模式及变更。旧 `execute(plan, cancel)` 比较公开字段与内部依据，根或模式被篡改就拒绝，禁止把 `dry_run=true` 改为 `false` 触发写入。反向改写同样拒绝且不写盘。其余展示值从内部结果重新派生。当前唯一已知的内部改写者 Worker 必须在同批切换。外部 Rust 调用者若依赖修改报告执行，属于需要明确披露的兼容收紧。
- [UpgradePlan](../../../src/updater/mod.rs#L23) 同样保留公开形状。[离线预览](../../../src/updater/mod.rs#L130)可能仍持有 `New/Transaction`，而[执行入口](../../../src/updater/mod.rs#L240)读取可修改的报告。由 `updater` 私有保存原根、初始模式和已验归档身份。预览统一丢弃可写载荷，在线、离线均不可通过修改报告或替换目标根转成安装。显式执行重新走 `prepare`，继续核验平台、版本、摘要和安装约束。升级与工程变更各自持有私有类型，避免借用工程收据规则。
- `decision` 复用现有 `ManagedFile`、`FileDescriptor` 等值类型。把状态读取与这些数据定义分开，保留原序列化语义和公开导入路径。仅 `materialize` 拿到文件字节和事务构造能力。读取失败与缺失文件在转为 `PathFacts` 前分开。
- 不给 CLI 增加保存、导入或批准计划的入口。工作台已有预览记录仅供复核。

## 2. 文件处置决策

`PathFacts` 包括已校验的相对路径、旧收据项、现场快照和目标描述符及所有权。文件相等沿用 `FileDescriptor` 的长度、模式与摘要语义，身份和安全性另由文件系统守卫检查。`Managed`、`ManagedCustomizable`、`Generated` 属于受管类型。`UserOwned`、`Protected` 也可能出现在 `managed` 映射里。[所有权定义](../../../src/model.rs#L72) · [现行决策分支](../../../src/project/plan.rs#L319)

先按旧路径与目标路径的有序并集遍历。下表按顺序匹配，安全路径或读取错误在进入决策前返回，不能降级成文件缺失。

| 条件 | 现场 | 动作 | 下一份收据 |
|---|---|---|---|
| 有目标，目标或旧项为非受管 | 无旧项且现场缺失 | 创建初始文件 | 记目标描述符及所有权 |
| 同上，其余情况 | 任意 | 保留，不补回用户删除的文件 | 有旧项沿用旧项，无旧项不接管。问题跟踪文件按下述特例迁移 |
| 新增受管目标，无旧项 | 缺失 | 创建 | 记目标 |
| 新增受管目标，无旧项 | 已占用，包括内容相同 | 冲突 | 整批不写 |
| 新旧均受管 | 现场等于旧项 | 目标描述符变更则替换，否则不动文件 | 更新为目标项，允许仅所有权变化 |
| 新旧均受管 | 现场异于旧项或缺失，目标描述符仍等于旧项 | 保留本地内容或删除状态 | 沿用旧项 |
| 新旧均受管 | 现场、目标分别相对旧项发生变化 | 冲突，即使现场恰与目标相等 | 整批不写 |
| 目标已移除，旧项非受管 | 任意 | 保留 | 下一收据不再跟踪 |
| 目标已移除，旧项受管 | 缺失或仍等于旧项 | 缺失时不动，仍匹配时删除 | 移除旧项 |
| 目标已移除，旧项受管 | 现场有独立变化 | 冲突 | 整批不写 |

**历史特例。** `.template-spec/agents/issue-tracker.md` 从 `ManagedCustomizable` 转为 `UserOwned` 时，保留原文件和上次描述符，只迁移收据归属。`doctor` 对该用户所有路径的普通文件或缺失状态忽略内容差异，仍保留异常类型检查。

**整批规则。** 每条路径先进入守卫集合。创建 `.claude/skills/…` 的新视图时，检查变更后的 `.agents/skills/…` 对应文件。优先取本批新描述符，计划删除视为缺失，其余查原快照。无法证明一致则同时报告两条路径。保留现有冲突列表的两段顺序，先列逐路径冲突，再追加平台视图内部去重排序后的冲突。两段可能含相同路径，首轮不做全局去重。保留技能诊断和替代建议。[跨文件检查](../../../src/project/plan.rs#L534)

**收据和现有目录。** 保留 `yss.project` v1 格式及 `source`、`bundleDigest`、显式技能和变量。业务动作为空且收据描述符相等时才返回 `unchanged`。仅摘要变化也可产生 `record`。已有根先核对父路径并按原序生成目录操作，最后写收据。`init` 指向不存在的目标时验证父目录及空槽，通过 [publish_new_tree](../../../src/fs/publish.rs#L25) 发布。建议给内部发布入口增加原父目录身份与目标名约束。当前只在发布时重新按路径打开父目录，目标空置无法证明父目录还是原目录。将准备阶段的父身份与指纹核对使用的身份比较，发布前复核同一父句柄后再创建暂存目录，改名前复核绑定和目标空槽。已有空目录仍走事务。`attach` 只能接入已有、未安装的工程。[组装逻辑](../../../src/project/plan.rs#L434)

### 2.1 从准备到提交的目录约束

将根类型和先决条件传给已有写入器。目标约束由用例生成，`transaction` 负责在确定的时点调用复核，`fs` 提供句柄、身份与清单。不得由通用文件层猜测当前命令。

| 入口 | 准备与持锁复核 | 写入过程中与退出时 |
|---|---|---|
| 已有空根 `init` | [原空目录判断](../../../src/project/plan.rs#L87)会忽略列举失败。列举错误直接返回。加锁前确认空目录，锁后只允许本次已验证的控制目录及锁文件 | 首次业务写入前、写收据前及提交前，按实际进度比对目录、文件和本次控制材料。发现多余项立即停止，已进入事务则按日志恢复，保留第三方文件 |
| `attach/sync/ensure` | 在锁内重新执行[安装排他检查](../../../src/project/state.rs#L40)，包括旧标记、旧安装描述、`.yss/tool.json`、控制目录和原收据身份。工具安装反向检查工程收据 | 原有工程允许无关文件。只检查排他条件和声明的守卫范围。收据替换后校验本次新收据，不能仍拿旧收据做比较 |
| 新树发布 | [现有发布器](../../../src/fs/publish.rs#L78)逐个核对已创建项。将根及各级目录完整成员集与预期文件、显式目录及隐含父目录精确比对，复核类型、身份、模式与摘要 | 目标不存在才可改名，禁止覆盖。失败只逆序清理身份匹配的自建项。发现陌生内容、目录换身或无法核实就保留并报告。改名后再核对目标及收据，异常按已发布待核实处理 |

已有事务控制目录里的锁、备份、候选和日志只按当前事务归属放行，不把整个 `.yss` 当作例外。普通工程的非受管既有文件不纳入空根规则。目录枚举与改名之间仍存在非协作进程并发修改的窗口，使用已有平台防覆盖原语及改名后核对，不能承诺跨平台目录快照与改名原子一致。

### 2.2 贯穿案例

上次收据的受管文件 `F` 摘要为 A，用户把它改成 B。本次 `sync` 的模板仍为 A。决策为保留 B，收据继续记录 A。若模板随后升级为 C，旧收据仍能识别两方变更，整批返回冲突。若第一次同步时把 B 误记为已安装版本，第二次同步就可能覆盖用户修改。该案例应同时通过 CLI 预览、工作台预览和隔离根执行核对。

## 3. 桌面预览与提交协议

```mermaid
sequenceDiagram
  participant U as 工程面板
  participant N as Node 工程作业
  participant W as Rust Worker
  participant F as 文件系统
  U->>N: 请求预览
  N->>W: preview + request + dataDir
  W->>F: 只读采集并规划
  W-->>N: 报告、指纹、Bundle 摘要
  N-->>U: 既有 previewId
  U->>N: 显式执行 previewId + requestId
  alt 已有相同请求和预览
    N-->>U: 返回原作业
  else 新请求
    N->>N: 校验互斥，登记作业
    N->>W: execute + 原预览
    W->>F: 重读并计算当前报告及指纹
    alt 现场或输入已变
      W-->>N: 拒绝写入，请重新预览
    else 复核一致
      W->>F: 持锁复核并提交，或发布新树
      W-->>N: 提交或恢复状态
    end
    N-->>U: 按原作业核对结果
  end
```

`/api/engineering/execute` 受理后返回作业，Worker 的最终结果由作业状态呈现。上图最后一条表示随后核对，不要求 HTTP 阻塞至 Worker 结束。

1. 保持 [Worker](../../../src/bin/yss.rs#L19) 的单行请求、`--workbench-engineering-worker`、`yss.output` v1 和 `workbench.engineering-worker`。调用期间保持 stdin 打开，EOF 请求事务感知取消。保持 [Node 两端字节上限](../../../workbench-node/src/kernel/storage/engineering-worker.ts#L46)、错误码与 context。不要向拒绝未知字段的预览结构追加内部决策对象。
2. Node 保留同请求在途合并、请求复用冲突、原作业重放和队列写互斥。相同 `requestId` 配不同预览继续拒绝。当前 [UI 客户端](../../../ui/src/services/workbench-engineering.ts#L128) 在调用时生成请求号，[面板](../../../ui/src/components/EngineeringPanel.vue#L191) 对成功及异常都会使预览失效。不能假设再次点击调的还是原请求。若要支持断线续查，先让面板保存本次操作号并核对已有作业，缺乏可用查询能力时继续提示核实现场，禁止自动重投。
3. 用内部 `PreviewEvidence` 提供类型化的 `changes/preserved` 路径和 `generatedFiles`。工程安装分支仅对 `init/attach` 汇总实际新建的业务文件及其内容摘要，排除收据。前后端脚手架继续从各自的发布结果输出同名字段，排除 `.yss/scaffold.json`。Node 的[多工程创建](../../../workbench-node/src/contexts/bot-cognition/application/admin/project-operations.ts#L277)继续比对清单和 Bundle 摘要。
4. 现有 [fingerprint](../../../src/workbench/engineering.rs#L727) 包含完整预览报告。保留字段名、缺省处理、排序、`codec::encode_json` 的末尾换行与摘要算法。只将“从 JSON 反查路径”替换为类型化输入，禁止擅自扩充或缩小指纹范围。输出指引和执行状态在指纹复核后投影。

| 操作 | 保留的核对依据与例外 |
|---|---|
| 常规工程维护 | 请求、预览报告、生成上下文、Bundle 摘要、根身份、控制文件、变更和保留路径、旧收据路径、事务树及适用的目标项。根不存在则核对父目录与目标空槽 |
| `skillsList` | 重查结果、请求、上下文、Bundle 和根身份。保持少读范围，不为指纹打开无关受管文件 |
| `intoEmpty` | 使用报告中对父目录、目标、系统文件和 Git 内容的盘点。避免从父目录越过嵌套仓边界 |
| `pendingProduct` | 只输出拟建产品目录下的预览。父目录建立后必须重新预览，旧记录不能执行 |
| 升级 | 在线预览锁定具体版本，离线材料复核归档身份和摘要，下载后再次核对安装现场。分别呈现磁盘与当前进程版本 |

## 4. Bundle 与查询优化

**候选算法。** [当前选择算法](../../../src/bundle/selection.rs#L99) 对闭包中的每个技能遍历整个 Profile。保留依赖闭包的递归校验和输入校验，改为以下三个步骤。

1. 由默认技能并集显式选择生成闭包，保留未知依赖、循环和退役错误。用原有 `skill_for_path` 识别所有受支持宿主，不能只识别 `.agents`。
2. 以 `mode.base` 初始化有序结果。遍历 `bundle.files` 一次，所属技能在闭包时按现有规则写入。之后按有序闭包补足 `skillReferences`，仅填空缺。依赖其他技能的资料不会自动安装该技能入口。同步生成 `resources`，保留 `defaults/explicit/closure` 原义。
3. `skills list` 将收据按入口目录一次归集或按有序键读取前缀范围，复用同一 Profile 的可用技能集合。对相同输入维持迭代和报错顺序。禁止跨命令缓存现场快照。目标内容保留一份所有权，批量约束校验后只为选定执行路径构造载荷，避免 [add_create](../../../src/project/plan.rs#L516) 同时复制到事务和新树。

| 查询 | 事实来源 | 必须保留的区别 |
|---|---|---|
| `skills list` | 收据中的规范入口及该技能受管文件 | 借用文件不能算已安装。受管入口被目录占用为 `missing`，缺失优先于其他文件已修改 |
| 工程 `doctor` | 当前文件与上次收据、事务状态 | 同一目录占用可报 `modified`。仍保留入口对 Bundle 的校验和 Profile 校验 |
| `sync --dry-run` | 收据、当前文件和新模板 | 对比下一次变更，不能用诊断列表代替 |
| 桌面 `inspect` | 工程诊断、技能列表、工具诊断 | 保留三个独立结果及错误。CLI `doctor` 另有工具目录分派，Worker 的工程诊断不可误切到工具 |

调研用本地 Bundle 清单，Template `0f04b269a42e2296857ae477e5a30ead14603710`。按 7 个 Profile、2 个安装范围，逐一比较默认、全选、每个可用技能单独追加，共 478 组。内存模型比较选中文件映射与描述信息，差异为零。默认视图路径归属判定从 465,202 次变为 17,688 次。此数字不包含集合查找、闭包、显式资源合并、解压、文件读取或摘要校验，不能折算成命令耗时。保留 [Bundle 全量完整性检查](../../../src/bundle/mod.rs#L150) 以及旧 Profile 集合兼容。

## 5. 事务状态机与故障恢复

沿用 [Loaded::accept](../../../src/transaction/journal.rs#L492) 作为追加和历史重放共同的状态裁决点。先不改日志格式或提交顺序。

```mermaid
stateDiagram-v2
  [*] --> Preparing
  Preparing --> Prepared
  Preparing --> RolledBack
  Prepared --> Applying
  Prepared --> RollingBack
  Applying --> Committed
  Applying --> RollingBack
  RollingBack --> RollingBack
  RollingBack --> RolledBack
  Committed --> [*]
  RolledBack --> [*]
```

图中终态只表示业务文件事务已经结束，私有材料清理可能仍待处理。`apply` 仍在加锁前后预检，逐步核实根身份，收据落盘前和提交前重查进度。`apply_files_checked` 即使无操作也要执行取消与外部校验。工具升级、脚手架的空目标、业务文件各自保留现有约束。

| 观察结果 | 处理与恢复 |
|---|---|
| 写入前发现现场或版本变化 | 保留现场并返回原冲突类型，不调用事务写入。旧预览作废 |
| 未完成且原文件和日志可核对 | `recover --dry-run` 只预览。真实恢复先上锁再核对，按原日志回滚。多笔未完成、日志损坏或有第三方改动时拒绝猜测 |
| 已提交，`cleanup=pending` | 只允许安全清理。即便原命令报错，`context.transaction=committed`、`rollback=not-performed` 也要优先说明已提交，不能提示重做安装 |
| 根或事务目录身份改变，已提交且材料清理完成，或纯新增项目安装已完整回滚并有同计划的成功提交 | 列入 `retainedHistory`。回滚 ID 和成功提交 ID 的对应关系见 `retainedRollbacks`。仅有只读历史时不创建锁、不写日志。其他身份异常继续拒绝 |
| 新树发布中断 | 仅对本次新树操作解释 `phase=published`，结合目标、暂存身份与收据核实发布。发布前错误可能保留 `stagingPath`。新树没有原地事务日志，禁止调用 `recover` 猜测回滚或直接重跑 |
| 仅有 `renameApplied=true` | [通用改名](../../../src/fs/mod.rs#L687)也用于备份和候选移动。先看原地事务状态与回滚结论，再看发布阶段。单次改名成功不能证明整个命令已提交，缺少证据保留待核实 |
| Worker 消失或输出无法核实 | 变更操作保留 `recoveryRequired` 语义，查询操作区分不可用与未知。核对原作业、目录、收据及事务后再决定下一步 |

[事务错误映射](../../../src/transaction/apply.rs#L348)可能在提交后返回错误，目前 [Node 作业收尾](../../../workbench-node/src/kernel/storage/engineering-worker.ts#L352) 主要根据错误码分类。建议补充对已提交上下文的识别，复用已有 `recoveryRequired` 及错误详情，不改线协议。该项属于可观察的修正，需要独立覆盖“已提交但报告错误”场景。

### 5.1 恢复只处理复核过的事务

[Worker](../../../src/workbench/engineering.rs#L955) 完成复核后另调 [recover](../../../src/transaction/recover.rs#L61)，后者重新选取当前事务。若本来要回滚的 A 已被另一进程恢复，此时新出现 B，两次检查各自成功也无法证明选择相同。执行时按以下顺序绑定。

1. `transaction` 提供内部 `prepare_recovery`，在一次稳定的 [RecoverySnapshot](../../../src/transaction/recover.rs#L15) 上计算报告及动作。私有 `RecoveryIntent` 绑定根身份、事务目录、记录快照、原事务 ID 和操作数，动作区分回滚指定事务、清理指定终态集合、无操作。多笔待回滚仍拒绝。
2. Worker 用该报告复算旧指纹，在指纹采集前后检查快照不变，匹配后消费同一个对象。`recover_checked` 持锁复查完整快照和预检条件，任何差异均返回并发变更，不允许重新选择。纯预览、仅保留历史路径不因复核产生锁。独立 CLI 的 `recover(path, dry_run, cancel)` 也走相同内部实现。
3. [多工程恢复](../../../workbench-node/src/contexts/bot-cognition/application/admin/project-operations.ts#L712)只在原作业与预览匹配、作业完成、`job.result.id === recovery.transactionId`、`status=rolled-back`、操作数一致且清理已完成时，清除相应待恢复标记并允许重新预览。回滚完成但清理未完只提示核对清理，`unchanged`、错号、未知或字段缺失均保留原关联，禁止自动重装。普通维护的无事务清理分支单独判定。

### 5.2 有测量依据时再优化日志

**后续内部优化。** 将 [apply_operations](../../../src/transaction/apply.rs#L85) 的布尔值和可选参数按安装、业务文件、原地脚手架组合为受限枚举。将本次输入与取消及校验回调分开。先确认平台专用调用、旧日志读取和回滚路径，再清理无生产者的参数。对 `Loaded` 追加可重建的内存索引，按操作序号保存意图、备份、应用快照位置、恢复意图和已应用计数。仅在原状态机成功接受事件后更新。保持原事件数组和摘要链为权威，重复、乱序、越界及缺失记录的拒绝顺序不变。若追加 I/O 或校验失败，丢弃实例并从磁盘重新核实，不带着推测状态继续执行。

## 6. 替换顺序与验证样例

1. 先从同一只读快照调用旧判断和新判断，核对全部动作顺序、收据字节、报告字段、冲突路径和错误上下文。覆盖仅本地改动、双方改动、历史所有权迁移、技能退役、首次创建平台视图及仅收据变化。
2. 先一次性切换四个命令的执行意图与 Worker，随后按 `sync/ensure`、`init/attach` 两组迁移决策。两版二进制嵌入同一份 Bundle 字节。双向各建全新隔离根，旧预览交新 Worker 或反向，在同一原根、相同目录和文件身份下只执行一次。更换根身份、Bundle 或事务目录时应拒绝。复核冲突必须先于首次写入。写入开始后按原地事务或新树发布两种路径分别核查，禁止换实现重跑。
3. 用同一 Template、工具链、发布构建选项、目录快照和设备分别测量选择、加载、预览和完整命令。区分首次运行与热缓存，记录样本量、中位耗时、尾部耗时、峰值内存、路径判定及真实读文件次数。按相同输入比对完整 `Selection`、收据和错误，而不止文件数量。无稳定收益时保留简单实现。
4. 日志优化最后单独切换。先建立隔离根，再在准备、文件替换、收据写入、提交、清理处模拟中断。换二进制在原位读日志并恢复，双向分别验证。把中断事务复制到别处仅作拒绝样例，不能用于验证正常恢复。核对保留历史、拒绝第三方修改、重复恢复、Windows 原生替换及平台权限。未在目标系统运行的分支需列为未验。
