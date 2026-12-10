# `cua-driver` 与 YSS Bot 深度结合调研报告

2026-12-10 · 调研基线：`cua-driver` 技能与运行时规范 `v0.73.6`（`SKILL.md` / `RUNTIME.md` / `WORKFLOW.md` / `EMBEDDING.md` / `MACOS.md` / `BROWSER.md` / `RECORDING.md`），对照 `yss-cli@28552a5`（`workbench-node` + Electron 桌面端 + Pi / DSH 双运行时）与 `yss-spec-project-template`（6 类 Profile 与本职技能）源码现状。本报告记录实查事实、架构比较与工程约束，为《[Bot 受控桌面与浏览器控制（Cua Driver 集成）](../spec/2026-12-10-bot-cua-gui-control/2026-12-10-bot-cua-gui-control-spec.md)》提供事实依据；最终采纳范围以主规格与已确认决定为准。

---

## 1. 核心调研结论

将 `cua-driver` 集成到 YSS Workbench Bot 体系中，旨在让 YSS Bot 从「纯代码 / 文本 / CLI 代理」扩展为具备**后台无感 GUI 观测、精准语义操作与可审计视听取证**能力的受控桌面工程代理。

1. **宿主承载与 macOS TCC 责任链事实**：`cua-driver` 的 `EMBEDDING.md` 专门为带桌面壳的 Agent Harness 提供了嵌入式单次授权机制（`CUA_DRIVER_EMBEDDED=1`）：当 signed GUI 应用直接拉起 `cua-driver serve --embedded` 时，守护进程停留在宿主应用的 TCC 责任链内，继承宿主的「辅助功能」与「屏幕录制」授权，不弹出二次系统授权框；但如果由中间 Node 网关进程拉起，会破坏直接父进程归属导致 `health_report(include=["bundle_identity"])` 失败。同时，当前 `yss-cli` 的本地 Electron 候选仍采用无正式签名构建（`CSC_IDENTITY_AUTO_DISCOVERY=false`），重编后易使宿主 TCC 记录失效，且存在 `yss workbench` 无 Electron 壳的本机浏览器启动路径；因此工作台需具备「本机独立模式 + 桌面嵌入模式」双模式自适应与自检能力。
2. **统一治理与双运行时复用事实**：`yss-cli` 现有的 `EditServer` 本地回环 Bearer 鉴权 HTTP MCP 服务同时承接 Pi（动态桥接扩展）与 DSH（ACP `mcpServers`），且在 OS 安全沙箱（`sandbox-exec`）中仍可受控访问该回环端口。将 `cua-driver` 经由工作台侧的治理代理层接入该受控工具通道，可一次覆盖 Pi 与 DSH 双运行时（含安全沙箱轮次），同时继续禁止 DSH 宿主自带的 `cua-*`/`browser-*` 插件，并保持零工具纯分析链路与无人值守交付/Mandate 的既有隔离边界。
3. **相比现有 `betterwright` 的核心跃迁**：现有 Pi 推荐目录中的 `betterwright` 强依赖本机 Bun >= 1.4 与数百 MB BetterChromium 下载，仅在 Pi「默认全目录 + 完全访问 + 无沙箱」下可用，且仅限浏览器。`cua-driver` 直接驱动系统签名 Chrome/Edge 的隔离 Profile（`isolated_new` / `isolated_named`），并原生支持 macOS/Windows/Linux 桌面应用后台无感操控（AX 树 + 窗口级截屏 + `run_steps` 批处理 + QuickJS 沙箱 `run_script` + `verify_state` + 轨迹录制）。

---

## 2. 现有工作台 Bot 底座与 `cua-driver` 事实基线

### 2.1 YSS Workbench Bot 现状实查（`yss-cli@28552a5`）

| 能力面 | 现状事实（源码与现行规格） | 对 GUI 集成的约束与影响 |
| --- | --- | --- |
| **Electron 桌面与打包** | `workbench-node` 使用 Electron 44.12.1、`asar: false`、`extraResources` 随包分发 `node-runtime` 与 `workbench-ui`；当前本地候选以 `CSC_IDENTITY_AUTO_DISCOVERY=false` 构建，尚无正式 Developer ID 签名与公证流程；另支持 `yss workbench` CLI 启动纯浏览器工作台 | 嵌入式模式必须由 Electron 主进程直接拉起 `cua-driver serve --embedded`，并通过私有 Socket 与代次标识交由 `workbench-node` 连接；在正式签名到位前与 CLI 浏览器模式下，必须支持复用本机独立 `cua-driver`（自带 `com.trycua.driver` 签名） |
| **双运行时与沙箱** | `AgentExecutionPort` 统一抽象 Pi RPC（`@earendil-works/pi-coding-agent` 1.8+）与 DSH ACP（`DeepSeek Harness`）。Pi 默认直跑、特别指定启用 OS 沙箱；DSH 强制 OS 沙箱且禁用内置工具插件（含 `cua-*` / `browser-*`） | 若仅作为 Pi 外部扩展挂载，则 DSH、低文件权限、受限目录与沙箱轮次全部不可用；通过工作台受控工具代理暴露，可实现 Pi/DSH 与沙箱一致治理 |
| **受控工具桥（`EditServer`）** | 本地 `127.0.0.1` 随机端口 Bearer HTTP MCP，请求体上限 4 MiB；当前 `mcpToolResult` 仅构造 `type: 'text'` 文本内容块，不支持多模态 `image` 块 | 接入视觉截图需扩展受控结果载荷支持多模态 `image` 块（或通过私有磁盘产物归档 + 按需附带），并考虑纯文本模型的自动降级 |
| **权限与审批体系** | 文件三档权限（`仅工作区` / `先询问` / `完全访问`）由助手设置提供默认与上限、会话仅可降档、频道按接手助手上限核算；已有原轮暂停审批机制（`beforeWrite`、`ask_bot_question`、`ask_structured_input`）与工程写锁（`projectWriteClaimAcquirer`） | 桌面控制风险与文件读写正交（例如 `Test Bot` 常需“代码只读 + 隔离浏览器验收”），需独立的 GUI 权限维度、白名单与桌面独占租约；审批可复用原轮「待你答复」交互机制 |
| **四类入口与停滞态** | 工作台区分 `桌面（owner）`、`本机浏览器（local）`、`DSH 可办理`、`DSH 只读` 四类会话权限，并定义异步 I/O 停滞态（`stalled`）拒写红线 | 桌面控制配置、白名单变更与单次切前台审批涉及本机屏幕与焦点，必须严格收敛到本机入口（`owner`/`local`），防 DSH 侧越权操控 |
| **证据、追踪与脱敏** | 已有 `botEvidence`、`trace-redaction` 凭据掩码与 `BotTraceDialog` 工作区级双栏大模态（四类步骤：模型/思考/工具/等待；独立「策略拒访」琥珀态不计入真实错误数） | GUI 操作步骤、策略硬拒绝、单次切前台人工等待、前后截图与轨迹录制可直接融入现有追踪与证据模型 |

### 2.2 `cua-driver`（`v0.73.6`）关键机制与限制实查

1. **观测与低 Token 范式（`WORKFLOW.md`）**：
   - `get_window_state({pid, window_id, query})` 默认单次返回紧凑 `tree_markdown`（上限 250 节点；定向 `query` 约 2K 字符，对比全量约 42K 字符）与同帧窗口级 PNG 截图（被遮挡窗口亦可截取）。
   - `since:"latest"` 增量返回 `+`/`~`/`-` 变化行；`include_screenshot:false` 跳过截屏；`include_accessibility_tree:false` 跳过树遍历且保留现有 `element_token`。
   - 语义令牌为 `<snapshot_id>:N`，任一新快照即令同会话对同窗口的旧令牌失效；跨会话独立维护快照。
2. **后台无感执行与局限（`MACOS.md` / `EMBEDDING.md`）**：
   - 默认 `delivery_mode:"background"`，通过 macOS AX / PID 路由事件与 `FocusRestoreGuard` 避免抢占前台与物理鼠标，并由 AppKit 合成 Agent 光标浮层提供可视化反馈。
   - **已知平台局限**：部分 Electron、LibreOffice、Catalyst、Monaco/Canvas/WebGL 窗口可能出现空 AX 树（`degraded: true`）、值滞后（`suspected_noop`）或拒收后台输入（`background_unavailable`）。遇到 `background_unavailable` 时不能静默升级前台，必须先尝试可用后台语义路由，确实无后台路径时才遵循前台授权边界。此外，`invoke_menu` 对非活跃菜单项可能短暂展开屏幕菜单或临时激活目标窗口；开启 `--no-automation-prompts` 时未授权的脚本/菜单回退会返回 `automation_consent_required`（非 `background_unavailable`）。
   - **权限体检差异**：macOS 上仅授辅助功能虽可执行纯树观测，但本地截图留证与降级像素定位依赖屏幕录制；且嵌入式只读权限检查不主动触发可能弹窗的录屏探针（返回 `screen_recording_capturable: null`），权限变更后需热重启嵌入式守护进程刷新缓存。
   - **会话空闲 TTL 与 `launch_app` 参数面**：驱动会话默认空闲 TTL 为 5 分钟（`get_session` 不保活），超时后自动回收会话与派生的隔离浏览器；`launch_app` 原生接受 `urls`（含 `file://` 与 `http/https`）及 `additional_arguments`（含远程调试与安全策略参数），工作台代理必须对其实施参数净化，禁止传入 `additional_arguments` 并限制 `urls` 边界。
   - 无人值守或嵌入式运行推荐设置 `CUA_DRIVER_DISABLE_SCREENCAPTURE=1`（防止回退 `/usr/sbin/screencapture` 触发无关系统权限弹窗）与 `--no-automation-prompts`（防止 Apple Events 自动化弹窗卡死）。
3. **批处理、状态断言与沙箱脚本（`WORKFLOW.md`）**：
   - `run_steps` 仅支持原生窗口动作工具（最多 64 步，**不支持 `browser_*` 类型化工具**），且原生支持 `foreground_fallback: true` 与顶层/步内 `delivery_mode`；因此隔离浏览器验收必须与原生 `run_steps` 分治（防操控地址栏/设置菜单绕过 Origin 白名单），且 `G3` 代理必须显式剥离/拒绝对切前台参数传参。
   - `verify_state` 对 Web 页面内容恒返回 `unknown`（`untrusted_source`），因此仅适用于原生控件断言；网页后置核验须采用新鲜 `get_browser_state(snapshot_format:"semantic_v2")` 快照。
   - `run_script` 在无文件、无网络、无进程的 QuickJS 沙箱内执行循环/分支/跨窗逻辑（32 MiB 堆、默认 30s / 100 次调用上限），其内置 `cua.*` API 面向原生窗口且暴露 `cua.getApp` / `cua.launch`；若驱动内核级无法施加与工作台一致的白名单/黑名单边界，工作台代理不得放开 `run_script`。
4. **浏览器模型（`BROWSER.md`）**：
   - 支持驱动托管的隔离 Profile（`isolated_new` / `isolated_named`），仅启动平台签名认证的系统 Chrome/Edge，退出会话或断开连接后自动结束进程；不复制或篡改用户个人配置。需注意 `isolated_named` 在会话结束后保留磁盘 Cookie/存储，工作台须对其施加作用域命名空间隔离以防跨项目/跨助手串流。
   - **`browser_navigate` 仅接受 `http:`、`https:` 与 `about:`，拒绝 `file:` URL**；且 `browser_download` 接收 `destination_root` 绝对路径并要求宿主审批证明，工作台代理必须强制将下载目录锁定至本轮私有隔离媒体目录并设体积限额。
   - 现役工作台 `PrototypePreview` 虽已监听独立随机回环端口，但自带 `form-action 'none'` 且不校验 Bot `folderScope` 并受全局 32 槽 FIFO 淘汰约束；因此受控 GUI 原型预览需确保使用独立于工作台主端口的临时回环端口、服从会话有效工作区与 `folderScope`/Home 多仓边界、允许原型常规表单提交且与人工预览槽位隔离。
   - `existing_profile`（接入用户已登录浏览器）在 macOS 上需将 Chrome 切到前台弹出远程调试确认，且暴露全部 Cookie/存储/网络权限，安全边界显著高于隔离模式。
5. **权限与嵌入原语（`RUNTIME.md` / `EMBEDDING.md`）**：
   - 支持不可变运行权限模式 `standard` / `bounded`（强制配合 Capability Manifest v3 YAML，限制工具、应用、浏览器 Origin 与 TTL）/ `unrestricted`。
   - 提供 `DriverAuthorizationHost` 回调与 `DriverActivityObserver` 无内容遥测挂钩；同一共享桌面仅允许一个活动控制器，且单个守护进程运行时仅支持一路活跃录制器（`stop_recording` 不接受 `session` 参数，独立模式下必须先查 `get_recording_state` 并核验归属目录以防误停外部客户端录制）。
6. **轨迹录制与证据（`RECORDING.md`）**：
   - 产出按 `turn-NNNNN/` 组织的 `before_state.json` / `after_state.json`、`before.png` / `after.png`、点击红标图 `click.png`、`action.json`、`evidence.json` 与可选 `recording.mp4`（macOS 15+ 使用 ScreenCaptureKit）。录制必须在会话结束前显式 `stop_recording` 并检验产物完整性。

---

## 3. 集成架构方案对比

| 维度 | 方案 A：外挂式（Pi 外部 MCP / Shell 调 CLI） | 方案 B（采纳基础）：双模式承载 + 工作台受控治理代理（经 `EditServer` 暴露） | 方案 C：同进程 Direct SDK（`CuaDriver.create()` 跑在主进程内） |
| --- | --- | --- | --- |
| **TCC 与分发** | 只能走独立 App，无桌面单次授权演进路径 | 支持独立复用（兼容未签名候选与 CLI 浏览器）+ Electron 主进程直生嵌入式演进 | 无法支持 AppKit 光标浮层（`facility_unavailable`），崩溃直接拖垮主进程 |
| **Pi + DSH 双运行时** | 仅 Pi 非沙箱全权可用，DSH 不可用 | Pi 与 DSH（含安全沙箱轮次）一致可用 | 仍需在 `workbench-node` 建设桥接层 |
| **安全治理与审计** | 绕过工作台权限、白名单、审批卡与追踪审计 | 白名单、黑名单、原轮审批卡、租约互斥与 `botEvidence` 完整闭环 | 治理可行但进程隔离弱 |

---

## 3.1 `cua-driver` 技能与操作引导的 Agent 内置策略实证分析

针对「是否应将 `cua-driver` 相关 Skills 内置入 Agent」，经对照 `cua-driver v0.73.6` 完整技能包及 `yss-cli@28552a5` 技能发现、提示词编译与上下文同步源码实查，得出四项关键工程事实：

1. **原版 `cua-driver` Skill 包不可原样内置或复用**：
   - **体积与结构不兼容**：官方 Skill 包共 9 个文件约 210 KB（`MACOS.md` 61 KB、`EMBEDDING.md` 39 KB、`BROWSER.md` 36 KB、`WORKFLOW.md` 26 KB、`SKILL.md` 13 KB 等），其中大量内容面向宿主开发与运维（Swift 嵌入、安装升级、MDM 授权）；同时工作台现役 `read_skill`（`bot-skill-source.ts` / `bot-readonly-tools.ts`）单文件限 64 KB 且仅支持读取 `SKILL.md` 与 `references/example.md`，无法读取平级分卷文件，原版 `SKILL.md` 内相对链接全部失效。
   - **指令与 YSS 十条红线直接冲突**：原版 `SKILL.md`、`WORKFLOW.md`、`BROWSER.md` 与 `MACOS.md` 教导模型使用 Shell CLI（`cua-driver ...`）、`foreground_fallback: true`、`browser_prepare(existing_profile)`、`desktop` 目标、`clipboard_read/write`、原生 `file://` 启动与 `run_script`，原样暴露会诱导模型反复撞击工作台硬红线。
2. **上游 `get_guide({topic})` 与 MCP `initialize.instructions` 同样不可直接原样透传**：
   - 核查发现 `cua-driver` 的 `get_guide({topic})`（`batching` / `browser` / `drag` / `menus` / `overview`）直接返回上述上游分卷原文（例如 `batching` 明确建议在 `run_steps` 设 `foreground_fallback: true`，`browser` 教导调用 `existing_profile` 与 `clipboard_write`）。若工作台代理盲目透传原生 `get_guide` 或 MCP `instructions`，会把被禁指令反向注入模型上下文。因此专题帮助必须由工作台提供**严格对齐 YSS 当前档位与十条硬红线的受控精简版本**。
3. **本机已安装原版 `cua-driver` Skill 的全局发现冲突（`includeGlobalSkills` 陷阱）**：
   - 实查 `local-bots-admin.ts`（`discoverAssistantSkillsWithContent`）：工作台扫描绑定工程技能目录，并在开启 `includeGlobalSkills` 时扫描用户级全局技能目录（如 `~/.agents/skills/`）。若用户曾执行 `cua-driver skills install` 或 `cua-driver connect`，该外部原版技能会进入 Bot 技能索引——在 `G0` 轮次误导模型以为拥有桌面控制权，在 `G1`–`G3` 轮次与工作台内置纪律打架。必须实行**运行期非破坏性抑制**（不删改磁盘文件、不影响终端其他 Agent，仅在工作台轮次中隔离屏蔽、禁止经 `read_skill` 加载并在技能列表提示已由内置纪律接管，存量已选安全降级）。
4. **工作台已有成熟内置引导模式，但必须联动静态基线同步（`staticBaselineDigest`）**：
   - 实查 `canvas-snapshots.ts`（`BOT_VISUALIZATION_GUIDANCE`）与 `memory-context-compiler.ts`（`compileMemoryContext`）：工作台已通过零外部文件依赖的编译期内置引导块统一赋能 Pi 与 DSH（含安全沙箱轮次）。
   - 但实查 `bot-context-sync.ts`（`computeStaticBaselineDigest`）：原生续接轮（`resumedTurn: true`）会跳过冷启动静态引导块。若同一会话跨轮次变更 GUI 档位（如 `G0 → G2` 升档、`G3 → G1` 降档）、修改白名单或切换「禁止传图给模型」，必须将「生效 GUI 档位 + 白名单摘要 + 传图模式」纳入静态基线核对，触发确定性上下文基线刷新，防止续接轮漏注纪律或残留过期权限认知。

**分层结论**：**内置精简受控操作纪律（工作台运行期按 `G1`–`G3` 动态条件编译，`G0` 零注入）+ 工作台自有受控专题帮助（禁透传上游原始 `get_guide`/`instructions`）+ 非破坏性抑制外部同名原版驱动技能 + 角色业务验收方法留在 `yss-spec-project-template` 按 `read_skill` 读取**。

---

## 4. 对 6 大 Bot 角色的预期能力提升与验证方法

> 以下能力收益为预期业务目标，须在对应功能实现后通过主规格 `AC-01`–`AC-15` 及实机场景逐项验证，不作为已达成结果。

| Bot 角色 | 预期能力补齐方向 | 对应验证抓手 |
| --- | --- | --- |
| **Test Bot** | 在代码只读或可写下，以 `G2` 隔离浏览器或 `G3` 白名单应用完成端到端 UI 验收，留存前后截图、`click.png` 与可选录屏；支持针对**另起独立进程 PID、独立 `--data-dir` 与独立端口的隔离候选工作台实例**开展回归自测（严禁自控当前宿主进程自身） | `AC-05`、`AC-06`、`AC-07`、`AC-10` |
| **Frontend Bot** | 结合本地开发服务，在后台核对真实页面渲染、AX 无障碍结构与交互态，减少纯静态编译盲区 | `AC-06`、`AC-09` |
| **Spec Bot** | 经工作台受控独立端口本机回环 HTTP 静态预览地址在后台隔离浏览器打开绑定工程交互原型，实操核对状态与路径；或在 `G1` 下只读观测白名单内的原生参考界面 | `AC-05`、`AC-06` |
| **Deploy / Backend / Custom Bot** | 本期可借助 `G1` 只读核查白名单本地原生客户端、`G2`/`G3` 联调本地工具与测试服务；需接入用户已登录个人浏览器（`existing_profile`）的场景显式留作 `G4` 二期 | `AC-05`、`AC-07`（明确拒绝 `existing_profile`） |

---

## 5. 已知风险与外部依赖缺口

1. **Electron 候选正式签名缺口**：当前本地构建无 Developer ID 签名（外部证书/公证依赖，非本仓代码单方面可解决）。工作台须在体检中诚实识别签名不稳定并引导使用独立 `cua-driver` 或提示重授 TCC。
2. **第三方二进制内网离线分发**：企业内网环境无法依赖公网在线安装脚本；后续嵌入式随包分发或受管安装需落实锁定版本、SHA-256 校验与离线包策略。
3. **模型多模态能力与上下文预算**：不同 Pi / DSH 供应商模型对 MCP `image` 块的支持程度各异，需在实现期针对实际在用模型完成兼容实测，并通过规格确定的「AX 优先 + 纯文本自动降级 + 旧图不入历史上下文」守住可用性与稳定性。
