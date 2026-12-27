# YSS 工作台 DSH 插件 0.2.0

目标宿主为 macOS Apple 芯片上的 DeepSeek Harness Desktop `0.4.0-rc.1`。插件从 DSH 侧边栏打开原有 YSS Vue 工作台，复用当前运行的 YSS Desktop 服务、工程、Spec、Bot 和执行回执。宿主内的任务只允许 DeepSeek Harness。独立 YSS Desktop 和 CLI 仍可单独使用。

## 使用

1. 启动配套 YSS Desktop。工作台必须声明 `dsh-runtime-only-v1`。仅看桌面版本号不足以判断兼容性。旧服务请先处理在途任务，再退出并启动配套版本。
2. 在 DSH 的「插件 → 添加插件」选择普通包 `dsh-plugin-yss-workbench-0.2.0.tgz`，按宿主提示启用或重启。已有旧插件时，先记录待处理的会话与回执，再通过 DSH 管理器替换原插件。两种包只装一种。
3. 从侧边栏打开「YSS 工作台」。默认仅查阅。需要办理时，从 YSS 本机桌面或本地浏览器的「本机设置 → 本机与诊断 → DSH 插件访问」选择「授权本次运行」，回到 DSH 点「重新连接」。
4. 授权按服务实例生效，适用于连接同一服务的本机 YSS 插件。可在原设置撤销。授权变更会使旧通行票据和面板会话失效。服务重启后恢复仅查阅。已受理作业仍应在原回执中核对，撤销不会回滚文件。
5. 需要其他 DSH 插件时，用工作台工具栏「DSH 插件」进入宿主的插件管理器。卸载本插件也在该管理器操作，YSS 数据和回执保留在原数据目录。

默认查找当前账号的 YSS 工作台目录。自选目录请在启动 DSH 之前把 `YSS_DSH_DATA_DIR` 设为与桌面相同的绝对路径，未指定时也可使用 `YSS_WORKBENCH_DATA_DIR`。没有已核验服务时，插件提示连接，不自行启动服务。工程安装、同步等操作仍须有独立的 YSS 工程 CLI。团队来源仍需在线授权。

## 两类会话

| 入口 | 执行和数据边界 |
| --- | --- |
| 规格详情 → 在 DSH 中核对 | 核实本机 Git 检出及登记目录，选择以该目录为主目录的 DSH 工作区。多个匹配项须明确选择。打开或复用本地草稿，仅放入规格路径、版本和检出信息，不自动发送。 |
| 原生会话 → YSS → 准备只读核对 | 预览本轮指令与显式选中的 Markdown 或文本附件，再点发送。只用 DeepSeek 官方 API 或账号模型，不附带原会话历史，不给模型工具。服务商仍可能收到 DSH 提供的插件名称和版本。正常完成后 YSS 记录零写入回执。 |
| 原生会话 → YSS → 准备修改建议 | 仅适用于可核验的已采用版本。输入登记工程内现存 UTF-8 文件，可用 `#L10-L50` 选行。预览选入材料后请求建议，回到「YSS · 核对建议」查看差异。明确确认后，YSS 重新核验范围和文件基线并按文件写入。中断时先核对原轮状态，按已确认范围继续，避免重复写入。 |
| 规格详情 → 会话记录 | 从最近的原生回执定位会话。回到原会话后可查阅执行回执、实际写入和差异。会话已归档、工作区变化或原配置不可用时保留回执，不凭同名目录创建替代。 |
| Bot → 新建助手 | 默认和可执行宿主均为 DSH。工程任务由配套服务经签名校验的 DSH ACP 运行，YSS 继续控制工程权限、工具范围、任务队列与回执。普通单聊运行中可排队，需手动确认后发送。历史 Pi 单聊可查阅。DSH 不可用时给出原因，不回退到 Pi。 |

普通 Markdown 稿本可做只读核对。稿本快照不会当作采用版本使用。版本、检出、文件或工作区变化后，应回到规格页刷新并重新核对。原生会话的“确认修改”只授权本轮差异。Bot 的工程访问另按原有任务权限执行。启用插件不会增加频道管理、定时任务或原生子代理权限。

## 集成边界

- `src/client.tsx` 和 `src/workbench-guest.ts` 使用 DSH 面板、浏览器和会话插槽挂载 Vue 界面。通过受限工具栏动作和一次性票据连接，工作台的所有者凭据留在 Host。
- `src/host.ts` 与 `src/node-client.ts` 核实本机服务身份、实例能力、授权、工作区和环境。草稿持久关联由 YSS 保存。原生请求通过 `src/model-review.ts` 约束发送材料及模型，禁止普通发送和工具调用。
- 服务在认证后按入口限定运行时。运行时注册表、模型列表、默认选择和任务执行共同执行限制。排队、重试、委派与后续处理从服务保存的任务权限继承限制。隔离 ACP 配置禁用 `llm-pi-ai`，只接受 DSH 确认的原生模型。不会重写用户的 DSH profile 或全局插件列表。
- 设置 `YSS_DSH_MODEL_REVIEW=0` 可进一步关闭原生模型操作。设置 `YSS_DSH_LOCAL_EDIT=0` 可限制修改入口。任一限制都会将面板切为只读。设置为 1 不会绕过工作台授权。
- 普通包与安装专用包使用相同的插件 ID、宿主版本和访问控制。包内没有 Pi、独立 YSS 服务、桌面二进制或额外 Vue 副本。DSH 自身的其他插件不随本包修改。

## 本地构建

在 YSS CLI 仓库根执行。单独构建插件复用共享工具栏类型、图标和许可证。配套工作台需要另外构建同一源码的 Vue 和 Node 服务。

```sh
pnpm --dir plugins/dsh-workbench install --frozen-lockfile
pnpm --dir plugins/dsh-workbench run typecheck
pnpm --dir plugins/dsh-workbench run build
mkdir -p dist/dsh-workbench/ordinary dist/dsh-workbench/installation
pnpm --dir plugins/dsh-workbench pack --pack-destination "$PWD/dist/dsh-workbench/ordinary"
bundle_dir="$(mktemp -d)"
pnpm --dir plugins/dsh-workbench run build --installation "$bundle_dir/yss-workbench"
npm pack "$bundle_dir/yss-workbench" --pack-destination "$PWD/dist/dsh-workbench/installation" --offline --ignore-scripts
```

安装专用包供 DSH 发行方作为可选 bundle 使用。外层保留插件名，声明并携带 `dsh-plugin-yss-workbench-runtime`，内层装载原生 Host 和 Client。普通包可直接安装到现有 DSH Desktop。两个归档同名，须分目录存放并分别校验。宿主升级前应先核对插件接口与兼容声明。

## 旧版验证记录

- `0.1.33` 及后续主面板候选在 `0.2.3-alpha.4` 源码构建的 macOS Apple 芯片 Desktop 上完成主面板直达首页、顶部工具栏联动、Bot 工程交付隔离工作区（AC-13）及 `0.1.29 → 0.1.33` 升级恢复（AC-15、AC-16）验证；完整实测记录见 [Bot 工程协作规格](../../docs/spec/2026-12-06-bot-spec-delivery/2026-12-06-bot-spec-delivery-spec.md#实测结果)。
- `0.1.4` 在 `0.2.3-alpha.4` 源码构建的 macOS Desktop 上通过宿主插件管理器安装。在脱敏工程授权写入后丢弃响应，冷启动后由插件和独立 CLI 读回同一轮、差异和唯一回执。随后归档原会话，采用新版本并打开同名工作区，仍能定位旧回执和原检出。
- `0.1.5` 在同一源码宿主上用两个真实原生请求验证附件移除和显式选入。两份发送到本地测试端点的请求均排除旧草稿原文、工具声明和会话日志，第二份请求含选入的文本。端点返回模拟模型答复。当前附件入口是本机文件选择，原稿中的临时附件仍保留在原会话。编辑试点以主规格的组合验收为准。
- `0.1.6` 在同一宿主复验了原稿的文本和临时附件在切换会话后保留。两次实际模型请求只含该轮明确指令及选入的文本，包含宿主的模型选项与插件版本信息。另使用隔离文件实测旧请求未受理后的拒绝，以及文件替换后请求停止、事务回滚和独立 CLI 读回停止回执。

此前在 macOS Apple 芯片的 DSH Desktop `0.2.2-rc.5` 和插件 `0.1.2` 上，隔离验证覆盖旧附件留在原稿、取消、独立草稿切换及重开读回。对照会话通过宿主向本地测试模型端点发出请求，捕获到会话日志字段。YSS 草稿的送测请求进入宿主原生队列后在模型请求前被拦住。源码候选按当前目标版本重新验收。附件选择后的真实模型请求、官方签名安装包的自带组件与升级均需分别验证。[主规格](../../docs/spec/2026-12-05-dsh-workbench-integration/2026-12-05-dsh-workbench-integration-spec.md)
