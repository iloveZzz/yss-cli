# 团队 Spec 协作 × Bot 工程交付桥接

<!-- yss-spec
{
  "schemaVersion": 1,
  "scope": "将本机 Bot 工程交付、有界 Mandate 自驱、无损冻结候选与验证证据桥接至团队共享 Spec 轮次：支持默认绑定团队步骤、团队换版挂起防漂移、受控只读原件托管（脱敏与敏感 Fail-Closed 阻断）、人工核对一键上送与离线队列、个人与团队签收权分界、团队退回起草与跨成员异机接力修复，以及 Bot 总览团队联动；不包含旧 Rust 侧车退役、SQLite WAL 切换、独立 UI 原型与远程工单双向写回。",
  "contentStatus": "ready",
  "resources": [],
  "questions": []
}
-->

2026-12-07 · Wave 2 业务规格与验收（基于 Q8 与 W2-Q1～W2-Q7 澄清裁决起草；按 W2-Q7 复用既有界面并内嵌状态机与交互映射，无需独立 UI 原型；已通过独立只读上下文正文审查与定点复查并经用户正式确认采用）

## 采用版本与上游来源

本规格从 [《Spec 生命周期团队协作》](../2026-12-07-spec-lifecycle-team-collaboration/2026-12-07-spec-lifecycle-team-collaboration-spec.md) 与三条已收敛的 Bot 规格衍生，负责定义“单机 Bot 工程交付能力”接入“多成员团队共享 Spec 轮次”时的业务规则、权限红线、状态流转与跨端验收，不修改各上游规格已确立的单机个人行为承诺。

| 上游材料 | 位置与复用范围 | 版本或读取时点 |
| --- | --- | --- |
| 团队 Spec 协作基线 | [《Spec 生命周期团队协作》](../2026-12-07-spec-lifecycle-team-collaboration/2026-12-07-spec-lifecycle-team-collaboration-spec.md)（团队轮次单一在办、按项目授权、`view`/`report`/`accept`/`manage`/`origin` 角色、`delegatedBy` 受托降权、旧轮冲突检测、逐 AC 签收与离线待提交报告） | `dsh@b9c0bcc`（2026-12-07 读取） |
| Bot 工程交付基线 | [《Spec 驱动的 Bot 工程协作》](../2026-12-06-bot-spec-delivery/2026-12-06-bot-spec-delivery-spec.md)（隔离候选 worktree、无损冻结快照与 `.patch`、`losslessTreeOid`、GitLab/GitHub 双平台 CI 核验、逐项证据与单机人工验收） | `dsh@b9c0bcc`（2026-12-07 读取） |
| Bot 有界自治基线 | [《Bot 有界自治、受控验证与只读分诊》](../2026-12-07-bot-bounded-autonomy/2026-12-07-bot-bounded-autonomy-spec.md)（不可变 Mandate、Seatbelt 受控验证与副作用回滚、崩溃安全队列与单工程串行锁、`auto_review` 链式核对、`specDigest` 换版禁续跑） | `dsh@b9c0bcc`（2026-12-07 读取） |
| Bot 基础版与总览基线 | [《YSS 工作台 Bot 基础版》](../2026-12-02-workbench-bots/2026-12-02-workbench-bots-spec.md)（FR-32～FR-37 Bot 总览归并去重、双入口一致口径与导航回跳） | `dsh@b9c0bcc`（2026-12-07 已确认采用） |
| 底层架构与四端基线 | [《YSS 工作台 Node 服务底层架构演进》](../2026-12-07-workbench-node-architecture-foundation/2026-12-07-workbench-node-architecture-foundation-spec.md)（双向高敏写入 Fail-Closed、DSH 只读/可办理两档权限矩阵及 `stalled` 停滞态阻断） | `dsh@b9c0bcc`（2026-12-07 读取） |
| 现役团队实现现状 | `workbench-node/src/team/` 与 `transport/http/routes/team.ts`（仅作现役事实与限制依据：`team-serve` 独立运行、`delegatedBy` 仅交集 `view`/`report` 不承接 `origin`、支持本地离线报告队列与 `resolves`/`invalidate`/`autoClose` 契约，当前尚无受控原件托管且未将 Bot 交付纳入旧轮检出） | `dsh@b9c0bcc`（2026-12-07 实查） |
| 本轮业务澄清裁决 | Q8（签收权分界）与 W2-Q1～W2-Q7（2026-12-07 会话确认） | 见文末「本轮澄清裁决追溯表」 |

## 问题与目标

当前工作台已完成两条彼此独立的能力闭环：
1. **单机 Bot 工程交付**：单个操作者可在 Electron 桌面与 DSH 插件中以逐轮授权或有界 Mandate 驱动 Bot 在隔离 worktree 编码、运行 Seatbelt 受控验证与 GitLab/GitHub CI 核验，并产出无损 `.patch` 与 `losslessTreeOid`；
2. **多成员团队 Spec 协作**：团队成员可在无主工单条件下围绕同一 Spec 开启单一共享团队轮次、分步骤（`step`）上报证据并在 Electron / 浏览器逐条 AC 签收或退回。

但两者之间仍存在五处业务断点：
- **成果难以跨设备复核**：团队轮次仅存文字摘要与外部 `http(s)` 链接，Bot 产出的无损冻结 `.patch` 与原生 Seatbelt 验证日志留在执行者本机，异机验收人若不先等执行者推分支建 MR 就无法查看真实差异与验证输出；
- **轮次与步骤脱钩且缺少防漂移**：成员从 Spec 发起 Bot 交付时未绑定团队轮次步骤与 `goalVersion`，既可能多人重复办理同一步骤，也会在团队目标改版后继续白跑 Mandate；同时本机未结的 Bot 交付未被团队开轮前的旧轮冲突检出覆盖；
- **签收权与总览口径未分层**：启用团队共享轮次后，需要明确收紧 DSH 插件与受托 Bot 的签收权限（仅产候选并上报事实，逐 AC 团队签收统一收敛至 Electron / 浏览器），并在 Bot 总览清晰区分「待你上送」「团队退回待你修复」与「等待团队签收」；
- **多仓步骤锚点与跨成员接力缺失**：团队轮次只有一个主锚点 `goal.candidate`，难以同时表达前后端多仓步骤各自的 `baselineHead` 与 `losslessTreeOid`，也不支持原执行者离线后由其他获权成员下载受控 `.patch` 异机接力修复；
- **外发脱敏红线未定**：本机验证日志与差异上送团队共享端前，必须防范本机绝对路径与意外打印的凭据密钥外泄。

本规格的目标是在**零破坏既有单机个人 Bot 交付体验与团队协作既有安全基线**的前提下，打通上述五处断点：让执行者用 Bot 产出可复核的无损冻结候选与验证证据，经脱敏与人工核对安全上送团队共享轮次（支持离线暂存），由获权验收人在 Electron / 浏览器直接对照受控原件逐条签收或退回，并支持一键起草修复与跨成员异机接力。

## 范围与非目标

### 本次范围
1. **团队步骤默认绑定与旧轮冲突检出**：存在在办团队轮次时默认将新 Bot 交付绑定到选定步骤（保留显式「仅本机演练」开关），并将本机未结 Bot 交付纳入团队开轮旧轮重叠检出；团队目标换版或步骤归属受阻时挂起在途 Mandate。
2. **步骤级交付产物锚点（`deliveryArtifact`）与受控只读原件托管**：支持各仓步骤在维持整轮 `goal.candidate` 对账的前提下上报独立基线与 `losslessTreeOid` 锚点，并在团队共享端托管受项目 `origin` 角色、不可变摘要与体积上限保护的 `.patch` 与脱敏验证日志；上传前执行日志路径相对化与密钥 Fail-Closed 拦阻。
3. **人工核对一键上送与离线队列衔接**：Bot 冻结后先组装本机未入队「待核对草稿」，经操作者核对并显式提交后入队并上送团队轮次，复用离线队列与幂等回执对账。
4. **个人与团队签收权分界（Q8）**：单人本机 Bot 交付维持 Electron / DSH 可办理视图同权验收；绑定团队轮次后，DSH 只读视图严守纯只读，DSH 可办理视图与受托账号仅允许绑定在途工作与上报事实，团队逐 AC 签收、退回、改目标、作废与结案严格收敛至 Electron / 浏览器。
5. **团队退回一键起草修复与跨成员异机接力**：从团队退回 AC 一键生成只读起步的待审本机修复草稿；允许具 `report` + `origin` 权的团队成员跨设备下载受控 `.patch` 初始化隔离候选并接力修复。
6. **Bot 总览团队联动与 CLI 只读/受控上报一致**：在 Bot 总览统一呈现待上送、退回待修复与等待团队签收状态（Electron 与 DSH 双端同数），CLI 支持只读查询步骤交付摘要、按 `origin` 权限下载受控原件及提交已核对报告。

### 明确非目标与延期范围
以下事项显式排除出 Wave 2，不阻塞本规格确认与实现：

| 编号 | 延期或排除事项 | 排除原因与后续条件 |
| --- | --- | --- |
| **W2-DEF-01** | 旧 Rust 工作台侧车彻底退役与 SQLite `journal_mode=WAL` 切换 | 按 Q3 / W2-Q7 保持与 Wave 2 解耦；待 `0.1.35+` 双端稳态及剩余 Rust 接口迁完后单开独立 PR 推进。 |
| **W2-DEF-02** | 独立可操作 UI 原型工程（Vue + A2UI） | 按 W2-Q7 复用现有团队生命周期页、Bot 交付页与 Bot 总览布局，以本文内嵌状态机与交互映射对齐，不另建原型仓。 |
| **W2-DEF-03** | 远程工单（GitHub/GitLab Issue）双向写回与自动评论 | 沿用团队协作基线非目标，不向第三方托管平台自动发评或改状态。 |
| **W2-DEF-04** | 跨设备实时 Bot 对话流同步与多人同写同一候选工作区 | 执行会话与隔离 worktree 仍归属本机设备；跨成员协同通过团队受控 `.patch` 与步骤报告接力，不引入多写并发合并冲突。 |

## 角色、身份与核心业务对象

### 角色与身份分层

| 角色 / 身份 | 适用范围 | 核心允许动作 | 硬性禁止动作 |
| --- | --- | --- | --- |
| **本机个人操作者** | 未绑定团队轮次或显式选为「仅本机演练」的 Bot 交付 | 在 Electron 与 DSH 可办理视图同权发起、冻结、登记凭证并直接完成本机人工验收 | 不可将「仅本机演练」结果计入团队轮次进度或冒充团队签收 |
| **团队查阅成员（`view`，无 `origin`）** | 已获授权团队项目 | 在四端查看团队轮次进度、步骤状态、`deliveryArtifact` 摘要（仓库、文件清单、`losslessTreeOid`、验证结论） | 禁止读取托管 `.patch` 与验证日志正文（显示原件受限提示）；禁止上报或签收 |
| **团队原件查阅成员（`view` + `origin`）** | 已获授权团队项目 | 除 `view` 全部能力外，可只读查看/下载已受理报告关联的团队受控原件正文（`.patch`、脱敏验证日志）与获权外部原件链接 | 无 `report` 权时禁止上报或发起接力提交；无 `accept` 权时禁止签收 |
| **团队上报成员（`view` + `report`）** | 已获授权团队项目（且符合步骤 `assignee` 约束） | 绑定团队步骤发起 Bot 交付/Mandate、建立在途工作绑定、核对并提交团队报告（含脱敏预检通过的受控原件）；具备 `origin` 权时可下载他人受控 `.patch` 跨机接力修复 | 无 `accept` 权时禁止签收/退回；严禁绕过脱敏阻断上传疑似凭据 |
| **DSH 只读视图会话（`readOnly: true`）** | 任意只读嵌入入口 | 仅限既有白名单只读视图，查阅团队轮次与交付摘要（不放大既有只读权限） | **全量禁止**绑定团队步骤、发起写入、落盘/提交团队报告、跨机接力与团队签收 |
| **DSH 可办理视图会话（`readOnly: false`，本人团队账号）** | 绑定团队轮次的办理场景（经本机用户自己的团队账号连接） | 在本人项目授权内办理步骤绑定、运行受控 Bot / Mandate、查看原件（需本人具 `origin` 权）、核对并提交团队报告及发起跨机接力草稿 | **绝对禁止**团队 `decision`（签收/退回）、开轮、修改目标、处置旧轮冲突、作废证据或显式结案（Q8） |
| **受托 Bot 账号（`delegatedBy`）** | 独立受托凭证直连团队服务端 | 沿用现役最小权限交集基线，**仅承接委托人权限交集内的 `view` 与 `report`（不承接 `origin`、`accept`、`manage`、`admin`）**；仅可建立在途绑定与提交纯摘要/非受限报告 | **绝对禁止**读取/下载受控原件正文、上传或引用需 `origin` 权的原件、发起跨成员接力以及执行任何签收/退回/改目标/作废/结案操作 |
| **团队验收人（`view` + `accept`）** | 已获授权团队项目（限 Electron / 浏览器入口） | 在规格详情的团队生命周期页对照 AC 证据与受控原件（必查原件项须具 `origin` 权）逐条提交 `accept` 或 `return` | 禁止在 DSH 插件或通过受托身份签收；缺少必查原件或依据已漂移时禁止签收通过 |
| **团队负责人（`view` + `manage`）** | 已获授权团队项目（限 Electron / 浏览器入口） | 开轮、更新团队目标（含步骤改派并触发 `goalVersion` 升级）、裁决旧轮归属冲突、作废证据、取消或结案团队轮次 | 归属待核对覆盖必验项时禁止结案 |

### 新增与扩展业务对象

| 对象 | 业务含义与归属 | 关键属性与不变约束 |
| --- | --- | --- |
| **团队步骤绑定（Step Binding）** | 本机 Bot 交付任务与团队共享轮次中某一步骤的显式关联记录，归属该本机交付任务并在团队端留下在途作业绑定 | 记录 `projectId`、`teamSpecId`、`roundId`、`goalVersion`、`stepId`、`repository`、`specDigest`、`lockedItemIds`、`bindingId` 与绑定模式（`teamBound` / `localOnly`）；绑定模式一经受理创建不可原地静默切换（改绑或换模式须另开新任务） |
| **步骤交付产物锚点（`deliveryArtifact`）** | 附着在团队步骤报告上的结构化工程交付快照元数据，归属该条团队报告 | 包含 `repository`、`baselineHead`、`losslessTreeOid`、`frozenDigest`、变更文件数与路径/模式摘要列表、受控原件引用清单（`patchArtifact`、`logArtifacts`）与可选外部链接（MR/PR/CI `originalUrl`）；一经团队端受理即不可变 |
| **团队受控原件（Team Managed Artifact）** | 由团队共享端按项目隔离托管的不可变只读附件，用于跨设备复核无损 `.patch` 与脱敏验证日志 | 唯一内容摘要（SHA-256）、类型（`patch` / `verifierLog` / `ciLog`）、字节长度、来源报告与 `projectId` 归属；单份 `.patch` ≤ 4 MiB、单份日志 ≤ 256 KiB；未关联已受理报告的暂存/孤儿原件严禁被他账号查询或下载；严格受项目 `origin` 角色控制 |
| **待核对团队报告草稿（Unqueued Review Draft）** | Bot 冻结后在本机自动组装的未入队预览草稿，供操作者核对 AC 映射、脱敏扫描结果与拟附原件清单 | 归属当前冻结版本；尚未分配团队 `operationId`，不触发网络发送；允许编辑勾选原件、清理重冻或放弃 |
| **待提交团队报告（Queued Team Delivery Report）** | 操作者点击「提交至团队轮次」后落盘至本机离线队列的权威提交项（按团队源与账号隔离） | 绑定唯一 `operationId`、目标 `roundId`/`goalVersion`/`stepId`、固化本地不可变原件快照 SHA-256 与脱敏扫描指纹；状态严格沿用团队队列四态：`saved`（本地已存待提交）/ `unknown`（发出待核对回执）/ `review`（漂移、失权或核验失败待人工处置）/ `accepted`（团队已受理） |
| **跨成员接力来源（Handoff Origin）** | 成员 B 下载成员 A 的受控 `.patch` 在本机新建 Bot 修复任务时记录的只读溯源指针 | 记录原团队 `roundId`、`stepId`、原 `reportId`、原提交者账号与原 `patchArtifact` 摘要；B 建立自己的新 `bindingId`，后续新冻结与新上报严格归属操作者 B，不改写 A 的历史报告 |

## 业务规则

### FR-01 团队步骤默认绑定、仅本机演练开关与旧轮冲突检出

1. 当已连接团队服务且当前 Spec 所属项目存在**在办团队共享轮次**时，操作者在 Electron 桌面或 DSH 可办理视图从该 Spec 发起新的 Bot 工程交付，默认进入「绑定团队轮次步骤」模式：
   - 界面列出当前操作者有权办理的步骤（满足项目 `report` 权限，且步骤未指派他人——若步骤指定了 `assignee`，仅该负责人本人或经该负责人合法委托的受托操作可绑定）；
   - 选定步骤后，交付草稿自动锁定该团队轮次的 `roundId`、`goalVersion`、`specDigest`、`goal.candidate` 轮次锚点、该步骤对应的目标仓库身份及隶属该步骤的 AC 子集（遵循原交付规则：步骤内原 Spec 必验项不可放宽剔除）；
   - **在线建绑前置约束**：创建绑定团队的交付任务并建立团队在途工作绑定（取得团队端受理的 `bindingId`）须在团队端在线状态下完成；若创建时短暂断线，仅允许凭本地缓存的匹配 `specDigest` 步骤快照在本机保存**未启动的绑定草稿**及开展只读准备，**禁止在未取得在线 `bindingId` 前启动绑定团队的候选写入或签发 Mandate**（避免无绑定离线起跑后遇轮次取消无法按 `late` 留史或与改派冲突）。
2. 发起界面同时提供显式**「仅本机演练（不关联团队轮次）」**开关。选择仅本机演练时，任务显著标注「仅本机演练 · 不计入团队进度」，沿用既有单机交付与验收规则，**严禁向团队轮次提交报告或覆盖团队结论**；绑定模式（`teamBound` / `localOnly`）一经受理创建均禁止原地静默切换。
3. **本机 Bot 交付纳入旧轮冲突检出**：
   - **同设备开轮前置检出**：团队负责人在 Electron / 浏览器为某 Spec 新开团队共享轮次前，本机冲突扫描除检出既有本机/Git/主工单旧轮外，还须检出**当前设备本机可见的、未达终态的活跃非演练 Bot 交付任务**（包括手工/Mandate 进行中、挂起、已冻结待验收以及本机退回后仍有在途修订的任务；不含已取消、已通过、已绑定至其他已结团队轮次的历史记录，以及显式标注「仅本机演练」的隔离演练任务），生成可核对的本机旧轮候选提示；遵循跨设备私有数据边界，不越权读取其他成员设备私有库；
   - **开轮后发现重叠登记**：若团队轮次已开办后，发现某成员设备仍存在与新团队轮次步骤/AC 重叠的活跃本机 Bot 交付，由负责人在团队轮次登记该旧轮冲突，按团队协作基线将重叠范围标为「归属待核对」并暂停重叠范围的团队上报与签收直至负责人核对处置，独立范围继续推进。

### FR-02 团队目标换版防漂移与在途 Mandate 暂停规则

1. 已绑定团队步骤的 Bot 交付与有界 Mandate，在以下 **4 个必检时点**执行团队一致性核对（在线时实时核对，离线时核对最后已知有效版本并在重连后强制复核）：
   - ① 签发 Mandate 或派发逐轮编辑前；
   - ② 统一队列出队启动前；
   - ③ Mandate 每次自驱子轮继续或自动冻结前；
   - ④ 人工点击「提交至团队轮次」及离线队列重连发送前。
2. 核对发现以下任一漂移时，严格执行 **Fail-Closed**：
   - 团队轮次 `goalVersion` 已递增、或 `specDigest` 已变化、或该 `step` 已被修改（仓库/适用 AC/验收条件变化）或移除；
   - 该 `step` 或其所涉 AC 进入「归属待核对」暂停态；
   - 团队轮次已取消或已结案；
   - 当前操作者失去该项目 `report` 权限、团队账号已切换，或步骤 `assignee` 已改派他人。
3. **在途 Mandate 漂移处置（严守上游 `specDigest` 红线与不可原地切单机约束）**：
   - 上述漂移发生在 Mandate 自驱运行期间时，系统立即停止后续自驱子轮并将 Mandate 转入**「挂起待处置（团队目标已漂移）」**，完整保留当前隔离候选工作区与已产出的原生 Seatbelt 凭证，不自动丢弃改动，亦不盲交旧版报告；
   - 挂起处置按漂移性质严格区分：
     - **仅团队目标/步骤微调且 `specDigest` 未变**（且轮次仍在办、步骤仍有效、当前操作者仍具该步骤 `report` 与 `assignee` 资格）：允许操作者核对变更差异后显式重绑新版 `goalVersion`（必要时重建新 `bindingId`）并签发新修订继续；
     - **`specDigest` 已变（原 Spec 采用新版本），或轮次已取消/结案、步骤被移除、操作者失权/步骤改派他人**：**严禁续跑原绑定任务或原地重签**，仅允许选择①「退出自驱回归本机手工保留」（保留只读/候选工作区与历史证据供人工本地参考或另开新任务复用；**绝不原地改写为可走单机验收的 `localOnly` 任务，亦不计入团队进度**）或②「取消本任务」；若需按新版 Spec 推进，须按上游规则从新版 Spec 另开新任务。

### FR-03 多仓步骤交付产物锚点（`deliveryArtifact`）与无损冻结衔接

1. **整轮主锚点与步骤仓库快照分层**：
   - 团队轮次级 `goal.candidate` 继续作为本轮主目标锚点，用于整轮版本与步骤绑定对账（`bindWork` 与 `report` 的轮次锚点 `candidate` 继续严格匹配当前有效 `goal.candidate`，不破坏现役团队对账不变量）；
   - 每个步骤的团队报告可附带结构化 `deliveryArtifact`，精确表达该步骤实际仓库的冻结工程产物：
     - 必填字段：`repository`（须与所绑 `step.repository` 规范化仓库身份一致）、`baselineHead`（40 位基线提交 SHA）、`losslessTreeOid`（40 位无损提交树 OID）、`frozenDigest`（64 位冻结版本摘要）、`files`（变更文件路径、类型与文件模式摘要清单）；
     - 可选字段：`patchArtifact`（团队受控 `.patch` 原件引用与 SHA-256 摘要）、`logArtifacts`（团队受控验证日志原件引用与 SHA-256 摘要列表）、`externalLinks`（已核验的 GitLab CI / GitHub Actions 或 MR/PR 外部 `originalUrl`）。
2. **AC 级证据与受控原件显式绑定及防漂移**：
   - 报告中的每条单 AC 证据须显式声明自身依托的受控原件引用列表（例如关联本报告的 `patchArtifact` 摘要与/或对应 `logArtifact` 摘要）或外部 `originalUrl`，**绝不因报告顶层附有任意一份原件就默认该步骤所有 AC 均具备原件依据**；
   - 同一团队轮次内不同仓库的步骤（如前端 `step-1`、后端 `step-2`）各自在自己的报告中维护独立的 `deliveryArtifact`，互不覆盖；同一步骤提交新冻结版本的 `deliveryArtifact` 时，新的 `frozenDigest`/`losslessTreeOid` 及受控原件摘要必须纳入对应 AC 的 `itemVersion` 计算，确保验收人不会“看着旧补丁把新补丁签通过”。
3. **无损冻结前置约束**：仅当本地冻结版本具备完整的无损快照（含有效 `losslessTreeOid` 与无损 `.patch`）且冻结后候选工作树未发生漂移时，才允许将其作为受控 `.patch` 原件打包进待核对草稿；对于仅含旧版文件摘要的历史冻结快照，系统 Fail-Closed 拒绝上传为无损 `.patch` 原件（仅允许走「仅报摘要」或提供已核验的外部 MR/CI 链接）。

### FR-04 团队受控原件托管、脱敏 Fail-Closed 拦阻与 `origin` 权限边界

1. **按项目隔离的不可变托管与孤儿原件防泄露**：
   - 团队共享端提供按项目隔离的不可变只读原件托管，接收经授权上报的 `.patch` 与验证日志（Seatbelt 原生测试输出、CI 核验实证文本、只读核对报告摘要）。原件上传必须校验当前账号具备该项目 `report` 权限（且非受托 `delegatedBy` 账号）；入库校验内容摘要（SHA-256）、合法类型与体积上限；同项目内相同摘要原件按内容寻址去重且不可覆盖；
   - **孤儿/暂存原件严格隔离**：任何已上传但尚未成功关联到已受理团队报告的暂存或孤儿原件（例如报告提交因 409 换版失败或操作者放弃），**严禁被同项目其他成员（即使具备 `origin` 权）查询或下载**（须返回不可访问），仅允许原上传账号在同 `operationId` 幂等重试窗口内引用，超期由服务端清理。
2. **上传前日志路径相对化与敏感凭据 Fail-Closed 拦阻**：
   - 生成待核对草稿及正式上传前，本机工作台自动将**验证日志、命令回显与元信息文本**中的本机绝对路径（如当前工程根路径、候选 worktree 绝对路径、用户主目录路径）替换为相对路径或匿名占位符；**严禁改写无损 `.patch` 的任意字节**（保全 `losslessTreeOid` 逐字节无损一致性）；
   - 随后对拟上传的无损 `.patch` 与全部日志正文执行确定性敏感凭据扫描（至少覆盖：私钥头 `-----BEGIN ... PRIVATE KEY-----`、常见云/代码托管令牌前缀如 `ghp_`/`gho_`/`glpat-`/`sk-`/`AKIA`、`Authorization: Bearer/Basic` 凭据头、以及显式高熵密钥/密码变量赋值）；
   - **任一命中即 Fail-Closed 阻断带该原件上传**：界面高亮列出命中原件名称、脱敏预览位置（不回显完整明文密钥）、行号与命中规则类别。操作者只能选择：① 回到候选清理或重跑验证后重新冻结/复检；或 ② 显式取消勾选该受控原件，改为「仅报摘要（不上传该原件正文）」继续提交。**严禁自动将疑似密钥打码替换后静默放行上传**；对 `originalRequired: true` 的 AC，切换仅报摘要时系统须同步提示「该项缺少必查原件依据，需清理后重传受控原件或补齐获权外部 `originalUrl` 方可签收」。
3. **单件体积上限与超限回退**：
   - 单份受控 `.patch` 上限为 **4 MiB**，单份受控验证日志上限为 **256 KiB**（单次报告携带的证据条目数继续沿用现役团队报告上限 30 条）；
   - 超出上限时严禁静默截断伪造无损 `.patch`，系统明确提示实际字节数与超限项，并引导操作者改为「仅报摘要 + 推送远端 Git 分支/MR 或运行 CI 后附 `originalUrl`」继续上报。
4. **严格 `origin` 角色查阅与跨项目隔离**：
   - 团队受控原件严格锁定当前 `projectId`，禁止跨项目引用或按摘要探测；正文读取与下载接口强制同时校验当前团队账号对该项目具备 `view` 与 `origin` 权限（`delegatedBy` 受托账号不承接 `origin`，恒拒绝读取受控原件正文），且该原件确已关联到当前账号可见的已受理团队报告；外部 `originalUrl` 继续沿用现役 `originProjectId` 与项目 `httpOriginalOrigins` 校验规则；
   - 仅有 `view` 权（无 `origin` 权）的成员查看报告时，可见 `deliveryArtifact` 摘要（仓库、文件清单、`losslessTreeOid`、验证通过/失败结论与操作者身份），原件位置展示「原件受限（需要项目原件查阅权限）」；
   - 账号被撤销 `origin` 权、撤销 `view` 权、移出项目或切换团队账号后，后续访问立即被拒，本机缓存中已不可访问的受限原件正文须立即收起清理。

### FR-05 人工核对一键上送与离线待提交队列

1. **未入队「待核对草稿」组装与 `auto_review` 联动**：
   - 绑定团队步骤的 Bot 交付在手工冻结或 Mandate 自动冻结完成后（若 Mandate 预批准了链式 `auto_review`，则在 `auto_review` 完成或中止转待人工验收后汇入核对结论），**严禁自动向团队共享端外发数据**；
   - 系统在本机自动组装一条未入队的「待核对团队报告草稿」，预填目标团队项目、`roundId`、`goalVersion`、`stepId`、`bindingId`、逐条 AC 证据及所绑受控原件清单、`deliveryArtifact` 摘要与脱敏预检结论；仅模型回复文本或待核实项不自动映射为通过依据；若 `auto_review` 存在未处理的阻塞意见，核对区须显著警示「存在未处理跨仓核对阻塞意见」。
2. **显式提交入队、防篡改复核与幂等对账**：
   - 操作者在 Electron 桌面、浏览器或 DSH 可办理视图核对草稿内容、脱敏状态与原件清单后，显式点击「提交至团队轮次」：
     - 系统为本次提交分配全局唯一 `operationId`，固化所有拟传受控原件的本地不可变快照 SHA-256 与脱敏扫描指纹，按团队源与账号隔离落盘至本机待提交队列（状态 `saved`）；团队端幂等指纹必须同时覆盖报告主体与全部所附受控原件的 SHA-256 清单（同 `operationId` 替换原件内容必须被拒）；
     - 正式向团队端发出前，强制复核本地不可变原件快照字节与锁定 SHA-256 一致且脱敏扫描未命中（若本地暂存原件损坏、丢失或被外部篡改，Fail-Closed 转入 `review` 阻断发送）；
     - 若当前在线，先按 `operationId` 查询团队回执（已受理直接转 `accepted`），再在线核对 `goalVersion`、步骤归属与上报权限无漂移，依次完成受控原件上传与报告提交；
     - 提交前断线保持 `saved`（标明「待提交（离线）」）；发出后断线或超时转 `unknown`（标明「上报结果待核对」），重连后必须先按原 `operationId` 回查回执，确认未受理且版本仍匹配后才可由操作者重试，绝不产生重复报告。
3. **待提交期间漂移、失权与轮次结束处置**：
   - 重连核对发现团队目标已升级、步骤改派或仅撤销 `report` 权（仍保留 `view` 权）时，队列项转入 `review`（待核对），保留本机输入与原件供原账号只读查阅、修订或放弃，禁止继续提交；
   - 若团队轮次在待提交期间已结束（结案/取消）：存在有效原 `bindingId` 时允许按团队协作基线以 `late`（迟到记录）留史；无有效 `bindingId` 时阻断正常在办提交，若操作者确认转为「历史观察（`historicalObservation`）」，须显式确认并分配**新的 `operationId`**提交（不篡改原 `operationId` 记录），否则放弃，均不重启已结束轮次或改变已生效结论。

### FR-06 个人与团队签收权严格分界（Q8）

1. **个人本机模式（未绑定团队轮次或「仅本机演练」）**：继续沿用 [《Spec 驱动的 Bot 工程协作》](../2026-12-06-bot-spec-delivery/2026-12-06-bot-spec-delivery-spec.md) 与 [《Bot 有界自治》](../2026-12-07-bot-bounded-autonomy/2026-12-07-bot-bounded-autonomy-spec.md) 规则，Electron 桌面与 DSH 可办理视图保持同权，均可直接记录本机人工验收回执。
2. **团队共享轮次模式**：一旦 Bot 交付任务绑定至团队共享轮次：
   - 本机交付详情页隐藏/替换单机「直接验收通过/退回」提交按钮，主动作收敛为**「核对并上送团队轮次」**；
   - **DSH 与受托身份强约束**：DSH 只读视图全量禁写；DSH 可办理视图与受托账号（`delegatedBy`）严禁发起团队 `decision`（签收/退回）、修改目标、处置旧轮冲突、作废证据或显式 `close` 结案（服务端与界面双重拦截）；DSH 端仅提供只读状态与「前往 Electron 桌面或浏览器执行团队签收」引导；
   - **Electron / 浏览器正式团队签收与 `originalRequired` 逐项核验**：具项目 `accept` 权的验收人在「规格详情 → 团队生命周期」查看各步骤上送的 `deliveryArtifact`、受控 `.patch` Diff、脱敏验证日志与外部 CI 链接，基于最新 `itemVersion` 逐条 AC 提交 `accept` 或 `return`。对于 `originalRequired: true` 的 AC，仅当**该条 AC 自身证据**绑定了有效可访问的受控原件（或获权外部 `originalUrl`）、验收人具备对应 `origin` 权限且在 `checkedOriginals` 中显式核对该报告原件后，方可签收通过；
   - **终点证据与自动结案边界**：目标终点为 `merge` 或 `environment` 时，继续严格要求可核对的远端外部 `originalUrl`（本地 `.patch` 不可冒充已合并或已部署终点）；团队轮次若由负责人在 Electron / 浏览器开轮时显式配置了 `autoClose: true` 且全部适用条款与终点满足上游团队基线自动核实条件，仍按上游基线执行 `method: 'automatic'` 自动结案（DSH/受托身份本身始终禁止发起手工 `close`）；
   - **证据作废（`invalidate`）联动**：团队负责人作废某条已受理报告（或其中单条 AC 证据）后，其关联的团队受控原件继续作为不可变审计历史只读保留，但对应 AC 退出「等待团队签收」回到待补证/待复核；若该报告被整条作废，界面须显著标明「已作废」，禁止将其作为当前有效基线一键发起跨成员接力。

### FR-07 团队退回修复闭环与跨成员异机接力修复

1. **团队退回一键起草修复（严格对齐现役 `returned` 与 `resolves` 语义）**：
   - 当团队验收人在 Electron / 浏览器对某步骤下的指定 AC 提交「退回（`return`）」并写明原因后，原承接成员查看该 Bot 交付任务或团队步骤时，可见退回 AC 列表、退回人、退回时间与退回原因，并可点击「基于退回起草修复」；
   - 系统自动准备一份**只读起步的待审本机修复草稿**（新交付修订或待审 Mandate 草稿：仅载入受影响退回 AC、带入退回原因作为修订说明、继承原仓库与合规路径基线，**绝不自动授权写入或自动启动 Mandate**）；
   - 经人显式签发修复、重新冻结并上送新证据后：若原退回伴随 `fail` 证据记录，新报告对相应 `fail` 报告填写 `resolves` 解除失败计数；对于被验收人 `return` 退回的 AC，**原有效退回约束继续保持并标记「已有新提交证据待复核」**，直至团队验收人在新 `itemVersion` 下显式重新提交 `accept` 后解除退回。
2. **跨成员异机接力修复**：
   - 当原执行者 A 已上送含受控 `.patch` 的有效（未作废）报告，同项目另一名成员 B 在另一台设备发起「基于受控补丁接力修复」须同时满足：① 成员 B 具备项目 `report` 与 `origin` 权限（受托 `delegatedBy` 账号禁止发起跨成员接力）；② 目标步骤未设置专属 `assignee`，或已由项目负责人改派给 B（若步骤仍指派给 A，接力发起被拒并提示需先由负责人改派步骤负责人，具 `view + origin` 时仍允许只读下载查看 `.patch`；改派触发 `goalVersion` 升级后，A 的旧在途任务按 FR-02 自动挂起防双写）；
   - 接力初始化前核对成员 B 本机已登记目标仓库与 `deliveryArtifact.repository` 一致，且本机 Git 仓库存在对应的 `baselineHead`（缺失时 Fail-Closed 阻断并提示先同步远端仓库，原检出零改动）；
   - 工作台以 `baselineHead` 建立新的隔离候选 worktree，校验下载的受控 `.patch` 摘要并无损应用，强制核对应用后的提交树 OID 逐字节等于 `deliveryArtifact.losslessTreeOid`（摘要不符、补丁损坏或树 OID 不一致时立即清理临时 worktree 并阻断初始化）；
   - 初始化成功后为成员 B 创建新的本机 Bot 交付任务（只读起步，记录「跨成员接力来源」指向 A 的原报告与原件摘要，**严禁继承 A 的私有记忆、单聊历史或旧编辑授权**，并由 B 以自身账号向团队端建立全新的 `bindingId`，严禁复用 A 的 `bindingId`）；B 后续冻结上送的新报告严格归属操作者 B，A 的历史报告、原件与退回记录完整留存不可篡改。

### FR-08 Bot 总览与团队协作状态统一联动

1. Bot 总览在保留既有单机普通会话与个人工程交付归并口径的基础上，对已绑定团队共享轮次的 Bot 交付项按当前操作者真实权限呈现团队联动状态（同一事项跨任务详情、队列与团队视图合并仅计一条；Electron 桌面与 DSH 插件对同一操作者、同一范围与同一版本的共享记录保持**完全一致的待办计数**，团队逐 AC 签收统一在 Electron/浏览器的「规格详情 → 团队生命周期」办理）：

| 团队联动事实 | 总览归属分区 | 计入待办角标 | 卡片呈现与点击定位 |
| --- | --- | --- | --- |
| 绑定团队步骤的交付已冻结并生成未入队待核对草稿，或本地队列项处于 `saved`（离线待提交）/ `review`（敏感拦阻、超限或漂移待处置） | **待你处理** | 是（计 1 条） | 显示「待上送团队轮次」及具体原因（待核对 / 敏感阻断 / 超限待切摘要 / 离线待提交 / 漂移待核对），点击定位该交付任务的上报核对区 |
| 本地队列项处于 `unknown`（发出后断线结果未知） | **待你处理** | 是（计 1 条） | 显示「团队上报结果待核对」（仅本发起入口保留时标明「本入口待核对」），点击定位原上报请求回查 |
| 当前操作者承接或负责的团队步骤存在未解决的团队退回 AC，或已上送证据被作废待补证 | **待你处理** | 是（计 1 条） | 显示「团队已退回 · 待修复」或「证据已作废 · 待补证」及受影响 AC 与原因摘要，点击定位退回/作废详情与起草修复入口 |
| 报告已成功受理上送，正等待团队签收（无论等待他人签收，或本人同具 `accept` 权须前往团队生命周期页办理） | **进行中** | **否（不计待办）** | 显示「等待团队签收」（注明已通过/总必验 AC 数）；Electron/浏览器可点「前往团队生命周期页」，DSH 端仅展示只读状态与「请至 Electron/浏览器签收」指引（不渲染签收按钮） |
| 团队步骤全部适用 AC 已获团队签收通过，或团队轮次已结案/取消 | **近期结果** | 否 | 显示「团队已签收」或「团队轮次已结案/已取消」，点击按权限只读回看团队结论与原件摘要 |

2. **离线、降权、撤权与换号一致性**：
   - 团队服务短时断线时，保留最后一次成功读取的团队联动状态并标明上次同步时间与「待更新」，绝不伪造为已退回或失败；
   - **仅撤销 `report` 权（仍保留 `view` 权）**：保留本机已保存的待提交队列项供原账号只读查阅与放弃，标为不可提交（不静默销毁输入）；
   - **撤销项目 `view` 权、移出项目或切换团队账号**：立即隔离并收起受限团队卡片、退回原因正文、受限原件缓存与对应计数，新账号不可见也不可提交原账号的本地待提交草稿。

### FR-09 既有基线兼容、服务停滞保护与 CLI 边界

1. 未配置团队服务或未开启团队轮次的工作台，其所有单机 Bot 对话、交付、Mandate、L0 分诊与验收行为保持 100% 不变。
2. **异步 I/O 停滞态（`stalled`）保护沿用**：本机服务处于《Node 服务底层架构演进》定义的 `stalled` 态时，严格禁止新建团队步骤绑定、待提交队列落盘、团队提交写入与跨机接力创建 worktree，仅放行既有权限内的只读查询与在途 Mandate/作业紧急止损。
3. **独立 CLI 边界**：独立 CLI 支持查询团队轮次步骤的 `deliveryArtifact` 摘要、查询本机待提交团队报告队列、在具备项目 `origin` 权限时只读下载已受理报告的受控 `.patch` / 日志并校验 SHA-256 与 `losslessTreeOid`，以及在具备 `report` 权限时提交已通过本地脱敏复检的待提交报告；严禁通过 CLI 绕过敏感阻断上传、执行跨成员接力写入或执行团队签收/退回。

## 权限与入口边界矩阵

| 操作 | 单机个人 Bot（Electron / DSH 可办理） | 团队 · Electron / 浏览器 | 团队 · DSH 可办理视图（`readOnly: false`，本人账号） | 团队 · DSH 只读视图（`readOnly: true`） | 团队 · 受托 Bot 账号（`delegatedBy`） | 团队 · CLI |
| --- | --- | --- | --- | --- | --- | --- |
| 查看团队轮次与 `deliveryArtifact` 摘要 | 不适用 | 允许（需 `view`） | 允许（需 `view`） | 仅白名单只读摘要 | 允许（需 `view` 交集） | 允许（需 `view`） |
| 读取/下载已受理受控 `.patch` 与验证日志正文 | 本机直读 | 允许（需 `view` + `origin`） | 允许（需本人 `view` + `origin`） | 拒绝（不放大只读白名单） | **禁止**（`delegatedBy` 不承接 `origin`） | 允许（需 `view` + `origin`） |
| 绑定团队 `step` 并运行隔离 Bot / Mandate | 不适用 | 允许（需 `report` 且符合 `assignee`） | 允许（需 `report` 且符合 `assignee`） | **禁止** | 仅允许在途绑定（需 `report` 交集且符合 `assignee`） | 仅只读，不可启动写入 |
| 核对并上送团队报告（含受控原件 / 离线队列） | 不适用 | 允许（需 `report`） | 允许（需 `report`） | **禁止** | 仅允许纯摘要/无受限原件上报（需 `report` 交集；禁传需 `origin` 权原件） | 允许提交已核对报告（需 `report`，禁绕过敏感拦阻） |
| 跨成员下载受控 `.patch` 接力修复 | 不适用 | 允许（需 `report` + `origin` 且符合 `assignee`） | 允许（需本人 `report` + `origin` 且符合 `assignee`） | **禁止** | **禁止** | 仅可只读下载 `.patch` |
| **逐条 AC 团队签收（`accept`）/ 退回（`return`）** | 本机同权验收 | **允许（需 `accept`；必查原件项另需 `origin`）** | **禁止（仅引导至 Electron/浏览器）** | **禁止** | **禁止** | **禁止** |
| 开轮 / 修改目标 / 改派 / 处置旧轮冲突 / 作废 / 手工结案 | 不适用 | 允许（需 `manage`） | **禁止** | **禁止** | **禁止** | **禁止** |

## 异常、状态流转与内嵌交互说明

### 团队桥接全链路状态流转

```mermaid
stateDiagram-v2
    state "团队步骤已绑定(本机办理中)" as bound_active
    state "挂起待处置(团队目标漂移)" as drifted_paused
    state "冻结与脱敏预检" as freeze_check
    state "敏感拦阻或超限待处置" as sanitize_blocked
    state "未入队待核对草稿" as review_draft
    state "待提交队列(saved/review)" as pending_submit
    state "上报结果待核对(unknown)" as submit_unknown
    state "等待团队签收" as awaiting_team_accept
    state "团队已退回或证据已作废" as team_returned
    state "待审修复草稿(只读起步)" as fix_draft
    state "团队已签收或轮次结束" as team_settled

    [*] --> bound_active: "在线建立团队步骤绑定(FR-01)"
    bound_active --> drifted_paused: "团队换版/撤权/改派/归属待核对(FR-02)"
    drifted_paused --> bound_active: "specDigest未变时按新版重绑并重签"
    drifted_paused --> [*]: "specDigest变更或失权仅可退出保留只读或取消"

    bound_active --> freeze_check: "手工冻结或Mandate达标冻结(FR-03)"
    freeze_check --> sanitize_blocked: "命中疑似密钥或超4MiB/256KiB上限(FR-04)"
    sanitize_blocked --> bound_active: "清理候选或日志后重冻"
    sanitize_blocked --> review_draft: "人工显式切换为仅报摘要或外链"

    freeze_check --> review_draft: "脱敏通过生成待核对草稿(FR-05)"
    review_draft --> bound_active: "返回修改或重冻"
    review_draft --> [*]: "放弃草稿"
    review_draft --> pending_submit: "人工核对点击提交并分配operationId入队"

    pending_submit --> submit_unknown: "发出提交后断线或超时"
    submit_unknown --> awaiting_team_accept: "重连查回已受理回执"
    submit_unknown --> pending_submit: "确认未受理且版本仍匹配"
    pending_submit --> drifted_paused: "重连发现团队换版或失权"
    pending_submit --> team_settled: "轮次已结束按bindingId记late或新operationId记历史观察"
    pending_submit --> [*]: "人工放弃待提交项"
    pending_submit --> awaiting_team_accept: "在线复核原件摘要并受理"

    awaiting_team_accept --> team_settled: "Electron/浏览器逐AC签收通过或结案(FR-06)"
    awaiting_team_accept --> team_returned: "验收人退回AC或负责人invalidate作废证据(FR-06/07)"
    team_returned --> fix_draft: "原成员起草修复或获权成员B下载.patch初始化接力(FR-07)"
    fix_draft --> bound_active: "人工核对后显式签发或派发(绝不自动起跑)"
```

> 说明：状态图仅表达合法业务跃迁；断线、界面刷新失败等传输状态与业务状态严格分离（断线时保留最后已知状态与同步时间，不改写业务终态）。单机「仅本机演练」任务不进入本状态机，沿用原单机交付与 Mandate 状态机。

### 核心场景与四端内嵌交互映射

| 业务场景 | 入口与适用端 | 必显关键信息与允许操作 | 拒绝/异常反馈与恢复路径 |
| --- | --- | --- | --- |
| **绑定团队步骤发起 Bot 交付** | Electron / DSH 可办理视图 → 原 Spec「创建 Bot 任务」 | 默认显示当前在办团队轮次、可选步骤清单、各步骤锁定仓库与 AC 子集，以及「仅本机演练」显式开关；在线创建即建立团队 `bindingId` | 无 `report` 权、步骤指派给他人或 DSH 只读会话时禁止绑定；断线时仅允许保存未启动草稿，禁止启动写入/Mandate；同机存在未结本机 Bot 交付且团队新开轮次时触发 `oldCandidates` 提示 |
| **核对脱敏并一键上送团队轮次** | Electron / 浏览器 / DSH 可办理视图 → 交付详情「上送团队轮次」区 | 展示未入队「待核对草稿」的目标 `roundId`/`goalVersion`/`step`、单 AC 证据与原件绑定、日志路径相对化结果、受控原件体积、`auto_review` 阻塞警示与敏感扫描状态；点击「提交至团队轮次」分配 `operationId` 入队上送 | 命中疑似密钥时高亮文件/行号/规则并禁用带原件提交（仅可清理重冻或切仅报摘要，且对 `originalRequired` 项提示缺原件）；超 4 MiB/256 KiB 禁传截断件并引导外链；离线自动暂存 `saved` |
| **异机对照受控原件逐条签收** | 仅 Electron / 浏览器 →「规格详情 → 团队生命周期」 | 展示各仓 `step` 的 `deliveryArtifact`（仓库、基线、`losslessTreeOid`、文件清单）；有 `origin` 权时内联展开受控 `.patch` Diff 与脱敏验证日志；基于 `itemVersion` 逐条 AC 点击「签收」或「退回（必填原因）」 | 无 `origin` 权时隐藏正文并提示「原件受限」，必查原件项禁止签收；孤儿/未受理原件不可访问；DSH 端不渲染团队签收/退回按钮，仅展示状态与前往 Electron/浏览器指引 |
| **退回起草与跨成员异机接力** | Electron / DSH 可办理视图 → 退回卡片或团队步骤详情 | 显示退回人、退回时间、退回原因与受影响 AC；原成员点「基于退回起草修复」，其他获权成员点「下载受控补丁接力修复」生成只读起步的「待审修复草稿」 | 成员 B 缺 `report`/`origin` 权、步骤仍指派给 A、原报告已 `invalidate` 作废或受托身份时禁用接力；B 本机仓库不匹配、缺 `baselineHead` 或补丁应用后树 OID 不匹配 `losslessTreeOid` 时 Fail-Closed 阻断并清理临时 worktree |
| **Bot 总览团队联动** | Electron / DSH 插件 →「Bot 工作区 · 总览」 | 待你处理展示「待上送团队轮次」「团队上报结果待核对」「团队已退回 · 待修复 / 证据已作废 · 待补证」；进行中展示「等待团队签收」（双端同数）；点击直达原处理区 | 团队断线保留上次结果并标「待更新」；仅撤 `report` 权保留本地草稿标不可提交；撤 `view` 权或切换账号立即收起受限卡片与计数 |

## 非功能约束与业务质量要求

1. **零敏感静默外泄与无损保真**：日志与元信息路径相对化严禁修改无损 `.patch` 任意字节；敏感凭据扫描命中必须 Fail-Closed 由人处置，绝不静默打码放行或静默截断补丁；未关联已受理报告的孤儿受控原件严禁向他账号暴露。
2. **双轨协议、停滞态与存储兼容**：严格遵守 [《Node 服务底层架构演进》](../2026-12-07-workbench-node-architecture-foundation/2026-12-07-workbench-node-architecture-foundation-spec.md) 的跨版本 Append-Only 宽进、高敏写入双向 Fail-Closed 与 `stalled` 态写入阻断红线；本机 SQLite 维持 Schema v3 与 `delete` 兼容模式，不因 Wave 2 破坏既有本机备份与历史只读回查。
3. **可审计与不可抵赖**：每条 `deliveryArtifact`、托管受控原件、团队报告提交回执、作废记录、退回记录及跨成员接力来源均不可变留痕，可从团队轮次与原 Spec 完整回溯到实际操作者身份、冻结树 OID 与原始依据。
4. **确定性可测性**：全部 14 项验收场景须支持在本地回环团队服务、隔离临时 Git 仓库与隔离工作台数据目录中零外网确定性端到端验收。

## 验收要求

首期验收在 macOS Apple 芯片真机上通过独立 Electron 桌面、DSH 插件（`0.1.35+`）、浏览器与独立 CLI，配合本地回环团队服务及隔离多仓 Git 夹具执行。

| AC 编号 | 规则引用 | 初始前提与代表数据 | 操作顺序 | 可观察结果及不变项 | 场景 / 边界 |
| --- | --- | --- | --- | --- | --- |
| **AC-01** | FR-01 | 已配置团队服务，Spec 存在在办团队轮次（含前端 `step-1` 负责 AC-01/02、后端 `step-2` 指派给他人）；操作者具备 `report` 权；另测团队服务断线态 | 1. 在线从 Spec 打开「创建 Bot 任务」，观察默认绑定与步骤过滤，尝试绑定 `step-2`；<br>2. 选定 `step-1` 创建任务，再尝试将已绑定任务原地改切为 `localOnly`；<br>3. 另勾选「仅本机演练」创建任务并尝试将其上送团队轮次；<br>4. 断线状态下保存绑定草稿并尝试在无在线 `bindingId` 时直接签发 Mandate 启动写入 | 1. 默认进入团队绑定模式，自动锁 `roundId`/`goalVersion`/`specDigest`/`goal.candidate` 与 AC-01/02，`step-2` 被拒；<br>2. `step-1` 成功建立团队在途绑定（有 `bindingId`），已绑定任务禁止原地切模式；<br>3. 「仅本机演练」任务禁止上送团队轮次且团队端零写入；<br>4. 断线仅允许保存草稿，禁止无 `bindingId` 启动绑定团队写入 | 默认绑定 + 仅本机隔离 + 断线边界 |
| **AC-02** | FR-01 | ① 同设备场景：本机工作台已有未结非演练 Bot 交付任务（及一条「仅本机演练」任务）；② 跨设备/开轮后场景：团队轮次已开办，另一成员设备存在与 `step-1` 重叠的活跃本机 Bot 交付，同时保留独立 `step-2` | 1. 负责人在同设备触发团队开轮前置检出；<br>2. 在团队轮次开轮后登记发现与 `step-1` 重叠的活跃本机 Bot 交付 | 1. 同机前置检出准确列出未结非演练 Bot 交付旧轮候选（「仅本机演练」不阻塞团队开轮）；<br>2. 登记重叠后 `step-1` 标为「归属待核对」并暂停上报与签收，独立 `step-2` 仍可正常推进 | 同机前置检出 + 开轮后局部暂停 |
| **AC-03** | FR-02 | 准备 3 组绑定 `step-1`（`goalVersion v1`、`specDigest D1`）的在途 Mandate 及一份离线 `v1` 待提交草稿：① 负责人仅微调步骤说明升至 `v2`（`D1` 不变）；② 负责人采纳新版 Spec 升至 `v3`（`D2` 变更）；③ 步骤改派给他人或撤销操作者 `report` 权 | 1. 分别触发 ①②③ 并观察在途 Mandate 行为；<br>2. 对 ① 核对后重绑重签继续，对 ②③ 尝试原地重签续跑以及尝试原地转为可单机验收任务；<br>3. 尝试提交旧 `v1` 离线待提交草稿 | 1. ①②③ 均立即将 Mandate 转入「挂起待处置（团队目标已漂移）」，候选与 Seatbelt 凭证完整保留、零后续写入；<br>2. ① 可按新版重绑续跑；②③ 严禁原任务续跑，且「退出回归本机手工保留」不转为可单机验收的 `localOnly` 任务；<br>3. 旧 `v1` 草稿提交被版本复核拦入 `review`，团队端零过期报告 | 换版区分 `specDigest` + 改派失权挂起 + 禁旁路 |
| **AC-04** | FR-03, FR-04 | `step-1` 已完成无损冻结（含新建可执行脚本 `chmod +x`、修改与删除）及 Seatbelt 原生验证通过（日志含本机绝对路径 `/Users/...`）；另备一份仅含旧版摘要的历史冻结快照 | 1. 生成待核对草稿并检查日志路径相对化与 `.patch` 字节一致性；<br>2. 显式上送后在另一台设备以具 `origin` 权账号读取 `deliveryArtifact` 与受控 `.patch`/日志，验证 `.patch` 应用；<br>3. 尝试将历史仅摘要冻结快照作为受控 `.patch` 原件上送 | 1. 日志中本机绝对路径自动相对化，无损 `.patch` 字节零改写；异机读回精确 `baselineHead`、`losslessTreeOid`、`files` 与日志，`.patch` 应用后树 OID 与 `100755` 权限逐字节一致；<br>2. 历史仅摘要冻结被 Fail-Closed 拒绝作为无损 `.patch` 原件上传 | 多仓锚点 + 路径脱敏不改补丁 + 旧快照拒收 |
| **AC-05** | FR-04 | 准备 3 份夹具：① 日志打印 `-----BEGIN RSA PRIVATE KEY-----`；② 补丁含 `以 glpat- 开头的虚构测试令牌`；③ 补丁体积 4.5 MiB（超 4 MiB 上限）；另设日志内 AC 为 `originalRequired: true` 且无外部 `originalUrl` | 依次尝试生成并提交含受控原件的团队报告；随后对 ① 取消勾选该日志改为「仅报摘要」提交 | 1. ①② 触发 Fail-Closed 拦阻，高亮命中文件/行号/规则（不回显完整明文密钥），绝不静默掩码放行，团队端零原件入库；<br>2. ③ 提示超 4 MiB 上限并拒传截断补丁，引导仅摘要 + MR 外链；<br>3. ① 改「仅报摘要」提交成功但对 `originalRequired` 项明确提示缺少原件依据暂不可签收 | 敏感凭据 Fail-Closed + 超限不截断 + 仅摘要联动 |
| **AC-06** | FR-04, FR-06 | 项目 P1 成员 X（仅 `view`）、Y（`view + accept` 无 `origin`）、Z（`view + origin + accept`）；项目 P2 成员 W（P2 `view + origin`）；`step-1` 含 `AC-01`（附 `.patch`）与 `AC-02`（`originalRequired: true`，日志未附且无外部 `originalUrl`） | 1. X 拉取托管原件；W 持 P1 原件摘要跨项目探测下载；<br>2. 成员 A 上传原件后因 409 放弃报告，Z 尝试读取该孤儿原件；<br>3. Y 尝试签收 `AC-01`；Z 尝试签收缺日志原件的 `AC-02`；<br>4. Z 核对 `.patch` 签收 `AC-01` 后撤销 Z 的 `origin` 权并重读 | 1. X 与跨项目 W 均被拒（X 仅见摘要与「原件受限」）；<br>2. 未绑定已受理报告的孤儿原件对 Z 不可见/不可下载；<br>3. Y 无 `origin` 拒签；Z 签收 `AC-02` 因该项自身缺原件被拒；<br>4. Z 正常签收 `AC-01`；撤 `origin` 权后重读被拒且本机受限正文收起 | `origin` 隔离 + 孤儿防泄露 + 跨项目防护 + AC 级原件粒度 |
| **AC-07** | FR-05 | 绑定 `step-1` 的 Mandate（含预批准 `auto_review`）达标冻结；模拟：① `auto_review` 存在阻塞意见；② 离线落队后本地原件快照被外部改写；③ 发出后丢响应并重连；④ 同 `operationId` 替换不同原件摘要 | 1. 核对自动冻结后是否自动外发及阻塞意见警示；<br>2. 离线点击提交入队，再篡改本地原件后重连提交；<br>3. 修复后正常发出但丢弃响应，重连回查并重试；<br>4. 用相同 `operationId` 提交替换过原件的报告 | 1. 自动冻结不自动外发，仅生成未入队草稿并警示跨仓核对阻塞意见；<br>2. 本地快照被篡改时提交前 SHA-256/脱敏复核 Fail-Closed 转 `review` 拦阻发送；<br>3. 丢响应标 `unknown`，重连先查原回执转 `accepted` 且团队端仅 1 份报告；<br>4. 同 `operationId` 换原件摘要被拒 | 不自动外发 + 队列防篡改 + 幂等覆盖原件 |
| **AC-08** | FR-06 | 同一项目含团队绑定交付 T1 与单机演练交付 T2；准备 4 种入口/身份：DSH 只读视图、DSH 可办理视图、受托 `delegatedBy` 账号（即使委托人具 `origin + accept`）、Electron 桌面 | 1. DSH 只读视图尝试绑定/提交/接力；<br>2. DSH 可办理视图打开 T1 与 T2，并直接请求团队 `decision`/`goal`/`invalidate`/`close`；<br>3. `delegatedBy` 账号尝试读/传受控原件及调用团队 `decision`/`close`；<br>4. Electron 对 T1 逐 AC 签收，另验证 `merge` 终点尝试仅用本地 `.patch` 替代外部 `originalUrl` | 1. DSH 只读视图全量 403 拒绝；<br>2. T2 在 DSH 可办理视图仍可单机验收，T1 仅显上送与前往 Electron 引导，调团队签收/改目标/作废/手工结案均被 403 拒绝；<br>3. `delegatedBy` 读/传受控原件及签收/结案均被拒；<br>4. Electron 正常签收，且 `merge` 终点无外部 `originalUrl` 时被拒 | Q8 签收权分界 + DSH 两档 + `delegatedBy` 降权 + 终点约束 |
| **AC-09** | FR-06, FR-07 | 团队验收人在 Electron 对 `step-1` 的 `AC-02` 提交「退回（原因：边界空指针未处理）」，`AC-01` 已签收通过；另测负责人 `invalidate` 作废某条已上送报告 | 1. 原执行者点「基于退回起草修复」，检查草稿权限与范围；<br>2. 显式签发修复、冻结并重新上送（若原退回伴随 `fail` 证据则带 `resolves`）；<br>3. 核对提交后团队端 `AC-02` 状态，再由验收人在新 `itemVersion` 显式签收；<br>4. 负责人 `invalidate` 作废旧报告后检查原件留史与接力状态 | 1. 一键生成只读起步的「待审修复草稿」，仅锁 `AC-02` 并带退回原因，零自动写入；<br>2. 上送后 `AC-01` 签收保持有效，`AC-02` 保持原退回约束并标明「有新证据待复核」；<br>3. 验收人基于新 `itemVersion` 显式签收后解除退回；<br>4. 被作废报告的原件保留只读审计历史，报告标「已作废」且禁作当前有效基线接力 | 退回起草 + `returned` 语义一致 + `invalidate` 联动 |
| **AC-10** | FR-07 | 成员 A 上送含受控 `.patch` 的 `step-1` 报告后 `AC-02` 被退回且 A 离线；准备成员 B（`report + origin`）、成员 C（仅 `report` 无 `origin`）及受托账号 | 1. C 与受托账号分别尝试发起接力；<br>2. 当 `step-1` 仍 `assignee = A` 时 B 尝试接力绑定；<br>3. 负责人改派 `assignee = B` 后，B 先在缺 `baselineHead` 的旧仓库、再在模拟损坏/篡改 `.patch`（树 OID 不符）夹具上尝试接力；<br>4. B 同步基线并用完整原件接力初始化，核对上下文隔离、修复并上送 | 1. C 与受托账号被拒；<br>2. 未改派前 B 绑定被拒并提示需先改派（B 仍可只读下载 `.patch`）；<br>3. 缺基线或补丁树 OID 不符均 Fail-Closed 阻断、零改原仓且清理临时 worktree；<br>4. 接力成功后 worktree 树 OID 精确等于 A 的 `losslessTreeOid`，B 不继承 A 私有记忆/旧授权、建立 B 的新 `bindingId`，新报告归属 B 且 A 历史完整可溯 | 跨成员接力 + 改派前置 + 树 OID 校验 + 隐私隔离 |
| **AC-11** | FR-03, FR-06 | 同一团队轮次含前端仓 `step-1`（A 办理）与后端仓 `step-2`（B 办理），各仓独立演进；另在验收人打开 `step-1` 签收页期间 A 推送新版冻结报告 | 1. A 与 B 各自上送独立 `deliveryArtifact` 与受控 `.patch`；<br>2. 验收人用旧 `itemVersion` 尝试签收 `step-1`；刷新核对新版后完成两仓逐项签收与结案 | 1. 两仓 `baselineHead`/`losslessTreeOid`/原件独立留存互不覆盖，且轮次主 `candidate` 对账一致；<br>2. 旧 `itemVersion` 签收被 409 拦截（防看旧补丁签新补丁），刷新核对新版后全部签收并可正常结案 | 多仓并行独立锚点 + `itemVersion` 防漂移 |
| **AC-12** | FR-08 | 同一操作者（同具 `report + accept` 权）在 Electron 与 DSH 插件同时打开 Bot 总览：T1 待上送草稿、T2 团队退回待修复、T3 已上送等待团队签收 | 1. 核对 Electron 与 DSH 两端总览分区、待办角标及卡片动作；<br>2. 模拟团队服务短时断线；<br>3. 依次测试：① 仅撤销 `report` 权（保留 `view`）；② 撤销 `view` 权；③ 切换团队账号 | 1. Electron 与 DSH 两端待办角标均为 **2**（T1 + T2），T3 统一归入「进行中」不计总览待办且 DSH 无签收按钮；<br>2. 断线保留上次结果并标同步时间与「待更新」；<br>3. 仅撤 `report` 保留本地草稿并标不可提交；撤 `view` 或换号立即收起受限卡片、正文与计数，新账号不可见旧账号队列 | 总览双端同数 + 三档撤权/换号隔离 |
| **AC-13** | FR-05 | 本机离线队列存在带有效 `bindingId` 的待提交报告 R1 与无有效 `bindingId` 的离线报告草稿 R2（如 CLI/手工离线保存或原绑定已失效）；期间团队负责人在线取消该团队轮次 | 重连后依次尝试提交 R1 与 R2；随后将 R2 显式转为「历史观察」提交 | 1. R1 按原规则以 `late` 留史，已取消轮次终态不变；<br>2. R2 按原 `operationId` 正常提交被拒；显式确认转 `historicalObservation` 时分配新 `operationId` 提交留史，原 `operationId` 记录不被篡改 | 轮次结束后离线草稿 + 新 `operationId` 不可变 |
| **AC-14** | FR-09 | 已配置团队服务并有已受理受控原件；准备具 `origin + report` 权与无 `origin` 权 CLI 账号；另测本机服务进入 `stalled` 态与未配置团队服务的单机环境 | 1. CLI 查询 `deliveryArtifact` 摘要与待提交队列；分别用有/无 `origin` 权账号下载受控 `.patch` 并核验 SHA-256 与树 OID；<br>2. 用 CLI 提交已核对报告，并尝试用 CLI 绕过敏感拦阻或调用团队签收/退回；<br>3. 在 `stalled` 态尝试团队绑定/队列落盘/接力；核对无团队配置单机 Bot 回归 | 1. CLI 摘要与队列口径同桌面；有 `origin` 下载无损通过，无 `origin` 被拒；<br>2. CLI 可正常提交已核对报告，但绕过敏感拦阻与团队签收/退回均被拒；<br>3. `stalled` 态阻断全部团队写入/落盘/接力；未配置团队服务的单机 Bot 流程零回退 | CLI 边界 + `stalled` 保护 + 单机零回退 |

## 交付范围与下游衔接

- 本规格仅定义业务对象语义、权限与安全红线、状态机、跨端交互映射及可观察验收标准；受控原件存储目录结构、HTTP/RPC 接口路径与序列化字段细节由研发在技术设计阶段确定，不在本规格预设实现切片。
- 本规格完成独立只读上下文正文审查并经用户正式确认「业务规格与验收」后，再进入 Wave 2 研发实现与端到端真机实测。

## 2026-12-07 本机回环端到端实测结果（AC-01～AC-14）

- **实测版本与环境**：`dsh@4ee40fa`（28 个文件实现提交，含 `team/sanitize.ts`、`bot-team-bridge.ts` 及四端 UI/CLI 改动）· macOS Apple 芯片（Darwin ARM64）· Node.js `v24.22.2` · 零外网隔离多仓 Git 夹具 + 真实本地回环 `team-serve` + 真实双工作台实例（成员 A/B 与未配置单机实例）+ 真实 DSH 只读/可办理会话 + 真实 Node CLI（`workbench-node/dist/cli.js`）与 Rust `yss` 二进制。
- **静态检查与架构边界**：`workbench-node` `tsc --noEmit` 与 `check:arch`（100 文件 0 违规）通过；`ui` `vue-tsc --noEmit` 与 `vite build` 通过；Rust `cargo fmt --all -- --check` 与 `cargo build --bin yss` 通过。
- **端到端验证结论（14/14 通过）**：
  - `AC-01` / `AC-02`：验证团队步骤默认绑定、跨负责人（`assignee`）拦截（403）、`localOnly` 隔离禁报（403）、离线绑定草稿（`bindingId: null`）禁止启动写入与签发 Mandate（409）；验证同机开轮前置 `oldCandidates` 准确检出活跃非演练本机 Bot 交付并忽略 `localOnly`，以及开轮后登记重叠使 `step-1` 转 `ownershipPending` 且独立 `step-2` 仍可推进。
  - `AC-03`：实测在途 `BotMandateService` 在子轮期间遇团队目标换版立即挂起（`suspendedCategory: 'team_goal_drifted'`、零后续子轮、候选与改动保留）；验证同 `specDigest` 显式重绑（`rebindTeamGoal`）放行、而 `specDigest` 变更/改派禁止重绑与续跑（409/403），且 `exitTeamToReadOnly` 保持 `teamBound` 禁止旁路单机验收（403）。
  - `AC-04` / `AC-05`：验证含新建可执行脚本（`100755`）、修改与删除的无损 `.patch` 字节零改写，异机下载应用后树 OID 精确等于 `losslessTreeOid` 且 `100755` 权限完整保留；验证日志本机绝对路径自动相对化；验证历史旧摘要快照拒传 `.patch`；验证日志私钥（`private_key`）、补丁令牌（`glpat-`）Fail-Closed 拦阻不回显明文、`>4 MiB` 补丁 413 拒传不截断，以及切换仅报摘要时对 `originalRequired` 项输出缺原件警示。
  - `AC-06` / `AC-07` / `AC-08`：验证 `origin` 权限隔离（无 `origin` 403 且摘要剥离）、跨项目探测 404、未关联已受理报告的孤儿原件对同项目 `origin` 成员仍返回 404、AC 级 `originalRequired` 粒度、撤销 `origin` 即时失效；验证本地暂存 `.patch` 被外部篡改后提交前 SHA-256 复检 Fail-Closed 转 `review`、同 `operationId` 替换 `deliveryArtifact` 返回 409；验证 Q8 签收分界、DSH 只读会话全量 403、DSH 可办理会话禁调团队 `decision`/`close`（403）、`delegatedBy` 账号禁读/禁传受控原件及禁签收（403）。
  - `AC-09` / `AC-10` / `AC-11`：验证退回后一键只读起草修复（仅锁退回 AC 并带退回原因）、重新上送后 `AC-01` 保持 `passed`、`AC-02` 粘性保持 `returned` 且 `returnedHasNewEvidence: true` 直至新 `itemVersion` 显式签收、作废报告原件留史但禁作接力基线（409）；验证跨成员异机接力（无 `origin` 403、未改派 403、缺 `baselineHead` 409 零改原仓、改派同步后树 OID 逐字节一致、建立 B 的新 `bindingId` 且零继承 A 历史会话）；验证多仓独立 `deliveryArtifact` 共存与旧 `itemVersion` 签收 409 拦截。
  - `AC-12` / `AC-13` / `AC-14`：验证 Electron 与 DSH 双入口总览 `attentionCount` 严格相等（`2 === 2`、「等待团队签收」归入进行中且 DSH 无签收按钮）、三档撤权与换号隔离；验证轮次取消后带有效 `bindingId` 记 `late`、无绑定草稿转 `review` 并经 `convertPendingToHistoricalObservation` 分配新 `operationId` 留史且原 `operationId` 不可变；验证 Node CLI（`team-show`/`team-pending`/`team-artifact`）与 Rust `yss workbench team artifact` 权限/摘要校验、`stalled` 态 503 `SERVICE_STALLED` 阻断团队写入及无团队配置单机零回退。
- **0.1.36 DSH 插件候选包与零环境变量冷启动验收（2026-12-08）**：
  - 候选产物：`dist/dsh-plugin-0.1.36-candidate/dsh-plugin-yss-workbench-0.1.36.tgz`（`58M`，SHA-256 `fbc447055557db9c3c150abcd893b7e938d57775e557729c81bac26ee3afc066`，`engines.dsh: "0.2.3-alpha.4"`）；随包 `yss`（Mach-O ARM64，`73M`，SHA-256 `1dba05236b873bd47e1ddd318979618190f514837651d393f2e5dedcb90aaa2a`）内嵌无符号链接 `workbench-runtime.tar.gz`（`46,682,514` bytes，SHA-256 `e03f5c05a1ea96cedea88f57fcb58b7ab2a26e729d5e1a3db53a67e815be3671`，含 Node `v24.22.2`、`workbench_lock.node` 与打包前端资源）。
  - 零环境变量冷启动验证：在独立临时 `HOME` 下清除 `YSS_WORKBENCH_NODE_ROOT` / `YSS_DSH_NODE_RUNTIME_ROOT` / `YSS_DSH_CLI`，直接解包并执行 `package/bin/darwin-arm64/yss`，验证 `version --json`（`3.24.0` / `4ee40fa` working-tree）、`workbench team --help`（含 `artifact` 子命令）、随包 Node 冷解压初始化（`snapshot` `revision: 0`）、UI 首页 200、未鉴权 401、`/api/local-view/open` 会话换票、`/api/team/config`（200）、`/api/bots/overview`（200）、`/api/progress-pilot/local/:id`（404 路由就绪）与 `/api/team/deliveries/:id/rebind`（404 路由就绪）全部通过；未覆盖本机日常 `~/.dsh/profiles/desktop` 安装与日常数据目录。
- **未覆盖边界说明**：上述验证均通过真实 HTTP/服务端/CLI 回环及解包冷启动执行，尚未在可见 Electron / DSH Desktop GUI 窗口中逐页人工点按交互抽检（待用户授权安装 `0.1.36` 后抽检）。

## 独立正文审查与修订记录（2026-12-07）

- **审查方式**：独立只读子上下文（隔离前序访谈过程），对照 `spec-workflow.md`、5 份上游权威 Spec 及 `dsh@b9c0bcc` 现役 `workbench-node/src/team/` 源码执行全量三项检查。
- **审查发现与闭环**：初审检出 4 项 P0（`delegatedBy` 权限与 DSH 两档会话冲突、多仓 `deliveryArtifact` 与 `round.ts` 原件/作废/`autoClose` 契约脱节、受控原件孤儿隔离与队列提交前防篡改、`specDigest` 换版禁续跑与不可切 `localOnly`）、8 项 P1（总览语病与双端同数口径、移除未授权的 1 MiB 合计日志上限、`assignee`/`bindingId`/`resolves` 对齐、同机与跨机 `oldCandidates` 拆分、`.patch` 零字节改写与仅摘要提示、断线建绑与新 `operationId` 规则、状态机 4 条跃迁及 AC 缺口）与 3 项 P2（`stalled` 保护、待核对草稿与队列四态分层、`auto_review` 阻塞警示），全部修订后已通过同一独立审查上下文定点复查并确认放行 `ready`。

## 本轮澄清裁决追溯表

| 编号 | 决策议题 | 2026-12-07 已确认结论 | 已否决方案 | 对应落点 |
| --- | --- | --- | --- | --- |
| **Q8** | 团队模式下的 DSH / Bot 签收权 | 个人本机保持同权；团队共享轮次启用后，DSH 与受托 Bot 仅产冻结候选与上报事实，逐 AC 团队签收/退回统一收敛至 Electron / 浏览器 | 允许 DSH 或 Bot 直接签收团队 AC | FR-06, FR-08 / AC-08, AC-12 |
| **W2-Q1** | 跨设备复核材料与 `candidate` 锚点 | `team-serve` 新增受控只读原件存储（托管 `.patch` 与脱敏日志）+ `losslessTreeOid` 锚点（兼容 MR/CI 外链） | 团队端零附件强制先推分支/MR；或双轨项目开关 | FR-03, FR-04 / AC-04, AC-05 |
| **W2-Q2** | 团队轮次绑定与换版防漂移 | 存在在办团队轮次时默认绑定选定 `step`（保留「仅本机演练」开关）；团队 `goalVersion` 换版时在途 Mandate 立即挂起待核对 | Bot 交付始终脱钩建单、冻结后再手工挂载 | FR-01, FR-02 / AC-01, AC-03 |
| **W2-Q3** | 上报触发与退回修复闭环 | 冻结后先落本地待提交草稿，人工核对后一键显式上送（支持离线队列）+ 团队退回一键起草待审修复草稿 | 不做退回起草；或 Mandate 预授权自动外发上报 | FR-05, FR-07 / AC-07, AC-09 |
| **W2-Q4** | 原件脱敏、体积上限与 `origin` 权限 | 自动相对化日志本机绝对路径（不改 `.patch` 字节）+ 敏感凭据 Fail-Closed 阻断 + 单份 `.patch` ≤ 4 MiB / 日志 ≤ 256 KiB 超限回退 + 严守 `origin` 角色权限 | 敏感词自动掩码放行、对全部 `view` 成员公开正文 | FR-04 / AC-04, AC-05, AC-06 |
| **W2-Q5** | 旧轮冲突检出与 Bot 总览联动 | 本机未结 Bot 交付纳入 `oldCandidates` 检出；Bot 总览联动待上送/退回修复（计待办）与等待团队签收（归进行中，双端同数） | 不做旧轮检出、总览不呈现团队状态 | FR-01, FR-08 / AC-02, AC-12 |
| **W2-Q6** | 多仓步骤锚点与跨成员接力修复 | 保留 `goal.candidate` 主锚点并新增 `step` 级 `deliveryArtifact`；支持具 `report` + `origin` 权成员异机下载受控 `.patch` 接力修复 | 受控 `.patch` 仅限验收人只读查看 | FR-03, FR-07 / AC-10, AC-11 |
| **W2-Q7** | 交付形态与 Rust 侧车退役边界 | 完整业务规格 + 内嵌状态机/交互映射（无独立 UI 原型），经独立审查与用户确认后进入实现；Rust 侧车退役与 SQLite WAL 留独立后续 PR | 同期新建独立 UI 原型或混改 Rust 侧车退役 | 范围与非目标（W2-DEF-01, W2-DEF-02） |

## 确认记录

| 确认事项 | 范围与明确排除项 | 采用材料及可还原版本 | 用户确认及原始答复出处 |
| --- | --- | --- | --- |
| **业务规格与验收** | 覆盖 FR-01～FR-09、AC-01～AC-14（含 `delegatedBy` 不承接 `origin` 与仅保留单份日志 256 KiB 上限两处保守对齐）；明确排除 W2-DEF-01～W2-DEF-04 | `docs/spec/2026-12-07-bot-team-collaboration-bridge/2026-12-07-bot-team-collaboration-bridge-spec.md`（已通过独立只读上下文正文审查与定点复查，`contentStatus: "ready"`） | 2026-12-07 会话用户回复「授权」，正式确认采用本规格并授权提交与启动 Wave 2 研发实现及端到端验证 |
| **原型与交互说明（按需）** | 按 W2-Q7 无需独立 UI 原型，核心状态机与交互映射内嵌于本规格 | 不适用 | W2-Q7 已确认 |
