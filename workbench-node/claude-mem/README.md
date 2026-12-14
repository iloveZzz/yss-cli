# 桌面端本机记忆检索

适用范围见[已确认的业务规格](../../docs/spec/2026-12-14-bot-claude-mem-search/2026-12-14-bot-claude-mem-search-spec.md)。后续能力见[记忆增强四期](../../docs/spec/2026-12-14-bot-memory-enhancements/README.md)。入口在 Bot 总览 → 治理与协同工具 → 项目事实与全文检索。选定单一工程，核对两类资料数量后启用。手动查工程私用项还要选择助手。

## 随包内容

- `prepare.mjs` 从 [Claude-Mem v17.4.1](https://github.com/thedotmack/claude-mem/tree/v17.4.1) 编译 LocalEmbedder、ChromaSearchStrategy 及其依赖，保留 LICENSE 和 NOTICE。适配处禁用个人设置读取和上游查询日志，由 YSS 限定检索时间与异常处理。
- 本机向量检索使用 [Xenova/multilingual-e5-small](https://huggingface.co/Xenova/multilingual-e5-small/tree/761b726dd34fb83930e26aab4e9ac3899aa1fa78)，随附 E5-LICENSE。构建时按 SHA-256 验证源码和模型，按独立锁文件安装推理依赖，关闭安装脚本。运行时检查模型摘要、禁用远程模型和磁盘缓存。
- 每个已启用工程使用专属子进程。YSS 通过私有 IPC 提供已确认正文、核准检索词和版本摘要，按当前权限限定可检索的键。Claude-Mem 调用本机向量和记录接口进行召回，无须安装宿主插件、会话钩子、独立 Chroma 服务或个人资料库。命中后由 YSS 复核权限、版本、过滤条件和原件，原搜索靠前，同一版本只显示一次。
- 当前模型使用 384 维 q8、均值池化及 L2 归一化向量。查询与资料分别使用 query 和 passage 前缀。语义候选最大余弦距离为 0.145，Worker 返回授权集合内的距离、排名和匹配来源。工作台核验当前原件版本并合并双路结果，再结合相对距离、对象、属性和适用条件区分主要结果、相关线索和无关资料。Bot 不接收相关线索。需要对照旧参数时，在隔离服务进程设置 `YSS_MEMORY_LEGACY_CLS=1` 并重启，切回 CLS 和 0.067 的候选距离阈值。修改模型、分词、池化或阈值时，应复核语义改写、相关干扰项和精确检索。较长正文受 512 个模型 token 的限制，原搜索仍可检索全文。

## 构建和核验

在 macOS arm64 按[桌面构建说明](../../docs/desktop-build.md)准备工作台、UI 和随包 Node。Electron Builder 的 beforePack 在构建机准备资源，首次构建需要获取依赖、源码和模型。可通过 `YSS_CLAUDE_MEM_BUILD_CACHE` 指定源码和模型的构建缓存目录。开发时也可在 workbench-node 中单独执行以下命令。

```sh
node claude-mem/prepare.mjs
./runtime/node runtime/claude-mem/worker.mjs --verify
```

检查实际应用包时，进入其 Contents/Resources 目录执行以下命令。自检使用合成文本，验证本地模型、检索策略和精确命中。业务验收还需验证工作台入口、权限、撤回和清理。

```sh
./node-runtime/node claude-mem/worker.mjs --verify
```

## 故障和清理

- 工作台数据目录的 `claude-mem-projects.json` 只保存工程标识、身份摘要、启用意向和清理结果。独立工程目录仅存工作台锁文件。检索副本和向量只存在子进程内存中。普通增删改只同步变化的版本，每代核对记录和向量的标识集合。首启、切换模型、索引异常时按有效资料重建。连续 15 分钟没有实际查询，后台检查会释放进程，查询状态不延长时间。休眠后第一次查询返回原搜索。
- 正常停用时核对记录和向量计数均归零、子进程退出、独占锁可重新获取、目录无额外文件。清理回执异常时保留待清理状态。重试核验原进程资源和目录，失败时继续阻断。不要通过删除锁文件或修改启用记录绕过核验。
- 本机组件缺失、模型损坏或超时会回到 YSS 原搜索。确认身份或权限失败会拒绝本次请求。已绑定团队的工程仍使用原有在线权限检查。追踪区分命中、工具选入及带有可核验来源标记的回答。无法依据工具选入推断模型实际采纳。
- `memory-metrics.json` 位于本机数据目录，仅包含最近 30 天的日期、范围摘要及计数。查询、反馈和引用的临时凭据只在服务进程内使用，不记录检索词或回答。治理页按单个工程查看。引用率只计入仍有效且能在该轮回答中核验来源标记的引用。
