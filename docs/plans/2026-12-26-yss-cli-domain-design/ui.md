# Vue 工作台 · 组件边界与草稿一致性设计

[返回架构总览](README.md) · [轮次和验收协议](workbench.md)

**先让草稿只能写回原目标，再调整组件结构。** 暂不改变页面布局、路由、视觉样式、交互入口和宿主支持。沿用 [UI 工程约定](../../../ui/AGENTS.md#L3) 的 `views → features / stores → domains` 方向。可在原目录完成的页面私有逻辑无须升级为全局能力。

## 1. 已复现的风险与修正范围

调研在内存中选取原 [交互卡和画布回填函数](../../../ui/src/views/Bots/index.vue#L396)、[编辑器选择](../../../ui/src/views/Bots/hooks/useBots.ts#L105) 和 [changeDraft](../../../ui/src/views/Bots/hooks/useBots.ts#L622)，使用 Vue 响应式对象。模拟会话请求延迟，以替身记录保存调用。A、B 拥有不同正文和接手人。以下是函数级观察，不代表真实桌面、网络或数据库持久化结果。

| 输入 | 当前观察 | 目标结果 |
|---|---|---|
| 交互卡，停留 A | A 追加，B 不变 | 保持 |
| 交互卡，返回前切至 B | 拒写，B 不变 | 保持 |
| 画布，停留 A | A 追加，B 不变 | 保持 |
| 画布，返回前切至 B | B 的正文变成 A 的旧稿加画布内容，接手人变成 A 的接手人 | A、B 都不写入，不生成 B 的保存请求 |

根因在于画布路径用异步等待前捕获的编辑器拼接正文，实际写入时重新读取 `selected` 和 `editor`。交互卡已有一组额外的目标复核。将目标条件放在唯一的写入口，避免每个来源自行复制一段检查。

**第二个反例是未点名时的改派。** 本轮直接调用[频道路由纯函数](../../../workbench-node/src/protocol/contracts/bot-professional-routing.ts#L534)，设 a 为默认前端成员、b 为协调主持人。两者可接收，只有 b 可委派。向“你好”追加含“请前后端协作联调”的画布讨论摘录，未点名时结果由 `answer/a` 变成 `coordinate/b`。显式选择 a 时前后均为 `direct/a`。此实验只验证路由推断。[正文变更](../../../ui/src/views/Bots/hooks/useBots.ts#L627)可能自动调用 `reviewRoute`，所以仅保护 `assistantId` 不足以满足[回填不自动换人](../../spec/2026-12-09-bot-conversation-visualization/2026-12-09-bot-conversation-visualization-spec.md#L267)的要求。

### 1.1 同步写入契约

以下接口只在当前页面作用域和纯规则之间使用。`DraftTarget` 不出进程，不进入本地缓存和追踪日志。快照中的数组用副本，编辑器引用仅用于身份比较。

```typescript
type FillSource =
  | { kind: 'card', roundId: string }
  | { kind: 'canvas', conversationId: string, snapshotId: string,
      roundId: string, logicalId: string, version: number | null,
      activation: number,
      inherited: boolean, live: boolean }

type DraftTarget = Readonly<{
  conversationId: string
  draftKey: string
  generation: number
  editorRef: object
  changes: number
  savedVersion: number
  originalText: string
  assistantId: string | null
  recipientIds: readonly string[]
  mediaIds: readonly string[]
  metadataRevision: number
  routeBefore: RouteSnapshot
}>

type FillResult =
  | { kind: 'applied' }
  | { kind: 'duplicate' }
  | { kind: 'rejected', reason: FillReason }
```

- `captureTarget` 在会话、展示数据和当前编辑器一致且可回填时采集快照。`generation` 为页面局部递增值。切换会话、替换编辑器、身份过期、工作台目录变化或卸载使旧快照失效。即使 A → B → A 回到相同 ID，旧快照也不可复用。
- `metadataRevision` 覆盖引用、技能、事项、预览标志、附件次序和一次性授权等影响去向的编辑。`RouteSnapshot` 取自[现有路由](../../../ui/src/views/Bots/hooks/useBots.ts#L209)，包括派发模式、实际接手人、工程、接收标签与写入范围。快照记录必要的稳定标识和版本，无需复制媒体正文。画布切换或重新挂载独立递增 `activation`。
- `validateSource` 只按来源返回是否可用及理由。`useVisualDraftFill` 管理异步读取、请求取消、提示和回填流程。取消只能减少过期工作，所有结果仍须通过目标复核。
- `tryAppendToDraft(target, segment)` 位于管理编辑器的 hook 内。它同步比较会话 ID、当前视图 ID、`draftKey`、代次、对象身份、编辑修订、服务端草稿版本、正文、接手人、有序收件人、媒体、元数据和原路由。检查当前来源仍可见且未被替换。再次检查只读、归档、上下文失效、停滞、未决回执、发送中、冲突以及页面存活。检查到局部更新之间禁止 `await`。
- 成功后以原键和同一个编辑器对象更新。将当前 `changeDraft` 的公共变更部分提成私有 `applyDraftEdit(key, record, edit, origin)`，保持原缓存、`dirty` 标记、路由确认失效和保存调度。异步路径禁止在最后一步重新解析目标。普通键盘编辑继续按当前目标工作。
- `origin=visual` 不沿用键盘的自动 `reviewRoute()`。用既有规则对追加后的候选文本试算，保留结构化 @ 和上次已确认去向。若接手人、模式、工程或写入范围变化，保留新正文，清除过期的一次权限和目标确认，通过[已有确认区](../../../ui/src/views/Bots/index.vue#L4814)展示变化，未确认前阻止发送。保存、刷新与重开不得替用户确认，旧缓存无法证明原确认时须重新核对。回填只更新本地编辑态，不能自行授予或撤销服务端权限。
- 拒绝和重复均不改变正文、接手人、附件、引用、草稿版本或保存队列。重复沿用现有反馈。已切走的页面不得把旧错误或正文提示附加到新会话。两个并行回填基于相同快照时，首次写入递增 `changes`，另一份过期结果停止，用户可按最新草稿重新发起。

```mermaid
sequenceDiagram
  participant V as 画布或交互卡
  participant F as 页面回填用例
  participant Q as 会话读取
  participant E as 编辑器唯一写入口
  V->>F: 请求追加内容
  F->>E: 捕获目标 A 与编辑修订
  F->>Q: 按来源核最新轮次或画布版本
  alt 等待期间切换到 B 或修改 A
    E->>E: 切换代次或增加修订
    Q-->>F: A 的迟到响应
    F->>E: 尝试提交原目标 A
    E-->>F: 拒写，保留两份原稿
  else 目标未变且来源有效
    Q-->>F: 来源仍有效
    F->>E: 同步核实目标、去重与容量
    E->>E: 按原键更新并调度保存
    E-->>F: 已追加，未派发
  end
```

**反馈由结果驱动。** [BotCanvasPane](../../../ui/src/features/assistant-conversation/ui/BotCanvasPane.vue#L294)的讨论和修复入口目前在 `emit` 后立即提示成功。保留原事件，把唯一提示移到拥有 `FillResult` 的父级用例。桌面和窄屏共用处理，按会话、挂载代次和请求序号过滤迟到反馈。仅 `applied` 提示已追加且需要手动发送，不声称已经持久化。`duplicate` 只提示已有内容或定位输入框，`rejected` 在原视图说明原因。组件继续负责 iframe 来源验证、挂载冷却和限频。

### 1.2 共享写入规则，保留不同来源语义

| 来源 | 有效性 | 请求失败及写入行为 |
|---|---|---|
| 交互卡 | 当前会话全局最新轮与卡片轮 ID 一致，未归档，未失效 | 核对失败拒绝。若发现更新，只在原视图仍有效时刷新只读展示 |
| 已形成快照的画布 | 读取成功时按[快照](../../../ui/src/services/workbench-bots.ts#L584)的会话、ID、轮次、逻辑 ID 和版本精确匹配。要求仍可见、`ready`、非继承且不存在更高有效版本。复查本地最新状态，允许同一最新快照跨轮 | 返回空集、被过滤、状态失效、401/403/404/410、明确取消或无法辨别的错误均拒写。仅明确的瞬时网络故障沿用本地资格，并再次核实原目标、权限和激活快照 |
| 生成中的画布 | 仅已闭合、有效、仍属本轮最新激活项的 `liveInFlight` 可用 | 无需强制增加一次远程读取，仍走同一同步目标保护 |
| 技能输入卡、追踪修复 | 分别保留原有会话、事项及用户操作限制 | 首批不改其发送语义。[追踪修复](../../../ui/src/views/Bots/index.vue#L3107) 可显式发起一轮，不能并入仅追加的回填动作 |

沿用 [可视化规格](../../spec/2026-12-09-bot-conversation-visualization/2026-12-09-bot-conversation-visualization-spec.md#L242) 的回看与回填区别。保留现行文本清理、换行、去重及追加时 32,768 字节上限。当前 [保存和派发](../../../ui/src/views/Bots/hooks/useBots.ts#L683) 另有 `text.length <= 32000` 与 UTF-8 字节双重检查。首批保持两个检查时点，不能静默截断或通过拆分组件放宽上限。是否在追加时也提前拒绝超过 32,000 个 UTF-16 代码单元的内容，以及画布断网后是否统一拒写，均需作为独立行为变更判断。

## 2. 编辑态与查询态

### 2.1 草稿生命周期

| 状态所有者 | 负责的信息 | 合并和清理规则 |
|---|---|---|
| 页面编辑器 `editors[key]` | 正文、接手人、收件人、引用、图片、路由确认、编辑序号和服务器版本 | 同一键只有一处写协调。服务器响应仅推进与原提交对应的版本，不清除随后新增的修改 |
| [Pinia 草稿 store](../../../ui/src/stores/bot-draft.ts#L65) | 待保存、冲突、停滞、失败等状态及必要正文镜像 | 使用 [deriveBotDraftPhase](../../../ui/src/domains/bot/draft-state.ts#L38)。只有 `clean` 接受后台覆盖。不能把现有镜像升级为独立第二个写入者 |
| 浏览器本地缓存 | 未保存内容及恢复所需的原版本 | 保留桌面与 DSH 键空间差异。成功保存且修订未变化才清除相应缓存。恢复版本不符交给原有冲突处理 |
| 服务端查询和实时通知 | 当前授权下的会话、作业、版本及变更提示 | WS 重连或查询刷新后按键、版本和编辑状态合并，不能用新快照清除本地待确认内容 |

**使用一处合并判断。** [当前刷新](../../../ui/src/views/Bots/hooks/useBots.ts#L506)可能在 Pinia 判断之前写入编辑器，[只改附件](../../../ui/src/views/Bots/hooks/useBots.ts#L650)及保存过程也未同步全部状态。由 `editors[key]` 提供实际的 `changes/saved/version/saving`、内容和冲突信息，映射为 `BotDraftSnapshot` 后先判定、再一次更新编辑器和 Pinia。禁止两边依次各自判断。所有修改，包括仅附件、引用和收件人变化，均推进同一编辑修订。

| 事件 | 按原键与对象身份处理 |
|---|---|
| 首次读取或后台刷新 | 有未恢复缓存先比基线。已加载的编辑器仅在 `clean` 且服务端版本不倒退时合并。同版内容冲突保留现场重查。其他阶段记录待核实版本，不覆盖内容 |
| 开始保存 | 冻结 `key + editorRef + changes + version` 和完整待存元数据副本。同步投影 `saving`，按键串行 |
| 原保存成功 | 只推进已确认修订与服务端版本。若仍有新改动则更新缓存基线并继续保存，禁止清除新稿。仅无后续修改时清相同缓存。旧实例响应不得更新替代对象 |
| 重连、冲突或失败 | 保存回调与刷新竞争时先结算匹配的保存，再核实较新快照。身份变化时失效旧回调，避免把私有内容呈现给新身份 |

[现有保存流程](../../../ui/src/views/Bots/hooks/useBots.ts#L689) 包含同一编辑器串行保存、409 重新核对与 503 停滞处理。拆出 `useDraftPersistence` 时，原保存任务与编辑器绑定，等待中的新内容保留。旧保存返回时按原键处理，禁止修改新会话错误、选人或正文。`409` 保留原稿及服务器版本供复核，最新内容暂不可取时保留失败态并允许重查。`503` 保留本地草稿。不得在保存失败后自动派发。

现行 `debounceDraft` 使用共享的 500 ms 延迟。将其拆为按键调度前，先核查快速 A → B 编辑会否互相取消。若确认存在丢保存，再按键保留独立定时器，成功、丢弃或卸载时清理。卸载不丢本地待存文本，也不对已失效身份补发请求。

### 2.2 规格查询和概览导航

[Specs](../../../ui/src/views/Specs/index.vue#L60) 与 [ProjectDetail](../../../ui/src/views/ProjectDetail/components/ProjectSpecs.vue#L48) 共用 [useSpecWorkItems](../../../ui/src/domains/spec/work-items.ts#L22)。保留同一查询实现，将 Vue、分页、缓存和控制器移到 `features/spec-work-items`，通过根 `index.ts` 导出。`domains/spec` 保留输入为快照的版本比较、新鲜度和可写性判定。两页在同次变更中切换导入，领域层不能反向转发 feature。

- 维持目录代次、规范查询键、可见范围、投影版本和查询版本。追加页必须属于相同版本，发生 409 时沿用现有整页读取和有限重试，禁止拼接不同快照。旧 revision 或同 revision 更低 changeSequence 不能覆盖新结果。
- 复用原缓存和深度记录。切目录清空缓存、终止旧请求。权限撤销清理受影响结果，身份失效时停止读取并隔离旧可见内容。观察者卸载取消所属请求。刷新进行中收到多次变更时合并核查，避免两个页面各自实现相同的分页逻辑。
- [概览导航](../../../ui/src/domains/bot/overview-navigation.ts#L22) 的 `withOverviewSource` 继续兼容旧快照中从行 ID 提取来源的规则。将路由跳转、浏览器历史、返回位置和 `expired` 订阅移到导航 hook 或跨页 feature。跨页返回状态由工作台会话持有，限消费一次。页面私有订阅随页面销毁，工作台失效清除快照。

### 2.3 发送和原回执

在 [send](../../../ui/src/views/Bots/hooks/useBots.ts#L1004) 前记录原编辑器、修订、去向、权限和本次请求号 K。保存可能推进原版本，只接受相同修订对应的保存结果。经过保存、同步设置、Home 读取等每次等待后都检查原目标。实际写入[待回执记录](../../../ui/src/views/Bots/hooks/useBots.ts#L850)之前，再读最新活动作业、授权、内存和同会话本地记录。发现另一未决号立即停止，保留草稿与原号，禁止发送第二次请求。

- 同源页签优先使用按工作台、身份与会话划分的短时互斥，在锁内重查、登记并确认回读原号，锁内不等待网络。所有发起、清除和撤回路径共用同一规则。`storage` 事件只用于提示刷新，`localStorage` 的读写无法保证原子性。无可靠互斥能力时继续做最后复核，发现占用不明就停，跨设备仍以服务端的会话、草稿版本和请求归属为准。
- `accepted` 只结算同会话的 K 和对应已发修订，保存后续输入。`pending` 只核实，频道撤回要求 `canWithdraw`、当前 `canManage`、原号仍有效和用户显式动作。`notAccepted` 释放匹配占位，保留原稿。超时和查询失败不得清除。迟到的 K 不能清除 K2 或新草稿。看板原请求沿用[普通交办专用规则](workbench.md)。
- 保留[单聊设置冲突](../../../ui/src/views/Bots/hooks/useBots.ts#L1127)在明确派发前拒绝、非编辑策略且目标仍然一致时同号重试一次。频道、权限变化或结果未知均不自动重试。频道信息直答丢响应只重读，不能转发给模型。

## 3. 页面与服务拆分

| 现有位置 | 建议保留 | 提取位置与依赖方向 |
|---|---|---|
| [Bots/index.vue](../../../ui/src/views/Bots/index.vue) | 路由装配、面板布局、焦点与对话框触发关系 | `views/Bots/hooks/useVisualDraftFill`、`useDraftPersistence`、`useTurnSubmission`。复用现有 `useBotOverviewState`、`useBotReading` 和 `useConversationSwitch`。页面私有组件用相对路径 |
| [useBots.ts](../../../ui/src/views/Bots/hooks/useBots.ts) | 迁移期间保留原调用形态 | 按编辑、发送和回执、会话选择分离。读取服务可取消，写操作按原请求号核实。每迁一组就移除旧实现 |
| [workbench-bots.ts](../../../ui/src/services/workbench-bots.ts#L849) | 先保留已使用的具名导出 | 按目录配置、会话读取、轮次与回执、媒体及概览拆内部客户端。共用协议类型。`botFolderRevision` 等响应式失效信号由消费侧统一持有，原客户端只传参和映射 DTO |
| [Tasks](../../../ui/src/views/Tasks/index.vue#L10) | 需求与验收、Bot 执行、需要我决定三视图及既有深链 | `features/acceptance-board` 继续持有跨页状态。页面 hook 负责已有草稿和回执核对。显式 `view` 优先，只有 `work` 时进入团队视图，默认进入需求与验收 |
| [SpecDetail](../../../ui/src/views/SpecDetail/index.vue#L42) | 路由、原文和面板布局 | `useReader` 继续持有请求，纯函数负责条款与证据定位。保留 `clause/ac/fr` 兼容、团队与个人来源区分和受限返回路径 |
| [PiSettingsPanel](../../../ui/src/views/Settings/components/PiSettingsPanel.vue#L136) | 当前控件、确认对话框、忙碌和错误反馈 | `views/Settings/hooks/usePiOperations` 管作业、轮询、取消和未知结果核对。跨页复用时才进入 `features/pi-runtime`。DSH 限制、停滞保护和待核对时禁止重复写入继续生效 |

**服务层的重试边界。** [sendBotTurn](../../../ui/src/services/workbench-bots.ts#L917) 的 `trackIntent: false` 和 `retryUncertain: false` 必须保留。查询回执与主动撤回使用不同参数。原频道交办先查原请求，保护已有草稿。关联、保存预览和正式发送继续分步。把共用 HTTP 包装器改为默认重试所有 POST 会破坏这些条件。

## 4. 交付顺序与验证

1. **先修正目标保护。** 保留页面结构，按四组已观察场景加测 A → B → A、编辑中切人、同一目标并行追加、卸载后迟到响应、WS 使会话失效。核对两个编辑器、接手人、缓存键、实际保存请求、重开后的结果，确认未自动发送。
2. **再拆编辑与发送。** 检查中文及 emoji 字节边界、重复文本、旧卡片、同一画布高版本、不同画布、分支继承、网络异常、保存中继续输入、409 和 503。要求结果保留用户输入、结构化收件人及附件。单聊、频道和只读入口分别核对。
3. **迁移查询与跨页组件。** 验证规格列表切工程、分页期间换版本、权限撤销、旧概览快照、看板深链与返回、设置作业等待及取消。检查实际订阅与请求次数，不能从目录结构推断请求已减少。
4. **按功能移除兼容转发。** 对照变更前现行界面，在桌面宽屏、窄屏、键盘操作及 DSH 只读入口验证布局、选择、焦点和滚动位置。确认静态和动态导入、异步组件、首次加载与返回路径均工作，再移除旧导出。回退时恢复对应组件装配，保留原目标保护、缓存格式及未保存内容。
