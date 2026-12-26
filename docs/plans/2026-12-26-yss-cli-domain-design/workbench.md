# Node 工作台 · 轮次、运行时与验收设计

[返回架构总览](README.md) · [客户端配合](ui.md) · [工程 Worker](rust.md)

**首要约束**　“频道已受理”“宿主已启动”“作业已完成”“条款已通过”“业务已签收”由不同证据支持。沿用现有七个上下文和存储归属。把业务判断放回拥有这些事实的模块，跨域只交换完成当前操作所需的证据。

## 1. 模块落点与公开能力

以下路径相对 `workbench-node/src`。新增的接口只在进程内使用，保持原有 HTTP 路由、DTO、返回码、事件名和授权语义。跨上下文使用 `index.ts` 公开能力，组合根调用各自的 `bootstrap.ts`。领域代码不导入 Express、SQLite 或宿主实现。

| 原调用点 | 目标职责与接口 | 依赖限制 |
|---|---|---|
| [composition.ts](../../../workbench-node/src/entrypoints/composition.ts#L52) | 按实例创建运行时、读模型、仓储和服务。由提供方构造只暴露所需操作的能力对象 | 收回 `deliveryRepo` 原始记录读写与 `as any` 映射，团队桥接原有同事务写入须继续在同一事务 |
| [round-start-dispatcher.ts](../../../workbench-node/src/contexts/bot-cognition/application/rounds/round-start-dispatcher.ts#L38) | 保留 `BotRoundsService.start` 门面。`bot-cognition/application/rounds` 负责请求校验、准备、提交、启动 | 共用现有会话锁、`pendingAccepts` 和活动作业表。禁止按入口复制一套受理流程 |
| `bot-cognition/domain` | 接收范围、重试权限上限、草稿来源及变更判定 | 输入快照，输出决定和拒绝依据。读取目录、模型探测、实际写入留在应用层 |
| [acceptance-board.ts](../../../workbench-node/src/transport/http/routes/acceptance-board.ts#L409) 及 `acceptance-board-source.ts` | `team-forge/application/board` 提供任务命令、只读投影、原回执核对、交办准备和关联 | 路由只解析认证身份、DTO 和错误。应用层不接收 `Request`、原始令牌或全量 `Services` |
| [board-progress.ts](../../../workbench-node/src/transport/http/routes/board-progress.ts#L165) 及同名前缀文件 | `team-forge/application/progress` 拥有配置约束、运行调度、暂停与恢复、逐仓写回编排 | 验证器、工作树、频道、委派分别由原上下文适配。`team-forge/domain` 保留状态转换与签收规则 |
| [server.ts](../../../workbench-node/src/entrypoints/server.ts#L312) | 装配一次服务和受控任务，向路由与后台核对器注入同一实例 | 定时器和取消控制器有明确关闭者。注册路由不再创建另一份调度状态 |

**依赖与文件边界。** 遵循[现有架构规则](../../../workbench-node/scripts/check-arch.mjs#L645)，仅 `entrypoints/composition.ts` 和 `entrypoints/team-server.ts` 跨域直接导入 `bootstrap.ts`。`server.ts` 消费已组装能力，路由不持有 `WorkbenchStore`。`index.ts` 仅公开领域类型和应用能力。按[已有文件预算](../../../workbench-node/scripts/check-arch.mjs#L67)，先从 `store.ts`、`pi-manager.ts`、`acceptance-board.ts` 移出能独立验证的职责，再接入新函数，沿用现有上限。

**解开双向依赖。** 现有交办路由把 `board.prepare` 交给 Bot 路由。改由组合入口把 `BoardDispatch` 和 `BotRoundsService` 交给一处跨域协调函数。Bot 模块不反向导入看板，团队模块通过 `BotReceiptReader` 观察作业。现有协调、委派与自动化共享的目录读、工具能力和工作树状态同样通过用例端口传递。先迁一个调用者，再删除其旧直连。禁止新增一层透传全量上下文的服务定位器。

## 2. Bot 轮次受理

[原请求处理](../../../workbench-node/src/contexts/bot-cognition/application/rounds/round-request.ts#L83) 和 [受理服务](../../../workbench-node/src/contexts/bot-cognition/application/rounds/bot-rounds-service.ts#L224) 继续作为入口。HTTP、CLI、队首、追问、委派唤醒、分别答复复用这一流程。保留 `Promise<ModelRow>` 的调用约定，内部收窄为以下协作。

```typescript
type Admission =
  | { kind: 'replayed', job: RecordedJob }
  | { kind: 'accepted', job: RecordedJob }

interface RoundAdmission {
  start(input: ValidatedTurn, scope: AdmissionScope): Promise<Admission>
}
interface ManagedLaunch {
  bind(jobId: string): void
  release(jobId: string): void
}
```

`ValidatedTurn` 由协议校验产生。`AdmissionScope` 由可信入口组装，包含调用来源、可复核身份、工作空间访问和取消信号。`scope` 可携带由可信协调器提供的 `ManagedLaunch`。服务内部独占启动权，按作业 ID 一次登记、至多启动一次。`start` 在返回之前完成登记和授权绑定，不能把尚未消费的启动句柄交给上游。重放分支没有启动、绑定或恢复授权的能力。

### 2.1 受理步骤与资源所有权

| 顺序 | 内部步骤 | 输入、输出和失败语义 |
|---|---|---|
| 1 | `beginAdmission` | 检查关闭状态，解析请求与图片等摘要。先查历史作业并按原规则验证请求归属与内容。同 ID 异会话或内容冲突继续拒绝，同会话在途返回原待核对错误 |
| 2 | `withConversationLock` | 在同一实例登记 `pendingAccepts`，按原会话锁规则进入，竞争失败立即报冲突。锁内再次查历史作业。所有退出路径清理本次占位 |
| 3 | `resolveParticipants` 与 `resolveAccess` | 复用收件人、频道和临时会话限制。历史授权只能在当前有效权限内使用。`preview/question` 保持只读，重试核对原模型、接手人、工程及当前配置 |
| 4 | `prepareTurn` | 解析工程、Home、材料范围、引用和上下文，探测宿主，准备会话、提示词与必要的写占用。Home、协调和委派沿用各自的受限方式。未提交前由准备对象负责释放 |
| 5 | `commitAdmission` | 最后一次异步等待后复查关停、成员版本、工程身份、权限、来源、设备、草稿和队首。按需预留及绑定图片。提交事务内最后复查请求归属，再写入作业与初始事件 |
| 6 | `registerAndLaunch` | 将已提交作业、取消器、等待者、写占用、差异记录转交活动作业管理。先登记受控 Promise，再按需绑定受管授权，最后启动，最终只释放一次。提交后异常按原作业处理，禁止回到受理前分支 |

[当前实现](../../../workbench-node/src/contexts/bot-cognition/application/rounds/round-start-dispatcher.ts#L624) 已有多项二次复核。拆分时保留每项复核原有时点。新设计另补最后一次等待后的关闭检查。对从磁盘或外部服务读取的结果应保存可核对的版本或目录身份，不能用一次早期布尔判断跨越多个异步调用。

### 2.2 跨入口请求号与提交点

[请求号索引](../../../workbench-node/src/kernel/storage/workbench-schema.ts#L28)允许重复，[jobByRequest](../../../workbench-node/src/store.ts#L767)只取首条。会话锁之后仍有异步准备，[工程维护](../../../workbench-node/src/kernel/storage/engineering-worker.ts#L274)另有在途表。即使两个入口各自互斥，也存在一方刚查完作业、另一方先落库的窗口。

建议在 `kernel/storage` 提供同步的 `commitJobAdmission`。它只负责在同一 `mutateExtension` 事务内取全量同号事实、运行归属判定和调用 `commitEffectsInTx`。由 Bot 与工程各自的适配器提供判定，不向内核下放 Bot 成员或工程授权策略。沿用 `BEGIN IMMEDIATE`、变更标记、revision、提交后通知和原事件缓冲。已在事务内的调用复用事务版本，禁止嵌套 `BEGIN`。

| 锁内重读的事实 | 允许的处理 |
|---|---|
| 无原作业，未被其他操作占有 | 同时核对 `mutationReceipt`、`jobRequest`、`deletedJobRequest`、队列所有者及适用的频道记录。只有能核实属于本次请求的占位才可消费，提交一次 |
| 唯一原作业，当前可见且同一意图 | 工程按原预览 ID 和既有历史兼容规则，Bot 按原会话、请求内容、接收与权限语义核实。重放只返回原作业，`changed=false`，无新事件或运行 |
| 异类、异意图、占位冲突、多条或损坏 | 按访问权限拒绝，不能挑首条返回或自动合并历史记录。以原始作业 ID 核对受影响的在途作业，禁止借另一笔作业补全本次 |
| 外部图片已预留，主提交失败或重放 | 只有证明本次候选 `jobId` 未提交，且回执地址、预留版本、图片和归属完全吻合，才能补偿自己的绑定。其他作业或回执不得改动。结果未知时保持待核实 |

`pendingAccepts` 拦截同实例的在途重复请求，工程 `accepting` 可合并同预览的请求。盘点其他写 `job.requestId` 或占用同一请求空间的队列、批准和撤销入口，按各自契约接入相同事务判定。允许一项操作持有多条关联记录，禁止把它们误判成多个作业。进程内占位只在同一实例有效。首轮保证范围限于已迁入口与同一工作台库，不声称外部宿主恰好执行一次。

### 2.3 提交、启动和回执

```mermaid
sequenceDiagram
  participant C as 频道调用者
  participant A as 轮次受理服务
  participant S as SQLite
  participant M as 图片索引
  participant H as 实例运行时
  C->>A: 发送原会话、请求号与草稿版本
  A->>S: 查原作业，进入会话互斥后复查
  alt 已有作业且原意图一致
    A-->>C: 返回原作业，不启动
  else 新请求
    A->>A: 准备并复核权限及目标
    opt 需要频道回执且带图
      A->>S: 独立预留 binding v1
      A->>M: 绑定原会话和图片
    end
    A->>S: 事务内再查同号归属，唯一新请求才提交
    alt 发现既有请求或冲突
      S-->>A: 重放或拒绝，不写新作业
      A-->>C: 核实本次预留后返回
    else 已写入作业、初始事件及适用回执
      S-->>A: 提交完成
      A->>A: 登记执行与取消，按需绑定受管授权
      A-->>C: 返回已受理的原作业
      A->>H: 仅绑定成功或无需绑定时运行
    end
  end
```

图示区分持久提交和宿主执行。提交完成后，客户端收到响应与宿主实际开始运行的先后受进程调度影响。`agentDispatching` 属于初始事件，`agentDispatched` 单独记录，两者都不能证明模型成功。

- **一次 SQLite 提交。** 复用 [commitEffectsInTx](../../../workbench-node/src/store.ts#L700) 的写集合，覆盖作业、适用的队首变更、交接和会话状态、首次引导、回执及 `run`、条件性的 `userMessage`、`botContextInjection`、`agentDispatching`。保留 [DSH 历史编解码](../../../workbench-node/src/kernel/storage/history.ts#L54)。没有新增领域事件时无需再包装一层 Outbox。
- **图片跨资源窗口。** [频道回执](../../../workbench-node/src/contexts/bot-cognition/application/rounds/channel-receipts.ts#L15) 仅用于原有 `usesDesktopDraft && (channel || (queuedDraft && hasImages))` 条件。回执键绑定会话和请求。无图时检查记录不存在并在主事务写 `accepted v2`。有图先独立写 `binding v1`，绑定外部索引后以预期版本 1 在主事务改为 `accepted v2`。不能把外部图片索引描述为 SQLite 事务的一部分。
- **撤回或补偿。** 已有相符作业或仍在受理时不得关闭回执。用户撤回遇同号异类或归属不明时停在待核实。确认本次没有作业后，显式撤回或原有失败补偿才可将 `binding v1` 改为 `restoring v2`，按原归属恢复图片，再以预期版本关闭为 `closed v3`。恢复中断只可续做原恢复。无记录时显式撤回也需“必须不存在”的条件写。普通单聊遵循[独立的查询语义](../../../workbench-node/src/contexts/bot-cognition/application/local-bots.ts#L732)。
- **提交结果不明。** 先查原作业与原回执。无法读取时保留待核实事实，禁止自动解绑、清空草稿或重投。只有证明未提交才能走准备失败清理。发现已提交即按提交后收尾。
- **提交后异常。** 将通知、标题和后续联动放在受控执行管理之后。若启动失败且能核实没有在途进程，按原作业记录终态。若登记、结算持久化失败或原生进程退出无法确认，保留需要核对的作业和资源保护。`native_exit_unverified` 不能显示为已安全取消。停止后迟到的答复不能触发下一次派发。

**隔离研发的授权窗口。** [普通入口](../../../workbench-node/src/transport/http/routes/acceptance-board.ts#L749)在关联之后绑定，[推进入口](../../../workbench-node/src/transport/http/routes/board-progress-bots.ts#L133)在受理返回后绑定。若宿主立即委派，可能早于绑定。将 `bind(jobId)` 移至持久提交后、首次宿主或工具调用前，执行同步绑定，核对预先确认的工程、成员、验证器、文件、轮次和当前占用。同一作业的授权既不可转给其他作业，也不可从 HTTP 字段直接构造。实际委派和写回前仍按[原授权校验](../../../workbench-node/src/contexts/bot-cognition/application/delegation/board-runs.ts#L53)重查权限与范围。

登记或绑定失败时不启动，原作业按既有失败或待核对语义收尾，调用者仍可查已受理事实。看板只记录受阻，禁止另发或降级为普通可写任务。`DispatchLease.release` 只释放准备占位。成功绑定的授权由活动作业持有，到期、撤销或作业结算后失效，禁止在路由 `finally` 中提前删除。绑定完成与看板关联依然可以分步，中断时只恢复事实。

### 2.4 关闭、恢复和事件

[现有装配](../../../workbench-node/src/entrypoints/server.ts#L312)在恢复之前注册看板，[注册时](../../../workbench-node/src/transport/http/routes/acceptance-board.ts#L603)就启用定时器，[推进任务结束](../../../workbench-node/src/transport/http/routes/board-progress.ts#L295)还会再次调用 `pump`。仅清理定时器无法停止已发出的异步动作。改为实例级生命周期，由组合入口统一拥有，路由注册只连接用例。

1. **构造与启动。** 创建仓储、受理服务、调度器、控制器集合与实例代次。各域恢复、Outbox 重放完成后才激活调度器与对外入口。定时核对保持 6 秒且防重入。启动半途异常也走同一关闭路径，未启动者无需等待首次任务。
2. **冻结。** 发布关闭状态，拒绝新受理、定时触发、队首唤醒、`finally → pump` 和新的授权。取消待准备请求及可取消读取，禁止未过提交点的动作进入提交。已提交的必须完成登记或留下可恢复记录。冻结后仍允许本代已登记工作的必要结算。
3. **排空与释放。** 跟踪全部在途 Promise，核实原作业、已发到远端的命令和逐仓写回。超时先持久保留原请求和未决事实，再失效代次，禁止迟到回调写库、续发或恢复授权。未确认退出的资源保持受限。最后释放写者、运行时、实时通道、订阅和数据库，不能仅依赖[旧注册逆序](../../../workbench-node/src/entrypoints/server.ts#L453)。重复关闭返回同一个完成结果。

[轮次恢复](../../../workbench-node/src/contexts/bot-cognition/application/rounds/round-job-coordinator.ts#L112) 对未终结的普通轮次做中断收尾并失效旧审批。进程内续段另有原进程退出、写入回执、工具静止和恢复复核约束。重开工作台不会因此启动新轮次。

| 事件通道 | 权威来源 | 恢复边界 |
|---|---|---|
| 作业时间线 | `job_events` 和原作业 ID | [实时入口](../../../workbench-node/src/transport/realtime/hub.ts#L72)按 `after` 读取。仅追加事件不保证全局 revision 增长 |
| 页面刷新 | `/api/changes`、已提交读模型和当前权限 | 合并唤醒、重新读取，页面失效不得重发命令 |
| 需可靠传递的跨域事件 | [UnitOfWork](../../../workbench-node/src/kernel/storage/unit-of-work.ts#L229) 中显式暂存的 Outbox | 保留聚合顺序、高水位、订阅者身份和已完成集合。可重放处理器只恢复事实或幂等投影。启动模型、派发子任务和写工程的订阅显式关闭 `allowReplay` |

## 3. 运行时按实例注入

[当前工厂](../../../workbench-node/src/contexts/agent-runtime/bootstrap.ts#L14) 创建实例后又更新[默认注册表](../../../workbench-node/src/contexts/agent-runtime/registry.ts#L269)。基线对 AST 中实际调用表达式计数，Bot 59 次、交付 7 次、团队 1 次、内核 2 次。目标为服务调用链零默认获取，保留现有注册表的探测、策略和执行包装。

| 消费能力 | 建议的内部接口 | 迁移示例 |
|---|---|---|
| 宿主目录和探测 | `RuntimeCatalog`，提供能力视图、`probe`、`listModels`、默认模型及工具提示 | 局部设置、成员能力、交接分析、交付提示。读取能力无需取得可执行适配器 |
| 会话和执行 | `TurnRuntime`，提供 `prepareSession`、`runTurn`、目标校验 | 普通轮次、受管子任务、交付。经原 `registry.runTurn` 保留探索策略，受限子代理继续使用已有约束 |
| 运行中操作 | `RunControl`，提供可用性、`steerActiveRun`、`drainUnconsumedSteers` 和原信号取消 | 追加消息、停止、未消费回执。键必须属于同一实例和运行 |

1. 在组合入口为同一注册表创建窄视图，绑定方法接收者。沿用 OpenUI、自动化和 HTTP 已经显式传入实例的做法。系统信息通过已绑定的读取函数传递，避免给所有作业账本注入宿主。
2. 先迁轮次完整链路及自动标题、上下文快照，再迁交付准备、授权单身份、团队分析、配置、委派与后台任务。每条链从探测到关闭只用同一个实例。未迁移模块的旧入口不作为新代码隐式兜底。
3. 清理默认 getter、setter、懒建和无用再导出。同时检查 [Pi 引导通道](../../../workbench-node/src/contexts/agent-runtime/pi/pi-steer-channel.ts#L29)、[Pi 探测](../../../workbench-node/src/contexts/agent-runtime/pi/pi-runtime.ts#L599) 与 [DSH 探测](../../../workbench-node/src/contexts/agent-runtime/dsh/dsh-acp.ts#L637) 的模块级状态。与实例相关的缓存随实例创建及销毁，纯平台常量才允许共享。现行 Pi、DSH 执行与退役宿主只读兼容不变。
4. 在同一进程创建 A、B 两个不同数据目录和探测配置，交错探测、准备、运行、追加、清理。使用相同模拟 runId 验证通道隔离。关闭 A 后 B 保持可用。注入替身只能证明接线，实际宿主的子进程退出和会话复用须另验。

**宿主内部也按实例隔离。** 从 [Pi 环境](../../../workbench-node/src/contexts/agent-runtime/pi/pi-environment.ts#L25)把目录、登录探测缓存和在途 Promise 收到实例内。将同一探测器交给 [Pi 管理器](../../../workbench-node/src/contexts/agent-runtime/pi/pi-manager.ts#L980)、适配器及 [DSH 原生执行](../../../workbench-node/src/contexts/agent-runtime/dsh/dsh-acp.ts#L1316)。强刷递增代次，只清本实例的键，旧请求完成时不得回填或清掉新请求。关闭时撤销本实例通道、停止探测并使代次失效。[DSH 探测结果](../../../workbench-node/src/contexts/agent-runtime/dsh/dsh-adapter.ts#L104)可能包含凭据。就绪判断在运行时内部完成，`RuntimeCatalog` 仅传允许的宿主标识、模型摘要、就绪标志和可公开原因，不输出原对象、登录内容或环境变量。

## 4. 看板应用服务与写入边界

[当前入口](../../../workbench-node/src/transport/http/routes/acceptance-board.ts#L318) 在读取看板时也会触发 `refreshLocal`，可能补关联、状态和证据。迁移第一步要保留读请求能看到最新核对结果的行为。将“获取可信事实、按条件更新、生成可见快照”分为三个明确步骤，便于纯预览复用最后一步。不可静默取消刷新，也不可让预览发起交办。

```typescript
interface BoardDispatch {
  prepare(scope: ActorScope, intent: DispatchIntent): Promise<DispatchLease | undefined>
  reconcile(scope: ActorScope, original: DispatchKey): Promise<ReceiptOutcome>
}
interface DispatchLease {
  readonly policy?: ExistingTurnPolicy
  readonly managedLaunch?: ManagedLaunch
  record(jobId: string): Promise<void>
  release(): void
}
interface BoardProgress {
  preview(scope: ActorScope, input: ProgressQuery): Promise<ProgressView>
  submit(scope: ActorScope, input: ProgressCommand): Promise<ProgressView>
  start(): void
  freeze(): void
  close(): Promise<void>
}
```

`ActorScope` 由已验证会话生成，携带本机身份、准入范围和当前权限的复核能力。`DispatchKey` 绑定原团队或本机范围、任务、频道会话和请求号。租约私有、只限本次调用，`release` 幂等且只释放占用。`record` 不能自行创建新作业。未匹配交办的普通消息返回空值并沿用原策略。保留[受保护标记检查](../../../workbench-node/src/transport/http/routes/bot-round-entry.ts#L25)，畸形标记或无权使用标记时拒绝。直接团队摘要、持续研发和隔离研发各走原有绑定与授权，不能全部强制为只读。`preview` 是内部只读计算，不新增路由。

### 4.1 本机写入与团队写入

- 本机 [acceptanceBoard](../../../workbench-node/src/transport/http/routes/acceptance-board-source.ts#L78) 按 `memoryIdentity` 存整行。当前 `findForWrite` 提供严格读取，单独读后保存不能保证中间没有其他修改。建议由 [TeamForgeRepository](../../../workbench-node/src/contexts/team-forge/infrastructure/team-forge-repository.ts#L18) 提供 `updateBoard(identity, expected, decide)`，只在仓储内操作有归属的类型化集合。
- 先在事务外读取原作业、规格、验证器等必要证据，记录原任务修订、范围、版本、绑定和证据身份。再以 [mutateExtension](../../../workbench-node/src/store.ts#L1110) 或已有等价事务执行同步回调。重读当前整行、校验本机身份和可见性、命令键与意图摘要、当前命令要求的版本及证据，再对最新对象执行 `applyBoard`，通过 `writeInTx` 落盘。发现版本不一致则重新取证或返回冲突，不用旧整行覆盖并行更新。回调不嵌套事务，不等待网络或运行模型。
- 同一命令的重放先复核访问权和原意图，命中有效历史回执时返回已有结果，不因后续任务修订号变化重做。新命令按[原规则](../../../workbench-node/src/contexts/team-forge/domain/acceptance-board.ts#L345)比较版本。普通 `answer` 以决定 ID、决定修订号、答复对象、权限、有效期和选项为准，不能因无关的任务修订拒绝并行答复。签收答复还要复核任务修订、规格版本及受测组合。保持不可见时 `NOT_FOUND`、版本或意图冲突时 `CONFLICT` 的原路由语义。损坏记录不能当作空看板覆盖。
- 团队侧保留 [team-serve](../../../workbench-node/src/contexts/team-forge/infrastructure/team-serve/server.ts#L297) 对设备、命令、版本和回执的事务校验。本机保存与远端确认分开。后台同步核对原身份及原团队，未获确认不得提前显示已同步。团队路径不得读取私人记忆。

### 4.2 普通只读交办

```mermaid
sequenceDiagram
  participant U as 任务页
  participant T as 看板应用服务
  participant B as 频道受理服务
  participant S as 作业与看板存储
  U->>T: 登记或关联任务
  T-->>U: 原任务、原请求号和目标
  U->>B: 核对原频道回执与已有草稿
  alt 原作业已受理
    B-->>U: 原 jobId
  else 明确未占位且本次允许发送
    U->>T: 原请求、版本与接收范围
    T->>T: 校验并占位，限定只读
    T->>B: 通过同一受理入口提交
    B->>S: 提交作业与回执
    B-->>T: jobId
    T->>S: 复核任务后关联原作业
  else 结果未知或已撤回
    B-->>U: 等待核实或重新确认安排
  end
  opt 受理成功后关联中断
    T->>B: 按原会话和原请求核对
    B-->>T: 可信作业及原始意图
    T->>S: 条件补关联，不再派发
  end
```

图中的任务页发起动作沿用 [POST /api/bots/:id/rounds](../../../workbench-node/src/transport/http/routes/bots-deliveries.ts#L716)。协调函数调用看板准备、Bot 受理、看板关联，并在 `finally` 释放占位，不新增让客户端直接提交 `jobId` 的接口。

1. [原频道交办](../../../ui/src/views/Tasks/hooks/dispatchBoardWork.ts#L4) 先核回执。`accepted` 只读取原结果。`notAccepted` 表示该频道原请求已关闭。`pending` 需要继续核实，`unreserved` 是[可选布尔字段](../../../workbench-node/src/contexts/bot-cognition/application/rounds/channel-receipts.ts#L51)。只有 `state=pending` 且 `unreserved=true`、没有已绑定作业、原权限和目标仍有效时，才可在当前明确动作下沿用原号投递。普通查询超时不能解释为 `unreserved`。
2. [服务端准备](../../../workbench-node/src/transport/http/routes/acceptance-board.ts#L707) 保留原提示格式、接手人、频道、任务阶段、版本、工程、授权标签、单收件人、无写入要求和独立审查限制。提示词只用于识别意图，不能授予权限。
3. 作业已受理但看板关联失败时，释放临时占用并保留原请求。由[可信回执核对](../../../workbench-node/src/transport/http/routes/acceptance-board-source.ts#L250)确认原会话、任务、助手、提示、工程及可见性。只有持有 `dispatchRequest` 和 `dispatchTarget`、仍待开始且没有尝试、可见并满足原范围约束的任务，才可凭匹配作业补齐一次。本机刷新补关联，团队按已有来源、归属和待处理记录核对同步。普通手工草稿、直接摘要和隔离研发未必有可恢复的关联键，缺证据或权限变化时保持待核实。团队定时核对保留原 6 秒周期和防重入，关闭时停止调度并使旧回调失效。
4. 补关联也要证明原请求权限。由 Bot 内部使用[原作业](../../../workbench-node/src/contexts/bot-cognition/application/rounds/round-start-dispatcher.ts#L460)、原草稿版本、原任务冻结的接收标签和唯一接收人，按 [matterRequest](../../../workbench-node/src/contexts/bot-cognition/application/rounds/channel-message.ts#L11) 重建预期摘要。另核对 `turnPolicy.action=preview`、实际只读、无写授权、无派生委派和原频道工程。仅向团队返回匹配结论、作业标识和可公开状态。相同文本、不同目标或授权不能补联。老记录缺少必要证据时保留待核实，不以今天的权限补造历史。
5. [任务尝试](../../../workbench-node/src/contexts/team-forge/domain/acceptance-board.ts#L486)的 `waitingInput` 对应等待中。普通交办完成或异常后先进入待确认。中断或需要恢复的作业在确认真实退出前仍限制新执行。明确约定的受管完成方式按原凭证规则单独判定。

## 5. 按验收条款推进与逐仓写回

自动推进保留 [progress 端点](../../../workbench-node/src/transport/http/routes/board-progress.ts#L342) 和 [现有配置限制](../../../workbench-node/src/transport/http/routes/board-progress-config.ts#L142)。启动需要本机有效授权、可写工程目标、规定的成员分工、独立验收者和对应联合验证器。普通只读委托不能用空写入清单绕过此分支。

```mermaid
flowchart TD
  Begin["核对条款版本、绑定、原回执"] --> Current["当前工程实测"]
  Current -->|通过| Review["独立复核并重读受测组合"]
  Current -->|可信失败且可定位| Dev["授权范围内生成候选"]
  Current -->|无可信依据| Block["受阻并保留证据"]
  Dev --> Joint["候选联合验证"]
  Joint -->|失败| Block
  Joint -->|通过| Check["独立复核候选"]
  Check -->|复核有效| Write["逐仓核对并写回"]
  Check -->|证据不符| Block
  Write -->|部分未知或冲突| Block
  Write -->|全部核实| Actual["实际版本重新实测"]
  Actual -->|通过| Review
  Actual -->|有明确归因且额度允许| Dev
  Actual -->|返修额度耗尽| Failed["未通过，保留已写改动"]
  Actual -->|无法安全定位| Block
  Review -->|证据仍有效| Pass["本条款通过"]
  Pass --> All{"全范围的最新证据都有效？"}
  All -->|有旧证据失效| Block
  All -->|尚有其他条款| Wait["继续原范围或等待"]
  All -->|全部有效| Result["按签收约定处理"]
  Review -->|证据不符| Block
```

**运行身份。** 沿用 `hash([identity, spec, version, clause])` 定位单条 AC，FR 只作查找路径。任务身份、`cycle`、本轮请求和候选摘要分别记录。复用 [inspectDelivery](../../../workbench-node/src/contexts/team-forge/domain/board-delivery.ts#L73) 的 `create/resume/done/blocked`。当前接手会调整整单执行配置，结案覆盖任务全范围。局部受理不得悄悄改变整单语义。若将来支持同单分条款分工，需另行定义分工记录、未选范围和签收影响。

**授权与调度。** 持久运行记录只记录事实。`grants/pending/running` 随工作台实例存在，关闭视图不等于停止执行，进程重启不能仅凭数据库记录恢复授权。暂停阻止后续动作并保留有效授权。停止另行请求取消，只有同一批次已无活动运行时才撤去该批授权。显式恢复须核对在途作业、原回执及已写内容。仍有效且绑定相同的授权可复用，授权丢失、绑定变化或重启后才重新核对授权。保留原有并发上限及工程、频道、成员互斥。同一物理工作树的异名绑定应补充跨批次碰撞验证。若存在别名并发，使用已有工作树身份参与资源占用，按确定顺序取得、反序释放。

**验证与独立复核。** [推进执行器](../../../workbench-node/src/transport/http/routes/board-progress-runner.ts#L99) 允许当前工程已通过时直接进入独立复核。验证器、被测输入、组合摘要与回执必须匹配。核对只读复核员、原请求、未截断的精确回复 `YSS_REVIEW <receipt> PASS` 以及复核后的输入摘要。单独一条 PASS 文本没有证明力。复用旧凭证时必须能唯一定位并重读原始证据。

**逐仓写回。** 先复核所有已标记 `written` 的仓，再按原顺序处理未完成项。每仓写前重查授权和候选组合，先持久化 `pending`，再通过受管写回能力提交。响应丢失时核对该工作树上的原操作、回执和摘要，成功才记录 `written` 并清除 `pending`。原操作无法确认时禁止换绑定继续，也不能将其他仓成功内容回滚。写回后基于实际版本重新实测并独立复核。后续写回可能影响同批已通过项，按原范围重新核验。[逐仓实现](../../../workbench-node/src/transport/http/routes/board-progress-runner.ts#L30)

**返修边界。** 候选联调失败进入受阻，禁止写回。实际组合失败必须能定位到授权文件。写回后每次跨仓组合返修计一轮，原有三轮额度用尽才按未通过结束。与[单仓候选返修](../../../workbench-node/src/contexts/bot-cognition/application/delegation/board-runs.ts#L121)分别计数，不共用一个重试计数器。超时、权限变化、证据丢失不能换算成测试失败。

### 5.1 结案要覆盖整单，调度只覆盖本次选中项

[当前结案](../../../workbench-node/src/contexts/team-forge/domain/board-delivery.ts#L126)依据已通过数量，[批内复核](../../../workbench-node/src/transport/http/routes/board-progress.ts#L225)只检查本次选择。例子是先完成 A，下一批只推进 B，B 修改了 A 的受测内容。如果按历史数量累加，会把 A 的旧结果当作当前结果。建议将整单判断改为 `evaluateCompletion(scope, deliveries, evidence)`，由领域层输出继续、受阻、待签收或允许结束。

1. 应用层在写回后、拟结案前和中断恢复时，按任务本版完整条款集合取证。每条核对唯一最新运行、所属任务和版本、工程绑定、实际受测组合、原作业、验证器与复核凭据。不得按通过数替代集合相等。未开始的条款仍待推进，未经选择不自动入队。
2. 先在事务外核验磁盘和远端事实，持有现有工作树占用。在 `updateBoard` 内重读任务修订、运行与条款集合、绑定和可比较的证据版本。快照已变则放弃本次决定重新获取。将过期的 `passed` 条款及对应运行先改为 `blocked`，再记录本条结果并一次性计算任务阶段。沿用[原转换约束](../../../workbench-node/src/contexts/team-forge/domain/board-delivery.ts#L239)及追加历史，不产生瞬间的成功通知。
3. 已写回但后续验证、结算或进程中断，按 `pending/written` 及实际组合核对受影响条款。无法还原原运行时保留历史并阻止结案，不能伪造运行。恢复期间投影先屏蔽失效的成功结论，只有可信写入者可以保存修正。外部工程随时可能再变，后续读取和签收仍要复核。只允许在原批已选、授权有效且预算允许时重排，其他项只说明需复核。

### 5.2 三种结束条件

| 路径 | 可确认的事实 | 仍不能推导的结论 |
|---|---|---|
| 普通只读交办 | 有原作业回执、答复和状态。普通业务答复按既有 `answer/receive` 区分答复与接收 | 有回复不代表通过验收 |
| 无另行签收约定的自动推进 | 符合接手条件，任务范围内全部 AC 都有有效通过结果时，可在整单复核后结束 | 某个选中条款通过不能表明未选条款、其他版本或整份规格均通过 |
| 约定人工签收 | [签收规则](../../../workbench-node/src/contexts/team-forge/domain/board-signoff.ts#L12)要求有权限者确认约定分支及条款、同条款最新组合、未被取代的有效实测或联调或复验证据。全分支齐、无未结子项、在途作业和未决请求才结案 | Bot 不能代签。本机当前不具备团队签收权。退回需要理由，不可沿用前一轮签收 |

## 6. 验证与回退

| 注入时点 | 应观察的事实 | 回退或恢复 |
|---|---|---|
| 同号并发、同号异会话、会话锁竞争、工程维护与 Bot 两种抢占顺序 | 相同已受理请求只见原作业，冲突不产生第二份记录 | 保留事务内归属判断、原作业和回执，仅回退后续拆分 |
| 图片预留后中断、恢复图片中断、提交成功后丢响应 | 仅未受理且归属可证时恢复准确图片。已提交请求继续指向同一作业 | 按原 `binding/restoring/accepted` 事实核实，不直接删除索引 |
| 受理过程中关停、提交后登记前失败、宿主退出未知 | 无新派发穿过关闭边界，无已受理作业被当成未投递 | 从原作业和宿主状态收尾，未证实退出保留待核对 |
| 接受后看板未关联、两个核对器同时运行 | 有可信关联键时只补一次，缺键停在待核实。不同任务的并发更新都保留 | 停止新调度器再切回旧调度器，避免双定时器 |
| 写回第一仓后中断、第二仓发生第三方变更 | 保留第一仓回执，拒绝覆盖第二仓。组合未通过 | 重新核实单仓和组合证据，不重发第一仓操作 |
| 授权过期、条款变版、旧工作台重启 | 不能沿旧授权继续执行。重放仅核对已发生事实 | 当前进度入口对版本有约束。旧版运行的独立安全停止入口需另行设计，不能以兼容为由放宽写入 |
| 分支签收后出现新组合，或子任务尚未完成 | 旧签收按所涉条款失效，父任务不提前成功 | 保留历史，按当前证据重新核实 |

先以隔离 SQLite 验证事务、回执与进程恢复，再单独验证真实宿主退出和多仓写回。使用替身完成的故障注入只说明相应状态机。对照 [需求与验收看板设计](../../spec/2026-12-24-acceptance-board/2026-12-24-acceptance-board-design.md) 时，以当前已跟踪业务约束和源码区分既有行为与本次建议。
