# Bot 有界自治 Phase 2：受控自动起草、跨仓协同 Mandate 与 GUI 深度验收

<!-- yss-spec
{
  "schemaVersion": 1,
  "scope": "在 Wave 1（单工程有界自治）与 Wave 2（团队 Spec 协作桥接）之上，交付三项增量能力：L1-Draft 纯只读事件驱动自动起草修复/Mandate 草稿（严守 Wave 1 L0 in_spec 治理红线、零自动建 Worktree 写盘、默认零自动模型消耗、同源幂等与防过期盲签）、跨仓/多项目阶段依赖 Coordinator Mandate 协同编排（不可变版本链与原子双层预算、崩溃重启强制暂停与 revoking 封闭、上游重冻结下游级联标旧 upstreamChanged、按子仓 projectId 分别绑定 Wave 2 团队步骤并严守 delegatedBy 与按项目权限隔离），以及覆盖四条主线的桌面与 DSH GUI 深度验收矩阵；不包含 L1-Shadow 自动写盘影子候选、L2 全自动推送/合入/外发评论、公网 Webhook 与旧 Rust 侧车退役。",
  "contentStatus": "ready",
  "resources": [],
  "questions": []
}
-->

## 背景与目标

2026-12-07 建档 · 2026-12-08 澄清定稿（基于 `W3-R0` 与 `W3-Q1～W3-Q5` 澄清裁决编制；交互与界面验收映射内嵌于本规格及四主线 GUI 验收矩阵，不另建独立高保真原型工程；已通过独立只读上下文初审与定点复查放行 `ready`，待用户正式确认）

### 2. 问题与目标

Wave 1 与 Wave 2 已打通单工程有界自治与团队协作闭环，但在高频值守与多仓研发中仍有三类摩擦：
1. **合规分诊/团队退回到新一轮 Mandate 签发仍需手工搬运上下文**：L0 只读分诊（`in_spec` 结论）与 Wave 2 团队退回已捕获失败检查项与被拒 AC，但操作者仍需手工拼装修复范围、预算与目标提示；
2. **多仓协同 Spec 缺乏统一授权、阶段闸门与上游变动防漂移**：同时涉及后端契约仓与前端/移动端仓的 Spec 只能逐仓分散开单，缺少「上游先冻结→下游同层并行→上游重冻结级联标旧→双层预算与一键撤权」的编排模型；
3. **跨端 GUI 视觉与交互验收缺少统一矩阵**：四条核心主线（Bot 总览、Wave 1+3 自治、Wave 2 团队桥接、OpenUI 试点）在发版前缺少确定性的 GUI 交互与截图核对基线。

本规格目标：
- 在严守 Wave 1 L0 治理红线与 Wave 2 团队权限红线前提下，自动产出**零写盘、零自动计费、同源去重且防过期盲签**的 `L1-Draft` 草稿；
- 支持以不可变版本链 `Coordinator Mandate` 统一授权多仓无环阶段拓扑，兼顾跨仓并发提速、单工程独占写锁、崩溃重启零静默续写、上游重冻结级联标旧与 Wave 2 按 `projectId` 隔离的团队步骤衔接；
- 建立覆盖四条主线的可复现 GUI 深度验收矩阵（发版前由 Agent 在隔离数据目录驱动 Electron 实测并留存核验记录，用后清理临时脚本，DSH 插件做同口径对照）。

## 需求与验收

### FR-01 `L1-Draft` 纯事件驱动自动起草、治理过滤与防刷屏配额

1. **严格限定合规触发事件源（对齐 Wave 1 L0 治理红线与 Wave 2 换版规则）**：仅当工作台在本机正常观测到以下三类合规事件时自动生成 `L1-Draft`，不提供定时全仓轮询或公网 Webhook：
   - **合规 MR 分诊事件**：已绑定至 YSS Spec 交付任务的 MR，经 Wave 1 L0 只读分诊判定为**「原 Spec 范围内（`in_spec`）」**的新增 CI 失败检查项或新增/内容更新的评审线程；被判为 **`out-of-spec` 与 `insufficient_info` 的条目严禁自动生成 `L1-Draft`**；草稿内「已采用 Spec 条款」与「不可信外部摘录」分栏隔离；
   - **团队退回事件**：Wave 2 团队 Spec 轮次中，当前成员具 `report` 与 `assignee` 资格的步骤收到新退回（`returned`）；负责人 `invalidate` 作废证据仅记录作废提示，不自动起草修复（避免误将流程作废当代码缺陷）；
   - **合规团队换版分流事件**：仅按 Wave 2 FR-02.3 严格分流——① 仅 `goalVersion` 微调且 `specDigest` 未变（且轮次在办、步骤有效、当前成员仍具 `report` 与 `assignee` 资格）时，自动起草「重绑新版 `goalVersion` 并续跑」待审草稿；② `specDigest` 换版（轮次仍在办且当前成员仍具步骤 `report` 与 `assignee` 资格）时，自动起草绑定**新 `specDigest`**、**另开新交付任务**（绝非续跑旧任务）的待审草稿；③ 轮次已取消/结案、步骤被移除、操作者失权或改派他人，**严禁生成**可签发 `L1-Draft`。
2. **同源指纹幂等去重**：以「工程 ID + 来源类型 + 来源对象 ID + 来源修订指纹（MR `headSha`/合规失败集摘要，或团队 `itemVersion`/`goalVersion`）+ 目标 `specDigest`」作为唯一幂等键；同一来源事件重复刷新绝不产生第 2 条草稿。
3. **单工程未处理配额上限（`5` 条）与折叠语义**：
   - 每个工程处于 `pendingReview` 状态的未处理 `L1-Draft` 最多保留 **5 条**；
   - 同源对象出现新修订时，旧修订自动转 `stale` 释放配额；
   - 若新来源到来时该工程已有 5 条不同来源的 `pendingReview` 草稿，保留最近活跃 5 条，最旧 1 条自动转 `stale`（标记子原因 `supersededByQuota`）并折叠入历史可追溯列表（受同等 409 禁盲签约束），同一已淘汰旧修订在无新变更时刷新不会反挤现有活跃草稿。
4. **零自动写盘红线（`W3-R0`）**：自动起草过程**绝不**创建或修改任何 Git Worktree、**绝不**获取工程写锁、**绝不**自动签发 Mandate，亦不向团队或远端发送任何写请求。

**共享验收**　[AC-01](#fr-02-l1-draft-默认零消耗起草按需深化过期禁盲签与签发衔接)。

#### 验收条件

| 验收编号 | 对应需求 | 前提与操作 | 可观察结果及不变项 | 验收方式 |
| --- | --- | --- | --- | --- |
| AC-02 只读接入限制 | FR-01、FR-02 | 存在 1 条团队 `returned` 触发的 `L1-Draft` 与 1 条团队换版场景（分别模拟仅 `goalVersion` 微调、`specDigest` 换版、步骤改派他人）。<br>① DSH 只读会话尝试触发预分析与签发；<br>② `owner` 触发预分析并在返回前手动修改目标且外部将退回标为已解决；<br>③ 尝试签发已 `stale` 草稿；<br>④ 验证换版三类分流结果，并对新退回草稿签发核验团队绑定与 `resolves`；<br>⑤ 点击 Wave 2「基于退回起草修复」核对是否复用同源草稿。 | ① DSH 只读 403；<br>② 预分析零写盘、不覆盖手工编辑且草稿标 `stale` 后回调不复活；<br>③ `stale` 草稿签发 409；<br>④ 仅 `goalVersion` 微调产重绑续跑草稿、`specDigest` 换版产新 `specDigest` 新建单草稿、步骤改派零可签发草稿；新退回签发保持 `teamBound`、校验在线 `bindingId` 并带 `resolves`；<br>⑤ Wave 2 退回按钮复用同源活跃草稿不造副本。 | 实测 |

### FR-02 `L1-Draft` 默认零消耗起草、按需深化、过期禁盲签与签发衔接

1. **默认零子进程结构化起草（`W3-Q2`）**：触发生成 `L1-Draft` 时，仅基于本机已采集的合规分诊日志摘要、团队退回理由、受影响 AC 条目与已采用 Spec 正文直接组装结构化草稿，**零自动模型调用、零 Token 静默消耗**。
2. **手动按需「只读预分析」安全边界**：
   - 仅 4.2 节允许的可办理入口可对 `pendingReview` 草稿手动触发「只读预分析」；严格继承 Wave 1 FR-06.3/08.2 的零写锁、零写盘、零 Shell、零外链抓取、零凭据泄露与不可信外部摘录隔离；
   - 同草稿并发触发实行单飞防重；预分析仅补充建议文件范围与根因摘要，**不覆盖**操作者已手工修改的目标与预算；
   - 若预分析执行期间该草稿已被标 `stale` / `dismissed` / `converted`，回调结果**绝不可覆盖状态将其复活**。
3. **全量过期条件与 409 禁盲签**：
   - 出现以下任一变化时，对应 `L1-Draft` 自动转 `stale` 并从活跃待办折叠：对应 MR 检查已转绿 / MR 已合并或关闭 / MR 推送新 `headSha` / MR 解绑或托管鉴权撤销 / 对应团队退回已由新提交解决或轮次取消结案 / 步骤改派或撤销操作者 `report`/`view` 权 / 目标 `specDigest` 再次换版 / 工程归档 / 配额淘汰（`supersededByQuota`）；
   - 尝试对任何 `stale` / `dismissed` / `converted` 草稿执行签发，服务端必须返回 **409 冲突拒绝**并提示基于最新基线重新核对生成。
4. **签发转正与 Wave 2 衔接**：
   - 操作者核对并可编辑草稿参数后显式签发，原草稿转 `converted` 并绑定新 Mandate ID；
   - 源自团队退回或团队换版的草稿签发时，**必须承接 Wave 2 团队步骤绑定语义**（在线校验有效 `bindingId`、保留退回修复对应的 `resolves` 关联、`specDigest` 换版草稿则按新交付建单），绝不静默降级为脱钩单机任务；
   - Wave 2 界面上的「基于退回起草修复」动作优先直达复用同源活跃 `L1-Draft`；若原草稿已被人工 `dismissed` 或配额淘汰，允许人工显式重新生成一条新草稿。

**共享验收**　[AC-02](#fr-01-l1-draft-纯事件驱动自动起草治理过滤与防刷屏配额)。

#### 验收条件

| 验收编号 | 对应需求 | 前提与操作 | 可观察结果及不变项 | 验收方式 |
| --- | --- | --- | --- | --- |
| AC-01 分诊转起草 | FR-02、FR-01 | 已登记工程 A 绑定测试 Spec 的 MR；不配置任何自动模型预算。<br>① L0 分诊产生 1 条 `in_spec` 新增 CI 失败、1 条 `out-of-spec` 评论与 1 条 `insufficient_info` 失败；<br>② 重复刷新同一 `in_spec` 失败 3 次；<br>③ 连续制造 6 个不同 `in_spec` 失败源；<br>④ 对最旧淘汰草稿（`supersededByQuota`）尝试签发；<br>⑤ 检查目标仓 `git worktree list` 与模型调用计数。 | ① 仅 `in_spec` 生成 1 条 `pendingReview` 草稿（Spec 条款与外部摘录分栏隔离），`out-of-spec` 与 `insufficient_info` 零草稿；<br>② 同源刷新 3 次仍仅 1 条（幂等）；<br>③ 活跃未处理上限 5 条，最旧转 `stale (supersededByQuota)` 折叠；<br>④ 淘汰草稿签发返回 409；<br>⑤ 目标仓零新增 Worktree、零写锁、零自动模型调用。 | 实测 |

### FR-03 `Coordinator Mandate` 不可变版本链、阶段 DAG、双层预算与崩溃恢复

1. **签发前置与子仓继承 Wave 1 安全红线**：
   - 按 4.2 节权限矩阵校验签发权限（DSH 只读 403）；
   - 参与子仓须 ≥ 2 个且均为本机已登记活跃、目录可用的不同项目（重复仓、少于 2 仓、归档或不可用仓一律 400/409 拒绝），全父 Mandate 锁定唯一 `specDigest`；
   - **每个子仓子 Mandate 必须完整继承 Wave 1 红线**：非空写入路径白名单、至少 1 项必跑受控验证项、以及四时点（签发前 / 出队前 / 恢复前 / 验证前）Fail-Closed 隔离能力核验（缺必跑验证项或隔离能力不可用立即拒签）。
2. **无环阶段依赖拓扑与单工程独占写锁（`W3-Q3`）**：
   - 校验各子仓 `dependsOn` 构成严格有向无环图（DAG），含环依赖立即 400 拒绝；
   - 无未满足依赖的不同工程子仓可同时推进，各自严格持有目标工程的独立写锁（**跨仓可并发、单仓永不并发写**）；
   - 声明 `dependsOn: [A]` 的下游子仓 B 须待 A 达标自动冻结（产出 `losslessTreeOid` 与通过的受控验证凭证）后才进入可执行态，并在启动上下文中只读引用 A 的冻结差异摘要。
3. **双层预算口径、原子预扣与不可变版本链**：
   - **明确时长口径**：父 Mandate 的「全局总运行时长上限」定义为**各子仓累计活跃执行时长之和**（沿用 Wave 1 口径，不含排队、等待闸门、挂起与重启暂停时间），与「全局总轮次上限」共同约束全图成本，各子仓同时受自身子预算上限约束；
   - **并发原子预扣**：同层并发子仓每次派发新子轮前，必须由单写入者原子校验并预扣全局轮次配额，严禁并发竞态超发；全局预算耗尽时不再派发新子轮，已冻结子仓候选完整保留；
   - **不可变版本链升版（防止预算死锁）**：已签发 `Coordinator Mandate` 不可原地修改；需追加全局预算或调整子仓参数以支撑局部续修/下游重跑时，可显式签发新修订 `Coordinator Mandate v(n+1)`（旧修订标 `superseded` 留史，锁定 `specDigest` 仍不可变，已冻结且上游未变的子仓候选完整沿用不重跑）。
4. **崩溃/异常重启强制暂停对账（对齐 Wave 1 FR-05.3）**：
   - 服务异常崩溃冷重启后，`Coordinator Mandate` 下**全部未达终态的写入子节点（含 `running`、`queued` 与尚未跨闸门的 `waitingStage`）一律强制转入 `paused`**，禁止任何自动出队或自动跨闸门启动写入，须由人工核对封闭后显式恢复；
   - 崩溃前处于 `revoking` 的子节点转入 `revoking_paused`，证实进程封闭后仅允许收敛至 `revoked`，严禁复活旧修订。

#### 验收条件

| 验收编号 | 对应需求 | 前提与操作 | 可观察结果及不变项 | 验收方式 |
| --- | --- | --- | --- | --- |
| AC-03 跨仓签发边界 | FR-03 | 同一已采用 Spec 关联 3 仓：后端仓 B（阶段 1）、前端仓 F 与移动仓 M（阶段 2，`dependsOn: [B]`）；另备归档仓 X。<br>① 依次提交：DSH 只读签发、含环依赖（`B ↔ F`）、重复仓、少于 2 仓、含归档仓 X、缺必跑验证项的子仓；<br>② 签发合法 DAG `Coordinator Mandate`（全局总轮次 6、全局活跃时长上限、单仓上限 3），并在已耗 5 轮时让 F 与 M 并发请求第 6 轮；<br>③ 在 F 运行中、M 等待闸门时强杀服务并冷重启。 | ① 非法签发分别返回 403 / 400 / 409；<br>② B 未冻结前 F/M 保持 `waitingStage`；B 冻结后 F/M 各自持独立工程写锁并行；全局第 6 轮由原子预扣仅放行 1 个子轮（绝不并发超发到 7 轮），已冻结候选保留；<br>③ 冷重启后 F 与 M 全部强制 `paused`，零自动出队或跨闸门启动写入。 | 实测 |

### FR-04 局部失败隔离、上游重冻结多级联标旧、团队漂移与经 `revoking` 封闭的广播撤权

1. **局部失败隔离与续修解锁（`W3-Q3`）**：
   - 某子仓失败、越界、熔断或子预算耗尽时，仅其直接与间接下游进入 `blockedByDependency`（零空跑消耗）；同层无依赖子仓继续推进，已冻结子仓候选完整保留；
   - 操作者可对失败子仓单独签发增量修订（或父 Mandate 升版 `v2`）续修；该子仓达标冻结后，下游 `blockedByDependency` 节点须经全时点复核（全局预算、隔离能力、团队绑定一致性）后解锁进入可执行队列。
2. **上游重冻结多级联标旧（`upstreamChanged` 全组合规则）**：
   - 当上游子仓 A 因退回或局部重跑产出新冻结版本（新 `losslessTreeOid`）时，A 的**所有直接与间接下游子仓**（如 `A → B → C` 中的 B 与 C）按拓扑全量转入 `upstreamChanged`（若下游正处于 `running` 则按安全边界挂起；若下游处于 `frozenWaived` 且所绑定的上游 OID 已过时，同样重新转回 `upstreamChanged`）；
   - **区分已冻结与未冻结节点的处置**：
     - **已冻结下游节点**：禁止直接上送团队或标记最终验收通过（409）；可办理操作者须二选一——① 显式触发「按新上游重跑」；② 显式留痕「确认契约无影响，豁免重跑」（记录操作者身份、原因与上游新 `losslessTreeOid` 后转 `frozenWaived`）；多层链须自上而下逐层处置；
     - **未冻结（原 `running`）下游节点**：严禁经“豁免”跳过必跑受控验证直接变成 `frozenWaived`；操作者选择「按新上游重启」或「忽略上游变更继续当前轮次」后，均须回到执行态并跑完必跑受控验证方可冻结；
   - **联动已入队 / 已上送团队的下游**：若下游存在关联的 Wave 2 本地待提交队列项（`saved`），上游重冻结立即将其转入 `review`（待核对）拦截自动/误发；若下游已上送团队（`awaiting_team_accept` / `team_settled`），在聚合视图与步骤详情显著标出「所依上游已重冻结，当前已报证据基于旧上游 OID」，引导按新上游重跑重报（递增 `itemVersion` 触发复核）或由负责人按 Wave 2 流程 `invalidate` 旧证据。
3. **团队换版与单仓漂移联动（对齐 Wave 2 FR-02.2/02.3）**：
   - 关联 Spec 发生 `specDigest` 换版时，父 `Coordinator Mandate` 与全部未冻结子仓同步挂起（`team_goal_drifted`），严禁就地重绑续跑；
   - 若仅某 `teamBound` 子仓发生单仓漂移（如 `goalVersion` 升级且 `specDigest` 未变、单仓步骤改派或撤销操作者该仓 `report` 权），仅挂起受影响 `teamBound` 子仓并使其下游进入 `blockedByDependency`，不误伤无依赖的其他子仓。
4. **经 `revoking` 封闭的一键广播紧急撤权（对齐 Wave 1 FR-08.1 与底层架构 FR-04）**：
   - 仅 4.2 节允许的可办理入口可执行父/子一键紧急撤权（DSH 只读在正常态与 `stalled` 态均返回 403）；
   - **父一键广播撤权**：未开始/等待闸门/阻塞/挂起子节点立即转 `revoked`；在途 `running` 子节点先转 `revoking` 并**保持该工程写锁直至证实执行与受控验证进程全部退出封闭**后才转 `revoked` 释锁；已冻结子节点保留只读证据不销毁账本；
   - **单子仓撤权**：单子仓经 `revoking` 封闭转 `revoked` 后，自动触发其直接与间接下游进入 `blockedByDependency`，不影响同层无依赖子仓。

#### 验收条件

| 验收编号 | 对应需求 | 前提与操作 | 可观察结果及不变项 | 验收方式 |
| --- | --- | --- | --- | --- |
| AC-04 依赖仓失败与恢复 | FR-04 | 延续三层链拓扑 `B → F → D`（及并行仓 M），其中 B 已冻结、F/M/D 分别处于不同进度，且 M 已生成本地离线待提交团队队列项 `saved`。<br>① 制造 F 失败使 D 进入 `blockedByDependency`，核验 M 不受阻断完成冻结；对 F 签发局部 `v2`（必要时父升版 `v2` 追加预算）续修并冻结，核验 D 复核后解锁；<br>② 将 B 重冻结出新 `losslessTreeOid`（此时 D 仍在 `running`、F 与 M 已冻结）；<br>③ 尝试对未冻结的 D 豁免直接冻结、对 `upstreamChanged` 的 M 直接上送、以及观察 M 的离线队列项；<br>④ 对已冻结的 M 留痕豁免转 `frozenWaived` 后，再次重冻结 B 验证重转 `upstreamChanged`；<br>⑤ 触发 `specDigest` 换版与单仓失权漂移；<br>⑥ 分别由可办理入口与 DSH 只读触发父/子一键紧急撤权（含 `stalled` 态与 `revoking` 中途崩溃）。 | ① D 先 `blockedByDependency` 零空跑、F 续修冻结后 D 复核解锁，M 不受 F 失败影响；<br>② B 重冻结后 F、M、D 全链路标 `upstreamChanged`，且 M 离线队列项立转 `review` 拦发；<br>③ 未冻结 D 不可豁免跳过验证、M 直报 409；<br>④ 豁免绑定旧 OID 后 B 再次重冻结重转 `upstreamChanged`；<br>⑤ `specDigest` 换版全父未冻结挂起禁就地重绑，单仓失权仅挂受影响仓及其下游；<br>⑥ DSH 只读撤权 403（含 `stalled`），可办理撤权经 `revoking` 持锁封闭后转 `revoked`（崩溃进 `revoking_paused` 不复活），已冻结候选保留只读。 | 实测 |

### FR-05 跨仓交付与 Wave 2 团队 Spec 轮次的按项目分步映射

1. **按 `projectId` 独立绑定与离线建绑前置（`W3-Q4`）**：
   - Spec 存在在办团队轮次时，`Coordinator Mandate` 各子仓分别绑定至对应 `projectId` 的团队步骤（保留 `localOnly` 演练开关），**不在团队服务端创建跨仓聚合交付单**；
   - 若团队服务断线导致任一声明为 `teamBound` 的子仓未能取得在线 `bindingId`，须沿用 Wave 2 FR-01.1 禁止启动该子仓绑定团队写入（仅允许保存未启动草稿）；
   - 派生的活跃非演练子仓交付纳入团队开轮前置 `oldCandidates` 检出（`localOnly` 子仓不阻塞开轮）。
2. **权限与 `delegatedBy` 红线零放松**：
   - 每个子仓独立执行 Wave 2 脱敏、敏感凭据 Fail-Closed 阻断、单份 `.patch ≤ 4 MiB` 校验、受控原件托管与 `origin` 角色权限校验；
   - 操作者仅具部分子仓 `report` 权时，无权子仓团队绑定与上报必须 403 拒绝（绝不借父 Mandate 绕过按项目隔离）；
   - **`delegatedBy` 受托账号**严格沿用 Wave 2 交集降权（仅交集 `view`/`report`，严禁读/传受控 `.patch` 与脱敏日志、严禁异机接力与团队签收，返回 403）。
3. **本地聚合视图与混合模式标注**：本地工作台集中展示拓扑图、各子仓冻结/团队上报/签收状态、双层预算与一键广播撤权；当上游子仓为 `localOnly` 而下游子仓为 `teamBound` 的混合模式下，下游待核对上报草稿与聚合视图须显著标明「上游依赖仓为仅本机演练，未关联团队轮次」。

#### 验收条件

| 验收编号 | 对应需求 | 前提与操作 | 可观察结果及不变项 | 验收方式 |
| --- | --- | --- | --- | --- |
| AC-05 团队签发权限 | FR-05 | 本地启用回环 `team-serve`，Spec 在办团队轮次含后端与前端步骤；成员 Alice 仅具前端 `report+origin`、无后端 `report`；另有受托账号 `delegatedBy` 与团队断线场景。<br>① Alice 签发跨仓 Mandate：尝试后端绑团队步骤、切后端 `localOnly`、前端绑团队步骤（在断线与在线两种状态下）并核对混合模式提示与开轮 `oldCandidates`；<br>② 用 `delegatedBy` 账号尝试在跨仓交付中读取/上传受控 `.patch` 与签收。 | ① 后端绑团队步骤 403，切 `localOnly` 后仅本机演练且不阻团队开轮；断线时前端无 `bindingId` 禁启团队写入；在线完成冻结后混合模式显著标注上游为本机演练，前端独立完成脱敏/托管/上送；<br>② `delegatedBy` 读/传受控原件与签收全部 403。 | 实测 |

### FR-06 Bot 总览归并去重、撤权收起隔离与 `stalled` 保护

1. **双端一致的归并去重口径**：Electron 桌面与 DSH 插件的 Bot 总览 `attentionCount` 严格相等：
   - 同一团队退回事项与自动生成的同源 `L1-Draft` 在总览中**归并仅计 1 条待办**（绝不双计）；已 `stale` / `dismissed` 草稿不计入 `attentionCount`；
   - 同一 `Coordinator Mandate` 下存在任意待人工介入异常（`blockedByDependency`、`upstreamChanged`、`paused`、`team_goal_drifted` 或待上送草稿）时，在总览中**按父 Mandate 归并计 1 条父待办**并展开显示需处置子仓摘要；全子仓正常推进或等待团队签收归入「进行中」不计待办；
   - DSH 只读会话仅展示同数计数与只读详情，隐藏全部写入/预分析/豁免/撤权/签收按钮。
2. **撤权/换号即时收起**：团队撤销成员 `view` 权、切换团队账号或撤销 MR 托管鉴权后，对应 `L1-Draft`（含已生成的只读预分析摘要）及关联跨仓团队提示立即收起隔离并移出总览计数，防止退回原因或建议文件信息残留泄露。
3. **`stalled` 态保护**：处于 `stalled` 态时，拒绝新建预分析、签发草稿、签发/升版 `Coordinator Mandate` 与豁免写入（503），仅放行既有权限只读查看与可办理入口的紧急撤权（DSH 只读撤权仍 403）。

#### 验收条件

| 验收编号 | 对应需求 | 前提与操作 | 可观察结果及不变项 | 验收方式 |
| --- | --- | --- | --- | --- |
| AC-06 双端待办归属 | FR-06 | 同时存在 1 条团队退回（同源 `L1-Draft`）、1 条 `stale` 草稿、1 份含 2 个 `upstreamChanged` 子仓的父 Mandate 与 1 份等待团队签收的正常父 Mandate。<br>① 对比 Electron 与 DSH 只读总览 `attentionCount` 与按钮可见性；<br>② 撤销当前成员团队 `view` 权并复查总览与草稿正文；<br>③ 置服务为 `stalled` 态，测试预分析、草稿签发、父 Mandate 升版、可办理撤权与 DSH 只读撤权。 | ① 双端 `attentionCount` 严格相等且为 `2`（同源退回+草稿归并计 1、双异常父 Mandate 归并计 1，`stale` 与等待签收均不计待办），DSH 只读无写按钮；<br>② 撤权后对应草稿（含预分析）与待办计数即时收起隔离；<br>③ `stalled` 下写操作均 503，可办理撤权放行、DSH 只读撤权 403。 | 实测 |

### FR-07 桌面 / DSH GUI 深度可视化验收矩阵（`W3-Q5`）

每次包含 Bot / 团队 / OpenUI 改动的发版候选构建完成后，须在**隔离测试数据目录**按以下四主线执行 GUI 深度验收（发版前由 Agent 驱动 Electron 完成交互、核验渲染进程零未捕获控制台错误 `console.error`/`pageerror` 并截取关键界面核对，用后清理临时驱动脚本不向仓库沉淀持久测试套件；具备可用 DSH 宿主环境时在 DSH 插件窗格做同口径对照，无可用签名宿主时在交付记录中明确标注未覆盖范围）：

| 验收主线 | 核心页面与必验交互路径 | 必截界面与状态核对点 |
| --- | --- | --- |
| **M1 · Bot 基础版与总览** | 首页/项目内 Bot 总览双入口切换、筛选与回跳；模拟 `stalled` 告警条与可办理/DSH 只读紧急撤权对照。 | 双入口 `attentionCount` 严格一致；必截：`stalled` 横幅与写按钮禁用态。 |
| **M2 · 有界自治（Wave 1 + Wave 3）** | `L1-Draft` 待办（含 `stale` 折叠禁签与按需预分析）→ 跨仓 `Coordinator Mandate` 签发、拓扑并行、`blockedByDependency` 与 `upstreamChanged` 重跑/豁免、一键广播撤权。 | 过期草稿签发禁用；必截：拓扑图 `blockedByDependency` / `upstreamChanged` 警示卡片与重跑/豁免入口。 |
| **M3 · 团队桥接（Wave 2）** | 交付绑定团队步骤徽章、换版挂起横幅、敏感凭据 Fail-Closed 阻断警示、一键上送与离线队列重试、退回直达同源草稿、异机接力预览。 | 退回粘性警示、离线队列状态清晰；必截：脱敏阻断/退回警示及 DSH 视图无团队签收按钮对照。 |
| **M4 · OpenUI 进展分析试点** | 承接 OpenUI 试点 Q4 独立 Electron 复验：按 Q6 从固定 Vue 切换进入 OpenUI 视图 → 本地/团队切换、进度矩阵卡片渲染、追问收敛、轮次对比（R1→R2）、撤 `origin` 隐藏态与凭证跳转。 | 卡片无错位/白屏，撤权后正文隐藏不崩溃；必截：OpenUI 矩阵卡片与撤 `origin` 隐藏态。 |

#### 验收条件

| 验收编号 | 对应需求 | 前提与操作 | 可观察结果及不变项 | 验收方式 |
| --- | --- | --- | --- | --- |
| AC-07 候选包全程演练 | FR-07 | 发版候选包 + 隔离数据目录（预置 M1～M4 场景）。<br>由 Agent 驱动 Electron 按 M1～M4 执行全路径交互（M4 从固定 Vue 切入 OpenUI），核对 `console.error`/`pageerror` 为零并截取四主线必截关键画面（有可用 DSH 宿主时对照 DSH 窗格），清理临时脚本后核对日常目录与 `git status`。 | M1～M4 全部交互与必截视觉状态通过、控制台零未捕获错误；日常目录零污染、`git status` 无残留测试套件；未覆盖的宿主环境在交付记录中如实列明。 | 实测 |

## 业务范围与约束

### 1. 采用版本与上游来源

本规格从 [《Bot 有界自治、受控验证与只读分诊》](../2026-12-07-bot-bounded-autonomy/2026-12-07-bot-bounded-autonomy-spec.md)（Phase 1 延期项 `DEF-01` 多仓阶段图、`DEF-02` L1 演进）与 [《团队 Spec 协作 × Bot 工程交付桥接》](../2026-12-07-bot-team-collaboration-bridge/2026-12-07-bot-team-collaboration-bridge-spec.md) 衍生，沿用上游确立的不可变 Mandate 版本链、单工程独占写锁、四时点隔离校验、崩溃重启零静默续写、L0 三类 Spec 治理过滤、按项目隔离的团队权限（`view`/`report`/`accept`/`origin`、`delegatedBy` 不承接 `origin`）及双入口权限红线。

| 上游材料 | 位置与采用范围 | 版本或读取时点 |
| --- | --- | --- |
| Bot 有界自治基线（Wave 1） | [`2026-12-07-bot-bounded-autonomy-spec.md`](../2026-12-07-bot-bounded-autonomy/2026-12-07-bot-bounded-autonomy-spec.md)（不可变 Mandate `v1→v2` 与活跃时长口径、四时点隔离、L0 三类治理红线、FR-05.3 崩溃重启暂停、FR-08.1 `revoking` 封闭、`DEF-01`/`DEF-02`） | `dsh@4ee40fa`（2026-12-07 读取） |
| 团队协作桥接基线（Wave 2） | [`2026-12-07-bot-team-collaboration-bridge-spec.md`](../2026-12-07-bot-team-collaboration-bridge/2026-12-07-bot-team-collaboration-bridge-spec.md)（默认绑定团队步骤、在线 `bindingId` 前置、`oldCandidates` 检出、FR-02.2/02.3 换版/失权/改派规则、受控原件托管、`delegatedBy` 与 Q8 签收权分界） | `dsh@4ee40fa`（2026-12-07 读取） |
| Bot 基础版与总览基线 | [`2026-12-02-workbench-bots-spec.md`](../2026-12-02-workbench-bots/2026-12-02-workbench-bots-spec.md)（FR-32～37 Bot 总览归并去重口径与双入口跳转） | `dsh@4ee40fa`（2026-12-07 读取） |
| Spec 进度研判与 Bot 联动试点 | [`2026-12-07-spec-progress-analysis-pilot-spec.md`](../2026-12-07-spec-progress-analysis-pilot/2026-12-07-spec-progress-analysis-pilot-spec.md)（Q4 独立 Electron 复验与 Q6 固定 Vue 切 OpenUI 试点，纳入 GUI 四主线矩阵） | 工作树（2026-12-07 读取） |
| 底层架构与运行健康基线 | [`2026-12-07-workbench-node-architecture-foundation-spec.md`](../2026-12-07-workbench-node-architecture-foundation/2026-12-07-workbench-node-architecture-foundation-spec.md)（FR-04 `stalled` 权限矩阵：拒新写与新派发、仅可办理入口放行紧急止损、DSH 只读仍拒止损） | `dsh@4ee40fa`（2026-12-07 读取） |
| 本轮业务澄清裁决 | `W3-R0`、`W3-Q1～W3-Q5`（2026-12-08 会话确认） | 见第 8 节「澄清裁决追溯表」 |

### 3. 范围与非目标

#### 3.1 本次范围
- **FR-01**：`L1-Draft` 纯事件驱动自动起草（严守 L0 `in_spec` 治理过滤、按 Wave 2 换版规则分流、同源指纹幂等去重、单工程 5 条未处理上限与淘汰规则）；
- **FR-02**：`L1-Draft` 默认零子进程纯结构化起草、按需「只读预分析」（防注入/单飞/防复活）、全量过期条件自动转 `stale` 禁盲签、以及签发承接 Wave 2 团队绑定；
- **FR-03**：`Coordinator Mandate` 不可变版本链（`v1 → v2`）、阶段依赖 DAG、继承 Wave 1 子仓四时点隔离红线、单工程独占写锁、原子预扣双层预算（活跃执行时长累加）及崩溃重启强制暂停；
- **FR-04**：跨仓局部失败隔离（`blockedByDependency`）与局部续修解锁、上游重冻结多级联标旧（`upstreamChanged`，区分已冻结/未冻结及已入队/已上送团队）、团队换版与单仓漂移联动、以及经 `revoking` 封闭的一键广播紧急撤权；
- **FR-05**：跨仓交付与 Wave 2 团队 Spec 轮次的按 `projectId` 独立绑定、`delegatedBy` 权限与离线建绑前置、`oldCandidates` 检出与混合模式提示；
- **FR-06**：Bot 总览统一归并去重口径、撤权/换号即时收起隔离与 `stalled` 保护；
- **FR-07**：覆盖四条主线的桌面 / DSH GUI 深度可视化验收矩阵。

#### 3.2 明确非目标与顺延项
1. **不做 `L1-Shadow` 自动写盘影子候选**：不在未获人工签发前自动创建隔离 Worktree 写代码或运行写验证（顺延至 Wave 4 视 `L1-Draft` 采纳率再议）。
2. **不做 L2 自动推送 / 自动合入 / 自动外发 MR 评论 / 自动提交团队报告**：所有外部写入与正式上报仍严格保留人工显式确认。
3. **不做定时全仓巡检与公网 Webhook 接收器**：`L1-Draft` 仅由工作台内既有可观察事件驱动。
4. **不在团队服务端新增跨仓聚合交付单**：不改变 Wave 2 按 `projectId` 隔离的权限模型与逐 AC 签收契约。
5. **不沉淀持久通用 UI 测试套件入仓**：遵守本仓 `AGENTS.md`，发版前 GUI 验收按矩阵使用并清理临时驱动材料。
6. **不捆绑旧 Rust 侧车退役与 SQLite WAL 切换**：由独立规格 [W2-DEF-01](../2026-12-07-workbench-rust-retirement-and-wal/2026-12-07-workbench-rust-retirement-and-wal-spec.md) 承接。

### 4. 核心概念、统一权限矩阵与状态机

#### 4.1 核心概念
- **`L1-Draft`（只读自动起草草稿）**：由合规上游事件自动生成的结构化待审草稿，绑定唯一来源指纹，正文严格将「已采用 Spec 条款」与「不可信外部摘录」分栏隔离，**不持有工程写锁、不关联 Worktree**。
- **`Coordinator Mandate`（跨仓父授权）**：围绕同一已采用 Spec（锁定唯一 `specDigest`）签发的不可变版本链父授权（`v1 → v2`），声明 ≥ 2 个活跃登记项目的无环阶段依赖拓扑、全局与单子仓双层预算，向下派生各子仓不可变子 Mandate。
- **`blockedByDependency`（前置依赖阻塞态）**：任一上游阶段子仓未达成冻结（失败、超预算、挂起或撤权）时，其直接与间接下游子仓自动进入的阻塞态，禁止空跑。
- **`upstreamChanged`（上游重冻结标旧态）**：当上游阶段子仓重新冻结出新 `losslessTreeOid` 时，其所有直接与间接下游子仓自动进入的标旧态（区分「未冻结节点」与「已冻结节点」的恢复路径），禁止静默沿用旧契约上送或签收。

#### 4.2 统一角色/入口 × 动作权限矩阵

| 动作 | Electron 桌面（`owner`） | 本机浏览器（`local`） | DSH 可办理（`readOnly: false`） | DSH 只读（`readOnly: true`） | 团队受托账号（`delegatedBy`） | `stalled` 异步停滞态 |
| --- | --- | --- | --- | --- | --- | --- |
| 查看 `L1-Draft` / `Coordinator Mandate` / 总览 | 允许 | 允许 | 允许 | 允许（只读） | 仅限具 `view` 交集项目（禁读受控原件） | 既有权限只读放行 |
| 触发 `L1-Draft`「只读预分析」 | 允许 | 允许 | 允许 | 拒绝（403） | 仅本机只读（不涉团队受控原件） | 拒绝（503） |
| 签发/忽略 `L1-Draft`、签发/升版 `Coordinator Mandate` | 允许 | 允许 | 允许 | 拒绝（403） | 仅本机或具 `report` 交集步骤（严禁读/传受控原件） | 拒绝（503） |
| `upstreamChanged` 触发重跑 / 留痕豁免 | 允许 | 允许 | 允许 | 拒绝（403） | 仅具权限子仓（不越权团队原件） | 拒绝（503） |
| 父/子 `Coordinator Mandate` 一键紧急撤权 | 允许 | 允许 | 允许 | **拒绝（403）** | 仅本人本机在途任务 | **仅前 3 列可办理入口放行（DSH 只读仍 403）**；落账受阻时标「止损已下发、终态待重启核对」 |
| 子仓绑定团队步骤 / 上传受控原件与报告 | 允许（按项目 `report`/`origin`） | 允许（按项目 `report`/`origin`） | 允许（按项目 `report`/`origin`） | 拒绝（403） | 可 `report` 仅摘要；**严禁读/传受控原件（403）** | 拒绝（503） |
| 团队逐 AC 签收 / 退回 / `invalidate`（沿用 Q8） | 允许（签收/退回需 `accept`，`invalidate` 需 `manage`） | 允许（签收/退回需 `accept`，`invalidate` 需 `manage`） | **拒绝（403）** | **拒绝（403）** | **拒绝（403）** | 拒绝（503） |

#### 4.3 状态流转图

```mermaid
stateDiagram-v2
    state "L1-Draft 生命周期" as L1 {
        [*] --> pendingReview : L0 in_spec 新增失败 / 团队 returned / 合规换版分流 (同源去重)
        pendingReview --> pendingReview : 可办理入口手动点击「只读预分析」(单飞/不覆盖手工编辑)
        pendingReview --> converted : 人工核对并显式签发 Mandate (承接团队绑定)
        pendingReview --> dismissed : 人工忽略关闭
        pendingReview --> stale : 上游解决 / 新修订覆盖 / MR关合换SHA / 撤权 / Spec换版 / 配额淘汰(supersededByQuota)
        stale --> [*] : 签发一律 409 拦阻
        converted --> [*]
        dismissed --> [*]
    }
```

```mermaid
stateDiagram-v2
    state "Coordinator Mandate 子仓节点状态" as CM {
        [*] --> waitingStage : 等待上游阶段冻结闸门
        waitingStage --> running : 上游全冻结 + 原子预扣全局配额 + 取本工程写锁
        waitingStage --> blockedByDependency : 上游失败/挂起/撤权
        blockedByDependency --> waitingStage : 上游局部续修达标冻结解锁
        waitingStage --> paused : 服务异常崩溃冷重启
        running --> paused : 服务异常崩溃冷重启
        paused --> waitingStage : 人工核对封闭后显式恢复
        running --> frozen : 达标自动冻结 (产出 losslessTreeOid)
        running --> failedOrSuspended : 验证失败/越界/超预算/团队漂移(team_goal_drifted)
        failedOrSuspended --> running : 单独签发子修订(或父升版 v2)续修
        running --> upstreamChanged : 上游重冻结新 losslessTreeOid (安全挂起)
        frozen --> upstreamChanged : 上游重冻结新 losslessTreeOid
        frozenWaived --> upstreamChanged : 上游再次重冻结新 losslessTreeOid
        upstreamChanged --> running : 人工显式「按新上游重跑」或「未冻结节点豁免继续跑完验证」
        upstreamChanged --> frozenWaived : 仅限已冻结节点经人工显式留痕豁免 (绑定上游 OID)
        running --> revoking : 父/子一键紧急撤权 (保持工程写锁直至进程封闭)
        revoking --> revoking_paused : 撤权封闭前服务崩溃重启 (严禁复活)
        revoking_paused --> revoked : 重启核实封闭后仅允许收敛终态
        revoking --> revoked : 证实执行与验证进程全封闭后释锁
        waitingStage --> revoked : 父/子一键紧急撤权
        paused --> revoked : 父一键紧急撤权
        blockedByDependency --> revoked : 父一键紧急撤权
        failedOrSuspended --> revoked : 父一键紧急撤权
        upstreamChanged --> revoked : 父一键紧急撤权
    }
```

### 7. 独立正文审查与修订记录（2026-12-08）

- **初审方式**：独立只读子上下文（隔离起草过程），对照 `spec-workflow.md` 及 Wave 1 / Wave 2 / 底层架构 / OpenUI 试点四份上游规格完成全量三项审查。
- **初审闭环（6 项 P0、5 项 P1、3 项 P2 全部修订）**：
  - `P0-1`：FR-01.1 收窄 MR 触发至 Wave 1 L0 `in_spec` 结论（禁 `out-of-spec` / `insufficient_info`）并按 Wave 2 FR-02.3 拆分换版三类分流（`goalVersion` 微调重绑、`specDigest` 换版另开新单、失权/改派禁生成）；
  - `P0-2`：FR-03.4 补齐崩溃重启强制 `paused` 与 `revoking_paused` 规则，FR-04.4 与状态图补齐 `running → revoking → revoked` 写锁封闭不变量；
  - `P0-3`：FR-04.2 区分已冻结/未冻结 `upstreamChanged` 处置、补齐 `frozenWaived` 随上游再重冻结回退、三层链 `A→B→C` 全下游级联标旧，以及联动本地离线队列转 `review` 与已上送步骤警示；
  - `P0-4`：新增第 4.2 节统一角色/入口权限矩阵，补齐 `delegatedBy` 禁读/传原件与签收、`stalled` 态 DSH 只读仍拒撤权（403）、浏览器 `local` 入口及撤权/换号即时收起 `L1-Draft` 与预分析；
  - `P0-5`：FR-03.3 明确全局运行时长口径（各子仓活跃执行时长累加）、并发单写入者原子预扣全局轮次、以及父 `Coordinator Mandate` 不可变版本链升版（`v1 → v2`）；
  - `P0-6` & `P1-1～P1-5` & `P2-1～P2-3`：补齐 FR-03.1 子仓四时点继承与拒绝 AC、FR-04.1 续修解锁 AC、FR-04.3 团队换版与单仓漂移 AC、总览同源退回与父 Mandate 归并去重口径、全量 `stale` 过期条件与预分析单飞防复活、离线 `bindingId`/`oldCandidates`/混合模式与单子仓撤权、重绘两张状态图与正文一一对齐、以及 M4 承接 OpenUI Q4/Q6 与控制台零报错门槛。
- **定点复查放行（2026-12-08）**：原独立只读审查上下文复读修订版，确认全部 6 项 P0、5 项 P1 与 3 项 P2 均已彻底闭环且与四份上游规格无冲突；顺手采纳 2 处非阻塞微调（第 4.2 节明确 `invalidate` 需 `manage` 权；第 4.3 节状态图补齐 `paused --> revoked` 出边）后正式标为 `ready`。

### 8. 澄清裁决追溯表与顺延登记

| 编号 | 决策议题 | 2026-12-08 已确认结论 | 已否决方案 | 对应落点 |
| --- | --- | --- | --- | --- |
| **W3-R0** | L1 自治等级定位 | `L1-Draft`（纯只读自动起草修复/Mandate 草稿，零自动建 Worktree 写盘） | `L1-Shadow`（顺延 Wave 4）；或跳过 L1 | FR-01, FR-02 / AC-01, AC-02 |
| **W3-Q1** | `L1-Draft` 触发来源与配额 | 纯事件驱动（L0 `in_spec` 失败 / 团队 `returned` / 合规换版分流），同源幂等去重，单工程未处理上限 5 条，过期与配额淘汰转 `stale` 409 禁盲签 | 开启定时巡检轮询 | FR-01, FR-02 / AC-01, AC-02 |
| **W3-Q2** | `L1-Draft` 默认分析深度与成本 | 默认零子进程纯结构化起草（零自动模型消耗），人工按需点击「只读预分析」深化（单飞/防注入/防复活）或直接签发 | 每次触发自动跑只读模型代码扫描 | FR-02 / AC-01, AC-02 |
| **W3-Q3** | 跨仓 Mandate 拓扑与部分失败/重冻结语义 | 无环阶段依赖（同层多仓独立写锁并行、跨阶段冻结闸门串行）；单仓失败阻塞下游并保留已完成子仓、支持续修解锁；上游重冻结触发全下游 `upstreamChanged` 待重跑或留痕豁免 | 全串行一败全挂；或仅同层无依赖并行 | FR-03, FR-04 / AC-03, AC-04 |
| **W3-Q4** | 跨仓交付与团队轮次映射 | 按子仓 `projectId` 分别绑定 Wave 2 团队步骤，严守按项目权限、`delegatedBy` 降权与独立签收；父 Mandate 仅做本地进度/预算/撤权聚合 | 团队服务端新增跨仓聚合交付单整体签收 | FR-05 / AC-05 |
| **W3-Q5** | GUI 深度验收落地方式 | 规格固化四主线 GUI 验收矩阵，发版前在隔离目录由 Agent 驱动 Electron 交互、零报错与截图核验（不留持久套件）+ DSH 同口径对照 | 仅保留纯人工逐页 GUI 走查清单 | FR-07 / AC-07 |

| 顺延编号 | 顺延范围 | 排除原因 | 后续启动条件 |
| --- | --- | --- | --- |
| **W3-DEF-01** | `L1-Shadow`（隔离 Worktree 自动试修并冻结影子候选） | 先用 `L1-Draft` 验证低噪音信任度与采纳率，避免未授权写盘与算力浪费 | `L1-Draft` 线上采纳稳定后于 Wave 4 立项 |
| **W3-DEF-02** | L2 自动推送 / 自动合入 / 自动外发评论与公网 Webhook | 现阶段严守远端变更与团队签收人工最终把关红线 | 需另立安全审批与外部部署专题 |
